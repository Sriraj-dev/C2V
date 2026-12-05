/**
 * Backlog #38: coordinates for a pickup point's WhatsApp location pin, read from the Google Maps link the vendor
 * pastes. Full links carry them; short links (maps.app.goo.gl, goo.gl/maps) are followed to the full link.
 */
export type Coords = { latitude: number; longitude: number };

const NUM = '(-?\\d{1,3}(?:\\.\\d+)?)';
// Most specific first: the place pin (!3d..!4d..) beats the map view (@lat,lng).
const PATTERNS = [
  new RegExp(`!3d${NUM}!4d${NUM}`),
  new RegExp(`[?&](?:q|query|ll|destination)=${NUM}(?:,|%2C)\\s*${NUM}`, 'i'),
  new RegExp(`@${NUM},${NUM}`),
];

const GOOGLE_HOSTS = /^(?:www\.)?(?:google\.[a-z.]+|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|goo\.gl)$/i;
const MAX_HOPS = 3;
const TIMEOUT_MS = 5_000;

export function coordsFromMapsUrl(url: string): Coords | null {
  for (const re of PATTERNS) {
    const m = re.exec(url);
    if (!m) continue;
    const latitude = Number(m[1]);
    const longitude = Number(m[2]);
    if (Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180) return { latitude, longitude };
  }
  return null;
}

function isGoogle(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && GOOGLE_HOSTS.test(u.hostname);
  } catch {
    return false;
  }
}

/** Coordinates from the link, following up to 3 redirects between Google hosts; null when none are found. Never throws. */
export async function resolveMapsCoords(url: string, fetchImpl: typeof fetch): Promise<Coords | null> {
  let current = url;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const found = coordsFromMapsUrl(current);
    if (found) return found;
    if (hop === MAX_HOPS || !isGoogle(current)) return null;
    try {
      const res = await fetchImpl(current, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
      const next = res.headers.get('location');
      if (!next) return null;
      current = new URL(next, current).toString();
    } catch {
      return null;
    }
  }
  return null;
}
