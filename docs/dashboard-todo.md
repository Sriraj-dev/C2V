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
4. **"Customer not notified" warning (backlog #17).** `POST /admin/orders/:id/out-for-delivery` and `/delivered` now
   return `{ order, notified }`. When `notified` is `false`, show a small warning that the WhatsApp message to the
   customer failed (the status change itself succeeded).
5. **Subscriptions pages (check).** The API has subscription list/detail/cancel (admin-api.md, Subscriptions). Check
   the dashboard has them; if not, build list (filter by status), detail (packs at today's prices, charges with their
   orders) and Cancel.

## Coming later (API not built yet)

- **Human takeover** (after release): a "Pause bot" toggle in the Chats screen. Planned API:
  `PATCH /admin/chats/:customerId/bot { paused }`, and `botPaused` on the chat list and chat screen.
- **Area names next to pincodes** (backlog #24) and **several delivery weekdays per pincode** (backlog #26): both change
  the pincode editor and order views; details when those are built.

## Done

(nothing yet)
