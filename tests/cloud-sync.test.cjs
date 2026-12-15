'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createCloudSync, normalizeConfig } = require('../electron/cloud-sync.cjs');

const config = { apiBaseUrl: 'https://pos.example.test/', deviceToken: 'x'.repeat(40) };
function makeStore(events) {
  const state = { events: [...events], delivered: [], failed: [] };
  return {
    state,
    getPendingSyncEvents(limit) { return { events: state.events.filter(e => !state.delivered.includes(e.eventId)).slice(0, limit) }; },
    markSyncEventDelivered(id) { state.delivered.push(id); return true; },
    markSyncEventFailed(id, message) { state.failed.push({ id, message }); return true; }
  };
}
function row(id, payload = { id: 1 }) {
  return { eventId: id, deviceId: 'device-1', eventType: 'order.upsert', aggregateType: 'order', aggregateId: String(payload.id), payload: JSON.stringify(payload), createdAt: '2026-12-15T10:00:00.000Z' };
}

test('only HTTPS cloud endpoints are accepted except loopback test endpoints', () => {
  assert.ok(normalizeConfig(config));
  assert.ok(normalizeConfig({ ...config, apiBaseUrl: 'http://127.0.0.1:8080' }));
  assert.equal(normalizeConfig({ ...config, apiBaseUrl: 'http://example.test' }), null);
  assert.equal(normalizeConfig({ ...config, deviceToken: 'short' }), null);
  assert.equal(normalizeConfig({ ...config, apiBaseUrl: 'https://user:pass@example.test' }), null);
  assert.equal(normalizeConfig({ ...config, apiBaseUrl: 'https://example.test/api' }), null);
  assert.equal(normalizeConfig({ ...config, apiBaseUrl: 'https://example.test/?token=secret' }), null);
  assert.equal(normalizeConfig(null), null);
});

test('sends pending events and acknowledges accepted and duplicate events only', async () => {
  const store = makeStore([row('event-1'), row('event-2', { id: 2 })]);
  let sent;
  const sync = createCloudSync({
    store, getConfig: async () => config,
    fetchImpl: async (url, options) => {
      sent = JSON.parse(options.body);
      return { ok: true, json: async () => ({ accepted: ['event-1'], duplicates: ['event-2'], rejected: [] }) };
    }
  });
  const result = await sync.syncOnce();
  assert.equal(result.state, 'connected');
  assert.equal(result.delivered, 2);
  assert.deepEqual(store.state.delivered, ['event-1', 'event-2']);
  assert.equal(sent.events[0].payload.id, 1);
  assert.equal(sent.events.length, 2);
});

test('keeps permanently rejected events pending and records their reason', async () => {
  const store = makeStore([row('event-rejected')]);
  const sync = createCloudSync({
    store, getConfig: async () => config,
    fetchImpl: async () => ({ ok: true, json: async () => ({ accepted: [], duplicates: [], rejected: [{ eventId: 'event-rejected', error: 'invalid order' }] }) })
  });
  const result = await sync.syncOnce();
  assert.equal(result.state, 'partial');
  assert.equal(store.state.delivered.length, 0);
  assert.equal(store.state.failed[0].message, 'invalid order');
});

test('network failures do not acknowledge local events', async () => {
  const store = makeStore([row('event-offline')]);
  const sync = createCloudSync({ store, getConfig: async () => config, fetchImpl: async () => { throw new Error('offline'); } });
  const result = await sync.syncOnce();
  assert.equal(result.state, 'offline');
  assert.equal(store.state.delivered.length, 0);
  assert.equal(store.state.failed[0].message, 'offline');
});

test('does not contact the network before secure pairing is configured', async () => {
  const store = makeStore([row('event-waiting')]);
  let called = false;
  const sync = createCloudSync({ store, getConfig: async () => null, fetchImpl: async () => { called = true; } });
  assert.equal((await sync.syncOnce()).state, 'not-configured');
  assert.equal(called, false);
  assert.equal(store.state.delivered.length, 0);
});
