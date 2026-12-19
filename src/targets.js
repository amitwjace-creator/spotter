// The math: code decides next session's targets, so the numbers are always explainable.
// First version (Week 1): simple "double progression".
//   - Work in a rep range (default 8 to 12).
//   - If every working set at the top weight reached the top of the range, add weight next
//     time and start again at the bottom of the range.
//   - Otherwise keep the weight and aim for one more rep.
//   - Assisted exercises (title contains "Assisted"): the weight is help, so progress means
//     less weight.
// The coaching note here is a plain template. In Week 2 the AI rewrites it in friendlier words,
// but it only gets these facts to work from.

export const DEFAULT_REP_RANGE = { start: 8, end: 12 };
const WORKING_TYPES = new Set(['normal', 'failure']);

export function roundTo(x, step) {
  return Math.round(x / step) * step;
}

function incrementFor(weightKg) {
  return weightKg < 20 ? 1 : 2.5;
}

export function isAssisted(title) {
  return /assisted/i.test(title ?? '');
}

export function workingSets(sets) {
  return (sets ?? []).filter(
    (s) => WORKING_TYPES.has(s.type ?? s.set_type) && s.weight_kg != null && s.reps != null && s.reps > 0
  );
}

// Epley estimate of a one-rep max. Used only to spot personal records.
export function e1rm(weightKg, reps) {
  return weightKg * (1 + reps / 30);
}

function fmtKg(kg) {
  return `${Number.isInteger(kg) ? kg : kg.toFixed(1)} kg`;
}

// history: rows from GET /v1/exercise_history for this exercise (any date range).
// currentWorkoutId: rows from this workout are ignored when looking for the previous best.
export function planExercise(exercise, history, currentWorkoutId, repRange = DEFAULT_REP_RANGE) {
  const sets = exercise.sets ?? [];
  const work = workingSets(sets);
  const warmups = sets.filter((s) => s.type === 'warmup');
  const assisted = isAssisted(exercise.title);

  // Cardio, timed or bodyweight work: repeat what was done, no weight math.
  if (work.length === 0) {
    return {
      exercise_template_id: exercise.exercise_template_id,
      superset_id: exercise.superset_id ?? null,
      rest_seconds: exercise.rest_seconds ?? 120,
      notes: 'Spotter: same as last time.',
      sets: sets.map((s) => ({
        type: s.type === 'warmup' ? 'warmup' : 'normal',
        weight_kg: s.weight_kg ?? null,
        reps: s.reps ?? null,
        distance_meters: s.distance_meters ?? null,
        duration_seconds: s.duration_seconds ?? null,
        custom_metric: s.custom_metric ?? null,
      })),
      facts: { kind: 'repeat' },
    };
  }

  const topWeight = assisted
    ? Math.min(...work.map((s) => s.weight_kg))
    : Math.max(...work.map((s) => s.weight_kg));
  const atTop = work.filter((s) => s.weight_kg === topWeight);
  const minRepsAtTop = Math.min(...atTop.map((s) => s.reps));
  const hitTop = atTop.every((s) => s.reps >= repRange.end);

  let nextWeight = topWeight;
  let nextReps;
  let decision;
  if (hitTop) {
    const step = incrementFor(topWeight);
    nextWeight = assisted ? Math.max(0, roundTo(topWeight - step, step)) : roundTo(topWeight + step, step);
    nextReps = repRange.start;
    decision = assisted ? 'less_help' : 'add_weight';
  } else {
    nextReps = Math.min(repRange.end, Math.max(repRange.start, minRepsAtTop + 1));
    decision = 'add_rep';
  }

  // Personal record check against earlier workouts only.
  const earlier = workingSets(history).filter((r) => r.workout_id !== currentWorkoutId);
  const bestBefore = earlier.length ? Math.max(...earlier.map((r) => e1rm(r.weight_kg, r.reps))) : null;
  const bestToday = Math.max(...work.map((s) => e1rm(s.weight_kg, s.reps)));
  const isPR = !assisted && bestBefore != null && bestToday > bestBefore + 0.01;

  const doneText = `${fmtKg(topWeight)} × ${atTop.map((s) => s.reps).join(', ')}`;
  const nextText = `${fmtKg(nextWeight)} × ${nextReps}`;
  let note = `Spotter: Today ${doneText}. Next time ${nextText} on each set.`;
  if (isPR) note += ' New best for this exercise.';
  if (decision === 'add_weight') note += ' You hit the top of the range, so the weight goes up.';
  if (decision === 'less_help') note += ' You hit the top of the range, so use less assistance.';

  const warmupWeight = assisted ? null : roundTo(nextWeight * 0.6, incrementFor(nextWeight));
  return {
    exercise_template_id: exercise.exercise_template_id,
    superset_id: exercise.superset_id ?? null,
    rest_seconds: exercise.rest_seconds ?? 120,
    notes: note,
    sets: [
      ...warmups.map(() => ({ type: 'warmup', weight_kg: warmupWeight, reps: 10 })),
      ...work.map(() => ({ type: 'normal', weight_kg: nextWeight, reps: nextReps, rep_range: { ...repRange } })),
    ],
    facts: { kind: 'weighted', decision, topWeight, repsAtTop: atTop.map((s) => s.reps), nextWeight, nextReps, isPR, bestBefore, assisted },
  };
}

// Turns a routine as GET /v1/routines/{id} returns it into a body PUT accepts, keeping
// everything the person set: title, folder, exercise order, rest, notes, supersets, sets.
// This is also the "before" snapshot that undo writes back.
// Hevy shows a routine exercise's notes as pinned notes. GET returns them twice: as
// pinned_notes (one entry per note) and as a plain `notes` string that mirrors them.
// PUT replaces every exercise, and Hevy turns a `notes` string into a fresh pinned note,
// so sending `notes` would squash several pinned notes into one. We therefore send the
// pinned notes themselves, word for word and in order, and leave `notes` out. Hevy still
// gives each one a new id and date on save (the API has no way to keep those), but the
// person's text and the number of notes stay exactly as they were.
function pinnedContents(ex) {
  if (Array.isArray(ex.pinned_notes) && ex.pinned_notes.length) {
    return ex.pinned_notes.map((n) => String(n?.content ?? '')).filter((c) => c.trim());
  }
  return null;
}

export function toPutBody(routine) {
  return {
    title: routine.title,
    folder_id: routine.folder_id ?? null,
    exercises: (routine.exercises ?? [])
      .slice()
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .map((ex) => {
        const pinned = pinnedContents(ex);
        const noteField = pinned
          ? { pinned_notes: pinned.map((content) => ({ content })) }
          : ex.notes
            ? { notes: ex.notes } // a plain note with no pinned copy: send it back unchanged
            : { pinned_notes: [] };
        return {
          exercise_template_id: ex.exercise_template_id,
          superset_id: ex.superset_id ?? null,
          rest_seconds: ex.rest_seconds ?? null,
          ...noteField,
          sets: (ex.sets ?? [])
            .slice()
            .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
            .map((st) => ({
              type: st.type,
              weight_kg: st.weight_kg ?? null,
              reps: st.reps ?? null,
              distance_meters: st.distance_meters ?? null,
              duration_seconds: st.duration_seconds ?? null,
              custom_metric: st.custom_metric ?? null,
              ...(st.rep_range ? { rep_range: { start: st.rep_range.start, end: st.rep_range.end } } : {}),
            })),
        };
      }),
  };
}

const isSpotterLine = (line) => line.trim().startsWith('Spotter:');

// Keeps the person's own note lines and replaces only the line Spotter wrote last time.
export function mergeNote(existing, spotterLine) {
  const own = String(existing ?? '')
    .split('\n')
    .filter((line) => line.trim() && !isSpotterLine(line));
  return [...own, spotterLine].join('\n');
}

// The same rule for pinned notes: every note of the person's stays, in order and word for
// word. Spotter's own note (any line starting "Spotter:") is replaced by today's, and no
// other note is added. A note that mixes the person's lines with an old Spotter line keeps
// the person's lines.
export function mergePinnedNotes(existing, spotterLine) {
  const own = [];
  for (const n of existing ?? []) {
    const content = String(n?.content ?? '');
    const kept = content.split('\n').filter((line) => !isSpotterLine(line)).join('\n').trim();
    if (!content.split('\n').some(isSpotterLine)) own.push({ content });
    else if (kept) own.push({ content: kept });
  }
  return [...own, { content: spotterLine }];
}

// Writes Spotter's note into the routine the workout came from. Only Spotter's own note on the
// exercises in the plan changes; the note says the suggested next weight and reps in words.
// The sets (weights, reps, set count, rep ranges) are never changed: the person decides those.
// Everything else stays as it was too: exercise order, rest times, the person's notes,
// exercises skipped today, title, folder.
export function applyPlan(beforeBody, planned) {
  const byTemplate = new Map(planned.map((p) => [p.exercise_template_id, p]));
  const used = new Set();
  return {
    ...beforeBody,
    exercises: beforeBody.exercises.map((ex) => {
      const p = byTemplate.get(ex.exercise_template_id);
      if (!p || used.has(ex.exercise_template_id)) return ex;
      used.add(ex.exercise_template_id);
      if ('notes' in ex) return { ...ex, notes: mergeNote(ex.notes, p.notes) };
      return { ...ex, pinned_notes: mergePinnedNotes(ex.pinned_notes, p.notes) };
    }),
  };
}

// ---- First fill: targets from the person's history, before their first workout with Spotter ----
//
// history: rows from GET /v1/exercise_history/{templateId}, one per set, with workout_id,
// workout_start_time, set_type, weight_kg, reps, distance_meters, duration_seconds.
// Takes the most recent session of this exercise and plans from it exactly as after a workout,
// with the personal-record check against the sessions before it. Returns null when there is
// no history, so the exercise is left as it is.
export function planFromHistory(routineExercise, history) {
  const rows = (history ?? []).filter((r) => r && r.workout_id);
  if (!rows.length) return null;
  const sessions = new Map();
  for (const r of rows) {
    if (!sessions.has(r.workout_id)) sessions.set(r.workout_id, { start: r.workout_start_time ?? '', rows: [] });
    sessions.get(r.workout_id).rows.push(r);
  }
  const [lastId, last] = [...sessions.entries()].sort((a, b) => String(b[1].start).localeCompare(String(a[1].start)))[0];
  const exercise = {
    title: routineExercise.title,
    exercise_template_id: routineExercise.exercise_template_id,
    superset_id: routineExercise.superset_id ?? null,
    rest_seconds: routineExercise.rest_seconds ?? null,
    sets: last.rows.map((r) => ({
      type: r.set_type ?? r.type ?? 'normal',
      weight_kg: r.weight_kg ?? null,
      reps: r.reps ?? null,
      distance_meters: r.distance_meters ?? null,
      duration_seconds: r.duration_seconds ?? null,
      custom_metric: r.custom_metric ?? null,
    })),
  };
  const plan = planExercise(exercise, rows, lastId);
  const facts = { ...plan.facts, source: 'history', sessions: sessions.size };
  const notes = plan.facts.kind === 'weighted'
    ? plan.notes.replace(/^Spotter: Today /, 'Spotter: From your history, last session ').replace(' New best for this exercise.', ' That was a new best.')
    : 'Spotter: From your history, same as your last session.';
  return { ...plan, notes, facts };
}
