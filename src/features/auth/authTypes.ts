export interface UserProfile {
  uid: string;
  username?: string;
  displayName: string;
  photoURL: string;
  email: string;
  elo: number;
  wins: number;
  losses: number;
  draws: number;
  streak: number;
  isGuest?: boolean;
  /** `elo` is only a stand-in: the player came into the room before their own rating was known. */
  ratingUnknown?: boolean;
}

/** Who the login says is here, while their profile cannot be loaded: no rating, because none is known. */
export type SignedInAs = Pick<UserProfile, 'uid' | 'displayName' | 'photoURL'> & { isGuest: false };

export type CreateAccountResult =
  | { ok: false }
  | { ok: true; signedIn: boolean };

export type ProfileSaveResult = 'saved' | 'signed-out' | 'refused';

export interface AuthContextType {
  user: UserProfile | null;
  loading: boolean;
  /** Set while a signed-in player's profile has been loading for long, so a running game need not wait for it. */
  signedInAs: SignedInAs | null;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
  loginAsGuest: (customName?: string) => void;
  signInWithCredentials: (username: string, password: string) => Promise<boolean>;
  createAccount: (username: string, password: string, displayName?: string) => Promise<CreateAccountResult>;
  showAuthModal: boolean;
  setShowAuthModal: (show: boolean) => void;
  authModalTab: 'signin' | 'create';
  setAuthModalTab: (tab: 'signin' | 'create') => void;
  openAuthModal: (tab?: 'signin' | 'create') => void;
  showProfileModal: boolean;
  setShowProfileModal: (show: boolean) => void;
  openProfileModal: () => void;
  updateUserProfile: (updates: { displayName?: string; photoURL?: string }) => Promise<ProfileSaveResult>;
  refreshUserProfile: () => Promise<void>;
  changePassword: (newPassword: string) => Promise<{ success: boolean; message?: string }>;
  authError: string | null;
  setAuthError: (err: string | null) => void;
}
