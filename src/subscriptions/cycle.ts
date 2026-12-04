import { and, desc, eq, isNull } from 'drizzle-orm';
import { errInfo } from '../bot/log.js';
import { orders, payments, subscriptions } from '../db/schema.js';
import type { AppDeps } from '../deps.js';
import { addDays, istToday } from '../domain/delivery-date.js';
import { nextOrderAfterDelivery, nextOrderAfterNoDelivery } from '../domain/delivery-window.js';
import { getTenantSettings } from '../tenants/settings-repo.js';
import type { TenantConfig } from '../tenants/types.js';

/** A paid order not marked out for delivery this many days after its deliver-by date counts as delivered then. */
export const SAFETY_NET_DAYS = 3;

const NO_DELIVERY_ORDER = new Set(['cancelled', 'payment_failed', 'expired']);
const NO_DELIVERY_PAYMENT = new Set(['cancelled', 'failed']);

/**
 * Ends a subscription's current cycle and sets its next order date (spec §11), once: the write only happens while
 * the subscription is active and waiting (`next_order_date` null). Called right after the events that end a cycle
 * (out for delivery, delivered, cancelled, charge failed, skip) and from the daily run as a safety net.
 * Returns the new date, or null when nothing changed.
 */
export async function settleCycle(deps: AppDeps, tenant: TenantConfig, subscriptionId: string): Promise<string | null> {
  const [sub] = await deps.db
    .select()
    .from(subscriptions)
    .where(and(eq(subscriptions.id, subscriptionId), eq(subscriptions.tenantId, tenant.id)))
    .limit(1);
  if (!sub || sub.status !== 'active' || sub.nextOrderDate !== null) return null;

  const today = istToday(deps.now());
  const [payment] = await deps.db
    .select()
    .from(payments)
    .where(and(eq(payments.subscriptionId, sub.id), eq(payments.kind, 'subscription_charge')))
    .orderBy(desc(payments.forDeliveryDate), desc(payments.createdAt))
    .limit(1);
  let next: string | null;
  if (!payment) {
    // Active and waiting with no cycle at all (should not happen): start one today rather than stall forever.
    next = today;
  } else {
    const [order] = payment.orderId ? await deps.db.select().from(orders).where(eq(orders.id, payment.orderId)).limit(1) : [];
    const { deliveryDaysMax } = await getTenantSettings(deps.db, tenant.id);
    const cycleDay = payment.forDeliveryDate ?? today;
    next = decide(order, payment.status, cycleDay, sub.frequency, deliveryDaysMax, today);
  }
  if (!next) return null;

  const rows = await deps.db
    .update(subscriptions)
    .set({ nextOrderDate: next, updatedAt: deps.now() })
    .where(and(eq(subscriptions.id, sub.id), eq(subscriptions.status, 'active'), isNull(subscriptions.nextOrderDate)))
    .returning({ id: subscriptions.id });
  if (rows.length === 0) return null;
  deps.log.info({ tenantId: tenant.id, subscriptionId: sub.id, nextOrderDate: next }, 'subscription cycle settled');
  return next;
}

type OrderLike = { status: string; deliveryDate: string; outForDeliveryAt: Date | null; deliveredAt: Date | null } | undefined;

function decide(
  order: OrderLike,
  paymentStatus: string,
  cycleDay: string,
  f: Parameters<typeof nextOrderAfterNoDelivery>[1],
  maxDays: number,
  today: string,
): string | null {
  const went = order?.outForDeliveryAt ?? order?.deliveredAt ?? null;
  if (order && (order.status === 'out_for_delivery' || order.status === 'delivered')) {
    return nextOrderAfterDelivery(went ? istToday(went) : today, f, maxDays, today);
  }
  if (NO_DELIVERY_PAYMENT.has(paymentStatus) || (order && NO_DELIVERY_ORDER.has(order.status))) {
    return nextOrderAfterNoDelivery(cycleDay, f, today);
  }
  if (order && (order.status === 'confirmed' || order.status === 'assigned') && today > addDays(order.deliveryDate, SAFETY_NET_DAYS)) {
    return nextOrderAfterDelivery(order.deliveryDate, f, maxDays, today);
  }
  return null;
}

/** settleCycle for callers that must not fail because of it (status changes, webhooks). */
export async function settleCycleSafely(deps: AppDeps, tenant: TenantConfig, subscriptionId: string | null | undefined): Promise<string | null> {
  if (!subscriptionId) return null;
  try {
    return await settleCycle(deps, tenant, subscriptionId);
  } catch (err) {
    deps.log.error({ tenantId: tenant.id, subscriptionId, err: errInfo(err) }, 'subscription cycle settle failed; the daily run retries');
    return null;
  }
}
