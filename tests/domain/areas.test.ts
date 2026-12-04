import { describe, expect, it } from 'vitest';
import { areaForPincode, searchAreas } from '../../src/domain/areas/index.js';
import { BANGALORE_AREAS } from '../../src/domain/areas/bangalore.js';

describe('bundled area list (backlog #24)', () => {
  it('has unique 6-digit Bangalore pincodes with a name', () => {
    const pins = BANGALORE_AREAS.map((a) => a.pincode);
    expect(new Set(pins).size).toBe(pins.length);
    for (const a of BANGALORE_AREAS) {
      expect(a.pincode).toMatch(/^560\d{3}$/);
      expect(a.area.trim()).not.toBe('');
      expect(a.others).not.toContain(a.area);
    }
  });

  it('areaForPincode', () => {
    expect(areaForPincode('560034')).toBe('Koramangala');
    expect(areaForPincode('560102')).toBe('HSR Layout');
    expect(areaForPincode('110001')).toBeNull();
  });

  it('search: main name first, then other names; pincode digits; case and punctuation ignored', () => {
    const kora = searchAreas('KORA');
    expect(kora.slice(0, 2).map((a) => a.pincode).sort()).toEqual(['560034', '560095']);
    expect(searchAreas('btm').map((a) => a.pincode).sort()).toEqual(['560029', '560068', '560076']);
    expect(searchAreas('hsr layout')[0]!.pincode).toBe('560102');
    expect(searchAreas('5601').every((a) => a.pincode.startsWith('5601'))).toBe(true);
    expect(searchAreas('   ')).toEqual([]);
    expect(searchAreas('zzzz')).toEqual([]);
    expect(searchAreas('a', 5)).toHaveLength(5);
  });
});

describe('searchAreas with the vendor\'s own pincodes', () => {
  const own = [
    { pincode: '560035', areaName: 'Kasavanahalli', note: null },
    { pincode: '500081', areaName: null, note: 'Madhapur' },
  ];
  it("finds the vendor's name and shows it; the bundled name stays searchable", () => {
    expect(searchAreas('kasava', 20, own)[0]).toMatchObject({ pincode: '560035', area: 'Kasavanahalli' });
    expect(searchAreas('carmel', 20, own)[0]).toMatchObject({ pincode: '560035', area: 'Kasavanahalli' });
    expect(searchAreas('carmel', 20, own)[0]!.others).toContain('Carmelaram');
  });
  it('finds a pincode missing from the list by its note or digits', () => {
    expect(searchAreas('madhapur', 20, own)).toEqual([{ pincode: '500081', area: 'Madhapur', others: [] }]);
    expect(searchAreas('50008', 20, own)[0]!.pincode).toBe('500081');
  });
});
