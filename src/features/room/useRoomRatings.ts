import type { MutableRefObject } from 'react';
import { supabase } from '../../config/supabase';
import { postponeRatedResult, requestSeatTicket, resendPendingRatedResults, saveLocalMatchRecord, submitRatedResult } from '../history/historyService';
import type { RatedSubmitOutcome } from '../history/historyService';
import type { UserProfile } from '../auth/AuthContext';
import { SEATS, seatOf } from './roomEngine';
import type { Clocks, Game, GameResult, RoomState } from './roomEngine';
import type { Intent, IntentPayloads, RatingReportStatus, Seat } from './protocol';
import { buildRatedBody, startGameNotes, verifyResult } from './ratingCheck';
import { signed } from './roomRating';
import { createSeatTickets, SEAT_RETRY_MS } from './seatTickets';
import type { SeatNotice } from './seatTickets';
import { t } from '../i18n/language';
import { LOGIN_CHANGED_NOTE, loginDiffersFromSeat, seatedRatedUid } from './roomAccount';

interface RoomRatingState {
  mirror: RoomState | null;
  memberId: string | null;
  games: Map<string, Game>;
  resultClocks: Map<string, Clocks | null>;
  handled: Set<string>;
  ratedRefreshed: Set<string>;
  settledHere: Set<string>;
  terminal: boolean;
}

interface CreateRoomRatingsOptions {
  state: RoomRatingState;
  userRef: MutableRefObject<UserProfile | null>;
  handlersRef: MutableRefObject<{ onRated?: () => void }>;
  sendIntent: (intent: Intent) => boolean;
  setRatingNotes: (update: (previous: Record<string, string>) => Record<string, string>) => void;
  /** Says, while the game is on, that it may not be rated. Null takes it back. */
  setSeatNotice: (gameId: string, notice: SeatNotice | null) => void;
  rememberHandled: (key: string) => void;
  /** Tells the player something now, outside any game's result (a toast). */
  warn?: (text: string) => void;
}

/** submit-match's reasons for keeping a game off the ratings, as a player reads them. */
const UNRATED_NOTES: Record<string, () => string> = {
  pair_daily_limit: () => 'Recorded without a rating: you have played this opponent rated 10 times today.',
  pair_gain_cap: () => t('room.rate.pairCap', { time: nextRatingDay() }),
};

/** The server counts days in UTC; this is when the next one starts, on this player's clock. */
const nextRatingDay = (now = new Date()) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

const REFUSED_NOTES: Record<string, string> = {
  game_too_short: 'Not rated: the game was too short.',
  shape_mismatch: "Not rated: the two players' devices disagree about the game.",
  seat_taken: 'Not rated: someone else holds this seat for the game.',
  seat_mismatch: 'Not rated: the seats do not match this game.',
  no_game_id: 'Not rated.',
};

/** Fewer moves than this are never rated. The same number as MIN_RATED_MOVES in submit-match/rules.ts. */
const MIN_RATED_MOVES = 9;
/** submit-match wants this much time since the first ticket (20 s), with a little to spare for the clocks. */
const TICKET_AGE_NEEDED_MS = 21_500;
/** When the other player's ticket is missing, it is looked for again this often, this long apart. */
const OTHER_SEAT_TRIES = 2;
const OTHER_SEAT_WAIT_MS = 15_000;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const missesATicket = (outcome: RatedSubmitOutcome) =>
  outcome.status === 'refused' && (outcome.code === 'caller_would_gain' || outcome.code === 'seat_tickets_missing');

/** The live session (not the React copy of it) still belongs to the seated account. */
const ticketSessionMatches = async (uid: string): Promise<boolean> => {
  if (!supabase) return true;
  try {
    return (await supabase.auth.getSession()).data.session?.user.id === uid;
  } catch {
    return true;
  }
};

export const createRoomRatings = ({ state, userRef, handlersRef, sendIntent, setRatingNotes, setSeatNotice, rememberHandled, warn }: CreateRoomRatingsOptions) => {
  const warnedLoginChange = new Set<string>();
  const setRatingNote = (gameId: string, text: string) =>
    setRatingNotes((previous) => (previous[gameId] === text ? previous : { ...previous, [gameId]: text }));

  const tickets = createSeatTickets({
    // Written under the browser's login, so that has to be the seated account
    // at this very moment. Not an answer from the server: it may change back.
    ask: async ({ gameId, seat, roomId, doubleDown }) => {
      const uid = seatedUids.get(gameId);
      if (uid && !(await ticketSessionMatches(uid))) {
        warnLoginChanged(gameId);
        return { status: 'failed', why: 'other_login' };
      }
      loginIsBack(gameId);
      return requestSeatTicket(gameId, seat, roomId, doubleDown);
    },
    onNotice: setSeatNotice,
    onSaved: () => void resendPendingRatedResults().then(() => handlersRef.current.onRated?.()),
  });
  /** The registered account this device plays each game as. */
  const seatedUids = new Map<string, string>();
  const otherLogin = new Set<string>();
  const loginIsBack = (gameId: string) => {
    if (otherLogin.delete(gameId)) setSeatNotice(gameId, null);
  };
  const warnLoginChanged = (gameId: string) => {
    otherLogin.add(gameId);
    setSeatNotice(gameId, 'login');
    if (warnedLoginChange.has(gameId)) return;
    warnedLoginChange.add(gameId);
    warn?.(LOGIN_CHANGED_NOTE);
  };

  const report = (gameId: string, status: RatingReportStatus, why?: string, deltas?: { X: number; O: number }) => {
    const payload: IntentPayloads['RATING_REPORT'] = { gameId, status };
    if (why) payload.why = why.slice(0, 200);
    if (deltas) payload.deltas = deltas;
    sendIntent({ type: 'RATING_REPORT', payload });
  };

  const writeLocalHistory = (result: GameResult) => {
    const { X, O } = result.players;
    const winner = result.winner === 'DRAW' ? null : result.players[result.winner];
    saveLocalMatchRecord({
      mode: 'pvp', player1Uid: X.uid, player2Uid: O.uid, player1Name: X.name, player2Name: O.name,
      winnerUid: winner ? winner.uid : 'DRAW', winnerName: winner ? winner.name : 'DRAW',
      boardSize: result.settings.boardSize, timerConfig: `${result.settings.totalTimeMinutes}m / ${result.settings.turnTimeSeconds}s`,
      eloDeltaPlayer1: 0, eloDeltaPlayer2: 0, gameId: result.gameId,
    });
  };

  const submitFor = async (result: GameResult, seat: Seat, roomId: string) => {
    const player = result.players[seat];
    const rating = result.rating;
    if (rating.status === 'unrated') return;
    const isSubmitter = rating.status === 'pending' && rating.submitters.includes(seat);
    const user = userRef.current;
    if (!user || user.isGuest || user.uid !== player.uid || !player.rated || !supabase) {
      // Seated as a registered account, but this browser is logged in as someone
      // else: say so instead of leaving the game quietly unrated.
      if (player.rated && loginDiffersFromSeat(player.uid, user)) setRatingNote(result.gameId, LOGIN_CHANGED_NOTE);
      if (isSubmitter) report(result.gameId, 'skipped', 'no_session');
      return;
    }
    let sessionUid: string | null = null;
    try { sessionUid = (await supabase.auth.getSession()).data.session?.user.id ?? null; } catch { /* treated as signed out */ }
    if (sessionUid !== player.uid) {
      setRatingNote(result.gameId, LOGIN_CHANGED_NOTE);
      if (isSubmitter) report(result.gameId, 'skipped', 'no_session');
      return;
    }
    const game = state.games.get(result.gameId) ?? null;
    const verdict = verifyResult(result, game, player.memberId, seat, state.resultClocks.get(result.gameId) ?? null);
    if (verdict === 'unverifiable') {
      const cutOff = result.reason === 'disconnected' && result.winner !== seat;
      setRatingNote(result.gameId, cutOff ? t('room.rate.cutOff') : 'Not rated: the result could not be confirmed on this device.');
      if (isSubmitter) report(result.gameId, 'skipped', 'unverified');
      return;
    }
    // A last try for a ticket this device does not have yet, and for the
    // consent to a double down accepted moments before the end.
    if (seat !== 'T') {
      const ticket = await tickets.settle({ gameId: result.gameId, seat, roomId, doubleDown: result.doubleDown === true });
      if (ticket === 'refused') {
        setRatingNote(result.gameId, t('room.rate.seatRefused'));
        if (isSubmitter) report(result.gameId, 'skipped', 'seat_tickets_missing');
        return;
      }
    }
    const body = buildRatedBody(result, game, state.resultClocks.get(result.gameId) ?? null);
    if (verdict === 'contradicted') body.dispute = true;
    // Left mid-game: a stone of the other player may have been on its way, and
    // submit-match refuses two reports that differ. The loser's word is enough.
    if (state.settledHere.has(result.gameId)) {
      delete body.moveCount;
      delete body.durationMs;
    }
    let outcome: RatedSubmitOutcome = await submitRatedResult(body);
    for (let attempt = 1; outcome.status === 'network' && attempt < 3; attempt += 1) {
      await wait(2000 * attempt);
      outcome = await submitRatedResult(body);
    }
    // A ticket that arrived late starts the server's clock late, and a real
    // game then looks too short. Its time comes a few seconds later.
    if (outcome.status === 'refused' && outcome.code === 'game_too_short' && seat !== 'T' && result.movesLength >= MIN_RATED_MOVES && (body.durationMs ?? TICKET_AGE_NEEDED_MS) >= 20_000) {
      const left = TICKET_AGE_NEEDED_MS - (tickets.ageMs(result.gameId, seat) ?? TICKET_AGE_NEEDED_MS);
      if (left > 0) {
        setRatingNote(result.gameId, t('room.rate.waitingSeats'));
        await postponeRatedResult(body, Date.now() + left);
        await wait(left);
        outcome = await submitRatedResult(body);
      }
    }
    // The missing ticket may still come: the other device makes its own last
    // tries now, and this one asks again if the missing ticket is its own.
    for (let attempt = 0; missesATicket(outcome) && attempt < OTHER_SEAT_TRIES; attempt += 1) {
      setRatingNote(result.gameId, t('room.rate.waitingSeats'));
      await wait(OTHER_SEAT_WAIT_MS);
      if (seat !== 'T' && tickets.ageMs(result.gameId, seat) === null) await tickets.settle({ gameId: result.gameId, seat, roomId, doubleDown: result.doubleDown === true });
      outcome = await submitRatedResult(body);
    }
    switch (outcome.status) {
      case 'saved': {
        const mine = seat === 'X' ? outcome.deltas.player1 : outcome.deltas.player2;
        setRatingNote(result.gameId, `Rating ${signed(mine)}`);
        if (isSubmitter) report(result.gameId, 'saved', undefined, { X: outcome.deltas.player1, O: outcome.deltas.player2 });
        handlersRef.current.onRated?.(); return;
      }
      case 'duplicate': if (isSubmitter) report(result.gameId, 'saved'); handlersRef.current.onRated?.(); return;
      case 'unrated':
        setRatingNote(result.gameId, UNRATED_NOTES[outcome.code]?.() ?? 'Recorded without a rating.');
        if (isSubmitter) report(result.gameId, 'skipped', outcome.code);
        handlersRef.current.onRated?.(); return;
      case 'pending_claim': setRatingNote(result.gameId, 'Rating pending: recorded in 10 minutes unless disputed.'); if (isSubmitter) report(result.gameId, 'skipped', 'claim_pending'); return;
      case 'disputed': setRatingNote(result.gameId, 'Not rated: the result was disputed.'); if (isSubmitter) report(result.gameId, 'skipped', 'disputed'); return;
      case 'refused':
        if (missesATicket(outcome)) {
          const mineHeld = seat !== 'T' && tickets.ageMs(result.gameId, seat) !== null;
          setRatingNote(result.gameId, t(mineHeld ? 'room.rate.otherSeatMissing' : 'room.rate.mySeatMissing'));
        } else if (outcome.code !== 'already_recorded') setRatingNote(result.gameId, REFUSED_NOTES[outcome.code] ?? 'Not rated.');
        if (isSubmitter) report(result.gameId, 'skipped', outcome.code); return;
      case 'failed': setRatingNote(result.gameId, 'The rating could not be saved.'); if (isSubmitter) report(result.gameId, 'failed', outcome.why); return;
      case 'network': setRatingNote(result.gameId, 'No connection. The rating will be sent when you are back online.'); if (isSubmitter) report(result.gameId, 'unknown', 'network'); return;
    }
  };

  const processResults = () => {
    const room = state.mirror;
    const memberId = state.memberId;
    if (!room || !memberId) return;
    for (const result of room.results) {
      const seat = SEATS.find((candidate) => result.players[candidate].memberId === memberId);
      if (!seat) continue;
      if (room.mode === 'casual') continue;
      if (result.rating.status === 'saved' && !state.ratedRefreshed.has(result.gameId)) {
        state.ratedRefreshed.add(result.gameId);
        handlersRef.current.onRated?.();
      }
      const key = `${result.gameId}:${memberId}`;
      if (state.handled.has(key)) continue;
      state.handled.add(key);
      rememberHandled(key);
      writeLocalHistory(result);
      void submitFor(result, seat, room.roomId);
    }
  };

  let ticketTimer: number | null = null;
  const requestTickets = () => {
    const room = state.mirror;
    const memberId = state.memberId;
    const user = userRef.current;
    const game = room?.game;
    if (!room || room.mode === 'casual' || !game || !memberId) return;
    if (!['opening', 'countdown', 'playing', 'paused'].includes(room.phase)) return;
    const seat = seatOf(room, memberId);
    const member = room.members.find((candidate) => candidate.id === memberId);
    if (!seat || !member?.profile.rated || seat === 'T') return;
    startGameNotes(game.id, memberId, game.moves.length);
    seatedUids.set(game.id, member.profile.uid);
    // A ticket is written under the browser's login. If that is no longer the
    // account seated here, it would be a ticket for the wrong player and the
    // game could never be rated, so none is requested and the player is told.
    if (loginDiffersFromSeat(seatedRatedUid(room, memberId), user)) {
      warnLoginChanged(game.id);
      return;
    }
    if (!user || user.isGuest || !supabase) return;
    if (game.settings.playerMode === 'oneVsOneVsOne') return;
    if (tickets.ageMs(game.id, seat) !== null) loginIsBack(game.id);
    const again = tickets.want({ gameId: game.id, seat, roomId: room.roomId, doubleDown: game.doubleDown?.accepted === true });
    if (again && ticketTimer === null) {
      ticketTimer = window.setTimeout(() => {
        ticketTimer = null;
        if (!state.terminal) requestTickets();
      }, SEAT_RETRY_MS);
    }
  };

  return { processResults, requestTickets };
};
