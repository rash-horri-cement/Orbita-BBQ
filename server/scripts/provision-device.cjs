'use strict';
const crypto = require('node:crypto');
const { Pool } = require('pg');

async function main() {
  const [deviceId, label = 'Orbita BBQ POS'] = process.argv.slice(2);
  if (!deviceId || deviceId.length < 8 || deviceId.length > 100) {
    throw new Error('Usage: node scripts/provision-device.cjs <device-id> [label]');
  }
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
  if (label.length > 80) throw new Error('Device label must be 80 characters or fewer.');
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  try {
    await pool.query(
      `INSERT INTO devices(device_id,token_sha256,label,revoked_at)
       VALUES($1,$2,$3,NULL)
       ON CONFLICT(device_id) DO UPDATE
       SET token_sha256=EXCLUDED.token_sha256,label=EXCLUDED.label,revoked_at=NULL`,
      [deviceId, tokenHash, label]
    );
    process.stdout.write('Device provisioned. Save this token once in the Windows POS pairing screen:\n' + token + '\n');
  } finally { await pool.end(); }
}
main().catch(error => { process.stderr.write((error.message || 'Provisioning failed.') + '\n'); process.exitCode = 1; });
