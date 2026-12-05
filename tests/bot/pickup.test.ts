/* eslint-disable @typescript-eslint/no-explicit-any */
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { onOrderFlowSubmit, sendOrderFlow } from '../../src/bot/order-flow-handler.js';
import { encodeOrderFlowToken } from '../../src/channels/whatsapp/flows.js';
import type { InboundMessage } from '../../src/channels/whatsapp/parse.js';
import type { Customer } from '../../src/customers/customer-repo.js';
import type { Db } from '../../src/db/client.js';
import { customers, orders, pickupPoints } from '../../src/db/schema.js';
import type { AppDeps } from '../../src/deps.js';
import { confirmPaidOrder } from '../../src/orders/checkout.js';
import { FakePaymentProvider, FakeWhatsAppSender, testDeps } from '../helpers/fakes.js';
import { createTestDb, seedCustomer, seedPincode, seedProduct, seedTenantRow, testTenant } from '../helpers/test-db.js';

// Backlog #38: pick up from store (one-time orders only).
let db: Db;
let wa: FakeWhatsAppSender;
let pay: FakePaymentProvider;
let deps: AppDeps;
const tenant = testTenant();
const now = new Date('2026-11-12T06:00:00Z');

beforeEach(async () => {
  db = await createTestDb();
  await seedTenantRow(db, 'test', { deliveryFeePaise: 3000, minOrderPaise: 9000 });
  await seedPincode(db, 'test', '560035', 3);
  wa = new FakeWhatsAppSender();
  pay = new FakePaymentProvider();
  deps = testDeps({ db, whatsapp: wa, payments: pay, now: () => now });
});

type Submit = Extract<InboundMessage, { kind: 'flow_submit' }>;
const submit = (c: Customer, slotMap: Record<string, string>, response: Record<string, unknown>): Submit =>
  ({ kind: 'flow_submit', flowToken: encodeOrderFlowToken(c.id, slotMap), response, phoneNumberId: 'p', waMessageId: 'w', timestamp: 0, from: { waId: c.waId, bsuid: c.bsuid, profileName: null }, raw: {} }) as Submit;
const msgs = () => wa.sent.map((s) => s.message as any);
const savedAddress = { name: 'Asha', line1: '12', apartment: 'MG Rd', pincode: '560035' };

async function setup() {
  const p6 = await seedProduct(db, 'test', { name: '6 pack', pricePaise: 9000 });
  const c = await seedCustomer(db, 'test', { waId: '919811112222', defaultAddress: savedAddress } as any);
  const [mela] = await db
    .insert(pickupPoints)
    .values({ tenantId: 'test', name: 'Organic Mela', description: 'Stall 12, Jayanagar', mapsUrl: 'https://maps.google.com/?q=12.93,77.58', latitude: 12.93, longitude: 77.58 })
    .returning();
  return { c, slotMap: { '1': p6.id }, mela: mela! };
}

describe('order form data', () => {
  it('lists the pickup points (title, description) and an Open in Maps line per link', async () => {
    const { c, mela } = await setup();
    await db.insert(pickupPoints).values({ tenantId: 'test', name: 'Farm gate', description: 'Hosur Rd' });
    await sendOrderFlow(deps, tenant, c);
    const data = msgs()[0].interactive.action.parameters.flow_action_payload.data;
    expect(data.has_pickup).toBe(true);
    expect(data.stores).toEqual([
      { id: mela.id, title: 'Organic Mela', description: 'Stall 12, Jayanagar' },
      { id: expect.any(String), title: 'Farm gate', description: 'Hosur Rd' },
    ]);
    expect(data.stores_info).toBe('*Organic Mela*: [Open in Maps](https://maps.google.com/?q=12.93,77.58)');
  });

  it('no pickup points: the tick box is hidden and the hidden parts get placeholders', async () => {
    const p = await seedProduct(db, 'test');
    void p;
    await sendOrderFlow(deps, tenant, await seedCustomer(db, 'test', { waId: '919811112222' }));
    const data = msgs()[0].interactive.action.parameters.flow_action_payload.data;
    expect(data.has_pickup).toBe(false);
    expect(data.stores).toEqual([{ id: 'none', title: '-' }]);
    expect(data.stores_info).toBe('-');
  });
});

describe('pickup order submit', () => {
  it('no delivery fee, no pincode check, keeps a snapshot of the point, leaves the saved address alone', async () => {
    const { c, slotMap, mela } = await setup();
    await onOrderFlowSubmit(deps, tenant, c, submit(c, slotMap, { qty_1: '1', name: ' Asha ', pickup: true, store: mela.id }));
    const [o] = await db.select().from(orders);
    expect(o).toMatchObject({
      status: 'payment_pending',
      pincode: null,
      deliveryFeePaise: 0,
      totalPaise: 9000,
      address: { name: 'Asha', line1: '', pincode: '' },
      pickup: { id: mela.id, name: 'Organic Mela', description: 'Stall 12, Jayanagar', mapsUrl: 'https://maps.google.com/?q=12.93,77.58', latitude: 12.93, longitude: 77.58 },
      location: null,
    });
    expect((await db.select().from(customers).where(eq(customers.id, c.id)))[0]!.defaultAddress).toEqual(savedAddress);
    const body = msgs()[0].interactive.body.text as string;
    expect(body).toContain('🏬 Pickup at *Organic Mela*: ready within *3–4 days*');
    expect(body).toContain('*Total: ₹90*');
  });

  it('the minimum order still applies', async () => {
    const { c, mela } = await setup();
    const cheap = await seedProduct(db, 'test', { name: 'Single', pricePaise: 1000 });
    await onOrderFlowSubmit(deps, tenant, c, submit(c, { '1': cheap.id }, { qty_1: '1', name: 'Asha', pickup: true, store: mela.id }));
    expect(msgs()[0].text.body).toBe(tenant.copy.belowMinimum('₹90'));
    expect(await db.select().from(orders)).toHaveLength(0);
  });

  it("a deleted or another tenant's point is refused; a missing name is an invalid address", async () => {
    const { c, slotMap } = await setup();
    await onOrderFlowSubmit(deps, tenant, c, submit(c, slotMap, { qty_1: '1', name: 'Asha', pickup: true, store: '00000000-0000-4000-8000-000000000000' }));
    await onOrderFlowSubmit(deps, tenant, c, submit(c, slotMap, { qty_1: '1', name: 'Asha', pickup: 'true', store: 'none' }));
    await onOrderFlowSubmit(deps, tenant, c, submit(c, slotMap, { qty_1: '1', name: ' ', pickup: true, store: 'x' }));
    expect(msgs().map((m) => m.text.body)).toEqual([tenant.copy.pickupUnavailable(), tenant.copy.pickupUnavailable(), tenant.copy.invalidAddress()]);
    expect(await db.select().from(orders)).toHaveLength(0);
  });

  it("the new form's fulfilment: 'pickup' works like the tick box", async () => {
    const { c, slotMap, mela } = await setup();
    await onOrderFlowSubmit(deps, tenant, c, submit(c, slotMap, { qty_1: '1', name: 'Asha', fulfilment: 'pickup', store: mela.id }));
    expect((await db.select().from(orders))[0]).toMatchObject({ deliveryFeePaise: 0, pickup: { id: mela.id } });
  });

  it('pickup false is a normal delivery order', async () => {
    const { c, slotMap } = await setup();
    await onOrderFlowSubmit(deps, tenant, c, submit(c, slotMap, { qty_1: '1', pickup: false, ...savedAddress }));
    expect((await db.select().from(orders))[0]).toMatchObject({ pincode: '560035', deliveryFeePaise: 3000, pickup: null });
  });
});

describe('pickup order paid', () => {
  it('confirmation says ready for pickup, then a location pin; no location request', async () => {
    const { c, slotMap } = await setup();
    await onOrderFlowSubmit(deps, tenant, c, submit(c, slotMap, { qty_1: '1', name: 'Asha', pickup: true, store: (await db.select().from(pickupPoints))[0]!.id }));
    const [o] = await db.select().from(orders);
    wa.sent.length = 0;
    pay.setLink(o!.id, 'PAID', 9000);
    expect(await confirmPaidOrder(deps, tenant, o!.id)).toBe('confirmed');
    expect(msgs()[0].text.body).toBe(tenant.copy.orderConfirmed({ orderCode: o!.orderCode, window: '3–4 days', pickup: 'Organic Mela' }));
    expect(msgs()[1]).toMatchObject({ type: 'location', location: { latitude: 12.93, longitude: 77.58, name: 'Organic Mela', address: 'Stall 12, Jayanagar' } });
    expect(msgs()).toHaveLength(2);
  });

  it('no coordinates: just the confirmation', async () => {
    const { c, slotMap, mela } = await setup();
    await db.update(pickupPoints).set({ latitude: null, longitude: null }).where(eq(pickupPoints.id, mela.id));
    await onOrderFlowSubmit(deps, tenant, c, submit(c, slotMap, { qty_1: '1', name: 'Asha', pickup: true, store: mela.id }));
    const [o] = await db.select().from(orders);
    wa.sent.length = 0;
    pay.setLink(o!.id, 'PAID', 9000);
    await confirmPaidOrder(deps, tenant, o!.id);
    expect(msgs()).toHaveLength(1);
  });
});

describe('pickup order status', () => {
  async function confirmedPickup() {
    const { c, slotMap, mela } = await setup();
    await onOrderFlowSubmit(deps, tenant, c, submit(c, slotMap, { qty_1: '1', name: 'Asha', pickup: true, store: mela.id }));
    const [o] = await db.select().from(orders);
    pay.setLink(o!.id, 'PAID', 9000);
    await confirmPaidOrder(deps, tenant, o!.id);
    wa.sent.length = 0;
    return o!;
  }

  it('confirmed → ready (out_for_delivery) sends order_ready_for_pickup; then delivered as usual', async () => {
    const { updateStatus } = await import('../../src/orders/order-status.js');
    const o = await confirmedPickup();
    expect((await updateStatus(deps, tenant, o.id, 'out_for_delivery')).notified).toBe(true);
    expect(msgs()[0]).toMatchObject({
      type: 'template',
      template: { name: 'order_ready_for_pickup', language: { code: 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: o.orderCode }, { type: 'text', text: 'Organic Mela' }] }] },
    });
    await updateStatus(deps, tenant, o.id, 'delivered');
    expect(msgs()[1].template.name).toBe('order_delivered');
  });

  it('My Orders says Ready for pickup at the point (backlog #38)', async () => {
    const { updateStatus } = await import('../../src/orders/order-status.js');
    const { sendMyOrders } = await import('../../src/bot/my-orders.js');
    const o = await confirmedPickup();
    await updateStatus(deps, tenant, o.id, 'out_for_delivery');
    wa.sent.length = 0;
    const [c] = await db.select().from(customers);
    await sendMyOrders(deps, tenant, c as any);
    expect(JSON.stringify(msgs()[0])).toContain('Status: Ready for pickup at Organic Mela');
  });

  it('a pickup order cannot be given a delivery partner', async () => {
    const { updateStatus, InvalidTransitionError } = await import('../../src/orders/order-status.js');
    const o = await confirmedPickup();
    await expect(updateStatus(deps, tenant, o.id, 'assigned', { partnerId: '00000000-0000-4000-8000-000000000000' })).rejects.toBeInstanceOf(InvalidTransitionError);
  });
});
