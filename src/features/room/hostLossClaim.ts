import { CLAIM_DISCONNECT_WIN_MS, createRoom, cryptoEnv, seatOf } from './roomEngine';
import type { GameResult, RoomState } from './roomEngine';
import type { Seat } from './protocol';
import { endGame, newCtx } from './roomEngineLifecycle';

/**
 * Ends this device's own copy of the game, for a member who will not hear from
 * the host any more: the host is gone, or the member is leaving this moment.
 * The engine made here is never published or used for networking. It lets the
 * local ending share the host's result, score and rating rules without copying them.
 */
export const endLocally = (room: RoomState, winner: Seat, reason: GameResult['reason'], now: number): RoomState => {
  const host = room.members.find((member) => member.isHost) ?? room.members[0];
  const local = createRoom({
    roomId: room.roomId,
    isPublic: room.isPublic,
    mode: room.mode,
    settings: room.settings,
    hostProfile: { uid: host.profile.uid, name: host.profile.name, avatar: host.profile.avatar, isGuest: host.profile.guest },
  }, now);
  local.room = structuredClone(room);
  local.host.hostMemberId = host.id;
  local.host.runningSince = null; // stop at the last clocks received from the host
  endGame(local, winner, reason, null, newCtx(now, cryptoEnv));
  local.room.rev += 1;
  return local.room;
};

/** The phases in which a win can be claimed from a lost host, and in which the claimant's own connection has to be watched. */
export const claimOpen = (room: RoomState): boolean =>
  room.phase === 'playing' || room.phase === 'paused' || (room.phase === 'countdown' && room.countdown?.resuming === true);

/** Ends the guest's local copy once the absent host has missed the same claim window as a guest. */
export const claimLostHost = (room: RoomState, claimantId: string, lostAt: number, now: number): RoomState | null => {
  const game = room.game;
  const host = room.members.find((member) => member.isHost);
  const claimantSeat = seatOf(room, claimantId);
  if (!game || !host || !claimantSeat || claimantSeat === 'T' || claimantId === host.id) return null;
  if (!claimOpen(room)) return null;
  if (game.settings.playerMode !== 'oneVsOne' || now - lostAt < CLAIM_DISCONNECT_WIN_MS) return null;
  if (room.seats[claimantSeat === 'X' ? 'O' : 'X'] !== host.id) return null;
  return endLocally(room, claimantSeat, 'disconnected', now);
};
