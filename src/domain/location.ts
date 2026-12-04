import type { GeoLocation } from '../db/schema.js';

/**
 * The saved pin to reuse for an address with this pincode, or null when it was shared for a different (or
 * unknown) pincode, so the customer is asked for the location again after the order is confirmed (backlog #23).
 */
export function locationForPincode(saved: GeoLocation | null | undefined, pincode: string): GeoLocation | null {
  return saved?.pincode === pincode ? saved : null;
}
