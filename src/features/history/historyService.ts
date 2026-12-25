import { supabase, isSupabaseConfigured } from '../../config/supabase';
import type { MatchRecord } from './types';
import { SAFE_UID, isGuestUid } from '../../shared/constants';
import { LOCAL_HISTORY_KEY, fetchPracticeHistory, syncPracticeHistory } from './practiceSync';

/** How many games this device keeps, and how many of the newest online games are asked for. */
export const HISTORY_LENGTH = 50;

/**
 * Keeps a finished match in this device's history. It never touches ratings:
 * a rated result goes through submitRatedResult, where the submit-match edge
 * function recomputes the Elo from what is already in the database.
 */
export const saveLocalMatchRecord = (record: Omit<MatchRecord, 'id' | 'timestamp'>): void => {
  const timestamp = Date.now();
  const fullRecord: MatchRecord = {
    ...record,
    id: 'match_' + Math.random().toString(36).substring(2, 9),
    timestamp,
  };

  // Always keep a local copy so history works offline too.
  try {
    const existing = localStorage.getItem(LOCAL_HISTORY_KEY);
    const historyList: MatchRecord[] = existing ? JSON.parse(existing) : [];
    historyList.unshift(fullRecord);
    localStorage.setItem(LOCAL_HISTORY_KEY, JSON.stringify(historyList.slice(0, HISTORY_LENGTH)));
  } catch (e) {
    console.warn('Failed to save match history to localStorage:', e);
  }

  // Practice games are also copied to the player's own practice table, which
  // never touches ratings.
  if (record.mode === 'ai') void syncPracticeHistory(record.player1Uid);
};

/** Records stored on this device that belong to the player who is asking. */
const readLocalHistory = (userUid: string): MatchRecord[] => {
  try {
    const existing = localStorage.getItem(LOCAL_HISTORY_KEY);
    const all: MatchRecord[] = existing ? JSON.parse(existing) : [];
    if (!Array.isArray(all)) return [];
    // Several accounts can share one browser, so a record only belongs to the
    // current player if their id is actually on it.
    return all.filter((m) => m.player1Uid === userUid || m.player2Uid === userUid);
  } catch {
    return [];
  }
};

/**
 * The records only this device has. An online game the server did not list is
 * unconfirmed, but only if the server would have listed it: when it sent a full
 * page, a game older than the last one on it may well be on record further
 * back, so it is left out rather than called unconfirmed.
 */
export const onlyOnThisDevice = (local: MatchRecord[], online: MatchRecord[], practice: MatchRecord[]): MatchRecord[] => {
  const onServer = new Set(online.map((r) => r.gameId).filter(Boolean));
  const practiceOnServer = new Set(practice.map((r) => r.id));
  const listedSince = online.length >= HISTORY_LENGTH ? Math.min(...online.map((r) => r.timestamp)) : -Infinity;
  return local
    .filter((m) =>
      m.mode === 'ai'
        ? !practiceOnServer.has(m.id)
        : m.gameId !== undefined && !onServer.has(m.gameId) && m.timestamp >= listedSince)
    // A local online record always carries delta 0; that is not a result.
    .map((m) => (m.mode === 'ai' ? m : { ...m, ratingState: 'unconfirmed' as const }));
};

export const fetchUserMatchHistory = async (userUid: string): Promise<MatchRecord[]> => {
  const local = readLocalHistory(userUid);

  // Check Supabase if configured
  if (isSupabaseConfigured && supabase && userUid && SAFE_UID.test(userUid) && !isGuestUid(userUid)) {
    const sb = supabase;
    try {
      const [{ data, error }, remotePractice] = await Promise.all([
        sb
          .from('gomoku_matches')
          .select('*')
          .or(`player1_uid.eq.${userUid},player2_uid.eq.${userUid}`)
          .order('timestamp', { ascending: false })
          .limit(HISTORY_LENGTH),
        fetchPracticeHistory(userUid),
      ]);

      if (error) {
        console.warn('Supabase fetch match history error:', error);
      } else if (data) {
        const records: MatchRecord[] = data.map((row) => ({
          id: row.id,
          boardSize: row.board_size ?? 15,
          mode: row.mode ?? 'pvp',
          // gomoku_matches does not store the timer; showing a guess would be wrong.
          timerConfig: '',
          winnerUid: row.winner_uid,
          winnerName: row.winner_uid === row.player1_uid ? row.player1_name : (row.winner_uid === row.player2_uid ? row.player2_name : 'DRAW'),
          player1Uid: row.player1_uid,
          player1Name: row.player1_name,
          player2Uid: row.player2_uid,
          player2Name: row.player2_name,
          eloDeltaPlayer1: row.elo_delta_player1 ?? 0,
          eloDeltaPlayer2: row.elo_delta_player2 ?? 0,
          timestamp: new Date(row.timestamp).getTime(),
          gameId: row.game_id ?? undefined,
          ...(row.unrated_reason ? { ratingState: 'unrated' as const } : {}),
        }));

        // Practice games not yet uploaded, and online games whose rating could
        // not be recorded, only exist here, so both are merged in. A game the
        // server does have is shown once, from the server.
        const practice = remotePractice ?? [];
        return [...records, ...practice, ...onlyOnThisDevice(local, records, practice)].sort((a, b) => b.timestamp - a.timestamp);
      }
    } catch (e) {
      console.warn('Supabase fetch match history exception, returning local history:', e);
    }
  }

  return local.sort((a, b) => b.timestamp - a.timestamp);
};

/* -------------------------------------------------------------------------
   Rated results from a room (room v2)

   submit-match records a result at once when it comes from the player it does
   not favour. From the player it favours it is only a claim, recorded ten
   minutes later unless disputed, and only when both players hold a seat ticket
   for the game. Both seated registered players therefore always submit, and a
   client that cannot confirm the result on its own copy of the game disputes it.
   ------------------------------------------------------------------------- */

/** The body a room sends to submit-match. */
export interface RatedResultBody {
  mode: 'pvp';
  boardSize: number;
  /** A player's uid, or 'DRAW'. */
  winnerUid: string;
  player1Uid: string;
  player1Name: string;
  player2Uid: string;
  player2Name: string;
  gameId: string;
  seatLog?: unknown;
  dispute?: boolean;
  /** Moves played. submit-match refuses a rated game under its minimum. */
  moveCount?: number;
  /** Thinking time both sides spent, from the host's clocks; the same number on both devices. */
  durationMs?: number;
}

export type RatedSubmitOutcome =
  | { status: 'saved'; deltas: { player1: number; player2: number } }
  /** On record for history, but no rating: a per-pair daily limit was reached. */
  | { status: 'unrated'; code: string }
  | { status: 'duplicate' }
  | { status: 'pending_claim'; confirmAfter: string | null }
  | { status: 'disputed' }
  | { status: 'refused'; code: string }
  | { status: 'failed'; why: string }
  | { status: 'network' };

class TimeLimitError extends Error {}

/** A request that never answers must not hold up everything behind it. */
const within = <T>(ms: number, request: Promise<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeLimitError()), ms);
    request.then(resolve, reject).finally(() => clearTimeout(timer));
  });

/** Repeating a submission is harmless (see submit-match), so an unanswered one counts as not sent. */
const SUBMIT_TIMEOUT_MS = 15_000;

const PENDING_RATINGS_KEY = 'caro_pending_ratings';
/** Long enough to outlive a closed laptop, short enough that nothing stale is replayed. */
const PENDING_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface PendingRatedResult {
  body: RatedResultBody;
  createdAt: number;
  /** The signed-in player who queued it. Missing on entries written by older builds. */
  uid?: string;
  /** The server would still refuse it before this time. */
  notBefore?: number;
}

const pendingKey = (body: RatedResultBody) => `${body.gameId}:${body.dispute ? 'dispute' : 'result'}`;

const readPending = (): PendingRatedResult[] => {
  try {
    const parsed = JSON.parse(localStorage.getItem(PENDING_RATINGS_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((e) => e && e.body && typeof e.body.gameId === 'string') : [];
  } catch {
    return [];
  }
};

const writePending = (entries: PendingRatedResult[]) => {
  try {
    if (entries.length) localStorage.setItem(PENDING_RATINGS_KEY, JSON.stringify(entries));
    else localStorage.removeItem(PENDING_RATINGS_KEY);
  } catch {
    // Storage full or blocked: the submission is still attempted, just not kept.
  }
};

const rememberPending = (body: RatedResultBody, uid: string | null) => {
  const key = pendingKey(body);
  const entry: PendingRatedResult = uid ? { body, createdAt: Date.now(), uid } : { body, createdAt: Date.now() };
  writePending([...readPending().filter((e) => pendingKey(e.body) !== key), entry]);
};

const forgetPending = (body: RatedResultBody) => {
  const key = pendingKey(body);
  writePending(readPending().filter((e) => pendingKey(e.body) !== key));
};

/**
 * Offline, or signed out mid-flight: worth sending again once the player is
 * back. A `caller_would_gain` refusal (missing seat tickets) is not kept: the
 * room asks again twice right after the game (useRoomRatings.ts), and a ticket
 * that has not come by then does not come.
 */
export const worthKeeping = (outcome: RatedSubmitOutcome) =>
  outcome.status === 'network' ||
  (outcome.status === 'refused' && (outcome.code === 'http_401' || outcome.code === 'seat_tickets_missing'));

/**
 * Whether a queued result may be sent with `uid`'s session. Entries from older
 * builds carry no uid; they count as the player's only when the body names them.
 */
export const pendingBelongsTo = (entry: PendingRatedResult, uid: string) =>
  entry.uid !== undefined ? entry.uid === uid : entry.body.player1Uid === uid || entry.body.player2Uid === uid;

const sessionUid = async (): Promise<string | null> => {
  if (!supabase) return null;
  try {
    return (await supabase.auth.getSession()).data.session?.user.id ?? null;
  } catch {
    return null;
  }
};

const postRatedResult = async (body: RatedResultBody): Promise<RatedSubmitOutcome> => {
  if (!isSupabaseConfigured || !supabase) return { status: 'failed', why: 'not_configured' };
  try {
    const { data, error } = await within(SUBMIT_TIMEOUT_MS, supabase.functions.invoke('submit-match', { body }));
    if (error) {
      // An HTTP error carries the Response; a fetch error means none arrived.
      const response = (error as { context?: unknown }).context as Response | undefined;
      if (!response || typeof response.status !== 'number') return { status: 'network' };
      let payload: { code?: string; error?: string } = {};
      try {
        payload = await response.json();
      } catch {
        // No JSON body: the status alone has to do.
      }
      if (response.status >= 500) return { status: 'failed', why: payload.error || `HTTP ${response.status}` };
      return { status: 'refused', code: payload.code || `http_${response.status}` };
    }
    if (data?.disputed) return { status: 'disputed' };
    if (data?.pending) return { status: 'pending_claim', confirmAfter: data.confirmAfter ?? null };
    if (data?.duplicate) return { status: 'duplicate' };
    if (data?.ok && data.unrated) return { status: 'unrated', code: data.code || 'unrated' };
    if (data?.ok) {
      return { status: 'saved', deltas: { player1: data.player1?.delta ?? 0, player2: data.player2?.delta ?? 0 } };
    }
    return { status: 'failed', why: data?.error || 'unexpected_response' };
  } catch {
    return { status: 'network' };
  }
};

/**
 * Keeps a result the server found too early, so a tab closed while waiting
 * still sends it. The caller submits it again when the time has come.
 */
export const postponeRatedResult = async (body: RatedResultBody, notBefore: number): Promise<void> => {
  const uid = await sessionUid();
  rememberPending(body, uid);
  const key = pendingKey(body);
  writePending(readPending().map((e) => (pendingKey(e.body) === key ? { ...e, notBefore } : e)));
};

/**
 * Sends a rated result or a dispute. It is written to this device first, so a
 * tab closed mid-request is sent again the next time the player opens the app:
 * an accidental close costs nobody a rating, in either direction.
 */
export const submitRatedResult = async (body: RatedResultBody): Promise<RatedSubmitOutcome> => {
  // The queue is shared by every account on this browser, so each entry is
  // tagged with the session that will send it.
  rememberPending(body, await sessionUid());
  const outcome = await postRatedResult(body);
  if (!worthKeeping(outcome)) forgetPending(body);
  return outcome;
};

let resending: Promise<void> | null = null;

/**
 * Sends whatever an earlier session of the signed-in player could not. Other
 * accounts' entries stay queued for when they sign in again. Safe to call
 * repeatedly; `uid` defaults to the current session's player.
 */
export const resendPendingRatedResults = (uid?: string): Promise<void> => {
  if (resending) return resending;
  resending = (async () => {
    const now = Date.now();
    const fresh = readPending().filter((e) => now - e.createdAt < PENDING_MAX_AGE_MS);
    writePending(fresh);
    const current = await sessionUid();
    // Posting with a different account's session would be refused and dropped.
    if (!current || (uid && uid !== current)) return;
    for (const entry of fresh.filter((e) => pendingBelongsTo(e, current) && (e.notBefore ?? 0) <= now)) {
      const outcome = await postRatedResult(entry.body);
      if (!worthKeeping(outcome)) forgetPending(entry.body);
    }
  })().finally(() => {
    resending = null;
  });
  return resending;
};

/** What became of one request for a seat ticket. */
export type SeatTicketOutcome =
  | { status: 'ok' }
  /** The server's answer is final: asking again cannot change it. */
  | { status: 'refused'; code: string }
  /** No answer, or a passing one: worth asking again. */
  | { status: 'failed'; why: string };

const SEAT_TICKET_TIMEOUT_MS = 10_000;
const TICKET_LOG_KEY = 'caro_ticket_log';
const TICKET_LOG_LENGTH = 20;
/**
 * A bad request, or a seat someone else holds. A missing session (401) may come
 * back, and so may the player's record (403): the server also answered 403 when
 * it merely failed to read it, and a new account's record can arrive late.
 */
const FINAL_REFUSALS = new Set([400, 409]);

/** Keeps the last few failures on this device, so a game that was not rated can be explained afterwards. */
const logTicketTrouble = (gameId: string, what: string) => {
  console.warn(`Seat ticket for game ${gameId}: ${what}`);
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(TICKET_LOG_KEY) || '[]');
    const entries = Array.isArray(parsed) ? parsed : [];
    localStorage.setItem(TICKET_LOG_KEY, JSON.stringify([...entries, { at: new Date().toISOString(), gameId, what }].slice(-TICKET_LOG_LENGTH)));
  } catch {
    // The log is a help for later, never a reason to fail now.
  }
};

/**
 * Records that this signed-in player sits in a game, so a win against them can
 * be claimed if they walk away. Asks once; seatTickets.ts decides about asking
 * again. `doubleDown` also records this player's consent to the game's double
 * down: the server only applies the bonus when both players consented this way.
 */
export const requestSeatTicket = async (gameId: string, seat: 'X' | 'O', roomId: string, doubleDown = false): Promise<SeatTicketOutcome> => {
  if (!isSupabaseConfigured || !supabase) return { status: 'failed', why: 'not_configured' };
  try {
    const { error } = await within(
      SEAT_TICKET_TIMEOUT_MS,
      supabase.functions.invoke('seat-ticket', { body: { gameId, seat, roomId, ...(doubleDown ? { doubleDown: true } : {}) } }),
    );
    if (!error) return { status: 'ok' };
    const response = (error as { context?: unknown }).context as Response | undefined;
    if (!response || typeof response.status !== 'number') {
      logTicketTrouble(gameId, 'no answer');
      return { status: 'failed', why: 'network' };
    }
    let code = `http_${response.status}`;
    try {
      code = ((await response.json()) as { code?: string }).code ?? code;
    } catch {
      // No JSON body: the status alone has to do.
    }
    logTicketTrouble(gameId, `HTTP ${response.status} ${code}`);
    return FINAL_REFUSALS.has(response.status) ? { status: 'refused', code } : { status: 'failed', why: code };
  } catch (e) {
    const why = e instanceof TimeLimitError ? 'timeout' : 'network';
    logTicketTrouble(gameId, why);
    return { status: 'failed', why };
  }
};

/**
 * Records any claims whose ten minutes are up. The database does this every
 * minute anyway; calling it before showing ratings just means the leaderboard
 * and history never lag behind a claim that is already due.
 */
export const finalizeDueClaims = async (): Promise<void> => {
  if (!isSupabaseConfigured || !supabase) return;
  try {
    await supabase.rpc('finalize_due_match_claims');
  } catch {
    // The scheduler will settle them; nothing to show the player.
  }
};
