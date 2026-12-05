import { Hono } from 'hono';
import { z } from 'zod';
import type { AppDeps } from '../../deps.js';
import { istToday } from '../../domain/delivery-date.js';
import { normalizeIndianPhone } from '../../domain/phone.js';
import { FORM_IMAGE_MAX_UPLOAD_BYTES, FORM_IMAGE_TYPES, FormImageError, shrinkFormImage } from '../../catalog/form-image.js';
import { getOrderFormImage, getTenantSettings, setOrderFormImage, updateTenantSettings } from '../../tenants/settings-repo.js';
import { ApiError, parseBody, type AdminEnv } from '../http.js';
import { errInfo } from '../../bot/log.js';

const paise = z.number().int().min(0).max(10_000_000);
const days = z.number().int().min(1).max(14);

const patchBody = z
  .object({
    supportPhone: z
      .string()
      .trim()
      .transform((s, ctx) => {
        const p = normalizeIndianPhone(s);
        if (!p) ctx.addIssue({ code: 'custom', message: 'Invalid Indian mobile number' });
        return p as string;
      })
      .nullable(),
    welcomeImageUrl: z
      .string()
      .trim()
      .max(2000)
      .refine((s) => {
        try {
          return new URL(s).protocol === 'https:';
        } catch {
          return false;
        }
      }, 'Must be an https URL')
      .nullable(),
    deliveryFeePaise: paise,
    minOrderPaise: paise,
    farmClosed: z.boolean(),
    farmClosedUntil: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
      .refine((s) => {
        const d = new Date(`${s}T00:00:00Z`);
        return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
      }, 'Not a real date')
      .nullable(),
    deliveryDaysMin: days,
    deliveryDaysMax: days,
    subscriptionDiscountPercent: z.number().int().min(0).max(50),
  })
  .partial()
  .strict()
  .refine((b) => Object.values(b).some((v) => v !== undefined), 'Provide at least one field');

export function settingsRoutes(deps: AppDeps): Hono<AdminEnv> {
  const r = new Hono<AdminEnv>();

  r.get('/settings', async (c) => c.json({ settings: await getTenantSettings(deps.db, c.get('tenant').id, istToday(deps.now())) }));

  r.patch('/settings', async (c) => {
    const patch = await parseBody(c, patchBody);
    const today = istToday(deps.now());
    if (patch.farmClosedUntil) {
      // Backlog #37: a future (or today's) date, and only while the farm is closed.
      const closed = patch.farmClosed ?? (await getTenantSettings(deps.db, c.get('tenant').id, today)).farmClosed;
      const issue =
        patch.farmClosedUntil < today ? 'Must be today or later' : !closed ? 'Only while the farm is closed' : null;
      if (issue) throw new ApiError(400, 'validation_error', 'Invalid request', [{ path: 'farmClosedUntil', message: issue }]);
    }
    if (patch.deliveryDaysMin !== undefined || patch.deliveryDaysMax !== undefined) {
      // Checked against the stored values, so sending only one of the two can't make min > max.
      const cur = await getTenantSettings(deps.db, c.get('tenant').id);
      if ((patch.deliveryDaysMin ?? cur.deliveryDaysMin) > (patch.deliveryDaysMax ?? cur.deliveryDaysMax)) {
        throw new ApiError(400, 'validation_error', 'Invalid request', [
          { path: 'deliveryDaysMin', message: 'Must not be more than deliveryDaysMax' },
        ]);
      }
    }
    const before = patch.subscriptionDiscountPercent !== undefined ? await getTenantSettings(deps.db, c.get('tenant').id) : null;
    const settings = await updateTenantSettings(deps.db, c.get('tenant').id, patch, today);
    if (before && before.subscriptionDiscountPercent !== settings.subscriptionDiscountPercent) {
      // Backlog #41: the /Subscribe description lives on the number at Meta; best effort, the setting is saved either way.
      try {
        await deps.whatsapp.setCommands(c.get('tenant'), { subscribeDiscount: settings.subscriptionDiscountPercent });
      } catch (err) {
        deps.log.warn({ tenantId: c.get('tenant').id, err: errInfo(err) }, 'slash command refresh failed');
      }
    }
    return c.json({ settings });
  });

  // Backlog #29: order form banner. Upload is the raw image bytes (not JSON); the server shrinks it to fit WhatsApp.
  r.get('/settings/order-form-image', async (c) => {
    const b64 = await getOrderFormImage(deps.db, c.get('tenant').id);
    return c.json({ image: b64 ? `data:image/jpeg;base64,${b64}` : null });
  });

  r.put('/settings/order-form-image', async (c) => {
    const type = (c.req.header('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (!(FORM_IMAGE_TYPES as readonly string[]).includes(type)) {
      throw new ApiError(400, 'validation_error', `Content-Type must be one of ${FORM_IMAGE_TYPES.join(', ')}`);
    }
    if (Number(c.req.header('content-length') ?? 0) > FORM_IMAGE_MAX_UPLOAD_BYTES) throw tooLarge();
    const bytes = Buffer.from(await c.req.arrayBuffer());
    if (bytes.length === 0) throw new ApiError(400, 'validation_error', 'Empty image');
    if (bytes.length > FORM_IMAGE_MAX_UPLOAD_BYTES) throw tooLarge();
    let small: Buffer;
    try {
      small = await shrinkFormImage(bytes);
    } catch (err) {
      if (err instanceof FormImageError) throw new ApiError(422, 'invalid_image', err.message);
      throw err;
    }
    return c.json({ settings: await setOrderFormImage(deps.db, c.get('tenant').id, small.toString('base64')) });
  });

  r.delete('/settings/order-form-image', async (c) => c.json({ settings: await setOrderFormImage(deps.db, c.get('tenant').id, null) }));

  return r;
}

const tooLarge = () => new ApiError(422, 'invalid_image', `Image is larger than ${FORM_IMAGE_MAX_UPLOAD_BYTES / 1024 / 1024} MB`);
