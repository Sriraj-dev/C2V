import { Hono } from 'hono';
import { z } from 'zod';
import type { AppDeps } from '../../deps.js';
import { normalizePincode } from '../../domain/pincode.js';
import { ApiError, parseBody, type AdminEnv } from '../http.js';
import { createPincode, listPincodes, updatePincode } from './pincodes-repo.js';
import { searchAreas } from '../../domain/areas/index.js';
import { createProduct, getProductImage, listProducts, setProductImage, updateProduct } from './products-repo.js';
import { FORM_IMAGE_MAX_UPLOAD_BYTES, FORM_IMAGE_TYPES, FormImageError, shrinkProductImage } from '../../catalog/form-image.js';

const sku = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{1,40}$/, 'Use 1-40 letters, digits, - and _')
  .transform((s) => s.toUpperCase());
const name = z.string().trim().min(1).max(60);
const pricePaise = z.number().int().min(1).max(10_000_000);
const sortOrder = z.number().int().min(-1_000_000).max(1_000_000);

const productCreate = z
  .object({ sku, name, pricePaise, sortOrder: sortOrder.optional(), active: z.boolean().optional() })
  .strict();

const productPatch = z
  .object({ sku, name, pricePaise, sortOrder, active: z.boolean() })
  .partial()
  .strict()
  .refine((b) => Object.values(b).some((v) => v !== undefined), 'Provide at least one field');

/** Optional planning day 0-6 (backlog #26: the bot no longer uses it); null clears it. */
const weekday = z.number().int().min(0).max(6).nullable();
// Empty after trimming means no note.
const note = z
  .string()
  .trim()
  .max(120)
  .transform((s) => (s === '' ? null : s))
  .nullable();

/** Area name: trimmed, up to 60 characters; empty text clears it (null). */
const areaName = z
  .string()
  .trim()
  .max(60)
  .transform((s) => (s === '' ? null : s))
  .nullable();

const pincodeCreate = z
  .object({
    pincode: z
      .string()
      .transform((s, ctx) => {
        const p = normalizePincode(s);
        if (!p) ctx.addIssue({ code: 'custom', message: 'Must be a 6-digit pincode' });
        return p as string;
      }),
    deliveryWeekday: weekday.optional(),
    note: note.optional(),
    areaName: areaName.optional(),
    active: z.boolean().optional(),
  })
  .strict();

const pincodePatch = z
  .object({ deliveryWeekday: weekday, note, areaName, active: z.boolean() })
  .partial()
  .strict()
  .refine((b) => Object.values(b).some((v) => v !== undefined), 'Provide at least one field');

function idParam(raw: string): string {
  if (!z.string().uuid().safeParse(raw).success) throw new ApiError(404, 'not_found', 'Not found');
  return raw;
}

export function catalogRoutes(deps: AppDeps): Hono<AdminEnv> {
  const r = new Hono<AdminEnv>();

  r.get('/products', async (c) => c.json({ items: await listProducts(deps.db, c.get('tenant').id) }));

  r.post('/products', async (c) => {
    const body = await parseBody(c, productCreate);
    return c.json({ product: await createProduct(deps.db, c.get('tenant').id, body) }, 201);
  });

  r.patch('/products/:id', async (c) => {
    const id = idParam(c.req.param('id'));
    const patch = await parseBody(c, productPatch);
    const product = await updateProduct(deps.db, c.get('tenant').id, id, patch);
    if (!product) throw new ApiError(404, 'not_found', 'Not found');
    return c.json({ product });
  });

  // Backlog #42: one form picture per product. Upload is the raw image bytes (not JSON), like the banner.
  r.get('/products/:id/image', async (c) => {
    const b64 = await getProductImage(deps.db, c.get('tenant').id, idParam(c.req.param('id')));
    return c.json({ image: b64 ? `data:image/jpeg;base64,${b64}` : null });
  });

  r.put('/products/:id/image', async (c) => {
    const id = idParam(c.req.param('id'));
    const type = (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (!(FORM_IMAGE_TYPES as readonly string[]).includes(type)) {
      throw new ApiError(400, 'validation_error', `Content-Type must be one of ${FORM_IMAGE_TYPES.join(', ')}`);
    }
    if (Number(c.req.header('content-length') ?? 0) > FORM_IMAGE_MAX_UPLOAD_BYTES) throw imageTooLarge();
    const bytes = Buffer.from(await c.req.arrayBuffer());
    if (bytes.length === 0) throw new ApiError(400, 'validation_error', 'Empty image');
    if (bytes.length > FORM_IMAGE_MAX_UPLOAD_BYTES) throw imageTooLarge();
    let small: Buffer;
    try {
      small = await shrinkProductImage(bytes);
    } catch (err) {
      if (err instanceof FormImageError) throw new ApiError(422, 'invalid_image', err.message);
      throw err;
    }
    const product = await setProductImage(deps.db, c.get('tenant').id, id, small.toString('base64'));
    if (!product) throw new ApiError(404, 'not_found', 'Not found');
    return c.json({ product });
  });

  r.delete('/products/:id/image', async (c) => {
    const product = await setProductImage(deps.db, c.get('tenant').id, idParam(c.req.param('id')), null);
    if (!product) throw new ApiError(404, 'not_found', 'Not found');
    return c.json({ product });
  });

  r.get('/pincodes', async (c) => c.json({ items: await listPincodes(deps.db, c.get('tenant').id) }));

  // Backlog #24: search the bundled area list (name, other locality names or pincode digits).
  r.get('/areas/search', async (c) => {
    const q = (c.req.query('q') ?? '').trim();
    if (q.length > 60) throw new ApiError(400, 'validation_error', 'q must be at most 60 characters');
    const own = await listPincodes(deps.db, c.get('tenant').id);
    const added = new Set(own.map((p) => p.pincode));
    const items = searchAreas(q, 20, own).map((a) => ({ pincode: a.pincode, areaName: a.area, otherNames: a.others, added: added.has(a.pincode) }));
    return c.json({ items });
  });

  r.post('/pincodes', async (c) => {
    const body = await parseBody(c, pincodeCreate);
    return c.json({ pincode: await createPincode(deps.db, c.get('tenant').id, body) }, 201);
  });

  r.patch('/pincodes/:id', async (c) => {
    const id = idParam(c.req.param('id'));
    const patch = await parseBody(c, pincodePatch);
    const pincode = await updatePincode(deps.db, c.get('tenant').id, id, patch);
    if (!pincode) throw new ApiError(404, 'not_found', 'Not found');
    return c.json({ pincode });
  });

  return r;
}

const imageTooLarge = () => new ApiError(422, 'invalid_image', `Image is larger than ${FORM_IMAGE_MAX_UPLOAD_BYTES / 1024 / 1024} MB`);
