# Dashboard to-do (hand this to the dashboard agent)

Things the bot / admin API now supports that the dashboard (`C2V_AdminDashboard`) still has to show or call.
The full API contract is `docs/admin-api.md`; the overall dashboard brief is `docs/phase2-dashboard-brief.md`.
Add a line here whenever the API gains something the dashboard needs. Move items to **Done** once the dashboard
ships them.

## Open

1. **Order filters (backlog #27).** Filter the orders table by status, delivery date range, pincode, partner and
   search text. API: `GET /admin/orders` with `status`, `deliveryFrom` / `deliveryTo`, `pincode`, `partnerId`, `q`
   (admin-api.md, Orders). The orders page already passes some of these params; check what is missing in the UI.
(Items 2-8 of 2026-12-05 are built on the dashboard's `feat/vendor-dashboard` branch; see Done.)
   Item 1 also includes renaming the filter labels "Delivery date / from / to" to "Deliver by" (backlog #26).

3. **Done 2026-12-05 (2cd466d).** **Deliver-by urgency on the orders page (backlog #39, dashboard only).** Next to each order's Deliver by date:
   red "Overdue" when the date is before today (IST) and the order isn't delivered/cancelled; amber "Today" /
   "Tomorrow"; nothing for later dates. Same look as the partner page's overdue mark.
4. **Done 2026-12-05 (431f1d7).** **Apartment column on the orders page (backlog #40).** New column next to Pincode showing `address.apartment`
   (new optional form field; older orders show "—"). Truncate long values with the full text on hover.
5. **Done 2026-12-05 (13f6427).** **Subscription discount setting (backlog #41).** Settings: "Subscription discount" number input 0-50 with a "%"
   suffix, `PATCH /admin/settings { subscriptionDiscountPercent }`. Help text: "Subscribers pay this much less per
   pack. Shown in the subscribe form and the WhatsApp menu. 0 = no discount." Subscription detail items already
   come back at the discounted price.
7. **Done 2026-12-06 (c0036b2).** **Product pictures (backlog #42).** Contract: admin-api §6 (`Product.hasImage`, `/admin/products/:id/image`).
   - Products page: per product, a small square thumbnail (from `GET /admin/products/:id/image` when `hasImage`)
     with **Upload picture** / **Change** / **Remove**, like the order form banner upload (raw file body, 10 MB max,
     422 `invalid_image` shows its message).
   - Hint text: "Shown next to the product in the order and subscribe forms. Cropped to a square; a close-up of the
     product works best."
   - Banner card in Settings: add "Optional. With product pictures you may not need a banner."

6. **Done 2026-12-05 (e1dd0ac, cfea953).** **Pick up from store (backlog #38).** Contract: admin-api §10a and the OrderView `pickup` / nullable `pincode`.
   - Settings (or its own small page): **Pickup points** list with add / edit / delete (name max 30, description
     max 100, optional Google Maps link). Show `hasPin: false` as the hint in §10a. Max 10 (422
     `too_many_pickup_points`). Explain: "Customers see a 'Pick up from store' tick box in the order form when you
     have at least one point. Pickup orders have no delivery fee."
   - Orders table / phone cards / order page / customer page: for `pickup` orders show **"🏬 Pickup · <name>"** in
     place of pincode/area/apartment/address, with the description and an "Open in Maps" link on the order page.
   - Actions on a pickup order: no Assign; from `confirmed` a **"Ready for pickup"** button (POST out-for-delivery);
     the `out_for_delivery` status reads **"Ready for pickup"** for these orders; Delivered reads "Collected" is
     optional (keep "Delivered" if simpler). Deliver by reads "Ready by".
   - Deliveries page and print sheet: leave pickup orders out (they never have a partner).
   - Pincode filter: pickup orders have `pincode: null`.

2. **Done 2026-12-05 (99820c1).** **Farm closed until a date (backlog #37).** In the Farm status card, when the switch is on, an optional "Closed
   until" date picker (today or later; inclusive: the farm opens the next day). `PATCH /admin/settings
   { farmClosedUntil: 'YYYY-MM-DD' | null }` (also together with `farmClosed: true`). Show "Opens again on <next
   day>" under the switch. Turning the switch off clears the date. After the date, GET returns farmClosed false.

Not wanted (user, 2026-12-04/05): no new "customer not notified" warnings, and no area names on the partner or
subscription pages (they already show the customer's typed address). The existing not-notified toast on Delivered
stays as it is.

## Coming later (API not built yet)

- **Human takeover** (after release): a "Pause bot" toggle in the Chats screen. Planned API:
  `PATCH /admin/chats/:customerId/bot { paused }`, and `botPaused` on the chat list and chat screen.

## Done

Built 2026-12-05 on `C2V_AdminDashboard` branch `feat/vendor-dashboard` (local commits, not pushed yet; check against
the bot on `feat/pre-release` before release):
- Farm closed switch (#28) · d2a0dc0
- Order form picture upload / preview / remove (#29) · c64846f
- Area names on pincodes, add by area, Add all, editable name (#24) · b930d04
- Delivery window setting (#26) · 071e3c3
- "Deliver by" labels everywhere except the order filters; optional pincode planning day (#26) · e2bc8a7
- Subscriptions list / detail / cancel with `nextOrderDate` and `orderDate` (#26) · db39791
- Dry-test batch (2026-12-05): Active sort by Deliver by / Status + Type column, subscription "Payment pending"
  orders in Active (kept off the Deliveries board until paid) · 1931c58, be8502e; History default Delivered +
  Cancelled with "Delivered on" · 1931c58; Orders is the home page, Deliveries moved to `/deliveries` · edc6a7d;
  status filters on Partners / Products / Pincodes · a5cf57f; button-style Map / Customer / Chat · 6c2bc62;
  sidebar (Subscriptions under Orders) and Analytics "coming soon" · a79bf57
