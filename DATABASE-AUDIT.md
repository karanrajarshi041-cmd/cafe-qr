# Database Audit — Cafe QR (2026-12-30)

Scope: the server data layer (`server/src/store.js`, `unique.js`, `firebase.js`,
all routes), the committed legacy SQLite file (`server/data/cafe.db`), the SQL
schema files under `database/`, and the deploy configs (Dockerfile / Render /
Fly). Method: code review of every read/write path + live reproduction tests
against the in-memory Firestore used by the test suite (`server/test/dbBugs.test.js`,
`dbErrors.test.js`). 8 of the 12 targeted reproductions failed before the fixes;
all 31 tests (16 pre-existing + 15 new) pass after.

## Your database at a glance

- **Production DB is Cloud Firestore** (Firebase Admin SDK), one collection per
  former SQLite table. `order_items` are embedded as an `items` array on each
  order; `bill_orders` became an `orderIds` array on each bill.
- There are **no foreign keys and no unique indexes** in Firestore — uniqueness
  (emails, phones, coupon codes, table numbers/tokens, category slugs,
  open-session-per-table, order→bill) is enforced by claim documents in the
  `unique_keys` collection (`server/src/unique.js`), and ids/document numbers
  come from counter documents (`counters/id_<collection>`, `counters/num_*`).
- Consistency therefore depends entirely on claim/transaction discipline in the
  route code — which is where most findings below were.
- `server/data/cafe.db` (SQLite) is legacy: checked directly — integrity OK,
  no FK orphans, no duplicate emails/phones/codes/order or bill numbers,
  paid bills internally consistent. It is only used by `npm run migrate:sqlite`
  and copied into the Docker image. The `database/*.sql` files were stale
  "production reference" docs describing engines the app no longer uses;
  both now carry a deprecation header, as does `fly.toml` (it referenced a
  deleted `db.js` and a database volume that no longer exists).

## Bugs fixed in this change

| # | Bug | Impact | Fix |
|---|-----|--------|-----|
| 1 | **Concurrent payments double-charge.** Two cashiers settling the same bill both read the same due amount and both recorded a payment. | Guest charged twice; ledger wrong. | Pay/refund/discount/merge/split/void (and order-cancel recompute) now run under a per-bill lock (`src/locks.js`); `recomputeBill` locks per bill too, so stale totals can't overwrite fresh ones. Tests B, C, I. |
| 2 | **Concurrent refunds refund twice.** Refundable amount was computed before either refund landed. | Money paid out twice. | Same lock (test C). |
| 3 | **Lost stock updates.** Purchases/adjustments read quantity, then wrote it back outside any transaction — a concurrent deduction/purchase between read and write was overwritten; quantity and ledger row could also diverge on a crash. | Inventory silently wrong. | Purchase, adjustment, and the stock-movement row are now one Firestore transaction that re-reads the ingredient inside the tx (test D). Loyalty-point edits got the same treatment (test L). |
| 4 | **Duplicate attendance rows.** Concurrent check-ins both passed the "no row today" check (no unique constraint on user+day). | Double rows, wrong staff-on-duty counts. | Atomic `attendance_user_day` claim per (user, day) (test E). |
| 5 | **Same customer, two profiles.** Staff-created customers stored phone verbatim (`+91 98…`); public orders store 10 digits. Exact-match lookups and claims never matched them. | Split loyalty/history; "phone already in use" inconsistencies. | Phones canonicalised everywhere (digits, last 10) in customers create/update/delete; format-only edits no longer claim+release the same key (test F). |
| 6 | **Case-only table rename freed the table number.** Renaming `T1`→`t1` claimed then released the same normalised claim key; a second `T1` could then be created. Same pattern lurked in staff-email/coupon edits on legacy mixed-case rows. | Two tables with case-insensitively identical numbers (one QR identity ambiguous). | All rename/edit paths compare normalised-to-normalised before claim/release, and release the new claim if the write fails (test G). |
| 7 | **Orphan claims lock values forever.** Every create is claim-then-write; a crash in between left a claim whose owner never existed, so that email/table/coupon/phone returned "already exists" permanently. | One crashed request bricks a value until manual console surgery in `unique_keys`. | `claim()` now heals provably-stale claims: owner exists but no longer holds the value, or owner missing **and** claim >30s old (the age guard protects genuine in-flight creates). Fresh claims are never stolen (test H). |
| 8 | **Restore / SQLite import never rebuilt `unique_keys`.** Backups exclude claims (derived state), and restore didn't recreate them — stale claims from the old data blocked unrelated values, restored values were unprotected. | Same class of permanent false "already exists" errors after any restore/import. | `unique.rebuildClaimsFromDb()` (wipes and rebuilds all claims from current documents) now runs at the end of restore and of `migrate:sqlite`; restore also invalidates the recipe cache (test K). |
| 9 | **Counters could move backwards.** `setEntityCounter` was read-then-set (no tx) and `setNumberCounter` set unconditionally — restore/import/demo-reset could lower a counter below live values, causing id/ORD-/INV-number reuse and silent document overwrites. Demo reset also wrote its local sequence back over the real counters. | Overwritten orders/bills/users; duplicate invoice numbers. | Both setters are transactional and raise-only; demo reset no longer zeroes the number counters and cleans up the claims of the documents it wipes; demo data now takes the same claims as live paths (sessions, bills, customer phones). |
| 10 | **Settings PUT 500 on a fresh database.** `update('settings',1)` on a missing document throws NOT_FOUND, which was also misreported as "database not found — check FIREBASE_PROJECT_ID". | First-ever settings save fails; misleading error. | PUT/logo ensure the singleton exists first; `dbErrors` maps "No document to update" to a 404 "record no longer exists" (tests A + dbErrors). |
| 11 | **Coupon minimum checked against cancelled orders.** The discount route's subtotal helper summed every order on the bill, unlike the totals engine. | Coupons applied below their minimum; manual discounts capped too high. | Helper excludes cancelled orders and uses one `getMany` (test J). |
| 12 | **Session-open race could steal the winner's claim.** Loser polled only 5×40ms, then force-released and claimed — on slow Firestore the winner then wrote a *second* open session for the same table. | Split orders across two sessions; stuck tables. | Poll up to ~3s; only force-take a claim that is no longer fresh (<10s ⇒ fail the request for a safe retry). |
| 13 | **Merge could orphan claims.** If the bill update after claiming merged orders failed, claims stayed held by a bill that doesn't contain the orders. | Orders become permanently unbillable. | Update failure releases the new claims (successful update keeps them, since the bill really holds the orders) (test I). |
| 14 | **Unauthenticated read.** `GET /api/menu/categories` required no login. | Anyone could enumerate categories/counts and burn reads. | Now requires a logged-in staff token (all callers are admin pages). |

### Read-quota (Firestore billing) fixes — same change

Firestore bills per document read, and several endpoints downloaded entire
collections to return a page. The codebase's own `RESOURCE_EXHAUSTED` hint
warns the free tier (50k reads/day) has been hit before. Fixed:

- `billOrderMap` downloaded **every bill** (2–3× per create/merge request).
  Replaced with per-order `array-contains` lookups (`billsForOrders`).
- `GET /api/tables` called `tableFull` per table, and each call downloaded
  **every bill** to find an open one. Now targeted lookups per session order.
  Same fix in table detail, table reset, and table transfer (`session_id` query).
- `GET /api/customers/:id` downloaded every bill; now per-order lookups.
- `GET /api/bills` (no filter / by status), `GET /api/notifications`,
  `GET /api/staff/activity`, and the unfiltered inventory movements log now
  apply `orderBy id desc + limit` **in Firestore** instead of
  download-then-slice. Counting in demo data uses count aggregations.
- Staff performance no longer downloads all feedback; per-order lookups.

## Verified not broken

- Committed `cafe.db`: integrity check passes, no FK orphans, no duplicate
  unique values, paid bills agree with payments. (Its counters are consistent
  with the data: 198 orders / 194 bills.)
- All 16 pre-existing regression tests still pass (addon-price tampering,
  cancelled-order billing, paid-order re-billing, ₹0 bills, refund→re-pay
  idempotency, stock deduction markers, claim races, token leakage, JWT secret).
- Query patterns need **no composite indexes**: every Firestore query is a
  single-field equality / `in` / `array-contains` / range(+orderBy on the
  same field). There is correctly no `firestore.indexes.json` to drift.

## Remaining risks / recommendations (not fixed here)

1. **Still-unbounded scans** (quota): dashboard & customers/feedback average
   ratings load all `feedback` (and customers/feedback loads all `orders`);
   staff activity *text search* loads all `activity_logs`; `POST /tables/free-all`
   legitimately scans everything; system backup loads every collection into
   memory and `JSON.stringify`s one payload. Real fix for the averages: move
   to Firestore aggregation queries (`sum`/`avg`, available in recent Admin
   SDKs) — the test fake doesn't implement them yet.
2. **Hot counter documents.** Every create transactionally increments one
   `counters/id_<collection>` document. Under a burst, contention makes some
   transactions abort after retries ("409 conflict / try again" to the user).
   Sharded counters would fix this; not needed at single-cafe scale.
3. **Per-bill locks are in-process.** Correct for the current single-instance
   deployment (which Socket.IO already requires), but if you ever scale to
   >1 instance, pay/refund must become real Firestore transactions. Documented
   in `src/locks.js`.
4. **No session-expiry sweeper.** `table_session_timeout_min` exists in
   settings but nothing ever closes stale sessions; an abandoned table stays
   "occupied" until staff reset it.
5. **Order document size.** Public order `items` has no cap on line count
   (quantity per line is clamped). A giant cart can exceed Firestore's 1 MiB
   document limit and fail with INVALID_ARGUMENT. Cap lines (e.g. 100).
6. **Login fallback downloads all users** (incl. password hashes) whenever an
   email isn't found exactly — every typo'd/attacker login costs a full users
   scan. Once all stored emails are lower-cased, drop the fallback list.
7. **UTC vs local dates.** `todayISO()`/`datePart()` are UTC; happy-hour uses
   server-local time. On Render (UTC) daily boundaries are 05:30 IST — reports
   and "today" KPIs shift near midnight local time. Pick one timezone
   explicitly (cafe-local) if that matters operationally.
8. **Backups contain password hashes** (necessary for restore) — treat backup
   files as secrets. Restore is also non-atomic across collections: a crash
   mid-restore leaves a mixed database; take a backup first and restore
   during quiet hours.
9. **`cafe.db` in git + Docker image** contains the demo accounts with the
   well-known seed password (`admin123`). Harmless as demo data, but if you
   ever `migrate:sqlite` it into a real project, change those passwords
   immediately (the import now rebuilds claims correctly, but credentials
   are credentials).
10. **Unbounded growth** of `activity_logs`, `notifications`,
    `stock_movements`: nothing prunes them. Consider Firestore TTL policies
    (e.g. notifications/activity_logs after 90 days).
11. **Test double limits.** `fakeFirestore` serialises transactions and does
    not enforce tx-write limits, document-size limits, or missing-index
    failures, so green tests don't prove real-Firestore behaviour for those.
    Worth adding an emulator-based smoke test.
12. Minor: coupon `max_uses` is checked at apply-time but incremented at
    finalisation, so two open bills can both redeem the last use; feedback
    has no per-order uniqueness, so repeat submissions inflate ratings;
    customer anonymisation clears the profile but orders keep the phone
    snapshot (`customer_phone`).

## How to verify

```
cd server && npm test        # 31 tests: 16 original + 15 new regression tests
GET /api/health?db=1         # proves credentials + Firestore reachability
```
