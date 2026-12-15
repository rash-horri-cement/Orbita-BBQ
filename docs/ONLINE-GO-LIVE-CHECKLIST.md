# Orbita BBQ — production connection gate

This checklist determines when the owner should purchase the VPS. A successful CI build alone is not the purchase signal.

## Automated checks already implemented

- [x] Preserve `main` and `offline-stable-2026-12-15`; online work remains on `online-development`.
- [x] Back up the existing local JSON state before Windows SQLite migration.
- [x] Keep Windows POS local-first with SQLite and a durable transactional outbox.
- [x] Queue order create/update/delete events.
- [x] Queue sanitized inventory and expense snapshots.
- [x] Keep customer names, phone numbers, member codes, order notes, expense descriptions and inventory cost out of cloud payloads.
- [x] Retry sync after network errors and acknowledge only accepted/duplicate events.
- [x] Store device credentials encrypted with Windows OS secure storage; no plaintext fallback.
- [x] Require owner password verification in the Electron main process before cloud pairing.
- [x] PostgreSQL API integration tests cover device authentication, idempotency, ownership isolation, revocation, owner sessions, read-only routes, sales, expenses and inventory.\n- [x] Device sync API limits each authenticated device to 120 requests per minute; owner login limits failed attempts to five per IP per 15 minutes.\n- [x] CI integration test verifies the device sync rate limit returns HTTP 429 after the configured threshold.
- [x] Build workflow checks SQLite, cloud sync transport, owner credential verification, API/provisioning syntax and owner PWA syntax.

## Required before VPS purchase

- [ ] The newest full Windows, Android and API workflow run completes successfully after the final code changes, including the rate-limit regression test.
- [ ] Install the Windows development build on the actual restaurant laptop and verify existing data migration and recovery.
- [ ] Verify Atom Z80 80 mm printing, Persian text, customer receipt, kitchen receipt and cut/feed spacing on the real printer.
- [ ] Install/open the owner PWA on a real phone and verify login, session expiry, sales, expenses and inventory display.
- [ ] Verify that cashier role cannot configure cloud pairing and that wrong owner password is rejected by the main process.
- [ ] Reconcile the migrated sales and expense totals against the current offline POS data.
- [ ] Freeze a tested release tag and record its commit SHA.

## Required after VPS purchase, before production data

- [ ] Deploy PostgreSQL and API on Ubuntu 24.04 with the supplied systemd/Nginx templates.
- [ ] HTTPS certificate, firewall, localhost-only API and database, and secret permissions verified.
- [ ] Provision the Windows device and owner login secret without sharing secrets in chat.
- [ ] Test live sync, duplicate retry, server outage, internet recovery and device revocation.
- [ ] Configure encrypted off-server PostgreSQL backups and complete a restore drill.
- [ ] Confirm owner routes are read-only and no personal customer details are transmitted.

**Purchase decision:** do not buy the VPS until every item in “Required before VPS purchase” is checked. The API and mobile owner panel are development components until deployed and verified against the real POS.
