# Dashboard to-do (hand this to the dashboard agent)

Things the bot / admin API now supports that the dashboard (`C2V_AdminDashboard`) still has to show or call.
The full API contract is `docs/admin-api.md`; the overall dashboard brief is `docs/phase2-dashboard-brief.md`.
Add a line here whenever the API gains something the dashboard needs. Move items to **Done** once the dashboard
ships them.

## Open

1. **Order filters (backlog #27).** Filter the orders table by status, delivery date range, pincode, partner and
   search text. API: `GET /admin/orders` with `status`, `deliveryFrom` / `deliveryTo`, `pincode`, `partnerId`, `q`
   (admin-api.md, Orders). The orders page already passes some of these params; check what is missing in the UI.
2. **Farm closed toggle (backlog #28).** A switch in Settings. API: `PATCH /admin/settings` `{ farmClosed: true | false }`;
   `GET /admin/settings` returns it. Explain next to the switch: customers can't order or subscribe while it is on,
   and due subscription deliveries are skipped.
3. **Order form image (backlog #29).** A separate image setting next to the welcome image: upload (file picker),
   preview, remove. It shows as a banner at the top of the WhatsApp Order and Subscribe forms.
   - `GET /admin/settings/order-form-image` → `{ image: "data:image/jpeg;base64,…" | null }` (use as the preview `<img src>`).
   - `PUT /admin/settings/order-form-image`: body is the raw file (not JSON), `Content-Type` `image/jpeg`, `image/png`
     or `image/webp`, max 10 MB → `{ settings }`. Errors: 400 `validation_error`, 422 `invalid_image` (show its message).
   - `DELETE /admin/settings/order-form-image` → `{ settings }`.
   - `settings.hasOrderFormImage` says whether one is set. Hint for the vendor: a wide picture (about 3:1) looks best;
     it is shown 160 px high and cropped to fill the width.
4. **Area names on pincodes (backlog #24).** Show pincodes as "560034 · Koramangala" (`areaName`) in the pincode list
   and on orders (`OrderView.areaName`).
   - **Add pincode by area:** a search box calling `GET /admin/areas/search?q=` as the vendor types. Each result shows
     "Koramangala (560034)" and whether it is already added (`added`). Picking one calls `POST /admin/pincodes`
     `{ pincode }`; the area name fills in automatically. Typing a 6-digit pincode directly still works.
   - **Add all:** when the results contain several pincodes for the same area, a button that adds each one not yet added.
   - **Edit name:** the area name is editable on each pincode (`PATCH /admin/pincodes/:id { areaName }`; empty clears it).
   - Tell the vendor in one line: only the pincodes added are served, even within one area.
5. **Delivery window setting (backlog #26).** Two number inputs in Settings, "Delivery within [3] – [4] days".
   API: `PATCH /admin/settings { deliveryDaysMin, deliveryDaysMax }` (1-14 each, min ≤ max; 400 `validation_error`
   otherwise, show the message); `GET /admin/settings` returns both. Hint for the vendor: customers are told "within
   3–4 days", and each order's deliver-by date is the order day + the larger number.
6. **Deliver-by date and optional pincode day (backlog #26).**
   - Orders: show `deliveryDate` as **"Deliver by"** (column header, order detail, partner screens) and sort/filter by
     it (`deliveryFrom` / `deliveryTo` still filter on it). It is the latest day the order should reach the customer.
   - Pincodes: the weekday is now **optional** (`deliveryWeekday` may be `null`; leave it out on create, send `null`
     to clear). Label it "Planning day (optional, not shown to customers)" or hide it.
7. **Subscription dates (backlog #26).** `SubscriptionView.deliveryWeekday` and `nextDeliveryDate` are gone.
   - Show `nextOrderDate` as "Next order" (the day the next order is created; payment is collected the next day).
     When it is `null` on an active subscription, show "Delivery in progress" (the current order is still open).
   - In the charges list, `forDeliveryDate` is renamed `orderDate` (label "Order date"); show the linked order's
     "Deliver by" date if you show one.
   - Help text: the next order is timed from when the vendor marks the current one **Out for delivery**, so marking
     orders out for delivery (or delivered) keeps subscriptions on schedule.
8. **Subscriptions pages (check).** The API has subscription list/detail/cancel (admin-api.md, Subscriptions). Check
   the dashboard has them; if not, build list (filter by status), detail (packs at today's prices, charges with their
   orders) and Cancel.

Not wanted (user, 2026-12-04): a "customer not notified" warning after out-for-delivery / delivered. Keep the vendor UI
simple; the API's `notified` field can be ignored.

## Coming later (API not built yet)

- **Human takeover** (after release): a "Pause bot" toggle in the Chats screen. Planned API:
  `PATCH /admin/chats/:customerId/bot { paused }`, and `botPaused` on the chat list and chat screen.

## Done

(nothing yet)
