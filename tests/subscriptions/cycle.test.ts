/* eslint-disable @typescript-eslint/no-explicit-any */
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { deliveryPartners, orders, payments, subscriptions, tenants } from '../../src/db/schema.js';
import type { AppDeps } from '../../src/deps.js';
import { updateStatus } from '../../src/orders/order-status.js';
import { onChargeResult, skipCharge } from '../../src/subscriptions/charge-results.js';
import { raiseDueCharges } from '../../src/subscriptions/charges.js';
import { settleCycle } from '../../src/subscriptions/cycle.js';
import { FakePaymentProvider, FakeWhatsAppSender, testDeps } from '../helpers/fakes.js';
import { createTestDb, seedTenantRow, testTenant } from '../helpers/test-db.js';
import { MON_23_10AM, raisedCharge } from './charge-fixture.js';

let db: Db;
let wa: FakeWhatsAppSender;
let pay: FakePaymentProvider;
let deps: AppDeps;
let now: Date;
const tenant = testTenant();
/** 10:00 IST on the given day. */
const day = (d: string) => (now = new Date(`${d}T04:30:00Z`));

beforeEach(async () => {
  db = await createTestDb();
  await seedTenantRow(db, 'test', { deliveryFeePaise: 0, minOrderPaise: 0 });
  wa = new FakeWhatsAppSender();
  pay = new FakePaymentProvider();
  now = MON_23_10AM;
  deps = testDeps({ db, whatsapp: wa, payments: pay, now: () => now });
});

const nextOf = async (id: string) => (await db.select().from(subscriptions).where(eq(subscriptions.id, id)))[0]!.nextOrderDate;
const setOrder = (id: string, set: Partial<typeof orders.$inferInsert>) => db.update(orders).set(set).where(eq(orders.id, id));
const templates = () => wa.sent.filter((m) => m.message.type === 'template').map((m) => (m.message as any).template);
const texts = () => wa.sent.map((m) => (m.message as any).text?.body ?? (m.message as any).interactive?.body?.text ?? '');

/** The raised cycle, paid (order confirmed), as the charge-success webhook leaves it. */
async function paidCycle() {
  const r = await raisedCharge(db, deps, tenant, pay, wa);
  pay.charges.set(r.payment.providerRef, 'SUCCESS');
  await onChargeResult(deps, tenant, r.s.id, r.payment.providerRef);
  wa.sent.length = 0;
  return r;
}

describe('settleCycle (spec §11)', () => {
  it('delivered cycle: next order date from the out-for-delivery day (weekly, max 4: next = anchor + 7 - 4)', async () => {
    const { s, order } = await paidCycle();
    day('2026-11-26');
    await setOrder(order.id, { status: 'out_for_delivery', outForDeliveryAt: now });
    expect(await settleCycle(deps, tenant, s.id)).toBe('2026-11-29');
    expect(await nextOf(s.id)).toBe('2026-11-29');
  });

  it('delivered without out-for-delivery: the delivered day is the anchor', async () => {
    const { s, order } = await paidCycle();
    day('2026-11-27');
    await setOrder(order.id, { status: 'delivered', deliveredAt: now });
    expect(await settleCycle(deps, tenant, s.id)).toBe('2026-11-30');
  });

  it('out for delivery then delivered: the date is set once', async () => {
    const { s, order } = await paidCycle();
    day('2026-11-26');
    await setOrder(order.id, { status: 'out_for_delivery', outForDeliveryAt: now });
    await settleCycle(deps, tenant, s.id);
    day('2026-11-27');
    await setOrder(order.id, { status: 'delivered', deliveredAt: now });
    expect(await settleCycle(deps, tenant, s.id)).toBeNull();
    expect(await nextOf(s.id)).toBe('2026-11-29');
  });

  it('wired into updateStatus: marking out for delivery stores the time and settles', async () => {
    const { s, order } = await paidCycle();
    const [partner] = await db.insert(deliveryPartners).values({ tenantId: 'test', name: 'Ravi', phone: '919800000000' } as any).returning();
    await updateStatus(deps, tenant, order.id, 'assigned', { partnerId: partner!.id });
    day('2026-11-26');
    await updateStatus(deps, tenant, order.id, 'out_for_delivery');
    const [o] = await db.select().from(orders).where(eq(orders.id, order.id));
    expect(o!.outForDeliveryAt).toEqual(now);
    expect(await nextOf(s.id)).toBe('2026-11-29');
    expect(templates()[0]).toMatchObject({ name: 'out_for_delivery_template', components: [{ type: 'body', parameters: [{ type: 'text', text: o!.orderCode }] }] });
  });

  it('cancelling the paid order is a cycle with no delivery: next = cycle day + step', async () => {
    const { s, order } = await paidCycle();
    day('2026-11-25');
    await updateStatus(deps, tenant, order.id, 'cancelled');
    expect(await nextOf(s.id)).toBe('2026-11-30');
  });

  it('charge failed: next = cycle day + step; the message says around (next + 1 + 4)', async () => {
    const { s, payment } = await raisedCharge(db, deps, tenant, pay, wa);
    day('2026-11-24');
    pay.charges.set(payment.providerRef, 'FAILED');
    expect(await onChargeResult(deps, tenant, s.id, payment.providerRef)).toBe('failed');
    expect(await nextOf(s.id)).toBe('2026-11-30');
    expect(templates()).toEqual([
      { name: 'subscription_charge_failed', language: { code: 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Fri, 4 Dec' }] }] },
    ]);
  });

  it('skip: next = cycle day + step and the reply gives the next delivery', async () => {
    const { s, c, payment } = await raisedCharge(db, deps, tenant, pay, wa);
    await skipCharge(deps, tenant, c as any, payment.providerRef);
    expect(await nextOf(s.id)).toBe('2026-11-30');
    expect(texts().join('\n')).toContain('around *Fri, 4 Dec*');
  });

  it('charge collected: confirmed template with amount, order code and window', async () => {
    const r = await raisedCharge(db, deps, tenant, pay, wa);
    pay.charges.set(r.payment.providerRef, 'SUCCESS');
    await onChargeResult(deps, tenant, r.s.id, r.payment.providerRef);
    expect(templates()).toEqual([
      {
        name: 'subscription_order_confirmed',
        language: { code: 'en' },
        components: [{ type: 'body', parameters: [{ type: 'text', text: '168' }, { type: 'text', text: r.order.orderCode }, { type: 'text', text: '3–4 days' }] }],
      },
    ]);
    expect(await nextOf(r.s.id)).toBeNull(); // paid, not delivered yet: waits
  });

  it('safety net: paid but never marked, settles 3 days after the deliver-by date', async () => {
    const { s } = await paidCycle(); // deliver by 27 Nov
    day('2026-11-30');
    expect(await settleCycle(deps, tenant, s.id)).toBeNull();
    day('2026-12-01');
    // From 27 Nov: 27 + 7 - 4 = 30 Nov, already past → today.
    expect(await settleCycle(deps, tenant, s.id)).toBe('2026-12-01');
  });

  it('a payment still pending is not settled', async () => {
    const { s } = await raisedCharge(db, deps, tenant, pay, wa);
    day('2026-12-20');
    expect(await settleCycle(deps, tenant, s.id)).toBeNull();
  });

  it('a cancelled subscription is never revived', async () => {
    const { s, order } = await paidCycle();
    await db.update(subscriptions).set({ status: 'cancelled' }).where(eq(subscriptions.id, s.id));
    await setOrder(order.id, { status: 'delivered', deliveredAt: now });
    expect(await settleCycle(deps, tenant, s.id)).toBeNull();
    expect(await nextOf(s.id)).toBeNull();
  });

  it('the daily run settles waiting cycles first, then raises what is due', async () => {
    const { s, order } = await paidCycle();
    await setOrder(order.id, { status: 'out_for_delivery', outForDeliveryAt: new Date('2026-11-26T04:30:00Z') });
    day('2026-11-29');
    expect(await raiseDueCharges(deps, tenant, { sleep: async () => {} })).toEqual({ raised: 1, skipped: 0, failed: 0 });
    expect(await db.select().from(orders)).toHaveLength(2);
    expect(await nextOf(s.id)).toBeNull();
  });
});

describe('review fixes', () => {
  it('a settle that lands on today raises the order straight away, not next morning (wide window)', async () => {
    const { s, order } = await paidCycle();
    await db.update(tenants).set({ deliveryDaysMax: 8 }); // weekly: next = anchor + 7 - 8 = yesterday → today
    const [partner] = await db.insert(deliveryPartners).values({ tenantId: 'test', name: 'Ravi', phone: '919800000000' } as any).returning();
    await updateStatus(deps, tenant, order.id, 'assigned', { partnerId: partner!.id });
    day('2026-11-26');
    await updateStatus(deps, tenant, order.id, 'out_for_delivery');
    await vi.waitFor(async () => expect(await db.select().from(orders)).toHaveLength(2));
    expect(await nextOf(s.id)).toBeNull();
  });

  it('a charge whose result webhook was lost is re-checked by the daily run, then the cycle goes on', async () => {
    const { s, payment, order } = await raisedCharge(db, deps, tenant, pay, wa); // charge day 24 Nov
    pay.charges.set(payment.providerRef, 'SUCCESS');
    day('2026-11-24');
    await raiseDueCharges(deps, tenant, { sleep: async () => {} });
    expect((await db.select().from(payments).where(eq(payments.id, payment.id)))[0]!.status).toBe('created');
    day('2026-11-25');
    await raiseDueCharges(deps, tenant, { sleep: async () => {} });
    expect((await db.select().from(payments).where(eq(payments.id, payment.id)))[0]!.status).toBe('paid');
    expect((await db.select().from(orders).where(eq(orders.id, order.id)))[0]!.status).toBe('confirmed');
    expect(await nextOf(s.id)).toBeNull(); // paid, waiting for delivery
  });

  it('skip after the charge was collected does not end the cycle', async () => {
    const { s, c, payment } = await paidCycle();
    await skipCharge(deps, tenant, c as any, payment.providerRef);
    expect(await nextOf(s.id)).toBeNull();
  });
});
