# Multi-step workflow without a workflow engine on Catalyst by Zoho

A workflow of several steps with a person in the middle, on [Catalyst by Zoho](https://catalyst.zoho.com/): one Advanced I/O function, one job function and three Data Store tables. The example is the onboarding of a new employee: create accounts, order a laptop, wait for the manager's approval, send a welcome message, and undo the earlier steps when something fails for good.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

- After a crash, the run goes on from the last finished step.
- Each try of a step is written down before the work begins, and used at most once.
- Waiting for the manager needs no running job, for days.
- When approve and reject arrive at the same moment, one counts and both people see the same answer.
- When a step fails 3 times, or the manager says no, the finished steps are undone in reverse order.
- A run keeps the version of the workflow it started with.

The account system, the laptop shop and the mail service are stand-ins inside this repo. They write rows into a table and nothing else: no account, order or mail is made.

## Status

Tested locally with 34 automated tests on Node 24. They run the real `@zcatalyst` packages over HTTP against a small fake of the Catalyst API (`test/fake-catalyst.js`).

Tested live on 25 December 2026 in the Development environment, India data centre: runs that were approved, rejected, failed and not answered in time, approve and reject at the same moment, several jobs for one run, a job killed in the middle of a step, the sweep from a cron, and a new version while an old run waits. [RESULTS.md](RESULTS.md) has the outputs.

Only tested locally: steps that take too long, the hand-over after 6 minutes, and an undo that fails. Not tested: the Production environment.

## How it fits together

```
HR ------ key ---> Advanced I/O function ---> Data Store: WorkflowRuns, WorkflowMarks
manager - link --> workflow_api                    ^
                        |                          | one row for each try, each finished step,
                        | submits a job            | the answer and each undo
                        v                          |
                  Job Scheduling ---------> job function workflow_worker ---> accounts, laptop shop, mail
                        ^                                                     (stand-ins)
                        | every 5 minutes: look after open runs
                       cron
```

`WorkflowRuns` has one row for each run, with the input and the version. What happens is written to `WorkflowMarks`. Each mark has a unique key, for example the run ID with `done-2` or `answer-0`. Of several jobs or requests that try to write the same mark at the same moment, one succeeds and the others see that it is taken. What comes next is worked out from the marks alone, so every job comes to the same answer.

When a run reaches the approval, the job writes that it waits, and ends. The manager's answer is one more mark, and the request that brings it submits the next job.

## Quickest way

Clone this repo, open it in Claude Code, Codex or Cursor, and paste the prompt from [PROMPT.md](PROMPT.md).

## Doing it yourself

You need a Catalyst project, Node 24 and the Catalyst CLI (`npm install -g zcatalyst-cli`, then `catalyst login`).

1. In the Catalyst console, open Data Store and create three tables. The names have to match exactly.

   `WorkflowRuns`

   | Column | Type | Settings |
   |---|---|---|
   | `run_id` | Var Char, 32 | Is Mandatory, **Is Unique** |
   | `start_key` | Var Char, 64 | Is Mandatory, **Is Unique** |
   | `version_no` | Int | Is Mandatory |
   | `input_hash` | Var Char, 64 | Is Mandatory |
   | `input_text` | Text | Is Mandatory |
   | `state` | Var Char, 10 | Is Mandatory. `open` or `closed` |
   | `created_at` | BigInt | |
   | `finished_at` | BigInt | |

   `WorkflowMarks`

   | Column | Type | Settings |
   |---|---|---|
   | `mark_key` | Var Char, 60 | Is Mandatory, **Is Unique** |
   | `run_id` | Var Char, 32 | Is Mandatory |
   | `kind` | Var Char, 10 | Is Mandatory |
   | `n` | Int | |
   | `token` | Var Char, 36 | Is Mandatory |
   | `marked_at` | BigInt | |
   | `beat_at` | BigInt | |
   | `ended_at` | BigInt | |
   | `data_text` | Text | |

   `DemoSystems`, only for the stand-ins

   | Column | Type | Settings |
   |---|---|---|
   | `op_key` | Var Char, 60 | Is Mandatory, **Is Unique** |
   | `run_id` | Var Char, 32 | Is Mandatory |
   | `system_name` | Var Char, 20 | Is Mandatory |
   | `details` | Text | |
   | `state` | Var Char, 10 | Is Mandatory. `active` or `undone` |

   Times are in milliseconds since 1970. [Is Unique cannot be added later](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/). Remove all permissions of the App User role on the three tables: only the functions need them.

2. In the console, open Job Scheduling and create a [job pool](https://docs.catalyst.zoho.com/en/job-scheduling/help/implementation/create-jobpool/) of type Function with the name `background_tasks`, or use a function pool you already have and put its name into `JOB_POOL`. Its memory [must be higher](https://docs.catalyst.zoho.com/en/job-scheduling/help/jobpool/key-concepts/) than the memory of `workflow_worker`.

3. Link the folder to your project. Check afterwards that the content of `catalyst.json` is unchanged. The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

   ```sh
   catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
   ```

4. Install and test.

   ```sh
   npm run setup
   npm test
   ```

5. Copy the two configs, and make the keys. Both copies are in `.gitignore`.

   ```sh
   cp functions/workflow_api/catalyst-config.example.json functions/workflow_api/catalyst-config.json
   cp functions/workflow_worker/catalyst-config.example.json functions/workflow_worker/catalyst-config.json
   npm run new-keys
   ```

   | Variable | Function | Meaning |
   |---|---|---|
   | `HR_KEY_HASH` | `workflow_api` | The hash that the command printed. Keep the key itself, HR needs it |
   | `APPROVAL_SECRET` | both | The same value in both. The links for the managers are made with it |
   | `JOB_POOL` | both | The name of the job pool |
   | `APP_URL` | `workflow_worker` | The URL of `workflow_api`, for the link in the mail |
   | `SHOW_DEMO_SYSTEMS` | `workflow_api` | `yes` shows on the status page what the stand-ins got, **with the approval link**. Remove it when you use real systems |

6. Deploy. You see the URL of `workflow_api` after the first deploy. Put it into `APP_URL` and deploy again.

   ```sh
   catalyst deploy --only functions:workflow_api,functions:workflow_worker
   ```

7. Create a [pre-defined cron](https://docs.catalyst.zoho.com/en/job-scheduling/help/implementation/submit-job-predefined-cron/) that runs every 5 minutes (as a cron expression, `*/5 * * * *`) and submits a job for `workflow_worker` to the pool, with the job parameter `action` = `sweep`. Set retries to 0. It finds runs whose job died, and approvals that nobody gave in time.

8. Open the URL of `workflow_api` in a browser, enter the HR key and press Start. The approval link appears under "What the demo systems got".

## The API

Set `URL` to the URL of `workflow_api` without a slash at the end, and `KEY` to the HR key.

```sh
# Start a run
curl -i -X POST "$URL/runs" -H "x-api-key: $KEY" -H "content-type: application/json" -H "idempotency-key: hire-1042" \
  -d '{"employee":"Asha Rao","manager":"Tom Berg","laptop":"large","start_date":"2027-02-01"}'

# See where it is
curl "$URL/runs/RUN_ID" -H "x-api-key: $KEY"

# The newest 20 runs
curl "$URL/runs" -H "x-api-key: $KEY"

# The manager's answer: approved or rejected. The token is in the link from the mail
curl -X POST "$URL/approval" -H "content-type: application/json" \
  -d '{"run_id":"RUN_ID","token":"TOKEN","answer":"approved"}'
```

A run looks like this:

```json
{
  "run_id": "5f25...", "workflow": "onboarding v1", "state": "waiting_for_approval", "employee": "Asha Rao",
  "created_at": "2026-12-25T06:00:00.000Z", "finished_at": null,
  "steps": [
    { "name": "create_accounts", "state": "done", "tries": 1 },
    { "name": "order_laptop", "state": "done", "tries": 1 },
    { "name": "ask_manager", "state": "done", "tries": 1 },
    { "name": "approval", "state": "waiting", "tries": 0 },
    { "name": "send_welcome", "state": "open", "tries": 0 }
  ]
}
```

| State of a run | Meaning |
|---|---|
| `queued`, `running` | No job has started yet, or a job works on it |
| `waiting_for_approval` | No job runs |
| `undoing` | A step failed for good, or the manager said no or did not answer in time. `reason` and `failed_step` say which |
| `done` | All steps are done |
| `undone` | Everything that could be undone is undone |
| `needs_attention` | An undo failed 3 times. The step has the state `undo_failed`, and a person has to look |
| `unknown_version` | The version of this run is not in the code any more. Nothing happens until you put it back |

| Answer | When |
|---|---|
| 200 instead of 202 for `POST /runs` | The idempotency key was used before with the same input. You get that run |
| 400 | Bad input. Nothing was stored |
| 401 | Wrong or missing HR key |
| 404 | No such run, or a wrong token for the approval |
| 409 for the approval | The other answer was first, or the time is over. `answer` says which one counts |
| 422 | The idempotency key was used before with other input |
| 413 | The body is larger than 64 KB |
| 429 or 503 | Catalyst is busy. Wait and try again, with the same idempotency key |

Add `"fail_at":"send_welcome"` (or `create_accounts`, `order_laptop`) to the input to see the undo steps.

## Your own workflow

Change `shared/onboarding.js`, and replace `shared/demo-systems.js` with calls to your systems. Then run `npm run sync`, which copies the folder into both functions. A step looks like this:

```js
{
  name: 'order_laptop',
  do: async ({ input, results, key, signal }) => { /* returns something that fits into JSON */ },
  undo: async ({ input, results, key, signal }) => { /* optional */ }
}
```

- **A step can run more than once**, for example when a job dies after the order and before that is written down. `key` is the same on every try. Pass it to the other system as an idempotency key, or look there first whether the order exists.
- **An undo has to work when there is nothing to undo.** A step whose tries all failed is undone too, because the other system may have done the work and only its answer got lost.
- Throw `GiveUp` from `shared/give-up.js` when another try makes no sense. The run then turns back at once.
- Keep a step well below one minute, and pass `signal` on to `fetch`.
- A step with `waitMs` waits for the manager. This example has one answer for each run, so use one such step.

### Changing the steps while runs are open

Do not edit version 1. Add version 2 and make it the current one:

```js
module.exports = { name: 'onboarding', current: 2, versions, checkInput };   // versions = { 1: [...], 2: [...] }
```

New runs take version 2, and open ones finish with version 1. Remove version 1 when no open run has it: `SELECT run_id FROM WorkflowRuns WHERE state = 'open' AND version_no = 1`.

## What happens when something goes wrong

| Case | What happens |
|---|---|
| The same start request arrives twice | One run, if it has the same idempotency key |
| Two jobs start for one run | One can write that it runs. The other one ends |
| The job cannot be submitted | HR gets the run ID anyway. The sweep submits it again after 3 minutes, then with longer and longer waits up to an hour |
| A job dies halfway | After 3 minutes without a sign of life it counts as dead. The next sweep, or a look at the status page, submits a new job |
| An old job wakes up after another one took over | It checks before each step and stops. A step that it was in the middle of can happen twice, with the same key |
| A step throws an error or takes more than a minute | It is tried 3 times over all jobs, then the run turns back |
| Approve and reject at the same moment | One counts. The other person gets 409 and sees the answer that counts |
| The answer comes while the job is just about to wait | The job looks once more after it has ended its work, so the answer is not missed |
| Nobody answers for 7 days | The sweep writes `expired`, and the run turns back |
| An undo fails 3 times | The other undo steps still run. The run ends as `needs_attention` |
| A run takes longer than 6 minutes without a wait | The job hands over to a new one |

These times are settings of this example, in `shared/engine.js` and `shared/onboarding.js`.

## Things that can catch you out

- **Node 20 breaks this without an error.** The `@zcatalyst/*` 1.x packages need Node 22 or later. On Node 20, npm installs 0.0.x versions instead and says nothing. Use Node 24 and `npm run setup`, which uses the lockfiles.
- **Whoever has the approval link can answer.** The link is the manager's key, so do not post it in a channel. If you need to know who answered, let managers sign in with Catalyst Authentication and store the user ID with the answer.
- **A new `APPROVAL_SECRET` breaks the links that are already sent.** The runs wait on, and expire.
- **Do not decide on a GET.** Some mail programs open links by themselves to check them. Here the link only opens the page, and the button sends a POST.
- **A mail cannot be undone.** That is why the welcome message is the last step. Put steps that cannot be taken back at the end.
- **A deploy replaces the environment variables** with those in `catalyst-config.json`. Keep both files complete.
- **Many waiting runs cost reads.** The sweep reads the marks of every open run every 5 minutes. With thousands of them, let it run less often.
- **The tables grow.** Nothing is deleted, and names of people stay in them. Plan when to delete old runs.

## When not to use this

- **You can use Catalyst Circuits.** [Circuits](https://docs.catalyst.zoho.com/en/serverless/help/circuits/introduction/) is the workflow service of Catalyst, with a visual builder, branches, parallel paths, and retries and fallbacks for functions. Take it when your steps are Basic I/O functions and no person is in the middle. As of 25 December 2026, its documentation says that it is not available in the EU, AU, IN, JP, SA and CA data centers, and it describes a wait for a set time but not for a person's answer.
- **You need parallel steps, branches, loops or timers.** This example runs one list of steps in order. A workflow engine such as Temporal has them.
- **People should change the process themselves.** Zoho Creator and Zoho Flow are made for that.
- **All steps fit into one request and need no undo.** Call them one after the other.
- **You need hundreds of steps.** All marks of a run are read before each step.

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-lost-and-found](https://github.com/srinathpasupathi/catalyst-lost-and-found): run a lost and found desk with photos and claims
- [catalyst-order-inventory](https://github.com/srinathpasupathi/catalyst-order-inventory): sell stock without overselling
- [catalyst-asset-tracker](https://github.com/srinathpasupathi/catalyst-asset-tracker): track who has which laptop, camera or key
- [catalyst-expense-approvals](https://github.com/srinathpasupathi/catalyst-expense-approvals): submit, approve and reject expenses with an audit trail

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

[MIT](LICENSE)
