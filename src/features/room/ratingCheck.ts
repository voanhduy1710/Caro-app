/**
 * What a seated player's own device checks before it records a result, and
 * the body it sends to submit-match.
 *
 * The host decides results, and the host is just another player's browser.
 * So before a registered player's client records a game against its own
 * account, it replays the game from its own mirror and confirms the result
 * could really have happened: the winning line is there, the resignation was
 * its own, the clock it saw had run out, and every stone in its seat since it
 * sat down is one it asked for. A result that fails is disputed, which keeps it
 * off the record; one it cannot judge (it arrived after a refresh, say) is
 * neither recorded nor disputed by this client.
 */
import { checkWin } from '../../shared/utils/gomokuLogic';
import type { RatedResultBody } from '../history/historyService';
import { boardFromMoves, otherSeat, pieceAt } from './roomEngine';
import type { Clocks, Game, GameResult, Seat } from './roomEngine';

/** How close to zero the losing clock must have looked here for a timeout to be believed. */
const TIMEOUT_SLACK_MS = 3_000;

export type Verdict = 'confirmed' | 'contradicted' | 'unverifiable';

interface MyGameNotes {
  /** Every move this device asked for in the game, as `${n}:${row}:${col}`. */
  requested: string[];
  resigned: boolean;
  /** The move count when these notes began: 0 when this device saw the game start. Earlier moves are not theirs to judge. */
  from: number;
  /** When the notes began, so old ones can be cleared away. */
  at: number;
}

/**
 * One entry per game and member. Two tabs of one browser can play each other
 * under two accounts, so a game id alone would mix their moves.
 */
const NOTES_PREFIX = 'caro_game_mine:';
const notesKey = (gameId: string, memberId: string) => `${NOTES_PREFIX}${gameId}:${memberId}`;
/** Longer than a dropped seat is held, and as long as an unsent result is kept. */
const NOTES_MAX_AGE_MS = 24 * 60 * 60_000;

/**
 * Kept in localStorage, so a refresh, a reopened tab and the invite link opened
 * in a new tab all still know which stones were this player's own. Null when
 * this browser never took notes on the game: then it can judge nothing.
 */
const readNotes = (gameId: string, memberId: string): MyGameNotes | null => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(notesKey(gameId, memberId)) || 'null');
    if (parsed && typeof parsed === 'object' && Array.isArray((parsed as MyGameNotes).requested)) {
      const notes = parsed as MyGameNotes;
      return {
        requested: notes.requested.filter((key): key is string => typeof key === 'string'),
        resigned: notes.resigned === true,
        from: typeof notes.from === 'number' ? notes.from : 0,
        at: typeof notes.at === 'number' ? notes.at : 0,
      };
    }
  } catch {
    // Unreadable notes are the same as none.
  }
  return null;
};

const writeNotes = (gameId: string, memberId: string, notes: MyGameNotes) => {
  try {
    localStorage.setItem(notesKey(gameId, memberId), JSON.stringify(notes));
  } catch {
    // Without storage this device simply cannot vouch for the game later.
  }
};

const dropOldNotes = (now: number) => {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i));
    for (const key of keys) {
      if (!key?.startsWith(NOTES_PREFIX)) continue;
      const at: unknown = (JSON.parse(localStorage.getItem(key) || 'null') as { at?: unknown } | null)?.at;
      if (typeof at !== 'number' || now - at > NOTES_MAX_AGE_MS) localStorage.removeItem(key);
    }
  } catch {
    // Clearing up is a courtesy; the next game tries again.
  }
};

/**
 * Starts the notes on a game this member is seated in, before any stone is
 * played. An empty list is a statement of its own: "no stone here is mine yet",
 * which is what lets the check dispute stones a host made up.
 */
export const startGameNotes = (gameId: string, memberId: string, movesSoFar: number) => {
  if (readNotes(gameId, memberId)) return;
  const now = Date.now();
  dropOldNotes(now);
  writeNotes(gameId, memberId, { requested: [], resigned: false, from: movesSoFar, at: now });
};

const notesFor = (gameId: string, memberId: string, movesSoFar: number): MyGameNotes =>
  readNotes(gameId, memberId) ?? { requested: [], resigned: false, from: movesSoFar, at: Date.now() };

export const noteRequestedMove = (gameId: string, memberId: string, n: number, row: number, col: number) => {
  const notes = notesFor(gameId, memberId, n);
  const key = `${n}:${row}:${col}`;
  if (!notes.requested.includes(key)) writeNotes(gameId, memberId, { ...notes, requested: [...notes.requested, key] });
};

export const noteResigned = (gameId: string, memberId: string, movesSoFar: number) => {
  writeNotes(gameId, memberId, { ...notesFor(gameId, memberId, movesSoFar), resigned: true });
};

/**
 * The move index from which `memberId` has held `seat` without a break, or
 * null when the seat log says they do not hold it. Moves before that index
 * belong to whoever sat there earlier and are not this player's to vouch for.
 */
const mySeatSince = (game: Game, memberId: string, seat: Seat): number | null => {
  let since: number | null = game.startedWith[seat].memberId === memberId ? 0 : null;
  for (const change of game.seatLog) {
    if (change.seat !== seat) continue;
    if (change.to?.memberId === memberId) since = change.atMove;
    else if (change.from?.memberId === memberId) since = null;
  }
  return since;
};

export const verifyResult = (
  result: GameResult,
  game: Game | null,
  memberId: string,
  seat: Seat,
  /** The losing side's clocks as this device last showed them, when the game ended in play. */
  lastClocks: Clocks | null,
): Verdict => {
  if (!game || game.id !== result.gameId || game.moves.length !== result.movesLength) return 'unverifiable';
  const size = game.settings.boardSize;
  const notes = readNotes(game.id, memberId);

  // A host that places stones in my seat could otherwise walk me into a loss.
  const since = mySeatSince(game, memberId, seat);
  if (since === null) return 'contradicted';
  let unknownStone = false;
  for (let i = since; i < game.moves.length; i += 1) {
    if (pieceAt(i, game.openingSeat) !== seat) continue;
    const [row, col] = game.moves[i];
    if (game.moveBy[i] !== memberId) return 'contradicted';
    if (notes?.requested.includes(`${i}:${row}:${col}`)) continue;
    // Placed before this device took notes (another device, cleared storage):
    // neither mine nor forged as far as it can tell.
    if (!notes || i < notes.from) unknownStone = true;
    else return 'contradicted';
  }
  if (unknownStone) return 'unverifiable';

  const loser = result.winner === 'DRAW' ? null : otherSeat(result.winner);
  switch (result.reason) {
    case '5_in_a_row': {
      if (!loser || game.moves.length === 0) return 'contradicted';
      const last = game.moves.length - 1;
      const [row, col] = game.moves[last];
      const win = checkWin(
        boardFromMoves(game.moves, size, game.openingSeat),
        row,
        col,
        size,
        game.settings.playerMode === 'oneVsOneVsOne' ? 4 : 5,
      );
      return win && win.winner === result.winner && pieceAt(last, game.openingSeat) === result.winner ? 'confirmed' : 'contradicted';
    }
    case 'board_full':
      return result.winner === 'DRAW' && game.moves.length === size * size ? 'confirmed' : 'contradicted';
    case 'resigned':
      // Only the loser can know whether they resigned; the winner takes it on
      // trust, and the loser's own client disputes a resignation it never sent.
      if (seat === loser) return !notes ? 'unverifiable' : notes.resigned ? 'confirmed' : 'contradicted';
      return 'confirmed';
    case 'disconnected':
      // The winner's client watched the room's reconnect grace period expire.
      // The disconnected player cannot report, so this allows the survivor to
      // submit the normal rated-result claim rather than leaving it unrecorded.
      return loser && seat !== loser ? 'confirmed' : 'unverifiable';
    case 'turn_timeout':
    case 'total_time_out': {
      if (!loser || game.turn !== loser) return 'contradicted';
      if (!lastClocks) return 'unverifiable';
      const limited = result.reason === 'turn_timeout' ? game.settings.turnTimeSeconds > 0 : game.settings.totalTimeMinutes > 0;
      if (!limited) return 'contradicted';
      const left = result.reason === 'turn_timeout' ? lastClocks.turn : lastClocks[loser];
      return left <= TIMEOUT_SLACK_MS ? 'confirmed' : 'contradicted';
    }
  }
};

/** The submit-match body for a result: the final occupants, the game id, and who sat where. */
export const buildRatedBody = (result: GameResult, game: Game | null, clocks: Clocks | null = null): RatedResultBody => {
  const { X, O } = result.players;
  const body: RatedResultBody = {
    mode: 'pvp',
    boardSize: result.settings.boardSize,
    winnerUid: result.winner === 'DRAW' ? 'DRAW' : result.players[result.winner].uid,
    player1Uid: X.uid,
    player1Name: X.name,
    player2Uid: O.uid,
    player2Name: O.name,
    gameId: result.gameId,
    moveCount: result.movesLength,
  };
  // Both players send the host's final, stopped clocks, so both send the same
  // duration; submit-match refuses a pair of reports that disagree. A device
  // whose connection broke before the last stone counted its own silence too,
  // so what it showed is never sent once the game itself is known.
  const known = game && game.id === result.gameId ? game.clocks : null;
  const played = known ? (known.running ? null : known) : clocks;
  if (clocks && played) {
    const { X, O, T } = played.elapsedBySeat;
    body.durationMs = Math.round(X + O + T);
  }
  if (game && game.id === result.gameId) {
    body.seatLog = {
      startedWith: { X: game.startedWith.X.uid, O: game.startedWith.O.uid },
      changes: game.seatLog.map((change) => ({
        seat: change.seat,
        fromUid: change.from?.uid ?? null,
        toUid: change.to?.uid ?? null,
        atMove: change.atMove,
        reason: change.reason,
      })),
    };
  }
  return body;
};
