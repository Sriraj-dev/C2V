import { and, eq, inArray } from 'drizzle-orm';
import { textMsg } from '../channels/whatsapp/builders.js';
import { sendAndLog } from '../channels/whatsapp/sender.js';
import type { Customer } from '../customers/customer-repo.js';
import { products, subscriptionItems, subscriptions } from '../db/schema.js';
import type { AppDeps } from '../deps.js';
import { addDays, formatDeliveryDate, frequencyLabel, istToday } from '../domain/delivery-date.js';
import { expectedDeliveryAround } from '../domain/delivery-window.js';
import { formatPaise, subscriptionUnitPaise } from '../domain/money.js';
import { listRecentOrders } from '../orders/order-repo.js';
import { getTenantSettings } from '../tenants/settings-repo.js';
import type { TenantConfig } from '../tenants/types.js';
import { sendMenu } from './menu.js';

/** Recent orders shown in My Orders (client, backlog #25); active subscriptions are listed as well. */
export const MY_ORDERS_LIMIT = 3;

const LABELS: Record<string, string> = {
  payment_pending: 'Payment pending',
  confirmed: 'Confirmed',
  assigned: 'Assigned to delivery partner',
  out_for_delivery: 'Out for delivery',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

export function orderStatusLabel(status: string): string {
  const known = LABELS[status];
  if (known) return known;
  const s = status.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * An upcoming subscription order: AutoPay collects the day after the order day, and the order day is the
 * deliver-by date minus the window's max days (spec §11).
 */
export function upcomingLabel(deliveryDate: string, today: string, maxDays: number): string {
  return addDays(deliveryDate, 1 - maxDays) > today ? 'Upcoming · payment tomorrow' : 'Upcoming · payment today';
}

/**
 * Last 3 orders (pending-payment included, so a customer who thinks they paid still sees the order;
 * expired/failed hidden) plus active subscriptions. Empty -> prompt, then the menu.
 */
export async function sendMyOrders(deps: AppDeps, tenant: TenantConfig, customer: Customer): Promise<void> {
  const { db } = deps;
  const orders = await listRecentOrders(db, tenant.id, customer.id, MY_ORDERS_LIMIT, ['expired', 'payment_failed']);
  const subs = await db
    .select()
    .from(subscriptions)
    .where(
      and(eq(subscriptions.tenantId, tenant.id), eq(subscriptions.customerId, customer.id), eq(subscriptions.status, 'active')),
    )
    .orderBy(subscriptions.createdAt, subscriptions.id)
    .limit(5);

  const subRows: { perDelivery: string; frequency: string; nextDelivery: string | null }[] = [];
  const { deliveryFeePaise, deliveryDaysMax, subscriptionDiscountPercent } = await getTenantSettings(db, tenant.id);
  if (subs.length) {
    // Subscription items store no unit price, so the current product price is used (inactive products
    // are priced on purpose: current-price ruling).
    const items = await db
      .select({ subscriptionId: subscriptionItems.subscriptionId, quantity: subscriptionItems.quantity, pricePaise: products.pricePaise })
      .from(subscriptionItems)
      .innerJoin(products, eq(products.id, subscriptionItems.productId))
      .where(inArray(subscriptionItems.subscriptionId, subs.map((s) => s.id)));
    for (const s of subs) {
      const sum = items.filter((i) => i.subscriptionId === s.id).reduce((a, i) => a + i.quantity * subscriptionUnitPaise(i.pricePaise, subscriptionDiscountPercent), 0);
      subRows.push({
        perDelivery: formatPaise(sum + deliveryFeePaise),
        frequency: frequencyLabel(s.frequency),
        nextDelivery: s.nextOrderDate ? formatDeliveryDate(expectedDeliveryAround(s.nextOrderDate, deliveryDaysMax)) : null,
      });
    }
  }

  const today = istToday(deps.now());
  const rows = orders.map((o) => ({
    orderCode: o.orderCode,
    status: o.source === 'subscription' && o.status === 'payment_pending' ? upcomingLabel(o.deliveryDate, today, deliveryDaysMax) : o.pickup && (o.status === 'confirmed' || o.status === 'out_for_delivery')
          ? `${o.status === 'confirmed' ? 'Confirmed, pickup' : 'Ready for pickup'} at ${o.pickup.name}` // backlog #38
          : orderStatusLabel(o.status),
    expectedBy: formatDeliveryDate(o.deliveryDate),
    total: formatPaise(o.totalPaise),
  }));
  let body = tenant.copy.myOrders(rows, subRows);
  // The pay-link note is for one-time orders; upcoming subscription orders are paid by AutoPay.
  if (orders.some((o) => o.status === 'payment_pending' && o.source !== 'subscription')) body += `\n\n${tenant.copy.pendingPaymentNote()}`;
  await sendAndLog(deps, tenant, customer, textMsg(body), body);
  if (rows.length === 0 && subRows.length === 0) await sendMenu(deps, tenant, customer);
}
