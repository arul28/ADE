/**
 * Pure view state for the CTO page: which lane hosts the thread, the one
 * status phrase the header and panel show, and the panel's remembered
 * open/closed state.
 */

import type { CtoHomeState } from "./useCtoHome";

export function resolveCtoPrimaryLaneId(lanes: Array<{ id: string; laneType?: string | null }>): string | null {
  return lanes.find((lane) => lane.laneType === "primary")?.id ?? lanes[0]?.id ?? null;
}

export type CtoLiveFacts = {
  /** A turn is running on the CTO's thread. */
  turnActive: boolean;
  /** The running turn is writing its reply. */
  streamingText: boolean;
  /** The CTO asked a question or needs an approval. */
  awaitingInput: boolean;
  /** No model picked, or the home machine is out of reach. */
  asleep: boolean;
  /** Chats the CTO started that are still running. */
  runningChildren: number;
  /** Chats the CTO started that wait on the person ("Waiting on you" lines). */
  needsCount: number;
};

/**
 * "Idle", "Working…", "Writing…", "Waiting on you", "Asleep", "Working on 2
 * things", or the digest "1 needs you · 2 working" while the CTO itself rests.
 */
export function ctoStatusPhrase(facts: CtoLiveFacts): string {
  if (facts.asleep) return "Asleep";
  if (facts.awaitingInput) return "Waiting on you";
  if (facts.turnActive) return facts.streamingText ? "Writing…" : "Working…";
  const needs = facts.needsCount;
  if (needs > 0) {
    const needsPart = `${needs} ${needs === 1 ? "needs" : "need"} you`;
    return facts.runningChildren > 0 ? `${needsPart} · ${facts.runningChildren} working` : needsPart;
  }
  if (facts.runningChildren > 0) {
    return `Working on ${facts.runningChildren} ${facts.runningChildren === 1 ? "thing" : "things"}`;
  }
  return "Idle";
}

const PANEL_STORAGE_PREFIX = "ade.cto.panelOpen.v1:";

/** The side panel's open state for one project; open unless the person closed it. */
export function readCtoPanelOpen(scopeKey: string | null | undefined): boolean {
  if (!scopeKey) return true;
  try {
    return window.localStorage.getItem(`${PANEL_STORAGE_PREFIX}${scopeKey}`) !== "closed";
  } catch {
    return true;
  }
}

export function writeCtoPanelOpen(scopeKey: string | null | undefined, open: boolean): void {
  if (!scopeKey) return;
  try {
    window.localStorage.setItem(`${PANEL_STORAGE_PREFIX}${scopeKey}`, open ? "open" : "closed");
  } catch {
    // Storage blocked: the panel still toggles for this session.
  }
}

/** Below this container width the panel stops docking and opens as a sheet. */
export const CTO_PANEL_DOCK_MIN_WIDTH = 960;

/** Which whole-page view the stage shows. */
export type CtoPageStage =
  | "bridgeMissing"
  | "chooser"
  | "loading"
  | "cloudGone"
  | "cloudAsleep"
  | "away"
  | "welcome"
  | "thread"
  | "error"
  | "waking";

/** The stage's view. Order matters: the first match wins. */
export function ctoPageStage(input: {
  bridgeMissing: boolean;
  showChooser: boolean;
  homeStatus: CtoHomeState["status"];
  /** The home is an ADE Cloud computer that can't be reached right now. */
  awayCloud: boolean;
  awayCloudGone: boolean;
  showWelcome: boolean;
  threadReady: boolean;
  failed: boolean;
}): CtoPageStage {
  if (input.bridgeMissing) return "bridgeMissing";
  if (input.showChooser) return "chooser";
  if (input.homeStatus === "loading") return "loading";
  if (input.homeStatus === "offline") {
    if (!input.awayCloud) return "away";
    return input.awayCloudGone ? "cloudGone" : "cloudAsleep";
  }
  if (input.showWelcome) return "welcome";
  if (input.threadReady) return "thread";
  return input.failed ? "error" : "waking";
}

/**
 * The header's status word. A home on another machine that can't be reached
 * is away, not asleep; only an ADE Cloud computer sleeps, or is gone. Null
 * until there is a CTO to describe.
 */
export function ctoPageStatusPhrase(input: {
  offline: boolean;
  awayCloud: boolean;
  awayCloudGone: boolean;
  identityLoaded: boolean;
  facts: CtoLiveFacts;
}): string | null {
  if (input.offline && !input.awayCloud) return "Away";
  if (input.awayCloudGone) return "Gone";
  if (input.identityLoaded || input.offline) return ctoStatusPhrase(input.facts);
  return null;
}
