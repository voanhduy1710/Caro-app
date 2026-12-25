import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildRatedBody, noteRequestedMove, noteResigned, startGameNotes, verifyResult } from './ratingCheck';
import type { Clocks, Game, GameResult, Seat } from './roomEngine';

/** What a browser keeps: the lasting storage, shared by every tab. */
const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  get length() { return store.size; },
  key: (i: number) => Array.from(store.keys())[i] ?? null,
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => void store.set(key, value),
  removeItem: (key: string) => void store.delete(key),
});

const player = (uid: string, name: string) => ({ uid, name }) as GameResult['players']['X'];

const result = {
  gameId: 'g1',
  settings: { boardSize: 15 },
  movesLength: 23,
  winner: 'X',
  players: { X: player('ux', 'Xavier'), O: player('uo', 'Olga'), T: player('ux', 'Xavier') },
} as unknown as GameResult;

const clocks = { elapsedBySeat: { X: 41_250.4, O: 38_100.2, T: 0 } } as unknown as Clocks;

describe('buildRatedBody', () => {
  it('sends the move count and the summed thinking time submit-match checks', () => {
    const body = buildRatedBody(result, null, clocks);
    expect(body.moveCount).toBe(23);
    expect(body.durationMs).toBe(79_351);
    expect(body.winnerUid).toBe('ux');
  });

  it('leaves the duration out when the result clocks are unknown', () => {
    const body = buildRatedBody(result, null);
    expect(body.moveCount).toBe(23);
    expect(body).not.toHaveProperty('durationMs');
  });
});

describe('the duration both players report', () => {
  const game = (running: boolean, X: number, O: number) =>
    ({ id: 'g1', clocks: { running, elapsedBySeat: { X, O, T: 0 } }, startedWith: { X: { uid: 'ux' }, O: { uid: 'uo' } }, seatLog: [] }) as unknown as Game;

  it("is the host's final clock, not what a cut-off device counted on its own", () => {
    // The loser's connection broke 8 seconds before the last stone.
    const counted = { elapsedBySeat: { X: 20_000, O: 24_800, T: 0 } } as unknown as Clocks;
    expect(buildRatedBody(result, game(false, 20_000, 16_600), counted).durationMs).toBe(36_600);
  });

  it('is left out when the final clock never arrived', () => {
    const counted = { elapsedBySeat: { X: 20_000, O: 24_800, T: 0 } } as unknown as Clocks;
    expect(buildRatedBody(result, game(true, 20_000, 16_600), counted)).not.toHaveProperty('durationMs');
  });
});

/** X plays (7,0) to (7,4), O answers on row 0; X wins on the ninth stone. */
const MOVES: Array<[number, number]> = Array.from({ length: 9 }, (_, i) => [i % 2 === 0 ? 7 : 0, Math.floor(i / 2)]);
const ref = (id: string) => ({ memberId: id, uid: `u-${id}`, name: id, rated: true, guest: false });
const playedGame = (): Game => ({
  id: 'game-1', settings: { boardSize: 15, playerMode: 'oneVsOne', turnTimeSeconds: 0, totalTimeMinutes: 0 },
  openingSeat: 'X', turn: 'O', moves: MOVES, moveBy: MOVES.map((_, i) => (i % 2 === 0 ? 'mx' : 'mo')), seatLog: [],
  startedWith: { X: ref('mx'), O: ref('mo'), T: ref('mx') },
  clocks: { running: false, elapsedBySeat: { X: 20_000, O: 16_600, T: 0 } },
}) as unknown as Game;
const xWon = (over: Partial<GameResult> = {}): GameResult => ({
  gameId: 'game-1', settings: { boardSize: 15 }, movesLength: 9, winner: 'X', reason: '5_in_a_row',
  players: { X: ref('mx'), O: ref('mo'), T: ref('mx') }, ...over,
}) as unknown as GameResult;
const play = (member: string, seat: Seat, moves = MOVES) =>
  moves.forEach(([row, col], n) => { if ((n % 2 === 0 ? 'X' : 'O') === seat) noteRequestedMove('game-1', member, n, row, col); });

describe('verifyResult and the notes on own moves', () => {
  beforeEach(() => store.clear());

  it('confirms a loss after the page was opened again in a new tab', () => {
    startGameNotes('game-1', 'mo', 0);
    play('mo', 'O');
    // A new tab shares localStorage and finds the notes; it must not start over.
    startGameNotes('game-1', 'mo', 6);
    expect(verifyResult(xWon(), playedGame(), 'mo', 'O', null)).toBe('confirmed');
  });

  it('judges nothing in a browser that never took notes', () => {
    expect(verifyResult(xWon(), playedGame(), 'mo', 'O', null)).toBe('unverifiable');
    expect(verifyResult(xWon({ reason: 'resigned' }), { ...playedGame(), moves: [], moveBy: [] } as Game, 'mo', 'O', null)).toBe('unverifiable');
  });

  it('judges nothing when the notes began after stones were played', () => {
    startGameNotes('game-1', 'mo', 4);
    noteRequestedMove('game-1', 'mo', 5, 0, 2);
    noteRequestedMove('game-1', 'mo', 7, 0, 3);
    expect(verifyResult(xWon(), playedGame(), 'mo', 'O', null)).toBe('unverifiable');
  });

  it('still disputes stones the player never asked for', () => {
    startGameNotes('game-1', 'mo', 0);
    expect(verifyResult(xWon(), playedGame(), 'mo', 'O', null)).toBe('contradicted');
    play('mo', 'O', MOVES.slice(0, 6));
    expect(verifyResult(xWon(), playedGame(), 'mo', 'O', null)).toBe('contradicted');
  });

  it('keeps two accounts in two tabs of one browser apart', () => {
    startGameNotes('game-1', 'mx', 0);
    startGameNotes('game-1', 'mo', 0);
    play('mx', 'X');
    expect(verifyResult(xWon(), playedGame(), 'mx', 'X', null)).toBe('confirmed');
    expect(verifyResult(xWon(), playedGame(), 'mo', 'O', null)).toBe('contradicted');
  });

  it('confirms only a resignation that was really made here', () => {
    startGameNotes('game-1', 'mo', 0);
    play('mo', 'O');
    const resigned = xWon({ reason: 'resigned' });
    expect(verifyResult(resigned, playedGame(), 'mo', 'O', null)).toBe('contradicted');
    noteResigned('game-1', 'mo', 9);
    expect(verifyResult(resigned, playedGame(), 'mo', 'O', null)).toBe('confirmed');
  });

  it('clears notes older than a day when a new game starts', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    startGameNotes('game-old', 'mo', 0);
    vi.setSystemTime(1_000_000 + 25 * 60 * 60_000);
    startGameNotes('game-new', 'mo', 0);
    vi.useRealTimers();
    expect(Array.from(store.keys())).toEqual(['caro_game_mine:game-new:mo']);
  });
});
