import { describe, expect, it } from 'vitest';
import { coordsFromMapsUrl, resolveMapsCoords } from '../../src/domain/maps-link.js';

describe('coordsFromMapsUrl (backlog #38)', () => {
  it.each([
    ['https://www.google.com/maps/place/Lalbagh/@12.9507,77.5848,17z/data=!3m1', { latitude: 12.9507, longitude: 77.5848 }],
    ['https://www.google.com/maps/place/X/data=!4m6!3m5!1s0x0:0x0!8m2!3d12.95073!4d77.58479', { latitude: 12.95073, longitude: 77.58479 }],
    ['https://maps.google.com/?q=12.9716,77.5946', { latitude: 12.9716, longitude: 77.5946 }],
    ['https://www.google.com/maps/search/?api=1&query=12.97%2C77.59', { latitude: 12.97, longitude: 77.59 }],
    ['https://maps.google.com/maps?ll=-33.86,151.2', { latitude: -33.86, longitude: 151.2 }],
  ])('%s', (url, want) => expect(coordsFromMapsUrl(url)).toEqual(want));

  it('prefers the place pin (!3d!4d) over the map view (@)', () => {
    expect(coordsFromMapsUrl('https://www.google.com/maps/place/X/@12.9,77.5,17z/data=!3d12.95!4d77.58')).toEqual({ latitude: 12.95, longitude: 77.58 });
  });

  it('null for links without coordinates or out-of-range numbers', () => {
    expect(coordsFromMapsUrl('https://maps.app.goo.gl/AbCd123')).toBeNull();
    expect(coordsFromMapsUrl('https://www.google.com/maps/place/Lalbagh+Botanical+Garden')).toBeNull();
    expect(coordsFromMapsUrl('https://maps.google.com/?q=95.1,77.5')).toBeNull();
  });
});

describe('resolveMapsCoords', () => {
  const redirectTo = (location: string) => new Response(null, { status: 302, headers: { location } });

  it('follows short-link redirects (up to 3) to find the coordinates', async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string) => {
      seen.push(url);
      if (url.includes('goo.gl')) return redirectTo('https://www.google.com/maps/place/X/@12.95,77.58,17z');
      return new Response('', { status: 200 });
    }) as unknown as typeof fetch;
    expect(await resolveMapsCoords('https://maps.app.goo.gl/AbCd123', fetchImpl)).toEqual({ latitude: 12.95, longitude: 77.58 });
    expect(seen).toEqual(['https://maps.app.goo.gl/AbCd123']);
  });

  it('a full link needs no network; a failing fetch gives null', async () => {
    const boom = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    expect(await resolveMapsCoords('https://maps.google.com/?q=12.9,77.5', boom)).toEqual({ latitude: 12.9, longitude: 77.5 });
    expect(await resolveMapsCoords('https://maps.app.goo.gl/x', boom)).toBeNull();
  });

  it('only follows Google Maps hosts', async () => {
    let called = false;
    const f = (async () => {
      called = true;
      return redirectTo('https://evil.example/@1,2');
    }) as unknown as typeof fetch;
    expect(await resolveMapsCoords('https://evil.example/x', f)).toBeNull();
    expect(called).toBe(false);
  });
});
