'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { Pool } = require('pg');

const databaseUrl = process.env.DATABASE_URL;
const ownerToken = crypto.randomBytes(32).toString('base64url');
const deviceToken = crypto.randomBytes(32).toString('base64url');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', error => error ? reject(error) : resolve()));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('PostgreSQL API authenticates, persists idempotently and exposes read-only owner data', { skip: !databaseUrl, timeout: 30000 }, async t => {
  const pool = new Pool({ connectionString: databaseUrl });
  const deviceId = 'ci-device-' + crypto.randomUUID();
  const port = await freePort();
  let child;
  try {
    const schema = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8');
    await pool.query(schema);
    await pool.query('DELETE FROM audit_log');
    await pool.query('DELETE FROM orders');
    await pool.query('DELETE FROM sync_events');
    await pool.query('DELETE FROM devices');
    await pool.query('INSERT INTO devices(device_id,token_sha256,label) VALUES($1,$2,$3)', [deviceId, digest(deviceToken), 'CI test device']);

    child = spawn(process.execPath, ['src/server.cjs'], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATABASE_URL: databaseUrl, OWNER_TOKEN_SHA256: digest(ownerToken) },
      stdio: 'ignore'
    });
    t.after(async () => {
      if (child && child.exitCode === null) {
        child.kill('SIGTERM');
        await new Promise(resolve => {
          const timer = setTimeout(resolve, 3000);
          child.once('exit', () => { clearTimeout(timer); resolve(); });
        });
      }
      await pool.query('DELETE FROM audit_log');
      await pool.query('DELETE FROM orders');
      await pool.query('DELETE FROM sync_events');
      await pool.query('DELETE FROM devices WHERE device_id=$1', [deviceId]);
      await pool.end();
    });

    const base = 'http://127.0.0.1:' + port;
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      if (child.exitCode !== null) throw new Error('API process exited before becoming ready.');
      try {
        const response = await fetch(base + '/health/ready');
        if (response.ok) { ready = true; break; }
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(ready, true, 'API should become ready against PostgreSQL');

    const health = await fetch(base + '/health/live');
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });

    const eventId = crypto.randomUUID();
    const order = {
      id: 'ci-order-1',
      createdAt: new Date().toISOString(),
      total: 250000,
      cashAmount: 50000,
      cardAmount: 200000,
      cancelled: false,
      items: [{ name: 'نمونه', qty: 1, price: 250000 }]
    };
    const event = { eventId, deviceId, eventType: 'order.upsert', aggregateType: 'order', aggregateId: order.id, createdAt: order.createdAt, payload: order };
    const headers = { authorization: 'Bearer ' + deviceToken, 'content-type': 'application/json' };

    assert.equal((await fetch(base + '/v1/device/sync/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ events: [event] }) })).status, 401);

    let response = await fetch(base + '/v1/device/sync/events', { method: 'POST', headers, body: JSON.stringify({ events: [event] }) });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { accepted: [eventId], duplicates: [], rejected: [] });

    response = await fetch(base + '/v1/device/sync/events', { method: 'POST', headers, body: JSON.stringify({ events: [event] }) });
    assert.deepEqual(await response.json(), { accepted: [], duplicates: [eventId], rejected: [] });

    const conflicting = { ...event, payload: { ...order, total: 999999 } };
    response = await fetch(base + '/v1/device/sync/events', { method: 'POST', headers, body: JSON.stringify({ events: [conflicting] }) });
    const conflictBody = await response.json();
    assert.equal(conflictBody.rejected.length, 1);
    assert.match(conflictBody.rejected[0].error, /محتوای متفاوت/);

    const mismatched = { ...event, eventId: crypto.randomUUID(), deviceId: 'another-device' };
    response = await fetch(base + '/v1/device/sync/events', { method: 'POST', headers, body: JSON.stringify({ events: [mismatched] }) });
    assert.equal((await response.json()).rejected.length, 1);

    response = await fetch(base + '/v1/owner/summary?from=2026-01-01&to=2099-12-31', { headers: { authorization: 'Bearer ' + ownerToken } });
    assert.equal(response.status, 200);
    const summary = await response.json();
    assert.equal(summary.receipt_count, 1);
    assert.equal(summary.active_receipt_count, 1);
    assert.equal(summary.gross_total, '250000');
    assert.equal(summary.cash_total, '50000');
    assert.equal(summary.card_total, '200000');

    response = await fetch(base + '/v1/owner/inventory', { headers: { authorization: 'Bearer ' + ownerToken } });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).available, false);

    response = await fetch(base + '/v1/owner/summary?from=bad&to=2026-12-31', { headers: { authorization: 'Bearer ' + ownerToken } });
    assert.equal(response.status, 400);

    response = await fetch(base + '/v1/owner/summary?from=2026-01-01&to=2099-12-31', { method: 'POST', headers: { authorization: 'Bearer ' + ownerToken } });
    assert.equal(response.status, 404);
  } finally {
    if (child && child.exitCode === null) child.kill('SIGTERM');
    await pool.end().catch(() => {});
  }
});
