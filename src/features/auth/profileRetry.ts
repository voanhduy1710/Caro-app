/**
 * Loading the signed-in player's profile until it works.
 *
 * A failed read is not an answer. It used to be shown as a new player with
 * 1200 points and no games, which a room then announced to everyone. Now the
 * read is repeated, soon at first and every few seconds after that, and at once
 * when the network or the page comes back.
 */

const DELAYS_MS = [1_000, 2_000, 3_000, 5_000];

export const retryDelayMs = (failures: number): number => DELAYS_MS[Math.min(failures, DELAYS_MS.length) - 1] ?? DELAYS_MS[0];

/** Resolves after `ms`, or earlier when the network returns or the page is looked at again. */
export const waitForAnotherTry = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') done();
    };
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener('online', done);
      document.removeEventListener('visibilitychange', onVisible);
      resolve();
    };
    const timer = setTimeout(done, ms);
    window.addEventListener('online', done);
    document.addEventListener('visibilitychange', onVisible);
  });

/** The loaded value, or null once `stopped` says nobody wants it any more. */
export const loadUntilDone = async <T>(
  load: () => Promise<T>,
  stopped: () => boolean,
  wait: (ms: number) => Promise<void> = waitForAnotherTry,
): Promise<T | null> => {
  for (let failures = 0; !stopped(); ) {
    try {
      return await load();
    } catch (error) {
      failures += 1;
      console.warn('Failed to load the signed-in profile, trying again:', error);
      if (stopped()) return null;
      await wait(retryDelayMs(failures));
    }
  }
  return null;
};

/** Long enough for a slow read and a few more tries; a player on their way back into a game waits no longer. */
export const SLOW_PROFILE_MS = 10_000;

/** `load`, with `onSlow` called once if it is still running, or still failing, after SLOW_PROFILE_MS. */
export const sayWhenSlow = async <T>(load: Promise<T>, onSlow: () => void): Promise<T> => {
  const timer = setTimeout(onSlow, SLOW_PROFILE_MS);
  try {
    return await load;
  } finally {
    clearTimeout(timer);
  }
};
