'use strict';

// Prints a new HR key with its hash, and a new secret for the approval links.
const { createHash, randomBytes } = require('crypto');

const key = randomBytes(32).toString('hex');
console.log(`HR key, shown only now:  ${key}`);
console.log(`HR_KEY_HASH:             ${createHash('sha256').update(key).digest('hex')}`);
console.log(`APPROVAL_SECRET:         ${randomBytes(32).toString('hex')}`);
