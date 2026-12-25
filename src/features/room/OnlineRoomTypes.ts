import { DEFAULT_ELO } from '../../shared/constants';
import type React from 'react';
import type { UserProfile } from '../auth/AuthContext';
import type { RoomApi } from './useRoom';
import type { Member } from './roomEngine';

type ConfirmCopy = {
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel?: string;
};

export type ConfirmSpec = ConfirmCopy & {
  /**
   * The same question in Sheets' Vietnamese, shown instead while the
   * Spreadsheet disguise is up, since its menus reach these confirms too.
   */
  sheet: Required<ConfirmCopy>;
  tone?: 'danger' | 'default';
  onConfirm: () => void;
};

export interface OnlineRoomProps {
  room: RoomApi;
  user: UserProfile | null;
  onOpenRules: () => void;
  onViewMyProfile: () => void;
  onViewProfile: (profile: UserProfile) => void;
  exitRef: React.MutableRefObject<(() => void) | null>;
  /** Leaving this view does not leave the game: a paired phone only ends the pairing. */
  exitKeepsGame?: boolean;
}

export const memberProfile = (member: Member): UserProfile => ({
  uid: member.profile.uid,
  displayName: member.profile.name,
  photoURL: member.profile.avatar ?? '',
  email: '',
  elo: member.profile.elo ?? DEFAULT_ELO,
  wins: member.profile.wins ?? 0,
  losses: member.profile.losses ?? 0,
  draws: member.profile.draws ?? 0,
  streak: member.profile.streak ?? 0,
  isGuest: member.profile.guest,
  ratingUnknown: member.profile.rated && member.profile.elo === undefined,
});
