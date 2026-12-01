import { useRef, useSyncExternalStore } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type {
  ChatLaunchArgs,
  ChatLaunchEvent,
  ChatLaunchSnapshot,
  ChatLaunchStage,
  LaneEnvInitStep,
  OpenProjectBinding,
} from "../../shared/types";
import { chatLaunchErrorMessage, chatLaunchStatusLine, createChatLaunchSnapshot, isChatLaunchPending, isChatLaunchSucceeded, mergeChatLaunchSnapshot } from "../../shared/chatLaunch";
import type { DraftLaunchSnapshot, NewDraftRequestMark } from "../lib/draftLaunchJobs";
import type { WorkPtyLaunchArgs } from "../components/terminals/cliLaunch";
import { announceChatLaunchClosed } from "../components/chat/launch/chatLaunchDraftRestore";
import { dismissToast, showToast, updateToast } from "../components/app/toast/toastStore";

/**
 * Renderer mirror of the brain's new-lane launches (`shared/types/chatLaunch.ts`).
 *
 * One store for the whole window: the thread's setup card, the Work sidebar
 * row, the Launches slide-out and the CLI driver all read the same snapshot.
 * Entries are keyed by launch id (a client-chosen UUID, unique across
 * machines) and remember which project binding they belong to, so hydrating
 * one binding never drops another binding's launches.
 *
 * The store is fed by exactly one subscription per binding
 * (`useChatLaunchSync`, mounted once in the app shell) — never per pane — and
 * by the optimistic inserts the launching composer makes before the host has
 * answered. Snapshots only move forward (`mergeChatLaunchSnapshot`).
 */

const UNBOUND_CHAT_LAUNCH_BINDING_KEY = "__unbound__";

export type ChatLaunchEntry = {
  launchId: string;
  bindingKey: string;
  binding: OpenProjectBinding | null;
  snapshot: ChatLaunchSnapshot;
  /** A snapshot for this launch has come from the host at least once. */
  hostSeen: boolean;
  /**
   * This window's acknowledgment count (`chatLaunchAckMark`) when it first had
   * a host snapshot for the launch. A host list sent before then may predate
   * the launch, so it cannot drop it (`hydrateChatLaunches`).
   */
  hostSeenOrder: number | null;
  /**
   * `chatLaunch.start` rejected before the host accepted the launch. The card
   * shows the failure; Retry re-sends `start` with the same launch id.
   */
  startError: string | null;
  /**
   * Local time this window first saw the launch stop being pending (its agent
   * started). The Work roster bridges a started chat's row from then — see
   * `chatLaunchAwaitsHostRow`. Local clock, so a host's skew cannot move it.
   */
  pendingEndedAtMs: number | null;
  /**
   * Reads of this launch's source that began after the bridge did and did not list
   * its chat (`noteChatLaunchSourceRead`). Two of them end the bridge.
   */
  unlistedReads: number;
  /**
   * Set while this window waits for a DAEX Cloud computer that refused the
   * start because it was going to sleep (`startAfterCloudWake`): the card's
   * status line ("Waking …"). Cancel then stops the wait here, without asking
   * the sleeping computer.
   */
  waitingForWake?: string | null;
};

/** Who hid a launch from the slide-out: the person, or the slide-out itself. */
export type ChatLaunchDismissal = "person" | "automatic";

type ChatLaunchState = {
  entries: Record<string, ChatLaunchEntry>;
  /**
   * Launches this window's slide-out was told to stop showing: by the person
   * (its close), or automatically (seen succeed in its chat, or a finished row
   * leaving). An automatic one ends when the launch fails, so its Retry comes back.
   */
  dismissed: Record<string, ChatLaunchDismissal>;
  /**
   * Launches whose stand-in no longer bridges: the Work roster has listed their real
   * chat, the chat was deleted (`retireChatLaunchBridgesForSession`), or reads ended
   * the bridge (`noteChatLaunchSourceRead`). Never bridges again
   * (`chatLaunchAwaitsHostRow`), so a chat deleted or archived later cannot come
   * back as a running row. Only kept while the launch's entry is (see `retiredWithin`).
   */
  bridgeRetired: Record<string, true>;
  /**
   * Launches whose setup a chat pane shows on screen now (`watchChatLaunch`),
   * with how many panes: the slide-out leaves these out, since the person is
   * looking at their setup already.
   */
  watched: Record<string, number>;
};

export const chatLaunchStore = createStore<ChatLaunchState>(() => ({
  entries: {},
  dismissed: {},
  bridgeRetired: {},
  watched: {},
}));

export function chatLaunchBindingKey(binding: OpenProjectBinding | null | undefined): string {
  return binding?.key ?? UNBOUND_CHAT_LAUNCH_BINDING_KEY;
}

/* ── Origin client id ─────────────────────────────────────────────────────
   Stable per renderer window (sessionStorage survives reloads of the same
   window, not new windows), so "my launches" means launches this window
   started. */

const ORIGIN_CLIENT_ID_STORAGE_KEY = "ade.chatLaunch.originClientId";
let cachedOriginClientId: string | null = null;

function randomId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function getChatLaunchOriginClientId(): string {
  if (cachedOriginClientId) return cachedOriginClientId;
  let stored: string | null = null;
  try {
    stored = window.sessionStorage.getItem(ORIGIN_CLIENT_ID_STORAGE_KEY);
  } catch {
    stored = null;
  }
  const id = stored?.trim() || `desktop-window:${randomId()}`;
  if (!stored) {
    try {
      window.sessionStorage.setItem(ORIGIN_CLIENT_ID_STORAGE_KEY, id);
    } catch {
      // Storage can be unavailable (private contexts); the id still holds for this page.
    }
  }
  cachedOriginClientId = id;
  return id;
}

/* ── Window-local launch records ──────────────────────────────────────────
   What the host does not need to know but this window does: the args to
   re-send `start` with, the composer snapshot to restore on Delete/Cancel, and
   the prepared CLI launch the driver starts once the lane is ready. Not
   reactive and never persisted. */

export type ChatLaunchCliParams = Omit<WorkPtyLaunchArgs, "laneId" | "pin" | "disposition">;

export type ChatLaunchLocalRecord = {
  args: ChatLaunchArgs;
  pin: OpenProjectBinding | null;
  draftSnapshot: DraftLaunchSnapshot | null;
  cli: ChatLaunchCliParams | null;
  /** The new-chat box's mark at Send; a late CLI start does not take the screen after a new draft. */
  newDraftMarkAtSend?: NewDraftRequestMark;
};

const localRecords = new Map<string, ChatLaunchLocalRecord>();

export function registerChatLaunchLocalRecord(launchId: string, record: ChatLaunchLocalRecord): void {
  localRecords.set(launchId, record);
}

export function getChatLaunchLocalRecord(launchId: string): ChatLaunchLocalRecord | null {
  return localRecords.get(launchId) ?? null;
}

export function forgetChatLaunchLocalRecord(launchId: string): void {
  localRecords.delete(launchId);
}

/* ── Unsent queued messages ───────────────────────────────────────────────
   Messages this window queued that the host has not acknowledged yet (still
   waiting for the host to accept the launch, or mid-request). A host
   snapshot cannot carry them, so they are re-appended to every snapshot the
   entry takes until they are delivered or dropped — the bubble never
   flickers out while a message waits. */

type QueuedMessage = ChatLaunchSnapshot["queuedMessages"][number];

const unsentQueuedMessages = new Map<string, QueuedMessage[]>();

function withUnsentQueuedMessages(snapshot: ChatLaunchSnapshot): ChatLaunchSnapshot {
  const unsent = unsentQueuedMessages.get(snapshot.launchId);
  if (!unsent?.length) return snapshot;
  const present = new Set(snapshot.queuedMessages.map((message) => message.id));
  const missing = unsent.filter((message) => !present.has(message.id));
  return missing.length ? { ...snapshot, queuedMessages: [...snapshot.queuedMessages, ...missing] } : snapshot;
}

/* ── Structural sharing ─────────────────────────────────────────────────
   Every host snapshot arrives as fresh objects (it crossed IPC), yet during
   checkout only one number in one stage moves. Stages that did not change keep
   their previous object, and an unchanged stage list keeps its array, so the
   memoized stage rows and the progress rail skip their re-render. */

function sameEnvSteps(a: LaneEnvInitStep[] | undefined, b: LaneEnvInitStep[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((step, index) => {
    const other = b[index]!;
    return step.kind === other.kind
      && step.label === other.label
      && step.status === other.status
      && step.error === other.error
      && step.durationMs === other.durationMs;
  });
}

function sameStage(a: ChatLaunchStage, b: ChatLaunchStage): boolean {
  return a.id === b.id
    && a.status === b.status
    && a.startedAt === b.startedAt
    && a.endedAt === b.endedAt
    && a.percent === b.percent
    && a.detail === b.detail
    && a.error === b.error
    && sameEnvSteps(a.steps, b.steps);
}

/** `next` with every stage that is unchanged from `previous` swapped for the previous object. */
function shareChatLaunchStages(previous: ChatLaunchSnapshot | null | undefined, next: ChatLaunchSnapshot): ChatLaunchSnapshot {
  if (!previous || previous === next || previous.launchId !== next.launchId) return next;
  const prevStages = previous.stages;
  let changed = prevStages.length !== next.stages.length;
  const stages = next.stages.map((stage, index) => {
    const prev = prevStages[index];
    if (prev && sameStage(prev, stage)) return prev;
    changed = true;
    return stage;
  });
  return { ...next, stages: changed ? stages : prevStages };
}

/**
 * The snapshot an entry holds after a host snapshot arrives. An optimistic
 * snapshot never outranks the host's first answer, whatever sequence it
 * carries; after that, only newer host snapshots apply. Unchanged stages keep
 * their previous objects. Returns `current.snapshot` itself when nothing moved.
 */
function mergeEntrySnapshot(current: ChatLaunchEntry | undefined, incoming: ChatLaunchSnapshot): ChatLaunchSnapshot {
  const next = current?.hostSeen ? mergeChatLaunchSnapshot(current.snapshot, incoming) : incoming;
  return next === current?.snapshot ? next : withUnsentQueuedMessages(shareChatLaunchStages(current?.snapshot, next));
}

/** A host snapshot moved a launch this window already held to `cancelled` (here or on another device). */
function becameCancelled(current: ChatLaunchEntry | undefined, next: ChatLaunchSnapshot): boolean {
  return Boolean(current && current.snapshot.phase !== "cancelled" && next.phase === "cancelled");
}

/** Launches this window is cancelling (`cancelChatLaunch`): their cancel says its own words. */
const cancellingHere = new Set<string>();

/** This window sends the cancel (`done: false`), or it ended without one (`done: true`). */
export function noteChatLaunchCancelHere(launchId: string, done = false): void {
  if (done) cancellingHere.delete(launchId);
  else cancellingHere.add(launchId);
}

/**
 * Post the close notice for launches a host snapshot just cancelled, so Work
 * closes the tab wherever the cancel came from. The window that pressed
 * Cancel posts its own notice too (with the prompt to restore); a repeated
 * notice is harmless. A DAEX Cloud launch cancelled on another device (the
 * web, the phone, the CLI) says so here, with what its sign-in wait cost.
 */
function announceCancelled(snapshots: readonly ChatLaunchSnapshot[]): void {
  for (const snapshot of snapshots) {
    if (snapshot.cloud && !cancellingHere.has(snapshot.launchId)) {
      const endNote = snapshot.cloud.endNote?.trim();
      showToast({
        title: snapshot.kind === "lane" ? "Lane cancelled on another device" : "Chat cancelled on another device",
        ...(endNote ? { message: endNote } : {}),
        tone: "info",
      });
    }
    cancellingHere.delete(snapshot.launchId);
    announceChatLaunchClosed({ launchId: snapshot.launchId, sessionId: snapshot.sessionId, kind: snapshot.kind });
  }
}

/**
 * Cancelled DAEX Cloud launches whose computer isn't deleted yet
 * (`cloud.computerLeft`): the notice stays until closed, and "Delete it now"
 * sends the cancel again, which tries the delete at once. `closed`: the person
 * closed it; it isn't shown again for that launch.
 */
const leftNotices = new Map<string, "shown" | "closed">();

const leftNoticeId = (launchId: string) => `cloud-computer-left:${launchId}`;

async function deleteLeftComputerNow(binding: OpenProjectBinding | null, launchId: string): Promise<void> {
  const id = leftNoticeId(launchId);
  // The launch's own machine, as the card's Cancel sends it (`requireChatPin`).
  if (!binding) {
    updateToast(id, { message: "Open this launch's project, then try again." });
    return;
  }
  updateToast(id, { message: "Deleting…" });
  try {
    const result = await window.ade.chatLaunch.cancel({ launchId }, binding);
    if (result?.cloud?.computerLeft) updateToast(id, { message: result.error ?? "It isn't deleted yet." });
    if (result) applyChatLaunchSnapshot(binding, result);
  } catch (error) {
    updateToast(id, { message: error instanceof Error ? error.message : String(error) });
  }
}

type LeftChange = { binding: OpenProjectBinding | null; previous: ChatLaunchSnapshot | undefined; next: ChatLaunchSnapshot };

function noticeComputersLeft(changes: readonly LeftChange[]): void {
  for (const { binding, previous, next } of changes) {
    if (!next.cloud) continue;
    const launchId = next.launchId;
    const id = leftNoticeId(launchId);
    const state = leftNotices.get(launchId);
    if (next.phase === "cancelled" && next.cloud.computerLeft === true) {
      if (state === "closed" || (state === "shown" && previous?.cloud?.computerLeft === true && previous.error === next.error)) continue;
      leftNotices.set(launchId, "shown");
      showToast({
        id,
        title: "Computer not deleted yet",
        message: next.error ?? "Its computer isn't deleted yet.",
        tone: "warning",
        durationMs: 0,
        onClose: () => leftNotices.set(launchId, "closed"),
        actions: [{ label: "Delete it now", keepOpen: true, onClick: () => void deleteLeftComputerNow(binding, launchId) }],
      });
      continue;
    }
    if (state == null) continue;
    leftNotices.delete(launchId);
    if (state === "shown") {
      dismissToast(id);
      showToast({ title: "Computer deleted", message: "The cancelled launch's computer is gone.", tone: "success" });
    }
  }
}

/* ── Mutations ──────────────────────────────────────────────────────────── */

/** `dismissed` less the automatic dismissals of launches that have failed since. */
function automaticDismissalsEndedByFailure(
  dismissed: Record<string, ChatLaunchDismissal>,
  entries: Record<string, ChatLaunchEntry>,
): Record<string, ChatLaunchDismissal> {
  let next: Record<string, ChatLaunchDismissal> | null = null;
  for (const [launchId, by] of Object.entries(dismissed)) {
    if (by !== "automatic" || entries[launchId]?.snapshot.phase !== "failed") continue;
    next ??= { ...dismissed };
    delete next[launchId];
  }
  return next ?? dismissed;
}

function setEntries(mutate: (entries: Record<string, ChatLaunchEntry>) => Record<string, ChatLaunchEntry> | null): void {
  chatLaunchStore.setState((state) => {
    const next = mutate(state.entries);
    if (!next || next === state.entries) return state;
    return {
      entries: next,
      bridgeRetired: retiredWithin(state.bridgeRetired, next),
      dismissed: automaticDismissalsEndedByFailure(state.dismissed, next),
    };
  });
}

/**
 * `retired` without the launches `entries` no longer holds. A tombstone lives as
 * long as its entry: a launch leaves `entries` only when the host has dropped it
 * (a removal event, or its retention ran out), so there is no bridge left to
 * guard. Returns `retired` itself when nothing is dropped.
 */
function retiredWithin(retired: Record<string, true>, entries: Record<string, ChatLaunchEntry>): Record<string, true> {
  const ids = Object.keys(retired);
  if (ids.every((id) => entries[id])) return retired;
  const kept: Record<string, true> = {};
  for (const id of ids) {
    if (entries[id]) kept[id] = true;
  }
  return kept;
}

/**
 * How many launches this window has had a first host snapshot for. A counter,
 * not a clock: "acknowledged after this list was sent" stays exact within one
 * millisecond and across a clock change.
 */
let hostSeenCount = 0;

/** Read right before a host list is sent; pass it to `hydrateChatLaunches`. */
export function chatLaunchAckMark(): number {
  return hostSeenCount;
}

/** A launch this window is about to start, shown before the host answers. */
export function insertOptimisticChatLaunch(binding: OpenProjectBinding | null, snapshot: ChatLaunchSnapshot): void {
  setEntries((entries) => {
    if (entries[snapshot.launchId]?.hostSeen) return null;
    return {
      ...entries,
      [snapshot.launchId]: {
        launchId: snapshot.launchId,
        bindingKey: chatLaunchBindingKey(binding),
        binding,
        snapshot,
        hostSeen: false,
        hostSeenOrder: null,
        startError: null,
        pendingEndedAtMs: null,
        unlistedReads: 0,
      },
    };
  });
}

/**
 * The local time a launch first showed as no longer pending, carried forward once
 * set. Only a move this window watches from pending to not pending stamps it: a
 * launch first seen already started keeps none, so its row is never bridged.
 */
function pendingEndedAtFor(current: ChatLaunchEntry | undefined, merged: ChatLaunchSnapshot): number | null {
  if (current?.pendingEndedAtMs != null) return current.pendingEndedAtMs;
  return current && isChatLaunchPending(current.snapshot) && !isChatLaunchPending(merged) ? Date.now() : null;
}

/** Host-authored snapshot (start/retry results, events, list hydration). */
export function applyChatLaunchSnapshot(binding: OpenProjectBinding | null, snapshot: ChatLaunchSnapshot): void {
  const cancelled: ChatLaunchSnapshot[] = [];
  const left: LeftChange[] = [];
  setEntries((entries) => {
    const current = entries[snapshot.launchId];
    const merged = mergeEntrySnapshot(current, snapshot);
    if (current?.hostSeen && merged === current.snapshot && current.startError == null) return null;
    if (becameCancelled(current, merged)) cancelled.push(merged);
    left.push({ binding: current?.binding ?? binding, previous: current?.snapshot, next: merged });
    return {
      ...entries,
      [snapshot.launchId]: {
        launchId: snapshot.launchId,
        bindingKey: current?.bindingKey ?? chatLaunchBindingKey(binding),
        binding: current?.binding ?? binding,
        snapshot: merged,
        hostSeen: true,
        hostSeenOrder: current?.hostSeenOrder ?? ++hostSeenCount,
        startError: null,
        pendingEndedAtMs: pendingEndedAtFor(current, merged),
        unlistedReads: current?.unlistedReads ?? 0,
      },
    };
  });
  announceCancelled(cancelled);
  noticeComputersLeft(left);
}

export function applyChatLaunchEvent(binding: OpenProjectBinding | null, event: ChatLaunchEvent): void {
  if (event.type === "launch-updated") {
    applyChatLaunchSnapshot(binding, event.launch);
    return;
  }
  if (event.type === "launch-removed") {
    removeChatLaunch(event.launchId);
  }
}

/**
 * Replace one binding's launches with the host's list. Launches the host has
 * never acknowledged (still starting, or `start` failed) are kept: the host
 * cannot list what it has not seen, and dropping them would lose the card.
 *
 * `sentAtAckMark` is `chatLaunchAckMark()` read when the list request went
 * out. A launch first acknowledged after it is kept too: the host may have
 * answered the list before it registered the launch, while the `start` reply
 * arrived first (a list to another machine that also waits on a cloud read).
 * Dropping it would take the new chat's row and open pane away until that
 * machine lists the chat.
 */
export function hydrateChatLaunches(
  binding: OpenProjectBinding | null,
  snapshots: readonly ChatLaunchSnapshot[],
  sentAtAckMark?: number,
): void {
  const bindingKey = chatLaunchBindingKey(binding);
  const cancelled: ChatLaunchSnapshot[] = [];
  const left: LeftChange[] = [];
  const listMayPredate = (entry: ChatLaunchEntry) => sentAtAckMark != null
    && (entry.hostSeenOrder == null || entry.hostSeenOrder > sentAtAckMark);
  setEntries((entries) => {
    const next: Record<string, ChatLaunchEntry> = {};
    for (const entry of Object.values(entries)) {
      if (entry.bindingKey !== bindingKey || !entry.hostSeen || listMayPredate(entry)) next[entry.launchId] = entry;
    }
    for (const snapshot of snapshots) {
      const current = entries[snapshot.launchId];
      const merged = mergeEntrySnapshot(current, snapshot);
      if (becameCancelled(current, merged)) cancelled.push(merged);
      left.push({ binding: current?.binding ?? binding, previous: current?.snapshot, next: merged });
      next[snapshot.launchId] = {
        launchId: snapshot.launchId,
        bindingKey: current?.bindingKey ?? bindingKey,
        binding: current?.binding ?? binding,
        snapshot: merged,
        hostSeen: true,
        hostSeenOrder: current?.hostSeenOrder ?? ++hostSeenCount,
        startError: null,
        pendingEndedAtMs: pendingEndedAtFor(current, merged),
        unlistedReads: current?.unlistedReads ?? 0,
      };
    }
    return next;
  });
  announceCancelled(cancelled);
  noticeComputersLeft(left);
}

/**
 * `start` rejected: the launch never reached the host, so nothing was made.
 * No step failed: every step goes back to waiting (no made-up "0ms" on the
 * first one) and the card shows the refusal's plain sentence
 * (`isChatLaunchRefused`). Retry sends the same start again.
 */
export function markChatLaunchStartFailed(launchId: string, error: unknown): void {
  const message = chatLaunchErrorMessage(error);
  setEntries((entries) => {
    const current = entries[launchId];
    if (!current || current.hostSeen) return null;
    const nowIso = new Date().toISOString();
    return {
      ...entries,
      [launchId]: {
        ...current,
        startError: message,
        snapshot: {
          ...current.snapshot,
          phase: "failed",
          error: message,
          stages: current.snapshot.stages.map((stage) => (stage.status === "pending"
            ? stage
            : { ...stage, status: "pending", error: null, startedAt: null, endedAt: null, percent: null })),
          // The clock stops at the refusal, not at whenever the card is next drawn.
          endedAt: nowIso,
          updatedAt: nowIso,
        },
      },
    };
  });
}

/** Shows (or clears, with null) the wait for a sleeping DAEX Cloud computer on the launch's card. */
export function setChatLaunchWakeWait(launchId: string, text: string | null): void {
  setEntries((entries) => {
    const current = entries[launchId];
    if (!current || (current.waitingForWake ?? null) === text) return null;
    return { ...entries, [launchId]: { ...current, waitingForWake: text } };
  });
}

/** Retry after a failed `start`: put the optimistic card back to running. */
export function resetChatLaunchStartFailure(launchId: string): void {
  setEntries((entries) => {
    const current = entries[launchId];
    if (!current || current.startError == null) return null;
    return {
      ...entries,
      [launchId]: {
        ...current,
        startError: null,
        snapshot: {
          ...current.snapshot,
          phase: "running",
          error: null,
          stages: current.snapshot.stages.map((stage) => (stage.status === "failed"
            ? { ...stage, status: "pending", error: null, startedAt: null, endedAt: null }
            : stage)),
          endedAt: null,
          updatedAt: new Date().toISOString(),
        },
      },
    };
  });
}

/**
 * Optimistic queued message while the lane is still being set up. It stays in
 * the entry's snapshot (across host snapshots) until
 * `removeOptimisticQueuedMessage` — on delivery or on failure.
 */
export function appendOptimisticQueuedMessage(
  launchId: string,
  message: QueuedMessage,
): void {
  setEntries((entries) => {
    const current = entries[launchId];
    if (!current) return null;
    const unsent = unsentQueuedMessages.get(launchId) ?? [];
    if (!unsent.some((entry) => entry.id === message.id)) unsentQueuedMessages.set(launchId, [...unsent, message]);
    if (current.snapshot.queuedMessages.some((entry) => entry.id === message.id)) return null;
    return {
      ...entries,
      [launchId]: {
        ...current,
        snapshot: { ...current.snapshot, queuedMessages: [...current.snapshot.queuedMessages, message] },
      },
    };
  });
}

export function removeOptimisticQueuedMessage(launchId: string, messageId: string): void {
  const unsent = unsentQueuedMessages.get(launchId);
  if (unsent) {
    const rest = unsent.filter((entry) => entry.id !== messageId);
    if (rest.length) unsentQueuedMessages.set(launchId, rest);
    else unsentQueuedMessages.delete(launchId);
  }
  setEntries((entries) => {
    const current = entries[launchId];
    if (!current || !current.snapshot.queuedMessages.some((entry) => entry.id === messageId)) return null;
    return {
      ...entries,
      [launchId]: {
        ...current,
        snapshot: {
          ...current.snapshot,
          queuedMessages: current.snapshot.queuedMessages.filter((entry) => entry.id !== messageId),
        },
      },
    };
  });
}

export function removeChatLaunch(launchId: string): void {
  unsentQueuedMessages.delete(launchId);
  setEntries((entries) => {
    if (!entries[launchId]) return null;
    const next = { ...entries };
    delete next[launchId];
    return next;
  });
}

const refreshingLaunchIds = new Set<string>();

/**
 * Re-read one launch from its host and apply it. Used when something else
 * (the transcript's finished setup card, the chat's own messages) says the
 * held snapshot is behind — a lost live event must not freeze the card, the
 * Work row and the slide-out. At most one read per launch is in flight. A
 * host that no longer has the launch (its retention ran out) drops the entry,
 * the same as a list re-read would.
 */
export function refreshChatLaunch(launchId: string | null | undefined): void {
  const entry = launchId ? chatLaunchStore.getState().entries[launchId] : undefined;
  const api = typeof window !== "undefined" ? window.ade?.chatLaunch : undefined;
  if (!entry || !entry.hostSeen || !api?.get || refreshingLaunchIds.has(entry.launchId)) return;
  // A launch with no machine has nowhere to be read from.
  const pin = entry.binding;
  if (!pin) return;
  const id = entry.launchId;
  refreshingLaunchIds.add(id);
  let request: Promise<ChatLaunchSnapshot | null>;
  try {
    request = api.get({ launchId: id }, pin);
  } catch {
    refreshingLaunchIds.delete(id);
    return;
  }
  void Promise.resolve(request).then((snapshot) => {
    const current = chatLaunchStore.getState().entries[id];
    if (!current) return;
    if (snapshot) applyChatLaunchSnapshot(current.binding, snapshot);
    else if (current.hostSeen) removeChatLaunch(id);
  }).catch(() => {
    // The next list re-read (resync, visibility) corrects it instead.
  }).finally(() => {
    refreshingLaunchIds.delete(id);
  });
}

const hydratingLaunchIds = new Set<string>();
/** Last `get` attempt per launch, so an unreachable machine is retried, not hammered. */
const hydrateAttemptedAt = new Map<string, number>();
/** Minimum gap between `chat.getLaunch` asks for one launch (store and card both use it). */
export const CHAT_LAUNCH_HYDRATE_RETRY_MS = 20_000;

/**
 * Learn about a launch this window did not start — a chat opened from another
 * device, whose setup card arrived in the synced transcript with no snapshot
 * to drive it. Without this the transcript card is a dead end: a truncated
 * error and no Retry. The owning machine still holds the failed record (only
 * completed and cancelled launches expire), so one `chat.getLaunch` against
 * the chat's own binding turns the payload card back into the live one.
 *
 * Idempotent and bounded: at most one read in flight, no read while an entry
 * already exists, and a short cooldown after a failed read so a card that
 * re-renders while the machine is offline does not poll.
 */
export function hydrateChatLaunchFromHost(launchId: string | null | undefined, binding: OpenProjectBinding | null): void {
  if (!launchId || chatLaunchStore.getState().entries[launchId] || hydratingLaunchIds.has(launchId)) return;
  const api = typeof window !== "undefined" ? window.ade?.chatLaunch : undefined;
  if (!api?.get || !binding) return;
  const last = hydrateAttemptedAt.get(launchId);
  if (last != null && Date.now() - last < CHAT_LAUNCH_HYDRATE_RETRY_MS) return;
  hydratingLaunchIds.add(launchId);
  hydrateAttemptedAt.set(launchId, Date.now());
  let request: Promise<ChatLaunchSnapshot | null>;
  try {
    request = api.get({ launchId }, binding);
  } catch {
    hydratingLaunchIds.delete(launchId);
    return;
  }
  void Promise.resolve(request).then((snapshot) => {
    // A concurrent snapshot may have landed first; `applyChatLaunchSnapshot`
    // merges, so the host's copy still wins when it is newer.
    if (snapshot) applyChatLaunchSnapshot(binding, snapshot);
  }).catch(() => {
    // The chat's machine is unreachable, or predates `chat.getLaunch`: the
    // payload card keeps its place and the cooldown lets a later render retry.
  }).finally(() => {
    hydratingLaunchIds.delete(launchId);
  });
}

/** A person's dismissal is kept for good; an automatic one never replaces it. */
export function dismissChatLaunches(launchIds: readonly string[], by: ChatLaunchDismissal = "person"): void {
  if (launchIds.length === 0) return;
  chatLaunchStore.setState((state) => {
    const next = { ...state.dismissed };
    let changed = false;
    for (const id of launchIds) {
      if (next[id] === "person" || next[id] === by) continue;
      next[id] = by;
      changed = true;
    }
    return changed ? { dismissed: next } : state;
  });
}

/**
 * A chat pane on screen shows this launch's setup: the slide-out leaves it out
 * until the returned release runs (the pane left the launch, went off screen,
 * or unmounted). Counted, so two panes on the same launch both hold it.
 */
export function watchChatLaunch(launchId: string): () => void {
  chatLaunchStore.setState((state) => ({ watched: { ...state.watched, [launchId]: (state.watched[launchId] ?? 0) + 1 } }));
  let released = false;
  return () => {
    if (released) return;
    released = true;
    chatLaunchStore.setState((state) => {
      const next = { ...state.watched };
      const left = (next[launchId] ?? 1) - 1;
      if (left > 0) next[launchId] = left;
      else delete next[launchId];
      return { watched: next };
    });
  };
}

/**
 * These launches' real chats are listed or gone: their stand-ins never bridge
 * again. Store-held so every Work surface in this window agrees, and so a
 * remounted surface does not restart a bridge the first one retired.
 */
export function retireChatLaunchBridges(launchIds: readonly string[]): void {
  if (launchIds.length === 0) return;
  chatLaunchStore.setState((state) => {
    const next = { ...state.bridgeRetired };
    let changed = false;
    for (const id of launchIds) {
      if (next[id]) continue;
      next[id] = true;
      changed = true;
    }
    return changed ? { bridgeRetired: next } : state;
  });
}

/**
 * A chat was deleted: retire the bridge of the launch that owns it in this
 * window, whether or not this window's roster ever listed the chat. Called for
 * every window (`useChatLaunchSync`), so a delete seen in one window cannot
 * leave another window's bridge showing the chat.
 */
export function retireChatLaunchBridgesForSession(sessionId: string): void {
  const launchIds = Object.values(chatLaunchStore.getState().entries)
    .filter((entry) => entry.snapshot.sessionId === sessionId)
    .map((entry) => entry.launchId);
  retireChatLaunchBridges(launchIds);
}

/** Reads that must list a started chat before its bridge ends on reads (`noteChatLaunchSourceRead`). */
export const CHAT_LAUNCH_BRIDGE_UNLISTED_READS = 2;

/**
 * Whether a launch's stand-in still waits for the host's own row: its agent started,
 * its chat exists, and its bridge has not ended. Nothing here reads the clock: only
 * the reads (`noteChatLaunchSourceRead`), the roster listing the chat, or its deletion
 * end a bridge.
 */
export function chatLaunchAwaitsHostRow(
  source: Pick<ChatLaunchRowSource, "snapshot" | "pendingEndedAtMs" | "bridgeRetired">,
): boolean {
  const { snapshot, pendingEndedAtMs, bridgeRetired } = source;
  return pendingEndedAtMs != null
    && !bridgeRetired
    && snapshot.kind === "chat"
    && Boolean(snapshot.sessionId)
    && snapshot.sessionCreated
    && isChatLaunchSucceeded(snapshot);
}

/** Whether a started chat on `bindingKey` still waits for its host's row, so that host's next read must be fresh. */
export function chatLaunchAwaitingHostRowOn(bindingKey: string): boolean {
  return chatLaunchRowSourcesNow().some((source) => source.bindingKey === bindingKey && chatLaunchAwaitsHostRow(source));
}

/**
 * An authoritative read of a launch's source finished: the active binding's host
 * list, or a pinned machine's slice read. `startedAtMs` is when the read was sent
 * and `listedSessionIds` is what it returned. Each open bridge on `bindingKey` that
 * began before the read was sent, and whose chat the read did not list, counts one
 * unlisted read; at `CHAT_LAUNCH_BRIDGE_UNLISTED_READS` the bridge ends. A read that
 * began before the start may predate the chat, so it does not count. Each window
 * counts its own reads, because each window renders from its own.
 */
export function noteChatLaunchSourceRead(
  bindingKey: string,
  startedAtMs: number,
  listedSessionIds: ReadonlySet<string>,
): void {
  chatLaunchStore.setState((state) => {
    let entries: Record<string, ChatLaunchEntry> | null = null;
    let bridgeRetired: Record<string, true> | null = null;
    for (const entry of Object.values(state.entries)) {
      const { pendingEndedAtMs, snapshot } = entry;
      const sessionId = snapshot.sessionId;
      if (entry.bindingKey !== bindingKey || !sessionId || listedSessionIds.has(sessionId)) continue;
      if (pendingEndedAtMs == null || pendingEndedAtMs >= startedAtMs) continue;
      if (!chatLaunchAwaitsHostRow({ snapshot, pendingEndedAtMs, bridgeRetired: state.bridgeRetired[entry.launchId] })) continue;
      entries ??= { ...state.entries };
      // A miss counts as absence only because the host lists newest-first
      // (`order by s.started_at desc`, sessions/sessionService.ts:897, via
      // adeActions/registry.ts:1656), so a started chat is inside any bounded read unless
      // `limit` sessions started after it (60 foreign reads, crossMachineLanes.ts:134). The
      // host writes the chat row before it publishes agentStarted (chat/chatLaunchService.ts:742,
      // :760), so a read that began after the start can see it. Revisit if either changes.
      const unlistedReads = entry.unlistedReads + 1;
      entries[entry.launchId] = { ...entry, unlistedReads };
      if (unlistedReads >= CHAT_LAUNCH_BRIDGE_UNLISTED_READS) {
        bridgeRetired ??= { ...state.bridgeRetired };
        bridgeRetired[entry.launchId] = true;
      }
    }
    if (!entries) return state;
    return bridgeRetired ? { entries, bridgeRetired } : { entries };
  });
}

export function getChatLaunchEntry(launchId: string | null | undefined): ChatLaunchEntry | null {
  if (!launchId) return null;
  return chatLaunchStore.getState().entries[launchId] ?? null;
}

/**
 * True when a new-lane launch this window knows about owns the lane. Its
 * creation and a cancel's deletion are already on screen (the thread card or
 * the Launches slide-out), so generic "Lane created" / "Lane deleted" toasts
 * would only repeat them.
 */
export function isChatLaunchLane(laneId: string | null | undefined): boolean {
  if (!laneId) return false;
  const { entries } = chatLaunchStore.getState();
  for (const entry of Object.values(entries)) {
    if (entry.snapshot.laneId === laneId) return true;
  }
  return false;
}

export function resetChatLaunchStoreForTests(): void {
  chatLaunchStore.setState({ entries: {}, dismissed: {}, bridgeRetired: {}, watched: {} });
  localRecords.clear();
  unsentQueuedMessages.clear();
  refreshingLaunchIds.clear();
  hydratingLaunchIds.clear();
  hydrateAttemptedAt.clear();
  cachedOriginClientId = null;
}

/* ── Optimistic snapshot ──────────────────────────────────────────────── */

export function buildOptimisticChatLaunchSnapshot(args: {
  launch: ChatLaunchArgs & { laneId: string; laneName: string };
  includeFetch: boolean;
  nowIso?: string;
}): ChatLaunchSnapshot {
  return createChatLaunchSnapshot({
    launch: args.launch,
    laneId: args.launch.laneId,
    laneName: args.launch.laneName,
    includeFetch: args.includeFetch,
    // The client cannot know whether a template or environment config applies;
    // the host's first snapshot adds the stage when one does.
    includeEnvironment: false,
    nowIso: args.nowIso ?? new Date().toISOString(),
  });
}

/* ── Hooks ─────────────────────────────────────────────────────────────── */

/** Before the host answers, a launch has nothing to cancel yet — unless `start` itself failed. */
export function useChatLaunchHostReady(launchId: string | null | undefined): boolean {
  return useStore(chatLaunchStore, (state) => {
    const entry = launchId ? state.entries[launchId] : undefined;
    return entry ? entry.hostSeen || entry.startError != null : true;
  });
}

export function useChatLaunchSnapshot(launchId: string | null | undefined): ChatLaunchSnapshot | null {
  return useStore(chatLaunchStore, (state) => (launchId ? state.entries[launchId]?.snapshot ?? null : null));
}

const EMPTY_LANE_ID_SET: ReadonlySet<string> = new Set();
let cachedLaneIdEntries: Record<string, ChatLaunchEntry> | null = null;
let cachedLaneIds: ReadonlySet<string> = EMPTY_LANE_ID_SET;

function pendingLaunchLaneIdsOf(entries: Record<string, ChatLaunchEntry>): ReadonlySet<string> {
  if (entries === cachedLaneIdEntries) return cachedLaneIds;
  const ids = new Set<string>();
  for (const entry of Object.values(entries)) {
    if (entry.snapshot.kind === "chat" && entry.snapshot.phase !== "cancelled") ids.add(entry.snapshot.laneId);
  }
  cachedLaneIdEntries = entries;
  // Keep the previous set's identity when membership did not change, so
  // consumers do not re-render on every stage tick.
  const same = ids.size === cachedLaneIds.size && [...ids].every((id) => cachedLaneIds.has(id));
  if (!same) cachedLaneIds = ids.size ? ids : EMPTY_LANE_ID_SET;
  return cachedLaneIds;
}

/** Lane ids reserved by chat launches that have not been cancelled. */
export function usePendingChatLaunchLaneIds(): ReadonlySet<string> {
  return useStore(chatLaunchStore, (state) => pendingLaunchLaneIdsOf(state.entries));
}

/* ── Narrow subscriptions ──────────────────────────────────────────────────
   A launch snapshot changes many times a second while files check out. The
   Work roster and the chat pane only care about a few fields, so they read
   through an equality gate and re-render only when those fields move. The
   setup card and the sidebar status line subscribe to the full snapshot. */

export function useChatLaunchSelector<T>(select: (state: ChatLaunchState) => T, isEqual: (a: T, b: T) => boolean): T {
  const cacheRef = useRef<{ value: T } | null>(null);
  const getSnapshot = (): T => {
    const next = select(chatLaunchStore.getState());
    const previous = cacheRef.current;
    if (previous && isEqual(previous.value, next)) return previous.value;
    cacheRef.current = { value: next };
    return next;
  };
  return useSyncExternalStore(chatLaunchStore.subscribe, getSnapshot, getSnapshot);
}

export type ChatLaunchRowSource = {
  snapshot: ChatLaunchSnapshot;
  /**
   * Where the chat runs: the entry's binding, or for an ADE Cloud launch the
   * project on its new computer once it is cloned there (`cloud.binding`).
   * The chat's calls route by this.
   */
  binding: OpenProjectBinding | null;
  /** The binding the launch is listed under (the project tab it started in). */
  bindingKey: string;
  pendingEndedAtMs?: number | null;
  bridgeRetired?: boolean;
};

/** Every launch in this window as row sources, in launch-id order. */
export function chatLaunchRowSourcesNow(state: ChatLaunchState = chatLaunchStore.getState()): ChatLaunchRowSource[] {
  return Object.values(state.entries)
    .map((entry) => ({
      snapshot: entry.snapshot,
      // An ADE Cloud launch is listed where it started, and its chat lives on
      // the new computer: route there as soon as the project is cloned.
      binding: entry.snapshot.cloud?.binding ?? entry.binding,
      bindingKey: entry.bindingKey,
      pendingEndedAtMs: entry.pendingEndedAtMs,
      bridgeRetired: Boolean(state.bridgeRetired[entry.launchId]),
    }))
    .sort((a, b) => a.snapshot.launchId.localeCompare(b.snapshot.launchId));
}

function rowSignature(source: ChatLaunchRowSource): string {
  const s = source.snapshot;
  return [
    s.launchId,
    s.kind,
    s.sessionId ?? "",
    s.laneId,
    s.laneName,
    s.title,
    s.modelId ?? "",
    s.startedAt,
    // What decides whether the roster lists a stand-in row (`shouldListChatLaunchRow`,
    // `chatLaunchAwaitsHostRow`).
    s.phase === "cancelled" ? "cancelled" : "live",
    s.sessionCreated ? "created" : "reserved",
    isChatLaunchPending(s) ? "pending" : "started",
    isChatLaunchSucceeded(s) ? "succeeded" : "unsucceeded",
    source.pendingEndedAtMs ?? "",
    source.bridgeRetired ? "retired" : "",
    source.bindingKey,
    source.binding?.key ?? "",
  ].join("\u0001");
}

function sameRowSources(a: ChatLaunchRowSource[], b: ChatLaunchRowSource[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (rowSignature(a[i]!) !== rowSignature(b[i]!)) return false;
  }
  return true;
}

/** Launches as the Work roster needs them: identity, lane, title — not stage ticks. */
export function useChatLaunchRowSources(): ChatLaunchRowSource[] {
  return useChatLaunchSelector((state) => chatLaunchRowSourcesNow(state), sameRowSources);
}

function samePaneSnapshot(a: ChatLaunchSnapshot | null, b: ChatLaunchSnapshot | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.launchId === b.launchId
    && a.kind === b.kind
    && a.phase === b.phase
    && a.sessionId === b.sessionId
    && a.sessionCreated === b.sessionCreated
    && a.agentStarted === b.agentStarted
    && a.laneId === b.laneId
    && a.laneName === b.laneName
    && a.prompt.text === b.prompt.text
    && a.prompt.displayText === b.prompt.displayText
    && a.prompt.attachments.length === b.prompt.attachments.length
    && a.queuedMessages.length === b.queuedMessages.length
    && a.queuedMessages.every((message, index) => (
      message.id === b.queuedMessages[index]?.id
      && (message.deliveryError ?? null) === (b.queuedMessages[index]?.deliveryError ?? null)
    ));
}

/**
 * The launch behind a chat pane, re-rendering only on what the pane acts on
 * (phase, session created, agent started, queued messages). The live setup
 * card reads the full snapshot on its own.
 */
export function useChatLaunchForPane(sessionId: string | null | undefined): ChatLaunchSnapshot | null {
  return useChatLaunchSelector(
    (state) => (sessionId ? state.entries[sessionId]?.snapshot ?? null : null),
    samePaneSnapshot,
  );
}

export type ChatLaunchRowState = {
  startedAt: string;
  /** A chat launch that still owns its chat's first moments (see `isChatLaunchPending`). */
  pending: boolean;
  failed: boolean;
};

function sameRowState(a: ChatLaunchRowState | null, b: ChatLaunchRowState | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.startedAt === b.startedAt && a.pending === b.pending && a.failed === b.failed;
}

/**
 * What a Work sidebar row needs from its launch: whether it is still being set
 * up and whether that failed. Changes a handful of times per launch, so a row
 * never re-renders on checkout progress; the moving status text subscribes on
 * its own through {@link useChatLaunchStatusLine}.
 */
export function useChatLaunchRowState(sessionId: string | null | undefined): ChatLaunchRowState | null {
  return useChatLaunchSelector((state) => {
    const snapshot = sessionId ? state.entries[sessionId]?.snapshot : undefined;
    if (!snapshot) return null;
    const pending = snapshot.kind === "chat" && isChatLaunchPending(snapshot);
    return { startedAt: snapshot.startedAt, pending, failed: pending && snapshot.phase === "failed" };
  }, sameRowState);
}

export type ChatLaunchQueuedState = {
  /** Messages still waiting to reach the chat. */
  count: number;
  /** At least one is being delivered right now (agent started, none failed). */
  sending: boolean;
  /** At least one failed its last delivery attempt. */
  failed: boolean;
};

function sameQueuedState(a: ChatLaunchQueuedState, b: ChatLaunchQueuedState): boolean {
  return a.count === b.count && a.sending === b.sending && a.failed === b.failed;
}

/**
 * The outbox state a session row shows: how many messages a launch still owes
 * this chat, whether delivery is in flight, and whether it failed. Structurally
 * shared, so a row re-renders only when one of those three changes — not on
 * every stage tick.
 */
export function useChatLaunchQueuedState(sessionId: string | null | undefined): ChatLaunchQueuedState {
  return useChatLaunchSelector((state) => {
    const snapshot = sessionId ? state.entries[sessionId]?.snapshot : undefined;
    const queued = snapshot?.queuedMessages ?? [];
    return {
      count: queued.length,
      sending: queued.length > 0
        && queued.every((message) => !message.deliveryError)
        && snapshot?.agentStarted === true,
      failed: queued.some((message) => Boolean(message.deliveryError)),
    };
  }, sameQueuedState);
}

/** The launch's one-line status ("Checking out files · 62%"); re-renders only when the text changes. */
export function useChatLaunchStatusLine(launchId: string | null | undefined): string | null {
  return useStore(chatLaunchStore, (state) => {
    const entry = launchId ? state.entries[launchId] : undefined;
    if (entry?.waitingForWake && entry.snapshot.phase === "running") return entry.waitingForWake;
    return entry ? chatLaunchStatusLine(entry.snapshot) : null;
  });
}

/**
 * A lane's setup now, as its launch words it ("Cloning repository · 62%"),
 * while a launch this window knows still sets the lane up; null once its
 * agent started, or with no such launch. For the cloud lane menu, so a
 * computer that is on but still cloning never reads as plainly ready.
 * Re-renders only when the text changes.
 */
export function useLaneSetupStatusLine(laneId: string | null | undefined): string | null {
  return useStore(chatLaunchStore, (state) => {
    if (!laneId) return null;
    for (const entry of Object.values(state.entries)) {
      const snapshot = entry.snapshot;
      if (snapshot.laneId !== laneId) continue;
      if (snapshot.phase !== "running" && snapshot.phase !== "awaiting-client") continue;
      if (isChatLaunchSucceeded(snapshot)) continue;
      if (entry.waitingForWake) return entry.waitingForWake;
      return chatLaunchStatusLine(snapshot);
    }
    return null;
  });
}
