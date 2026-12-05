import { and, eq, inArray } from 'drizzle-orm';
import { templateMsg } from '../channels/whatsapp/builders.js';
import { sendAndLog } from '../channels/whatsapp/sender.js';
import {
  DELIVERED_TEMPLATE,
  DELIVERED_TEMPLATE_LANG,
  OUT_FOR_DELIVERY_TEMPLATE,
  OUT_FOR_DELIVERY_TEMPLATE_LANG,
  READY_FOR_PICKUP_TEMPLATE,
  READY_FOR_PICKUP_TEMPLATE_LANG,
  REFUNDED_TEMPLATE,
  REFUNDED_TEMPLATE_LANG,
} from '../channels/whatsapp/templates.js';
import { formatPaise } from '../domain/money.js';
import { errInfo } from '../bot/log.js';
import { customers, deliveryPartners, orders, payments } from '../db/schema.js';
import { settleAndRaiseIfDue } from '../subscriptions/charges.js';
import type { Db } from '../db/client.js';
import type { AppDeps } from '../deps.js';
import type { Payment } from '../payments/payment-repo.js';
import type { TenantConfig } from '../tenants/types.js';
import { findOrderById, type Order } from './order-repo.js';

export type TargetStatus = 'assigned' | 'out_for_delivery' | 'delivered' | 'cancelled';

export { DELIVERED_TEMPLATE, DELIVERED_TEMPLATE_LANG, OUT_FOR_DELIVERY_TEMPLATE, OUT_FOR_DELIVERY_TEMPLATE_LANG };

export class InvalidTransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidTransitionError';
  }
}

export class NotSupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotSupportedError';
  }
}

export class PartnerUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PartnerUnavailableError';
  }
}

export class RefundNotPossibleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RefundNotPossibleError';
  }
}

export class OrderNotFoundError extends Error {
  constructor() {
    super('Order not found');
    this.name = 'OrderNotFoundError';
  }
}

const TRANSITIONS: Record<string, readonly TargetStatus[]> = {
  confirmed: ['assigned', 'cancelled'],
  assigned: ['out_for_delivery', 'assigned', 'cancelled'],
  out_for_delivery: ['delivered', 'cancelled'],
};
/** Backlog #38: a pickup order has no partner: confirmed goes straight to out_for_delivery (= ready for pickup). */
const PICKUP_TRANSITIONS: Record<string, readonly TargetStatus[]> = {
  confirmed: ['out_for_delivery', 'cancelled'],
  out_for_delivery: ['delivered', 'cancelled'],
};

export interface UpdateStatusResult {
  order: Order;
  /**
   * Only meaningful for `out_for_delivery` and `delivered`: false when the customer template could not be
   * sent (the status change still stands). Always true for other transitions, which send nothing.
   */
  notified: boolean;
}

/**
 * Moves an order through the vendor lifecycle. Allowed: confirmed -> assigned|cancelled,
 * assigned -> out_for_delivery|assigned (reassign)|cancelled, out_for_delivery -> delivered|cancelled.
 * The write is a conditional UPDATE on the current status, so concurrent calls cannot both win.
 * `cancelled` never touches payments; a paid cancelled order needs an explicit `refundOrder`.
 * `out_for_delivery` and `delivered` store the status first, then send the customer template; a send failure is
 * logged, not thrown.
 */
export async function updateStatus(
  deps: AppDeps,
  tenant: TenantConfig,
  orderId: string,
  to: TargetStatus,
  opts: { partnerId?: string; actorPartnerId?: string } = {},
): Promise<UpdateStatusResult> {
  const order = await findOrderById(deps.db, tenant.id, orderId);
  if (!order) throw new OrderNotFoundError();
  // A delivery partner may only move an order that is (still) assigned to them.
  if (opts.actorPartnerId && order.assignedPartnerId !== opts.actorPartnerId) throw new OrderNotFoundError();
  if (!(order.pickup ? PICKUP_TRANSITIONS : TRANSITIONS)[order.status]?.includes(to)) {
    throw new InvalidTransitionError(`Cannot move order ${order.orderCode} from ${order.status} to ${to}`);
  }

  const set: Partial<typeof orders.$inferInsert> = { status: to, updatedAt: deps.now() };
  if (to === 'assigned') {
    if (!opts.partnerId) throw new PartnerUnavailableError('A delivery partner is required to assign an order');
    const [partner] = await deps.db
      .select()
      .from(deliveryPartners)
      .where(and(eq(deliveryPartners.tenantId, tenant.id), eq(deliveryPartners.id, opts.partnerId)))
      .limit(1);
    if (!partner) throw new PartnerUnavailableError('Delivery partner not found for this tenant');
    if (!partner.active) throw new PartnerUnavailableError(`Delivery partner ${partner.name} is not active`);
    set.assignedPartnerId = partner.id;
  }
  if (to === 'delivered') set.deliveredAt = deps.now();
  if (to === 'out_for_delivery') set.outForDeliveryAt = deps.now();

  const rows = await deps.db
    .update(orders)
    .set(set)
    .where(
      and(
        eq(orders.id, order.id),
        eq(orders.tenantId, tenant.id),
        eq(orders.status, order.status),
        ...(opts.actorPartnerId ? [eq(orders.assignedPartnerId, opts.actorPartnerId)] : []),
      ),
    )
    .returning();
  if (rows.length === 0) {
    const fresh = await findOrderById(deps.db, tenant.id, order.id);
    if (opts.actorPartnerId && (!fresh || fresh.assignedPartnerId !== opts.actorPartnerId)) {
      throw new OrderNotFoundError();
    }
    throw new InvalidTransitionError(
      `Order ${order.orderCode} changed concurrently (now ${fresh?.status ?? 'missing'}); cannot move to ${to}`,
    );
  }
  const updated = rows[0]!;
  // Spec §11: out for delivery / delivered / cancelled ends a subscription cycle and sets the next order date.
  if (updated.subscriptionId && (to === 'out_for_delivery' || to === 'delivered' || to === 'cancelled')) {
    await settleAndRaiseIfDue(deps, tenant, updated.subscriptionId);
  }
  if (to !== 'delivered' && to !== 'out_for_delivery') return { order: updated, notified: true };

  const [customer] = await deps.db
    .select()
    .from(customers)
    .where(and(eq(customers.tenantId, tenant.id), eq(customers.id, updated.customerId)))
    .limit(1);
  if (!customer) {
    deps.log.error({ tenantId: tenant.id, orderId: updated.id, to }, 'order has no customer to notify');
    return { order: updated, notified: false };
  }
  const [name, lang, params] =
    to === 'delivered'
      ? [DELIVERED_TEMPLATE, DELIVERED_TEMPLATE_LANG, [updated.orderCode]]
      : updated.pickup
        ? [READY_FOR_PICKUP_TEMPLATE, READY_FOR_PICKUP_TEMPLATE_LANG, [updated.orderCode, updated.pickup.name]]
        : [OUT_FOR_DELIVERY_TEMPLATE, OUT_FOR_DELIVERY_TEMPLATE_LANG, [updated.orderCode]];
  try {
    await sendAndLog(deps, tenant, customer, templateMsg(name, lang, params), `[template ${name}] ${params.join(' · ')}`);
  } catch (err) {
    deps.log.error({ tenantId: tenant.id, orderId: updated.id, to, err: errInfo(err) }, 'status template send failed');
    return { order: updated, notified: false };
  }
  return { order: updated, notified: true };
}

/** The order's payment-link payment, if any. */
export async function findLinkPayment(db: Db, tenantId: string, orderId: string): Promise<Payment | null> {
  const [row] = await db
    .select()
    .from(payments)
    .where(and(eq(payments.tenantId, tenantId), eq(payments.orderId, orderId), eq(payments.kind, 'link')))
    .limit(1);
  return row ?? null;
}

export type RefundResult = 'refunded' | 'already_refunded';

/** Fixed per order so retries are idempotent at Cashfree; `rf-` + uuid without dashes = 35 chars (Cashfree max 40). */
export function refundIdFor(orderId: string): string {
  return `rf-${orderId.replace(/-/g, '')}`;
}

const CANCEL_ON_REFUND = ['confirmed', 'assigned', 'out_for_delivery'] as const;

/**
 * Refunds a paid one-time order in full. Calls the provider first with the fixed id from `refundIdFor(orderId)`
 * (retries are idempotent at Cashfree); only on success marks the payment refunded and cancels the order
 * if it was still open (confirmed/assigned/out_for_delivery). Delivered/expired/cancelled keep their status.
 * Provider failure throws and leaves the DB unchanged. After a new refund the customer gets the `order_refunded`
 * template (backlog #33); a failed send is logged and never undoes the refund.
 */
export async function refundOrder(deps: AppDeps, tenant: TenantConfig, orderId: string): Promise<RefundResult> {
  const order = await findOrderById(deps.db, tenant.id, orderId);
  if (!order) throw new OrderNotFoundError();
  if (order.source !== 'one_time') {
    throw new NotSupportedError('Refunds for subscription orders are not supported');
  }
  const payment = await findLinkPayment(deps.db, tenant.id, order.id);
  if (!payment) throw new RefundNotPossibleError(`Order ${order.orderCode} has no payment to refund`);
  if (payment.status === 'refunded') return 'already_refunded';
  if (payment.status !== 'paid') throw new RefundNotPossibleError(`Order ${order.orderCode} payment is ${payment.status}, not paid; nothing to refund`);

  await deps.payments.refundPaymentLink(tenant, payment.providerRef, payment.amountPaise, refundIdFor(order.id));

  try {
    await deps.db.transaction(async (tx) => {
      await tx
        .update(payments)
        .set({ status: 'refunded', updatedAt: deps.now() })
        .where(and(eq(payments.id, payment.id), eq(payments.status, 'paid')));
      await tx
        .update(orders)
        .set({ status: 'cancelled', updatedAt: deps.now() })
        .where(and(eq(orders.id, order.id), eq(orders.tenantId, tenant.id), inArray(orders.status, [...CANCEL_ON_REFUND])));
    });
  } catch (err) {
    deps.log.error(
      { tenantId: tenant.id, orderId: order.id, refundId: refundIdFor(order.id), err: errInfo(err) },
      'refund issued at provider but DB update failed; re-run refund',
    );
    throw new Error(`Refund was issued at the payment provider but the database update failed; re-run the refund for ${order.orderCode}`);
  }
  await notifyRefunded(deps, tenant, order, payment.amountPaise);
  return 'refunded';
}

/** Best effort: "Your order X has been refunded… within 5–7 working days". */
async function notifyRefunded(deps: AppDeps, tenant: TenantConfig, order: Order, amountPaise: number): Promise<void> {
  try {
    const [customer] = await deps.db
      .select()
      .from(customers)
      .where(and(eq(customers.tenantId, tenant.id), eq(customers.id, order.customerId)))
      .limit(1);
    if (!customer) return;
    const params = [order.orderCode, formatPaise(amountPaise).replace('₹', '')];
    await sendAndLog(
      deps,
      tenant,
      customer,
      templateMsg(REFUNDED_TEMPLATE, REFUNDED_TEMPLATE_LANG, params),
      `[template ${REFUNDED_TEMPLATE}] ${params.join(' · ')}`,
    );
  } catch (err) {
    deps.log.error({ tenantId: tenant.id, orderId: order.id, err: errInfo(err) }, 'refund message send failed');
  }
}
