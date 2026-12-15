-- Orbita BBQ API schema v1. Apply with psql before starting the service.
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS devices (
  device_id TEXT PRIMARY KEY,
  token_sha256 TEXT NOT NULL,
  label TEXT NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sync_events (
  event_id UUID PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(device_id),
  event_type TEXT NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  payload JSONB NOT NULL,
  payload_sha256 TEXT NOT NULL,
  client_created_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sync_events_aggregate_idx
  ON sync_events(aggregate_type, aggregate_id, received_at DESC);

CREATE TABLE IF NOT EXISTS orders (
  order_id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(device_id),
  snapshot JSONB NOT NULL,
  deleted_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS inventory_snapshots (
  snapshot_id UUID PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(device_id),
  payload JSONB NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS inventory_snapshots_latest_idx
  ON inventory_snapshots(received_at DESC);

CREATE TABLE IF NOT EXISTS expense_snapshots (
  snapshot_id UUID PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(device_id),
  payload JSONB NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS expense_snapshots_latest_idx
  ON expense_snapshots(received_at DESC);

CREATE INDEX IF NOT EXISTS orders_owner_summary_idx
  ON orders(device_id, deleted_at, updated_at DESC);

CREATE TABLE IF NOT EXISTS audit_log (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  device_id TEXT,
  action TEXT NOT NULL,
  subject_id TEXT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO schema_migrations(version) VALUES (1) ON CONFLICT DO NOTHING;
