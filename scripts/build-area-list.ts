/**
 * Builds src/domain/areas/bangalore.ts (backlog #24): Bangalore pincodes with a well-known area name and the
 * other locality names as search words.
 *
 *   pnpm tsx scripts/build-area-list.ts [rawDir]
 *
 * Source: India Post's pincode directory via https://api.postalpincode.in/pincode/<pin>, one JSON file per
 * pincode in rawDir (default .superpowers/areas/raw, git-ignored), fetched once for 560001-560300.
 * India Post names are post offices, not always what people call the area, so the main name comes from
 * MAIN_NAMES below (picked by hand); every post office name becomes a search word. Re-run after editing.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const rawDir = process.argv[2] ?? '.superpowers/areas/raw';
const OUT = 'src/domain/areas/bangalore.ts';

/** Main display name per pincode. */
const MAIN_NAMES: Record<string, string> = {
  '560001': 'MG Road', '560002': 'Bangalore City', '560003': 'Malleswaram', '560004': 'Basavanagudi',
  '560005': 'Fraser Town', '560006': 'JC Nagar', '560007': 'Agram', '560008': 'HAL 2nd Stage',
  '560009': 'KG Road', '560010': 'Rajajinagar', '560011': 'Jayanagar 3rd Block', '560012': 'IISc',
  '560013': 'Jalahalli', '560014': 'Jalahalli East', '560015': 'Jalahalli West', '560016': 'Ramamurthy Nagar',
  '560017': 'Vimanapura', '560018': 'Chamarajpet', '560019': 'Gavipuram', '560020': 'Seshadripuram',
  '560021': 'Srirampuram', '560022': 'Yeshwanthpur', '560023': 'Magadi Road', '560024': 'Hebbal',
  '560025': 'Richmond Town', '560026': 'Deepanjali Nagar', '560027': 'Wilson Garden', '560028': 'Thyagaraja Nagar',
  '560029': 'Tavarekere', '560030': 'Adugodi', '560032': 'RT Nagar', '560033': 'Maruthi Seva Nagar',
  '560034': 'Koramangala', '560035': 'Carmelaram', '560036': 'KR Puram', '560037': 'Marathahalli',
  '560038': 'Indiranagar', '560039': 'Nayandahalli', '560040': 'Vijayanagar', '560041': 'Jayanagar',
  '560042': 'Sivanchetti Gardens', '560043': 'Kalyan Nagar', '560045': 'Nagawara', '560046': 'Benson Town',
  '560047': 'Vivek Nagar', '560048': 'Mahadevapura', '560049': 'Virgonagar', '560050': 'Banashankari',
  '560051': 'Shivajinagar', '560052': 'Vasanth Nagar', '560053': 'Chickpet', '560054': 'Mathikere',
  '560055': 'Malleswaram West', '560056': 'Bangalore University', '560057': 'Peenya Dasarahalli', '560058': 'Peenya',
  '560059': 'RV Niketan', '560060': 'Kengeri', '560061': 'Subramanyapura', '560062': 'Doddakallasandra',
  '560063': 'Yelahanka Air Force Station', '560064': 'Yelahanka', '560065': 'GKVK', '560066': 'Whitefield',
  '560067': 'Kadugodi', '560068': 'Bommanahalli', '560069': 'Jayanagar East', '560070': 'Banashankari 2nd Stage',
  '560071': 'Domlur', '560072': 'Nagarbhavi', '560073': 'Nagasandra', '560074': 'Kumbalgodu',
  '560075': 'New Thippasandra', '560076': 'Bannerghatta Road', '560077': 'Kothanur', '560078': 'JP Nagar',
  '560079': 'Basaveshwaranagar', '560080': 'Sadashivanagar', '560081': 'Chandapura', '560082': 'Udayapura',
  '560083': 'Bannerghatta', '560084': 'Lingarajapuram', '560085': 'Banashankari 3rd Stage', '560086': 'Mahalakshmi Layout',
  '560087': 'Varthur', '560088': 'Hesaraghatta', '560089': 'Shivakote', '560090': 'Chikkabanavara',
  '560091': 'Viswaneedam', '560092': 'Sahakara Nagar', '560093': 'CV Raman Nagar', '560094': 'RMV 2nd Stage',
  '560095': 'Koramangala', '560096': 'Nandini Layout', '560097': 'Vidyaranyapura', '560098': 'Rajarajeshwari Nagar',
  '560099': 'Bommasandra', '560100': 'Electronic City', '560102': 'HSR Layout', '560103': 'Bellandur',
  '560104': 'Hampi Nagar', '560105': 'Jigani', '560107': 'Achit Nagar', '560108': 'Anjanapura',
  '560109': 'Talaghattapura', '560110': 'Ullal Upanagar', '560112': 'Kodigehalli', '560300': 'Kempegowda Airport',
};

/** Common names India Post doesn't use, added as search words. */
const EXTRA_NAMES: Record<string, string[]> = {
  '560029': ['BTM Layout', 'BTM 1st Stage'],
  '560076': ['BTM Layout', 'Hulimavu', 'Arekere', 'BTM 2nd Stage', 'Bilekahalli', 'Kalena Agrahara'],
  '560068': ['BTM Layout', 'Madiwala', 'Begur', 'Kudlu', 'Kudlu Gate', 'Hosapalya', 'Garvebhavi Palya', 'Hongasandra',
    'Mangammanapalya', 'Akshayanagar', 'Yelenahalli', 'Silk Board'],
  '560035': ['Sarjapur Road', 'Kaikondrahalli', 'Kasavanahalli', 'Junnasandra', 'Doddakannelli', 'Chikkabellandur'],
  '560102': ['Agara', 'Haralur', 'Harlur', 'Somasundarapalya', 'Parangi Palya', 'Ambalipura'],
  '560103': ['Outer Ring Road', 'Kadubeesanahalli', 'Devarabisanahalli', 'Kariyammana Agrahara', 'Green Glen Layout', 'Ecospace'],
  '560095': ['Koramangala 6th Block'], '560034': ['Koramangala 1st Block', 'Jakkasandra', 'ST Bed'], '560001': ['Shivajinagar'],
  '560047': ['Ejipura'], '560017': ['HAL Old Airport Road', 'Murugeshpalya'], '560008': ['Kodihalli'],
  '560093': ['Kaggadasapura', 'Bagmane Tech Park'],
  '560037': ['Kundalahalli', 'Brookefield', 'Munnekollal', 'AECS Layout'], '560066': ['ITPL', 'EPIP', 'Hagadur'],
  '560100': ['Wipro', 'Electronic City Phase 1', 'Electronic City Phase 2', 'Hosa Road', 'Neeladri Nagar', 'Doddathoguru'],
  '560078': ['Puttenahalli', 'JP Nagar 7th Phase'], '560011': ['Jayanagar 4th Block'], '560069': ['Jayanagar 9th Block'],
  '560300': ['KIAL', 'Airport'],
};

/** Tidy an India Post name: drop "(Bangalore)", "S.O"/"SO", fix known misspellings, collapse spaces. */
function tidy(name: string): string {
  return name
    .replace(/\(Bangalore\)/gi, '')
    .replace(/\bS\.?O\b\.?/g, '')
    .replace(/Bnagalore/g, 'Bangalore')
    .replace(/Jayangar/g, 'Jayanagar')
    .replace(/Governmemnt/g, 'Government')
    .replace(/\s+/g, ' ')
    .trim();
}

type Raw = [{ Status: string; PostOffice: { Name: string }[] | null }];
const rows: { pincode: string; area: string; others: string[] }[] = [];
const missing: string[] = [];
for (const f of readdirSync(rawDir).filter((x) => /^\d{6}\.json$/.test(x)).sort()) {
  const pincode = f.slice(0, 6);
  const [d] = JSON.parse(readFileSync(join(rawDir, f), 'utf8')) as Raw;
  if (d.Status !== 'Success' || !d.PostOffice?.length) continue;
  const area = MAIN_NAMES[pincode];
  if (!area) {
    missing.push(pincode);
    continue;
  }
  const names = [...d.PostOffice.map((p) => tidy(p.Name)), ...(EXTRA_NAMES[pincode] ?? [])];
  const others = [...new Set(names)].filter((n) => n && n.toLowerCase() !== area.toLowerCase());
  rows.push({ pincode, area, others });
}
if (missing.length) throw new Error(`No MAIN_NAMES entry for: ${missing.join(', ')}`);

const body = rows.map((r) => `  { pincode: '${r.pincode}', area: ${JSON.stringify(r.area)}, others: ${JSON.stringify(r.others)} },`).join('\n');
writeFileSync(
  OUT,
  `// Generated by scripts/build-area-list.ts from India Post's pincode directory; edit MAIN_NAMES there, not here.\n` +
    `import type { AreaEntry } from './index.js';\n\nexport const BANGALORE_AREAS: readonly AreaEntry[] = [\n${body}\n];\n`,
);
console.log(`Wrote ${rows.length} pincodes to ${OUT}`);
