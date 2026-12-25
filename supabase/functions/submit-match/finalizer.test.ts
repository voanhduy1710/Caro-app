import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIN_RATED_MOVES, MIN_RATED_SECONDS, PAIR_DAILY_GAIN_CAP, PAIR_DAILY_RATED_LIMIT } from './rules';

/**
 * public.finalize_due_match_claims records claimed results with the same rules
 * as submit-match, in SQL. This reads the newest migration that defines it, so
 * a rule changed on one side only is noticed here.
 */
const MIGRATIONS = path.resolve(import.meta.dirname, '../../migrations');
const START = 'create or replace function public.finalize_due_match_claims()';

const newest = () => {
  const file = readdirSync(MIGRATIONS).sort().reverse().find((name) => readFileSync(path.join(MIGRATIONS, name), 'utf8').includes(START));
  if (!file) throw new Error('no migration defines the finaliser');
  const sql = readFileSync(path.join(MIGRATIONS, file), 'utf8');
  return sql.slice(sql.indexOf(START)).replace(/\s+/g, ' ');
};

describe('the claim finaliser in the database', () => {
  const sql = newest();
  const constant = (name: string) => Number(new RegExp(`${name} constant integer := (\\d+);`).exec(sql)?.[1]);

  it('has the same limits as submit-match', () => {
    expect(constant('pair_daily_rated_limit')).toBe(PAIR_DAILY_RATED_LIMIT);
    expect(constant('pair_daily_gain_cap')).toBe(PAIR_DAILY_GAIN_CAP);
    expect(constant('min_rated_moves')).toBe(MIN_RATED_MOVES);
    expect(constant('min_rated_seconds')).toBe(MIN_RATED_SECONDS);
  });

  it('stops rating a pair for both once either has reached the cap, before any gain is cut', () => {
    const stop = sql.indexOf("elsif stats.gained_a >= pair_daily_gain_cap or stats.gained_b >= pair_daily_gain_cap then");
    expect(stop).toBeGreaterThan(0);
    expect(stop).toBeLessThan(sql.indexOf('room := pair_daily_gain_cap'));
  });

  it('may be started by everyone but written by nobody else', () => {
    expect(sql).toContain('security definer set search_path = public');
    expect(sql).toContain('revoke all on function public.finalize_due_match_claims() from public;');
    expect(sql).toContain('grant execute on function public.finalize_due_match_claims() to anon, authenticated, service_role;');
  });
});
