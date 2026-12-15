'use strict';
function validatePayload(raw) {
  if (typeof raw !== 'string' || !raw.trim() || Buffer.byteLength(raw, 'utf8') > 10 * 1024 * 1024) {
    throw new Error('داده صندوق خالی یا بیش از حد بزرگ است.');
  }
  const value = JSON.parse(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !Array.isArray(value.menu) || !Array.isArray(value.orders) ||
      !Array.isArray(value.expenses) || !value.settings ||
      typeof value.settings !== 'object' || Array.isArray(value.settings)) {
    throw new Error('ساختار اطلاعات صندوق معتبر نیست.');
  }
  return value;
}

function createLocalStore(filePath) {
  // Lazy-load the native module so the POS can still open in localStorage fallback mode.
  const Database = require('better-sqlite3');
  const db = new Database(filePath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = FULL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      schema_version INTEGER NOT NULL,
      payload TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  const readState = db.prepare('SELECT payload FROM app_state WHERE id = 1');
  const writeState = db.prepare(`
    INSERT INTO app_state (id, schema_version, payload, updated_at)
    VALUES (1, 1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      schema_version = excluded.schema_version,
      payload = excluded.payload,
      updated_at = excluded.updated_at
  `);
  const writeTransaction = db.transaction(raw => {
    validatePayload(raw);
    writeState.run(raw, new Date().toISOString());
  });

  return {
    load(rawFallback) {
      let fallback = null;
      if (typeof rawFallback === 'string' && rawFallback.trim()) {
        validatePayload(rawFallback);
        fallback = rawFallback;
      }
      const row = readState.get();
      if (row) {
        validatePayload(row.payload);
        // localStorage is a recovery mirror. If it differs, prefer the latest
        // renderer snapshot and reconcile the SQLite copy transactionally.
        if (fallback !== null && fallback !== row.payload) {
          writeTransaction(fallback);
          return fallback;
        }
        return row.payload;
      }
      if (fallback !== null) writeTransaction(fallback);
      return fallback;
    },
    save(raw) {
      writeTransaction(raw);
      return true;
    },
    close() {
      db.close();
    }
  };
}

module.exports = { createLocalStore };
