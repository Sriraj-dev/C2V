import { BANGALORE_AREAS } from './bangalore.js';

/**
 * Backlog #24: area names for pincodes, from a bundled list (Bangalore for now), built by
 * scripts/build-area-list.ts from India Post's pincode directory and cleaned up by hand.
 */
export interface AreaEntry {
  pincode: string;
  /** Main display name, e.g. 'Koramangala'. */
  area: string;
  /** Other post office / locality names in this pincode, searchable. */
  others: string[];
}

const byPincode = new Map(BANGALORE_AREAS.map((a) => [a.pincode, a]));
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** The bundled area name for a pincode, or null when the list doesn't have it. */
export function areaForPincode(pincode: string): string | null {
  return byPincode.get(pincode)?.area ?? null;
}

/**
 * Search by area name, other locality names or pincode digits. Matches on the main name come first, then on
 * other names, then pincode digits; within each, matches at a word start come first.
 */
export function searchAreas(query: string, limit = 20, own: OwnPincode[] = []): AreaEntry[] {
  const q = norm(query);
  if (!q) return [];
  const digits = /^\d+$/.test(q);
  const rank = (a: AreaEntry): number => {
    if (digits) return a.pincode.startsWith(q) ? 0 : -1;
    const name = norm(a.area);
    if (name.startsWith(q)) return 0;
    if (` ${name}`.includes(` ${q}`)) return 1;
    if (name.includes(q)) return 2;
    const others = a.others.map(norm);
    if (others.some((o) => o.startsWith(q) || ` ${o}`.includes(` ${q}`))) return 3;
    if (others.some((o) => o.includes(q))) return 4;
    return -1;
  };
  return withOwn(own)
    .map((a) => ({ a, r: rank(a) }))
    .filter((x) => x.r >= 0)
    .sort((x, y) => x.r - y.r || x.a.area.localeCompare(y.a.area) || x.a.pincode.localeCompare(y.a.pincode))
    .slice(0, limit)
    .map((x) => x.a);
}

/** A tenant's own pincode: its vendor-given name and note are searchable too. */
export interface OwnPincode {
  pincode: string;
  areaName: string | null;
  note: string | null;
}

/**
 * The bundled list merged with the tenant's pincodes: a pincode the vendor named shows that name (the bundled name
 * and note stay searchable), and a pincode missing from the list is still found by its name, note or digits.
 */
function withOwn(own: OwnPincode[]): AreaEntry[] {
  if (own.length === 0) return [...BANGALORE_AREAS];
  const mine = new Map(own.map((p) => [p.pincode, p]));
  const merged: AreaEntry[] = BANGALORE_AREAS.map((a) => {
    const p = mine.get(a.pincode);
    if (!p) return a;
    const area = p.areaName ?? a.area;
    return { pincode: a.pincode, area, others: uniqueNames([a.area, ...a.others, p.note], area) };
  });
  for (const p of own) {
    if (byPincode.has(p.pincode) || !(p.areaName ?? p.note)) continue;
    const area = (p.areaName ?? p.note)!;
    merged.push({ pincode: p.pincode, area, others: uniqueNames([p.note], area) });
  }
  return merged;
}

function uniqueNames(names: (string | null)[], main: string): string[] {
  const seen = new Set([main.toLowerCase()]);
  return names.filter((n): n is string => {
    if (!n || seen.has(n.toLowerCase())) return false;
    seen.add(n.toLowerCase());
    return true;
  });
}
