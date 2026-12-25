import { describe, expect, it } from 'vitest';
import { MIN_RATED_MOVES } from '../../../supabase/functions/submit-match/rules';
import { DEFAULT_ROOM_SETTINGS } from '../settings/types';
import { claimLostHost, endLocally } from './hostLossClaim';
import { LEAVE_COUNTS_FROM_MOVES, leavingNow } from './leavingRule';
import type { RoomState } from './roomEngine';
import { applyIntent, CLAIM_DISCONNECT_WIN_MS, COUNTDOWN_MS, createRoom, GRACE_MS, onConnectionLost, onCountdownDone } from './roomEngine';
import type { EngineState } from './roomEngine';

const hostProfile = { uid: '11111111-1111-4111-8111-111111111111', name: 'Host', isGuest: false };
const friend = { uid: '22222222-2222-4222-8222-222222222222', name: 'Friend', isGuest: false };

/** A game with `moves` stones on the board; the host and a guest account or friend play. */
const playing = (moves: number, { mode = 'ranked' as 'ranked' | 'casual', guest = false } = {}) => {
  const room = createRoom({ roomId: 'ABCDE', isPublic: true, mode, settings: DEFAULT_ROOM_SETTINGS, hostProfile, hostTabId: 'tabhost' }, 0);
  const joined = applyIntent(room, { type: 'HELLO', payload: { profile: { ...friend, isGuest: guest }, tabId: 'tabfriend' } }, null, 1);
  let state = onCountdownDone(joined.state, COUNTDOWN_MS + 1).state;
  const hostId = state.host.hostMemberId;
  const otherId = state.room.members.find((m) => m.id !== hostId)!.id;
  for (let n = 0; n < moves; n += 1) {
    const { game, seats } = state.room;
    state = applyIntent(state, { type: 'MOVE', payload: { gameId: game!.id, n, row: Math.floor(n / 4) * 2, col: (n % 4) * 3 } }, seats[game!.turn], 10_000 + n * 1_000).state;
  }
  expect(state.room).toMatchObject({ phase: 'playing', game: { moves: { length: moves } } });
  return { state, hostId, otherId };
};
const now = (room: RoomState | null, id: string | null, hostLostMs: number | null = null, gone = 0) =>
  leavingNow(room, id, { hostLostMs, graceMsLeft: () => GRACE_MS - gone });
const counts = (state: EngineState, id: string) => now(state.room, id) === 'loses';

describe('leaving a ranked game', () => {
  it('uses the number of moves the server needs to rate a game', () => {
    expect(LEAVE_COUNTS_FROM_MOVES).toBe(MIN_RATED_MOVES);
  });

  it('is free for the first moves and a loss from the ninth stone on, for either player', () => {
    const early = playing(LEAVE_COUNTS_FROM_MOVES - 1);
    expect([counts(early.state, early.hostId), counts(early.state, early.otherId)]).toEqual([false, false]);
    const late = playing(LEAVE_COUNTS_FROM_MOVES);
    expect([counts(late.state, late.hostId), counts(late.state, late.otherId)]).toEqual([true, true]);
  });

  it('is free in a casual game and against a guest', () => {
    const casual = playing(12, { mode: 'casual' });
    expect(counts(casual.state, casual.hostId)).toBe(false);
    const guest = playing(12, { guest: true });
    expect(counts(guest.state, guest.hostId)).toBe(false);
  });

  it('is free for a viewer, for someone unknown, and with no room', () => {
    const { state } = playing(12);
    expect(now(state.room, 'nobody')).toBe('free');
    expect(now(state.room, null)).toBe('free');
    expect(now(null, 'nobody')).toBe('free');
  });

  it('is no loss while the other player is away, and counts again in the count-in once they are back', () => {
    const { state, hostId, otherId } = playing(12);
    const away = onConnectionLost(state, otherId, 30_000).state;
    expect(now(away.room, hostId, null, 1_000)).toBe('away');
    expect(now(away.room, hostId, null, CLAIM_DISCONNECT_WIN_MS)).toBe('claims');
    const token = state.host.tokens[otherId];
    const back = applyIntent(away, { type: 'HELLO', payload: { profile: friend, tabId: 'tabfriend', resume: { memberId: otherId, token } } }, null, 31_000).state;
    expect(back.room).toMatchObject({ phase: 'countdown', countdown: { resuming: true } });
    expect(counts(back, hostId)).toBe(true);
    const resigned = applyIntent(back, { type: 'RESIGN', payload: { gameId: back.room.game!.id } }, hostId, 31_500).state;
    expect(resigned.room).toMatchObject({ phase: 'ended', countdown: null });
    expect(resigned.room.results.at(-1)).toMatchObject({ reason: 'resigned', winner: resigned.room.seats.X === hostId ? 'O' : 'X' });
  });

  it('depends on who is out of reach when the host is', () => {
    const { state, hostId, otherId } = playing(12);
    expect(now(state.room, otherId, 60_000)).toBe('away');
    expect(now(state.room, otherId, CLAIM_DISCONNECT_WIN_MS)).toBe('claims');
    const watching = structuredClone(state.room);
    const seat = watching.seats.X === hostId ? 'X' : 'O';
    watching.members.push({ ...structuredClone(watching.members.find((m) => m.id === hostId)!), id: 'third', isHost: false });
    watching.seats[seat] = 'third';
    expect(now(watching, otherId, CLAIM_DISCONNECT_WIN_MS)).toBe('hostAway');
  });

  it('lets a win be claimed from a host who vanished while the game was about to go on', () => {
    const { state, otherId } = playing(12);
    const resuming = { ...state.room, phase: 'countdown' as const, countdown: { msLeft: 2_000, resuming: true } };
    expect(claimLostHost(resuming, otherId, 0, CLAIM_DISCONNECT_WIN_MS - 1)).toBeNull();
    expect(claimLostHost(resuming, otherId, 0, CLAIM_DISCONNECT_WIN_MS)).toMatchObject({ phase: 'ended', results: [{ reason: 'disconnected' }] });
    expect(claimLostHost({ ...resuming, countdown: { msLeft: 2_000, resuming: false } }, otherId, 0, CLAIM_DISCONNECT_WIN_MS)).toBeNull();
  });

  it('cannot be resigned out of in the first count-in of a new game', () => {
    const room = createRoom({ roomId: 'ABCDE', isPublic: true, settings: DEFAULT_ROOM_SETTINGS, hostProfile, hostTabId: 'tabhost' }, 0);
    const { state } = applyIntent(room, { type: 'HELLO', payload: { profile: friend, tabId: 'tabfriend' } }, null, 1);
    expect(state.room.phase).toBe('countdown');
    const result = applyIntent(state, { type: 'RESIGN', payload: { gameId: state.room.game!.id } }, state.host.hostMemberId, 100);
    expect(result.state.room.phase).toBe('countdown');
  });

  it('ends the leaver\'s own copy of the game as a loss the leaver reports', () => {
    const { state, otherId } = playing(12);
    const winner = state.room.seats.X === otherId ? 'O' : 'X';
    const ended = endLocally(state.room, winner, 'resigned', 40_000);
    expect(ended.results.at(-1)).toMatchObject({ winner, reason: 'resigned', movesLength: 12, rating: { status: 'pending', submitters: [winner === 'X' ? 'O' : 'X'] } });
  });
});
