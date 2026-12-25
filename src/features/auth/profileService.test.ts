import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '@supabase/supabase-js';

const db = vi.hoisted(() => ({
  read: { data: null as Record<string, unknown> | null, error: null as { message: string } | null },
  written: [] as unknown[],
}));
vi.mock('../../config/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => db.read }) }),
      upsert: async (row: unknown) => { db.written.push(row); return { error: null }; },
    }),
  },
}));

const { fetchOrCreateProfile, signedInAsOf } = await import('./profileService');
const { loadUntilDone, retryDelayMs, sayWhenSlow, SLOW_PROFILE_MS } = await import('./profileRetry');

const authUser = { id: 'uid-1', email: 'player@gomoku.app', user_metadata: { full_name: 'Player' } } as unknown as User;
const row = { uid: 'uid-1', username: 'player', display_name: 'Player', photo_url: 'Ahri', elo: 1487, wins: 31, losses: 12, draws: 1, streak: 3 };

beforeEach(() => {
  db.written = [];
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('fetchOrCreateProfile', () => {
  it('returns the stored rating', async () => {
    db.read = { data: row, error: null };
    expect(await fetchOrCreateProfile(authUser)).toMatchObject({ elo: 1487, wins: 31 });
  });

  it('fails on a failed read instead of making up a new player', async () => {
    db.read = { data: null, error: { message: 'timeout' } };
    await expect(fetchOrCreateProfile(authUser)).rejects.toThrow('timeout');
    expect(db.written).toEqual([]);
  });

  it('makes a new player only when the server says there is none', async () => {
    db.read = { data: null, error: null };
    expect(await fetchOrCreateProfile(authUser)).toMatchObject({ uid: 'uid-1', elo: 1200, wins: 0 });
    expect(db.written).toHaveLength(1);
  });
});

describe('loadUntilDone', () => {
  it('waits a little longer after each failure, at most five seconds', () => {
    expect([1, 2, 3, 4, 5, 50].map(retryDelayMs)).toEqual([1_000, 2_000, 3_000, 5_000, 5_000, 5_000]);
  });

  it('tries until the profile is there', async () => {
    const waits: number[] = [];
    const load = vi.fn().mockRejectedValueOnce(new Error('a')).mockRejectedValueOnce(new Error('b')).mockResolvedValue('profile');
    expect(await loadUntilDone(load, () => false, async (ms) => void waits.push(ms))).toBe('profile');
    expect(waits).toEqual([1_000, 2_000]);
  });

  it('gives up when the player signed out meanwhile', async () => {
    let stopped = false;
    const load = vi.fn().mockRejectedValue(new Error('offline'));
    expect(await loadUntilDone(load, () => stopped, async () => { stopped = true; })).toBeNull();
    expect(load).toHaveBeenCalledOnce();
  });
});

describe('sayWhenSlow', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('speaks up once after ten seconds, and still gives the profile when it comes', async () => {
    const onSlow = vi.fn();
    let arrive!: (value: string) => void;
    const profile = sayWhenSlow(new Promise<string>((resolve) => { arrive = resolve; }), onSlow);
    await vi.advanceTimersByTimeAsync(SLOW_PROFILE_MS - 1);
    expect(onSlow).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onSlow).toHaveBeenCalledOnce();
    arrive('profile');
    expect(await profile).toBe('profile');
  });

  it('stays quiet when the profile comes in time', async () => {
    const onSlow = vi.fn();
    expect(await sayWhenSlow(Promise.resolve('profile'), onSlow)).toBe('profile');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onSlow).not.toHaveBeenCalled();
  });
});

describe('signedInAsOf', () => {
  it('names the player without making up a rating', () => {
    const known = signedInAsOf(authUser);
    expect(known).toMatchObject({ uid: 'uid-1', displayName: 'Player', isGuest: false });
    expect(known).not.toHaveProperty('elo');
  });
});
