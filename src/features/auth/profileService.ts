import type { User as SupabaseAuthUser } from '@supabase/supabase-js';
import { supabase } from '../../config/supabase';
import { getChampionIdForSeed } from '../avatar/avatarService';
import type { SignedInAs, UserProfile } from './authTypes';
import { DEFAULT_ELO } from '../../shared/constants';
import { toValidDisplayName } from './authRules';

/** What the login alone tells about a player. */
export const signedInAsOf = (authUser: SupabaseAuthUser): SignedInAs => ({
  uid: authUser.id,
  // A Google name can be longer than the database allows; it is cut to fit
  // the same way the signup trigger cuts it.
  displayName: toValidDisplayName(authUser.user_metadata?.full_name || authUser.email?.split('@')[0], 'Gomoku Master'),
  photoURL: authUser.user_metadata?.avatar_url || getChampionIdForSeed(authUser.id),
  isGuest: false,
});

/** Throws when the server cannot be asked; the caller tries again (profileRetry.ts). */
export const fetchOrCreateProfile = async (authUser: SupabaseAuthUser): Promise<UserProfile> => {
  if (!supabase) throw new Error('Supabase not initialized');

  const { data, error } = await supabase
    .from('gomoku_users')
    // Named columns, never *. The address comes from the session below, so
    // the table's copy never has to be readable, and a select * would
    // break the moment that column is locked down.
    .select('uid, username, display_name, photo_url, elo, wins, losses, draws, streak')
    .eq('uid', authUser.id)
    .maybeSingle();

  // Not knowing the player is not the same as a new player.
  if (error) throw new Error(`The profile could not be read: ${error.message}`);

  if (data) {
    return {
      uid: data.uid,
      username: data.username || authUser.user_metadata?.username,
      displayName: data.display_name || authUser.user_metadata?.full_name || 'Gomoku Master',
      // Keep the stored avatar key intact. In particular, a Ragnarok GIF is
      // saved as `ragnarok:<filename>`; resolving it to its public Storage
      // URL here loses that collection identity and made refresh fall back
      // to the default LoL avatar.
      photoURL: data.photo_url || authUser.user_metadata?.avatar_url || getChampionIdForSeed(authUser.id),
      email: authUser.email || '',
      elo: data.elo ?? DEFAULT_ELO,
      wins: data.wins ?? 0,
      losses: data.losses ?? 0,
      draws: data.draws ?? 0,
      streak: data.streak ?? 0,
      isGuest: false,
    };
  }

  const newProfile: UserProfile = {
    ...signedInAsOf(authUser),
    username: authUser.user_metadata?.username,
    email: authUser.email || '',
    elo: DEFAULT_ELO,
    wins: 0,
    losses: 0,
    draws: 0,
    streak: 0,
  };

  // Ratings are owned by the server; the client never sends them. A missing
  // row is normally created by the on_auth_user_created trigger, so this is
  // only a fallback for accounts that predate it.
  await supabase.from('gomoku_users').upsert({
    uid: newProfile.uid,
    username: newProfile.username,
    display_name: newProfile.displayName,
    photo_url: newProfile.photoURL,
    email: newProfile.email,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'uid', ignoreDuplicates: true });

  return newProfile;
};
