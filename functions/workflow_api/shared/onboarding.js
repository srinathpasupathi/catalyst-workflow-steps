'use strict';

// The workflow: a new employee starts. This is the file to change for your own process.
//
// A run keeps the version it started with. To change the steps, add a version and set `current` to it. Leave the old
// one here until no open run uses it.
//
// A step has a name (up to 20 letters, digits and _), and either
//   do    the work. It gets a key that is the same on every try, so the other system can recognise a repeat.
//   undo  optional. Runs when a later step fails for good. It also has to work when `do` never got through.
// or
//   waitMs  wait for the manager's answer, at most this long. No job runs in the meantime.
const { GiveUp } = require('./give-up');

const DAY = 24 * 60 * 60 * 1000;

// Lets you see the undo steps on the status page. Remove it in your own workflow.
function demoFailure(input, step) {
  if (input.fail_at === step) throw new GiveUp('Demo failure');
}

const versions = {
  1: [
    {
      name: 'create_accounts',
      do: async ({ input, key, outside }) => {
        demoFailure(input, 'create_accounts');
        return outside.perform(key, 'accounts', `Mail and chat account for ${input.employee}`);
      },
      undo: ({ key, outside }) => outside.takeBack(key, 'accounts')
    },
    {
      name: 'order_laptop',
      do: async ({ input, key, outside }) => {
        demoFailure(input, 'order_laptop');
        return outside.perform(key, 'laptop shop', `${input.laptop} laptop for ${input.employee}, needed on ${input.start_date}`);
      },
      undo: ({ key, outside }) => outside.takeBack(key, 'laptop shop')
    },
    {
      name: 'ask_manager',
      do: ({ input, key, outside, approvalLink }) =>
        outside.perform(key, 'mail', `To ${input.manager}: please approve the start of ${input.employee}. ${approvalLink}`)
    },
    { name: 'approval', waitMs: 7 * DAY },
    {
      name: 'send_welcome',
      do: async ({ input, key, outside }) => {
        demoFailure(input, 'send_welcome');
        return outside.perform(key, 'mail', `To ${input.employee}: welcome! See you on ${input.start_date}.`);
      }
    }
  ]
};

const isText = (value, max) => typeof value === 'string' && value.trim() !== '' && value.length <= max;

// Checks what the API got. Returns { input } or { problem }.
function checkInput(body) {
  const { employee, manager, laptop = 'standard', start_date: date, fail_at: failAt } = body || {};
  if (!isText(employee, 100) || !isText(manager, 100)) return { problem: 'employee and manager must be texts of 1 to 100 characters' };
  if (!['standard', 'large'].includes(laptop)) return { problem: 'laptop must be standard or large' };
  const day = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00Z`) : new Date(NaN);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== date) return { problem: 'start_date must be a day like 2027-02-01' };
  if (failAt !== undefined && !['create_accounts', 'order_laptop', 'send_welcome'].includes(failAt)) return { problem: 'fail_at must be the name of a step with work' };
  return { input: { employee: employee.trim(), manager: manager.trim(), laptop, start_date: date, ...(failAt && { fail_at: failAt }) } };
}

module.exports = { name: 'onboarding', current: 1, versions, checkInput };
