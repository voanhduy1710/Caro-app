import { checkWin } from '../../shared/utils/gomokuLogic';
import { forcedFourMoves } from '../../shared/utils/forcedFour';
import { cutToCodePoints, isAllowedSettings, MAX_NAME_CODE_POINTS, sanitizeProfile } from './protocol';
import type { IntentPayloads, RatingReportStatus, RoomChatMessage, Seat } from './protocol';
import { BUZZ_INTERVAL_MS, CHAT_BACKLOG_SIZE, GAME_PHASES, CHAT_IMAGE_MAX, CHAT_REACT_INTERVAL_MS, CHAT_QUOTE_MAX, CHAT_QUOTES_SIZE, CHAT_MIN_INTERVAL_MS, CHAT_TEXT_MAX, DOUBLE_DOWN_ANSWER_MOVES, INSTANT_UNDO_MS, MAX_MEMBERS, OFFER_TTL_MS, RATING_DELTA_MAX, REFUND_AFTER_LAST_SEEN_MS, ROOM_IMAGE_INTERVAL_MS, STALE_MOVER_MS, TEASE_PAIR_COOLDOWN_MS, TEASE_SENDER_COOLDOWN_MS } from './roomEngineTypes';
import { withReaction } from '../game/reactionKeys';
import type { EngineEnv, EngineState, Member } from './roomEngineTypes';
import type { ChatQuote } from '../webrtc/types';
import { activeSeats, boardFromMoves, bothSeatedAndConnected, claimWaitMs, coinCallerSeat, discardGuardLeftMs, findMember, holdsPlace, nextSeat, occupant, otherSeat, pieceAt, playerRef, seatOf, turnLimitMs } from './roomEngineHelpers';
import { appendSeatChange, bankClocks, endGame, expiredClock, pause, reject, removeMember, sendEvent, settleRating, startCountdown, startNewGame, toViewerGrace, vacateSeat } from './roomEngineLifecycle';
import type { Ctx } from './roomEngineLifecycle';

const uniqueMemberId = (d: EngineState, env: EngineEnv): string => {
  for (;;) {
    const id = env.randomId(10);
    if (!findMember(d, id)) return id;
  }
};

const nameKey = (name: string): string => name.normalize('NFKC').toLowerCase();

/**
 * Names are self-chosen, so a viewer could call themselves after a seated
 * player and speak in chat as them. A clash gets " (2)", " (3)" and so on,
 * compared case-insensitively so "alice" cannot pass for "Alice".
 */
const dedupeName = (name: string, taken: string[]): string => {
  const used = new Set(taken.map(nameKey));
  if (!used.has(nameKey(name))) return name;
  for (let k = 2; ; k += 1) {
    const suffix = ` (${k})`;
    const base = cutToCodePoints(name, MAX_NAME_CODE_POINTS - suffix.length).trimEnd();
    const candidate = `${base}${suffix}`;
    if (!used.has(nameKey(candidate))) return candidate;
  }
};

const sameAccountInOtherSeat = (d: EngineState, seat: Seat, uid: string): boolean =>
  activeSeats(d.room.settings).some((other) => other !== seat && occupant(d, other)?.profile.uid === uid);

/**
 * Between games a seat held by someone who dropped protects nothing, so it
 * should not lock out the people who are here. Typical case: a friend's login
 * fails, they join as a guest, then come back signed in as a new member while
 * the guest copy keeps the seat for the whole grace period.
 */
const seatHeldByAbsentee = (d: EngineState, seat: Seat): boolean => {
  const { phase } = d.room;
  if (phase !== 'waiting' && phase !== 'ended') return false;
  const held = occupant(d, seat);
  return held !== undefined && !held.isHost && !held.connected;
};

/** Frees an absentee's seat for whoever is about to sit; no "seat open" notice, it is filled at once. */
const evictAbsentee = (d: EngineState, seat: Seat, now: number): void => {
  const { game } = d.room;
  if (game) {
    game.undo = null;
    game.rematch = null;
  }
  const held = d.room.seats[seat];
  if (held !== null) toViewerGrace(d, held, now);
  d.room.seats[seat] = null;
  d.room.autoStartArmed = true;
};

/**
 * Where to bank the clocks when the side to move turns out to have been
 * silent since `seen`: a second after that last sign of life, so the silence
 * is given back, but never before the clocks last started running.
 */
export const refundedBankAt = (d: EngineState, seen: number, now: number): number =>
  Math.max(d.host.runningSince ?? now, Math.min(now, seen + REFUND_AFTER_LAST_SEEN_MS));

/**
 * Gives a member the profile their browser now has. Who they are must not move
 * while they sit in a game: signing out and reloading would take a lost game
 * off the record, and signing in would rate one that began unrated. Nor may one
 * account end up in both seats. Then only the old identity stays; the browser
 * announces itself again once the game is over (see refreshIdentity).
 */
export const takeOverProfile = (d: EngineState, member: Member, profile: Member['profile']): void => {
  const seat = seatOf(d, member.id);
  if (profile.uid !== member.profile.uid && seat && (GAME_PHASES.includes(d.room.phase) || sameAccountInOtherSeat(d, seat, profile.uid))) return;
  // Back while their own profile could not be loaded: what the room knows is better.
  if (profile.uid === member.profile.uid && profile.elo === undefined && member.profile.elo !== undefined) return;
  // The new name still may not pass for anyone else's.
  const others = d.room.members.filter((other) => other.id !== member.id).map((other) => other.profile.name);
  member.profile = { ...profile, name: dedupeName(profile.name, others) };
};

// ---------------------------------------------------------------------------
// Intent handlers
// ---------------------------------------------------------------------------

export const handleHello = (d: EngineState, p: IntentPayloads['HELLO'], from: string | null, ctx: Ctx): void => {
  if (from !== null) {
    reject(ctx, from, 'HELLO', 'already_joined');
    return;
  }
  const profile = sanitizeProfile(p.profile);
  if (!profile) {
    reject(ctx, null, 'HELLO', 'bad_profile');
    ctx.events.push({ kind: 'close', memberId: null });
    return;
  }
  const { host, room } = d;
  const restoreMember = (member: Member, token: string): void => {
    const supersede = host.tabIds[member.id] !== p.tabId;
    // Refresh display-only account data too, so reconnecting after changing a
    // profile does not leave the room showing the old name or avatar.
    takeOverProfile(d, member, profile);
    member.connected = true;
    member.graceMsLeft = null;
    delete host.graceEndsAt[member.id];
    host.lastSeenAt[member.id] = ctx.now;
    host.tabIds[member.id] = p.tabId;
    ctx.events.push({ kind: 'bind', memberId: member.id, supersede });
    ctx.welcome = { memberId: member.id, token, resumed: true, expired: false };
  };
  if (p.resume) {
    const { memberId, token } = p.resume;
    const member = findMember(d, memberId);
    const known = host.tokens[memberId];
    if (member && known !== undefined && known === token) {
      restoreMember(member, known);
      return;
    }
  }
  // Only the resume token reclaims a member. The uid is self-claimed and shown
  // to everyone in the room, so reclaiming by uid handed a dropped player's
  // seat, mid-game, to anyone who copied it. The same account back without
  // its token (another device, cleared storage) joins as a new member: between
  // games it takes its old seat through seatHeldByAbsentee below; mid-game the
  // seat stays with the absent copy, and sameAccountInOtherSeat keeps the new
  // copy out of the opponent's seat.
  if (room.members.length >= MAX_MEMBERS) {
    // A disconnected viewer gives up its place, the one longest gone first.
    const yielding = room.members
      .filter((member) => !holdsPlace(d, member))
      .sort((a, b) => (host.graceEndsAt[a.id] ?? 0) - (host.graceEndsAt[b.id] ?? 0))[0];
    if (yielding) removeMember(d, yielding.id, ctx);
  }
  if (room.members.length >= MAX_MEMBERS) {
    ctx.replies.push({ to: null, message: { type: 'ROOM_FULL', payload: { capacity: MAX_MEMBERS } } });
    ctx.events.push({ kind: 'close', memberId: null });
    return;
  }
  const id = uniqueMemberId(d, ctx.env);
  const token = ctx.env.randomToken();
  const name = dedupeName(profile.name, room.members.map((m) => m.profile.name));
  const member: Member = {
    id,
    profile: { ...profile, name },
    isHost: false,
    connected: true,
    graceMsLeft: null,
    joinedAt: ctx.now,
  };
  room.members.push(member);
  host.tokens[id] = token;
  host.tabIds[id] = p.tabId;
  host.lastSeenAt[id] = ctx.now;
  // A friend opening the invite link to a fresh room plays at once. Later
  // arrivals watch, and one account never fills both seats.
  if (room.phase === 'waiting' && room.mode !== 'chat') {
    const fits = (s: Seat) => !sameAccountInOtherSeat(d, s, profile.uid);
    const seats = activeSeats(room.settings);
    const open = seats.find((s) => room.seats[s] === null && fits(s));
    const taken = open ?? seats.find((s) => seatHeldByAbsentee(d, s) && fits(s));
    if (taken && !open) evictAbsentee(d, taken, ctx.now);
    if (taken) room.seats[taken] = id;
  }
  ctx.events.push({ kind: 'bind', memberId: id, supersede: false });
  // A stale resume token means the member's old seat is gone. A chat room has
  // no seats, so the chatter simply rejoins without an "away too long" notice.
  ctx.welcome = { memberId: id, token, resumed: false, expired: p.resume !== undefined && room.mode !== 'chat' };
};

export const handleTakeSeat = (d: EngineState, m: Member, seat: Seat, ctx: Ctx): void => {
  const { room } = d;
  if (room.mode === 'chat') return reject(ctx, m.id, 'TAKE_SEAT', 'locked');
  if (!activeSeats(room.settings).includes(seat)) return reject(ctx, m.id, 'TAKE_SEAT', 'locked');
  if (seatOf(d, m.id)) return reject(ctx, m.id, 'TAKE_SEAT', 'already_seated');
  // seat_taken comes before the count-in check: the loser of a race for the
  // last seat arrives just after the winner's sit started a count-in, and
  // "someone else took that seat" is what actually happened to them.
  if (room.seats[seat] !== null && !seatHeldByAbsentee(d, seat)) return reject(ctx, m.id, 'TAKE_SEAT', 'seat_taken');
  if (sameAccountInOtherSeat(d, seat, m.profile.uid)) return reject(ctx, m.id, 'TAKE_SEAT', 'same_account');
  if (room.seats[seat] !== null) evictAbsentee(d, seat, ctx.now);
  if (room.phase === 'countdown') return reject(ctx, m.id, 'TAKE_SEAT', 'countdown');
  const { game } = room;
  room.seats[seat] = m.id;
  if (game && room.phase === 'paused') {
    appendSeatChange(game, { seat, from: null, to: playerRef(m), atMove: game.moves.length, reason: 'sat', at: ctx.now });
    game.vacatedAt[seat] = null;
  }
};

/** `prevSeen` is when the mover was last heard from before this MOVE arrived. */
export const handleBoardPingClear = (d: EngineState, m: Member, p: IntentPayloads['BOARD_PING_CLEAR'], ctx: Ctx): void => {
  const game = d.room.game;
  if (!game || p.gameId !== game.id) return reject(ctx, m.id, 'BOARD_PING_CLEAR', 'wrong_game');
  if (game.settings.playerMode !== 'oneVsOneVsOne') return reject(ctx, m.id, 'BOARD_PING_CLEAR', 'locked');
  const seat = seatOf(d, m.id);
  if (!seat) return reject(ctx, m.id, 'BOARD_PING_CLEAR', 'not_seated');
  if (game.pings) delete game.pings[seat];
};

export const handleBoardPing = (d: EngineState, m: Member, p: IntentPayloads['BOARD_PING'], ctx: Ctx): void => {
  const { game, phase } = d.room;
  if (!game || phase !== 'playing') return reject(ctx, m.id, 'BOARD_PING', 'not_playing');
  if (p.gameId !== game.id) return reject(ctx, m.id, 'BOARD_PING', 'wrong_game');
  if (game.settings.playerMode !== 'oneVsOneVsOne') return reject(ctx, m.id, 'BOARD_PING', 'locked');
  const seat = seatOf(d, m.id);
  if (!seat) return reject(ctx, m.id, 'BOARD_PING', 'not_seated');
  const size = game.settings.boardSize;
  if (p.row >= size || p.col >= size) return reject(ctx, m.id, 'BOARD_PING', 'out_of_bounds');
  if (game.moves.some(([row, col]) => row === p.row && col === p.col)) return reject(ctx, m.id, 'BOARD_PING', 'occupied');
  const pings = (game.pings ??= {});
  const previous = pings[seat];
  if (previous?.row === p.row && previous.col === p.col) delete pings[seat];
  else pings[seat] = { row: p.row, col: p.col };
};

export const handleMove = (
  d: EngineState,
  m: Member,
  p: IntentPayloads['MOVE'],
  prevSeen: number | undefined,
  ctx: Ctx,
): void => {
  const { room } = d;
  const game = room.game;
  if (room.phase !== 'playing' || !game) return reject(ctx, m.id, 'MOVE', 'not_playing');
  if (p.gameId !== game.id) return reject(ctx, m.id, 'MOVE', 'wrong_game');
  const seat = seatOf(d, m.id);
  if (!seat) return reject(ctx, m.id, 'MOVE', 'not_seated');
  if (seat !== game.turn) return reject(ctx, m.id, 'MOVE', 'not_your_turn');
  if (p.n !== game.moves.length) return reject(ctx, m.id, 'MOVE', 'stale_move');
  const size = game.settings.boardSize;
  if (p.row >= size || p.col >= size) return reject(ctx, m.id, 'MOVE', 'out_of_bounds');
  const board = boardFromMoves(game.moves, size, game.openingSeat, game.settings);
  if (board[p.row][p.col] !== null) return reject(ctx, m.id, 'MOVE', 'occupied');
  if (game.settings.playerMode === 'oneVsOneVsOne') {
    const forced = forcedFourMoves(board, seat);
    if (forced && !forced.some(([row, col]) => row === p.row && col === p.col)) return reject(ctx, m.id, 'MOVE', 'must_block');
  }
  // A move that arrives after the mover's clock ran out is too late: the
  // watchdog only looks four times a second, and the gap must not save anyone.
  const expired = expiredClock(d, ctx.now);
  if (expired) {
    // The watchdog would not have timed out a mover who had been silent for
    // longer than STALE_MOVER_MS; it pauses with a refund instead. A late MOVE
    // is judged the same way, or the outcome would hang on where the 250 ms
    // tick (longer in a throttled background tab) happened to fall. The link
    // has just proved itself alive, so unlike the watchdog this keeps the
    // connection, and the resuming count-in starts straight away.
    if (!m.isHost && prevSeen !== undefined && ctx.now - prevSeen > STALE_MOVER_MS) {
      pause(d, ctx, refundedBankAt(d, prevSeen, ctx.now));
      return reject(ctx, m.id, 'MOVE', 'not_playing');
    }
    endGame(d, nextSeat(seat, game.settings), expired, null, ctx);
    return reject(ctx, m.id, 'MOVE', 'time_out');
  }
  bankClocks(d, ctx.now);
  game.moves.push([p.row, p.col]);
  for (const seat of activeSeats(game.settings)) {
    const ping = game.pings?.[seat];
    if (ping?.row === p.row && ping.col === p.col) delete game.pings![seat];
  }
  (game.moveCorners ??= []).push(game.settings.placementMode === 'lmao' ? p.corner ?? 'center' : 'center');
  game.moveBy.push(m.id);
  game.lastMove = { by: m.id, at: ctx.now };
  const doubleDown = game.doubleDown;
  if (doubleDown?.pending && seat === otherSeat(doubleDown.pending)) {
    doubleDown.answerMovesLeft = Math.max(0, (doubleDown.answerMovesLeft ?? DOUBLE_DOWN_ANSWER_MOVES) - 1);
    if (doubleDown.answerMovesLeft === 0) {
      doubleDown.pending = null;
      doubleDown.expired = true;
    }
  }
  board[p.row][p.col] = seat;
  const win = checkWin(board, p.row, p.col, size, game.settings.playerMode === 'oneVsOneVsOne' ? 4 : 5);
  if (win) return endGame(d, win.winner, '5_in_a_row', win.line, ctx);
  if (game.moves.length === size * size) return endGame(d, 'DRAW', 'board_full', null, ctx);
  game.turn = nextSeat(seat, game.settings);
  game.clocks.turn = turnLimitMs(game.settings);
  ctx.moveApplied = { n: p.n, row: p.row, col: p.col, corner: game.moveCorners[game.moveCorners.length - 1] };
};

/** Takes back moves from the end through `seat`'s most recent one, and gives `seat` the move. */
const takeBack = (d: EngineState, seat: Seat, ctx: Ctx): void => {
  const game = d.room.game;
  if (!game) return;
  bankClocks(d, ctx.now);
  while (game.moves.length > 0) {
    const piece = pieceAt(game.moves.length - 1, game.openingSeat, game.settings);
    game.moves.pop();
    game.moveCorners?.pop();
    game.moveBy.pop();
    if (piece === seat) break;
  }
  game.turn = seat;
  game.clocks.turn = turnLimitMs(game.settings);
  game.lastMove = null;
  game.undo = null;
};

export const handleUndoRequest = (d: EngineState, m: Member, p: IntentPayloads['UNDO_REQUEST'], ctx: Ctx): void => {
  const { room } = d;
  const game = room.game;
  if (room.phase !== 'playing' || !game) return reject(ctx, m.id, 'UNDO_REQUEST', 'not_playing');
  if (p.gameId !== game.id) return reject(ctx, m.id, 'UNDO_REQUEST', 'wrong_game');
  if (!game.settings.allowUndo) return reject(ctx, m.id, 'UNDO_REQUEST', 'undo_off');
  const seat = seatOf(d, m.id);
  if (!seat) return reject(ctx, m.id, 'UNDO_REQUEST', 'not_seated');
  if (!game.moves.some((_, i) => pieceAt(i, game.openingSeat, game.settings) === seat)) return reject(ctx, m.id, 'UNDO_REQUEST', 'no_move_to_undo');
  if (game.undo) return reject(ctx, m.id, 'UNDO_REQUEST', 'undo_pending');
  const last = game.moves.length - 1;
  // Instant only for the member who actually made that move: someone who has
  // just sat down must not quietly erase the previous occupant's stone.
  const instant =
    pieceAt(last, game.openingSeat, game.settings) === seat &&
    game.moveBy[last] === m.id &&
    game.lastMove !== null &&
    ctx.now - game.lastMove.at <= INSTANT_UNDO_MS;
  if (instant) return takeBack(d, seat, ctx);
  game.undo = { from: seat, expiresAt: ctx.now + OFFER_TTL_MS };
};

export const handleUndoAnswer = (d: EngineState, m: Member, p: IntentPayloads['UNDO_ANSWER'], ctx: Ctx): void => {
  const { room } = d;
  const game = room.game;
  if (room.phase !== 'playing' || !game) return reject(ctx, m.id, 'UNDO_ANSWER', 'not_playing');
  if (p.gameId !== game.id) return reject(ctx, m.id, 'UNDO_ANSWER', 'wrong_game');
  if (!game.undo) return reject(ctx, m.id, 'UNDO_ANSWER', 'no_undo');
  const seat = seatOf(d, m.id);
  if (!seat || seat === game.undo.from || !activeSeats(game.settings).includes(seat)) return reject(ctx, m.id, 'UNDO_ANSWER', 'not_addressed');
  const from = game.undo.from;
  if (p.accept) return takeBack(d, from, ctx);
  game.undo = null;
  sendEvent(ctx, occupant(d, from), 'undo_declined');
};

export const handleDoubleDownOffer = (d: EngineState, m: Member, p: IntentPayloads['DOUBLE_DOWN_OFFER'], ctx: Ctx): void => {
  const { room } = d;
  const game = room.game;
  if (room.phase !== 'playing' || !game) return reject(ctx, m.id, 'DOUBLE_DOWN_OFFER', 'not_playing');
  if (p.gameId !== game.id) return reject(ctx, m.id, 'DOUBLE_DOWN_OFFER', 'wrong_game');
  if (room.mode === 'casual') return reject(ctx, m.id, 'DOUBLE_DOWN_OFFER', 'not_addressed');
  if (game.settings.playerMode === 'oneVsOneVsOne') return reject(ctx, m.id, 'DOUBLE_DOWN_OFFER', 'not_addressed');
  const seat = seatOf(d, m.id);
  if (!seat) return reject(ctx, m.id, 'DOUBLE_DOWN_OFFER', 'not_seated');
  const doubleDown = game.doubleDown ?? { offered: [], pending: null, accepted: false };
  if (doubleDown.accepted) return reject(ctx, m.id, 'DOUBLE_DOWN_OFFER', 'already_doubled');
  if (doubleDown.pending) return reject(ctx, m.id, 'DOUBLE_DOWN_OFFER', 'offer_pending');
  if (doubleDown.offered.includes(seat)) return reject(ctx, m.id, 'DOUBLE_DOWN_OFFER', 'already_offered');
  game.doubleDown = { offered: [...doubleDown.offered, seat], pending: seat, accepted: false, answerMovesLeft: DOUBLE_DOWN_ANSWER_MOVES, expired: false };
};

export const handleDoubleDownAnswer = (d: EngineState, m: Member, p: IntentPayloads['DOUBLE_DOWN_ANSWER'], ctx: Ctx): void => {
  const { room } = d;
  const game = room.game;
  if (room.phase !== 'playing' || !game) return reject(ctx, m.id, 'DOUBLE_DOWN_ANSWER', 'not_playing');
  if (p.gameId !== game.id) return reject(ctx, m.id, 'DOUBLE_DOWN_ANSWER', 'wrong_game');
  const from = game.doubleDown?.pending;
  if (!game.doubleDown || !from) return reject(ctx, m.id, 'DOUBLE_DOWN_ANSWER', 'no_offer');
  if (seatOf(d, m.id) !== otherSeat(from)) return reject(ctx, m.id, 'DOUBLE_DOWN_ANSWER', 'not_addressed');
  // Everyone sees the answer as a chat line built from the state change, so no event is needed.
  game.doubleDown = { ...game.doubleDown, pending: null, accepted: p.accept, expired: false };
};

export const handleRematchOffer = (d: EngineState, m: Member, p: IntentPayloads['REMATCH_OFFER'], ctx: Ctx): void => {
  const { room } = d;
  const game = room.game;
  if (room.phase !== 'ended' || !game) return reject(ctx, m.id, 'REMATCH_OFFER', 'not_ended');
  if (p.gameId !== game.id) return reject(ctx, m.id, 'REMATCH_OFFER', 'wrong_game');
  const seat = seatOf(d, m.id);
  if (!seat) return reject(ctx, m.id, 'REMATCH_OFFER', 'not_seated');
  if (!bothSeatedAndConnected(d)) return reject(ctx, m.id, 'REMATCH_OFFER', 'seat_empty');
  if (game.rematch) return reject(ctx, m.id, 'REMATCH_OFFER', 'offer_pending');
  game.rematch = { from: seat };
};

export const handleRematchAnswer = (d: EngineState, m: Member, p: IntentPayloads['REMATCH_ANSWER'], ctx: Ctx): void => {
  const { room } = d;
  const game = room.game;
  if (room.phase !== 'ended' || !game) return reject(ctx, m.id, 'REMATCH_ANSWER', 'not_ended');
  if (p.gameId !== game.id) return reject(ctx, m.id, 'REMATCH_ANSWER', 'wrong_game');
  if (!game.rematch) return reject(ctx, m.id, 'REMATCH_ANSWER', 'no_offer');
  if (game.settings.playerMode === 'oneVsOneVsOne') {
    const seat = seatOf(d, m.id);
    if (!seat || seat === game.rematch.from || !activeSeats(game.settings).includes(seat)) return reject(ctx, m.id, 'REMATCH_ANSWER', 'not_addressed');
    if (!p.accept) {
      const offerer = occupant(d, game.rematch.from);
      game.rematch = null;
      sendEvent(ctx, offerer, 'rematch_declined');
      return;
    }
    if (!bothSeatedAndConnected(d)) return reject(ctx, m.id, 'REMATCH_ANSWER', 'seat_empty');
    startNewGame(d, ctx);
    return;
  }
  if (seatOf(d, m.id) !== otherSeat(game.rematch.from)) return reject(ctx, m.id, 'REMATCH_ANSWER', 'not_addressed');
  const offerer = occupant(d, game.rematch.from);
  if (!p.accept) {
    game.rematch = null;
    sendEvent(ctx, offerer, 'rematch_declined');
    return;
  }
  if (!bothSeatedAndConnected(d)) return reject(ctx, m.id, 'REMATCH_ANSWER', 'seat_empty');
  startNewGame(d, ctx);
};

export const handleResign = (d: EngineState, m: Member, p: IntentPayloads['RESIGN'], ctx: Ctx): void => {
  const { room } = d;
  const game = room.game;
  // The count-in of a game that resumes is part of that game; a new game's is not.
  const live = room.phase === 'playing' || (room.phase === 'countdown' && room.countdown?.resuming === true);
  if (!live || !game) return reject(ctx, m.id, 'RESIGN', 'not_playing');
  if (p.gameId !== game.id) return reject(ctx, m.id, 'RESIGN', 'wrong_game');
  const seat = seatOf(d, m.id);
  if (!seat) return reject(ctx, m.id, 'RESIGN', 'not_seated');
  endGame(d, game.settings.playerMode === 'oneVsOneVsOne' ? 'DRAW' : otherSeat(seat), 'resigned', null, ctx);
};

/** Lets the connected 1v1 player end a paused game after a fair reconnect window. */
export const handleClaimDisconnectWin = (d: EngineState, m: Member, p: IntentPayloads['CLAIM_DISCONNECT_WIN'], ctx: Ctx): void => {
  const { room, host } = d;
  const game = room.game;
  if (room.phase !== 'paused' || !game || game.id !== p.gameId || game.settings.playerMode !== 'oneVsOne') {
    return reject(ctx, m.id, 'CLAIM_DISCONNECT_WIN', 'not_paused');
  }
  const claimantSeat = seatOf(d, m.id);
  if (claimantSeat !== 'X' && claimantSeat !== 'O') return reject(ctx, m.id, 'CLAIM_DISCONNECT_WIN', 'not_seated');
  const opponent = occupant(d, otherSeat(claimantSeat));
  if (!opponent || opponent.connected) return reject(ctx, m.id, 'CLAIM_DISCONNECT_WIN', 'not_paused');
  const remaining = claimWaitMs((host.graceEndsAt[opponent.id] ?? ctx.now) - ctx.now);
  if (remaining > 0) return reject(ctx, m.id, 'CLAIM_DISCONNECT_WIN', 'reconnect_grace', remaining);
  endGame(d, claimantSeat, 'disconnected', null, ctx);
};

export const handleDiscard = (d: EngineState, m: Member, p: IntentPayloads['DISCARD_GAME'], ctx: Ctx): void => {
  const { room } = d;
  const game = room.game;
  if (room.phase !== 'paused' || !game) return reject(ctx, m.id, 'DISCARD_GAME', 'not_paused');
  if (p.gameId !== game.id) return reject(ctx, m.id, 'DISCARD_GAME', 'wrong_game');
  const empty = activeSeats(room.settings).find((s) => room.seats[s] === null);
  if (!empty) return reject(ctx, m.id, 'DISCARD_GAME', 'no_empty_seat');
  if (!m.isHost) {
    // The remaining player may end the game too, but only after the seat has
    // stood empty for a while, so a viewer gets a moment to take it first.
    const seat = seatOf(d, m.id);
    if (!seat || activeSeats(room.settings).some((other) => other !== seat && room.seats[other] !== null)) {
      return reject(ctx, m.id, 'DISCARD_GAME', 'not_host');
    }
    const left = discardGuardLeftMs(game.vacatedAt[empty] ?? ctx.now, ctx.now);
    if (left > 0) return reject(ctx, m.id, 'DISCARD_GAME', 'too_soon', left);
  }
  room.game = null;
  room.phase = 'waiting';
  room.autoStartArmed = true;
  d.host.runningSince = null;
};

export const handleClearSeat = (d: EngineState, m: Member, seat: Seat, ctx: Ctx): void => {
  const { room } = d;
  if (!m.isHost) return reject(ctx, m.id, 'CLEAR_SEAT', 'not_host');
  if (room.phase === 'countdown') return reject(ctx, m.id, 'CLEAR_SEAT', 'countdown');
  const id = room.seats[seat];
  if (id === null) return reject(ctx, m.id, 'CLEAR_SEAT', 'seat_empty');
  if (id === m.id) return reject(ctx, m.id, 'CLEAR_SEAT', 'own_seat');
  vacateSeat(d, seat, 'removed', ctx);
};

/**
 * The host's fix for a room that has gone wrong in real time: anyone but the
 * host can be sent out, seated or not, connected or stuck reconnecting. A
 * seated player's game pauses as if they had left, so a kick never makes them
 * lose. In a ranked game past its first moves the host resigns first (leavingRule.ts). The kicked member may come back through the invite link as a new
 * member.
 */
export const handleKickMember = (d: EngineState, m: Member, targetId: string, ctx: Ctx): void => {
  if (!m.isHost) return reject(ctx, m.id, 'KICK_MEMBER', 'not_host');
  const target = findMember(d, targetId);
  if (!target) return reject(ctx, m.id, 'KICK_MEMBER', 'no_target');
  if (target.id === m.id || target.isHost) return reject(ctx, m.id, 'KICK_MEMBER', 'self');
  const seat = seatOf(d, target.id);
  if (seat) vacateSeat(d, seat, 'removed', ctx);
  if (target.connected) {
    ctx.replies.push({ to: target.id, message: { type: 'ROOM_CLOSED', payload: { reason: 'kicked', hostName: m.profile.name } } });
  }
  removeMember(d, target.id, ctx);
};

export const handleUpdateSettings = (d: EngineState, m: Member, p: IntentPayloads['UPDATE_SETTINGS'], ctx: Ctx): void => {
  const { room } = d;
  if (!m.isHost) return reject(ctx, m.id, 'UPDATE_SETTINGS', 'not_host');
  if (room.phase !== 'waiting' && room.phase !== 'ended') return reject(ctx, m.id, 'UPDATE_SETTINGS', 'locked');
  if (!isAllowedSettings(p.settings)) return reject(ctx, m.id, 'UPDATE_SETTINGS', 'bad_settings');
  const { boardSize, totalTimeMinutes, turnTimeSeconds, allowUndo } = p.settings;
  room.settings = {
    boardSize,
    totalTimeMinutes,
    turnTimeSeconds,
    allowUndo,
    placementMode: p.settings.placementMode ?? 'normal',
    playerMode: p.settings.playerMode ?? 'oneVsOne',
    firstMoveMethod: p.settings.firstMoveMethod ?? 'default',
  };
  // A rematch offer was made under the old rules; accepting it must not start
  // a game under rules the other player never saw.
  const game = room.game;
  if (game?.rematch) {
    const offerer = occupant(d, game.rematch.from);
    game.rematch = null;
    sendEvent(ctx, offerer, 'rematch_declined', { why: 'rules_changed' });
  }
  if (room.seats.T !== null && !activeSeats(room.settings).includes('T')) vacateSeat(d, 'T', 'removed', ctx);
};

export const handleFirstMoveChoice = (d: EngineState, m: Member, p: IntentPayloads['FIRST_MOVE_CHOICE'], ctx: Ctx): void => {
  const { room } = d;
  const game = room.game;
  if (room.phase !== 'opening' || !game || game.id !== p.gameId) return reject(ctx, m.id, 'FIRST_MOVE_CHOICE', 'not_playing');
  const seat = seatOf(d, m.id);
  if (seat !== 'X' && seat !== 'O' || game.firstMove.method !== 'rockPaperScissors' || !game.firstMove.choices) {
    return reject(ctx, m.id, 'FIRST_MOVE_CHOICE', 'not_seated');
  }
  if (game.firstMove.choices[seat] !== null) return;
  game.firstMove.choices[seat] = p.choice;
  const { X, O } = game.firstMove.choices;
  if (!X || !O) return;
  if (X === O) {
    game.firstMove.choices = { X: null, O: null };
    return;
  }
  const xWins = (X === 'rock' && O === 'scissors') || (X === 'paper' && O === 'rock') || (X === 'scissors' && O === 'paper');
  const winner: Seat = xWins ? 'X' : 'O';
  game.firstMove.winner = winner;
  game.openingSeat = winner;
  game.turn = winner;
  startCountdown(d, false, ctx.now);
};

export const handleCoinCall = (d: EngineState, m: Member, p: IntentPayloads['COIN_CALL'], ctx: Ctx): void => {
  const { room } = d;
  const game = room.game;
  if (room.phase !== 'opening' || !game || game.id !== p.gameId || game.firstMove.method !== 'coinFlip') {
    return reject(ctx, m.id, 'COIN_CALL', 'not_playing');
  }
  if (game.firstMove.call !== null) return reject(ctx, m.id, 'COIN_CALL', 'not_playing');
  const callerSeat = seatOf(d, m.id);
  if (callerSeat !== 'X' && callerSeat !== 'O') return reject(ctx, m.id, 'COIN_CALL', 'not_seated');
  if (callerSeat !== coinCallerSeat(d, game)) return reject(ctx, m.id, 'COIN_CALL', 'not_host');
  const face: 'X' | 'O' = ctx.env.randomId(1).charCodeAt(0) % 2 === 0 ? 'X' : 'O';
  const winner: Seat = p.call === face ? callerSeat : otherSeat(callerSeat);
  game.firstMove.call = p.call;
  game.firstMove.face = face;
  game.firstMove.callerMemberId = m.id;
  game.firstMove.winner = winner;
  game.openingSeat = winner;
  game.turn = winner;
  startCountdown(d, false, ctx.now);
};

export const handleChat = (d: EngineState, m: Member, p: IntentPayloads['CHAT'], ctx: Ctx): void => {
  const { host } = d;
  const text = p.text.trim();
  const image = p.image;
  if (!text && !image) return reject(ctx, m.id, 'CHAT', 'empty', undefined, p.id);
  if (Array.from(text).length > CHAT_TEXT_MAX) return reject(ctx, m.id, 'CHAT', 'too_long', undefined, p.id);
  if (image !== undefined && (!image.startsWith('data:image/') || image.length > CHAT_IMAGE_MAX)) {
    return reject(ctx, m.id, 'CHAT', 'bad_image', undefined, p.id);
  }
  // Ids are client-chosen: a reused one would swap another message's quote
  // and give later joiners two messages under one key.
  if (host.recentQuotes.some((q) => q.id === p.id) || host.chatBacklog.some((c) => c.id === p.id)) {
    return reject(ctx, m.id, 'CHAT', 'duplicate_id', undefined, p.id);
  }
  const lastChat = host.lastChatAt[m.id];
  if (lastChat !== undefined && ctx.now - lastChat < CHAT_MIN_INTERVAL_MS) {
    return reject(ctx, m.id, 'CHAT', 'rate_limited', CHAT_MIN_INTERVAL_MS - (ctx.now - lastChat), p.id);
  }
  if (image !== undefined && host.lastImageAt !== null && ctx.now - host.lastImageAt < ROOM_IMAGE_INTERVAL_MS) {
    return reject(ctx, m.id, 'CHAT', 'rate_limited', ROOM_IMAGE_INTERVAL_MS - (ctx.now - host.lastImageAt), p.id);
  }
  host.lastChatAt[m.id] = ctx.now;
  if (image !== undefined) host.lastImageAt = ctx.now;
  // A reply to a message the host no longer remembers is sent as a plain line.
  const replyTo = p.replyTo === undefined ? undefined : host.recentQuotes.find((q) => q.id === p.replyTo);
  const message: RoomChatMessage = {
    id: p.id,
    senderId: m.id,
    sender: m.profile.name,
    senderAvatar: m.profile.avatar,
    text,
    ...(image !== undefined ? { image } : {}),
    ...(replyTo ? { replyTo } : {}),
    timestamp: ctx.now,
  };
  const quote: ChatQuote = { id: p.id, senderId: m.id, sender: m.profile.name, text: cutToCodePoints(text, CHAT_QUOTE_MAX), hasImage: image !== undefined };
  host.recentQuotes = [...host.recentQuotes, quote].slice(-CHAT_QUOTES_SIZE);
  if (image === undefined) {
    host.chatBacklog = [...host.chatBacklog, message].slice(-CHAT_BACKLOG_SIZE);
  }
  // Images go out live, mid-game included: shrinkImage and CHAT_IMAGE_MAX keep
  // one small enough that a move queued behind it on the channel barely waits.
  ctx.events.push({ kind: 'broadcast', message: { type: 'CHAT', payload: { message } }, except: [m.id] });
};

/**
 * Read receipts are a nicety, so a receipt that does not apply is dropped
 * quietly rather than answered with REJECTED. Only seated players send them,
 * only for a message the host still remembers, and only forward: an older id
 * cannot unsee a newer one, which also bounds how often a member can broadcast.
 */
export const handleChatSeen = (d: EngineState, m: Member, p: IntentPayloads['CHAT_SEEN'], ctx: Ctx): void => {
  const { host } = d;
  // Seated players only in a game; everyone in a chat room, which has no seats.
  if (!seatOf(d, m.id) && d.room.mode !== 'chat') return;
  const at =host.recentQuotes.findIndex((q) => q.id === p.messageId);
  if (at < 0) return;
  const previous = host.chatSeen[m.id];
  if (previous !== undefined && host.recentQuotes.findIndex((q) => q.id === previous) >= at) return;
  host.chatSeen[m.id] = p.messageId;
  ctx.events.push({ kind: 'broadcast', message: { type: 'CHAT_SEEN', payload: { memberId: m.id, messageId: p.messageId } }, except: [m.id] });
};

/**
 * A quick reaction to a chat line the host still remembers. Like read
 * receipts it is a nicety, so one that does not apply is dropped quietly.
 * The backlog copy keeps it, so a late joiner sees the reactions too.
 */
export const handleChatReact = (d: EngineState, m: Member, p: IntentPayloads['CHAT_REACT'], ctx: Ctx): void => {
  const { host } = d;
  if (!host.recentQuotes.some((q) => q.id === p.messageId)) return;
  host.lastReactAt ??= {};
  const last = host.lastReactAt[m.id];
  if (last !== undefined && ctx.now - last < CHAT_REACT_INTERVAL_MS) return;
  host.lastReactAt[m.id] = ctx.now;
  const on = p.on !== false;
  host.chatBacklog = host.chatBacklog.map((line) =>
    line.id === p.messageId ? { ...line, reactions: withReaction(line.reactions, m.id, m.profile.name, p.reaction, on) } : line,
  );
  ctx.events.push({
    kind: 'broadcast',
    message: { type: 'CHAT_REACT', payload: { messageId: p.messageId, memberId: m.id, name: m.profile.name, reaction: p.reaction, on } },
    except: [m.id],
  });
};

export const handleBuzz = (d: EngineState, m: Member, ctx: Ctx): void => {
  const seat = seatOf(d, m.id);
  // A chat room has no seats, so there everyone in it may buzz.
  if (!seat && d.room.mode !== 'chat') return reject(ctx, m.id, 'BUZZ', 'not_seated');
  const last = d.host.lastBuzzAt[m.id];
  if (last !== undefined && ctx.now - last < BUZZ_INTERVAL_MS) {
    return reject(ctx, m.id, 'BUZZ', 'rate_limited', BUZZ_INTERVAL_MS - (ctx.now - last));
  }
  d.host.lastBuzzAt[m.id] = ctx.now;
  ctx.events.push({
    kind: 'broadcast',
    message: { type: 'BUZZ', payload: { fromSeat: seat, fromMemberId: m.id, fromName: m.profile.name } },
    except: [],
  });
};

export const handleTease = (d: EngineState, m: Member, p: IntentPayloads['TEASE'], ctx: Ctx): void => {
  const { host } = d;
  const target = findMember(d, p.targetMemberId);
  if (!target) return reject(ctx, m.id, 'TEASE', 'no_target');
  if (target.id === m.id) return reject(ctx, m.id, 'TEASE', 'self');
  if (!target.connected) return reject(ctx, m.id, 'TEASE', 'target_away');
  const pairKey = `${m.id}>${target.id}`;
  const lastPair = host.teaseByPair[pairKey];
  const lastSender = host.teaseBySender[m.id];
  const pairWait = lastPair === undefined ? 0 : TEASE_PAIR_COOLDOWN_MS - (ctx.now - lastPair);
  const senderWait = lastSender === undefined ? 0 : TEASE_SENDER_COOLDOWN_MS - (ctx.now - lastSender);
  const wait = Math.max(pairWait, senderWait);
  if (wait > 0) return reject(ctx, m.id, 'TEASE', 'cooldown', wait);
  host.teaseByPair[pairKey] = ctx.now;
  host.teaseBySender[m.id] = ctx.now;
  ctx.events.push({
    kind: 'broadcast',
    message: {
      type: 'TEASE',
      payload: { fromMemberId: m.id, fromName: m.profile.name, toMemberId: target.id, toName: target.profile.name, at: ctx.now },
    },
    except: [],
  });
};

export const handleRatingReport = (d: EngineState, m: Member, p: IntentPayloads['RATING_REPORT'], ctx: Ctx): void => {
  const result = d.room.results.find((r) => r.gameId === p.gameId);
  if (!result) return reject(ctx, m.id, 'RATING_REPORT', 'no_result');
  const rating = result.rating;
  if (rating.status !== 'pending') return reject(ctx, m.id, 'RATING_REPORT', 'not_pending');
  const seat = rating.submitters.find((s) => result.players[s].memberId === m.id && !rating.reports[s]);
  if (!seat) return reject(ctx, m.id, 'RATING_REPORT', 'not_submitter');
  const { deltas } = p;
  if (
    deltas !== undefined &&
    ![deltas.X, deltas.O].every((v) => Number.isInteger(v) && Math.abs(v) <= RATING_DELTA_MAX)
  ) {
    return reject(ctx, m.id, 'RATING_REPORT', 'bad_deltas');
  }
  if (p.status === 'saved') {
    result.rating = { status: 'saved', by: seat, deltas: deltas ? { X: deltas.X, O: deltas.O } : null };
    return;
  }
  const status: Exclude<RatingReportStatus, 'saved'> = p.status;
  rating.reports[seat] = { status, why: p.why ?? null };
  settleRating(result);
};

export const handleLeaveRoom = (d: EngineState, m: Member, ctx: Ctx): void => {
  if (m.isHost) return reject(ctx, m.id, 'LEAVE_ROOM', 'host_cannot_leave');
  const seat = seatOf(d, m.id);
  // Leaving pauses the game and opens the seat. It produces no result here:
  // where leaving loses a ranked game, the leaver's own device resigns first
  // (leavingRule.ts), so the host cannot make anybody lose by saying they left.
  if (seat) vacateSeat(d, seat, 'left', ctx);
  removeMember(d, m.id, ctx);
  ctx.events.push({ kind: 'close', memberId: m.id });
};

// ---------------------------------------------------------------------------
// Public transitions
// ---------------------------------------------------------------------------

/**
 * Applies one intent. `fromMemberId` is the member the host bound the
 * connection to, never anything claimed in the payload; it is null only for
 * a HELLO on a connection not yet bound.
 */
