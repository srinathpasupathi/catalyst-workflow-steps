'use strict';

const http = require('http');
const { createHash } = require('crypto');
const { startFake } = require('./fake-catalyst');
const schema = require('./schema');
const api = require('../functions/workflow_api');
const job = require('../functions/workflow_worker');

const HR_KEY = 'hr-test-key';
const INPUT = { employee: 'Asha Rao', manager: 'Tom Berg', laptop: 'large', start_date: '2027-02-01' };

// Runs the real API function behind a local server, with the fake behind the real SDK.
async function setup() {
  const fake = await startFake(schema);
  const server = http.createServer((req, res) => { Object.assign(req.headers, fake.catalystHeaders); api(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  Object.assign(process.env, {
    HR_KEY_HASH: createHash('sha256').update(HR_KEY).digest('hex'), APPROVAL_SECRET: 'ab'.repeat(32), JOB_POOL: 'background_tasks',
    SHOW_DEMO_SYSTEMS: 'yes', APP_URL: url
  });

  async function call(method, path, { key = HR_KEY, body, idem } = {}) {
    const res = await fetch(url + path, {
      method,
      headers: { ...(key ? { 'x-api-key': key } : {}), ...(idem ? { 'idempotency-key': idem } : {}) },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text && res.headers.get('content-type').includes('json') ? JSON.parse(text) : text };
  }
  let ran = 0;
  return {
    fake, call, url,
    start: async (changes, options) => (await call('POST', '/runs', { body: { ...INPUT, ...changes }, ...options })).body.run_id,
    marks: (kind) => fake.tables.WorkflowMarks.filter((m) => m.kind === kind),
    // Runs all submitted jobs with the real job function, also those that these jobs submit.
    async work() {
      while (ran < fake.jobs.length) {
        const { params } = fake.jobs[ran++];
        await job({ getJobParam: (name) => params[name] }, { catalystHeaders: fake.catalystHeaders, closeWithSuccess() {}, closeWithFailure() {} });
      }
    },
    // What the manager finds in the mail.
    link() {
      const { details } = fake.tables.DemoSystems.find((row) => row.details.includes('#run='));
      const hash = new URLSearchParams(details.split('#')[1]);
      return { run_id: hash.get('run'), token: hash.get('token') };
    },
    systems: () => fake.tables.DemoSystems.map((row) => `${row.op_key.slice(33)} ${row.state}`),
    reset() {
      for (const table of Object.values(fake.tables)) table.length = 0;
      ran = fake.jobs.length = fake.calls.length = 0;
      fake.before = fake.after = null;
    },
    stop() { fake.stop(); server.closeAllConnections(); server.close(); }
  };
}

module.exports = { setup, INPUT };
