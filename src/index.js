// Spotter: Cloudflare Worker entry point.
//   GET  /                 one-page site: connect, or (signed in) last change, undo, disconnect
//   GET  /connect          start Hevy OAuth
//   GET  /oauth/callback   Hevy sends people back here (register this as the redirect URI)
//   POST /routines         pick the routines Spotter may change; fills new picks from history
//   POST /undo             undo Spotter's last change (signed in)
//   GET|POST /disconnect   delete this account's tokens and undo copies (signed in)
//   POST /signout          sign this browser out of the page
//   POST /hevy-webhook     Hevy's "workout.created" webhook (register this as the webhook URL)
//   GET  /health           quick check that the Worker is up
// There is no app to install: everything else happens inside Hevy.

import { startConnect, handleCallback } from './oauth.js';
import { page } from './html.js';
import { home, postUndo, postRoutines, confirmDisconnect, postDisconnect, postSignout } from './site.js';
import { handleWebhook } from './webhook.js';

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    try {
      if (request.method === 'POST') {
        if (pathname === '/hevy-webhook') return await handleWebhook(request, env, ctx);
        if (pathname === '/routines') return await postRoutines(request, env);
        if (pathname === '/undo') return await postUndo(request, env);
        if (pathname === '/disconnect') return await postDisconnect(request, env);
        if (pathname === '/signout') return await postSignout(request, env);
        return new Response('Not found', { status: 404 });
      }
      if (request.method !== 'GET') return new Response('Not found', { status: 404 });
      if (pathname === '/') return await home(request, env);
      if (pathname === '/disconnect') return await confirmDisconnect(request, env);
      if (pathname === '/connect') return await startConnect(request, env);
      if (pathname === '/oauth/callback') return await handleCallback(request, env);
      if (pathname === '/health') return new Response('ok');
      return new Response('Not found', { status: 404 });
    } catch (err) {
      console.error(err.stack || err);
      if (pathname === '/hevy-webhook') return new Response('error', { status: 500 }); // Hevy will retry
      return page('Something went wrong', '<h1>Something went wrong</h1><p>Please try again in a minute. <a href="/">Back to Spotter</a></p>', 500);
    }
  },
};
