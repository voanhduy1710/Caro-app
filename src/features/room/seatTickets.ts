/**
 * This device's seat tickets.
 *
 * A game is only rated when both players hold a ticket for their seat. The
 * ticket used to be asked for in silence: a refusal was asked again for ever,
 * a request that never answered blocked every later one, and the player heard
 * nothing until after the game. This keeps one request per seat going, gives
 * up when the server's answer is final, and says so while the game is on.
 */
import type { SeatTicketOutcome } from '../history/historyService';

export type SeatNotice =
  /** Asked for a while now, and still no ticket. */
  | 'waiting'
  /** The server said no: this game cannot be rated. */
  | 'refused'
  /** The browser is signed in as somebody else than the seat. */
  | 'login';

export interface SeatRequest {
  gameId: string;
  seat: 'X' | 'O';
  roomId: string;
  doubleDown: boolean;
}

export const SEAT_RETRY_MS = 5_000;
/** A slow first answer is not worth a warning; after this it is. */
export const SEAT_NOTICE_AFTER_MS = 20_000;

interface Entry {
  firstAskedAt: number;
  nextAskAt: number;
  asking: Promise<void> | null;
  savedAt: number | null;
  doubleDownSaved: boolean;
  refused: boolean;
}

interface SeatTicketsOptions {
  /** Asks the server once. */
  ask: (request: SeatRequest) => Promise<SeatTicketOutcome>;
  onNotice: (gameId: string, notice: SeatNotice | null) => void;
  onSaved: () => void;
  now?: () => number;
}

export const createSeatTickets = ({ ask, onNotice, onSaved, now = Date.now }: SeatTicketsOptions) => {
  const entries = new Map<string, Entry>();
  const keyOf = (gameId: string, seat: string) => `${gameId}:${seat}`;

  const complete = (entry: Entry, request: SeatRequest) =>
    entry.savedAt !== null && (!request.doubleDown || entry.doubleDownSaved);

  const entryOf = (request: SeatRequest): Entry => {
    const key = keyOf(request.gameId, request.seat);
    let entry = entries.get(key);
    if (!entry) {
      entry = { firstAskedAt: now(), nextAskAt: 0, asking: null, savedAt: null, doubleDownSaved: false, refused: false };
      entries.set(key, entry);
      const mine = entry;
      setTimeout(() => {
        if (mine.savedAt === null && !mine.refused) onNotice(request.gameId, 'waiting');
      }, SEAT_NOTICE_AFTER_MS);
    }
    return entry;
  };

  const askNow = (entry: Entry, request: SeatRequest): Promise<void> => {
    entry.asking ??= ask(request)
      .catch((): SeatTicketOutcome => ({ status: 'failed', why: 'error' }))
      .then((outcome) => {
        entry.asking = null;
        entry.nextAskAt = now() + SEAT_RETRY_MS;
        if (outcome.status === 'ok') {
          const first = entry.savedAt === null;
          entry.savedAt ??= now();
          if (request.doubleDown) entry.doubleDownSaved = true;
          onNotice(request.gameId, null);
          if (first) onSaved();
        } else if (outcome.status === 'refused' && entry.savedAt === null) {
          entry.refused = true;
          onNotice(request.gameId, 'refused');
        }
      });
    return entry.asking;
  };

  return {
    /** Asks if there is still something to ask for. True while it is worth calling again after SEAT_RETRY_MS. */
    want: (request: SeatRequest): boolean => {
      const entry = entryOf(request);
      if (entry.refused || complete(entry, request)) return false;
      if (!entry.asking && now() >= entry.nextAskAt) void askNow(entry, request);
      return true;
    },
    /** The game is over: waits for a request under way, and asks one last time if there is still no ticket. */
    settle: async (request: SeatRequest): Promise<'held' | 'refused' | 'missing'> => {
      const entry = entryOf(request);
      if (entry.asking) await entry.asking;
      if (!entry.refused && !complete(entry, request)) await askNow(entry, request);
      if (entry.savedAt !== null) return 'held';
      return entry.refused ? 'refused' : 'missing';
    },
    /** How long ago the server wrote the ticket, as far as this device knows. */
    ageMs: (gameId: string, seat: 'X' | 'O'): number | null => {
      const savedAt = entries.get(keyOf(gameId, seat))?.savedAt ?? null;
      return savedAt === null ? null : now() - savedAt;
    },
  };
};
