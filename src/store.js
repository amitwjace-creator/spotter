// Storage on Cloudflare KV.
//
// Keys:
//   user:{hevyUserId}      tokens and username for one connected Hevy account
//   state:{random}         OAuth state, lives 10 minutes
//   seen:{workoutId}       marks a webhook as handled, lives 1 day (Hevy can send one twice)
//   changes:{hevyUserId}   Spotter's last 5 writes for this account, each with the exact
//                          routine as it was before, so "undo last change" can put it back
//   session:{random}       who is signed in to the one-page site in one browser, lives 30 days
//   picks:{hevyUserId}     the routine ids the person picked for Spotter to change
//
// Disconnect (or Hevy refusing Spotter's refresh token) deletes user:{id}, changes:{id} and
// picks:{id}.
// A session whose account is gone is treated as signed out and deleted on its next use.
// seen:{workoutId} markers hold only a workout id and expire by themselves after a day.

const DAY = 24 * 60 * 60;
const KEEP_CHANGES = 5;
export const SESSION_TTL = 30 * DAY;

export async function saveUser(kv, userId, data) {
  await kv.put(`user:${userId}`, JSON.stringify(data));
}

export async function getUser(kv, userId) {
  const raw = await kv.get(`user:${userId}`);
  return raw ? JSON.parse(raw) : null;
}

export async function saveState(kv, state) {
  await kv.put(`state:${state}`, '1', { expirationTtl: 600 });
}

// Returns true once per state value, then forgets it.
export async function consumeState(kv, state) {
  if (!state) return false;
  const found = await kv.get(`state:${state}`);
  if (!found) return false;
  await kv.delete(`state:${state}`);
  return true;
}

// Returns true the first time a workout is seen, false after that.
export async function markWorkoutSeen(kv, workoutId) {
  const key = `seen:${workoutId}`;
  if (await kv.get(key)) return false;
  await kv.put(key, '1', { expirationTtl: DAY });
  return true;
}

// ---- Change log for undo ----
// Each entry: { routineId, workoutId, at, before, after }  (before/after are PUT-ready bodies)

export async function getChanges(kv, userId) {
  const raw = await kv.get(`changes:${userId}`);
  return raw ? JSON.parse(raw) : [];
}

export async function pushChange(kv, userId, change) {
  const list = await getChanges(kv, userId);
  list.push({ at: new Date().toISOString(), ...change });
  await kv.put(`changes:${userId}`, JSON.stringify(list.slice(-KEEP_CHANGES)));
}

export async function popChange(kv, userId) {
  const list = await getChanges(kv, userId);
  const last = list.pop() ?? null;
  await kv.put(`changes:${userId}`, JSON.stringify(list));
  return last;
}

// ---- Sessions for the one-page site ----

function randomHex(bytes = 24) {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

// Returns the new session id. csrf is a second random value the page's forms must send back.
export async function createSession(kv, userId) {
  const id = randomHex();
  await kv.put(`session:${id}`, JSON.stringify({ userId, csrf: randomHex(16), at: new Date().toISOString() }), {
    expirationTtl: SESSION_TTL,
  });
  return id;
}

// Gives a session made without a CSRF token (an older one) a token, so its page's buttons work.
export async function addSessionCsrf(kv, id, session) {
  const updated = { ...session, csrf: randomHex(16) };
  await kv.put(`session:${id}`, JSON.stringify(updated), { expirationTtl: SESSION_TTL });
  return updated;
}

export async function getSession(kv, id) {
  if (!id || !/^[0-9a-f]{48}$/.test(id)) return null;
  const raw = await kv.get(`session:${id}`);
  return raw ? JSON.parse(raw) : null;
}

export async function deleteSession(kv, id) {
  if (id) await kv.delete(`session:${id}`);
}

// ---- Routines the person picked ----

export async function getPicks(kv, userId) {
  const raw = await kv.get(`picks:${userId}`);
  return raw ? JSON.parse(raw) : [];
}

export async function savePicks(kv, userId, routineIds) {
  await kv.put(`picks:${userId}`, JSON.stringify([...new Set(routineIds)]));
}

// Everything Spotter keeps about one Hevy account: the sign-in tokens, the undo copies and
// the picked routines.
export async function deleteUserData(kv, userId) {
  await kv.delete(`user:${userId}`);
  await kv.delete(`changes:${userId}`);
  await kv.delete(`picks:${userId}`);
}
