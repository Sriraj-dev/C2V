import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { tenants } from '../db/schema.js';

export type TenantSettings = {
  supportPhone: string | null;
  welcomeImageUrl: string | null;
  deliveryFeePaise: number;
  minOrderPaise: number;
  /** Backlog #28: no new orders or subscriptions; subscription deliveries are skipped. */
  farmClosed: boolean;
  /** Backlog #37: closed through this IST date (inclusive); null = until switched off. */
  farmClosedUntil: string | null;
  /** Backlog #26: delivery window in days, 1-14, min <= max. */
  deliveryDaysMin: number;
  deliveryDaysMax: number;
  /** Backlog #41: percent off for subscriptions, 0-50. */
  subscriptionDiscountPercent: number;
  /** Backlog #29: an order form banner is set (the image itself comes from getOrderFormImage). */
  hasOrderFormImage: boolean;
};

/** Fields the vendor edits with PATCH /admin/settings (the banner has its own upload endpoint). */
export type TenantSettingsPatch = Partial<Omit<TenantSettings, 'hasOrderFormImage'>>;

/**
 * Pass `today` (IST, YYYY-MM-DD) wherever the farm-closed state matters: a "closed until" date that has passed
 * reads as open (farmClosed false, farmClosedUntil null), so the farm opens by itself without a job.
 */
export async function getTenantSettings(db: Db, tenantId: string, today?: string): Promise<TenantSettings> {
  // Explicit columns: this runs on most bot messages, so the ~100 KB banner is never loaded here.
  const [row] = await db
    .select({
      supportPhone: tenants.supportPhone,
      welcomeImageUrl: tenants.welcomeImageUrl,
      deliveryFeePaise: tenants.deliveryFeePaise,
      minOrderPaise: tenants.minOrderPaise,
      farmClosed: tenants.farmClosed,
      farmClosedUntil: tenants.farmClosedUntil,
      deliveryDaysMin: tenants.deliveryDaysMin,
      deliveryDaysMax: tenants.deliveryDaysMax,
      subscriptionDiscountPercent: tenants.subscriptionDiscountPercent,
      hasOrderFormImage: sql<boolean>`${tenants.orderFormImage} is not null`,
    })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  if (!row) throw new Error(`Tenant settings not found: ${tenantId}`);
  const s = { ...row, hasOrderFormImage: Boolean(row.hasOrderFormImage) };
  if (today && s.farmClosed && s.farmClosedUntil && s.farmClosedUntil < today) return { ...s, farmClosed: false, farmClosedUntil: null };
  return s;
}

/** The order form banner as base64 JPEG, or null when none is set. */
export async function getOrderFormImage(db: Db, tenantId: string): Promise<string | null> {
  const [row] = await db.select({ image: tenants.orderFormImage }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  return row?.image ?? null;
}

/** Sets (base64 JPEG) or clears (null) the order form banner. */
export async function setOrderFormImage(db: Db, tenantId: string, base64: string | null): Promise<TenantSettings> {
  const rows = await db.update(tenants).set({ orderFormImage: base64, updatedAt: new Date() }).where(eq(tenants.id, tenantId)).returning({ id: tenants.id });
  if (rows.length === 0) throw new Error(`Tenant settings not found: ${tenantId}`);
  return getTenantSettings(db, tenantId);
}

export async function updateTenantSettings(
  db: Db,
  tenantId: string,
  patch: TenantSettingsPatch,
  today?: string,
): Promise<TenantSettings> {
  const set: Partial<typeof tenants.$inferInsert> = {};
  if (patch.supportPhone !== undefined) set.supportPhone = patch.supportPhone;
  if (patch.welcomeImageUrl !== undefined) set.welcomeImageUrl = patch.welcomeImageUrl;
  if (patch.deliveryFeePaise !== undefined) set.deliveryFeePaise = patch.deliveryFeePaise;
  if (patch.minOrderPaise !== undefined) set.minOrderPaise = patch.minOrderPaise;
  if (patch.farmClosed !== undefined) set.farmClosed = patch.farmClosed;
  if (patch.farmClosedUntil !== undefined) set.farmClosedUntil = patch.farmClosedUntil;
  if (patch.farmClosed === false) set.farmClosedUntil = null; // opening clears the date
  if (patch.deliveryDaysMin !== undefined) set.deliveryDaysMin = patch.deliveryDaysMin;
  if (patch.deliveryDaysMax !== undefined) set.deliveryDaysMax = patch.deliveryDaysMax;
  if (patch.subscriptionDiscountPercent !== undefined) set.subscriptionDiscountPercent = patch.subscriptionDiscountPercent;
  if (Object.keys(set).length > 0) {
    const rows = await db.update(tenants).set({ ...set, updatedAt: new Date() }).where(eq(tenants.id, tenantId)).returning({ id: tenants.id });
    if (rows.length === 0) throw new Error(`Tenant settings not found: ${tenantId}`);
  }
  return getTenantSettings(db, tenantId, today);
}
