import { describe, expect, it } from 'vitest';
import type { UserProfile } from '../auth/AuthContext';
import type { RoomState } from './roomEngine';
import { loginDiffersFromSeat, seatedRatedUid, shouldReannounce } from './roomAccount';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';

const user = (uid: string, isGuest = false) => ({ uid, isGuest }) as UserProfile;
const room = (phase: string, uid = U1, rated = true) =>
  ({ phase, members: [{ id: 'm1', profile: { uid, rated } }] }) as unknown as RoomState;

describe('seatedRatedUid', () => {
  it('is the announced uid of a registered member', () => {
    expect(seatedRatedUid(room('waiting'), 'm1')).toBe(U1);
  });
  it('is null for a guest member, an unknown member or no room', () => {
    expect(seatedRatedUid(room('waiting', 'guest_x', false), 'm1')).toBeNull();
    expect(seatedRatedUid(room('waiting'), 'nope')).toBeNull();
    expect(seatedRatedUid(null, 'm1')).toBeNull();
  });
});

describe('loginDiffersFromSeat', () => {
  it('is false while the login is the seated account', () => {
    expect(loginDiffersFromSeat(U1, user(U1))).toBe(false);
    expect(loginDiffersFromSeat(U1, null, U1)).toBe(false);
  });
  it('is true when another account, a guest or nobody is logged in', () => {
    expect(loginDiffersFromSeat(U1, user(U2))).toBe(true);
    expect(loginDiffersFromSeat(U1, user('guest_a', true))).toBe(true);
    expect(loginDiffersFromSeat(U1, null)).toBe(true);
    expect(loginDiffersFromSeat(U1, user(U1), U2)).toBe(true);
    expect(loginDiffersFromSeat(U1, user(U1), null)).toBe(true);
  });
  it('never complains about a seat that was not registered', () => {
    expect(loginDiffersFromSeat(null, user(U2))).toBe(false);
  });
});

describe('shouldReannounce', () => {
  it('re-announces between games when the login changed', () => {
    expect(shouldReannounce(room('waiting'), 'm1', user(U2))).toBe(true);
  });
  it('waits while a game is on the board', () => {
    for (const phase of ['opening', 'countdown', 'playing', 'paused']) {
      expect(shouldReannounce(room(phase), 'm1', user(U2))).toBe(false);
    }
  });
  it('does nothing when the identity already matches or there is no profile yet', () => {
    expect(shouldReannounce(room('waiting'), 'm1', user(U1))).toBe(false);
    expect(shouldReannounce(room('waiting'), 'm1', null)).toBe(false);
  });  it('announces a rating that was not known at first, between games only', () => {
    const rated = { ...user(U1), elo: 1487 };
    expect(shouldReannounce(room('waiting'), 'm1', rated)).toBe(true);
    expect(shouldReannounce(room('playing'), 'm1', rated)).toBe(false);
  });
});
