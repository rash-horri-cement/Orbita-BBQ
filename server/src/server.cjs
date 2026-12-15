'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '127.0.0.1';
const BUSINESS_TIMEZONE = process.env.BUSINESS_TIMEZONE || 'Asia/Tehran';
try { new Intl.DateTimeFormat('en-US', { timeZone: BUSINESS_TIMEZONE }); }
catch { throw new Error('BUSINESS_TIMEZONE must be a valid IANA timezone.'); }
const MAX_BODY = 1024 * 1024;
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be configured before starting Orbita BBQ API.');
if (!/^[a-f0-9]{64}$/i.test(process.env.OWNER_TOKEN_SHA256 || '')) throw new Error('OWNER_TOKEN_SHA256 must be a SHA-256 hex digest.');
if (typeof process.env.OWNER_SESSION_SECRET !== 'string' || process.env.OWNER_SESSION_SECRET.length < 64) throw new Error('OWNER_SESSION_SECRET must contain at least 64 characters.');
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10, idleTimeoutMillis: 30000, options: '-c timezone=UTC' });

function sha256(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}
function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}
function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !/^[a-f0-9]{64}$/i.test(a) || !/^[a-f0-9]{64}$/i.test(b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}
const ownerLoginAttempts = new Map();
const deviceSyncRequests = new Map();
function consumeWindow(map, key, limit, windowMs, maxEntries = 10000) {
  const now = Date.now();
  let entry = map.get(key);
  if (!entry || entry.resetAt <= now) entry = { count: 0, resetAt: now + windowMs };
  if (entry.count >= limit) {
    map.set(key, entry);
    return false;
  }
  entry.count++;
  map.set(key, entry);
  if (map.size > maxEntries) {
    for (const [candidate, value] of map) {
      if (value.resetAt <= now || map.size > maxEntries) map.delete(candidate);
      if (map.size <= maxEntries) break;
    }
  }
  return true;
}
const OWNER_SESSION_TTL_SECONDS = 30 * 60;
function createOwnerSession() {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: 'owner', role: 'owner', aud: 'orbita-owner', iat: now, exp: now + OWNER_SESSION_TTL_SECONDS })).toString('base64url');
  const signingInput = header + '.' + payload;
  const signature = crypto.createHmac('sha256', process.env.OWNER_SESSION_SECRET).update(signingInput).digest('base64url');
  return signingInput + '.' + signature;
}
function verifyOwnerSession(token) {
  if (typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const signingInput = parts[0] + '.' + parts[1];
  const expected = crypto.createHmac('sha256', process.env.OWNER_SESSION_SECRET).update(signingInput).digest();
  let supplied;
  try { supplied = Buffer.from(parts[2], 'base64url'); } catch { return false; }
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return false;
  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return header.alg === 'HS256' && claims.sub === 'owner' && claims.role === 'owner' &&
      claims.aud === 'orbita-owner' && Number.isInteger(claims.exp) && claims.exp > Math.floor(Date.now() / 1000);
  } catch { return false; }
}
function bearer(req) {
  const match = /^Bearer ([^ ]{24,512})$/.exec(req.headers.authorization || '');
  return match ? match[1] : null;
}
function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(data),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  });
  res.end(data);
}
async function readJson(req) {
  let size = 0, chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('درخواست بیش از حد بزرگ است.'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('بدنه JSON معتبر نیست.'), { status: 400 }); }
}
async function authenticateDevice(req) {
  const token = bearer(req);
  if (!token) return null;
  const tokenHash = sha256(token);
  const result = await pool.query(
    'SELECT device_id FROM devices WHERE token_sha256=$1 AND revoked_at IS NULL LIMIT 1',
    [tokenHash]
  );
  return result.rows[0] || null;
}
function validEvent(e, deviceId) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return 'ساختار رویداد معتبر نیست.';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(e.eventId || '')) return 'شناسه رویداد معتبر نیست.';
  if (e.deviceId !== deviceId) return 'شناسه دستگاه با حساب احراز هویت‌شده مطابقت ندارد.';
  if (typeof e.aggregateId !== 'string' || !e.aggregateId || e.aggregateId.length > 100) return 'شناسه داده معتبر نیست.';
  if (!e.payload || typeof e.payload !== 'object' || Array.isArray(e.payload)) return 'محتوای رویداد معتبر نیست.';
  if (e.aggregateType === 'order' && ['order.upsert', 'order.delete'].includes(e.eventType)) {
    if (e.eventType === 'order.upsert') {
      if (String(e.payload.id) !== e.aggregateId) return 'شناسه سفارش با محتوای رویداد یکسان نیست.';
      if (e.payload.createdAt && Number.isNaN(Date.parse(e.payload.createdAt))) return 'تاریخ سفارش معتبر نیست.';
      for (const field of ['subtotal','discount','vatAmount','total','cashAmount','cardAmount']) {
        if (e.payload[field] !== undefined && (!Number.isSafeInteger(Number(e.payload[field])) || Number(e.payload[field]) < 0)) return 'مبلغ سفارش معتبر نیست.';
      }
      if (e.payload.cancelled !== undefined && typeof e.payload.cancelled !== 'boolean') return 'وضعیت لغو سفارش معتبر نیست.';
      if (e.payload.items !== undefined && (!Array.isArray(e.payload.items) || e.payload.items.length > 1000)) return 'اقلام سفارش معتبر نیستند.';
      for (const item of e.payload.items || []) {
        if (!item || typeof item !== 'object' || !String(item.name || '') ||
            !Number.isFinite(Number(item.qty)) || Number(item.qty) <= 0 ||
            !Number.isSafeInteger(Number(item.price)) || Number(item.price) < 0) return 'یکی از اقلام سفارش معتبر نیست.';
      }
    }
    if (e.eventType === 'order.delete' && String(e.payload.id) !== e.aggregateId) return 'شناسه حذف سفارش معتبر نیست.';
    return null;
  }
  if (e.aggregateType === 'inventory' && e.eventType === 'inventory.snapshot') {
    if (e.aggregateId !== 'current' || !Array.isArray(e.payload.items) || e.payload.items.length > 10000) return 'تصویر موجودی معتبر نیست.';
    for (const item of e.payload.items) {
      if (!item || typeof item !== 'object' || !String(item.id || '') || !String(item.name || '') ||
          !Number.isFinite(Number(item.stock)) || Number(item.stock) < 0 ||
          !Number.isFinite(Number(item.min)) || Number(item.min) < 0) return 'یکی از اقلام موجودی معتبر نیست.';
    }
    return null;
  }
  if (e.aggregateType === 'expense' && e.eventType === 'expense.snapshot') {
    if (e.aggregateId !== 'current' || !Array.isArray(e.payload.items) || e.payload.items.length > 10000) return 'گزارش هزینه معتبر نیست.';
    for (const item of e.payload.items) {
      if (!item || typeof item !== 'object' || !String(item.id || '') ||
          !Number.isSafeInteger(Number(item.amount)) || Number(item.amount) < 0 ||
          (item.createdAt && Number.isNaN(Date.parse(item.createdAt)))) return 'یکی از اقلام هزینه معتبر نیست.';
    }
    return null;
  }
  return 'نوع رویداد پشتیبانی نمی‌شود.';
}
async function saveEvent(client, deviceId, e) {
  const payloadText = JSON.stringify(e.payload);
  // The idempotency fingerprint covers event metadata as well as payload.
  const eventFingerprint = sha256(canonicalJson({
    deviceId, eventType: e.eventType, aggregateType: e.aggregateType,
    aggregateId: e.aggregateId, payload: e.payload
  }));
  const old = await client.query(
    'SELECT device_id,event_type,aggregate_type,aggregate_id,payload FROM sync_events WHERE event_id=$1',
    [e.eventId]
  );
  if (old.rowCount) {
    const row = old.rows[0];
    const checks = {
      device: row.device_id === deviceId,
      eventType: row.event_type === e.eventType,
      aggregateType: row.aggregate_type === e.aggregateType,
      aggregateId: row.aggregate_id === e.aggregateId,
      payload: canonicalJson(row.payload) === canonicalJson(e.payload)
    };
    return Object.values(checks).every(Boolean) ? 'duplicate' : 'conflict';
  }

  await client.query(
    `INSERT INTO sync_events(event_id,device_id,event_type,aggregate_type,aggregate_id,payload,payload_sha256,client_created_at)
     VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8)`,
    [e.eventId, deviceId, e.eventType, e.aggregateType, e.aggregateId, payloadText, eventFingerprint,
     e.createdAt && !Number.isNaN(Date.parse(e.createdAt)) ? new Date(e.createdAt).toISOString() : null]
  );
  if (e.eventType === 'inventory.snapshot') {
    await client.query(
      'INSERT INTO inventory_snapshots(snapshot_id,device_id,payload) VALUES($1,$2,$3::jsonb)',
      [e.eventId, deviceId, payloadText]
    );
  } else if (e.eventType === 'expense.snapshot') {
    await client.query(
      'INSERT INTO expense_snapshots(snapshot_id,device_id,payload) VALUES($1,$2,$3::jsonb)',
      [e.eventId, deviceId, payloadText]
    );
  } else if (e.eventType === 'order.upsert') {
    const saved = await client.query(
      `INSERT INTO orders(order_id,device_id,snapshot,deleted_at,updated_at)
       VALUES($1,$2,$3::jsonb,NULL,now())
       ON CONFLICT(order_id) DO UPDATE SET snapshot=EXCLUDED.snapshot,deleted_at=NULL,updated_at=now()
       WHERE orders.device_id=EXCLUDED.device_id`,
      [e.aggregateId, deviceId, payloadText]
    );
    if (saved.rowCount !== 1) throw new Error('order ownership conflict');
  } else {
    const existing = await client.query('SELECT device_id FROM orders WHERE order_id=$1 FOR UPDATE', [e.aggregateId]);
    if (existing.rowCount && existing.rows[0].device_id !== deviceId) throw new Error('order ownership conflict');
    if (existing.rowCount) {
      await client.query('UPDATE orders SET deleted_at=now(),updated_at=now() WHERE order_id=$1 AND device_id=$2', [e.aggregateId, deviceId]);
    } else {
      // Preserve a tombstone even if a delete arrives before the first snapshot.
      await client.query(
        'INSERT INTO orders(order_id,device_id,snapshot,deleted_at,updated_at) VALUES($1,$2,$3::jsonb,now(),now())',
        [e.aggregateId, deviceId, payloadText]
      );
    }
  }
  await client.query(
    'INSERT INTO audit_log(device_id,action,subject_id,detail) VALUES($1,$2,$3,$4::jsonb)',
    [deviceId, e.eventType, e.aggregateId, JSON.stringify({ eventId: e.eventId })]
  );
  return 'accepted';
}
async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/health/live') return json(res, 200, { ok: true });
  if (req.method === 'GET' && url.pathname === '/health/ready') {
    try { await pool.query('SELECT 1'); return json(res, 200, { ok: true }); }
    catch { return json(res, 503, { ok: false }); }
  }

  if (req.method === 'POST' && url.pathname === '/v1/device/sync/events') {
    let device;
    try { device = await authenticateDevice(req); }
    catch { return json(res, 503, { error: 'سرویس احراز هویت موقتاً در دسترس نیست.' }); }
    if (!device) return json(res, 401, { error: 'اعتبار دستگاه معتبر نیست.' });
    if (!consumeWindow(deviceSyncRequests, device.device_id, 120, 60 * 1000)) {
      res.setHeader('retry-after', '60');
      return json(res, 429, { error: 'تعداد درخواست‌های همگام‌سازی بیش از حد مجاز است؛ کمی بعد دوباره تلاش کنید.' });
    }
    let body;
    try { body = await readJson(req); }
    catch (error) { return json(res, error.status || 400, { error: error.message }); }
    if (!body || !Array.isArray(body.events) || body.events.length < 1 || body.events.length > 50) {
      return json(res, 400, { error: 'هر درخواست باید بین ۱ تا ۵۰ رویداد داشته باشد.' });
    }
    const accepted = [], duplicates = [], rejected = [];
    for (const e of body.events) {
      const problem = validEvent(e, device.device_id);
      if (problem) { rejected.push({ eventId: e?.eventId || null, error: problem }); continue; }
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await saveEvent(client, device.device_id, e);
        await client.query('COMMIT');
        if (result === 'accepted') accepted.push(e.eventId);
        else if (result === 'duplicate') duplicates.push(e.eventId);
        else {
          await pool.query(
            'INSERT INTO audit_log(device_id,action,subject_id,detail) VALUES($1,$2,$3,$4::jsonb)',
            [device.device_id, 'sync.event.conflict', e.aggregateId || null, JSON.stringify({ eventId: e.eventId })]
          ).catch(() => {});
          rejected.push({ eventId: e.eventId, error: 'شناسه تکراری با محتوای متفاوت؛ نیازمند بررسی است.' });
        }
      } catch {
        await client.query('ROLLBACK').catch(() => {});
        rejected.push({ eventId: e.eventId, error: 'ثبت رویداد انجام نشد؛ بعداً دوباره تلاش کنید.' });
      } finally { client.release(); }
    }
    return json(res, 200, { accepted, duplicates, rejected });
  }

  if (req.method === 'POST' && url.pathname === '/v1/owner/session') {
    const peerIp = req.socket.remoteAddress || 'unknown';
    const isLoopbackProxy = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peerIp);
    const forwardedIp = req.headers['x-real-ip'];
    const ip = isLoopbackProxy && typeof forwardedIp === 'string' && forwardedIp.length <= 64
      ? forwardedIp : peerIp;
    const now = Date.now();
    if (ownerLoginAttempts.size > 10000) {
      for (const [candidate, value] of ownerLoginAttempts) {
        if (value.resetAt <= now || ownerLoginAttempts.size > 10000) ownerLoginAttempts.delete(candidate);
        if (ownerLoginAttempts.size <= 10000) break;
      }
    }
    const attempts = ownerLoginAttempts.get(ip) || { count: 0, resetAt: now + 15 * 60 * 1000 };
    if (attempts.resetAt <= now) { attempts.count = 0; attempts.resetAt = now + 15 * 60 * 1000; }
    if (attempts.count >= 5) return json(res, 429, { error: 'تعداد تلاش‌های ورود بیش از حد مجاز است؛ بعداً دوباره تلاش کنید.' });
    let body;
    try { body = await readJson(req); }
    catch (error) { return json(res, error.status || 400, { error: error.message }); }
    const token = typeof body?.ownerToken === 'string' ? body.ownerToken : '';
    const suppliedHash = sha256(token);
    const valid = safeEqualHex(suppliedHash, process.env.OWNER_TOKEN_SHA256);
    if (!valid) {
      attempts.count++;
      ownerLoginAttempts.set(ip, attempts);
      return json(res, 401, { error: 'رمز ورود مالک معتبر نیست.' });
    }
    ownerLoginAttempts.delete(ip);
    return json(res, 200, { accessToken: createOwnerSession(), tokenType: 'Bearer', expiresIn: OWNER_SESSION_TTL_SECONDS });
  }

  if (req.method === 'GET' && url.pathname.startsWith('/v1/owner/')) {
    const token = bearer(req);
    if (!verifyOwnerSession(token)) return json(res, 401, { error: 'نشست مالک معتبر نیست یا منقضی شده است.' });
    if (url.pathname === '/v1/owner/summary') {
      const from = url.searchParams.get('from'), to = url.searchParams.get('to');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(to || '') || from > to) {
        return json(res, 400, { error: 'بازه تاریخ معتبر نیست.' });
      }
      try {
        const result = await pool.query(
          `SELECT COUNT(*)::int AS receipt_count,
             COUNT(*) FILTER (WHERE NOT COALESCE((snapshot->>'cancelled')::boolean,false))::int AS active_receipt_count,
             COUNT(*) FILTER (WHERE COALESCE((snapshot->>'cancelled')::boolean,false))::int AS cancelled_count,
             COALESCE(SUM(CASE WHEN COALESCE((snapshot->>'cancelled')::boolean,false) THEN 0 ELSE COALESCE((snapshot->>'total')::numeric,0) END),0)::text AS gross_total,
             COALESCE(SUM(CASE WHEN COALESCE((snapshot->>'cancelled')::boolean,false) THEN 0 ELSE COALESCE((snapshot->>'cashAmount')::numeric,CASE WHEN snapshot->>'payment'='نقدی' THEN COALESCE((snapshot->>'total')::numeric,0) ELSE 0 END) END),0)::text AS cash_total,
             COALESCE(SUM(CASE WHEN COALESCE((snapshot->>'cancelled')::boolean,false) THEN 0 ELSE COALESCE((snapshot->>'cardAmount')::numeric,CASE WHEN snapshot->>'payment'='کارت‌خوان' THEN COALESCE((snapshot->>'total')::numeric,0) ELSE 0 END) END),0)::text AS card_total
           FROM orders WHERE deleted_at IS NULL
           AND CASE
             WHEN pg_input_is_valid(snapshot->>'createdAt', 'timestamp with time zone')
             THEN (snapshot->>'createdAt')::timestamptz >= ($1::date::timestamp AT TIME ZONE $3)
               AND (snapshot->>'createdAt')::timestamptz < (($2::date + interval '1 day')::timestamp AT TIME ZONE $3)
             ELSE false
           END`,
          [from, to, BUSINESS_TIMEZONE]
        );
        const expenseResult = await pool.query(
          `SELECT COALESCE(SUM((item->>'amount')::numeric),0)::text AS expense_total
           FROM (SELECT payload FROM expense_snapshots ORDER BY received_at DESC LIMIT 1) latest
           CROSS JOIN LATERAL jsonb_array_elements(COALESCE(latest.payload->'items','[]'::jsonb)) AS entries(item)
           WHERE CASE
             WHEN pg_input_is_valid(item->>'createdAt', 'timestamp with time zone')
             THEN (item->>'createdAt')::timestamptz >= ($1::date::timestamp AT TIME ZONE $3)
               AND (item->>'createdAt')::timestamptz < (($2::date + interval '1 day')::timestamp AT TIME ZONE $3)
             ELSE false
           END`,
          [from, to, BUSINESS_TIMEZONE]
        );
        const totals = await pool.query(
          'SELECT ($1::numeric - $2::numeric)::text AS net_total',
          [result.rows[0].gross_total, expenseResult.rows[0].expense_total]
        );
        return json(res, 200, { ...result.rows[0], expense_total: expenseResult.rows[0].expense_total, net_total: totals.rows[0].net_total });
      } catch { return json(res, 503, { error: 'گزارش در حال حاضر آماده نیست.' }); }
    }
    if (url.pathname === '/v1/owner/inventory') {
      try {
        const result = await pool.query('SELECT payload,received_at FROM inventory_snapshots ORDER BY received_at DESC LIMIT 1');
        if (!result.rowCount) return json(res, 200, { items: [], available: false, message: 'هنوز تصویر موجودی از صندوق دریافت نشده است.' });
        return json(res, 200, { ...result.rows[0].payload, available: true, updatedAt: result.rows[0].received_at });
      } catch {
        return json(res, 503, { error: 'دریافت موجودی در حال حاضر ممکن نیست.' });
      }
    }
    return json(res, 404, { error: 'مسیر پیدا نشد.' });
  }
  return json(res, 404, { error: 'مسیر پیدا نشد.' });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(() => {
    if (!res.headersSent) json(res, 500, { error: 'خطای داخلی سرویس.' });
    else res.destroy();
  });
});
server.listen(PORT, HOST, () => process.stdout.write(`Orbita BBQ API listening on ${HOST}:${PORT}\n`));

async function shutdown() {
  server.close(async () => { await pool.end(); process.exit(0); });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
