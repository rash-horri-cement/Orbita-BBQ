'use strict';
const crypto = require('node:crypto');
function validatePayload(raw) {
  if (typeof raw !== 'string' || !raw.trim() || Buffer.byteLength(raw, 'utf8') > 10 * 1024 * 1024) throw new Error('داده صندوق خالی یا بیش از حد بزرگ است.');
  const value = JSON.parse(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.menu) || !Array.isArray(value.orders) || !Array.isArray(value.expenses) || !value.settings || typeof value.settings !== 'object' || Array.isArray(value.settings)) throw new Error('ساختار اطلاعات صندوق معتبر نیست.');
  return value;
}
function createLocalStore(filePath) {
  const Database = require('better-sqlite3');
  const db = new Database(filePath);
  db.pragma('journal_mode = WAL'); db.pragma('synchronous = FULL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_state (id INTEGER PRIMARY KEY CHECK (id = 1), schema_version INTEGER NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sync_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sync_outbox (event_id TEXT PRIMARY KEY, device_id TEXT NOT NULL, event_type TEXT NOT NULL, aggregate_type TEXT NOT NULL, aggregate_id TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, delivered_at TEXT);
    CREATE INDEX IF NOT EXISTS idx_sync_outbox_pending ON sync_outbox(delivered_at, created_at);
  `);
  const readState=db.prepare('SELECT payload FROM app_state WHERE id=1');
  const writeState=db.prepare(`INSERT INTO app_state(id,schema_version,payload,updated_at) VALUES(1,2,?,?) ON CONFLICT(id) DO UPDATE SET schema_version=excluded.schema_version,payload=excluded.payload,updated_at=excluded.updated_at`);
  const getMeta=db.prepare('SELECT value FROM sync_meta WHERE key=?');
  const putMeta=db.prepare('INSERT INTO sync_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
  const deviceId=getMeta.get('device_id')?.value||crypto.randomUUID(); putMeta.run('device_id',deviceId);
  const addEvent=db.prepare('INSERT INTO sync_outbox(event_id,device_id,event_type,aggregate_type,aggregate_id,payload,created_at) VALUES(?,?,?,?,?,?,?)');
  const writeTransaction=db.transaction(raw=>{validatePayload(raw);writeState.run(raw,new Date().toISOString());});
  const inventorySnapshot = state => ({
    items: (Array.isArray(state.inventory) ? state.inventory : []).map(item => ({
      id: String(item.id), name: String(item.name || ''), unit: String(item.unit || ''),
      stock: Number(item.stock) || 0, min: Number(item.min) || 0
    }))
  });
  const expenseSnapshot = state => ({
    items: (Array.isArray(state.expenses) ? state.expenses : []).map(item => ({
      id: String(item.id), createdAt: String(item.createdAt || ''),
      amount: Number(item.amount) || 0
    }))
  });
  const orderSnapshot = order => {
    const allowed = ['id','createdAt','orderType','subtotal','manualDiscount','manualDiscountPercent',
      'memberDiscount','pointsDiscount','pointsRedeemed','pointsEarned','discount','vatEnabled',
      'vatAmount','total','payment','cashAmount','cardAmount','cancelled','cancelledAt',
      'inventoryApplied','inventoryConsumption'];
    const snapshot = {};
    for (const key of allowed) if (Object.prototype.hasOwnProperty.call(order, key)) snapshot[key] = order[key];
    snapshot.items = (Array.isArray(order.items) ? order.items : []).map(item => {
      const line = {};
      for (const key of ['id','name','category','price','qty']) if (Object.prototype.hasOwnProperty.call(item, key)) line[key] = item[key];
      return line;
    });
    return snapshot;
  };
  const enqueueOrderChanges=(beforeRaw,afterRaw)=>{
    const before=beforeRaw?validatePayload(beforeRaw):{orders:[],inventory:[]},after=validatePayload(afterRaw);
    const oldMap=new Map((before.orders||[]).map(o=>[String(o.id),o])),newMap=new Map((after.orders||[]).map(o=>[String(o.id),o]));
    const now=new Date().toISOString();
    for(const [id,order] of newMap){const previous=oldMap.get(id);if(!previous||JSON.stringify(previous)!==JSON.stringify(order))addEvent.run(crypto.randomUUID(),deviceId,'order.upsert','order',id,JSON.stringify(orderSnapshot(order)),now);}
    for(const [id,order] of oldMap){if(!newMap.has(id))addEvent.run(crypto.randomUUID(),deviceId,'order.delete','order',id,JSON.stringify({id:order.id}),now);}
    const oldInventory=JSON.stringify(inventorySnapshot(before)),newInventory=JSON.stringify(inventorySnapshot(after));
    if(oldInventory!==newInventory)addEvent.run(crypto.randomUUID(),deviceId,'inventory.snapshot','inventory','current',newInventory,now);
    const oldExpenses=JSON.stringify(expenseSnapshot(before)),newExpenses=JSON.stringify(expenseSnapshot(after));
    if(oldExpenses!==newExpenses)addEvent.run(crypto.randomUUID(),deviceId,'expense.snapshot','expense','current',newExpenses,now);
  };
  const saveTransaction = db.transaction(raw => {
    validatePayload(raw);
    const previous = readState.get()?.payload || null;
    enqueueOrderChanges(previous, raw);
    writeState.run(raw, new Date().toISOString());
  });
  const queueInitialSync = db.transaction(() => {
    if (getMeta.get('initial_cloud_sync_v2_queued')?.value === '1') return 0;
    const row = readState.get();
    if (!row) return 0;
    const state = validatePayload(row.payload);
    const now = new Date().toISOString();
    let count = 0;
    for (const order of state.orders || []) {
      addEvent.run(crypto.randomUUID(), deviceId, 'order.upsert', 'order', String(order.id), JSON.stringify(orderSnapshot(order)), now);
      count++;
    }
    const snapshot = inventorySnapshot(state);
    if (snapshot.items.length) {
      addEvent.run(crypto.randomUUID(), deviceId, 'inventory.snapshot', 'inventory', 'current', JSON.stringify(snapshot), now);
      count++;
    }
    const expenses = expenseSnapshot(state);
    if (expenses.items.length) {
      addEvent.run(crypto.randomUUID(), deviceId, 'expense.snapshot', 'expense', 'current', JSON.stringify(expenses), now);
      count++;
    }
    putMeta.run('initial_cloud_sync_v2_queued', '1');
    return count;
  });
  const listPending=db.prepare('SELECT event_id AS eventId,device_id AS deviceId,event_type AS eventType,aggregate_type AS aggregateType,aggregate_id AS aggregateId,payload,created_at AS createdAt,attempts FROM sync_outbox WHERE delivered_at IS NULL ORDER BY rowid LIMIT ?');
  const markDelivered=db.prepare('UPDATE sync_outbox SET delivered_at=?,last_error=NULL WHERE event_id=? AND delivered_at IS NULL');
  const markFailed=db.prepare('UPDATE sync_outbox SET attempts=attempts+1,last_error=? WHERE event_id=? AND delivered_at IS NULL');
  return {
    load(rawFallback){let fallback=null;if(typeof rawFallback==='string'&&rawFallback.trim()){validatePayload(rawFallback);fallback=rawFallback;}const row=readState.get();if(row){validatePayload(row.payload);if(fallback!==null&&fallback!==row.payload){writeTransaction(fallback);return fallback;}return row.payload;}if(fallback!==null)writeTransaction(fallback);return fallback;},
    save(raw){saveTransaction(raw);return true;},
    queueInitialSync(){return queueInitialSync();},
    getPendingSyncEvents(limit=50){const safeLimit=Math.max(1,Math.min(200,Math.floor(Number(limit)||50)));return{deviceId,events:listPending.all(safeLimit)};},
    markSyncEventDelivered(eventId){if(typeof eventId!=='string'||!eventId)return false;return markDelivered.run(new Date().toISOString(),eventId).changes===1;},
    markSyncEventFailed(eventId,message){if(typeof eventId!=='string'||!eventId)return false;return markFailed.run(String(message||'خطای نامشخص').slice(0,1000),eventId).changes===1;},
    close(){db.close();}
  };
}
module.exports={createLocalStore};
