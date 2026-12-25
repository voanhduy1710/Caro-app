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
 */
import { otherSeat, occupant, seatOf } from './roomEngine';
import type { RoomState } from './roomEngine';
import { isRatedGame } from './roomAccount';

/**
 * The same number as MIN_RATED_MOVES in submit-match/rules.ts: the server
 * rates no shorter game, so an earlier loss could be announced but never count.
 */
export const LEAVE_COUNTS_FROM_MOVES = 9;

/**
 * Would `memberId` lose the game by leaving now? Not while the other player is
 * away or their seat is empty: nobody has to wait for someone who is gone.
 */
export const leavingCountsAsLoss = (room: RoomState | null, memberId: string | null): boolean => {
  if (!room?.game || !isRatedGame(room)) return false;
  const seat = seatOf(room, memberId);
  if (seat !== 'X' && seat !== 'O') return false;
  const live = room.phase === 'playing' || (room.phase === 'countdown' && room.countdown?.resuming === true);
  return live && room.game.moves.length >= LEAVE_COUNTS_FROM_MOVES && occupant(room, otherSeat(seat))?.connected === true;
};
