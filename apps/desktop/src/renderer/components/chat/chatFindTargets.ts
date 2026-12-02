/**
 * How the command palette reaches a chat's find bar.
 *
 * - "Find "…" in this chat": every mounted transcript registers a target; the
 *   palette asks for the chat the user was last in.
 * - Opening a chat from a palette result: the palette leaves the typed words
 *   for that session, and its transcript opens find with them once it mounts
 *   (or right away when it is already on screen). A hand-off that nothing picks
 *   up soon after it was left is dropped, not replayed later.
 * - A result that names its message (a search hit's event sequence) also
 *   leaves the chat a session anchor for it (`pendingSessionAnchors`). The
 *   chat goes straight to that message, reading a window of history around it
 *   when the message is not loaded, so the find bar does not page the whole
 *   chat in from the tail first.
 */
import { isLiveFindScope } from "../../lib/findScope";
import { peekPendingSessionAnchor, setPendingSessionAnchor } from "../terminals/pendingSessionAnchors";

export type ChatFindTarget = {
  root: () => HTMLElement | null;
  /** Open the bar with `query` and go to the first match in or below the view. */
  open: (query: string) => void;
};

const targets = new Set<ChatFindTarget>();
let lastActive: ChatFindTarget | null = null;

export function registerChatFindTarget(target: ChatFindTarget): () => void {
  targets.add(target);
  return () => {
    targets.delete(target);
    if (lastActive === target) lastActive = null;
  };
}

/** The user pressed or focused something in this chat. */
export function markChatFindTargetActive(target: ChatFindTarget): void {
  lastActive = target;
}

function onScreen(target: ChatFindTarget): boolean {
  const root = target.root();
  if (!isLiveFindScope(root)) return false;
  const rect = root.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

/** The chat a palette "Find in this chat" acts on, or null when none is on screen. */
export function preferredChatFindTarget(): ChatFindTarget | null {
  if (lastActive && targets.has(lastActive) && onScreen(lastActive)) return lastActive;
  for (const target of targets) if (onScreen(target)) return target;
  return null;
}

const PENDING_EVENT = "ade:chat-find:pending";
/** A hand-off older than this is stale: the chat it was left for has moved on. */
const PENDING_CHAT_FIND_TTL_MS = 10_000;
const pendingBySession = new Map<string, { query: string; anchorEventSeq: number | null; at: number }>();

/** What a palette result left for a chat's find bar. */
export type PendingChatFind = {
  query: string;
  /**
   * The event sequence of the message the result named, or null. The chat
   * jumps to it on its own (its session anchor); the bar only counts.
   */
  anchorEventSeq: number | null;
};

/**
 * Leave `query` for `sessionId`'s find bar; it shows the matches without
 * moving the view. With `anchor.eventSeq`, the chat also gets a session anchor
 * for that message (unless one for it is already waiting), so it opens on it.
 */
export function setPendingChatFind(
  sessionId: string,
  query: string,
  anchor?: { eventSeq?: number | null },
): void {
  if (!query.trim()) {
    pendingBySession.delete(sessionId);
    return;
  }
  const eventSeq = anchor?.eventSeq;
  const anchorEventSeq = typeof eventSeq === "number" && Number.isInteger(eventSeq) && eventSeq >= 0 ? eventSeq : null;
  if (anchorEventSeq != null && peekPendingSessionAnchor(sessionId)?.event !== anchorEventSeq) {
    setPendingSessionAnchor(sessionId, { event: anchorEventSeq });
  }
  pendingBySession.set(sessionId, { query, anchorEventSeq, at: Date.now() });
  window.dispatchEvent(new CustomEvent(PENDING_EVENT, { detail: { sessionId } }));
}

export function takePendingChatFind(sessionId: string): PendingChatFind | null {
  const pending = pendingBySession.get(sessionId);
  pendingBySession.delete(sessionId);
  if (!pending || Date.now() - pending.at > PENDING_CHAT_FIND_TTL_MS) return null;
  return { query: pending.query, anchorEventSeq: pending.anchorEventSeq };
}

export function onPendingChatFind(listener: (sessionId: string) => void): () => void {
  const handler = (event: Event) => {
    const sessionId = (event as CustomEvent<{ sessionId?: string }>).detail?.sessionId;
    if (sessionId) listener(sessionId);
  };
  window.addEventListener(PENDING_EVENT, handler);
  return () => window.removeEventListener(PENDING_EVENT, handler);
}
