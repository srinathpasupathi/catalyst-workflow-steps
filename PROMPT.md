# Setup prompt

Open this folder in Claude Code, Codex or Cursor on a machine with Node 24 and the Catalyst CLI, and paste this:

```text
Set up this workflow in my own Catalyst by Zoho project. Read README.md and AGENTS.md first.

1. Check that Node is version 22 or later, that the Catalyst CLI is installed and that I am logged in. If not, tell me what to run.
2. Read "When not to use this" in README.md with me. Ask which data center I use and what my process is, and tell me if Catalyst Circuits fits better.
3. Show me my Catalyst projects and ask which one to use. Do not pick one yourself. Run catalyst init for it and keep the existing catalyst.json.
4. Create the three tables exactly as in README.md. If you cannot create tables, give me the steps for the console and wait. Check with me that run_id and start_key in WorkflowRuns, mark_key in WorkflowMarks and op_key in DemoSystems are unique columns.
5. Ask me for the name of a function job pool that I have, or guide me through a new one in the console.
6. Run npm run setup and npm test. Stop if a test fails.
7. Copy both catalyst-config.example.json files to catalyst-config.json in the same folders. Tell me to run npm run new-keys myself and to put the values in. Do not ask me to paste a key or a secret into this chat, and do not commit these files.
8. Tell me what will be deployed and where, and ask me before you run: catalyst deploy --only functions:workflow_api,functions:workflow_worker
9. Put the URL of workflow_api into APP_URL of workflow_worker, and ask me before you deploy again.
10. Guide me through the cron that submits workflow_worker every 5 minutes with the job parameter action = sweep.
11. Help me try it with the stand-ins: approve one run, reject one, and start one with fail_at = send_welcome.
12. Then ask me about my own steps. For each one: how do I recognise a repeat in the other system, how do I undo it, and what cannot be undone? Write them as a new version in shared/onboarding.js, add tests, and run npm run sync and npm test. Do not call a real system before I say so.
```
