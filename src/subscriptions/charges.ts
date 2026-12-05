import { randomUUID } from 'node:crypto';
import { and, desc, eq, isNull, lte } from 'drizzle-orm';
import { errInfo } from '../bot/log.js';
import { templateMsg } from '../channels/whatsapp/builders.js';
import { sendAndLog } from '../channels/whatsapp/sender.js';
import { FARM_CLOSED_SKIP_TEMPLATE, SUBSCRIPTION_TEMPLATE_LANG, UPCOMING_CHARGE_TEMPLATE } from '../channels/whatsapp/templates.js';
import type { Db } from '../db/client.js';
import { customers, orderItems, orders, payments, products, subscriptionItems, subscriptions, type ChargeItem, type SubscriptionRow } from '../db/schema.js';
import type { AppDeps } from '../deps.js';
import { addDays, formatDeliveryDate, istToday } from '../domain/delivery-date.js';
import { deliverBy, expectedDeliveryAround, nextOrderAfterNoDelivery, windowText } from '../domain/delivery-window.js';
import { formatPaise, subscriptionUnitPaise } from '../domain/money.js';
import { createOrder } from '../orders/order-service.js';
import { getTenantSettings } from '../tenants/settings-repo.js';
import type { TenantConfig } from '../tenants/types.js';
import { onChargeResult } from './charge-results.js';
import { settleCycleSafely } from './cycle.js';

/** Attempts per Cashfree call within one run, and the waits between them (spec §10 "Charging"). */
const RETRY_DELAYS_MS = [5_000, 30_000];

export type ChargeOutcome = 'raised' | 'already' | 'skipped' | 'failed' | 'not_due';
export interface ChargeRunResult {
  raised: number;
  skipped: number;
  failed: number;
}
export interface ChargeOpts {
  /** Waits between Cashfree retries; tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
  /** No upcoming-charge message (the first order at AutoPay approval: the customer was just told). */
  silent?: boolean;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function withRetry<T>(fn: () => Promise<T>, sleep: (ms: number) => Promise<void>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= RETRY_DELAYS_MS.length) throw err;
      await sleep(RETRY_DELAYS_MS[attempt]!);
    }
  }
}

/**
 * The daily charge run (spec §11): first settles active subscriptions waiting on a finished cycle (safety net),
 * then every active subscription whose next order date is today or earlier gets its order, a charge for tomorrow
 * and the upcoming-charge message. Safe to re-run.
 */
export async function raiseDueCharges(deps: AppDeps, tenant: TenantConfig, opts: ChargeOpts = {}): Promise<ChargeRunResult> {
  const today = istToday(deps.now());
  const waiting = await deps.db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(and(eq(subscriptions.tenantId, tenant.id), eq(subscriptions.status, 'active'), isNull(subscriptions.nextOrderDate)));
  for (const w of waiting) {
    await recheckStaleCharge(deps, tenant, w.id, today);
    await settleCycleSafely(deps, tenant, w.id);
  }

  const due = await deps.db
    .select()
    .from(subscriptions)
    .where(and(eq(subscriptions.tenantId, tenant.id), eq(subscriptions.status, 'active'), lte(subscriptions.nextOrderDate, today)));
  const result: ChargeRunResult = { raised: 0, skipped: 0, failed: 0 };
  for (const sub of due) {
    let outcome: ChargeOutcome;
    try {
      outcome = await raiseNextCharge(deps, tenant, sub, opts);
    } catch (err) {
      deps.log.error({ tenantId: tenant.id, subscriptionId: sub.id, err: errInfo(err) }, 'subscription charge failed');
      outcome = 'failed';
    }
    if (outcome === 'raised') result.raised++;
    else if (outcome === 'skipped') result.skipped++;
    else if (outcome === 'failed') result.failed++;
  }
  deps.log.info({ tenantId: tenant.id, ...result }, 'subscription charge run done');
  return result;
}

/**
 * Runs one subscription's cycle if its order date R has come (R <= today). Also called at AutoPay approval for the
 * first order. Order of work: re-fetch Cashfree status, build items at current prices, create order (deliver by
 * tomorrow + max days) + payment together, raise the charge for tomorrow, clear the date (the cycle is now in
 * progress until settleCycle), send the template. A failed raise leaves nothing behind and the date unchanged, so
 * the next run retries. Cycles that can't run (farm closed, paused, no products) move R one step on.
 */
export async function raiseNextCharge(
  deps: AppDeps,
  tenant: TenantConfig,
  sub: SubscriptionRow,
  opts: ChargeOpts = {},
): Promise<ChargeOutcome> {
  const sleep = opts.sleep ?? defaultSleep;
  const today = istToday(deps.now());
  const r = sub.nextOrderDate;
  const log = { tenantId: tenant.id, subscriptionId: sub.id, orderDate: r };
  if (sub.status !== 'active' || !r || r > today) return 'not_due';

  const [existing] = await deps.db
    .select({ id: payments.id })
    .from(payments)
    .where(and(eq(payments.subscriptionId, sub.id), eq(payments.forDeliveryDate, r)))
    .limit(1);
  if (existing) {
    // Raised by an earlier run that stopped before clearing the date.
    await advance(deps.db, sub, r, null);
    return 'already';
  }

  const settings = await getTenantSettings(deps.db, tenant.id, today);
  const skipTo = nextOrderAfterNoDelivery(r, sub.frequency, today);
  if (settings.farmClosed) {
    // Backlog #28: no order, no charge; the customer is told politely instead of getting the upcoming-charge message.
    if (await advance(deps.db, sub, r, skipTo)) {
      deps.log.info(log, 'subscription cycle skipped: farm closed');
      await notifyFarmClosedSkip(deps, tenant, sub, expectedDeliveryAround(skipTo, settings.deliveryDaysMax));
    }
    return 'skipped';
  }

  const remote = await withRetry(() => deps.payments.getSubscription(tenant, sub.id), sleep);
  if (remote.status === 'CUSTOMER_PAUSED') {
    await advance(deps.db, sub, r, skipTo);
    deps.log.info(log, 'subscription cycle skipped: paused by customer');
    return 'skipped';
  }
  if (remote.status !== 'ACTIVE') {
    // Ended or in-between: the status webhook settles the local state; nothing is charged.
    deps.log.warn({ ...log, remoteStatus: remote.status }, 'subscription not active at Cashfree; no charge');
    return 'skipped';
  }

  const lines = await currentLines(deps.db, tenant.id, sub.id);
  if (lines.length === 0) {
    await advance(deps.db, sub, r, skipTo);
    deps.log.warn(log, 'subscription cycle skipped: no active products left');
    return 'skipped';
  }

  const [customer] = await deps.db.select().from(customers).where(eq(customers.id, sub.customerId)).limit(1);
  if (!customer) throw new Error('subscription customer not found');

  const unitOf = (p: { pricePaise: number }) => subscriptionUnitPaise(p.pricePaise, settings.subscriptionDiscountPercent);
  // UPI AutoPay needs a day's notice before the debit: always charge tomorrow.
  const chargeDay = addDays(today, 1);
  const paymentId = randomUUID();
  let created: { orderId: string; amountPaise: number };
  try {
    created = await deps.db.transaction(async (tx) => {
      const order = await createOrder({ db: tx }, tenant, customer, {
        lines,
        address: sub.address,
        location: sub.location,
        status: 'payment_pending',
        source: 'subscription',
        subscriptionId: sub.id,
        deliveryDate: deliverBy(today, settings.deliveryDaysMax), // the farm works from the order day
        unitPrices: Object.fromEntries(lines.map((l) => [l.product.id, unitOf(l.product)])), // backlog #41
      });
      const chargeItems: ChargeItem[] = lines.map((l) => ({ productId: l.product.id, name: l.product.name, unitPricePaise: unitOf(l.product), quantity: l.quantity }));
      await tx.insert(payments).values({
        id: paymentId,
        tenantId: tenant.id,
        orderId: order.id,
        subscriptionId: sub.id,
        forDeliveryDate: r,
        chargeItems,
        kind: 'subscription_charge',
        providerRef: paymentId,
        amountPaise: order.totalPaise,
        status: 'created',
      });
      return { orderId: order.id, amountPaise: order.totalPaise };
    });
  } catch (err) {
    if (isUniqueViolation(err)) return 'already'; // a concurrent run got there first
    throw err;
  }

  try {
    await withRetry(
      () => deps.payments.raiseCharge(tenant, { subscriptionId: sub.id, paymentId, amountPaise: created.amountPaise, scheduleDate: chargeDay }),
      sleep,
    );
  } catch (err) {
    // The raise may have reached Cashfree even though we saw an error; a charge that exists must be kept.
    const exists = await deps.payments.getCharge(tenant, sub.id, paymentId).then(() => true, () => false);
    if (!exists) {
      await removeUnraised(deps.db, paymentId, created.orderId);
      deps.log.error({ ...log, err: errInfo(err) }, 'subscription charge raise failed; will retry next run');
      return 'failed';
    }
  }

  await advance(deps.db, sub, r, null);
  deps.log.info({ ...log, paymentId, chargeDay }, 'subscription charge raised');
  if (opts.silent) return 'raised';

  const amount = formatPaise(created.amountPaise).replace('₹', '');
  const window = windowText(settings.deliveryDaysMin, settings.deliveryDaysMax);
  const msg = templateMsg(UPCOMING_CHARGE_TEMPLATE, SUBSCRIPTION_TEMPLATE_LANG, [amount, window], {
    quickReplyPayloads: [`skip:${paymentId}`],
  });
  try {
    await sendAndLog(deps, tenant, customer, msg, `Upcoming charge ₹${amount}, delivery within ${window}`);
  } catch (err) {
    deps.log.error({ ...log, err: errInfo(err) }, 'upcoming charge message failed');
  }
  return 'raised';
}

/**
 * A charge still `created` the day after its charge day has missed its result webhook: ask Cashfree (the result is
 * applied as if the webhook came), so a lost webhook can't leave the subscription waiting forever.
 */
async function recheckStaleCharge(deps: AppDeps, tenant: TenantConfig, subscriptionId: string, today: string): Promise<void> {
  const [p] = await deps.db
    .select()
    .from(payments)
    .where(and(eq(payments.subscriptionId, subscriptionId), eq(payments.kind, 'subscription_charge')))
    .orderBy(desc(payments.forDeliveryDate), desc(payments.createdAt))
    .limit(1);
  // Order day R, charge day R+1: re-check from R+2.
  if (!p || p.status !== 'created' || !p.forDeliveryDate || addDays(p.forDeliveryDate, 2) > today) return;
  try {
    await onChargeResult(deps, tenant, subscriptionId, p.providerRef);
  } catch (err) {
    deps.log.error({ tenantId: tenant.id, subscriptionId, paymentId: p.id, err: errInfo(err) }, 'stale charge re-check failed');
  }
}

/**
 * After an event that ends a cycle (e.g. out for delivery marked late): settle it, and if the next order date is
 * already today, run that cycle now instead of waiting for the next morning's job. The raise runs in the
 * background so the caller (a vendor's status change) isn't held up by Cashfree retries.
 */
export async function settleAndRaiseIfDue(deps: AppDeps, tenant: TenantConfig, subscriptionId: string): Promise<void> {
  const next = await settleCycleSafely(deps, tenant, subscriptionId);
  if (!next || next > istToday(deps.now())) return;
  void (async () => {
    const [sub] = await deps.db.select().from(subscriptions).where(eq(subscriptions.id, subscriptionId)).limit(1);
    if (sub) await raiseNextCharge(deps, tenant, sub);
  })().catch((err) => deps.log.error({ tenantId: tenant.id, subscriptionId, err: errInfo(err) }, 'same-day raise after settle failed; daily run retries'));
}

/** Moves next_order_date from `from` to `to` (null = cycle in progress), only if it is still `from`. True if moved. */
async function advance(db: Db, sub: SubscriptionRow, from: string, to: string | null): Promise<boolean> {
  const rows = await db
    .update(subscriptions)
    .set({ nextOrderDate: to })
    .where(and(eq(subscriptions.id, sub.id), eq(subscriptions.nextOrderDate, from)))
    .returning({ id: subscriptions.id });
  return rows.length > 0;
}

async function notifyFarmClosedSkip(deps: AppDeps, tenant: TenantConfig, sub: SubscriptionRow, around: string): Promise<void> {
  try {
    const [customer] = await deps.db.select().from(customers).where(eq(customers.id, sub.customerId)).limit(1);
    if (!customer) return;
    const next = formatDeliveryDate(around);
    await sendAndLog(
      deps,
      tenant,
      customer,
      templateMsg(FARM_CLOSED_SKIP_TEMPLATE, SUBSCRIPTION_TEMPLATE_LANG, [next]),
      `Farm closed: this delivery skipped, next around ${next}`,
    );
  } catch (err) {
    deps.log.error({ tenantId: tenant.id, subscriptionId: sub.id, err: errInfo(err) }, 'farm closed skip message failed');
  }
}

/** Subscription items for products still active, at current prices; removed products are dropped. */
async function currentLines(db: Db, tenantId: string, subscriptionId: string) {
  const rows = await db
    .select({ product: products, quantity: subscriptionItems.quantity })
    .from(subscriptionItems)
    .innerJoin(products, eq(products.id, subscriptionItems.productId))
    .where(and(eq(subscriptionItems.subscriptionId, subscriptionId), eq(products.tenantId, tenantId), eq(products.active, true)));
  return rows;
}

async function removeUnraised(db: Db, paymentId: string, orderId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(payments).where(eq(payments.id, paymentId));
    await tx.delete(orderItems).where(eq(orderItems.orderId, orderId));
    await tx.delete(orders).where(eq(orders.id, orderId));
  });
}

function isUniqueViolation(err: unknown): boolean {
  for (let e: unknown = err, i = 0; e && typeof e === 'object' && i < 5; i++, e = (e as { cause?: unknown }).cause) {
    if ((e as { code?: unknown }).code === '23505') return true;
  }
  return false;
}
