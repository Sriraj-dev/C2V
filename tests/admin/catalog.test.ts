import sharp from 'sharp';
import { beforeEach, describe, expect, it } from 'vitest';
import { PRODUCT_IMAGE_MAX_BYTES } from '../../src/catalog/form-image.js';
import { findActivePincode, getProductImages } from '../../src/catalog/catalog-repo.js';
import { pincodes, products } from '../../src/db/schema.js';
import { setupAdminTest, type AdminLogin, type AdminTest } from '../helpers/admin.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
let t: AdminTest;
let auth: AdminLogin;

beforeEach(async () => {
  t = await setupAdminTest();
  auth = await t.login();
});

const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = auth.headers) =>
  t.app.request(`/admin${path}`, {
    method,
    headers: { ...headers, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const mk = async (n: number, tenantId = 'test', active = true) => {
  const rows = await t.db
    .insert(products)
    .values(Array.from({ length: n }, (_, i) => ({ tenantId, sku: `S${i}`, name: `P${i}`, pricePaise: 100, active, sortOrder: i })))
    .returning();
  return rows;
};

describe('/admin/products', () => {
  it('requires auth', async () => {
    expect((await send('GET', '/products', undefined, {})).status).toBe(401);
    expect((await send('POST', '/products', {}, {})).status).toBe(401);
  });

  it('creates (sku uppercased/trimmed, default sortOrder = max+1, active default) and lists sorted', async () => {
    const a = await send('POST', '/products', { sku: ' tray-30 ', name: ' Tray of 30 ', pricePaise: 18000 });
    expect(a.status).toBe(201);
    const { product } = (await a.json()) as any;
    expect(product).toMatchObject({ sku: 'TRAY-30', name: 'Tray of 30', pricePaise: 18000, active: true, sortOrder: 1 });
    expect(Object.keys(product).sort()).toEqual(['active', 'createdAt', 'hasImage', 'id', 'name', 'pricePaise', 'sku', 'sortOrder']);
    const b = (await (await send('POST', '/products', { sku: 'B', name: 'B', pricePaise: 1, sortOrder: 0 })).json()) as any;
    const c = (await (await send('POST', '/products', { sku: 'C', name: 'C', pricePaise: 1 })).json()) as any;
    expect(c.product.sortOrder).toBe(2);
    const list = (await (await send('GET', '/products')).json()) as any;
    expect(list.items.map((p: any) => p.sku)).toEqual(['B', 'TRAY-30', 'C']);
    expect(b.product.sortOrder).toBe(0);
  });

  it('a sort order already taken pushes the others down (1,2,3 + new at 1 = 1,2,3,4)', async () => {
    for (const s of ['A', 'B', 'C']) await send('POST', '/products', { sku: s, name: s, pricePaise: 1 });
    await send('POST', '/products', { sku: 'N', name: 'N', pricePaise: 1, sortOrder: 1 });
    const order = async () => ((await (await send('GET', '/products')).json()) as any).items.map((p: any) => `${p.sku}${p.sortOrder}`);
    expect(await order()).toEqual(['N1', 'A2', 'B3', 'C4']);
    const c = ((await (await send('GET', '/products')).json()) as any).items.find((p: any) => p.sku === 'C');
    await send('PATCH', `/products/${c.id}`, { sortOrder: 2 }); // move up: the ones between shift down
    expect(await order()).toEqual(['N1', 'C2', 'A3', 'B4']);
    await send('PATCH', `/products/${c.id}`, { sortOrder: 4 }); // move down: the ones between shift up
    expect(await order()).toEqual(['N1', 'A2', 'B3', 'C4']);
  });

  it('deliveryWeekday is optional and can be cleared (backlog #26)', async () => {
    const res = await send('POST', '/pincodes', { pincode: '560034' });
    expect(res.status).toBe(201);
    const { pincode } = (await res.json()) as any;
    expect(pincode.deliveryWeekday).toBeNull();
    const set = await send('PATCH', `/pincodes/${pincode.id}`, { deliveryWeekday: 2 });
    expect(((await set.json()) as any).pincode.deliveryWeekday).toBe(2);
    const cleared = await send('PATCH', `/pincodes/${pincode.id}`, { deliveryWeekday: null });
    expect(cleared.status).toBe(200);
    expect(((await cleared.json()) as any).pincode.deliveryWeekday).toBeNull();
  });

  it('validates bodies', async () => {
    for (const body of [
      { sku: 'bad sku', name: 'x', pricePaise: 1 },
      { sku: 'straße', name: 'x', pricePaise: 1 },
      { sku: '', name: 'x', pricePaise: 1 },
      { sku: 'A', name: '  ', pricePaise: 1 },
      { sku: 'A', name: 'x'.repeat(61), pricePaise: 1 },
      { sku: 'A', name: 'x', pricePaise: 0 },
      { sku: 'A', name: 'x', pricePaise: 10_000_001 },
      { sku: 'A', name: 'x', pricePaise: 1.5 },
      { sku: 'A', name: 'x', pricePaise: 1, tenantId: 'other' },
    ]) {
      const res = await send('POST', '/products', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(((await res.json()) as any).error.code).toBe('validation_error');
    }
  });

  it('rejects a duplicate SKU with 409 conflict; same SKU under another tenant is fine', async () => {
    await mk(1, 'other');
    const ok = await send('POST', '/products', { sku: 's0', name: 'x', pricePaise: 1 });
    expect(ok.status).toBe(201);
    const dup = await send('POST', '/products', { sku: 'S0', name: 'y', pricePaise: 1 });
    expect(dup.status).toBe(409);
    expect(((await dup.json()) as any).error.code).toBe('conflict');
  });

  it('PATCH is partial, persists, and rejects empty/unknown bodies and duplicate sku', async () => {
    const [p, q] = await mk(2);
    const res = await send('PATCH', `/products/${p!.id}`, { name: ' New ', pricePaise: 500 });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).product).toMatchObject({ id: p!.id, sku: 'S0', name: 'New', pricePaise: 500 });
    const renamed = await send('PATCH', `/products/${p!.id}`, { sku: ' new-sku ' });
    expect(renamed.status).toBe(200);
    expect(((await renamed.json()) as any).product.sku).toBe('NEW-SKU');
    for (const bad of [{ pricePaise: 0 }, { pricePaise: 10_000_001 }, { sku: 'straße' }]) {
      expect((await send('PATCH', `/products/${p!.id}`, bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await send('PATCH', `/products/${p!.id}`, {})).status).toBe(400);
    expect((await send('PATCH', `/products/${p!.id}`, { bogus: 1 })).status).toBe(400);
    const dup = await send('PATCH', `/products/${p!.id}`, { sku: q!.sku });
    expect(dup.status).toBe(409);
    expect(((await dup.json()) as any).error.code).toBe('conflict');
  });

  it('enforces the 8-active limit on create and on activation, not on other edits', async () => {
    const rows = await mk(8);
    const ninth = await send('POST', '/products', { sku: 'NINE', name: 'x', pricePaise: 1 });
    expect(ninth.status).toBe(409);
    expect(((await ninth.json()) as any).error.code).toBe('too_many_active_products');
    // inactive 9th is allowed, activating it is not
    const inactive = await send('POST', '/products', { sku: 'NINE', name: 'x', pricePaise: 1, active: false });
    expect(inactive.status).toBe(201);
    const id = ((await inactive.json()) as any).product.id;
    const act = await send('PATCH', `/products/${id}`, { active: true });
    expect(act.status).toBe(409);
    expect(((await act.json()) as any).error.code).toBe('too_many_active_products');
    // editing an already-active one is fine, even sending active:true
    expect((await send('PATCH', `/products/${rows[0]!.id}`, { name: 'Renamed' })).status).toBe(200);
    expect((await send('PATCH', `/products/${rows[0]!.id}`, { active: true })).status).toBe(200);
    // deactivating frees a slot
    expect((await send('PATCH', `/products/${rows[1]!.id}`, { active: false })).status).toBe(200);
    expect((await send('PATCH', `/products/${id}`, { active: true })).status).toBe(200);
  });

  it('other tenant products count nothing and are 404', async () => {
    await mk(8, 'other');
    expect((await send('POST', '/products', { sku: 'A', name: 'x', pricePaise: 1 })).status).toBe(201);
    const [theirs] = await t.db
      .insert(products)
      .values({ tenantId: 'other', sku: 'EXTRA', name: 'x', pricePaise: 1 })
      .returning();
    expect((await send('PATCH', `/products/${theirs!.id}`, { name: 'x' })).status).toBe(404);
    expect((await send('PATCH', '/products/not-a-uuid', { name: 'x' })).status).toBe(404);
    const list = (await (await send('GET', '/products')).json()) as any;
    expect(list.items).toHaveLength(1);
  });

  it('concurrent creates cannot exceed 8 active', async () => {
    await mk(7);
    const rs = await Promise.all(
      [1, 2, 3].map((i) => send('POST', '/products', { sku: `N${i}`, name: 'x', pricePaise: 1 })),
    );
    const statuses = rs.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409, 409]);
  });
});

describe('/admin/pincodes', () => {
  it('requires auth', async () => {
    expect((await send('GET', '/pincodes', undefined, {})).status).toBe(401);
  });

  it('creates, normalises, lists sorted, and rejects duplicates', async () => {
    const res = await send('POST', '/pincodes', { pincode: ' 500 081 ', deliveryWeekday: 3, note: '  Madhapur  ' });
    expect(res.status).toBe(201);
    const { pincode } = (await res.json()) as any;
    expect(pincode).toMatchObject({ pincode: '500081', deliveryWeekday: 3, note: 'Madhapur', active: true });
    expect(Object.keys(pincode).sort()).toEqual(['active', 'areaName', 'createdAt', 'deliveryWeekday', 'id', 'note', 'pincode']);
    expect(pincode.areaName).toBeNull(); // 500081 is not in the bundled Bangalore list
    await send('POST', '/pincodes', { pincode: '500001', deliveryWeekday: 0, note: '   ' });
    const list = (await (await send('GET', '/pincodes')).json()) as any;
    expect(list.items.map((p: any) => p.pincode)).toEqual(['500001', '500081']);
    expect(list.items[0].note).toBeNull();
    const dup = await send('POST', '/pincodes', { pincode: '500081', deliveryWeekday: 1 });
    expect(dup.status).toBe(409);
    expect(((await dup.json()) as any).error.code).toBe('conflict');
  });

  it('validates bodies', async () => {
    for (const body of [
      { pincode: '500081', deliveryWeekday: 7 },
      { pincode: '500081', deliveryWeekday: -1 },
      { pincode: '500081', deliveryWeekday: 1.5 },
      { pincode: '12345', deliveryWeekday: 1 },
      { pincode: '000000', deliveryWeekday: 1 },
      { pincode: '500081', deliveryWeekday: 1, note: 'x'.repeat(121) },
      { deliveryWeekday: 1 },
    ]) {
      const res = await send('POST', '/pincodes', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(((await res.json()) as any).error.code).toBe('validation_error');
    }
  });

  it('PATCH persists and findActivePincode reflects active:false; pincode key is rejected', async () => {
    const created = (await (await send('POST', '/pincodes', { pincode: '500081', deliveryWeekday: 3 })).json()) as any;
    const id = created.pincode.id;
    expect(await findActivePincode(t.db, 'test', '500081')).not.toBeNull();
    const res = await send('PATCH', `/pincodes/${id}`, { deliveryWeekday: 5, note: 'x', active: false });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).pincode).toMatchObject({ deliveryWeekday: 5, note: 'x', active: false });
    expect(await findActivePincode(t.db, 'test', '500081')).toBeNull();
    const [row] = await t.db.select().from(pincodes);
    expect(row).toMatchObject({ deliveryWeekday: 5, active: false });
    expect((await send('PATCH', `/pincodes/${id}`, { note: null })).status).toBe(200);
    expect((await send('PATCH', `/pincodes/${id}`, { pincode: '500082' })).status).toBe(400);
    expect((await send('PATCH', `/pincodes/${id}`, {})).status).toBe(400);
    expect((await send('PATCH', `/pincodes/${id}`, { deliveryWeekday: 9 })).status).toBe(400);
  });

  it('area name: filled from the list when omitted, custom or cleared when given, editable (backlog #24)', async () => {
    const auto = (await (await send('POST', '/pincodes', { pincode: '560034', deliveryWeekday: 3 })).json()) as any;
    expect(auto.pincode.areaName).toBe('Koramangala');
    const custom = (await (await send('POST', '/pincodes', { pincode: '560102', deliveryWeekday: 3, areaName: '  HSR Sector 2 ' })).json()) as any;
    expect(custom.pincode.areaName).toBe('HSR Sector 2');
    const none = (await (await send('POST', '/pincodes', { pincode: '560038', deliveryWeekday: 3, areaName: '' })).json()) as any;
    expect(none.pincode.areaName).toBeNull();
    const res = await send('PATCH', `/pincodes/${none.pincode.id}`, { areaName: 'Indiranagar 100ft Rd' });
    expect(((await res.json()) as any).pincode.areaName).toBe('Indiranagar 100ft Rd');
    expect((await send('PATCH', `/pincodes/${none.pincode.id}`, { areaName: 'x'.repeat(61) })).status).toBe(400);
  });

  it('other tenant pincodes are 404 and invisible', async () => {
    const [theirs] = await t.db.insert(pincodes).values({ tenantId: 'other', pincode: '500081', deliveryWeekday: 1 }).returning();
    expect((await send('PATCH', `/pincodes/${theirs!.id}`, { active: false })).status).toBe(404);
    expect((await send('PATCH', '/pincodes/nope', { active: false })).status).toBe(404);
    expect((await send('POST', '/pincodes', { pincode: '500081', deliveryWeekday: 1 })).status).toBe(201);
    expect((((await (await send('GET', '/pincodes')).json()) as any).items as any[]).length).toBe(1);
  });
});

describe('/admin/areas/search (backlog #24)', () => {
  it('requires auth', async () => {
    expect((await send('GET', '/areas/search?q=kora', undefined, {})).status).toBe(401);
  });

  it('finds every pincode of an area and marks the ones already added', async () => {
    await send('POST', '/pincodes', { pincode: '560034', deliveryWeekday: 3 });
    const { items } = (await (await send('GET', '/areas/search?q=kora')).json()) as any;
    const kora = items.filter((i: any) => i.areaName === 'Koramangala');
    expect(kora.map((i: any) => i.pincode).sort()).toEqual(['560034', '560095']);
    expect(kora.find((i: any) => i.pincode === '560034').added).toBe(true);
    expect(kora.find((i: any) => i.pincode === '560095').added).toBe(false);
    expect(Object.keys(items[0]).sort()).toEqual(['added', 'areaName', 'otherNames', 'pincode']);
  });

  it('empty q → no items; q over 60 characters → 400', async () => {
    expect(((await (await send('GET', '/areas/search?q=')).json()) as any).items).toEqual([]);
    expect((await send('GET', `/areas/search?q=${'a'.repeat(61)}`)).status).toBe(400);
  });
});


describe('/admin/products/:id/image (backlog #42)', () => {
  const put = (id: string, body: BodyInit, type = 'image/png', headers: Record<string, string> = auth.headers) =>
    t.app.request(`/admin/products/${id}/image`, { method: 'PUT', headers: { ...headers, 'content-type': type }, body });
  const photo = () => {
    const w = 1600, h = 1200, raw = Buffer.alloc(w * h * 3);
    for (let i = 0; i < raw.length; i++) raw[i] = (i * 7919 + ((i / 3) | 0) % 251) & 0xff;
    return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
  };

  it('requires auth', async () => {
    const [p] = await mk(1);
    expect((await t.app.request(`/admin/products/${p!.id}/image`)).status).toBe(401);
    expect((await put(p!.id, new Uint8Array([1]), 'image/png', {})).status).toBe(401);
  });

  it('upload shrinks to a small square JPEG; list shows hasImage; GET returns it; DELETE clears it', async () => {
    const [p, q] = await mk(2);
    const res = await put(p!.id, new Uint8Array(await photo()), 'image/jpeg');
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).product).toMatchObject({ id: p!.id, hasImage: true });
    const stored = Buffer.from((await getProductImages(t.db, 'test', [p!.id, q!.id])).get(p!.id)!, 'base64');
    expect(stored.length).toBeLessThanOrEqual(PRODUCT_IMAGE_MAX_BYTES);
    const meta = await sharp(stored).metadata();
    expect([meta.format, meta.width === meta.height]).toEqual(['jpeg', true]);

    const list = ((await (await send('GET', '/products')).json()) as any).items;
    expect(list.map((x: any) => x.hasImage)).toEqual([true, false]);
    const got = (await (await t.app.request(`/admin/products/${p!.id}/image`, { headers: auth.headers })).json()) as any;
    expect(got.image).toMatch(/^data:image\/jpeg;base64,/);
    // Editing the product keeps the picture.
    expect(((await (await send('PATCH', `/products/${p!.id}`, { name: 'New' })).json()) as any).product.hasImage).toBe(true);

    const del = await t.app.request(`/admin/products/${p!.id}/image`, { method: 'DELETE', headers: auth.headers });
    expect(((await del.json()) as any).product.hasImage).toBe(false);
    expect((await getProductImages(t.db, 'test', [p!.id])).size).toBe(0);
  });

  it('rejects wrong types, non-images, and other tenants\' products', async () => {
    const [p] = await mk(1);
    expect((await put(p!.id, 'hi', 'text/plain')).status).toBe(400);
    expect((await put(p!.id, new Uint8Array([1, 2, 3]))).status).toBe(422);
    const [o] = await mk(1, 'other');
    expect((await put(o!.id, new Uint8Array(await photo()), 'image/jpeg')).status).toBe(404);
    expect(((await (await t.app.request(`/admin/products/${o!.id}/image`, { headers: auth.headers })).json()) as any).image).toBeNull();
  });
});
