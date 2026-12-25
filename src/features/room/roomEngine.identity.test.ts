import { describe, expect, it } from 'vitest';
import { DEFAULT_ROOM_SETTINGS } from '../settings/types';
import { applyIntent, COUNTDOWN_MS, createRoom, onConnectionLost, onCountdownDone, refreshHostProfile } from './roomEngine';
import type { EngineState } from './roomEngine';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const hostAccount = { uid: U1, name: 'Host', isGuest: false };
const hostGuest = { uid: 'guest_host', name: 'Guest 1', isGuest: true };
const friend = { uid: U2, name: 'Friend', isGuest: false };
const friendGuest = { uid: 'guest_friend', name: 'Guest 2', isGuest: true };

const room = (hostProfile: object) =>
  createRoom({ roomId: 'ABCDE', isPublic: true, settings: DEFAULT_ROOM_SETTINGS, hostProfile }, 0);

const join = (state: EngineState, profile: object) => {
  const result = applyIntent(state, { type: 'HELLO', payload: { profile, tabId: 'tab' } }, null, 1);
  const id = result.state.room.members.at(-1)!.id;
  return { state: result.state, id, token: result.state.host.tokens[id] };
};

const comeBack = (state: EngineState, id: string, token: string, profile: object, now = 9_000) =>
  applyIntent(onConnectionLost(state, id, now - 1_000).state, { type: 'HELLO', payload: { profile, tabId: 'tab2', resume: { memberId: id, token } } }, null, now).state;

const memberOf = (state: EngineState, id: string) => state.room.members.find((m) => m.id === id)!;

describe('who a seated player is does not change during a game', () => {
  it('keeps the registered account when the player signs out and reloads', () => {
    const j = join(room(hostAccount), friend);
    const playing = onCountdownDone(j.state, 1 + COUNTDOWN_MS).state;
    const back = comeBack(playing, j.id, j.token, friendGuest);
    expect(memberOf(back, j.id)).toMatchObject({ connected: true, profile: { uid: U2, rated: true, name: 'Friend' } });
  });

  it('keeps the guest when the player signs in and reloads', () => {
    const j = join(room(hostAccount), friendGuest);
    const playing = onCountdownDone(j.state, 1 + COUNTDOWN_MS).state;
    const back = comeBack(playing, j.id, j.token, friend);
    expect(memberOf(back, j.id).profile).toMatchObject({ uid: 'guest_friend', rated: false });
  });

  it('still takes a new name of the same account', () => {
    const j = join(room(hostAccount), friend);
    const playing = onCountdownDone(j.state, 1 + COUNTDOWN_MS).state;
    const back = comeBack(playing, j.id, j.token, { ...friend, name: 'New name' });
    expect(memberOf(back, j.id).profile.name).toBe('New name');
  });

  it('takes the new login over once the game has ended', () => {
    const j = join(room(hostAccount), friendGuest);
    const playing = onCountdownDone(j.state, 1 + COUNTDOWN_MS).state;
    const ended = applyIntent(playing, { type: 'RESIGN', payload: { gameId: playing.room.game!.id } }, j.id, 5_000).state;
    const back = comeBack(ended, j.id, j.token, friend);
    expect(memberOf(back, j.id).profile).toMatchObject({ uid: U2, rated: true });
  });
});

describe('a host who signs in after opening the room', () => {
  it('plays the next game under the new account', () => {
    const state = room(hostGuest);
    const signedIn = refreshHostProfile(state, hostAccount, 1);
    expect(signedIn.state.room.members[0].profile).toMatchObject({ uid: U1, rated: true, name: 'Host' });
    expect(signedIn.state.room.rev).toBe(state.room.rev + 1);
    expect(signedIn.events).toContainEqual({ kind: 'room_state', except: [] });
  });

  it('is not changed while a game is on the board', () => {
    const j = join(room(hostGuest), friend);
    const playing = onCountdownDone(j.state, 1 + COUNTDOWN_MS).state;
    expect(refreshHostProfile(playing, hostAccount, 5_000).state.room.members[0].profile.uid).toBe('guest_host');
  });

  it('never puts one account in both seats', () => {
    // Without the count-in: the friend sits, then drops, so the room waits again.
    const j = join(room(hostGuest), friend);
    const waiting = onConnectionLost(j.state, j.id, 2).state;
    expect(waiting.room.phase).toBe('waiting');
    expect(refreshHostProfile(waiting, friend, 3).state.room.members[0].profile.uid).toBe('guest_host');
  });
});
