'use strict';

const { createHmac, timingSafeEqual } = require('crypto');

// The token belongs to one run. It is computed, not stored, so a repeated mail has the same link.
function approvalToken(secret, runId) {
  if (!/^[0-9a-f]{64}$/.test(secret || '')) throw new Error('APPROVAL_SECRET is not set correctly');
  return createHmac('sha256', secret).update(`approval ${runId}`).digest('hex');
}

function isApprovalToken(token, secret, runId) {
  const wanted = Buffer.from(approvalToken(secret, runId));
  const given = Buffer.from(typeof token === 'string' ? token : '');
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

// The part after # is not sent to a server when the link is opened, so the token stays out of access logs.
const approvalLink = (appUrl, secret, runId) => `${String(appUrl).replace(/\/+$/, '')}/#run=${runId}&token=${approvalToken(secret, runId)}`;

module.exports = { approvalLink, isApprovalToken };
