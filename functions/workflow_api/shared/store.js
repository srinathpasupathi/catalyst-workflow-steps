'use strict';

// The only file that talks to Catalyst.
const { setTimeout: sleep } = require('timers/promises');
const { zcAuth } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');
const { JobScheduling } = require('@zcatalyst/job-scheduling');

const RUNS = 'WorkflowRuns';
const MARKS = 'WorkflowMarks';
const DEMO = 'DemoSystems';
const PAGE = 300; // by default, the most rows that one SELECT returns

// Everything that goes into a query passes one of these.
const checked = (pattern, what) => (value) => {
  if (!pattern.test(String(value))) throw new Error(`Unexpected ${what}`);
  return String(value);
};
const runId = checked(/^[0-9a-f]{32}$/, 'run ID');
const startKey = checked(/^[0-9a-f]{64}$/, 'start key');
const demoKey = checked(/^[0-9a-f]{32}-\w{1,20}$/, 'step key');
const rowId = checked(/^\d{1,19}$/, 'ROWID');

const isBusy = (err) => Boolean(err) && (Number(err.statusCode) === 429 || /TOO_MANY_REQUESTS/.test(String(err.code)));

// By default, Catalyst answers 429 when too many calls run at once. Such a call was not carried out, so it is safe to repeat.
async function patiently(call, tries = 4) {
  for (let n = 1; ; n++) {
    try { return await call(); } catch (err) {
      if (!isBusy(err) || n === tries) throw err;
      await sleep(100 * 2 ** n * (0.5 + Math.random()));
    }
  }
}

const toRun = (row) => ({
  rowId: row.ROWID,
  id: row.run_id,
  version: Number(row.version_no), // numbers come back as strings
  inputHash: row.input_hash,
  input: JSON.parse(row.input_text),
  open: row.state === 'open',
  createdAt: Number(row.created_at)
});
const RUN_COLUMNS = 'ROWID, run_id, version_no, input_hash, input_text, state, created_at';

const toDemo = (row) => ({ rowId: row.ROWID, system: row.system_name, details: row.details, state: row.state });

const toMark = (row) => ({
  rowId: row.ROWID,
  kind: row.kind,
  n: Number(row.n),
  token: row.token,
  markedAt: Number(row.marked_at),
  beatAt: Number(row.beat_at),
  ended: Number(row.ended_at) > 0,
  data: JSON.parse(row.data_text)
});

// source is the request of an Advanced I/O function, or the context of a job function.
async function openStore(source, { jobPool }) {
  if (!/^\w{1,100}$/.test(jobPool || '')) throw new Error('JOB_POOL is not set');
  // Admin scope, because callers have a key or an approval link and are not signed-in Catalyst users. That was checked before.
  // Always pass the app to the service class, so calls run with the scope you chose.
  const app = await zcAuth.init(source, { scope: 'admin' });
  const db = new Datastore(app);
  const jobs = new JobScheduling(app);
  const select = async (table, sql) => (await patiently(() => db.executeZCQLQuery(sql))).map((row) => row[table]);
  const findRun = async (where) => {
    const [row] = await select(RUNS, `SELECT ${RUN_COLUMNS} FROM ${RUNS} WHERE ${where}`);
    return row && toRun(row);
  };

  return {
    // Returns the run that has this start key: the new one, or the one that was there before.
    async insertRun({ id, startKey: key, version, inputHash, inputText, now }) {
      const row = {
        run_id: id, start_key: key, version_no: version, input_hash: inputHash, input_text: inputText,
        state: 'open', created_at: now, finished_at: 0
      };
      try {
        const { ROWID } = await patiently(() => db.table(RUNS).insertRow(row));
        return toRun({ ...row, ROWID });
      } catch (err) {
        // Taken, or a real failure? Look at the row to find out. It can also be our own: the SDK can send a write
        // again after a lost connection. The caller compares the ID.
        const found = await findRun(`start_key = '${startKey(key)}'`);
        if (!found) throw err;
        return found;
      }
    },

    getRun: (id) => findRun(`run_id = '${runId(id)}'`),

    // Only a copy for the sweep and the list. The "end" mark is what counts, so writing this twice does no harm.
    closeRun: (record, now) => patiently(() => db.table(RUNS).updateRow({ ROWID: record.rowId, state: 'closed', finished_at: now })),

    async listOpenRuns(after = '0') {
      return (await select(RUNS, `SELECT ${RUN_COLUMNS} FROM ${RUNS} WHERE state = 'open' AND ROWID > ${rowId(after)} ` +
        `ORDER BY ROWID ASC LIMIT 1, ${PAGE}`)).map(toRun);
    },

    async listNewestRuns() {
      return (await select(RUNS, `SELECT ${RUN_COLUMNS} FROM ${RUNS} WHERE ROWID > 0 ORDER BY created_at DESC LIMIT 1, 20`)).map(toRun);
    },

    async getMarks(id) {
      const marks = [];
      for (;;) {
        // Goes on after the last ROWID and does not count rows: a new row can get a lower ROWID than an old one, so
        // with an offset the pages could shift between two calls. LIMIT counts from 1.
        const after = marks.length ? marks.at(-1).rowId : '0';
        const page = await select(MARKS, `SELECT ROWID, kind, n, token, marked_at, beat_at, ended_at, data_text FROM ${MARKS} ` +
          `WHERE run_id = '${runId(id)}' AND ROWID > ${rowId(after)} ORDER BY ROWID ASC LIMIT 1, ${PAGE}`);
        marks.push(...page.map(toMark));
        if (page.length < PAGE) return marks;
      }
    },

    // True for one caller only, however many try at once: mark_key is unique.
    // A conditional UPDATE is not a lock; use an insert into a unique column.
    async addMark(id, kind, n, { token, now, data = null }) {
      const key = `${runId(id)}-${kind}-${n}`;
      try {
        await patiently(() => db.table(MARKS).insertRow({
          mark_key: key, run_id: id, kind, n, token, marked_at: now, beat_at: now, ended_at: 0,
          data_text: JSON.stringify(data)
        }));
        return true;
      } catch (err) {
        const [row] = await select(MARKS, `SELECT token FROM ${MARKS} WHERE mark_key = '${key}'`);
        if (!row) throw err;
        // Our own row: the insert went through, its answer got lost, and the SDK sent it again.
        return row.token === token;
      }
    },

    // Only the job that owns the mark calls these two.
    beat: (mark, now) => patiently(() => db.table(MARKS).updateRow({ ROWID: mark.rowId, beat_at: now })),
    endRun: (mark, now) => patiently(() => db.table(MARKS).updateRow({ ROWID: mark.rowId, ended_at: now })),

    // Only the ID goes into the job. Everything else stays in the table.
    submitJob: (id) => patiently(() => jobs.JOB.submitJob({
      job_name: `run_${runId(id).slice(0, 12)}`, // 1 to 20 characters
      jobpool_name: jobPool,
      target_type: 'Function',
      target_name: 'workflow_worker',
      params: { run_id: id }
    })),

    // The table behind the stand-ins in demo-systems.js. Returns the row with this key, new or old.
    async addDemoRow({ key, runId: id, system, details, state }) {
      const row = { op_key: demoKey(key), run_id: id, system_name: system, details, state };
      try {
        const { ROWID } = await patiently(() => db.table(DEMO).insertRow(row));
        return { row: toDemo({ ...row, ROWID }) };
      } catch (err) {
        const [found] = await select(DEMO, `SELECT ROWID, system_name, details, state FROM ${DEMO} WHERE op_key = '${demoKey(key)}'`);
        if (!found) throw err;
        return { row: toDemo(found) };
      }
    },
    setDemoState: (id, state) => patiently(() => db.table(DEMO).updateRow({ ROWID: rowId(id), state })),
    async listDemoRows(id) {
      return (await select(DEMO, `SELECT ROWID, system_name, details, state FROM ${DEMO} WHERE run_id = '${runId(id)}' ` +
        `ORDER BY ROWID ASC LIMIT 1, ${PAGE}`)).map(toDemo);
    }
  };
}

module.exports = { openStore, isBusy };
