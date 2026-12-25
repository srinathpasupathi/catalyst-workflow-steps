# Test results

Measured on 25 December 2026 in the Development environment. These are observations from one morning, not guarantees.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

## Setup

| | |
|---|---|
| Data centre | India |
| Functions | Advanced I/O and job function, stack `node24` |
| Packages | `@zcatalyst/auth` 1.0.1, `@zcatalyst/datastore` 1.0.0, `@zcatalyst/job-scheduling` 1.0.1 |
| Tables | The three from the README, no permissions for App User |
| Job pool | An existing function pool with 1024 MB, through `JOB_POOL` |
| Cron | `*/5 * * * *`, job parameter `action` = `sweep`, no retries |
| Data | Made up. No mail was sent |

The project was shared with other tests at the same time, so the number of 429 answers is only a hint.

Three things were changed for some of the checks and are not in this repo: a separate test function with the same `shared/` folder, a step that kills its own process once, and a version 2 of the workflow. Afterwards the code of this repo was deployed unchanged, and the first section and the five jobs for one run were measured with it.

## The whole way

```bash
curl -X POST "$URL/runs" -H "x-api-key: $KEY" -H "content-type: application/json" -H "idempotency-key: hire-1042" \
  -d '{"employee":"Asha Rao","manager":"Tom Berg","laptop":"large","start_date":"2027-02-01"}'
curl -X POST "$URL/approval" -H "content-type: application/json" -d '{"run_id":"RUN_ID","token":"TOKEN","answer":"approved"}'
```

| Case | End of the run | Steps |
|---|---|---|
| Approved | `done` | All 5 done, 1 try each |
| Rejected | `undone`, reason `rejected` | Accounts and laptop undone |
| `fail_at` = `send_welcome`, approved | `undone`, reason `step_failed` | Laptop undone first, then the accounts |

A run was waiting for approval at the second look, about 2 seconds after the start, and finished at the second look after the answer. During the wait, the mark of the job had an end time and no other job was submitted.

The marks of the third case, in the order in which they were written:

```text
submit 1, run 1, try and done: create_accounts, order_laptop, ask_manager, wait
answer approved, submit 2, run 2, done: approval, try: send_welcome
fate: back, step_failed
undotry and undone: order_laptop
undotry and undone: create_accounts
end: undone
```

## Approve and reject at the same moment

10 runs, each with both answers sent at once over HTTP. A 429 did not reach the function and was sent again (2 times).

```text
approve 409 rejected, reject 200 rejected -> undone     6 runs
approve 200 approved, reject 409 approved -> done       4 runs
```

In the table, each of the 10 runs had one `answer` mark and one new job.

In the test function, 10 rounds with 20 answers at once for one run (10 approve, 10 reject): each time 10 answers with 200, 10 with 409, the same answer in all 20, one `answer` mark and one new job.

## An answer while the job is going to sleep

| Case | Rounds | Result |
|---|---|---|
| The answer is saved just before the job writes that it has ended | 5 | The answer starts no job, because one is still at work. The job sees the answer after its end and submits one |
| The answer comes 5 to 58 ms after the job begins to write its end | 15 | One new job each time, and the run was done |

## Several jobs for one run

- 20 jobs at once in the test function, 3 rounds: one did the work, 19 ended with "already running". One try for each step, three rows in the stand-in systems.
- 5 more real jobs submitted for a new run, 3 runs: each run was waiting for approval, with one try for each step. In the two runs whose marks were read, one job came after the work was over, found nothing to do and ended.
- 12 equal `POST /runs` at once with the same idempotency key: one 202, eleven 200, one run.

## A job that is killed in the middle of a step

The process was killed with SIGKILL after the laptop order was placed and before that was written down. The run was then left alone and only the tables were read.

| Time | What the marks show |
|---|---|
| 11:43:16 | First job: accounts done, first try of the laptop order, then nothing more |
| 11:50:01 | The sweep submits a second job |
| 11:50:02 | Second job starts |
| 11:50:04 | Second try of the laptop order is done, then the mail, then the wait |

The accounts step was not repeated. There was one laptop order, because the second try used the same key.

## Nobody answers in time

With a wait of one minute in version 2, the sweep wrote the answer `expired` and submitted a job. The laptop was undone first, then the accounts. An approval after that got 409 with `expired`.

## A new version while a run waits

A run was started with version 1. Then version 2, with one more step, was deployed as the current version. The old run was approved and finished as `onboarding v1` with its 5 steps. New runs had `onboarding v2` and 6 steps.

## The page and the approval link

- The link from the mail opened the page of the function, showed the name and the date, and both buttons worked.
- A name with `<img src=x onerror=alert(1)>` was shown as text.
- **Found and fixed:** on the HR page, a web address inside a name became a link with the text "Open the approval page". Now only the approval link of the run itself becomes a link. The new rule was checked with the live data of such a run.
- **Found and fixed:** a 429 from Catalyst left the manager with buttons that could not be used. The page now sends the call again, up to 4 times. If the page itself gets a 429, load it again.

The HR page was looked at with the local stand-in for Catalyst, at a width of 375 pixels.

## Keys, links and bad input

| Request | Answer |
|---|---|
| No key, wrong key, key in capitals, key with an addition | 401 |
| Not JSON, `null`, empty or too long name, name as an object, `__proto__` as laptop, 30 February, `fail_at` = `approval` | 400 |
| Body of 70 KB | 413 |
| Unknown run, quotes in the run ID, unknown path | 404 |
| Token of another run, no token, token as an object, token in capitals | 404 |
| `answer` = `expired` | 400 |
| The same answer again | 200 |
| The other answer with a used link, also after the end of the run | 409 |
| Same idempotency key with other input | 422 |

## Logs

The newest 99 log lines of the job function and 100 of the API function were read. They had no name, key, token or link. A failed step is logged with the run ID, the name of the step and the error message.

## Not tested live

- A step that takes more than a minute, a job that hangs, and the hand-over after 6 minutes
- An undo that fails 3 times
- A full job pool
- The wait of 7 days
- The Production environment and other data centres
