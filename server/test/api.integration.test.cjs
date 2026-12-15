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
const ownerSessionSecret = crypto.randomBytes(48).toString('base64url');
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
  const otherDeviceId = 'ci-device-' + crypto.randomUUID();
  const otherDeviceToken = crypto.randomBytes(32).toString('base64url');
  const port = await freePort();
  let child;
  try {
    const schema = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8');
    await pool.query(schema);
    await pool.query('DELETE FROM audit_log');
    await pool.query('DELETE FROM orders');
    await pool.query('DELETE FROM sync_events');
    await pool.query('DELETE FROM inventory_snapshots');
    await pool.query('DELETE FROM expense_snapshots');
    await pool.query('DELETE FROM devices');
    await pool.query('INSERT INTO devices(device_id,token_sha256,label) VALUES($1,$2,$3)', [deviceId, digest(deviceToken), 'CI test device']);
    await pool.query('INSERT INTO devices(device_id,token_sha256,label) VALUES($1,$2,$3)', [otherDeviceId, digest(otherDeviceToken), 'CI second device']);

    child = spawn(process.execPath, ['src/server.cjs'], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATABASE_URL: databaseUrl, OWNER_TOKEN_SHA256: digest(ownerToken), OWNER_SESSION_SECRET: ownerSessionSecret },
      stdio: 'inherit'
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

    const metadataConflict = { ...event, eventType: 'order.delete' };
    response = await fetch(base + '/v1/device/sync/events', { method: 'POST', headers, body: JSON.stringify({ events: [metadataConflict] }) });
    assert.equal((await response.json()).rejected.length, 1, 'same event ID with changed metadata must conflict');

    const mismatched = { ...event, eventId: crypto.randomUUID(), deviceId: 'another-device' };
    response = await fetch(base + '/v1/device/sync/events', { method: 'POST', headers, body: JSON.stringify({ events: [mismatched] }) });
    assert.equal((await response.json()).rejected.length, 1);

    const otherHeaders = { authorization: 'Bearer ' + otherDeviceToken, 'content-type': 'application/json' };
    const takeover = { ...event, eventId: crypto.randomUUID(), deviceId: otherDeviceId, payload: { ...order, total: 999999 } };
    response = await fetch(base + '/v1/device/sync/events', { method: 'POST', headers: otherHeaders, body: JSON.stringify({ events: [takeover] }) });
    assert.equal((await response.json()).rejected.length, 1, 'a second device must not take ownership of an existing order');

    response = await fetch(base + '/v1/owner/summary?from=2026-01-01&to=2099-12-31', { headers: { authorization: 'Bearer ' + ownerToken } });
    assert.equal(response.status, 401, 'the long-lived owner secret must not be accepted as an API session');

    response = await fetch(base + '/v1/owner/session', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ownerToken: 'incorrect-owner-secret' })
    });
    assert.equal(response.status, 401);

    response = await fetch(base + '/v1/owner/session', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ownerToken })
    });
    assert.equal(response.status, 200);
    const session = await response.json();
    assert.equal(session.expiresIn, 1800);
    const ownerHeaders = { authorization: 'Bearer ' + session.accessToken };

    response = await fetch(base + '/v1/owner/summary?from=2026-01-01&to=2099-12-31', { headers: ownerHeaders });
    assert.equal(response.status, 200);
    const summary = await response.json();
    assert.equal(summary.receipt_count, 1);
    assert.equal(summary.active_receipt_count, 1);
    assert.equal(summary.gross_total, '250000');
    assert.equal(summary.cash_total, '50000');
    assert.equal(summary.card_total, '200000');

    const inventoryEventId = crypto.randomUUID();
    const inventoryEvent = {
      eventId: inventoryEventId, deviceId, eventType: 'inventory.snapshot',
      aggregateType: 'inventory', aggregateId: 'current', createdAt: new Date().toISOString(),
      payload: { items: [{ id: 'I-1', name: 'گوشت', unit: 'کیلو', stock: 12, min: 3 }] }
    };
    response = await fetch(base + '/v1/device/sync/events', { method: 'POST', headers, body: JSON.stringify({ events: [inventoryEvent] }) });
    assert.deepEqual(await response.json(), { accepted: [inventoryEventId], duplicates: [], rejected: [] });

    response = await fetch(base + '/v1/owner/inventory', { headers: ownerHeaders });
    assert.equal(response.status, 200);
    const inventory = await response.json();
    assert.equal(inventory.available, true);
    assert.equal(inventory.items[0].stock, 12);
    assert.equal(inventory.items[0].min, 3);

    const expenseEventId = crypto.randomUUID();
    const expenseEvent = {
      eventId: expenseEventId, deviceId, eventType: 'expense.snapshot',
      aggregateType: 'expense', aggregateId: 'current', createdAt: new Date().toISOString(),
      payload: { items: [{ id: 'E-1', createdAt: new Date().toISOString(), amount: 40000 }] }
    };
    response = await fetch(base + '/v1/device/sync/events', { method: 'POST', headers, body: JSON.stringify({ events: [expenseEvent] }) });
    assert.deepEqual(await response.json(), { accepted: [expenseEventId], duplicates: [], rejected: [] });

    response = await fetch(base + '/v1/owner/summary?from=2026-01-01&to=2099-12-31', { headers: ownerHeaders });
    const finalSummary = await response.json();
    assert.equal(finalSummary.expense_total, '40000');
    assert.equal(finalSummary.net_total, '210000');

    await pool.query('UPDATE devices SET revoked_at=now() WHERE device_id=$1', [deviceId]);
    response = await fetch(base + '/v1/device/sync/events', { method: 'POST', headers, body: JSON.stringify({ events: [{ ...event, eventId: crypto.randomUUID() }] }) });
    assert.equal(response.status, 401, 'revoked device credentials must stop working');

    response = await fetch(base + '/v1/owner/summary?from=bad&to=2026-12-31', { headers: ownerHeaders });
    assert.equal(response.status, 400);

    response = await fetch(base + '/v1/owner/summary?from=2026-01-01&to=2099-12-31', { method: 'POST', headers: ownerHeaders });
    assert.equal(response.status, 404);

    // Exercise the per-device request window only after all functional sync assertions.
    const malformedBodyHeaders = { authorization: 'Bearer ' + otherDeviceToken, 'content-type': 'application/json' };
    for (let i = 0; i < 120; i++) {
      response = await fetch(base + '/v1/device/sync/events', {
        method: 'POST', headers: malformedBodyHeaders, body: JSON.stringify({ events: [] })
      });
      assert.equal(response.status, 400, 'requests below the device rate limit should reach payload validation');
    }
    response = await fetch(base + '/v1/device/sync/events', {
      method: 'POST', headers: malformedBodyHeaders, body: JSON.stringify({ events: [] })
    });
    assert.equal(response.status, 429, 'the device sync endpoint must enforce its per-device request limit');
  } finally {
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 3000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
      });
    }
    await pool.query('DELETE FROM audit_log').catch(() => {});
    await pool.query('DELETE FROM orders').catch(() => {});
    await pool.query('DELETE FROM sync_events').catch(() => {});
    await pool.query('DELETE FROM inventory_snapshots').catch(() => {});
    await pool.query('DELETE FROM expense_snapshots').catch(() => {});
    await pool.query('DELETE FROM devices WHERE device_id IN ($1,$2)', [deviceId, otherDeviceId]).catch(() => {});
    await pool.end().catch(() => {});
  }
});
