import { CHAT_EMOTES, emoteSrc } from './chatEmotes';
import type { ChatEmote } from './chatEmotes';
import { reactionKeysOf, REACTION_KEYS } from './reactionKeys';
import type { ChatReactions, ReactionKey } from './reactionKeys';

export { REACTION_KEYS };
export type { ReactionKey };

/** Each reaction is drawn with an emote gif the chat already has. */
const REACTION_FILES: Record<ReactionKey, string> = {
  love: '8.gif',
  tongue: '10.gif',
  worried: '17.gif',
  cry: '20.gif',
  rofl: '24.gif',
  eyeroll: '35.gif',
  party: '42.gif',
  like: '59.gif',
};

const emoteFor = (key: ReactionKey): ChatEmote =>
  CHAT_EMOTES.find((emote) => emote.file === REACTION_FILES[key]) ?? CHAT_EMOTES[0];

export const reactionSrc = (key: ReactionKey): string => emoteSrc(emoteFor(key));
export const reactionLabel = (key: ReactionKey): string => emoteFor(key).label;

/** Reaction kinds on a message, most used first, with who picked each. */
export const summarizeReactions = (reactions: ChatReactions | undefined) => {
  const groups = new Map<ReactionKey, string[]>();
  for (const entry of Object.values(reactions ?? {})) {
    for (const key of reactionKeysOf(entry)) groups.set(key, [...(groups.get(key) ?? []), entry.name]);
  }
  return [...groups.entries()]
    .sort((a, b) => b[1].length - a[1].length || REACTION_KEYS.indexOf(a[0]) - REACTION_KEYS.indexOf(b[0]))
    .map(([key, names]) => ({ key, names }));
};

/** Space a bubble keeps below itself so the strip stays off the next line. */
export const reactionRoom = (reactions: ChatReactions | undefined, canReact: boolean): string =>
  reactions ? 'mb-5' : canReact ? 'mb-3' : '';
