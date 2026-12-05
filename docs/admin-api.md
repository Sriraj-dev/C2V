# C2V Admin API — Contract

> The only copy of this contract. The dashboard repo (`C2V_AdminDashboard`) points here instead of keeping its own.

The HTTP API the vendor dashboard (separate Next.js repo) uses. It lives in the bot server, next to the
webhooks, and reuses the same business logic (`updateStatus`, `refundOrder`, `sendAndLog`).
This document is the contract: the dashboard codes against it, and the server must match it.

Decided with the user on 2026-11-15:
- The dashboard never talks to Postgres, Cashfree or Meta. Only the bot server does.
- The browser never calls this API. The Next.js **server** calls it, so there is no CORS. Next.js stores the
  session token in its own httpOnly cookie and sends it as a header.
- No summary or deliveries endpoints: the dashboard derives those from order lists.
- Rate limiting is deferred (backlog).
- The dashboard sends the bearer token **from its server side only** (Next.js route handlers or server
  components). Never expose the token, or the `/partner/<token>` value, to browser JavaScript outside the
  dashboard's own httpOnly cookie.

---

## 1. Conventions

- Base path: `/admin` (vendor, needs a session) and `/partner` (delivery partner private link, no session).
- JSON in and out. Field names are camelCase.
- **Money** is integer paise (`totalPaise: 57000` = ₹570). **Timestamps** are ISO 8601 UTC strings.
  **Delivery dates** are `YYYY-MM-DD` (Indian calendar day). **Phones** are `91XXXXXXXXXX`.
- **Auth:** `Authorization: Bearer <sessionToken>` on every `/admin/*` call except login.
- **Tenant** comes only from the session. No endpoint accepts a tenant id. Another tenant's ids return 404.
- **Paging** (where marked): `?page=1&pageSize=25`. `page` is an integer >= 1 (default 1), `pageSize` an integer 1-100
  (default 25). Out-of-range values are rejected with 400 `validation_error`, not clamped. Response: `{ items, page, pageSize, total }`.
- **IDs** in paths are UUIDs. A malformed id returns 404 `not_found`, the same as an unknown one. Any path under
  `/admin` that doesn't exist returns 401 without a session, else 404 `not_found`.
- **Request bodies** must be JSON. Bodies for products, pincodes, partners, settings and chat reply reject unknown
  fields (400 `validation_error`), and PATCH bodies need at least one field.
- **Errors:** status code plus `{ "error": { "code": "...", "message": "...", "details"?: ... } }`.

| HTTP | `code` | When |
|---|---|---|
| 400 | `validation_error` | Bad body or query, or body isn't JSON (`details` = list of `{ path, message }`, absent for non-JSON) |
| 401 | `unauthorized` | Missing, unknown or expired session (also: vendor or tenant deactivated) |
| 401 | `invalid_credentials` | Login or current-password check failed (never says which part was wrong) |
| 404 | `not_found` | No such record **for this tenant**, malformed id, unknown path, or invalid partner link |
| 409 | `invalid_transition` | Status change not allowed from the current status (or changed concurrently). Also returned to a partner link for an action the order's status doesn't allow |
| 409 | `partner_unavailable` | Assigning to an inactive or unknown partner |
| 409 | `refund_not_possible` | No paid payment to refund |
| 409 | `conflict` | Unique value already used (product SKU, pincode) |
| 409 | `too_many_active_products` | Activating a 9th product (the WhatsApp order form has 8 slots) |
| 409 | `outside_reply_window` | Chat reply more than 24 h after the customer's last message |
| 422 | `not_supported` | e.g. refunding a subscription order |
| 502 | `provider_error` | Cashfree or WhatsApp call failed (nothing was changed in the DB) |
| 503 | `db_unavailable` | Database briefly unreachable or a query was cancelled. Safe to retry after a few seconds |
| 503 | `timeout` | The request took over 15 s (applies to every `/admin` and `/partner` route). An action may still have gone through, so reload the data before retrying it |
| 500 | `internal` | Unexpected; logged server-side |

---

## 2. Shared shapes

```ts
type OrderStatus = 'payment_pending' | 'confirmed' | 'assigned' | 'out_for_delivery'
                 | 'delivered' | 'cancelled' | 'payment_failed' | 'expired';
type PaymentStatus = 'created' | 'paid' | 'failed' | 'expired' | 'refunded' | 'cancelled';
type SubscriptionStatus = 'pending_authorization' | 'active' | 'cancelled' | 'authorization_failed';

type Address = { name: string; line1: string; apartment?: string; landmark?: string; pincode: string; phone?: string };
// Backlog #40: the form asks "Flat / house no." (line1) and "Apartment, area" (apartment), both required, then an optional
// landmark. Older orders have the whole address in line1 and no apartment.
type GeoLocation = { lat: number; lng: number };

interface OrderView {
  id: string;                 // uuid, use for actions
  orderCode: string;          // "NF-7K3QX9", show to humans
  status: OrderStatus;
  source: 'one_time' | 'subscription';
  subscriptionId: string | null;  // set for subscription orders
  deliveryDate: string;       // YYYY-MM-DD, the deliver-by date (order day + deliveryDaysMax; backlog #26); "ready by" for pickup
  pincode: string | null;     // null for pickup orders (backlog #38)
  pickup: { id: string; name: string; description: string; mapsUrl: string | null } | null; // pickup point as ordered; null = delivery
  areaName: string | null;    // the vendor's name for this pincode, else the bundled list's (e.g. 'Koramangala'); null if unknown
  address: Address;           // snapshot taken at order time; phone (10 digits) only if the customer typed one
  location: GeoLocation | null;
  mapUrl: string | null;      // https://maps.google.com/?q=<lat>,<lng>
  subtotalPaise: number; deliveryFeePaise: number; totalPaise: number;
  customer: { id: string; profileName: string | null; phone: string | null };
  partner: { id: string; name: string; phone: string } | null;
  paymentStatus: PaymentStatus | null;   // the payment-link payment, or for a subscription order its AutoPay charge; null if none
  items: { productId: string; name: string; unitPricePaise: number; quantity: number; lineTotalPaise: number }[];
  createdAt: string; updatedAt: string; paidAt: string | null; deliveredAt: string | null;
}

interface CustomerView {
  id: string;
  profileName: string | null;
  phone: string | null;               // see rule below
  email: string | null;
  defaultAddress: Address | null;
  defaultLocation: GeoLocation | null;
  createdAt: string;
}

interface SubscriptionView {
  id: string;
  status: SubscriptionStatus;
  frequency: 'weekly' | 'biweekly' | 'monthly';   // every 7, 14 or 28 days
  nextOrderDate: string | null;      // YYYY-MM-DD: the day the next order is created and charged (for the next day);
                                     // null until AutoPay is approved, while a delivery is in progress, and once cancelled (backlog #26)
  perDeliveryTotalPaise: number;     // at sign-up; each charge uses current prices
  pincode: string;
  address: Address;
  customer: { id: string; profileName: string | null; phone: string | null };
  createdAt: string;
}

interface Product {
  id: string; sku: string;           // sku is stored upper-case
  name: string; pricePaise: number;
  active: boolean; sortOrder: number;
  hasImage: boolean;                 // backlog #42: a form picture is set (fetch it with GET /admin/products/:id/image)
  createdAt: string;
}

interface Pincode {
  id: string;
  pincode: string;                   // 6 digits
  deliveryWeekday: number | null;    // vendor's own planning day, 0 = Sunday ... 6 = Saturday; optional, not shown to customers
  note: string | null;
  areaName: string | null;           // e.g. 'Koramangala'; show as "560034 · Koramangala"
  active: boolean;
  createdAt: string;
}

interface Settings {
  supportPhone: string | null;       // 91XXXXXXXXXX
  welcomeImageUrl: string | null;    // https URL
  deliveryFeePaise: number;
  minOrderPaise: number;
  farmClosed: boolean;               // true = bot takes no new orders/subscriptions; subscription deliveries skipped
  farmClosedUntil: string | null;    // YYYY-MM-DD: closed through this day (IST), open again the next day; null = until switched off
  deliveryDaysMin: number;           // delivery window shown to customers: "within 3–4 days" (backlog #26)
  deliveryDaysMax: number;           // deliver-by date = order day + this
  subscriptionDiscountPercent: number; // 0-50, percent off product prices for subscriptions (backlog #41)
  hasOrderFormImage: boolean;        // an order form banner is set (read-only; see Settings → Order form image)
}

interface Partner {
  id: string; name: string;
  phone: string;                     // 91XXXXXXXXXX
  active: boolean;
  accessToken: string | null;        // 43-char URL-safe token; null until a link is generated
  accessTokenCreatedAt: string | null;
  openOrderCount: number;            // orders currently assigned or out_for_delivery
  createdAt: string;
}

interface PartnerOrderView {         // what a delivery partner sees: no prices, no payment info
  id: string; orderCode: string;
  status: OrderStatus;               // 'assigned' | 'out_for_delivery' on the list; may differ in action responses
  deliveryDate: string;              // deliver-by date
  address: Address;
  mapUrl: string | null;
  customerName: string;              // the name on the delivery address
  customerPhone: string | null;
  items: { name: string; quantity: number }[];
}

interface ChatMessage {
  id: string;
  direction: 'in' | 'out';
  type: string;        // WhatsApp type: 'text' | 'interactive' | 'image' | 'template' | 'button' | 'location' | ...
  text: string | null; // short summary for previews, e.g. body text, '[template order_delivered] NF-7K3QX9', '[location 12.9,77.6]'
  payload: unknown;    // the full message, for a WhatsApp-like view (see section 9)
  createdAt: string;
}

interface ApiErrorBody { error: { code: string; message: string; details?: { path: string; message: string }[] } }
```
`customer.phone` is the WhatsApp number. For customers who chat without a visible number, it is the
mobile number they typed in the order form, with `91` added, or `null` if there is none.
`CustomerView.phone` and the chat `customer.phone` follow the same rule, using the saved address's phone.

---

## 3. Auth

| Method & path | Body | Response |
|---|---|---|
| `POST /admin/auth/login` | `{ username (1-200 chars), password (1-1000 chars) }` | `200 { token, expiresAt, user }` · 401 `invalid_credentials` (wrong password, unknown or inactive user) |
| `POST /admin/auth/logout` | none | `204` no body (ends this session) |
| `GET /admin/me` | none | `200 { user }` |
| `POST /admin/auth/change-password` | `{ currentPassword (1-1000), newPassword (10-128 chars) }` | `200 { token, expiresAt, user }`. Signs out every session of this user, then returns a fresh one for the current device. 401 `invalid_credentials` if the current password is wrong |

```ts
type AuthUser = { username: string; tenantId: string; tenantName: string };
type LoginResponse = { token: string; expiresAt: string; user: AuthUser };   // token is 43 chars, URL-safe
```
Sessions last **30 days** from login (no sliding renewal). The token is shown only in this response: the server
stores a hash. Usernames are unique across all tenants (login doesn't name the tenant) and are case-insensitive.
Inactive vendors can't log in, and deactivating one ends their sessions. Send the token as
`Authorization: Bearer <token>`.

Vendor logins are created by the C2V operator, not via the API:
```
ENV=prod pnpm vendors create <tenantId> <username>     # prints a generated password once
ENV=prod pnpm vendors reset-password <username>        # new password, all sessions ended
ENV=prod pnpm vendors deactivate <username>            # can't log in, all sessions ended
ENV=prod pnpm vendors activate <username>
```

---

## 4. Orders

| Method & path | Notes | Response |
|---|---|---|
| `GET /admin/orders/active` | All `confirmed`, `assigned`, `out_for_delivery` orders, plus upcoming **subscription** orders still in `payment_pending` (created on the order day; AutoPay collects the next day), so the vendor can plan. Unpaid one-time orders are not here. **Not paged** (a small working set). Newest first (by order creation time) | `200 { items: OrderView[] }` |
| `GET /admin/orders` | Paged history, all statuses. Filters (all optional): `status` (comma list of `OrderStatus`, e.g. `confirmed,assigned`; unknown value is 400), `deliveryFrom`, `deliveryTo` (YYYY-MM-DD, inclusive), `pincode` (exactly 6 digits), `partnerId` (uuid), `q` (max 100 chars; partial match on order code, or on the customer's WhatsApp number or order-form phone when it has digits). Sorted newest first | `200 { items: OrderView[], page, pageSize, total }` |
| `GET /admin/orders/:id` | | `200 { order: OrderView }` · 404 |
| `GET /admin/refunds/needed` | Orders with a `paid` link payment whose status is `cancelled` (reason `cancelled_after_payment`) or `expired` (`paid_after_expiry`: paid after the link closed). Once refunded they drop off. Not paged, newest first | `200 { items: (OrderView & { refundReason: 'cancelled_after_payment' \| 'paid_after_expiry' })[] }` |

### Actions

All return the updated order. Only transitions valid for the current status succeed. Otherwise the API returns
409 `invalid_transition`.

| Method & path | Body | Allowed from | Response |
|---|---|---|---|
| `POST /admin/orders/:id/assign` | `{ partnerId (uuid) }` | `confirmed`, `assigned` (reassign); never a pickup order (409 `invalid_transition`) | `200 { order }` · 409 `partner_unavailable` (unknown or inactive partner) |
| `POST /admin/orders/:id/out-for-delivery` | none | `assigned`; for a **pickup order** `confirmed` (it means **Ready for pickup** and sends the `order_ready_for_pickup` template instead) | `200 { order, notified }`. Sends the customer the out-for-delivery WhatsApp message; `notified: false` = status changed, but the message failed: show a warning |
| `POST /admin/orders/:id/delivered` | none | `out_for_delivery` | `200 { order, notified }`. `notified: false` = delivered, but the customer's WhatsApp message failed: show a warning |
| `POST /admin/orders/:id/cancel` | none | `confirmed`, `assigned`, `out_for_delivery` | `200 { order }`. **No money moves.** If `order.paymentStatus === 'paid'`, offer "Refund now?" |
| `POST /admin/orders/:id/refund` | none | any one-time order whose payment is `paid` (or already `refunded`) | `200 { result: 'refunded' \| 'already_refunded', order }`. Full amount via Cashfree; also cancels the order if it is still open (`confirmed`, `assigned`, `out_for_delivery`); delivered, expired and cancelled orders keep their status. A new refund sends the customer the `order_refunded` WhatsApp template ("…will reach your original payment method within 5–7 working days"); `already_refunded` sends nothing. Safe to retry. 409 `refund_not_possible` (no payment, or payment not `paid`), 422 `not_supported` (subscription order), 502 `provider_error` if Cashfree fails (nothing changed) |
| `POST /admin/orders/bulk-assign` | `{ orderIds: string[] (1-100 uuids), partnerId (uuid) }` | as assign | `200 { results: BulkResult[] }` where `BulkResult = { orderId, ok: true, order: OrderView } \| { orderId, ok: false, error: { code, message } }`. Each order is handled separately; one failure doesn't stop the rest. Duplicate ids are processed once. The HTTP status is 200 even if every order failed: check `ok` |

---

## 5. Customers

| Method & path | Notes | Response |
|---|---|---|
| `GET /admin/customers` | Paged. `q` (max 100 chars) matches profile name or saved-address name (partial, case-insensitive), or WhatsApp number / saved-address phone when it contains digits. Sorted newest first | `200 { items: CustomerView[], page, pageSize, total }` |
| `GET /admin/customers/:id` | Includes the 20 most recent orders (newest first, all statuses) and up to 20 subscriptions (newest first, all statuses) | `200 { customer: CustomerView, orders: OrderView[], subscriptions: SubscriptionView[] }` · 404 |

`CustomerView` is defined in section 2.

---

## 6. Catalogue and settings

**Products.** There is no delete, because old orders refer to products: set `active: false` instead.
At most **8 active** products. A 9th returns 409 `too_many_active_products`.

| Method & path | Body | Response |
|---|---|---|
| `GET /admin/products` | | `200 { items: Product[] }` (sorted by sortOrder, then creation) |
| `POST /admin/products` | `{ sku, name, pricePaise, sortOrder?, active? }` | `201 { product }` · 409 `conflict` (SKU exists) · 409 `too_many_active_products` |
| `PATCH /admin/products/:id` | any of `{ sku, name, pricePaise, sortOrder, active }` | `200 { product }` · 404 · 409 `conflict` · 409 `too_many_active_products` |
| `GET /admin/products/:id/image` | | `200 { image: string \| null }`: a `data:image/jpeg;base64,…` URL for the preview, or `null` (also for another vendor's product) |
| `PUT /admin/products/:id/image` | the raw image file (not JSON), `Content-Type: image/jpeg`, `image/png` or `image/webp`, up to 10 MB | `200 { product }` (with `hasImage: true`) · 400 `validation_error` (other content type, empty body) · 404 · 422 `invalid_image` |
| `DELETE /admin/products/:id/image` | | `200 { product }` (with `hasImage: false`) · 404 |

Backlog #42: each product's picture shows next to it in the order and subscribe forms. The server crops it to a
centred square and shrinks it to at most 8 KB (WhatsApp drops big form messages), so a clear close-up of the
product works best. Products without a picture show just the name and price. The order form banner stays optional.

Limits: `sku` 1-40 characters from `A-Z a-z 0-9 _ -` (stored upper-case, unique per tenant), `name` 1-60 characters
(trimmed), `pricePaise` integer 1-10,000,000, `sortOrder` integer within +-1,000,000 (default on create: last, i.e.
highest + 1), `active` default `true`. A `sortOrder` already taken pushes that product and the ones after it
down by one (1,2,3 + new at 1 → 1,2,3,4); moving a product with PATCH shifts the ones it passes, so there are no
duplicates.

**Pincodes** (delivery areas). `deliveryWeekday`: optional planning day, 0 = Sunday ... 6 = Saturday, or `null`. Since backlog #26 the bot doesn't use it: customers are told the delivery window instead.

| Method & path | Body | Response |
|---|---|---|
| `GET /admin/pincodes` | | `200 { items: Pincode[] }` (sorted by pincode) |
| `POST /admin/pincodes` | `{ pincode, deliveryWeekday?, note?, areaName?, active? }` | `201 { pincode: Pincode }` · 409 `conflict` (already exists for this tenant) |
| `PATCH /admin/pincodes/:id` | any of `{ deliveryWeekday, note, areaName, active }` (the pincode itself can't change; add a new one) | `200 { pincode: Pincode }` · 404 |
| `GET /admin/areas/search?q=` | | `200 { items: AreaMatch[] }` (at most 20; empty `q` → none) · 400 if `q` is over 60 characters |

`pincode` is 6 digits, first digit 1-9 (spaces are stripped), `deliveryWeekday` an integer 0-6 or `null` (default `null`), `note` up to 120
characters or `null` (empty text becomes `null`), `active` default `true`. `areaName` up to 60 characters (trimmed;
empty text becomes `null`); **left out on create, it is filled from the bundled area list** (Bangalore, from India
Post's directory), or `null` when the pincode isn't in it.

**Area search** (backlog #24) looks up the bundled list by area name, other locality names or pincode digits, so the
vendor can add a pincode by typing "Kora" instead of knowing 560034. One area can span several pincodes (e.g.
Koramangala is 560034 and 560095): each comes back as its own item, and only the pincodes added are served. "Add all"
= one `POST /admin/pincodes` per item that is not `added` yet.

```ts
type AreaMatch = { pincode: string; areaName: string; otherNames: string[]; added: boolean }; // added: already in this tenant's pincodes
```

The bot builds the "📍 We deliver to:" lines in its messages from the active pincodes' area names, so naming and
switching pincodes on or off keeps those messages correct.

**Settings**

| Method & path | Body | Response |
|---|---|---|
| `GET /admin/settings` | | `200 { settings: Settings }` |
| `PATCH /admin/settings` | any of `{ supportPhone, welcomeImageUrl, deliveryFeePaise, minOrderPaise, farmClosed, farmClosedUntil, deliveryDaysMin, deliveryDaysMax, subscriptionDiscountPercent }` | `200 { settings: Settings }` |

`supportPhone`: an Indian mobile (10 digits, or with `91`/`+91`), saved as `91XXXXXXXXXX`, or `null` to clear.
`welcomeImageUrl`: an `https` URL up to 2000 characters, or `null` to clear. `deliveryFeePaise` and `minOrderPaise`:
integers 0-10,000,000. `farmClosed`: boolean, the **Farm closed** toggle. While `true`, customers tapping Order or
Subscribe (or submitting a form opened earlier) are told "Sorry, our farm is currently closed… Please try again
later."; subscription deliveries that come due are skipped (no order, no charge) and the customer gets a polite
WhatsApp message. Orders already confirmed are unaffected and still need delivering.
`subscriptionDiscountPercent` (backlog #41): whole number 0-50. Subscription prices = product price minus this percent,
rounded to the nearest rupee; the subscribe form shows the list price struck through; charges, My Orders and the
subscription detail `items[].unitPricePaise` use the discounted price; new subscriptions store the discounted
`perDeliveryTotalPaise`. Changing it also updates the number's /Subscribe description ("Regular deliveries, save 10%")
and the menu's Subscribe line; 0 = exactly as before. Existing subscriptions get the new price from their next charge.
`farmClosedUntil` (backlog #37): optional `YYYY-MM-DD`, today or later, only while the farm is closed (else 400
`validation_error` on `farmClosedUntil`). The farm is closed through that day and opens by itself the next day; the
closed reply then says "We'll be back on *<next day>*." Once the date has passed, GET returns `farmClosed: false,
farmClosedUntil: null`. `null` clears the date (closed until switched off); `farmClosed: false` also clears it.
`deliveryDaysMin` / `deliveryDaysMax` (backlog #26): whole days 1-14; min must not be more than max (also when only one
is sent: it is checked against the stored other value), else 400 `validation_error`. Customers are told "within
min–max days" (e.g. "within 3–4 days"); every order's deliver-by date (`deliveryDate`) is its order day + max.

**Order form image** (banner at the top of the Order and Subscribe forms; separate from the welcome image)

| Method & path | Body | Response |
|---|---|---|
| `GET /admin/settings/order-form-image` | | `200 { image: string \| null }`: a `data:image/jpeg;base64,…` URL to show as the preview, or `null` |
| `PUT /admin/settings/order-form-image` | the raw image file (not JSON), `Content-Type: image/jpeg`, `image/png` or `image/webp`, up to 10 MB | `200 { settings: Settings }` · 400 `validation_error` (other content type, empty body) · 422 `invalid_image` (not a readable image, over 10 MB, or can't be made small enough) |
| `DELETE /admin/settings/order-form-image` | | `200 { settings: Settings }` (no banner; the form looks as before) |

The server turns the upload into a JPEG of at most 75 KB (up to 1000 px wide, upright, transparency on white), because
WhatsApp silently drops forms with larger images. Upload with e.g. `fetch(url, { method: 'PUT', headers: { Authorization,
'Content-Type': file.type }, body: file })`. The form shows it 160 px high, cropped to fill the width, so a wide picture
(about 3:1) looks best. `Settings.hasOrderFormImage` says whether one is set.

Changes to products, pincodes and settings (including the order form image) apply to the next order form a customer opens.

---

## 7. Delivery partners

| Method & path | Body | Response |
|---|---|---|
| `GET /admin/partners` | | `200 { items: Partner[] }` (oldest first) |
| `POST /admin/partners` | `{ name (1-60 chars), phone }` | `201 { partner: Partner }` (a link token is generated) |
| `PATCH /admin/partners/:id` | any of `{ name, phone, active }` | `200 { partner: Partner }` · 404 |
| `POST /admin/partners/:id/reset-link` | none | `200 { partner: Partner }` (new token; the old link stops working immediately) · 404 |

`phone` is an Indian mobile: 10 digits starting 6-9, optionally with `91` or `+91` (spaces and dashes are ignored),
and is saved as `91XXXXXXXXXX`. Phones are not unique.

The dashboard builds the link as `<dashboard-origin>/p/<accessToken>`. Partners created before this API have no
token (`accessToken: null`) until "reset link" is used. Deactivating a partner disables their link (it then
returns 404). Their open orders stay assigned (`openOrderCount` shows how many), so the vendor should reassign
them. Re-activating restores the same link. `PATCH` never changes the token; only reset-link does.

---

## 8. Partner link (no login)

The token in the URL is the only credential. A token of the wrong shape (not 43 URL-safe characters), an unknown
token, an inactive partner and any unknown path under `/partner` all return 404 `not_found`.

| Method & path | Response |
|---|---|
| `GET /partner/:token/orders` | `200 { partner: { name }, items: PartnerOrderView[] }`: this partner's `assigned` and `out_for_delivery` orders, sorted by delivery date, then oldest first |
| `POST /partner/:token/orders/:orderId/out-for-delivery` | `200 { order: PartnerOrderView, notified: boolean }` (only from `assigned`; the customer gets the out-for-delivery message; `notified: false` = it failed) |
| `POST /partner/:token/orders/:orderId/delivered` | `200 { order: PartnerOrderView, notified: boolean }` (only from `out_for_delivery`; `notified: false` = delivered but the customer message failed) |

`PartnerOrderView` is defined in section 2. It has **no prices or payment info**. An order that is not this
partner's, or is no longer `assigned`/`out_for_delivery` (delivered, cancelled, reassigned), returns 404. An order
that is still open but in the wrong status for the action (e.g. `delivered` while only `assigned`, or
`out-for-delivery` twice) returns 409 `invalid_transition`. Partners can't cancel, refund, reassign or assign.
The server sends `Referrer-Policy: no-referrer` and `Cache-Control: no-store` on these responses (errors
included), and never logs the token.

---

## 9. Chats

Messages are kept for 3 days, so these lists are small and not paged.

| Method & path | Response |
|---|---|
| `GET /admin/chats` | `200 { items: ChatListItem[] }`, sorted by the latest message first |
| `GET /admin/chats/:customerId/messages` | `200 { customer, canReply, items: ChatMessage[] }`, oldest first · 404 |
| `POST /admin/chats/:customerId/reply` | body `{ text }` (trimmed, 1-4096 chars, no other fields) → `201 { message: ChatMessage }` · 404 · 409 `outside_reply_window` when the customer's last inbound message is 24 h old or more, or there is none (WhatsApp rule) · 502 `provider_error` if the send fails |

```ts
type ChatCustomer = { id: string; profileName: string | null; phone: string | null };
type ChatListItem = {
  customer: ChatCustomer;
  lastMessage: { direction: 'in' | 'out'; text: string | null; createdAt: string };
  lastInboundAt: string | null;
  canReply: boolean;
};
```

`canReply` = the customer messaged within the last 24 hours.

`ChatMessage` is defined in section 2.

`payload` is stored as-is, so its shape follows WhatsApp Cloud API:

- `direction: 'out'`: the message object we sent to `POST /{phone-number-id}/messages`, without `to`. For example
  `{ type: 'text', text: { body } }`, `{ type: 'interactive', interactive: { type: 'button' | 'list' | 'flow', header?, body: { text }, footer?, action } }`,
  `{ type: 'image', image: { link, caption? } }`, `{ type: 'template', template: { name, language, components } }`.
- `direction: 'in'`: the raw message object from the webhook (`entry[].changes[].value.messages[]`). For example
  `{ type: 'text', text: { body } }`, `{ type: 'interactive', interactive: { type: 'button_reply', button_reply: { id, title } } }`,
  `{ type: 'interactive', interactive: { type: 'nfm_reply', nfm_reply: { response_json } } }` (order form), `{ type: 'location', location: { latitude, longitude } }`.
- A failed send (WhatsApp rejected it) is still logged as `out`; it can be `{}` for old rows. Always fall back to `text` when the
  payload has a shape the dashboard doesn't draw. The conversation list (`GET /admin/chats`) does not include payloads.

---

## 10. Subscriptions

Customers subscribe on WhatsApp and approve UPI AutoPay. On each cycle's order day (`nextOrderDate`; the first one
at approval) the bot creates a `payment_pending` subscription order (deliver by order day + `deliveryDaysMax`) and
raises the charge, collected the next day: collected → order `confirmed`; failed → `payment_failed`; skipped by the
customer → `cancelled`. Marking the order out for delivery (or delivered) sets the next order date (backlog #26). Only the vendor cancels a
subscription (customers ask via Help).

| Method & path | Notes | Response |
|---|---|---|
| `GET /admin/subscriptions` | Paged. `status` (optional, comma list of `SubscriptionStatus`; unknown value is 400). Newest first | `200 { items: SubscriptionView[], page, pageSize, total }` |
| `GET /admin/subscriptions/:id` | Items at **current** prices (`active: false` = product deactivated, left out of charges). Charges newest first, one per delivery, with the order they belong to | `200 { subscription: SubscriptionDetail }` · 404 |
| `POST /admin/subscriptions/:id/cancel` | none. Cancels AutoPay at Cashfree first, then the subscription; any charge not yet collected is cancelled with its upcoming order. Confirmed orders are untouched. The customer gets a WhatsApp message. Also works while AutoPay is not yet approved. Safe to retry | `200 { result: 'cancelled' \| 'already_cancelled', subscription: SubscriptionDetail }` · 404 · 502 `provider_error` if Cashfree fails (nothing changed) |

```ts
interface SubscriptionDetail extends SubscriptionView {
  items: { productId: string; name: string; quantity: number; unitPricePaise: number; active: boolean }[]; // unitPricePaise after the subscription discount (#41)
  charges: {
    id: string;
    orderDate: string | null;         // YYYY-MM-DD, the day this cycle's order was created (charged the next day)
    amountPaise: number;
    status: PaymentStatus;            // created = waiting to be collected
    orderId: string | null;
    orderCode: string | null;
    createdAt: string;
  }[];
}
```
Refunding a subscription order is not available yet: `POST /admin/orders/:id/refund` returns 422 `not_supported`.

---

## 10a. Pickup points (backlog #38)

Places a customer can collect a one-time order from (e.g. an event stall). With at least one point, the order form
shows a "Pick up from store (no delivery fee)" tick box; with none, it is hidden.

```ts
type PickupPoint = {
  id: string;
  name: string;          // 1-30, the form dropdown's title
  description: string;   // 1-100, shown under the name, e.g. "Stall 12, Jayanagar grounds, Sat–Sun"
  mapsUrl: string | null; // https Google Maps link; the form shows "Open in Maps" for it
  hasPin: boolean;       // the bot read coordinates from the link and sends a location pin after payment
  createdAt: string;
};
```

| Method + path | Body | Response |
|---|---|---|
| `GET /admin/pickup-points` | — | `200 { items: PickupPoint[] }` (oldest first) |
| `POST /admin/pickup-points` | `{ name, description, mapsUrl? }` | `201 { pickupPoint }`; `422 too_many_pickup_points` past 10 |
| `PATCH /admin/pickup-points/:id` | any of `{ name, description, mapsUrl }` (`mapsUrl: null` removes it) | `200 { pickupPoint }` |
| `DELETE /admin/pickup-points/:id` | — | `204`; past orders keep their own copy of the point |

Short links (`maps.app.goo.gl/…`) are followed to read the coordinates. A link the bot can't read is still saved
(`hasPin: false`): it still works as the "Open in Maps" link, only the pin is skipped. Show `hasPin: false` as a
gentle hint ("No map pin: open the place in Google Maps, tap Share, and paste that link").

## 11. Examples

All values are made up. Responses are shortened only where noted.

**Auth: login**
```
POST /admin/auth/login
{ "username": "acme", "password": "<the password the operator gave you>" }

200
{ "token": "<43-char token>", "expiresAt": "2026-12-15T09:30:00.000Z",
  "user": { "username": "acme", "tenantId": "nutrifarm", "tenantName": "NutriFarm Eggs" } }
```

**An OrderView** (`GET /admin/orders/:id` returns `{ "order": ... }`)
```json
{
  "id": "5f0c2d3e-8a41-4b6e-9c52-1d7e3a9b4f10",
  "orderCode": "NF-7K3QX9",
  "status": "assigned",
  "source": "one_time",
  "subscriptionId": null,
  "deliveryDate": "2026-11-18",
  "pincode": "560034",
  "address": { "name": "Asha Rao", "line1": "12, 4th Cross, Koramangala", "landmark": "Near the park", "pincode": "560034", "phone": "9800000001" },
  "location": { "lat": 12.9352, "lng": 77.6245 },
  "mapUrl": "https://maps.google.com/?q=12.9352,77.6245",
  "subtotalPaise": 25800, "deliveryFeePaise": 0, "totalPaise": 25800,
  "customer": { "id": "c1a7e0b2-3f55-4d0a-8e6b-7a2f9d1c5e44", "profileName": "Asha", "phone": "919800000001" },
  "partner": { "id": "9b3d6f21-5c0e-4a7b-b1d8-2e4f6a8c0d13", "name": "Ravi", "phone": "919800000002" },
  "paymentStatus": "paid",
  "items": [
    { "productId": "0e8b4c7a-1d2f-4e63-a9b5-3c7d1f5e8a20", "name": "White Eggs 12 pack", "unitPricePaise": 16800, "quantity": 1, "lineTotalPaise": 16800 },
    { "productId": "7a2c9e41-6b3d-4f08-8d15-9e0b2c4a6f37", "name": "White Eggs 6 pack", "unitPricePaise": 9000, "quantity": 1, "lineTotalPaise": 9000 }
  ],
  "createdAt": "2026-11-14T06:12:44.000Z", "updatedAt": "2026-11-15T04:02:10.000Z",
  "paidAt": "2026-11-14T06:15:03.000Z", "deliveredAt": null
}
```

**Customer detail** (`GET /admin/customers/:id`, `orders` shortened to `[ ...OrderView ]`)
```json
{
  "customer": {
    "id": "c1a7e0b2-3f55-4d0a-8e6b-7a2f9d1c5e44",
    "profileName": "Asha", "phone": "919800000001", "email": null,
    "defaultAddress": { "name": "Asha Rao", "line1": "12, 4th Cross, Koramangala", "pincode": "560034" },
    "defaultLocation": { "lat": 12.9352, "lng": 77.6245 },
    "createdAt": "2026-10-02T11:20:00.000Z"
  },
  "orders": [ ],
  "subscriptions": [ ]
}
```

**Product: create**
```
POST /admin/products
{ "sku": "egg-brown-12", "name": "Brown Eggs 12 pack", "pricePaise": 18000 }

201
{ "product": { "id": "3d9f1b52-7c4e-4a86-b0d2-5e8a7c1f9b64", "sku": "EGG-BROWN-12", "name": "Brown Eggs 12 pack",
               "pricePaise": 18000, "active": true, "sortOrder": 4, "createdAt": "2026-11-16T05:00:00.000Z" } }
```

**Partner: create, then use the link**
```
POST /admin/partners
{ "name": "Suresh", "phone": "9800000003" }

201
{ "partner": { "id": "e4b8a0c6-2d1f-4973-85ab-6c0d9f3e7a52", "name": "Suresh", "phone": "919800000003", "active": true,
               "accessToken": "<43-char token>", "accessTokenCreatedAt": "2026-11-16T05:05:00.000Z",
               "openOrderCount": 0, "createdAt": "2026-11-16T05:05:00.000Z" } }
```
Link shown to the vendor: `https://dashboard.example.com/p/<43-char token>`.

**Partner link orders** (`GET /partner/<43-char token>/orders`)
```json
{
  "partner": { "name": "Suresh" },
  "items": [
    {
      "id": "5f0c2d3e-8a41-4b6e-9c52-1d7e3a9b4f10", "orderCode": "NF-7K3QX9", "status": "assigned",
      "deliveryDate": "2026-11-18",
      "address": { "name": "Asha Rao", "line1": "12, 4th Cross, Koramangala", "landmark": "Near the park", "pincode": "560034" },
      "mapUrl": "https://maps.google.com/?q=12.9352,77.6245",
      "customerName": "Asha Rao", "customerPhone": "919800000001",
      "items": [ { "name": "White Eggs 12 pack", "quantity": 1 }, { "name": "White Eggs 6 pack", "quantity": 1 } ]
    }
  ]
}
```

**Chat message with an interactive payload** (an item of `GET /admin/chats/:customerId/messages`)
```json
{
  "id": "b7c1d3e5-9f20-4a68-8b4c-0d2e6a8f1c93",
  "direction": "out", "type": "interactive",
  "text": "Welcome to NutriFarm! What would you like to do?",
  "payload": {
    "type": "interactive",
    "interactive": {
      "type": "button",
      "body": { "text": "Welcome to NutriFarm! What would you like to do?" },
      "action": { "buttons": [
        { "type": "reply", "reply": { "id": "order", "title": "Order Eggs" } },
        { "type": "reply", "reply": { "id": "my_orders", "title": "My Orders" } }
      ] }
    }
  },
  "createdAt": "2026-11-16T05:10:12.000Z"
}
```

**Error response** (assigning to an inactive partner; bad input uses `validation_error` with `details`)
```
POST /admin/orders/5f0c2d3e-8a41-4b6e-9c52-1d7e3a9b4f10/assign   { "partnerId": "<an inactive partner's id>" }

409
{ "error": { "code": "partner_unavailable", "message": "Delivery partner Suresh is not active" } }

POST /admin/products   { "sku": "x", "name": "", "pricePaise": 0 }

400
{ "error": { "code": "validation_error", "message": "Invalid request",
             "details": [ { "path": "name", "message": "Too small: expected string to have >=1 characters" },
                          { "path": "pricePaise", "message": "Too small: expected number to be >=1" } ] } }
```

---

## 12. Not in this version

Rate limiting (login, `/admin/*`, `/partner/*`), audit trail (who changed what), staff logins (the table supports several per tenant, but the
CLI and dashboard assume one), unassigning open orders when a partner is deactivated, customer messages on cancel, the out-for-delivery customer message,
subscription refunds, pausing or editing a subscription, live push (polling is fine).
