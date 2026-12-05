import { beforeEach, describe, expect, it } from 'vitest';
import { setupAdminTest, type AdminLogin, type AdminTest } from '../helpers/admin.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
let t: AdminTest;
let auth: AdminLogin;

beforeEach(async () => {
  t = await setupAdminTest();
  auth = await t.login();
});

const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = auth.headers) =>
  t.app.request(`/admin${path}`, { method, headers: { ...headers, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
const json = async (res: Response) => (await res.json()) as any;

describe('/admin/pickup-points (backlog #38)', () => {
  it('requires auth', async () => {
    expect((await call('GET', '/pickup-points', undefined, {})).status).toBe(401);
  });

  it('creates, lists, edits and deletes; coordinates come from the maps link', async () => {
    const res = await call('POST', '/pickup-points', { name: ' Organic Mela ', description: 'Stall 12, Jayanagar', mapsUrl: 'https://maps.google.com/?q=12.93,77.58' });
    expect(res.status).toBe(201);
    const { pickupPoint: p } = await json(res);
    expect(p).toEqual({ id: expect.any(String), name: 'Organic Mela', description: 'Stall 12, Jayanagar', mapsUrl: 'https://maps.google.com/?q=12.93,77.58', hasPin: true, createdAt: expect.any(String) });

    const edited = await json(await call('PATCH', `/pickup-points/${p.id}`, { description: 'Stall 14', mapsUrl: null }));
    expect(edited.pickupPoint).toMatchObject({ description: 'Stall 14', mapsUrl: null, hasPin: false });
    expect((await json(await call('GET', '/pickup-points'))).items.map((x: any) => x.name)).toEqual(['Organic Mela']);

    expect((await call('DELETE', `/pickup-points/${p.id}`)).status).toBe(204);
    expect((await json(await call('GET', '/pickup-points'))).items).toEqual([]);
    expect((await call('DELETE', `/pickup-points/${p.id}`)).status).toBe(404);
  });

  it('a short link is followed; an unreadable link is kept without a pin', async () => {
    t.deps.fetch = (async () => new Response(null, { status: 302, headers: { location: 'https://www.google.com/maps/place/X/@12.95,77.58,17z' } })) as unknown as typeof fetch;
    expect((await json(await call('POST', '/pickup-points', { name: 'A', description: 'a', mapsUrl: 'https://maps.app.goo.gl/AbCd' }))).pickupPoint.hasPin).toBe(true);
    t.deps.fetch = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    const b = (await json(await call('POST', '/pickup-points', { name: 'B', description: 'b', mapsUrl: 'https://maps.app.goo.gl/Zz' }))).pickupPoint;
    expect(b).toMatchObject({ mapsUrl: 'https://maps.app.goo.gl/Zz', hasPin: false });
  });

  it('validates: name 1-30, description 1-100, https maps link, at most 10 points', async () => {
    for (const bad of [
      { name: '', description: 'x' },
      { name: 'a'.repeat(31), description: 'x' },
      { name: 'A', description: 'x'.repeat(101) },
      { name: 'A', description: 'x', mapsUrl: 'http://maps.google.com/?q=1,2' },
      { name: 'A', description: 'x', mapsUrl: 'not a url' },
    ]) expect((await call('POST', '/pickup-points', bad)).status).toBe(400);
    for (let i = 0; i < 10; i++) expect((await call('POST', '/pickup-points', { name: `P${i}`, description: 'x' })).status).toBe(201);
    const over = await call('POST', '/pickup-points', { name: 'P10', description: 'x' });
    expect(over.status).toBe(422);
    expect((await json(over)).error.code).toBe('too_many_pickup_points');
  });

  it("can't see or change another tenant's points", async () => {
    const other = await t.login('other');
    const { pickupPoint } = await json(await call('POST', '/pickup-points', { name: 'Mine', description: 'x' }, other.headers));
    expect((await json(await call('GET', '/pickup-points'))).items).toEqual([]);
    expect((await call('PATCH', `/pickup-points/${pickupPoint.id}`, { name: 'X' })).status).toBe(404);
    expect((await call('DELETE', `/pickup-points/${pickupPoint.id}`)).status).toBe(404);
  });
});
