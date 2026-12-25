'use strict';

// Throw this in a step when another try makes no sense, for example when the other system says no.
class GiveUp extends Error {}

module.exports = { GiveUp };
