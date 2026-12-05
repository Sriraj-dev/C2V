import { and, asc, count, eq } from 'drizzle-orm';
import type { Db } from '../../db/client.js';
import { pickupPoints, type PickupPointRow } from '../../db/schema.js';

/** Backlog #38: the dropdown in the order form stays short. */
export const MAX_PICKUP_POINTS = 10;

export type PickupPointView = { id: string; name: string; description: string; mapsUrl: string | null; hasPin: boolean; createdAt: string };

export const toView = (r: PickupPointRow): PickupPointView => ({
  id: r.id,
  name: r.name,
  description: r.description,
  mapsUrl: r.mapsUrl,
  hasPin: r.latitude !== null && r.longitude !== null,
  createdAt: r.createdAt.toISOString(),
});

export async function listPickupPoints(db: Db, tenantId: string): Promise<PickupPointRow[]> {
  return db.select().from(pickupPoints).where(eq(pickupPoints.tenantId, tenantId)).orderBy(asc(pickupPoints.createdAt), asc(pickupPoints.id));
}

export async function getPickupPoint(db: Db, tenantId: string, id: string): Promise<PickupPointRow | null> {
  const [row] = await db.select().from(pickupPoints).where(and(eq(pickupPoints.tenantId, tenantId), eq(pickupPoints.id, id))).limit(1);
  return row ?? null;
}

export async function countPickupPoints(db: Db, tenantId: string): Promise<number> {
  const [row] = await db.select({ n: count() }).from(pickupPoints).where(eq(pickupPoints.tenantId, tenantId));
  return row?.n ?? 0;
}

type Fields = { name: string; description: string; mapsUrl: string | null; latitude: number | null; longitude: number | null };

export async function createPickupPoint(db: Db, tenantId: string, f: Fields): Promise<PickupPointRow> {
  const [row] = await db.insert(pickupPoints).values({ tenantId, ...f }).returning();
  return row!;
}

export async function updatePickupPoint(db: Db, tenantId: string, id: string, f: Partial<Fields>): Promise<PickupPointRow | null> {
  const [row] = await db.update(pickupPoints).set(f).where(and(eq(pickupPoints.tenantId, tenantId), eq(pickupPoints.id, id))).returning();
  return row ?? null;
}

/** Past orders keep their own snapshot, so a point can always be deleted. */
export async function deletePickupPoint(db: Db, tenantId: string, id: string): Promise<boolean> {
  const rows = await db.delete(pickupPoints).where(and(eq(pickupPoints.tenantId, tenantId), eq(pickupPoints.id, id))).returning({ id: pickupPoints.id });
  return rows.length > 0;
}
