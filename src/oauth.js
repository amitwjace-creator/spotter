// Hevy OAuth, as described on developers.hevy.com/authentication (read Dec 18, 2026):
//  1. Send the person to https://hevy.com/oauth/authorize?client_id&redirect_uri&state
//     (scopes are chosen on the app in the Developer Portal, not in this URL)
//  2. Hevy sends them back to redirect_uri with ?code&state, or ?error=access_denied
//  3. POST https://hevy.com/api/token (form-encoded) with grant_type=authorization_code,
//     code, client_id, client_secret. The response has access_token, refresh_token,
//     expires_in (3600), user_id, username, profile_pic.
//  4. Refresh with grant_type=refresh_token. Each refresh token works once: save the new
//     one before using the new access token.

import { saveUser, getUser, saveState, consumeState, deleteUserData, createSession } from './store.js';
import { page } from './html.js';
import { sessionCookie } from './site.js';

const AUTHORIZE_URL = 'https://hevy.com/oauth/authorize';
const TOKEN_URL = 'https://hevy.com/api/token';
const REFRESH_EARLY_MS = 2 * 60 * 1000; // refresh two minutes before expiry

export function baseUrl(env, request) {
  if (env.PUBLIC_BASE_URL) return env.PUBLIC_BASE_URL.replace(/\/$/, '');
  return new URL(request.url).origin;
}

export function redirectUri(env, request) {
  return `${baseUrl(env, request)}/oauth/callback`;
}

export function randomState() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// GET /connect -> redirect to Hevy's consent screen
export async function startConnect(request, env) {
  const state = randomState();
  await saveState(env.SPOTTER_KV, state);
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set('client_id', env.HEVY_CLIENT_ID);
  url.searchParams.set('redirect_uri', redirectUri(env, request));
  url.searchParams.set('state', state);
  return Response.redirect(url.toString(), 302);
}

async function postToken(env, fields, fetchImpl = fetch) {
  const body = new URLSearchParams({
    ...fields,
    client_id: env.HEVY_CLIENT_ID,
    client_secret: env.HEVY_CLIENT_SECRET,
  });
  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) {
    const text = await res.text();
    const err = new Error(`Hevy token endpoint answered ${res.status}: ${text.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// GET /oauth/callback?code&state
export async function handleCallback(request, env) {
  const url = new URL(request.url);
  if (url.searchParams.get('error') === 'access_denied') {
    return page('Not connected', '<h1>Not connected</h1><p>You chose not to connect Hevy. Nothing was changed.</p><p><a href="/">Back to Spotter</a></p>');
  }
  const okState = await consumeState(env.SPOTTER_KV, url.searchParams.get('state'));
  if (!okState) return page('Link expired', '<h1>That link expired</h1><p><a href="/connect">Try connecting again</a>.</p>', 400);

  const code = url.searchParams.get('code');
  if (!code) return page('Something went wrong', '<h1>Something went wrong</h1><p>Hevy did not send a code back. <a href="/connect">Try again</a>.</p>', 400);

  const t = await postToken(env, { grant_type: 'authorization_code', code });
  await saveUser(env.SPOTTER_KV, t.user_id, {
    accessToken: t.access_token,
    refreshToken: t.refresh_token,
    expiresAt: Date.now() + t.expires_in * 1000,
    username: t.username,
    connectedAt: new Date().toISOString(),
  });
  console.log(`connected hevy user ${t.user_id}`);
  // Sign this browser in to the one-page site, so it can show Undo and Disconnect.
  const sessionId = await createSession(env.SPOTTER_KV, t.user_id);
  return new Response(null, {
    status: 303,
    headers: { Location: '/?msg=connected', 'Set-Cookie': sessionCookie(sessionId, request), 'Cache-Control': 'no-store' },
  });
}

// Returns a usable access token for this Hevy user, refreshing if needed.
export async function getAccessToken(env, userId, fetchImpl = fetch) {
  const user = await getUser(env.SPOTTER_KV, userId);
  if (!user) throw new Error(`No tokens stored for Hevy user ${userId}`);
  if (user.expiresAt - REFRESH_EARLY_MS > Date.now()) return user.accessToken;

  let t;
  try {
    t = await postToken(env, { grant_type: 'refresh_token', refresh_token: user.refreshToken }, fetchImpl);
  } catch (err) {
    // 400/401 means Hevy no longer accepts this connection (for example the person removed
    // Spotter under "Apps and AI plugins" in Hevy). Hevy's developer terms ask apps to delete
    // the data when a connection ends, so do that. Re-read first: if another request has just
    // refreshed (a new refresh token is stored), the connection is fine and nothing is deleted.
    if (err.status === 400 || err.status === 401) {
      const now = await getUser(env.SPOTTER_KV, userId);
      if (now && now.refreshToken === user.refreshToken) {
        await deleteUserData(env.SPOTTER_KV, userId);
        console.log(`Hevy refused the refresh token for ${userId}; deleted their stored data`);
      }
    }
    throw err;
  }
  // Save first: the old refresh token no longer works.
  await saveUser(env.SPOTTER_KV, userId, {
    ...user,
    accessToken: t.access_token,
    refreshToken: t.refresh_token,
    expiresAt: Date.now() + t.expires_in * 1000,
  });
  return t.access_token;
}

export { DATA_NOTICE, page, escapeHtml } from './html.js';
