import { and, asc, count, eq, gt, gte, lt, lte, ne, sql } from 'drizzle-orm';
import { MAX_PRODUCT_SLOTS } from '../../channels/whatsapp/flows.js';
import type { Db } from '../../db/client.js';
import { productImages, products, tenants, type ProductRow } from '../../db/schema.js';
import { ApiError } from '../http.js';

export interface ProductView {
  id: string;
  sku: string;
  name: string;
  pricePaise: number;
  active: boolean;
  sortOrder: number;
  /** Backlog #42: a form picture is set (the image itself comes from GET /admin/products/:id/image). */
  hasImage: boolean;
  createdAt: string;
}

export interface ProductInput {
  sku: string;
  name: string;
  pricePaise: number;
  sortOrder?: number;
  active?: boolean;
}

export type ProductPatch = Partial<ProductInput>;

function toView(r: ProductRow, hasImage = false): ProductView {
  return {
    id: r.id,
    sku: r.sku,
    name: r.name,
    pricePaise: r.pricePaise,
    active: r.active,
    sortOrder: r.sortOrder,
    hasImage,
    createdAt: r.createdAt.toISOString(),
  };
}

const tooMany = () =>
  new ApiError(409, 'too_many_active_products', `At most ${MAX_PRODUCT_SLOTS} products can be active at once`);

export async function listProducts(db: Db, tenantId: string): Promise<ProductView[]> {
  const rows = await db
    .select({ p: products, img: productImages.productId })
    .from(products)
    .leftJoin(productImages, eq(productImages.productId, products.id))
    .where(eq(products.tenantId, tenantId))
    .orderBy(asc(products.sortOrder), asc(products.createdAt), asc(products.id));
  return rows.map((r) => toView(r.p, r.img !== null));
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Serialises concurrent product writes for one tenant, so the active count below can't race. */
async function lockTenant(tx: Tx, tenantId: string): Promise<void> {
  await tx.execute(sql`select id from ${tenants} where ${tenants.id} = ${tenantId} for no key update`);
}

async function otherActiveCount(tx: Tx, tenantId: string, excludeId?: string): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(products)
    .where(
      and(
        eq(products.tenantId, tenantId),
        eq(products.active, true),
        excludeId ? ne(products.id, excludeId) : undefined,
      ),
    );
  return Number(row?.n ?? 0);
}

export async function createProduct(db: Db, tenantId: string, input: ProductInput): Promise<ProductView> {
  return db.transaction(async (tx) => {
    await lockTenant(tx, tenantId);
    const active = input.active ?? true;
    if (active && (await otherActiveCount(tx, tenantId)) >= MAX_PRODUCT_SLOTS) throw tooMany();
    let sortOrder = input.sortOrder;
    if (sortOrder === undefined) {
      const [m] = await tx
        .select({ max: sql<number>`coalesce(max(${products.sortOrder}), 0)` })
        .from(products)
        .where(eq(products.tenantId, tenantId));
      sortOrder = Number(m?.max ?? 0) + 1;
    } else {
      // A place already taken pushes that product and the ones after it down (1,2,3 + new at 1 → 1,2,3,4).
      const [taken] = await tx
        .select({ id: products.id })
        .from(products)
        .where(and(eq(products.tenantId, tenantId), eq(products.sortOrder, sortOrder)))
        .limit(1);
      if (taken)
        await tx
          .update(products)
          .set({ sortOrder: sql`${products.sortOrder} + 1` })
          .where(and(eq(products.tenantId, tenantId), gte(products.sortOrder, sortOrder)));
    }
    const [row] = await tx
      .insert(products)
      .values({ tenantId, sku: input.sku, name: input.name, pricePaise: input.pricePaise, sortOrder, active })
      .returning();
    return toView(row!);
  });
}

/** Null when the product doesn't exist for this tenant. */
export async function updateProduct(
  db: Db,
  tenantId: string,
  id: string,
  patch: ProductPatch,
): Promise<ProductView | null> {
  return db.transaction(async (tx) => {
    await lockTenant(tx, tenantId);
    const [current] = await tx
      .select()
      .from(products)
      .where(and(eq(products.tenantId, tenantId), eq(products.id, id)))
      .limit(1);
    if (!current) return null;
    if (patch.active === true && !current.active && (await otherActiveCount(tx, tenantId, id)) >= MAX_PRODUCT_SLOTS) {
      throw tooMany();
    }
    // Moving a product: the ones it passes shift by one, so the order stays without duplicates.
    const from = current.sortOrder;
    const to = patch.sortOrder;
    if (to !== undefined && to !== from) {
      const others = and(eq(products.tenantId, tenantId), ne(products.id, id));
      if (to < from)
        await tx
          .update(products)
          .set({ sortOrder: sql`${products.sortOrder} + 1` })
          .where(and(others, gte(products.sortOrder, to), lt(products.sortOrder, from)));
      else
        await tx
          .update(products)
          .set({ sortOrder: sql`${products.sortOrder} - 1` })
          .where(and(others, gt(products.sortOrder, from), lte(products.sortOrder, to)));
    }
    const [row] = await tx
      .update(products)
      .set(patch)
      .where(and(eq(products.tenantId, tenantId), eq(products.id, id)))
      .returning();
    return toView(row!, await hasImage(tx, id));
  });
}

async function hasImage(tx: Tx | Db, productId: string): Promise<boolean> {
  const [r] = await tx.select({ id: productImages.productId }).from(productImages).where(eq(productImages.productId, productId)).limit(1);
  return Boolean(r);
}

/** Backlog #42: the product's form picture as base64 JPEG; null when none is set or the product isn't this tenant's. */
export async function getProductImage(db: Db, tenantId: string, productId: string): Promise<string | null> {
  const [r] = await db
    .select({ b64: productImages.imageB64 })
    .from(productImages)
    .where(and(eq(productImages.tenantId, tenantId), eq(productImages.productId, productId)))
    .limit(1);
  return r?.b64 ?? null;
}

/** Sets (base64 JPEG) or clears (null) the product's form picture. Null when the product isn't this tenant's. */
export async function setProductImage(db: Db, tenantId: string, productId: string, b64: string | null): Promise<ProductView | null> {
  const [p] = await db.select().from(products).where(and(eq(products.tenantId, tenantId), eq(products.id, productId))).limit(1);
  if (!p) return null;
  if (b64 === null) await db.delete(productImages).where(eq(productImages.productId, productId));
  else
    await db
      .insert(productImages)
      .values({ productId, tenantId, imageB64: b64 })
      .onConflictDoUpdate({ target: productImages.productId, set: { imageB64: b64, updatedAt: new Date() } });
  return toView(p, b64 !== null);
}
