import { describe, expect, it } from 'vitest';
import { nutrifarmCopy as c } from '../src/tenants/nutrifarm/copy.js';

const lines = [{ name: 'White Eggs – 6 pack', qty: 2, lineTotal: '₹180' }];

describe('nutrifarm copy', () => {
  it('every function returns a non-empty string', () => {
    const outs = [
      c.welcome('Asha'),
      c.welcome(null),
      c.help({ canCall: true }),
      c.help({ canCall: false }),
      c.orderFlowIntro(['Koramangala']),
      c.orderFlowIntro([]),
      c.subscribeFlowIntro(),
      c.subscribeComingSoon(),
      c.noItems(),
      c.invalidPincode('56003'),
      c.notServiceable('560001', ['HSR Layout']),
      c.orderSummary({ orderCode: 'NF-ABC234', lines, total: '₹180', window: '3–4 days' }),
      c.orderConfirmed({ orderCode: 'NF-ABC234', window: '3–4 days' }),
      c.linkExpired({ orderCode: 'NF-ABC234' }),
      c.subscriptionSummary({ lines, perDelivery: '₹180', frequency: 'every week', window: '3–4 days' }),
      c.subscriptionActive({ frequency: 'every week', firstPayment: 'tomorrow', window: '3–4 days' }),
      c.subscriptionAuthFailed(),
      c.subscriptionCancelled(),
      c.myOrders([], []),
      c.myOrders(
        [{ orderCode: 'NF-ABC234', status: 'confirmed', expectedBy: 'Wed, 18 Nov', total: '₹180' }],
        [{ perDelivery: '₹180', frequency: 'every week', nextDelivery: 'Wed, 25 Nov' }],
      ),
      c.invalidEmail(),
      c.genericError(),
      c.askLocation(),
      c.locationSaved(),
    ];
    for (const o of outs) expect(o.trim().length).toBeGreaterThan(0);
  });
  it('subscribe descriptions mention the discount only when there is one (backlog #41)', () => {
    expect(c.menuRows(0).subscribe).toBe('Regular deliveries, never run out');
    expect(c.menuRows(10).subscribe).toBe('10% OFF, Regular deliveries');
    expect(c.conversational(10).commands.find((x) => x.action === 'subscribe')!.description).toBe('10% OFF, Regular deliveries');
    expect(c.conversational(0).commands.find((x) => x.action === 'subscribe')!.description).toBe('Regular deliveries, never run out');
  });
  it('form messages advertise the subscription discount only when there is one (backlog #41)', () => {
    expect(c.subscribeFlowIntro(10).startsWith('🎉 *10% OFF on every delivery!*\nSubscribers pay 10% less than a one-time order.\n\n')).toBe(true);
    expect(c.subscribeFlowIntro(0)).toBe(c.subscribeFlowIntro());
    expect(c.subscribeFlowIntro(0)).not.toContain('OFF');
    expect(c.orderFlowIntro([], 10)).toContain('💡 *Save 10% with a subscription:* tap *Subscribe* in the menu');
    expect(c.orderFlowIntro([], 0)).toBe(c.orderFlowIntro([]));
  });
  it('farm closed says when it reopens (backlog #37)', () => {
    expect(c.farmClosed()).toBe("🙏 *Sorry, our farm is currently closed.*\n\nWe're not taking orders right now. Please try again later.");
    expect(c.farmClosed('Mon, 4 Jan')).toBe("🙏 *Sorry, our farm is currently closed.*\n\nWe're not taking orders right now. We'll be back on *Mon, 4 Jan*.");
  });
  it('menu mentions the / menu; location ask has no "(Optional)" (dry test 2026-12-05)', () => {
    expect(c.menuPrompt()).toBe('What would you like to do today?\n\n💡 Tip: type */* anytime to see these options.');
    expect(c.askLocation()).not.toMatch(/optional/i);
  });
  it('orderSummary shows total and date; link validity is in its footer; orderFlowIntro lists areas', () => {
    expect(c.orderSummary({ orderCode: 'X', lines, total: '₹1', window: '3–4 days' })).toBe(
      'Order *X*\n\n• White Eggs – 6 pack × 2 — ₹180\n\n💰 *Total: ₹1*\n🚚 Delivery: *within 3–4 days*',
    );
    expect(c.orderConfirmed({ orderCode: 'X', window: '3–4 days' })).toBe(
      "✅ *Payment received, Thank you!*\n\nYour order *X* is confirmed.\n🚚 Your eggs will reach you within *3–4 days*.\n\nWe'll message you when they're on the way.",
    );
    expect(c.myOrders([{ orderCode: 'X', status: 'Confirmed', expectedBy: 'Wed, 7 Jan', total: '₹1' }], [])).toContain(
      '📦 *X* · ₹1\nStatus: Confirmed\nExpected by Wed, 7 Jan',
    );
    expect(c.frames().orderSummary.footer).toBe('Payment link is valid for 30 minutes');
    expect(c.orderFlowIntro(['HSR Layout', 'Indiranagar', 'Koramangala'])).toContain(
      '📍 *We deliver to:*\nHSR Layout, Indiranagar and Koramangala',
    );
    expect(c.orderFlowIntro([])).not.toContain('We deliver to');
    expect(c.notServiceable('560001', ['Jayanagar'])).toContain('*We deliver to:*\nJayanagar');
    expect(c.notServiceable('560001', [])).toBe("😔 *Sorry, we don't deliver to 560001 yet.*");
  });
});

it('linkExpired text is exact', () => {
  expect(c.linkExpired({ orderCode: 'NF-ABC234' })).toBe(
    '⌛ Your payment link for order *NF-ABC234* has expired.\n\nTap *Order Eggs* in the menu to order again.',
  );
});

describe('subscription copy', () => {
  it('summary and active name the frequency', () => {
    const sum = c.subscriptionSummary({ lines, perDelivery: '₹258', frequency: 'every 2 weeks', window: '3–4 days' });
    expect(sum).toContain('💰 *₹258* per delivery\n🔁 *Every 2 weeks*');
    expect(sum).toContain('within *3–4 days*');
    expect(sum).not.toMatch(/day,|Wednesday/);
    expect(sum).toContain('Set up AutoPay');
    expect(c.subscriptionActive({ frequency: 'every 2 weeks', firstPayment: 'tomorrow', window: '3–4 days' })).toBe(
      "🎉 *Your subscription is active!*\n\n🔁 Deliveries: *every 2 weeks*\n💳 First payment: *tomorrow*, via UPI AutoPay\n🚚 Your eggs will reach you within *3–4 days*.\n\nWe'll message you a day before each payment, so you can skip a delivery if you don't need it.",
    );
  });
  it('skip replies', () => {
    expect(c.skipDone({ next: 'Fri, 4 Dec' })).toBe(
      "✅ *Done, this delivery is skipped.*\n\nYou won't be charged for it.\n📅 Your next delivery: around *Fri, 4 Dec*",
    );
    expect(c.skipAlreadyPaid({ orderCode: 'NF-ABC234', canCall: true })).toBe(
      'This delivery is already *paid and confirmed* (order *NF-ABC234*).\n\nTo cancel it, please give us a call using the button below.',
    );
    expect(c.skipAlreadyPaid({ orderCode: 'NF-ABC234', canCall: false })).toContain('please tap *Help* in the menu');
    expect(c.skipProcessing({ canCall: true })).toContain('button below');
    expect(c.skipProcessing({ canCall: false })).toContain('tap *Help* in the menu');
  });
  it('help mentions the call button only when there is one', () => {
    expect(c.help({ canCall: true })).toContain('*Call the farm*');
    expect(c.help({ canCall: false })).not.toContain('Call the farm');
  });
  it('frames fit WhatsApp limits (header/footer ≤ 60, call button ≤ 20)', () => {
    for (const f of Object.values(c.frames())) {
      expect((f.header ?? '').length).toBeLessThanOrEqual(60);
      expect((f.footer ?? '').length).toBeLessThanOrEqual(60);
    }
    expect(c.callButton().length).toBeLessThanOrEqual(20);
  });
  it('my orders lists subscriptions with the frequency', () => {
    expect(c.myOrders([], [{ perDelivery: '₹258', frequency: 'every 2 weeks', nextDelivery: 'Fri, 4 Dec' }])).toContain(
      '🔁 *₹258* every 2 weeks\nNext delivery: around Fri, 4 Dec',
    );
    expect(c.myOrders([], [{ perDelivery: '₹258', frequency: 'every 2 weeks', nextDelivery: null }])).toContain('Current delivery: in progress');
  });
});
