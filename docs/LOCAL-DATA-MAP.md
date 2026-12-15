# Orbita BBQ local data map

Branch: `online-development` only.

## Current persistence contract

- Browser storage key: `orbita_bbq_v1`.
- Storage engine: one JSON document in `localStorage`.
- The current `save()` function serializes the whole in-memory `data` object synchronously.
- The current application contains 32 direct `save()` call sites. Do not replace this with an asynchronous database write until every call site and dependent UI flow has been migrated or routed through a compatibility queue.
- Existing JSON backup export/import is in the Settings screen. Import currently validates only the presence of `menu`, `orders`, and `expenses`; migration must add strict validation without rejecting valid older backups.

## Observed top-level fields

The current application reads or writes these eight top-level properties:

| Field | Purpose |
| --- | --- |
| `menu` | Menu products, prices, categories, and recipe links to inventory |
| `orders` | Sales receipts, payment split, discounts, VAT, customer references, cancellation/edit state, inventory application state |
| `expenses` | Expense records |
| `settings` | Business, access, theme, loyalty, and receipt settings |
| `customers` | Customer profiles and loyalty membership |
| `inventory` | Stock items and balances |
| `inventoryMoves` | Append-style stock movement history |
| `next` | Next receipt number |

## Observed settings keys

`businessName`, `currency`, `kitchenReceiptFooterText`, `kitchenReceiptLayout`, `loyalty`, `ownerPasswordHash`, `paymentCards`, `receiptAddress`, `receiptCard`, `receiptDetails`, `receiptFooterText`, `receiptLayout`, `receiptPhone`, `showPaymentCardOnReceipt`, and `theme`.

Nested settings structures must be preserved as opaque JSON during the first migration. In particular, both receipt layout objects contain user-configurable paper width, margins, cut/feed space, typography, table layout, alignment, and visibility flags.

## Business-critical relationships and invariants

- Each order has a stable receipt `id`; new receipts increment `data.next`.
- Order items are snapshots of menu item name, price, and quantity at sale time. Do not recalculate historical receipts from current menu prices.
- Orders may reference a customer through `customerId`; historical customer name and phone are also copied onto the order.
- Customer loyalty points are currently derived from non-cancelled orders, using `pointsEarned` and `pointsRedeemed`.
- Menu recipes reference inventory items by `inventoryId`.
- Inventory movements record item identity/name/unit, quantity, delta, before/after balances, movement type, note, reference, and timestamp.
- Orders can carry `inventoryApplied` and `inventoryConsumption` state. Deletion/edit/cancellation paths depend on this to reverse stock correctly.
- Payment fields include payment method, cash/card amounts, VAT state/amount, discount components, and final total.
- Owner password hash is currently stored inside local settings. It must not be copied to the owner mobile dashboard or sent in general report payloads.

## Migration constraints

1. Preserve the original raw `orbita_bbq_v1` JSON before any schema normalization or write.
2. Validate the entire source document and produce a migration report before committing migrated records.
3. Preserve unknown top-level and nested properties; never rebuild records from a narrow allow-list.
4. Keep local POS operations and printing available without internet.
5. Keep receipt rendering and the Electron printer IPC independent from database/network changes.
6. Use stable IDs and idempotent sync events. Do not use a retryable network request as the only record of a sale.
7. Do not introduce SQLite by merely making `save()` asynchronous: 32 call sites currently assume synchronous persistence. First introduce a serialized write queue/transaction boundary and test every sale, edit, delete, inventory, customer, settings, and restore path.
8. Test restore from both the app-generated JSON export and the new automatic pre-migration snapshots before enabling any destructive migration.

## Snapshot implementation

The Electron main process exposes a narrow `orbita:backup-local-data` IPC. The renderer sends the raw localStorage JSON before startup normalization. The main process validates the JSON shape, writes atomically under Electron's `userData/backups` directory, and retains the newest 30 snapshots. The original `localStorage` record is not deleted or rewritten by this snapshot operation.
