import type { CopyLine, TenantCopy } from '../types.js';

// Formatting (backlog #22): short blocks with blank lines between, *bold* for what matters, a few emojis (the egg
// emoji sparingly), and headers/footers on messages with buttons (WhatsApp allows them only there).
const lineText = (l: CopyLine) => `• ${l.name} × ${l.qty} — ${l.lineTotal}`;
/** "📍 We deliver to:" block from the vendor's active area names (backlog #24); nothing when there are none. */
const weDeliverTo = (areas: string[]) => (areas.length ? `\n\n📍 *We deliver to:*\n${joinAnd(areas)}` : '');
const joinAnd = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const toCancel = (canCall: boolean) =>
  canCall ? 'To cancel it, please give us a call using the button below.' : 'To cancel it, please tap *Help* in the menu.';

/** Backlog #41: the Subscribe description leads with the vendor's subscription discount when there is one. */
const subscribeLine = (d: number) => (d > 0 ? `${d}% OFF, Regular deliveries` : 'Regular deliveries, never run out');
/** Backlog #41: advertise the subscription discount at the top of the subscribe form message. */
const discountHeadline = (d: number) => (d > 0 ? `🎉 *${d}% OFF on every delivery!*\nSubscribers pay ${d}% less than a one-time order.\n\n` : '');
/** Backlog #41: nudge one-time buyers towards a subscription. */
const subscribeNudge = (d: number) => (d > 0 ? `\n\n💡 *Save ${d}% with a subscription:* tap *Subscribe* in the menu for regular deliveries.` : '');

export const nutrifarmCopy: TenantCopy = {
  welcome: (name) => `👋 Hi${name ? ` ${name}` : ''}, welcome to *Organic Nutri Farm*!\n\nFarm-fresh eggs, delivered to your door 🚚`,
  help: (o) =>
    `We're happy to help with your orders, payments or deliveries.${o.canCall ? '\n\nTap *Call the farm* below to talk to us.' : ''}`,
  menuPrompt: () => 'What would you like to do today?\n\n💡 Tip: type */* anytime to see these options.',
  menuRows: (d = 0) => ({
    order: 'Pick packs and get them delivered',
    subscribe: subscribeLine(d),
    myOrders: 'Track your orders and subscriptions',
    help: 'Talk to the farm',
  }),
  frames: () => ({
    menu: { header: 'Organic Nutri Farm', footer: 'Tap Menu to see all options' },
    help: { header: '🙋 Need help?', footer: 'Organic Nutri Farm' },
    orderFlow: { header: '🛒 Order fresh eggs', footer: 'Pay securely by UPI, card or netbanking' },
    subscribeFlow: { header: '🔁 Regular egg delivery', footer: 'Pause or cancel anytime from your UPI app' },
    orderSummary: { header: '🧾 Your order summary', footer: 'Payment link is valid for 30 minutes' },
    subscriptionSummary: { header: '🔁 Your subscription', footer: "We'll message you a day before each payment" },
  }),
  callButton: () => '📞 Call us',
  conversational: (d = 0) => ({
    commands: [
      { command: 'Order', description: 'Pick packs and get them delivered', action: 'order' },
      { command: 'Subscribe', description: subscribeLine(d), action: 'subscribe' },
      { command: 'MyOrders', description: 'Track your orders and subscriptions', action: 'my_orders' },
      { command: 'Help', description: 'Talk to the farm', action: 'help' },
    ],
    // No emojis: Meta stores them in icebreakers as a broken character (shows as "?"; checked 2026-12-05).
    // No "Track my order": icebreakers only show to first-time chatters, who have no orders yet.
    iceBreakers: [
      { text: 'Order fresh eggs', action: 'order' },
      { text: 'Start a subscription', action: 'subscribe' },
      { text: 'Talk to the farm', action: 'help' },
    ],
  }),
  orderFlowIntro: (areas, d = 0) => `Pick your packs and add your delivery address. It takes less than a minute!${weDeliverTo(areas)}${subscribeNudge(d)}`,
  subscribeFlowIntro: (d = 0) =>
    discountHeadline(d) +
    "Get fresh eggs on a schedule and never run out.\n\n*How it works:*\n1️⃣ Pick your packs\n2️⃣ Choose how often: every week, 2 weeks or 4 weeks\n3️⃣ Approve UPI AutoPay\n\nWe'll message you *a day before* each payment, and you can skip any cycle.",
  subscribeComingSoon: () =>
    '🚧 *Subscriptions are coming soon!*\n\nMeanwhile, tap *Order Eggs* in the menu to place a one-time order.',
  noItems: () => '🙈 *No packs were selected.*\nPlease pick at least one pack and try again.',
  invalidPincode: (raw) => `⚠️ *"${raw}" isn't a valid pincode.*\nPlease enter a 6-digit pincode and try again.`,
  notServiceable: (pincode, areas) => `😔 *Sorry, we don't deliver to ${pincode} yet.*${weDeliverTo(areas)}`,
  invalidAddress: () => '⚠️ *Name and address are missing.*\nPlease fill them in and try again.',
  invalidPhone: () =>
    "⚠️ *That mobile number doesn't look right.*\nPlease enter a 10-digit number so we can reach you for delivery.",
  belowMinimum: (min) => `🛒 *Our minimum order is ${min}.*\nPlease add a few more packs and try again.`,
  orderSummary: (o) =>
    `Order *${o.orderCode}*\n\n${o.lines.map(lineText).join('\n')}\n\n💰 *Total: ${o.total}*\n${o.pickup ? `🏬 Pickup at *${o.pickup}*: ready within *${o.window}*` : `🚚 Delivery: *within ${o.window}*`}`,
  orderConfirmed: (o) =>
    o.pickup
      ? `✅ *Payment received, Thank you!*\n\nYour order *${o.orderCode}* is confirmed.\n🏬 It will be ready for pickup at *${o.pickup}* within *${o.window}*.\n\nWe'll message you when it's ready.`
      : `✅ *Payment received, Thank you!*\n\nYour order *${o.orderCode}* is confirmed.\n🚚 Your eggs will reach you within *${o.window}*.\n\nWe'll message you when they're on the way.`,
  pickupUnavailable: () => '⚠️ *That pickup point is no longer available.*\nPlease tap *Order Eggs* in the menu and choose again.',
  linkExpired: (o) => `⌛ Your payment link for order *${o.orderCode}* has expired.\n\nTap *Order Eggs* in the menu to order again.`,
  subscriptionSummary: (o) =>
    `${o.lines.map(lineText).join('\n')}\n\n💰 *${o.perDelivery}* per delivery\n🔁 *${capitalise(o.frequency)}*\n🚚 Each delivery reaches you within *${o.window}*\n\nTap *Set up AutoPay* to approve it in your UPI app.`,
  subscriptionActive: (o) =>
    `🎉 *Your subscription is active!*\n\n🔁 Deliveries: *${o.frequency}*\n💳 First payment: *${o.firstPayment}*, via UPI AutoPay\n🚚 Your eggs will reach you within *${o.window}*.\n\nWe'll message you a day before each payment, so you can skip a delivery if you don't need it.`,
  subscriptionAuthFailed: () => "⚠️ *AutoPay wasn't set up*, so your subscription hasn't started.\n\nTap *Subscribe* in the menu to try again.",
  subscriptionCancelled: () =>
    'Your subscription has been *cancelled*. No more payments will be collected.\n\nTap *Subscribe* in the menu anytime to start again.',
  skipDone: (o) => `✅ *Done, this delivery is skipped.*\n\nYou won't be charged for it.\n📅 Your next delivery: around *${o.next}*`,
  skipAlreadyPaid: (o) => `This delivery is already *paid and confirmed* (order *${o.orderCode}*).\n\n${toCancel(o.canCall)}`,
  skipProcessing: (o) => `Your payment for this delivery is *already being processed*.\n\n${toCancel(o.canCall)}`,
  myOrders: (rows, subs) => {
    if (rows.length === 0 && subs.length === 0) return 'No orders yet. Tap *Order Eggs* in the menu below to place your first order.';
    // One small block per order/subscription, blank line between, so it reads well on a phone.
    const parts: string[] = [];
    if (rows.length)
      parts.push(
        ['*Your recent orders* 🧾', ...rows.map((r) => `📦 *${r.orderCode}* · ${r.total}\nStatus: ${r.status}\nExpected by ${r.expectedBy}`)].join(
          '\n\n',
        ),
      );
    if (subs.length)
      parts.push(
        ['*Your subscriptions* 🔁', ...subs.map((s) => `🔁 *${s.perDelivery}* ${s.frequency}\n${s.nextDelivery ? `Next delivery: around ${s.nextDelivery}` : 'Current delivery: in progress'}`)].join('\n\n'),
      );
    return parts.join('\n\n');
  },
  invalidEmail: () => "⚠️ *That email doesn't look right.*\nPlease send it again, like name@example.com.",
  genericError: () => '😕 *Sorry, something went wrong on our side.*\nPlease try again in a moment.',
  askLocation: () => '📍 *Help our delivery partner find you*\n\nShare your location so we can reach you easily.',
  locationSaved: () => '✅ Thanks! Your location is saved.',
  pendingPaymentNote: () =>
    "💡 *Already paid but it still shows Payment pending?*\nIt can take a few minutes to update. If it doesn't, tap *Help* in the menu.",
  farmClosed: (reopensOn) =>
    `🙏 *Sorry, our farm is currently closed.*\n\nWe're not taking orders right now. ${reopensOn ? `We'll be back on *${reopensOn}*.` : 'Please try again later.'}`,
};

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
