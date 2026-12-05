import { beforeEach, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { FORM_IMAGE_MAX_BYTES } from '../../src/catalog/form-image.js';
import { getOrderFormImage, getTenantSettings } from '../../src/tenants/settings-repo.js';
import { setupAdminTest, type AdminLogin, type AdminTest } from '../helpers/admin.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
let t: AdminTest;
let auth: AdminLogin;

beforeEach(async () => {
  t = await setupAdminTest();
  auth = await t.login();
});

const patch = (body: unknown, headers: Record<string, string> = auth.headers) =>
  t.app.request('/admin/settings', {
    method: 'PATCH',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('/admin/settings', () => {
  it('requires auth', async () => {
    expect((await t.app.request('/admin/settings')).status).toBe(401);
    expect((await patch({ minOrderPaise: 1 }, {})).status).toBe(401);
  });

  it('GET returns the contract shape', async () => {
    const res = await t.app.request('/admin/settings', { headers: auth.headers });
    expect(res.status).toBe(200);
    const { settings } = (await res.json()) as any;
    expect(Object.keys(settings).sort()).toEqual(['deliveryDaysMax', 'deliveryDaysMin', 'deliveryFeePaise', 'farmClosed', 'farmClosedUntil', 'hasOrderFormImage', 'minOrderPaise', 'subscriptionDiscountPercent', 'supportPhone', 'welcomeImageUrl']);
    expect(settings.farmClosed).toBe(false);
    expect(settings).toMatchObject({ deliveryDaysMin: 3, deliveryDaysMax: 4 });
    expect(settings.hasOrderFormImage).toBe(false);
  });

  it('partial PATCH persists and leaves other fields', async () => {
    await patch({ deliveryFeePaise: 2000 });
    const res = await patch({ minOrderPaise: 30000, welcomeImageUrl: 'https://x.example/a.jpg' });
    expect(res.status).toBe(200);
    const { settings } = (await res.json()) as any;
    expect(settings).toMatchObject({ deliveryFeePaise: 2000, minOrderPaise: 30000, welcomeImageUrl: 'https://x.example/a.jpg' });
    expect(await getTenantSettings(t.db, 'test')).toEqual(settings);
  });

  it('farmClosed toggles on and off and must be a boolean (backlog #28)', async () => {
    expect(((await (await patch({ farmClosed: true })).json()) as any).settings.farmClosed).toBe(true);
    expect((await getTenantSettings(t.db, 'test')).farmClosed).toBe(true);
    expect(((await (await patch({ farmClosed: false })).json()) as any).settings.farmClosed).toBe(false);
    expect((await patch({ farmClosed: 'yes' })).status).toBe(400);
    expect((await patch({ farmClosed: null })).status).toBe(400);
  });

  it('farm closed until a date: inclusive, opens by itself after it, cleared when opened (backlog #37)', async () => {
    // The admin tests' clock is 2026-01-01.
    const res = await patch({ farmClosed: true, farmClosedUntil: '2026-01-05' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).settings).toMatchObject({ farmClosed: true, farmClosedUntil: '2026-01-05' });
    expect((await patch({ farmClosedUntil: '2025-12-31' })).status).toBe(400); // in the past
    expect((await patch({ farmClosedUntil: 'soon' })).status).toBe(400);
    expect(((await (await patch({ farmClosedUntil: null })).json()) as any).settings).toMatchObject({ farmClosed: true, farmClosedUntil: null });
    expect(((await (await patch({ farmClosed: false })).json()) as any).settings.farmClosedUntil).toBeNull();
    expect((await patch({ farmClosedUntil: '2026-01-05' })).status).toBe(400); // only while closed
    // The date has passed: the farm reads as open.
    await t.db.update((await import('../../src/db/schema.js')).tenants).set({ farmClosed: true, farmClosedUntil: '2025-12-31' });
    const after = ((await (await t.app.request('/admin/settings', { headers: auth.headers })).json()) as any).settings;
    expect(after).toMatchObject({ farmClosed: false, farmClosedUntil: null });
  });

  it('subscription discount: whole percent 0-50, default 0 (backlog #41)', async () => {
    expect((await getTenantSettings(t.db, 'test')).subscriptionDiscountPercent).toBe(0);
    expect(((await (await patch({ subscriptionDiscountPercent: 10 })).json()) as any).settings.subscriptionDiscountPercent).toBe(10);
    for (const bad of [-1, 51, 5.5, '10', null]) expect((await patch({ subscriptionDiscountPercent: bad })).status).toBe(400);
    // Changing it refreshes the /Subscribe description on the number; other fields don't.
    expect(t.wa.commandsSet).toEqual([10]);
    await patch({ subscriptionDiscountPercent: 10 });
    await patch({ minOrderPaise: 100 });
    expect(t.wa.commandsSet).toEqual([10]);
    t.wa.failNextCommands = new Error('meta down');
    expect((await patch({ subscriptionDiscountPercent: 5 })).status).toBe(200); // best effort
  });

  it('delivery window: 1-14 whole days, min not above max (backlog #26)', async () => {
    const ok = await patch({ deliveryDaysMin: 2, deliveryDaysMax: 5 });
    expect(ok.status).toBe(200);
    expect(await getTenantSettings(t.db, 'test')).toMatchObject({ deliveryDaysMin: 2, deliveryDaysMax: 5 });
    for (const bad of [{ deliveryDaysMin: 0 }, { deliveryDaysMax: 15 }, { deliveryDaysMin: 1.5 }, { deliveryDaysMin: 4, deliveryDaysMax: 3 }]) {
      expect((await patch(bad)).status).toBe(400);
    }
    // Only min sent, above the stored max (5).
    const res = await patch({ deliveryDaysMin: 6 });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error.code).toBe('validation_error');
    expect(await getTenantSettings(t.db, 'test')).toMatchObject({ deliveryDaysMin: 2, deliveryDaysMax: 5 });
    expect((await patch({ deliveryDaysMax: 2 })).status).toBe(200);
  });

  it('trims whitespace before validating', async () => {
    const res = await patch({ welcomeImageUrl: '  https://x.example/y.jpg ', supportPhone: ' 9398651343 ' });
    expect(res.status).toBe(200);
    expect(await getTenantSettings(t.db, 'test')).toMatchObject({
      welcomeImageUrl: 'https://x.example/y.jpg',
      supportPhone: '919398651343',
    });
  });

  it('normalizes supportPhone and allows null to clear', async () => {
    const res = await patch({ supportPhone: '9398651343' });
    expect(((await res.json()) as any).settings.supportPhone).toBe('919398651343');
    expect((await getTenantSettings(t.db, 'test')).supportPhone).toBe('919398651343');
    const cleared = await patch({ supportPhone: null, welcomeImageUrl: null });
    expect(((await cleared.json()) as any).settings.supportPhone).toBeNull();
  });

  it.each([
    [{ supportPhone: '12345' }],
    [{ welcomeImageUrl: 'http://x.example/a.jpg' }],
    [{ welcomeImageUrl: 'not a url' }],
    [{ deliveryFeePaise: -1 }],
    [{ minOrderPaise: 10_000_001 }],
    [{ deliveryFeePaise: 1.5 }],
    [{}],
    [{ tenantId: 'other' }],
    [{ minOrderPaise: 1, bogus: 1 }],
    [{ hasOrderFormImage: true }],
  ])('rejects %j with 400', async (body) => {
    const res = await patch(body);
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error.code).toBe('validation_error');
  });

  it("a test PATCH doesn't change other's row", async () => {
    const before = await getTenantSettings(t.db, 'other');
    await patch({ deliveryFeePaise: 9999, supportPhone: '9398651343' });
    expect(await getTenantSettings(t.db, 'other')).toEqual(before);
  });
});

describe('/admin/settings/order-form-image (backlog #29)', () => {
  const url = '/admin/settings/order-form-image';
  const put = (body: BodyInit, type = 'image/png', headers: Record<string, string> = auth.headers) =>
    t.app.request(url, { method: 'PUT', headers: { ...headers, 'content-type': type }, body });
  // A noisy 2000x1200 photo-like PNG (several MB) so shrinking really has to work.
  const bigPng = () => {
    const w = 2000, h = 1200;
    const raw = Buffer.alloc(w * h * 3);
    for (let i = 0; i < raw.length; i++) raw[i] = (i * 7919 + ((i / 3) | 0) % 251) & 0xff;
    return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
  };

  it('requires auth', async () => {
    expect((await t.app.request(url)).status).toBe(401);
    expect((await put(new Uint8Array([1]), 'image/png', {})).status).toBe(401);
    expect((await t.app.request(url, { method: 'DELETE' })).status).toBe(401);
  });

  it('upload shrinks to a small JPEG, GET returns it, DELETE clears it', async () => {
    expect(((await (await t.app.request(url, { headers: auth.headers })).json()) as any).image).toBeNull();
    const res = await put(new Uint8Array(await bigPng()));
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).settings.hasOrderFormImage).toBe(true);
    const stored = Buffer.from((await getOrderFormImage(t.db, 'test'))!, 'base64');
    expect(stored.length).toBeLessThanOrEqual(FORM_IMAGE_MAX_BYTES);
    expect((await sharp(stored).metadata()).format).toBe('jpeg');
    const got = (await (await t.app.request(url, { headers: auth.headers })).json()) as any;
    expect(got.image.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(await getOrderFormImage(t.db, 'other')).toBeNull();

    const del = await t.app.request(url, { method: 'DELETE', headers: auth.headers });
    expect(((await del.json()) as any).settings.hasOrderFormImage).toBe(false);
    expect(await getOrderFormImage(t.db, 'test')).toBeNull();
  });

  it('rejects a wrong content type (400), an empty body (400) and a non-image (422)', async () => {
    expect((await put('{}', 'application/json')).status).toBe(400);
    expect((await put(new Uint8Array(0))).status).toBe(400);
    const bad = await put(new Uint8Array([1, 2, 3, 4]), 'image/jpeg');
    expect(bad.status).toBe(422);
    expect(((await bad.json()) as any).error.code).toBe('invalid_image');
    expect(await getOrderFormImage(t.db, 'test')).toBeNull();
  });
});
