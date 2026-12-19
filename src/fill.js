// First fill: right after someone picks a routine on the page, Spotter fills it from their
// workout history, so the "Spotter:" notes (with suggested next weights and reps) are already there on their very first
// workout with Spotter. After that, every saved workout from the routine updates it (webhook.js).
//
// Same rules as after a workout: the write policy must allow the routine, only exercises with
// history change (only Spotter's own note; sets are never changed), pinned notes are sent back word for word,
// and the routine is saved for undo before the write. Runs from the page, never from the
// webhook, so Hevy's 5-second webhook answer is never at risk.

import { pushChange } from './store.js';
import { getAccessToken } from './oauth.js';
import { makeClient } from './hevy.js';
import { makePolicy } from './policy.js';
import { planFromHistory, toPutBody, applyPlan } from './targets.js';
import { addCoachNotes } from './coach.js';

export const HISTORY_DAYS = 180;

export async function fillRoutine(env, userId, routineId, fetchImpl = fetch) {
  const policy = makePolicy(env, userId);
  if (!policy.canWrite(routineId)) {
    console.log(`not filling routine ${routineId}: ${policy.describe(routineId)}`);
    return { routineId, skipped: 'not-allowed', filled: 0, noHistory: 0 };
  }
  const hevy = makeClient(await getAccessToken(env, userId, fetchImpl), fetchImpl);
  const routine = await hevy.getRoutine(routineId);

  const start = new Date(Date.now() - HISTORY_DAYS * 86400e3).toISOString();
  const end = new Date().toISOString();
  const seen = new Set();
  const exercises = (routine.exercises ?? []).filter((ex) => {
    if (seen.has(ex.exercise_template_id)) return false;
    seen.add(ex.exercise_template_id);
    return true;
  });
  // One history call per exercise (Hevy allows 1,000 calls per 5 minutes per IP).
  const histories = await Promise.all(
    exercises.map((ex) => hevy.getExerciseHistory(ex.exercise_template_id, { startDate: start, endDate: end }))
  );

  const plans = [];
  let noHistory = 0;
  exercises.forEach((ex, i) => {
    const plan = planFromHistory(ex, histories[i]);
    if (plan) plans.push(plan);
    else noHistory++;
  });
  if (!plans.length) return { routineId, title: routine.title, filled: 0, noHistory };

  const { planned, stats } = await addCoachNotes(env, routine, plans);
  const before = toPutBody(routine);
  const after = applyPlan(before, planned);
  if (JSON.stringify(after) === JSON.stringify(before)) return { routineId, title: routine.title, filled: 0, noHistory };

  await pushChange(env.SPOTTER_KV, userId, { routineId, workoutId: null, kind: 'first-fill', before, after });
  await hevy.updateRoutine(policy, routineId, after);
  console.log(`filled routine ${routineId} from history (${plans.length} exercises, ${noHistory} with no history; notes: ${stats.ai} AI, ${stats.template} template)`);
  return { routineId, title: routine.title, filled: plans.length, noHistory };
}
