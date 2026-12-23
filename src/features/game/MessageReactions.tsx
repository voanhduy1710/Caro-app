import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ThumbsUp } from 'lucide-react';
import type { ChatMessage } from '../webrtc/types';
import { useT } from '../i18n/language';
import { REACTION_KEYS, reactionLabel, reactionSrc, summarizeReactions } from './chatReactions';
import type { ReactionKey } from './chatReactions';
import { reactionKeysOf } from './reactionKeys';

export interface MessageReactionsProps {
  message: ChatMessage;
  /** Whether the line is this reader's own (drawn on the right). */
  mine: boolean;
  /** This reader's member id, to know which reaction is theirs. */
  selfId: string | null | undefined;
  /** Sets (null: takes back) this reader's reaction. Without it the line only shows reactions. */
  onReact?: (message: ChatMessage, key: ReactionKey, on: boolean) => void;
  /** Orca style draws flatter chips. */
  orca?: boolean;
}

const HOVER_CLOSE_MS = 220;
const canHover = () => typeof window !== 'undefined' && window.matchMedia?.('(hover: hover)').matches;

/**
 * A messenger-style reaction strip on a chat bubble's bottom corner: the
 * reactions it has so far (most used first, with a count), and a like button
 * that likes with a click and, on hover or tap, opens the eight reactions.
 * It is the bubble's last child and hangs over its bottom edge: it adds no
 * height, but a short bubble widens to hold it, so it never leaves the column.
 * The bubble leaves room below with `reactionRoom`.
 */
export const MessageReactions: React.FC<MessageReactionsProps> = ({ message, mine, selfId, onReact, orca = false }) => {
  const t = useT();
  const [open, setOpen] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  /** Sideways nudge that keeps the bar inside the chat column. */
  const [shift, setShift] = useState(0);

  // A narrow chat column (Orca's side panel, a phone) would cut the bar off.
  useLayoutEffect(() => {
    if (!open) { setShift(0); return; }
    const bar = barRef.current;
    const column = bar?.closest('.chat-message-list') as HTMLElement | null;
    if (!bar || !column) return;
    const b = bar.getBoundingClientRect();
    const c = column.getBoundingClientRect();
    const pad = 4;
    const left = b.left - shift;
    const right = b.right - shift;
    if (right > c.right - pad) setShift(Math.max(c.left + pad - left, c.right - pad - right));
    else if (left < c.left + pad) setShift(c.left + pad - left);
    else setShift(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const groups = summarizeReactions(message.reactions);
  const myKeys = selfId ? reactionKeysOf(message.reactions?.[selfId]) : [];
  const total = groups.reduce((sum, group) => sum + group.names.length, 0);

  useEffect(() => () => { if (closeTimer.current) clearTimeout(closeTimer.current); }, []);

  // A tap outside closes the bar on a touch screen.
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!onReact && total === 0) return null;

  const show = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    setOpen(true);
  };
  const hideSoon = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpen(false), HOVER_CLOSE_MS);
  };
  /** Adds a kind this reader has not given yet, or takes back one they have. */
  const toggle = (key: ReactionKey) => {
    setOpen(false);
    onReact?.(message, key, !myKeys.includes(key));
  };

  const chip = orca
    ? 'border border-line bg-surface shadow-e1'
    : 'border border-line bg-surface shadow-sm';
  const who = groups.map((group) => `${reactionLabel(group.key)}: ${group.names.join(', ')}`).join('\n');

  return (
    <div
      ref={rootRef}
      className={`relative z-10 -mx-2 -mb-7 flex w-fit items-center gap-1 ${mine ? 'flex-row-reverse' : 'ml-auto'}`}
    >
      {total > 0 && (
        <span
          role="img"
          title={who}
          aria-label={`${t('game.reactions')}: ${who.replace(/\n/g, '; ')}`}
          className={`flex h-7 shrink-0 items-center gap-1 rounded-full px-1.5 text-[13px] font-semibold tabular-nums text-muted ${chip}`}
        >
          {groups.slice(0, 3).map((group) => (
            <img key={group.key} src={reactionSrc(group.key)} alt="" draggable={false} className="h-[22px] w-auto max-w-none shrink-0 select-none" />
          ))}
          {total > 1 && <span className="pr-0.5">{total}</span>}
        </span>
      )}
      {onReact && (
        <div className="relative" onMouseEnter={() => canHover() && show()} onMouseLeave={() => canHover() && hideSoon()}>
          <button
            type="button"
            title={t('game.react')}
            aria-label={t('game.reactToAria', { name: message.sender })}
            aria-expanded={open}
            onClick={() => {
              // Touch has no hover: the first tap opens the bar.
              if (!canHover() && !open) return show();
              toggle('like');
            }}
            className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-full ${chip} transition ${
              open ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-70'
            }`}
          >
            <ThumbsUp size={16} strokeWidth={2} className="text-muted" aria-hidden="true" />
          </button>
          {open && (
            <div
              ref={barRef}
              role="menu"
              style={shift ? { translate: `${shift}px 0` } : undefined}
              aria-label={t('game.react')}
              className={`absolute bottom-full mb-1.5 flex items-center gap-0.5 rounded-full px-1.5 py-1 animate-pop-in ${chip} ${mine ? 'right-0' : 'left-0'}`}
            >
              {REACTION_KEYS.map((key) => (
                <button
                  key={key}
                  type="button"
                  role="menuitemcheckbox"
                  title={reactionLabel(key)}
                  aria-label={myKeys.includes(key) ? `${t('game.removeReaction')}: ${reactionLabel(key)}` : reactionLabel(key)}
                  aria-checked={myKeys.includes(key)}
                  onClick={() => toggle(key)}
                  className={`flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full transition-transform hover:scale-125 focus-visible:scale-125 ${myKeys.includes(key) ? 'bg-surface-2 ring-1 ring-line-strong' : ''}`}
                >
                  <img src={reactionSrc(key)} alt="" draggable={false} className="h-[22px] w-[22px] select-none object-contain" />
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
