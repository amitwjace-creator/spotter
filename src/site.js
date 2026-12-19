// The one-page site: connect, see Spotter's last change, undo it, disconnect.
//
//   GET  /             signed out: what Spotter does + Connect. Signed in: account, last change,
//                      Undo, Disconnect, and the data notice.
//   POST /routines     save which routines Spotter may change; fills newly picked ones from history
//   POST /undo         put back the routine as it was before Spotter's last change
//   GET  /disconnect   asks "are you sure?"
//   POST /disconnect   deletes this account's tokens and undo copies, signs out
//   POST /signout      signs this browser out (Spotter keeps working)
//
// Who is signed in comes from a session cookie set after "Connect Hevy" (oauth.js). Every POST
// carries a per-session CSRF token and must come from this site's own origin.

import { page, escapeHtml, DATA_NOTICE } from './html.js';
import { getSession, addSessionCsrf, deleteSession, getUser, getChanges, deleteUserData, getPicks, savePicks, SESSION_TTL } from './store.js';
import { undoLastChange } from './undo.js';
import { getAccessToken } from './oauth.js';
import { makeClient } from './hevy.js';
import { makePolicy } from './policy.js';
import { fillRoutine } from './fill.js';

const COOKIE = 'spotter_session';

export function sessionCookie(id, request) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL}${secure}`;
}

function clearCookie(request) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

function cookieValue(request, name) {
  for (const part of (request.headers.get('Cookie') ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

// Returns { id, userId, csrf, user } for a signed-in browser whose account is still connected.
export async function currentSession(request, env) {
  const id = cookieValue(request, COOKIE);
  let session = await getSession(env.SPOTTER_KV, id);
  if (!session) return null;
  if (!session.csrf) session = await addSessionCsrf(env.SPOTTER_KV, id, session);
  const user = await getUser(env.SPOTTER_KV, session.userId);
  if (!user) {
    await deleteSession(env.SPOTTER_KV, id); // account was disconnected meanwhile
    return null;
  }
  return { id, ...session, user };
}

function redirect(location, cookie) {
  return new Response(null, { status: 303, headers: { Location: location, 'Cache-Control': 'no-store', ...(cookie ? { 'Set-Cookie': cookie } : {}) } });
}

// A POST is accepted only from this site (Origin check) with the session's own CSRF token.
// "Origin: null" is let through: some browsers and privacy add-ons send it on a same-site form,
// and the CSRF token plus the SameSite cookie still stop other sites.
async function checkedPost(request, env) {
  const origin = request.headers.get('Origin');
  if (origin && origin !== 'null' && origin !== new URL(request.url).origin) return { error: 'origin' };
  const s = await currentSession(request, env);
  if (!s) return { error: 'signed-out' };
  let form;
  try {
    form = await request.formData();
  } catch {
    return { error: 'unreadable-form' };
  }
  if (form.get('csrf') !== s.csrf) return { error: 'csrf' };
  return { session: s, form };
}

// Where a refused POST goes. Only a browser that really is signed out is asked to connect again;
// a signed-in one gets its page back, with fresh buttons, and is asked to press again.
function refused(error, request) {
  // Logged so `wrangler tail` shows why a button was refused. No ids or tokens.
  console.log(`button refused: ${error} on ${new URL(request.url).pathname} (origin header: ${request.headers.get('Origin') ?? 'none'})`);
  return redirect(error === 'signed-out' ? '/?msg=expired' : '/?msg=retry');
}

const MESSAGES = {
  connected: ['ok', 'Connected. Now pick the routine Spotter may change, and it will fill it from your workout history.'],
  'list-failed': ['bad', "Spotter couldn't reach Hevy to check your routines, so nothing changed. Please try again in a minute."],
  'picks-saved': ['ok', 'Saved. Spotter will only change the routines you picked.'],
  'fill-failed': ['bad', "Hevy didn't answer while Spotter was filling a routine from your history, so that routine is unchanged and not picked yet. Please save your pick again in a minute."],
  undone: ['ok', "Done. Your routine is back exactly as it was before Spotter's last change."],
  'nothing-to-undo': ['info', 'There is nothing to undo yet.'],
  'undo-failed': ['bad', "Hevy didn't accept the undo just now, so nothing changed. Please try again in a minute."],
  'signed-out': ['info', 'You are signed out of this page. Spotter keeps working on your account until you disconnect.'],
  disconnected: ['ok', 'Disconnected. Spotter deleted your sign-in tokens and undo copies, and will not change your routines again.'],
  expired: ['info', 'This page was signed out, so that button did nothing. Connect Hevy again to sign back in. Your picks and undo copies are kept.', 'connect'],
  retry: ['info', "That button didn't go through, so nothing changed. Please press it again."],
};

function flash(url) {
  const q = new URL(url).searchParams;
  if (q.get('msg') === 'filled') {
    const n = Number(q.get('filled')) || 0;
    const none = Number(q.get('nohist')) || 0;
    const text = n
      ? `Saved. Spotter filled ${n} exercise${n === 1 ? '' : 's'} from your workout history, so your coaching notes are already in Hevy.` +
        (none ? ` ${none} exercise${none === 1 ? ' has' : 's have'} no history yet and ${none === 1 ? 'was' : 'were'} left as ${none === 1 ? 'it was' : 'they were'}.` : '')
      : 'Saved. Spotter found no recent history for these exercises, so it left the routine as it was. It will update it after your next workout from it.';
    return `<div class="flash ok" role="status">${escapeHtml(text)}</div>`;
  }
  const m = MESSAGES[q.get('msg')];
  if (!m) return '';
  const button = m[2] === 'connect' ? ' <a class="button primary" href="/connect">Connect Hevy</a>' : '';
  return `<div class="flash ${m[0]}" role="status">${escapeHtml(m[1])}${button}</div>`;
}

// English date and time, so it reads the same on any browser language. The page's small script
// shows it in the browser's own time zone; without the script it shows UTC.
export function fmtWhen(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return `${d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' })} UTC`;
}

const HOW_IT_WORKS = `<section class="section">
  <h2>How it works</h2>
  <ol class="steps">
    <li>Connect Hevy and pick the routine Spotter may write in.</li>
    <li>Spotter reads your workout history for that routine's exercises and leaves a short "Spotter:" note on each, with the weight and reps it suggests for next time. The notes are there before your first workout.</li>
    <li>Train from that routine in Hevy and save the workout as usual. Spotter compares it with your history and updates its notes for next time.</li>
  </ol>
  <p class="muted">There's no app to install and nothing pings you: everything shows up in your routine in Hevy.</p>
</section>`;

// What a Spotter note looks like in a routine. The sets stay the lifter's own; only the note is Spotter's.
const SAMPLE = `<figure class="sample">
  <div class="sample-head"><b>Seated Row (Cable)</b><span>Your sets, as you set them</span></div>
  <table class="sets"><thead><tr><th scope="col">Set</th><th scope="col">kg</th><th scope="col">Reps</th></tr></thead>
  <tbody><tr><td>1</td><td>45</td><td>8</td></tr><tr><td>2</td><td>45</td><td>8</td></tr><tr><td>3</td><td>45</td><td>8</td></tr></tbody></table>
  <p class="tape"><b>Spotter:</b> Good effort at 45 kg, though the later sets dropped below 8 reps. Keep 45 kg next time and aim for 8 reps on every set.</p>
  <figcaption>An example from a routine. Spotter writes only the note; the sets stay yours.</figcaption>
</figure>`;

const CONTROL = `<section class="section">
  <h2>You stay in control</h2>
  <ul class="plain">
    <li>The math is plain code, so every suggestion can be explained. The AI only words the note, and a note with any number the code didn't choose is thrown away.</li>
    <li>Spotter only changes routines you picked, and only its own "Spotter:" note. Your sets, weights, reps, notes, order, rest times and title stay as they are; you decide whether to follow the suggestion. Workouts from other routines are ignored.</li>
    <li>It never creates or deletes routines.</li>
    <li>Before every change it saves a copy of the routine, so you can undo its last change from this page.</li>
  </ul>
</section>`;

const PERMISSIONS = `<section class="section">
  <h2>What Hevy will ask you to allow</h2>
  <ul class="plain">
    <li><b>Read workouts and exercise history</b>, to see what you lifted and compare it with before.</li>
    <li><b>Read and edit routines</b>, to list your routines and write Spotter's note into the ones you pick.</li>
    <li><b>Read exercises</b>, to tell exercise types apart.</li>
  </ul>
  <p class="muted">Hevy also shares your username and profile picture with every connected app.</p>
</section>`;

function signedOut(request) {
  const expired = new URL(request.url).searchParams.get('msg') === 'expired';
  return page(
    'Spotter',
    `<header class="hero"><div>
       <h1>A coach's note in every Hevy routine</h1>
       <p class="lead">After every workout, Spotter leaves a short note on each exercise in your Hevy routine: the weight and reps to aim for next time, and why. Your sets stay exactly as you set them.</p>
       ${flash(request.url)}
       ${expired ? '' : '<p class="cta"><a class="button primary wide" href="/connect">Connect Hevy</a></p>'}
       <p class="muted">Already connected? Press Connect again to see Spotter's last change, undo it, or disconnect.</p>
     </div>${SAMPLE}</header>
     ${HOW_IT_WORKS}${CONTROL}${PERMISSIONS}${DATA_NOTICE}`,
    200,
    {},
    { wide: true }
  );
}

async function signedIn(request, env, s) {
  const changes = await getChanges(env.SPOTTER_KV, s.userId);
  const last = changes.at(-1);
  const lastHtml = last
    ? `<p>Spotter last updated <b>${escapeHtml(last.after?.title ?? 'a routine')}</b>${last.kind === 'first-fill' ? ' from your workout history' : ''} on <time datetime="${escapeHtml(last.at)}">${escapeHtml(fmtWhen(last.at))}</time>.</p>
       <form method="post" action="/undo"><input type="hidden" name="csrf" value="${escapeHtml(s.csrf)}">
       <button class="secondary wide" type="submit">Undo Spotter's last change</button></form>
       <p class="muted">Undo puts the whole routine back as it was just before that change, so edits you made to it in Hevy since then are undone too. ${changes.length > 1 ? `You can undo ${changes.length} changes in a row.` : ''}</p>`
    : `<p>Spotter hasn't changed any routine yet. Pick a routine above and it will be filled from your history.</p>`;
  const picker = await pickerHtml(env, s);
  return page(
    'Spotter',
    `<h1>Connected</h1>
     <p class="lead">Spotter is working on <b>${escapeHtml(s.user.username)}</b>'s Hevy account.</p>
     ${flash(request.url)}
     ${picker}
     <section class="panel"><h2>Last change</h2>${lastHtml}</section>
     ${HOW_IT_WORKS}${CONTROL}${DATA_NOTICE}
     <section class="section"><h2>Stop using Spotter</h2>
       <p>Disconnect deletes your sign-in tokens and undo copies, and Spotter stops changing your routines. The notes it already wrote stay in your routine.</p>
       <div class="row"><a class="button danger" href="/disconnect">Disconnect</a>
       <form method="post" action="/signout"><input type="hidden" name="csrf" value="${escapeHtml(s.csrf)}"><button class="link" type="submit">Sign out of this page</button></form></div>
     </section>
     <p class="muted">Your Hevy account id: <code>${escapeHtml(s.userId)}</code></p>`
  );
}

// Lists the account's routines from Hevy, with what Spotter may and may not change.
async function routinesFor(env, userId, fetchImpl = fetch) {
  const hevy = makeClient(await getAccessToken(env, userId, fetchImpl), fetchImpl);
  const policy = makePolicy(env, userId);
  const routines = await hevy.listRoutines();
  return routines.map((r) => ({
    id: r.id,
    title: r.title ?? 'Untitled routine',
    exercises: (r.exercises ?? []).length,
    allowed: policy.canWrite(r.id),
    reason: policy.describe(r.id),
  }));
}

async function pickerHtml(env, s) {
  let routines;
  try {
    routines = await routinesFor(env, s.userId);
  } catch (err) {
    console.error(`listing routines failed: ${err.message || err}`);
    return `<section class="panel"><h2>Your routines</h2><p>Spotter couldn't load your routines from Hevy just now. Please reload this page in a minute.</p></section>`;
  }
  const picks = new Set(await getPicks(env.SPOTTER_KV, s.userId));
  if (!routines.length) {
    return `<section class="panel"><h2>Your routines</h2><p>You have no routines in Hevy yet. Make one in Hevy, then reload this page to pick it.</p></section>`;
  }
  const rows = routines
    .map((r) => {
      const why = r.reason === 'routine is protected' ? 'Protected: Spotter never changes this one.' : "Spotter can't change this one on this account.";
      return `<label class="pick${r.allowed ? '' : ' off'}">
        <input type="checkbox" name="routine" value="${escapeHtml(r.id)}"${picks.has(r.id) && r.allowed ? ' checked' : ''}${r.allowed ? '' : ' disabled'}>
        <span><b>${escapeHtml(r.title)}</b><span class="muted why">${r.exercises} exercise${r.exercises === 1 ? '' : 's'}</span>${r.allowed ? '' : `<span class="muted why">${why}</span>`}</span>
      </label>`;
    })
    .join('');
  return `<section class="panel"><h2>Routines Spotter may change</h2>
    <p class="muted">When you pick a routine, Spotter fills it from your workout history right away (it saves a copy first, so you can undo). Workouts from routines you don't pick are ignored.</p>
    <form method="post" action="/routines"><input type="hidden" name="csrf" value="${escapeHtml(s.csrf)}">
    ${rows}
    <button class="primary wide" type="submit">Save my pick</button></form>
    <p class="muted">Filling takes a few seconds.</p></section>`;
}

// Saves the pick. Only routines that are on this account and that the write policy allows are
// kept, whatever the form sends. Each newly picked routine is filled from history once.
export async function postRoutines(request, env, fetchImpl = fetch) {
  const { session, form, error } = await checkedPost(request, env); // the body is read once, there
  if (error) return refused(error, request);
  const wanted = new Set(form.getAll('routine').map(String));
  let routines;
  try {
    routines = await routinesFor(env, session.userId, fetchImpl);
  } catch (err) {
    console.error(`listing routines failed: ${err.message || err}`);
    return redirect('/?msg=list-failed');
  }
  const picks = routines.filter((r) => r.allowed && wanted.has(r.id)).map((r) => r.id);
  const before = new Set(await getPicks(env.SPOTTER_KV, session.userId));
  await savePicks(env.SPOTTER_KV, session.userId, picks);

  const added = picks.filter((id) => !before.has(id));
  if (!added.length) return redirect('/?msg=picks-saved');
  let filled = 0;
  let noHistory = 0;
  const done = new Set();
  for (const id of added) {
    try {
      const r = await fillRoutine(env, session.userId, id, fetchImpl);
      filled += r.filled;
      noHistory += r.noHistory;
      done.add(id);
    } catch (err) {
      console.error(`first fill of ${id} failed: ${err.message || err}`);
      // Keep only the picks that are filled, so saving again retries the rest.
      await savePicks(env.SPOTTER_KV, session.userId, picks.filter((p) => before.has(p) || done.has(p)));
      return redirect('/?msg=fill-failed');
    }
  }
  return redirect(`/?msg=filled&filled=${filled}&nohist=${noHistory}`);
}

export async function home(request, env) {
  const s = await currentSession(request, env);
  return s ? signedIn(request, env, s) : signedOut(request);
}

export async function postUndo(request, env, fetchImpl = fetch) {
  const { session, error } = await checkedPost(request, env);
  if (error) return refused(error, request);
  try {
    const r = await undoLastChange(env, session.userId, fetchImpl);
    return redirect(r.undone ? '/?msg=undone' : '/?msg=nothing-to-undo');
  } catch (err) {
    console.error(`undo failed: ${err.message || err}`);
    return redirect('/?msg=undo-failed');
  }
}

export async function confirmDisconnect(request, env) {
  const s = await currentSession(request, env);
  if (!s) return redirect('/?msg=expired');
  return page(
    'Disconnect',
    `<h1>Disconnect Spotter?</h1>
     <p>Spotter will delete your Hevy sign-in tokens and its undo copies of your routine, and stop changing your routines. The notes it already wrote stay in Hevy; you can edit or delete them there.</p>
     <p class="muted">Once the undo copies are gone, Spotter's past changes can't be undone from here.</p>
     <form method="post" action="/disconnect"><input type="hidden" name="csrf" value="${escapeHtml(s.csrf)}">
     <div class="row"><button class="danger" type="submit">Yes, disconnect and delete my data</button><a class="button secondary" href="/">Cancel</a></div></form>`
  );
}

export async function postDisconnect(request, env) {
  const { session, error } = await checkedPost(request, env);
  if (error) return refused(error, request);
  await deleteUserData(env.SPOTTER_KV, session.userId);
  await deleteSession(env.SPOTTER_KV, session.id);
  console.log(`disconnected hevy user ${session.userId}; data deleted`);
  return page(
    'Disconnected',
    `<h1>Disconnected</h1>
     <div class="flash ok" role="status">${escapeHtml(MESSAGES.disconnected[1])}</div>
     <p>To remove Spotter from your Hevy account as well, open Hevy, go to Settings, then "Apps and AI plugins", and remove Spotter there.</p>
     <p><a href="/">Back to Spotter</a></p>`,
    200,
    { 'Set-Cookie': clearCookie(request) }
  );
}

export async function postSignout(request, env) {
  const { session, error } = await checkedPost(request, env);
  if (error) return refused(error, request);
  await deleteSession(env.SPOTTER_KV, session.id);
  return redirect('/?msg=signed-out', clearCookie(request));
}
