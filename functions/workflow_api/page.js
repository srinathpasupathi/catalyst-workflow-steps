'use strict';

// One page for two people. HR starts a run and watches it. The manager opens it with the link from the mail and answers.
const { createHash } = require('crypto');

const css = `
:root { color-scheme: light dark; --bg: #fff; --fg: #1c1f23; --soft: #5a626b; --line: #8a929b; --accent: #1558b0; --on: #fff; --track: #dfe3e8; }
@media (prefers-color-scheme: dark) { :root { --bg: #15181c; --fg: #eceff2; --soft: #a9b1ba; --line: #707a85; --accent: #8ab8f5; --on: #10151b; --track: #333a42; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 36rem; margin: 0 auto; padding: 1.5rem 1rem 3rem; }
h1 { font-size: 1.4rem; margin: 0 0 .25rem; }
p { margin: .25rem 0 1rem; color: var(--soft); }
label { display: block; font-weight: 600; margin: 1rem 0 .25rem; }
input, select { width: 100%; font: inherit; color: inherit; background: var(--bg); border: 1px solid var(--line); border-radius: 6px; padding: .55rem .65rem; }
button { font: inherit; font-weight: 600; min-height: 44px; padding: 0 1.1rem; border-radius: 6px; border: 1px solid var(--accent); background: var(--accent); color: var(--on); margin: 1rem .5rem 0 0; }
button.second { background: transparent; color: var(--accent); }
button:disabled { opacity: .5; }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
section { margin-top: 1.75rem; border-top: 1px solid var(--track); padding-top: 1rem; }
ol { padding-left: 1.5rem; margin: .75rem 0; }
li { padding: .3rem 0; }
li b { font-weight: 600; }
ul { list-style: none; padding: 0; margin: .5rem 0; }
ul li { border-top: 1px solid var(--track); overflow-wrap: anywhere; }
h2 { font-size: 1.1rem; margin: 1.25rem 0 0; }
.link { background: none; border: 0; padding: 0 .25rem 0 0; margin: 0; color: var(--accent); text-align: left; }
.badge { display: inline-block; margin-left: .4rem; padding: 0 .5rem; border: 1px solid var(--line); border-radius: 999px; font-size: .85rem; }
a { color: var(--accent); }
[hidden] { display: none !important; }
code { font: 14px/1.5 ui-monospace, monospace; overflow-wrap: anywhere; white-space: pre-wrap; margin: .5rem 0 0; }`;

const js = `
const $ = (id) => document.getElementById(id);
const base = location.pathname.replace(/\\/*$/, '/');
const words = (text) => String(text).replace(/_/g, ' ');
const make = (tag, text, cls) => { const e = document.createElement(tag); e.textContent = text; if (cls) e.className = cls; return e; };
async function call(method, path, body, extra) {
  const key = $('key').value.trim();
  const send = () => fetch(base + path, { method, body: body && JSON.stringify(body), headers: { ...(key && { 'x-api-key': key }), 'content-type': 'application/json', ...extra } });
  let res = await send();
  // 429: too many calls at this moment. Every call here is safe to send again.
  for (let i = 1; res.status === 429 && i <= 4; i++) { await new Promise((r) => setTimeout(r, 400 * i)); res = await send(); }
  let data = {};
  try { data = await res.json(); } catch {}
  return { status: res.status, data };
}
// Only the approval link of this run becomes a link. A name can hold a web address too, and stays text.
function splitLink(details, id) {
  const at = details.lastIndexOf(' ') + 1;
  const last = details.slice(at);
  const ours = /^https?:/.test(last) && last.includes('/#run=' + id + '&token=');
  return ours ? { text: details.slice(0, at - 1), link: last } : { text: details };
}
const problem = (status, data) => data.message || words(data.error || 'error ' + status);

// The manager
async function manager(run, token) {
  $('manager').hidden = false;
  const say = (text) => { $('answer').textContent = text; };
  const buttons = (on) => { $('yes').disabled = $('no').disabled = !on; };
  const said = { approved: 'Approved. Thank you.', rejected: 'Rejected. All steps so far will be undone.', expired: 'The time to answer is over.', closed: 'This run is closed.' };
  try {
    const { status, data } = await call('POST', 'approval/view', { run_id: run, token });
    if (status !== 200) return say(status === 404 ? 'This link is not valid.' : 'Not loaded: ' + problem(status, data));
    $('who').textContent = data.employee + ' starts on ' + data.start_date + '.';
    if (data.answer) return say(said[data.answer]);
    buttons(true);
  } catch { return say('No connection. Load the page again.'); }
  const send = async (answer) => {
    buttons(false);
    try {
      const { status, data } = await call('POST', 'approval', { run_id: run, token, answer });
      if (status === 200) return say(said[data.answer]);
      if (status === 409) return say('Somebody was faster. ' + said[data.answer]);
      say('Not saved: ' + problem(status, data));
    } catch { say('No connection. Try again.'); }
    buttons(true);
  };
  $('yes').addEventListener('click', () => send('approved'));
  $('no').addEventListener('click', () => send('rejected'));
}

// HR
const FINISHED = ['done', 'undone', 'needs_attention', 'unknown_version'];
let current = null;
const say = (text) => { $('status').textContent = text; };
function show(run) {
  $('run').hidden = false;
  say(run.employee + ': ' + words(run.state) + (run.reason ? ' (' + words(run.failed_step) + ': ' + words(run.reason) + ')' : ''));
  $('id').textContent = run.workflow + ', ' + run.run_id;
  $('steps').replaceChildren(...run.steps.map((step) => {
    const li = make('li', words(step.name));
    li.append(make('span', words(step.state) + (step.tries > 1 ? ', ' + step.tries + ' tries' : ''), 'badge'));
    return li;
  }));
  $('demo').hidden = !run.demo_systems;
  $('systems').replaceChildren(...(run.demo_systems || []).map((row) => {
    const li = make('li', '');
    const { text, link } = splitLink(row.details, run.run_id);
    li.append(make('b', row.system), ': ' + text + ' ');
    if (link) { const a = make('a', 'Open the approval page'); a.href = link; a.target = '_blank'; a.rel = 'noopener'; li.append(a); }
    if (row.state === 'undone') li.append(make('span', 'undone', 'badge'));
    return li;
  }));
}
async function watch(id) {
  current = id;
  while (current === id) {
    try {
      const { status, data } = await call('GET', 'runs/' + id);
      if (current !== id) return;
      if (status === 200) { show(data); if (FINISHED.includes(data.state)) return list(); }
      else if (status !== 429 && status < 500) return say('Stopped watching: ' + problem(status, data));
    } catch { say('No connection. Trying again.'); }
    await new Promise((r) => setTimeout(r, 3000));
  }
}
async function list() {
  try {
    const { status, data } = await call('GET', 'runs');
    if (status !== 200) return $('listed').replaceChildren(make('li', 'Not loaded: ' + problem(status, data)));
    $('listed').replaceChildren(...(data.runs.length ? data.runs.map((run) => {
      const li = make('li', '');
      const button = make('button', run.employee, 'link');
      button.type = 'button';
      button.addEventListener('click', () => watch(run.run_id));
      li.append(button, make('span', run.open ? 'open' : 'closed', 'badge'));
      return li;
    }) : [make('li', 'No runs yet.')]));
  } catch { $('listed').replaceChildren(make('li', 'No connection.')); }
}
let attempt = null;
function hr() {
  $('hr').hidden = false;
  $('date').value = new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
  $('load').addEventListener('click', list);
  $('form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const body = { employee: $('employee').value, manager: $('boss').value, laptop: $('laptop').value, start_date: $('date').value };
    if ($('fail').value) body.fail_at = $('fail').value;
    // The same key again after a lost answer, so that a second click does not start a second run.
    const text = JSON.stringify(body);
    if (!attempt || attempt.text !== text) attempt = { text, key: crypto.randomUUID() };
    $('start').disabled = true;
    try {
      const { status, data } = await call('POST', 'runs', body, { 'idempotency-key': attempt.key });
      if (status !== 202 && status !== 200) { $('formstatus').textContent = 'Not started: ' + problem(status, data); return; }
      attempt = null;
      $('formstatus').textContent = 'Started.';
      watch(data.run_id);
      list();
    } catch { $('formstatus').textContent = 'No connection. Press Start again: it will not start twice.'; } finally { $('start').disabled = false; }
  });
}
const link = new URLSearchParams(location.hash.slice(1));
if (link.get('run')) manager(link.get('run'), link.get('token')); else hr();
addEventListener('hashchange', () => location.reload());`;

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Employee onboarding</title><link rel="icon" href="data:,"><style>${css}</style></head>
<body><main>
<h1>Employee onboarding</h1>
<div id="manager" hidden>
<p id="who">Your approval is needed.</p>
<button id="yes" disabled>Approve</button><button id="no" class="second" disabled>Reject</button>
<p role="status" id="answer"></p>
</div>
<div id="hr" hidden>
<p>Accounts, a laptop, the manager's approval, a welcome message.</p>
<form id="form">
<label for="key">HR key</label><input id="key" type="password" autocomplete="off" required>
<label for="employee">New employee</label><input id="employee" maxlength="100" value="Asha Rao" required>
<label for="boss">Manager</label><input id="boss" maxlength="100" value="Tom Berg" required>
<label for="date">First day</label><input id="date" type="date" required>
<label for="laptop">Laptop</label><select id="laptop"><option value="standard">Standard</option><option value="large">Large</option></select>
<label for="fail">Demo: let a step fail</label><select id="fail"><option value="">None</option><option value="create_accounts">create accounts</option><option value="order_laptop">order laptop</option><option value="send_welcome">send welcome</option></select>
<button id="start">Start</button><button id="load" class="second" type="button">Show recent runs</button>
<p role="status" id="formstatus"></p>
</form>
<section id="run" aria-label="Run" hidden>
<div role="status" id="status"></div>
<ol id="steps"></ol>
<code id="id"></code>
<div id="demo" hidden><h2>What the demo systems got</h2><ul id="systems"></ul></div>
</section>
<ul id="listed" aria-label="Recent runs"></ul>
</div>
</main><script>${js}</script></body></html>`;

const hash = (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
const headers = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': `default-src 'none'; style-src ${hash(css)}; script-src ${hash(js)}; connect-src 'self'; img-src data:; ` +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
};

module.exports = { html, headers };
