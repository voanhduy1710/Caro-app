/**
 * The eight quick reactions a chat line can get, like a messenger's. Pure
 * data, so the room protocol and engine can use it without pulling in any UI.
 * chatReactions.ts maps each to its emote gif.
 */
export const REACTION_KEYS = ['love', 'tongue', 'worried', 'cry', 'rofl', 'eyeroll', 'party', 'like'] as const;
export type ReactionKey = (typeof REACTION_KEYS)[number];

export const isReactionKey = (value: unknown): value is ReactionKey =>
  typeof value === 'string' && (REACTION_KEYS as readonly string[]).includes(value);

/**
 * Who reacted how to one message, by member id. A member may give several
 * kinds at once. `key` is the single reaction an earlier build stored.
 */
export type ChatReactions = Record<string, { name: string; keys?: ReactionKey[]; key?: ReactionKey }>;

/** The reaction kinds one member gave, in the order given. */
export const reactionKeysOf = (entry: ChatReactions[string] | undefined): ReactionKey[] => {
  if (!entry) return [];
  const keys = Array.isArray(entry.keys) ? entry.keys : entry.key ? [entry.key] : [];
  return keys.filter((key, index) => isReactionKey(key) && keys.indexOf(key) === index);
};

/**
 * Returns the reactions with one of this member's kinds added (`on`) or
 * taken away. A null key takes all of theirs away.
 */
export const withReaction = (
  reactions: ChatReactions | undefined,
  memberId: string,
  name: string,
  key: ReactionKey | null,
  on = true,
): ChatReactions | undefined => {
  const current = reactionKeysOf(reactions?.[memberId]);
  let keys: ReactionKey[];
  if (key === null) keys = [];
  else if (on) keys = current.includes(key) ? current : [...current, key];
  else keys = current.filter((k) => k !== key);
  const next: ChatReactions = { ...(reactions ?? {}) };
  if (keys.length) next[memberId] = { name, keys };
  else delete next[memberId];
  return Object.keys(next).length ? next : undefined;
};
