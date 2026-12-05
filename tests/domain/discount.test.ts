import { describe, expect, it } from 'vitest';
import { subscriptionUnitPaise } from '../../src/domain/money.js';

describe('subscriptionUnitPaise (backlog #41)', () => {
  it('takes the percentage off and rounds to the nearest rupee; 0 % is the list price', () => {
    expect(subscriptionUnitPaise(9000, 10)).toBe(8100);
    expect(subscriptionUnitPaise(16800, 10)).toBe(15100); // ₹151.20 → ₹151
    expect(subscriptionUnitPaise(4500, 5)).toBe(4300); // ₹42.75 → ₹43
    expect(subscriptionUnitPaise(9000, 0)).toBe(9000);
    expect(subscriptionUnitPaise(9050, 0)).toBe(9050); // no rounding without a discount
  });
});
