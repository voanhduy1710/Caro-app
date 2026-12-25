/**
 * The real useRoom hook, driven the way the room's buttons drive it. React and
 * PeerJS are small stand-ins, and the other browser is played by this file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataConnection } from 'peerjs';
import { DEFAULT_ROOM_SETTINGS } from '../settings/types';
import type { RoomUser } from './roomAccount';
import { applyIntent, COUNTDOWN_MS, createRoom, onConnectionLost, onCountdownDone, toWire } from './roomEngine';
import type { EngineResult, EngineState } from './roomEngine';
import type { HostMessage, Intent } from './protocol';

interface Slot { deps?: unknown[]; cleanup?: () => void; value?: unknown; set?: (next: unknown) => void }
interface Root { slots: Slot[]; index: number; effects: Array<() => void>; dirty: boolean; dead: boolean; run: () => void }

const react = vi.hoisted(() => {
  const at: { root: Root | null } = { root: null };
  const slot = (): Slot => (at.root!.slots[at.root!.index++] ??= {});
  const same = (a?: unknown[], b?: unknown[]) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const useMemo = (make: () => unknown, deps: unknown[]) => {
    const s = slot();
    if (!same(s.deps, deps)) { s.value = make(); s.deps = deps; }
    return s.value;
  };
  return {
    at,
    useMemo,
    useCallback: (fn: unknown, deps: unknown[]) => useMemo(() => fn, deps),
    useRef: (value: unknown) => (slot().value ??= { current: value }),
    useState: (init: unknown) => {
      const root = at.root!;
      const s = slot();
      if (!s.set) {
        s.value = typeof init === 'function' ? (init as () => unknown)() : init;
        s.set = (next) => {
          const value = typeof next === 'function' ? (next as (v: unknown) => unknown)(s.value) : next;
          if (!Object.is(value, s.value)) { s.value = value; root.dirty = true; }
        };
      }
      return [s.value, s.set];
    },
    useEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
      const s = slot();
      if (same(s.deps, deps)) return;
      s.deps = deps;
      at.root!.effects.push(() => { s.cleanup?.(); s.cleanup = fn() || undefined; });
    },
  };
});
vi.mock('react', () => ({ ...react, default: react }));

type Listener = (...args: never[]) => void;
class Emitter {
  private listeners: Record<string, Listener[]> = {};
  on(event: string, fn: Listener) { (this.listeners[event] ??= []).push(fn); return this; }
  emit(event: string, ...args: unknown[]) { for (const fn of [...(this.listeners[event] ?? [])]) (fn as (...a: unknown[]) => void)(...args); }
}
/** The hook's end of a data channel; `sent` is what reached the other browser. */
class Channel extends Emitter {
  open = false;
  sent: Array<{ type: string; payload: Record<string, unknown> }> = [];
  onSent: (message: Channel['sent'][number]) => void = () => {};
  metadata = { caro: 2 };
  send(message: Channel['sent'][number]) { this.sent.push(message); this.onSent(message); }
  close() { if (this.open) { this.open = false; this.emit('close'); } }
  start() { this.open = true; this.emit('open'); }
}
const peers = vi.hoisted(() => ({ made: [] as unknown[] }));
class FakePeer extends Emitter {
  open = false; disconnected = false; destroyed = false;
  dialled: Channel[] = [];
  constructor() { super(); peers.made.push(this); setTimeout(() => { this.open = true; this.emit('open'); }, 0); }
  connect() { const channel = new Channel(); this.dialled.push(channel); return channel; }
  reconnect() {}
  destroy() { this.destroyed = true; this.open = false; }
}
vi.mock('peerjs', () => ({ default: class { constructor() { return new FakePeer(); } } }));
const peer = () => peers.made.at(-1) as FakePeer;

const login = vi.hoisted(() => ({ uid: '' }));
vi.mock('../../config/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: { auth: { getSession: async () => ({ data: { session: { user: { id: login.uid } } } }) } },
}));
const service = vi.hoisted(() => ({
  requestSeatTicket: vi.fn(async () => ({ status: 'ok' })),
  submitRatedResult: vi.fn(async (_body: Record<string, unknown>) => ({ status: 'pending_claim', confirmAfter: null })),
  postponeRatedResult: vi.fn(async () => {}),
  resendPendingRatedResults: vi.fn(async () => {}),
  saveLocalMatchRecord: vi.fn(),
}));
vi.mock('../history/historyService', () => service);
vi.mock('../webrtc/roomDiscoveryService', () => ({ roomDiscoveryManager: { hostRoom() {}, stopHostingRoom() {} } }));

const storage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value), removeItem: (key: string) => void map.delete(key),
    key: (i: number) => [...map.keys()][i] ?? null, get length() { return map.size; },
  };
};

const { useRoom } = await import('./useRoomCore');
const { readToken } = await import('./useRoomUtilities');
const { t } = await import('../i18n/language');
type Api = ReturnType<typeof useRoom>;

const me = { uid: '11111111-1111-4111-8111-111111111111', displayName: 'Me', photoURL: '', email: '', elo: 1500, wins: 0, losses: 0, draws: 0, streak: 0, isGuest: false };
const foe = { uid: '22222222-2222-4222-8222-222222222222', name: 'Foe', avatar: null, isGuest: false, elo: 1400 };
const other = { uid: '33333333-3333-4333-8333-333333333333', name: 'Other', avatar: null, isGuest: false, elo: 1300 };
const ROOM = 'ABC234';
const settings = { ...DEFAULT_ROOM_SETTINGS, totalTimeMinutes: 0, turnTimeSeconds: 0 };
const cell = (n: number) => ({ row: Math.floor(n / 4) * 2, col: (n % 4) * 3 });

const roots: Root[] = [];
const settle = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 20 && roots.some((root) => root.dirty && !root.dead); i += 1) {
    for (const root of roots) if (root.dirty && !root.dead) root.run();
    await vi.advanceTimersByTimeAsync(0);
  }
};
/** Opens a tab running the hook. */
const openTab = async (user: RoomUser = me) => {
  const notices: string[] = [];
  let who = user;
  let api!: Api;
  const root: Root = {
    slots: [], index: 0, effects: [], dirty: true, dead: false,
    run: () => {
      root.dirty = false; root.index = 0; root.effects = [];
      react.at.root = root;
      // oxlint-disable-next-line react-hooks/rules-of-hooks -- the stand-in for React above renders it
      api = useRoom(who, { onNotice: (text) => notices.push(text) });
      react.at.root = null;
      for (const effect of root.effects) effect();
    },
  };
  roots.push(root);
  await settle();
  return {
    notices,
    get api() { return api; },
    act: async <T,>(fn: (api: Api) => T): Promise<T> => { const out = fn(api); await settle(1); return out; },
    login: async (next: RoomUser) => { who = next; root.dirty = true; await settle(1); },
    /** The page goes, as in a refresh: no goodbye to anyone. */
    kill: () => { root.dead = true; for (const s of root.slots) s.cleanup?.(); vi.clearAllTimers(); },
  };
};
type Tab = Awaited<ReturnType<typeof openTab>>;

const say = (channel: Channel, intent: Intent) => channel.emit('data', { v: 2, ...intent });
const lastState = (channel: Channel) => {
  const full = channel.sent.filter((m) => m.type === 'WELCOME' || m.type === 'ROOM_STATE').at(-1)!;
  return full.payload.state as Api['state'] & object;
};

/** Another browser joins the hook's room. */
const joins = async (profile: typeof foe, tabId: string, resume?: { memberId: string; token: string }) => {
  const channel = new Channel();
  peer().emit('connection', channel as unknown as DataConnection);
  channel.start();
  say(channel, { type: 'HELLO', payload: { profile, tabId, ...(resume ? { resume } : {}) } } as Intent);
  await settle(1);
  const welcome = channel.sent.find((m) => m.type === 'WELCOME')!.payload as { memberId: string; token: string };
  return { channel, id: welcome.memberId, resume: { memberId: welcome.memberId, token: welcome.token } };
};
type Guest = Awaited<ReturnType<typeof joins>>;
/** Keeps the connection of `guests` alive while time passes. */
const pass = async (ms: number, ...guests: Guest[]) => {
  for (let left = ms; left > 0; left -= 1_000) {
    for (const guest of guests) say(guest.channel, { type: 'PONG', payload: { t: 0 } } as Intent);
    await settle(Math.min(left, 1_000));
  }
};
const play = async (tab: Tab, guest: Guest, moves: number) => {
  for (let n = tab.api.state!.game!.moves.length; n < moves; n += 1) {
    const { turn, id } = tab.api.state!.game!;
    if (tab.api.mySeat === turn) await tab.act((api) => api.move(cell(n).row, cell(n).col));
    else say(guest.channel, { type: 'MOVE', payload: { gameId: id, n, ...cell(n) } } as Intent);
    await pass(500, guest);
  }
  expect(tab.api.state).toMatchObject({ phase: 'playing', game: { moves: { length: moves } } });
};
/** I host; the other player has joined and `moves` stones are on the board. */
const hosting = async (moves: number) => {
  const tab = await openTab();
  await tab.act((api) => api.createRoom({ isPublic: false, mode: 'ranked', settings, code: ROOM }));
  await settle(10);
  const guest = await joins(foe, 'tabfoe');
  await pass(COUNTDOWN_MS + 500, guest);
  await play(tab, guest, moves);
  return { tab, guest };
};
const results = (tab: Tab) => tab.api.state?.results ?? [];
const seatOfGuest = (tab: Tab) => (tab.api.mySeat === 'X' ? 'O' : 'X') as 'X' | 'O';

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  vi.stubGlobal('localStorage', storage());
  vi.stubGlobal('sessionStorage', storage());
  vi.stubGlobal('window', Object.assign(Object.create(globalThis), { addEventListener() {}, removeEventListener() {}, location: { search: '', pathname: '/' }, history: { state: null, replaceState() {} } }));
  vi.stubGlobal('document', { visibilityState: 'visible', documentElement: { lang: 'en' }, addEventListener() {}, removeEventListener() {} });
  // The relay list is missing, and this device is online.
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })));
  login.uid = me.uid;
  service.submitRatedResult.mockClear();
});
afterEach(() => {
  for (const root of roots.splice(0)) root.dead = true;
  peers.made.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Way = [name: string, go: (api: Api, guest: Guest, tab: Tab, told?: boolean) => boolean];
const kick: Way = ['kick', (api, guest, _tab, told) => api.kickMember(guest.id, told)];
const clear: Way = ['clear the seat', (api, _guest, tab, told) => api.clearSeat(seatOfGuest(tab), told)];
const view: Way = ['become a viewer', (api, _guest, _tab, told) => api.becomeViewer(told)];
const leave: Way = ['leave', (api, _guest, _tab, told) => api.leaveRoom(told)];

describe('the host, with the other player here', () => {
  it.each([kick, clear, view, leave])('%s: asks again unless the player was told it is a loss', async (_name, go) => {
    const { tab, guest } = await hosting(9);
    for (const told of [undefined, false]) {
      expect(await tab.act((api) => go(api, guest, tab, told))).toBe(false);
      expect(tab.notices.at(-1)).toBe(t('room.leave.countsNow'));
    }
    expect(tab.api.state).toMatchObject({ phase: 'playing', results: [] });
    const mine = tab.api.mySeat;
    expect(await tab.act((api) => go(api, guest, tab, true))).toBe(true);
    expect(lastState(guest.channel).results.at(-1)).toMatchObject({ reason: 'resigned', winner: mine === 'X' ? 'O' : 'X' });
    await settle(100);
    expect(service.submitRatedResult).toHaveBeenCalledOnce();
    expect(service.submitRatedResult.mock.calls[0][0]).toMatchObject({ winnerUid: foe.uid });
  });

  it.each([kick, clear, view, leave])('%s: is free before the ninth stone', async (_name, go) => {
    const { tab, guest } = await hosting(8);
    expect(await tab.act((api) => go(api, guest, tab))).toBe(true);
    await settle(100);
    expect(service.submitRatedResult).not.toHaveBeenCalled();
  });
});

describe('the host, with the other player away', () => {
  const refused = async (tab: Tab, guest: Guest, go: Way[1]) => {
    const { seats } = tab.api.state!;
    for (const told of [undefined, false, true]) {
      expect(await tab.act((api) => go(api, guest, tab, told))).toBe(false);
      expect(tab.notices.at(-1)).toBe(t('room.leave.claimFirst'));
    }
    await tab.act((api) => api.discardGame());
    expect(tab.api.state).toMatchObject({ phase: 'paused', seats, game: { moves: { length: 9 } }, results: [] });
  };

  it.each([kick, clear, view])('%s: is refused after six seconds of silence, and the game goes on when they are back', async (_name, go) => {
    const { tab, guest } = await hosting(9);
    await settle(9_000);
    expect(tab.api.leaving).toBe('away');
    await refused(tab, guest, go);
    const back = await joins(foe, 'tabfoe', guest.resume);
    await pass(COUNTDOWN_MS + 500, back);
    await play(tab, back, 10);
  });

  it.each([kick, clear, view])('%s: is refused right after the host reloaded the page', async (_name, go) => {
    const { tab, guest } = await hosting(9);
    tab.kill();
    const again = await openTab();
    await again.act((api) => api.createRoom({ isPublic: false, mode: 'ranked', settings, code: ROOM }));
    await settle(10);
    await refused(again, guest, go);
  });

  it.each([kick, clear, view])('%s: is refused after two minutes too, when the win can be claimed', async (_name, go) => {
    const { tab, guest } = await hosting(9);
    guest.channel.close();
    await settle(121_000);
    expect(tab.api.leaving).toBe('claims');
    await refused(tab, guest, go);
    await tab.act((api) => api.claimDisconnectWin());
    expect(results(tab)).toMatchObject([{ reason: 'disconnected', winner: tab.api.mySeat }]);
  });

  it('may still remove them before the ninth stone', async () => {
    const { tab, guest } = await hosting(8);
    guest.channel.close();
    await settle(1);
    expect(await tab.act((api) => api.kickMember(guest.id))).toBe(true);
  });

  it('leaves without a result before two minutes, and reports nothing', async () => {
    const { tab, guest } = await hosting(9);
    guest.channel.close();
    await settle(60_000);
    expect(await tab.act((api) => api.leaveRoom(false))).toBe(true);
    await settle(60_000);
    expect(tab.api.status).toBe('idle');
    expect(service.submitRatedResult).not.toHaveBeenCalled();
  });

  it('claims the win when leaving after two minutes, and does not dispute anything', async () => {
    const { tab, guest } = await hosting(9);
    guest.channel.close();
    await settle(121_000);
    expect(await tab.act((api) => api.leaveRoom(false))).toBe(true);
    await settle(1_000);
    expect(tab.api.status).toBe('idle');
    expect(tab.notices.at(-1)).toBe(t('room.leave.claimed'));
    expect(service.submitRatedResult).toHaveBeenCalledOnce();
    expect(service.submitRatedResult.mock.calls[0][0]).toMatchObject({ winnerUid: me.uid, moveCount: 9 });
    expect(service.submitRatedResult.mock.calls[0][0]).not.toHaveProperty('dispute');
  });
});

/** Somebody else hosts, played by the real room engine; the hook joins as a member. */
const visiting = async (moves: number, { hostPlays = true, user = me as RoomUser } = {}) => {
  const host = { state: createRoom({ roomId: ROOM, isPublic: false, mode: 'ranked', settings, hostProfile: foe, hostTabId: 'tabhost' }, Date.now()) as EngineState };
  const hostId = host.state.host.hostMemberId;
  let mine: string | null = null;
  let channel!: Channel;
  const deliver = (message: HostMessage) => channel.emit('data', { v: 2, ...message });
  const apply = (result: EngineResult) => {
    host.state = result.state;
    for (const event of result.events) if (event.kind === 'bind' && event.memberId !== otherId) mine = event.memberId;
    for (const reply of result.replies) if ((reply.to === mine || reply.to === null) && channel?.open) deliver(reply.message);
    for (const event of result.events) if (event.kind === 'broadcast' && channel?.open && mine && !event.except.includes(mine)) deliver(event.message);
    if (channel?.open && mine && result.events.some((e) => e.kind === 'room_state' && !e.except.includes(mine!))) {
      deliver({ type: 'ROOM_STATE', payload: { state: toWire(host.state, Date.now(), mine) } } as HostMessage);
    }
  };
  let otherId: string | null = null;
  const as = (id: string, intent: Intent) => apply(applyIntent(host.state, intent, id, Date.now()));
  const connect = async () => {
    channel = peer().dialled.at(-1)!;
    channel.onSent = (message) => queueMicrotask(() => apply(applyIntent(host.state, message as unknown as Intent, message.type === 'HELLO' ? null : mine, Date.now())));
    channel.start();
    await settle(1);
  };
  if (!hostPlays) {
    as(hostId, { type: 'LEAVE_SEAT', payload: {} });
    const joined = applyIntent(host.state, { type: 'HELLO', payload: { profile: other, tabId: 'tabother' } } as Intent, null, Date.now());
    host.state = joined.state;
    otherId = host.state.room.members.at(-1)!.id;
  }
  const tab = await openTab(user);
  await tab.act((api) => api.joinRoom(ROOM));
  await settle(10);
  await connect();
  const rival = otherId ?? hostId;
  apply(onCountdownDone(host.state, Date.now() + COUNTDOWN_MS));
  await settle(1);
  for (let n = 0; n < moves; n += 1) {
    const { game, seats } = host.state.room;
    if (seats[game!.turn] === mine) await tab.act((api) => api.move(cell(n).row, cell(n).col));
    else as(rival, { type: 'MOVE', payload: { gameId: game!.id, n, ...cell(n) } } as Intent);
    await settle(500);
  }
  expect(tab.api.state).toMatchObject({ phase: 'playing', game: { moves: { length: moves } } });
  return {
    tab, host, apply, connect, deliver, rival,
    get channel() { return channel; },
    get mine() { return mine!; },
    /** Pings the member while time passes, so it does not take the host for lost. */
    pass: async (ms: number) => { for (let left = ms; left > 0; left -= 1_000) { deliver({ type: 'PING', payload: { t: 0 } }); await settle(1_000); } },
  };
};

describe('a member', () => {
  it('is asked again unless told that leaving is a loss', async () => {
    const { tab, host, mine } = await visiting(9);
    for (const go of [(api: Api) => api.leaveRoom(), (api: Api) => api.becomeViewer(), (api: Api) => api.leaveRoom(false)]) {
      expect(await tab.act(go)).toBe(false);
      expect(tab.notices.at(-1)).toBe(t('room.leave.countsNow'));
    }
    expect(await tab.act((api) => api.leaveRoom(true))).toBe(true);
    await settle(100);
    expect(host.state.room.results).toMatchObject([{ reason: 'resigned' }]);
    expect(host.state.room.members.some((m) => m.id === mine)).toBe(false);
    expect(service.submitRatedResult.mock.calls[0][0]).toMatchObject({ winnerUid: foe.uid });
  });

  it('cannot become a viewer while the host is away, and keeps the seat after leaving early', async () => {
    const world = await visiting(9);
    const { tab } = world;
    world.channel.close();
    await settle(60_000);
    expect(tab.api.leaving).toBe('away');
    expect(await tab.act((api) => api.becomeViewer(true))).toBe(false);
    expect(tab.notices.at(-1)).toBe(t('room.leave.claimFirst'));
    expect(await tab.act((api) => api.leaveRoom(false))).toBe(true);
    await settle(100);
    expect(service.submitRatedResult).not.toHaveBeenCalled();
    expect(readToken(ROOM)?.memberId).toBe(world.mine);
  });

  it('claims the win when leaving after the host has been gone for two minutes', async () => {
    const world = await visiting(9);
    world.channel.close();
    await settle(121_000);
    expect(world.tab.api.leaving).toBe('claims');
    expect(await world.tab.act((api) => api.leaveRoom(false))).toBe(true);
    await settle(1_000);
    expect(world.tab.api.status).toBe('idle');
    expect(service.submitRatedResult).toHaveBeenCalledOnce();
    expect(service.submitRatedResult.mock.calls[0][0]).toMatchObject({ winnerUid: me.uid });
    expect(service.submitRatedResult.mock.calls[0][0]).not.toHaveProperty('dispute');
  });

  it('leaves the seat standing when the other player, not the host, is away', async () => {
    const world = await visiting(9, { hostPlays: false });
    world.apply(onConnectionLost(world.host.state, world.rival, Date.now()));
    await world.pass(5_000);
    expect(world.tab.api.leaving).toBe('away');
    expect(await world.tab.act((api) => api.becomeViewer(true))).toBe(false);
    expect(await world.tab.act((api) => api.leaveRoom(false))).toBe(true);
    await settle(100);
    expect(world.channel.sent.map((m) => m.type)).not.toContain('LEAVE_ROOM');
    expect(world.channel.open).toBe(false);
    expect(Object.values(world.host.state.room.seats)).toContain(world.mine);
  });

  it('claims through the host when leaving after the other player was gone for two minutes', async () => {
    const world = await visiting(9, { hostPlays: false });
    world.apply(onConnectionLost(world.host.state, world.rival, Date.now()));
    await world.pass(121_000);
    expect(world.tab.api.leaving).toBe('claims');
    expect(await world.tab.act((api) => api.leaveRoom(false))).toBe(true);
    await settle(1_000);
    expect(world.host.state.room.results).toMatchObject([{ reason: 'disconnected' }]);
    expect(service.submitRatedResult.mock.calls[0][0]).toMatchObject({ winnerUid: me.uid });
  });

  it('is told what leaving means when the host who does not play is out of reach', async () => {
    const world = await visiting(9, { hostPlays: false });
    world.channel.close();
    await settle(121_000);
    expect(world.tab.api.leaving).toBe('hostAway');
  });

  it('leaves the return key to the tab that took over, and drops it when sent out', async () => {
    const first = await visiting(9);
    expect(readToken(ROOM)?.memberId).toBe(first.mine);
    first.deliver({ type: 'SUPERSEDED', payload: {} });
    await settle(1);
    expect(first.tab.api.closedReason).toBe('superseded');
    expect(readToken(ROOM)?.memberId).toBe(first.mine);
    await first.tab.act((api) => api.leaveRoom());
    expect(readToken(ROOM)?.memberId).toBe(first.mine);

    const second = await visiting(9);
    second.deliver({ type: 'ROOM_CLOSED', payload: { reason: 'kicked', hostName: 'Foe' } });
    await settle(1);
    expect(second.tab.api.closedReason).toBe('kicked');
    expect(readToken(ROOM)).toBeNull();
  });
});

describe('a win is claimed only by a player who is online', () => {
  const offline = () => vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
  /** The checks from now on wait for `answer`. */
  const slowCheck = () => {
    const waiting: Array<() => void> = [];
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => waiting.push(() => resolve({ ok: true })))));
    return async () => { for (const go of waiting.splice(0)) go(); await settle(300); };
  };
  /** The computer sleeps: the clock goes on, no timer runs. */
  const sleep = (ms: number) => vi.setSystemTime(Date.now() + ms);

  /** I dropped out and came back, and the host is lost while the game counts in again. */
  const lostInCountIn = async () => {
    const world = await visiting(9);
    world.channel.close();
    world.apply(onConnectionLost(world.host.state, world.mine, Date.now()));
    await settle(5_000);
    await world.connect();
    expect(world.tab.api).toMatchObject({ status: 'connected', state: { phase: 'countdown', countdown: { resuming: true } } });
    world.channel.close();
    await settle(1);
    expect(world.tab.api).toMatchObject({ status: 'host_lost', state: { phase: 'countdown' } });
    return world;
  };

  it('is not given to a player who went offline during the count-in, by button or by leaving', async () => {
    const { tab } = await lostInCountIn();
    offline();
    await settle(125_000);
    expect(tab.api).toMatchObject({ ownOffline: true, claimReady: false, leaving: 'away' });
    expect(await tab.act((api) => api.claimLostHostWin())).toBe(false);
    expect(await tab.act((api) => api.leaveRoom(false))).toBe(true);
    await settle(1_000);
    expect(service.submitRatedResult).not.toHaveBeenCalled();
  });

  it('is given in the count-in to a player who was online all the time', async () => {
    const { tab } = await lostInCountIn();
    await settle(125_000);
    expect(await tab.act((api) => api.claimLostHostWin())).toBe(true);
    expect(results(tab)).toMatchObject([{ reason: 'disconnected', winner: tab.api.mySeat }]);
  });

  it.each(['button', 'leaving'])('waits for a fresh check after the member\'s computer slept: %s', async (way) => {
    const { tab, channel } = await visiting(9);
    channel.close();
    await settle(30_000);
    const answer = slowCheck();
    sleep(10 * 60_000);
    if (way === 'button') {
      expect(await tab.act((api) => api.claimLostHostWin())).toBe(false);
      await settle(1_000);
      expect(tab.api).toMatchObject({ status: 'host_lost', claimReady: false, leaving: 'away' });
      expect(await tab.act((api) => api.claimLostHostWin())).toBe(false);
      await answer();
      // The sleep does not count: about 90 of the 120 seconds are still to come.
      expect(tab.api.claimReady).toBe(true);
      expect(tab.api.hostClaimSecondsLeft).toBeGreaterThan(80);
      expect(await tab.act((api) => api.claimLostHostWin())).toBe(false);
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })));
      await settle(110_000);
      expect(await tab.act((api) => api.claimLostHostWin())).toBe(true);
    } else {
      await tab.act((api) => api.leaveRoom(false));
      await settle(1_000);
      expect(service.submitRatedResult).not.toHaveBeenCalled();
    }
  });

  it.each(['button', 'leaving'])('waits for a fresh check after the host\'s computer slept: %s', async (way) => {
    const { tab, guest } = await hosting(9);
    guest.channel.close();
    await settle(30_000);
    const answer = slowCheck();
    sleep(10 * 60_000);
    if (way === 'button') {
      expect(await tab.act((api) => api.claimDisconnectWin())).toBe(false);
      await settle(1_000);
      expect(tab.api).toMatchObject({ claimReady: false, leaving: 'away', state: { phase: 'paused', results: [] } });
      await answer();
      await tab.act((api) => api.claimDisconnectWin());
      expect(results(tab)).toEqual([]);
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })));
      await settle(110_000);
      await tab.act((api) => api.claimDisconnectWin());
      expect(results(tab)).toMatchObject([{ reason: 'disconnected', winner: tab.api.mySeat }]);
    } else {
      await tab.act((api) => api.leaveRoom(false));
      await settle(1_000);
      expect(service.submitRatedResult).not.toHaveBeenCalled();
    }
  });

  it('waits to hear from the host again when the other player is away and the computer slept', async () => {
    const world = await visiting(9, { hostPlays: false });
    world.apply(onConnectionLost(world.host.state, world.rival, Date.now()));
    await world.pass(121_000);
    expect(world.tab.api.leaving).toBe('claims');
    sleep(10 * 60_000);
    await world.tab.act((api) => api.leaveRoom(false));
    await settle(1_000);
    expect(service.submitRatedResult).not.toHaveBeenCalled();
  });
});

describe('a player whose profile cannot be loaded', () => {
  const known: RoomUser = { uid: me.uid, displayName: 'Me from the login', photoURL: '', isGuest: false };

  it('goes back to the seat with the login alone, and keeps the rating the room knows', async () => {
    const world = await visiting(9);
    world.tab.kill();
    world.apply(onConnectionLost(world.host.state, world.mine, Date.now()));
    const again = await openTab(known);
    await again.act((api) => api.joinRoom(ROOM));
    await settle(10);
    await world.connect();
    expect(again.api).toMatchObject({ status: 'connected', memberId: world.mine });
    expect(again.api.mySeat).not.toBeNull();
    expect(again.api.state!.members.find((m) => m.id === world.mine)!.profile).toMatchObject({ uid: me.uid, name: 'Me', elo: 1500, rated: true });
  });

  it('shows no rating until it is known, and announces it once no game is on', async () => {
    const world = await visiting(9, { user: known });
    const mine = () => world.host.state.room.members.find((m) => m.id === world.mine)!.profile;
    expect(mine()).toMatchObject({ rated: true });
    expect(mine().elo).toBeUndefined();
    await world.tab.login(me);
    expect(mine().elo).toBeUndefined();
    await world.tab.act((api) => api.resign());
    await settle(10);
    await world.connect();
    expect(mine()).toMatchObject({ uid: me.uid, elo: 1500 });
  });
});
