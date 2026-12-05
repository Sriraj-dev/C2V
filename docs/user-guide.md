# C2V WhatsApp Ordering — User Guide

This guide explains what C2V does and how each kind of user works with it. It describes behaviour,
not internals. (Setup and deployment are in `docs/runbook.md`.)

C2V is one service that runs WhatsApp ordering for several businesses ("clients"). Each client has
its own WhatsApp number, products, delivery areas, Cashfree account and orders. The first client is
**NutriFarm Eggs**.

---

## 1. Who uses it

| Role | Uses | Responsible for |
|---|---|---|
| **Customer** | WhatsApp, chatting with the client's business number | Placing orders, paying, subscribing and skipping deliveries, sharing a delivery location |
| **Vendor** (the client, e.g. NutriFarm) | The web dashboard (login from the C2V operator); order commands as a fallback | Products, prices, delivery areas, assigning deliveries, marking delivered, cancellations and refunds |
| **Delivery partner** | A private link (no login) | Delivering the orders assigned to them, marking them out for delivery and delivered |
| **C2V operator** (you) | Server, Meta, Cashfree, database | Onboarding clients, running the service, keeping it healthy |

---

## 2. Customer experience (WhatsApp)

1. **Say anything** (e.g. "Hi") → the bot replies with a welcome and a menu:
   - **Order Eggs**: pick packs and get them delivered
   - **My Orders**: recent orders and their status
   - **Subscribe**: regular deliveries paid by UPI AutoPay (section 2a). Until the client's Subscribe form
     is published, it replies "coming soon".
   - **Help**: a button to call the business

   The same four are also in WhatsApp's **slash menu**: typing `/` shows `/Order`, `/Subscribe`, `/MyOrders` and
   `/Help` (any capitals work when typed). A customer opening the chat for the first time also sees three tap-to-send **icebreakers**: *Order fresh
   eggs*, *Start a subscription*, *Talk to the farm*. Each runs the matching menu option.
2. **Order Eggs** opens an order form inside WhatsApp:
   - Screen 1: choose quantities for each pack (prices shown).
   - Screen 2: name, address, landmark, pincode. Customers who chat without a visible phone number also
     enter a 10-digit mobile number. The address is remembered for next time.
3. After submitting, the customer gets an **order summary** (items, total, "Delivery: within 3–4 days") with a
   **Pay ₹X** button. The payment link works for **30 minutes** (UPI, cards, netbanking via Cashfree).
   - Problems are explained right away: no items picked, invalid pincode, area not served yet, below the
     minimum order (NutriFarm: ₹90).
4. **After paying**: "Payment received, Thank you! Your order *NF-XXXXXX* is confirmed. Your eggs will reach you within 3–4 days."
   If the customer has never shared a location, or the saved one was shared for a different pincode than this
   order's address, the bot asks for one (optional) to help the delivery partner. A pin is saved with its pincode,
   so it is only reused for orders to that pincode, and it never moves an open order going to another address.
5. **If the link expires unpaid**: the customer is told the link expired and to order again from the menu.
6. **My Orders** shows the last 3 orders with status (*Payment pending, Confirmed, Assigned, Out for
   delivery, Delivered, Cancelled*) with *Expected by <date>*, and any active subscriptions (amount, how often,
   next delivery "around <date>", or *in progress* while the current one is open). A
   pending one-time order includes a note: if already paid, it can take a few minutes; otherwise tap Help.
   An upcoming subscription order shows *Upcoming · payment tomorrow* (or *today* on the collection day).
7. **When delivered**, the customer receives a WhatsApp message: "Your order NF-XXXXXX has been delivered…".

**Delivery window rule (backlog #26):** customers are told "within 3–4 days" (the vendor's setting, section 3.5);
no exact day is promised. Each order gets a *deliver-by* date = order day + the larger number (e.g. ordered Mon,
deliver by Fri). The vendor plans routes from that. Indian time.

## 2a. Subscriptions (UPI AutoPay)

1. **Subscribe** opens a form inside WhatsApp with three screens: pick packs, choose how often (*every
   week*, *every 2 weeks* or *every 4 weeks*), then name, address, pincode and email (Cashfree sends the
   AutoPay receipts there). The same minimum order and delivery areas apply as for one-time orders.
2. The customer gets a summary (packs, price per delivery, how often, "each delivery reaches you within 3–4 days of
   its payment") with a
   **Set up AutoPay** button. It opens a secure page where they approve a UPI AutoPay mandate in their UPI
   app. A ₹1 check is taken and refunded. The mandate allows up to twice the per-delivery price, so a
   modest price rise still goes through; nothing is taken until a delivery is due.
3. Once approved: "Your subscription is active! Deliveries every 2 weeks. First payment: tomorrow, via UPI
   AutoPay. Your eggs will reach you within 3–4 days." The **first order is created right away**
   (payment pending) and charged the next day (UPI needs a day's notice; approved after 9 pm → the order is created
   the next morning). No "upcoming payment" message for this first one. If approval fails or the link expires,
   the customer is told and can subscribe again.
4. **Each later cycle:** on the cycle's order day the bot creates the order (payment pending) and messages "Your
   next egg delivery is coming up! ₹X will be collected tomorrow… within 3–4 days after that", with a **Skip this
   delivery** button. Prices are the current ones on that day; a product the vendor has hidden is left out (if all
   are hidden, that delivery is skipped).
   **When the next cycle comes:** timed from the day the vendor marks the current order **Out for delivery** (or
   Delivered), so the next delivery lands about one cycle (1, 2 or 4 weeks) later. If a cycle has no delivery
   (skipped, payment failed, cancelled, farm closed), the next one is one cycle after it. If a paid order is never
   marked, the bot counts it as delivered 3 days after its deliver-by date.
5. **Skip this delivery:** if the money hasn't been taken yet, the charge is cancelled: "Done, this delivery is
   skipped. You won't be charged for it. Your next delivery: around <date>." If it was already taken, the delivery
   goes ahead and the customer is told to call the business (a 📞 Call us button, or Help if no support phone is set) to cancel it.
   If the bank is still processing, the customer is told the same. Not tapping means the delivery goes ahead.
6. **The next day** AutoPay collects the money and the order is confirmed: "Thank you! ₹X was collected… Your order
   <code> is confirmed. It will reach you within 3–4 days." It then appears with the vendor's active orders. If
   collection fails, that delivery is skipped, the customer gets "We couldn't collect the payment… this delivery is
   skipped. Your subscription stays active. Next delivery: around <date>", and the order shows *payment failed*.
7. **Stopping:** the customer can pause or cancel the mandate from their UPI app (paused = deliveries are
   skipped until resumed; cancelled = the subscription ends and the customer is told). Otherwise they ask
   the business, and the vendor cancels it (section 3.4).

---

## 3. Vendor operations

### 3.1 Order lifecycle

```
payment_pending ──paid──▶ confirmed ──▶ assigned ──▶ out_for_delivery ──▶ delivered
       │                      │             │                │
   link expires            cancel        cancel           cancel
       ▼                      ▼             ▼                ▼
    expired               cancelled     cancelled        cancelled
```

- Only **confirmed and later** orders are real orders to fulfil. Payment-pending and expired orders are
  customers who didn't pay.
- An order can only move one step at a time. For example, you can't mark an unpaid order delivered.
- **Assign** needs an active delivery partner. You can reassign while the order is *assigned*.
- **Out for delivery** sends the customer the out-for-delivery message (order code, delivery date).
- **Delivered** sends the customer the delivered message.
- **Cancel** only changes the status. **It does not return money.**
- **Refund** returns the full amount to the customer through Cashfree. If the order wasn't delivered yet,
  refunding also cancels it. A refund can be safely retried; it never refunds twice. The customer gets a WhatsApp
  message: "Your order *NF-XXXXXX* has been refunded. ₹X will reach your original payment method within 5–7
  working days."
- **Needs refund:** paid orders that were cancelled, or payments that arrived after the link had expired.
  These need a refund decision (shown as a list in the dashboard).

### 3.2 Vendor login and partner links

- **Login:** the C2V operator creates one username and password per client and hands them over. The password
  is shown once and stored only as a hash. The vendor can change it from the dashboard (current password +
  a new one of 10-128 characters); that signs out every other device. Sessions last 30 days.
- **Lost password / ended access:** the operator runs
  `ENV=prod pnpm vendors reset-password <username>` (new password, all sessions ended),
  `... deactivate <username>` (can't log in, sessions ended) or `... activate <username>`.
  A new login is made with `ENV=prod pnpm vendors create <tenantId> <username>`.
- **Delivery partner link:** adding a partner (name + phone) generates a private link. The vendor shares it
  with the partner. Opening it shows only that partner's assigned orders (no prices) with buttons
  *Out for delivery* and *Delivered*. **Reset link** issues a new link and the old one stops working at
  once; **deactivating** a partner also disables the link. Deactivating does not unassign their open
  orders: reassign them.
  Partners created before this feature need one "reset link" to get a link.

### 3.3 Order commands (fallback)

Run by the C2V operator on the vendor's behalf:

```
ENV=prod pnpm orders <client> <orderCode> assign <partnerPhone>
ENV=prod pnpm orders <client> <orderCode> out-for-delivery
ENV=prod pnpm orders <client> <orderCode> delivered
ENV=prod pnpm orders <client> <orderCode> cancel
ENV=prod pnpm orders <client> <orderCode> refund
```
Example: `ENV=prod pnpm orders nutrifarm NF-7K3QX9 assign 9398651343`.

### 3.4 Subscriptions

- The dashboard lists subscriptions (filter by status: *pending authorisation, active, cancelled,
  authorisation failed*) and shows each one's packs at today's prices and every charge with its order.
- Subscription orders appear in the normal orders list. They are *payment pending* on the order day and become
  *confirmed* when AutoPay collects the next day; only then do they show among active orders to assign. **Mark
  them Out for delivery** (or Delivered): that is what times the customer's next order. A skipped delivery shows as *cancelled*, a failed collection as *payment failed*.
- **Cancel subscription** stops AutoPay at Cashfree and cancels any upcoming order not yet paid. Paid
  orders stay and must still be delivered (or refunded). The customer gets a WhatsApp message.
  Fallback command: `ENV=prod pnpm orders <client> sub <subscriptionId> cancel`.
- **Refunds for subscription orders** are not in the dashboard yet. If a customer skipped too late and
  wants their money back, refund from the Cashfree dashboard for now.

### 3.5 Catalogue and settings

Vendors manage these in the dashboard (the operator can still change them in the database):
- **Products:** name, price, active/hidden, display order (up to 8 shown in the order form).
- **Delivery areas:** pincode, area name (e.g. Koramangala; filled in automatically for Bangalore and editable), an
  optional planning day (not shown to customers), active. Search by area name to add a pincode. Only the pincodes added are served, even within one area. The
  bot's "We deliver to" list is built from the active areas.
- **Delivery partners:** name, phone, active.
- **Settings:** support phone (Help button), delivery fee, minimum order, welcome image, the **delivery window**
  ("within 3–4 days"; NutriFarm 3 and 4, because each pincode is served twice a week), and the **Farm closed**
  switch. While the farm is closed, customers who tap Order Eggs or Subscribe get "Sorry, our farm is currently
  closed… Please try again later." Subscription orders that come due are skipped: no order,
  no charge, and the customer gets a polite message with their next delivery date. Orders already confirmed are
  not affected. Switch it off to take orders again.
- **Order form image:** an optional picture (e.g. the egg packs) shown as a banner at the top of the Order Eggs and
  Subscribe forms. Upload any photo; it is shrunk automatically so WhatsApp can show it. Remove it to go back to no banner.

Price and product changes apply to the next order form a customer opens; the WhatsApp form itself does
not need re-publishing.

---

## 4. Service endpoints

The service has a few public addresses, all shared by every client. Nobody opens them in a browser;
Meta and Cashfree call them automatically.

| Endpoint | Called by | Purpose |
|---|---|---|
| `GET /health` | Monitoring / Cloud Run | Returns `{"ok":true}` when the service is up |
| `GET /webhooks/whatsapp` | Meta (once, during setup) | Webhook verification handshake using the verify token |
| `POST /webhooks/whatsapp` | Meta | Delivers customer messages, button taps, order-form submissions and locations. The service works out which client from the WhatsApp number that received the message |
| `POST /webhooks/cashfree` | Cashfree | Payment updates (paid, expired) and subscription updates (AutoPay approved or cancelled, charge collected, failed or cancelled). The service works out which client from the payment or subscription, and checks Cashfree's signature with that client's key |
| `GET /subscribe/<token>` | The customer's browser (from **Set up AutoPay**) | Opens Cashfree's AutoPay approval for that subscription; the link stops working once approved |
| `POST /jobs/subscription-charges` | Google Cloud Scheduler, daily 09:00 IST | Creates the subscription orders due today, charges them for tomorrow and sends the upcoming messages; needs the jobs secret |

Unsigned or invalid requests are rejected. Duplicate deliveries from Meta or Cashfree are handled safely.

---

## 5. What's stored and for how long

- Customers (WhatsApp name, number or WhatsApp user ID, saved address, optional location), orders, order
  items, payments, delivery partners, products, delivery areas.
- **Chat messages are kept for 3 days**, then deleted automatically every night.
- Each client's data is kept separate and is only visible to that client.

---

## 6. Not available yet

Subscription refunds from the dashboard, pausing or changing a subscription from WhatsApp (customers pause
from their UPI app or ask the business),
several staff logins per client, cash on delivery, and automatic refunds for late
payments.
