# C2V WhatsApp Commerce Bot — Design (Phase 1: bot server)

Date: 2026-11-12 · First tenant: **NutriFarm Eggs** (Meta business portfolio `organic_nutri_farm`, Meta app "C2V")

## 1. Goal

A multi-tenant WhatsApp bot server that takes one-time orders and weekly subscriptions for a
small D2C business, collects payment through Cashfree, and persists customers, orders,
payments, subscriptions and chat messages so a later web dashboard (Phase 2) can operate on
them. Phase 1 = bare minimum that is testable end to end; everything else goes to the
Improvements list (§9).

## 2. Decisions (locked during discussion)

| Topic | Decision |
|---|---|
| Runtime | Node 22, TypeScript (strict), Hono, pnpm |
| Database | PostgreSQL on **Supabase free tier**, used as plain Postgres only (no Supabase Auth/SDK). Drizzle ORM. Connect via the Supabase transaction pooler. |
| Redis / queue | **None** in Phase 1. Webhooks are processed inside the request; duplicates are dropped via a unique WhatsApp message id. |
| Hosting | GCP Cloud Run (asia-south1), scale-to-zero; Cloud Scheduler hits a daily job endpoint. |
| Tenancy | One deployment serves all tenants. Constant tenant config (phone number id, WABA id, flow ids, env-var names, order code prefix, expiry/lead/retention values, copy) lives **in code** and is registered by `phone_number_id`. The `tenants` table holds only vendor-editable values (support phone, delivery fee, min order). Every business table carries `tenant_id` (text, e.g. `nutrifarm`). |
| Order identifiers | `orders.id` uuid internally; customer-facing `order_code` like `NF-7K3QX9` (random, unique per tenant). No counters. |
| Location | Optional: after an order is confirmed, customers without a saved pin get a "Send location" request; lat/lng saved on the customer and copied to open orders/subscriptions for the delivery partner's map link. |
| Customer identity | Keyed on business-scoped user id (`user_id`) when present, else `wa_id`. Both stored. |
| Ordering UI | WhatsApp **Flows without a data endpoint** (no catalog). Order summary + Pay button arrive as a chat message after Flow submit. |
| Payments | Cashfree. One-time: **Payment Link** API, sent as an interactive CTA-URL button, expiry **30 min**. Status confirmed via Cashfree webhook **and** a server-side GET before marking paid. |
| Subscriptions | Cashfree **Subscriptions (UPI AutoPay mandate)**, `ON_DEMAND` plan, **charged per delivery**. Authorisation link sent as a CTA-URL button. Customer email is mandatory (Cashfree requirement). `frequency` column supports weekly/biweekly/monthly (7/14/28 days, always on the pincode weekday); Phase 1 offers **weekly** only. The daily job records the charge and advances `next_delivery_date` when it **raises** the charge; the order is created only when the charge **succeeds**; a failed week is skipped. |
| Delivery date | Each serviceable pincode has one delivery weekday. Expected date = the **next** occurrence of that weekday, strictly after today (ordering on the delivery weekday ⇒ next week). Timezone Asia/Kolkata. |
| Fees | Delivery fee 0, no minimum order — both tenant config values. |
| Order statuses | `payment_pending → confirmed → assigned → out_for_delivery → delivered`, plus `cancelled`, `payment_failed`, `expired`. Only `confirmed` onward are "real" orders for the dashboard. |
| Customer notifications outside 24h window | Utility templates: `order_delivered`, `subscription_charge_failed`. |
| Vendor alerts | None. |
| Chat history | Every inbound/outbound message stored in Postgres; per-tenant `message_retention_days` (default 3) enforced by the daily job. No read/delivered ticks. |
| Dashboard / APIs / login | Out of Phase 1. Status changes (assign, out-for-delivery, delivered, cancel, refund) exist as **services + a CLI script**; Phase 2 wraps them in HTTP. |
| Refunds / cancellations | Manual vendor decision; a `refundOrder` service calls Cashfree refund API. No automation. |
| Language | English only. |

## 3. User flow (bot)

1. Any message from a customer with no special meaning → **welcome/menu** (Order Eggs · Subscribe · My Orders; Help).
2. **Order Eggs** → Order Flow: screen `PRODUCTS` (one quantity dropdown 0–10 per active product, labels carry live price), screen `ADDRESS` (name, address line, landmark, pincode; pre-filled from last order).
3. On submit: validate (≥1 item, pincode 6 digits & serviceable). Not serviceable → "We don't deliver to <pincode> yet." Otherwise create order `payment_pending`, create Cashfree payment link, send summary (items, total, expected delivery date) with **Pay ₹X** button.
4. Cashfree reports paid → order `confirmed` → "Order NF-1042 confirmed, arriving Wed 18 Nov". (The link itself lets the customer retry failed attempts until expiry.)
5. **Subscribe** → Subscribe Flow: products/quantities per delivery, how often (weekly / every 2 weeks / every 4 weeks), email, address → validate → subscription `pending_authorization` → send **Set up AutoPay** button (our authorisation page, which opens Cashfree's mandate checkout). Details: §10.
6. Mandate active → confirmation with first delivery date. Two days before each delivery (D-2) a `payment_pending` subscription order is created, the charge is raised for collection on D-1, and the customer gets an "upcoming charge" template with a **Skip this delivery** button; skip ⇒ order `cancelled`; collected ⇒ order `confirmed`; failure ⇒ order `payment_failed` + `subscription_charge_failed` template. Details: §10.
7. **My Orders** → last 5 orders + active subscriptions.
8. **Help** → vendor phone as a call button.
9. Order marked delivered → `order_delivered` template.

## 4. Admin flow (Phase 2 dashboard — data must support it)

Orders (filter by date/status/pincode, assign partner, status changes, refund), today's
deliveries (one-time + subscription), subscriptions, pincodes (add/remove, weekday),
products, delivery partners, customers, chats (thread + reply within 24h window), payments.
Single vendor login created manually. Delivery partners have no login; they filter by
assignment.

**Needs refund list** (added 2026-11-14): payments marked `paid` whose order is `expired`/`cancelled`
(late payment after the link closed; the server logs "refund needed"). Show order code, customer,
amount and paid time, with a Refund button that calls Task 15's `refundOrder`. No email alert for now.

## 5. Architecture

Feature-oriented modules behind small ports so tenants and providers are swappable:

- `ingress/` — HTTP routes (WhatsApp webhook, Cashfree webhook, jobs). Verify, parse, delegate.
- `channels/whatsapp/` — webhook parsing → `InboundMessage`; `WhatsAppSender` port + Graph adapter; message builders; Flow JSON builders.
- `bot/` — stateless router: inbound message → handler (menu, order flow submit, subscribe flow submit, my orders, help).
- `orders/`, `payments/`, `subscriptions/`, `customers/`, `messages/`, `catalog/` — domain services + repos.
- `payments/` — `PaymentProvider` port; `cashfree/` adapter.
- `tenants/` — tenant row (DB) + per-tenant copy module (message texts).
- `jobs/` — daily job.

No conversation state machine is needed: buttons carry ids, Flows return complete data, and the
flow token says which Flow it was.

## 6. Data model (Postgres)

`tenants` (vendor-editable settings only), `customers` (+ `default_location`), `products`,
`pincodes`, `orders` (`order_code`, + `location`), `order_items`, `payments` (`order_id`
nullable; `subscription_id` + `for_delivery_date` unique; `charge_items` snapshot),
`subscriptions` (`frequency`, `cf_subscription_id`), `subscription_items`,
`delivery_partners`, `messages`. Money is integer paise. Address/location are snapshotted onto
each order and subscription. The order Flow uses 8 fixed product slots shown/hidden via data, so
the published Flow never changes when products change.

## 7. Capacity (Supabase free: 500 MB DB, 5 GB egress, shared CPU/500 MB RAM)

Chats at 3-day retention ≈ 2 MB; orders ≈ 20–40 MB/year. Daily job touches the DB so the 7-day
inactivity pause never triggers, and logs a warning when DB size > 400 MB. Phase 2 dashboard
must fetch incrementally (egress).

## 8. Out of scope for Phase 1

Dashboard, HTTP admin APIs, login, vendor alerts, COD, automated refunds, queues, Redis,
delivery/read ticks, multi-language, catalog, Flow data endpoint.

## 9. Improvements backlog

Numbers are stable IDs (code and docs refer to them, e.g. "backlog #17"); new items get the next number.
Grouped by when they are needed (user, 2026-12-03).

### 9a. Before release

22. **Done 2026-12-04** (copy in `src/tenants/nutrifarm/copy.ts`; headers/footers via `copy.frames()`; blank line before footers via U+2800; late-skip replies get a 📞 Call us button; Meta templates unchanged). **Message formatting pass — do before the client demo/handover (user, 2026-12-01).** Most customer-facing messages read as one dense paragraph (e.g. the Subscribe intro). Rework `src/tenants/nutrifarm/copy.ts`: short lines, blank lines between blocks, *bold* for key facts (order code, total, dates, frequency), consistent emoji; also align the brand name in the welcome text ("NutriFarm Eggs" → "Organic Nutri Farm"). My Orders was already reformatted.
23. **Done 2026-12-04** (the pin is saved with its pincode inside the location JSON; no migration). **Location / pincode mismatch re-ask (user, 2026-11-19; before release per user 2026-12-03).** After an order is confirmed, `src/orders/checkout.ts` asks for the delivery location only when `customer.defaultLocation` is null. Also ask again when the saved location does not match the pincode of this order's address, so the partner is not sent to an old place. Needs the location's pincode: store the pincode alongside the location when it is shared, or reverse-geocode it.
17. **Done 2026-12-04.** Out-for-delivery notification: when an order is marked `out_for_delivery`, send the already-approved utility template `out_for_delivery_template` (en_US, body "Your order {{1}} is out for delivery and is expected to arrive by {{2}}." — {{1}} order code, {{2}} delivery date, e.g. "Wed, 18 Nov"). Deferred 2026-11-14 at the user's request; today out-for-delivery sends nothing.
21. **Done 2026-12-04** as `subscription_order_confirmed` (amount, order code, date). `order_confirmed` utility template sent when a subscription charge succeeds and its order is created (today subscription orders send nothing). Decided 2026-11-18.
13. **Done 2026-12-04.** Enforce one payment per order in the DB: partial unique index on `payments.order_id` (where not null). Logic already guarantees it; the index turns a future bug into a loud error instead of a silent duplicate.
24. **Done 2026-12-04 (bot + admin API; dashboard UI pending).** Bundled Bangalore list (`src/domain/areas/`, built by `scripts/build-area-list.ts` from India Post data, main names picked by hand), `pincodes.area_name` (migration 0009, existing rows filled), `GET /admin/areas/search`, `areaName` on pincodes and orders, "We deliver to" built from active areas. **Pincode → area name (client, 2026-12-03).** The dashboard shows only the pincode on orders, which is hard for the vendor to manage. Show the area name next to the pincode on orders, and when adding or editing serviceable pincodes. Explore the options when this step starts (e.g. India Post pincode data / public API, a static dataset bundled in the repo, a vendor-entered area label per pincode, reverse geocoding) and pick one; touches the admin API (`OrderView`, pincode endpoints) and the dashboard.
25. **Done 2026-12-04.** **My Orders: latest 3 orders + subscriptions (client, 2026-12-03).** The WhatsApp My Orders reply lists up to 5 recent orders today (`src/bot/my-orders.ts`); show the 3 most recent orders, plus all of the customer's subscriptions.
26. **Replaced by §11 (2026-12-04): delivery window instead of pincode weekdays.** Original request: **Several delivery weekdays per pincode (client, 2026-12-03).** Today each pincode has exactly one delivery weekday (e.g. 560035 → Wed). Allow more than one (e.g. 2 per pincode); the next delivery date becomes the nearest allowed day. Explore the design when this step starts: data model (pincodes table, migration), delivery-date logic, the order Flow's date text, subscriptions' schedule, admin API and dashboard pincode editor.
28. **Done 2026-12-04.** **Farm closed switch (user, 2026-12-03).** A vendor setting (dashboard toggle) that closes the farm. While closed, "Order now"/Place order and Subscribe reply "Our farm is currently closed. Please try again later." instead of opening the Flow, and a Flow submitted after closing is refused with the same message. No reopening date (kept simple on purpose). Exposed through `GET`/`PATCH /admin/settings` (`farmClosed`); the dashboard toggle is built separately. Subscription deliveries that come due while closed are skipped (no order, no charge) and the customer gets template `subscription_skipped_farm_closed` instead of the upcoming-charge message (user, 2026-12-04).
29. **Done 2026-12-04 (bot + admin API; dashboard UI pending).** **Order form banner image (client, 2026-12-04).** Built as `tenants.order_form_image` (migration 0008), `/admin/settings/order-form-image` GET/PUT/DELETE, `src/catalog/form-image.ts` (sharp), Flows `order_v2` / `subscribe_v2`. One banner image (e.g. the 6/12/30 egg packs) at the top of the order/subscribe form's product screen, to make the form more inviting. Vendor-editable: upload/preview/remove in dashboard Settings; the server shrinks it (target ≤100 KB) and stores it. Chosen approach (B): send it as base64 in the Flow message's `flow_action_payload.data` (`${data.banner}` on an `Image` component), so a change shows on the next form with no re-publish. Tested 2026-12-04 on the live number (draft Flow): banners of 19, 50 and 102 KB (base64) arrived, showed sharp and opened quickly; 341 and 543 KB were accepted by the API but never arrived, so keep the stored image ≤ ~75 KB JPEG (~100 KB base64). Dashboard: a separate "Order form image" in Settings next to the welcome image. Fallback (C) if Meta rejects the size: a Flow data endpoint (10 MB limit; needs Flow encryption keys). No banner = form as today.
31. **Done 2026-12-05 (user).** **Failure-path testing (user, 2026-12-05).** Before going live, test in the Cashfree sandbox: a failed one-time
    payment, a payment link left to expire, an AutoPay setup that is rejected, a failed subscription charge, and a
    one-time refund from the dashboard (Refunds page). Subscription refunds are out of scope (the API answers
    422 `not_supported`; the vendor refunds those from the Cashfree dashboard by hand).
32. **Deploy (user, 2026-12-05). Bot and dashboard deployed 2026-12-05; webhook switch and smoke test left.** Bot on Google Cloud Run (our GCP project; runbook §4) with Cloud Scheduler for the
    daily subscription job (runbook §6a); dashboard on Vercel (`C2V_API_URL` = the Cloud Run URL, `PUBLIC_APP_URL` =
    the Vercel URL). Then point every webhook at the new server: the WhatsApp number's webhook (number level only,
    never the C2V app's webhook), and the Cashfree production webhooks for payments and for subscriptions. Then set
    the slash menu and icebreakers on the real number (`pnpm conversational:set`) and run the smoke test (runbook §7).
33. **Done 2026-12-05.** **Refund message to the customer (user, 2026-12-05).** When the vendor refunds an order, send the utility
    template `order_refunded` (submitted 2026-12-05, in review): HEADER "Refund processed" · BODY "Your order
    *{{1}}* has been refunded. 💰 *₹{{2}}* will reach your original payment method within *5–7 working days*. If you
    have any questions, tap *Help* in the menu." · FOOTER "Organic Nutri Farm". 5–7 working days is Cashfree's
    standard refund time. Sent from `refundOrder` (one-time orders only) after the refund succeeds, best effort like
    the other status templates, and not for `already_refunded`.
37. **Done 2026-12-05.** **Farm closed until a date (client, 2026-12-05).** Optional "closed until" date with the Farm closed switch; the
    farm opens again by itself the day after (no job: every check compares with today in IST). The closed reply
    can say when it reopens. Bot + admin API + dashboard date picker.
38. **Done 2026-12-05/06 (one-time orders only; order_v6 had the delivery/pickup choice, kept in order_v7).** **Pick up from store (client, 2026-12-05).** Vendor manages pickup points (name + short description, e.g. an event
    stall; optional map pin) in the dashboard. On the form's address step a "Pick up from store" tick box (hidden when
    there are no pickup points) shows a store dropdown and skips the address fields. Orders carry the pickup point;
    no pincode check, no partner. Needs new published form versions. Open: one-time only or subscriptions too.
39. **Done 2026-12-05 (dashboard).** **Deliver-by urgency on the orders page (client, 2026-12-05).** Next to "Deliver by": overdue (red), due today or
    tomorrow (amber), later (plain), like the partner page's overdue mark. Dashboard only.
40. **Done 2026-12-05 (form fields Flat / house no. + Apartment, area; column + partner page).** **Apartment column on the orders page (client, 2026-12-05).** Short address next to the pincode, full address on
    hover. Open: show the typed address shortened, or add an optional "Apartment / building" field to the form.
41. **Done 2026-12-05/06 (struck price in the form via U+0336; "X% OFF, Regular deliveries" in menus; discount headline in the subscribe message, nudge in the order message).** **Subscription discount (client, 2026-12-05).** Vendor setting 0-50 %. Subscribe form shows the original price
    struck through and the discounted price; charges use the discounted price; the Subscribe menu row and /Subscribe
    description mention "save X%". 0 % = exactly as today.
42. **Done 2026-12-06 (order_v7 / subscribe_v6: one tick item per product with its picture and the quantity picker under it; pictures ≤ 8 KB; banner optional; order_v6 / subscribe_v5 kept as backup).** **Per-product images in the forms (client, 2026-12-05; tentative, last).** A small picture per product (max 6-8).
    Needs a quick test of WhatsApp's form size limits first; not promised to the client.

### 9b. After release

Moved here 2026-12-05 (user):
2. Nightly `pg_dump` backup to Cloud Storage — high. Or Supabase Pro (daily backups, about $25/month); decide after release.
27. **(On hold after the dry test; History default Delivered + Cancelled is built.)** **Dashboard: filters on the orders table (client, 2026-12-03).** Filter orders by status, delivery date range, pincode, partner and search. The admin API already supports these (`GET /admin/orders`: `status`, `deliveryFrom`/`deliveryTo`, `pincode`, `partnerId`, `q`), so this is a UI change in `C2V_AdminDashboard`.
34. **Several planning days per pincode (user dry test, 2026-12-05).** `pincodes.delivery_weekday` (one optional day)
    becomes a list; admin API field and dashboard multi-select. Planning only, never shown to customers. About an hour.
35. **Welcome image as an upload (user dry test, 2026-12-05).** Like the order form picture, but WhatsApp needs a
    public URL: store the upload, serve it from the bot, send that URL. About 1-2 hours incl. the dashboard card.
36. **Vendor password:** change the temporary dashboard password at handover (user does it).

30. **Delivery OTP (user idea, 2026-12-04; to discuss).** A fixed 4-digit code per customer; the delivery partner asks for it before marking the order delivered, so deliveries are always marked (which also drives the next subscription cycle, §11).
1. **Human takeover switch (pause bot per customer).** Moved to after release (user, 2026-12-04). Plan agreed: new nullable column `customers.bot_paused_at` (null = bot on; set = paused since then); admin endpoint `PATCH /admin/chats/:customerId/bot` `{ paused }` sets/clears it, and the chat list + chat screen return `botPaused` for a dashboard toggle in the existing Chats section. Inbound messages are still saved (vendor sees them and replies with the existing reply box), but the bot sends no automated reply while paused. Everything else keeps working: payment, order-status and subscription templates, and the *Skip this delivery* button. Auto-resume: treat a pause older than N hours as off (one check, no job); N to be decided.
16. Paid-after-close: when a payment lands on an already expired/cancelled order (`paid_after_close`), today only an error log ("refund needed") is written. Add a customer message ("we received your payment after the link expired — refund on its way") and an automatic or dashboard-driven refund. Moved to after release (user, 2026-12-03): rare; the customer calls the farm and the vendor refunds from the dashboard.
3. Enhanced Payment Links (native pay card): utility template + Meta allowlisting for Cashfree — no backend change.
4. Message delivery/read ticks (store `statuses` webhooks).
5. Admin filters: per-pincode delivery fee / min order, order cutoff time, store pause/holiday mode, daily capacity per pincode, waitlist for unserviceable pincodes.
6. Subscription self-service from WhatsApp: pause and cancel (skipping one cycle and the 2- and 4-week frequencies ship with §10).
7. Payment-link expiry reminder message.
8. Queue (Cloud Tasks/BullMQ) + per-customer ordering if traffic grows.
9. Live dashboard push (SSE) instead of polling.
10. Tech-provider registration + Embedded Signup for onboarding new tenants; encrypted per-tenant secrets in DB.
11. COD.
14. Reconcile missed payment webhooks: a periodic job that re-checks one-time `payment_pending` orders older than the link expiry with Cashfree (PAID → confirm, else expire). Deferred 2026-11-14: expiry is handled from Cashfree's `PAYMENT_LINK_EVENT` EXPIRED webhook (verified live), and a customer who paid but still sees "Payment pending" in My Orders is told to tap Help.
18. Admin/partner API hardening (deferred 2026-11-15 with the admin API): rate limiting on login, `/admin/*` and `/partner/*`; an audit trail (who changed an order, product or setting, and when).
19. Staff logins: several vendor users per tenant with roles (the `vendor_users` table already allows several; the `pnpm vendors` CLI and dashboard assume one).
20. Deactivating a delivery partner does not unassign their open orders; the vendor must reassign them (the partner list shows `openOrderCount`). Consider blocking deactivation or auto-unassigning.

### 9c. Done

12. Close Supabase's public Data API: enable RLS (no policies) on every table, or turn the Data API off — **do before real customer data lands**. Our server connects as the owner and is unaffected.
15. Subscriptions — resumed 2026-11-18 on `feat/subscriptions`; design in §10, plan `docs/superpowers/plans/2026-11-18-subscriptions.md`.

## 10. Subscriptions (decisions 2026-11-18; supersedes earlier subscription lines)

Resumes backlog #15 on branch `feat/subscriptions`.

| Area | Decision |
|---|---|
| Frequencies | Customer picks **weekly** (7 days), **every 2 weeks** (14) or **every 4 weeks** (28, labelled "monthly"). Every delivery falls on the pincode's delivery weekday. |
| Mandate | Cashfree Subscriptions, **ON_DEMAND** plan (we raise each charge ourselves, so one cycle can be skipped by cancelling its charge, amounts follow current prices, and dates follow our frequency/weekday rule; PERIODIC would auto-debit a fixed amount on Cashfree's schedule), UPI AutoPay, mandate max = **2 × per-delivery total** (price headroom). Same PG API keys, API version `2026-01-01`. Customer email is mandatory. |
| Authorisation link | Cashfree returns a `subscription_session_id`, not a hosted URL, so the bot hosts `GET /subscribe/:token`, a tiny page that opens Cashfree's checkout (`cashfree.js` `subscriptionsCheckout`). The **Set up AutoPay** CTA points there. |
| Webhooks | Cashfree sends subscription events only to the **dashboard-configured** webhook (`<PUBLIC_BASE_URL>/webhooks/cashfree`, version 2026-01-01, subscription events only). Configured in sandbox 2026-11-18; production at go-live. The handler re-fetches state from Cashfree and never trusts the payload alone. |
| First delivery | First occurrence of the pincode weekday that is at least 2 days after activation (IST); if that date is exactly 2 days away and activation is at or after 20:00 IST, use the following one (charge must be raised before 21:00 on D-2). |
| Charging (Option A, decided 2026-11-18; daily run agreed 2026-11-18) | A job runs once a day at 09:00 IST (`POST /jobs/subscription-charges`, Cloud Scheduler, `x-jobs-secret`); each Cashfree call gets up to 3 attempts (waits 5 s, 30 s) and a cycle that still fails is retried by the next day's run (D-1 → charge for D). A mandate activated after the run whose first delivery is already due gets its first charge raised at activation. For each `active` subscription with `next_delivery_date` (D) ≤ today + 2 (`subscriptionChargeLeadDays` = 2): create the **order** first (`payment_pending`, `source: subscription`, `subscription_id`, delivery date D, items at **current** prices + delivery fee, address/location from the subscription), then a `payments` row (`subscription_charge`, `created`, `order_id` = that order, `for_delivery_date` D, `charge_items`, `provider_ref` = the payment's own id), raise the Cashfree charge scheduled for **D-1**, advance `next_delivery_date` by the frequency step, then send the **upcoming charge** template. If D-1 is already today or earlier, schedule for D (still T+1). If D is today or past, the cycle is skipped and only logged. Unique (`subscription_id`, `for_delivery_date`) makes runs idempotent. The vendor sees the upcoming order from D-2 (Orders page, payment pending); it joins active orders once confirmed on D-1. |
| Upcoming charge message | Utility template `subscription_upcoming_charge`: "Your egg subscription: ₹{{1}} will be collected tomorrow for your delivery on {{2}}. Won't be available? Tap Skip this delivery below — we won't charge or deliver this time." One quick-reply button **Skip this delivery** (payload `skip:<paymentId>`). |
| Skip | Tap → if that charge is still `created` and not yet collected, cancel it at Cashfree (Manage Payment `CANCEL`), payment → `cancelled` and its order → `cancelled`, reply "Done. We won't charge or deliver on {date}. Your next delivery is on {next}." Already skipped → same reply. Decided by Cashfree's cancel result + re-fetch, not only our DB (the success webhook can lag). Already collected → order `confirmed` (if not already) and "This delivery is already paid and confirmed (order {code}). To cancel it, please contact us on {support phone}." Bank still processing → "Your payment for this delivery is already being processed. To cancel it, please contact us on {support phone}." (no support phone set → "reply Help"). The vendor refunds from the dashboard if needed. Default (no tap) = charge goes ahead. |
| Charge result | The webhook's `payment_id` is our `payments.id` → `payments.order_id` → the order. Success (re-fetched from Cashfree) → payment `paid`, order `payment_pending` → `confirmed` (`paid_at` set), **no customer message** (backlog: `order_confirmed` template). Final failure (after Cashfree's UPI retries) → payment `failed`, order `payment_failed`, template `subscription_charge_failed` ("We couldn't collect payment for your egg delivery on {{1}}. This week's delivery is skipped. Your subscription stays active."), subscription stays active. |
| Mandate changes | Cashfree `ACTIVE` → local `active`. `CUSTOMER_PAUSED` → no charges raised while paused (checked before raising). `CUSTOMER_CANCELLED` / `CANCELLED` / `EXPIRED` / `CARD_EXPIRED` → local `cancelled`, `next_delivery_date` null, future `created` charges cancelled (their orders → `cancelled`). Auth `FAILED` / `LINK_EXPIRED` while pending → `authorization_failed`. |
| Cancel | Vendor only, from the dashboard (customer self-service stays backlog #6): Cashfree `CANCEL`, local `cancelled`, any not-yet-collected charge cancelled and its upcoming order → `cancelled`. Confirmed orders are untouched. |
| Rules | Same minimum order and serviceable-pincode checks as one-time orders. Upcoming (`payment_pending`) subscription orders are excluded from `GET /admin/orders/active`; My Orders shows them as "Upcoming · payment tomorrow". No job expires them (link expiry applies only to one-time orders). |
| Dashboard API | `GET /admin/subscriptions` (paged, status filter), `GET /admin/subscriptions/:id` (items at current prices, charges with order codes), `POST /admin/subscriptions/:id/cancel`. Subscription orders appear in the existing order endpoints; `OrderView` gains `subscriptionId`, and `paymentStatus` covers subscription charges. |
| Refunds | Refunding a subscription charge (`POST /pg/subscriptions/{id}/refunds`) via the existing Refund button — planned as the last task, on hold until the user asks; until then `refundOrder` returns `not_supported` for subscription orders. |

## 11. Delivery window instead of pincode weekdays (backlog #26, decisions 2026-12-04; supersedes the weekday rules in §2, §3 and §10)

**Why.** Today every date hangs off the pincode's delivery weekday: one-time orders get the next such weekday, subscriptions
run on it. That ties customers to a vendor's internal route plan and doesn't fit other vendors. Customers are told a
window instead; they still get confirmed / out for delivery / delivered messages.

| Topic | Rule |
|---|---|
| Delivery window | Vendor setting `deliveryDaysMin` / `deliveryDaysMax` (NutriFarm 3 / 4; each 1-14, min ≤ max). Customers are told "within 3–4 days"; no exact delivery date is promised. |
| Deliver-by date | Every order stores a deliver-by date in `orders.delivery_date` (API field `deliveryDate`, now meaning "deliver by"): one-time = order day + `deliveryDaysMax`; subscription = order day + `deliveryDaysMax` (the farm works from the order day, not the payment day; user 2026-12-05). The vendor sorts and filters by it; My Orders shows it as "Expected by <date>". |
| Pincode weekday | No longer used by the bot. `pincodes.delivery_weekday` becomes optional (nullable), kept only as the vendor's own planning note; the API accepts it as optional/null. Serviceability is still "active pincode" (a radius check can replace it later without touching dates). |
| Subscription cycle | `subscriptions.next_order_date` (renamed from `next_delivery_date`; `subscriptions.delivery_weekday` dropped): the IST day the next cycle's order is created. The daily job (09:00 IST) handles every active subscription with `next_order_date ≤ today`: creates the order (`payment_pending`), raises the AutoPay charge for **tomorrow**, sends the upcoming-charge template (with *Skip this delivery*), and sets `next_order_date = null` ("waiting for this cycle to finish"). `payments.for_delivery_date` keeps its name but now holds the cycle's order date R. |
| First order | When AutoPay is approved: the subscription becomes active with `next_order_date = today` (IST), or tomorrow when approved at/after 21:00 IST (UPI's after-9-pm rule), and the first cycle runs at once — order, charge for the next day — **without** the upcoming-charge template (the customer just got "Your subscription is active"). |
| Next cycle | When a cycle ends, `next_order_date` is set once (conditional on it being null) by `settleCycle`: **delivered cycle** — anchor A = the day the order went out for delivery (else the day it was delivered): `next = A + step − deliveryDaysMax`, so the next delivery lands about one step after this one (step 7/14/28). **No delivery** (skipped, payment failed, order cancelled or refunded, farm closed, customer paused, no products): `next = R + step`. **Safety net**: a paid order with no out-for-delivery 3 days after its deliver-by date counts as delivered on its deliver-by date. `next` is never before today. |
| When settleCycle runs | Right after the event (order marked out for delivery / delivered / cancelled, charge failed or cancelled, Skip tap) and, as the safety net, at the start of every daily run for active subscriptions with `next_order_date` null. A subscription that is not active is never settled. |
| Skip / farm closed / paused / no products | Unchanged in spirit; their replies and templates talk about "this delivery" and the next one "around <date>" where the date = next order date + `deliveryDaysMax` ("around", not "on"). |
| Out-for-delivery time | New `orders.out_for_delivery_at` (set when the status moves to out_for_delivery), the anchor for the next cycle. |
| Existing data | Subscriptions in the DB are test data: they (and their test orders/charges) are deleted before the migration, after the user confirms the list. Cashfree test mandates are cancelled. |
| Templates | The six approved templates are **edited in place** (same names; user 2026-12-05: no new template names, fewer submissions to Meta). Edited templates go back to review; sending them meanwhile is acceptable. Wording below. |

**Template wording (UTILITY; `{{n}}` = parameter; HEADER/FOOTER static text, no emojis allowed there). Approved by the user 2026-12-05.**

- `subscription_upcoming_charge` (en) — HEADER "Upcoming delivery" · BODY "Your next egg delivery is coming up!\n\n💰 *₹{{1}}* will be collected tomorrow via UPI AutoPay.\n🚚 Your eggs will reach you within *{{2}}* after that.\n\nNot needed this time? Tap *Skip this delivery* below." · FOOTER "Organic Nutri Farm" · quick reply "Skip this delivery". Params: amount, window ("3–4 days").
- `subscription_order_confirmed` (en) — HEADER "Payment received" · BODY "Thank you! *₹{{1}}* was collected for your egg subscription.\n\n📦 Your order *{{2}}* is confirmed.\n🚚 It will reach you within *{{3}}*.\n\nWe'll message you when it's on the way." · FOOTER "Organic Nutri Farm". Params: amount, order code, window.
- `subscription_charge_failed` (en) — HEADER "Payment not collected" · BODY "We couldn't collect the payment for your next egg delivery, so this delivery is *skipped*.\n\nYour subscription stays active.\n📅 Next delivery: around *{{1}}*.\n\nNo action is needed from you." · FOOTER "Organic Nutri Farm". Params: next date.
- `subscription_skipped_farm_closed` (en) — HEADER "Sorry for the inconvenience" · BODY "Our farm is currently closed, so this delivery is *skipped* and you won't be charged.\n\nYour subscription stays active.\n📅 Next delivery: around *{{1}}*.\n\nThank you for understanding 🙏" · FOOTER "Organic Nutri Farm". Params: next date.
- `out_for_delivery_template` (en_US) — HEADER "On the way" · BODY "🚚 Your order *{{1}}* is out for delivery and will reach you *today*.\n\nThank you for ordering with us!" · FOOTER "Organic Nutri Farm". Params: order code.
- `order_delivered` (en) — HEADER "Delivered" · BODY "✅ Your order *{{1}}* has been delivered.\n\nEnjoy your fresh eggs! If anything isn't right, tap *Help* in the menu." · FOOTER "Organic Nutri Farm". Params: order code.

## 12. Pick up from store (backlog #38, decisions 2026-12-05)

- **Pickup points**: the vendor adds them in the dashboard: name (max 30, the dropdown title), short description
  (max 100, e.g. "Stall 12, Jayanagar grounds, Sat–Sun"), optional Google Maps link. The bot reads coordinates from
  the link (full links directly; short `maps.app.goo.gl` links by following the redirect) for the location pin; a
  link it can't read still works as the "Open in Maps" link. Deleting a point never touches past orders (they keep a
  snapshot). At most 10 points.
- **Form** (one-time orders only, never subscriptions): on the address page a "Pick up from store (no delivery fee)"
  tick box, shown only when the vendor has at least one point. Ticked: the address fields are replaced by a
  "Pickup point" dropdown (title = name, description under it) and a "📍 Find us" text with an "Open in Maps" link
  per point. Name (and phone for BSUID customers) stay. Validated by Meta as a draft on 2026-12-05.
- **Order**: no pincode check, no partner, **delivery fee 0**, **minimum order still applies**. The order stores
  `pickup` (snapshot: id, name, description, mapsUrl, latitude, longitude) and has no pincode; the address holds
  only the name (and phone). The saved delivery address is not overwritten. Ready-by date = the usual delivery
  window.
- **Messages**: the summary and confirmation say "Pickup at *<name>*" and "ready within …"; no location request.
  After payment the bot sends a WhatsApp location pin of the point (when it has coordinates). Marking a pickup order
  "out for delivery" means **ready for pickup**: template `order_ready_for_pickup` (en; HEADER "Ready for pickup" ·
  BODY "🏬 Your order *{{1}}* is ready for pickup at *{{2}}*. Please show this message when you collect it. If you
  need help, tap *Help* in the menu."; submitted 2026-12-05). Delivered is unchanged.
- **Admin API**: `/admin/pickup-points` CRUD; orders get `pickup` (null for deliveries) and `pincode` may be null;
  assigning a partner to a pickup order is refused (422).
