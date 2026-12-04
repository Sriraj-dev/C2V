import { and, asc, eq, isNotNull } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { pincodes, products, type PincodeRow, type ProductRow } from '../db/schema.js';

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
