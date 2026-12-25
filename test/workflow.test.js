'use strict';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { setTimeout: sleep } = require('timers/promises');
const { setup, INPUT } = require('./setup');
const { openStore } = require('../functions/workflow_worker/shared/store');
const { demoSystems } = require('../functions/workflow_worker/shared/demo-systems');
const { GiveUp } = require('../functions/workflow_worker/shared/give-up');
const engine = require('../functions/workflow_worker/shared/engine');
const onboarding = require('../functions/workflow_worker/shared/onboarding');

const { run, runInTime, sweep, nudge, describe, TRIES, TRY_LIMIT_MS, LEASE_MS, RUN_LIMIT_MS, HARD_LIMIT_MS } = engine;
const DAY = 24 * 60 * 60 * 1000;
let app, store, clock, id, logged, did;

before(async () => {
  console.log = () => {};
  console.error = (...args) => logged.push(args.join(' '));
  app = await setup();
  store = await openStore({ catalystHeaders: app.fake.catalystHeaders }, { jobPool: 'background_tasks' });
});
after(() => app.stop());
beforeEach(() => { app.reset(); logged = []; did = []; clock = Date.now(); });

const status = async () => (await app.call('GET', `/runs/${id}`)).body;
const respond = (answer, link = app.link()) => app.call('POST', '/approval', { key: null, body: { ...link, answer } });

// A small workflow for the engine alone: a, b, c, each with an undo. Notes what it does in `did`.
const abc = (changes = {}) => {
  const step = (name) => ({
    name,
    do: async () => { did.push(name); return { from: name }; },
    undo: async () => { did.push(`-${name}`); },
    ...changes[name]
  });
  return { name: 'test', current: 1, versions: { 1: [step('a'), step('b'), step('c')] } };
};
const deps = (workflow, extra) => ({
  store, workflow, now: () => clock, pause: async () => {}, log: (...args) => logged.push(args.join(' ')),
  outside: (runId) => demoSystems(store, runId), approvalLink: (runId) => `link-${runId}`, ...extra
});
const state = async (workflow) => describe(await store.getRun(id), await store.getMarks(id), workflow, clock);
const fails = (text = 'broken') => async () => { did.push('x'); throw new Error(text); };

test('the whole way: accounts, laptop, approval, welcome', async () => {
  id = await app.start();
  await app.work();
  let now = await status();
  assert.equal(now.state, 'waiting_for_approval');
  assert.deepEqual(now.steps.map((s) => s.state), ['done', 'done', 'done', 'waiting', 'open']);
  assert.deepEqual(app.systems(), ['create_accounts active', 'order_laptop active', 'ask_manager active']);
  const res = await respond('approved');
  assert.deepEqual([res.status, res.body], [200, { answer: 'approved' }]);
  await app.work();
  now = await status();
  assert.equal(now.state, 'done');
  assert.ok(now.steps.every((s) => s.state === 'done'));
  assert.equal(app.systems().at(-1), 'send_welcome active');
  assert.equal(app.fake.tables.WorkflowRuns[0].state, 'closed');
  assert.equal(app.fake.jobs.length, 2);
});

test('looking at a run while a job works on it submits no second job', async () => {
  id = await app.start();
  const looked = abc({ b: { do: async () => { for (let i = 0; i < 3; i++) await nudge(await store.getRun(id), deps(looked)); return null; } } });
  assert.equal(await run(id, deps(looked)), 'finished');
  assert.equal(app.fake.jobs.length, 1);
});

test('waiting for a person costs no job: nothing runs and nothing is submitted for days', async () => {
  id = await app.start();
  await app.work();
  clock = Date.now();
  for (let day = 0; day < 6; day++) { clock += DAY; await sweep(deps(onboarding)); }
  assert.equal(app.fake.jobs.length, 1);
  assert.ok(Number(app.marks('run')[0].ended_at) > 0);
});

test('nobody answers in time: the run turns back, and a late answer does not count', async () => {
  id = await app.start();
  await app.work();
  clock = Date.now() + 7 * DAY + 1000;
  await sweep(deps(onboarding));
  assert.equal(app.fake.jobs.length, 2);
  const res = await respond('approved');
  assert.deepEqual([res.status, res.body.answer], [409, 'expired']);
  await app.work();
  const { state: now, reason } = await status();
  assert.deepEqual([now, reason], ['undone', 'expired']);
});

test('rejected: the steps are undone in reverse order', async () => {
  id = await app.start();
  await app.work();
  await respond('rejected');
  await app.work();
  const now = await status();
  assert.deepEqual([now.state, now.reason, now.failed_step], ['undone', 'rejected', 'approval']);
  assert.deepEqual(app.systems(), ['create_accounts undone', 'order_laptop undone', 'ask_manager active']);
  assert.deepEqual(app.marks('undone').map((m) => Number(m.n)), [1, 0]);
});

test('approve and reject at the same moment: one counts, and both callers hear the same', async () => {
  for (let round = 0; round < 5; round++) {
    app.reset();
    id = await app.start();
    await app.work();
    // Hold both until each has seen that there is no answer yet.
    let inserts = 0;
    app.fake.before = async (call) => {
      if (!call.raw.includes('-answer-0')) return;
      inserts++;
      while (inserts < 2) await sleep(2);
    };
    const link = app.link();
    const [yes, no] = await Promise.all([respond('approved', link), respond('rejected', link)]);
    app.fake.before = null;
    assert.equal(app.marks('answer').length, 1);
    assert.equal(yes.body.answer, no.body.answer);
    assert.deepEqual([yes.status, no.status].sort(), [200, 409]);
    assert.equal(app.fake.jobs.length, 2);
    await app.work();
    assert.equal((await status()).state, yes.status === 200 ? 'done' : 'undone');
  }
});

test('an answer that comes in while the job goes to sleep is not missed', async () => {
  id = await app.start();
  app.fake.before = async (call) => {
    // The job is about to write that it ends. The answer arrives now, while the job still counts as alive.
    if (call.method === 'PATCH' && call.raw.includes('ended_at') && !app.marks('answer').length) {
      app.fake.before = null;
      await respond('approved');
      assert.equal(app.fake.jobs.length, 1);
    }
  };
  await app.work();
  assert.equal((await status()).state, 'done');
});

test('approval: a wrong token, a GET, and an answer without sense change nothing', async () => {
  id = await app.start();
  await app.work();
  const link = app.link();
  assert.equal((await respond('approved', { ...link, token: 'f'.repeat(64) })).status, 404);
  assert.equal((await respond('approved', { ...link, token: undefined })).status, 404);
  const other = await app.start({ employee: 'Someone Else' });
  assert.equal((await respond('approved', { ...link, run_id: other })).status, 404);
  assert.equal((await respond('maybe')).status, 400);
  assert.equal((await app.call('GET', '/approval', { key: null })).status, 405);
  const view = await app.call('POST', '/approval/view', { key: null, body: link });
  assert.deepEqual(view.body, { employee: 'Asha Rao', start_date: '2027-02-01', answer: null });
  assert.equal(app.marks('answer').length, 0);
  await respond('approved');
  assert.equal((await respond('approved')).status, 200); // the same answer again is fine
  assert.equal((await respond('rejected')).status, 409);
});

test('a step that fails for good turns the run back, also the demo failure', async () => {
  id = await app.start({ fail_at: 'send_welcome' });
  await app.work();
  await respond('approved');
  await app.work();
  const now = await status();
  assert.deepEqual([now.state, now.reason, now.failed_step], ['undone', 'step_failed', 'send_welcome']);
  assert.deepEqual(app.systems(), ['create_accounts undone', 'order_laptop undone', 'ask_manager active']);
  assert.equal(now.steps[4].tries, 1); // GiveUp: no more tries
});

test('a step is tried 3 times, then everything that was tried is undone, the failed step too', async () => {
  const workflow = abc({ b: { do: fails() } });
  id = await app.start();
  assert.equal(await run(id, deps(workflow)), 'finished');
  assert.deepEqual(did, ['a', 'x', 'x', 'x', '-b', '-a']);
  assert.equal((await state(workflow)).state, 'undone');
});

test('a step that fails once goes on, with the same key', async () => {
  const keys = [];
  const workflow = abc({ b: { do: async ({ key, results }) => { keys.push(key); if (keys.length < 2) throw new Error('once'); return results.a; } } });
  id = await app.start();
  await run(id, deps(workflow));
  assert.deepEqual(keys, [`${id}-b`, `${id}-b`]);
  assert.equal((await state(workflow)).state, 'done');
  assert.deepEqual(JSON.parse(app.marks('done')[1].data_text), { from: 'a' });
});

test('an undo that fails for good is shown, and the others still run', async () => {
  const workflow = abc({ c: { do: fails() }, b: { undo: fails('undo broken') } });
  id = await app.start();
  await run(id, deps(workflow));
  assert.deepEqual(did, ['a', 'b', 'x', 'x', 'x', '-c', 'x', 'x', 'x', '-a']);
  const now = await state(workflow);
  assert.equal(now.state, 'needs_attention');
  assert.deepEqual(now.steps.map((s) => s.state), ['undone', 'undo_failed', 'undone']);
});

test('20 jobs for one run at the same moment do each step once', async () => {
  for (let round = 0; round < 3; round++) {
    app.reset();
    did = [];
    id = await app.start();
    // Hold the marks until all 20 have seen that no job runs.
    let claims = 0;
    app.fake.before = async (call) => {
      if (!call.raw.includes('-run-1"')) return;
      claims++;
      while (claims < 20) await sleep(2);
    };
    const outcomes = await Promise.all(Array.from({ length: 20 }, () => run(id, deps(abc()))));
    app.fake.before = null;
    assert.deepEqual(did, ['a', 'b', 'c']);
    assert.equal(outcomes.filter((o) => o === 'finished').length, 1);
    assert.equal(outcomes.filter((o) => o === 'already running').length, 19);
    assert.equal(app.marks('try').length, 3);
  }
});

// Stands for a job that is killed while it works: it never comes back from step `name`.
async function dieIn(name, workflow) {
  let reached;
  const there = new Promise((resolve) => { reached = resolve; });
  const steps = workflow.versions[1].map((s) => (s.name === name ? { ...s, do: () => { did.push(`${name}!`); reached(); return new Promise(() => {}); } } : s));
  run(id, deps({ ...workflow, versions: { 1: steps } }, { tryLimitMs: 2 ** 30 }));
  await there;
}

test('after a crash the next job goes on from the last finished step', async () => {
  const workflow = abc();
  id = await app.start();
  await dieIn('b', workflow);
  assert.equal(await run(id, deps(workflow)), 'already running');
  await sweep(deps(workflow));
  assert.equal(app.fake.jobs.length, 1); // too early to call it dead
  clock += LEASE_MS + 1000;
  await sweep(deps(workflow));
  assert.equal(app.fake.jobs.length, 2);
  assert.equal(await run(id, deps(workflow)), 'finished');
  assert.deepEqual(did, ['a', 'b!', 'b', 'c']);
  assert.deepEqual(app.marks('try').map((m) => Number(m.n)), [1, 101, 102, 201]);
});

test('a step that kills its job each time is not tried for ever', async () => {
  const workflow = abc();
  id = await app.start();
  for (let i = 0; i < TRIES; i++) { await dieIn('b', workflow); clock += LEASE_MS + 1000; }
  await run(id, deps(workflow));
  assert.deepEqual(did, ['a', 'b!', 'b!', 'b!', '-b', '-a']);
});

test('an old job that wakes up after another took over changes nothing', async () => {
  let wake;
  const slow = abc({ b: { do: async () => { did.push('slow'); await new Promise((resolve) => { wake = resolve; }); throw new GiveUp('late'); } } });
  id = await app.start();
  const old = run(id, deps(slow, { tryLimitMs: 2 ** 30 }));
  while (!wake) await sleep(5);
  clock += LEASE_MS + 1000;
  let midway;
  const workflow = abc({ c: { do: async () => { wake(); midway = await old; return null; } } });
  assert.equal(await run(id, deps(workflow)), 'finished');
  assert.equal(midway, 'replaced');
  assert.equal((await state(workflow)).state, 'done');
});

test('an old job that finishes its step late does not use up a try of the next step', async () => {
  let wake;
  const slow = abc({ a: { do: async () => { did.push('slow a'); await new Promise((resolve) => { wake = resolve; }); return null; } } });
  id = await app.start();
  const old = run(id, deps(slow, { tryLimitMs: 2 ** 30 }));
  while (!wake) await sleep(5);
  clock += LEASE_MS + 1000;
  const workflow = abc({ b: { do: async () => { did.push('b'); wake(); assert.equal(await old, 'replaced'); return null; } } });
  assert.equal(await run(id, deps(workflow)), 'finished');
  assert.deepEqual(did, ['slow a', 'a', 'b', 'c']);
  assert.deepEqual(app.marks('try').map((m) => Number(m.n)), [1, 2, 101, 201]);
});

test('a job that gets stuck just before a step does not do it after another job took over', async () => {
  let stuck, wake;
  const there = new Promise((resolve) => { stuck = resolve; });
  id = await app.start();
  app.fake.before = async (call) => {
    if (wake || !call.raw.includes('-try-101"')) return;
    stuck();
    await new Promise((resolve) => { wake = resolve; });
  };
  const old = run(id, deps(abc({ b: { do: async () => { did.push('stale b'); } } })));
  await there;
  clock += LEASE_MS + 1000;
  // The old job wakes up while the new one works on step b, and gets the mark of try 1 first or not at all.
  const workflow = abc();
  app.fake.before = async (call) => {
    if (!wake || !call.raw.includes('-try-101"')) return;
    app.fake.before = null;
    wake();
    assert.equal(await old, 'replaced');
  };
  assert.equal(await run(id, deps(workflow)), 'finished');
  assert.deepEqual(did, ['a', 'b', 'c']);
  assert.deepEqual(app.marks('try').map((m) => Number(m.n)), [1, 101, 102, 201]);
});

test('the stand-ins: a repeat does nothing new, and a late order after the undo is refused', async () => {
  const runId = 'a'.repeat(32);
  const systems = demoSystems(store, runId);
  const [first, ...others] = await Promise.all(Array.from({ length: 10 }, () => systems.perform(`${runId}-x`, 'mail', 'hello')));
  assert.ok(others.every((o) => o.reference === first.reference));
  assert.equal(app.fake.tables.DemoSystems.length, 1);
  await systems.takeBack(`${runId}-y`, 'mail');
  await assert.rejects(systems.perform(`${runId}-y`, 'mail', 'late'), GiveUp);
  await systems.takeBack(`${runId}-x`, 'mail');
  await systems.takeBack(`${runId}-x`, 'mail');
  assert.deepEqual(app.systems(), ['x undone', 'y undone']);
});

test('a new version does not change runs that began before', async () => {
  const workflow = abc();
  id = await app.start();
  await dieIn('b', workflow);
  clock += LEASE_MS + 1000;
  const changed = { ...workflow, current: 2, versions: { ...workflow.versions, 2: [workflow.versions[1][2], workflow.versions[1][0]] } };
  await run(id, deps(changed));
  assert.deepEqual(did, ['a', 'b!', 'b', 'c']);
  app.fake.tables.WorkflowRuns[0].state = 'closed';
  did = [];
  const { id: second } = await store.insertRun({ id: 'b'.repeat(32), startKey: 'c'.repeat(64), version: 2, inputHash: 'd', inputText: '{}', now: clock });
  await run(second, deps(changed));
  assert.deepEqual(did, ['c', 'a']);
});

test('a version that is gone from the code stops the run without harm', async () => {
  const workflow = { ...abc(), versions: { 2: abc().versions[1] } };
  id = await app.start();
  assert.equal(await run(id, deps(workflow)), 'unknown version');
  await sweep(deps(workflow));
  assert.equal((await state(workflow)).state, 'unknown_version');
  assert.ok(logged.some((line) => line.includes('not in the code')));
  assert.equal(await run(id, deps(abc())), 'finished');
});

test('a job that could not be submitted is submitted by the sweep, with longer and longer waits', async () => {
  app.fake.before = (call) => (call.path === '/job_scheduling/job' ? 'busy' : null);
  const res = await app.call('POST', '/runs', { body: INPUT });
  assert.equal(res.status, 202);
  id = res.body.run_id;
  assert.equal(app.marks('submit').length, 1);
  const at = [];
  clock = Date.now();
  const began = clock;
  while (clock < began + 5 * 60 * 60 * 1000) {
    clock += 60 * 1000;
    const had = app.marks('submit').length;
    await sweep(deps(abc()));
    if (app.marks('submit').length > had) at.push(Math.round((clock - began) / 60000));
  }
  const gaps = at.map((t, i) => t - (at[i - 1] ?? 0));
  assert.ok(gaps[0] <= 4 && gaps[1] >= 6 && gaps[2] >= 12 && gaps.at(-1) >= 60 && gaps.at(-1) <= 61, String(gaps));
  app.fake.before = null;
  clock += 61 * 60 * 1000;
  await sweep(deps(abc()));
  assert.equal(app.fake.jobs.length, 1);
});

test('many requests at once submit one job', async () => {
  id = await app.start();
  await app.work();
  await store.addMark(id, 'answer', 0, { token: 't', now: Date.now(), data: { answer: 'approved' } });
  const record = await store.getRun(id);
  await Promise.all(Array.from({ length: 20 }, () => nudge(record, deps(onboarding))));
  assert.equal(app.fake.jobs.length, 2);
});

test('a long run is handed over to a new job', async () => {
  const workflow = abc({ a: { do: async () => { did.push('a'); clock += RUN_LIMIT_MS; return null; } } });
  id = await app.start();
  assert.equal(await run(id, deps(workflow)), 'handed over');
  assert.equal(app.fake.jobs.length, 2);
  assert.equal(await run(id, deps(workflow)), 'finished');
  assert.deepEqual(did, ['a', 'b', 'c']);
});

test('a step that ignores its time limit is given up, and a hanging job ends itself', async () => {
  const workflow = abc({ c: { do: () => new Promise(() => {}) } });
  id = await app.start();
  await run(id, deps(workflow, { tryLimitMs: 20 }));
  assert.deepEqual(did, ['a', 'b', '-c', '-b', '-a']);
  id = await app.start();
  app.fake.before = () => new Promise(() => {});
  assert.equal(await runInTime(id, deps(abc()), 50), 'stopped');
});

test('the time limits fit together', () => {
  assert.ok(TRY_LIMIT_MS < LEASE_MS);
  assert.ok(RUN_LIMIT_MS + TRY_LIMIT_MS < HARD_LIMIT_MS);
  assert.ok(HARD_LIMIT_MS < 15 * 60 * 1000);
  for (const steps of Object.values(onboarding.versions)) {
    assert.ok(steps.every((s) => /^\w{1,20}$/.test(s.name) && Boolean(s.do) !== Boolean(s.waitMs)));
    assert.equal(new Set(steps.map((s) => s.name)).size, steps.length);
    assert.ok(steps.filter((s) => s.waitMs).length <= 1); // there is one answer for each run
  }
});

test('starting: one run for one idempotency key, other input is refused', async () => {
  const answers = await Promise.all(Array.from({ length: 20 }, () => app.call('POST', '/runs', { body: INPUT, idem: 'hire-7' })));
  assert.equal(new Set(answers.map((a) => a.body.run_id)).size, 1);
  assert.equal(answers.filter((a) => a.status === 202).length, 1);
  assert.equal(app.fake.jobs.length, 1);
  assert.equal((await app.call('POST', '/runs', { body: { ...INPUT, laptop: 'standard' }, idem: 'hire-7' })).status, 422);
  assert.equal((await app.call('POST', '/runs', { body: INPUT, idem: 'HIRE-7' })).status, 202);
});

test('the API: keys, bad input, unknown runs, outages', async () => {
  id = await app.start();
  for (const key of [null, 'wrong']) {
    assert.equal((await app.call('POST', '/runs', { key, body: INPUT })).status, 401);
    assert.equal((await app.call('GET', '/runs', { key })).status, 401);
    assert.equal((await app.call('GET', `/runs/${id}`, { key })).status, 401);
  }
  const bad = [{ employee: '' }, { manager: 'x'.repeat(101) }, { laptop: 'huge' }, { start_date: '2027-02-30' }, { start_date: 5 }, { fail_at: 'approval' }];
  for (const changes of bad) assert.equal((await app.call('POST', '/runs', { body: { ...INPUT, ...changes } })).status, 400, JSON.stringify(changes));
  for (const body of ['{', 'null', '[]']) assert.equal((await app.call('POST', '/runs', { body })).status, 400);
  for (const other of ['f'.repeat(32), "x'%20OR", id.toUpperCase()]) assert.equal((await app.call('GET', `/runs/${other}`)).status, 404);
  assert.equal((await app.call('DELETE', `/runs/${id}`)).status, 405);
  assert.deepEqual((await app.call('GET', '/runs')).body.runs.map((r) => [r.run_id, r.open]), [[id, true]]);
  app.fake.before = (call) => (call.path === '/query' ? 'busy' : null);
  assert.equal((await app.call('GET', '/runs')).status, 503);
  app.fake.before = null;
  const { WorkflowRuns } = app.fake.tables;
  delete app.fake.tables.WorkflowRuns;
  try { assert.equal((await app.call('GET', `/runs/${id}`)).status, 500); } finally { app.fake.tables.WorkflowRuns = WorkflowRuns; }
});

test('without the demo setting, HR does not see the mails with the link', async () => {
  id = await app.start();
  await app.work();
  process.env.SHOW_DEMO_SYSTEMS = 'no';
  try { assert.ok(!JSON.stringify(await status()).includes('token')); } finally { process.env.SHOW_DEMO_SYSTEMS = 'yes'; }
});

test('a mark whose answer got lost still belongs to its writer', async () => {
  id = await app.start();
  let dropped = 0;
  app.fake.after = (call) => (call.path === '/table/WorkflowMarks/row' && call.raw.includes('-try-1"') && !dropped++ ? 'drop' : null);
  assert.equal(await run(id, deps(abc())), 'finished');
  assert.equal(dropped, 2);
  assert.deepEqual(app.marks('try').map((m) => Number(m.n)), [1, 101, 201]);
  assert.deepEqual(did, ['a', 'b', 'c']);
});

test('more than 300 marks are read completely, also when a row with a lower ROWID arrives in between', async () => {
  id = await app.start();
  const rows = app.fake.tables.WorkflowMarks;
  for (let n = 2; n <= 700; n++) rows.push({ ...rows[0], ROWID: String(BigInt(rows[0].ROWID) + BigInt(n * 10)), mark_key: `${id}-submit-${n}`, n: String(n) });
  let pages = 0;
  app.fake.before = (call) => {
    if (call.raw.includes('FROM WorkflowMarks') && ++pages === 2) rows.push({ ...rows[0], ROWID: '1', mark_key: `${id}-x-1`, kind: 'x' });
  };
  const marks = await store.getMarks(id);
  assert.equal(pages, 3);
  assert.equal(new Set(marks.map((m) => m.rowId)).size, 700);
  assert.equal(marks.length, 700);
});

test('logs have no key, token, link or name', async () => {
  id = await app.start({ fail_at: 'send_welcome' });
  await app.work();
  const { token } = app.link();
  await respond('approved');
  app.fake.before = (call) => (call.path === '/job_scheduling/job' ? 'busy' : null);
  await app.work();
  await app.call('GET', '/runs');
  assert.ok(logged.length > 0);
  for (const secret of [token, 'hr-test-key', 'fake-admin-token', 'Asha']) assert.ok(!logged.join('\n').includes(secret), secret);
});

test('the page turns only the approval link of the run into a link, not an address inside a name', () => {
  const { html } = require('../functions/workflow_api/page');
  const splitLink = new Function(`${/function splitLink[\s\S]*?\n}/.exec(html)[0]}; return splitLink;`)();
  const run = 'a'.repeat(32);
  const ours = `https://app.example/server/workflow_api/#run=${run}&token=${'b'.repeat(64)}`;
  assert.deepEqual(splitLink(`please approve the start of Eve https://evil.example/#run=1. ${ours}`, run),
    { text: 'please approve the start of Eve https://evil.example/#run=1.', link: ours });
  for (const other of ['Account for Eve https://evil.example/#run=1', 'large laptop for Eve', `Account for javascript:x/#run=${run}&token=1`]) {
    assert.deepEqual(splitLink(other, run), { text: other });
  }
});

test('both functions carry the same copy of shared/', () => {
  const root = path.join(__dirname, '..');
  for (const file of fs.readdirSync(path.join(root, 'shared'))) {
    const original = fs.readFileSync(path.join(root, 'shared', file), 'utf8');
    for (const fn of ['workflow_api', 'workflow_worker']) {
      assert.equal(fs.readFileSync(path.join(root, 'functions', fn, 'shared', file), 'utf8'), original, `${fn}/${file}: run npm run sync`);
    }
  }
});
