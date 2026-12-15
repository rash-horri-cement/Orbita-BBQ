'use strict';

function normalizeConfig(config) {
  if (!config || typeof config.apiBaseUrl !== 'string' || typeof config.deviceToken !== 'string') return null;
  let url;
  try { url = new URL(config.apiBaseUrl); } catch { return null; }
  const localHttp = url.protocol === 'http:' && ['127.0.0.1', 'localhost', '::1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !localHttp) return null;
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') return null;
  if (!config.deviceToken || config.deviceToken.length < 24 || config.deviceToken.length > 512 || /\s/.test(config.deviceToken)) return null;
  return { apiBaseUrl: url.toString().replace(/\/+$/, ''), deviceToken: config.deviceToken };
}

function createCloudSync({ store, getConfig, onStatus = () => {}, fetchImpl = globalThis.fetch, random = Math.random }) {
  if (!store || typeof getConfig !== 'function' || typeof fetchImpl !== 'function') throw new TypeError('Cloud sync dependencies are required.');
  let stopped = true;
  let timer = null;
  let running = false;
  let failures = 0;

  function status(state, detail = '') {
    try { onStatus({ state, detail }); } catch {}
  }

  async function syncOnce() {
    if (running) return { state: 'busy' };
    const config = normalizeConfig(await getConfig());
    if (!config) {
      status('not-configured');
      return { state: 'not-configured' };
    }
    const pending = store.getPendingSyncEvents(50);
    const rows = pending?.events || [];
    if (!rows.length) {
      failures = 0;
      status('idle');
      return { state: 'idle', sent: 0 };
    }

    const events = [];
    for (const row of rows) {
      let payload;
      try { payload = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload; }
      catch {
        store.markSyncEventFailed(row.eventId, 'محتوای رویداد محلی JSON معتبر نیست.');
        continue;
      }
      events.push({
        eventId: row.eventId,
        deviceId: row.deviceId,
        eventType: row.eventType,
        aggregateType: row.aggregateType,
        aggregateId: row.aggregateId,
        createdAt: row.createdAt,
        payload
      });
    }
    if (!events.length) return { state: 'invalid-local-events', sent: 0 };

    running = true;
    status('syncing', String(events.length));
    try {
      const response = await fetchImpl(config.apiBaseUrl + '/v1/device/sync/events', {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + config.deviceToken,
          'content-type': 'application/json',
          accept: 'application/json'
        },
        body: JSON.stringify({ events }),
        signal: AbortSignal.timeout(15000)
      });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const result = await response.json();
      const accepted = new Set([...(result.accepted || []), ...(result.duplicates || [])]);
      const rejected = new Map((result.rejected || []).map(item => [item.eventId, item.error || 'رویداد توسط سرور پذیرفته نشد.']));
      let delivered = 0;
      for (const event of events) {
        if (accepted.has(event.eventId)) {
          if (store.markSyncEventDelivered(event.eventId)) delivered++;
        } else {
          store.markSyncEventFailed(event.eventId, rejected.get(event.eventId) || 'پاسخ سرور وضعیت این رویداد را مشخص نکرد.');
        }
      }
      failures = rejected.size ? failures + 1 : 0;
      status(rejected.size ? 'partial' : 'connected', delivered + '/' + events.length);
      return { state: rejected.size ? 'partial' : 'connected', sent: events.length, delivered, rejected: rejected.size };
    } catch (error) {
      failures++;
      for (const event of events) store.markSyncEventFailed(event.eventId, error?.message || 'خطای شبکه');
      status('offline', error?.message || 'network error');
      return { state: 'offline', sent: events.length, error: error?.message || 'network error' };
    } finally {
      running = false;
    }
  }

  function schedule(delay) {
    if (stopped) return;
    timer = setTimeout(async () => {
      timer = null;
      await syncOnce();
      const backoff = Math.min(5 * 60 * 1000, 15000 * (2 ** Math.min(failures, 5)));
      const jitter = 0.8 + random() * 0.4;
      schedule(failures ? Math.round(backoff * jitter) : 15000);
    }, delay);
    timer.unref?.();
  }

  return {
    syncOnce,
    start() { if (!stopped) return; stopped = false; schedule(1000); },
    stop() { stopped = true; if (timer) clearTimeout(timer); timer = null; },
    isRunning() { return running; }
  };
}

module.exports = { createCloudSync, normalizeConfig };
