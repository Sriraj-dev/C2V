import { beforeEach, describe, expect, it } from 'vitest';
import { sendOrderFlow } from '../../src/bot/order-flow-handler.js';
import { decodeOrderFlowToken, NO_BANNER_IMAGE } from '../../src/channels/whatsapp/flows.js';
import type { Db } from '../../src/db/client.js';
import { pincodes, productImages } from '../../src/db/schema.js';
import type { AppDeps } from '../../src/deps.js';
import { FakeWhatsAppSender, testDeps } from '../helpers/fakes.js';
import { setOrderFormImage } from '../../src/tenants/settings-repo.js';
import { createTestDb, seedCustomer, seedProduct, seedTenantRow, testTenant } from '../helpers/test-db.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
let db: Db;
let wa: FakeWhatsAppSender;
let deps: AppDeps;
beforeEach(async () => {
  db = await createTestDb();
  await seedTenantRow(db, 'test');
  wa = new FakeWhatsAppSender();
  deps = testDeps({ db, whatsapp: wa });
});

describe('sendOrderFlow', () => {
  it('sends the flow with live products, prefill and a decodable token', async () => {
    const p1 = await seedProduct(db, 'test', { name: 'White Eggs – 6 pack', pricePaise: 9000, sortOrder: 1 });
    await seedProduct(db, 'test', { name: 'White Eggs – 12 pack', pricePaise: 16800, sortOrder: 2 });
    const customer = await seedCustomer(db, 'test', {
      waId: '919811112222',
      defaultAddress: { name: 'Asha', line1: '12 MG Rd', pincode: '560034' },
    });
    const tenant = testTenant();
    await sendOrderFlow(deps, tenant, customer);
    expect(wa.sent).toHaveLength(1);
    const params = (wa.sent[0]!.message as any).interactive.action.parameters;
    expect(params.flow_id).toBe(tenant.flows.orderFlowId);
    expect(params.flow_cta).toBe('Order now');
    expect((wa.sent[0]!.message as any).interactive.header).toEqual({ type: 'text', text: '🛒 Order fresh eggs' });
    expect((wa.sent[0]!.message as any).interactive.footer.text).toContain('UPI');
    expect(params.flow_token.startsWith(`order:${customer.id}:`)).toBe(true);
    expect(decodeOrderFlowToken(params.flow_token)?.slotMap['1']).toBe(p1.id);
    const { screen, data } = params.flow_action_payload;
    expect(screen).toBe('PRODUCTS');
    expect(data.name_1).toBe('White Eggs – 6 pack');
    expect(data.p_1[0].image).toBeUndefined();
    expect(data.show_2).toBe(true);
    expect(data.show_3).toBe(false);
    expect(data.prefill_name).toBe('Asha');
    expect(data.prefill_pincode).toBe('560034');
    expect(data.prefill_landmark).toBe('');
  });

  it('the intro lists the active pincodes\' area names (backlog #24)', async () => {
    await seedProduct(db, 'test');
    await db.insert(pincodes).values([
      { tenantId: 'test', pincode: '560102', deliveryWeekday: 3, areaName: 'HSR Layout' },
      { tenantId: 'test', pincode: '560034', deliveryWeekday: 3, areaName: 'Koramangala' },
      { tenantId: 'test', pincode: '560095', deliveryWeekday: 3, areaName: 'Koramangala' },
      { tenantId: 'test', pincode: '560066', deliveryWeekday: 3, areaName: 'Whitefield', active: false },
      { tenantId: 'test', pincode: '560038', deliveryWeekday: 3, areaName: null },
    ]);
    const customer = await seedCustomer(db, 'test', { waId: '919811112222' });
    await sendOrderFlow(deps, testTenant(), customer);
    expect((wa.sent[0]!.message as any).interactive.body.text).toContain('*We deliver to:*\nHSR Layout and Koramangala');
  });

  it('sends the order form banner when set, hides it otherwise (backlog #29)', async () => {
    await seedProduct(db, 'test');
    const customer = await seedCustomer(db, 'test', { waId: '919811112222' });
    await sendOrderFlow(deps, testTenant(), customer);
    await setOrderFormImage(db, 'test', 'QkFOTkVS');
    await sendOrderFlow(deps, testTenant(), customer);
    const data = (i: number) => (wa.sent[i]!.message as any).interactive.action.parameters.flow_action_payload.data;
    expect(data(0).show_banner).toBe(false);
    expect(data(0).banner).toBe(NO_BANNER_IMAGE);
    expect(data(1)).toMatchObject({ show_banner: true, banner: 'QkFOTkVS' });
  });

  it('sends each product\'s picture when set (backlog #42)', async () => {
    const p1 = await seedProduct(db, 'test', { sortOrder: 1 });
    await seedProduct(db, 'test', { sortOrder: 2 });
    await db.insert(productImages).values({ productId: p1.id, tenantId: 'test', imageB64: 'PIC1' });
    await sendOrderFlow(deps, testTenant(), await seedCustomer(db, 'test', { waId: '919811112222' }));
    const data = (wa.sent[0]!.message as any).interactive.action.parameters.flow_action_payload.data;
    expect(data.p_1[0].image).toBe('PIC1');
    expect(data.p_2[0].image).toBeUndefined();
  });

  it('sends a draft order flow in draft mode, a published one without mode', async () => {
    await seedProduct(db, 'test');
    const customer = await seedCustomer(db, 'test', { waId: '919811112222' });
    await sendOrderFlow(deps, testTenant({ flows: { orderFlowId: 'flow-order', orderFlowDraft: true, subscribeFlowId: '' } }), customer);
    await sendOrderFlow(deps, testTenant(), customer);
    expect((wa.sent[0]!.message as any).interactive.action.parameters.mode).toBe('draft');
    expect((wa.sent[1]!.message as any).interactive.action.parameters.mode).toBeUndefined();
  });

  it('falls back to the menu when orderFlowId is empty', async () => {
    await seedProduct(db, 'test');
    const customer = await seedCustomer(db, 'test', { waId: '919811112222' });
    await sendOrderFlow(deps, testTenant({ flows: { orderFlowId: '', subscribeFlowId: '' } }), customer);
    expect(wa.sent).toHaveLength(1);
    expect((wa.sent[0]!.message as any).interactive.type).toBe('list');
  });

  it('falls back to the menu when there are no active products', async () => {
    const customer = await seedCustomer(db, 'test', { waId: '919811112222' });
    await sendOrderFlow(deps, testTenant(), customer);
    expect((wa.sent[0]!.message as any).interactive.type).toBe('list');
  });

  it('falls back to the menu when there are more than 8 products', async () => {
    for (let i = 0; i < 9; i++) await seedProduct(db, 'test');
    const customer = await seedCustomer(db, 'test', { waId: '919811112222' });
    await sendOrderFlow(deps, testTenant(), customer);
    expect((wa.sent[0]!.message as any).interactive.type).toBe('list');
  });

  it('prefills the name from the profile name when no saved address', async () => {
    await seedProduct(db, 'test');
    const customer = await seedCustomer(db, 'test', { waId: '919811112222', profileName: 'Ravi' });
    await sendOrderFlow(deps, testTenant(), customer);
    const data = (wa.sent[0]!.message as any).interactive.action.parameters.flow_action_payload.data;
    expect(data.prefill_name).toBe('Ravi');
    expect(data.prefill_line1).toBe('');
  });
});
