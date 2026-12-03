import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { motion, useReducedMotion } from "motion/react";
import * as Popover from "@radix-ui/react-popover";
import { CopySimple, Plus, Quotes, Smiley, X } from "@phosphor-icons/react";
import { SmartTooltip } from "../ui/SmartTooltip";
import { ViewportOverlayPortal } from "../ui/ViewportOverlayHost";
import { Z_LAYERS } from "../ui/zLayers";
import { cssZoomOf } from "../../lib/webZoom";
import { cn } from "../ui/cn";
import { capitalizeWord } from "../shared/ModelPicker/modelFacts";
import {
  CHAT_REACTION_MEANINGS,
  CHAT_REACTION_MORE_EMOJIS,
  CHAT_REACTION_QUICK_EMOJIS,
  CTO_REACTION_MEANINGS,
  type ChatAssistantPartReaction,
  type ChatReactionEmoji,
  type ChatReactionPart,
  type CtoReactionEmoji,
} from "../../../shared/types/chat";

export type AgentChatReactHandler = (
  targetKey: string,
  emoji: ChatReactionEmoji | null,
  part?: ChatReactionPart | null,
) => Promise<void>;

const REACTION_POP = { type: "spring", stiffness: 560, damping: 24 } as const;

function clipPartQuote(quote: string, max = 38): string {
  const flat = quote.replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : flat;
}

/**
 * The CTO's reaction on the person's bubble, the way a tapback sits: a round
 * chip on the bubble's top outer corner, cut out of it by a ring in the
 * chat's own colour. Absolute, inside the bubble's height, so landing moves
 * nothing. Keyed on the emoji, so a newer reaction pops in again.
 */
export function UserMessageReaction({ emoji, by }: { emoji: CtoReactionEmoji; by: string }) {
  const reduceMotion = useReducedMotion();
  return (
    <div data-ade-find-skip="" className="absolute -left-[calc(var(--chat-font-size)*20/14)] top-0 z-10">
      <SmartTooltip forceEnabled side="top" content={{ label: `${by} reacted ${emoji}`, description: capitalizeWord(CTO_REACTION_MEANINGS[emoji]) }}>
        <motion.span
          key={emoji}
          data-testid="chat-user-message-reaction"
          role="img"
          aria-label={`${by} reacted: ${CTO_REACTION_MEANINGS[emoji]}`}
          className="flex size-[calc(var(--chat-font-size)*28/14)] select-none items-center justify-center rounded-full border border-fg/[0.12] bg-(--chat-canvas-bg) text-[length:calc(var(--chat-font-size)*14/14)] leading-none shadow-[0_0_0_3px_var(--chat-canvas-bg)]"
          initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.4 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={reduceMotion ? { duration: 0.12 } : REACTION_POP}
        >
          {emoji}
        </motion.span>
      </SmartTooltip>
    </div>
  );
}

export type AssistantReplyReaction = {
  targetKey: string;
  current: ChatReactionEmoji | null;
  partReactions?: readonly ChatAssistantPartReaction[];
  /** Message text used to re-match inline part reactions if the body updates. */
  messageText?: string;
  /** Absent where the person cannot react (an archived chat): chips only. */
  onReact?: AgentChatReactHandler;
};

const REACTION_CHIP_CLASS =
  "pointer-events-auto inline-flex h-[22px] select-none items-center gap-1 rounded-full border border-accent/35 bg-accent/12 px-2 text-[12px] leading-none opacity-100";

function normalizeBlockText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().toLowerCase();
}

/** Extracts visible prose text from a block element without cloning DOM nodes, skipping injected chips and buttons. */
function collectVisibleText(node: Node, out: string[]): void {
  if (node.nodeType === Node.TEXT_NODE) {
    if (node.nodeValue) out.push(node.nodeValue);
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const el = node as HTMLElement;
  if (el.tagName === "BUTTON" || el.hasAttribute("data-chat-inline-part-reactions")) return;
  for (let child = el.firstChild; child; child = child.nextSibling) {
    collectVisibleText(child, out);
  }
}

function blockVisibleText(el: HTMLElement): string {
  const parts: string[] = [];
  collectVisibleText(el, parts);
  return normalizeBlockText(parts.join(""));
}

type InlinePartHost = {
  host: HTMLDivElement;
  entries: ChatAssistantPartReaction[];
};

/**
 * Matches each part reaction to the paragraph, list item, or block it belongs
 * to inside `.ade-prose-themed`, inserting a lightweight portal host directly
 * under that block (left-aligned with its text). Any part whose quote can no
 * longer be found in the message is returned in `unmatched` so it falls back
 * to the whole-message reaction row below the message's last line.
 */
function attachInlinePartReactionHosts(
  proseRoot: HTMLElement,
  partReactions: readonly ChatAssistantPartReaction[],
): { hosts: InlinePartHost[]; unmatched: ChatAssistantPartReaction[]; cleanup: () => void } {
  const rawCandidates = Array.from(
    proseRoot.querySelectorAll<HTMLElement>("li, p, h1, h2, h3, h4, h5, h6, pre, table, blockquote"),
  );
  const candidates: Array<{ el: HTMLElement; attachTarget: HTMLElement; isListItem: boolean; text: string }> = [];
  for (const el of rawCandidates) {
    if (el.closest("[data-chat-inline-part-reactions]")) continue;
    // Let the enclosing `<li>` own chips for list items so the chip aligns with the item text.
    if (el.tagName === "P" && el.closest("li")) continue;
    // Prefer leaf paragraphs inside a blockquote over the outer blockquote container.
    if (el.tagName === "BLOCKQUOTE" && el.querySelector("p")) continue;
    const text = blockVisibleText(el);
    if (!text) continue;
    let attachTarget = el;
    if (el.tagName === "PRE") {
      attachTarget = (el.closest(".ade-code-block") as HTMLElement | null) ?? el;
    } else if (el.tagName === "TABLE") {
      attachTarget = (el.closest(".chat-table-scroll")?.parentElement as HTMLElement | null) ?? el;
    }
    candidates.push({ el, attachTarget, isListItem: el.tagName === "LI", text });
  }

  const hostByTarget = new Map<HTMLElement, InlinePartHost>();
  const createdHosts: HTMLDivElement[] = [];
  const unmatched: ChatAssistantPartReaction[] = [];

  type Candidate = (typeof candidates)[number];
  const findBestCandidate = (predicate: (c: Candidate) => boolean): Candidate | undefined => {
    const matches = candidates.filter(predicate);
    if (matches.length <= 1) return matches[0];
    // Prefer an innermost match (one that contains no other matching candidate)
    // so a reaction on a nested sub-bullet attaches to the sub-bullet `<li>`,
    // not its parent `<li>`.
    const innermost = matches.filter((m) => !matches.some((other) => other !== m && m.el.contains(other.el)));
    const pool = innermost.length > 0 ? innermost : matches;
    // Among siblings, prefer the tightest text match.
    let best = pool[0]!;
    for (let i = 1; i < pool.length; i += 1) {
      if (pool[i]!.text.length < best.text.length) best = pool[i]!;
    }
    return best;
  };

  for (const entry of partReactions) {
    const rawQuote = entry.quote.trim();
    const isClipped = rawQuote.endsWith("…");
    const strippedQuote = isClipped ? rawQuote.slice(0, -1).trimEnd() : rawQuote;
    const needle = normalizeBlockText(strippedQuote);
    if (!needle) {
      unmatched.push(entry);
      continue;
    }
    let matched = findBestCandidate((c) => c.text === needle)
      ?? findBestCandidate((c) => c.text.includes(needle));
    if (!matched) {
      // Multi-block selection: anchor to the last block containing the tail of the selection.
      const lines = strippedQuote
        .split(/\r?\n/)
        .map((line) => normalizeBlockText(line))
        .filter((line) => line.length >= 6);
      const tail = lines[lines.length - 1] ?? (needle.length >= 24 ? needle.slice(-24) : "");
      if (tail) {
        matched = findBestCandidate((c) => c.text.includes(tail));
      }
    }
    if (!matched) {
      unmatched.push(entry);
      continue;
    }
    let bucket = hostByTarget.get(matched.attachTarget);
    if (!bucket) {
      const host = document.createElement("div");
      host.setAttribute("data-chat-inline-part-reactions", "");
      host.setAttribute("data-ade-find-skip", "");
      host.setAttribute("data-thread-comment-ignore", "");
      if (matched.isListItem) {
        const nestedList = Array.from(matched.attachTarget.children).find(
          (child) => child.tagName === "UL" || child.tagName === "OL",
        );
        if (nestedList) {
          matched.attachTarget.insertBefore(host, nestedList);
        } else {
          matched.attachTarget.appendChild(host);
        }
      } else {
        matched.attachTarget.insertAdjacentElement("afterend", host);
      }
      createdHosts.push(host);
      bucket = { host, entries: [] };
      hostByTarget.set(matched.attachTarget, bucket);
    }
    bucket.entries.push(entry);
  }

  return {
    hosts: Array.from(hostByTarget.values()),
    unmatched,
    cleanup: () => {
      for (const host of createdHosts) {
        host.remove();
      }
    },
  };
}

/**
 * Compact Slack-style reaction chip (emoji + 1, no repeated quote text).
 * Used identically for inline part reactions and whole-message reactions.
 * Clicking the chip removes it directly when `onRemove` is provided.
 */
function SlackReactionChip({
  emoji,
  partId,
  onRemove,
}: {
  emoji: ChatReactionEmoji;
  partId?: string;
  onRemove?: () => void;
}) {
  const reduceMotion = useReducedMotion();
  const meaning = capitalizeWord(CHAT_REACTION_MEANINGS[emoji]);
  const tooltip = onRemove
    ? { label: `You reacted ${emoji}`, description: `${meaning}. Click to remove.` }
    : { label: `You reacted ${emoji}`, description: meaning };

  if (!onRemove) {
    return (
      <SmartTooltip forceEnabled side="top" content={tooltip}>
        <span
          data-testid={partId ? "chat-assistant-part-reaction" : "chat-assistant-message-reaction"}
          data-part-id={partId}
          role="img"
          aria-label={`You reacted: ${CHAT_REACTION_MEANINGS[emoji]}`}
          className={cn(REACTION_CHIP_CLASS, "cursor-default")}
        >
          <span aria-hidden>{emoji}</span>
          <span aria-hidden className="font-sans text-[10px] font-medium text-fg/65">1</span>
        </span>
      </SmartTooltip>
    );
  }

  return (
    <SmartTooltip forceEnabled side="top" content={tooltip}>
      <motion.button
        key={`${partId ?? "whole"}:${emoji}`}
        type="button"
        data-testid={partId ? "chat-assistant-part-reaction" : "chat-assistant-message-reaction"}
        data-part-id={partId}
        aria-label={`Remove ${emoji} reaction`}
        onClick={onRemove}
        className={cn(
          REACTION_CHIP_CLASS,
          "cursor-pointer transition-colors hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/50",
        )}
        initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.7 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={reduceMotion ? { duration: 0.12 } : REACTION_POP}
      >
        <span aria-hidden>{emoji}</span>
        <span aria-hidden className="font-sans text-[10px] font-medium text-fg/65">1</span>
      </motion.button>
    </SmartTooltip>
  );
}

/**
 * Renders an assistant reply's reactions and its separate floating hover row
 * (timestamp, Copy, and Smiley picker).
 *
 * - Per-part reactions attach directly under the paragraph, list item, or block
 *   they belong to (left-aligned with its text, no repeated quote text).
 * - Whole-message reactions (and any part reaction whose quote can no longer be
 *   found in the message) sit in a dedicated always-visible row directly under
 *   the message's last line — never mixed into the hover row with time & Copy.
 * - Clicking any reaction chip removes it immediately.
 * - Messages with no reactions mount zero DOM-matching work and render only the
 *   floating hover footer (`prose.nextElementSibling === assistant-text-hover-footer`).
 */
export function AssistantReplyFooter({
  className,
  floating = false,
  hoverActions,
  reaction,
}: {
  className: string;
  /** True when floated below the text row via `top-full`. */
  floating?: boolean;
  hoverActions: ReactNode;
  reaction: AssistantReplyReaction | null;
}) {
  const current = reaction?.current ?? null;
  const partReactions = reaction?.partReactions;
  const onReact = reaction?.onReact;
  const targetKey = reaction?.targetKey ?? "";
  const messageText = reaction?.messageText ?? "";

  const footerRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [showMore, setShowMore] = useState(false);
  // `undefined` = settled; `null` = optimistic undo; emoji = optimistic set.
  const [pendingWhole, setPendingWhole] = useState<ChatReactionEmoji | null | undefined>(undefined);
  const [removedPartIds, setRemovedPartIds] = useState<ReadonlySet<string>>(() => new Set());
  const [inlineHosts, setInlineHosts] = useState<InlinePartHost[]>([]);
  const [unmatchedParts, setUnmatchedParts] = useState<ChatAssistantPartReaction[]>([]);

  useEffect(() => {
    if (pendingWhole !== undefined && current === pendingWhole) setPendingWhole(undefined);
  }, [current, pendingWhole]);

  // Clear optimistic removals once the authoritative transcript drops those ids.
  const livePartIdsKey = partReactions?.length
    ? partReactions.map((p) => `${p.id}:${p.emoji}`).join("|")
    : "";
  useEffect(() => {
    if (removedPartIds.size === 0) return;
    const liveIds = new Set(partReactions?.map((p) => p.id) ?? []);
    let changed = false;
    const next = new Set<string>();
    for (const id of removedPartIds) {
      if (liveIds.has(id)) next.add(id);
      else changed = true;
    }
    if (changed) setRemovedPartIds(next);
  }, [livePartIdsKey, partReactions, removedPartIds]);

  const visibleParts = useMemo(() => {
    if (!partReactions?.length) return [];
    if (removedPartIds.size === 0) return partReactions;
    return partReactions.filter((p) => !removedPartIds.has(p.id));
  }, [partReactions, removedPartIds]);

  const visiblePartsKey = visibleParts.length
    ? visibleParts.map((p) => `${p.id}:${p.emoji}`).join("|")
    : "";

  // Only inspect the DOM when this reply actually carries part reactions.
  useLayoutEffect(() => {
    if (visibleParts.length === 0) {
      setInlineHosts((prev) => (prev.length ? [] : prev));
      setUnmatchedParts((prev) => (prev.length ? [] : prev));
      return;
    }
    const proseRoot = footerRef.current?.parentElement?.querySelector<HTMLElement>(
      '[data-assistant-output="true"] .ade-prose-themed',
    );
    if (!proseRoot) {
      setInlineHosts([]);
      setUnmatchedParts([...visibleParts]);
      return;
    }
    const { hosts, unmatched, cleanup } = attachInlinePartReactionHosts(proseRoot, visibleParts);
    setInlineHosts(hosts);
    setUnmatchedParts(unmatched);
    return cleanup;
  }, [visiblePartsKey, messageText]);

  const handleOpenChange = useCallback((next: boolean) => {
    setOpen(next);
    if (!next) setShowMore(false);
  }, []);

  const shownWhole = pendingWhole === undefined ? current : pendingWhole;

  const pickWhole = useCallback((emoji: ChatReactionEmoji) => {
    if (!onReact) return;
    const next: ChatReactionEmoji | null = emoji === shownWhole ? null : emoji;
    handleOpenChange(false);
    setPendingWhole(next);
    onReact(targetKey, next).catch(() => setPendingWhole(undefined));
  }, [onReact, shownWhole, handleOpenChange, targetKey]);

  const removeWhole = useCallback(() => {
    if (!onReact) return;
    handleOpenChange(false);
    setPendingWhole(null);
    onReact(targetKey, null).catch(() => setPendingWhole(undefined));
  }, [onReact, handleOpenChange, targetKey]);

  const removePart = useCallback((entry: ChatAssistantPartReaction) => {
    if (!onReact) return;
    setRemovedPartIds((prev) => {
      const next = new Set(prev);
      next.add(entry.id);
      return next;
    });
    const part: ChatReactionPart = { id: entry.id, quote: entry.quote };
    onReact(targetKey, null, part).catch(() => {
      setRemovedPartIds((prev) => {
        const next = new Set(prev);
        next.delete(entry.id);
        return next;
      });
    });
  }, [onReact, targetKey]);

  const hasBottomChips = Boolean(shownWhole) || unmatchedParts.length > 0;

  const bottomReactionsBar = hasBottomChips ? (
    <div
      data-testid="chat-assistant-reactions-bar"
      data-ade-find-skip=""
      className="mt-1.5 flex flex-wrap items-center gap-1"
    >
      {shownWhole ? (
        <SlackReactionChip
          emoji={shownWhole}
          onRemove={onReact ? removeWhole : undefined}
        />
      ) : null}
      {unmatchedParts.map((entry) => (
        <SlackReactionChip
          key={entry.id}
          emoji={entry.emoji}
          partId={entry.id}
          onRemove={onReact ? () => removePart(entry) : undefined}
        />
      ))}
    </div>
  ) : null;

  const inlinePartPortals = inlineHosts.map(({ host, entries }, idx) =>
    createPortal(
      entries.map((entry) => (
        <SlackReactionChip
          key={entry.id}
          emoji={entry.emoji}
          partId={entry.id}
          onRemove={onReact ? () => removePart(entry) : undefined}
        />
      )),
      host,
      `inline-part-host-${idx}`,
    ),
  );

  if (!onReact) {
    return (
      <>
        {inlinePartPortals}
        {bottomReactionsBar}
        <div ref={footerRef} data-testid="assistant-text-hover-footer" className={className}>
          <HoverActions forceVisible={false}>{hoverActions}</HoverActions>
        </div>
      </>
    );
  }

  return (
    <>
      {inlinePartPortals}
      {bottomReactionsBar}
      <Popover.Root open={open} onOpenChange={handleOpenChange}>
        <div
          ref={footerRef}
          data-testid="assistant-text-hover-footer"
          className={cn(
            className,
            open && "pointer-events-auto opacity-100 z-30",
            floating && !open && "pt-0.5",
          )}
        >
          <HoverActions forceVisible={open}>
            {hoverActions}
            <Popover.Trigger asChild>
              <button
                type="button"
                data-testid="chat-assistant-message-react"
                aria-label="React"
                title="React"
                className="pointer-events-auto inline-flex h-5 w-5 items-center justify-center rounded text-fg/45 transition-colors hover:bg-fg/[0.06] hover:text-fg/80 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/45 data-[state=open]:text-fg/85"
              >
                <Smiley size={13} weight="regular" aria-hidden />
              </button>
            </Popover.Trigger>
          </HoverActions>
        </div>
        <Popover.Portal>
          <Popover.Content
            side="top"
            align="start"
            sideOffset={6}
            collisionPadding={8}
            onCloseAutoFocus={(event) => event.preventDefault()}
            style={{ zIndex: Z_LAYERS.contextMenu }}
            className={cn(
              "border border-fg/[0.12] bg-surface-overlay p-1.5 shadow-xl",
              showMore || shownWhole ? "rounded-2xl" : "rounded-full",
            )}
            data-testid="chat-reaction-picker"
          >
            <ReactionEmojiPalette
              current={shownWhole}
              showMore={showMore}
              onToggleMore={() => setShowMore((prev) => !prev)}
              onPick={pickWhole}
              onRemove={shownWhole ? removeWhole : undefined}
              header={shownWhole ? "Your reaction" : null}
            />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </>
  );
}

function HoverActions({ children, forceVisible }: { children: ReactNode; forceVisible: boolean }) {
  return (
    <div
      className={cn(
        "flex items-center gap-1 transition-opacity duration-150",
        forceVisible
          ? "opacity-100 pointer-events-auto"
          : "opacity-0 group-hover:opacity-100 focus-within:opacity-100",
      )}
    >
      {children}
    </div>
  );
}

/** Shared emoji palette: 8 quick reactions + expandable "+" grid with 16 more. */
export function ReactionEmojiPalette({
  current,
  showMore,
  onToggleMore,
  onPick,
  onRemove,
  header,
  compact = false,
}: {
  current: ChatReactionEmoji | null;
  showMore: boolean;
  onToggleMore: () => void;
  onPick: (emoji: ChatReactionEmoji) => void;
  onRemove?: () => void;
  header?: string | null;
  compact?: boolean;
}) {
  const reduceMotion = useReducedMotion();
  const btnSize = compact ? "size-7 text-[16px]" : "size-8 text-[18px]";
  return (
    <div className="flex flex-col gap-1">
      {header ? (
        <div className="flex items-center justify-between gap-2 px-2 pt-0.5 font-sans text-[11px] text-fg/55">
          <span className="truncate max-w-[240px]">{header}</span>
          {current && onRemove ? (
            <button
              type="button"
              data-testid="chat-reaction-remove"
              onClick={onRemove}
              className="inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-0.5 text-[10.5px] text-fg/55 transition-colors hover:bg-fg/[0.08] hover:text-fg/85"
            >
              <X size={10} weight="bold" aria-hidden />
              Remove
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="flex items-center gap-0.5">
        {CHAT_REACTION_QUICK_EMOJIS.map((emoji, index) => {
          const active = emoji === current;
          const meaning = capitalizeWord(CHAT_REACTION_MEANINGS[emoji]);
          return (
            <motion.button
              key={emoji}
              type="button"
              data-testid={`chat-reaction-option-${emoji}`}
              aria-label={active ? `${meaning} (click to remove)` : meaning}
              aria-pressed={active}
              title={active ? `${meaning} — click to remove` : meaning}
              onClick={() => onPick(emoji)}
              className={cn(
                "flex items-center justify-center rounded-full leading-none transition-[background-color,transform] duration-150 hover:scale-120 hover:bg-fg/[0.08] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/50",
                btnSize,
                active && "bg-accent/20 ring-1 ring-accent/45",
              )}
              initial={reduceMotion ? false : { opacity: 0, y: 3 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.12, delay: reduceMotion ? 0 : index * 0.01 }}
            >
              {emoji}
            </motion.button>
          );
        })}
        <button
          type="button"
          data-testid="chat-reaction-more"
          aria-label={showMore ? "Fewer emoji" : "More emoji"}
          aria-expanded={showMore}
          title={showMore ? "Fewer emoji" : "More emoji"}
          onClick={onToggleMore}
          className={cn(
            "flex items-center justify-center rounded-full text-fg/55 transition-colors hover:bg-fg/[0.08] hover:text-fg/85 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/50",
            compact ? "size-7" : "size-8",
            showMore && "bg-fg/[0.08] text-fg/85",
          )}
        >
          <Plus size={14} weight="bold" className={cn("transition-transform duration-150", showMore && "rotate-45")} aria-hidden />
        </button>
      </div>
      {showMore ? (
        <div
          data-testid="chat-reaction-more-grid"
          className="grid grid-cols-8 gap-0.5 border-t border-fg/[0.08] pt-1"
        >
          {CHAT_REACTION_MORE_EMOJIS.map((emoji) => {
            const active = emoji === current;
            const meaning = capitalizeWord(CHAT_REACTION_MEANINGS[emoji]);
            return (
              <button
                key={emoji}
                type="button"
                data-testid={`chat-reaction-option-${emoji}`}
                aria-label={active ? `${meaning} (click to remove)` : meaning}
                aria-pressed={active}
                title={active ? `${meaning} — click to remove` : meaning}
                onClick={() => onPick(emoji)}
                className={cn(
                  "flex items-center justify-center rounded-full leading-none transition-[background-color,transform] duration-150 hover:scale-120 hover:bg-fg/[0.08] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/50",
                  btnSize,
                  active && "bg-accent/20 ring-1 ring-accent/45",
                )}
              >
                {emoji}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export type ChatReactionMenuState = {
  targetKey: string;
  x: number;
  y: number;
  mode: "contextmenu" | "doubleclick";
  current: ChatReactionEmoji | null;
  part: ChatReactionPart | null;
  copyText: string;
  selectedText: string | null;
};

/**
 * Cursor-positioned quick reaction bar opened by right-clicking or
 * double-clicking a scout message on desktop/web. On right-click it also keeps
 * Copy and Quote ("Add to chat") right underneath so the native workflow stays intact.
 */
export function ChatReactionContextMenu({
  menu,
  onClose,
  onReact,
  onAddToChat,
}: {
  menu: ChatReactionMenuState | null;
  onClose: () => void;
  onReact: AgentChatReactHandler;
  onAddToChat?: (text: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [showMore, setShowMore] = useState(false);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    setShowMore(false);
  }, [menu?.targetKey, menu?.x, menu?.y]);

  useLayoutEffect(() => {
    if (!menu) {
      setCoords(null);
      return;
    }
    const zoom = cssZoomOf();
    const vw = (typeof window !== "undefined" ? window.innerWidth : 1280) / zoom;
    const vh = (typeof window !== "undefined" ? window.innerHeight : 800) / zoom;
    const mx = menu.x / zoom;
    const my = menu.y / zoom;
    const width = containerRef.current?.offsetWidth ?? 330;
    const height = containerRef.current?.offsetHeight ?? (showMore ? 160 : 72);
    const left = Math.max(8, Math.min(mx - (menu.mode === "doubleclick" ? width / 2 : 12), vw - width - 8));
    const preferredTop = menu.mode === "doubleclick" ? my - height - 10 : my + 6;
    const top = preferredTop < 8
      ? Math.min(my + 12, vh - height - 8)
      : Math.min(preferredTop, vh - height - 8);
    setCoords({ left, top });
  }, [menu, showMore]);

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (event: MouseEvent) => {
      if (containerRef.current && containerRef.current.contains(event.target as Node)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const onScroll = () => onClose();
    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [menu, onClose]);

  if (!menu) return null;

  const pick = (emoji: ChatReactionEmoji) => {
    const next: ChatReactionEmoji | null = emoji === menu.current ? null : emoji;
    onClose();
    void onReact(menu.targetKey, next, menu.part);
  };

  const remove = () => {
    onClose();
    void onReact(menu.targetKey, null, menu.part);
  };

  const copyNow = () => {
    const text = menu.selectedText || menu.copyText;
    if (text && typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
    onClose();
  };

  const initialZoom = cssZoomOf();
  return (
    <ViewportOverlayPortal layer="popover">
      <div
        ref={containerRef}
        data-testid="chat-reaction-context-menu"
        style={{
          left: coords?.left ?? menu.x / initialZoom,
          top: coords?.top ?? menu.y / initialZoom,
        }}
        className="pointer-events-auto absolute rounded-2xl border border-fg/[0.12] bg-surface-overlay p-1.5 shadow-2xl backdrop-blur-xl"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <ReactionEmojiPalette
          current={menu.current}
          showMore={showMore}
          onToggleMore={() => setShowMore((prev) => !prev)}
          onPick={pick}
          onRemove={menu.current ? remove : undefined}
          header={menu.part ? `React to “${clipPartQuote(menu.part.quote, 34)}”` : null}
          compact
        />
        {menu.mode === "contextmenu" ? (
          <div className="mt-1 flex items-center gap-1 border-t border-fg/[0.08] pt-1 font-sans text-[11.5px]">
            <button
              type="button"
              data-testid="chat-reaction-menu-copy"
              onClick={copyNow}
              className="inline-flex flex-1 items-center gap-1.5 rounded-lg px-2 py-1 text-fg/75 transition-colors hover:bg-fg/[0.07] hover:text-fg"
            >
              <CopySimple size={13} aria-hidden />
              {menu.selectedText ? "Copy selection" : "Copy message"}
            </button>
            {menu.selectedText && onAddToChat ? (
              <button
                type="button"
                data-testid="chat-reaction-menu-quote"
                onClick={() => {
                  const text = menu.selectedText;
                  onClose();
                  if (text) onAddToChat(text);
                }}
                className="inline-flex flex-1 items-center gap-1.5 rounded-lg px-2 py-1 text-fg/75 transition-colors hover:bg-fg/[0.07] hover:text-fg"
              >
                <Quotes size={13} weight="fill" className="text-[var(--chat-accent)]" aria-hidden />
                Add to chat
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </ViewportOverlayPortal>
  );
}
