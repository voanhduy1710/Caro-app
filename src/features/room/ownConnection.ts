/**
 * Whose internet failed?
 *
 * When a connection breaks, both sides see the other one disappear, and after
 * two minutes the one who is still there may claim the win. A player who is
 * offline must not be the one who claims. So while a claim is waited for, this
 * asks the app's own server for a few bytes every ten seconds, and only the
 * time between two answers counts.
 */

export const PROBE_EVERY_MS = 10_000;
const PROBE_TIMEOUT_MS = 5_000;
/**
 * The longest gap between two answers that still counts. Browsers let a page in
 * a background tab act only once a minute; a gap longer than that means the
 * computer slept, and nobody knows what the connection did meanwhile.
 */
const LONGEST_GAP_MS = 75_000;
/** An answer is fresh until the next one is overdue: the pause between two questions, the longest wait for an answer, and a little. */
const FRESH_MS = PROBE_EVERY_MS + PROBE_TIMEOUT_MS + 2_000;

/** Whether this device reaches the internet: any answer from the app's own address will do. */
export const reachesServer = async (): Promise<boolean> => {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    await fetch(`/manifest.webmanifest?online=${Date.now()}`, { method: 'HEAD', cache: 'no-store', signal: controller.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
};

interface ConnectionWatchOptions {
  probe: () => Promise<boolean>;
  /** So much of the wait does not count. */
  onHold: (ms: number) => void;
  /** This device was found offline (true), or back online (false). */
  onChange: (offline: boolean) => void;
}

export const createConnectionWatch = ({ probe, onHold, onChange }: ConnectionWatchOptions) => {
  let waiting = false;
  /** Up to here the wait has been counted or held. */
  let settledAt = 0;
  let askedAt = 0;
  let asking = false;
  let wasOnline = true;
  /** When the question was asked that last found this device online, in the present wait. */
  let onlineAt: number | null = null;
  /** Answers to a question from an earlier wait are dropped. */
  let round = 0;

  /** Called a few times a second or slower. `isWaiting`: a claim may come out of the present wait. */
  const tick = (isWaiting: boolean, now: number) => {
    if (!isWaiting) {
      if (waiting && !wasOnline) onChange(false);
      waiting = false;
      return;
    }
    if (!waiting) {
      waiting = true;
      round += 1;
      settledAt = now;
      wasOnline = true;
      onlineAt = null;
      asking = false;
    } else if (asking || now - askedAt < PROBE_EVERY_MS) return;
    asking = true;
    askedAt = now;
    const mine = round;
    void probe().then((online) => {
      if (mine !== round || !waiting) return;
      asking = false;
      if (!online || !wasOnline || now - settledAt > LONGEST_GAP_MS) onHold(now - settledAt);
      settledAt = now;
      if (online !== wasOnline) onChange(!online);
      wasOnline = online;
      onlineAt = online ? now : null;
    });
  };

  /**
   * Whether this device is known to be online right now. Not before the first
   * answer, and not after the computer slept: the wait has then run on without
   * anybody asking, and what of it counts is known only with the next answer.
   */
  const confirmed = (now: number): boolean => waiting && onlineAt !== null && now - onlineAt <= FRESH_MS;

  return { tick, confirmed };
};
