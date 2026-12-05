import { Hono } from 'hono';
import { z } from 'zod';
import type { AppDeps } from '../../deps.js';
import { resolveMapsCoords } from '../../domain/maps-link.js';
import { ApiError, parseBody, type AdminEnv } from '../http.js';
import {
  MAX_PICKUP_POINTS,
  countPickupPoints,
  createPickupPoint,
  deletePickupPoint,
  listPickupPoints,
  toView,
  updatePickupPoint,
} from './pickup-points-repo.js';

// Backlog #38. The name is the form dropdown's title (Meta caps it at 30), the description shows under it.
const name = z.string().trim().min(1).max(30);
const description = z.string().trim().min(1).max(100);
const mapsUrl = z
  .string()
  .trim()
  .max(500)
  .refine((s) => {
    try {
      return new URL(s).protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Must be an https link')
  .nullable();

const createBody = z.object({ name, description, mapsUrl: mapsUrl.optional() }).strict();
const patchBody = z
  .object({ name, description, mapsUrl })
  .partial()
  .strict()
  .refine((b) => Object.values(b).some((v) => v !== undefined), 'Provide at least one field');

function idParam(raw: string): string {
  if (!z.string().uuid().safeParse(raw).success) throw new ApiError(404, 'not_found', 'Not found');
  return raw;
}

export function pickupPointRoutes(deps: AppDeps): Hono<AdminEnv> {
  const r = new Hono<AdminEnv>();
  // Coordinates for the location pin; a link without them is still kept (it's the "Open in Maps" link).
  const pin = async (url: string | null) =>
    url ? ((await resolveMapsCoords(url, deps.fetch)) ?? { latitude: null, longitude: null }) : { latitude: null, longitude: null };

  r.get('/pickup-points', async (c) => c.json({ items: (await listPickupPoints(deps.db, c.get('tenant').id)).map(toView) }));

  r.post('/pickup-points', async (c) => {
    const tenantId = c.get('tenant').id;
    const body = await parseBody(c, createBody);
    if ((await countPickupPoints(deps.db, tenantId)) >= MAX_PICKUP_POINTS) {
      throw new ApiError(422, 'too_many_pickup_points', `At most ${MAX_PICKUP_POINTS} pickup points`);
    }
    const url = body.mapsUrl ?? null;
    const row = await createPickupPoint(deps.db, tenantId, { name: body.name, description: body.description, mapsUrl: url, ...(await pin(url)) });
    return c.json({ pickupPoint: toView(row) }, 201);
  });

  r.patch('/pickup-points/:id', async (c) => {
    const id = idParam(c.req.param('id'));
    const body = await parseBody(c, patchBody);
    const row = await updatePickupPoint(deps.db, c.get('tenant').id, id, {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.description !== undefined ? { description: body.description } : {}),
      ...(body.mapsUrl !== undefined ? { mapsUrl: body.mapsUrl, ...(await pin(body.mapsUrl)) } : {}),
    });
    if (!row) throw new ApiError(404, 'not_found', 'Not found');
    return c.json({ pickupPoint: toView(row) });
  });

  r.delete('/pickup-points/:id', async (c) => {
    const id = idParam(c.req.param('id'));
    if (!(await deletePickupPoint(deps.db, c.get('tenant').id, id))) throw new ApiError(404, 'not_found', 'Not found');
    return c.body(null, 204);
  });

  return r;
}
