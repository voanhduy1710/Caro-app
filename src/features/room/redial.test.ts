import { describe, expect, it } from 'vitest';
import { DIAL_MS, HOST_RETRY_MS, redialDue } from './redial';

describe('redialDue', () => {
  it('leaves a running try alone for as long as a first join gets', () => {
    expect(redialDue(10_000 + 3_000, 10_000, true)).toBe(false);
    expect(redialDue(10_000 + DIAL_MS - 1, 10_000, true)).toBe(false);
    expect(redialDue(10_000 + DIAL_MS, 10_000, true)).toBe(true);
  });

  it('tries again soon after a try has failed', () => {
    expect(redialDue(10_000 + HOST_RETRY_MS - 1, 10_000, false)).toBe(false);
    expect(redialDue(10_000 + HOST_RETRY_MS, 10_000, false)).toBe(true);
  });
});
