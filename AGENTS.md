# Notes for coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

A multi-step workflow with an approval and undo steps on Catalyst by Zoho. Two Node functions, three Data Store tables, one job pool, one cron.

## Layout

- `shared/onboarding.js`: the workflow, with its versions. `shared/demo-systems.js`: stand-ins for the outside systems.
- `shared/engine.js`: the rules, without any Catalyst call. `plan()` works out what comes next from the marks. `shared/store.js`: all SDK calls. `shared/approval.js`: the link for the manager.
- `functions/workflow_api`: Advanced I/O function. `api.js` has the routes, `page.js` the page for HR and for the manager.
- `functions/workflow_worker`: job function. With the parameter `run_id` it works on a run, with `action` = `sweep` it looks after all open runs.
- `functions/*/shared`: copies of `shared/`. Never edit them. Edit `shared/` and run `npm run sync`. A test compares them.
- `RESULTS.md`: what was measured on a live project.
- `test/fake-catalyst.js`: a local stand-in. It knows only what this repo uses.

## Commands

- Install: `npm run setup` (Node 24)
- Test: `npm test`
- Deploy: `catalyst deploy --only functions:workflow_api,functions:workflow_worker`. Ask the user first.

## Catalyst rules this code relies on

- `@zcatalyst/*` 1.x needs Node 22 or later. On Node 20, npm installs 0.0.x without an error. Keep the exact 1.x versions and the lockfiles.
- Always give the scope to `zcAuth.init`. In a job function pass `context`, in Advanced I/O pass `req`.
- Always pass the app to the service class, so calls run with the scope you chose.
- Jobs are submitted with `new JobScheduling(app).JOB.submitJob()`. Params are strings. `job_name` has 1 to 20 characters: letters, digits and underscores.
- A conditional UPDATE is not a lock; use an insert into a unique column.
- The SDK can send a write again after a connection error, so `DUPLICATE_VALUE` can be about your own row. Read the row and compare `token`.
- ZCQL `=` ignores upper and lower case, a unique column does not. IDs here are lower case hex, and the idempotency key is hashed.
- By default, a SELECT returns at most 300 rows. `LIMIT` counts from 1.
- `ROWID` is not the order in time. To read many rows, go on after the last `ROWID` and not with an offset. For the order in time use `created_at` or `marked_at`.
- `INVALID_ID` can also mean that the table is missing. Do not turn it into a 404.
- Rows from ZCQL come back as `{ TableName: {...} }`. Numbers are strings.
- A Text column keeps only as many characters as it has room for, and says nothing. Check the length first.
- SDK calls have no timeout, and API errors are plain objects, not `Error`.

## Do not change

- Never edit or reorder the steps of a version that open runs still use. Add a new version.
- Do not decide anything from `WorkflowRuns.state`. It is a copy for the sweep. The marks count.
- Do not remove the unique columns `run_id`, `start_key`, `mark_key` and `op_key`.
- Write the `try` mark before the work, and check after it that the job is still in charge.
- Do not keep a job running while it waits for a person.
- After a job has ended for a wait, it looks for an answer once more. Without that, an answer can be missed until the next sweep.
- Undo every step that was tried, not only those that are done.
- Do not decide an approval on a GET.
- On the page, only the approval link of the run becomes a link. Names can contain web addresses.
- `TRY_LIMIT_MS`, `LEASE_MS`, `RUN_LIMIT_MS` and `HARD_LIMIT_MS` belong together. A test checks them.
- Do not log a whole SDK error, the job context, a key, the approval link or the input. Some errors contain the request headers with the access token.
- Do not put a value into ZCQL without one of the checks in `store.js`.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
