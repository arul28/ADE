/**
 * The headless-machine → attached-desktop browser handoff.
 *
 * `ade browser open` on a machine running only `ade serve` has no browser to
 * open: the built-in browser is a `WebContentsView` owned by an Electron main
 * process. Rather than failing at the desktop-bridge socket, the daemon emits
 * `built_in_browser_remote_request` on the runtime event stream that pinned
 * desktops already subscribe to, and a desktop holding a remote pin for that
 * lane opens the URL in ITS browser through a port-forward.
 */
import { BRAND } from "../brand";
import { PRODUCT_NAME_PATTERN } from "../brandNames";

export const BUILT_IN_BROWSER_REMOTE_REQUEST_EVENT = "built_in_browser_remote_request" as const;

/** Emitted by the daemon; consumed by every desktop pinned to that machine. */
export type BuiltInBrowserRemoteRequest = {
  requestId: string;
  url: string;
  /** The lane whose agent asked: the tab is leased to it (and grouped with it). */
  laneId: string | null;
  chatSessionId: string | null;
  openPanel: boolean;
  requestedAt: string;
  /**
   * The lane a person's own open (the phone's Open) groups the tab with,
   * without a lease. An older desktop ignores it and opens the tab ungrouped.
   */
  groupLaneId?: string;
  /**
   * The desktop that sent the chat its last message. Only that desktop takes
   * the request; null means any desktop holding a pin on this machine does.
   */
  targetClientId?: string | null;
  /** The tab to navigate, when the agent named one; else the pane's own choice. */
  tabId?: string;
  /** Open in a new tab rather than the one in front. */
  newTab?: boolean;
  /** Reuse a tab this chat already owns. */
  reuseOwnedTab?: boolean;
  /**
   * An isolated sign-in for the tab (`--profile` / `--isolated`). Sent only to
   * a desktop that said it reads them (`requestCarriesSignIn`); an older one
   * would open the page in the user's own sign-in.
   */
  profile?: string;
  isolated?: boolean;
};

/** Sent back by the desktop that took the request, over the pinned runtime. */
export type BuiltInBrowserRemoteRequestAck = {
  requestId: string;
  /** Absolute machine name of the desktop that opened it. */
  desktopLabel: string;
  accepted: boolean;
  /**
   * The desktop took the request but is waiting on a human.
   *
   * The first agent use of a (machine, port) pair needs a person to approve the
   * port forward, and nobody answers a prompt inside a 5s ack window — so the
   * desktop acks straight away with this set, the requester prints "waiting for
   * approval" and exits 0, and the navigation happens whenever the human gets
   * to it. `accepted` is true because the request WAS taken; only the page has
   * not loaded yet.
   */
  awaitingApproval?: boolean;
  /** Why it was refused (approval denied, no forward), when `accepted` is false. */
  reason?: string | null;
};

/**
 * Routing-only fields on a browser call. The brain's remote-browser forwarder
 * reads them and strips them before the local call.
 */
export type BuiltInBrowserForwardRouting = {
  /**
   * A quiet open (`openPanel: false`) that the person still wants to see: when
   * the page goes to a desktop on another machine, that desktop brings its
   * Browser pane up for it (it takes a quiet open only into a pane already
   * showing). The phone's Open sets it.
   */
  revealWhenForwarded?: boolean;
};

/** What `built_in_browser.navigate` returns instead of a status on a headless box. */
export type BuiltInBrowserForwardedToDesktop = {
  status: "forwarded_to_desktop";
  requestId: string;
  url: string;
  acknowledged: boolean;
  /** A desktop took it and is waiting for a human to approve the port. */
  awaitingApproval?: boolean;
  desktopLabel: string | null;
  reason: string | null;
  /**
   * When no desktop took it: what to do on this machine instead (open the
   * page on the lane's or the scout's own screen, `daex screen open <url>`).
   * Absent from older brains.
   */
  nextStep?: string | null;
};

export function isBuiltInBrowserForwardedToDesktop(
  value: unknown,
): value is BuiltInBrowserForwardedToDesktop {
  return Boolean(value)
    && typeof value === "object"
    && (value as { status?: unknown }).status === "forwarded_to_desktop";
}

/**
 * A browser command of an agent, run in the browser of the desktop its user
 * sits at.
 *
 * `built_in_browser_remote_request` above only puts a URL on a screen. Once a
 * page is on the user's desktop, every later command (`observe`, `click`,
 * `fill`, `text`, `claim`, …) has to reach that same browser, or the agent
 * reads a browser on its own machine that the user cannot see and that holds
 * none of the user's tabs. The daemon publishes the command on the same
 * runtime event stream; the desktop that sent the chat its last message runs
 * it as that chat and answers with `built_in_browser.replyRemoteCall`.
 */
export const BUILT_IN_BROWSER_REMOTE_CALL_EVENT = "built_in_browser_remote_call" as const;

/**
 * The commands a desktop elsewhere runs on an agent's behalf: every command
 * that acts on one of the chat's tabs.
 *
 * `navigate` and `createTab` are here for the agent's own opens: the page
 * loads in a background tab the chat owns, as it does for a chat on the
 * desktop's own machine. A desktop answers `needs_pane` for an open it cannot
 * do quietly (a loopback URL needs a port forward a person may have to
 * approve), and the daemon then sends it down the request path above, which
 * opens the Browser pane. `showPanel` always takes the request path.
 *
 * The daemon's route table (`BUILT_IN_BROWSER_METHOD_ROUTES`) gives every
 * other bridge method its machine; a method can be sent here only when it is
 * in this list.
 */
/**
 * The Messages integration's methods on the desktop bridge. Only the brain's
 * `messages` domain calls them (it raises the send approval card first); the
 * RPC server refuses them as `built_in_browser` actions.
 */
export const BUILT_IN_BROWSER_MESSAGES_METHODS = ["messagesStatus", "messagesRecent", "messagesChats", "messagesSend"] as const;

export const BUILT_IN_BROWSER_REMOTE_CALL_METHODS = [
  "navigate",
  "createTab",
  "getStatus",
  "requestOriginAccess",
  "claim",
  "startHandoff",
  "waitForHandoff",
  "startSession",
  "listSessions",
  "endSession",
  "switchTab",
  "closeTab",
  "reload",
  "goBack",
  "goForward",
  "stop",
  "observe",
  "getTrace",
  "click",
  "typeText",
  "dispatchKey",
  "scroll",
  "fill",
  "signin",
  "signup",
  ...BUILT_IN_BROWSER_MESSAGES_METHODS,
  "clear",
  "wait",
  "captureScreenshot",
  "setEmulation",
  "setZoom",
  "findInPage",
  "readText",
  "stopFindInPage",
  "setNetworkLogging",
  "getNetworkLog",
  // A download lands on the machine that runs the browser, so those tabs'
  // receipts have to be read there too.
  "listDownloads",
  "waitForDownload",
  // The clipboard belongs to the desktop that hosts the browser, which is the
  // user's computer, not the machine the agent runs on.
  "readClipboard",
  "writeClipboard",
  "paste",
  "hover",
  "drag",
  "selectOption",
  "startInspect",
  "stopInspect",
  "selectPoint",
  "selectCurrent",
  "clearSelection",
  "setDevTools",
] as const;

export type BuiltInBrowserRemoteCallMethod = (typeof BUILT_IN_BROWSER_REMOTE_CALL_METHODS)[number];

const REMOTE_CALL_METHOD_SET = new Set<string>(BUILT_IN_BROWSER_REMOTE_CALL_METHODS);

export function isBuiltInBrowserRemoteCallMethod(value: unknown): value is BuiltInBrowserRemoteCallMethod {
  return typeof value === "string" && REMOTE_CALL_METHOD_SET.has(value);
}

/**
 * Calls the daemon sends to every desktop that holds a pin on its machine at
 * once (`broadcast`), never as an agent's own command:
 *
 * - `listTabsForAgent`: the desktop's tabs for the project, read without
 *   opening the collection, so `ade browser status` lists every tab on every
 *   machine with its owner.
 * - `releaseLaneTabs`: a lane was deleted or archived; free its tabs.
 * - `chatBrowserLifecycle`: a chat started a turn, went idle, or ended; its
 *   agent tabs keep running, start their countdown, or close.
 */
export const BUILT_IN_BROWSER_REMOTE_BROADCAST_METHODS = ["listTabsForAgent", "releaseLaneTabs", "chatBrowserLifecycle"] as const;

export type BuiltInBrowserRemoteBroadcastMethod = (typeof BUILT_IN_BROWSER_REMOTE_BROADCAST_METHODS)[number];

export function isBuiltInBrowserRemoteBroadcastMethod(value: unknown): value is BuiltInBrowserRemoteBroadcastMethod {
  return value === "listTabsForAgent" || value === "releaseLaneTabs" || value === "chatBrowserLifecycle";
}

/** Emitted by the daemon; taken only by the desktop it names. */
export type BuiltInBrowserRemoteCall = {
  requestId: string;
  method: BuiltInBrowserRemoteCallMethod | BuiltInBrowserRemoteBroadcastMethod;
  /**
   * The command's own arguments. The chat and lane are the daemon's answer to
   * "who is calling"; which project's tabs they mean is the desktop's to say,
   * because the agent's project path is a path on another machine.
   */
  input: Record<string, unknown>;
  chatSessionId: string | null;
  laneId: string | null;
  requestedAt: string;
  /**
   * The desktop that runs it: the one that sent the chat its last message, or
   * the one that holds the tab. Empty on a broadcast.
   */
  targetClientId: string;
  /** Every desktop answers (a `BUILT_IN_BROWSER_REMOTE_BROADCAST_METHODS` call only). */
  broadcast?: boolean;
  /** Desktops that must not answer a broadcast (their answer is already in hand). */
  excludeClientIds?: string[];
  /**
   * Which of the desktop's collections the chat means: its project's, or the
   * personal one (a chat with no project). Lets a desktop run a command for a
   * chat it has not shown since it started. Absent from an older daemon.
   */
  collection?: "project" | "personal";
};

/**
 * A file a result points at (an observation's screenshot). The path in the
 * result is a path on the desktop, which the agent cannot read, so the bytes
 * travel with the reply and the daemon writes them where the agent can.
 */
export type BuiltInBrowserRemoteCallFile = {
  /** Where the path sits in the result, e.g. `["observation", "filePath"]`. */
  pointer: string[];
  fileName: string;
  base64: string;
};

/** How long a desktop that took a command has to answer, when the command sets no time of its own. */
const REMOTE_CALL_DONE_TIMEOUT_MS = 60_000;
/** A `wait` or a sign-in handoff runs as long as the agent asked, plus the trip. */
const REMOTE_CALL_DONE_MARGIN_MS = 15_000;
const REMOTE_CALL_DONE_MAX_TIMEOUT_MS = 30 * 60_000;

/**
 * The time a taken command has to finish. The daemon waits this long for the
 * `done` reply, and the desktop's own IPC call gets the same budget, so a long
 * `wait` or a person's sign-in is not cut off on either side.
 */
export function builtInBrowserRemoteCallDoneTimeoutMs(method: string, input: unknown): number {
  const asked = input && typeof input === "object" ? (input as { timeoutMs?: unknown }).timeoutMs : undefined;
  if (typeof asked !== "number" || !Number.isFinite(asked) || asked <= 0) {
    return method === "waitForHandoff" ? REMOTE_CALL_DONE_MAX_TIMEOUT_MS : REMOTE_CALL_DONE_TIMEOUT_MS;
  }
  return Math.min(REMOTE_CALL_DONE_MAX_TIMEOUT_MS, Math.max(REMOTE_CALL_DONE_TIMEOUT_MS, asked + REMOTE_CALL_DONE_MARGIN_MS));
}

/** Files one reply may carry (an observation has a screenshot and an element map). */
export const BUILT_IN_BROWSER_REMOTE_CALL_MAX_FILES = 4;

/** One screenshot is ~150 KB; a reply is refused past this so it cannot stall the channel. */
export const BUILT_IN_BROWSER_REMOTE_CALL_MAX_FILE_BYTES = 4 * 1024 * 1024;

/**
 * Sent by the desktop over the pinned runtime, twice: `taken` the moment it
 * accepts the command (so a desktop that is gone is noticed in seconds, not
 * after the command's own timeout), then `done` with the outcome.
 *
 * `clientId` is the replying desktop's own id; the daemon takes a reply only
 * from the desktop it sent the command to. `desktopLabel` is the machine name
 * the desktop's main process reads; the daemon never shows a desktop's word
 * for itself ("This computer") to an agent on another machine.
 */
export type BuiltInBrowserRemoteCallReplyBody =
  | { phase: "taken" }
  | { phase: "done"; desktopLabel?: string; ok: true; result: unknown; files?: BuiltInBrowserRemoteCallFile[] }
  | {
    phase: "done";
    desktopLabel?: string;
    ok: false;
    error: string;
    /** The desktop can only do this open with its Browser pane on screen. */
    code?: "needs_pane";
    /**
     * With `needs_pane`: the desktop's request path opens the page in the
     * isolated sign-in the agent asked for. An older desktop leaves it out,
     * and its request path would use the user's own sign-in.
     */
    requestCarriesSignIn?: boolean;
  };

export type BuiltInBrowserRemoteCallReply = {
  requestId: string;
  clientId: string | null;
} & BuiltInBrowserRemoteCallReplyBody;

/** What this desktop's main process returns for one command it ran for an agent elsewhere. */
export type BuiltInBrowserRemoteAgentCallOutcome =
  | { ok: true; result: unknown; files: BuiltInBrowserRemoteCallFile[]; machineName: string }
  | { ok: false; error: string; machineName: string };

/**
 * Where a command ran, added to object results so the agent can say it in
 * plain words. `userComputer` is the desktop the user sits at; `userElsewhere`
 * is a command that ran on the agent's own machine although the user is not
 * at it, which is why the user cannot see what it did.
 */
export type BuiltInBrowserHostNote = {
  machine: string;
  userComputer: boolean;
  userElsewhere?: boolean;
};

const BROWSER_ON_MACHINE_LEAD = new RegExp(`^${PRODUCT_NAME_PATTERN} browser on `);
const BROWSER_LEAD = new RegExp(`^${PRODUCT_NAME_PATTERN} browser `);

/** A browser error, with the machine whose browser refused, for the agent to read. */
export function builtInBrowserErrorOnMachine(message: string, machine: string, userComputer: boolean): string {
  // Older machines still say "ADE browser"; both names count as the browser's own lead.
  if (BROWSER_ON_MACHINE_LEAD.test(message)) return message;
  const where = `${machine}${userComputer ? " (the user's computer)" : ""}`;
  const lead = BROWSER_LEAD.exec(message)?.[0];
  return lead
    ? `${BRAND.NAME} browser on ${where} ${message.slice(lead.length)}`
    : `${BRAND.NAME} browser on ${where}: ${message}`;
}
