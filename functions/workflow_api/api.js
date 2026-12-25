'use strict';

const { createHash, randomBytes, randomUUID, timingSafeEqual } = require('crypto');
const { describe, nudge, look } = require('./shared/engine');
const { isApprovalToken } = require('./shared/approval');

const MAX_TEXT = 10000; // the most characters for input_text

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const answer = (status, body, headers) => ({ status, body, headers });
const isRunId = (id) => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id);

function isHr(key, wanted) {
  if (!/^[0-9a-f]{64}$/.test(wanted || '')) throw new Error('HR_KEY_HASH is not set correctly');
  return typeof key === 'string' && timingSafeEqual(Buffer.from(sha256(key), 'hex'), Buffer.from(wanted, 'hex'));
}

function parse(body) {
  try { return JSON.parse(body) ?? {}; } catch { return null; }
}

// What is stored counts. If the job cannot be started now, the sweep does it later.
async function nudgeLater(record, deps) {
  try { await nudge(record, deps); } catch (err) { deps.log('Could not start the job yet', record.id, err && err.code, err && err.message); }
}

async function start({ headers, body, workflow, openStore, now, log }) {
  const json = parse(body);
  if (!json) return answer(400, { error: 'not_json' });
  const { problem, input } = workflow.checkInput(json);
  if (problem) return answer(400, { error: 'bad_input', message: problem });
  const inputText = JSON.stringify(input);
  if (inputText.length > MAX_TEXT) return answer(413, { error: 'input_too_long' });
  const given = headers['idempotency-key'];
  if (given !== undefined && !/^[\x21-\x7e]{1,200}$/.test(given)) return answer(400, { error: 'bad_idempotency_key' });

  const store = await openStore();
  const id = randomBytes(16).toString('hex');
  const record = await store.insertRun({
    id, inputText, inputHash: sha256(inputText), version: workflow.current, now: now(),
    // The hash also keeps upper and lower case apart: = in ZCQL does not.
    startKey: sha256(given === undefined ? randomUUID() : given)
  });
  if (record.inputHash !== sha256(inputText)) return answer(422, { error: 'idempotency_key_reused', message: 'This key belongs to a run with other input' });
  await nudgeLater(record, { store, workflow, now, log });
  return answer(record.id === id ? 202 : 200, { run_id: record.id });
}

async function status({ id, env, workflow, openStore, now, log }) {
  const store = await openStore();
  const record = isRunId(id) && await store.getRun(id);
  if (!record) return answer(404, { error: 'not_found' });
  const marks = await store.getMarks(record.id);
  if (record.open) await nudgeLater(record, { store, workflow, now, log });
  return answer(200, {
    ...describe(record, marks, workflow, now()),
    ...(env.SHOW_DEMO_SYSTEMS === 'yes' && { demo_systems: (await store.listDemoRows(record.id)).map(({ rowId, ...row }) => row) })
  });
}

// The manager has no key, only the link from the mail. GET never decides anything, because mail programs open links.
async function approval({ body, path, env, workflow, openStore, now, log }) {
  const json = parse(body);
  if (!json) return answer(400, { error: 'not_json' });
  const { run_id: id, token, answer: wanted } = json;
  if (!isRunId(id) || !isApprovalToken(token, env.APPROVAL_SECRET, id)) return answer(404, { error: 'not_found' });
  const store = await openStore();
  const record = await store.getRun(id);
  if (!record) return answer(404, { error: 'not_found' });

  const given = async () => {
    const seen = look(await store.getMarks(id), now());
    return seen.get('answer')?.data.answer ?? (seen.get('fate') ? 'closed' : null);
  };
  const { employee, start_date: startDate } = record.input;
  if (path === '/approval/view') return answer(200, { employee, start_date: startDate, answer: await given() });
  if (!['approved', 'rejected'].includes(wanted)) return answer(400, { error: 'bad_input', message: 'answer must be approved or rejected' });

  let counts = await given();
  if (!counts) {
    // Two answers at the same moment: only one can add this mark.
    await store.addMark(id, 'answer', 0, { token: randomUUID(), now: now(), data: { answer: wanted } });
    counts = await given();
  }
  await nudgeLater(record, { store, workflow, now, log });
  return answer(counts === wanted ? 200 : 409, { answer: counts, ...(counts !== wanted && { error: 'already_answered' }) });
}

async function handle(request) {
  const { method, path, headers, env, openStore } = request;
  const wrongMethod = (allow) => answer(405, { error: 'method_not_allowed' }, { Allow: allow });
  if (path === '/approval' || path === '/approval/view') return method === 'POST' ? approval(request) : wrongMethod('POST');

  const [, id] = /^\/runs(?:\/([^/]+))?$/.exec(path) || [null];
  if (!/^\/runs(\/[^/]+)?$/.test(path)) return answer(404, { error: 'not_found' });
  if (method !== 'GET' && (id || method !== 'POST')) return wrongMethod(id ? 'GET' : 'GET, POST');
  if (!isHr(headers['x-api-key'], env.HR_KEY_HASH)) return answer(401, { error: 'wrong_key' });
  if (id) return status({ ...request, id });
  if (method === 'POST') return start(request);
  const runs = await (await openStore()).listNewestRuns();
  return answer(200, { runs: runs.map((r) => ({ run_id: r.id, employee: r.input.employee, open: r.open, created_at: new Date(r.createdAt).toISOString() })) });
}

module.exports = { handle };
