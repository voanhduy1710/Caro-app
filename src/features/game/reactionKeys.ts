/**
 * The eight quick reactions a chat line can get, like a messenger's. Pure data, so the room protocol and engine can use it
 * without pulling in any UI. chatReactions.ts maps each to its emote gif.
 */
export const REACTION_KEYS = ['love', 'tongue', 'worried', 'cry', 'rofl', 'eyeroll', 'party', 'like'] as const;
export type ReactionKey = (typeof REACTION_KEYS)[number];

export const isReactionKey = (value: unknown): value is ReactionKey =>
  typeof value === 'string' && (REACTION_KEYS as readonly string[]).includes(value);

/** Who reacted how to one message, by member id. One reaction per member. */
export type ChatReactions = Record<string, { name: string; key: ReactionKey }>;

/** Returns the reactions with this member's reaction set, changed or (null) removed. */
export const withReaction = (
  reactions: ChatReactions | undefined,
  memberId: string,
  name: string,
  key: ReactionKey | null,
): ChatReactions | undefined => {
  const next: ChatReactions = { ...(reactions ?? {}) };
  if (key) next[memberId] = { name, key };
  else delete next[memberId];
  return Object.keys(next).length ? next : undefined;
};
