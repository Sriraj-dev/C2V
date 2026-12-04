import { addDays, frequencyStepDays, istToday, type Frequency } from './delivery-date.js';

/**
 * Delivery window rules (spec §11, backlog #26). Customers are told "within 3–4 days"; every order stores a
 * deliver-by date; a subscription's next order date follows when the last delivery actually went out.
 * All dates are IST calendar days as YYYY-MM-DD.
 */

/** UPI AutoPay: a mandate approved at/after 21:00 IST can be debited from T+2 only, so the first order moves a day. */
const LATE_APPROVAL_HOUR_IST = 21;
const IST_OFFSET_MS = 330 * 60_000;

/** "3–4 days", "4 days", "1 day". */
export function windowText(min: number, max: number): string {
  if (min === max) return `${max} ${max === 1 ? 'day' : 'days'}`;
  return `${min}–${max} days`;
}

/** The deliver-by date for an order paid / charged on `day`. */
export function deliverBy(day: string, maxDays: number): string {
  return addDays(day, maxDays);
}

/** The first subscription order date at AutoPay approval: today, or tomorrow when approved at/after 21:00 IST. */
export function firstOrderDate(now: Date): string {
  const today = istToday(now);
  const hour = new Date(now.getTime() + IST_OFFSET_MS).getUTCHours();
  return hour >= LATE_APPROVAL_HOUR_IST ? addDays(today, 1) : today;
}

const notBefore = (day: string, today: string) => (day < today ? today : day);

/**
 * Next order date after a delivered cycle, from the day it went out (else was delivered): the next order is created
 * `maxDays` early, so the next delivery lands about one step later. The farm works from the order day, not the
 * payment day (user, 2026-12-05).
 */
export function nextOrderAfterDelivery(anchorDay: string, f: Frequency, maxDays: number, today: string): string {
  return notBefore(addDays(anchorDay, frequencyStepDays(f) - maxDays), today);
}

/** Next order date after a cycle with no delivery (skipped, failed, cancelled, farm closed): one step after it. */
export function nextOrderAfterNoDelivery(cycleDay: string, f: Frequency, today: string): string {
  return notBefore(addDays(cycleDay, frequencyStepDays(f)), today);
}

/** The latest expected delivery for an order created on `orderDay`: shown as "around <date>". */
export function expectedDeliveryAround(orderDay: string, maxDays: number): string {
  return addDays(orderDay, maxDays);
}
