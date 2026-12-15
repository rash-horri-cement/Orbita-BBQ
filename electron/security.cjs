'use strict';
const crypto = require('node:crypto');

function verifyOwnerPassword(rawState, password) {
  if (typeof rawState !== 'string' || typeof password !== 'string' || password.length < 1 || password.length > 1024) return false;
  let state;
  try { state = JSON.parse(rawState); } catch { return false; }
  const expected = state?.settings?.ownerPasswordHash;
  if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/i.test(expected)) return false;
  const actual = crypto.createHash('sha256').update('orbita-bbq-owner-v1|' + password, 'utf8').digest('hex');
  return crypto.timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'));
}

module.exports = { verifyOwnerPassword };
