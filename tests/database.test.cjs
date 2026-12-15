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
  try { run(file); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('imports existing localStorage snapshot and preserves the full JSON document', () => withStore(file => {
  const original = fixture();
  const store = createLocalStore(file);
  assert.equal(store.load(original), original);
  store.close();
  const reopened = createLocalStore(file);
  assert.equal(reopened.load(null), original);
  reopened.close();
}));

test('reconciles a newer browser-storage mirror over an older SQLite snapshot', () => withStore(file => {
  const store = createLocalStore(file);
  const oldData = fixture();
  const newData = fixture({ next: 44, orders: [{ id: 43, total: 220000 }] });
  store.load(oldData);
  assert.equal(store.load(newData), newData);
  store.close();
  const reopened = createLocalStore(file);
  assert.equal(reopened.load(null), newData);
  reopened.close();
}));

test('rejects invalid writes without replacing the last valid state', () => withStore(file => {
  const store = createLocalStore(file);
  const valid = fixture();
  store.load(valid);
  assert.throws(() => store.save(JSON.stringify({ menu: [], orders: [], expenses: [] })));
  assert.equal(store.load(null), valid);
  store.close();
}));

test('retains user receipt, kitchen, customer, inventory and unknown fields', () => withStore(file => {
  const source = fixture({ settings: { receiptLayout: { paperWidth: 80, cutSpace: 55, align: 'right' }, kitchenReceiptLayout: { paperWidth: 80, showFooter: true }, customSetting: 'keep' } });
  const store = createLocalStore(file);
  assert.equal(store.load(source), source);
  store.close();
  const reopened = createLocalStore(file);
  const restored = JSON.parse(reopened.load(null));
  assert.equal(restored.settings.receiptLayout.cutSpace, 55);
  assert.equal(restored.settings.kitchenReceiptLayout.showFooter, true);
  assert.equal(restored.settings.customSetting, 'keep');
  assert.equal(restored.customFutureField.keep, true);
  assert.equal(restored.inventoryMoves[0].after, 12);
  reopened.close();
}));
