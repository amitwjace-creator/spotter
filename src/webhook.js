// App webhook, as described on developers.hevy.com/authentication (read Dec 18, 2026):
//   POST {webhook URL}, header Hevy-Signature: sha256=<hex HMAC-SHA256 of the raw body,
//   keyed with the client secret>, body {"type":"workout.created","workoutId","userId"}.
//   Answer 200 within 5 seconds (any other code, even 201/204, is retried after 1, 5, 15 min;
//   after the last failure Hevy removes the webhook URL). Only new workouts fire it.
//
// So: check the signature, answer 200 straight away, and do the slow work in waitUntil.

import { markWorkoutSeen, getUser, pushChange, getPicks } from './store.js';
import { getAccessToken } from './oauth.js';
import { makeClient } from './hevy.js';
import { makePolicy } from './policy.js';
import { planExercise, toPutBody, applyPlan } from './targets.js';
import { addCoachNotes } from './coach.js';

const HISTORY_DAYS = 180;

function toHex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function expectedSignature(secret, rawBody) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody));
  return `sha256=${toHex(mac)}`;
}

// Constant-time string compare.
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifySignature(secret, rawBody, header) {
  return safeEqual(header ?? '', await expectedSignature(secret, rawBody));
}

export async function handleWebhook(request, env, ctx) {
  const rawBody = await request.text(); // raw body, before any JSON parsing
  const ok = await verifySignature(env.HEVY_CLIENT_SECRET, rawBody, request.headers.get('hevy-signature'));
  if (!ok) return new Response('bad signature', { status: 401 });

  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return new Response('ok', { status: 200 }); // signed but unreadable: don't make Hevy retry
  }
  if (event.type !== 'workout.created' || !event.workoutId || !event.userId) {
    return new Response('ok', { status: 200 });
  }
  if (!(await markWorkoutSeen(env.SPOTTER_KV, event.workoutId))) {
    return new Response('ok', { status: 200 }); // duplicate delivery
  }

  ctx.waitUntil(
    processWorkout(env, event.userId, event.workoutId).catch((err) => console.error(`workout ${event.workoutId}: ${err.stack || err}`))
  );
  return new Response('ok', { status: 200 });
}

// Reads the workout and history, works out the next suggestion, and writes it as a note into the routine the
// workout was started from, if the person picked that routine and the write policy allows it. Snapshots the routine first.
export async function processWorkout(env, userId, workoutId, fetchImpl = fetch) {
  const user = await getUser(env.SPOTTER_KV, userId);
  if (!user) {
    console.log(`ignoring workout ${workoutId}: user ${userId} is not connected`);
    return { skipped: 'not-connected' };
  }

  const policy = makePolicy(env, userId);
  const token = await getAccessToken(env, userId, fetchImpl);
  const hevy = makeClient(token, fetchImpl);
  const workout = await hevy.getWorkout(workoutId);

  const routineId = workout.routine_id;
  if (!policy.canWrite(routineId)) {
    // Check before reading history, so a blocked routine costs no extra API calls.
    console.log(`not writing for workout ${workoutId}: ${policy.describe(routineId)}`);
    return { skipped: routineId ? 'not-allowed' : 'no-routine' };
  }
  if (!(await getPicks(env.SPOTTER_KV, userId)).includes(routineId)) {
    console.log(`not writing for workout ${workoutId}: routine was not picked on Spotter's page`);
    return { skipped: 'not-picked' };
  }

  const start = new Date(Date.now() - HISTORY_DAYS * 86400e3).toISOString();
  const end = new Date().toISOString();
  const computed = [];
  for (const ex of workout.exercises ?? []) {
    const history = await hevy.getExerciseHistory(ex.exercise_template_id, { startDate: start, endDate: end });
    computed.push(planExercise(ex, history, workout.id));
  }

  // The AI only rewords the notes. Targets come from the code above, and if the AI fails
  // the plain template note is kept (addCoachNotes never throws).
  const { planned, stats } = await addCoachNotes(env, workout, computed);

  const before = toPutBody(await hevy.getRoutine(routineId));
  const after = applyPlan(before, planned);
  if (JSON.stringify(after) === JSON.stringify(before)) return { skipped: 'nothing-to-change' };

  // Save the snapshot before writing, so undo works even if the write half-succeeds.
  await pushChange(env.SPOTTER_KV, userId, { routineId, workoutId, before, after });
  await hevy.updateRoutine(policy, routineId, after);
  console.log(`updated routine ${routineId} from workout ${workoutId} (notes: ${stats.ai} AI, ${stats.template} template)`);
  return { updated: routineId, notes: stats };
}
