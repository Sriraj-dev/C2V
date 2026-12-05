import type { Env } from '../../config/env.js';
import type { TenantConfig } from '../../tenants/types.js';
import { FlowPublishError, graph, tokenFor } from './flows.js';

export const UPCOMING_CHARGE_TEMPLATE = 'subscription_upcoming_charge';
export const CHARGE_FAILED_TEMPLATE = 'subscription_charge_failed';
/** Sent when a subscription charge is collected and its order confirmed (backlog #21). */
export const SUB_ORDER_CONFIRMED_TEMPLATE = 'subscription_order_confirmed';
/** Sent instead of the upcoming-charge message when the farm is closed and that delivery is skipped (backlog #28). */
export const FARM_CLOSED_SKIP_TEMPLATE = 'subscription_skipped_farm_closed';
export const SUBSCRIPTION_TEMPLATE_LANG = 'en';
/** Delivered notification: {{1}} order code. */
export const DELIVERED_TEMPLATE = 'order_delivered';
export const DELIVERED_TEMPLATE_LANG = 'en';
/** Out-for-delivery notification (backlog #17): {{1}} order code. */
export const OUT_FOR_DELIVERY_TEMPLATE = 'out_for_delivery_template';
export const OUT_FOR_DELIVERY_TEMPLATE_LANG = 'en_US';
/** Refund notification (backlog #33, approved 2026-12-05): {{1}} order code, {{2}} amount in rupees. */
/** Backlog #38: sent instead of the out-for-delivery template when a pickup order is marked ready. */
export const READY_FOR_PICKUP_TEMPLATE = 'order_ready_for_pickup';
export const READY_FOR_PICKUP_TEMPLATE_LANG = 'en';
export const REFUNDED_TEMPLATE = 'order_refunded';
export const REFUNDED_TEMPLATE_LANG = 'en';

export interface TemplateDef {
  name: string;
  language: string;
  category: 'UTILITY';
  components: Record<string, unknown>[];
}

const FOOTER = { type: 'FOOTER', text: 'Organic Nutri Farm' };
const header = (text: string) => ({ type: 'HEADER', format: 'TEXT', text });
const bodyOf = (text: string, example: string[]) => ({ type: 'BODY', text, example: { body_text: [example] } });
const def = (name: string, language: string, components: Record<string, unknown>[]): TemplateDef => ({
  name,
  language,
  category: 'UTILITY',
  components,
});

/** Subscription templates, wording from spec §11 (edited in place 2026-12-05). */
export function subscriptionTemplates(): TemplateDef[] {
  const L = SUBSCRIPTION_TEMPLATE_LANG;
  return [
    def(UPCOMING_CHARGE_TEMPLATE, L, [
      header('Upcoming delivery'),
      bodyOf(
        'Your next egg delivery is coming up!\n\n💰 *₹{{1}}* will be collected tomorrow via UPI AutoPay.\n🚚 Your eggs will reach you within *{{2}}* after that.\n\nNot needed this time? Tap *Skip this delivery* below.',
        ['258', '3–4 days'],
      ),
      FOOTER,
      { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Skip this delivery' }] },
    ]),
    def(CHARGE_FAILED_TEMPLATE, L, [
      header('Payment not collected'),
      bodyOf(
        "We couldn't collect the payment for your next egg delivery, so this delivery is *skipped*.\n\nYour subscription stays active.\n📅 Next delivery: around *{{1}}*.\n\nNo action is needed from you.",
        ['Thu, 24 Dec'],
      ),
      FOOTER,
    ]),
    def(SUB_ORDER_CONFIRMED_TEMPLATE, L, [
      header('Payment received'),
      bodyOf(
        "Thank you! *₹{{1}}* was collected for your egg subscription.\n\n📦 Your order *{{2}}* is confirmed.\n🚚 It will reach you within *{{3}}*.\n\nWe'll message you when it's on the way.",
        ['258', 'NF-7K3QX9', '3–4 days'],
      ),
      FOOTER,
    ]),
    def(FARM_CLOSED_SKIP_TEMPLATE, L, [
      header('Sorry for the inconvenience'),
      bodyOf(
        "Our farm is currently closed, so this delivery is *skipped* and you won't be charged.\n\nYour subscription stays active.\n📅 Next delivery: around *{{1}}*.\n\nThank you for understanding 🙏",
        ['Thu, 24 Dec'],
      ),
      FOOTER,
    ]),
  ];
}

/** Order status templates (out for delivery, delivered), wording from spec §11. */
export function orderStatusTemplates(): TemplateDef[] {
  return [
    def(OUT_FOR_DELIVERY_TEMPLATE, OUT_FOR_DELIVERY_TEMPLATE_LANG, [
      header('On the way'),
      bodyOf('🚚 Your order *{{1}}* is out for delivery and will reach you *today*.\n\nThank you for ordering with us!', ['NF-7K3QX9']),
      FOOTER,
    ]),
    def(DELIVERED_TEMPLATE, DELIVERED_TEMPLATE_LANG, [
      header('Delivered'),
      bodyOf("✅ Your order *{{1}}* has been delivered.\n\nEnjoy your fresh eggs! If anything isn't right, tap *Help* in the menu.", ['NF-7K3QX9']),
      FOOTER,
    ]),
  ];
}

/** Refund template. 5–7 working days is Cashfree's standard refund time to the original payment method. */
export function refundTemplates(): TemplateDef[] {
  return [
    def(REFUNDED_TEMPLATE, REFUNDED_TEMPLATE_LANG, [
      header('Refund processed'),
      bodyOf(
        'Your order *{{1}}* has been refunded.\n\n💰 *₹{{2}}* will reach your original payment method within *5–7 working days*.\n\nIf you have any questions, tap *Help* in the menu.',
        ['NF-7K3QX9', '270'],
      ),
      FOOTER,
    ]),
  ];
}

export function pickupTemplates(): TemplateDef[] {
  return [
    def(READY_FOR_PICKUP_TEMPLATE, READY_FOR_PICKUP_TEMPLATE_LANG, [
      header('Ready for pickup'),
      bodyOf(
        '🏬 Your order *{{1}}* is ready for pickup at *{{2}}*.\n\nPlease show this message when you collect it. If you need help, tap *Help* in the menu.',
        ['NF-7K3QX9', 'Organic Mela, Stall 12'],
      ),
      FOOTER,
    ]),
  ];
}

export function allTemplates(): TemplateDef[] {
  return [...subscriptionTemplates(), ...orderStatusTemplates(), ...refundTemplates(), ...pickupTemplates()];
}

type Component = { type?: string; text?: string; buttons?: { text?: string }[] };
/** The wording a customer sees (header, body, footer, button texts), to compare a stored template with a definition. */
function wording(components: unknown): string {
  const list = Array.isArray(components) ? (components as Component[]) : [];
  return JSON.stringify(
    ['HEADER', 'BODY', 'FOOTER', 'BUTTONS'].map((type) => {
      const c = list.find((x) => x.type?.toUpperCase() === type);
      return c ? [c.text ?? null, (c.buttons ?? []).map((b) => b.text ?? null)] : null;
    }),
  );
}

/**
 * Creates the template on the tenant's WABA unless one with that name and language exists; returns its status.
 * With `update`, an existing template whose wording differs is edited in place (`POST /{template-id}`); Meta
 * re-reviews it, so the status becomes PENDING.
 */
export async function ensureTemplate(
  env: Pick<Env, 'GRAPH_API_VERSION'>,
  tenant: TenantConfig,
  def: TemplateDef,
  fetchImpl: typeof fetch = fetch,
  opts: { update?: boolean } = {},
): Promise<{ created: boolean; updated?: boolean; status: string }> {
  const root = `https://graph.facebook.com/${env.GRAPH_API_VERSION}`;
  const base = `${root}/${tenant.wabaId}/message_templates`;
  const headers = { Authorization: `Bearer ${tokenFor(tenant)}`, 'Content-Type': 'application/json' };
  const list = await graph(`${base}?name=${encodeURIComponent(def.name)}&fields=id,name,language,status,components`, { headers }, fetchImpl);
  if (!list.ok) throw new FlowPublishError(`Template lookup failed: HTTP ${list.status}`);
  type Row = { id?: string; name?: string; language?: string; status?: string; components?: unknown };
  const rows = Array.isArray(list.json.data) ? (list.json.data as Row[]) : [];
  const found = rows.find((r) => r.name === def.name && r.language === def.language);
  if (found) {
    if (!opts.update || !found.id || wording(found.components) === wording(def.components)) {
      return { created: false, status: found.status ?? 'UNKNOWN' };
    }
    const res = await graph(`${root}/${found.id}`, { method: 'POST', headers, body: JSON.stringify({ components: def.components }) }, fetchImpl);
    if (!res.ok) {
      const err = res.json.error as { message?: string; error_user_msg?: string } | undefined;
      throw new FlowPublishError(`Template edit failed: HTTP ${res.status}: ${err?.error_user_msg ?? err?.message ?? 'unknown error'}`);
    }
    return { created: false, updated: true, status: 'PENDING' };
  }
  const res = await graph(base, { method: 'POST', headers, body: JSON.stringify(def) }, fetchImpl);
  if (!res.ok) {
    const err = res.json.error as { message?: string; error_user_msg?: string } | undefined;
    throw new FlowPublishError(`Template create failed: HTTP ${res.status}: ${err?.error_user_msg ?? err?.message ?? 'unknown error'}`);
  }
  return { created: true, status: typeof res.json.status === 'string' ? res.json.status : 'PENDING' };
}
