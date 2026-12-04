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
      c.subscriptionSummary({ lines, perDelivery: '₹180', frequency: 'every Wednesday', firstDelivery: 'Wed, 18 Nov' }),
      c.subscriptionActive({ firstDelivery: 'Wed, 18 Nov', frequency: 'every Wednesday' }),
      c.subscriptionAuthFailed(),
      c.subscriptionCancelled(),
      c.myOrders([], []),
      c.myOrders(
        [{ orderCode: 'NF-ABC234', status: 'confirmed', expectedBy: 'Wed, 18 Nov', total: '₹180' }],
        [{ perDelivery: '₹180', frequency: 'every Wednesday', nextDelivery: 'Wed, 25 Nov' }],
      ),
      c.invalidEmail(),
      c.genericError(),
      c.askLocation(),
      c.locationSaved(),
    ];
    for (const o of outs) expect(o.trim().length).toBeGreaterThan(0);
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
    const sum = c.subscriptionSummary({ lines, perDelivery: '₹258', frequency: 'every 2 weeks on Wednesday', firstDelivery: 'Wed, 25 Nov' });
    expect(sum).toContain('💰 *₹258* per delivery\n🔁 *Every 2 weeks on Wednesday*');
    expect(sum).toContain('First delivery: *Wed, 25 Nov*');
    expect(sum).toContain('Set up AutoPay');
    expect(c.subscriptionActive({ firstDelivery: 'Wed, 25 Nov', frequency: 'every 2 weeks on Wednesday' })).toContain('Wed, 25 Nov');
  });
  it('skip replies', () => {
    expect(c.skipDone({ date: 'Wed, 25 Nov', next: 'Wed, 2 Dec' })).toBe(
      "✅ *Done, this delivery is skipped.*\n\nWe won't charge or deliver on *Wed, 25 Nov*.\n📅 Your next delivery: *Wed, 2 Dec*",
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
    expect(c.myOrders([], [{ perDelivery: '₹258', frequency: 'every 2 weeks on Wednesday', nextDelivery: 'Wed, 2 Dec' }])).toContain(
      '🔁 *₹258* every 2 weeks on Wednesday\nNext delivery: Wed, 2 Dec',
    );
  });
});
