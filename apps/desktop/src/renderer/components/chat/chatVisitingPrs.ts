import { useSyncExternalStore } from "react";
import { deleteAccountOwnedKeys, registerAccountOwnedCache } from "../../state/accountOwnedCaches";
import { usePinTargetsTab } from "../../state/crossMachineLanes";

/**
 * Another lane's pull request, shown in this chat's PR tool.
 *
 * A PR link in chat A that names chat B's PR used to switch Work to chat B
 * before opening the PR, so the person lost their place. Now chat A's PR tool
 * gets a second tab for it (a "visiting" PR) and chat A stays on screen.
 *
 * One visiting PR per host chat, held in memory only: it stays while the
 * person switches chats and comes back, until they close it, open another
 * visiting PR, or the app restarts. The PR row lives on the chat's own machine
 * (the chip looked it up there), so every read and merge goes through the
 * host chat's pin, recorded here as `pinKey`.
 */
export type VisitingPr = {
  prId: string;
  prNumber: number;
  /** The PR's lane, on the host chat's machine. */
  laneId: string;
  /** The lane's name as the UI shows it, read at the click (a fallback when the live list is not there). */
  laneName: string;
  /** The chat working on the PR: the lane's most recent chat. Null when the lane has none. */
  ownerSessionId: string | null;
  ownerTitle: string | null;
  /** The key of the copy the host chat runs on (`pin ?? projectBinding`); a pane on another copy ignores the entry. */
  pinKey: string | null;
  /** Which tab the host chat's PR tool shows. */
  showing: "visiting" | "own";
  /** Merged from the visiting tab: the tab says so and goes on the next chat switch. */
  merged: boolean;
};

const visitingByHostSessionId = new Map<string, VisitingPr>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

let hostSessionIdOnScreen: string | null = null;

/**
 * The Work page, while it is the active page, names the chat its tools pane
 * serves. Only that chat can host a visiting PR: a chat on another page (the
 * CTO, Browser, a side chat) has no PR tool on screen. Answers the release.
 */
export function registerVisitingPrHost(hostSessionId: string): () => void {
  hostSessionIdOnScreen = hostSessionId;
  return () => {
    if (hostSessionIdOnScreen === hostSessionId) hostSessionIdOnScreen = null;
    // The person left this chat: a PR merged from its visiting tab has done its job.
    closeVisitingPrIfMerged(hostSessionId);
  };
}

/** Whether this chat's PR tool is on screen in Work to take a visiting PR. */
export function canHostVisitingPr(hostSessionId: string | null | undefined): boolean {
  return Boolean(hostSessionId) && hostSessionId === hostSessionIdOnScreen;
}

/** Show `pr` in the host chat's PR tool, replacing any PR visiting there. */
export function openVisitingPr(hostSessionId: string, pr: Omit<VisitingPr, "showing" | "merged">): void {
  const host = hostSessionId.trim();
  if (!host || !pr.prId.trim()) return;
  visitingByHostSessionId.set(host, { ...pr, showing: "visiting", merged: false });
  emit();
}

export function closeVisitingPr(hostSessionId: string | null | undefined): void {
  if (!hostSessionId || !visitingByHostSessionId.delete(hostSessionId)) return;
  emit();
}

export function showVisitingPrTab(hostSessionId: string, showing: VisitingPr["showing"]): void {
  const entry = visitingByHostSessionId.get(hostSessionId);
  if (!entry || entry.showing === showing) return;
  visitingByHostSessionId.set(hostSessionId, { ...entry, showing });
  emit();
}

/** The visiting tab merged its PR. Ignored when another PR has replaced it since. */
export function markVisitingPrMerged(hostSessionId: string, prId: string): void {
  const entry = visitingByHostSessionId.get(hostSessionId);
  if (!entry || entry.prId !== prId || entry.merged) return;
  visitingByHostSessionId.set(hostSessionId, { ...entry, merged: true });
  emit();
}

function closeVisitingPrIfMerged(hostSessionId: string | null | undefined): void {
  if (!hostSessionId || !visitingByHostSessionId.get(hostSessionId)?.merged) return;
  closeVisitingPr(hostSessionId);
}

/**
 * The host chat's visiting PR, when it was opened on the copy this pane runs
 * on. A null pin is the tab's own copy, as everywhere else.
 */
export function useVisitingPr(
  hostSessionId: string | null | undefined,
  pin: { key: string } | null | undefined,
): VisitingPr | null {
  const entry = useSyncExternalStore(
    subscribe,
    () => (hostSessionId ? visitingByHostSessionId.get(hostSessionId) ?? null : null),
  );
  const entryOnTab = usePinTargetsTab(entry?.pinKey ? { key: entry.pinKey } : null);
  const paneOnTab = usePinTargetsTab(pin);
  if (!entry) return null;
  const sameCopy = (entry.pinKey ?? null) === (pin?.key ?? null) || (entryOnTab && paneOnTab);
  return sameCopy ? entry : null;
}

// A PR on another machine's copy belongs to the account that read it.
registerAccountOwnedCache("chatVisitingPrs", () => {
  const before = visitingByHostSessionId.size;
  deleteAccountOwnedKeys(visitingByHostSessionId, (host) => visitingByHostSessionId.get(host)?.pinKey ?? null);
  if (visitingByHostSessionId.size !== before) emit();
});
