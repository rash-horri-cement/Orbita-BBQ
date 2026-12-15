# Orbita BBQ — Online API Contract (v1 draft)

This contract is the implementation boundary for the online service. It does not require a VPS to be purchased. The Windows POS remains usable offline and SQLite remains its local source of truth.

## Security and roles
- All production traffic uses HTTPS only.
- POS devices authenticate with a revocable device credential. The server binds the authenticated device identity; clients cannot choose another device ID.
- Owner mobile sessions use a separate owner account and short-lived access tokens.
- Roles are enforced by the API, never only by hiding buttons in the UI.
- Owner mobile is read-only: only the GET endpoints below are available to that role.
- Cashier credentials cannot access owner endpoints or change menu, prices, receipt settings, users, or device configuration.
- Never return password hashes, device secrets, access tokens, or internal authentication records in business responses.
- Customer phone/name and order notes are personal/business data: transmit only over TLS, restrict access, and do not include them in owner summaries unless required.

## Device synchronization

### POST /v1/device/sync/events
Authenticated POS device. Accepts a batch of at most 50 queued events.

Request:
```json
{
  "events": [
    {
      "eventId": "UUID",
      "deviceId": "server-bound-device-id",
      "eventType": "order.upsert",
      "aggregateType": "order",
      "aggregateId": "501",
      "createdAt": "2026-12-15T10:00:00.000Z",
      "payload": {}
    }
  ]
}
```

Allowed event types in v1:
- `order.upsert`: complete order snapshot, preserving historical item names, quantities, prices, discounts, VAT, payment split, customer linkage and cancellation state.
- `order.delete`: tombstone containing only the order ID. The server retains an audit record; deletion must not silently erase the financial audit trail.

Response:
```json
{
  "accepted": ["event-uuid"],
  "duplicates": ["already-accepted-event-uuid"],
  "rejected": []
}
```

Rules:
- `eventId` is the idempotency key and has a unique server-side constraint.
- A repeated event ID with the same content returns as a duplicate and is safe to acknowledge locally.
- A repeated event ID with different content is rejected and audited.
- The server binds `deviceId` to the authenticated device; mismatches are rejected.
- The POS marks an event delivered only after it appears in `accepted` or `duplicates`.
- Timeouts, 5xx responses and network errors leave events pending for retry with exponential backoff and jitter.
- A permanent 4xx rejection is retained locally for diagnosis and must not be silently discarded.
- Server responses must be processed per event; partial batch acceptance is supported.

## Owner mobile — read only

### GET /v1/owner/summary?from=YYYY-MM-DD&to=YYYY-MM-DD
Returns aggregate sales totals, receipt counts, cancelled receipt counts and payment-method totals for the requested period.

### GET /v1/owner/inventory
Returns current stock, minimum stock and low-stock indicators. Does not expose editing operations.

No POST, PUT, PATCH or DELETE business-data endpoint is available to the owner mobile role.

## Health and operations
- GET /health/live: process liveness only; no secrets or infrastructure details.
- GET /health/ready: database connectivity readiness.
- PostgreSQL uses migrations with a recorded schema version.
- Every accepted sync event is stored transactionally with its idempotency record.
- Daily PostgreSQL backups are encrypted and stored separately from the VPS; restore tests are required.
- Audit records cover login, device revocation, event acceptance/rejection and privileged actions.

## Current implementation boundary
A first private Node.js/PostgreSQL API scaffold now exists under `server/` on `online-development`. It includes liveness/readiness routes, hashed bearer-token authentication for a provisioned device and owner, per-event transactional persistence, idempotency conflict detection, an audit log, and a read-only owner sales summary. The owner inventory route explicitly reports unavailable until inventory snapshots are added to the device outbox. The service is not deployed, credentials are not provisioned, and it must remain bound to localhost behind HTTPS when deployed.

The Windows app now has a durable SQLite outbox for order create/update/delete changes, a one-time explicit method to queue historical orders when the owner starts cloud pairing, and local IPC to read/acknowledge events. Historical orders are not queued automatically merely by installing the development build. No network sync worker or deployed API exists yet. The next implementation step is the Node.js API and PostgreSQL service, followed by a retrying sync worker. Until then, queued events remain local and the POS continues to work offline.
