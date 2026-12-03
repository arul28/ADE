import type { OpenProjectBinding, TerminalSessionSummary } from "../../shared/types";
import { navigateToAppTarget } from "./openExternal";

/**
 * Requests one pane makes of the Work surface: focus a session, or open its
 * context menu at a point. The chat actions pane uses both for a shell row —
 * the same handlers a right-click in the Work list runs, without threading the
 * list's whole prop surface (and its dialogs) into the pane.
 *
 * Events, not props, on purpose: the listeners live in `TerminalsPage`, which
 * already owns `focusSession` and the one `SessionContextMenu` for the whole
 * Work tab. A pane-mounted menu would be a second host with its own handlers,
 * which is exactly how two right-click menus drift apart.
 */

export type WorkSessionSelection = {
  sessionId: string;
  laneId: string | null;
  binding?: OpenProjectBinding;
};

/** How long a select request waits for the Work tab to mount, and for its chat to load there. */
export const PENDING_SELECTION_TTL_MS = 30_000;
let pendingSelection: { selection: WorkSessionSelection; at: number } | null = null;

/**
 * Focus a session in the Work tab. The same contract `navigateToSpawnedChat`
 * uses, so a shell and a spawned chat cannot land in different places.
 *
 * Work mounts on its first visit, so from a window that has not shown it yet
 * (on Settings since it opened) nobody hears the request. Its listener marks
 * the event handled; an unheard request is kept for Work's mount
 * (`takePendingWorkSessionSelection`), for a short while only.
 */
export function focusWorkSession(
  sessionId: string | null | undefined,
  laneId?: string | null,
  binding?: OpenProjectBinding | null,
): void {
  if (!sessionId) return;
  const selection: WorkSessionSelection = { sessionId, laneId: laneId ?? null, ...(binding ? { binding } : {}) };
  let heard = false;
  try {
    heard = !window.dispatchEvent(new CustomEvent("ade:work:select-session", { detail: selection, cancelable: true }));
  } catch {
    /* no-op */
  }
  pendingSelection = heard ? null : { selection, at: Date.now() };
}

/** The select request no Work tab heard, for the Work tab mounting now; once. */
export function takePendingWorkSessionSelection(): WorkSessionSelection | null {
  const pending = pendingSelection;
  pendingSelection = null;
  if (!pending || Date.now() - pending.at > PENDING_SELECTION_TTL_MS) return null;
  return pending.selection;
}

/**
 * Opens a chat in Work on the machine it lives on. The chat can be seconds
 * old, so Work's list may not hold it yet: the select request loads it first
 * (a `?sessionId=` link would be dropped as unknown), the route the command
 * palette takes. Sent before Work's first mount, it waits for that mount.
 */
export function openChatInWork(chat: { chatSessionId: string; laneId: string }, pin: OpenProjectBinding | null): void {
  focusWorkSession(chat.chatSessionId, chat.laneId, pin);
  navigateToAppTarget({ kind: "work" });
}

/**
 * Open the Work list's context menu for a session, at a viewport point. The
 * row travels with the request because the pane may be showing a session this
 * machine's list does not hold (a chat on another machine), and the menu needs
 * that row — not a lookup that would find nothing.
 */
export function openWorkSessionMenu(
  session: TerminalSessionSummary,
  point: { x: number; y: number },
  binding?: OpenProjectBinding | null,
): void {
  try {
    window.dispatchEvent(
      new CustomEvent("ade:work:open-session-menu", {
        detail: { session, x: point.x, y: point.y, ...(binding ? { binding } : {}) },
      }),
    );
  } catch {
    /* no-op */
  }
}
