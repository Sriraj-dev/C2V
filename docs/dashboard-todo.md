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

Not wanted (user, 2026-12-04/05): no new "customer not notified" warnings, and no area names on the partner or
subscription pages (they already show the customer's typed address). The existing not-notified toast on Delivered
stays as it is.

2. **Dry-test batch (2026-12-05), being built:** Active tab sort by Deliver by / Status + Type column, and
   subscription orders in `payment_pending` now come in `GET /admin/orders/active` (show as "Payment pending");
   History default filter Delivered + Cancelled with a "Delivered on" column; Orders as the default page; status
   filters (All / Active / Inactive, browser-side, default All) on Partners, Products, Pincodes; button-style
   Map / Customer / Chat on the order page; Subscriptions under Orders in the sidebar; Analytics "coming soon" page.
   Products: the API now keeps sort orders unique (no UI change needed).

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
