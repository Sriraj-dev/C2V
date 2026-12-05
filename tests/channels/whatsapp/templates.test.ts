import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allTemplates, ensureTemplate, subscriptionTemplates } from '../../../src/channels/whatsapp/templates.js';
import type { TenantConfig } from '../../../src/tenants/types.js';

const tenant = { id: 't', wabaId: 'W1', waTokenEnv: 'TPL_TEST_TOKEN' } as TenantConfig;
const env = { GRAPH_API_VERSION: 'v23.0' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => vi.stubEnv('TPL_TEST_TOKEN', 'tok'));
afterEach(() => vi.unstubAllEnvs());

describe('subscription templates', () => {
  it('upcoming charge has two body params and one Skip quick reply', () => {
    const [up, failed] = subscriptionTemplates();
    expect(up!.name).toBe('subscription_upcoming_charge');
    expect(JSON.stringify(up!.components)).toContain('{{2}}');
    expect(up!.components.find((c) => c.type === 'BUTTONS')).toEqual({ type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Skip this delivery' }] });
    expect(failed!.name).toBe('subscription_charge_failed');
  });

  it('returns the existing status without creating', async () => {
    const f = vi.fn(async () => json({ data: [{ name: 'subscription_charge_failed', language: 'en', status: 'APPROVED' }] }));
    const r = await ensureTemplate(env, tenant, subscriptionTemplates()[1]!, f as unknown as typeof fetch);
    expect(r).toEqual({ created: false, status: 'APPROVED' });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('creates when absent', async () => {
    const f = vi.fn(async (_u: string, init?: RequestInit) =>
      init?.method === 'POST' ? json({ id: '1', status: 'PENDING' }) : json({ data: [] }),
    );
    const r = await ensureTemplate(env, tenant, subscriptionTemplates()[0]!, f as unknown as typeof fetch);
    expect(r).toEqual({ created: true, status: 'PENDING' });
    const [url, init] = f.mock.calls[1]!;
    expect(url).toBe('https://graph.facebook.com/v23.0/W1/message_templates');
    expect(JSON.parse(init!.body as string)).toMatchObject({ name: 'subscription_upcoming_charge', category: 'UTILITY', language: 'en' });
  });

  it('throws on create failure', async () => {
    const f = vi.fn(async (_u: string, init?: RequestInit) =>
      init?.method === 'POST' ? json({ error: { message: 'bad' } }, 400) : json({ data: [] }),
    );
    await expect(ensureTemplate(env, tenant, subscriptionTemplates()[0]!, f as unknown as typeof fetch)).rejects.toThrow(/HTTP 400: bad/);
  });
});

const FOOTER = { type: 'FOOTER', text: 'Organic Nutri Farm' };
const body = (name: string) =>
  (allTemplates().find((t) => t.name === name)!.components.find((c) => c.type === 'BODY') as { text: string; example: { body_text: string[][] } });

describe('template wording (spec §11)', () => {
  it('has the eight templates, each with a header and the farm footer', () => {
    const all = allTemplates();
    expect(all.map((t) => `${t.name}/${t.language}`).sort()).toEqual([
      'order_delivered/en',
      'order_ready_for_pickup/en',
      'order_refunded/en',
      'out_for_delivery_template/en_US',
      'subscription_charge_failed/en',
      'subscription_order_confirmed/en',
      'subscription_skipped_farm_closed/en',
      'subscription_upcoming_charge/en',
    ]);
    for (const t of all) {
      const header = t.components.find((c) => c.type === 'HEADER') as { format: string; text: string };
      expect(header.format).toBe('TEXT');
      expect(header.text).not.toMatch(/\p{Extended_Pictographic}|\*|\n/u);
      expect(t.components).toContainEqual(FOOTER);
      const b = body(t.name);
      const vars = b.text.match(/\{\{\d\}\}/g) ?? [];
      expect(b.example.body_text[0]).toHaveLength(vars.length);
      expect(b.text).not.toMatch(/^\{\{|\}\}$/);
    }
  });

  it('uses the approved bodies', () => {
    expect(body('subscription_upcoming_charge').text).toBe(
      'Your next egg delivery is coming up!\n\n💰 *₹{{1}}* will be collected tomorrow via UPI AutoPay.\n🚚 Your eggs will reach you within *{{2}}* after that.\n\nNot needed this time? Tap *Skip this delivery* below.',
    );
    expect(body('subscription_order_confirmed').text).toBe(
      "Thank you! *₹{{1}}* was collected for your egg subscription.\n\n📦 Your order *{{2}}* is confirmed.\n🚚 It will reach you within *{{3}}*.\n\nWe'll message you when it's on the way.",
    );
    expect(body('subscription_charge_failed').text).toBe(
      "We couldn't collect the payment for your next egg delivery, so this delivery is *skipped*.\n\nYour subscription stays active.\n📅 Next delivery: around *{{1}}*.\n\nNo action is needed from you.",
    );
    expect(body('subscription_skipped_farm_closed').text).toBe(
      "Our farm is currently closed, so this delivery is *skipped* and you won't be charged.\n\nYour subscription stays active.\n📅 Next delivery: around *{{1}}*.\n\nThank you for understanding 🙏",
    );
    expect(body('out_for_delivery_template').text).toBe(
      '🚚 Your order *{{1}}* is out for delivery and will reach you *today*.\n\nThank you for ordering with us!',
    );
    expect(body('order_delivered').text).toBe(
      "✅ Your order *{{1}}* has been delivered.\n\nEnjoy your fresh eggs! If anything isn't right, tap *Help* in the menu.",
    );
    expect(body('order_refunded').text).toBe(
      'Your order *{{1}}* has been refunded.\n\n💰 *₹{{2}}* will reach your original payment method within *5–7 working days*.\n\nIf you have any questions, tap *Help* in the menu.',
    );
    expect(body('order_ready_for_pickup').text).toBe(
      '🏬 Your order *{{1}}* is ready for pickup at *{{2}}*.\n\nPlease show this message when you collect it. If you need help, tap *Help* in the menu.',
    );
  });
});

describe('ensureTemplate update', () => {
  const def = () => allTemplates().find((t) => t.name === 'order_delivered')!;
  const remote = (components: unknown) => json({ data: [{ id: '77', name: 'order_delivered', language: 'en', status: 'APPROVED', components }] });

  it('edits an existing template whose wording differs', async () => {
    const f = vi.fn(async (_u: string, init?: RequestInit) =>
      init?.method === 'POST' ? json({ success: true }) : remote([{ type: 'BODY', text: 'Your order {{1}} has been delivered.' }]),
    );
    const r = await ensureTemplate(env, tenant, def(), f as unknown as typeof fetch, { update: true });
    expect(r).toEqual({ created: false, updated: true, status: 'PENDING' });
    const [url, init] = f.mock.calls[1]!;
    expect(url).toBe('https://graph.facebook.com/v23.0/77');
    expect(JSON.parse(init!.body as string)).toEqual({ components: def().components });
  });

  it('leaves a template alone when the wording already matches', async () => {
    const f = vi.fn(async () => remote(def().components));
    const r = await ensureTemplate(env, tenant, def(), f as unknown as typeof fetch, { update: true });
    expect(r).toEqual({ created: false, status: 'APPROVED' });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('does not edit without update', async () => {
    const f = vi.fn(async () => remote([{ type: 'BODY', text: 'old' }]));
    const r = await ensureTemplate(env, tenant, def(), f as unknown as typeof fetch);
    expect(r).toEqual({ created: false, status: 'APPROVED' });
    expect(f).toHaveBeenCalledTimes(1);
  });
});
