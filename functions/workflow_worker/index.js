'use strict';

const { openStore } = require('./shared/store');
const { runInTime, sweep } = require('./shared/engine');
const { demoSystems } = require('./shared/demo-systems');
const { approvalLink } = require('./shared/approval');
const workflow = require('./shared/onboarding');

module.exports = async (jobRequest, context) => {
  try {
    const { APP_URL: appUrl, APPROVAL_SECRET: secret, JOB_POOL: jobPool } = process.env;
    if (!/^https?:\/\//.test(appUrl || '')) throw new Error('APP_URL is not set');
    const store = await openStore(context, { jobPool });
    const deps = {
      store, workflow, now: Date.now, log: console.error,
      outside: (runId) => demoSystems(store, runId),
      approvalLink: (runId) => approvalLink(appUrl, secret, runId)
    };
    if (jobRequest.getJobParam('action') === 'sweep') {
      const { seen, all } = await sweep(deps);
      console.log(`Looked after ${seen} open runs${all ? '' : ', and ran out of time'}`);
      return context.closeWithSuccess();
    }
    const outcome = await runInTime(jobRequest.getJobParam('run_id'), deps);
    console.log('Job finished:', outcome);
    if (outcome === 'stopped') context.closeWithFailure(); else context.closeWithSuccess();
  } catch (err) {
    // SDK errors can be plain objects and can carry request headers. Log these two fields only.
    console.error('Job failed', err && err.code, err && err.message);
    context.closeWithFailure();
  }
};
