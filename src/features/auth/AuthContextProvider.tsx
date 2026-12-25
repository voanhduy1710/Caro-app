import React, { createContext, useContext, useState, useEffect } from 'react';
import { supabase, isSupabaseConfigured } from '../../config/supabase';
import { getAvatarPublicUrl, getChampionIdForSeed } from '../avatar/avatarService';
import { loadUntilDone, sayWhenSlow } from './profileRetry';
import { fetchOrCreateProfile, signedInAsOf } from './profileService';
import {
  DISPLAY_NAME_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  isAllowedPhotoUrl,
  isValidDisplayName,
  isValidPassword,
  isValidUsername,
  normalizeUsername,
} from './authRules';

import type { AuthContextType, CreateAccountResult, ProfileSaveResult, SignedInAs, UserProfile } from './authTypes';
import { DEFAULT_ELO, GUEST_UID_PREFIX } from '../../shared/constants';
export type { UserProfile } from './authTypes';

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const GUEST_STORAGE_KEY = 'caro_app_guest_user';

const usernameToEmail = (username: string) => `${username}@gomoku.app`;

/** What every guest was called before names came from the uid. */
const LEGACY_GUEST_NAME = 'Guest Player';

/**
 * A guest's name, taken from their uid so it is the same on every load and two
 * guests in one lobby can tell each other apart. The uid ends in random
 * base-36 characters; read as a number, its last four digits make a suffix
 * that is short and easy to say out loud.
 */
const guestNameFor = (uid: string): string => {
  const value = parseInt(uid.slice(GUEST_UID_PREFIX.length), 36);
  const suffix = Number.isFinite(value) ? value % 10000 : 0;
  return `Guest ${String(suffix).padStart(4, '0')}`;
};

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [signedInAs, setSignedInAs] = useState<SignedInAs | null>(null);
  const [showAuthModal, setShowAuthModal] = useState<boolean>(false);
  const [showProfileModal, setShowProfileModal] = useState<boolean>(false);
  const [authModalTab, setAuthModalTab] = useState<'signin' | 'create'>('signin');
  const [authError, setAuthError] = useState<string | null>(null);

  const openAuthModal = (tab: 'signin' | 'create' = 'signin') => {
    setAuthError(null);
    setAuthModalTab(tab);
    setShowAuthModal(true);
  };

  const openProfileModal = () => {
    setShowProfileModal(true);
  };

  /**
   * Guests stored before names came from the uid are all "Guest Player", and
   * most still wear the one default avatar. They get the name and avatar a new
   * guest with the same uid would get, so two of them in a lobby stop looking
   * identical. A guest who renamed themselves is left alone, and an avatar
   * that already differs from the default is kept.
   */
  const upgradeLegacyGuest = (profile: UserProfile, storageKey: string): UserProfile => {
    if (!profile.isGuest || profile.displayName !== LEGACY_GUEST_NAME) return profile;

    const upgraded: UserProfile = {
      ...profile,
      displayName: guestNameFor(profile.uid),
      photoURL: getAvatarPublicUrl(profile.photoURL) === getAvatarPublicUrl()
        ? getChampionIdForSeed(profile.uid)
        : profile.photoURL,
    };
    try {
      localStorage.setItem(storageKey, JSON.stringify(upgraded));
    } catch (e) {
      console.warn('Failed to save upgraded guest to localStorage:', e);
    }
    return upgraded;
  };

  const getInitialGuest = (customName?: string): UserProfile => {
    try {
      const savedGuest = localStorage.getItem(GUEST_STORAGE_KEY);
      if (savedGuest) return upgradeLegacyGuest(JSON.parse(savedGuest), GUEST_STORAGE_KEY);
    } catch (e) {
      console.warn('Failed to parse user from localStorage:', e);
    }

    // The avatar is stored as a bare champion id, the same form a picked one
    // takes, so it is rebuilt on whatever patch is current when it renders.
    const guestId = GUEST_UID_PREFIX + Math.random().toString(36).substring(2, 9);
    const guestUser: UserProfile = {
      uid: guestId,
      displayName: customName?.trim() || guestNameFor(guestId),
      photoURL: getChampionIdForSeed(guestId),
      email: '',
      elo: DEFAULT_ELO,
      wins: 0,
      losses: 0,
      draws: 0,
      streak: 0,
      isGuest: true,
    };
    try {
      localStorage.setItem(GUEST_STORAGE_KEY, JSON.stringify(guestUser));
    } catch (e) {
      console.warn('Failed to save guest user to localStorage:', e);
    }
    return guestUser;
  };

  useEffect(() => {
    // Supabase is the only account store. Remove credentials and stale account
    // snapshots written by the retired browser-only account implementation.
    try {
      localStorage.removeItem('caro_app_accounts');
      localStorage.removeItem('caro_app_user_profile');
    } catch (error) {
      console.warn('Failed to clear retired local account storage:', error);
    }
  }, []);

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) {
      setUser(getInitialGuest());
      setLoading(false);
      return;
    }

    // One source for the session: the subscription fires INITIAL_SESSION on
    // its own, so a separate getSession() only fetched the profile twice.
    let latest = 0;
    let disposed = false;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      // A refreshed token changes nothing the profile is built from.
      if (event === 'TOKEN_REFRESHED') return;
      const run = ++latest;
      const authUser = session?.user ?? null;
      // Deferred, never awaited in here: this callback runs under the auth
      // lock, and a Supabase query made from inside it waits on that same lock.
      setTimeout(async () => {
        // Only the newest event may write, so a slow profile fetch cannot put
        // a signed-in profile back after a sign-out that came later.
        const stale = () => disposed || run !== latest;
        if (stale()) return;
        setSignedInAs((known) => (known?.uid === authUser?.id ? known : null));
        // Until the real profile is there, whoever is shown stays: a failed
        // read must never turn a player into a new one with 1200 points.
        // Whom the login names is known meanwhile, and enough to go back into a game.
        const next = authUser
          ? await sayWhenSlow(loadUntilDone(() => fetchOrCreateProfile(authUser), stale), () => {
              if (!stale()) setSignedInAs(signedInAsOf(authUser));
            })
          : getInitialGuest();
        if (stale() || !next) return;
        setSignedInAs(null);
        setUser(next);
        setLoading(false);
      }, 0);
    });

    return () => {
      disposed = true;
      subscription.unsubscribe();
    };
  }, []);

  const signInWithGoogle = async () => {
    if (!isSupabaseConfigured || !supabase) {
      setAuthError('Google sign-in is not available right now.');
      return;
    }
    setAuthError(null);
    try {
      setLoading(true);
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: window.location.origin,
        },
      });
      if (error) {
        console.warn('Supabase Google Sign-In error:', error.message);
        setAuthError('Google sign-in could not be started.');
      }
    } catch (error: any) {
      console.error('Google Sign-In exception:', error);
      setAuthError('Google sign-in could not be started.');
    } finally {
      setLoading(false);
    }
  };

  const createAccount = async (usernameInput: string, password: string, customDisplayName?: string): Promise<CreateAccountResult> => {
    const username = normalizeUsername(usernameInput);
    const displayName = customDisplayName?.trim() || username;

    if (!isValidUsername(username)) {
      setAuthError('Username must be 3-24 characters: lowercase letters, numbers, or underscores.');
      return { ok: false };
    }
    if (!isValidPassword(password)) {
      setAuthError(`Password must be at least ${PASSWORD_MIN_LENGTH} characters long.`);
      return { ok: false };
    }
    if (!isValidDisplayName(displayName)) {
      setAuthError(`Display name must be ${DISPLAY_NAME_MAX_LENGTH} characters or fewer.`);
      return { ok: false };
    }

    const email = usernameToEmail(username);

    if (!supabase || !isSupabaseConfigured) {
      setAuthError('Account creation is not available right now.');
      return { ok: false };
    }
    try {
        const { data: authData, error: authError } = await supabase.auth.signUp({
          email,
          password,
          options: {
            data: {
              username,
              full_name: displayName,
            },
          },
        });

        if (authError) {
          setAuthError(authError.message.toLowerCase().includes('already registered')
            ? 'That username is already registered. Please sign in instead.'
            : authError.message);
          return { ok: false };
        }

        if (authData?.user) {
          const profile: UserProfile = {
            uid: authData.user.id,
            username,
            displayName,
            photoURL: getAvatarPublicUrl(),
            email,
            elo: DEFAULT_ELO,
            wins: 0,
            losses: 0,
            draws: 0,
            streak: 0,
            isGuest: false,
          };

          await supabase.from('gomoku_users').upsert(
            {
              uid: profile.uid,
              username: profile.username,
              display_name: profile.displayName,
              photo_url: profile.photoURL,
              email: profile.email,
              updated_at: new Date().toISOString(),
            },
            // Insert only. The on_auth_user_created trigger has normally made
            // this row already, and an upsert that updates sets uid, which
            // players may not update, so it was refused on every signup.
            { onConflict: 'uid', ignoreDuplicates: true }
          );

          // Usernames map to <username>@gomoku.app, which receives no mail, so
          // a confirmation link could never be clicked. The database stamps the
          // confirmation on insert; if signUp still withheld a session, take one
          // with the credentials we were just given.
          let session = authData.session;
          if (!session) {
            const { data: signIn } = await supabase.auth.signInWithPassword({ email, password });
            session = signIn?.session ?? null;
          }

          if (session) {
            setUser(profile);
          }
          setAuthError(null);
          return { ok: true, signedIn: Boolean(session) };
        }
    } catch (err: any) {
      console.warn('Supabase Auth signup error:', err);
      setAuthError(err?.message || 'Account creation failed. Please try again.');
    }
    return { ok: false };
  };

  const signInWithCredentials = async (username: string, password: string): Promise<boolean> => {
    const normalizedUsername = normalizeUsername(username);
    if (!isValidUsername(normalizedUsername)) {
      setAuthError('Enter the username used when you created your account.');
      return false;
    }
    const email = usernameToEmail(normalizedUsername);

    // 1. Try standard Supabase Auth first
    if (!supabase || !isSupabaseConfigured) {
      setAuthError('Sign-in is not available right now.');
      return false;
    }
    try {
        const { data, error } = await supabase.auth.signInWithPassword({
          email,
          password,
        });

        if (!error && data?.user) {
          setAuthError(null);
          try {
            setUser(await fetchOrCreateProfile(data.user));
          } catch (err) {
            // Signed in all the same. The auth listener above has the same
            // session and keeps asking for the profile.
            console.warn('Signed in, but the profile is not loaded yet:', err);
          }
          return true;
        }
        setAuthError(error?.message === 'Invalid login credentials'
          ? 'Incorrect username or password.'
          : error?.message || 'Sign-in failed. Please try again.');
    } catch (err) {
      console.warn('Supabase Auth sign-in exception:', err);
      setAuthError('Sign-in failed. Please try again.');
    }
    return false;
  };

  const signOut = async () => {
    if (supabase && isSupabaseConfigured) {
      await supabase.auth.signOut();
    }
    try {
      localStorage.removeItem(GUEST_STORAGE_KEY);
    } catch (e) {
      console.warn('Failed to clear localStorage on signout:', e);
    }
    const freshGuest = getInitialGuest();
    setUser(freshGuest);
  };

  const loginAsGuest = (customName?: string) => {
    const guestUser = getInitialGuest(customName);
    setUser(guestUser);
  };

  const updateUserProfile = async (updates: { displayName?: string; photoURL?: string }): Promise<ProfileSaveResult> => {
    if (!user) return 'signed-out';
    const previous = user;
    const updated: UserProfile = {
      ...user,
      displayName: updates.displayName !== undefined ? updates.displayName.trim() : user.displayName,
      photoURL: updates.photoURL !== undefined ? updates.photoURL : user.photoURL,
    };
    // The database refuses a name or avatar outside these rules, so a value it
    // would refuse is never shown as if it had been saved.
    if (!updated.isGuest && (!isValidDisplayName(updated.displayName) || !isAllowedPhotoUrl(updated.photoURL))) {
      return 'refused';
    }
    // Shown straight away so the navbar keeps up with the modal. Nothing else
    // is written until the server has taken the change.
    setUser(updated);

    if (supabase && isSupabaseConfigured && !updated.isGuest) {
      // Only the columns a player edits. The authenticated role may update
      // display_name, photo_url and updated_at but not uid, and an upsert sets
      // every column it sends, uid included, so the upsert this replaces was
      // refused on every save. supabase-js returns that as { error } instead
      // of throwing, which is why the modal said "Saved" all the same.
      // Take back the two fields this save changed, and only while the same
      // player is signed in. Anything else that moved in the meantime, such as
      // a rating refresh, is left as it is.
      const rollback = () =>
        setUser((current) => (current?.uid === previous.uid
          ? { ...current, displayName: previous.displayName, photoURL: previous.photoURL }
          : current));

      // A cached profile can outlive its session: after a refresh token expires
      // the player still looks signed in, but the save runs as anon and cannot
      // update anything, so asking them to try again only goes round in circles.
      const { data: sessionData } = await supabase.auth.getSession();
      if (!sessionData.session) {
        rollback();
        return 'signed-out';
      }

      let saved = false;
      try {
        const { data, error } = await supabase
          .from('gomoku_users')
          .update({
            display_name: updated.displayName,
            photo_url: updated.photoURL,
            updated_at: new Date().toISOString(),
          })
          .eq('uid', updated.uid)
          .select('uid');
        if (error) {
          console.warn('Failed to sync profile update to Supabase:', error.message);
        } else if (!data?.length) {
          // No error, but no row either: this account has no gomoku_users row,
          // or a policy hid it from the update. Nothing was written.
          console.warn('Profile update matched no gomoku_users row for', updated.uid);
        } else {
          saved = true;
        }
      } catch (err) {
        console.warn('Failed to sync profile update to Supabase:', err);
      }

      if (!saved) {
        rollback();
        return 'refused';
      }
    }

    if (updated.isGuest) {
      try {
        localStorage.setItem(GUEST_STORAGE_KEY, JSON.stringify(updated));
      } catch (error) {
        console.warn('Failed to update guest profile in localStorage:', error);
      }
    }

    return 'saved';
  };

  const refreshUserProfile = async () => {
    if (!supabase || !isSupabaseConfigured || !user || user.isGuest) return;
    try {
      const { data } = await supabase
        .from('gomoku_users')
        .select('elo, wins, losses, draws, streak')
        .eq('uid', user.uid)
        .maybeSingle();
      if (!data) return;
      setUser((current) => (current ? {
        ...current,
        elo: data.elo ?? current.elo,
        wins: data.wins ?? current.wins,
        losses: data.losses ?? current.losses,
        draws: data.draws ?? current.draws,
        streak: data.streak ?? current.streak,
      } : current));
    } catch (err) {
      console.warn('Failed to refresh profile ratings:', err);
    }
  };

  const changePassword = async (newPassword: string): Promise<{ success: boolean; message?: string }> => {
    if (!isValidPassword(newPassword)) {
      return { success: false, message: `Password must be at least ${PASSWORD_MIN_LENGTH} characters long.` };
    }

    if (!user || user.isGuest) {
      return { success: false, message: 'Guest players have no password. Create an account first.' };
    }

    // Track whether the change actually landed somewhere. This used to report
    // success even when every branch below was skipped.
    let changed = false;

    if (supabase && isSupabaseConfigured) {
      try {
        const { error } = await supabase.auth.updateUser({ password: newPassword });
        if (error) {
          console.warn('Supabase change password error:', error.message);
          return { success: false, message: error.message };
        }
        changed = true;
      } catch (err: any) {
        console.warn('Supabase change password exception:', err);
        return { success: false, message: err?.message || 'Failed to update password.' };
      }
    }

    if (!changed) {
      return { success: false, message: 'No account was found to update. Try signing in again.' };
    }

    return { success: true, message: 'Password updated successfully!' };
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        signedInAs,
        signInWithGoogle,
        signOut,
        loginAsGuest,
        signInWithCredentials,
        createAccount,
        updateUserProfile,
        refreshUserProfile,
        changePassword,
        showAuthModal,
        setShowAuthModal,
        showProfileModal,
        setShowProfileModal,
        openProfileModal,
        authModalTab,
        setAuthModalTab,
        openAuthModal,
        authError,
        setAuthError,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

