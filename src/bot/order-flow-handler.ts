import { flowMsg, framed, textMsg } from '../channels/whatsapp/builders.js';
import { decodeOrderFlowToken, encodeOrderFlowToken, orderFlowData } from '../channels/whatsapp/flows.js';
import { sendAndLog } from '../channels/whatsapp/sender.js';
import { findActivePincode, getProductImages, listActiveProducts, listServedAreas, type Product } from '../catalog/catalog-repo.js';
import { saveDefaultAddress, type Customer } from '../customers/customer-repo.js';
import type { InboundMessage } from '../channels/whatsapp/parse.js';
import { istToday } from '../domain/delivery-date.js';
import { deliverBy } from '../domain/delivery-window.js';
import { formatPaise } from '../domain/money.js';
import { normalizeIndianPhone } from '../payments/cashfree/client.js';
import { buildOrderSummary, orderSummaryWithPayButton, startPayment } from '../orders/checkout.js';
import { createOrder, parseOrderSubmission } from '../orders/order-service.js';
import { getOrderFormImage, getTenantSettings } from '../tenants/settings-repo.js';
import type { AppDeps } from '../deps.js';
import type { TenantConfig } from '../tenants/types.js';
import { errInfo } from './log.js';
import { sendMenu } from './menu.js';
import { locationForPincode } from '../domain/location.js';
import { getPickupPoint, listPickupPoints } from '../admin/pickup/pickup-points-repo.js';

const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

/** Tapping "Order Eggs": send the order Flow prefilled with live products and the saved address. */
export async function sendOrderFlow(deps: AppDeps, tenant: TenantConfig, customer: Customer): Promise<void> {
  if (!tenant.flows.orderFlowId) {
    deps.log.warn({ tenantId: tenant.id }, 'orderFlowId not configured; sending menu instead');
    return sendMenu(deps, tenant, customer);
  }
  const products = await listActiveProducts(deps.db, tenant.id);
  if (products.length === 0) {
    deps.log.warn({ tenantId: tenant.id }, 'no active products; sending menu instead');
    return sendMenu(deps, tenant, customer);
  }
  const banner = await getOrderFormImage(deps.db, tenant.id);
  const images = await getProductImages(deps.db, tenant.id, products.map((p) => p.id));
  let flowData: ReturnType<typeof orderFlowData>;
  try {
    const saved = customer.defaultAddress ?? null;
    // First-time customers: prefill the name from their WhatsApp profile.
    const prefill = saved ?? (customer.profileName ? { name: customer.profileName, line1: '', pincode: '' } : null);
    const pickupPoints = await listPickupPoints(deps.db, tenant.id);
    flowData = orderFlowData(products, prefill, { askPhone: !customer.waId, banner, images, pickupPoints });
  } catch (err) {
    deps.log.error({ tenantId: tenant.id, count: products.length, err: errInfo(err) }, 'cannot build order flow data; sending menu instead');
    return sendMenu(deps, tenant, customer);
  }
  const { data, slotMap } = flowData;
  const { subscriptionDiscountPercent } = await getTenantSettings(deps.db, tenant.id);
  const body = tenant.copy.orderFlowIntro(await listServedAreas(deps.db, tenant.id), subscriptionDiscountPercent);
  await sendAndLog(
    deps,
    tenant,
    customer,
    flowMsg({
      body,
      flowId: tenant.flows.orderFlowId,
      flowToken: encodeOrderFlowToken(customer.id, slotMap),
      cta: 'Order now',
      screen: 'PRODUCTS',
      data,
      ...framed(tenant.copy.frames().orderFlow),
      ...(tenant.flows.orderFlowDraft ? { mode: 'draft' as const } : {}),
    }),
    body,
  );
}

export { buildOrderSummary, orderSummaryWithPayButton };

async function reply(deps: AppDeps, tenant: TenantConfig, customer: Customer, text: string): Promise<void> {
  await sendAndLog(deps, tenant, customer, textMsg(text), text);
}

function tryNormalizePhone(raw: string): string | null {
  try {
    return normalizeIndianPhone(raw);
  } catch {
    return null;
  }
}

/** Flow submit: validate, create a payment_pending order, reply with the summary. Never logs PII. */
export async function onOrderFlowSubmit(
  deps: AppDeps,
  tenant: TenantConfig,
  customer: Customer,
  msg: Extract<InboundMessage, { kind: 'flow_submit' }>,
): Promise<void> {
  const decoded = decodeOrderFlowToken(msg.flowToken);
  if (!decoded || decoded.customerId !== customer.id) {
    deps.log.warn({ tenantId: tenant.id }, 'order flow token invalid or for another customer; sending menu');
    return sendMenu(deps, tenant, customer);
  }
  const { copy } = tenant;
  const products = await listActiveProducts(deps.db, tenant.id);
  const parsed = parseOrderSubmission(msg.response, decoded.slotMap, products);
  if ('error' in parsed) {
    if (parsed.error === 'no_items') return reply(deps, tenant, customer, copy.noItems());
    if (parsed.error === 'invalid_pincode') return reply(deps, tenant, customer, copy.invalidPincode(parsed.raw));
    return reply(deps, tenant, customer, copy.invalidAddress());
  }
  // Customers without a WhatsApp phone (BSUID-only) must give a valid mobile number for the payment link.
  let address = parsed.address;
  if (!customer.waId) {
    const phone = tryNormalizePhone(parsed.phone);
    if (!phone) return reply(deps, tenant, customer, copy.invalidPhone());
    address = { ...address, phone };
  }
  const settings = await getTenantSettings(deps.db, tenant.id);
  const subtotal = parsed.lines.reduce((s, l) => s + l.product.pricePaise * l.quantity, 0);
  if (subtotal < settings.minOrderPaise) {
    return reply(deps, tenant, customer, copy.belowMinimum(formatPaise(settings.minOrderPaise)));
  }
  const deliveryDate = deliverBy(istToday(deps.now()), settings.deliveryDaysMax);

  // Backlog #38: pick up from store: no pincode check, no fee, the saved delivery address stays as it is.
  if (parsed.pickupPointId !== undefined) {
    const point = isUuid(parsed.pickupPointId) ? await getPickupPoint(deps.db, tenant.id, parsed.pickupPointId) : null;
    if (!point) return reply(deps, tenant, customer, copy.pickupUnavailable());
    const order = await createOrder(deps, tenant, customer, {
      lines: parsed.lines,
      address,
      location: null,
      status: 'payment_pending',
      source: 'one_time',
      deliveryDate,
      pickup: { id: point.id, name: point.name, description: point.description, mapsUrl: point.mapsUrl, latitude: point.latitude, longitude: point.longitude },
    });
    return startPayment(deps, tenant, customer, order, products);
  }

  const pin = await findActivePincode(deps.db, tenant.id, address.pincode);
  if (!pin) return reply(deps, tenant, customer, copy.notServiceable(address.pincode, await listServedAreas(deps.db, tenant.id)));

  await saveDefaultAddress(deps.db, customer.id, address);
  const order = await createOrder(deps, tenant, customer, {
    lines: parsed.lines,
    address,
    location: locationForPincode(customer.defaultLocation, address.pincode),
    status: 'payment_pending',
    source: 'one_time',
    deliveryDate,
  });
  await startPayment(deps, tenant, customer, order, products);
}
