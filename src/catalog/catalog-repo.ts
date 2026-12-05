import { and, asc, eq, inArray, isNotNull } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { pincodes, productImages, products, type PincodeRow, type ProductRow } from '../db/schema.js';

export type Product = ProductRow;
export type Pincode = PincodeRow;

export async function listActiveProducts(db: Db, tenantId: string): Promise<Product[]> {
  return db
    .select()
    .from(products)
    .where(and(eq(products.tenantId, tenantId), eq(products.active, true)))
    .orderBy(asc(products.sortOrder), asc(products.createdAt), asc(products.id));
}

export async function findActivePincode(db: Db, tenantId: string, pincode: string): Promise<Pincode | null> {
  const [row] = await db
    .select()
    .from(pincodes)
    .where(and(eq(pincodes.tenantId, tenantId), eq(pincodes.pincode, pincode), eq(pincodes.active, true)))
    .limit(1);
  return row ?? null;
}

/** Distinct area names of the tenant's active pincodes, A–Z (backlog #24). Pincodes without a name are left out. */
export async function listServedAreas(db: Db, tenantId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ areaName: pincodes.areaName })
    .from(pincodes)
    .where(and(eq(pincodes.tenantId, tenantId), eq(pincodes.active, true), isNotNull(pincodes.areaName)));
  return rows.map((r) => r.areaName!).sort((a, b) => a.localeCompare(b));
}

/** Backlog #42: form pictures (base64 JPEG) of the given products, by product id; products without one are absent. */
export async function getProductImages(db: Db, tenantId: string, productIds: string[]): Promise<Map<string, string>> {
  if (productIds.length === 0) return new Map();
  const rows = await db
    .select({ id: productImages.productId, b64: productImages.imageB64 })
    .from(productImages)
    .where(and(eq(productImages.tenantId, tenantId), inArray(productImages.productId, productIds)));
  return new Map(rows.map((r) => [r.id, r.b64]));
}
