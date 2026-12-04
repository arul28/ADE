import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { OpenProjectBinding } from "../../../shared/types";
import type {
  WorkPathAction,
  WorkPathBridge,
  WorkPathChangedEvent,
  WorkPathRequest,
  WorkPathResult,
  WorkPathRunView,
  WorkPathSummary,
} from "../../../shared/workPaths";
import { useAppStore } from "../../state/appStore";
import {
  isAccountOwnedCopyKey,
  isReadStillOwned,
  registerAccountOwnedCache,
  useAccountOwnedDropEpoch,
} from "../../state/accountOwnedCaches";
import { accountReadStamp, type AccountReadStamp } from "../../state/accountScopedStorage";

/**
 * The active Path runs of each machine copy the Work list shows.
 *
 * A run lives on its lane's machine, so runs are read per copy: one
 * `{ action: "runs" }` read through the copy's pin when a surface first needs
 * that copy, then kept current by `window.ade.workPaths.onChanged`. No poll,
 * no timer, no per-row read. The list asks once for the set of chats that have
 * runs (`useWorkPathRunChats`); only a chat in that set mounts a reader of its
 * own runs (`useChatWorkPathRuns`), so a chat with no runs costs the list
 * nothing.
 *
 * Runs read through another machine's copy belong to the signed-in account:
 * the cache registers its drop, and a read keeps its answer only while
 * `isReadStillOwned` holds for the stamp taken when it started.
 */

/** The bridge, or null on a build or client that does not have Paths. */
export function workPathBridge(): WorkPathBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window.ade as { workPaths?: Partial<WorkPathBridge> } | undefined)?.workPaths;
  return bridge && typeof bridge.request === "function" && typeof bridge.onChanged === "function"
    ? bridge as WorkPathBridge
    : null;
}

/** A failed call's message, without the IPC wrapper. */
export function workPathError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "") || "Paths could not finish this. Try again.";
}

/**
 * The copy a pin addresses. A pin names one project copy on one machine; no
 * pin (or a pin to the tab's own copy) is the copy the project tab is bound to.
 */
export function workPathCopyKey(pin: OpenProjectBinding | null | undefined, boundKey: string | null): string {
  return pin?.key ?? boundKey ?? "bound";
}

type CopyEntry = {
  key: string;
  pin: OpenProjectBinding | null;
  refs: number;
  /** Active runs by chat, oldest first. A chat's array keeps its identity until that chat's runs change. */
  runsByChat: Map<string, WorkPathRunView[]>;
  loaded: boolean;
  error: string | null;
  /** Moves with each read; a late answer to an older read is dropped. */
  request: number;
  /** Changes that arrived while a read was in flight, replayed over its answer. */
  pending: Map<string, WorkPathChangedEvent> | null;
  /** This copy's change events: the bound copy's stream, or the pinned machine's own pump. */
  unsubscribe: (() => void) | null;
  /**
   * The highest `revision` taken for each run, including runs that left the
   * list. A read, a reply or an event with a lower revision never replaces a
   * newer one; only an explicit read may replace at the same revision.
   */
  seen: Map<string, number>;
  /** Moves on every change to this copy's runs, for readers that re-read on change (the picker). */
  version: number;
  /** This copy's resync signal (the event stream may have dropped events). */
  unsubscribeResync: (() => void) | null;
};

/** A deleted run: nothing may bring it back. */
const GONE = Number.MAX_SAFE_INTEGER;

const copies = new Map<string, CopyEntry>();
const listeners = new Set<() => void>();
/** `${copyKey}\u0000${chatSessionId}` for each chat with at least one active run. Replaced only when membership changes. */
let chatsWithRuns: ReadonlySet<string> = new Set();
/** Copies whose runs read failed. Replaced only when that set or a message changes, so healthy copies cost nothing. */
export type WorkPathCopyError = { copyKey: string; machineName: string | null; error: string };
let copyErrors: readonly WorkPathCopyError[] = [];

const EMPTY_RUNS: WorkPathRunView[] = [];

export function workPathChatKey(copyKey: string, chatSessionId: string): string {
  return `${copyKey}\u0000${chatSessionId}`;
}

function notify(): void {
  const next = new Set<string>();
  for (const entry of copies.values()) {
    for (const [chat, runs] of entry.runsByChat) if (runs.length) next.add(workPathChatKey(entry.key, chat));
  }
  if (next.size !== chatsWithRuns.size || [...next].some((key) => !chatsWithRuns.has(key))) chatsWithRuns = next;
  const errors: WorkPathCopyError[] = [];
  for (const entry of copies.values()) {
    if (entry.error) errors.push({ copyKey: entry.key, machineName: entry.pin?.kind === "remote" ? entry.pin.runtimeName : null, error: entry.error });
  }
  if (errors.length !== copyErrors.length || errors.some((item, index) =>
    item.copyKey !== copyErrors[index]!.copyKey || item.error !== copyErrors[index]!.error)) copyErrors = errors;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function byCreated(a: WorkPathRunView, b: WorkPathRunView): number {
  return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

function groupRuns(runs: readonly WorkPathRunView[]): Map<string, WorkPathRunView[]> {
  const result = new Map<string, WorkPathRunView[]>();
  for (const run of runs) {
    if (run.status !== "active") continue;
    const list = result.get(run.chatSessionId);
    if (list) list.push(run);
    else result.set(run.chatSessionId, [run]);
  }
  for (const list of result.values()) list.sort(byCreated);
  return result;
}

/**
 * One run changed on its copy. The list shows active runs, plus one that
 * completes while it is listed; a cancelled run leaves it. Older revisions are
 * dropped (see `seen`). `replay` re-applies a change buffered during a read
 * over that read's answer: the change was already counted when it arrived, so
 * its own revision is accepted again (the read's older snapshot may lack it).
 *
 * Answers whether the copy changed at all, so every reader is told: a run that
 * is not listed (a completed prerequisite the picker offers) still moves
 * `version`.
 */
function applyChange(entry: CopyEntry, event: WorkPathChangedEvent, replay = false): boolean {
  const seen = entry.seen.get(event.runId) ?? -1;
  if (event.run) {
    if (event.run.revision < seen || (event.run.revision === seen && !replay)) return false;
    entry.seen.set(event.runId, event.run.revision);
  } else {
    entry.seen.set(event.runId, GONE);
  }
  entry.version += 1;
  const chat = event.run?.chatSessionId ?? event.chatSessionId;
  const before = entry.runsByChat.get(chat) ?? EMPTY_RUNS;
  const index = before.findIndex((run) => run.id === event.runId);
  // A run that finishes while it is on screen stays, so the person sees it
  // reach "7 of 7"; the next read of the copy (active runs only) drops it.
  // A cancelled run leaves at once.
  const keep = event.run && (event.run.status === "active" || (event.run.status === "completed" && index >= 0)) ? event.run : null;
  if (index < 0 && !keep) return true;
  if (index >= 0 && keep && before[index] === keep) return true;
  const after = index >= 0 ? before.filter((_, at) => at !== index) : [...before];
  if (keep) {
    after.push(keep);
    after.sort(byCreated);
  }
  if (after.length) entry.runsByChat.set(chat, after);
  else entry.runsByChat.delete(chat);
  return true;
}

/**
 * Follows one copy's change events. The tab's own copy uses the bound stream
 * (no pin); another machine's copy opens that machine's event pump through its
 * pin, so its runs stay current without a poll.
 */
function subscribeCopy(entry: CopyEntry): void {
  const bridge = workPathBridge();
  if (!bridge || entry.unsubscribe) return;
  const bound = useAppStore.getState().projectBinding?.key ?? null;
  const pin = entry.pin && entry.pin.key !== bound ? entry.pin : null;
  entry.unsubscribe = bridge.onChanged((event, copyKey) => {
    if (copies.get(entry.key) !== entry) return;
    // The bound stream follows the tab: drop an event from a copy the tab has left.
    if (copyKey != null && copyKey !== entry.key) return;
    if (entry.pending) entry.pending.set(event.runId, event);
    if (applyChange(entry, event)) notify();
  }, pin);
  // Events may have been dropped (a gap, a runtime restart, a reconnect): read the copy again.
  entry.unsubscribeResync = bridge.onResync((copyKey) => {
    if (copies.get(entry.key) !== entry) return;
    if (copyKey != null && copyKey !== entry.key) return;
    readCopy(entry);
  }, pin);
}

/**
 * A read's answer over the store: each run in it replaces the store's copy
 * unless the store already took a newer revision (an event or reply that
 * landed first); at the same revision the read wins, since an explicit read
 * can show what an event could not (an unavailable fingerprint).
 */
function mergeRead(entry: CopyEntry, runs: readonly WorkPathRunView[]): Map<string, WorkPathRunView[]> {
  const current = new Map<string, WorkPathRunView>();
  for (const list of entry.runsByChat.values()) for (const run of list) current.set(run.id, run);
  const taken: WorkPathRunView[] = [];
  for (const run of runs) {
    const seen = entry.seen.get(run.id) ?? -1;
    if (run.revision < seen) {
      const newer = current.get(run.id);
      if (newer) taken.push(newer);
      continue;
    }
    entry.seen.set(run.id, run.revision);
    taken.push(run);
  }
  return groupRuns(taken);
}

function readCopy(entry: CopyEntry): void {
  const bridge = workPathBridge();
  if (!bridge) return;
  const request = ++entry.request;
  const stamp: AccountReadStamp = accountReadStamp();
  entry.pending = new Map();
  bridge.request({ action: "runs" }, entry.pin).then((result) => {
    if (copies.get(entry.key) !== entry || request !== entry.request || !isReadStillOwned(entry.key, stamp)) return;
    if (result.action !== "runs") return;
    entry.runsByChat = mergeRead(entry, result.runs);
    entry.version += 1;
    // Runs started or changed while the read was in flight: the read's older
    // snapshot may not have them, so replay them over it.
    for (const event of entry.pending?.values() ?? []) applyChange(entry, event, true);
    entry.pending = null;
    entry.loaded = true;
    entry.error = null;
    notify();
  }, (error: unknown) => {
    if (copies.get(entry.key) !== entry || request !== entry.request || !isReadStillOwned(entry.key, stamp)) return;
    entry.pending = null;
    entry.error = workPathError(error);
    notify();
  });
}

function retain(key: string, pin: OpenProjectBinding | null): () => void {
  let entry = copies.get(key);
  if (!entry) {
    entry = {
      key, pin, refs: 0, runsByChat: new Map(), loaded: false, error: null, request: 0, pending: null,
      unsubscribe: null, seen: new Map(), version: 0, unsubscribeResync: null,
    };
    copies.set(key, entry);
    subscribeCopy(entry);
    readCopy(entry);
  } else if (!entry.pin && pin) {
    // Same copy (same key); later calls carry the row's pin.
    entry.pin = pin;
  }
  entry.refs += 1;
  const held = entry;
  return () => {
    held.refs -= 1;
    if (held.refs > 0 || copies.get(key) !== held) return;
    copies.delete(key);
    held.request += 1;
    held.unsubscribe?.();
    held.unsubscribe = null;
    held.unsubscribeResync?.();
    held.unsubscribeResync = null;
    notify();
  };
}

// Another machine's runs belong to the account that read them. The drop also
// moves `useAccountOwnedDropEpoch`, so mounted lists retain and read again.
// Each account-owned entry is deleted outright (its read cancelled, its events
// detached), so every holder's epoch re-run creates, subscribes and reads it
// again, whatever order the holders release and retain in.
registerAccountOwnedCache("workPathRuns", () => {
  let changed = false;
  for (const [key, entry] of [...copies]) {
    if (!isAccountOwnedCopyKey(key)) continue;
    entry.request += 1;
    entry.pending = null;
    entry.unsubscribe?.();
    entry.unsubscribe = null;
    entry.unsubscribeResync?.();
    entry.unsubscribeResync = null;
    copies.delete(key);
    changed = true;
  }
  // An open picker for another machine's chat belongs to the previous account.
  if (pickerTarget && isAccountOwnedCopyKey(pickerTarget.pin?.key)) openWorkPathPicker(null);
  if (stepTarget && isAccountOwnedCopyKey(stepTarget.copyKey)) openWorkPathStep(null);
  if (changed) notify();
});

/**
 * Keeps the runs of each given copy loaded while mounted and answers the set
 * of chats (`workPathChatKey(copyKey, chatSessionId)`) that have an active
 * run. The set keeps its identity until a chat gains its first run or loses
 * its last, so a run's step moving does not re-render the list.
 */
export function useWorkPathRunChats(pins: ReadonlyArray<OpenProjectBinding | null>): ReadonlySet<string> {
  const boundKey = useAppStore((state) => state.projectBinding?.key ?? null);
  const dropEpoch = useAccountOwnedDropEpoch();
  // Keyed on the copies' keys, never on the pin objects: a pin rebuilt with
  // the same key must not drop and re-read its runs.
  const wanted = useMemo(() => {
    const byKey = new Map<string, OpenProjectBinding | null>();
    for (const pin of pins) {
      // No pin and no bound copy yet: nothing names a machine, so nothing is read.
      if (!pin && !boundKey) continue;
      const key = workPathCopyKey(pin, boundKey);
      // Keep the row's pin when it has one, the tab's own copy included
      // (preload `isBoundCopyPin` makes that cost what no pin costs). Null
      // only when no row on this copy named its machine.
      if (!byKey.get(key)) byKey.set(key, pin ?? null);
    }
    return byKey;
  }, [pins, boundKey]);
  const signature = [...wanted].map(([key, pin]) => `${key}\u0002${pin ? "pin" : ""}`).sort().join("\u0001");
  useEffect(() => {
    if (!workPathBridge()) return undefined;
    const releases = [...wanted].map(([key, pin]) => retain(key, pin));
    return () => {
      for (const release of releases) release();
    };
    // `wanted` changes identity with `pins`; the signature is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, dropEpoch]);
  return useSyncExternalStore(subscribe, () => chatsWithRuns, () => chatsWithRuns);
}

/**
 * The active runs of one chat on one copy, from the shared store. Mount this
 * only for a chat `useWorkPathRunChats` listed, or under a surface that keeps
 * the copy loaded (`useWorkPathRunChats`).
 */
export function useChatWorkPathRuns(copyKey: string, chatSessionId: string): WorkPathRunView[] {
  const read = useCallback(
    () => copies.get(copyKey)?.runsByChat.get(chatSessionId) ?? EMPTY_RUNS,
    [copyKey, chatSessionId],
  );
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * For a chat subtree (`useChatRuntimeScope().pin`): keeps that chat's copy
 * loaded and answers the chat's active runs and the copy key.
 */
export function useWorkPathRunsForChat(pin: OpenProjectBinding | null, chatSessionId: string): { copyKey: string; runs: WorkPathRunView[] } {
  const boundKey = useAppStore((state) => state.projectBinding?.key ?? null);
  const copyKey = workPathCopyKey(pin, boundKey);
  useWorkPathRunChats(useMemo(() => [pin], [pin?.key])); // eslint-disable-line react-hooks/exhaustive-deps
  return { copyKey, runs: useChatWorkPathRuns(copyKey, chatSessionId) };
}

/** Copies whose runs could not be read, for one quiet line where the list draws them. */
export function useWorkPathCopyErrors(): readonly WorkPathCopyError[] {
  return useSyncExternalStore(subscribe, () => copyErrors, () => copyErrors);
}

/** Reads a copy's runs again after a failure. */
export function retryWorkPathCopy(copyKey: string): void {
  const entry = copies.get(copyKey);
  if (!entry) return;
  entry.error = null;
  notify();
  readCopy(entry);
}

/** A started or changed run, from a call's answer, before (or without) its change event. */
function storeRun(copyKey: string, run: WorkPathRunView): void {
  const entry = copies.get(copyKey);
  if (!entry) return;
  const event: WorkPathChangedEvent = { chatSessionId: run.chatSessionId, runId: run.id, run };
  entry.pending?.set(run.id, event);
  if (applyChange(entry, event)) notify();
}

async function call(request: WorkPathRequest, pin: OpenProjectBinding | null): Promise<WorkPathResult> {
  const bridge = workPathBridge();
  if (!bridge) throw new Error("This version of the app cannot run Paths.");
  return bridge.request(request, pin);
}

/**
 * A person's act on a run (approve, send back, waive, recheck, cancel),
 * sent to the run's machine through the chat's pin.
 */
export function useWorkPathAct(copyKey: string, pin: OpenProjectBinding | null, chatSessionId: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = useCallback(async (runId: string, action: WorkPathAction): Promise<boolean> => {
    setBusy(true);
    setError(null);
    const stamp = accountReadStamp();
    try {
      const result = await call({ action: "act", runId, chatSessionId, act: action }, pin);
      if ((result.action === "acted" || result.action === "started") && isReadStillOwned(copyKey, stamp)) storeRun(copyKey, result.run);
      return true;
    } catch (failure) {
      setError(workPathError(failure));
      return false;
    } finally {
      setBusy(false);
    }
    // Keyed on the pin's key: the same copy answers a rebuilt pin.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [copyKey, pin?.key, chatSessionId]);
  return { act, busy, error, clearError: useCallback(() => setError(null), []) };
}

/**
 * The Paths a chat on this copy can start (skills checked at the chat's lane),
 * read when the picker opens. `reload` reads them again in place, keeping the
 * shown list until the new one arrives (a Path changed since it was opened).
 */
export function useWorkPathDefinitions(copyKey: string, pin: OpenProjectBinding | null, chatSessionId: string) {
  const [definitions, setDefinitions] = useState<WorkPathSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const dropEpoch = useAccountOwnedDropEpoch();
  useEffect(() => {
    setDefinitions(null);
    setError(null);
  }, [copyKey, pin?.key, chatSessionId, dropEpoch]);
  useEffect(() => {
    let alive = true;
    const stamp = accountReadStamp();
    call({ action: "definitions", chatSessionId }, pin).then((result) => {
      if (!alive || !isReadStillOwned(copyKey, stamp) || result.action !== "definitions") return;
      setDefinitions(result.definitions);
      setError(null);
    }, (failure: unknown) => {
      if (alive && isReadStillOwned(copyKey, stamp)) setError(workPathError(failure));
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [copyKey, pin?.key, chatSessionId, dropEpoch, reloads]);
  const reload = useCallback(() => setReloads((value) => value + 1), []);
  return { definitions, error, reload };
}

/**
 * Starts a Path on a chat, on the chat's machine. Answers the new run, or
 * `{ stale: true }` when the account changed while it was starting: the
 * caller then shows nothing (neither the run nor an error) from that reply.
 */
export async function startWorkPath(
  copyKey: string,
  pin: OpenProjectBinding | null,
  chatSessionId: string,
  /** The Path as the person reviewed it in the picker; the runtime refuses a definition that changed since. */
  definition: Pick<WorkPathSummary, "id" | "digest" | "source">,
  bindings: Record<string, string>,
): Promise<{ stale: false; run: WorkPathRunView } | { stale: true }> {
  const stamp = accountReadStamp();
  let result: WorkPathResult;
  try {
    result = await call({ action: "start", chatSessionId, pathId: definition.id, digest: definition.digest, source: definition.source, bindings }, pin);
  } catch (error) {
    if (!isReadStillOwned(copyKey, stamp)) return { stale: true };
    throw error;
  }
  if (!isReadStillOwned(copyKey, stamp)) return { stale: true };
  if (result.action !== "started" && result.action !== "acted") throw new Error("Paths answered with something unexpected. Try again.");
  storeRun(copyKey, result.run);
  return { stale: false, run: result.run };
}

/**
 * Which runs are expanded. Kept outside React so a row that unmounts (a
 * collapsed lane group, a filter) opens its runs the way it left them. Holds
 * only run ids and booleans, no account data.
 */
const expandedRuns = new Map<string, boolean>();
const EXPANDED_LIMIT = 500;

export function isWorkPathRunExpanded(runId: string): boolean {
  return expandedRuns.get(runId) ?? true;
}

export function setWorkPathRunExpanded(runId: string, expanded: boolean): void {
  expandedRuns.delete(runId);
  expandedRuns.set(runId, expanded);
  if (expandedRuns.size > EXPANDED_LIMIT) expandedRuns.delete(expandedRuns.keys().next().value!);
}

/**
 * The open "Run a Path" picker. One host (`WorkPathPickerHost`, mounted with
 * the Work row menu) draws it, so the picker outlives the row or the menu that
 * opened it (a chat's last run ending unmounts its runs block).
 */
export type WorkPathPickerTarget = { pin: OpenProjectBinding | null; chatSessionId: string; laneId: string | null };
let pickerTarget: WorkPathPickerTarget | null = null;
const pickerListeners = new Set<() => void>();

export function openWorkPathPicker(target: WorkPathPickerTarget | null): void {
  pickerTarget = target;
  for (const listener of pickerListeners) listener();
}

export function useWorkPathPickerTarget(): WorkPathPickerTarget | null {
  return useSyncExternalStore(
    (listener) => {
      pickerListeners.add(listener);
      return () => pickerListeners.delete(listener);
    },
    () => pickerTarget,
    () => pickerTarget,
  );
}

/** Moves whenever the copy's runs change (events, replies, reads, resyncs). */
function useCopyVersion(copyKey: string): number {
  const read = useCallback(() => copies.get(copyKey)?.version ?? -1, [copyKey]);
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * The runs a new run on this chat could bind to: every run on the chat's lane,
 * completed ones and other chats' included (`scope: "bindable"`). Read through
 * the chat's pin when the picker opens, and again whenever the copy's runs
 * change while it is open (its change events or a resync). No poll. Keep the
 * copy loaded (`useWorkPathRunChats`) beside it.
 */
export function useBindableWorkPathRuns(copyKey: string, pin: OpenProjectBinding | null, chatSessionId: string): WorkPathRunView[] {
  const [runs, setRuns] = useState<WorkPathRunView[]>(EMPTY_RUNS);
  const version = useCopyVersion(copyKey);
  const dropEpoch = useAccountOwnedDropEpoch();
  const requestRef = useRef(0);
  useEffect(() => {
    const request = ++requestRef.current;
    const stamp = accountReadStamp();
    call({ action: "runs", chatSessionId, scope: "bindable" }, pin).then((result) => {
      if (request !== requestRef.current || !isReadStillOwned(copyKey, stamp) || result.action !== "runs") return;
      setRuns(result.runs);
    }, () => { /* The picker keeps the last answer; the next change reads again. */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [copyKey, pin?.key, chatSessionId, version, dropEpoch]);
  useEffect(() => () => { requestRef.current += 1; }, []);
  // A new account starts empty, never with the last account's runs.
  useEffect(() => { setRuns(EMPTY_RUNS); }, [copyKey, chatSessionId, dropEpoch]);
  return runs;
}

/**
 * The open step detail. Held outside the row, like the picker, so it stays
 * open when its chat's row moves or remounts (the chat starts or ends a turn,
 * a lane group folds) and when the step it shows completes. It closes when
 * the person closes it or its run leaves the copy.
 */
export type WorkPathStepTarget = { copyKey: string; pin: OpenProjectBinding | null; chatSessionId: string; runId: string; stepId: string };
let stepTarget: WorkPathStepTarget | null = null;
const stepListeners = new Set<() => void>();

export function openWorkPathStep(target: WorkPathStepTarget | null): void {
  stepTarget = target;
  for (const listener of stepListeners) listener();
}

export function useWorkPathStepTarget(): WorkPathStepTarget | null {
  return useSyncExternalStore(
    (listener) => {
      stepListeners.add(listener);
      return () => stepListeners.delete(listener);
    },
    () => stepTarget,
    () => stepTarget,
  );
}
