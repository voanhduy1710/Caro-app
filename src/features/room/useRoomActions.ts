import { withReaction } from '../game/reactionKeys';
import type { ReactionKey } from '../game/reactionKeys';
import type { RoomSettings } from '../settings/types';
import type { ChatMessage } from '../webrtc/types';
import { CHAT_IMAGE_MAX, CHAT_QUOTE_MAX, CHAT_TEXT_MAX, cryptoEnv, seatOf } from './roomEngine';
import { cutToCodePoints } from './protocol';
import type { RoomState } from './roomEngine';
import type { Intent, MoveCorner, Seat } from './protocol';
import { noteRequestedMove, noteResigned } from './ratingCheck';
import { shrinkImage } from './useRoomUtilities';

interface RoomActionState {
  mirror: RoomState | null;
  memberId: string | null;
  lastChatEcho: string | null;
  lastSeenSent: string | null;
}

interface CreateRoomActionsOptions {
  state: RoomActionState;
  sendIntent: (intent: Intent) => boolean;
  appendChat: (message: ChatMessage) => void;
  notice: (text: string) => void;
  setPendingMove: (move: [number, number] | null) => void;
  setChatMessages: (update: (messages: ChatMessage[]) => ChatMessage[]) => void;
}

export const createRoomActions = ({ state, sendIntent, appendChat, notice, setPendingMove, setChatMessages }: CreateRoomActionsOptions) => {
  const gameId = () => state.mirror?.game?.id ?? null;
  return {
    takeSeat: (seat: Seat) => sendIntent({ type: 'TAKE_SEAT', payload: { seat } }),
    becomeViewer: () => sendIntent({ type: 'LEAVE_SEAT', payload: {} }),
    ping: (row: number, col: number) => {
      const room = state.mirror;
      const game = room?.game;
      if (!room || !game || room.phase !== 'playing' || game.settings.playerMode !== 'oneVsOneVsOne' || !seatOf(room, state.memberId)) return false;
      return sendIntent({ type: 'BOARD_PING', payload: { gameId: game.id, row, col } });
    },
    clearPing: () => {
      const room = state.mirror;
      const game = room?.game;
      if (!room || !game || game.settings.playerMode !== 'oneVsOneVsOne' || !seatOf(room, state.memberId)) return false;
      return sendIntent({ type: 'BOARD_PING_CLEAR', payload: { gameId: game.id } });
    },
    clearSeat: (seat: Seat) => sendIntent({ type: 'CLEAR_SEAT', payload: { seat } }),
    kickMember: (memberId: string) => sendIntent({ type: 'KICK_MEMBER', payload: { memberId } }),
    move: (row: number, col: number, corner?: MoveCorner) => {
      const room = state.mirror;
      const game = room?.game;
      if (!room || !game || room.phase !== 'playing' || seatOf(room, state.memberId) !== game.turn) return false;
      const number = game.moves.length;
      if (state.memberId) noteRequestedMove(game.id, state.memberId, number, row, col);
      setPendingMove([row, col]);
      // An absent corner is left out, not sent as undefined: the wire encoding turns undefined into null.
      const sent = sendIntent({ type: 'MOVE', payload: { gameId: game.id, n: number, row, col, ...(corner ? { corner } : {}) } });
      if (!sent) setPendingMove(null);
      return sent;
    },
    requestUndo: () => { const id = gameId(); return id ? sendIntent({ type: 'UNDO_REQUEST', payload: { gameId: id } }) : false; },
    answerUndo: (accept: boolean) => { const id = gameId(); return id ? sendIntent({ type: 'UNDO_ANSWER', payload: { gameId: id, accept } }) : false; },
    offerDoubleDown: () => { const id = gameId(); return id ? sendIntent({ type: 'DOUBLE_DOWN_OFFER', payload: { gameId: id } }) : false; },
    answerDoubleDown: (accept: boolean) => { const id = gameId(); return id ? sendIntent({ type: 'DOUBLE_DOWN_ANSWER', payload: { gameId: id, accept } }) : false; },
    offerRematch: () => { const id = gameId(); return id ? sendIntent({ type: 'REMATCH_OFFER', payload: { gameId: id } }) : false; },
    answerRematch: (accept: boolean) => { const id = gameId(); return id ? sendIntent({ type: 'REMATCH_ANSWER', payload: { gameId: id, accept } }) : false; },
    resign: () => { const id = gameId(); if (!id) return false; if (state.memberId) noteResigned(id, state.memberId, state.mirror?.game?.moves.length ?? 0); return sendIntent({ type: 'RESIGN', payload: { gameId: id } }); },
    claimDisconnectWin: () => { const id = gameId(); return id ? sendIntent({ type: 'CLAIM_DISCONNECT_WIN', payload: { gameId: id } }) : false; },
    discardGame: () => { const id = gameId(); return id ? sendIntent({ type: 'DISCARD_GAME', payload: { gameId: id } }) : false; },
    updateSettings: (settings: RoomSettings) => sendIntent({ type: 'UPDATE_SETTINGS', payload: { settings } }),
    chooseFirstMove: (choice: 'rock' | 'paper' | 'scissors') => { const id = gameId(); return id ? sendIntent({ type: 'FIRST_MOVE_CHOICE', payload: { gameId: id, choice } }) : false; },
    callCoin: (call: 'X' | 'O') => { const id = gameId(); return id ? sendIntent({ type: 'COIN_CALL', payload: { gameId: id, call } }) : false; },
    buzz: () => sendIntent({ type: 'BUZZ', payload: {} }),
    tease: (targetMemberId: string) => sendIntent({ type: 'TEASE', payload: { targetMemberId } }),
    /**
     * Tells the room a seated player has read up to this message. Viewers'
     * reading is not reported. A chat room has no seats, so there everyone's is.
     */
    markChatSeen: (messageId: string) => {
      if (messageId === state.lastSeenSent || !state.mirror) return false;
      if (state.mirror.mode !== 'chat' && !seatOf(state.mirror, state.memberId)) return false;
      const sent = sendIntent({ type: 'CHAT_SEEN', payload: { messageId } });
      if (sent) state.lastSeenSent = messageId;
      return sent;
    },
    /** Adds (`on`) or takes back one of this member's quick reactions to a chat line. */
    reactToChat: (messageId: string, reaction: ReactionKey, on = true) => {
      const me = state.memberId;
      if (!me) return false;
      const member = state.mirror?.members.find((candidate) => candidate.id === me);
      let before: ChatMessage['reactions'];
      setChatMessages((messages) => messages.map((message) => {
        if (message.id !== messageId) return message;
        before = message.reactions;
        return { ...message, reactions: withReaction(message.reactions, me, member?.profile.name ?? 'You', reaction, on) };
      }));
      if (!sendIntent({ type: 'CHAT_REACT', payload: { messageId, reaction, on } })) {
        setChatMessages((messages) => messages.map((message) => (message.id === messageId ? { ...message, reactions: before } : message)));
        notice('Not connected to the room right now.');
        return false;
      }
      return true;
    },
    sendChat: async (text: string, image?: string, replyTo?: ChatMessage) => {
      const trimmed = text.trim();
      if (!trimmed && !image) return;
      if (Array.from(trimmed).length > CHAT_TEXT_MAX) { notice(`That message is too long. Keep it under ${CHAT_TEXT_MAX} characters.`); return; }
      const picture = image ? await shrinkImage(image, CHAT_IMAGE_MAX) : undefined;
      if (image && !picture) { notice('That image is too large to send. Try a smaller screenshot.'); return; }
      const id = cryptoEnv.randomId(10);
      const member = state.mirror?.members.find((candidate) => candidate.id === state.memberId);
      const quote = replyTo && !replyTo.system ? { id: replyTo.id, senderId: replyTo.senderId, sender: replyTo.sender, text: cutToCodePoints(replyTo.text, CHAT_QUOTE_MAX), hasImage: Boolean(replyTo.image) } : undefined;
      const echo: ChatMessage = { id, senderId: state.memberId ?? undefined, sender: member?.profile.name ?? 'You', senderAvatar: member?.profile.avatar ?? null, text: trimmed, ...(picture ? { image: picture } : {}), ...(quote ? { replyTo: quote } : {}), timestamp: Date.now() };
      state.lastChatEcho = id;
      appendChat(echo);
      if (!sendIntent({ type: 'CHAT', payload: { id, text: trimmed, ...(picture ? { image: picture } : {}), ...(quote ? { replyTo: quote.id } : {}) } })) {
        setChatMessages((messages) => messages.filter((message) => message.id !== id));
        notice('Not connected to the room right now.');
      }
    },
  };
};
