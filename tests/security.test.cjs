'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { verifyOwnerPassword } = require('../electron/security.cjs');

function hash(password) {
  return crypto.createHash('sha256').update('orbita-bbq-owner-v1|' + password).digest('hex');
}

test('main process accepts only the configured owner password', () => {
  const state = JSON.stringify({ settings: { ownerPasswordHash: hash('owner-secret-123') } });
  assert.equal(verifyOwnerPassword(state, 'owner-secret-123'), true);
  assert.equal(verifyOwnerPassword(state, 'wrong-password'), false);
});

test('missing, malformed and empty owner credentials are rejected', () => {
  assert.equal(verifyOwnerPassword('not-json', 'owner-secret-123'), false);
  assert.equal(verifyOwnerPassword(JSON.stringify({ settings: {} }), 'owner-secret-123'), false);
  assert.equal(verifyOwnerPassword(JSON.stringify({ settings: { ownerPasswordHash: 'bad' } }), 'owner-secret-123'), false);
  assert.equal(verifyOwnerPassword(JSON.stringify({ settings: { ownerPasswordHash: hash('owner-secret-123') } }), ''), false);
});
