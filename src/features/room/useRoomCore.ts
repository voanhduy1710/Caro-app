/**
 * useRoom: a v2 room as a React hook.
 *
 * One hook plays both parts. In the host's tab it is the hub: it owns the room
 * engine, accepts every member's connection, runs each intent through
 * applyIntent and carries out what comes back. In every other tab it is a
 * member: one connection to the host, a mirror of the state the host sends,
 * and intents going the other way. The host's own actions take the same path
 * through the engine as anyone else's, so one set of rules applies to all.
 *
 * Nothing here decides a rule. Timing, transport, persistence and the rating
 * submission live here; everything about who may do what lives in roomEngine.
 */
import { isReactionKey, withReaction } from '../game/reactionKeys';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Peer from 'peerjs';
import type { RoomUser } from './roomAccount';
import type { ChatMessage } from '../webrtc/types';
import type { DataConnection } from 'peerjs';
import { PROTOCOL_VERSION, TEASE_PHRASE, isRecord } from './protocol';
import { t } from '../i18n/language';
import type { StringKey } from '../i18n/strings';
import type {
  HostMessage,
  HostMessagePayloads,
  Intent,
  IntentPayloads,
  RoomChatMessage,
  Seat,
} from './protocol';
import {
  applyIntent,
  CLAIM_DISCONNECT_WIN_MS,
  cryptoEnv,
  DOUBLE_DOWN_ANSWER_MOVES,
  DOUBLE_DOWN_BONUS,
  GAME_PHASES,
  GRACE_MS,
  holdGrace,
  latestResult,
  liveClocks,
  otherSeat,
  pieceAt,
  PING_INTERVAL_MS,
  refreshHostProfile,
  seatOf,
  snapshot,
} from './roomEngine';
import { claimLostHost, claimOpen, endLocally } from './hostLossClaim';
import { leavingNow } from './leavingRule';
import type { Leaving } from './leavingRule';
import type { Clocks, EngineState, Game, RoomState } from './roomEngine';
import { createConnectionWatch, reachesServer } from './ownConnection';
import { DIAL_MS, redialDue } from './redial';
import type { SeatNotice } from './seatTickets';
import { createRoomActions } from './useRoomActions';
import { createRoomHost } from './useRoomHost';
import { createRoomLifecycle } from './useRoomLifecycle';
import { shouldReannounce } from './roomAccount';
import { createRoomRatings } from './useRoomRatings';
import { useRoomTiming } from './useRoomTiming';
import {
  TAB_ID,
  CHAT_KEEP,
  clearLastRoom,
  closeConn,
  isRoomState,
  mergeChat,
  profileClaim,
  readHandled,
  rejectionText,
  rememberHandled,
  rememberToken,
  send,
  writeHostBackup,
  writeJson,
} from './useRoomUtilities';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type { ClosedReason, LastRoom, RoomHandlers, RoomStatus, SeatOpenedNotice, TeaseNotice } from './useRoomTypes';
import type { ClosedReason, RoomHandlers, RoomStatus, SeatOpenedNotice, TeaseNotice } from './useRoomTypes';
export { clearLastRoom, readLastRoom } from './useRoomUtilities';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const PEER_PREFIX = 'caro_room_';
const SESSION_KEY = 'caro_room_v2';
const HOST_SNAPSHOT_KEY = 'caro_room_host_snapshot';

const TICK_MS = 250;
const CLOCK_SYNC_MS = 3_000;
const SNAPSHOT_EVERY_MS = 1_000;
/** A connection must say HELLO this soon after opening, or it is closed. */
const HELLO_TIMEOUT_MS = 5_000;
/** After a refresh the old peer id lingers on the signalling server for a while. */
const ID_RETRY_MS = 2_000;
const ID_RETRY_WINDOW_MS = 90_000;
/** Four missed host pings in a row mean the host is gone. */
const HOST_SILENT_MS = 4 * PING_INTERVAL_MS;
/** A lost host is waited for as long as it would hold a dropped player's seat. */
const HOST_LOST_GIVE_UP_MS = GRACE_MS;
const PEER_RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000, 8_000];
/** A first join that has not been welcomed retries this often, then gives up. */
const JOIN_RETRY_MS = DIAL_MS;
const JOIN_GIVE_UP_MS = 30_000;
/** A fresh join to a room that is not there keeps trying this long, in case its host is reloading. */
const JOIN_NOT_FOUND_GRACE_MS = 15_000;

// ---------------------------------------------------------------------------
// The hook
// ---------------------------------------------------------------------------

export const useRoom = (user: RoomUser | null, handlers: RoomHandlers = {}) => {
  const [status, setStatus] = useState<RoomStatus>('idle');
  const [roomId, setRoomId] = useState<string | null>(null);
  const [isHost, setIsHost] = useState(false);
  const [memberId, setMemberId] = useState<string | null>(null);
  const [state, setState] = useState<RoomState | null>(null);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  /** The last message each seated player has read, by member id. */
  const [chatSeen, setChatSeen] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [closedReason, setClosedReason] = useState<ClosedReason | null>(null);
  const [pendingMove, setPendingMove] = useState<[number, number] | null>(null);
  const [hostLostSince, setHostLostSince] = useState<number | null>(null);
  /** This device cannot reach the internet, found out while a disconnect win is waited for. */
  const [ownOffline, setOwnOffline] = useState(false);
  const [tease, setTease] = useState<TeaseNotice | null>(null);
  const [seatOpened, setSeatOpened] = useState<SeatOpenedNotice | null>(null);
  /** Rating news this device learned from the server, by game id. */
  const [ratingNotes, setRatingNotes] = useState<Record<string, string>>({});
  const [seatNotices, setSeatNotices] = useState<Record<string, SeatNotice | null>>({});
  /** Re-renders a few times a second while something on screen counts down. */
  const [, setFrame] = useState(0);

  const userRef = useRef(user);
  const handlersRef = useRef(handlers);
  useEffect(() => {
    userRef.current = user;
    handlersRef.current = handlers;
  });

  const core = useMemo(() => {
    const r = {
      role: null as 'host' | 'member' | null,
      peer: null as Peer | null,
      roomId: null as string | null,
      engine: null as EngineState | null,
      conns: new Map<string, DataConnection>(),
      connMember: new Map<DataConnection, string>(),
      pending: new Map<DataConnection, number>(),
      hostConn: null as DataConnection | null,
      memberId: null as string | null,
      token: null as string | null,
      welcomed: false,
      terminal: false,
      mirror: null as RoomState | null,
      receivedAt: 0,
      /** When the last full room state arrived: sentAt, graceMsLeft and countdown date from it, not from a later move or clock sync. */
      fullStateAt: 0,
      lastHeard: 0,
      hostLostSince: null as number | null,
      /** How much of the time since then this device was offline itself. It does not count towards claiming the win. */
      hostLostHeldMs: 0,
      lastRetryAt: 0,
      connectAttempts: 0,
      /** A try to reach the host is running: not answered by a WELCOME yet, and not failed. */
      dialling: false,
      /** The login uid a profile refresh was last tried for, so a host that keeps the old one is not asked again and again. */
      identityAttemptUid: null as string | null,
      joinStartedAt: 0,
      lastRejected: null as HostMessagePayloads['REJECTED'] | null,
      loop: null as ReturnType<typeof setInterval> | null,
      retryTimer: null as ReturnType<typeof setTimeout> | null,
      peerAttempt: 0,
      idRetryUntil: 0,
      lastPingAt: 0,
      lastClockSyncAt: 0,
      lastSnapshotAt: 0,
      lastChatEcho: null as string | null,
      lastSeenSent: null as string | null,
      games: new Map<string, Game>(),
      resultClocks: new Map<string, Clocks | null>(),
      handled: new Set<string>(readHandled()),
      ratedRefreshed: new Set<string>(),
      /** Games this device ended itself by leaving; it cannot know the host's final move count and clocks. */
      settledHere: new Set<string>(),
    };

    const notice = (text: string) => handlersRef.current.onNotice?.(text);

    const appendChat = (message: ChatMessage) => {
      setChatMessages((prev) => (prev.some((m) => m.id === message.id) ? prev : [...prev, message].slice(-CHAT_KEEP)));
    };

    const systemLine = (text: string, extra?: Partial<ChatMessage>) =>
      appendChat({ id: cryptoEnv.randomId(10), sender: 'System', text, timestamp: Date.now(), system: true, ...extra });

    /** Turns an answered double-down offer into a chat line everyone in the room sees. */
    const announceDoubleDown = (prev: RoomState | null, next: RoomState) => {
      const before = prev?.game?.doubleDown;
      const after = next.game?.doubleDown;
      if (!prev || !before?.pending || !after || after.pending || prev.game?.id !== next.game?.id) return;
      // An offer dropped because someone stood up was never answered.
      if (prev.seats.X !== next.seats.X || prev.seats.O !== next.seats.O) return;
      const answerer = next.members.find((m) => m.id === next.seats[before.pending === 'X' ? 'O' : 'X']);
      const name = answerer?.profile.name ?? t('room.theOpponent');
      if (after.accepted) systemLine(t('room.n.ddAccepted', { name, bonus: DOUBLE_DOWN_BONUS }));
      else if (after.expired) systemLine(t('room.n.ddExpired', { moves: DOUBLE_DOWN_ANSWER_MOVES }));
      else if (next.phase === 'playing' || next.phase === 'paused') systemLine(t('room.n.ddRejected', { name }));
    };

    /** Replaces the mirror, noting what the ending game's clocks looked like here. `full` is false for a move or clock patch. */
    const setMirror = (next: RoomState, full = true) => {
      const prev = r.mirror;
      if (prev?.game) {
        const prevGame = prev.game;
        for (const result of next.results) {
          if (result.gameId !== prevGame.id || r.resultClocks.has(result.gameId)) continue;
          const shown =
            prev.phase === 'playing' ? liveClocks(prevGame, performance.now() - r.receivedAt) : prevGame.clocks;
          r.resultClocks.set(result.gameId, prev.phase === 'playing' ? shown : null);
        }
      }
      announceDoubleDown(prev, next);
      // A move that ends the game arrives as a full ROOM_STATE, not MOVE_APPLIED,
      // so the optimistic stone would otherwise outlive its game and be painted
      // onto the rematch board until the next click replaced it.
      if (
        next.phase !== 'playing' ||
        next.game?.id !== prev?.game?.id ||
        next.game?.moves.length !== prev?.game?.moves.length
      ) {
        setPendingMove(null);
      }
      if (next.game) {
        r.games.set(next.game.id, next.game);
        if (r.games.size > 4) r.games.delete(r.games.keys().next().value as string);
      }
      r.mirror = next;
      r.receivedAt = performance.now();
      if (full) r.fullStateAt = r.receivedAt;
      setState(next);
    };

    let receive: (message: HostMessage) => void = () => {};
    const host = createRoomHost({
      state: r,
      setMirror,
      receive: (message) => receive(message),
      writeSnapshot: (engine, now) => {
        const snap = snapshot(engine, now);
        writeJson(sessionStorage, HOST_SNAPSHOT_KEY, snap);
        writeHostBackup(engine.room.roomId, snap);
      },
      helloTimeoutMs: HELLO_TIMEOUT_MS,
      clockSyncMs: CLOCK_SYNC_MS,
      snapshotEveryMs: SNAPSHOT_EVERY_MS,
    });
    const hostApply = host.apply;
    const connection = createConnectionWatch({
      probe: reachesServer,
      onHold: (ms) => {
        if (r.role === 'host' && r.engine) hostApply(holdGrace(r.engine, ms, Date.now()), null);
        else r.hostLostHeldMs += ms;
      },
      onChange: setOwnOffline,
    });
    const hostLoop = () => {
      host.loop();
      const room = r.engine?.room;
      const waiting = room?.phase === 'paused' && room.members.some((m) => !m.connected && seatOf(room, m.id) !== null);
      connection.tick(waiting === true, Date.now());
    };
    const publishHost = host.publish;
    const saveSnapshot = host.saveSnapshot;
    const acceptConnection = host.acceptConnection;
    const announce = host.announce;

    let finish: (reason: ClosedReason | null, message: string) => void = () => {};
    let usableMemberPeer: () => Peer | null = () => null;

    // ---------------------------------------------------------------- member

    const memberLoop = () => {
      if (r.role !== 'member' || r.terminal) return;
      const now = Date.now();
      connection.tick(r.hostLostSince !== null && r.mirror !== null && claimOpen(r.mirror) && seatOf(r.mirror, r.memberId) !== null, now);
      // A data channel that never opens fires no event at all (typical behind
      // a VPN such as Cloudflare WARP, or a strict NAT with no reachable TURN
      // relay), so the first join needs its own deadline.
      if (!r.welcomed && r.hostLostSince === null && r.connectAttempts > 0) {
        if (now - r.joinStartedAt > JOIN_GIVE_UP_MS) {
          finish(
            null,
            `Could not reach the host of room ${r.roomId}. A VPN (such as Cloudflare 1.1.1.1 / WARP) or a strict network can block direct game connections. Turn the VPN off on both devices, or try another network, then join again.`,
          );
          return;
        }
        if (now - r.lastRetryAt >= JOIN_RETRY_MS) connectToHost();
        return;
      }
      if (r.hostLostSince === null && r.hostConn?.open && now - r.lastHeard > HOST_SILENT_MS) {
        startHostLost();
      }
      if (r.hostLostSince === null) return;
      if (now - r.hostLostSince > HOST_LOST_GIVE_UP_MS) {
        finish('host_lost', t('room.n.hostLost'));
      } else if (redialDue(now, r.lastRetryAt, r.dialling)) {
        r.lastRetryAt = now;
        connectToHost();
      }
    };

    const startHostLost = () => {
      if (r.hostLostSince !== null || r.terminal) return;
      r.hostLostSince = Date.now();
      r.hostLostHeldMs = 0;
      r.lastRetryAt = Date.now();
      r.dialling = false;
      setHostLostSince(r.hostLostSince);
      setStatus('host_lost');
      setPendingMove(null);
    };

    const sendHello = (conn: DataConnection) => {
      const payload: IntentPayloads['HELLO'] = { profile: profileClaim(userRef.current), tabId: TAB_ID };
      if (r.memberId && r.token) payload.resume = { memberId: r.memberId, token: r.token };
      send(conn, { v: PROTOCOL_VERSION, type: 'HELLO', payload });
    };

    const connectToHost = () => {
      if (r.terminal || !r.roomId) return;
      // A peer that lost the signalling server cannot dial; this gets it back,
      // and its 'open' event dials once it is.
      const peer = usableMemberPeer();
      if (!peer) return;
      const previous = r.hostConn;
      r.hostConn = null;
      if (previous) {
        try {
          previous.close();
        } catch {
          // A half-open attempt may already be gone.
        }
      }
      if (r.connectAttempts === 0) r.joinStartedAt = Date.now();
      r.connectAttempts += 1;
      r.lastRetryAt = Date.now();
      let conn: DataConnection | undefined;
      try {
        conn = peer.connect(PEER_PREFIX + r.roomId, { reliable: true, metadata: { caro: PROTOCOL_VERSION } });
      } catch {
        conn = undefined;
      }
      // PeerJS returns nothing when the peer dropped off the server in between;
      // the loop dials again on its next turn.
      if (!conn) return;
      r.hostConn = conn;
      r.dialling = true;
      conn.on('open', () => {
        if (r.hostConn !== conn) return;
        r.lastHeard = Date.now();
        sendHello(conn);
      });
      conn.on('data', (raw) => onHostData(conn, raw));
      conn.on('close', () => onHostConnGone(conn));
      conn.on('error', () => onHostConnGone(conn));
    };

    const onHostConnGone = (conn: DataConnection) => {
      if (conn !== r.hostConn || r.terminal || r.role !== 'member') return;
      r.dialling = false;
      startHostLost();
    };

    const onHostData = (conn: DataConnection, raw: unknown) => {
      if (conn !== r.hostConn || r.terminal) return;
      r.lastHeard = Date.now();
      if (!isRecord(raw) || raw.v !== PROTOCOL_VERSION || typeof raw.type !== 'string' || !isRecord(raw.payload)) {
        if (!r.welcomed) {
          // A host on the old version talks first and without a version.
          // Tell it we left, so it does not wait 30 seconds for us.
          send(conn, { type: 'LEAVE_ROOM', payload: {} });
          closeConn(conn);
          finish(
            'old_version',
            t('room.n.oldVersion'),
          );
        }
        return;
      }
      receive({ type: raw.type, payload: raw.payload } as HostMessage);
    };

    /** Sends an intent: straight into the engine on the host, down the wire on a member. */
    const sendIntent = (intent: Intent): boolean => {
      if (r.role === 'host' && r.engine) {
        hostApply(applyIntent(r.engine, intent, r.engine.host.hostMemberId, Date.now()), null);
        return true;
      }
      if (r.role === 'member' && r.welcomed && r.hostConn?.open && r.hostLostSince === null) {
        send(r.hostConn, { v: PROTOCOL_VERSION, ...intent });
        return true;
      }
      return false;
    };

    const applyMoveToMirror = (p: HostMessagePayloads['MOVE_APPLIED']) => {
      const cur = r.mirror;
      const game = cur?.game;
      if (!cur || !game || game.id !== p.gameId || game.moves.length !== p.n) {
        sendIntent({ type: 'STATE_REQUEST', payload: {} });
        return;
      }
      const by = cur.seats[pieceAt(p.n, game.openingSeat, game.settings)] ?? '';
      setMirror({
        ...cur,
        rev: p.rev,
        game: {
          ...game,
          moves: [...game.moves, [p.row, p.col]],
          moveBy: [...game.moveBy, by],
          moveCorners: [...(game.moveCorners ?? []), p.corner ?? 'center'],
          turn: p.turn,
          clocks: p.clocks,
          doubleDown: p.doubleDown ?? game.doubleDown,
          pings: p.pings ?? game.pings,
          lastMove: { by, at: Date.now() },
        },
      }, false);
    };

    // ------------------------------------------------------------- messages

    receive = (message: HostMessage) => {
      const hostSide = r.role === 'host';
      switch (message.type) {
        case 'WELCOME': {
          if (hostSide) return;
          const p = message.payload;
          if (!isRoomState(p.state) || typeof p.memberId !== 'string' || typeof p.token !== 'string') return;
          r.welcomed = true;
          r.dialling = false;
          r.memberId = p.memberId;
          r.token = p.token;
          r.hostLostSince = null;
          if (r.roomId) {
            rememberToken(r.roomId, p.memberId, p.token);
            writeJson(sessionStorage, SESSION_KEY, { roomId: r.roomId, isHost: false, memberId: p.memberId, token: p.token });
          }
          clearLastRoom();
          setHostLostSince(null);
          setMemberId(p.memberId);
          setMirror(p.state);
          const backlog = Array.isArray(p.chatBacklog) ? p.chatBacklog : [];
          setChatMessages((prev) => mergeChat(p.resumed ? prev : [], backlog));
          setChatSeen(isRecord(p.chatSeen) ? (p.chatSeen as Record<string, string>) : {});
          r.lastSeenSent = null;
          setStatus('connected');
          // Chat rooms have no seat to give up; older hosts still flag it.
          if (p.expired && p.state.mode !== 'chat') notice(t('room.n.awayTooLong'));
          return;
        }
        case 'ROOM_STATE': {
          if (hostSide) return;
          const next = message.payload.state;
          const cur = r.mirror;
          if (!isRoomState(next)) return;
          if (cur && next.createdAt === cur.createdAt && next.rev < cur.rev) return;
          setMirror(next);
          return;
        }
        case 'MOVE_APPLIED':
          if (!hostSide) applyMoveToMirror(message.payload);
          setPendingMove(null);
          handlersRef.current.onMoveApplied?.();
          return;
        case 'CLOCK_SYNC': {
          const cur = r.mirror;
          if (hostSide || !cur?.game || cur.game.id !== message.payload.gameId) return;
          setMirror({ ...cur, game: { ...cur.game, clocks: message.payload.clocks } }, false);
          return;
        }
        case 'REJECTED': {
          const p = message.payload;
          r.lastRejected = p;
          if (p.type === 'MOVE') setPendingMove(null);
          // Older hosts leave out the id; then the latest echo is the best guess.
          const echo = p.type === 'CHAT' ? (p.id ?? r.lastChatEcho) : null;
          if (echo) {
            setChatMessages((prev) => prev.filter((m) => m.id !== echo));
          }
          const text = rejectionText(p);
          if (text) notice(text);
          return;
        }
        case 'EVENT': {
          const p = message.payload;
          if (p.kind === 'seat_opened') {
            if (p.seat) setSeatOpened({ seat: p.seat, at: Date.now() });
            return;
          }
          const texts: Record<string, StringKey> = {
            undo_declined: 'room.n.undoDeclined',
            undo_expired: 'room.n.undoExpired',
            rematch_declined: p.why === 'rules_changed' ? 'room.n.rulesChanged' : 'room.n.rematchDeclined',
          };
          if (texts[p.kind]) notice(t(texts[p.kind]));
          return;
        }
        case 'CHAT':
          if (isRecord(message.payload.message)) appendChat(message.payload.message as RoomChatMessage);
          return;
        case 'CHAT_REACT': {
          const { messageId, memberId: who, name, reaction } = message.payload;
          const on = message.payload.on !== false;
          if (typeof messageId !== 'string' || typeof who !== 'string' || typeof name !== 'string') return;
          if (reaction !== null && !isReactionKey(reaction)) return;
          setChatMessages((prev) => prev.map((line) => (line.id === messageId ? { ...line, reactions: withReaction(line.reactions, who, name, reaction, on) } : line)));
          return;
        }
        case 'CHAT_SEEN': {
          const { memberId: reader, messageId } = message.payload;
          if (typeof reader === 'string' && typeof messageId === 'string') setChatSeen((prev) => ({ ...prev, [reader]: messageId }));
          return;
        }
        case 'BUZZ': {
          const p = message.payload;
          systemLine(t('room.n.buzzed', { name: p.fromName }), { buzzFrom: p.fromName });
          if (r.mirror?.mode === 'chat') {
            // No seats in a chat room: everyone but the sender is buzzed.
            if (p.fromMemberId !== r.memberId) handlersRef.current.onBuzzed?.();
            return;
          }
          const mine = r.mirror ? seatOf(r.mirror, r.memberId) : null;
          if (mine && mine !== p.fromSeat) handlersRef.current.onBuzzed?.();
          return;
        }
        case 'TEASE': {
          const p = message.payload;
          systemLine(t('room.n.tease', { from: p.fromName, to: p.toName, phrase: TEASE_PHRASE }));
          if (p.toMemberId === r.memberId) {
            setTease({ fromMemberId: p.fromMemberId, fromName: p.fromName, at: Date.now() });
            handlersRef.current.onTeased?.();
          }
          return;
        }
        case 'PING':
          if (!hostSide && r.hostConn) send(r.hostConn, { v: PROTOCOL_VERSION, type: 'PONG', payload: { t: message.payload.t } });
          return;
        case 'ROOM_FULL':
          finish('full', t('room.n.full', { roomId: r.roomId ?? '', capacity: message.payload.capacity }));
          return;
        case 'ROOM_CLOSED':
          if (message.payload.reason === 'kicked') {
            finish('kicked', t(wonByTheirLeaving() ? 'room.n.kickedWin' : 'room.n.kicked', { host: message.payload.hostName, roomId: r.roomId ?? '' }));
            return;
          }
          finish('host_left', t(wonByTheirLeaving() ? 'room.n.hostLeftWin' : 'room.n.hostLeft', { host: message.payload.hostName }));
          return;
        case 'SUPERSEDED':
          finish('superseded', t('room.n.superseded'));
          return;
      }
    };

    const ratings = createRoomRatings({
      state: r,
      userRef,
      handlersRef,
      sendIntent,
      setRatingNotes,
      setSeatNotice: (gameId, notice) => setSeatNotices((prev) => ((prev[gameId] ?? null) === notice ? prev : { ...prev, [gameId]: notice })),
      rememberHandled,
      warn: notice,
    });

    const lifecycle = createRoomLifecycle({
      state: r,
      userRef,
      sessionKey: SESSION_KEY,
      snapshotKey: HOST_SNAPSHOT_KEY,
      peerPrefix: PEER_PREFIX,
      idRetryMs: ID_RETRY_MS,
      idRetryWindowMs: ID_RETRY_WINDOW_MS,
      peerReconnectDelaysMs: PEER_RECONNECT_DELAYS_MS,
      joinNotFoundGraceMs: JOIN_NOT_FOUND_GRACE_MS,
      joinRetryMs: JOIN_RETRY_MS,
      hostTickMs: TICK_MS,
      hostLoop,
      memberLoop,
      connectToHost,
      startHostLost,
      acceptConnection,
      announce,
      publishHost,
      saveSnapshot,
      setStatus,
      setRoomId,
      setIsHost,
      setMemberId,
      setState,
      setChatMessages,
      setChatSeen,
      setError,
      setClosedReason,
      setHostLostSince,
      setPendingMove,
      setTease,
      setSeatOpened,
    });
    finish = lifecycle.finish;
    usableMemberPeer = lifecycle.usableMemberPeer;

    const actions = createRoomActions({
      state: r,
      sendIntent,
      appendChat,
      notice,
      setPendingMove,
      setChatMessages,
    });

    /** A win is claimed only by a player just found to be online: by the connection check, or by hearing from the host. */
    const claimReady = () =>
      r.role === 'host' || r.hostLostSince !== null ? connection.confirmed(Date.now()) : Date.now() - r.lastHeard <= HOST_SILENT_MS;
    const claimDisconnectWin = () => claimReady() && actions.claimDisconnectWin();

    const claimLostHostWin = () => {
      if (r.role !== 'member' || r.terminal || !r.mirror || !r.memberId || r.hostLostSince === null || !claimReady()) return false;
      const next = claimLostHost(r.mirror, r.memberId, r.hostLostSince + r.hostLostHeldMs, Date.now());
      if (!next) return false;
      lifecycle.stopAfterLocalClaim();
      r.hostLostSince = null;
      setHostLostSince(null);
      setMirror(next);
      setStatus('claimed');
      return true;
    };

    /** What leaving does right now (leavingRule.ts). */
    const leaving = (): Leaving => {
      if (r.terminal) return 'free';
      const sinceState = performance.now() - r.fullStateAt;
      const now = leavingNow(r.mirror, r.memberId, {
        hostLostMs: r.hostLostSince === null ? null : Date.now() - r.hostLostSince - r.hostLostHeldMs,
        graceMsLeft: (member) => (member.graceMsLeft === null ? null : member.graceMsLeft - sinceState),
      });
      return now === 'claims' && !claimReady() ? 'away' : now;
    };
    /**
     * `told` says whether the player was shown that it is a loss before they
     * agreed. Anything but a clear yes, and they are asked again instead.
     */
    const agreedTo = (loses: boolean, told?: boolean) => {
      if (!loses || told === true) return true;
      notice(t('room.leave.countsNow'));
      return false;
    };
    /** The other player only dropped out for now: the seat stays theirs and the game stays on the board. */
    const heldForTheAbsent = () => {
      if (!['away', 'claims', 'hostAway'].includes(leaving())) return false;
      notice(t('room.leave.claimFirst'));
      return true;
    };

    /** The win a player waited two minutes for is theirs, also when they leave without pressing the button. */
    const claimBeforeLeaving = () => {
      const room = r.mirror;
      const seat = room ? seatOf(room, r.memberId) : null;
      if (!room || !seat) return;
      if (r.hostLostSince !== null) {
        if (!claimLostHostWin()) return;
      } else {
        if (!claimDisconnectWin()) return;
        // The host answers after this page has left, so a member ends its own copy.
        if (r.role === 'member') setMirror(endLocally(room, seat, 'disconnected', Date.now()));
      }
      if (r.mirror?.phase !== 'ended') return;
      ratings.processResults();
      notice(t('room.leave.claimed'));
    };

    /** False when the player stays because the rule changed under their dialog. */
    const leaveRoom = (told?: boolean): boolean => {
      const now = leaving();
      const loses = now === 'loses';
      if (!agreedTo(loses, told)) return false;
      const room = r.mirror;
      const game = room?.game;
      const seat = room ? seatOf(room, r.memberId) : null;
      if (loses && room && game && seat) {
        actions.resign();
        // The host answers after this page has left, so a member ends its own copy.
        if (r.role === 'member') {
          r.settledHere.add(game.id);
          setMirror(endLocally(room, otherSeat(seat), 'resigned', Date.now()));
        }
        ratings.processResults();
      }
      if (now === 'claims') claimBeforeLeaving();
      lifecycle.leaveRoom(now === 'away' || now === 'hostAway');
      return true;
    };

    const becomeViewer = (told?: boolean): boolean => {
      if (heldForTheAbsent()) return false;
      const loses = leaving() === 'loses';
      if (!agreedTo(loses, told)) return false;
      if (loses) actions.resign();
      return actions.becomeViewer();
    };

    /** Sending the opponent away is the host's way of leaving the game, so it costs the same. */
    const opponentIs = (memberId: string | null | undefined) => {
      const seat = r.mirror ? seatOf(r.mirror, r.memberId) : null;
      return !!memberId && (seat === 'X' || seat === 'O') && r.mirror?.seats[otherSeat(seat)] === memberId;
    };
    /** Before the host sends `memberId` out. False: not now, and the host has been told why. */
    const settledFor = (memberId: string | null | undefined, told?: boolean): boolean => {
      if (r.role !== 'host' || !opponentIs(memberId)) return true;
      if (heldForTheAbsent()) return false;
      const loses = leaving() === 'loses';
      if (!agreedTo(loses, told)) return false;
      if (loses) actions.resign();
      return true;
    };
    const kickMember = (memberId: string, told?: boolean): boolean =>
      settledFor(memberId, told) && actions.kickMember(memberId);
    const clearSeat = (seat: Seat, told?: boolean): boolean =>
      settledFor(r.mirror?.seats[seat], told) && actions.clearSeat(seat);

    /** The host just lost this game by leaving it or by sending me out. */
    const wonByTheirLeaving = () => {
      const room = r.mirror;
      const result = room?.phase === 'ended' ? latestResult(room) : null;
      return !!room && !!result && result.reason === 'resigned' && result.winner !== 'DRAW' &&
        result.players[result.winner].memberId === r.memberId &&
        room.sentAt - result.endedAt < 1_000 && performance.now() - r.fullStateAt < 3_000;
    };

    /**
     * The browser's login changed after this player joined (another tab signed
     * in as someone else, the session expired), or their profile arrived late. Between games, the host updates
     * its own entry in the room it runs, and a member says HELLO again
     * with the resume token so the room, the seat tickets and the submitted
     * result all name the same account. During a game the seat's identity must
     * not move; requestTickets warns instead.
     */
    const refreshIdentity = () => {
      const current = userRef.current;
      if (r.role === 'host' && r.engine) {
        if (shouldReannounce(r.engine.room, r.memberId, current)) hostApply(refreshHostProfile(r.engine, profileClaim(current), Date.now()), null);
        return;
      }
      if (r.role !== 'member' || r.terminal || !r.welcomed || !r.hostConn?.open) return;
      if (!shouldReannounce(r.mirror, r.memberId, current)) {
        // Identity agrees (or a game is on): forget the earlier attempt.
        if (!r.mirror || !GAME_PHASES.includes(r.mirror.phase)) r.identityAttemptUid = null;
        return;
      }
      if (r.identityAttemptUid === current?.uid) return;
      r.identityAttemptUid = current?.uid ?? null;
      connectToHost();
    };

    return {
      r,
      actions: { ...actions, becomeViewer, kickMember, clearSeat, claimDisconnectWin },
      refreshIdentity,
      claimLostHostWin,
      leaving,
      claimReady,
       createRoom: lifecycle.createRoom,
       joinRoom: lifecycle.joinRoom,
       leaveRoom,
       reset: lifecycle.reset,
       resumeFromUrl: lifecycle.resumeFromUrl,
       processResults: ratings.processResults,
       requestTickets: ratings.requestTickets,
       dispose: lifecycle.dispose,
       onPageHide: lifecycle.onPageHide,
       nudge: lifecycle.nudge,
    };
  }, []);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') core.nudge(false);
    };
    window.addEventListener('pagehide', core.onPageHide);
    const onOnline = () => core.nudge(true);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('pagehide', core.onPageHide);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
      core.dispose();
    };
  }, [core]);

  // Results and seat tickets follow the mirror and the signed-in account.
  useEffect(() => {
    core.processResults();
    core.requestTickets();
  }, [core, state, user]);

  // The login changed under a member already in the room: announce the new one.
  const ratingKnown = user?.elo !== undefined;
  useEffect(() => {
    core.refreshIdentity();
  }, [core, state?.phase, user?.uid, ratingKnown]);

  // A few frames a second while anything on screen counts down.
  const needsFrames =
    status === 'host_lost' ||
    (state !== null &&
      (state.phase === 'countdown' || state.phase === 'playing' || state.members.some((m) => !m.connected)));
  useEffect(() => {
    if (!needsFrames) return;
    const timer = setInterval(() => setFrame((f) => (f + 1) % 1_000_000), TICK_MS);
    return () => clearInterval(timer);
  }, [needsFrames]);

  const mySeat = state && memberId ? seatOf(state, memberId) : null;
  // Asked again on every frame: with the other player away it changes with time alone.
  const leaving = core.leaving();

  const {
    clocksNow,
    countdownSecondsLeft,
    graceSecondsLeft,
    hostNow,
    hostGraceSecondsLeft,
  } = useRoomTiming(core.r, state, hostLostSince, HOST_LOST_GIVE_UP_MS);
  const hostClaimSecondsLeft = hostLostSince === null ? null : Math.max(0, Math.ceil((CLAIM_DISCONNECT_WIN_MS - (Date.now() - hostLostSince - core.r.hostLostHeldMs)) / 1000));

  const dismissTease = useCallback(() => setTease(null), []);
  const dismissSeatOpened = useCallback(() => setSeatOpened(null), []);
  const clearError = useCallback(() => setError(null), []);

  // The browser tests drive rooms through this handle. It never ships.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const w = window as unknown as { __caro?: Record<string, unknown> };
    w.__caro = {
      ...w.__caro,
      get: () => ({
        status,
        closedReason,
        memberId: core.r.memberId,
        mySeat: core.r.mirror ? seatOf(core.r.mirror, core.r.memberId) : null,
        state: core.r.mirror,
        chatMessages,
        connectAttempts: core.r.connectAttempts,
        lastRejected: core.r.lastRejected,
        ratingNotes,
      }),
      act: {
        ...core.actions,
        createRoom: core.createRoom,
        joinRoom: core.joinRoom,
        leaveRoom: core.leaveRoom,
        claimLostHostWin: core.claimLostHostWin,
      },
    };
  });

  return {
    status,
    roomId,
    isHost,
    memberId,
    mySeat,
    state,
    chatMessages,
    chatSeen,
    error,
    closedReason,
    pendingMove,
    hostGraceSecondsLeft,
    hostClaimSecondsLeft,
    ownOffline,
    /** False while it is not known whether this device is online; no win can be claimed then, however long the wait was. */
    claimReady: core.claimReady(),
    leaving,
    leaveCounts: leaving === 'loses',
    hostNow,
    countdownSecondsLeft,
    teaseNotice: tease,
    seatOpened,
    ratingNotes,
    seatNotice: state?.game ? (seatNotices[state.game.id] ?? null) : null,
    clocksNow,
    graceSecondsLeft,
    dismissTease,
    dismissSeatOpened,
    clearError,
    createRoom: core.createRoom,
    joinRoom: core.joinRoom,
    leaveRoom: core.leaveRoom,
    claimLostHostWin: core.claimLostHostWin,
    reset: core.reset,
    resumeFromUrl: core.resumeFromUrl,
    ...core.actions,
  };
};

export type RoomApi = ReturnType<typeof useRoom>;
