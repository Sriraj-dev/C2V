import type { Env } from '../../config/env.js';
import type { Product } from '../../catalog/catalog-repo.js';
import type { Address } from '../../customers/customer-repo.js';
import { formatPaise, subscriptionUnitPaise } from '../../domain/money.js';
import type { TenantConfig } from '../../tenants/types.js';

export const MAX_PRODUCT_SLOTS = 8;
const FLOW_JSON_VERSION = '7.3';
const REQUEST_TIMEOUT_MS = 10_000;

const slots = Array.from({ length: MAX_PRODUCT_SLOTS }, (_, i) => i + 1);
const PREFILL_KEYS = ['name', 'line1', 'apartment', 'landmark', 'pincode', 'phone'] as const;
const PREFILL_EXAMPLES: Record<(typeof PREFILL_KEYS)[number], string> = {
  name: 'Example',
  line1: 'Example',
  apartment: 'Example',
  landmark: 'Example',
  pincode: '560034',
  phone: '9876543210',
};
/** 1x1 transparent PNG: the Image src when no banner is set (the Image is then hidden). */
export const NO_BANNER_IMAGE =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
/** Backlog #42: the picker only shows once a product is ticked, so it starts at 1 (no 0). */
const QTY_OPTIONS = Array.from({ length: 10 }, (_, i) => ({ id: String(i + 1), title: String(i + 1) }));
/** Meta caps a CheckboxGroup label (the product name heading) at 30 characters. */
const PRODUCT_LABEL_MAX = 30;
const PICK_KEYS = slots.map((i) => `sel_${i}`);
const pickAction = {
  type: 'object',
  properties: {
    name: { const: 'update_data' },
    payload: { type: 'object', properties: Object.fromEntries(PICK_KEYS.map((k) => [k, { type: 'boolean' }])) },
  },
};
/** One product as a one-option tick list: price as the title, its picture, and a flag that shows its quantity picker. */
const productOptionSchema = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      title: { type: 'string' },
      description: { type: 'string' },
      image: { type: 'string' },
      'alt-text': { type: 'string' },
      'on-select-action': pickAction,
      'on-unselect-action': pickAction,
    },
  },
};

export const SUBSCRIPTION_FREQUENCIES = [
  { id: 'weekly', title: 'Every week' },
  { id: 'biweekly', title: 'Every 2 weeks' },
  { id: 'monthly', title: 'Every 4 weeks' },
] as const;

/** Flow JSON is product-independent: labels/visibility arrive in the message's flow_action_payload.data. */
export function buildOrderFlowJson(): Record<string, unknown> {
  return buildFlowJson('order');
}

/**
 * Subscribe Flow: PRODUCTS (the order Flow's product screen) → FREQUENCY (required choice) → DETAILS
 * (address fields and a required email; Cashfree needs it for the mandate).
 */
export function buildSubscribeFlowJson(): Record<string, unknown> {
  return buildFlowJson('subscribe');
}

function buildFlowJson(kind: 'order' | 'subscribe'): Record<string, unknown> {
  const sub = kind === 'subscribe';
  const prefillData = Object.fromEntries(
    PREFILL_KEYS.map((k) => [`prefill_${k}`, { type: 'string', __example__: PREFILL_EXAMPLES[k] }]),
  );
  const emailData = sub ? { prefill_email: { type: 'string', __example__: 'name@example.com' } } : {};
  // BSUID-only customers have no phone on file; the Flow asks them for one (Cashfree links need it).
  const askPhoneData = { ask_phone: { type: 'boolean', __example__: false } };
  const qtyData = Object.fromEntries(
    slots.flatMap((i) => [
      [`qty_${i}`, { type: 'string', __example__: '1' }],
      // Backlog #42: the tick (["<slot>"] when ticked); a hidden quantity picker still submits its "1".
      [`pick_${i}`, { type: 'array', items: { type: 'string' }, __example__: ['1'] }],
    ]),
  );
  // Backlog #38: pick up from store, one-time orders only. Points arrive in the message data like the products.
  const pickupData = sub
    ? {}
    : {
        has_pickup: { type: 'boolean', __example__: true },
        stores: {
          type: 'array',
          items: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' } } },
          __example__: [{ id: 'p1', title: 'Organic Mela', description: 'Stall 12, Jayanagar' }],
        },
        stores_info: { type: 'string', __example__: '*Organic Mela*: [Open in Maps](https://maps.google.com/?q=12.93,77.58)' },
      };
  const pickupPass = sub ? {} : { has_pickup: '${data.has_pickup}', stores: '${data.stores}', stores_info: '${data.stores_info}' };

  const productsScreen = {
    id: 'PRODUCTS',
    title: 'Choose your eggs',
    data: {
      ...Object.fromEntries(
        slots.flatMap((i) => [
          [`name_${i}`, { type: 'string', __example__: 'White Eggs - 6 pack' }],
          [`p_${i}`, { ...productOptionSchema, __example__: [{ id: String(i), title: '₹90', description: 'Tick to add', 'alt-text': 'White Eggs' }] }],
          [`show_${i}`, { type: 'boolean', __example__: true }],
          [`sel_${i}`, { type: 'boolean', __example__: false }],
        ]),
      ),
      ...prefillData,
      ...emailData,
      ...askPhoneData,
      // Backlog #29: vendor's banner (base64 JPEG) from the message data; hidden when none is set.
      banner: { type: 'string', __example__: NO_BANNER_IMAGE },
      show_banner: { type: 'boolean', __example__: false },
      ...pickupData,
    },
    layout: {
      type: 'SingleColumnLayout',
      children: [
        { type: 'Image', src: '${data.banner}', height: 160, 'scale-type': 'cover', 'alt-text': 'Our eggs', visible: '${data.show_banner}' },
        { type: 'TextBody', text: sub ? 'Tick what you want in each delivery, then pick how many.' : 'Tick what you want, then pick how many.' },
        // Backlog #42: each product is its own one-option tick list (WhatsApp can't put anything inside a list), so its
        // quantity picker can sit right under it. Ticking sets sel_<i>, which shows the picker. Validated as a draft
        // 2026-12-06. Meta adds "(optional)" to both; the vendor accepted that.
        ...slots.flatMap((i) => [
          {
            type: 'CheckboxGroup',
            name: `pick_${i}`,
            label: `\${data.name_${i}}`,
            required: false,
            'media-size': 'large',
            visible: `\${data.show_${i}}`,
            'data-source': `\${data.p_${i}}`,
          },
          {
            type: 'Dropdown',
            name: `qty_${i}`,
            label: 'How many packs?',
            required: false,
            'init-value': '1',
            visible: `\${data.sel_${i}}`,
            'data-source': QTY_OPTIONS,
          },
        ]),
        {
          type: 'Footer',
          label: 'Next',
          'on-click-action': {
            name: 'navigate',
            next: { type: 'screen', name: sub ? 'FREQUENCY' : 'ADDRESS' },
            payload: {
              ...Object.fromEntries(slots.flatMap((i) => [[`qty_${i}`, `\${form.qty_${i}}`], [`pick_${i}`, `\${form.pick_${i}}`]])),
              ...Object.fromEntries(PREFILL_KEYS.map((k) => [`prefill_${k}`, `\${data.prefill_${k}}`])),
              ...(sub ? { prefill_email: '${data.prefill_email}' } : {}),
              ask_phone: '${data.ask_phone}',
              ...pickupPass,
            },
          },
        },
      ],
    },
  };

  // Subscribe only: page 2 asks how often; everything from page 1 is carried through to DETAILS.
  const frequencyScreen = {
    id: 'FREQUENCY',
    title: 'How often?',
    data: { ...qtyData, ...prefillData, ...emailData, ...askPhoneData },
    layout: {
      type: 'SingleColumnLayout',
      children: [
        { type: 'TextBody', text: 'How often should we deliver? We message you a day before each payment, and you can skip any one.' },
        {
          type: 'RadioButtonsGroup',
          name: 'frequency',
          label: 'Delivery frequency',
          required: true,
          'init-value': 'weekly',
          'data-source': SUBSCRIPTION_FREQUENCIES.map((f) => ({ ...f })),
        },
        {
          type: 'Footer',
          label: 'Next',
          'on-click-action': {
            name: 'navigate',
            next: { type: 'screen', name: 'DETAILS' },
            payload: {
              ...qtyPayload(),
              ...Object.fromEntries(PREFILL_KEYS.map((k) => [`prefill_${k}`, `\${data.prefill_${k}}`])),
              prefill_email: '${data.prefill_email}',
              ask_phone: '${data.ask_phone}',
              frequency: '${form.frequency}',
            },
          },
        },
      ],
    },
  };

  const addressScreen = {
    id: sub ? 'DETAILS' : 'ADDRESS',
    title: 'Delivery address',
    terminal: true,
    data: {
      ...qtyData,
      ...prefillData,
      ...emailData,
      ...askPhoneData,
      ...(sub ? { frequency: { type: 'string', __example__: 'weekly' } } : {}),
      ...pickupData,
    },
    layout: { type: 'SingleColumnLayout', children: sub ? subscribeAddressChildren() : orderAddressChildren() },
  };

  function nameInput() {
    return { type: 'TextInput', name: 'name', label: 'Your name', 'input-type': 'text', required: true, 'init-value': '${data.prefill_name}' };
  }
  function phoneInput() {
    return {
      type: 'TextInput',
      name: 'phone',
      label: 'Mobile number',
      'input-type': 'phone',
      'helper-text': '10-digit number for payment & delivery',
      required: false,
      'init-value': '${data.prefill_phone}',
      visible: '${data.ask_phone}',
    };
  }
  // Backlog #40: flat no. + apartment/area (both required), so the dashboard's Apartment column is never empty.
  // Labels: Meta caps TextInput labels at 20 characters.
  function addressInputs() {
    return [
      { type: 'TextInput', name: 'line1', label: 'Flat / house no.', 'helper-text': 'e.g. B-204, Block C', 'input-type': 'text', required: true, 'init-value': '${data.prefill_line1}' },
      {
        type: 'TextInput',
        name: 'apartment',
        label: 'Apartment, area',
        'helper-text': 'e.g. Prestige Lakeside, Whitefield',
        'input-type': 'text',
        'max-chars': 100,
        required: true,
        'init-value': '${data.prefill_apartment}',
      },
      { type: 'TextInput', name: 'landmark', label: 'Landmark (optional)', 'input-type': 'text', required: false, 'init-value': '${data.prefill_landmark}' },
      { type: 'TextInput', name: 'pincode', label: 'Pincode', 'input-type': 'number', required: true, 'init-value': '${data.prefill_pincode}' },
    ];
  }
  // Hidden slots may submit "0", "" or nothing: the submit handler must use only slotMap keys and treat a missing/empty qty as 0.
  function qtyPayload() {
    return Object.fromEntries(slots.flatMap((i) => [[`qty_${i}`, `\${data.qty_${i}}`], [`pick_${i}`, `\${data.pick_${i}}`]]));
  }
  function addressPayload() {
    return { line1: '${form.line1}', apartment: '${form.apartment}', landmark: '${form.landmark}', pincode: '${form.pincode}' };
  }
  function complete(payload: Record<string, string>) {
    return { type: 'Footer', label: 'Continue', 'on-click-action': { name: 'complete', payload } };
  }

  function subscribeAddressChildren() {
    const email = {
      type: 'TextInput',
      name: 'email',
      label: 'Email',
      'input-type': 'email',
      'helper-text': 'For your AutoPay mandate receipts',
      required: true,
      'init-value': '${data.prefill_email}',
    };
    return [
      nameInput(),
      ...addressInputs(),
      phoneInput(),
      email,
      complete({ ...qtyPayload(), name: '${form.name}', ...addressPayload(), phone: '${form.phone}', frequency: '${data.frequency}', email: '${form.email}' }),
    ];
  }

  // Backlog #38: the tick box (only when the vendor has pickup points) swaps the address for a pickup point dropdown.
  // Meta: a Footer inside an If must be in both branches, and none outside it. Validated as a draft 2026-12-05.
  function orderAddressChildren() {
    return [
      nameInput(),
      // One choice of two, in normal text (a tick box's label is grey). No emojis: forms show them as "?".
      // Hidden when the vendor has no pickup points; then the value stays 'delivery'.
      {
        type: 'RadioButtonsGroup',
        name: 'fulfilment',
        label: 'How do you want your order?',
        required: true,
        'init-value': 'delivery',
        visible: '${data.has_pickup}',
        'data-source': [
          { id: 'delivery', title: 'Home delivery' },
          { id: 'pickup', title: 'Pick up from store', description: 'No delivery fee' },
        ],
      },
      phoneInput(),
      {
        type: 'If',
        condition: "${form.fulfilment} == 'pickup'",
        then: [
          { type: 'Dropdown', name: 'store', label: 'Pickup point', required: true, 'data-source': '${data.stores}' },
          { type: 'TextBody', markdown: true, text: '${data.stores_info}' },
          complete({ ...qtyPayload(), fulfilment: 'pickup', store: '${form.store}', name: '${form.name}', phone: '${form.phone}' }),
        ],
        else: [...addressInputs(), complete({ ...qtyPayload(), fulfilment: 'delivery', name: '${form.name}', ...addressPayload(), phone: '${form.phone}' })],
      },
    ];
  }

  return { version: FLOW_JSON_VERSION, screens: sub ? [productsScreen, frequencyScreen, addressScreen] : [productsScreen, addressScreen] };
}

/** Struck-through look in plain text: a combining long stroke (U+0336) after every character. */
const strike = (s: string) => [...s].map((ch) => `${ch}\u0336`).join('');

/** Product k (by sort order) goes to slot k+1; slotMap records slot -> productId for the submit handler. */
export function orderFlowData(
  products: Product[],
  prefill: Address | null,
  opts: {
    askPhone?: boolean;
    banner?: string | null;
    /** Backlog #42: form pictures (base64 JPEG) by product id; products without one show no picture. */
    images?: Map<string, string>;
    subscriptionDiscount?: number;
    /** Backlog #38 (order Flow only): the vendor's pickup points; none hides the tick box. */
    pickupPoints?: { id: string; name: string; description: string; mapsUrl: string | null }[];
  } = {},
): { data: Record<string, unknown>; slotMap: Record<string, string> } {
  if (products.length > MAX_PRODUCT_SLOTS)
    throw new Error(`Order flow supports at most ${MAX_PRODUCT_SLOTS} active products (got ${products.length})`);
  const data: Record<string, unknown> = {};
  const slotMap: Record<string, string> = {};
  for (const i of slots) {
    const p = products[i - 1];
    if (p) {
      const d = opts.subscriptionDiscount ?? 0;
      const unit = subscriptionUnitPaise(p.pricePaise, d);
      const image = opts.images?.get(p.id);
      data[`name_${i}`] = p.name.length > PRODUCT_LABEL_MAX ? `${p.name.slice(0, PRODUCT_LABEL_MAX - 1)}…` : p.name;
      // Option text has no markdown, so a subscription discount (backlog #41) strikes the list price with U+0336
      // after each character (checked in Meta's preview 2026-12-06).
      data[`p_${i}`] = [
        {
          id: String(i),
          title: formatPaise(unit),
          description: unit < p.pricePaise ? `${strike(formatPaise(p.pricePaise))}  ${d}% OFF` : 'Tick to add',
          ...(image ? { image } : {}),
          'alt-text': p.name,
          'on-select-action': { name: 'update_data', payload: { [`sel_${i}`]: true } },
          'on-unselect-action': { name: 'update_data', payload: { [`sel_${i}`]: false } },
        },
      ];
      data[`show_${i}`] = true;
      slotMap[String(i)] = p.id;
    } else {
      // Hidden slots still need a valid label and option.
      data[`name_${i}`] = '-';
      data[`p_${i}`] = [{ id: String(i), title: '-' }];
      data[`show_${i}`] = false;
    }
    data[`sel_${i}`] = false;
  }
  data.prefill_name = prefill?.name ?? '';
  data.prefill_line1 = prefill?.line1 ?? '';
  data.prefill_apartment = prefill?.apartment ?? '';
  data.prefill_landmark = prefill?.landmark ?? '';
  data.prefill_pincode = prefill?.pincode ?? '';
  data.prefill_phone = prefill?.phone ?? '';
  data.ask_phone = opts.askPhone ?? false;
  data.banner = opts.banner || NO_BANNER_IMAGE;
  data.show_banner = Boolean(opts.banner);
  if (opts.pickupPoints) {
    const points = opts.pickupPoints;
    data.has_pickup = points.length > 0;
    // Hidden parts still need valid values: a placeholder option and non-empty text.
    data.stores = points.length ? points.map((p) => ({ id: p.id, title: p.name, description: p.description })) : [{ id: 'none', title: '-' }];
    const links = points.filter((p) => p.mapsUrl).map((p) => `*${p.name}*: [Open in Maps](${p.mapsUrl})`);
    data.stores_info = links.length ? links.join('\n') : points.length ? 'Collect your order at the pickup point you choose.' : '-';
  }
  return { data, slotMap };
}

export function encodeOrderFlowToken(customerId: string, slotMap: Record<string, string>): string {
  return encodeFlowToken('order', customerId, slotMap);
}

export function decodeOrderFlowToken(token: string): { customerId: string; slotMap: Record<string, string> } | null {
  return decodeFlowToken('order', token);
}

export function encodeSubscribeFlowToken(customerId: string, slotMap: Record<string, string>): string {
  return encodeFlowToken('subscribe', customerId, slotMap);
}

export function decodeSubscribeFlowToken(token: string): { customerId: string; slotMap: Record<string, string> } | null {
  return decodeFlowToken('subscribe', token);
}

function encodeFlowToken(prefix: 'order' | 'subscribe', customerId: string, slotMap: Record<string, string>): string {
  return `${prefix}:${customerId}:${Buffer.from(JSON.stringify(slotMap), 'utf8').toString('base64url')}`;
}

function decodeFlowToken(
  prefix: 'order' | 'subscribe',
  token: string,
): { customerId: string; slotMap: Record<string, string> } | null {
  const m = new RegExp(`^${prefix}:([^:]+):([A-Za-z0-9_-]*)$`).exec(token);
  if (!m) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(m[2]!, 'base64url').toString('utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const slotMap: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (!/^[1-8]$/.test(k) || typeof v !== 'string') return null;
      slotMap[k] = v;
    }
    return { customerId: m[1]!, slotMap };
  } catch {
    return null;
  }
}

export class FlowPublishError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FlowPublishError';
  }
}

export function tokenFor(tenant: TenantConfig): string {
  const token = process.env[tenant.waTokenEnv];
  if (!token) throw new FlowPublishError(`Missing WhatsApp token: env var ${tenant.waTokenEnv} is not set`);
  return token;
}

export async function graph(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
): Promise<{ ok: boolean; status: number; json: Record<string, unknown> }> {
  let res: Response;
  let text: string;
  try {
    res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    text = await res.text();
  } catch (e) {
    const name = (e as { name?: string })?.name;
    throw new FlowPublishError(name === 'TimeoutError' || name === 'AbortError' ? 'Graph request timed out' : 'Graph network error');
  }
  let json: Record<string, unknown> = {};
  try {
    const parsed: unknown = text ? JSON.parse(text) : {};
    json =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : { raw: text.slice(0, 200) };
  } catch {
    json = { raw: text.slice(0, 200) };
  }
  return { ok: res.ok, status: res.status, json };
}

/** Creates and publishes a Flow on the tenant's WABA; returns the flow id. Throws with validation errors if any. */
export function publishFlow(
  env: Pick<Env, 'GRAPH_API_VERSION'>,
  tenant: TenantConfig,
  name: string,
  flowJson: object,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  return createFlow(env, tenant, name, flowJson, { publish: true }, fetchImpl);
}

/** Creates a Flow on the tenant's WABA (published, or left as DRAFT for testing); returns the flow id. */
export async function createFlow(
  env: Pick<Env, 'GRAPH_API_VERSION'>,
  tenant: TenantConfig,
  name: string,
  flowJson: object,
  opts: { publish: boolean },
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const url = `https://graph.facebook.com/${env.GRAPH_API_VERSION}/${tenant.wabaId}/flows`;
  const { ok, status, json } = await graph(
    url,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenFor(tenant)}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        categories: ['SHOPPING'],
        flow_json: JSON.stringify(flowJson),
        publish: opts.publish,
      }),
    },
    fetchImpl,
  );
  const errors = json.validation_errors;
  if (Array.isArray(errors) && errors.length > 0) {
    throw new FlowPublishError(`Flow validation failed (draft flow id ${typeof json.id === 'string' ? json.id : 'unknown'}):\n${JSON.stringify(errors, null, 2)}`);
  }
  if (!ok) {
    const err = json.error as { message?: string; code?: number; error_user_msg?: string } | undefined;
    throw new FlowPublishError(
      `Flow publish failed: HTTP ${status}${err?.code !== undefined ? ` code ${err.code}` : ''}: ${
        err?.error_user_msg ?? err?.message ?? 'unknown error'
      }`,
    );
  }
  if (typeof json.id !== 'string' || !json.id) throw new FlowPublishError('Flow publish response had no id');
  return json.id;
}

export async function getFlowPreviewUrl(
  env: Pick<Env, 'GRAPH_API_VERSION'>,
  tenant: TenantConfig,
  flowId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const url = `https://graph.facebook.com/${env.GRAPH_API_VERSION}/${encodeURIComponent(flowId)}?fields=${encodeURIComponent('preview.invalidate(false)')}`;
  const { ok, status, json } = await graph(
    url,
    { method: 'GET', headers: { Authorization: `Bearer ${tokenFor(tenant)}` } },
    fetchImpl,
  );
  const preview = (json.preview as { preview_url?: string } | undefined)?.preview_url;
  if (!ok || !preview) throw new FlowPublishError(`Could not get flow preview url (HTTP ${status})`);
  return preview;
}

/** Publishes an existing DRAFT Flow (e.g. one whose create-and-publish was refused). */
export async function publishExistingFlow(
  env: Pick<Env, 'GRAPH_API_VERSION'>,
  tenant: TenantConfig,
  flowId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const url = `https://graph.facebook.com/${env.GRAPH_API_VERSION}/${encodeURIComponent(flowId)}/publish`;
  const { ok, status, json } = await graph(
    url,
    { method: 'POST', headers: { Authorization: `Bearer ${tokenFor(tenant)}` } },
    fetchImpl,
  );
  if (!ok || json.success !== true) {
    const err = json.error as { message?: string; code?: number; error_user_msg?: string } | undefined;
    throw new FlowPublishError(
      `Flow ${flowId} publish failed: HTTP ${status}${err?.code !== undefined ? ` code ${err.code}` : ''}: ${
        err?.error_user_msg ?? err?.message ?? 'unknown error'
      }`,
    );
  }
}

/** Uploads `flowJson` to an existing DRAFT Flow (not published). Throws FlowPublishError on any failure or validation error. */
export async function updateFlowJson(
  env: Pick<Env, 'GRAPH_API_VERSION'>,
  tenant: TenantConfig,
  flowId: string,
  flowJson: object,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const url = `https://graph.facebook.com/${env.GRAPH_API_VERSION}/${encodeURIComponent(flowId)}/assets`;
  const form = new FormData();
  form.append('name', 'flow.json');
  form.append('asset_type', 'FLOW_JSON');
  form.append('file', new Blob([JSON.stringify(flowJson)], { type: 'application/json' }), 'flow.json');
  // No Content-Type header: fetch sets the multipart boundary itself.
  const { ok, status, json } = await graph(
    url,
    { method: 'POST', headers: { Authorization: `Bearer ${tokenFor(tenant)}` }, body: form },
    fetchImpl,
  );
  const errors = json.validation_errors;
  if (Array.isArray(errors) && errors.length > 0) {
    throw new FlowPublishError(`Flow validation failed (flow id ${flowId}):\n${JSON.stringify(errors, null, 2)}`);
  }
  if (!ok) {
    const err = json.error as { message?: string; code?: number; error_user_msg?: string } | undefined;
    throw new FlowPublishError(
      `Flow ${flowId} update failed: HTTP ${status}${err?.code !== undefined ? ` code ${err.code}` : ''}: ${
        err?.error_user_msg ?? err?.message ?? 'unknown error'
      }`,
    );
  }
}
