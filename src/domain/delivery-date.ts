const IST_OFFSET_MS = 330 * 60_000;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export type Frequency = 'weekly' | 'biweekly' | 'monthly';

/** Parses YYYY-MM-DD into UTC parts, so the result never depends on the machine timezone. */
function parseIso(isoDate: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) throw new Error(`Invalid ISO date: ${isoDate}`);
  return new Date(`${isoDate}T00:00:00Z`);
}

/** Formats YYYY-MM-DD as e.g. 'Wed, 18 Nov'. */
export function formatDeliveryDate(isoDate: string): string {
  const d = parseIso(isoDate);
  return `${WEEKDAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** Adds (possibly negative) whole days to a YYYY-MM-DD date using UTC math. */
export function addDays(isoDate: string, days: number): string {
  const d = parseIso(isoDate);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function frequencyStepDays(f: Frequency): 7 | 14 | 28 {
  switch (f) {
    case 'weekly':
      return 7;
    case 'biweekly':
      return 14;
    case 'monthly':
      return 28;
  }
}

/** e.g. 'every week', 'every 2 weeks', 'every 4 weeks' (backlog #26: no weekday any more). */
export function frequencyLabel(f: Frequency): string {
  switch (f) {
    case 'weekly':
      return 'every week';
    case 'biweekly':
      return 'every 2 weeks';
    case 'monthly':
      return 'every 4 weeks';
  }
}

/** `now`'s IST calendar day as YYYY-MM-DD. */
export function istToday(now: Date): string {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}
