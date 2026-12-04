import { and, desc, eq, inArray } from 'drizzle-orm';
import { textMsg } from '../channels/whatsapp/builders.js';
import type { InboundMessage } from '../channels/whatsapp/parse.js';
import { sendAndLog } from '../channels/whatsapp/sender.js';
import type { Customer } from '../customers/customer-repo.js';
import { customers, orders, subscriptions } from '../db/schema.js';
import type { AppDeps } from '../deps.js';
import type { TenantConfig } from '../tenants/types.js';
import { sendMenu } from './menu.js';

const OPEN_ORDER = ['confirmed', 'assigned', 'out_for_delivery'] as const;
const OPEN_SUB = ['active', 'pending_authorization'] as const;

/**
 * The pincode a shared pin belongs to: the newest open order's (the bot asks right after an order is confirmed),
 * else the newest open subscription's, else the saved address's. Null when unknown.
 */
async function pincodeForPin(deps: AppDeps, tenantId: string, customer: Customer): Promise<string | null> {
  const [order] = await deps.db
    .select({ pincode: orders.pincode })
    .from(orders)
    .where(and(eq(orders.tenantId, tenantId), eq(orders.customerId, customer.id), inArray(orders.status, [...OPEN_ORDER])))
    .orderBy(desc(orders.createdAt))
    .limit(1);
  if (order) return order.pincode;
  const [sub] = await deps.db
    .select({ pincode: subscriptions.pincode })
    .from(subscriptions)
    .where(and(eq(subscriptions.tenantId, tenantId), eq(subscriptions.customerId, customer.id), inArray(subscriptions.status, [...OPEN_SUB])))
    .orderBy(desc(subscriptions.createdAt))
    .limit(1);
  return sub?.pincode ?? customer.defaultAddress?.pincode ?? null;
}

/**
 * Saves a shared pin, tagged with its pincode (backlog #23), as the customer's default location and on their open
 * orders/subscriptions for that pincode only (a pin for a new address must not move an order going elsewhere).
 * No serviceability check: the pincode decides that. Out-of-range coordinates are ignored (menu instead).
 */
export async function onLocationShared(
  deps: AppDeps,
  tenant: TenantConfig,
  customer: Customer,
  msg: Pick<Extract<InboundMessage, { kind: 'location' }>, 'lat' | 'lng'>,
): Promise<void> {
  const { lat, lng } = msg;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    deps.log.warn({ tenantId: tenant.id }, 'ignoring location with invalid coordinates');
    return sendMenu(deps, tenant, customer);
  }
  const pincode = await pincodeForPin(deps, tenant.id, customer);
  const location = pincode ? { lat, lng, pincode } : { lat, lng };
  await deps.db.transaction(async (tx) => {
    await tx.update(customers).set({ defaultLocation: location }).where(and(eq(customers.tenantId, tenant.id), eq(customers.id, customer.id)));
    await tx
      .update(orders)
      .set({ location })
      .where(
        and(
          eq(orders.tenantId, tenant.id),
          eq(orders.customerId, customer.id),
          inArray(orders.status, [...OPEN_ORDER]),
          pincode ? eq(orders.pincode, pincode) : undefined,
        ),
      );
    await tx
      .update(subscriptions)
      .set({ location })
      .where(
        and(
          eq(subscriptions.tenantId, tenant.id),
          eq(subscriptions.customerId, customer.id),
          inArray(subscriptions.status, [...OPEN_SUB]),
          pincode ? eq(subscriptions.pincode, pincode) : undefined,
        ),
      );
  });
  const text = tenant.copy.locationSaved();
  await sendAndLog(deps, tenant, customer, textMsg(text), text);
}
