/**
 * Leaving a ranked game counts as a loss once the game is under way.
 *
 * The first stones are free: a wrong invitation or a changed mind costs
 * nothing. From LEAVE_COUNTS_FROM_MOVES on, the player who walks away loses,
 * in every way there is to walk away: leaving or closing the room, giving up
 * the seat, or (as the host) sending the other player out.
 *
 * It is carried out as a resignation, which every version of the room
 * understands, so it also holds against a player on an older version.
 *
 * While the other player is away nobody loses by leaving, but nobody may take
 * the game off the board either: a player who only dropped for a moment (or was
 * dropped by the host reloading the page) comes back to the seat and can claim
 * the win from whoever left. So the seat stays theirs, and the way out for the
 * player who waited is to claim the win.
 */
import { CLAIM_DISCONNECT_WIN_MS, GRACE_MS, otherSeat, occupant, seatOf } from './roomEngine';
import type { Member, RoomState } from './roomEngine';
import type { StringKey } from '../i18n/strings';
import { isRatedGame } from './roomAccount';

/**
 * The same number as MIN_RATED_MOVES in submit-match/rules.ts: the server
 * rates no shorter game, so an earlier loss could be announced but never count.
 */
export const LEAVE_COUNTS_FROM_MOVES = 9;

export type Leaving =
  /** Costs nothing: no ranked game past its first stones. */
  | 'free'
  /** The game is on: a loss. */
  | 'loses'
  /** The other player is away, and may come back and claim the win. */
  | 'away'
  /** The other player has been away long enough: leaving claims the win first. */
  | 'claims'
  /** The host, who is not playing, cannot be reached, and with them nor can the other player. */
  | 'hostAway';

/** The other player of a ranked game far enough along for leaving to matter to `memberId`, connected or not. */
const opponentAtStake = (room: RoomState | null, memberId: string | null): Member | null => {
  if (!room?.game || !isRatedGame(room) || room.game.moves.length < LEAVE_COUNTS_FROM_MOVES) return null;
  const seat = seatOf(room, memberId);
  if (seat !== 'X' && seat !== 'O') return null;
  const open = room.phase === 'playing' || room.phase === 'paused' || (room.phase === 'countdown' && room.countdown?.resuming === true);
  return open ? (occupant(room, otherSeat(seat)) ?? null) : null;
};

interface Absence {
  /** How long this member has been without the host, not counting their own time offline; null while connected. */
  hostLostMs: number | null;
  /** What is left of the room state's `graceMsLeft` by now, for a member who is away. */
  graceMsLeft: (member: Member) => number | null;
}

/** What leaving does to `memberId` right now. */
export const leavingNow = (room: RoomState | null, memberId: string | null, { hostLostMs, graceMsLeft }: Absence): Leaving => {
  const opponent = opponentAtStake(room, memberId);
  if (!room || !opponent) return 'free';
  if (hostLostMs !== null) {
    if (!opponent.isHost) return 'hostAway';
    return hostLostMs >= CLAIM_DISCONNECT_WIN_MS ? 'claims' : 'away';
  }
  if (opponent.connected) return room.phase === 'paused' ? 'free' : 'loses';
  const left = graceMsLeft(opponent);
  return left !== null && GRACE_MS - left >= CLAIM_DISCONNECT_WIN_MS ? 'claims' : 'away';
};

/** What a dialog says about it. Free needs no words of its own: the rule itself is shown then. */
export const LEAVING_TEXT: Record<Leaving, StringKey | null> = {
  free: null,
  loses: 'room.leave.losesNow',
  away: 'room.leave.away',
  claims: 'room.leave.claims',
  hostAway: 'room.leave.hostAway',
};
