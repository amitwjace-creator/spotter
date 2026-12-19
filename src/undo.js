// Undo Spotter's last change: write back the exact routine as it was before Spotter's last write.
// The one-page site will call this (Week 3, once it knows who is signed in). It goes through the
// same write policy, so it can never touch a protected routine either.

import { popChange, pushChange } from './store.js';
import { getAccessToken } from './oauth.js';
import { makeClient } from './hevy.js';
import { makePolicy } from './policy.js';

export async function undoLastChange(env, userId, fetchImpl = fetch) {
  const change = await popChange(env.SPOTTER_KV, userId);
  if (!change) return { undone: null, reason: 'nothing-to-undo' };

  const policy = makePolicy(env, userId);
  const hevy = makeClient(await getAccessToken(env, userId, fetchImpl), fetchImpl);
  try {
    await hevy.updateRoutine(policy, change.routineId, change.before);
  } catch (err) {
    await pushChange(env.SPOTTER_KV, userId, change); // keep it so they can try again
    throw err;
  }
  return { undone: change.routineId, workoutId: change.workoutId };
}
