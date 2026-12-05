import { and, eq, ne } from 'drizzle-orm';
import { ctaUrlMsg, framed, locationMsg, locationRequestMsg, textMsg, type OutboundMessage } from '../channels/whatsapp/builders.js';
import { sendAndLog } from '../channels/whatsapp/sender.js';
import type { Product } from '../catalog/catalog-repo.js';
import type { Customer } from '../customers/customer-repo.js';
import { customers, orders, payments } from '../db/schema.js';
import type { AppDeps } from '../deps.js';
import { errInfo } from '../bot/log.js';
import { windowText } from '../domain/delivery-window.js';
import { getTenantSettings } from '../tenants/settings-repo.js';
import { formatPaise } from '../domain/money.js';
import { findPaymentByProviderRef, insertPayment, type Payment } from '../payments/payment-repo.js';
import type { TenantConfig } from '../tenants/types.js';
import { findOrderById, type OrderWithItems } from './order-repo.js';

/** Pure: the order summary body text (lines, total, delivery date) from the tenant copy. */
export function buildOrderSummary(
  tenant: TenantConfig,
  order: OrderWithItems,
  products: Pick<Product, 'id' | 'name'>[],
  window: string,
): string {
  const names = new Map(products.map((p) => [p.id, p.name]));
  return tenant.copy.orderSummary({
    orderCode: order.orderCode,
    lines: order.items.map((i) => ({
      name: names.get(i.productId) ?? i.name,
      qty: i.quantity,
      lineTotal: formatPaise(i.lineTotalPaise),
    })),
    total: formatPaise(order.totalPaise),
    window,
    ...(order.pickup ? { pickup: order.pickup.name } : {}),
  });
}

/** Summary with the Pay button, e.g. 'Pay ₹570' (cta_url button text is capped at 20 chars). */
export function orderSummaryWithPayButton(
  body: string,
  payUrl: string,
  totalPaise: number,
  frame?: { header?: string; footer?: string },
): OutboundMessage {
  return ctaUrlMsg({ body, buttonText: `Pay ${formatPaise(totalPaise)}`, url: payUrl, ...framed(frame) });
}

const MS_PER_MINUTE = 60_000;

/**
 * Creates the Cashfree payment link for a payment_pending order, records a `payments` row and sends the
 * summary with the Pay button. If the link cannot be created the order stays pending and the customer
 * gets the generic error. Never logs PII.
 */
export async function startPayment(
  deps: AppDeps,
  tenant: TenantConfig,
  customer: Customer,
  order: OrderWithItems,
  products: Pick<Product, 'id' | 'name'>[] = [],
): Promise<void> {
  // BSUID-only customers have no waId; the order Flow collected a phone into the address.
  const customerPhone = customer.waId ?? order.address.phone;
  let link: { linkId: string; url: string };
  try {
    if (!customerPhone) throw new Error('no customer phone available for the payment link');
    link = await deps.payments.createPaymentLink(tenant, {
      linkId: order.id,
      amountPaise: order.totalPaise,
      purpose: `Order ${order.orderCode}`,
      customerPhone,
      customerName: order.address.name,
      expiresAt: new Date(deps.now().getTime() + tenant.paymentLinkExpiryMinutes * MS_PER_MINUTE),
      notifyUrl: `${deps.env.PUBLIC_BASE_URL.replace(/\/+$/, '')}/webhooks/cashfree`,
    });
  } catch (err) {
    deps.log.error({ tenantId: tenant.id, orderId: order.id, err: errInfo(err) }, 'payment link creation failed');
    const text = tenant.copy.genericError();
    await sendAndLog(deps, tenant, customer, textMsg(text), text);
    return;
  }
  await insertPayment(deps.db, {
    tenantId: tenant.id,
    orderId: order.id,
    kind: 'link',
    status: 'created',
    providerRef: link.linkId,
    amountPaise: order.totalPaise,
    linkUrl: link.url,
  });
  const s = await getTenantSettings(deps.db, tenant.id);
  const body = buildOrderSummary(tenant, order, products, windowText(s.deliveryDaysMin, s.deliveryDaysMax));
  await sendAndLog(deps, tenant, customer, orderSummaryWithPayButton(body, link.url, order.totalPaise, tenant.copy.frames().orderSummary), body);
}

export type ConfirmResult = 'confirmed' | 'already' | 'not_paid' | 'amount_mismatch' | 'paid_after_close';

const CLOSED_STATUSES = new Set<string>(['expired', 'cancelled', 'payment_failed']);

/**
 * Confirms an order once its payment link is verifiably PAID for the full amount. The status flip is a
 * conditional UPDATE (payment_pending -> confirmed), so concurrent or repeated webhooks confirm exactly once.
 * Messages are sent after commit; a failed send never undoes the confirmation.
 */
export async function confirmPaidOrder(deps: AppDeps, tenant: TenantConfig, linkId: string): Promise<ConfirmResult> {
  const payment = await findPaymentByProviderRef(deps.db, tenant.id, linkId);
  if (!payment?.orderId) {
    deps.log.warn({ tenantId: tenant.id }, 'confirmPaidOrder: no payment for link id');
    return 'not_paid';
  }
  const order = await findOrderById(deps.db, tenant.id, payment.orderId);
  if (!order) {
    deps.log.warn({ tenantId: tenant.id, paymentId: payment.id }, 'confirmPaidOrder: payment has no order');
    return 'not_paid';
  }
  if (CLOSED_STATUSES.has(order.status)) {
    // A payment that completes after we closed the order must not vanish silently: record it and flag a refund.
    const closedLink = await deps.payments.getPaymentLink(tenant, linkId);
    if (closedLink.status !== 'PAID') return 'already';
    return recordPaidAfterClose(deps, tenant, payment, order.id, closedLink);
  }
  if (order.status !== 'payment_pending') return 'already';

  const link = await deps.payments.getPaymentLink(tenant, linkId);
  return confirmWithLink(deps, tenant, payment, order, link);
}

type LinkInfo = Awaited<ReturnType<AppDeps['payments']['getPaymentLink']>>;

async function recordPaidAfterClose(
  deps: AppDeps,
  tenant: TenantConfig,
  payment: Payment,
  orderId: string,
  link: LinkInfo,
): Promise<'paid_after_close' | 'already'> {
  // A refunded payment must never go back to paid (a redelivered PAID webhook after a refund is a no-op).
  const rows = await deps.db
    .update(payments)
    .set({ status: 'paid', raw: link })
    .where(and(eq(payments.id, payment.id), ne(payments.status, 'refunded')))
    .returning({ id: payments.id });
  if (rows.length === 0) return 'already';
  deps.log.error(
    { tenantId: tenant.id, orderId, paidPaise: link.amountPaidPaise },
    'payment received for closed order; refund needed',
  );
  return 'paid_after_close';
}

/** Confirms a payment_pending order from an already-fetched link; shared by confirmPaidOrder and expireUnpaidOrder. */
async function confirmWithLink(
  deps: AppDeps,
  tenant: TenantConfig,
  payment: Payment,
  order: OrderWithItems,
  link: LinkInfo,
): Promise<ConfirmResult> {
  if (link.status !== 'PAID') return 'not_paid';
  if (link.amountPaidPaise !== order.totalPaise) {
    deps.log.error(
      { tenantId: tenant.id, orderId: order.id, expectedPaise: order.totalPaise, paidPaise: link.amountPaidPaise },
      'paid amount does not match order total',
    );
    return 'amount_mismatch';
  }

  const flipped = await deps.db.transaction(async (tx) => {
    const rows = await tx
      .update(orders)
      .set({ status: 'confirmed', paidAt: deps.now() })
      .where(and(eq(orders.id, order.id), eq(orders.status, 'payment_pending')))
      .returning({ id: orders.id });
    if (rows.length === 0) return false;
    await tx
      .update(payments)
      .set({ status: 'paid', raw: link })
      .where(and(eq(payments.id, payment.id), ne(payments.status, 'refunded')));
    return true;
  });
  if (!flipped) {
    // Lost a race: if the order was closed (e.g. expired) in the meantime, the customer has still paid.
    const fresh = await findOrderById(deps.db, tenant.id, order.id);
    if (fresh && CLOSED_STATUSES.has(fresh.status)) return recordPaidAfterClose(deps, tenant, payment, order.id, link);
    return 'already';
  }

  const [customer] = await deps.db.select().from(customers).where(and(eq(customers.tenantId, tenant.id), eq(customers.id, order.customerId))).limit(1);
  if (!customer) {
    deps.log.error({ tenantId: tenant.id, orderId: order.id }, 'confirmed order has no customer to notify');
    return 'confirmed';
  }
  const s = await getTenantSettings(deps.db, tenant.id);
  const text = tenant.copy.orderConfirmed({
    orderCode: order.orderCode,
    window: windowText(s.deliveryDaysMin, s.deliveryDaysMax),
    ...(order.pickup ? { pickup: order.pickup.name } : {}),
  });
  try {
    await sendAndLog(deps, tenant, customer, textMsg(text), text);
  } catch (err) {
    deps.log.error({ tenantId: tenant.id, orderId: order.id, err: errInfo(err) }, 'order confirmation send failed');
  }
  // Backlog #38: a pickup order gets the point's location pin instead of a location request.
  if (order.pickup) {
    const p = order.pickup;
    if (p.latitude !== null && p.longitude !== null) {
      try {
        await sendAndLog(deps, tenant, customer, locationMsg({ lat: p.latitude, lng: p.longitude, name: p.name, address: p.description }), `📍 ${p.name}`);
      } catch (err) {
        deps.log.error({ tenantId: tenant.id, orderId: order.id, err: errInfo(err) }, 'pickup location send failed');
      }
    }
    return 'confirmed';
  }
  // No pin yet, or the saved one was shared for another pincode (backlog #23): ask for this address's location.
  if (!order.location) {
    const ask = tenant.copy.askLocation();
    try {
      await sendAndLog(deps, tenant, customer, locationRequestMsg(ask), ask);
    } catch (err) {
      deps.log.error({ tenantId: tenant.id, orderId: order.id, err: errInfo(err) }, 'location request send failed');
    }
  }
  return 'confirmed';
}

export type ExpireResult = 'expired' | 'not_expired' | 'not_found' | Exclude<ConfirmResult, 'not_paid'>;

/**
 * Expires a payment_pending order whose link Cashfree reports EXPIRED/CANCELLED. The webhook is never trusted:
 * the link status is re-fetched, and a link that is actually PAID is confirmed instead. The status flip is a
 * conditional UPDATE, so repeated webhooks expire (and notify) exactly once. The message is sent after commit.
 */
export async function expireUnpaidOrder(deps: AppDeps, tenant: TenantConfig, linkId: string): Promise<ExpireResult> {
  const payment = await findPaymentByProviderRef(deps.db, tenant.id, linkId);
  if (!payment?.orderId) {
    deps.log.warn({ tenantId: tenant.id }, 'expireUnpaidOrder: no payment for link id');
    return 'not_found';
  }
  const order = await findOrderById(deps.db, tenant.id, payment.orderId);
  if (!order) {
    deps.log.warn({ tenantId: tenant.id, paymentId: payment.id }, 'expireUnpaidOrder: payment has no order');
    return 'not_found';
  }
  if (order.status !== 'payment_pending') return 'already';

  const link = await deps.payments.getPaymentLink(tenant, linkId);
  if (link.status === 'PAID') {
    const result = await confirmWithLink(deps, tenant, payment, order, link);
    return result === 'not_paid' ? 'already' : result;
  }
  if (link.status !== 'EXPIRED' && link.status !== 'CANCELLED') return 'not_expired';

  const flipped = await deps.db.transaction(async (tx) => {
    const rows = await tx
      .update(orders)
      .set({ status: 'expired' })
      .where(and(eq(orders.id, order.id), eq(orders.status, 'payment_pending')))
      .returning({ id: orders.id });
    if (rows.length === 0) return false;
    await tx.update(payments).set({ status: 'expired', raw: link }).where(eq(payments.id, payment.id));
    return true;
  });
  if (!flipped) return 'already';

  const [customer] = await deps.db.select().from(customers).where(and(eq(customers.tenantId, tenant.id), eq(customers.id, order.customerId))).limit(1);
  if (!customer) {
    deps.log.error({ tenantId: tenant.id, orderId: order.id }, 'expired order has no customer to notify');
    return 'expired';
  }
  const text = tenant.copy.linkExpired({ orderCode: order.orderCode });
  try {
    await sendAndLog(deps, tenant, customer, textMsg(text), text);
  } catch (err) {
    deps.log.error({ tenantId: tenant.id, orderId: order.id, err: errInfo(err) }, 'link expired send failed');
  }
  return 'expired';
}
