// Run with: npm test   (Node 22+, no extra packages needed)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

import { planExercise, toPutBody, applyPlan, mergeNote, mergePinnedNotes } from '../src/targets.js';
import { verifySignature, handleWebhook, processWorkout } from '../src/webhook.js';
import { undoLastChange } from '../src/undo.js';
import { makeClient } from '../src/hevy.js';
import { makePolicy } from '../src/policy.js';
import { saveUser, getChanges, savePicks, getPicks } from '../src/store.js';
import { addCoachNotes, checkNote, buildPrompt, messagesFor, EXAMPLES, DEFAULT_MODEL } from '../src/coach.js';
import worker from '../src/index.js';

// ---- fakes ----
function fakeKV() {
  const m = new Map();
  return {
    m,
    async get(k) { return m.has(k) ? m.get(k) : null; },
    async put(k, v) { m.set(k, v); },
    async delete(k) { m.delete(k); },
  };
}

const SECRET = 'test-secret';
const sign = (body) => 'sha256=' + createHmac('sha256', SECRET).update(body).digest('hex');

// A workout shaped like a real one from the Hevy API.
const WORKOUT = {
  id: 'w-1',
  title: 'Push T/A',
  routine_id: null,
  start_time: '2026-10-26T04:23:15+00:00',
  exercises: [
    { index: 0, title: 'Walking', exercise_template_id: '33EDD7DB', superset_id: null,
      sets: [{ index: 0, type: 'normal', weight_kg: null, reps: null, distance_meters: 1200, duration_seconds: 300 }] },
    { index: 1, title: 'Chest Press (Machine)', exercise_template_id: '7EB3F7C3', superset_id: null,
      sets: [
        { type: 'normal', weight_kg: 30, reps: 8 },
        { type: 'normal', weight_kg: 30, reps: 8 },
        { type: 'normal', weight_kg: 30, reps: 4 },
      ] },
    { index: 2, title: 'Lateral Raise (Machine)', exercise_template_id: 'D5D0354D', superset_id: null,
      sets: [
        { type: 'warmup', weight_kg: 10, reps: 10 },
        { type: 'normal', weight_kg: 18, reps: 14 },
        { type: 'normal', weight_kg: 18, reps: 12 },
      ] },
    { index: 3, title: 'Triceps Dip (Assisted)', exercise_template_id: '4B4BF8C2', superset_id: null,
      sets: [{ type: 'normal', weight_kg: 60, reps: 12 }, { type: 'normal', weight_kg: 60, reps: 13 }] },
  ],
};

// ---- targets ----
test('keeps weight and adds a rep when the top of the range was not reached', () => {
  const p = planExercise(WORKOUT.exercises[1], [], 'w-1');
  assert.equal(p.facts.decision, 'add_rep');
  assert.equal(p.facts.nextWeight, 30);
  assert.equal(p.facts.nextReps, 8); // weakest set was 4, so 5, but never below the bottom of the range (8)
  assert.equal(p.sets.length, 3);
});

test('adds weight when every top set reached 12 reps, keeps warm-ups', () => {
  const p = planExercise(WORKOUT.exercises[2], [], 'w-1');
  assert.equal(p.facts.decision, 'add_weight');
  assert.equal(p.facts.nextWeight, 19); // under 20 kg the step is 1 kg
  assert.equal(p.sets[0].type, 'warmup');
  assert.equal(p.sets.filter((s) => s.type === 'normal').length, 2);
});

test('assisted exercises progress by using less help', () => {
  const p = planExercise(WORKOUT.exercises[3], [], 'w-1');
  assert.equal(p.facts.decision, 'less_help');
  assert.equal(p.facts.nextWeight, 57.5);
  assert.equal(p.facts.isPR, false);
});

test('spots a personal record against earlier workouts only', () => {
  const hist = [
    { workout_id: 'old', weight_kg: 25, reps: 8, set_type: 'normal' },
    { workout_id: 'w-1', weight_kg: 30, reps: 8, set_type: 'normal' },
  ];
  assert.equal(planExercise(WORKOUT.exercises[1], hist, 'w-1').facts.isPR, true);
});

test('cardio is repeated without weight math', () => {
  const p = planExercise(WORKOUT.exercises[0], [], 'w-1');
  assert.equal(p.facts.kind, 'repeat');
  assert.equal(p.sets[0].duration_seconds, 300);
});

const LOWER = 'routine-lower', UPPER = 'routine-upper', DEMO = 'routine-demo';

// A routine as GET /v1/routines/{id} returns it.
function routine(id, title) {
  return {
    id, title, folder_id: 4370410, updated_at: 'x', created_at: 'x',
    exercises: [
      // Two pinned notes: the person's own, and Spotter's from last time.
      { index: 0, title: 'Chest Press (Machine)', exercise_template_id: '7EB3F7C3', superset_id: null, rest_seconds: 90,
        notes: 'Seat on 4\nSpotter: old note',
        pinned_notes: [
          { id: 'p-1', content: 'Seat on 4', created_at: '2026-12-01T10:00:00Z' },
          { id: 'p-2', content: 'Spotter: old note', created_at: '2026-12-01T10:00:00Z' },
        ],
        sets: [{ index: 0, type: 'normal', weight_kg: 25, reps: 10 }] },
      { index: 1, title: 'Leg Press', exercise_template_id: 'LEGPRESS', superset_id: null, rest_seconds: 120,
        notes: null, pinned_notes: [], sets: [{ index: 0, type: 'normal', weight_kg: 100, reps: 10 }] },
      // Not trained today, with two pinned notes of the person's own.
      { index: 2, title: 'Lat Pulldown', exercise_template_id: 'LATPULL', superset_id: null, rest_seconds: 90,
        notes: 'Grip wide\nSlow negatives',
        pinned_notes: [
          { id: 'p-3', content: 'Grip wide', created_at: '2026-11-01T10:00:00Z' },
          { id: 'p-4', content: 'Slow negatives', created_at: '2026-11-02T10:00:00Z' },
        ],
        sets: [{ index: 0, type: 'normal', weight_kg: 50, reps: 10 }] },
    ],
  };
}

function fakeHevy({ routines = {}, workoutRoutineId = DEMO, history = null } = {}) {
  const calls = [];
  const store = Object.fromEntries(Object.entries(routines).map(([k, v]) => [k, structuredClone(v)]));
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method || 'GET';
    calls.push(`${method} ${u.pathname}`);
    const json = (status, obj) => new Response(JSON.stringify(obj), { status });
    if (u.hostname === 'hevy.com' && u.pathname === '/api/token') {
      return json(200, { access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 });
    }
    if (method === 'GET' && u.pathname === '/v1/workouts/w-1') return json(200, { ...WORKOUT, routine_id: workoutRoutineId });
    if (method === 'GET' && u.pathname.startsWith('/v1/exercise_history/')) {
      const id = u.pathname.split('/').pop();
      const rows = history ? (history[id] ?? []) : id === '7EB3F7C3' ? [{ workout_id: 'old', weight_kg: 25, reps: 8, set_type: 'normal' }] : [];
      return json(200, { exercise_history: rows });
    }
    if (method === 'GET' && u.pathname === '/v1/routines') {
      const list = Object.values(store);
      const page = Number(u.searchParams.get('page')), size = Number(u.searchParams.get('pageSize'));
      const pageCount = Math.max(1, Math.ceil(list.length / size));
      if (page > pageCount) return json(404, { error: 'Page not found' });
      return json(200, { page, page_count: pageCount, routines: list.slice((page - 1) * size, page * size) });
    }
    const m = u.pathname.match(/^\/v1\/routines\/(.+)$/);
    if (m && method === 'GET') return store[m[1]] ? json(200, { routine: store[m[1]] }) : json(404, { error: 'not found' });
    if (m && method === 'PUT') {
      if (!store[m[1]]) return json(404, { error: 'not found' });
      const body = JSON.parse(init.body).routine;
      // Mimic Hevy: the stored routine gets indexes back.
      // Mimic Hevy: indexes come back, every pinned note is made again with a new id and
      // date, a `notes` string becomes a new pinned note, and GET mirrors them into `notes`.
      store[m[1]] = {
        id: m[1], ...body,
        exercises: body.exercises.map((e, i) => {
          const texts = [...(e.pinned_notes ?? []).map((n) => n.content), ...(e.notes ? [e.notes] : [])];
          const { notes, ...rest } = e;
          return {
            index: i, ...rest,
            notes: texts.length ? texts.join('\n') : null,
            pinned_notes: texts.map((content, k) => ({ id: `new-${i}-${k}`, content, created_at: 'now' })),
            sets: e.sets.map((st, j) => ({ index: j, ...st })),
          };
        }),
      };
      return json(200, { routine: store[m[1]] });
    }
    return json(500, { error: `unexpected ${method} ${u.pathname}` });
  };
  return { fetchImpl, calls, store };
}

async function makeEnv({ expiresAt = Date.now() + 3600e3, allowlist, protectedIds = `${LOWER},${UPPER}`, picks = [LOWER, UPPER, DEMO, 'other-routine'] } = {}) {
  const env = {
    SPOTTER_KV: fakeKV(), HEVY_CLIENT_ID: 'cid', HEVY_CLIENT_SECRET: SECRET,
    PROTECTED_ROUTINE_IDS: protectedIds,
    ...(allowlist ? { WRITE_ALLOWLIST: JSON.stringify(allowlist) } : {}),
  };
  await saveUser(env.SPOTTER_KV, 'u-1', { accessToken: 'a', refreshToken: 'r', expiresAt, username: 'tester' });
  if (picks) await savePicks(env.SPOTTER_KV, 'u-1', picks);
  return env;
}

const ALL = { [LOWER]: routine(LOWER, 'Lower'), [UPPER]: routine(UPPER, 'Upper'), [DEMO]: routine(DEMO, 'Upper (Spotter demo)') };

// ---- writing into the routine ----
test('notes keep the person\'s own lines and replace only the Spotter line', () => {
  assert.equal(mergeNote('Seat on 4\nSpotter: old', 'Spotter: new'), 'Seat on 4\nSpotter: new');
  assert.equal(mergeNote(null, 'Spotter: new'), 'Spotter: new');
});

test('only exercises done today change; order, rest, title and folder stay', () => {
  const before = toPutBody(routine(DEMO, 'Upper (Spotter demo)'));
  const after = applyPlan(before, WORKOUT.exercises.map((e) => planExercise(e, [], 'w-1')));
  assert.equal(after.title, before.title);
  assert.equal(after.folder_id, 4370410);
  assert.equal(after.exercises[0].rest_seconds, 90);
  assert.deepEqual(after.exercises[0].sets, before.exercises[0].sets); // sets are the person's: never changed
  assert.equal(after.exercises[0].pinned_notes.length, 2);
  assert.equal(after.exercises[0].pinned_notes[0].content, 'Seat on 4');
  assert.match(after.exercises[0].pinned_notes[1].content, /^Spotter: Today 30 kg/);
  assert.ok(!('notes' in after.exercises[0])); // never sent as a plain note
  assert.deepEqual(after.exercises[1], before.exercises[1]); // leg press not done today: untouched
  assert.deepEqual(after.exercises[2], before.exercises[2]);
});

test('pinned notes: the person\'s notes stay word for word, only Spotter\'s own is replaced', () => {
  assert.deepEqual(
    mergePinnedNotes([{ content: 'Seat on 4' }, { content: 'Spotter: old' }], 'Spotter: new'),
    [{ content: 'Seat on 4' }, { content: 'Spotter: new' }],
  );
  // An old note that mixed their line with a Spotter line keeps their line.
  assert.deepEqual(mergePinnedNotes([{ content: 'Seat on 4\nSpotter: old' }], 'Spotter: new'),
    [{ content: 'Seat on 4' }, { content: 'Spotter: new' }]);
  assert.deepEqual(mergePinnedNotes([], 'Spotter: new'), [{ content: 'Spotter: new' }]);
});

test('after a save, no new pinned notes appear and nobody\'s note text changes', async () => {
  const env = await makeEnv();
  const { fetchImpl, store } = fakeHevy({ routines: ALL, workoutRoutineId: DEMO });
  await processWorkout(env, 'u-1', 'w-1', fetchImpl);
  const texts = (ex) => ex.pinned_notes.map((n) => n.content);
  const [chest, leg, lat] = store[DEMO].exercises;
  assert.deepEqual(texts(lat), ['Grip wide', 'Slow negatives']); // untouched exercise: same notes, same count
  assert.deepEqual(texts(leg), []); // no note before, none created
  assert.equal(texts(chest).length, 2); // their note + one Spotter note, not three
  assert.equal(texts(chest)[0], 'Seat on 4');
});

test('a workout from an allowed routine updates that routine and snapshots it first', async () => {
  const env = await makeEnv();
  const { fetchImpl, store } = fakeHevy({ routines: ALL, workoutRoutineId: DEMO });
  const r = await processWorkout(env, 'u-1', 'w-1', fetchImpl);
  assert.equal(r.updated, DEMO);
  assert.match(store[DEMO].exercises[0].pinned_notes.at(-1).content, /Next time 30 kg/); // the suggestion is in the note
  assert.deepEqual(toPutBody(store[DEMO]).exercises.map((e) => e.sets), toPutBody(ALL[DEMO]).exercises.map((e) => e.sets)); // sets untouched
  const changes = await getChanges(env.SPOTTER_KV, 'u-1');
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0].before, toPutBody(ALL[DEMO]));
});

test('undo puts the routine back exactly as it was', async () => {
  const env = await makeEnv();
  const { fetchImpl, store } = fakeHevy({ routines: ALL, workoutRoutineId: DEMO });
  await processWorkout(env, 'u-1', 'w-1', fetchImpl);
  const u = await undoLastChange(env, 'u-1', fetchImpl);
  assert.equal(u.undone, DEMO);
  assert.deepEqual(toPutBody(store[DEMO]), toPutBody(ALL[DEMO]));
  assert.equal((await getChanges(env.SPOTTER_KV, 'u-1')).length, 0);
  assert.equal((await undoLastChange(env, 'u-1', fetchImpl)).reason, 'nothing-to-undo');
});

// ---- safety ----
for (const [name, id] of [['Lower', LOWER], ['Upper', UPPER]]) {
  test(`protected routine ${name} is never written, even with no allow-list`, async () => {
    const env = await makeEnv();
    const { fetchImpl, calls, store } = fakeHevy({ routines: ALL, workoutRoutineId: id });
    const r = await processWorkout(env, 'u-1', 'w-1', fetchImpl);
    assert.equal(r.skipped, 'not-allowed');
    assert.ok(!calls.some((c) => c.startsWith('PUT')));
    assert.ok(!calls.some((c) => c.startsWith('GET /v1/exercise_history'))); // stops before extra calls
    assert.deepEqual(store[id], ALL[id]);
  });
}

test('an allow-listed account can only be written to on its listed routines', async () => {
  const OTHER = 'other-routine';
  const env = await makeEnv({ allowlist: { 'u-1': [DEMO] }, protectedIds: '' });
  const { fetchImpl, calls } = fakeHevy({ routines: { ...ALL, [OTHER]: routine(OTHER, 'Push') }, workoutRoutineId: OTHER });
  assert.equal((await processWorkout(env, 'u-1', 'w-1', fetchImpl)).skipped, 'not-allowed');
  assert.ok(!calls.some((c) => c.startsWith('PUT')));
});

test('other accounts are not limited by someone else\'s allow-list', () => {
  const env = { WRITE_ALLOWLIST: JSON.stringify({ 'u-1': [DEMO] }), PROTECTED_ROUTINE_IDS: '' };
  assert.equal(makePolicy(env, 'judge').canWrite('judge-routine'), true);
  assert.equal(makePolicy(env, 'u-1').canWrite('judge-routine'), false);
});

test('a workout not started from a routine changes nothing', async () => {
  const env = await makeEnv();
  const { fetchImpl, calls } = fakeHevy({ routines: ALL, workoutRoutineId: null });
  assert.equal((await processWorkout(env, 'u-1', 'w-1', fetchImpl)).skipped, 'no-routine');
  assert.ok(!calls.some((c) => c.startsWith('PUT')));
});

test('the client itself refuses a write the policy does not allow', async () => {
  const { fetchImpl, calls } = fakeHevy({ routines: ALL });
  const hevy = makeClient('t', fetchImpl);
  const policy = makePolicy({ PROTECTED_ROUTINE_IDS: UPPER }, 'u-1');
  await assert.rejects(() => hevy.updateRoutine(policy, UPPER, { title: 'x', exercises: [] }), /protected/);
  assert.deepEqual(calls, []); // nothing was sent to Hevy
});

// ---- webhook ----
test('signature check matches the method in Hevy docs', async () => {
  const body = '{"type":"workout.created","workoutId":"w-1","userId":"u-1"}';
  assert.equal(await verifySignature(SECRET, body, sign(body)), true);
  assert.equal(await verifySignature(SECRET, body, sign(body + ' ')), false);
  assert.equal(await verifySignature(SECRET, body, null), false);
});

test('webhook: bad signature is rejected, good one answers 200 at once and dedupes', async () => {
  const env = await makeEnv();
  const body = '{"type":"workout.created","workoutId":"w-9","userId":"nobody"}';
  const req = (sig) => new Request('https://x/hevy-webhook', { method: 'POST', body, headers: { 'Hevy-Signature': sig } });
  const waits = [];
  const ctx = { waitUntil: (p) => waits.push(p) };
  assert.equal((await handleWebhook(req('sha256=00'), env, ctx)).status, 401);
  assert.equal((await handleWebhook(req(sign(body)), env, ctx)).status, 200);
  assert.equal((await handleWebhook(req(sign(body)), env, ctx)).status, 200);
  assert.equal(waits.length, 1); // second delivery of the same workout did no work
  await Promise.all(waits);
});

test('an expired access token is refreshed and the new refresh token saved first', async () => {
  const env = await makeEnv({ expiresAt: Date.now() - 1000 });
  const { fetchImpl, calls } = fakeHevy({ routines: ALL });
  await processWorkout(env, 'u-1', 'w-1', fetchImpl);
  assert.equal(calls[0], 'POST /api/token');
  assert.equal(JSON.parse(env.SPOTTER_KV.m.get('user:u-1')).refreshToken, 'new-refresh');
});

// ---- Week 2: AI wording (Workers AI is mocked; no network) ----
const planAll = () => WORKOUT.exercises.map((e) => planExercise(e, [], 'w-1'));

// A fake env.AI that answers like Workers AI ({ response }) and records each call.
function fakeAI(answer) {
  const calls = [];
  return {
    calls,
    async run(model, input) {
      calls.push({ model, input });
      const user = input.messages.filter((m) => m.role === 'user').at(-1).content; // the real exercise comes last
      const [, w, r] = user.match(/Next time: ([\d.]+) kg(?: of assistance)? for (\d+) reps/);
      return answer ? answer({ w, r, user }) : { response: `Spotter: Solid work. Go for ${w} kg × ${r} next time.` };
    },
  };
}

test('AI note: good wording is used, "Spotter:" is added if missing, targets never change', async () => {
  const computed = planAll();
  const ai = fakeAI(({ w, r }) => ({ response: `Nice session! Next time try ${w} kg for ${r} reps.` }));
  const { planned, stats } = await addCoachNotes({ AI: ai }, WORKOUT, computed);
  assert.equal(stats.ai, 3); // three weighted exercises
  assert.equal(stats.template, 1); // walking: no AI
  assert.equal(ai.calls.length, 3);
  assert.equal(ai.calls[0].model, DEFAULT_MODEL);
  assert.equal(planned[1].notes, 'Spotter: Nice session! Next time try 30 kg for 8 reps.');
  planned.forEach((p, i) => {
    assert.deepEqual(p.sets, computed[i].sets); // weights and reps exactly as the code chose
    assert.deepEqual(p.facts, computed[i].facts);
  });
  assert.equal(planned[0].notes, 'Spotter: same as last time.');
});

test('AI note: changed or invented numbers, links and long or multi-line text fall back to the template', () => {
  const p = planAll()[1]; // chest press: 30 kg × 8, 8, 4 -> 30 kg × 8
  assert.equal(checkNote('Spotter: Great job, go 30 kg for 8 next time.', p), 'Spotter: Great job, go 30 kg for 8 next time.');
  assert.equal(checkNote('Spotter: Go 32.5 kg for 8 next time.', p), null); // weight changed
  assert.equal(checkNote('Spotter: Go 30 kg for 10 next time.', p), null); // reps changed
  assert.equal(checkNote('Spotter: Keep pushing, you got this.', p), null); // targets missing
  assert.equal(checkNote('Spotter: 30 kg for 8.\nAlso drink water.', p), null);
  assert.equal(checkNote('Spotter: 30 kg for 8, see https://example.com', p), null);
  assert.equal(checkNote(`Spotter: 30 kg for 8. ${'very '.repeat(50)}good`, p), null);
  assert.equal(checkNote(undefined, p), null);
  // a number from the exercise's own name may be repeated
  assert.ok(checkNote('Spotter: 45 degree press at 30 kg for 8 next time.', p, '45° Incline Press'));
});

test('AI note: if the AI fails, hangs or sends junk, the template note is kept and nothing throws', async () => {
  const computed = planAll();
  const failing = { run: async () => { throw new Error('quota exceeded'); } };
  const hanging = { run: () => new Promise(() => {}) };
  const junk = { run: async () => ({ unexpected: true }) };
  for (const AI of [failing, hanging, junk]) {
    const { planned, stats } = await addCoachNotes({ AI }, WORKOUT, computed, { timeoutMs: 20 });
    assert.equal(stats.ai, 0);
    assert.deepEqual(planned, computed);
  }
});

test('AI note: no AI binding, or AI_NOTES = "off", means template notes and no AI call', async () => {
  const computed = planAll();
  assert.deepEqual((await addCoachNotes({}, WORKOUT, computed)).planned, computed);
  const ai = fakeAI();
  assert.deepEqual((await addCoachNotes({ AI: ai, AI_NOTES: 'off' }, WORKOUT, computed)).planned, computed);
  assert.equal(ai.calls.length, 0);
});

test('the AI gets only exercise facts, never account details', () => {
  const p = planAll()[2];
  const prompt = buildPrompt('Lateral Raise (Machine)', p);
  assert.match(prompt, /Next time: 19 kg for 8 reps/);
  assert.doesNotMatch(prompt, /u-1|tester|token|w-1/);
});

test('live path: AI note lands in the routine, sets stay as they were, person\'s notes kept', async () => {
  const env = await makeEnv();
  env.AI = fakeAI();
  const { fetchImpl, store } = fakeHevy({ routines: ALL, workoutRoutineId: DEMO });
  const r = await processWorkout(env, 'u-1', 'w-1', fetchImpl);
  assert.deepEqual(r.notes, { ai: 3, template: 1 });
  const chest = store[DEMO].exercises[0];
  assert.deepEqual(chest.pinned_notes.map((n) => n.content), ['Seat on 4', 'Spotter: Solid work. Go for 30 kg × 8 next time.']);
  assert.deepEqual(toPutBody(store[DEMO]).exercises[0].sets, toPutBody(ALL[DEMO]).exercises[0].sets);
  assert.deepEqual(store[DEMO].exercises[2].pinned_notes.map((n) => n.content), ['Grip wide', 'Slow negatives']);
});

test('live path: a failing AI still writes the template note', async () => {
  const env = await makeEnv();
  env.AI = { run: async () => { throw new Error('down'); } };
  const { fetchImpl, store } = fakeHevy({ routines: ALL, workoutRoutineId: DEMO });
  const r = await processWorkout(env, 'u-1', 'w-1', fetchImpl);
  assert.equal(r.updated, DEMO);
  assert.match(store[DEMO].exercises[0].pinned_notes[1].content, /^Spotter: Today 30 kg/);
});

test('protected routines: no AI call either', async () => {
  const env = await makeEnv();
  env.AI = fakeAI();
  const { fetchImpl } = fakeHevy({ routines: ALL, workoutRoutineId: UPPER });
  assert.equal((await processWorkout(env, 'u-1', 'w-1', fetchImpl)).skipped, 'not-allowed');
  assert.equal(env.AI.calls.length, 0);
});

test('connect page says which AI provider gets workout data and what Spotter keeps', async () => {
  const res = await worker.fetch(new Request('https://spotter.test/'), {}, {});
  const html = await res.text();
  assert.match(html, /Cloudflare Workers AI/);
  assert.match(html, /does not use this data to train/);
  assert.match(html, /last 5 changes/);
});

test('prompt: worked examples come first, the real exercise last, and every example obeys the checks', () => {
  const p = planAll()[2]; // lateral raise: 18 kg x 14, 12 -> 19 kg x 8
  const msgs = messagesFor('Lateral Raise (Machine)', p);
  assert.equal(msgs[0].role, 'system');
  assert.equal(msgs.length, 2 + EXAMPLES.length * 2);
  assert.equal(msgs.at(-1).role, 'user');
  assert.match(msgs.at(-1).content, /Today: 18 kg, sets of 14 and 12 reps/);
  assert.match(msgs.at(-1).content, /Why: every set reached the top/);
  for (const e of EXAMPLES) assert.equal(checkNote(e.note, e.plan, e.title), e.note, e.title);
  // assisted exercises are described as assistance, not load
  assert.match(buildPrompt('Triceps Dip (Assisted)', planAll()[3]), /60 kg of assistance, sets of 12 and 13 reps/);
});

// ---- Week 3: praise that fits the facts ----
import { outcomeOf } from '../src/coach.js';

test('praise: "nailed" is refused when sets were below the range, allowed when every set hit the top', () => {
  // The live case from Dec 18: Chest Fly 30 kg x 7, 7, 7 with an 8 to 12 range.
  const fly = planExercise({ title: 'Chest Fly (Machine)', exercise_template_id: 'FLY', sets: [7, 7, 7].map((r) => ({ type: 'normal', weight_kg: 30, reps: r })) }, [], 'w-1');
  assert.equal(outcomeOf(fly), 'below');
  assert.equal(checkNote('Spotter: You nailed 7 reps on every set with 30 kg. Next time, keep 30 kg and aim for 8 reps.', fly), null);
  assert.ok(checkNote('Spotter: Good effort at 30 kg, just short of 8 reps. Keep 30 kg next time and aim for 8 reps on every set.', fly));
  assert.match(buildPrompt('Chest Fly (Machine)', fly), /Rep range: 8 to 12 reps/);
  assert.match(buildPrompt('Chest Fly (Machine)', fly), /fell short of the bottom of the range/);

  // The other live case: Lat Pulldown 60 kg x 12 -> 62.5 kg x 8. Praise fits, "so you grew" never does.
  const lat = planExercise({ title: 'Lat Pulldown (Cable)', exercise_template_id: 'LAT', sets: [12, 12].map((r) => ({ type: 'normal', weight_kg: 60, reps: r })) }, [], 'w-1');
  assert.equal(outcomeOf(lat), 'top');
  assert.equal(checkNote('Spotter: You nailed 12 reps at 60 kg, so you grew. Increase to 62.5 kg next time and do 8 reps.', lat), null);
  assert.ok(checkNote('Spotter: You nailed 12 reps on both sets at 60 kg. Go up to 62.5 kg next time and aim for 8 reps.', lat));

  // Inside the range but not at the top: steady, not a breakthrough.
  const inside = planExercise({ title: 'Row', exercise_template_id: 'ROW', sets: [10, 9].map((r) => ({ type: 'normal', weight_kg: 40, reps: r })) }, [], 'w-1');
  assert.equal(outcomeOf(inside), 'inside');
  assert.equal(checkNote('Spotter: Perfect sets at 40 kg. Keep 40 kg and aim for 10 reps.', inside), null);
});

// ---- Week 3: the one-page site (sessions, undo, disconnect) ----
async function withFetch(fake, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = fake;
  try { return await fn(); } finally { globalThis.fetch = real; }
}

const ORIGIN = 'https://spotter.test';
const cookieOf = (res) => (res.headers.get('Set-Cookie') ?? '').split(';')[0];
const formPost = (path, cookie, fields, origin = ORIGIN) =>
  new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields),
  });

// Connects u-1 through the real callback and returns the session cookie and csrf token.
async function connectViaCallback(env, hevyFetch = fakeHevy({ routines: ALL }).fetchImpl) {
  await env.SPOTTER_KV.put('state:abc', '1');
  const tokenFetch = async () => new Response(JSON.stringify({ access_token: 'a2', refresh_token: 'r2', expires_in: 3600, user_id: 'u-1', username: 'tester' }), { status: 200 });
  const res = await withFetch(tokenFetch, () => worker.fetch(new Request(`${ORIGIN}/oauth/callback?code=c&state=abc`), env, {}));
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('Location'), '/?msg=connected');
  const setCookie = res.headers.get('Set-Cookie');
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /Secure/);
  assert.match(setCookie, /SameSite=Lax/);
  const cookie = cookieOf(res);
  const html = await withFetch(hevyFetch, async () => (await worker.fetch(new Request(`${ORIGIN}/`, { headers: { Cookie: cookie } }), env, {})).text());
  const csrf = html.match(/name="csrf" value="([0-9a-f]+)"/)?.[1];
  return { cookie, csrf, html };
}

test('site: connecting signs the browser in; the page shows the account, the last change and Undo', async () => {
  const env = await makeEnv();
  const { fetchImpl } = fakeHevy({ routines: ALL, workoutRoutineId: DEMO });
  await processWorkout(env, 'u-1', 'w-1', fetchImpl); // one change to show
  const { html, csrf } = await connectViaCallback(env);
  assert.ok(csrf);
  assert.match(html, /tester/);
  assert.match(html, /Upper \(Spotter demo\)/);
  assert.match(html, /Undo Spotter's last change/);
  assert.match(html, /href="\/disconnect"/);
  assert.match(html, /Cloudflare Workers AI/);
});

test('site: signed out, the page explains Spotter, the permissions and the data, with Connect', async () => {
  const html = await (await worker.fetch(new Request(`${ORIGIN}/`), { SPOTTER_KV: fakeKV() }, {})).text();
  assert.match(html, /href="\/connect"/);
  assert.match(html, /Read and edit routines/);
  assert.match(html, /Disconnect deletes it/);
  assert.match(html, /not made, run or endorsed by Hevy/);
  assert.doesNotMatch(html, /name="csrf"/);
});

test('site: Undo puts the routine back; without the right token or from another site it does nothing', async () => {
  const env = await makeEnv();
  const { fetchImpl, store } = fakeHevy({ routines: ALL, workoutRoutineId: DEMO });
  const original = structuredClone(store[DEMO]);
  await processWorkout(env, 'u-1', 'w-1', fetchImpl);
  const { cookie, csrf } = await connectViaCallback(env);

  await withFetch(fetchImpl, async () => {
    for (const [bad, where] of [
      [formPost('/undo', cookie, { csrf: 'wrong' }), '/?msg=retry'],
      [formPost('/undo', cookie, { csrf }, 'https://evil.test'), '/?msg=retry'],
      [formPost('/undo', 'spotter_session=nope', { csrf }), '/?msg=expired'],
    ]) {
      const r = await worker.fetch(bad, env, {});
      assert.equal(r.headers.get('Location'), where);
    }
    assert.equal((await getChanges(env.SPOTTER_KV, 'u-1')).length, 1); // still there

    const r = await worker.fetch(formPost('/undo', cookie, { csrf }), env, {});
    assert.equal(r.headers.get('Location'), '/?msg=undone');
  });
  assert.deepEqual(toPutBody(store[DEMO]), toPutBody(original));
  assert.equal((await getChanges(env.SPOTTER_KV, 'u-1')).length, 0);
});

test('site: Disconnect deletes tokens, undo copies and the session, and signs the browser out', async () => {
  const env = await makeEnv();
  const { fetchImpl } = fakeHevy({ routines: ALL, workoutRoutineId: DEMO });
  await processWorkout(env, 'u-1', 'w-1', fetchImpl);
  const { cookie, csrf } = await connectViaCallback(env);

  const confirm = await (await worker.fetch(new Request(`${ORIGIN}/disconnect`, { headers: { Cookie: cookie } }), env, {})).text();
  assert.match(confirm, /delete my data/);
  assert.ok(env.SPOTTER_KV.m.has('user:u-1')); // GET only asks

  const res = await worker.fetch(formPost('/disconnect', cookie, { csrf }), env, {});
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Set-Cookie'), /Max-Age=0/);
  assert.match(await res.text(), /Apps and AI plugins/);
  const left = [...env.SPOTTER_KV.m.keys()].filter((k) => !k.startsWith('seen:'));
  assert.deepEqual(left, []); // no user, changes or session keys left

  // A later workout for this account is ignored, and the old cookie no longer signs in.
  assert.equal((await processWorkout(env, 'u-1', 'w-1', fetchImpl)).skipped, 'not-connected');
  const html = await (await worker.fetch(new Request(`${ORIGIN}/`, { headers: { Cookie: cookie } }), env, {})).text();
  assert.match(html, /href="\/connect"/);
});

test('site: sign out ends this browser\'s session but keeps Spotter connected', async () => {
  const env = await makeEnv();
  const { cookie, csrf } = await connectViaCallback(env);
  const res = await worker.fetch(formPost('/signout', cookie, { csrf }), env, {});
  assert.equal(res.headers.get('Location'), '/?msg=signed-out');
  assert.ok(env.SPOTTER_KV.m.has('user:u-1'));
  assert.equal([...env.SPOTTER_KV.m.keys()].filter((k) => k.startsWith('session:')).length, 0);
});

test('when Hevy refuses the refresh token (access removed in Hevy), Spotter deletes the account\'s data', async () => {
  const env = await makeEnv({ expiresAt: Date.now() - 1000 });
  await env.SPOTTER_KV.put('changes:u-1', '[{"routineId":"x"}]');
  const refused = async () => new Response('{"error":"invalid_grant"}', { status: 400 });
  await assert.rejects(() => processWorkout(env, 'u-1', 'w-1', refused));
  assert.equal(env.SPOTTER_KV.m.has('user:u-1'), false);
  assert.equal(env.SPOTTER_KV.m.has('changes:u-1'), false);

  // A Hevy outage (5xx) deletes nothing.
  const env2 = await makeEnv({ expiresAt: Date.now() - 1000 });
  const down = async () => new Response('oops', { status: 503 });
  await assert.rejects(() => processWorkout(env2, 'u-1', 'w-1', down));
  assert.ok(env2.SPOTTER_KV.m.has('user:u-1'));
});

// ---- Pick a routine, then fill it from history ----
import { planFromHistory } from '../src/targets.js';
import { fmtWhen } from '../src/site.js';

const HISTORY = {
  '7EB3F7C3': [
    { workout_id: 'h-old', workout_start_time: '2026-11-01T08:00:00Z', set_type: 'normal', weight_kg: 25, reps: 8 },
    { workout_id: 'h-old', workout_start_time: '2026-11-01T08:00:00Z', set_type: 'normal', weight_kg: 25, reps: 8 },
    { workout_id: 'h-new', workout_start_time: '2026-12-10T08:00:00Z', set_type: 'warmup', weight_kg: 15, reps: 10 },
    { workout_id: 'h-new', workout_start_time: '2026-12-10T08:00:00Z', set_type: 'normal', weight_kg: 30, reps: 12 },
    { workout_id: 'h-new', workout_start_time: '2026-12-10T08:00:00Z', set_type: 'normal', weight_kg: 30, reps: 12 },
  ],
  LEGPRESS: [
    { workout_id: 'h-lp', workout_start_time: '2026-12-05T08:00:00Z', set_type: 'normal', weight_kg: 100, reps: 10 },
    { workout_id: 'h-lp', workout_start_time: '2026-12-05T08:00:00Z', set_type: 'normal', weight_kg: 100, reps: 9 },
  ],
  // LATPULL: no history
};

test('first fill plans from the latest session in the history, and says so in the note', () => {
  const ex = routine(DEMO, 'x').exercises[0];
  const p = planFromHistory(ex, HISTORY['7EB3F7C3']);
  assert.equal(p.facts.source, 'history');
  assert.equal(p.facts.sessions, 2);
  assert.equal(p.facts.decision, 'add_weight'); // 30 kg x 12, 12 on Dec 10
  assert.equal(p.facts.nextWeight, 32.5);
  assert.equal(p.facts.isPR, true); // better than Nov 1
  assert.equal(p.sets[0].type, 'warmup');
  assert.match(p.notes, /^Spotter: From your history, last session 30 kg × 12, 12\. Next time 32\.5 kg × 8/);
  assert.doesNotMatch(p.notes, /Today/);
  assert.equal(planFromHistory(ex, []), null);
});

test('first fill: an AI note that talks about "today" is refused, a history note passes', () => {
  const p = planFromHistory(routine(DEMO, 'x').exercises[1], HISTORY.LEGPRESS);
  assert.match(buildPrompt('Leg Press', p), /Last session \(from their workout history, not today\)/);
  assert.equal(checkNote('Spotter: Good work today at 100 kg. Keep 100 kg and aim for 10 reps.', p), null);
  assert.equal(
    checkNote('Spotter: Your last session at 100 kg was solid. Keep 100 kg next time and aim for 10 reps on every set.', p),
    'Spotter: From your history, your last session at 100 kg was solid. Keep 100 kg next time and aim for 10 reps on every set.'
  );
});

test('first fill: every history note says it comes from their history; praise needs the top of the range', () => {
  const p = planFromHistory(routine(DEMO, 'x').exercises[1], HISTORY.LEGPRESS);
  assert.notEqual(p.facts.decision, 'add_weight'); // not at the top of the range
  // the live notes of Dec 18 that read wrong are now refused
  assert.equal(checkNote('Spotter: Your last session hit new heights with 100 kg. Keep 100 kg next time and aim for 10 reps.', p), null);
  assert.equal(checkNote('Spotter: You nailed every set at 100 kg. Keep 100 kg next time and aim for 10 reps.', p), null);
  assert.equal(checkNote('Spotter: You kept 100 kg and added reps, great effort. Keep 100 kg next time and aim for 10 reps.', p), null);
  assert.equal(checkNote('Spotter: Your sets at 100 kg were solid, so you grew. Keep 100 kg next time and aim for 10 reps.', p), null);
  // a note that doesn't name its source gets the lead added; one that does is kept as written
  assert.equal(
    checkNote('Spotter: Solid sets at 100 kg. Keep 100 kg next time and aim for 10 reps.', p),
    'Spotter: From your history: Solid sets at 100 kg. Keep 100 kg next time and aim for 10 reps.'
  );
  assert.equal(
    checkNote('Spotter: From your history, 100 kg is moving well. Keep 100 kg next time and aim for 10 reps.', p),
    'Spotter: From your history, 100 kg is moving well. Keep 100 kg next time and aim for 10 reps.'
  );
  // the template note (no AI) says it too
  assert.match(p.notes, /^Spotter: From your history, /);
});

test('picker: lists routines; protected and not-allowed ones cannot be picked', async () => {
  const OTHER = 'other-routine';
  // Set up like the builder's account: Lower and Upper protected, only the demo routine allowed.
  const env = await makeEnv({ allowlist: { 'u-1': [DEMO] }, picks: [] });
  const routines = { ...ALL, [OTHER]: routine(OTHER, 'Push') };
  const { html } = await connectViaCallback(env, fakeHevy({ routines }).fetchImpl);
  const box = (id) => html.match(new RegExp(`<input type="checkbox" name="routine" value="${id}"[^>]*>`))?.[0];
  assert.match(box(LOWER), /disabled/);
  assert.match(box(UPPER), /disabled/);
  assert.match(box(OTHER), /disabled/);
  assert.doesNotMatch(box(DEMO), /disabled/);
  assert.match(html, /Protected: Spotter never changes this one/);
  assert.match(html, /Routines Spotter may change/);
});

test('picking the demo routine fills it from history at once; a forged pick of a protected routine is dropped', async () => {
  const env = await makeEnv({ allowlist: { 'u-1': [DEMO] }, picks: [] });
  const hevy = fakeHevy({ routines: ALL, history: HISTORY });
  const lowerBefore = structuredClone(hevy.store[LOWER]);
  const demoBefore = structuredClone(hevy.store[DEMO]);
  const { cookie, csrf } = await connectViaCallback(env, hevy.fetchImpl);

  const res = await withFetch(hevy.fetchImpl, () => worker.fetch(formPost('/routines', cookie, [['csrf', csrf], ['routine', DEMO], ['routine', LOWER]]), env, {}));
  assert.equal(res.headers.get('Location'), '/?msg=filled&filled=2&nohist=1');
  assert.deepEqual(await getPicks(env.SPOTTER_KV, 'u-1'), [DEMO]);
  assert.deepEqual(hevy.store[LOWER], lowerBefore); // never touched
  assert.equal(hevy.calls.filter((c) => c === `PUT /v1/routines/${LOWER}`).length, 0);

  const demo = hevy.store[DEMO];
  assert.deepEqual(toPutBody(demo).exercises.map((e) => e.sets), toPutBody(demoBefore).exercises.map((e) => e.sets)); // sets untouched
  assert.equal(demo.exercises[0].pinned_notes[0].content, 'Seat on 4'); // the person's note stays
  assert.match(demo.exercises[0].pinned_notes.at(-1).content, /^Spotter: From your history.*32\.5 kg/); // suggestion in words
  assert.match(demo.exercises[1].pinned_notes.at(-1).content, /Next time 100 kg × 10/); // leg press: 100 kg, aim for 10
  assert.deepEqual(toPutBody(demo).exercises[2], toPutBody(demoBefore).exercises[2]); // no history: unchanged

  const changes = await getChanges(env.SPOTTER_KV, 'u-1');
  assert.equal(changes.length, 1);
  assert.equal(changes[0].kind, 'first-fill');

  // The page shows it, with the date in English.
  const html = await withFetch(hevy.fetchImpl, async () => (await worker.fetch(new Request(`${ORIGIN}/?msg=filled&filled=2&nohist=1`, { headers: { Cookie: cookie } }), env, {})).text());
  assert.match(html, /Spotter filled 2 exercises from your workout history/);
  assert.match(html, /1 exercise has no history yet/);
  assert.match(html, /from your workout history<\/b>|<\/b> from your workout history/);
  assert.match(html, new RegExp(`value="${DEMO}" checked`));

  // Undo puts the demo routine back.
  const undo = await withFetch(hevy.fetchImpl, () => worker.fetch(formPost('/undo', cookie, { csrf }), env, {}));
  assert.equal(undo.headers.get('Location'), '/?msg=undone');
  assert.deepEqual(toPutBody(hevy.store[DEMO]), toPutBody(demoBefore));

  // Saving the same pick again doesn't fill it a second time.
  const puts = hevy.calls.filter((c) => c.startsWith('PUT')).length;
  const again = await withFetch(hevy.fetchImpl, () => worker.fetch(formPost('/routines', cookie, [['csrf', csrf], ['routine', DEMO]]), env, {}));
  assert.equal(again.headers.get('Location'), '/?msg=picks-saved');
  assert.equal(hevy.calls.filter((c) => c.startsWith('PUT')).length, puts);
});

test('workouts from a routine that was not picked change nothing', async () => {
  const env = await makeEnv({ picks: [] });
  const { fetchImpl, calls } = fakeHevy({ routines: ALL, workoutRoutineId: DEMO });
  assert.equal((await processWorkout(env, 'u-1', 'w-1', fetchImpl)).skipped, 'not-picked');
  assert.equal(calls.filter((c) => c.startsWith('PUT')).length, 0);
  assert.equal(calls.filter((c) => c.includes('exercise_history')).length, 0);

  // Unpicking works the same way: pick, then save with nothing ticked.
  await savePicks(env.SPOTTER_KV, 'u-1', [DEMO]);
  assert.ok((await processWorkout(env, 'u-1', 'w-1', fetchImpl)).updated);
  const hevy = fakeHevy({ routines: ALL, history: {} });
  const { cookie, csrf } = await connectViaCallback(env, hevy.fetchImpl);
  await withFetch(hevy.fetchImpl, () => worker.fetch(formPost('/routines', cookie, { csrf }), env, {}));
  assert.deepEqual(await getPicks(env.SPOTTER_KV, 'u-1'), []);
});

test('a fill that Hevy refuses leaves the routine unpicked so saving again retries', async () => {
  const env = await makeEnv({ picks: [] });
  const hevy = fakeHevy({ routines: ALL, history: HISTORY });
  const { cookie, csrf } = await connectViaCallback(env, hevy.fetchImpl);
  const failingPut = async (url, init = {}) => ((init.method === 'PUT') ? new Response('{}', { status: 500 }) : hevy.fetchImpl(url, init));
  const res = await withFetch(failingPut, () => worker.fetch(formPost('/routines', cookie, [['csrf', csrf], ['routine', DEMO]]), env, {}));
  assert.equal(res.headers.get('Location'), '/?msg=fill-failed');
  assert.deepEqual(await getPicks(env.SPOTTER_KV, 'u-1'), []);
});

test('dates on the page are in English', () => {
  assert.equal(fmtWhen('2026-12-18T20:14:00Z'), 'Dec 18, 8:14 PM UTC');
});

// ---- Buttons on a signed-in page always work ----
test('site: pages send Origin on form posts (Referrer-Policy same-origin), and "Origin: null" with the right token works', async () => {
  const env = await makeEnv({ picks: [], allowlist: JSON.stringify({ 'u-1': [DEMO] }) });
  const { fetchImpl } = fakeHevy({ routines: ALL, history: {} });
  const { cookie, csrf } = await connectViaCallback(env, fetchImpl);
  const home = await withFetch(fetchImpl, () => worker.fetch(new Request(`${ORIGIN}/`, { headers: { Cookie: cookie } }), env, {}));
  assert.equal(home.headers.get('Referrer-Policy'), 'same-origin');
  const r = await withFetch(fetchImpl, () => worker.fetch(formPost('/routines', cookie, { csrf, routine: DEMO }, 'null'), env, {}));
  assert.notEqual(r.headers.get('Location'), '/?msg=expired');
  assert.notEqual(r.headers.get('Location'), '/?msg=retry');
  assert.deepEqual(await getPicks(env.SPOTTER_KV, 'u-1'), [DEMO]);
});

test('site: a session made before CSRF tokens gets one, so Save my pick works without connecting again', async () => {
  const env = await makeEnv({ picks: [], allowlist: JSON.stringify({ 'u-1': [DEMO] }) });
  const { fetchImpl } = fakeHevy({ routines: ALL, history: {} });
  const id = 'ab'.repeat(24);
  await env.SPOTTER_KV.put(`session:${id}`, JSON.stringify({ userId: 'u-1', at: '2026-12-18T19:00:00Z' }));
  const cookie = `spotter_session=${id}`;
  const html = await withFetch(fetchImpl, async () => (await worker.fetch(new Request(`${ORIGIN}/`, { headers: { Cookie: cookie } }), env, {})).text());
  const csrf = html.match(/name="csrf" value="([0-9a-f]+)"/)?.[1];
  assert.ok(csrf, 'the page has a token');
  const r = await withFetch(fetchImpl, () => worker.fetch(formPost('/routines', cookie, { csrf, routine: DEMO }), env, {}));
  assert.match(r.headers.get('Location'), /^\/\?msg=(filled|picks-saved)/);
  assert.deepEqual(await getPicks(env.SPOTTER_KV, 'u-1'), [DEMO]);
});

test('site: a stale token on a signed-in page asks to press again; only a signed-out browser is asked to connect, with the button in the notice', async () => {
  const env = await makeEnv({ picks: [], allowlist: JSON.stringify({ 'u-1': [DEMO] }) });
  const { fetchImpl } = fakeHevy({ routines: ALL, history: {} });
  const { cookie } = await connectViaCallback(env, fetchImpl);
  const r = await withFetch(fetchImpl, () => worker.fetch(formPost('/routines', cookie, { csrf: 'old', routine: DEMO }), env, {}));
  assert.equal(r.headers.get('Location'), '/?msg=retry');
  assert.deepEqual(await getPicks(env.SPOTTER_KV, 'u-1'), []);
  const page = await withFetch(fetchImpl, async () => (await worker.fetch(new Request(`${ORIGIN}/?msg=retry`, { headers: { Cookie: cookie } }), env, {})).text());
  assert.match(page, /press it again/);
  assert.match(page, /Save my pick/);
  assert.doesNotMatch(page, /connect again/i);

  const out = await worker.fetch(formPost('/routines', 'spotter_session=nope', { csrf: 'x', routine: DEMO }), env, {});
  assert.equal(out.headers.get('Location'), '/?msg=expired');
  const outPage = await (await worker.fetch(new Request(`${ORIGIN}/?msg=expired`), env, {})).text();
  assert.match(outPage, /<div class="flash info" role="status">[^<]*signed out[^<]*<a class="button primary" href="\/connect">Connect Hevy<\/a><\/div>/);
  assert.equal((outPage.match(/href="\/connect"/g) ?? []).length, 1);
});

test('site: Save my pick works with a streamed form body and the Origin header a browser sends, read only once', async () => {
  const env = await makeEnv({ picks: [], allowlist: JSON.stringify({ 'u-1': [DEMO] }) });
  const { fetchImpl } = fakeHevy({ routines: ALL, history: {} });
  const { cookie, csrf } = await connectViaCallback(env, fetchImpl);
  const bytes = new TextEncoder().encode(new URLSearchParams({ csrf, routine: DEMO }).toString());
  const body = new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } });
  for (const origin of [ORIGIN, 'null']) {
    await env.SPOTTER_KV.put('picks:u-1', '[]');
    const req = new Request(`${ORIGIN}/routines`, {
      method: 'POST', duplex: 'half',
      headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: origin === ORIGIN ? body : new URLSearchParams({ csrf, routine: DEMO }),
    });
    const r = await withFetch(fetchImpl, () => worker.fetch(req, env, {}));
    assert.match(r.headers.get('Location'), /^\/\?msg=(filled|picks-saved)/, `origin ${origin}`);
    assert.deepEqual(await getPicks(env.SPOTTER_KV, 'u-1'), [DEMO]);
  }
});
