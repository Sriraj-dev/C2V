/* eslint-disable @typescript-eslint/no-explicit-any */
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { listActiveOrders } from '../../src/admin/orders/queries.js';
import type { Db } from '../../src/db/client.js';
import { orderItems, orders, payments, products, subscriptionItems, subscriptions } from '../../src/db/schema.js';
import type { AppDeps } from '../../src/deps.js';
import { raiseDueCharges } from '../../src/subscriptions/charges.js';
import { onSubscriptionStatus } from '../../src/subscriptions/subscription-service.js';
import { FakePaymentProvider, FakeWhatsAppSender, testDeps } from '../helpers/fakes.js';
import { createTestDb, seedCustomer, seedProduct, seedTenantRow, testTenant } from '../helpers/test-db.js';

let db: Db;
let wa: FakeWhatsAppSender;
let pay: FakePaymentProvider;
let deps: AppDeps;
let now: Date;
const tenant = testTenant();
const noSleep = { sleep: async () => {} };
const at = (iso: string) => (now = new Date(iso));
const MON_23_10AM = '2026-11-23T04:30:00Z'; // Mon 23 Nov 2026 10:00 IST

beforeEach(async () => {
  db = await createTestDb();
  await seedTenantRow(db, 'test', { deliveryFeePaise: 3000, minOrderPaise: 0 });
  wa = new FakeWhatsAppSender();
  pay = new FakePaymentProvider();
  now = new Date(MON_23_10AM);
  deps = testDeps({ db, whatsapp: wa, payments: pay, now: () => now });
});

const address = { name: 'Asha', line1: '12 MG Rd', pincode: '560035' } as any;

/** Active subscription: 2 × 6 pack (₹90) + 1 × 12 pack (₹168), next order date Mon 23 Nov (today) by default. */
async function seedSub(o: { frequency?: 'weekly' | 'biweekly' | 'monthly'; next?: string | null } = {}) {
  const p6 = await seedProduct(db, 'test', { name: '6 pack', pricePaise: 9000 });
  const p12 = await seedProduct(db, 'test', { name: '12 pack', pricePaise: 16800 });
  const c = await seedCustomer(db, 'test', { waId: '919811112222' });
  const [s] = await db
    .insert(subscriptions)
    .values({ tenantId: 'test', customerId: c.id, status: 'active', frequency: o.frequency ?? 'weekly', address, pincode: '560035', perDeliveryTotalPaise: 37800, nextOrderDate: o.next === undefined ? '2026-11-23' : o.next })
    .returning();
  await db.insert(subscriptionItems).values([
    { subscriptionId: s!.id, productId: p6.id, quantity: 2 },
    { subscriptionId: s!.id, productId: p12.id, quantity: 1 },
  ]);
  pay.setSubscription(s!.id, 'ACTIVE', 'ACTIVE');
  return { s: s!, c, p6, p12 };
}

const nextDate = async (id: string) => (await db.select().from(subscriptions).where(eq(subscriptions.id, id)))[0]!.nextOrderDate;
const raises = () => pay.calls.filter((x) => x.method === 'raiseCharge').map((x: any) => x.input);
const templates = () => wa.sent.filter((m) => m.message.type === 'template').map((m) => (m.message as any).template);
const run = () => raiseDueCharges(deps, tenant, noSleep);

describe('raiseDueCharges (spec §11)', () => {
  it('next order date tomorrow → nothing is raised', async () => {
    const { s } = await seedSub({ next: '2026-11-24' });
    expect(await run()).toEqual({ raised: 0, skipped: 0, failed: 0 });
    expect(await nextDate(s.id)).toBe('2026-11-24');
    expect(pay.calls).toHaveLength(0);
  });

  it('due today: creates the order (deliver by order day + 4), raises for tomorrow, clears the date, sends the template', async () => {
    const { s } = await seedSub();
    expect(await run()).toEqual({ raised: 1, skipped: 0, failed: 0 });
    const [o] = await db.select().from(orders);
    expect(o).toMatchObject({ status: 'payment_pending', source: 'subscription', subscriptionId: s.id, deliveryDate: '2026-11-27', subtotalPaise: 34800, deliveryFeePaise: 3000, totalPaise: 37800 });
    const [p] = await db.select().from(payments);
    expect(p).toMatchObject({ orderId: o!.id, subscriptionId: s.id, forDeliveryDate: '2026-11-23', kind: 'subscription_charge', status: 'created', amountPaise: 37800, providerRef: p!.id });
    expect(p!.chargeItems).toHaveLength(2);
    expect(raises()).toEqual([{ subscriptionId: s.id, paymentId: p!.id, amountPaise: 37800, scheduleDate: '2026-11-24' }]);
    expect(await nextDate(s.id)).toBeNull();
    expect(templates()).toEqual([
      {
        name: 'subscription_upcoming_charge',
        language: { code: 'en' },
        components: [
          { type: 'body', parameters: [{ type: 'text', text: '378' }, { type: 'text', text: '3–4 days' }] },
          { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: `skip:${p!.id}` }] },
        ],
      },
    ]);
  });

  it('charges at the discounted price when a subscription discount is set (backlog #41)', async () => {
    await seedSub();
    await db.update((await import('../../src/db/schema.js')).tenants).set({ subscriptionDiscountPercent: 10 });
    expect(await run()).toEqual({ raised: 1, skipped: 0, failed: 0 });
    const [o] = await db.select().from(orders);
    expect(o).toMatchObject({ subtotalPaise: 31300, deliveryFeePaise: 3000, totalPaise: 34300 }); // 2 × ₹81 + ₹151 + ₹30
    expect(raises()[0].amountPaise).toBe(34300);
    expect((await db.select().from(payments))[0]!.chargeItems!.map((i: any) => i.unitPricePaise).sort((a: number, b: number) => a - b)).toEqual([8100, 15100]);
  });

  it('an overdue date (job missed days) is raised today, charged tomorrow', async () => {
    await seedSub({ next: '2026-11-20' });
    expect(await run()).toEqual({ raised: 1, skipped: 0, failed: 0 });
    expect(raises()[0].scheduleDate).toBe('2026-11-24');
  });

  it('farm closed → no order or charge, next order a step later, one polite message; a re-run sends none (backlog #28)', async () => {
    const { s } = await seedSub();
    await db.update((await import('../../src/db/schema.js')).tenants).set({ farmClosed: true });
    expect(await run()).toEqual({ raised: 0, skipped: 1, failed: 0 });
    expect(await run()).toEqual({ raised: 0, skipped: 0, failed: 0 });
    expect(await db.select().from(orders)).toHaveLength(0);
    expect(raises()).toHaveLength(0);
    expect(await nextDate(s.id)).toBe('2026-11-30');
    expect(templates()).toEqual([
      {
        name: 'subscription_skipped_farm_closed',
        language: { code: 'en' },
        components: [{ type: 'body', parameters: [{ type: 'text', text: 'Fri, 4 Dec' }] }],
      },
    ]);
  });

  it('farm closed until a past date counts as open (backlog #37)', async () => {
    await seedSub();
    await db.update((await import('../../src/db/schema.js')).tenants).set({ farmClosed: true, farmClosedUntil: '2026-11-22' });
    expect(await run()).toEqual({ raised: 1, skipped: 0, failed: 0 });
  });

  it('running again the same day adds nothing', async () => {
    await seedSub();
    await run();
    expect(await run()).toEqual({ raised: 0, skipped: 0, failed: 0 });
    expect(await db.select().from(orders)).toHaveLength(1);
    expect(raises()).toHaveLength(1);
    expect(templates()).toHaveLength(1);
  });

  it('a charge raised by a run that stopped before clearing the date is not raised again', async () => {
    const { s } = await seedSub();
    await run();
    await db.update(subscriptions).set({ nextOrderDate: '2026-11-23' }).where(eq(subscriptions.id, s.id));
    expect(await run()).toEqual({ raised: 0, skipped: 0, failed: 0 });
    expect(raises()).toHaveLength(1);
    expect(await nextDate(s.id)).toBeNull();
  });

  it('uses current prices and drops deactivated products', async () => {
    const { p6, p12 } = await seedSub();
    await db.update(products).set({ pricePaise: 10000 }).where(eq(products.id, p6.id));
    await db.update(products).set({ active: false }).where(eq(products.id, p12.id));
    await run();
    const [o] = await db.select().from(orders);
    expect(o).toMatchObject({ subtotalPaise: 20000, totalPaise: 23000 });
    expect(await db.select().from(orderItems)).toHaveLength(1);
    expect(raises()[0].amountPaise).toBe(23000);
  });

  it.each([
    ['weekly', '2026-11-30'],
    ['biweekly', '2026-12-07'],
    ['monthly', '2026-12-21'],
  ] as const)('all products deactivated (%s) → skipped, no ₹0 charge, next order a step later', async (frequency, expected) => {
    const { s } = await seedSub({ frequency });
    await db.update(products).set({ active: false });
    expect(await run()).toEqual({ raised: 0, skipped: 1, failed: 0 });
    expect(await db.select().from(orders)).toHaveLength(0);
    expect(raises()).toHaveLength(0);
    expect(await nextDate(s.id)).toBe(expected);
  });

  it('paused from the UPI app → skipped, next order a step later, no charge', async () => {
    const { s } = await seedSub();
    pay.setSubscription(s.id, 'CUSTOMER_PAUSED', 'ACTIVE');
    expect(await run()).toEqual({ raised: 0, skipped: 1, failed: 0 });
    expect(raises()).toHaveLength(0);
    expect(await nextDate(s.id)).toBe('2026-11-30');
  });

  it('a transient Cashfree error is retried within the run', async () => {
    await seedSub();
    let calls = 0;
    const orig = pay.raiseCharge.bind(pay);
    pay.raiseCharge = async (t, i) => {
      if (++calls < 3) throw new Error('cashfree 502');
      return orig(t, i);
    };
    expect(await run()).toEqual({ raised: 1, skipped: 0, failed: 0 });
  });

  it('raise failing on every attempt → no payment or order left, date unchanged, no message', async () => {
    const { s } = await seedSub();
    pay.raiseCharge = async () => {
      throw new Error('cashfree down');
    };
    pay.getCharge = async () => {
      throw new Error('not found');
    };
    expect(await run()).toEqual({ raised: 0, skipped: 0, failed: 1 });
    expect(await db.select().from(payments)).toHaveLength(0);
    expect(await db.select().from(orders)).toHaveLength(0);
    expect(await db.select().from(orderItems)).toHaveLength(0);
    expect(await nextDate(s.id)).toBe('2026-11-23');
    expect(wa.sent).toHaveLength(0);
  });

  it('raise errored but the charge exists at Cashfree → kept as raised', async () => {
    await seedSub();
    pay.raiseCharge = async () => {
      throw new Error('timeout');
    };
    expect(await run()).toEqual({ raised: 1, skipped: 0, failed: 0 });
    expect(await db.select().from(payments)).toHaveLength(1);
  });

  it('a template send failure is logged; the charge stays raised', async () => {
    await seedSub();
    wa.failNext = new Error('wa down');
    expect(await run()).toEqual({ raised: 1, skipped: 0, failed: 0 });
  });

  it('the upcoming order is in the active orders list as payment pending (dry test 2026-12-05)', async () => {
    await seedSub();
    await run();
    expect((await listActiveOrders(db, 'test')).map((o) => o.status)).toEqual(['payment_pending']);
  });
});

describe('first order at AutoPay approval (spec §11)', () => {
  async function pending() {
    const { s } = await seedSub({ next: null });
    await db.update(subscriptions).set({ status: 'pending_authorization' }).where(eq(subscriptions.id, s.id));
    return s;
  }

  it('approved at 15:00 IST → order and charge for tomorrow right away, only the "active" message', async () => {
    at('2026-11-23T09:30:00Z');
    const s = await pending();
    expect(await onSubscriptionStatus(deps, tenant, s.id)).toBe('activated');
    expect(raises()).toEqual([expect.objectContaining({ subscriptionId: s.id, scheduleDate: '2026-11-24' })]);
    const [o] = await db.select().from(orders);
    expect(o).toMatchObject({ status: 'payment_pending', deliveryDate: '2026-11-27' });
    expect(await nextDate(s.id)).toBeNull();
    expect(wa.sent.map((m) => m.message.type)).toEqual(['text']);
    expect((wa.sent[0]!.message as any).text.body).toContain('First payment: *tomorrow*');
  });

  it('approved at 21:30 IST → no charge tonight; first order date is tomorrow', async () => {
    at('2026-11-23T16:00:00Z');
    const s = await pending();
    expect(await onSubscriptionStatus(deps, tenant, s.id)).toBe('activated');
    expect(raises()).toHaveLength(0);
    expect(await nextDate(s.id)).toBe('2026-11-24');
    expect((wa.sent[0]!.message as any).text.body).toContain('First payment: *Wed, 25 Nov*');
  });
});
