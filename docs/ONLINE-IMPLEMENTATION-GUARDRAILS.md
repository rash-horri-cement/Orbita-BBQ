# Orbita BBQ Online Edition — Implementation Guardrails

## Branch protection by workflow
- `main` is the original offline product and must not receive online-edition changes.
- `offline-stable-2026-12-15` is the frozen recovery point created from the same commit as the online branch.
- All online work happens only on `online-development`.
- Never merge online-only changes back into the offline branches unless the owner explicitly requests it.

## Product requirements
- One restaurant: Ahvaz BBQ.
- One primary Windows POS and one cashier.
- One owner account; owner's mobile dashboard is read-only.
- POS must continue operating and printing locally while the internet is unavailable.
- The existing Atom Z80 / 80 mm receipt-print workflow must remain intact.
- Online sync must not create duplicate orders or inventory movements.
- Owner mobile API must enforce read-only permissions on the server, not merely hide UI controls.

## Migration safety rules
1. Do not remove or rename the existing localStorage key or data fields until a verified migration and rollback path exists.
2. First export and validate a complete JSON snapshot of the current application state.
3. Preserve all existing data domains and settings, including menu, orders, expenses, customers, inventory, recipes, inventory movements, loyalty, receipt layout, kitchen receipt settings, and any additional fields found in the live schema.
4. Keep the offline application usable if SQLite initialization, API access, or sync fails.
5. Use a durable local outbox and stable event/order IDs; server writes must be idempotent.
6. Do not treat a successful local save as proof of successful server sync. Show sync state separately.
7. Keep printer IPC isolated from database and network changes.

## Target architecture
- Electron main process owns local persistence; renderer accesses it only through a narrow preload API.
- SQLite is the local source of truth for the Windows POS.
- A serialized write queue / transaction boundary prevents overlapping writes from losing data.
- A Node.js HTTPS API and PostgreSQL are the central sync destination.
- A responsive owner dashboard reads reports and inventory through authenticated read-only endpoints.
- Backups are independent of the VPS disk and restore-tested.

## Required gates before replacing any build
- Existing offline smoke tests pass.
- Legacy localStorage data imports without loss and can be rolled back.
- Orders, edits, cancellations, inventory deductions/reversals, and expenses sync exactly once.
- Simulated internet loss does not block POS, receipt printing, or local reports.
- Owner credentials cannot perform write operations through the mobile API.
- Windows installer builds and is tested with the actual thermal printer.
- Online build is clearly labeled as a separate test release until owner approval.
