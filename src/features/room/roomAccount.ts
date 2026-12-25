import type { UserProfile } from '../auth/AuthContext';
import type { SignedInAs } from '../auth/authTypes';
import { GAME_PHASES, occupant } from './roomEngine';
import type { RoomState } from './roomEngine';

/**
 * A room announces who a player is once, when they join. The browser's login
 * can change after that: another tab signs in as someone else (the session is
 * shared by every tab), the session expires, or the player signs out. Seat
 * tickets and result submissions use the browser's current login, so when it no
 * longer matches the seated player the game cannot be rated for either name.
 */

/** Whoever plays in this browser. Of a signed-in player whose profile cannot be loaded yet, only the login is known, and no rating. */
export type RoomUser = UserProfile | (SignedInAs & Partial<Pick<UserProfile, 'elo' | 'wins' | 'losses' | 'draws' | 'streak'>>);

/** The uid this member was announced with, when they hold a rated (registered) identity. */
export const seatedRatedUid = (room: RoomState | null, memberId: string | null): string | null => {
  if (!room || !memberId) return null;
  const profile = room.members.find((member) => member.id === memberId)?.profile;
  return profile?.rated ? profile.uid : null;
};

/**
 * True when the player is seated under a registered account but the browser is
 * now logged in as someone else, or as nobody. `sessionUid` is the live
 * session's uid when known, else the signed-in profile's.
 */
export const loginDiffersFromSeat = (seatedUid: string | null, user: RoomUser | null, sessionUid?: string | null): boolean => {
  if (!seatedUid) return false;
  const current = sessionUid !== undefined ? sessionUid : user && !user.isGuest ? user.uid : null;
  return current !== seatedUid;
};

/**
 * A member may be re-announced (a fresh HELLO with their resume token) when the
 * login has changed, or the rating they came without is known by now, and no
 * game is on the board. A player with no login yet (still loading) never is.
 */
export const shouldReannounce = (room: RoomState | null, memberId: string | null, user: RoomUser | null): boolean => {
  if (!room || !memberId || !user || GAME_PHASES.includes(room.phase)) return false;
  const profile = room.members.find((member) => member.id === memberId)?.profile;
  return !!profile && (profile.uid !== user.uid || (profile.elo === undefined && user.elo !== undefined));
};

/** The game on the board will be rated: a ranked game of two registered players. Needs both seats filled. */
export const isRatedGame = (room: RoomState): boolean =>
  room.mode === 'ranked' && room.game !== null && room.game.settings.playerMode !== 'oneVsOneVsOne' &&
  occupant(room, 'X')?.profile.rated === true && occupant(room, 'O')?.profile.rated === true;

export const LOGIN_CHANGED_NOTE =
  'Not rated: this browser is signed in as a different account than the one seated in this room. Leave and rejoin the room to play as the new account.';
