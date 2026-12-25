'use strict';

// Runs a workflow step by step. Nothing here knows Catalyst, and nothing here knows what the steps do.
//
// A run has one row in WorkflowRuns with its input and its version. What happened is written as marks in WorkflowMarks.
// Each mark can exist only once, and every decision is made from the marks:
//   submit 1, 2, ...  a job was handed to Catalyst
//   run 1, 2, ...     a job started to work. Its beat_at shows that it is alive
//   try i*100+k       try number k of step i begins. Written before the work, so each one is used at most once
//   done i            step i is finished, with what it returned
//   wait i            step i waits for a person since then
//   answer 0          approved, rejected or expired. The first one counts
//   fate 0            all steps are done, or the run turns back. The first one counts
//   undotry, undone   the same as try and done, for the undo of a step
//   end 0             finished
const { randomUUID } = require('crypto');
const { setTimeout: sleep } = require('timers/promises');
const { GiveUp } = require('./give-up');

const MINUTE = 60 * 1000;
const TRIES = 3; // for each step, over all jobs
const TRY_LIMIT_MS = 1 * MINUTE;
// A job without a sign of life for this long counts as dead. Must be longer than one try.
const LEASE_MS = 3 * MINUTE;
// After this, a job starts nothing new. It hands over to the next one.
const RUN_LIMIT_MS = 6 * MINUTE;
// Ends a job that hangs. By default, Catalyst itself stops a job function only after 15 minutes.
const HARD_LIMIT_MS = 10 * MINUTE;
const MAX_WAIT_MS = 60 * MINUTE; // between two jobs that get nowhere
const MAX_DATA = 2000; // characters that a step may return, as JSON

const tryId = (i, k) => i * 100 + k;

function look(marks, now) {
  const by = {};
  for (const mark of marks) (by[mark.kind] ??= new Map()).set(mark.n, mark);
  const all = (kind) => [...(by[kind]?.values() ?? [])];
  const newest = (kind) => all(kind).reduce((a, b) => (a && a.n > b.n ? a : b), null);
  const run = newest('run');
  const lastSubmit = newest('submit');
  const lastProgress = Math.max(0, ...['done', 'wait', 'answer', 'fate', 'undone'].flatMap(all).map((m) => m.markedAt));
  return {
    get: (kind, n = 0) => by[kind]?.get(n),
    isMine: (token) => Boolean(run) && run.token === token,
    tries: (kind, i) => all(kind).filter((m) => Math.floor(m.n / 100) === i).length,
    run,
    alive: Boolean(run) && !run.ended && now - run.beatAt < LEASE_MS,
    lastSubmit,
    // A job was submitted, and no run has begun since.
    pending: Boolean(lastSubmit) && (!run || run.data.submit < lastSubmit.n),
    idleSubmits: all('submit').filter((m) => m.markedAt >= lastProgress).length
  };
}

// What comes next? A plain function of the marks, so every job and every request comes to the same answer.
function plan(steps, seen) {
  if (seen.get('end')) return { act: 'nothing' };
  const fate = seen.get('fate');
  if (!fate) {
    const i = steps.findIndex((_, n) => !seen.get('done', n));
    if (i < 0) return { act: 'fate', data: { way: 'done' } };
    if (steps[i].waitMs) {
      const answer = seen.get('answer');
      if (!answer) return { act: 'wait', i };
      if (answer.data.answer === 'approved') return { act: 'done', i, data: answer.data };
      return { act: 'fate', data: { way: 'back', step: steps[i].name, reason: answer.data.answer } };
    }
    if (seen.tries('try', i) < TRIES) return { act: 'try', i };
    return { act: 'fate', data: { way: 'back', step: steps[i].name, reason: 'step_failed' } };
  }
  if (fate.data.way === 'done') return { act: 'end', data: { state: 'done' } };
  // Backwards. A step that was only tried counts too: the other system may have done it.
  for (let i = steps.length - 1; i >= 0; i--) {
    if (!steps[i].undo || !seen.tries('try', i) || seen.get('undone', i)) continue;
    if (seen.tries('undotry', i) < TRIES) return { act: 'undotry', i };
    return { act: 'undone', i, data: { ok: false } };
  }
  const allUndone = steps.every((_, i) => seen.get('undone', i)?.data.ok !== false);
  return { act: 'end', data: { state: allUndone ? 'undone' : 'needs_attention', reason: fate.data.reason, step: fate.data.step } };
}

const stepsOf = (record, workflow) => (Object.hasOwn(workflow.versions, record.version) ? workflow.versions[record.version] : null);

// What the status page shows.
function describe(record, marks, workflow, now) {
  const seen = look(marks, now);
  const steps = stepsOf(record, workflow);
  const end = seen.get('end');
  const fate = seen.get('fate');
  const next = steps && plan(steps, seen);
  let state = 'queued';
  if (end) ({ state } = end.data);
  else if (!steps) state = 'unknown_version';
  else if (fate?.data.way === 'back') state = 'undoing';
  else if (next.act === 'wait' && seen.get('wait', next.i)) state = 'waiting_for_approval';
  else if (seen.run) state = 'running';
  const stateOf = (step, i) => {
    const undone = seen.get('undone', i);
    if (undone) return undone.data.ok === false ? 'undo_failed' : 'undone';
    if (seen.get('done', i)) return 'done';
    if (fate?.data.step === step.name) return fate.data.reason;
    if (step.waitMs && seen.get('wait', i)) return 'waiting';
    return seen.tries('try', i) ? 'started' : 'open';
  };
  return {
    run_id: record.id,
    workflow: `${workflow.name} v${record.version}`,
    state,
    ...(fate?.data.way === 'back' && { reason: fate.data.reason, failed_step: fate.data.step }),
    employee: record.input.employee,
    created_at: new Date(record.createdAt).toISOString(),
    finished_at: end ? new Date(end.markedAt).toISOString() : null,
    steps: (steps || []).map((step, i) => ({ name: step.name, state: stateOf(step, i), tries: seen.tries('try', i) }))
  };
}

const add = (record, kind, n, data, { store, now }) => store.addMark(record.id, kind, n, { token: randomUUID(), now: now(), data });

async function submit(record, n, deps) {
  // One caller only gets this number, so many requests at once still submit one job.
  if (!await add(record, 'submit', n, null, deps)) return;
  try {
    await deps.store.submitJob(record.id);
  } catch (err) {
    // The mark stays. When no run shows up in time, nudge() submits again.
    deps.log('Could not submit the job', record.id, err && err.code, err && err.message);
  }
}

// Looks after a run: starts a job if there is something to do and nobody does it. Safe to call at any time.
async function nudge(record, deps) {
  const { store, now, workflow, log } = deps;
  const steps = stepsOf(record, workflow);
  if (!steps) return log('This version is not in the code any more', record.id, record.version);
  let seen = look(await store.getMarks(record.id), now());
  if (seen.get('end')) return record.open ? store.closeRun(record, now()) : undefined;
  if (seen.alive) return undefined;
  const next = plan(steps, seen);
  if (next.act === 'wait' && seen.get('wait', next.i)) {
    if (now() - seen.get('wait', next.i).markedAt < steps[next.i].waitMs) return undefined;
    // Too late. If the manager answers at this moment, only one of the two marks gets in.
    await add(record, 'answer', 0, { answer: 'expired' }, deps);
    seen = look(await store.getMarks(record.id), now());
  }
  const { lastSubmit, pending, idleSubmits } = seen;
  if (!lastSubmit) return submit(record, 1, deps);
  // The job may only be waiting for room in the job pool. Wait longer each time.
  const patience = Math.min(LEASE_MS * 2 ** Math.max(idleSubmits - 1, 0), MAX_WAIT_MS);
  if ((pending || idleSubmits > 1) && now() - lastSubmit.markedAt < patience) return undefined;
  return submit(record, lastSubmit.n + 1, deps);
}

// Does the work of one try. Returns { data } or { error }.
async function work(step, act, record, seen, steps, { outside, approvalLink, log, tryLimitMs = TRY_LIMIT_MS }) {
  const signal = AbortSignal.timeout(tryLimitMs);
  const results = Object.fromEntries(steps.map((s, i) => [s.name, seen.get('done', i)?.data]));
  try {
    // The race ends the wait even if the work ignores the signal.
    const data = await Promise.race([
      step[act === 'try' ? 'do' : 'undo']({
        input: record.input, results, signal, key: `${record.id}-${step.name}`,
        outside: outside(record.id), approvalLink: approvalLink(record.id)
      }),
      new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    ]) ?? null;
    if ((JSON.stringify(data) ?? '').length > MAX_DATA) throw new GiveUp('The step returned too much');
    return { data };
  } catch (err) {
    log('A step failed', record.id, step.name, act, err && err.name, err && err.message);
    return { error: true, final: err instanceof GiveUp };
  }
}

// One job. Returns a word for the log.
async function run(id, deps) {
  const { store, now, workflow, pause = sleep, state = {} } = deps;
  const startedAt = now();
  const token = randomUUID();
  const record = await store.getRun(id);
  if (!record) return 'missing';
  const steps = stepsOf(record, workflow);
  if (!steps) return 'unknown version';

  const before = look(await store.getMarks(id), now());
  if (before.get('end')) { await store.closeRun(record, now()); return 'already finished'; }
  if (before.alive) return 'already running';
  // Two jobs can both get here. Only one can add this mark.
  const mine = { token, now: now(), data: { submit: before.lastSubmit ? before.lastSubmit.n : 0 } };
  if (!await store.addMark(id, 'run', before.run ? before.run.n + 1 : 1, mine)) return 'already running';

  for (;;) {
    // Read the marks again before each step: another job may have taken over.
    const seen = look(await store.getMarks(id), now());
    if (!seen.isMine(token)) return 'replaced';
    if (state.stopped) return 'stopped';
    const { act, i, data } = plan(steps, seen);

    if (act === 'nothing') { await store.closeRun(record, now()); return 'finished'; }
    if (act === 'wait') {
      await add(record, 'wait', i, null, deps);
      await store.endRun(seen.run, now());
      // The answer can come in just before the run ends. Then nobody else starts a job, so look once more.
      if (look(await store.getMarks(id), now()).get('answer')) await nudge(record, deps);
      return 'waiting for a person';
    }
    if (now() - startedAt >= RUN_LIMIT_MS) {
      await store.endRun(seen.run, now());
      await submit(record, (seen.lastSubmit ? seen.lastSubmit.n : 0) + 1, deps);
      return 'handed over';
    }
    if (act !== 'try' && act !== 'undotry') { await add(record, act, i ?? 0, data, deps); continue; }

    await store.beat(seen.run, now());
    const k = seen.tries(act, i) + 1;
    if (k > 1) await pause(1000 * k);
    if (!await add(record, act, tryId(i, k), null, deps)) continue; // a job that was replaced took this try
    // This job may have been stuck for minutes just now. Then another one has gone on, and may already be undoing.
    if (!look(await store.getMarks(id), now()).isMine(token)) return 'replaced';
    const outcome = await work(steps[i], act, record, seen, steps, deps);
    if (!outcome.error) {
      await add(record, act === 'try' ? 'done' : 'undone', i, act === 'try' ? outcome.data : { ok: true }, deps);
    } else if (outcome.final) {
      // No more tries. Only the job in charge may say so.
      if (!look(await store.getMarks(id), now()).isMine(token)) return 'replaced';
      if (act === 'try') await add(record, 'fate', 0, { way: 'back', step: steps[i].name, reason: 'step_failed' }, deps);
      else await add(record, 'undone', i, { ok: false }, deps);
    }
  }
}

// The SDK calls have no time limit of their own, so a job could hang until Catalyst stops it.
function runInTime(id, deps, limitMs = HARD_LIMIT_MS) {
  const state = {};
  let timer;
  const limit = new Promise((resolve) => {
    timer = setTimeout(() => { state.stopped = true; resolve('stopped'); }, limitMs);
  });
  return Promise.race([run(id, { ...deps, state }), limit]).finally(() => clearTimeout(timer));
}

// Goes through all open runs. Finds lost jobs, dead jobs, and approvals that nobody answered in time.
async function sweep(deps) {
  const { store, now, log } = deps;
  const startedAt = now();
  let seen = 0;
  for (let after; ;) {
    const runs = await store.listOpenRuns(after);
    if (!runs.length) return { seen, all: true };
    for (const record of runs) {
      if (now() - startedAt >= RUN_LIMIT_MS) return { seen, all: false };
      try { await nudge(record, deps); } catch (err) { log('Could not look after a run', record.id, err && err.code, err && err.message); }
      seen++;
      after = record.rowId;
    }
  }
}

module.exports = { describe, nudge, run, runInTime, sweep, look, TRIES, TRY_LIMIT_MS, LEASE_MS, RUN_LIMIT_MS, HARD_LIMIT_MS, MAX_WAIT_MS };
