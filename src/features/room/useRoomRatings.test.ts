import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RatedSubmitOutcome } from '../history/historyService';
import type { UserProfile } from '../auth/AuthContext';
import type { Game, GameResult, RoomState } from './roomEngine';

const service = vi.hoisted(() => ({
  requestSeatTicket: vi.fn(),
  submitRatedResult: vi.fn(),
  postponeRatedResult: vi.fn(async () => {}),
  resendPendingRatedResults: vi.fn(async () => {}),
  saveLocalMatchRecord: vi.fn(),
}));
vi.mock('../history/historyService', () => service);
vi.mock('../../config/supabase', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: 'uid-me' } } } }) } },
  isSupabaseConfigured: true,
}));
vi.stubGlobal('window', globalThis);

const { createRoomRatings } = await import('./useRoomRatings');

const player = (id: string) => ({ memberId: `m-${id}`, uid: `uid-${id}`, name: id, rated: true, guest: false });

/** I sit on X, the opponent on O; `winner` decides who has to report. */
const finished = (winner: 'X' | 'O') => {
  const moves = Array.from({ length: 10 }, (_, i) => [i, i] as [number, number]);
  const settings = { boardSize: 15, playerMode: 'oneVsOne', totalTimeMinutes: 10, turnTimeSeconds: 30 };
  const game = {
    id: 'game-0001', number: 1, settings, moves, moveBy: moves.map((_, i) => (i % 2 ? 'm-foe' : 'm-me')), openingSeat: 'X',
    startedWith: { X: player('me'), O: player('foe') }, seatLog: [], turn: 'X',
    clocks: { running: false, elapsedBySeat: { X: 40_000, O: 40_000, T: 0 } },
  } as unknown as Game;
  const result = {
    gameId: game.id, number: 1, settings, movesLength: moves.length, winner, line: null, reason: 'resigned',
    players: { X: player('me'), O: player('foe'), T: player('me') },
    rating: { status: 'pending', submitters: [winner === 'X' ? 'O' : 'X'], reports: {} }, endedAt: 0,
  } as unknown as GameResult;
  const member = (id: string) => ({ id: `m-${id}`, isHost: id === 'me', connected: true, profile: { uid: `uid-${id}`, name: id, rated: true } });
  const room = {
    roomId: 'ROOM01', mode: 'ranked', phase: 'playing', game, results: [], settings,
    members: [member('me'), member('foe')], seats: { X: 'm-me', O: 'm-foe', T: null },
  } as unknown as RoomState;
  return { game, result, room };
};

const setup = (winner: 'X' | 'O') => {
  const { game, result, room } = finished(winner);
  let notes: Record<string, string> = {};
  const seatNotices: unknown[] = [];
  const state = {
    mirror: room, memberId: 'm-me', games: new Map([[game.id, game]]), resultClocks: new Map(), handled: new Set<string>(), ratedRefreshed: new Set<string>(), settledHere: new Set<string>(), terminal: false,
  };
  const reports: unknown[] = [];
  const ratings = createRoomRatings({
    state,
    userRef: { current: { uid: 'uid-me', isGuest: false } as UserProfile },
    handlersRef: { current: {} },
    sendIntent: (intent) => { if (intent.type === 'RATING_REPORT') reports.push(intent.payload); return true; },
    setRatingNotes: (update) => { notes = update(notes); },
    setSeatNotice: (_id, notice) => seatNotices.push(notice),
    rememberHandled: () => {},
  });
  const end = () => {
    state.mirror = { ...room, phase: 'ended', results: [result] } as RoomState;
    ratings.processResults();
  };
  return { ratings, end, note: () => notes[game.id], reports, seatNotices };
};

const submits = (...outcomes: RatedSubmitOutcome[]) => {
  service.submitRatedResult.mockImplementation(async () => (outcomes.length > 1 ? outcomes.shift() : outcomes[0]));
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  // The ten stones on the board: mine are the even ones, and this device asked for them.
  const requested = [0, 2, 4, 6, 8].map((i) => `${i}:${i}:${i}`);
  const store = new Map([['caro_game_mine:game-0001:m-me', JSON.stringify({ requested, resigned: false, from: 0, at: Date.now() })]]);
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k),
    key: (i: number) => [...store.keys()][i] ?? null, get length() { return store.size; },
  });
});
afterEach(() => vi.useRealTimers());

describe('reporting a rated game', () => {
  it('does not report a game whose seat the server refused, and says so during and after it', async () => {
    service.requestSeatTicket.mockResolvedValue({ status: 'refused', code: 'seat_taken' });
    const { ratings, end, note, reports, seatNotices } = setup('X');
    ratings.requestTickets();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(service.requestSeatTicket).toHaveBeenCalledTimes(1);
    expect(seatNotices).toEqual(['refused']);
    end();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(service.submitRatedResult).not.toHaveBeenCalled();
    expect(note()).toMatch(/^Not rated: your seat/);
    expect(reports).toEqual([]);
  });

  it('gets the ticket after the game when none came during it', async () => {
    service.requestSeatTicket.mockResolvedValue({ status: 'failed', why: 'timeout' });
    submits({ status: 'pending_claim', confirmAfter: null });
    const { ratings, end } = setup('X');
    ratings.requestTickets();
    await vi.advanceTimersByTimeAsync(30_000);
    service.requestSeatTicket.mockResolvedValue({ status: 'ok' });
    end();
    await vi.advanceTimersByTimeAsync(0);
    expect(service.submitRatedResult).toHaveBeenCalledOnce();
  });

  it('sends a real game again when a late ticket made it look too short', async () => {
    service.requestSeatTicket.mockResolvedValue({ status: 'failed', why: 'timeout' });
    submits({ status: 'refused', code: 'game_too_short' }, { status: 'pending_claim', confirmAfter: null });
    const { ratings, end, note } = setup('X');
    ratings.requestTickets();
    await vi.advanceTimersByTimeAsync(4_000);
    service.requestSeatTicket.mockResolvedValue({ status: 'ok' });
    end();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(service.submitRatedResult).toHaveBeenCalledTimes(1);
    expect(service.postponeRatedResult).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(service.submitRatedResult).toHaveBeenCalledTimes(2);
    expect(note()).toMatch(/^Rating pending/);
  });

  it('asks again for its own ticket while it waits', async () => {
    service.requestSeatTicket.mockResolvedValue({ status: 'failed', why: 'http_500' });
    submits({ status: 'refused', code: 'caller_would_gain' }, { status: 'pending_claim', confirmAfter: null });
    const { end, note } = setup('X');
    end();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(service.requestSeatTicket).toHaveBeenCalledTimes(1);
    service.requestSeatTicket.mockResolvedValue({ status: 'ok' });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(service.requestSeatTicket).toHaveBeenCalledTimes(2);
    expect(note()).toMatch(/^Rating pending: recorded/);
  });

  it('gives the other player\'s ticket half a minute, then says what is missing', async () => {
    service.requestSeatTicket.mockResolvedValue({ status: 'ok' });
    submits({ status: 'refused', code: 'caller_would_gain' });
    const { ratings, end, note } = setup('X');
    ratings.requestTickets();
    await vi.advanceTimersByTimeAsync(60_000);
    end();
    await vi.advanceTimersByTimeAsync(29_000);
    expect(note()).toMatch(/^Rating pending: confirming/);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(service.submitRatedResult).toHaveBeenCalledTimes(3);
    expect(note()).toBe("Not rated: the other player's seat was never confirmed.");
  });
});
