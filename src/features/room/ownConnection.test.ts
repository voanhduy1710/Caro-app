import { describe, expect, it } from 'vitest';
import { createConnectionWatch, PROBE_EVERY_MS } from './ownConnection';

/** Runs the watch against a scripted connection, a second at a time, and returns how long the wait counted. */
const waitFor = async (seconds: number, online: (second: number) => boolean) => {
  let held = 0;
  const seen: boolean[] = [];
  let second = 0;
  const watch = createConnectionWatch({
    probe: async () => online(second),
    onHold: (ms) => { held += ms; },
    onChange: (offline) => seen.push(offline),
  });
  for (; second <= seconds; second += 1) {
    watch.tick(true, second * 1000);
    await new Promise((resolve) => setImmediate(resolve));
  }
  return { counted: seconds * 1000 - held, seen };
};

describe('createConnectionWatch', () => {
  it('counts the whole wait while the own connection works', async () => {
    const { counted, seen } = await waitFor(120, () => true);
    expect(counted).toBe(120_000);
    expect(seen).toEqual([]);
  });

  it('counts nothing for a player who is offline', async () => {
    const { counted, seen } = await waitFor(130, () => false);
    // At most the stretch since the last failed request is still open.
    expect(counted).toBeLessThan(PROBE_EVERY_MS + 1000);
    expect(seen).toEqual([true]);
  });

  it('leaves out the stretch in which the connection was away', async () => {
    const { counted, seen } = await waitFor(200, (s) => s < 45 || s >= 95);
    // The last good answer before the gap was at 40 s, the first after it at 100 s.
    expect(counted).toBe(140_000);
    expect(seen).toEqual([true, false]);
  });

  it('counts nothing for a page that was asleep', async () => {
    let held = 0;
    const watch = createConnectionWatch({ probe: async () => true, onHold: (ms) => { held += ms; }, onChange: () => {} });
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    watch.tick(true, 0); await settle();
    watch.tick(true, 10 * 60_000); await settle();
    expect(held).toBe(10 * 60_000);
  });

  it('starts over for the next wait and asks nothing in between', async () => {
    let asked = 0; let held = 0;
    const watch = createConnectionWatch({ probe: async () => { asked += 1; return true; }, onHold: (ms) => { held += ms; }, onChange: () => {} });
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    watch.tick(true, 0); await settle();
    watch.tick(false, 60_000); await settle();
    watch.tick(false, 3_600_000); await settle();
    expect(asked).toBe(1);
    watch.tick(true, 7_200_000); await settle();
    expect(asked).toBe(2);
    expect(held).toBe(0);
  });
});
