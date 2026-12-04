/**
 * Read-only "what tool is the desktop using in this lane" state.
 *
 * The Work tools pane (browser, App Control, iOS, Mac Desktop, terminal, git,
 * files) runs on the desktop: it owns a `WebContentsView`, a CDP connection, and a simulator
 * stream. None of that can exist on a phone or in a browser tab. What CAN cross
 * is the *description* of it — which tool is open, which tabs the browser has,
 * which app App Control is driving, which windows are parked on the lane's
 * private macOS display, and the last frame any of them captured.
 *
 * So iOS and the hosted web client render this shape and nothing else. There is
 * no control surface in the snapshot on purpose; see `WORK_TOOLS_CONTROL_HINT`.
 * Mac Desktop takeover is the exception, and it is negotiated separately over
 * the sync socket (`macDesktop.takeControl` and friends) for both the phone and
 * the hosted web client. The host announces it with
 * `hello_ok.features.macDesktopControl`. This state shape still carries only
 * the description either way.
 */

import type {
  MacDesktopDisplay,
  MacDesktopLeaseState,
  MacDesktopNotParked,
  MacDesktopPermissions,
  MacDesktopStreamSummary,
  MacDesktopWindow,
  LinuxDesktopHostFacts,
  WindowsDesktopStatus,
} from "./macDesktop";
import type { BuiltInBrowserHttpAuthChallenge } from "./builtInBrowser";
import { BRAND } from "../brand";

/**
 * Mirrors the renderer's `WorkSidebarTab`. It cannot import that union (this
 * file is also compiled into the daemon, which has no renderer), but drift is
 * not silent: `useWorkSidebarTool` passes a `WorkSidebarTab` straight into
 * `setActiveTool`, so a tab added there and not here fails to compile.
 */
export const WORK_TOOL_IDS = [
  "terminal",
  "git",
  "files",
  "ios",
  "android",
  "app-control",
  "browser",
  "mac-desktop",
  "windows-desktop",
  "pr",
  "issues",
  // A chat's read-only side chat (`shared/sideChat.ts`). Only offered for a
  // chat that has one; never in the picker otherwise.
  "side-chat",
] as const;

export type WorkToolId = (typeof WORK_TOOL_IDS)[number];

export function isWorkToolId(value: unknown): value is WorkToolId {
  return typeof value === "string" && (WORK_TOOL_IDS as readonly string[]).includes(value);
}

/** Shown wherever a read-only client renders a tool it cannot drive. */
export const WORK_TOOLS_CONTROL_HINT = "Control from the desktop";

/**
 * The Mac Desktop pane's variant when the host advertises web takeover.
 *
 * The pane carries a real Take over button in that case, so the
 * watch-only sentence would be a lie about the button right above it. Kept as a
 * second constant rather than a parameter on the first so the three surfaces
 * that render the read-only hint keep one string, and only the Mac Desktop pane
 * — the one with a capability check to read — picks between them.
 */
export const WORK_TOOLS_MAC_DESKTOP_CONTROL_HINT = "Take over here, or watch from the desktop";

/** Empty state when this machine has no desktop attached at all. */
export const WORK_TOOLS_NO_DESKTOP_MESSAGE =
  `Tools run on the desktop. Open ${BRAND.NAME} on your computer to see them here.`;

/** A lane-state read failed: the machine dropped or its brain is restarting. */
export const WORK_TOOLS_UNREACHABLE_MESSAGE = "Can't reach this machine right now. Retrying…";

/**
 * Why `browser` is null. The browser lives in the desktop's Electron main
 * process and the daemon proxies it over `desktop-bridge.sock`, so "no desktop
 * attached to this machine" is a normal, non-error state that clients must
 * render as absence rather than as a failure.
 *
 * `desktop_not_attached_for_project` is the narrower version of that: a desktop
 * IS running on this machine, it just has no window open for this project. It is
 * a separate reason because "open ADE on your Mac" is the wrong instruction for
 * a user whose ADE is already open — they need to open THIS project.
 *
 * `browser_pane_not_opened` is narrower still: the project IS open in a window,
 * but its Browser pane has never been used, so there is no tab collection to
 * read. The desktop deliberately does not build one to answer a poll (that
 * would restore and load a background project's persisted tabs for a pane
 * nobody opened), so this is a real, permanent-until-you-click state — and
 * telling that user the project is not open would be a lie about something one
 * click away.
 */
export type WorkToolsUnavailableReason =
  | "desktop_not_attached"
  | "desktop_not_attached_for_project"
  | "browser_pane_not_opened"
  | "unsupported"
  | "error";

/**
 * The one place the five reasons become sentences.
 *
 * Every read-only client renders the same absence, so the copy lives with the
 * union rather than with any one view. iOS keeps its own Swift `switch` (it
 * cannot import this file), but it switches on the same strings —
 * `apps/ios/ADE/Views/Work/WorkToolsSheet.swift`.
 *
 * The parameter is deliberately widened with `| string`: the reason arrives as
 * an unvalidated field on a daemon payload, and a phone or web client running
 * an older build must degrade to a sentence rather than render `undefined`. The
 * cost of that tolerance is that this is NOT exhaustive — adding a member to
 * the union above still compiles here and silently lands on the default. When
 * you add one, word it here and in the Swift switch in the same change.
 *
 * An unknown or absent reason falls back to the common case rather than
 * inventing a diagnosis.
 */
export function workToolsUnavailableMessage(
  reason: WorkToolsUnavailableReason | string | null | undefined,
): string {
  switch (reason) {
    case "unsupported":
      return "The browser isn't available on this machine.";
    case "error":
      return "Couldn't read the browser's state.";
    case "desktop_not_attached_for_project":
      // Distinct from the default on purpose: ADE Desktop *is* running, it just
      // doesn't have this project open, so "open ADE on your computer" would send the
      // user to look at an app that is already in front of them.
      return `${BRAND.NAME} Desktop doesn't have this project open. Open it on your computer to see its tabs.`;
    case "browser_pane_not_opened":
      // The project IS open on the desktop; only the Browser pane is unused, so
      // the instruction is one click, not "open the project".
      return "Open the Browser tool on the desktop to see tabs here.";
    default:
      return `The browser runs in ${BRAND.NAME} Desktop. Open ${BRAND.NAME} on your computer to see its tabs.`;
  }
}

export type WorkToolsBrowserTab = {
  id: string;
  title: string | null;
  url: string | null;
  ownerChatSessionId: string | null;
  /** True while this tab is capturing a video recording. */
  recording: boolean;
  active: boolean;
  /**
   * Set while the agent has handed this tab to a human to sign in on the
   * desktop. Read-only everywhere this state travels: the phone cannot hand a
   * tab back any more than it can click one, but it must be able to explain why
   * the lane looks stalled.
   */
  handoffReason: string | null;
  /**
   * An HTTP sign-in the page waits on, so a list can say "Sign-in needed".
   * The sign-in form itself comes with the tab's frame
   * (`BuiltInBrowserRemoteTabFrame.pendingHttpAuth`). Absent on an older host.
   */
  pendingHttpAuth?: BuiltInBrowserHttpAuthChallenge | null;
};

/**
 * A screenshot the desktop already wrote to disk. Only the metadata travels
 * here; bytes are fetched separately through `readObservationPreview` so a
 * state broadcast never carries an image.
 */
export type WorkToolsObservation = {
  /** Host-absolute path. Opaque to clients — pass it back verbatim. */
  path: string;
  capturedAt: string;
  /** One line describing what produced the frame, e.g. "click · Sign in". */
  caption: string | null;
};

export type WorkToolsBrowserState = {
  activeTabId: string | null;
  tabs: WorkToolsBrowserTab[];
  latestObservation: WorkToolsObservation | null;
};

export type WorkToolsAppControlState = {
  appName: string;
  status: string;
  driver: string;
  latestObservation: WorkToolsObservation | null;
};

/**
 * A chat in this lane that is using the browser right now.
 *
 * Never claimed by the agent: the desktop derives it from the browser commands
 * themselves (`builtInBrowserPresence.ts` in Electron main), so it says an
 * agent IS browsing rather than that one said so. It expires about twenty
 * seconds after the last command, which is why a client renders it as a live
 * indicator and never as a durable property of the chat.
 *
 * The lane is implied — every entry here belongs to the lane being read — so
 * only the chat, the tab it is on, and the two timestamps travel.
 */
export type WorkToolsAgentBrowserPresence = {
  chatSessionId: string;
  /** The tab the last command addressed, when it named one. */
  tabId: string | null;
  /** When this stretch of browsing began, not when the chat did. */
  since: string;
  lastActivityAt: string;
};

/**
 * The lane's private macOS screen, as a read-only client sees it.
 *
 * A deliberately small cut of `MacDesktopStatus`. Driving the display — the
 * lease, the pointer — is a sync command (`macDesktop.takeControl` /
 * `macDesktop.input`), not a field of this snapshot, so only what explains the
 * lane travels: whether this host can host a screen at all, the display
 * itself, what is parked on it, who is driving, whether frames are flowing,
 * and the last frame that was captured.
 *
 * `supported: false` is how a non-macOS host says "this tool does not apply
 * here", exactly as `MacDesktopStatus.supported` does; clients hide the tool on
 * it rather than drawing an empty pane.
 */
export type WorkToolsMacDesktopState = {
  supported: boolean;
  display: MacDesktopDisplay | null;
  windows: MacDesktopWindow[];
  lease: MacDesktopLeaseState | null;
  stream: MacDesktopStreamSummary | null;
  permissions: MacDesktopPermissions;
  /**
   * The Windows host facts, when the seat is a Windows one. Optional on the
   * wire and null on a Mac host, so a mirror renders the held/locked/setup
   * cards only where they apply.
   */
  windowsDesktop?: WindowsDesktopStatus | null;
  /** Linux host facts, absent on older hosts and null on other platforms. */
  linuxDesktop?: LinuxDesktopHostFacts | null;
  /**
   * The newest observation, flattened. The full `MacDesktopObservation` carries
   * an element tree a read-only client has no use for, and a state broadcast
   * that carried it would be the biggest thing on the wire.
   */
  lastObservation: {
    id: string;
    capturedAt: string;
    caption: string | null;
    /** Host-absolute. Opaque — hand it back to `readObservationPreview`. */
    screenshotPath: string;
  } | null;
  /**
   * True when the client asking is on the Mac that hosts the display. Mirrors
   * `MacDesktopStatus.hostIsLocal`; a phone or a browser tab always reads false.
   */
  hostIsLocal: boolean;
  /**
   * Windows the driver could not park, newest first, at most
   * `MAC_DESKTOP_NOT_PARKED_MAX`. The desktop panel keeps the same list from the
   * same event; this is how a phone learns a window is sitting on the human's
   * own screen without being on that Mac to see it.
   *
   * Optional on the wire: an older daemon publishes no such field, and a client
   * must read it as `notParked ?? []` rather than as "none stranded".
   */
  notParked?: MacDesktopNotParked[];
  /**
   * Whether a recording of the lane's screen is being written right now, and
   * since when. Only the two fields a viewer shows: the file path and caption
   * stay on the host.
   *
   * Optional on the wire: an older daemon publishes no such field, and a client
   * reads its absence as "not recording".
   */
  recording?: WorkToolsMacDesktopRecording | null;
};

export type WorkToolsMacDesktopRecording = {
  running: boolean;
  startedAt: string | null;
};

export type WorkToolsLaneState = {
  laneId: string;
  /** Last tool the desktop published for this lane; null if it never did. */
  activeTool: WorkToolId | null;
  /**
   * Every tool the desktop has OPEN as a tab in this lane, in strip order, with
   * `activeTool` among them. The pane is a tab strip: one tool is on screen and
   * the rest are one click away, so a mirror that reported only the active one
   * would describe a pane with one tab in it.
   *
   * Empty means the pane is on its picker page with nothing open. Read it as
   * `openTools ?? []` on the wire — an older desktop publishes no such field.
   */
  openTools: WorkToolId[];
  activeToolUpdatedAt: string | null;
  browser: WorkToolsBrowserState | null;
  /** Non-null exactly when `browser` is null. */
  browserUnavailable: WorkToolsUnavailableReason | null;
  /**
   * Chats in this lane driving the browser right now. Empty is the normal
   * state — including whenever `browser` is null, since a desktop that cannot
   * describe its browser cannot vouch for anyone using it.
   */
  agentBrowserPresence: WorkToolsAgentBrowserPresence[];
  appControl: WorkToolsAppControlState | null;
  /**
   * The lane's macOS desktop seat. Null when this runtime has no Mac Desktop
   * service at all (an older host, or one built without it); `supported: false`
   * when the service answered and this host cannot host a screen. Both hide the
   * tool — the difference only matters to whoever is debugging the host.
   */
  macDesktop: WorkToolsMacDesktopState | null;
  /**
   * The lane's dev servers this runtime already knows of (no fresh scan), so
   * the phone can offer its Browser for a lane with a server and no tab.
   * Absent from an older runtime and from one with no dev-server watcher.
   */
  devServers?: WorkToolsLaneDevServer[];
  capturedAt: string;
};

/** One dev server on a lane's lane state: where to open it. */
export type WorkToolsLaneDevServer = { port: number; url: string };

export type WorkToolsSetActiveToolArgs = {
  laneId: string;
  tool: WorkToolId | null;
  /**
   * The lane's open tabs, in strip order. Optional because an older desktop
   * publishes only `tool`; the aggregator then treats the active tool as the
   * one open tab, which is exactly what that build's pane had.
   */
  openTools?: WorkToolId[] | null;
};

export type WorkToolsGetLaneStateArgs = {
  laneId: string;
};

export type WorkToolsReadObservationPreviewArgs = {
  /** Path taken verbatim from a `WorkToolsObservation`. */
  path: string;
  /**
   * The caller's own lane, injected by `adeRpcServer`'s `work_tools` scoping —
   * never supplied by the caller. The aggregator re-reads the observation's
   * sidecar and refuses one owned by a different lane, because a path is not a
   * permission. Absent for user clients, which are unscoped.
   */
  callerLaneId?: string | null;
};

export type WorkToolsObservationPreview = {
  dataUrl: string;
  mimeType: string;
  byteLength: number;
};

export const WORK_TOOLS_STATE_CHANGED_EVENT = "work_tools_state_changed";

export type WorkToolsStateChangedEvent = {
  type: typeof WORK_TOOLS_STATE_CHANGED_EVENT;
  laneId: string;
};
