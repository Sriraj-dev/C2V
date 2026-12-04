import { describe, expect, it } from 'vitest';
import {
  deliverBy,
  expectedDeliveryAround,
  firstOrderDate,
  nextOrderAfterDelivery,
  nextOrderAfterNoDelivery,
  windowText,
} from '../../src/domain/delivery-window.js';

describe('delivery window (spec §11)', () => {
  it('windowText', () => {
    expect(windowText(3, 4)).toBe('3–4 days');
    expect(windowText(4, 4)).toBe('4 days');
    expect(windowText(1, 1)).toBe('1 day');
    expect(windowText(1, 2)).toBe('1–2 days');
  });

  it('deliverBy adds the max days', () => {
    expect(deliverBy('2026-12-04', 4)).toBe('2026-12-08');
    expect(deliverBy('2026-12-30', 4)).toBe('2027-01-03');
  });

  it('firstOrderDate is today, or tomorrow from 21:00 IST', () => {
    expect(firstOrderDate(new Date('2026-12-04T15:29:00Z'))).toBe('2026-12-04'); // 20:59 IST
    expect(firstOrderDate(new Date('2026-12-04T15:30:00Z'))).toBe('2026-12-05'); // 21:00 IST
    expect(firstOrderDate(new Date('2026-12-04T19:00:00Z'))).toBe('2026-12-05'); // 00:30 IST on the 5th
  });

  it('nextOrderAfterDelivery lands the next delivery about one step later, never in the past', () => {
    expect(nextOrderAfterDelivery('2026-12-10', 'biweekly', 4, '2026-12-10')).toBe('2026-12-20');
    expect(nextOrderAfterDelivery('2026-12-10', 'weekly', 4, '2026-12-11')).toBe('2026-12-13');
    expect(nextOrderAfterDelivery('2026-12-10', 'monthly', 4, '2026-12-11')).toBe('2027-01-03');
    expect(nextOrderAfterDelivery('2026-12-10', 'weekly', 4, '2026-12-20')).toBe('2026-12-20');
  });

  it('nextOrderAfterNoDelivery is one step after the cycle day, never in the past', () => {
    expect(nextOrderAfterNoDelivery('2026-12-10', 'monthly', '2026-12-11')).toBe('2027-01-07');
    expect(nextOrderAfterNoDelivery('2026-12-10', 'weekly', '2026-12-11')).toBe('2026-12-17');
    expect(nextOrderAfterNoDelivery('2026-12-10', 'weekly', '2026-12-30')).toBe('2026-12-30');
  });

  it('expectedDeliveryAround is order day + max days (the farm works from the order, user 2026-12-05)', () => {
    expect(expectedDeliveryAround('2026-12-19', 4)).toBe('2026-12-23');
  });
});
