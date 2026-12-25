'use strict';

// Stand-ins for the account system, the laptop shop and the mail service. They only write rows into the table
// DemoSystems. Put the calls to your real systems here.
//
// They behave the way you want a real system to behave:
//   perform   with a key that was used before, it does nothing new and returns the first reference
//   takeBack  also works when there is nothing to take back, and then blocks a late `perform` with the same key
const { GiveUp } = require('./give-up');

const reference = (row) => ({ reference: `demo-${row.rowId}` });

function demoSystems(store, runId) {
  return {
    async perform(key, system, details) {
      const { row } = await store.addDemoRow({ key, runId, system, details, state: 'active' });
      if (row.state === 'undone') throw new GiveUp('Taken back before');
      return reference(row);
    },
    async takeBack(key, system) {
      const { row } = await store.addDemoRow({ key, runId, system, details: 'Taken back before it was there', state: 'undone' });
      if (row.state !== 'undone') await store.setDemoState(row.rowId, 'undone');
      return reference(row);
    }
  };
}

module.exports = { demoSystems };
