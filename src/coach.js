// Week 2: friendlier coaching notes, written by a small model on Cloudflare Workers AI.
//
// The split of work stays the same as Week 1:
//   - targets.js (code) decides every weight and rep. The AI never sees a way to change them.
//   - This file only asks the AI to reword the note from those numbers.
//
// Every AI note is checked before use. If the AI is missing, slow, fails, or writes something
// that doesn't pass the checks (wrong or extra numbers, too long, links, several lines), Spotter
// keeps the plain template note from targets.js. So a workout is never lost because of the AI.
//
// Model: IBM Granite 4.0 H Micro on Workers AI (checked Dec 18, 2026 on
// developers.cloudflare.com/workers-ai): not deprecated, listed with zero data retention,
// and covered by the free 10,000 Neurons a day. One note costs well under 1 Neuron.
// Cloudflare's "Your Data and Workers AI" page says it does not use Customer Content to train
// AI models and processes it only as long as needed to provide the service.

export const DEFAULT_MODEL = '@cf/ibm-granite/granite-4.0-h-micro';
export const AI_TIMEOUT_MS = 6000;
export const MAX_NOTE_CHARS = 220;

const SYSTEM_PROMPT = [
  'You are Spotter, a friendly strength coach who leaves a short note on each exercise in a workout app.',
  'Write exactly two short sentences, at most 35 words in total.',
  'Sentence one: what happened today, in plain words, like a coach talking to the lifter.',
  'Sentence two: what to do next time, with the next weight and reps. When the weight goes up or the help goes down, say why.',
  'Match your praise to the "How it went" line. If it says the lifter is not at the top of the range yet, encourage them but do not say they nailed, crushed, smashed, mastered or outgrew anything.',
  'If the facts give a "Last session" line instead of "Today", the note is written from the lifter\'s workout history before their next workout: start with "From your history," and talk about their last session, never about "today".',
  'Only say what the facts say. Do not claim they added reps, improved or did more than before, because the facts do not compare sessions.',
  'Use only the numbers given, exactly as given. Never add, round or change a number.',
  'Do not list every set. Do not use the × sign. No emoji, hashtags or links.',
  'Do not mention pain, injury, diet, sleep or medical topics.',
  'Start with "Spotter:" and reply with the note only.',
].join(' ');

function fmtNum(n) {
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2)));
}

function joinAnd(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

// How today went, decided by code from the numbers, so the AI's praise can't outrun the facts.
//   top     every set at the top weight reached the top of the rep range (weight goes up)
//   inside  every set was inside the range, but not all at the top yet
//   below   at least one set fell short of the bottom of the range
export function outcomeOf(plan) {
  const f = plan.facts;
  if (f.decision === 'add_weight' || f.decision === 'less_help') return 'top';
  const range = repRangeOf(plan);
  return Math.min(...f.repsAtTop) < range.start ? 'below' : 'inside';
}

function repRangeOf(plan) {
  return plan.sets.find((s) => s.rep_range)?.rep_range ?? { start: 8, end: 12 };
}

const HOW_IT_WENT = {
  top: 'How it went: every set reached the top of the range. Real progress, praise it.',
  inside: 'How it went: every set was inside the range, but not all at the top yet. Steady work, not a breakthrough.',
  below: 'How it went: at least one set fell short of the bottom of the range. Not there yet: be encouraging, not congratulating.',
};

// The facts the AI may use, as plain sentences. No names, ids or account details.
// The template note is not included: small models copy its terse layout.
export function buildPrompt(exerciseTitle, plan) {
  const f = plan.facts;
  const unit = f.assisted ? 'kg of assistance' : 'kg';
  const range = repRangeOf(plan);
  const lines = [
    `Exercise: ${exerciseTitle}`,
    `Rep range: ${fmtNum(range.start)} to ${fmtNum(range.end)} reps`,
    f.source === 'history'
      ? `Last session (from their workout history, not today): ${fmtNum(f.topWeight)} ${unit}, sets of ${joinAnd(f.repsAtTop.map(fmtNum))} reps`
      : `Today: ${fmtNum(f.topWeight)} ${unit}, sets of ${joinAnd(f.repsAtTop.map(fmtNum))} reps`,
    HOW_IT_WENT[outcomeOf(plan)],
    `Next time: ${fmtNum(f.nextWeight)} ${unit} for ${fmtNum(f.nextReps)} reps on each set`,
  ];
  if (f.decision === 'add_weight') lines.push('Why: every set reached the top of the rep range, so the weight goes up and the reps start again at the bottom of the range.');
  if (f.decision === 'less_help') lines.push('Why: every set reached the top of the rep range, so use less assistance (this is an assisted exercise).');
  if (f.decision === 'add_rep') lines.push('Why: not every set reached the top of the range yet, so keep the weight and add a rep.');
  if (f.isPR) lines.push(f.source === 'history' ? 'Their last session was a new personal best for this exercise.' : 'This was a new personal best for this exercise.');
  if (f.source === 'history' && f.sessions > 1) lines.push(`Sessions of this exercise in their recent history: ${fmtNum(f.sessions)}`);
  return lines.join('\n');
}

// Worked examples shown to the model before the real exercise (few-shot). Each answer uses
// only its own numbers; a test checks every example passes checkNote.
const ex = (decision, topWeight, repsAtTop, nextWeight, nextReps, extra = {}) => ({
  facts: { kind: 'weighted', decision, topWeight, repsAtTop, nextWeight, nextReps, isPR: false, assisted: false, ...extra },
  sets: repsAtTop.map(() => ({ type: 'normal', weight_kg: nextWeight, reps: nextReps, rep_range: { start: 8, end: 12 } })),
  notes: '',
});
export const EXAMPLES = [
  {
    title: 'Bench Press (Barbell)',
    plan: ex('add_rep', 60, [10, 9, 8], 60, 9),
    note: 'Spotter: Solid work at 60 kg, and the last set got tough. Stay at 60 kg next time and aim for 9 reps on every set.',
  },
  {
    title: 'Seated Row (Cable)',
    plan: ex('add_rep', 45, [8, 7, 6], 45, 8),
    note: 'Spotter: Good effort at 45 kg, though the later sets dropped below 8 reps. Keep 45 kg next time and aim for 8 reps on every set.',
  },
  {
    title: 'Lateral Raise (Dumbbell)',
    plan: ex('add_weight', 10, [12, 12, 12], 11, 8),
    note: 'Spotter: Great work, you hit 12 reps on every set at 10 kg. Move up to 11 kg next time and start again at 8 reps.',
  },
  {
    title: 'Lat Pulldown (Cable)',
    plan: ex('add_weight', 50, [12, 12], 52.5, 8),
    note: 'Spotter: You reached 12 reps on both sets at 50 kg, so you are ready for more. Go up to 52.5 kg next time and aim for 8 reps.',
  },
  {
    title: 'Pull Up (Assisted)',
    plan: ex('less_help', 40, [12, 12], 37.5, 8, { assisted: true }),
    note: 'Spotter: Every set reached 12 reps with 40 kg of help. Drop the assistance to 37.5 kg next time and aim for 8 reps.',
  },
  {
    title: 'Romanian Deadlift (Barbell)',
    plan: ex('add_rep', 70, [10, 10, 9], 70, 10, { source: 'history', sessions: 5 }),
    note: 'Spotter: From your history, your last session had 70 kg moving well, with one set just short of 10 reps. Keep 70 kg next time and aim for 10 reps on every set.',
  },
  {
    title: 'Leg Press (Machine)',
    plan: ex('add_rep', 120, [11, 10], 120, 11, { isPR: true }),
    note: 'Spotter: That is a new best on the leg press, great session. Keep 120 kg next time and push for 11 reps per set.',
  },
];

function messagesFor(exerciseTitle, plan) {
  const shots = EXAMPLES.flatMap((e) => [
    { role: 'user', content: buildPrompt(e.title, e.plan) },
    { role: 'assistant', content: e.note },
  ]);
  return [{ role: 'system', content: SYSTEM_PROMPT }, ...shots, { role: 'user', content: buildPrompt(exerciseTitle, plan) }];
}

// Every number the note is allowed to contain.
function allowedNumbers(plan, exerciseTitle) {
  const f = plan.facts;
  const set = new Set([f.topWeight, f.nextWeight, f.nextReps, ...f.repsAtTop]);
  if (f.source === 'history' && f.sessions > 1) set.add(f.sessions);
  const range = plan.sets.find((s) => s.rep_range)?.rep_range;
  if (range) { set.add(range.start); set.add(range.end); }
  set.add(plan.sets.filter((s) => s.type === 'normal').length);
  // Numbers in the exercise's own name (say "45° Incline") may be repeated.
  for (const m of String(exerciseTitle ?? '').match(/\d+(?:\.\d+)?/g) ?? []) set.add(Number(m));
  return [...set].filter((n) => typeof n === 'number' && Number.isFinite(n));
}

function textOf(result) {
  if (typeof result === 'string') return result;
  if (typeof result?.response === 'string') return result.response;
  const choice = result?.choices?.[0];
  if (typeof choice?.message?.content === 'string') return choice.message.content;
  if (typeof choice?.text === 'string') return choice.text;
  return null;
}

export { messagesFor };

// Praise that only fits when every set reached the top of the range (the weight goes up).
// Anywhere else it would tell the lifter something untrue, so the template note is used.
const OVERCLAIM = /\b(nail(ed|ing)?|crush(ed|ing)?|smash(ed|ing)?|master(ed)?|perfect(ly)?|flawless|outgr[eo]w\w*|grew|maxed|killed it|dominat\w*|ready for more|ready to move up|new heights|new level|amazing|incredible|impressive|excellent|outstanding|superb|stellar|phenomenal|awesome|on fire|beast)\b/i;
// Claims that compare with an earlier session. The facts never compare sessions, so these are guesses.
const COMPARES = /\b(added|adding|more|extra) (a |some |more )?reps?\b|\bmore than (last|before)\b|\bimprov\w*|\bup from\b|\bbetter than\b/i;
// Phrases the small model produced that read badly in any case.
const AWKWARD = /\bso you grew\b|\byou grew\b|\bgrow(n)? (out|into)\b/i;

// Makes a history note start "Spotter: From your history, ...", so it can't be mistaken for
// a note about a workout they just did.
function historyLead(note) {
  const body = note.replace(/^Spotter: /, '');
  if (/^from your (workout )?history\b/i.test(body)) return `Spotter: ${body}`;
  if (/^your last session\b/i.test(body)) return `Spotter: From your history, y${body.slice(1)}`;
  return `Spotter: From your history: ${body}`;
}

// Cleans the AI's answer and returns it, or null if it can't be trusted.
export function checkNote(raw, plan, exerciseTitle = '') {
  if (typeof raw !== 'string') return null;
  let note = raw.trim().replace(/^["'`]+|["'`]+$/g, '').trim();
  if (!note || /[\r\n]/.test(note)) return null;
  note = note.replace(/^spotter\s*:\s*/i, '');
  note = `Spotter: ${note}`;
  if (note.length > MAX_NOTE_CHARS) return null;
  if (/https?:|www\.|<|>|\*\*|#/i.test(note)) return null;
  if (AWKWARD.test(note)) return null;
  if (outcomeOf(plan) !== 'top' && OVERCLAIM.test(note)) return null;
  if (COMPARES.test(note)) return null;
  if (plan.facts.source === 'history') {
    // A note written from history before the next workout must not talk about "today",
    // and must say plainly that it comes from their history.
    if (/\btoday\b|\btonight\b|\bthis session\b/i.test(note)) return null;
    note = historyLead(note);
    if (note.length > MAX_NOTE_CHARS) return null;
  }

  // The numbers must be the code's numbers: the next weight and reps must appear, and no
  // number may appear that the code didn't compute.
  const nums = (note.match(/\d+(?:[.,]\d+)?/g) ?? []).map((s) => Number(s.replace(',', '.')));
  const allowed = allowedNumbers(plan, exerciseTitle);
  const ok = (n) => allowed.some((a) => Math.abs(a - n) < 0.001);
  if (!nums.every(ok)) return null;
  const has = (n) => nums.some((x) => Math.abs(x - n) < 0.001);
  if (!has(plan.facts.nextWeight) || !has(plan.facts.nextReps)) return null;
  return note;
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`AI timed out after ${ms} ms`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

async function aiNote(env, exerciseTitle, plan, timeoutMs) {
  const result = await withTimeout(
    env.AI.run(env.AI_MODEL || DEFAULT_MODEL, {
      messages: messagesFor(exerciseTitle, plan),
      max_tokens: 100,
      temperature: 0.5,
    }),
    timeoutMs
  );
  return checkNote(textOf(result), plan, exerciseTitle);
}

// Returns the plans with AI-written notes where the AI gave a good one, and the template
// note everywhere else. Never throws. Targets (sets, weights, reps) are never touched.
export async function addCoachNotes(env, workout, planned, { timeoutMs = AI_TIMEOUT_MS } = {}) {
  const stats = { ai: 0, template: 0 };
  if (!env?.AI || typeof env.AI.run !== 'function' || env.AI_NOTES === 'off') {
    stats.template = planned.length;
    return { planned, stats };
  }
  const titles = new Map((workout.exercises ?? []).map((ex) => [ex.exercise_template_id, ex.title]));
  const out = await Promise.all(
    planned.map(async (plan) => {
      if (plan.facts?.kind !== 'weighted') { stats.template++; return plan; }
      try {
        const note = await aiNote(env, titles.get(plan.exercise_template_id) ?? 'Exercise', plan, timeoutMs);
        if (note) { stats.ai++; return { ...plan, notes: note }; }
      } catch (err) {
        console.log(`AI note skipped: ${err.message || err}`);
      }
      stats.template++;
      return plan;
    })
  );
  return { planned: out, stats };
}
