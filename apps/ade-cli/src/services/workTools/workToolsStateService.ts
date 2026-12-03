import fs from "node:fs";
import path from "node:path";
import { resolvePathWithinRoot } from "../../../../desktop/src/main/services/shared/utils";
import type { Logger } from "../../../../desktop/src/main/services/logging/logger";
import type {
  AppControlStatus,
  DevServerRecord,
  DevServersArgs,
  DevServersResult,
  DevServerStopArgs,
  DevServerStopResult,
} from "../../../../desktop/src/shared/types";
import type { BuiltInBrowserRuntimeStatus } from "../../../../desktop/src/shared/types/builtInBrowserRuntimeStatus";
// Shared, not main: this is a plain Node process, and a value-import of an
// Electron-main module would pull `electron` into it.
import { BUILT_IN_BROWSER_PRESENCE_EXPIRY_MS } from "../../../../desktop/src/shared/types/builtInBrowser";
import type {
  BuiltInBrowserRemoteInputEvent,
  BuiltInBrowserRemoteTabFrame,
  BuiltInBrowserRemoteViewport,
} from "../../../../desktop/src/shared/types/builtInBrowser";
import { normalizeBuiltInBrowserRemoteViewport } from "../../../../desktop/src/shared/builtInBrowserEmulation";
import { DesktopBridgeUnavailableError } from "../builtInBrowser/desktopBridgeClient";
import {
  MAC_DESKTOP_OBSERVATION_CACHE_SEGMENTS,
  macDesktopVisibleNotParked,
  reduceMacDesktopNotParked,
} from "../../../../desktop/src/shared/types/macDesktop";
import type {
  MacDesktopEventPayload,
  MacDesktopNotParked,
  MacDesktopServiceApi,
  MacDesktopStatus,
} from "../../../../desktop/src/shared/types/macDesktop";
import {
  isWorkToolId,
  type WorkToolId,
  type WorkToolsAgentBrowserPresence,
  type WorkToolsAppControlState,
  type WorkToolsGetLaneStateArgs,
  type WorkToolsReadObservationPreviewArgs,
  type WorkToolsSetActiveToolArgs,
  type WorkToolsBrowserState,
  type WorkToolsLaneState,
  type WorkToolsMacDesktopState,
  type WorkToolsObservation,
  type WorkToolsObservationPreview,
} from "../../../../desktop/src/shared/types/workTools";
import type { WorkToolShowResult } from "../../../../desktop/src/shared/types/workToolShow";
import type { AgentDeviceActivity, WorkToolShowRequests } from "./workToolShowRequests";
import { resolveProjectAdeDir } from "../../../../desktop/src/shared/adeDirNames";

/**
 * Aggregates the Work tools pane's state for one lane so read-only clients
 * (iOS, hosted web) can see what the desktop is doing without being able to
 * drive it.
 *
 * Three different owners feed this, and the difference matters:
 *
 * - `activeTool` and `openTools` are **published by the desktop renderer**.
 *   Nothing else knows which tabs the pane has or which one is showing — it is
 *   renderer UI state, not runtime state. They are
 *   held in memory only: a lost desktop must not leave the phone claiming a
 *   pane is open, and the desktop re-publishes on reconnect. Deliberately NOT a
 *   cr-sqlite table, because a replicated row would outlive the desktop that
 *   meant it and would make an ephemeral view preference permanent, per-device
 *   state that then has to be reconciled across machines.
 * - `browser` is **pulled from the desktop bridge**. The browser lives in the
 *   desktop's Electron main process; the daemon proxies `built_in_browser.*`
 *   over a socket, scoped to THIS daemon's project. No desktop attached means no
 *   browser to describe — that is `browser: null` with
 *   `browserUnavailable: "desktop_not_attached"`, an ordinary state, not an
 *   error. A desktop that is attached but has no window open for this project
 *   is `"desktop_not_attached_for_project"`, and one that HAS this project open
 *   but has never used its Browser pane is `"browser_pane_not_opened"`: both
 *   ordinary, both deliberately not answered out of another project's window
 *   collection, and worded apart because only the first means "open something".
 * - `macDesktop` is **read in-process** from the runtime's own Mac Desktop
 *   service, when it has one. It is never polled: the service pushes a
 *   `MacDesktopEventPayload` on every edge that changes the lane's screen, and
 *   each one schedules the same debounced `work_tools_state_changed` a tab
 *   switch does, so a phone re-reads exactly when there is something new. A
 *   runtime with no such service (any non-macOS host, and any host built before
 *   it) reports `macDesktop: null`, which every client hides the tool on.
 * - `appControl` is **read in-process** from the daemon's own App Control
 *   service, which is why it survives a desktop that has quit.
 *
 * Screenshots never travel with the state. Observations are written to disk by
 * the desktop already; this service reports the newest one's path and lets a
 * client fetch bytes through `readObservationPreview`, so neither the change
 * event nor a routine state poll carries an image.
 */

/** Roots the desktop writes observations into, relative to the project root. */
// Relative to the project's data folder (`resolveProjectAdeDir`).
const BROWSER_OBSERVATION_CACHE_DIR = path.join("cache", "browser-observations");
const APP_CONTROL_OBSERVATION_CACHE_DIR = path.join("cache", "app-control-observations");
/**
 * Where the Mac Desktop service writes its observation screenshots. Listed
 * here so `readObservationPreview` serves a lane-desktop frame through the
 * exact same path-checked route the browser's frames use — a second route
 * would be a second place to get the containment check wrong. The segments come
 * from the shared contract the writer joins too: a reader that disagrees with
 * the writer serves nothing, silently.
 */
const MAC_DESKTOP_OBSERVATION_CACHE_DIR = path.join(...MAC_DESKTOP_OBSERVATION_CACHE_SEGMENTS);

/**
 * How deep to walk an observation root. The browser nests
 * `<collectionKey>/<tabId>/<obs>.json` and App Control nests `<sessionId>/`, so
 * three levels covers both with room to spare while keeping a corrupted or
 * user-created tree from turning a state read into a filesystem crawl.
 */
const OBSERVATION_SCAN_MAX_DEPTH = 3;
/** Hard ceiling on files examined per root, for the same reason. */
const OBSERVATION_SCAN_MAX_ENTRIES = 400;

/** Matches the computer-use artifact preview cap: a preview, not a download. */
const OBSERVATION_PREVIEW_SIZE_CAP = 10 * 1024 * 1024;

const OBSERVATION_PREVIEW_MIME_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

/**
 * Coalescing window for `work_tools_state_changed`. Tab switching is a
 * keyboard-speed action — a user flicking through the picker would otherwise
 * emit one event per keystroke to every pinned phone and browser. The trailing
 * edge wins so the event always describes the tool the user landed on.
 */
export const WORK_TOOLS_STATE_EVENT_DEBOUNCE_MS = 250;

/**
 * How long a lane state read waits for the Mac Desktop status before it
 * answers with the last status it has for the lane.
 *
 * `getStatus` waits for the driver's health (up to 5 s) and then for the
 * lane's windows (up to 4 s). The driver serves every request on one thread,
 * so while an agent drives the screen or a stream starts, both waits can run
 * to their limits. The phone waits 8 s for the whole lane state and then
 * drops every lane tool chip, so a display that was up the whole time went
 * missing on the phone. The last status stays right about the display because
 * `display-created` and `display-destroyed` update it.
 */
export const WORK_TOOLS_MAC_DESKTOP_STATUS_DEADLINE_MS = 2_000;

export type WorkToolsBrowserStatusReader = () => Promise<BuiltInBrowserRuntimeStatus>;
/** Reads one lane's App Control status: sessions are per lane. */
export type WorkToolsAppControlStatusReader = (laneId: string) => AppControlStatus | Promise<AppControlStatus>;

/**
 * The slice of the Mac Desktop service this aggregator is allowed to hold.
 *
 * Deliberately `Pick<…, "getStatus">` plus the subscription rather than the
 * whole `MacDesktopServiceApi`: a read-only mirror must not be able to start a
 * display, take a lease, or move a pointer, and the narrow type is what makes
 * that a compile error rather than a code-review note.
 */
export type WorkToolsMacDesktopReader = Pick<MacDesktopServiceApi, "getStatus"> & {
  subscribe(listener: (event: MacDesktopEventPayload) => void): () => void;
};

export type WorkToolsStateServiceArgs = {
  projectRoot: string;
  /**
   * Reads `built_in_browser.getStatus` through the desktop bridge. Rejecting
   * (no desktop on this machine) is expected and is reported as absence.
   * Omitted entirely on a runtime with no bridge at all.
   */
  getBrowserStatus?: WorkToolsBrowserStatusReader | null;
  /**
   * One browser tab's newest frame, from this machine's desktop (Take a look
   * from another machine or the phone). Absent with no bridge.
   */
  captureBrowserTabFrame?: ((input: {
    tabId: string;
    maxWidth: number | null;
    viewport?: BuiltInBrowserRemoteViewport | null;
  }) => Promise<BuiltInBrowserRemoteTabFrame | null>) | null;
  /** A person's input into one browser tab from another machine (Take control). */
  sendBrowserTabInput?: ((input: { tabId: string; event: BuiltInBrowserRemoteInputEvent }) => Promise<{ ok: boolean }>) | null;
  /** The daemon's own App Control service, when it has one. */
  getAppControlStatus?: WorkToolsAppControlStatusReader | null;
  /**
   * The runtime's Mac Desktop service. Absent on every non-macOS host and on
   * any build without it; absence reads as "the tool does not exist here", not
   * as an error, exactly as `getBrowserStatus` does.
   */
  macDesktopService?: WorkToolsMacDesktopReader | null;
  /** Emits `work_tools_state_changed`. Already debounced when it fires. */
  onStateChanged?: (laneId: string) => void;
  debounceMs?: number;
  logger?: Logger | null;
  /**
   * `ade ui show`: asks the desktop renderers to put a surface of a chat on
   * screen. Absent on a runtime that publishes no runtime events.
   */
  showRequests?: WorkToolShowRequests | null;
  /**
   * Dev servers this runtime's lanes are running. Read by every desktop on the
   * project, including one on another machine, which has no other way to know.
   */
  devServers?: {
    list(args: DevServersArgs): Promise<DevServerRecord[]>;
    /** What is already known, without a fresh scan: cheap enough for every lane-state read. */
    listKnown?(args: DevServersArgs): DevServerRecord[];
    probePort(port: number): Promise<boolean>;
    /** Stop a server one chat's agent started; ownership is decided again here. */
    stop?(args: DevServerStopArgs): Promise<DevServerStopResult>;
  } | null;
};

/**
 * How long after an agent's last browser command this service keeps EXPECTING
 * presence, so it knows when to tell clients to look again.
 *
 * The same window the desktop expires on, plus a margin: the re-read this
 * schedules must land after the desktop has actually dropped the entry, or
 * every client would refresh once, still see the agent, and then sit on a stale
 * badge until something else moved.
 */
export const WORK_TOOLS_PRESENCE_EVENT_WINDOW_MS = BUILT_IN_BROWSER_PRESENCE_EXPIRY_MS + 500;

export type WorkToolsStateService = {
  setActiveTool(args: WorkToolsSetActiveToolArgs): { ok: true };
  /**
   * A person is watching a tool on a cloud computer (Linux Desktop, a preview),
   * once a minute. A plain answer here: the keep-awake counts the call itself.
   */
  noteWatching(): { ok: true };
  /**
   * An agent-authenticated browser command just passed through this daemon.
   *
   * Event scheduling only — it publishes nothing. The presence STATE is the
   * desktop's (see `agentBrowserPresence` on the lane state, read through the
   * bridge), and this side deliberately keeps no copy of it to disagree with.
   * What the daemon uniquely knows is *when* a client's answer just went stale:
   * it proxies every `ade browser` call, so it can fire the lane-state event the
   * moment an agent starts browsing, and again once the desktop's twenty-second
   * window has elapsed. Without it a phone would learn both edges only on
   * whatever poll happened next.
   */
  noteAgentBrowserActivity(
    args: { laneId: string | null; chatSessionId: string | null },
  ): { started: boolean; sequence: number };
  /**
   * That command never ran, and this call is what said it had.
   *
   * The leading edge fires BEFORE the dispatch, so a `wait` or a slow navigate
   * is visible for the minutes it takes rather than only once it is over. The
   * price is that a call which throws has already told every phone an agent
   * picked up the browser. Undoing is only correct for the caller that opened
   * the window — a failure in the middle of a busy agent's stream must not
   * retract presence the rest of that stream still justifies — so this is
   * called only when {@link noteAgentBrowserActivity} reported `started`, and
   * carries the `sequence` that call returned. If any later command re-armed
   * the window in the meantime the sequence no longer matches and the undo is
   * dropped: retracting then would drop presence on the phone while the
   * desktop's own guarded tracker stayed lit, and the two would disagree until
   * the next command healed it.
   */
  clearAgentBrowserActivity(
    args: { laneId: string | null; chatSessionId: string | null; sequence: number },
  ): void;
  getLaneState(args: WorkToolsGetLaneStateArgs): Promise<WorkToolsLaneState>;
  readObservationPreview(
    args: WorkToolsReadObservationPreviewArgs,
  ): Promise<WorkToolsObservationPreview | null>;
  /**
   * A browser tab's newest frame, for a person watching from another machine
   * or the phone. Each call renews a short watch on the desktop; frames stop a
   * few seconds after the last one. Null when the tab is not on this machine.
   */
  readBrowserTabFrame(args: { tabId?: unknown; maxWidth?: unknown; viewport?: unknown } | null): Promise<BuiltInBrowserRemoteTabFrame | null>;
  /** A person's click, scroll or typing into a browser tab from another machine. */
  sendBrowserTabInput(args: { tabId?: unknown; event?: unknown } | null): Promise<{ ok: boolean }>;
  /**
   * Ask the desktop showing this chat to open a surface, and report what it
   * did: shown, held until the user opens the chat, or no desktop at all.
   */
  show(args: unknown): Promise<WorkToolShowResult>;
  /** A desktop renderer answering {@link show}. User clients only. */
  acknowledgeShow(args: unknown): { ok: boolean };
  /** Dev servers this machine's lanes are running, for the Browser on any machine. */
  listDevServers(args?: DevServersArgs | null): Promise<DevServersResult>;
  /** Is anything listening on this machine's loopback port? Never sends it a byte. */
  probePort(args: { port?: unknown } | null): Promise<boolean>;
  /** Stop a dev server one chat's agent started, on this machine. */
  stopDevServer(args: unknown): Promise<DevServerStopResult>;
  /** An agent drove this chat's Apple device; see `WorkToolShowRequests`. */
  noteAgentAppleActivity(args: AgentDeviceActivity): boolean;
  /** An agent drove this chat's lane Mac Desktop; see `WorkToolShowRequests`. */
  noteAgentMacDesktopActivity(args: AgentDeviceActivity): boolean;
  /** An agent drove this chat's lane App Control app; see `WorkToolShowRequests`. */
  noteAgentAppControlActivity(args: AgentDeviceActivity): boolean;
  /** An agent drove this chat's lane Android emulator; see `WorkToolShowRequests`. */
  noteAgentAndroidActivity(args: AgentDeviceActivity): boolean;
  /** Test/diagnostic hook: flushes a pending debounced event immediately. */
  flushPendingEvents(): void;
  dispose(): void;
};

type ActiveToolEntry = {
  tool: WorkToolId | null;
  /** The lane's open tabs in strip order, `tool` among them. */
  openTools: WorkToolId[];
  updatedAt: string;
};

/**
 * The published tab strip, normalized.
 *
 * Unknown ids are dropped rather than rejected — a newer desktop may know a
 * tool this daemon does not, and a mirror that refuses the whole publish would
 * blank the phone's view of a pane that is perfectly fine. Duplicates are
 * collapsed because the strip is a set with an order, and the active tool is
 * appended when it is missing: a tab is on screen, so it is open by definition.
 *
 * An absent list is the older desktop's publish, which had exactly one tab.
 */
function normalizeOpenTools(
  value: readonly unknown[] | null | undefined,
  activeTool: WorkToolId | null,
): WorkToolId[] {
  if (value == null) return activeTool ? [activeTool] : [];
  const open: WorkToolId[] = [];
  for (const entry of value) {
    if (!isWorkToolId(entry) || open.includes(entry)) continue;
    open.push(entry);
  }
  if (activeTool && !open.includes(activeTool)) open.push(activeTool);
  return open;
}

function sameTools(a: readonly WorkToolId[], b: readonly WorkToolId[]): boolean {
  return a.length === b.length && a.every((tool, index) => tool === b[index]);
}

type ObservationRecord = {
  filePath: string;
  capturedAt: string;
  caption: string | null;
  ownerLaneId: string | null;
};

function trimmedOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : null;
}

function requireLaneId(value: unknown, action: string): string {
  const laneId = trimmedOrNull(value);
  if (!laneId) throw new Error(`${action} requires laneId.`);
  return laneId;
}

/**
 * Builds the one-line caption under a frame. The observation JSON records the
 * page it was taken on, not the action that triggered it, so URL-then-title is
 * the most specific thing actually available; an untitled blank tab gets no
 * caption rather than a misleading one.
 */
function observationCaption(record: Record<string, unknown>): string | null {
  return trimmedOrNull(record.title) ?? trimmedOrNull(record.url);
}

async function readObservationJson(filePath: string): Promise<ObservationRecord | null> {
  let raw: string;
  try {
    raw = await fs.promises.readFile(filePath, "utf8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const imagePath = trimmedOrNull(record.filePath);
  const capturedAt = trimmedOrNull(record.capturedAt);
  if (!imagePath || !capturedAt) return null;
  return {
    filePath: imagePath,
    capturedAt,
    caption: observationCaption(record),
    ownerLaneId: trimmedOrNull(record.ownerLaneId),
  };
}

/** Bounded breadth-first sweep for `*.json` observation sidecars. */
async function listObservationJsonPaths(root: string): Promise<string[]> {
  const found: string[] = [];
  let queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (queue.length && found.length < OBSERVATION_SCAN_MAX_ENTRIES) {
    const next: Array<{ dir: string; depth: number }> = [];
    for (const { dir, depth } of queue) {
      let entries: import("node:fs").Dirent[];
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (found.length >= OBSERVATION_SCAN_MAX_ENTRIES) break;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (depth < OBSERVATION_SCAN_MAX_DEPTH) next.push({ dir: full, depth: depth + 1 });
          continue;
        }
        if (entry.isFile() && entry.name.endsWith(".json")) found.push(full);
      }
    }
    queue = next;
  }
  return found;
}

/**
 * Newest observation under `root`, optionally restricted to one lane.
 *
 * Lane filtering is opportunistic on purpose: the browser stamps
 * `ownerLaneId` on an observation only when a chat claimed the tab, so an
 * unclaimed tab's frame has none. Dropping those would leave the most common
 * case — a user browsing in the pane by hand — with no frame at all, so an
 * unowned observation is treated as belonging to whoever asks.
 */
async function findLatestObservation(
  root: string,
  laneId: string,
): Promise<WorkToolsObservation | null> {
  const jsonPaths = await listObservationJsonPaths(root);
  let best: ObservationRecord | null = null;
  for (const jsonPath of jsonPaths) {
    const record = await readObservationJson(jsonPath);
    if (!record) continue;
    if (record.ownerLaneId && record.ownerLaneId !== laneId) continue;
    if (!best || record.capturedAt > best.capturedAt) best = record;
  }
  if (!best) return null;
  return {
    path: best.filePath,
    capturedAt: best.capturedAt,
    caption: best.caption,
  };
}

function summarizeBrowser(
  status: BuiltInBrowserRuntimeStatus,
  laneId: string,
): WorkToolsBrowserState {
  // A tab claimed by ANOTHER lane belongs to that lane's pane, not this one.
  // Unclaimed tabs are shared browsing and stay visible everywhere.
  // A handed-off tab has no lease — it is the human's until they hand it back —
  // so fall back to the lane whose lease is waiting to be restored. Otherwise
  // the tab the lane is actually blocked on would leak into every other pane.
  const tabs = status.tabs
    .map((tab) => ({ tab, laneOwner: tab.ownerLaneId ?? tab.handoff?.previousOwner.laneId ?? null }))
    .filter(({ laneOwner }) => !laneOwner || laneOwner === laneId)
    .map(({ tab }) => ({
      id: tab.id,
      title: trimmedOrNull(tab.title),
      url: trimmedOrNull(tab.url),
      ownerChatSessionId: trimmedOrNull(tab.ownerChatSessionId)
        ?? trimmedOrNull(tab.handoff?.previousOwner.chatSessionId),
      recording: tab.recording,
      active: tab.id === status.activeTabId,
      handoffReason: trimmedOrNull(tab.handoff?.reason),
      pendingHttpAuth: tab.pendingHttpAuth ?? null,
    }));
  return {
    activeTabId: tabs.some((tab) => tab.active) ? status.activeTabId : null,
    tabs,
    latestObservation: null,
  };
}

/**
 * Which chats in THIS lane are driving the browser right now.
 *
 * The desktop scopes its answer to the project; the lane is this side's cut,
 * and it follows the tab rule exactly: an entry stamped with another lane
 * belongs to that lane's pane, and one with no lane at all (a personal chat) is
 * shared browsing that stays visible. A phone showing lane A must not light up
 * because a chat in lane B opened a page.
 *
 * `status.presence` is optional on the wire — a desktop older than this field
 * simply cannot say — and an absent list reads as "nobody", never as an error.
 */
function summarizeAgentPresence(
  status: BuiltInBrowserRuntimeStatus,
  laneId: string,
): WorkToolsAgentBrowserPresence[] {
  return (status.presence ?? [])
    .filter((entry) => {
      const entryLane = trimmedOrNull(entry?.laneId);
      return !entryLane || entryLane === laneId;
    })
    .flatMap((entry) => {
      const chatSessionId = trimmedOrNull(entry?.chatSessionId);
      const since = trimmedOrNull(entry?.since);
      const lastActivityAt = trimmedOrNull(entry?.lastActivityAt);
      if (!chatSessionId || !since || !lastActivityAt) return [];
      return [{ chatSessionId, tabId: trimmedOrNull(entry?.tabId), since, lastActivityAt }];
    });
}

/**
 * The lane's macOS seat, cut down to what a client that cannot drive it needs.
 *
 * `lastObservation` deliberately does NOT come from `getStatus` — the status
 * carries no observation, because an element tree is not status. It is kept
 * from the `observation` event instead, which is the only place the newest
 * frame is announced, and it is passed in rather than read here so this stays
 * a pure function of two inputs.
 */
function summarizeMacDesktop(
  status: MacDesktopStatus,
  lastObservation: WorkToolsMacDesktopState["lastObservation"],
  notParked: readonly MacDesktopNotParked[],
): WorkToolsMacDesktopState {
  return {
    supported: status.supported,
    display: status.display,
    windows: status.windows,
    lease: status.lease,
    stream: status.stream,
    permissions: status.permissions,
    // Windows-only host facts; null on a Mac host. A mirror uses this to render
    // the held/locked/setup cards for a Windows-held lane.
    windowsDesktop: status.windowsDesktop ?? null,
    linuxDesktop: status.linuxDesktop ?? null,
    // A frame captured before the display went away describes a screen that no
    // longer exists, so it leaves with the display rather than lingering.
    lastObservation: status.display ? lastObservation : null,
    hostIsLocal: status.hostIsLocal,
    // Same rule the desktop panel folds with, from the same event, and the
    // same "is this worth saying" filter: a mirrored client shows whatever it
    // is handed, so a retry the driver is still working through must not cross
    // the wire at all. Copied out of the tracking list so a later mutation of
    // it cannot reach a published state object.
    notParked: macDesktopVisibleNotParked(notParked, Date.now()),
    // Running and start time only; the file path is host-absolute and the
    // caption is proof metadata, neither of which a viewer needs.
    recording: status.recording
      ? { running: status.recording.running, startedAt: status.recording.startedAt }
      : null,
  };
}

/**
 * The lane an event is about, or null when it is about the whole host.
 *
 * `permission-changed` and `driver-health` are host-wide: a revoked Screen
 * Recording grant changes every lane's answer at once, so they fan out to every
 * lane this service has been asked about rather than naming one.
 */
function macDesktopEventLaneId(event: MacDesktopEventPayload): string | null {
  switch (event.type) {
    case "display-created":
      return event.display.laneId;
    case "display-destroyed":
    case "windows-changed":
    case "observation":
    case "lease-changed":
    case "lease-requested":
      return event.laneId;
    case "stream-started":
    case "stream-status":
    case "stream-stopped":
    case "stream-error":
    case "recording-changed":
      return event.status.laneId;
    case "window-not-parked":
      return event.laneId;
    case "permission-changed":
    case "driver-health":
    // Windows host state is host-wide too: a lock, a holder change, or setup
    // completing changes every lane's answer at once.
    case "windows-desktop-changed":
      return null;
    default: {
      // A new event type is a compile error here until someone decides whether
      // it names a lane or fans out to every lane.
      const unhandled: never = event;
      return unhandled;
    }
  }
}

/** The promise's value, or `settled: false` when `ms` runs out first. */
async function settleWithin<T>(
  promise: Promise<T>,
  ms: number,
): Promise<{ settled: true; value: T } | { settled: false }> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const deadline = new Promise<{ settled: false }>((resolve) => {
    timer = setTimeout(() => resolve({ settled: false }), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([
      promise.then((value) => ({ settled: true as const, value })),
      deadline,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function summarizeAppControl(status: AppControlStatus): WorkToolsAppControlState | null {
  const session = status.activeSession;
  if (!session) return null;
  return {
    appName: trimmedOrNull(session.label) ?? session.appKind,
    status: session.status,
    driver: session.driver,
    latestObservation: null,
  };
}

export function createWorkToolsStateService(
  args: WorkToolsStateServiceArgs,
): WorkToolsStateService {
  const projectRoot = path.resolve(args.projectRoot);
  const debounceMs = args.debounceMs ?? WORK_TOOLS_STATE_EVENT_DEBOUNCE_MS;
  const activeToolByLane = new Map<string, ActiveToolEntry>();
  const pendingEventTimers = new Map<string, ReturnType<typeof setTimeout>>();
  // One timer per browsing chat, holding nothing but "expect this to be gone by
  // then". See `noteAgentBrowserActivity`: presence itself belongs to the
  // desktop, and a second copy here would be a second answer to disagree with.
  const presenceWindowTimers = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; sequence: number }
  >();
  // Process-wide and never reused, so an undo racing a re-arm cannot match.
  let nextPresenceSequence = 1;
  let disposed = false;

  const dataDir = resolveProjectAdeDir(projectRoot);
  const browserObservationRoot = path.join(dataDir, BROWSER_OBSERVATION_CACHE_DIR);
  const appControlObservationRoot = path.join(dataDir, APP_CONTROL_OBSERVATION_CACHE_DIR);
  const macDesktopObservationRoot = path.join(dataDir, MAC_DESKTOP_OBSERVATION_CACHE_DIR);
  // Newest frame per lane, kept from the `observation` event. `getStatus` does
  // not carry one, and re-scanning the cache directory on every state read
  // would turn a poll into a filesystem crawl for a fact the service just told
  // us. Cleared when the lane's display goes away.
  const macDesktopObservationByLane = new Map<
    string,
    NonNullable<WorkToolsMacDesktopState["lastObservation"]>
  >();
  /**
   * Windows `window-not-parked` reported, per lane, newest first.
   *
   * Tracked here rather than read back off `getStatus`: the status has no such
   * field, because a window that would not park is not on the display the status
   * describes — it is on the human's own screen, which is exactly why it is
   * worth saying. Entries leave on the `windows-changed` that shows the window
   * landed after all, and with the display.
   */
  const macDesktopNotParkedByLane = new Map<string, readonly MacDesktopNotParked[]>();
  // Lanes this service has been asked about or told about, so a host-wide
  // event (a revoked permission, a lost driver) can reach every client that
  // has a view open rather than none.
  const knownMacDesktopLanes = new Set<string>();
  /**
   * The newest status `getStatus` returned per lane, kept current for the
   * display and the lease by the service's events. A read that runs past
   * `WORK_TOOLS_MAC_DESKTOP_STATUS_DEADLINE_MS` answers with this.
   */
  const lastMacDesktopStatusByLane = new Map<string, MacDesktopStatus>();
  /**
   * Bumped per lane when its display is created or destroyed. A read that
   * started before the change must not put the old display back in
   * `lastMacDesktopStatusByLane` when it finally returns.
   */
  const macDesktopDisplayEpochByLane = new Map<string, number>();
  const patchLastMacDesktopStatus = (laneId: string, patch: Partial<MacDesktopStatus>): void => {
    const last = lastMacDesktopStatusByLane.get(laneId);
    if (last) lastMacDesktopStatusByLane.set(laneId, { ...last, ...patch });
  };
  const bumpMacDesktopDisplayEpoch = (laneId: string): void => {
    macDesktopDisplayEpochByLane.set(laneId, (macDesktopDisplayEpochByLane.get(laneId) ?? 0) + 1);
  };

  const emitStateChanged = (laneId: string): void => {
    if (disposed) return;
    const existing = pendingEventTimers.get(laneId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      pendingEventTimers.delete(laneId);
      if (disposed) return;
      args.onStateChanged?.(laneId);
    }, debounceMs);
    // A pending UI-state event must never hold the process open.
    timer.unref?.();
    pendingEventTimers.set(laneId, timer);
  };

  const readBrowser = async (
    laneId: string,
  ): Promise<{
    browser: WorkToolsBrowserState | null;
    unavailable: WorkToolsLaneState["browserUnavailable"];
    presence: WorkToolsAgentBrowserPresence[];
  }> => {
    const reader = args.getBrowserStatus;
    if (!reader) return { browser: null, unavailable: "desktop_not_attached", presence: [] };
    let status: BuiltInBrowserRuntimeStatus;
    try {
      status = await reader();
    } catch (error) {
      // The bridge throws `DesktopBridgeUnavailableError` when no desktop is
      // listening on this machine, which is the normal headless state — not
      // something to log as a fault. ANY other failure means a desktop IS
      // there and refused us, which is a real fault: it renders as the same
      // "no desktop attached" empty state on every phone and web client, so a
      // debug-level line would make it invisible (it did — a `policyDenied`
      // from calling `getStatus` without a capability was silent for the whole
      // life of this surface).
      const reason = error instanceof Error ? error.message : String(error);
      if (error instanceof DesktopBridgeUnavailableError) {
        args.logger?.debug("work_tools.browser_status_unavailable", { err: reason });
      } else {
        args.logger?.warn("work_tools.browser_status_failed", { err: reason });
      }
      return { browser: null, unavailable: "desktop_not_attached", presence: [] };
    }
    // A desktop answered, but it has no window open for this daemon's project.
    // Deliberately NOT falling back to whatever else that desktop has open: the
    // tabs would belong to another project.
    if (status.unavailable) {
      return { browser: null, unavailable: status.unavailable, presence: [] };
    }
    const browser = summarizeBrowser(status, laneId);
    browser.latestObservation = await findLatestObservation(browserObservationRoot, laneId);
    return { browser, unavailable: null, presence: summarizeAgentPresence(status, laneId) };
  };

  const readAppControl = async (laneId: string): Promise<WorkToolsAppControlState | null> => {
    const reader = args.getAppControlStatus;
    if (!reader) return null;
    let status: AppControlStatus;
    try {
      status = await reader(laneId);
    } catch (error) {
      args.logger?.debug("work_tools.app_control_status_failed", {
        err: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
    const appControl = summarizeAppControl(status);
    if (!appControl) return null;
    appControl.latestObservation = await findLatestObservation(appControlObservationRoot, laneId);
    return appControl;
  };

  const readMacDesktop = async (laneId: string): Promise<WorkToolsMacDesktopState | null> => {
    const service = args.macDesktopService;
    // No service at all: this host cannot host a lane screen, and the tool is
    // hidden rather than drawn empty. Same shape of answer as a non-Mac host.
    if (!service) return null;
    knownMacDesktopLanes.add(laneId);
    const epoch = macDesktopDisplayEpochByLane.get(laneId) ?? 0;
    // Deferred one tick so a reader that throws instead of rejecting is
    // caught below like any other failed read.
    const read = Promise.resolve().then(() => service.getStatus({ laneId })).then((next) => {
      if (!disposed && (macDesktopDisplayEpochByLane.get(laneId) ?? 0) === epoch) {
        lastMacDesktopStatusByLane.set(laneId, next);
      }
      return next;
    });
    const last = lastMacDesktopStatusByLane.get(laneId) ?? null;
    let status: MacDesktopStatus;
    try {
      if (!last) {
        // Nothing to answer with yet, but the first read gets the same deadline
        // as every later one: a helper that is starting up must not hold the
        // whole lane state past the phone's own timeout. Unknown is answered
        // as absent, and the late answer tells the clients to read again.
        const result = await settleWithin(read, WORK_TOOLS_MAC_DESKTOP_STATUS_DEADLINE_MS);
        if (!result.settled) {
          args.logger?.debug("work_tools.mac_desktop_first_status_slow", {
            laneId,
            deadlineMs: WORK_TOOLS_MAC_DESKTOP_STATUS_DEADLINE_MS,
          });
          void read.then(() => {
            if (!disposed && (macDesktopDisplayEpochByLane.get(laneId) ?? 0) === epoch) emitStateChanged(laneId);
          }, () => undefined);
          return null;
        }
        status = result.value;
      } else {
        const result = await settleWithin(read, WORK_TOOLS_MAC_DESKTOP_STATUS_DEADLINE_MS);
        if (result.settled) {
          status = result.value;
        } else {
          args.logger?.debug("work_tools.mac_desktop_status_slow", {
            laneId,
            deadlineMs: WORK_TOOLS_MAC_DESKTOP_STATUS_DEADLINE_MS,
          });
          // Read again rather than `last`: a display event during the wait
          // has updated it.
          status = lastMacDesktopStatusByLane.get(laneId) ?? last;
          const answered = status;
          // The late answer only matters to a client when the display came
          // or went. `display-*` events already cover that case, so this is
          // a backstop, and it cannot loop: an unchanged answer emits nothing.
          void read.then((late) => {
            const sameDisplay = (macDesktopDisplayEpochByLane.get(laneId) ?? 0) === epoch;
            if (sameDisplay && Boolean(late.display) !== Boolean(answered.display)) emitStateChanged(laneId);
          }, () => undefined);
        }
      }
    } catch (error) {
      // `getStatus` answers on every platform by contract, so a rejection here
      // is a real fault rather than "not a Mac" — but it still renders as the
      // tool being absent, so it is logged loudly enough to be findable.
      args.logger?.warn("work_tools.mac_desktop_status_failed", {
        err: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
    return summarizeMacDesktop(
      status,
      macDesktopObservationByLane.get(laneId) ?? null,
      macDesktopNotParkedByLane.get(laneId) ?? [],
    );
  };

  // Push, never poll. Every edge the service announces is one a mirrored client
  // would otherwise learn only on its next 3-4 second tick.
  const unsubscribeMacDesktop = args.macDesktopService?.subscribe((event) => {
    if (disposed) return;
    if (event.type === "observation") {
      const observation = event.observation;
      macDesktopObservationByLane.set(event.laneId, {
        id: observation.id,
        capturedAt: observation.capturedAt,
        caption: observation.caption,
        screenshotPath: observation.screenshotPath,
      });
    } else if (event.type === "display-destroyed") {
      macDesktopObservationByLane.delete(event.laneId);
      bumpMacDesktopDisplayEpoch(event.laneId);
      patchLastMacDesktopStatus(event.laneId, {
        display: null,
        windows: [],
        lease: null,
        stream: null,
        recording: null,
      });
    } else if (event.type === "display-created") {
      bumpMacDesktopDisplayEpoch(event.display.laneId);
      patchLastMacDesktopStatus(event.display.laneId, { display: event.display });
    } else if (event.type === "lease-changed") {
      patchLastMacDesktopStatus(event.laneId, { lease: event.lease });
    }
    const notParkedLaneId = event.type === "window-not-parked"
      || event.type === "windows-changed"
      || event.type === "display-destroyed"
      ? event.laneId
      : null;
    if (notParkedLaneId) {
      const current = macDesktopNotParkedByLane.get(notParkedLaneId) ?? [];
      const next = reduceMacDesktopNotParked(current, event, notParkedLaneId, Date.now());
      if (next.length) macDesktopNotParkedByLane.set(notParkedLaneId, next);
      else macDesktopNotParkedByLane.delete(notParkedLaneId);
    }
    const laneId = macDesktopEventLaneId(event);
    if (laneId) {
      knownMacDesktopLanes.add(laneId);
      emitStateChanged(laneId);
      return;
    }
    for (const known of knownMacDesktopLanes) emitStateChanged(known);
  }) ?? null;

  return {
    noteAgentBrowserActivity(input) {
      const laneId = trimmedOrNull(input?.laneId);
      const chatSessionId = trimmedOrNull(input?.chatSessionId);
      // A lane-less caller (a personal chat) has no lane state to invalidate,
      // and a call with no chat cannot be an agent's.
      if (!laneId || !chatSessionId || disposed) return { started: false, sequence: 0 };
      const key = `${laneId}\u0000${chatSessionId}`;
      const existing = presenceWindowTimers.get(key) ?? null;
      // Only the edges are news. A busy agent lands here many times a second,
      // and every one of those would otherwise wake every phone pinned to the
      // lane to re-read a state that has not changed since the last command.
      if (existing) clearTimeout(existing.timer);
      else emitStateChanged(laneId);
      const timer = setTimeout(() => {
        presenceWindowTimers.delete(key);
        if (disposed) return;
        emitStateChanged(laneId);
      }, WORK_TOOLS_PRESENCE_EVENT_WINDOW_MS);
      timer.unref?.();
      const sequence = nextPresenceSequence++;
      presenceWindowTimers.set(key, { timer, sequence });
      return { started: !existing, sequence };
    },

    clearAgentBrowserActivity(input) {
      const laneId = trimmedOrNull(input?.laneId);
      const chatSessionId = trimmedOrNull(input?.chatSessionId);
      if (!laneId || !chatSessionId || disposed) return;
      const key = `${laneId}\u0000${chatSessionId}`;
      const existing = presenceWindowTimers.get(key) ?? null;
      if (!existing) return;
      // A later command re-armed the window: that agent is browsing now, and
      // this failed call has no standing to retract it. The sequence is
      // required, so there is no shape of this call that skips the guard; an
      // unconditional lifecycle clear would have to be its own named method.
      if (existing.sequence !== input.sequence) return;
      clearTimeout(existing.timer);
      presenceWindowTimers.delete(key);
      // The opening edge already went out, so the retraction has to as well:
      // clients re-read the desktop's presence, which the bridge has by now
      // rolled back for the same failed call.
      emitStateChanged(laneId);
    },

    noteWatching() {
      return { ok: true };
    },

    setActiveTool(input) {
      const laneId = requireLaneId(input?.laneId, "work_tools.setActiveTool");
      // A newer desktop can publish a tool this runtime does not know yet.
      // Do not throw: that drops the whole publish, the strip included. Read
      // the unknown tool as "no known tool on screen" and keep the strip.
      // Phones and web clients then see only tools they can render.
      const requested: unknown = input?.tool;
      const tool = isWorkToolId(requested) ? requested : null;
      const openTools = normalizeOpenTools(
        Array.isArray(input?.openTools) ? input.openTools : null,
        tool,
      );
      const previous = activeToolByLane.get(laneId);
      if (previous && previous.tool === tool && sameTools(previous.openTools, openTools)) {
        return { ok: true };
      }
      activeToolByLane.set(laneId, { tool, openTools, updatedAt: new Date().toISOString() });
      emitStateChanged(laneId);
      return { ok: true };
    },

    async getLaneState(input) {
      const laneId = requireLaneId(input?.laneId, "work_tools.getLaneState");
      const active = activeToolByLane.get(laneId) ?? null;
      const [{ browser, unavailable, presence }, appControl, macDesktop] = await Promise.all([
        readBrowser(laneId),
        readAppControl(laneId),
        readMacDesktop(laneId),
      ]);
      const knownDevServers = args.devServers?.listKnown?.({ laneId }) ?? null;
      return {
        laneId,
        activeTool: active?.tool ?? null,
        openTools: active?.openTools ?? [],
        activeToolUpdatedAt: active?.updatedAt ?? null,
        browser,
        browserUnavailable: unavailable,
        agentBrowserPresence: presence,
        appControl,
        macDesktop,
        ...(knownDevServers ? { devServers: knownDevServers.map((server) => ({ port: server.port, url: server.url })) } : {}),
        capturedAt: new Date().toISOString(),
      };
    },

    async readBrowserTabFrame(input) {
      const tabId = trimmedOrNull(input?.tabId);
      const reader = args.captureBrowserTabFrame;
      if (!tabId || !reader) return null;
      const maxWidth = Number(input?.maxWidth);
      // Only a well-formed viewport goes on to the desktop; without one the
      // desktop drops any phone-size layout this watch put on the tab.
      const viewport = normalizeBuiltInBrowserRemoteViewport(input?.viewport);
      try {
        return await reader({
          tabId,
          maxWidth: Number.isFinite(maxWidth) && maxWidth > 0 ? Math.min(1_920, Math.round(maxWidth)) : null,
          ...(viewport ? { viewport } : {}),
        });
      } catch (error) {
        if (error instanceof DesktopBridgeUnavailableError) return null;
        throw error;
      }
    },

    async sendBrowserTabInput(input) {
      const tabId = trimmedOrNull(input?.tabId);
      const sender = args.sendBrowserTabInput;
      const event = input?.event;
      if (!tabId || !sender || !event || typeof event !== "object") return { ok: false };
      try {
        return await sender({ tabId, event: event as BuiltInBrowserRemoteInputEvent });
      } catch (error) {
        if (error instanceof DesktopBridgeUnavailableError) return { ok: false };
        throw error;
      }
    },

    async readObservationPreview(input) {
      const requested = trimmedOrNull(input?.path);
      if (!requested) return null;
      // Clients hand back a path this service gave them, but the request still
      // crosses a trust boundary — a paired viewer could send any string. Both
      // observation roots are checked so neither becomes an arbitrary file read.
      let canonical: string | null = null;
      for (const root of [browserObservationRoot, appControlObservationRoot, macDesktopObservationRoot]) {
        try {
          canonical = resolvePathWithinRoot(root, path.resolve(requested));
          break;
        } catch {
          canonical = null;
        }
      }
      if (!canonical) return null;
      // Ownership re-check. `findLatestObservation` already refuses another
      // lane's observation, but a caller can hand back any path inside the
      // roots — including one it learned before the sidecar was written, or one
      // it guessed. The sidecar is the authority on who owns the frame, so read
      // it again here rather than trusting that the path came from us.
      // `callerLaneId` is injected by `adeRpcServer`'s `work_tools` scoping from
      // the caller's own chat session; a user client sends none and is unscoped.
      const callerLaneId = trimmedOrNull(input?.callerLaneId);
      if (callerLaneId) {
        const sidecarPath = `${canonical.slice(0, canonical.length - path.extname(canonical).length)}.json`;
        const sidecar = await readObservationJson(sidecarPath);
        if (sidecar?.ownerLaneId && sidecar.ownerLaneId !== callerLaneId) return null;
      }
      const ext = path.extname(canonical).replace(/^\./, "").toLowerCase();
      const mimeType = OBSERVATION_PREVIEW_MIME_BY_EXTENSION[ext];
      if (!mimeType) return null;
      try {
        const stat = await fs.promises.stat(canonical);
        if (!stat.isFile() || stat.size > OBSERVATION_PREVIEW_SIZE_CAP) return null;
        const buffer = await fs.promises.readFile(canonical);
        return {
          dataUrl: `data:${mimeType};base64,${buffer.toString("base64")}`,
          mimeType,
          byteLength: buffer.byteLength,
        };
      } catch {
        return null;
      }
    },

    async show(input) {
      if (!args.showRequests) {
        throw new Error("work_tools.show is not available on this runtime.");
      }
      return await args.showRequests.show(input);
    },

    acknowledgeShow(input) {
      return args.showRequests?.acknowledgeShow(input) ?? { ok: false };
    },

    async listDevServers(input) {
      if (!args.devServers) return { servers: [] };
      const laneId = typeof input?.laneId === "string" && input.laneId.trim() ? input.laneId.trim() : null;
      return { servers: await args.devServers.list({ laneId }) };
    },

    async probePort(input) {
      const port = Number(input?.port);
      if (!args.devServers || !Number.isInteger(port) || port < 1 || port > 65_535) return false;
      return await args.devServers.probePort(port);
    },

    async stopDevServer(input) {
      const record = input && typeof input === "object" ? input as Record<string, unknown> : {};
      const port = Number(record.port);
      const chatSessionId = typeof record.chatSessionId === "string" ? record.chatSessionId.trim() : "";
      if (!chatSessionId || !Number.isInteger(port) || port < 1 || port > 65_535) {
        return { ok: false, port: Number.isFinite(port) ? port : 0, reason: "invalid", error: "Name the chat and the port of the server to stop." };
      }
      if (!args.devServers?.stop) {
        return { ok: false, port, reason: "failed", error: "This runtime cannot stop dev servers." };
      }
      const laneId = typeof record.laneId === "string" && record.laneId.trim() ? record.laneId.trim() : null;
      return await args.devServers.stop({ chatSessionId, port, laneId });
    },

    noteAgentAppleActivity(input) {
      return args.showRequests?.noteAgentAppleActivity(input) ?? false;
    },

    noteAgentMacDesktopActivity(input) {
      return args.showRequests?.noteAgentMacDesktopActivity(input) ?? false;
    },

    noteAgentAppControlActivity(input) {
      return args.showRequests?.noteAgentAppControlActivity(input) ?? false;
    },

    noteAgentAndroidActivity(input) {
      return args.showRequests?.noteAgentAndroidActivity(input) ?? false;
    },

    flushPendingEvents() {
      for (const [laneId, timer] of [...pendingEventTimers]) {
        clearTimeout(timer);
        pendingEventTimers.delete(laneId);
        if (!disposed) args.onStateChanged?.(laneId);
      }
    },

    dispose() {
      disposed = true;
      unsubscribeMacDesktop?.();
      macDesktopObservationByLane.clear();
      knownMacDesktopLanes.clear();
      lastMacDesktopStatusByLane.clear();
      macDesktopDisplayEpochByLane.clear();
      args.showRequests?.dispose();
      for (const timer of pendingEventTimers.values()) clearTimeout(timer);
      pendingEventTimers.clear();
      for (const entry of presenceWindowTimers.values()) clearTimeout(entry.timer);
      presenceWindowTimers.clear();
      activeToolByLane.clear();
    },
  };
}
