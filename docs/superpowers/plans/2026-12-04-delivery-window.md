# Delivery Window (backlog #26) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace pincode-weekday delivery dates with a vendor delivery window ("within 3–4 days") and make subscription cycles follow actual deliveries.

**Architecture:** A small pure module (`src/domain/delivery-window.ts`) owns every date rule. One-time orders store a deliver-by date. Subscriptions keep a `next_order_date` that the daily job acts on; after each cycle a single function, `settleCycle`, sets the next date from what happened to the cycle's order. It is called from the status-change sites and from the daily run as a safety net.

**Tech Stack:** TypeScript, Hono, Drizzle (Postgres/Supabase), vitest + PGlite, WhatsApp Cloud API templates, Cashfree ON_DEMAND UPI AutoPay.

**Spec:** `docs/superpowers/specs/2026-11-12-whatsapp-commerce-bot-design.md` §11 (rules and template wording; §10 for the existing subscription machinery).

## Global Constraints

- All dates are IST calendar days as `YYYY-MM-DD` (`istToday`, `addDays` from `src/domain/delivery-date.ts`).
- Window setting: `deliveryDaysMin` / `deliveryDaysMax`, integers 1-14, min ≤ max; NutriFarm 3 / 4 (also the column defaults).
- Window text: `"3–4 days"` (en dash); equal values → `"4 days"`; 1 → `"1 day"`.
- Step days: weekly 7, biweekly 14, monthly 28 (`frequencyStepDays`).
- The UPI after-9-pm rule: activation at/after 21:00 IST → first order date = tomorrow.
- Customer copy follows the #22 style: short blocks, `*bold*` for key facts, few emojis; no exact promised delivery day (deliver-by appears only as "Expected by <date>" in My Orders and "around <date>" for the next subscription delivery).
- Commit after each task, 2–3 line messages with the session trailers; run `bash .superpowers/secret-check.sh` first; never stage `CLIENT_CHECKLIST.md` / `LEARNING.md`.
- Migrations: `pnpm db:generate`, then `pnpm db:migrate` (applies to the shared Supabase DB).
- Every admin API change also goes into `docs/admin-api.md` and `docs/dashboard-todo.md`.

## Review Focus

1. **Out for delivery marked late** (e.g. a weekly order marked out 6 days after payment): the computed next order date is in the past → it must be today, never earlier, and the job raises it today.
2. **Both out-for-delivery and delivered fire** for one order: the next date is set once (first event wins); the second is a no-op.
3. **Subscription cancelled while waiting** (`next_order_date` null): `settleCycle` must not revive it; the cancel's `next_order_date = null` stays.
4. **Skip tapped after the charge was already collected:** the cycle continues as a delivered cycle (no early settle).
5. **Activation at 21:30 IST:** first order date = tomorrow; nothing raised tonight.

---

### Task 1: Window setting and date rules

**Files:**
- Create: `src/domain/delivery-window.ts`, `tests/domain/delivery-window.test.ts`
- Modify: `src/db/schema.ts` (tenants), `src/tenants/settings-repo.ts`, `src/admin/settings/routes.ts`, `tests/admin/settings.test.ts`, `tests/tenants.test.ts`
- Migration: `tenants.delivery_days_min smallint not null default 3`, `tenants.delivery_days_max smallint not null default 4`

**Interfaces:**
- Produces (all pure, in `src/domain/delivery-window.ts`):
  - `windowText(min: number, max: number): string`
  - `deliverBy(day: string, maxDays: number): string` — `addDays(day, maxDays)`
  - `firstOrderDate(now: Date): string` — `istToday(now)`, or the next day at/after 21:00 IST
  - `nextOrderAfterDelivery(anchorDay: string, f: Frequency, maxDays: number, today: string): string` — `max(addDays(anchorDay, step − (maxDays + 1)), today)`
  - `nextOrderAfterNoDelivery(cycleDay: string, f: Frequency, today: string): string` — `max(addDays(cycleDay, step), today)`
  - `expectedDeliveryAround(orderDay: string, maxDays: number): string` — `addDays(orderDay, 1 + maxDays)`
- Produces: `TenantSettings.deliveryDaysMin: number`, `TenantSettings.deliveryDaysMax: number`; PATCH `/admin/settings` accepts both.

- [ ] **Step 1: Write the failing tests**
  - `windowText(3,4) === '3–4 days'`, `windowText(4,4) === '4 days'`, `windowText(1,1) === '1 day'`.
  - `firstOrderDate(new Date('2026-12-04T15:29:00Z'))` (20:59 IST) `=== '2026-12-04'`; `…T15:30:00Z` (21:00 IST) `=== '2026-12-05'`.
  - `nextOrderAfterDelivery('2026-12-10','biweekly',4,'2026-12-10') === '2026-12-19'`; weekly with anchor `'2026-12-10'`, today `'2026-12-20'` → `'2026-12-20'` (never in the past).
  - `nextOrderAfterNoDelivery('2026-12-10','monthly','2026-12-11') === '2027-01-07'`.
  - `expectedDeliveryAround('2026-12-19', 4) === '2026-12-24'`.
  - Settings: GET has `deliveryDaysMin: 3, deliveryDaysMax: 4`; PATCH `{ deliveryDaysMin: 2, deliveryDaysMax: 5 }` persists; 400 for `0`, `15`, `1.5`, and for min > max (including a PATCH of only `deliveryDaysMin` above the stored max).
- [ ] **Step 2:** Run `pnpm vitest run tests/domain/delivery-window.test.ts tests/admin/settings.test.ts` → FAIL.
- [ ] **Step 3:** Implement the module, columns, migration, settings repo and route. The min ≤ max check runs in the route against the merged (stored + patch) values and fails with 400 `validation_error`.
- [ ] **Step 4:** Run `pnpm db:generate && pnpm db:migrate`, then the tests → PASS; then `pnpm typecheck`.
- [ ] **Step 5:** Commit.

### Task 2: One-time orders use the window; pincode weekday becomes optional

**Files:**
- Modify: `src/bot/order-flow-handler.ts` (deliveryDate), `src/orders/checkout.ts`, `src/tenants/types.ts`, `src/tenants/nutrifarm/copy.ts`, `src/bot/my-orders.ts`, `src/db/schema.ts` (pincodes), `src/admin/catalog/pincodes-repo.ts`, `src/admin/catalog/routes.ts`, `tests/helpers/test-db.ts`
- Tests: `tests/bot/order-flow-submit.test.ts`, `tests/tenant-copy.test.ts`, `tests/bot/my-orders.test.ts`, `tests/admin/catalog.test.ts`
- Migration: `pincodes.delivery_weekday` drop not null.

**Interfaces:**
- Consumes: Task 1 helpers and settings.
- Produces (copy signatures):
  - `orderSummary({ orderCode, lines, total, window })`
  - `orderConfirmed({ orderCode, window })`
  - `myOrders` row `{ orderCode, status, expectedBy, total }`
  - Pincode `deliveryWeekday: number | null` (API optional on create, nullable on PATCH).

- [ ] **Step 1: Failing tests**
  - A submitted order on `2026-12-04` with max 4 has `deliveryDate === '2026-12-08'`, whatever the pincode's weekday, including a pincode created with `deliveryWeekday: null`.
  - The summary body contains `'🚚 Delivery: *within 3–4 days*'`.
  - `orderConfirmed` contains `'within *3–4 days*'` and no weekday name.
  - My Orders shows `'Expected by Tue, 8 Dec'`.
  - `POST /admin/pincodes { pincode: '560034' }` → 201 with `deliveryWeekday: null`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Copy lines:
  - summary: `📅 Delivery: *<date>*` → `🚚 Delivery: *within <window>*`
  - confirmed: `📅 Delivery on *<date>*` → `🚚 Your eggs will reach you within *<window>*.\nWe'll message you when they're on the way.`
  - My Orders row: `Delivery: <date>` → `Expected by <date>`
  
  `nextDeliveryDate(now, weekday)` loses its last bot caller: delete it unless a test-only use remains.
- [ ] **Step 4:** Run the migration, the tests and `pnpm typecheck` → PASS.
- [ ] **Step 5:** Commit.

### Task 3: Subscription data reset, schema rename, first order at approval

**Files:**
- Modify: `src/db/schema.ts` (subscriptions; orders `outForDeliveryAt`), `src/subscriptions/subscription-service.ts`, `src/bot/subscribe-flow-handler.ts`, `src/subscriptions/charges.ts` (silent option), `src/domain/delivery-date.ts` (`frequencyLabel(f)` without weekday; delete `firstSubscriptionDelivery`), `src/tenants/types.ts`, `src/tenants/nutrifarm/copy.ts`, `src/admin/subscriptions/queries.ts`
- Tests: `tests/subscriptions/status.test.ts` (activation), `tests/subscriptions/create.test.ts`, `tests/tenant-copy.test.ts`
- Migration:
  - rename `subscriptions.next_delivery_date` → `next_order_date` (and its index);
  - drop `subscriptions.delivery_weekday`;
  - add `orders.out_for_delivery_at timestamptz`.

**Interfaces:**
- Consumes: `firstOrderDate`, `windowText`.
- Produces:
  - `raiseNextCharge(deps, tenant, sub, opts: ChargeOpts & { silent?: boolean })` — `silent` skips the upcoming template;
  - `frequencyLabel(f: Frequency): string` (`'every week' | 'every 2 weeks' | 'every 4 weeks'`);
  - copy `subscriptionSummary({ lines, perDelivery, frequency, window })` and `subscriptionActive({ frequency, window })`;
  - `SubscriptionView.nextOrderDate` (replaces `nextDeliveryDate`; `deliveryWeekday` removed).

- [ ] **Step 0: Test data reset (needs the user's OK).** List every row in `subscriptions` with its orders and payments and show the user. After a yes:
  1. cancel each still-active mandate at Cashfree (`cancelSubscription` via `pnpm orders nutrifarm sub <id> cancel`);
  2. delete in this order: payments → order_items → orders → subscription_items → subscriptions, only for those subscription ids.
- [ ] **Step 1: Failing tests**
  - Activation (Cashfree ACTIVE) at 10:00 IST → status active, a `payment_pending` subscription order exists, a charge is raised with `scheduleDate` = tomorrow, the order's `deliveryDate` = tomorrow + 4, `next_order_date` is null, and the only message is `subscriptionActive`, with no `subscription_upcoming_charge*` template.
  - Activation at 21:30 IST → active, `next_order_date` = tomorrow, no order, no charge.
  - The subscribe summary contains `'🔁 *Every 2 weeks*'` and `'within *3–4 days*'` with no weekday name.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement:
  - activation sets `next_order_date = firstOrderDate(now)`, then calls `raiseNextCharge(..., { silent: true })`, which acts only when that date ≤ today;
  - `subscriptionActive`: `🎉 *Your subscription is active!*\n\n🔁 Deliveries: *every 2 weeks*\n💳 First payment: *tomorrow*, via UPI AutoPay\n🚚 Your eggs will reach you within *3–4 days* after that.\n\nBefore every later delivery we'll message you, so you can skip any cycle if needed.`
  
  When activation lands on the 21:00 cutoff, the "First payment" line still says *tomorrow*, but the charge is raised by the next morning's run for the following day; accept that copy, since it's the customer's first-day experience.
- [ ] **Step 4:** Run the migration, the tests and `pnpm typecheck` → PASS.
- [ ] **Step 5:** Commit.

### Task 4: Cycle engine — raise on the order date, settle after each cycle

**Files:**
- Create: `src/subscriptions/cycle.ts`, `tests/subscriptions/cycle.test.ts`
- Modify: `src/subscriptions/charges.ts` (incl. `raiseDueCharges`, the daily run used by `src/ingress/jobs-routes.ts` and `scripts/run-jobs.ts`), `src/subscriptions/charge-results.ts`, `src/orders/order-status.ts`
- Tests: `tests/subscriptions/raise-charges.test.ts`, `tests/subscriptions/skip.test.ts`, `tests/subscriptions/charge-results.test.ts`, `tests/orders/status.test.ts`

**Interfaces:**
- Consumes: Task 1 helpers; `orders.outForDeliveryAt`, `subscriptions.nextOrderDate` from Task 3.
- Produces:
  - `settleCycle(deps: AppDeps, tenant: TenantConfig, subscriptionId: string): Promise<string | null>` — returns the new `next_order_date`, or null when nothing changed. The write is conditional on `status = 'active' AND next_order_date IS NULL`.
  - `raiseDueCharges` is unchanged in signature.

`settleCycle` decision (from the subscription's latest `subscription_charge` payment and its order; R = `payment.forDeliveryDate`, today = `istToday(now)`):

| Latest cycle state | Next order date |
|---|---|
| order `out_for_delivery` / `delivered` | `nextOrderAfterDelivery(day(outForDeliveryAt ?? deliveredAt), f, max, today)` |
| order `cancelled` / `payment_failed`, or payment `cancelled` / `failed` | `nextOrderAfterNoDelivery(R, f, today)` |
| order `confirmed` / `assigned` and `today > addDays(order.deliveryDate, 3)` | `nextOrderAfterDelivery(order.deliveryDate, f, max, today)` (safety net) |
| anything else (payment pending, recently confirmed) | no change |

- [ ] **Step 1: Failing tests** (`cycle.test.ts`, one per row plus Review Focus 1–4)
  - **Out for delivery:** a biweekly order marked out on `2026-12-10` (max 4) → `next_order_date === '2026-12-19'`.
  - **Delivered without out-for-delivery:** the delivered date is used.
  - **Out-for-delivery then delivered:** set once (`'2026-12-19'` stays).
  - **Charge failed:** with R `2026-12-10`, weekly → `'2026-12-17'`.
  - **Skip done:** same as charge failed; the reply's next date = `expectedDeliveryAround(next, 4)`.
  - **Safety net:** confirmed with deliver-by `2026-12-08`, today `2026-12-12` → settles from `2026-12-08`; today `2026-12-11` → no change.
  - **Late mark:** weekly marked out 6 days after payment → today.
  - **Cancelled subscription:** stays null.
  - **Raise:** `raiseDueCharges` raises a sub with `next_order_date = today`; the charge `scheduleDate` is tomorrow; the order `deliveryDate` is tomorrow + 4; the upcoming v2 template gets params `[amount, '3–4 days']`; `next_order_date` becomes null.
  - **Farm closed:** due → no order, `next_order_date = nextOrderAfterNoDelivery(today, f, today)`, farm-closed v2 with `[expectedDeliveryAround(next, 4)]`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement:
  - `raiseNextCharge`:
    - due when `next_order_date ≤ today`; the charge is scheduled for tomorrow;
    - the order `deliveryDate` is `deliverBy(tomorrow, max)`;
    - after a successful raise, set `next_order_date = null` (conditional on its old value);
    - for the paused / no-products / farm-closed paths, `next = nextOrderAfterNoDelivery(R=next_order_date, f, today)`;
    - remove the old "delivery date already reached" branch and the `nextAfter` helper.
  - Call `settleCycle`:
    - after `updateStatus` to `out_for_delivery`, `delivered` or `cancelled` on a subscription order; it also sets `outForDeliveryAt` on that transition;
    - after `applyChargeStatus` for FAILED / CANCELLED;
    - after `markCancelled` in `skipCharge`; the skip reply uses the settled date;
    - at the start of `raiseDueCharges`, before raising, for every active subscription with `next_order_date` null.
  
  `settleCycle` errors are logged and never fail the caller.
- [ ] **Step 4:** Run `pnpm vitest run` (the full suite) and `pnpm typecheck` → PASS.
- [ ] **Step 5:** Commit.

### Task 5: Templates v2 (new wording and formatting)

**Files:**
- Modify: `src/channels/whatsapp/templates.ts` (add the out-for-delivery and delivered definitions there too; constants point at the `_v2` names), `scripts/templates.ts` if it filters by name, `src/orders/order-status.ts` (out-for-delivery params `[orderCode]`), `src/subscriptions/*.ts` (params per spec §11)
- Tests: `tests/channels/whatsapp/templates.test.ts` (definitions), plus the param assertions already in Task 4's tests.

**Interfaces:**
- Produces the constants:
  - `UPCOMING_CHARGE_TEMPLATE = 'subscription_upcoming_charge_v2'`
  - `SUB_ORDER_CONFIRMED_TEMPLATE = 'subscription_order_confirmed_v2'`
  - `CHARGE_FAILED_TEMPLATE = 'subscription_charge_failed_v2'`
  - `FARM_CLOSED_SKIP_TEMPLATE = 'subscription_skipped_farm_closed_v2'`
  - `OUT_FOR_DELIVERY_TEMPLATE = 'out_for_delivery_v2'`
  - `DELIVERED_TEMPLATE = 'order_delivered_v2'`
  
  All use language `en`, with HEADER and FOOTER components and the bodies from spec §11.

- [ ] **Step 1: Show the user the six drafts** (spec §11) and apply their edits. Do this **first**, before Task 1 code starts, so Meta review runs in parallel.
- [ ] **Step 2: Failing test:**
  - each definition's body text equals spec §11 exactly;
  - no body starts or ends with `{{n}}`;
  - each has a HEADER and a FOOTER;
  - `example.body_text` has one value per variable.
- [ ] **Step 3:** Implement, then run `pnpm templates:create nutrifarm` and record each status.
- [ ] **Step 4:** Before switching live sends, check all six are APPROVED, e.g. via the template list in `pnpm templates:create` output. If any is still pending when Tasks 1–4 are done, keep that sender on the old template until it is approved and note this in the final report.
- [ ] **Step 5:** Run the tests and `pnpm typecheck`, then commit.

### Task 6: Docs, dashboard to-do, samples

**Files:**
- Modify:
  - `docs/admin-api.md`: settings fields; `deliveryDate` = deliver-by; pincode `deliveryWeekday` optional; `SubscriptionView.nextOrderDate`.
  - `docs/dashboard-todo.md`: settings inputs for the window; "Deliver by" column and sort; pincode weekday optional ("planning day", not shown to customers); subscription "next order" date.
  - `docs/user-guide.md` §2, §2a, §3.
  - `docs/session-handoff.md`, `docs/runbook.md` (daily job wording).
  - `scripts/send-samples.ts`: samples for the new copy and the v2 templates.

- [ ] **Step 1:** Update the docs.
- [ ] **Step 2:** Send the samples to the user's phone with `pnpm samples:send --via bot`. The 24-hour window must be open; if it's closed, ask the user to send "Hi" first.
- [ ] **Step 3:** Run `pnpm vitest run` and `pnpm typecheck`, then commit and push `feat/pre-release`.
