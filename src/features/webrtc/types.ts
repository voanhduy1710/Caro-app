import type { ChatReactions } from '../game/reactionKeys';

/** A line in a room's chat. The room host stamps who sent it and when. */
/** What a reply shows of the message it answers. */
export interface ChatQuote {
  id: string;
  senderId?: string;
  sender: string;
  /** Cut short; the whole message is in the feed. */
  text: string;
  hasImage: boolean;
}

export interface ChatMessage {
  id: string;
  /** Stable author id. Display names are not unique, so ownership is keyed on this. */
  senderId?: string;
  sender: string;
  text: string;
  image?: string;
  /** The sender's avatar as the room host saw it, for people no longer in the room. */
  senderAvatar?: string | null;
  timestamp: number;
  /** Locally generated notices (buzz) render as a centred system line. */
  system?: boolean;
  /** Who buzzed, on the system line a buzz leaves, so other views can word it their own way. */
  buzzFrom?: string;
  /** The message this one answers, when it is a reply. */
  replyTo?: ChatQuote;
  /** A live double-down offer, drawn as a card with answer buttons for the addressed player. */
  doubleDownOffer?: { canAnswer: boolean; movesLeft: number };
  /** Quick reactions (like, love, ...) by member id; one per member. */
  reactions?: ChatReactions;
}
