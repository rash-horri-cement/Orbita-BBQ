'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLocalStore } = require('../electron/database.cjs');

function fixture(extra = {}) {
  return JSON.stringify({
    menu: [{ id: 1, name: 'کوبیده', price: 180000, recipe: [{ inventoryId: 'I1', qty: 1 }] }],
    orders: [{ id: 42, items: [{ name: 'کوبیده', price: 180000, qty: 2 }], total: 360000, inventoryApplied: true }],
    expenses: [{ id: 7, amount: 50000 }],
    settings: { businessName: 'اهواز باربیکیو', receiptLayout: { paperWidth: 80, cutSpace: 50 }, kitchenReceiptLayout: { paperWidth: 80 } },
    customers: [{ id: 'C1', phone: '09120000000', member: true }],
    inventory: [{ id: 'I1', stock: 12 }],
    inventoryMoves: [{ id: 'M1', delta: -2, before: 14, after: 12 }],
    next: 43,
    customFutureField: { keep: true },
    ...extra
  });
}

function withStore(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbita-db-test-'));
  const file = path.join(dir, 'pos.sqlite');
  const stores = [];
  const openStore = () => { const store = createLocalStore(file); stores.push(store); return store; };
  try { run(file, openStore); }
  finally {
    for (const store of stores) { try { store.close(); } catch {} }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

test('imports existing localStorage snapshot and preserves the full JSON document', () => withStore((file, openStore) => {
  const original = fixture();
  const store = openStore();
  assert.equal(store.load(original), original);
  store.close();
  const reopened = openStore();
  assert.equal(reopened.load(null), original);
  reopened.close();
}));

test('reconciles a newer browser-storage mirror over an older SQLite snapshot', () => withStore((file, openStore) => {
  const store = openStore();
  const oldData = fixture();
  const newData = fixture({ next: 44, orders: [{ id: 43, total: 220000 }] });
  store.load(oldData);
  assert.equal(store.load(newData), newData);
  store.close();
  const reopened = openStore();
  assert.equal(reopened.load(null), newData);
  reopened.close();
}));

test('rejects invalid writes without replacing the last valid state', () => withStore((file, openStore) => {
  const store = openStore();
  const valid = fixture();
  store.load(valid);
  assert.throws(() => store.save(JSON.stringify({ menu: [], orders: [], expenses: [] })));
  assert.equal(store.load(null), valid);
  store.close();
}));

test('retains user receipt, kitchen, customer, inventory and unknown fields', () => withStore((file, openStore) => {
  const source = fixture({ settings: { receiptLayout: { paperWidth: 80, cutSpace: 55, align: 'right' }, kitchenReceiptLayout: { paperWidth: 80, showFooter: true }, customSetting: 'keep' } });
  const store = openStore();
  assert.equal(store.load(source), source);
  store.close();
  const reopened = openStore();
  const restored = JSON.parse(reopened.load(null));
  assert.equal(restored.settings.receiptLayout.cutSpace, 55);
  assert.equal(restored.settings.kitchenReceiptLayout.showFooter, true);
  assert.equal(restored.settings.customSetting, 'keep');
  assert.equal(restored.customFutureField.keep, true);
  assert.equal(restored.inventoryMoves[0].after, 12);
  reopened.close();
}));


test('queues changed orders once and keeps them pending until acknowledged', () => withStore((file, openStore) => {
  const store = openStore();
  const initial = fixture({ orders: [] });
  store.load(initial);
  const order = { id: 501, createdAt: '2026-12-15T10:00:00.000Z', total: 240000, items: [{ name: 'کوبیده', qty: 2, price: 120000 }] };
  const changed = fixture({ orders: [order] });
  store.save(changed);
  store.save(changed);
  const pending = store.getPendingSyncEvents();
  assert.equal(pending.events.length, 1);
  assert.equal(pending.events[0].eventType, 'order.upsert');
  assert.equal(pending.events[0].aggregateId, '501');
  assert.deepEqual(JSON.parse(pending.events[0].payload), order);
  assert.equal(store.markSyncEventFailed(pending.events[0].eventId, 'network unavailable'), true);
  assert.equal(store.getPendingSyncEvents().events[0].attempts, 1);
  assert.equal(store.markSyncEventDelivered(pending.events[0].eventId), true);
  assert.equal(store.getPendingSyncEvents().events.length, 0);
  store.close();
}));

test('records an order deletion as a durable tombstone event', () => withStore((file, openStore) => {
  const store = openStore();
  const order = { id: 777, total: 1000 };
  store.load(fixture({ orders: [order] }));
  store.save(fixture({ orders: [] }));
  const pending = store.getPendingSyncEvents().events;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].eventType, 'order.delete');
  assert.equal(pending[0].aggregateId, '777');
  assert.deepEqual(JSON.parse(pending[0].payload), { id: 777 });
  store.close();
}));


test('queues historical orders once when initial cloud pairing is explicitly started', () => withStore((file, openStore) => {
  const store = openStore();
  store.load(fixture({ orders: [{ id: 11, total: 100 }, { id: 12, total: 200 }] }));
  try {
    assert.equal(store.getPendingSyncEvents().events.length, 0);
    assert.equal(store.queueInitialSync(), 4);
    assert.equal(store.queueInitialSync(), 0);
    const pending = store.getPendingSyncEvents().events;
    assert.deepEqual(pending.filter(event => event.eventType === 'order.upsert').map(event => event.aggregateId).sort(), ['11', '12']);
    assert.equal(pending.filter(event => event.eventType === 'inventory.snapshot').length, 1);
    assert.equal(pending.filter(event => event.eventType === 'expense.snapshot').length, 1);
  } finally { store.close(); }
}));

test('queues a sanitized inventory snapshot when stock changes', () => withStore((file, openStore) => {
  const store = openStore();
  const initial = fixture({ orders: [], inventory: [{ id: 'I1', name: 'گوشت', unit: 'کیلو', stock: 10, min: 2, cost: 900000 }] });
  store.load(initial);
  const changed = fixture({ orders: [], inventory: [{ id: 'I1', name: 'گوشت', unit: 'کیلو', stock: 8, min: 2, cost: 900000 }] });
  store.save(changed);
  const event = store.getPendingSyncEvents().events.find(item => item.eventType === 'inventory.snapshot');
  assert.ok(event);
  assert.deepEqual(JSON.parse(event.payload), { items: [{ id: 'I1', name: 'گوشت', unit: 'کیلو', stock: 8, min: 2 }] });
  assert.equal(JSON.stringify(JSON.parse(event.payload)).includes('900000'), false, 'inventory cost is not sent to owner stock view');
  store.close();
}));

test('cloud order snapshots omit customer identity and free-text notes', () => withStore((file, openStore) => {
  const store = openStore();
  store.load(fixture({ orders: [] }));
  const privateOrder = {
    id: 880, createdAt: '2026-12-15T11:00:00.000Z', total: 50000,
    customerId: 'C-PRIVATE', customerName: 'نام محرمانه', customerPhone: '09120000000',
    memberCode: 'ORB123', note: 'یادداشت خصوصی',
    items: [{ id: 1, name: 'کوبیده', category: 'کباب', price: 50000, qty: 1, recipe: [{ inventoryId: 'I1' }] }]
  };
  store.save(fixture({ orders: [privateOrder] }));
  const event = store.getPendingSyncEvents().events.find(item => item.eventType === 'order.upsert');
  const snapshot = JSON.parse(event.payload);
  assert.equal(snapshot.customerName, undefined);
  assert.equal(snapshot.customerPhone, undefined);
  assert.equal(snapshot.customerId, undefined);
  assert.equal(snapshot.memberCode, undefined);
  assert.equal(snapshot.note, undefined);
  assert.deepEqual(snapshot.items, [{ id: 1, name: 'کوبیده', category: 'کباب', price: 50000, qty: 1 }]);
  store.close();
}));

test('queues expense snapshots without transmitting expense descriptions', () => withStore((file, openStore) => {
  const store = openStore();
  store.load(fixture({ expenses: [] }));
  store.save(fixture({ expenses: [{ id: 9, name: 'هزینه خصوصی', amount: 125000, createdAt: '2026-12-15T12:00:00.000Z' }] }));
  const event = store.getPendingSyncEvents().events.find(item => item.eventType === 'expense.snapshot');
  assert.ok(event);
  assert.deepEqual(JSON.parse(event.payload), { items: [{ id: '9', createdAt: '2026-12-15T12:00:00.000Z', amount: 125000 }] });
  assert.equal(event.payload.includes('هزینه خصوصی'), false);
  store.close();
}));
