import { describe, it, expect } from 'vitest';
import {
  formatDeliveryDate,
  addDays,
  frequencyStepDays,
  frequencyLabel,
} from '../../src/domain/delivery-date.js';

describe('formatDeliveryDate', () => {
  it('formats an ISO date as weekday, day, month', () => {
    expect(formatDeliveryDate('2026-11-18')).toBe('Wed, 18 Nov');
  });
});

describe('addDays', () => {
  it('adds days across a month boundary', () => {
    expect(addDays('2026-11-18', 28)).toBe('2026-12-16');
  });
  it('rolls over the year', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
  it('handles leap day', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
  });
  it('handles negative offsets', () => {
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
  });
});

describe('frequencyStepDays', () => {
  it('maps frequencies to day steps', () => {
    expect(frequencyStepDays('weekly')).toBe(7);
    expect(frequencyStepDays('biweekly')).toBe(14);
    expect(frequencyStepDays('monthly')).toBe(28);
  });
});

describe('frequencyLabel', () => {
  it('describes each frequency, without a weekday (backlog #26)', () => {
    expect(frequencyLabel('weekly')).toBe('every week');
    expect(frequencyLabel('biweekly')).toBe('every 2 weeks');
    expect(frequencyLabel('monthly')).toBe('every 4 weeks');
  });
});
