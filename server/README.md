# Orbita BBQ API (development scaffold)

This service is an initial implementation of the v1 device-event receiver. It is not deployed and must not be exposed publicly until HTTPS termination, credential provisioning, firewall rules, backups and restore tests are configured.

## Requirements

- Node.js 22
- PostgreSQL 16
- A dedicated PostgreSQL database and least-privilege database role

## Setup

1. Create a database and role outside the application.
2. Apply `schema.sql` using the migration/deployment operator.
3. Set `DATABASE_URL` to the private PostgreSQL connection string.
4. Run `node scripts/generate-owner-token.cjs` and store `OWNER_TOKEN_SHA256` plus `OWNER_SESSION_SECRET` in the VPS environment. Keep the raw `OWNER_TOKEN` for the future owner mobile login only.
5. Provision a device row in `devices` with a unique device ID, label and SHA-256 digest of a randomly generated device bearer token. Never store or commit the raw token.
6. Run `npm install --omit=dev`, then `npm start`.

Generate a token and its digest locally with Node.js:

```sh
node -e "const c=require('node:crypto');const t=c.randomBytes(32).toString('base64url');console.log('TOKEN='+t);console.log('SHA256='+c.createHash('sha256').update(t).digest('hex'))"
```

The raw token is shown once. Store it in a password manager and provide it to the authorized device through a secure setup process. Do not put credentials in source control, screenshots, support tickets or chat.

## Routes

- `GET /health/live`: process liveness.
- `GET /health/ready`: database connectivity.
- `POST /v1/device/sync/events`: authenticated device; max 50 events per batch; max 120 requests per device per minute; idempotency by UUID; partial acceptance.
- `POST /v1/owner/session`: exchanges the owner login token for a 30-minute signed session; five failed attempts per IP per 15 minutes are allowed.
- `GET /v1/owner/summary?from=YYYY-MM-DD&to=YYYY-MM-DD`: read-only owner summary; requires the short-lived session.
- `GET /v1/owner/inventory`: returns the latest sanitized stock snapshot after the POS has synchronized it.

Owner access is read-only at the HTTP method and route layer. There are no owner write routes. The long-lived owner secret is never accepted directly by business-data endpoints; only signed, expiring owner sessions are accepted. The installable, responsive owner PWA is in `owner/`; serve it at `/owner/` on the same HTTPS origin as the API. It displays sales, cash/card split, expenses, net total and inventory. Expense descriptions and customer identity fields are excluded from cloud payloads. Its session token stays in memory and is not written to browser storage.

## Current limitations before production

- The Windows Electron POS has a cloud pairing screen. The main process independently verifies the owner password and stores the HTTPS endpoint/device token using Windows OS secure storage. Pairing still requires a deployed API and a provisioned device token.
- The owner PWA and server-enforced read-only owner endpoints are implemented, but they have not yet been verified on the owner's real phone against a deployed HTTPS server.
- The API has in-memory per-device sync throttling (120 requests/minute) and per-IP owner-login throttling (five failed attempts per 15 minutes). These limits reset when the API process restarts and are not a substitute for an edge/WAF policy if the service is later scaled to multiple instances.
- Device provisioning and owner token issuance are operator-managed scripts. Credential rotation/revocation is currently an operator task.
- The owner summary uses the POS order snapshot fields; historical import and report totals still require reconciliation against the real restaurant data.
- Inventory and expense snapshots are sanitized, but production data must not be sent until external encrypted backups and a restore drill are verified.
- Put the service behind HTTPS reverse proxy; bind the app to localhost on a VPS. Never open port 8080 publicly.
- Automated API integration tests run against disposable PostgreSQL in CI; physical POS, printer and phone acceptance tests remain outstanding.


Before purchasing the VPS or connecting production data, follow [`docs/ONLINE-GO-LIVE-CHECKLIST.md`](../docs/ONLINE-GO-LIVE-CHECKLIST.md). The purchase gate includes real laptop, Atom Z80 and owner-phone checks; passing CI alone is not sufficient.
