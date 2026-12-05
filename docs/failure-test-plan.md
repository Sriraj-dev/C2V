# Failure-path test plan (backlog #31)

Cashfree **sandbox** keys, real phone, dashboard open. Run before switching the WhatsApp webhook to Cloud Run (so
the laptop bot answers) or after (the cloud bot answers); the expected results are the same.

Sandbox payment page test data:
- UPI IDs: `testsuccess@gocash` (pays), `testfailure@gocash` (fails), `testinsufficientfunds@gocash`,
  `testbankdeclined@gocash`, `testuserdropped@gocash` (cancelled).
- Card `4706131211212123`, expiry `03/2028`, CVV `123`, OTP `111000`.

## 1. One-time payment fails, then succeeds

1. Order → submit the form → tap **Pay ₹X** → pay with `testfailure@gocash`.
2. Expect: Cashfree shows the failure and lets you try again on the same link. The bot sends **nothing** for a
   single failed attempt. Dashboard: the order stays **Payment pending** in History; it's not in Active.
3. Pay again on the same link with `testsuccess@gocash`.
4. Expect: "✅ Payment received…" and the location request (only if no location is saved for that pincode).
   Dashboard: the order moves to Active as **Confirmed**, Type One-time.

## 2. Payment link left to expire

1. Order → submit → don't pay. Wait 30 minutes (the link's validity).
2. Expect (Cashfree's expiry webhook triggers it, a few minutes after the 30 minutes): "⌛ Your payment link for order *NF-…* has expired. Tap *Order Eggs*…". Dashboard: History shows the
   order as **Expired** (switch the status filter to All or Expired).
3. My Orders on WhatsApp no longer counts it as pending.

## 3. AutoPay setup rejected

1. Subscribe → submit the form → tap **Set up AutoPay** → on the sandbox page use `testfailure@gocash` (or choose
   Simulate Failure if the page offers it).
2. Expect: the page returns to "All set ✅" (fixed 2026-12-05: no more 404), then on WhatsApp "⚠️ *AutoPay wasn't
   set up*, so your subscription hasn't started…". No order is created. Dashboard: Subscriptions → **AutoPay
   failed** tab lists it.

## 4. Subscription charge fails

The automated tests cover this path (`tests/subscriptions/charge-results.test.ts`). Live, it depends on whether
the Cashfree sandbox lets a scheduled charge fail:
1. Set up a subscription successfully (`testsuccess@gocash`). The first order appears in Active as **Payment
   pending** (charge scheduled for tomorrow).
2. In the Cashfree sandbox dashboard, open that subscription's payment and look for a simulate-failure option.
   If there is none, this test stays covered by the automated tests only.
3. Expect on failure: the `subscription_charge_failed` template ("payment could not be collected… No action is
   needed from you…" with the next delivery date). Dashboard: the order becomes **Payment failed** and leaves
   Active; the subscription stays Active with a new next order date.

## 5. Refund a one-time order

1. Use the paid order from test 1. Dashboard → open the order → **Refund** (works on any paid one-time order;
   full amount via Cashfree).
2. Expect: the payment shows **Refunded** (the order keeps its status unless it was still open, then it becomes
   Cancelled); the refund is visible in the Cashfree sandbox dashboard. The customer gets no message.
3. Also check the **Refunds** page: an order paid after its link expired, or cancelled after payment, is listed
   there to refund.
4. Subscription orders can't be refunded from the dashboard (out of scope; the API answers "not supported"). The
   vendor refunds those in the Cashfree dashboard.

## Where to look if something is off

- Laptop bot: `.superpowers/logs/bot.log`.
- Cloud bot: `gcloud logging read 'resource.labels.service_name="c2v-bot"' --limit 50 --freshness=30m`.
