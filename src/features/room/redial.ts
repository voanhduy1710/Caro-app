/**
 * When a member dials the host again.
 *
 * Dialling drops the try before it. A connection that needs three seconds (a
 * VPN, a relay) therefore never came back while the way back redialled every
 * two: each try was cut off by the next one. A running try gets the same time
 * as a first join; only after one has failed is the next one quick.
 */

/** How long one try to reach the host may take, on a first join and on the way back. */
export const DIAL_MS = 8_000;
/** The pause after a try that failed. */
export const HOST_RETRY_MS = 2_000;

export const redialDue = (now: number, lastDialAt: number, dialling: boolean): boolean =>
  now - lastDialAt >= (dialling ? DIAL_MS : HOST_RETRY_MS);
