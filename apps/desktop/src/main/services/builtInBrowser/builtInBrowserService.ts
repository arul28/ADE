import { addSentryBreadcrumb } from "../../../shared/sentry/capture";
import { AdeExpectedError } from "../../../shared/expectedError";
import { existsSync, mkdirSync } from "node:fs";
import { Menu, WebContentsView, app, clipboard, nativeImage, screen, session } from "electron";
import type { BrowserWindow, WebContents } from "electron";
import type { BuiltInBrowserLoginSubmission } from "../../../shared/types/builtInBrowserLoginCapture";
import { createBuiltInBrowserLoginOffers, loginOfferTarget } from "./builtInBrowserLoginOffers";
import { applyOsSpellCheckerLanguages } from "../window/spellCheckerLanguages";
import { passwordFillTarget } from "../../../shared/passwordFillTarget";
import { generateSitePassword } from "../../../../../ade-cli/src/services/passwords/passwordCrypto";
import type { MessagesIntegrationService } from "../messagesIntegration/messagesIntegrationService";
import type { ReadRecentMessagesOptions } from "../messages";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type {
  BuiltInBrowserActionTraceEntry,
  BuiltInBrowserAgentActionArgs,
  BuiltInBrowserAgentActionResult,
  BuiltInBrowserBoundsArgs,
  BuiltInBrowserClearArgs,
  BuiltInBrowserClearPermissionsArgs,
  BuiltInBrowserClearPermissionsResult,
  BuiltInBrowserClaimArgs,
  BuiltInBrowserClickArgs,
  BuiltInBrowserContextItem,
  BuiltInBrowserCreateTabArgs,
  BuiltInBrowserDiagnostics,
  BuiltInBrowserDispatchKeyArgs,
  BuiltInBrowserDomSnapshot,
  BuiltInBrowserElementSnapshot,
  BuiltInBrowserElementTargetArgs,
  BuiltInBrowserEndHandoffArgs,
  BuiltInBrowserEndSessionArgs,
  BuiltInBrowserEventPayload,
  BuiltInBrowserHandoffEndedBy,
  BuiltInBrowserHandoffResult,
  BuiltInBrowserHandoffWaitResult,
  BuiltInBrowserStartHandoffArgs,
  BuiltInBrowserTabHandoff,
  BuiltInBrowserWaitForHandoffArgs,
  BuiltInBrowserFrame,
  BuiltInBrowserListSessionsArgs,
  BuiltInBrowserNavigateArgs,
  BuiltInBrowserObservation,
  BuiltInBrowserObservationArgs,
  BuiltInBrowserObservationElementMap,
  BuiltInBrowserOpenPanelArgs,
  BuiltInBrowserOriginAccessResult,
  BuiltInBrowserPermissionsResult,
  BuiltInBrowserPreviewStreamResult,
  BuiltInBrowserProfileDiagnostics,
  BuiltInBrowserProjectScopeArgs,
  BuiltInBrowserRequestOriginAccessArgs,
  BuiltInBrowserScrollArgs,
  BuiltInBrowserScreenshot,
  BuiltInBrowserSelectPointArgs,
  BuiltInBrowserSelectResult,
  BuiltInBrowserSession,
  BuiltInBrowserSessionResult,
  BuiltInBrowserSessionsResult,
  BuiltInBrowserStartSessionArgs,
  BuiltInBrowserAgentPresence,
  BuiltInBrowserAgentAccessAnswer,
  BuiltInBrowserAgentAccessMode,
  BuiltInBrowserAgentAccessRevokeArgs,
  BuiltInBrowserAgentAccessSnapshot,
  BuiltInBrowserAutoGrant,
  BuiltInBrowserSettings,
  BuiltInBrowserSettingsPatch,
  BuiltInBrowserStatus,
  BuiltInBrowserTab,
  BuiltInBrowserTabLoadError,
  BuiltInBrowserCertificateProblem,
  BuiltInBrowserRevokeCertificatesArgs,
  BuiltInBrowserTrustCertificateArgs,
  BuiltInBrowserTrustedCertificatesResult,
  BuiltInBrowserTabArgs,
  BuiltInBrowserRemoteInputEvent,
  BuiltInBrowserRemoteTabFrame,
  BuiltInBrowserTabTargetArgs,
  BuiltInBrowserTraceArgs,
  BuiltInBrowserTraceResult,
  BuiltInBrowserWaitArgs,
  BuiltInBrowserFillArgs,
  BuiltInBrowserSigninArgs,
  BuiltInBrowserTypeTextArgs,
  BuiltInBrowserDevToolsMode,
  BuiltInBrowserDevToolsResult,
  BuiltInBrowserClipboardReadArgs,
  BuiltInBrowserClipboardReadResult,
  BuiltInBrowserClipboardWriteArgs,
  BuiltInBrowserClipboardWriteResult,
  BuiltInBrowserDownload,
  BuiltInBrowserDownloadsResult,
  BuiltInBrowserDropFilesArgs,
  BuiltInBrowserDragArgs,
  BuiltInBrowserEmulationResult,
  BuiltInBrowserEmulationState,
  DevServerRecord,
  DevServersArgs,
  DevServersResult,
  BuiltInBrowserExportHarArgs,
  BuiltInBrowserExportHarResult,
  BuiltInBrowserFindInPageArgs,
  BuiltInBrowserFindInPageResult,
  BuiltInBrowserReadTextArgs,
  BuiltInBrowserReadTextResult,
  BuiltInBrowserHoverArgs,
  BuiltInBrowserNetworkLogArgs,
  BuiltInBrowserNetworkLogEntry,
  BuiltInBrowserNetworkLoggingResult,
  BuiltInBrowserNetworkLogResult,
  BuiltInBrowserPasteArgs,
  BuiltInBrowserListDownloadsArgs,
  BuiltInBrowserWaitForDownloadArgs,
  BuiltInBrowserWaitForDownloadResult,
  BuiltInBrowserRecordingEndedBy,
  BuiltInBrowserSelectOptionArgs,
  BuiltInBrowserSetDevToolsArgs,
  BuiltInBrowserSetEmulationArgs,
  BuiltInBrowserSetNetworkLoggingArgs,
  BuiltInBrowserSetZoomArgs,
  BuiltInBrowserStartPreviewStreamArgs,
  BuiltInBrowserStartRecordingArgs,
  BuiltInBrowserStartRecordingResult,
  BuiltInBrowserStopFindInPageArgs,
  BuiltInBrowserStopFindInPageResult,
  BuiltInBrowserStopPreviewStreamArgs,
  BuiltInBrowserStopRecordingArgs,
  BuiltInBrowserStopRecordingResult,
  BuiltInBrowserUploadFileArgs,
  BuiltInBrowserZoomResult,
} from "../../../shared/types";
import {
  BUILT_IN_BROWSER_NO_PROJECT_WINDOW_MESSAGE,
  BUILT_IN_BROWSER_RECORDING_VIEWPORT,
  BUILT_IN_BROWSER_PARKED_PREVIEW_MARGIN,
  BUILT_IN_BROWSER_PARKED_PREVIEW_MIN_HEIGHT,
  BUILT_IN_BROWSER_PARKED_PREVIEW_MIN_WIDTH,
  BUILT_IN_BROWSER_PARKED_PREVIEW_REPARK_DEBOUNCE_MS,
  BUILT_IN_BROWSER_PREVIEW_WARM_MS,
  BUILT_IN_BROWSER_VIEW_CORNER_RADIUS,
} from "../../../shared/types";
import type { ComputerUseActionEffect } from "../../../shared/types/agentObservation";
import type { BuiltInBrowserRemoteViewport } from "../../../shared/types/builtInBrowser";
import { normalizeBuiltInBrowserRemoteViewport } from "../../../shared/builtInBrowserEmulation";
import {
  BUILT_IN_BROWSER_APPROVAL_CALL_BUDGET_MS,
  BUILT_IN_BROWSER_TAB_LIMIT_DEFAULT,
  isRedactedBuiltInBrowserQueryParam,
} from "../../../shared/types/builtInBrowser";
import {
  EPHEMERAL_LOOPBACK_PORT_MIN,
  isLoopbackHostname,
} from "../../../shared/remoteLoopbackUrl";
import type { Logger } from "../logging/logger";
import {
  BACKGROUND_AUDIO_WEB_CONTENTS,
  MANAGED_BROWSER_WEB_CONTENTS,
  announceBuiltInBrowserWebContents,
  registerBrowserMediaPreload,
} from "./builtInBrowserMediaHooks";
import { isRecord, normalizeRelative } from "../shared/utils";
import { pathKey } from "../shared/pathCompare";
import {
  AGENT_DOM_COLLECTOR_FUNCTION,
  AGENT_ELEMENT_MAP_OVERLAY_FUNCTION,
  keyEventsForAgentInput,
  parseObservationElementHandle,
  sanitizeObservationPathSegment,
} from "../../../shared/agentObservation";
import {
  agentActionEffect,
  agentActionTargetForTrace,
  createAgentActionEffectTracker,
  noteAgentActionBaseline,
  noteAgentActionResolved,
  type AgentActionEffectTracker,
  resolveAgentElementLocatePayload,
  agentHasElementTarget as hasElementTarget,
  applyAgentObservationHandles as applyObservationHandles,
  finiteNumber,
  normalizeAgentDomSnapshot as normalizeDomSnapshot,
  normalizeAgentElementSnapshot as normalizeElementSnapshot,
  normalizeAgentFrame as normalizeFrame,
  optionalFiniteNumber,
  stringOrNull,
} from "../../../shared/agentObservationNormalizers";
import {
  pruneAgentObservationCacheRoot as pruneObservationCacheRoot,
  pruneAgentObservationDirectory as pruneObservationDirectory,
} from "../shared/agentObservationCache";
import {
  BUILT_IN_BROWSER_PARTITION,
  emptyToNull,
  errorMessage,
  normalizeDimension,
} from "./builtInBrowserConstants";
import {
  recordingViewportViewRect,
  createBuiltInBrowserRecordingViewport,
  narrowPageHint,
  tabUsesRecordingViewport,
} from "./builtInBrowserRecordingViewport";
import { createPanelRectSettler } from "./builtInBrowserPanelRectSettler";
import { createUrlLoader, isAllowedNavigationUrl, normalizeBrowserUrl, urlForBrowserLog } from "./builtInBrowserNavigation";
import {
  builtInBrowserRecordingKey,
  builtInBrowserTabTitle,
  createBuiltInBrowserTabCapabilities,
} from "./builtInBrowserTabCapabilities";
import { evaluateInTab } from "./builtInBrowserCdp";
import {
  createBrowserFocusedFrameInput,
  createBrowserPointFrameInput,
  createBrowserFrameInspector,
  createBrowserHitTester,
  INSPECT_FRAME_BINDING_NAME,
} from "./builtInBrowserHitTest";
import { parseDemoStepFocus, type DemoEngine, type DemoTrackEventKind } from "../../../shared/demoVideo/demoContract";
import { demoTrackRegistry } from "../demoVideo/demoTrackRegistry";
import {
  DEMO_VIEWPORT_ISOLATED_WORLD_ID,
  DEMO_VIEWPORT_SOURCE,
  demoElementLabel,
  demoTypedLabel,
  demoUrlHost,
  noteDemoPageAction,
  parseDemoViewport,
  type DemoPageActionTarget,
} from "../demoVideo/demoTrackTargets";
import { demoTypingPlan, typeDemoText } from "../demoVideo/demoPacing";
import {
  BuiltInBrowserHandoffActiveError,
  handoffOrigin,
  normalizeHandoffTimeoutMs,
} from "./builtInBrowserHandoff";
import {
  BuiltInBrowserApprovalBlockedError,
  createBuiltInBrowserAgentAccessController,
  type BuiltInBrowserAgentAccessGate,
  type BuiltInBrowserAgentAccessStore,
  type BuiltInBrowserAgentDescription,
} from "./builtInBrowserAgentAccess";
import { readClipboardContents, writeClipboardContents } from "./builtInBrowserClipboard";
import { createDownloadTracker } from "./builtInBrowserDownloads";
import { assertWritableDirectory } from "./builtInBrowserSettings";
import {
  createBuiltInBrowserSettingsController,
  type BuiltInBrowserSettingsStore,
} from "./builtInBrowserSettings";
import {
  configureBuiltInBrowserAuthentication,
  httpAuthControllerFor,
  pendingHttpAuthFor,
  raceHttpAuthChallenge,
} from "./builtInBrowserAuthentication";
import {
  certificateProblemFor,
  createBuiltInBrowserCertificateTrust,
  type BuiltInBrowserCertificateTrust,
} from "./builtInBrowserCertificateTrust";
import { buildBuiltInBrowserPageContextMenuTemplate } from "./builtInBrowserContextMenu";
import { migrateLegacyBuiltInBrowserProfiles } from "./builtInBrowserProfileMigration";
import { chromeUserAgent, withChromeIdentityHeaders } from "./builtInBrowserChromeIdentity";
import {
  createBuiltInBrowserPermissionController,
} from "./builtInBrowserPermissions";
import {
  builtInBrowserSessionOpened,
  configureBuiltInBrowserSessionWebAuthn,
  openBuiltInBrowserSession,
} from "./builtInBrowserWebAuthn";
import {
  createBuiltInBrowserIsolatedSessions,
  type BrowserDownloadListener,
  type BrowserTabIsolation,
} from "./builtInBrowserIsolation";
import {
  createBuiltInBrowserStateStore,
  type BuiltInBrowserRestoredCollection,
} from "./builtInBrowserStateStore";
import {
  BUILT_IN_BROWSER_DEFAULT_ZOOM_FACTOR,
  BUILT_IN_BROWSER_MIN_EMULATION_VIEW_SCALE,
  BUILT_IN_BROWSER_OBSERVATION_NETWORK_LOG_LIMIT,
  clampBuiltInBrowserEmulationViewScale,
  createBuiltInBrowserNetworkLog,
  type BuiltInBrowserNetworkLogStore,
} from "./builtInBrowserCapabilities";
import { devServerRegistry as sharedDevServerRegistry } from "../devServers/devServerRegistry";
import type { DevServerRegistry } from "../devServers/devServerRegistry";
import type {
  BuiltInBrowserRecorderFactory,
  BuiltInBrowserRecordingSession,
  CaptureWindowLike,
} from "./builtInBrowserRecording";
import { builtInBrowserAgentPresence } from "./builtInBrowserPresence";
import type { BuiltInBrowserAgentPresenceTracker } from "./builtInBrowserPresence";
import { createBuiltInBrowserPresenceRouter } from "./builtInBrowserPresenceRouter";
import { BRAND } from "../../../shared/brand";
import { pathKeyAcrossDataFolderMove, resolveProjectAdeDir } from "../../../shared/adeDirNames";

const BROWSER_PARTITION = BUILT_IN_BROWSER_PARTITION;
const SCREENSHOT_TIMEOUT_MS = 3_000;
const ELEMENT_SCREENSHOT_TIMEOUT_MS = 2_000;
const DEBUGGER_TIMEOUT_MS = 3_000;
const DEFAULT_OBSERVATION_KEEP_COUNT = 3;
const MAX_OBSERVATION_KEEP_COUNT = 20;
const DEFAULT_OBSERVATION_MAX_ELEMENTS = 80;
const MAX_OBSERVATION_MAX_ELEMENTS = 200;
const MAX_ELEMENT_MAP_ELEMENTS = 80;
const MAX_BROWSER_CONSOLE_DIAGNOSTICS = 40;
const MAX_BROWSER_NETWORK_DIAGNOSTICS = 80;
const MAX_BROWSER_TRACE_ENTRIES = 80;
const DEFAULT_BROWSER_TRACE_LIMIT = 20;
const MAX_BROWSER_TRACE_LIMIT = 80;
const MAX_BROWSER_SESSIONS = 80;
const DEFAULT_ACTION_OBSERVE_DELAY_MS = 150;
const MAX_ACTION_OBSERVE_DELAY_MS = 5_000;
const DEFAULT_BROWSER_WAIT_TIMEOUT_MS = 5_000;
const MAX_BROWSER_WAIT_TIMEOUT_MS = 60_000;
const DEFAULT_BROWSER_NETWORK_IDLE_MS = 500;
const MAX_BROWSER_NETWORK_IDLE_MS = 10_000;
const DEFAULT_TAB_LEASE_TTL_MS = 10 * 60_000;
/** An agent's tabs close this long after its chat goes idle, unless kept. */
export const CHAT_IDLE_CLOSE_MS = 15 * 60_000;
/** A tab that could not close yet (on screen, recording, signing in) is tried again after this. */
const AUTO_CLOSE_RETRY_MS = 5 * 60_000;
/** Input this soon after an agent action is the agent's own, not a person's. */
const AGENT_INPUT_QUIET_MS = 1_500;
/**
 * The safety net: an agent tab nobody kept and no agent touched for this long
 * closes even if its chat never said it went idle (a brain restarted, an older
 * brain, a lost message).
 */
const STALE_AGENT_TAB_MS = 2 * 60 * 60_000;
const STALE_SWEEP_INTERVAL_MS = 5 * 60_000;
/** A hidden tab an agent used this recently keeps full speed (see `detachedTabMayThrottle`). */
const HIDDEN_TAB_AGENT_FULL_SPEED_MS = 2 * 60_000;
/** A background tab nobody used for this long sleeps (its page is dropped until it is needed). */
const TAB_SLEEP_AFTER_MS = 30 * 60_000;
const MAX_TAB_LEASE_TTL_MS = 60 * 60_000;
const DEFAULT_OBSERVATION_MAX_AGE_MS = 30 * 60_000;
/** Relative to the project's data folder (`resolveProjectAdeDir`). */
const OBSERVATION_CACHE_DIR = path.join("cache", "browser-observations");
const INSPECT_BINDING_NAME = "__adeBuiltInBrowserInspectSelect";
const DOWNLOAD_FILENAME_UNSAFE_RE = /[<>:"/\\|?*\x00-\x1F]/g;
const RESERVED_BROWSER_DOWNLOAD_PATH_KEYS = new Set<string>();
/** How many finished downloads an agent can still ask about. */
const MAX_TRACKED_DOWNLOADS = 100;
/** Actions that can make a page start a download. */
const DOWNLOAD_TRIGGER_ACTIONS = new Set([
  "click", "dispatchKey", "fill", "typeText", "paste", "dropFiles", "uploadFile", "selectOption", "drag",
]);
/**
 * Agent actions that send input into the page. While one runs, the input the
 * tab sees is the agent's; `wait` sends none, so a person's clicks during it
 * still make the tab theirs.
 */
const AGENT_INPUT_ACTIONS = new Set([...DOWNLOAD_TRIGGER_ACTIONS, "scroll", "clear", "signin", "signup"]);

/** The isolated world the login-field finder runs in (any id unused by ADE's other page scripts). */
const BUILT_IN_BROWSER_LOGIN_WORLD_ID = 1_071_141;

/**
 * Finds the page's login fields and marks them, in an isolated world of the
 * top frame only (a cross-origin iframe is never searched, never filled): the
 * first visible password field, and the visible text/email field before it.
 * A username-only step (the password comes on the next page) marks just that.
 * Every field it marks also carries `data-ade-vault-filled`, which agent
 * observations always mask, and the password stays drawn as dots.
 */
const LOGIN_FIELD_FINDER = `(() => {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none" && !el.disabled && !el.readOnly;
  };
  for (const el of document.querySelectorAll("[data-ade-fill-target]")) el.removeAttribute("data-ade-fill-target");
  const inputs = Array.from(document.querySelectorAll("input")).filter(visible);
  const password = inputs.find((el) => el.type === "password" && el.autocomplete !== "new-password")
    || inputs.find((el) => el.type === "password");
  const userish = (el) => ["text", "email", "tel", ""].includes(el.type)
    && /user|email|login|account|name|phone|identifier/i.test([el.name, el.id, el.autocomplete, el.placeholder, el.getAttribute("aria-label")].join(" "));
  let username = null;
  if (password) {
    const before = inputs.slice(0, inputs.indexOf(password)).reverse();
    username = before.find((el) => el.autocomplete === "username" || el.type === "email") || before.find(userish) || null;
  } else {
    username = inputs.find((el) => el.autocomplete === "username") || inputs.find((el) => el.type === "email") || inputs.find(userish) || null;
  }
  // The authenticator step: a one-time-code field, or a row of one-digit boxes
  // (typing the code into the first moves along them). Only with no password
  // on the page, so a login form's other fields are never mistaken for it.
  let code = null;
  if (!password) {
    const codeish = (el) => ["text", "tel", "number", ""].includes(el.type)
      && (el.autocomplete === "one-time-code"
        || /otp|one.?time|2fa|mfa|totp|verif|auth.*code|security.?code|^code$/i.test([el.name, el.id, el.placeholder, el.getAttribute("aria-label")].join(" ")));
    code = inputs.find((el) => el.autocomplete === "one-time-code") || inputs.find(codeish) || null;
    if (!code) {
      const boxes = inputs.filter((el) => el.maxLength === 1 && ["text", "tel", "number", ""].includes(el.type));
      if (boxes.length >= 6 && boxes.length <= 8) code = boxes[0];
    }
    if (code) username = null;
  }
  for (const [el, role] of [[username, "username"], [password, "password"], [code, "code"]]) {
    if (!el) continue;
    el.setAttribute("data-ade-fill-target", role);
    el.setAttribute("data-ade-vault-filled", "");
  }
  // Drawn as dots even after the page's own "show password" switch turns it
  // into a text field, so a screenshot an agent takes never shows it.
  if (password) password.style.setProperty("-webkit-text-security", "disc", "important");
  return { username: Boolean(username), password: Boolean(password), code: Boolean(code) };
})()`;
/**
 * The sign-up form's fields, in the same isolated world: every visible
 * new-password field (the password and its "confirm" box), and the
 * username/email field before the first one, whose value the agent typed.
 * The password fields are marked, masked from observations and drawn as dots.
 */
const SIGNUP_FIELD_FINDER = `(() => {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none" && !el.disabled && !el.readOnly;
  };
  for (const el of document.querySelectorAll("[data-ade-fill-target]")) el.removeAttribute("data-ade-fill-target");
  const inputs = Array.from(document.querySelectorAll("input")).filter(visible);
  const all = inputs.filter((el) => el.type === "password");
  const fresh = all.filter((el) => el.autocomplete === "new-password");
  const passwords = (fresh.length ? fresh : all).slice(0, 2);
  let maxLength = 0;
  passwords.forEach((el, index) => {
    el.setAttribute("data-ade-fill-target", "new-password-" + index);
    el.setAttribute("data-ade-vault-filled", "");
    el.style.setProperty("-webkit-text-security", "disc", "important");
    if (el.maxLength > 0) maxLength = maxLength ? Math.min(maxLength, el.maxLength) : el.maxLength;
  });
  let username = null;
  if (passwords.length) {
    const before = inputs.slice(0, inputs.indexOf(passwords[0])).reverse();
    const userish = (el) => ["text", "email", "tel", ""].includes(el.type)
      && /user|email|login|account|name|phone|identifier/i.test([el.name, el.id, el.autocomplete, el.placeholder, el.getAttribute("aria-label")].join(" "));
    const field = before.find((el) => el.autocomplete === "username" || el.autocomplete === "email" || el.type === "email") || before.find(userish) || null;
    username = field && field.value.trim() ? field.value.trim().slice(0, 256) : null;
  }
  return { passwords: passwords.length, maxLength, username };
})()`;
const DEFAULT_DOWNLOAD_WAIT_MS = 60_000;
const MAX_DOWNLOAD_WAIT_MS = 120_000;
/**
 * A download can finish between the click that started it and the separate
 * `downloads wait` call. A completion this recent is the answer to that wait
 * rather than a missed event.
 */
const RECENT_DOWNLOAD_GRACE_MS = 15_000;
type BrowserInspectPoint = {
  x: number;
  y: number;
};

type BrowserInspectBindingCall = BrowserInspectPoint & {
  /** Set when the click came from an iframe's overlay: the point is in that frame's viewport. */
  executionContextId: number | null;
};

type DebuggerMessageListener = (
  event: Electron.Event,
  method: string,
  params: unknown,
  sessionId: string,
) => void;

type DebuggerDetachListener = (event: Electron.Event, reason: string) => void;

type NodeMetadata = {
  tagName: string | null;
  role: string | null;
  label: string | null;
  value: string | null;
  selector: string | null;
  testId: string | null;
  text: string | null;
  frame: BuiltInBrowserFrame;
  viewport: BuiltInBrowserFrame;
  pixelRatio: number;
  url: string | null;
  title: string | null;
  metadata: Record<string, unknown>;
};

type CdpResolveNodeResponse = {
  object?: {
    objectId?: string;
  };
};

type CdpCallFunctionResponse = {
  result?: {
    value?: unknown;
  };
  exceptionDetails?: unknown;
};


type CdpScreenshotResponse = {
  data?: string;
};

type CdpRuntimeBindingCalledParams = {
  name?: string;
  payload?: string;
  executionContextId?: number;
};

type CdpInputMouseButton = "left" | "middle" | "right" | "none";

/**
 * The action in flight on a tab: what it learned before sending input, and
 * whether it set off a navigation that is waiting on the user's origin
 * approval (which the page comparison alone would misreport as "nothing
 * changed").
 */
type ActionEffectEntry = {
  action: string;
  tracker: AgentActionEffectTracker;
  navigationApproval: { origin: string; state: "pending" | "allowed" | "blocked" } | null;
};

function browserOriginOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

/** An action's effect when it set off a navigation held for approval; null otherwise. */
function navigationApprovalEffect(
  approval: ActionEffectEntry["navigationApproval"],
): ComputerUseActionEffect | null {
  if (!approval || approval.state === "allowed") return null;
  if (approval.state === "pending") {
    return {
      status: "waiting_for_approval",
      reason: `navigation to ${approval.origin} is waiting for the user to allow this agent to use the ${BRAND.NAME} browser`,
    };
  }
  return {
    status: "not_checked",
    reason: `the user blocked navigation to ${approval.origin} for this chat; the page did not leave`,
  };
}

export type BrowserTabState = {
  id: string;
  view: WebContentsView | null;
  isolation: BrowserTabIsolation | null;
  webContents: WebContents;
  ownsWebContents: boolean;
  consoleDiagnostics: BuiltInBrowserDiagnostics["console"];
  networkDiagnostics: BuiltInBrowserDiagnostics["network"];
  pendingNetworkRequests: Map<string, BrowserPendingNetworkRequest>;
  lastNetworkActivityAtMs: number;
  waiters: Set<() => void>;
  actionTrace: BuiltInBrowserActionTraceEntry[];
  groupLaneId: string | null;
  ownerLaneId: string | null;
  ownerChatSessionId: string | null;
  /** First time the current owner took this tab; survives lease renewals. */
  ownerClaimedAt: string | null;
  /** Last read or action by the owner. */
  ownerLastActiveAt: string | null;
  ownerLeaseExpiresAt: string | null;
  /** Who created the tab, and for which chat when an agent did. */
  openedBy: "human" | "chat";
  openedByChatSessionId: string | null;
  openedByLaneId: string | null;
  /**
   * A person navigated this tab by hand or handed it to a chat. A tab a chat
   * opened is dropped at the next start unless this is set: it was work for
   * one task, and nobody sits at the machine to close it (ledger T1).
   */
  keptByPerson: boolean;
  /**
   * When ADE will close this agent tab on its own: its chat went idle (or
   * ended) and nobody kept the tab. Null while the chat is working, for a
   * person's tab, and for a kept one. See `chatBrowserLifecycle`.
   */
  autoCloseAtMs: number | null;
  /** When an agent command last drove input into this tab (any action, not only downloads). */
  lastAgentInputAtMs: number | null;
  /**
   * Input-sending agent actions running on this tab right now, counted once
   * their access check and wake are done. While any runs, input the tab sees
   * is the agent's own.
   */
  agentActionsInFlight: number;
  /** Last time a person saw this tab on screen, or an agent or a watcher used it. */
  lastUsedAtMs: number;
  /**
   * Set while the tab sleeps: its page was dropped to free memory, as Chrome
   * discards a tab, and it remembers where it was and its history. Waking
   * (a person switching to it, an agent using it, a watcher) loads it again.
   */
  sleeping: { url: string; title: string | null; entries: Electron.NavigationEntry[]; index: number } | null;
  /**
   * Saved URL kept while a restored tab's initial navigation has not committed
   * yet (for example, waiting on HTTP sign-in or after a load timeout), so
   * quitting before commit never drops the tab from persisted state.
   */
  pendingRestoreUrl: string | null;
  createdAt: string;
  /** When the agent last acted on this tab; scopes "the download I just made". */
  lastActionAtMs: number | null;
  agentNavigationGuard: {
    laneId: string | null;
    chatSessionId: string | null;
  } | null;
  /**
   * Set while a human holds this tab at an agent's request (login, CAPTCHA,
   * HTTP auth, client cert). The agent lease is moved into
   * `handoff.previousOwner` and restored on hand-back, so a handoff cannot
   * silently donate the tab to whichever agent claims it next.
   */
  handoff: BrowserTabHandoffState | null;
  zoomFactor: number;
  emulation: BuiltInBrowserEmulationState | null;
  /**
   * The tab was created with no URL, so it is parked on `about:blank` as a
   * launchpad rather than a page. Cleared the moment it navigates anywhere.
   */
  isLaunchpad: boolean;
  /** The current page's main-frame load failure; cleared when the next navigation starts. */
  loadError: BuiltInBrowserTabLoadError | null;
  /**
   * A main-frame certificate the person may choose to trust, held between
   * Chromium's `certificate-error` and the `did-fail-load` that follows it,
   * where it is attached to `loadError`. Cleared when a load starts.
   */
  pendingCertificate: BuiltInBrowserCertificateProblem | null;
  /**
   * The favicon the renderer draws, and the origin it belongs to.
   *
   * `faviconUrl` is the http(s) URL Chromium reported until the bytes have
   * been pulled through this tab's session, after which it is the same icon as
   * a `data:` URL. `faviconSourceUrl` keeps the original address so a repeat
   * of the same `page-favicon-updated` is recognised as a repeat rather than
   * undoing the inlining.
   */
  faviconUrl: string | null;
  faviconSourceUrl: string | null;
  faviconOrigin: string | null;
  devToolsMode: BuiltInBrowserDevToolsMode | null;
  networkLoggingEnabled: boolean;
  networkLog: BuiltInBrowserNetworkLogStore;
  networkLogPending: Map<string, BuiltInBrowserNetworkLogEntry>;
  recording: BuiltInBrowserRecordingSession | null;
  /**
   * Set for the moment a recording is starting, before its session exists, so
   * the tab lays out at `BUILT_IN_BROWSER_RECORDING_VIEWPORT` for the very
   * first frame rather than relaying out mid-video (`tabUsesRecordingViewport`).
   */
  recordingStarting?: boolean;
  /**
   * Error tallies since this tab's last main-frame navigation, which is what
   * the Work tools pane's red activity dot reports. Kept as counters rather
   * than derived from the diagnostic buffers because those are capped rolling
   * windows — a page that logs 200 errors would otherwise report the last 50.
   */
  consoleErrorCount: number;
  failedRequestCount: number;
  /** CDP owners that must keep the debugger attached between actions. */
  debuggerHolds: Set<BrowserDebuggerHoldOwner>;
  cdpListener: DebuggerMessageListener | null;
  findRequestId: number | null;
  /**
   * In-flight `findInPage` waiters for this tab, each able to re-target itself
   * at a newer request id. Chromium discards a delayed short-query find when
   * the next one arrives, so without this the superseded waiter waits out its
   * full timeout on a request that will never be answered.
   */
  findWaiters: Set<(requestId: number) => void>;
  /**
   * The last non-empty rect this tab was shown at in the panel AND the panel
   * stopped at (`createPanelRectSettler`): never a frame of the pane opening, closing
   * or being dragged.
   *
   * Parking a previewed tab has to give it a size, and the panel's live bounds
   * are already zero by then (`hideBuiltInBrowserView` sends `0×0` on the way
   * out). Reusing the size the page was last laid out at — exactly, with no
   * minimum applied on top — means a hide/show round trip does not resize the
   * page's viewport behind the user's back: responsive breakpoints,
   * `ResizeObserver`s and scroll anchoring all stay put. `null` only until the
   * panel has shown this tab once, and only then does the parked-preview floor
   * apply.
   */
  lastPanelRect: Electron.Rectangle | null;
};

/**
 * CDP consumers that need the debugger attached across many commands.
 *
 * `network` is the opt-in request log; `emulation` is a device override, which
 * Chromium drops the instant the DevTools session that set it detaches — which
 * is exactly why device presets used to change the label and nothing else.
 * `recording-viewport` is the same override, held for a recording
 * tab (see `BUILT_IN_BROWSER_RECORDING_VIEWPORT`); it steps aside for a preset and
 * for DevTools rather than blocking either.
 */
export type BrowserDebuggerHoldOwner = "network" | "emulation" | "recording-viewport";

/**
 * Side-channel for the parts of a login handoff that are not the browser's job:
 * raising the requesting chat's hand, sending the phone push, clearing both on
 * hand-back, and writing the "Handed back to the agent" line into the chat.
 *
 * Injected rather than imported so the browser service keeps no dependency on
 * the session/chat stack — and so a headless test can assert the flip without
 * standing one up.
 */
export type BuiltInBrowserHandoffListener = (event: BuiltInBrowserHandoffLifecycleEvent) => void;

export type BuiltInBrowserHandoffLifecycleEvent =
  | {
      kind: "started";
      tabId: string;
      handoff: BuiltInBrowserTabHandoff;
    }
  | {
      kind: "ended";
      tabId: string;
      handoff: BuiltInBrowserTabHandoff;
      endedBy: BuiltInBrowserHandoffEndedBy;
      durationMs: number;
    };

type BrowserTabHandoffState = BuiltInBrowserTabHandoff & {
  startedAtMs: number;
  /** Auto hand-back timer; cleared on every exit path so it cannot outlive the tab. */
  timer: ReturnType<typeof setTimeout> | null;
  /** Resolved by whichever path ends the handoff, so `waitForHandoff` can block. */
  waiters: Set<(outcome: { endedBy: BuiltInBrowserHandoffEndedBy; durationMs: number }) => void>;
};

type BrowserPendingNetworkRequest = {
  id: string;
  url: string;
  method: string | null;
  resourceType: string | null;
  startedAt: string;
  startedAtMs: number;
};

type BrowserActionTraceDraft = {
  id: string;
  action: string;
  startedAt: string;
  startedAtMs: number;
  before: { url: string | null; title: string | null };
  target: Record<string, unknown> | null;
};

type BrowserSessionState = {
  id: string;
  tabId: string;
  createdAt: string;
  updatedAt: string;
  endedAt: string | null;
  ownerLaneId: string | null;
  ownerChatSessionId: string | null;
  lastObservationId: string | null;
  lastTraceEntryId: string | null;
};

export type BuiltInBrowserElementTargetInput = BuiltInBrowserObservationArgs & BuiltInBrowserElementTargetArgs;

type BrowserNetworkObserver = {
  onRequestStarted: (details: Record<string, unknown>) => void;
  onRequestFinished: (details: Record<string, unknown>, error: string | null) => void;
};


function normalizeRemoteInputEvent(value: unknown): BuiltInBrowserRemoteInputEvent | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const type = record.type;
  if (type === "click" || type === "scroll") {
    const x = Number(record.x);
    const y = Number(record.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return type === "click" ? { type, x, y } : { type, x, y, deltaY: Number(record.deltaY) || 0 };
  }
  if (type === "key" && typeof record.key === "string") return { type, key: record.key };
  if (type === "text" && typeof record.text === "string") return { type, text: record.text };
  if (type === "httpAuth" && typeof record.challengeId === "string" && record.challengeId.trim()) {
    const challengeId = record.challengeId.trim();
    if (record.cancel === true) return { type, challengeId, cancel: true };
    // An empty user name is a real answer (some servers take a password alone).
    if (typeof record.username !== "string" || typeof record.password !== "string") return null;
    // Longer than any real credential: refused rather than cut, so a cut password is never sent.
    if (record.username.length > 1_024 || record.password.length > 4_096) return null;
    return { type, challengeId, username: record.username, password: record.password };
  }
  return null;
}

function createBrowserNetworkRouter(getLogger?: () => Logger) {
  const configuredSessions = new WeakSet<Electron.Session>();
  const observers = new Set<BrowserNetworkObserver>();

  return {
    configureSession(browserSession: Electron.Session): void {
      if (configuredSessions.has(browserSession)) return;
      configuredSessions.add(browserSession);
      // Chrome's identity for every tab this session creates (navigator and
      // headers alike); the header pass below covers requests made before a
      // tab picked it up and adds the client hints Chromium drops for an
      // overridden UA. See builtInBrowserChromeIdentity.ts.
      try {
        const sessionWithUa = browserSession as unknown as {
          getUserAgent?: () => string;
          setUserAgent?: (userAgent: string) => void;
        };
        const current = sessionWithUa.getUserAgent?.();
        if (current) sessionWithUa.setUserAgent?.(chromeUserAgent(current));
      } catch (error) {
        // The header pass still rewrites requests; pages would see the
        // Electron UA from script, which is what this warns about.
        getLogger?.().warn("built_in_browser.chrome_identity_failed", {
          err: error instanceof Error ? error.message : String(error),
        });
      }
      const webRequest = browserSession.webRequest as unknown as {
        onBeforeSendHeaders?: (
          filter: { urls: string[] },
          listener: (
            details: { requestHeaders: Record<string, string>; url?: string },
            callback: (response: { requestHeaders?: Record<string, string> }) => void,
          ) => void,
        ) => void;
        onBeforeRequest?: (listener: (details: Record<string, unknown>, callback?: (response: { cancel?: boolean }) => void) => void) => void;
        onCompleted?: (listener: (details: Record<string, unknown>) => void) => void;
        onErrorOccurred?: (listener: (details: Record<string, unknown>) => void) => void;
      };
      webRequest.onBeforeSendHeaders?.({ urls: ["<all_urls>"] }, (details, callback) => {
        const url = typeof details.url === "string" ? details.url : "";
        const rewritten = withChromeIdentityHeaders(details.requestHeaders, url);
        callback(rewritten ? { requestHeaders: rewritten } : {});
      });
      webRequest.onBeforeRequest?.((details, callback) => {
        for (const observer of observers) observer.onRequestStarted(details);
        callback?.({});
      });
      webRequest.onCompleted?.((details) => {
        for (const observer of observers) observer.onRequestFinished(details, null);
      });
      webRequest.onErrorOccurred?.((details) => {
        const error = stringOrNull(details.error) ?? "request failed";
        for (const observer of observers) observer.onRequestFinished(details, error);
      });
    },
    subscribe(observer: BrowserNetworkObserver): () => void {
      observers.add(observer);
      return () => observers.delete(observer);
    },
  };
}

function normalizedProjectRoot(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : null;
}

/**
 * Comparison key for a project root.
 *
 * The daemon, a shell cwd and Electron all spell the same directory
 * differently — drive-letter case, mixed separators — and a raw `===` just
 * misses, which shows up as "no ADE browser window is open for project …" or,
 * worse, a second collection whose key the renderer never uses. `pathKey` is
 * the repo's platform-aware answer (see `windows-quirks.md` §1); it does not
 * resolve, so the value is resolved first.
 */
type BrowserCollection = {
  key: string;
  projectRoot: string | null;
};

function projectRootKey(value: string | null | undefined): string | null {
  const normalized = normalizedProjectRoot(value);
  return normalized ? pathKey(path.resolve(normalized)) : null;
}

function collectionForProjectRoot(
  projectRoot: string | null | undefined,
  kind: "personal" | "window" = "window",
): BrowserCollection {
  const normalized = normalizedProjectRoot(projectRoot);
  if (!normalized) {
    return {
      key: kind,
      projectRoot: null,
    };
  }
  // Hash the comparison key, not the raw spelling: two spellings of one
  // directory must land in one collection. Changing this input is why the
  // persisted STATE_VERSION moved to 3.
  const key = createHash("sha256").update(pathKeyAcrossDataFolderMove(projectRootKey(normalized) ?? normalized)).digest("hex").slice(0, 16);
  return {
    key: `project-${key}`,
    projectRoot: normalized,
  };
}

/**
 * "The tab this asks for is not there" — a state, not a fault.
 *
 * Thrown so the IPC boundary can answer a trusted renderer with a typed
 * `{ ok: false, reason: "no_tab" }` instead of an exception, while an agent
 * still sees a failed request.
 *
 * Covers BOTH shapes of the same race: the pane has no tab at all, and the
 * caller named a tab that has since closed. A renderer that passes an explicit
 * `tabId` on its unmount path — which is the honest thing for it to do, since
 * its own tab may no longer be the active one — hits the second, and treating
 * that as a hard error is what put "Error occurred in handler" in the log every
 * time somebody closed the Browser tool.
 */
export class BuiltInBrowserNoTabError extends Error {
  readonly reason = "no_tab" as const;
  /** A tab that closed while a call for it was on the way: an answer, not a fault (`shared/expectedError.ts`). */
  readonly adeExpected = "user" as const;

  /**
   * The tab that was asked for, when one was named.
   *
   * Read by the IPC boundary: the softened `{ ok: false, reason: "no_tab" }`
   * answers say nothing on their own, so the tab id is what makes the debug
   * line tell you *which* tab lost the race — and it is appended to the
   * message here so the same fact survives anywhere the raw error is logged.
   */
  readonly tabId: string | null;

  constructor(message: string, tabId: string | null = null) {
    super(tabId ? `${message}: ${tabId}` : message);
    this.name = "BuiltInBrowserNoTabError";
    this.tabId = tabId;
  }
}

/**
 * "There is a tab, but nothing can be photographed of it right now."
 *
 * The panel captures a frame on the way out of every popover and every tool
 * switch, to freeze under the thing that is about to cover the live view. That
 * request races the hide it belongs to by construction, so it regularly lands
 * on a view that no longer has a compositor surface — at which point
 * `capturePage` answers an empty image and the CDP fallback's `Page.enable`
 * never returns at all. Both are ordinary states of a pane being closed, and
 * neither is worth an `Error occurred in handler` per tool switch: the renderer
 * has a last frame, or a pane background, to fall back to.
 *
 * Agents are unaffected — they do not come through the trusted-renderer IPC
 * boundary that softens this, and for them a screenshot of nothing IS a failure.
 */
export class BuiltInBrowserCaptureUnavailableError extends Error {
  readonly reason = "unavailable" as const;

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "BuiltInBrowserCaptureUnavailableError";
  }
}

export function isBuiltInBrowserCaptureUnavailableError(
  error: unknown,
): error is BuiltInBrowserCaptureUnavailableError {
  // Same two-branch shape as the no-tab predicate, for the same reason: an
  // error that crossed a module or process boundary is still this error.
  return error instanceof BuiltInBrowserCaptureUnavailableError
    || (error instanceof Error && error.name === "BuiltInBrowserCaptureUnavailableError");
}

export function isBuiltInBrowserNoTabError(error: unknown): error is BuiltInBrowserNoTabError {
  // The name branch is what catches an error that is not *this* module's
  // instance — a second copy of the module, or an error rehydrated across a
  // boundary. Because the predicate narrows to the class, whose `tabId` readers
  // treat as `string | null`, that branch has to prove the field is actually
  // there; without it a name-only match would hand the callers `undefined`.
  return error instanceof BuiltInBrowserNoTabError
    || (error instanceof Error && error.name === "BuiltInBrowserNoTabError" && "tabId" in error);
}

/** What the browser needs from Passwords to fill a login: summaries to choose, then one login's values. */
export type BuiltInBrowserPasswordsAccess = {
  loginsForPage(pageUrl: string, options?: { exactOrigin?: boolean }): Promise<Array<{ id: string; username: string | null; sites: string[] }>>;
  resolveForFill(input: { itemId: string; pageUrl: string; exactOrigin?: boolean }): Promise<{ username: string; password: string; code: string | null } | null>;
  /** Pull what other computers saved (a login the sign-in card just saved elsewhere). */
  sync(): Promise<void>;
  /** Whether Passwords is on here: "Save to Passwords?" is offered only then. */
  enabled(): Promise<boolean>;
  /** Activity: the person filled a saved login with the key button. */
  recordUse(input: { itemId: string; target: string }): Promise<unknown>;
  /** The person's "Save to Passwords?" answer. */
  /** The saved item's id; null when this computer's brain did not answer. */
  saveLogin(input: { id?: string; origins?: string[]; username?: string; password: string }): Promise<{ id: string } | null>;
};

export function createBuiltInBrowserService(args: {
  getLogger?: () => Logger;
  /** Makes a recording's demo video. Without one, a recording fails at its stop. */
  demoEngine?: DemoEngine | null;
  /**
   * Passwords on this computer (its local brain's `passwords` actions). The
   * values only ever come back here, to fill the page in front of the person;
   * null when Passwords is not available on this computer.
   */
  passwords?: BuiltInBrowserPasswordsAccess | null;
  /** The Messages integration on this Mac (null elsewhere). */
  messages?: MessagesIntegrationService | null;
  getProjectRootForWindow?: (win: BrowserWindow) => string | null | undefined;
  getWindowForProjectRoot?: (projectRoot: string) => BrowserWindow | null | undefined;
  /**
   * The window that hosts a project's browser when no window is bound to it.
   *
   * Tabs show every machine's sessions, so this computer's chat routinely sits
   * in a window whose project tab is bound to another machine. Its browser is
   * still this desktop's, and the window showing the chat is where it belongs;
   * refusing ("No ADE browser window is open") left local agents with no
   * browser at all. Consulted only after the caller's own window, the bound
   * window, and a window already hosting the collection — so in practice by
   * agents over the bridge, whose calls are still gated by their actor
   * capability and the per-project agent-access setting. The collection stays
   * keyed by `projectRoot` either way, and its views stay hidden until shown.
   */
  getFallbackWindowForProjectRoot?: (projectRoot: string) => BrowserWindow | null | undefined;
  /** A live ADE window that can host a personal tab while it stays off-screen. */
  getFallbackWindowForPersonalCollection?: () => BrowserWindow | null | undefined;
  onEvent?: ((payload: BuiltInBrowserEventPayload, targetWindow?: BrowserWindow | null) => void) | null;
  stateFilePath?: string | null;
  permissionFilePath?: string | null;
  /** Where the shared profile's trusted local certificates are saved; null keeps them in memory. */
  certificateTrustFilePath?: string | null;
  /**
   * Login-handoff side effects that belong to the chat stack, not the browser:
   * raising and clearing the requesting session's hand, the phone push, and the
   * "Handed back to the agent" transcript line. See
   * {@link BuiltInBrowserHandoffListener}.
   */
  onHandoff?: BuiltInBrowserHandoffListener | null;
  /** Test seam for the hidden renderer that encodes tab recordings. */
  createRecordingWindow?: (() => CaptureWindowLike) | null;
  /** Test seam that replaces the whole recorder (skips Electron entirely). */
  createTabRecorder?: BuiltInBrowserRecorderFactory | null;
  /**
   * Passive dev-server discovery fed by the PTY output pipeline. Defaults to
   * the process-wide registry; tests inject their own.
   */
  devServers?: DevServerRegistry | null;
  /**
   * `browser.autoOpenDevServer` for the project the detection came from.
   * Defaults to enabled — the setting exists so a person who does not want ADE
   * opening tabs can say so, not so the feature has to be discovered before it
   * works.
   *
   * The record is passed because this service is process-wide while the setting
   * is per project: resolving it from the foreground project meant a project
   * that had opted out still got tabs whenever another project's window was in
   * front, and vice versa.
   */
  isDevServerAutoOpenEnabled?: ((record: DevServerRecord) => boolean | Promise<boolean>) | null;
  /**
   * The chat title and lane name the "may this agent use the browser?" prompt
   * shows instead of raw ids. Owned by the chat/lane stack, so it is injected.
   */
  describeAgent?: ((identity: {
    laneId: string | null;
    chatSessionId: string | null;
  }) => BuiltInBrowserAgentDescription | null | Promise<BuiltInBrowserAgentDescription | null>) | null;
  /**
   * Where "Agents can use the ADE browser" and the lane/chat grants are saved.
   * Machine-wide (the desktop's global state). Omitted: in memory.
   */
  agentAccessStore?: BuiltInBrowserAgentAccessStore | null;
  /** The setting, the grants or the open prompts changed; the renderer shows the prompt. */
  onAgentAccessChange?: ((snapshot: BuiltInBrowserAgentAccessSnapshot) => void) | null;
  /** Test seam: the mode used when nothing is saved. */
  agentAccessInitialMode?: BuiltInBrowserAgentAccessMode;
  /**
   * Tab limit, download folder and standing permission grants, saved in the
   * desktop's global state. Omitted: in memory with defaults.
   */
  browserSettingsStore?: BuiltInBrowserSettingsStore | null;
  onBrowserSettingsChange?: ((settings: BuiltInBrowserSettings) => void) | null;
}) {
  type WindowBrowserService = ReturnType<typeof createBuiltInBrowserWindowService>;
  type WindowBrowserEntry = {
    win: BrowserWindow;
    service: WindowBrowserService;
    /** Which project's tabs this entry holds, for routing project-scoped events. */
    collection: BrowserCollection;
  };

  const windowServices = new Map<string, WindowBrowserEntry>();
  const activeServiceKeyByWindow = new Map<number, string>();
  const windowClosedListeners = new Map<number, { win: BrowserWindow; listener: () => void }>();
  let activeWindowId: number | null = null;
  const fallbackServices = new Map<"window" | "personal", WindowBrowserService>();
  let lastStorageFlushAt: string | null = null;
  const userDataPath = app.isReady?.() ? app.getPath("userData") : null;
  const stateFilePath = args.stateFilePath === null
    ? null
    : args.stateFilePath ?? (userDataPath ? path.join(userDataPath, "ade-browser-state.json") : null);
  const stateStore = stateFilePath
    ? createBuiltInBrowserStateStore({ filePath: stateFilePath, getLogger: args.getLogger })
    : null;
  const permissionFilePath = args.permissionFilePath === null
    ? null
    : args.permissionFilePath ?? (userDataPath ? path.join(userDataPath, "ade-browser-permissions.json") : null);
  const certificateTrust = createBuiltInBrowserCertificateTrust({
    filePath: args.certificateTrustFilePath === null
      ? null
      : args.certificateTrustFilePath ?? (userDataPath ? path.join(userDataPath, "ade-browser-certificates.json") : null),
    persistentPartition: BROWSER_PARTITION,
    getLogger: args.getLogger,
  });
  const personalObservationRootPath = userDataPath
    ? path.join(userDataPath, "browser-observations")
    : null;
  const resolveParentWindow = (): BrowserWindow | null => {
    if (activeWindowId != null) {
      const activeWindow = windowClosedListeners.get(activeWindowId)?.win ?? null;
      if (activeWindow && !activeWindow.isDestroyed()) return activeWindow;
    }
    for (const { win } of windowClosedListeners.values()) {
      if (!win.isDestroyed()) return win;
    }
    return null;
  };
  // Settings first: the permission controller reads the standing grants on
  // every check, and the download path and tab limit are read from it later.
  const browserSettings = createBuiltInBrowserSettingsController({
    store: args.browserSettingsStore ?? null,
    getLogger: args.getLogger,
    onChange: args.onBrowserSettingsChange ?? undefined,
  });
  /**
   * A standing grant applies only to a tab an agent opened or holds, and only
   * while agents are enabled: the Settings copy says "a site an agent opens",
   * so the person browsing in the pane must not silently get the camera.
   */
  const autoGrantForWebContents = (webContents: WebContents | null): BuiltInBrowserAutoGrant | null => {
    if (!webContents || !agentAccessController.getSnapshot().enabled) return null;
    const applies = (tab: {
      openedBy: "human" | "chat";
      ownerLaneId: string | null;
      ownerChatSessionId: string | null;
      ownerLeaseExpiresAt: string | null;
    }): boolean => tab.openedBy === "chat"
      || (Boolean(tab.ownerLaneId || tab.ownerChatSessionId) && !isLeaseExpired(tab.ownerLeaseExpiresAt));
    for (const entry of windowServices.values()) {
      const tab = entry.service.describeTabForWebContents(webContents);
      if (tab) return applies(tab) ? browserSettings.get().autoGrant : null;
    }
    for (const service of fallbackServices.values()) {
      const tab = service.describeTabForWebContents(webContents);
      if (tab) return applies(tab) ? browserSettings.get().autoGrant : null;
    }
    return null;
  };
  const permissionController = createBuiltInBrowserPermissionController({
    filePath: permissionFilePath,
    isManagedWebContents: (webContents) => Boolean(webContents && MANAGED_BROWSER_WEB_CONTENTS.has(webContents)),
    resolveParentWindow,
    getLogger: args.getLogger,
    getAutoGrant: autoGrantForWebContents,
  });
  const agentAccessController = createBuiltInBrowserAgentAccessController({
    store: args.agentAccessStore ?? null,
    getLogger: args.getLogger,
    describeAgent: args.describeAgent ?? undefined,
    onChange: args.onAgentAccessChange ?? undefined,
    initialMode: args.agentAccessInitialMode,
  });
  const networkRouter = createBrowserNetworkRouter(args.getLogger);
  const profileMigrationPromise = userDataPath
    ? migrateLegacyBuiltInBrowserProfiles({
        userDataPath,
        getSession: (partition) => (partition === BROWSER_PARTITION ? openBuiltInBrowserSession() : session.fromPartition(partition)),
        getLogger: args.getLogger,
      }).catch((error) => {
        let migrationLogger = null;
        try {
          migrationLogger = args.getLogger?.() ?? null;
        } catch {
          // Logging must never prevent the browser profile from opening.
        }
        migrationLogger?.warn("built_in_browser.profile_migration_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      })
    : Promise.resolve(null);

  /**
   * Everything that turns browser facts into agent presence, and presence into
   * per-window events, lives in {@link createBuiltInBrowserPresenceRouter}. This
   * coordinator owns the windows, collections and tabs it needs — so the router
   * borrows those through the callbacks below and is called explicitly at each
   * lifecycle boundary that ends an agent's turn.
   */
  const presenceRouter = createBuiltInBrowserPresenceRouter({
    onEvent: args.onEvent,
    listWindows: () => [...windowClosedListeners.values()]
      .map(({ win }) => win)
      .filter((win) => isLiveWindow(win)),
    scopeForWindow: (win) => presenceScopeForWindow(win),
    projectRootsMatch: (left, right) => projectRootsMatch(left, right),
    isLiveWindow: (value) => isLiveWindow(value),
  });

  const forwardEvent = (
    payload: BuiltInBrowserEventPayload,
    targetWindow: BrowserWindow | null,
  ): void => {
    presenceRouter.noteEvent(payload);
    args.onEvent?.(payload, targetWindow);
  };

  /**
   * The project collections one window holds, for scoping what it may be told.
   *
   * A window's own binding is not the whole answer: a window can have several
   * projects open as tabs, and the collections it has actually browsed are the
   * honest list of whose agents it may hear about.
   */
  const presenceScopeForWindow = (win: BrowserWindow): Array<string | null> => {
    const roots: Array<string | null> = [projectRootForWindow(win)];
    for (const entry of windowServices.values()) {
      if (entry.win.id !== win.id) continue;
      roots.push(entry.collection.projectRoot);
    }
    return roots;
  };

  const createServiceForWindow = (win: BrowserWindow, collection: BrowserCollection): WindowBrowserService =>
    createBuiltInBrowserWindowService({
      getLogger: args.getLogger,
      onEvent: (payload) => forwardEvent(payload, win),
      collection,
      restoredState: stateStore?.restore(collection.key) ?? null,
      onStateChange: (state) => stateStore?.record(collection.key, state),
      ...observationRootsForCollection(collection),
      permissionController,
      certificateTrust,
      agentAccessController: agentAccessController.forProjectRoot(collection.projectRoot),
      getTabLimit: () => browserSettings.get().tabLimit,
      resolveDownloadDirectory: () => browserSettings.get().downloadDir,
      networkRouter,
      isTabIdLive,
      waitForProfileMigration: () => profileMigrationPromise.then(() => undefined),
      onHandoff: args.onHandoff ?? null,
      presenceHolds: presenceRouter,
      createRecordingWindow: args.createRecordingWindow ?? null,
      createTabRecorder: args.createTabRecorder ?? null,
      demoEngine: args.demoEngine ?? null,
      passwords: args.passwords ?? null,
    });

  /**
   * Whether any collection in this process already has a tab with this id.
   * Two windows can each restore the same project's saved tabs; only the
   * first keeps the saved ids, so an id names one tab.
   */
  function isTabIdLive(tabId: string): boolean {
    return allWindowServices().some((service) => service.listTabIds().includes(tabId));
  }

  /**
   * Where a collection's observation screenshots are written.
   *
   * A project on this computer keeps them in its own `.ade/cache`. A window
   * bound to a project on another machine names that machine's path
   * (`/Volumes/Dev/…` on a MacBook, or a Mac path on a Windows PC): making it
   * here failed every `observe` with `EACCES mkdir '/Volumes/Dev'`, or wrote a
   * stray folder on the current drive (ledger O1). Such a collection writes
   * under this desktop's user-data folder instead, keyed by the collection.
   */
  function observationRootsForCollection(collection: BrowserCollection): {
    observationRootPath: string | null;
    observationRelativeBasePath?: string | null;
  } {
    if (collection.projectRoot && existsSync(collection.projectRoot)) {
      return { observationRootPath: path.join(resolveProjectAdeDir(collection.projectRoot), OBSERVATION_CACHE_DIR) };
    }
    return { observationRootPath: personalObservationRootPath, observationRelativeBasePath: personalObservationRootPath };
  }

  const serviceKey = (windowId: number, collection: BrowserCollection): string =>
    `${windowId}:${collection.key}`;

  const collectionForWindow = (win: BrowserWindow): BrowserCollection => {
    const projectRoot = args.getProjectRootForWindow?.(win);
    return normalizedProjectRoot(projectRoot)
      ? collectionForProjectRoot(projectRoot)
      : collectionForProjectRoot(null, "window");
  };

  const projectRootForWindow = (win: BrowserWindow): string | null =>
    normalizedProjectRoot(args.getProjectRootForWindow?.(win));

  const projectRootsMatch = (left: string | null | undefined, right: string | null | undefined): boolean => {
    const leftKey = projectRootKey(left);
    const rightKey = projectRootKey(right);
    return Boolean(leftKey && leftKey === rightKey);
  };

  const projectRootFromInput = (input: unknown): string | null => {
    if (!isRecord(input)) return null;
    const projectRoot = input.projectRoot;
    return typeof projectRoot === "string" ? normalizedProjectRoot(projectRoot) : null;
  };

  const requestsPersonalCollection = (input: unknown): boolean =>
    isRecord(input) && input.tabCollection === "personal";

  /** A live window that has the project open (active or as a tab), or null. */
  const boundWindowForProjectRoot = (projectRoot: string): BrowserWindow | null => {
    const normalized = normalizedProjectRoot(projectRoot);
    if (!normalized) return null;
    const resolved = args.getWindowForProjectRoot?.(normalized) ?? null;
    if (isLiveWindow(resolved)) {
      return resolved;
    }
    for (const { win } of windowClosedListeners.values()) {
      if (!isLiveWindow(win)) continue;
      if (projectRootsMatch(projectRootForWindow(win), normalized)) return win;
    }
    return null;
  };

  /** The live window already hosting this project's collection, if any. */
  const hostingEntryForProjectRoot = (normalized: string): WindowBrowserEntry | null => {
    const key = collectionForProjectRoot(normalized).key;
    for (const entry of windowServices.values()) {
      if (entry.collection.key === key && isLiveWindow(entry.win)) return entry;
    }
    return null;
  };

  /**
   * Where a project's browser lives, for the creating write path only.
   *
   * A renderer call hosts it in the caller's own window: a pane positions a
   * view in its own window, never in another one at its coordinates, and with
   * every machine's sessions in every tab the project a pane shows need not be
   * the one its window is bound to. A caller with no window (an agent over the
   * bridge) gets the bound window, else the window already hosting the
   * collection — so it joins the pane's service rather than racing a second
   * one over the same saved state — and only then the app's fallback.
   * `viaSource` marks the caller's window chosen for a project it is not bound
   * to, which makes that collection the window's active one.
   */
  const hostWindowForProjectRoot = (
    normalized: string,
    sourceWindow?: BrowserWindow | null,
  ): { win: BrowserWindow; viaSource: boolean } | null => {
    if (isLiveWindow(sourceWindow)) return { win: sourceWindow, viaSource: true };
    const bound = boundWindowForProjectRoot(normalized);
    if (bound) return { win: bound, viaSource: false };
    const hosting = hostingEntryForProjectRoot(normalized);
    if (hosting) return { win: hosting.win, viaSource: false };
    const fallback = args.getFallbackWindowForProjectRoot?.(normalized) ?? null;
    return isLiveWindow(fallback) ? { win: fallback, viaSource: false } : null;
  };

  const detachInactiveWindowServices = (win: BrowserWindow, activeKey: string): void => {
    for (const [key, entry] of windowServices) {
      if (entry.win.id !== win.id || key === activeKey) continue;
      entry.service.detachFromWindow(false);
    }
  };

  const disposeWindowServices = (win: BrowserWindow): void => {
    // Closing the window ends the agent's turn at every tab it held, and no
    // other event will say so: `closeTab` is not called for any of them, and a
    // recording torn down with the window never emits its `recording:false`.
    // Read the ids before `dispose`, which is what destroys them.
    //
    // Collected across every collection the window hosts and cleared ONCE. A
    // window holds one service per collection (its project and, once the user
    // opens it, the personal one), so clearing per service put the six-events
    // problem back a level up: two collections, two broadcasts, the first of
    // them describing a half-torn-down window.
    const closingTabIds = new Set<string>();
    for (const [key, entry] of windowServices) {
      if (entry.win.id !== win.id) continue;
      for (const tabId of entry.service.listTabIds()) closingTabIds.add(tabId);
      entry.service.dispose();
      windowServices.delete(key);
    }
    if (closingTabIds.size > 0) presenceRouter.noteWindowTabsClosed([...closingTabIds]);
    activeServiceKeyByWindow.delete(win.id);
    if (activeWindowId === win.id) activeWindowId = null;
  };

  const ensureWindowClosedListener = (win: BrowserWindow): void => {
    if (windowClosedListeners.has(win.id)) return;
    const listener = () => {
      disposeWindowServices(win);
      windowClosedListeners.delete(win.id);
    };
    windowClosedListeners.set(win.id, { win, listener });
    win.once("closed", listener);
  };

  const serviceForWindowCollection = (
    win: BrowserWindow,
    collection: BrowserCollection,
    options: { markActive?: boolean } = {},
  ): WindowBrowserService => {
    const key = serviceKey(win.id, collection);
    const existing = windowServices.get(key);
    if (options.markActive) {
      activeServiceKeyByWindow.set(win.id, key);
      detachInactiveWindowServices(win, key);
    }
    if (existing) return existing.service;

    for (const fallback of fallbackServices.values()) fallback.dispose();
    fallbackServices.clear();
    ensureWindowClosedListener(win);
    const service = createServiceForWindow(win, collection);
    windowServices.set(key, { win, service, collection });
    return service;
  };

  const serviceForWindow = (win: BrowserWindow): WindowBrowserService =>
    serviceForWindowCollection(win, collectionForWindow(win), { markActive: true });

  /**
   * The project browser a window is showing, for a call that names no project.
   *
   * Normally the window's own collection. But when its pane is showing another
   * binding's project (this computer's session in a tab bound elsewhere, see
   * `hostWindowForProjectRoot`), that collection is the active one, and
   * re-marking the window's own would detach the view on screen.
   */
  const serviceShownInWindow = (win: BrowserWindow): WindowBrowserService => {
    const activeKey = activeServiceKeyByWindow.get(win.id);
    const active = activeKey ? windowServices.get(activeKey) : null;
    if (
      active
      && active.collection.projectRoot
      && !projectRootsMatch(projectRootForWindow(win), active.collection.projectRoot)
    ) {
      return active.service;
    }
    return serviceForWindow(win);
  };

  const activeService = (): WindowBrowserService => {
    if (activeWindowId != null) {
      const activeWindow = windowClosedListeners.get(activeWindowId)?.win;
      if (isLiveWindow(activeWindow)) return serviceShownInWindow(activeWindow);
      const activeKey = activeServiceKeyByWindow.get(activeWindowId);
      const active = activeKey ? windowServices.get(activeKey) : null;
      if (active) return active.service;
    }
    const first = windowServices.values().next().value as WindowBrowserEntry | undefined;
    if (first) return first.service;
    let fallbackService = fallbackServices.get("window") ?? null;
    if (!fallbackService) {
      fallbackService = createBuiltInBrowserWindowService({
        getLogger: args.getLogger,
        onEvent: (payload) => forwardEvent(payload, null),
        collection: collectionForProjectRoot(null, "window"),
        restoredState: stateStore?.restore("window") ?? null,
        onStateChange: (state) => stateStore?.record("window", state),
        observationRootPath: personalObservationRootPath,
        permissionController,
        certificateTrust,
        agentAccessController: agentAccessController.forProjectRoot(null),
        getTabLimit: () => browserSettings.get().tabLimit,
        resolveDownloadDirectory: () => browserSettings.get().downloadDir,
        networkRouter,
        isTabIdLive,
        waitForProfileMigration: () => profileMigrationPromise.then(() => undefined),
        onHandoff: args.onHandoff ?? null,
        presenceHolds: presenceRouter,
        createRecordingWindow: args.createRecordingWindow ?? null,
        createTabRecorder: args.createTabRecorder ?? null,
        demoEngine: args.demoEngine ?? null,
        passwords: args.passwords ?? null,
      });
      fallbackServices.set("window", fallbackService);
    }
    return fallbackService;
  };

  const isLiveWindow = (value: unknown): value is BrowserWindow =>
    Boolean(
      value
      && typeof (value as { id?: unknown }).id === "number"
      && typeof (value as { isDestroyed?: unknown }).isDestroyed === "function"
      && !(value as { isDestroyed: () => boolean }).isDestroyed()
    );

  const serviceForProjectRoot = (
    projectRoot: string,
    sourceWindow?: BrowserWindow | null,
    activateSource = true,
  ): WindowBrowserService => {
    const normalized = normalizedProjectRoot(projectRoot);
    if (!normalized) return activeService();
    const host = hostWindowForProjectRoot(normalized, sourceWindow);
    if (!host) {
      throw new Error(`${BUILT_IN_BROWSER_NO_PROJECT_WINDOW_MESSAGE}: ${normalized}`);
    }
    const { win } = host;
    const service = serviceForWindowCollection(win, collectionForProjectRoot(normalized), {
      // The window's own project, or a project no window is bound to that this
      // window's pane is showing: either way it is what is on screen.
      markActive: projectRootsMatch(projectRootForWindow(win), normalized) || (activateSource && host.viaSource),
    });
    service.attachToWindow(win);
    return service;
  };

  const serviceForPersonalCollection = (sourceWindow?: BrowserWindow | null): WindowBrowserService => {
    const activeWindow = activeWindowId == null
      ? null
      : windowClosedListeners.get(activeWindowId)?.win ?? null;
    let win = isLiveWindow(sourceWindow)
      ? sourceWindow
      : isLiveWindow(activeWindow)
        ? activeWindow
        : null;
    if (!win) {
      const fallback = args.getFallbackWindowForPersonalCollection?.() ?? null;
      if (isLiveWindow(fallback)) win = fallback;
    }
    if (!win) {
      let fallbackService = fallbackServices.get("personal") ?? null;
      if (!fallbackService) {
        fallbackService = createBuiltInBrowserWindowService({
          getLogger: args.getLogger,
          onEvent: (payload) => forwardEvent(payload, null),
          collection: collectionForProjectRoot(null, "personal"),
          restoredState: stateStore?.restore("personal") ?? null,
          onStateChange: (state) => stateStore?.record("personal", state),
          observationRootPath: personalObservationRootPath,
          permissionController,
          certificateTrust,
          agentAccessController: agentAccessController.forProjectRoot(null),
          getTabLimit: () => browserSettings.get().tabLimit,
          resolveDownloadDirectory: () => browserSettings.get().downloadDir,
          networkRouter,
          isTabIdLive,
          waitForProfileMigration: () => profileMigrationPromise.then(() => undefined),
          onHandoff: args.onHandoff ?? null,
          presenceHolds: presenceRouter,
          passwords: args.passwords ?? null,
        });
        fallbackServices.set("personal", fallbackService);
      }
      return fallbackService;
    }
    activeWindowId = win.id;
    const service = serviceForWindowCollection(
      win,
      collectionForProjectRoot(null, "personal"),
      // A renderer explicitly opening its personal browser owns the pane. A
      // bridge action with no panel only needs a host for its parked surface;
      // it must not switch the visible window away from the user's current
      // project collection.
      { markActive: isLiveWindow(sourceWindow) },
    );
    service.attachToWindow(win);
    return service;
  };

  const serviceForInput = (
    input?: BuiltInBrowserProjectScopeArgs | null,
    sourceWindow?: BrowserWindow | null,
    options: { activateSource?: boolean } = {},
  ): WindowBrowserService => {
    if (requestsPersonalCollection(input)) return serviceForPersonalCollection(sourceWindow);
    const projectRoot = projectRootFromInput(input);
    if (projectRoot) return serviceForProjectRoot(projectRoot, sourceWindow, options.activateSource);
    if (isLiveWindow(sourceWindow)) return serviceShownInWindow(sourceWindow);
    return activeService();
  };

  /**
   * Project-scoped read that never constructs, never attaches, never marks a
   * window active, and returns `null` instead of throwing when there is nothing
   * to read.
   *
   * This is a plain `windowServices` lookup on purpose. `serviceForProjectRoot`
   * is the write path: it calls `attachToWindow` and can mark the collection
   * active. Even `serviceForWindowCollection` is a *creating* resolver — on a
   * miss it disposes every fallback service and builds a window service, whose
   * factory restores and `loadURL`s every persisted tab in the shared,
   * authenticated browser profile. The runtime daemon's Work-tools mirror polls
   * this on a timer for a phone that may not even be looking, once per project,
   * so materializing a background project's collection here would background-load
   * that project's tabs for a pane nobody opened.
   *
   * A window that is open for the project but has never used the Browser pane
   * therefore reads as `null` too. That is NOT the same state as no window at
   * all, and callers must not render it as one — ask
   * `hasLiveWindowForProjectRoot` to tell the two apart.
   *
   * A blank or null root reads as `null` rather than falling through to
   * `activeService()`: that is the creating, marking write path, and this
   * function's whole contract is that it is not. The frontmost-window fallback
   * for a project-less caller lives at the one call site that wants it
   * (`getStatusForProjectScope`), where it is visible.
   */
  const readOnlyServiceForProjectRoot = (
    projectRoot: string | null,
  ): WindowBrowserService | null => {
    const normalized = normalizedProjectRoot(projectRoot);
    if (!normalized) return null;
    const win = boundWindowForProjectRoot(normalized);
    if (win) {
      const key = serviceKey(win.id, collectionForProjectRoot(normalized));
      const bound = windowServices.get(key)?.service;
      if (bound) return bound;
    }
    // A project no window is bound to may still be hosted by the window that
    // shows its session (see `hostWindowForProjectRoot`).
    return hostingEntryForProjectRoot(normalized)?.service ?? null;
  };

  /**
   * Does a live window on this machine serve `projectRoot` at all — whether or
   * not its Browser pane was ever opened?
   *
   * The distinction the read above cannot make on its own: "the desktop doesn't
   * have this project open" and "it does, you just haven't opened the Browser
   * tool" are opposite instructions, and giving the second user the first
   * sentence tells them to open something already in front of them. Pure: a
   * bound window, or a window already hosting the collection for a project no
   * window is bound to; nothing is constructed.
   */
  const hasLiveWindowForProjectRoot = (projectRoot: string | null): boolean => {
    const normalized = normalizedProjectRoot(projectRoot);
    if (!normalized) return false;
    return boundWindowForProjectRoot(normalized) != null || hostingEntryForProjectRoot(normalized) != null;
  };

  /* ── Dev-server discovery ───────────────────────────────────────────────── */

  const devServers = args.devServers ?? sharedDevServerRegistry;
  /** `${laneId}:${port}` keys already auto-opened during this app session. */
  const autoOpenedDevServers = new Set<string>();

  const allWindowEntries = (): WindowBrowserEntry[] => [...windowServices.values()];

  /** The Messages integration (main always gives one; a test host may not). */
  const messagesIntegration = (): MessagesIntegrationService => {
    if (!args.messages) throw new AdeExpectedError("Messages isn't available on this computer.", "user");
    return args.messages;
  };

  const allWindowServices = (): WindowBrowserService[] => [
    ...[...windowServices.values()].map((entry) => entry.service),
    ...fallbackServices.values(),
  ];

  /** The collection that holds this tab (ids are unique across collections), else the usual pick. */
  const serviceOwningTab = (input: BuiltInBrowserTabArgs, sourceWindow?: BrowserWindow | null): WindowBrowserService =>
    allWindowServices().find((service) => service.listTabIds().includes(input.tabId)) ?? serviceForInput(input, sourceWindow);

  /**
   * Picks the collection a detected dev server belongs to.
   *
   * A lane whose chat already holds a browser tab gets the new tab in the same
   * pane it is already using. Otherwise the only safe target is a Browser tool
   * with nothing open at all: dropping a tab into a pane someone is working in
   * would be exactly the kind of surprise this feature must not cause.
   *
   * That empty pane also has to belong to the detecting terminal's own project.
   * `activeService()` is whichever window is frontmost, which on a two-project
   * machine is routinely not the lane's — and a `localhost` tab that appears in
   * a different project's Browser tool is both a surprise and, since every
   * surface filters on `status.collectionProjectRoot`, invisible where it was
   * wanted. A detection with no project (a project-less terminal) has no such
   * constraint to check.
   */
  const devServerTargetService = (record: DevServerRecord): WindowBrowserService | null => {
    const laneId = record.source.laneId;
    const projectRoot = normalizedProjectRoot(record.source.projectRoot);
    if (laneId) {
      for (const service of allWindowServices()) {
        if (service.getStatus().tabs.some((tab) => tab.ownerLaneId === laneId)) return service;
      }
    }
    // `activeService()` unconditionally, with no "are there any services yet"
    // guard: on a machine that has not opened the pane at all it materializes
    // the window-collection fallback, which is the empty pane a detection is
    // allowed to drop a tab into. The guard used to be load-bearing only by
    // accident — the chip's own `activeService()` call ran first and created
    // that fallback — and this resolver now runs BEFORE the chip, so relying on
    // that ordering would silently stop auto-opening on a cold pane.
    const active = activeService();
    const activeStatus = active.getStatus();
    if (activeStatus.tabs.length > 0) return null;
    if (projectRoot && !projectRootsMatch(activeStatus.collectionProjectRoot, projectRoot)) return null;
    return active;
  };

  /**
   * The collection a detection's chip is stamped with.
   *
   * Every surface filters `dev-server-detected` on
   * `status.collectionProjectRoot` (`browserPanelNormalizers.ts#eventProjectRoot`),
   * so this is what decides which launchpad shows the chip — and stamping it
   * with whatever window is frontmost put one project's `localhost` URL in
   * another project's pane while the lane's own pane dropped it.
   *
   * The auto-open target wins when it is the lane's project, because that is
   * where the tab will land. Otherwise the record's own project decides, read
   * through the non-constructing lookup: a project whose Browser pane was never
   * opened yields `null` and no chip at all. That is the honest outcome — there
   * is no pane to render it, and materializing one here would restore and load
   * a background project's persisted tabs for a chip nobody is looking at.
   */
  const devServerChipService = (
    record: DevServerRecord,
    targetService: WindowBrowserService | null,
  ): WindowBrowserService | null => {
    const projectRoot = normalizedProjectRoot(record.source.projectRoot);
    if (!projectRoot) return targetService ?? activeService();
    if (
      targetService
      && projectRootsMatch(targetService.getStatus().collectionProjectRoot, projectRoot)
    ) {
      return targetService;
    }
    return readOnlyServiceForProjectRoot(projectRoot);
  };

  const handleDevServerDetected = async (record: DevServerRecord): Promise<void> => {
    const laneId = record.source.laneId;
    const key = `${laneId ?? ""}:${record.port}`;
    // Once per (lane, port) per app session: a dev server that restarts twenty
    // times during a watch run must not open twenty tabs.
    if (autoOpenedDevServers.has(key)) return;
    autoOpenedDevServers.add(key);
    // Resolved before the chip is emitted, and unconditionally — even when
    // auto-open is off and nothing will be opened. Every surface filters
    // `dev-server-detected` on `status.collectionProjectRoot`
    // (`browserPanelNormalizers.ts#eventProjectRoot`), so a chip stamped with
    // whatever collection happens to be frontmost is dropped by the lane's own
    // panel and merged into a different project's launchpad. This resolver is
    // synchronous, so it costs nothing to do it here.
    const targetService = devServerTargetService(record);
    const chipService = devServerChipService(record, targetService);
    // Still tell surfaces about it even when nothing opened: the launchpad chips
    // and the corner card want the server either way.
    const emitChipOnly = (): void => {
      // No collection for the detecting project means no pane to render this
      // chip in. Emitting it anyway would stamp it with someone else's
      // collection, which is how a lane's `localhost` URL ended up in another
      // project's launchpad; the record stays in the registry, so the pane
      // lists it the moment it is opened.
      if (!chipService) return;
      args.onEvent?.({
        type: "dev-server-detected",
        server: record,
        tabId: null,
        autoOpened: false,
        status: chipService.getStatus(),
        detectedAt: record.detectedAt,
      }, null);
    };
    // Chip FIRST, unconditionally, before anything that can await at all.
    // The claim below goes through the agent-access gate, which may raise a
    // native prompt and sit on it forever — and `autoOpenedDevServers` has
    // already been marked, so nothing retries. Emitting after the claim meant a
    // detected dev server was invisible in every surface for as long as an
    // unanswered prompt stood. The auto-open predicate is no safer to wait on:
    // it walks every project context awaiting `laneService.getSummary`, a daemon
    // round trip in the runtime-backed build, and a wedged lane service would
    // stall the chip the same way. Consumers already tolerate a second
    // `dev-server-detected` for the same record (the launchpad keys on port),
    // so the enriched `autoOpened` event below is a refinement, not a duplicate.
    emitChipOnly();
    let enabled = true;
    try {
      enabled = (await args.isDevServerAutoOpenEnabled?.(record)) ?? true;
    } catch {
      enabled = true;
    }
    const service = enabled ? targetService : null;
    if (!service) return;
    // The detection is triggered by whatever a terminal *printed*, and an agent
    // controls its own terminal — so an unclaimed auto-open would let a printed
    // ready line navigate the shared, globally-authenticated browser profile
    // with no owner and no origin grant. Every auto-open therefore goes through
    // a lane claim, which is what puts it in front of the agent-access gate;
    // when there is no lane to claim for, or the claim is refused, the person
    // keeps the launchpad chip and clicks it themselves.
    if (!laneId) return;
    let status: BuiltInBrowserStatus;
    try {
      // Background tab, no panel request, no focus steal: the person finds out
      // from the corner card, not by having their pane yanked.
      status = await service.createTab({
        url: record.url,
        activate: false,
        openPanel: false,
        laneId,
      });
    } catch (error) {
      args.getLogger?.().debug("built_in_browser.dev_server_auto_open_denied", {
        port: record.port,
        laneId,
        error: error instanceof Error ? error.message : String(error),
      });
      // Already chipped above — the person can still open it by hand.
      return;
    }
    const openedTabId = status.tabs.at(-1)?.id ?? null;
    args.onEvent?.({
      type: "dev-server-detected",
      server: record,
      tabId: openedTabId,
      autoOpened: true,
      status,
      detectedAt: record.detectedAt,
    }, null);
  };

  const unsubscribeDevServers = devServers.onDetected((record) => {
    void handleDevServerDetected(record).catch((error) => {
      args.getLogger?.().debug("built_in_browser.dev_server_auto_open_failed", {
        port: record.port,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  });

  const flushStorage = async (): Promise<void> => {
    const startedAt = Date.now();
    await profileMigrationPromise;
    // A run that never opened the shared profile has nothing of it to flush;
    // opening it here would only cost the quit a browser context.
    const browserSession = builtInBrowserSessionOpened() ? openBuiltInBrowserSession() : null;
    const results = await Promise.allSettled([
      stateStore?.flush() ?? Promise.resolve(),
      permissionController.flush(),
      ...(browserSession
        ? [
            Promise.resolve().then(() => browserSession.cookies.flushStore()),
            Promise.resolve().then(() => browserSession.flushStorageData()),
          ]
        : []),
    ]);
    const failures = results
      .filter((result): result is PromiseRejectedResult => result.status === "rejected")
      .map((result) => result.reason);
    if (failures.length > 0) {
      throw new AggregateError(failures, `Failed to flush ${BRAND.NAME} browser storage.`);
    }
    lastStorageFlushAt = new Date().toISOString();
    try {
      args.getLogger?.().info("built_in_browser.storage_flushed", {
        partition: BROWSER_PARTITION,
        durationMs: Date.now() - startedAt,
      });
    } catch {
      // Storage is already flushed; logging must not turn a successful flush into a shutdown failure.
    }
  };

  return {
    flushStorage,
    /**
     * Which tab a `WebContents` is, and whose: `personal` is the Browser top
     * tab's collection. Null for anything that is not a live browser tab.
     */
    locateWebContents(wc: WebContents): { tabId: string; collection: "personal" | "window" | "project"; projectRoot: string | null } | null {
      if (!MANAGED_BROWSER_WEB_CONTENTS.has(wc)) return null;
      const candidates: Array<{ service: WindowBrowserService; collection: BrowserCollection }> = [
        ...windowServices.values(),
        ...Array.from(fallbackServices, ([kind, service]) => ({ service, collection: collectionForProjectRoot(null, kind) })),
      ];
      for (const { service, collection } of candidates) {
        const tabId = service.tabIdForWebContents(wc);
        if (!tabId) continue;
        const kind = collection.key === "personal" ? "personal" : collection.projectRoot ? "project" : "window";
        return { tabId, collection: kind, projectRoot: collection.projectRoot };
      }
      return null;
    },
    /** Stops the dev-server subscription; used when a test disposes a service. */
    stopDevServerWatch(): void {
      unsubscribeDevServers();
    },
    getDevServers(input: DevServersArgs = {}): DevServersResult {
      return { servers: devServers.list(input) };
    },
    listPermissions(): BuiltInBrowserPermissionsResult {
      return { permissions: permissionController.list() };
    },
    async clearPermissions(input: BuiltInBrowserClearPermissionsArgs = {}): Promise<BuiltInBrowserClearPermissionsResult> {
      const removed = await permissionController.clear(input);
      return { removed, permissions: permissionController.list() };
    },
    /*
     * Certificate trust is the person's answer, so these three are reached
     * only from the trusted ADE renderer's IPC. They are deliberately absent
     * from `BUILT_IN_BROWSER_DESKTOP_BRIDGE_METHODS`, which is the only way an
     * agent's call (local bridge or a remote runtime) reaches this service.
     */
    trustCertificate(input: BuiltInBrowserTrustCertificateArgs, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserStatus> {
      return serviceForInput(input, sourceWindow).trustCertificate(input);
    },
    listTrustedCertificates(): BuiltInBrowserTrustedCertificatesResult {
      return { certificates: certificateTrust.list() };
    },
    async revokeTrustedCertificates(input: BuiltInBrowserRevokeCertificatesArgs = {}): Promise<BuiltInBrowserTrustedCertificatesResult> {
      const { partitions } = await certificateTrust.revoke(input.id ?? null);
      // Chromium keeps a TLS connection it was told to accept open for reuse;
      // close them so the next request meets the certificate check again.
      // An unopened shared profile holds no connections; do not open it to close none.
      const open = partitions.filter((partition) => partition !== BROWSER_PARTITION || builtInBrowserSessionOpened());
      await Promise.allSettled(open.map((partition) => session.fromPartition(partition).closeAllConnections()));
      return { certificates: certificateTrust.list() };
    },
    async getProfileDiagnostics(): Promise<BuiltInBrowserProfileDiagnostics> {
      await profileMigrationPromise;
      const browserSession = openBuiltInBrowserSession();
      const cookies = await browserSession.cookies.get({});
      let cacheSizeBytes: number | null = null;
      try {
        cacheSizeBytes = await browserSession.getCacheSize();
      } catch (error) {
        args.getLogger?.().debug("built_in_browser.cache_size_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      const cookieDomains = [...new Set(cookies
        .map((cookie) => cookie.domain?.replace(/^\./, "").toLowerCase())
        .filter((domain): domain is string => Boolean(domain)))]
        .sort();
      const persistentCookieCount = cookies.filter((cookie) => cookie.expirationDate != null).length;
      return {
        partition: BROWSER_PARTITION,
        storageProfileKey: "global",
        persistentProfile: true,
        cookieCount: cookies.length,
        persistentCookieCount,
        sessionCookieCount: cookies.length - persistentCookieCount,
        cookieDomains,
        cacheSizeBytes,
        persistedPermissionDecisionCount: permissionController.count(),
        tabRestorationEnabled: Boolean(stateStore),
        lastStorageFlushAt,
      };
    },
    attachToWindow(nextWin: BrowserWindow): void {
      // The first window can close before the launch finishes opening its
      // project; there is nothing left to attach to.
      if (nextWin.isDestroyed?.()) return;
      activeWindowId = nextWin.id;
      serviceForWindow(nextWin).attachToWindow(nextWin);
    },
    /**
     * Who is browsing, scoped to the asking window's projects — and nothing
     * else.
     *
     * The badge's seed. Deliberately NOT `getStatus`: that is a creating
     * resolver (see {@link readOnlyServiceForProjectRoot}), and the badge is
     * mounted by every session card and the chat header, so seeding through it
     * restored and re-loaded every persisted tab for a user who never opened
     * the Browser pane. This constructs nothing, attaches nothing and marks
     * nothing active — it reads the presence tracker through the same
     * `presenceScopeForWindow` union the pushed `agent-presence` event uses, so
     * the seed and the stream cannot disagree.
     */
    getAgentPresence(sourceWindow?: BrowserWindow | null): BuiltInBrowserAgentPresence[] {
      // Asking for presence subscribes the asking window to it. The pushed
      // `agent-presence` event is routed per window, and the routing list is
      // `windowClosedListeners` — which only a window that opened the browser
      // pane was ever put on. A window that seeds here and never activates the
      // Browser tool (offline, browser unavailable, a chat living outside Work)
      // would take this one seed and then never hear another word, leaving the
      // globe frozen at whatever it was when the badge mounted. One
      // `once("closed")` listener; still constructs no service.
      if (isLiveWindow(sourceWindow)) ensureWindowClosedListener(sourceWindow);
      return presenceRouter.presenceForWindow(sourceWindow);
    },
    getStatus(
      inputOrSourceWindow?: BuiltInBrowserTabTargetArgs | BrowserWindow | null,
      sourceWindow?: BrowserWindow | null,
    ): BuiltInBrowserStatus {
      const input = isLiveWindow(inputOrSourceWindow) ? null : inputOrSourceWindow ?? null;
      const win = sourceWindow ?? (isLiveWindow(inputOrSourceWindow) ? inputOrSourceWindow : null);
      const status = serviceForInput(input, win, { activateSource: false }).getStatusForInput(input ?? {});
      // Seed value for a surface that mounted mid-flight; the `agent-presence`
      // event carries every change after this. Scoped to the collection the
      // status describes, so one project's pane cannot report another's agent.
      return {
        ...status,
        agentPresence: presenceRouter.presenceForProjectRoot(status.collectionProjectRoot),
      };
    },
    /**
     * Side-effect-free status for one project's collection, for the desktop
     * bridge's `getStatusForRuntime`.
     *
     * `null` means "there is nothing to read for that project" — either no
     * window on this machine has it open, or one does and its Browser pane was
     * never used. The caller must render that as its own state, not as this
     * machine's browser, because falling back to the frontmost window would
     * show one project's tabs to another project's Work-tools pane; ask
     * {@link hasWindowForProjectScope} which of the two absences it is.
     *
     * A `null`/blank `projectRoot` (a project-less daemon) keeps the
     * frontmost-window behaviour, and is the one path here that can construct:
     * such a caller has no project to be shown the wrong tabs for.
     */
    getStatusForProjectScope(projectRoot: string | null): BuiltInBrowserStatus | null {
      if (!normalizedProjectRoot(projectRoot)) return activeService().getStatusForInput({});
      const scoped = readOnlyServiceForProjectRoot(projectRoot);
      if (!scoped) return null;
      return scoped.getStatusForInput({});
    },
    /**
     * Whether a live window on this machine serves the project, independent of
     * whether its Browser pane was ever opened. Side-effect-free.
     *
     * Pairs with {@link getStatusForProjectScope}: `null` status + `true` here
     * is "the pane was never opened", `null` + `false` is "this project is not
     * open on this Mac". Only the second may say so to a human.
     */
    hasWindowForProjectScope(projectRoot: string | null): boolean {
      return hasLiveWindowForProjectRoot(projectRoot);
    },
    /**
     * Every tab of one collection, as an agent sees it, without building the
     * collection: `null` when this desktop has none open. `ade browser status`
     * asks every machine it can reach, and a machine that never opened the
     * project must not restore and load its saved tabs just to be listed.
     */
    listTabsForAgent(input: BuiltInBrowserTabTargetArgs = {}): BuiltInBrowserStatus | null {
      const { tabId: _tabId, sessionId: _sessionId, ...identity } = input;
      if (requestsPersonalCollection(input)) {
        const personal = allWindowEntries().find((entry) => entry.collection.key === "personal")?.service
          ?? fallbackServices.get("personal")
          ?? null;
        return personal?.getStatusForInput(identity) ?? null;
      }
      const projectRoot = projectRootFromInput(input);
      if (!projectRoot) return null;
      return readOnlyServiceForProjectRoot(projectRoot)?.getStatusForInput(identity) ?? null;
    },
    /**
     * A lane was deleted or archived: free its tabs in every collection, and
     * close none. Reached from the brain's lane service (bridge-served, never an
     * agent command) and from a brain on another machine.
     */
    releaseLaneTabs(input: { laneId?: string | null }): { released: number } {
      const laneId = typeof input.laneId === "string" ? input.laneId.trim() : "";
      if (!laneId) return { released: 0 };
      let released = 0;
      for (const service of allWindowServices()) released += service.releaseLane(laneId);
      return { released };
    },
    /**
     * A chat started a turn, went idle, or ended: its agent tabs in every
     * collection keep running, start their 15-minute countdown, or close.
     * Reached from the brain (bridge-served, never an agent command) and from
     * a brain on another machine.
     */
    chatBrowserLifecycle(input: { chatSessionId?: string | null; state?: string | null }): { tabs: number } {
      const chatSessionId = typeof input.chatSessionId === "string" ? input.chatSessionId.trim() : "";
      const state = input.state === "running" || input.state === "idle" || input.state === "ended" ? input.state : null;
      if (!chatSessionId || !state) return { tabs: 0 };
      let count = 0;
      for (const service of allWindowServices()) count += service.chatBrowserLifecycle(chatSessionId, state);
      return { tabs: count };
    },
    requestOriginAccess(
      input: BuiltInBrowserRequestOriginAccessArgs = {},
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserOriginAccessResult> {
      return serviceForInput(input, sourceWindow).requestOriginAccess(input);
    },
    /*
      "Agents can use the ADE browser": the setting, the saved grants and the
      open prompts. Human-only — these are renderer IPC, never desktop-bridge
      methods, so an agent cannot answer its own prompt or widen the setting.
    */
    getAgentAccess(): BuiltInBrowserAgentAccessSnapshot {
      return agentAccessController.getSnapshot();
    },
    setAgentAccessMode(mode: BuiltInBrowserAgentAccessMode): BuiltInBrowserAgentAccessSnapshot {
      return agentAccessController.setMode(mode);
    },
    setAgentAccessEnabled(enabled: boolean): BuiltInBrowserAgentAccessSnapshot {
      return agentAccessController.setEnabled(enabled);
    },
    getBrowserSettings(): BuiltInBrowserSettings {
      return browserSettings.get();
    },
    updateBrowserSettings(patch: BuiltInBrowserSettingsPatch): Promise<BuiltInBrowserSettings> {
      return browserSettings.update(patch);
    },
    answerAgentAccessPrompt(
      promptId: string,
      answer: BuiltInBrowserAgentAccessAnswer,
    ): BuiltInBrowserAgentAccessSnapshot {
      return agentAccessController.answerPrompt(promptId, answer);
    },
    revokeAgentAccess(input: BuiltInBrowserAgentAccessRevokeArgs): BuiltInBrowserAgentAccessSnapshot {
      return agentAccessController.revoke(input);
    },
    claim(input: BuiltInBrowserClaimArgs = {}, sourceWindow?: BrowserWindow | null): BuiltInBrowserStatus {
      return serviceForInput(input, sourceWindow).claim(input);
    },
    startHandoff(input: BuiltInBrowserStartHandoffArgs, sourceWindow?: BrowserWindow | null): BuiltInBrowserHandoffResult {
      return serviceForInput(input, sourceWindow).startHandoff(input);
    },
    /** Human-only: reachable from the renderer's `Hand back`, never from the agent bridge. */
    endHandoff(input: BuiltInBrowserEndHandoffArgs = {}, sourceWindow?: BrowserWindow | null): BuiltInBrowserHandoffResult {
      return serviceForInput(input, sourceWindow).endHandoff(input);
    },
    waitForHandoff(
      input: BuiltInBrowserWaitForHandoffArgs = {},
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserHandoffWaitResult> {
      return serviceForInput(input, sourceWindow).waitForHandoff(input);
    },
    startSession(input: BuiltInBrowserStartSessionArgs = {}, sourceWindow?: BrowserWindow | null): BuiltInBrowserSessionResult {
      return serviceForInput(input, sourceWindow).startSession(input);
    },
    listSessions(inputOrSourceWindow?: BuiltInBrowserListSessionsArgs | BrowserWindow | null, sourceWindow?: BrowserWindow | null): BuiltInBrowserSessionsResult {
      const input = isLiveWindow(inputOrSourceWindow) ? {} : inputOrSourceWindow ?? {};
      return serviceForInput(input, sourceWindow ?? (isLiveWindow(inputOrSourceWindow) ? inputOrSourceWindow : null)).listSessions(input);
    },
    endSession(input: BuiltInBrowserEndSessionArgs, sourceWindow?: BrowserWindow | null): BuiltInBrowserSessionResult {
      return serviceForInput(input, sourceWindow).endSession(input);
    },
    showPanel(input: BuiltInBrowserOpenPanelArgs = {}, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserStatus> {
      return serviceForInput(input, sourceWindow).showPanel(input);
    },
    setBounds(nextBounds: BuiltInBrowserBoundsArgs, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserStatus> {
      return serviceForInput(nextBounds, sourceWindow).setBounds(nextBounds);
    },
    navigate(input: BuiltInBrowserNavigateArgs, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserStatus> {
      return serviceForInput(input, sourceWindow).navigate(input);
    },
    createTab(input: BuiltInBrowserCreateTabArgs = {}, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserStatus> {
      return serviceForInput(input, sourceWindow).createTab(input);
    },
    switchTab(input: BuiltInBrowserTabArgs, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserStatus> {
      return serviceForInput(input, sourceWindow).switchTab(input);
    },
    /**
     * One tab's newest frame for a viewer on another machine. Bridge-served
     * for the brain's `work_tools.readBrowserTabFrame`, never an agent
     * command; the tab is found in whichever collection holds it.
     */
    captureTabFrameForRuntime(input: { tabId?: string | null; maxWidth?: number | null; viewport?: unknown }): BuiltInBrowserRemoteTabFrame | null {
      const tabId = typeof input.tabId === "string" ? input.tabId.trim() : "";
      if (!tabId) return null;
      const service = allWindowServices().find((entry) => entry.hasLiveTab(tabId));
      return service
        ? service.captureTabFrameForRemote({
          tabId,
          maxWidth: input.maxWidth ?? null,
          viewport: normalizeBuiltInBrowserRemoteViewport(input.viewport),
        })
        : null;
    },
    /** A person on another machine's input into one tab (Take control). Bridge-served. */
    async sendTabInputForRuntime(input: { tabId?: string | null; event?: unknown }): Promise<{ ok: boolean }> {
      const tabId = typeof input.tabId === "string" ? input.tabId.trim() : "";
      const event = normalizeRemoteInputEvent(input.event);
      if (!tabId || !event) return { ok: false };
      const service = allWindowServices().find((entry) => entry.hasLiveTab(tabId));
      return service ? await service.sendRemoteHumanInput({ tabId, event }) : { ok: false };
    },
    keepTab(input: BuiltInBrowserTabArgs, sourceWindow?: BrowserWindow | null): BuiltInBrowserStatus {
      return serviceForInput(input, sourceWindow).keepTab(input);
    },
    handTabToChat(input: BuiltInBrowserTabArgs, sourceWindow?: BrowserWindow | null): BuiltInBrowserStatus {
      return serviceForInput(input, sourceWindow).handTabToChat(input);
    },
    /**
     * Closing a tab ends whatever the agent was doing on it, and the closure is
     * the last moment its id is knowable — a status emitted afterwards simply
     * lacks the tab, and "a tab I do not see" is not the same fact in a process
     * that hosts several collections. So presence is cleared here, from the tab
     * the call is about, resolved before the tab is gone.
     */
    closeTab(input: BuiltInBrowserTabArgs, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserStatus> {
      const closing = serviceForInput(input, sourceWindow).closeTab(input);
      // After the close resolves, not before: a close that throws (unknown tab,
      // a lease it may not take) has ended nothing. A tab id is required by the
      // collection service below, so the input id IS the closed tab.
      return closing.then((status) => {
        const closedTabId = input.tabId?.trim();
        if (closedTabId) presenceRouter.noteTabClosed(closedTabId);
        return status;
      });
    },
    reload(inputOrSourceWindow?: BuiltInBrowserTabTargetArgs | BrowserWindow | null, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserStatus> {
      const input = isLiveWindow(inputOrSourceWindow) ? {} : inputOrSourceWindow ?? {};
      return serviceForInput(input, sourceWindow ?? (isLiveWindow(inputOrSourceWindow) ? inputOrSourceWindow : null)).reload(input);
    },
    goBack(inputOrSourceWindow?: BuiltInBrowserTabTargetArgs | BrowserWindow | null, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserStatus> {
      const input = isLiveWindow(inputOrSourceWindow) ? {} : inputOrSourceWindow ?? {};
      return serviceForInput(input, sourceWindow ?? (isLiveWindow(inputOrSourceWindow) ? inputOrSourceWindow : null)).goBack(input);
    },
    goForward(inputOrSourceWindow?: BuiltInBrowserTabTargetArgs | BrowserWindow | null, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserStatus> {
      const input = isLiveWindow(inputOrSourceWindow) ? {} : inputOrSourceWindow ?? {};
      return serviceForInput(input, sourceWindow ?? (isLiveWindow(inputOrSourceWindow) ? inputOrSourceWindow : null)).goForward(input);
    },
    stop(inputOrSourceWindow?: BuiltInBrowserTabTargetArgs | BrowserWindow | null, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserStatus> {
      const input = isLiveWindow(inputOrSourceWindow) ? {} : inputOrSourceWindow ?? {};
      return serviceForInput(input, sourceWindow ?? (isLiveWindow(inputOrSourceWindow) ? inputOrSourceWindow : null)).stop(input);
    },
    observe(inputOrSourceWindow?: BuiltInBrowserObservationArgs | BrowserWindow | null, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserObservation> {
      const input = isLiveWindow(inputOrSourceWindow) ? {} : inputOrSourceWindow ?? {};
      return serviceForInput(input, sourceWindow ?? (isLiveWindow(inputOrSourceWindow) ? inputOrSourceWindow : null)).observe(input);
    },
    getTrace(inputOrSourceWindow?: BuiltInBrowserTraceArgs | BrowserWindow | null, sourceWindow?: BrowserWindow | null): BuiltInBrowserTraceResult {
      const input = isLiveWindow(inputOrSourceWindow) ? {} : inputOrSourceWindow ?? {};
      return serviceForInput(input, sourceWindow ?? (isLiveWindow(inputOrSourceWindow) ? inputOrSourceWindow : null)).getTrace(input);
    },
    click(input: BuiltInBrowserClickArgs, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserAgentActionResult> {
      return serviceForInput(input, sourceWindow).click(input);
    },
    typeText(input: BuiltInBrowserTypeTextArgs, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserAgentActionResult> {
      return serviceForInput(input, sourceWindow).typeText(input);
    },
    dispatchKey(input: BuiltInBrowserDispatchKeyArgs, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserAgentActionResult> {
      return serviceForInput(input, sourceWindow).dispatchKey(input);
    },
    scroll(input: BuiltInBrowserScrollArgs, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserAgentActionResult> {
      return serviceForInput(input, sourceWindow).scroll(input);
    },
    fill(input: BuiltInBrowserFillArgs, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserAgentActionResult> {
      return serviceForInput(input, sourceWindow).fill(input);
    },
    signin(input: BuiltInBrowserSigninArgs, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserAgentActionResult> {
      return serviceForInput(input, sourceWindow).signin(input);
    },
    signup(input: BuiltInBrowserSigninArgs, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserAgentActionResult> {
      return serviceForInput(input, sourceWindow).signup(input);
    },
    // The Messages integration on this Mac, for the brain's `messages` domain.
    messagesStatus: () => messagesIntegration().status(),
    messagesSetSettings: (next: Record<string, unknown>) => messagesIntegration().setSettings(next),
    messagesRecent: (input: ReadRecentMessagesOptions = {}) => messagesIntegration().recent(input),
    messagesChats: (input: { limit?: number } = {}) => messagesIntegration().chats(input),
    messagesSend: (input: { to: string; text: string }) => messagesIntegration().send(input),
    /** A login form the person sent in a tab (the tab preload's message); the tab's own window handles it. */
    handleLoginSubmission(wc: WebContents, mainFrame: boolean, submission: BuiltInBrowserLoginSubmission): void {
      for (const service of allWindowServices()) {
        if (service.handleLoginSubmission(wc, mainFrame, submission)) return;
      }
    },
    // The key button names only a tab: the collection that owns it answers
    // (the personal Browser's tabs live outside the window's project).
    savedLoginsForTab(input: BuiltInBrowserTabArgs, sourceWindow?: BrowserWindow | null) {
      return serviceOwningTab(input, sourceWindow).savedLoginsForTab(input);
    },
    fillSavedLogin(input: BuiltInBrowserTabArgs & { itemId: string }, sourceWindow?: BrowserWindow | null) {
      return serviceOwningTab(input, sourceWindow).fillSavedLogin(input);
    },
    loginOfferForTab(input: BuiltInBrowserTabArgs, sourceWindow?: BrowserWindow | null) {
      return serviceOwningTab(input, sourceWindow).loginOfferForTab(input.tabId);
    },
    async acceptLoginOffer(input: { offerId: string }): Promise<{ saved: boolean }> {
      for (const service of allWindowServices()) {
        const result = await service.acceptLoginOffer(input.offerId);
        if (result.saved) return result;
      }
      return { saved: false };
    },
    dismissLoginOffer(input: { offerId: string }): void {
      for (const service of allWindowServices()) service.dismissLoginOffer(input.offerId);
    },
    clear(input: BuiltInBrowserClearArgs, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserAgentActionResult> {
      return serviceForInput(input, sourceWindow).clear(input);
    },
    wait(input: BuiltInBrowserWaitArgs, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserAgentActionResult> {
      return serviceForInput(input, sourceWindow).wait(input);
    },
    startInspect(
      inputOrSourceWindow?: BuiltInBrowserTabTargetArgs | BrowserWindow | null,
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserStatus> {
      const input = isLiveWindow(inputOrSourceWindow) ? null : inputOrSourceWindow ?? null;
      const win = sourceWindow ?? (isLiveWindow(inputOrSourceWindow) ? inputOrSourceWindow : null);
      return serviceForInput(input, win).startInspect(input ?? {});
    },
    stopInspect(
      inputOrSourceWindow?: BuiltInBrowserTabTargetArgs | BrowserWindow | null,
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserStatus> {
      const input = isLiveWindow(inputOrSourceWindow) ? null : inputOrSourceWindow ?? null;
      const win = sourceWindow ?? (isLiveWindow(inputOrSourceWindow) ? inputOrSourceWindow : null);
      return serviceForInput(input, win).stopInspect(input ?? {});
    },
    captureScreenshot(inputOrSourceWindow?: BuiltInBrowserTabTargetArgs | BrowserWindow | null, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserScreenshot> {
      const input = isLiveWindow(inputOrSourceWindow) ? {} : inputOrSourceWindow ?? {};
      return serviceForInput(input, sourceWindow ?? (isLiveWindow(inputOrSourceWindow) ? inputOrSourceWindow : null)).captureScreenshot(input);
    },
    selectPoint(input: BuiltInBrowserSelectPointArgs, sourceWindow?: BrowserWindow | null): Promise<BuiltInBrowserSelectResult> {
      return serviceForInput(input, sourceWindow).selectPoint(input);
    },
    selectCurrent(
      inputOrSourceWindow?: BuiltInBrowserTabTargetArgs | BrowserWindow | null,
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserSelectResult> {
      const input = isLiveWindow(inputOrSourceWindow) ? null : inputOrSourceWindow ?? null;
      const win = sourceWindow ?? (isLiveWindow(inputOrSourceWindow) ? inputOrSourceWindow : null);
      return serviceForInput(input, win).selectCurrent(input ?? {});
    },
    clearSelection(
      inputOrSourceWindow?: BuiltInBrowserTabTargetArgs | BrowserWindow | null,
      sourceWindow?: BrowserWindow | null,
    ): Promise<{ ok: true }> {
      const input = isLiveWindow(inputOrSourceWindow) ? null : inputOrSourceWindow ?? null;
      const win = sourceWindow ?? (isLiveWindow(inputOrSourceWindow) ? inputOrSourceWindow : null);
      return serviceForInput(input, win).clearSelection(input ?? {});
    },
    setEmulation(
      input: BuiltInBrowserSetEmulationArgs = {},
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserEmulationResult> {
      return serviceForInput(input, sourceWindow).setEmulation(input);
    },
    setZoom(
      input: BuiltInBrowserSetZoomArgs = {},
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserZoomResult> {
      return serviceForInput(input, sourceWindow).setZoom(input);
    },
    findInPage(
      input: BuiltInBrowserFindInPageArgs,
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserFindInPageResult> {
      return serviceForInput(input, sourceWindow).findInPage(input);
    },
    stopFindInPage(
      input: BuiltInBrowserStopFindInPageArgs = {},
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserStopFindInPageResult> {
      return serviceForInput(input, sourceWindow).stopFindInPage(input);
    },
    readText(
      input: BuiltInBrowserReadTextArgs = {},
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserReadTextResult> {
      return serviceForInput(input, sourceWindow).readText(input);
    },
    /**
     * Give the OS keyboard back to the window's own renderer.
     *
     * A tab's page lives in its own `WebContentsView`, and clicking it moves
     * the OS focus there. The renderer can still move `document.activeElement`
     * into the find field — the DOM lets it — but the keystrokes keep going to
     * the page, which is exactly what "⌘F opens a find bar you cannot type in"
     * looked like. Only the browser process can move focus BETWEEN two
     * WebContents, so opening the bar asks for it here.
     *
     * Deliberately not routed through `serviceForInput`: this is a fact about
     * one window, not about one project's tabs, and the caller's window is the
     * only one that may be given focus. The `isFocused` guard is
     * `returnFocusToHostWindow`'s, for the same reason — `WebContents.focus()`
     * activates the owning window, so a background window would be raised.
     */
    focusHost(sourceWindow?: BrowserWindow | null): { focused: boolean } {
      const win = sourceWindow ?? null;
      if (!win || win.isDestroyed() || !win.isFocused?.()) return { focused: false };
      try {
        win.webContents?.focus?.();
        return { focused: true };
      } catch {
        // A window mid-teardown has nothing to focus.
        return { focused: false };
      }
    },
    readClipboard(
      input: BuiltInBrowserClipboardReadArgs = {},
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserClipboardReadResult> {
      return serviceForInput(input, sourceWindow).readClipboard(input);
    },
    writeClipboard(
      input: BuiltInBrowserClipboardWriteArgs = {},
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserClipboardWriteResult> {
      return serviceForInput(input, sourceWindow).writeClipboard(input);
    },
    setDevTools(
      input: BuiltInBrowserSetDevToolsArgs,
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserDevToolsResult> {
      return serviceForInput(input, sourceWindow).setDevTools(input);
    },
    setNetworkLogging(
      input: BuiltInBrowserSetNetworkLoggingArgs,
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserNetworkLoggingResult> {
      return serviceForInput(input, sourceWindow).setNetworkLogging(input);
    },
    getNetworkLog(
      input: BuiltInBrowserNetworkLogArgs = {},
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserNetworkLogResult> {
      return serviceForInput(input, sourceWindow).getNetworkLog(input);
    },
    listDownloads(
      input: BuiltInBrowserListDownloadsArgs = {},
      sourceWindow?: BrowserWindow | null,
    ): BuiltInBrowserDownloadsResult {
      return serviceForInput(input, sourceWindow).listDownloads(input);
    },
    waitForDownload(
      input: BuiltInBrowserWaitForDownloadArgs = {},
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserWaitForDownloadResult> {
      return serviceForInput(input, sourceWindow).waitForDownload(input);
    },
    exportHar(
      input: BuiltInBrowserExportHarArgs = {},
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserExportHarResult> {
      return serviceForInput(input, sourceWindow).exportHar(input);
    },
    hover(
      input: BuiltInBrowserHoverArgs,
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserAgentActionResult> {
      return serviceForInput(input, sourceWindow).hover(input);
    },
    drag(
      input: BuiltInBrowserDragArgs,
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserAgentActionResult> {
      return serviceForInput(input, sourceWindow).drag(input);
    },
    selectOption(
      input: BuiltInBrowserSelectOptionArgs,
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserAgentActionResult> {
      return serviceForInput(input, sourceWindow).selectOption(input);
    },
    uploadFile(
      input: BuiltInBrowserUploadFileArgs,
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserAgentActionResult> {
      return serviceForInput(input, sourceWindow).uploadFile(input);
    },
    dropFiles(
      input: BuiltInBrowserDropFilesArgs,
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserAgentActionResult> {
      return serviceForInput(input, sourceWindow).dropFiles(input);
    },
    paste(
      input: BuiltInBrowserPasteArgs,
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserAgentActionResult> {
      return serviceForInput(input, sourceWindow).paste(input);
    },
    startRecording(
      input: BuiltInBrowserStartRecordingArgs = {},
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserStartRecordingResult> {
      return serviceForInput(input, sourceWindow).startRecording(input);
    },
    stopRecording(
      input: BuiltInBrowserStopRecordingArgs = {},
      sourceWindow?: BrowserWindow | null,
    ): Promise<BuiltInBrowserStopRecordingResult> {
      return serviceForInput(input, sourceWindow).stopRecording(input);
    },
    /**
     * A step caption (`ade proof step`) for the browser recordings in scope:
     * the lane's, else the chat's. Browser recordings live in this process's
     * demo track registry, so the brain forwards its steps here.
     */
    noteDemoStep(input: { laneId?: string | null; chatSessionId?: string | null; text?: string | null; focus?: unknown } = {}): { noted: number } {
      const text = typeof input.text === "string" ? input.text : "";
      const parsedFocus = input.focus == null ? null : parseDemoStepFocus(input.focus);
      const focus = parsedFocus && "rect" in parsedFocus ? parsedFocus.rect : null;
      const laneId = typeof input.laneId === "string" && input.laneId.trim() ? input.laneId.trim() : null;
      const chatSessionId = typeof input.chatSessionId === "string" && input.chatSessionId.trim() ? input.chatSessionId.trim() : null;
      if (!laneId && !chatSessionId) return { noted: 0 };
      return { noted: demoTrackRegistry.noteStep({ laneId, chatSessionId }, text, undefined, focus) };
    },
    /**
     * `owner` identifies the renderer holding the subscription (its
     * `webContents` id), so a crash releases its subscriptions and nobody
     * else's. Derived in main at the IPC boundary — never taken from `input`,
     * which a renderer controls.
     */
    startPreviewStream(
      input: BuiltInBrowserStartPreviewStreamArgs = {},
      sourceWindow?: BrowserWindow | null,
      owner?: string | null,
    ): BuiltInBrowserPreviewStreamResult {
      return serviceForInput(input, sourceWindow).startPreviewStream(input, owner);
    },
    stopPreviewStream(
      input: BuiltInBrowserStopPreviewStreamArgs = {},
      sourceWindow?: BrowserWindow | null,
      owner?: string | null,
    ): BuiltInBrowserPreviewStreamResult {
      return serviceForInput(input, sourceWindow).stopPreviewStream(input, owner);
    },
    dispose(): void {
      // Only this service's subscription. The presence registry itself is
      // process-wide and outlives any one service instance (tests build several).
      presenceRouter.dispose();
      for (const { win, listener } of windowClosedListeners.values()) {
        if (!win.isDestroyed()) {
          try {
            win.removeListener("closed", listener);
          } catch {
            // ignore stale window links
          }
        }
      }
      windowClosedListeners.clear();
      for (const entry of windowServices.values()) {
        entry.service.dispose();
      }
      windowServices.clear();
      activeServiceKeyByWindow.clear();
      for (const fallback of fallbackServices.values()) fallback.dispose();
      fallbackServices.clear();
      activeWindowId = null;
    },
  };
}

/**
 * `BrowserWindow` and `screen` overload `on`/`removeListener` per event name,
 * so a loop over a union of names cannot pick an overload. Registration is
 * uniform — one nullary handler for every event — so the emitter is addressed
 * through its plain EventEmitter shape.
 */
type GeometryEmitter = {
  on?: (event: string, listener: () => void) => unknown;
  removeListener?: (event: string, listener: () => void) => unknown;
};

const asGeometryEmitter = (value: unknown): GeometryEmitter => value as GeometryEmitter;

/** How long a tab that left the screen stays parked (surface kept) before it is detached. */
const RECENTLY_ATTENDED_GRACE_MS = 60_000;

/**
 * Screen events that can invalidate a parked view's position without the window
 * moving at all (a display resolution change, a monitor plugged in or pulled).
 */
const SCREEN_GEOMETRY_EVENTS = [
  "display-metrics-changed",
  "display-added",
  "display-removed",
] as const;

/**
 * One `screen` subscription for the whole process, fanned out to the live
 * window services.
 *
 * `screen` is a process singleton but browser services are keyed per
 * `(window, project collection)`, so registering three listeners per service
 * put a session with a handful of project collections over Node's default
 * `MaxListenersExceededWarning` threshold at eleven live services — 33
 * listeners for what is one question ("did the displays change?") asked of one
 * emitter. Ref-counted: the subscription exists only while somebody is
 * watching, and the last watcher out takes it down.
 */
const screenGeometryWatchers = new Set<() => void>();

const fanOutScreenGeometry = (): void => {
  // Copied, because a watcher is free to release itself from inside its own
  // recheck (a service disposing on a display change).
  for (const watcher of [...screenGeometryWatchers]) {
    try {
      watcher();
    } catch {
      // One window's recheck failing must not cost the others theirs.
    }
  }
};

function addScreenGeometryWatcher(watcher: () => void): () => void {
  screenGeometryWatchers.add(watcher);
  const emitter = asGeometryEmitter(screen);
  for (const event of SCREEN_GEOMETRY_EVENTS) {
    try {
      // Remove-then-add: idempotent, so the process holds exactly one listener
      // per event however many services are live, and re-arms if the emitter
      // was cleared out from under us.
      emitter.removeListener?.(event, fanOutScreenGeometry);
      emitter.on?.(event, fanOutScreenGeometry);
    } catch {
      // `screen` is unavailable before `app.ready`; the caller falls back to
      // window-bounds anchoring, which is the pre-change behaviour.
    }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    screenGeometryWatchers.delete(watcher);
    if (screenGeometryWatchers.size > 0) return;
    for (const event of SCREEN_GEOMETRY_EVENTS) {
      try {
        asGeometryEmitter(screen).removeListener?.(event, fanOutScreenGeometry);
      } catch {
        // ignore teardown races
      }
    }
  };
}

function createBuiltInBrowserWindowService(args: {
  getLogger?: () => Logger;
  onEvent?: ((payload: BuiltInBrowserEventPayload) => void) | null;
  collection: BrowserCollection;
  restoredState?: BuiltInBrowserRestoredCollection | null;
  onStateChange?: ((state: BuiltInBrowserRestoredCollection) => void) | null;
  observationRootPath: string | null;
  /** What observation paths are relative to; the project root when unset. */
  observationRelativeBasePath?: string | null;
  permissionController: ReturnType<typeof createBuiltInBrowserPermissionController>;
  /** Shared by every window: an approval holds wherever the profile is open. */
  certificateTrust?: BuiltInBrowserCertificateTrust | null;
  agentAccessController: BuiltInBrowserAgentAccessGate;
  /** The machine-wide tab limit, read live so a settings change applies at once. */
  getTabLimit?: (() => number) | null;
  /** The configured download folder, or null for the OS Downloads folder. */
  resolveDownloadDirectory?: (() => string | null) | null;
  networkRouter: ReturnType<typeof createBrowserNetworkRouter>;
  /** A saved id already used by a tab in another collection or window is not restored as is. */
  isTabIdLive?: ((tabId: string) => boolean) | null;
  waitForProfileMigration: () => Promise<void>;
  onHandoff?: BuiltInBrowserHandoffListener | null;
  /**
   * Where preview/observe holds are written.
   *
   * The coordinator's presence router, so the one tracker a test injects sees
   * the holds as well as the clears and the events. Defaults to the
   * process-wide tracker for the fallback services the coordinator builds
   * before it has a window.
   */
  presenceHolds?: Pick<BuiltInBrowserAgentPresenceTracker, "holdForTab" | "releaseHoldForTab">;
  /** Test seam for the hidden recording renderer. */
  createRecordingWindow?: (() => CaptureWindowLike) | null;
  /** Test seam that replaces the whole recorder (skips Electron entirely). */
  createTabRecorder?: BuiltInBrowserRecorderFactory | null;
  /** Makes a recording's demo video. */
  demoEngine?: DemoEngine | null;
  /**
   * Passwords on this computer (its local brain's `passwords` actions). The
   * values only ever come back here, to fill the page in front of the person;
   * null when Passwords is not available on this computer.
   */
  passwords?: BuiltInBrowserPasswordsAccess | null;
}) {
  const presenceHolds = args.presenceHolds ?? builtInBrowserAgentPresence;
  let win: BrowserWindow | null = null;
  let winClosedListener: (() => void) | null = null;
  /**
   * Geometry watchers, live only while a window is attached.
   *
   * A parked preview view is positioned once, in window-relative coordinates.
   * Every one of these events can change what "outside the window" means —
   * a resize or a maximise grows the content rect, a move or a display change
   * moves it relative to the screens — so the park point is recomputed after
   * each of them. Debounced, because `resize` fires per frame during a drag.
   */
  let winGeometryListener: (() => void) | null = null;
  /** This service's share of the process-wide `screen` subscription. */
  let releaseScreenGeometryWatcher: (() => void) | null = null;
  let geometryDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * The host renderer going away, so preview subscriptions it owned can be
   * released. Nothing else releases them: the preload's `pagehide` hook covers
   * reloads and navigations but not a crash, and a leaked subscriber now keeps
   * a tab attached, visible and composited at full size forever.
   */
  let hostWebContents: WebContents | null = null;
  /**
   * The host renderer's `webContents` id, snapshotted at registration.
   *
   * Reading `.id` off a destroyed `webContents` is not safe, and the crash path
   * is exactly when it is needed — it is the owner key the preview streams were
   * subscribed under.
   */
  let hostWebContentsId: number | null = null;
  let hostRendererGoneListener: (() => void) | null = null;

  /**
   * Tabs currently sitting off-screen for a preview watcher.
   *
   * Only used to spot the attended → parked EDGE: the view keeps keyboard focus
   * when it stops being the attended one (nothing detaches it any more), so the
   * host window has to be handed the keyboard back exactly once. Doing it on
   * every idempotent re-attach pass would steal focus from whatever the user
   * moved to afterwards.
   */
  const parkedTabIds = new Set<string>();
  /**
   * "Is anybody previewing this tab?", answered by the capability module.
   *
   * A holder rather than a direct call because `tabCapabilities` is built at the
   * bottom of this factory, long after `attachViewsToCurrentWindow` is defined;
   * until it exists the answer is simply "no", which is the pre-preview
   * behaviour.
   */
  let hasPreviewWatchers: (tabId: string) => boolean = () => false;
  /**
   * Scoped "capture holds": agent paths that need pixels from a tab nobody is
   * looking at (observe, screenshot, proof, recording). Refcounted per tab, and
   * read by `attachViewsToCurrentWindow` exactly like a preview watcher, so a
   * held tab is parked with the same mechanism the corner card uses and goes
   * back to detached only when the last holder AND the last watcher are gone —
   * and never while it is the tab the visible pane is showing.
   */
  const captureHoldCounts = new Map<string, number>();
  const needsParkedSurface = (tabId: string): boolean =>
    hasPreviewWatchers(tabId) || (captureHoldCounts.get(tabId) ?? 0) > 0;
  /**
   * Tabs that just left the screen (the person switched route or tab), held
   * parked rather than detached until the time here. A detached view loses its
   * compositor surface, and Chromium takes the better part of a second to
   * draw a re-added one, so coming straight back showed a black page. Parked,
   * coming back is a move.
   */
  const recentlyAttendedUntil = new Map<string, number>();
  let recentlyAttendedTimer: ReturnType<typeof setTimeout> | null = null;
  const inRecentlyAttendedGrace = (tabId: string): boolean =>
    (recentlyAttendedUntil.get(tabId) ?? 0) > Date.now();
  const scheduleRecentlyAttendedExpiry = (): void => {
    if (recentlyAttendedTimer) clearTimeout(recentlyAttendedTimer);
    recentlyAttendedTimer = null;
    const now = Date.now();
    for (const [tabId, until] of recentlyAttendedUntil) {
      if (until <= now) recentlyAttendedUntil.delete(tabId);
    }
    if (recentlyAttendedUntil.size === 0) return;
    const next = Math.min(...recentlyAttendedUntil.values());
    recentlyAttendedTimer = setTimeout(() => {
      recentlyAttendedTimer = null;
      attachViewsToCurrentWindow();
      scheduleRecentlyAttendedExpiry();
    }, Math.max(0, next - now) + 50);
    recentlyAttendedTimer.unref?.();
  };
  let tabs: BrowserTabState[] = [];
  /**
   * The live tab limit, read per check so a Settings change applies to the next
   * `open`. The settings controller clamps and normalizes; this is only the
   * unset fallback.
   */
  const tabLimit = (): number => args.getTabLimit?.() ?? BUILT_IN_BROWSER_TAB_LIMIT_DEFAULT;
  let browserSessions: BrowserSessionState[] = [];
  let activeTabId: string | null = null;
  let bounds: BuiltInBrowserFrame = { x: 0, y: 0, width: 0, height: 0 };
  let visible = false;
  /**
   * How much the pane shrank the emulated device to fit (1 = no shrink).
   *
   * Owned by the renderer's letterbox math and delivered with bounds, because
   * it changes on every pane resize. It only matters while a device preset is
   * active; with no emulation Chromium is already laying out at the native
   * view's own size.
   */
  let emulationViewScale = 1;
  let inspecting = false;
  let debuggerAttachedForInspect = false;
  let debuggerMessageListener: DebuggerMessageListener | null = null;
  let debuggerDetachListener: DebuggerDetachListener | null = null;
  let inspectListenerWebContents: WebContents | null = null;
  let browserDownloadListener: BrowserDownloadListener | null = null;
  const downloads = createDownloadTracker({ maxTracked: MAX_TRACKED_DOWNLOADS });
  /** A receipt a `downloads wait` already returned, so a second wait does not repeat it. */
  const deliveredDownloadIds = new Set<string>();
  let unsubscribeNetworkObserver: (() => void) | null = null;
  let lastSelectedItem: BuiltInBrowserContextItem | null = null;
  let lastSelectedTabId: string | null = null;
  let handlingInspectNode = false;
  /** Bumped by every inspect start and stop, so late async work from an earlier run is dropped. */
  let inspectGeneration = 0;
  let inspectTransition: Promise<unknown> = Promise.resolve();
  let browserSessionConfigured = false;
  let lastEmittedStatusKey: string | null = null;
  let restoringTabs = false;
  let disposed = false;
  const configuredWebContents = new WeakSet<WebContents>();
  const renderProcessRecoveryTabs = new Set<string>();
  let configuredBrowserSession: ReturnType<typeof browserSessionForProfile> | null = null;

  const logger = (): Logger | null => {
    try {
      return args.getLogger?.() ?? null;
    } catch {
      return null;
    }
  };

  const observationRootPath = normalizedProjectRoot(args.observationRootPath);
  const observationRelativeBasePath = args.observationRelativeBasePath ?? args.collection.projectRoot ?? observationRootPath;
  const observationDirectory = (tab: BrowserTabState): string => {
    if (!observationRootPath) {
      throw new Error("Browser observations are unavailable because no scratch root is configured.");
    }
    return path.join(
      observationRootPath,
      sanitizeObservationPathSegment(args.collection.key),
      sanitizeObservationPathSegment(tab.id),
    );
  };

  const emit = (payload: BuiltInBrowserEventPayload): void => {
    try {
      args.onEvent?.(payload);
    } catch (error) {
      logger()?.warn("built_in_browser.event_emit_failed", {
        err: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const emitStatus = (): void => {
    // Before the status is built: a claim, release or recording edge that got
    // us here may have to pin or free the tab's layout, and re-park it.
    reconcileRecordingViewports();
    promptHttpAuthOnScreen();
    const status = getStatus();
    if (!restoringTabs && args.onStateChange) {
      // An isolated tab's sign-in lives only in memory, so restoring its URL
      // after a restart would reopen it in the user's own profile.
      const liveTabs = tabs.filter((tab) => !tab.webContents.isDestroyed() && !tab.isolation);
      const activeIndex = Math.max(0, liveTabs.findIndex((tab) => tab.id === activeTabId));
      args.onStateChange({
        tabs: liveTabs.map((tab) => ({
          url: tab.sleeping?.url ?? (emptyToNull(tab.webContents.getURL()) ?? tab.pendingRestoreUrl ?? ""),
          id: tab.id,
          openedBy: tab.openedBy,
          openedByChatSessionId: tab.openedByChatSessionId,
          openedByLaneId: tab.openedByLaneId,
          groupLaneId: tab.groupLaneId,
          keptByPerson: tab.keptByPerson,
        })),
        activeIndex,
      });
    }
    let key: string | null = null;
    try {
      key = JSON.stringify(status);
    } catch {
      key = null;
    }
    if (key !== null && key === lastEmittedStatusKey) return;
    lastEmittedStatusKey = key;
    emit({ type: "status", status });
  };

  const emitError = (error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error);
    logger()?.warn("built_in_browser.error", { err: message });
    emit({ type: "error", message, occurredAt: new Date().toISOString() });
  };

  const urlLoader = createUrlLoader({ logger, onLoadSettled: () => emitStatus() });
  const loadUrlSafely = urlLoader.load;

  const currentCursorPointInView = (): BrowserInspectPoint | null => {
    if (!win || win.isDestroyed() || !visible || bounds.width <= 0 || bounds.height <= 0) return null;
    try {
      const cursor = screen.getCursorScreenPoint();
      const contentBounds = win.getContentBounds();
      const x = cursor.x - contentBounds.x - bounds.x;
      const y = cursor.y - contentBounds.y - bounds.y;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      if (x < 0 || y < 0 || x > bounds.width || y > bounds.height) return null;
      return { x: Math.round(x), y: Math.round(y) };
    } catch {
      return null;
    }
  };

  const stopInspectQuietly = async (logKey: string): Promise<void> => {
    try {
      await stopInspect();
    } catch (error) {
      logger()?.debug(logKey, {
        err: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const removeTabViewFromWindow = (tab: BrowserTabState): void => {
    parkedTabIds.delete(tab.id);
    // A view outside the window keeps no surface worth trusting; the next park
    // re-warms rather than capturing empty frames into a card nobody can read.
    surfacedTabIds.delete(tab.id);
    clearWarmingTimer(tab.id);
    if (!win || win.isDestroyed()) return;
    if (!tab.view) return;
    try {
      win.contentView.removeChildView(tab.view);
    } catch {
      // ignore stale view/window links
    }
  };

  const removeTabViewsFromWindow = (): void => {
    for (const tab of tabs) {
      removeTabViewFromWindow(tab);
    }
  };

  const sessionSnapshot = (entry: BrowserSessionState): BuiltInBrowserSession => ({
    id: entry.id,
    tabId: entry.tabId,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    endedAt: entry.endedAt,
    ownerLaneId: entry.ownerLaneId,
    ownerChatSessionId: entry.ownerChatSessionId,
    lastObservationId: entry.lastObservationId,
    lastTraceEntryId: entry.lastTraceEntryId,
  });

  const activeSessionById = (sessionId: string | null | undefined): BrowserSessionState | null => {
    const normalized = stringOrNull(sessionId);
    if (!normalized) return null;
    return browserSessions.find((entry) => entry.id === normalized && !entry.endedAt) ?? null;
  };

  const sessionFromInput = (input: BuiltInBrowserTabTargetArgs = {}): BrowserSessionState | null => {
    const sessionId = stringOrNull(input.sessionId);
    if (!sessionId) return null;
    const entry = activeSessionById(sessionId);
    if (!entry) {
      const ended = browserSessions.find((sessionEntry) => sessionEntry.id === sessionId) ?? null;
      if (ended?.endedAt) throw new AdeExpectedError(`Browser session ended: ${sessionId}`, "user");
      throw new AdeExpectedError(`Browser session not found: ${sessionId}`, "user");
    }
    return entry;
  };

  const touchSession = (
    entry: BrowserSessionState | null,
    patch: Partial<Pick<BrowserSessionState, "lastObservationId" | "lastTraceEntryId">> = {},
  ): void => {
    if (!entry || entry.endedAt) return;
    entry.updatedAt = new Date().toISOString();
    if (patch.lastObservationId !== undefined) entry.lastObservationId = patch.lastObservationId;
    if (patch.lastTraceEntryId !== undefined) entry.lastTraceEntryId = patch.lastTraceEntryId;
  };

  const endSessionsForMissingTabs = (liveTabIds: Set<string>, endedAt = new Date().toISOString()): void => {
    for (const entry of browserSessions) {
      if (!entry.endedAt && !liveTabIds.has(entry.tabId)) {
        entry.endedAt = endedAt;
        entry.updatedAt = endedAt;
      }
    }
  };

  const endSessionsForTab = (tabId: string, endedAt = new Date().toISOString()): void => {
    for (const entry of browserSessions) {
      if (!entry.endedAt && entry.tabId === tabId) {
        entry.endedAt = endedAt;
        entry.updatedAt = endedAt;
      }
    }
  };

  const pruneBrowserSessions = (): void => {
    if (browserSessions.length <= MAX_BROWSER_SESSIONS) return;
    const active = browserSessions.filter((entry) => !entry.endedAt);
    const ended = browserSessions
      .filter((entry) => entry.endedAt)
      .sort((left, right) => left.updatedAt.localeCompare(right.updatedAt));
    const remainingEndedCount = Math.max(0, MAX_BROWSER_SESSIONS - active.length);
    browserSessions = [...active, ...ended.slice(-remainingEndedCount)];
  };

  const pruneDestroyedTabs = (): void => {
    const nextTabs = tabs.filter((tab) => !tab.webContents.isDestroyed());
    if (nextTabs.length !== tabs.length) {
      for (const tab of tabs) {
        if (nextTabs.includes(tab)) continue;
        parkedTabIds.delete(tab.id);
        teardownTabCapabilities(tab);
      }
      tabs = nextTabs;
      releaseUnusedIsolatedSessions();
    }
    endSessionsForMissingTabs(new Set(tabs.map((tab) => tab.id)));
    pruneBrowserSessions();
    if (lastSelectedTabId && !tabs.some((tab) => tab.id === lastSelectedTabId)) {
      clearSelectionInternal();
    }
    if (activeTabId && !tabs.some((tab) => tab.id === activeTabId)) {
      activeTabId = tabs[0]?.id ?? null;
    }
  };

  const activeTab = (): BrowserTabState | null => {
    pruneDestroyedTabs();
    const tab = tabs.find((entry) => entry.id === activeTabId) ?? tabs[0] ?? null;
    if (!tab || tab.webContents.isDestroyed()) return null;
    return tab;
  };

  const currentWebContents = (): WebContents | null => activeTab()?.webContents ?? null;

  const tabById = (tabId: string | null | undefined): BrowserTabState | null => {
    const normalized = stringOrNull(tabId);
    if (!normalized) return null;
    pruneDestroyedTabs();
    const tab = tabs.find((entry) => entry.id === normalized) ?? null;
    if (!tab || tab.webContents.isDestroyed()) return null;
    return tab;
  };

  const targetTabFromInput = (
    input: BuiltInBrowserTabTargetArgs = {},
    emptyMessage: string,
  ): BrowserTabState => {
    const sessionEntry = sessionFromInput(input);
    const tabId = stringOrNull(input.tabId);
    if (sessionEntry) {
      if (tabId && tabId !== sessionEntry.tabId) {
        throw new Error(`Browser session ${sessionEntry.id} belongs to tab ${sessionEntry.tabId}, not ${tabId}.`);
      }
      const tab = tabById(sessionEntry.tabId);
      if (!tab) {
        endSessionsForTab(sessionEntry.tabId);
        throw new AdeExpectedError(`Browser session ${sessionEntry.id} tab is no longer available.`, "user");
      }
      return tab;
    }
    if (tabId) {
      const tab = tabById(tabId);
      if (!tab) throw new BuiltInBrowserNoTabError("Browser tab not found", tabId);
      return tab;
    }
    const ownedTab = reusableOwnedTabForInput(input);
    if (ownedTab) return ownedTab;
    // An agent with no tab of its own names one. Falling back to the tab in
    // front put its clicks and reads in whatever page that was (the user's
    // mail, a form with unsaved work, another agent's idle tab) and claimed it.
    if (stringOrNull(input.chatSessionId) || stringOrNull(input.laneId)) {
      throw new BuiltInBrowserNoTabError(
        `This chat has no browser tab here. Open your own with \`${BRAND.CLI} browser open <url>\`, or name a tab with --tab <id> (\`${BRAND.CLI} browser status\` lists them; ask the user before using one of theirs)`,
      );
    }
    const tab = activeTab();
    if (!tab) throw new BuiltInBrowserNoTabError(emptyMessage);
    return tab;
  };

  const tabForWebContents = (wc: WebContents): BrowserTabState | null => {
    pruneDestroyedTabs();
    return tabs.find((entry) => entry.webContents.id === wc.id) ?? null;
  };

  /** The pane shows this tab in a window the person can see (focused or not). */
  function tabShownLocally(tabId: string): boolean {
    return Boolean(
      tabId === activeTabId
      && visible
      && win
      && !win.isDestroyed()
      && win.isVisible()
      && !win.isMinimized(),
    );
  }

  /** The person switched to a tab whose page waits on an HTTP sign-in: open the sign-in window now. */
  function promptHttpAuthOnScreen(): void {
    if (!activeTabId || !tabShownLocally(activeTabId)) return;
    const tab = tabs.find((entry) => entry.id === activeTabId);
    if (!tab || tab.webContents.isDestroyed()) return;
    httpAuthControllerFor(tab.webContents)?.promptLocally();
  }

  /**
   * Favicon URL -> inlined `data:` URL, for the life of this service.
   *
   * Favicons repeat relentlessly — every github.com tab, every reload, every
   * restored session asks for the same square — so without this the pane would
   * refetch the same 3 KB on every navigation. Insertion-ordered with a hard
   * cap, so the oldest icon is evicted rather than letting a long session grow
   * a map of every site it ever touched.
   */
  const faviconDataUrls = new Map<string, string>();

  const cachedFaviconDataUrl = (sourceUrl: string): string | null => {
    const hit = faviconDataUrls.get(sourceUrl);
    if (hit === undefined) return null;
    // Re-insert so the icons a session actually uses survive eviction.
    faviconDataUrls.delete(sourceUrl);
    faviconDataUrls.set(sourceUrl, hit);
    return hit;
  };

  const rememberFaviconDataUrl = (sourceUrl: string, dataUrl: string): void => {
    faviconDataUrls.delete(sourceUrl);
    faviconDataUrls.set(sourceUrl, dataUrl);
    while (faviconDataUrls.size > FAVICON_CACHE_MAX_ENTRIES) {
      const oldest = faviconDataUrls.keys().next();
      if (oldest.done) break;
      faviconDataUrls.delete(oldest.value);
    }
  };

  /**
   * Replaces a tab's http(s) favicon with the same icon inlined as data.
   *
   * The raw URL is already published by the time this runs, so a failure here
   * changes nothing: the renderer keeps the URL and draws it wherever its CSP
   * allows. On success the field is swapped in place — same field, so nothing
   * downstream of `faviconUrl` needs to know this happened.
   */
  const inlineTabFavicon = async (tab: BrowserTabState, sourceUrl: string): Promise<void> => {
    const cached = cachedFaviconDataUrl(sourceUrl);
    const dataUrl = cached ?? await fetchFaviconDataUrl(tab.webContents, sourceUrl);
    if (!dataUrl) return;
    if (!cached) rememberFaviconDataUrl(sourceUrl, dataUrl);
    // The tab may have navigated, closed, or picked up a newer icon while the
    // fetch was in flight, and only the icon we were handed owns the field.
    if (!tabs.includes(tab)) return;
    if (tab.faviconSourceUrl !== sourceUrl || tab.faviconUrl !== sourceUrl) return;
    tab.faviconUrl = dataUrl;
    emitStatus();
  };

  const claimTabOwnerFromInput = (
    tab: BrowserTabState | null,
    input: BuiltInBrowserClaimArgs = {},
  ): boolean => {
    if (!tab || tab.webContents.isDestroyed()) return false;
    // A handed-off tab belongs to the human until they hand it back. Read paths
    // that opportunistically renew a lease (status, session listing) must not
    // quietly re-issue one here, or the pane would flip back to "agent owns
    // this tab" while the human is still typing their password into it.
    if (tab.handoff) return false;
    const laneId = stringOrNull(input.laneId);
    const chatSessionId = stringOrNull(input.chatSessionId);
    if (!laneId && !chatSessionId) return false;
    assertTabLeaseAvailable(tab, input);
    let changed = false;
    let ownerChanged = false;
    if (laneId && laneId !== tab.ownerLaneId) {
      tab.ownerLaneId = laneId;
      changed = true;
      ownerChanged = true;
    }
    if (chatSessionId && chatSessionId !== tab.ownerChatSessionId) {
      tab.ownerChatSessionId = chatSessionId;
      changed = true;
      ownerChanged = true;
    }
    const leaseExpiresAt = new Date(Date.now() + normalizeLeaseTtlMs(input.leaseTtlMs)).toISOString();
    if (tab.ownerLeaseExpiresAt !== leaseExpiresAt) {
      tab.ownerLeaseExpiresAt = leaseExpiresAt;
      changed = true;
    }
    // "Claimed at" is the first touch by this owner, not every renewal, so an
    // agent can tell a 5-second-old tab from a 40-minute-old one. The last
    // touch is its own field.
    const touchedAt = new Date().toISOString();
    if (ownerChanged) tab.ownerClaimedAt = touchedAt;
    tab.ownerLastActiveAt = touchedAt;
    // A chat that drives the browser while "idle" (a subagent, a background
    // task) is working: its countdown starts again from now.
    // A close pass already under way for it stops too.
    if (chatSessionId) bumpChatGeneration(chatSessionId);
    if (chatSessionId && chatIdleTimers.has(chatSessionId)) armChatIdleClose(chatSessionId, CHAT_IDLE_CLOSE_MS);
    /*
     * A new owner is news the moment it happens. Reads and actions claim the
     * tab they touch (`prepareAgentReadTabAsync`, `prepareAgentActionTab`) but
     * emit nothing of their own, so an agent that picked up a tab it did not
     * open — one restored at launch, one a person opened — drove it for minutes
     * while every renderer still saw it unowned. The floating card only shows
     * an unowned tab in a chat whose pane has shown it, so the preview never
     * came up until the owner opened the Browser tool by hand (2026-09-27).
     * Only the owner, not the lease renewal every call makes, and only for a
     * tab already in the list: a tab being created is announced by its creator.
     */
    if (ownerChanged && tabs.includes(tab)) emitStatus();
    return changed;
  };

  /**
   * Record who opened a tab, once, at creation.
   *
   * A call carrying a chat or lane id is agent work (the daemon stamps both);
   * a call with neither is the person. This is separate from the lease: a tab
   * an agent opened and then let go still says who opened it.
   */
  const stampOpenedBy = (
    tab: BrowserTabState,
    input: { laneId?: string | null; chatSessionId?: string | null },
  ): void => {
    const chatSessionId = stringOrNull(input.chatSessionId);
    const laneId = stringOrNull(input.laneId);
    tab.openedBy = chatSessionId || laneId ? "chat" : "human";
    tab.openedByChatSessionId = chatSessionId;
    tab.openedByLaneId = laneId;
  };

  /** A popup is the opener's work, not a new human tab. */
  const copyOpenedBy = (from: BrowserTabState | null, to: BrowserTabState): void => {
    if (!from) return;
    to.openedBy = from.openedBy;
    to.openedByChatSessionId = from.openedByChatSessionId;
    to.openedByLaneId = from.openedByLaneId;
    to.keptByPerson = from.keptByPerson;
  };

  /**
   * Lane group is sticky and is not a lease. A later human navigation clears
   * the owner and must leave the group where it was, so tabs opened in a lane
   * stay outlined with that lane after the agent lets go.
   */
  const assignTabGroupLane = (
    tab: BrowserTabState,
    input: { groupLaneId?: string | null; laneId?: string | null },
  ): void => {
    if (tab.groupLaneId) return;
    const groupLaneId = stringOrNull(input.groupLaneId) ?? stringOrNull(input.laneId);
    if (groupLaneId) tab.groupLaneId = groupLaneId;
  };

  const assertTabLeaseAvailable = (
    tab: BrowserTabState,
    input: Pick<BuiltInBrowserClaimArgs, "laneId" | "chatSessionId" | "force"> = {},
  ): void => {
    if (input.force) return;
    const laneId = stringOrNull(input.laneId);
    const chatSessionId = stringOrNull(input.chatSessionId);
    if (!laneId && !chatSessionId) return;
    if (isLeaseExpired(tab.ownerLeaseExpiresAt)) return;
    const heldMessage = (holder: string): string =>
      `Browser tab ${tab.id} is held by ${holder}, which is using it. Open your own tab instead (\`ade browser open <url> --new-tab\`), or ask the user to hand this one to this chat. It frees itself 10 minutes after that chat stops using it.`;
    if (tab.ownerChatSessionId) {
      const holder = `chat ${tab.ownerChatSessionId}${tab.ownerLaneId ? ` in lane ${tab.ownerLaneId}` : ""}`;
      if (chatSessionId && tab.ownerChatSessionId !== chatSessionId) throw new Error(heldMessage(holder));
      if (!chatSessionId && laneId && tab.ownerLaneId === laneId) throw new Error(heldMessage(holder));
    }
    if (!laneId || !tab.ownerLaneId || tab.ownerLaneId === laneId) return;
    throw new Error(heldMessage(`lane ${tab.ownerLaneId}`));
  };

  const armAgentNavigationGuard = (
    tab: BrowserTabState,
    input: Pick<BuiltInBrowserClaimArgs, "laneId" | "chatSessionId">,
  ): void => {
    const laneId = stringOrNull(input.laneId);
    const chatSessionId = stringOrNull(input.chatSessionId);
    if (!laneId && !chatSessionId) return;
    tab.agentNavigationGuard = {
      laneId,
      chatSessionId,
    };
  };

  const reclaimTabForHumanNavigation = (
    tab: BrowserTabState,
    input: Pick<BuiltInBrowserClaimArgs, "laneId" | "chatSessionId">,
  ): void => {
    if (stringOrNull(input.laneId) || stringOrNull(input.chatSessionId)) return;
    tab.keptByPerson = true;
    tab.autoCloseAtMs = null;
    tab.ownerLaneId = null;
    tab.ownerChatSessionId = null;
    tab.ownerClaimedAt = null;
    tab.ownerLastActiveAt = null;
    tab.ownerLeaseExpiresAt = null;
    tab.agentNavigationGuard = null;
  };

  /**
   * Refuse agent traffic aimed at a handed-off tab.
   *
   * Scoped to callers that identify as an agent: the same service methods back
   * the renderer's own toolbar, and the human must stay free to navigate,
   * reload and close the tab they were just handed.
   */
  const assertHandoffAllowsAgentAction = (
    tab: BrowserTabState,
    input: Pick<BuiltInBrowserClaimArgs, "laneId" | "chatSessionId"> = {},
  ): void => {
    if (!tab.handoff) return;
    if (!stringOrNull(input.laneId) && !stringOrNull(input.chatSessionId)) return;
    throw new BuiltInBrowserHandoffActiveError(tab.id, tab.handoff.reason);
  };

  /** The page a tab is on, a sleeping tab's remembered one included. */
  const tabPageUrl = (tab: BrowserTabState): string => tab.sleeping?.url ?? tab.webContents.getURL();

  /** Load a sleeping tab's page again, with its history. Returns at once. */
  const wakeTab = (tab: BrowserTabState): Promise<void> | null => {
    tab.lastUsedAtMs = Date.now();
    // Every agent action and every attach starts here: the page runs at full speed from now.
    setTabBackgroundThrottling(tab, false);
    const asleep = tab.sleeping;
    if (!asleep || tab.webContents.isDestroyed()) return null;
    tab.sleeping = null;
    const wc = tab.webContents;
    logger()?.info("built_in_browser.tab_woke", { tabId: tab.id });
    const history = (wc as unknown as {
      navigationHistory?: { restore?: (options: { entries: Electron.NavigationEntry[]; index: number }) => Promise<void> };
    }).navigationHistory;
    const restoring = history?.restore && asleep.entries.length > 0 && asleep.index >= 0
      ? history.restore({ entries: asleep.entries, index: asleep.index }).catch(() => loadUrlSafely(wc, asleep.url))
      : loadUrlSafely(wc, asleep.url);
    emitStatus();
    return Promise.resolve(restoring).then(() => undefined, () => undefined);
  };

  /** Wake a sleeping tab and wait (bounded) for its page, before an agent uses it. */
  const wakeTabAndWait = async (tab: BrowserTabState): Promise<void> => {
    const waking = wakeTab(tab);
    if (!waking) return;
    await Promise.race([waking, new Promise<void>((resolve) => setTimeout(resolve, 15_000))]);
  };

  /** Whether anything keeps this tab awake right now (checked again after every await). */
  const tabMustStayAwake = (tab: BrowserTabState): boolean => {
    const wc = tab.webContents;
    if (tab.sleeping || wc.isDestroyed() || tab.isolation) return true;
    if (tab.id === activeTabId || tab.agentActionsInFlight > 0) return true;
    if (Date.now() - tab.lastUsedAtMs < TAB_SLEEP_AFTER_MS) return true;
    if (tab.handoff || tab.recording || tab.emulation || tab.devToolsMode || tab.networkLoggingEnabled) return true;
    if (tabCapabilities.hasPreviewWatchers(tab.id)) return true;
    if (wc.isLoading() || wc.isCurrentlyAudible() || BACKGROUND_AUDIO_WEB_CONTENTS.has(wc)) return true;
    return !/^https?:\/\//i.test(wc.getURL());
  };

  /**
   * Put one background tab to sleep, as Chrome discards a tab it has not shown
   * in a while. Never a tab on screen, playing sound, recording, being signed
   * in on, watched, emulating, or with a text field in use (unsaved typing is
   * the one thing a reload would lose).
   */
  const maybeSleepTab = async (tab: BrowserTabState): Promise<void> => {
    if (tabMustStayAwake(tab)) return;
    const wc = tab.webContents;
    const url = wc.getURL();
    // Anything a reload would lose blocks sleep: a field in use, a field whose
    // value differs from what the page loaded with, and any editor area with
    // text in it (a rich-text draft keeps no "default" to compare against).
    const editing = await wc.executeJavaScript(
      `(() => {
        const a = document.activeElement;
        if (a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) return true;
        for (const f of document.querySelectorAll("textarea, input")) {
          if (/^(button|submit|reset|hidden|image|file)$/i.test(f.type || "")) continue;
          if (f.type === "checkbox" || f.type === "radio") { if (f.checked !== f.defaultChecked) return true; continue; }
          if (f.value !== f.defaultValue) return true;
        }
        for (const e of document.querySelectorAll("[contenteditable]:not([contenteditable=false])")) {
          if ((e.textContent || "").trim()) return true;
        }
        return false;
      })()`,
      true,
    ).catch(() => true);
    // The page check awaited: a watcher, a wake, an agent or a navigation may
    // have arrived meanwhile, so every blocker is read again, and the page
    // must still be the one that was checked.
    if (editing || tabMustStayAwake(tab) || wc.getURL() !== url) return;
    const history = (wc as unknown as {
      navigationHistory?: { getAllEntries?: () => Electron.NavigationEntry[]; getActiveIndex?: () => number };
    }).navigationHistory;
    tab.sleeping = {
      url,
      title: emptyToNull(wc.getTitle()),
      entries: history?.getAllEntries?.() ?? [],
      index: history?.getActiveIndex?.() ?? -1,
    };
    logger()?.info("built_in_browser.tab_slept", { tabId: tab.id });
    await wc.loadURL("about:blank").catch(() => {});
    emitStatus();
  };

  const prepareAgentActionTab = async <T extends BuiltInBrowserAgentActionArgs>(
    tab: BrowserTabState,
    input: T,
  ): Promise<void> => {
    await args.waitForProfileMigration();
    assertHandoffAllowsAgentAction(tab, input);
    assertTabLeaseAvailable(tab, input);
    await args.agentAccessController.requireUrlAccess(
      tabPageUrl(tab),
      input,
      "The agent requested an interactive browser action.",
      { waitBudgetMs: BUILT_IN_BROWSER_APPROVAL_CALL_BUDGET_MS },
    );
    claimTabOwnerFromInput(tab, input);
    armAgentNavigationGuard(tab, input);
    await wakeTabAndWait(tab);
    // A recording tab may still be moving onto the recording viewport, which
    // relays the page out. Locating a target before that lands would aim at
    // the old layout.
    await settleRecordingViewport(tab);
  };

  const prepareAgentReadTab = (
    tab: BrowserTabState,
    input: BuiltInBrowserTabTargetArgs,
  ): void => {
    assertTabLeaseAvailable(tab, input);
    args.agentAccessController.assertUrlAccessSync(tabPageUrl(tab), input);
    claimTabOwnerFromInput(tab, input);
  };

  const prepareAgentReadTabAsync = async (
    tab: BrowserTabState,
    input: BuiltInBrowserTabTargetArgs,
    reason: string,
  ): Promise<void> => {
    await args.waitForProfileMigration();
    assertHandoffAllowsAgentAction(tab, input);
    assertTabLeaseAvailable(tab, input);
    await args.agentAccessController.requireUrlAccess(tabPageUrl(tab), input, reason, {
      waitBudgetMs: BUILT_IN_BROWSER_APPROVAL_CALL_BUDGET_MS,
    });
    claimTabOwnerFromInput(tab, input);
    await wakeTabAndWait(tab);
    await settleRecordingViewport(tab);
  };

  /**
   * Resolve the tab a capability targets AND clear the agent-consent gate, in
   * one call.
   *
   * These two steps were written out separately at every capability, and
   * nothing enforced the pair: a new capability that resolved a tab and forgot
   * `prepareAgentReadTabAsync` compiled, reviewed clean, and silently skipped
   * consent. Binding them means a capability cannot obtain a tab without also
   * asking. Agent *actions* (which drive the page) go through
   * `runTracedAgentAction`/`prepareAgentActionTab` instead — a stricter gate.
   */
  const prepareTabCapability = async (
    input: BuiltInBrowserTabTargetArgs,
    args: { emptyMessage: string; consentReason: string },
  ): Promise<BrowserTabState> => {
    const tab = targetTabFromInput(input, args.emptyMessage);
    await prepareAgentReadTabAsync(tab, input, args.consentReason);
    return tab;
  };

  const copyTabOwner = (from: BrowserTabState | null, to: BrowserTabState): void => {
    if (!from) return;
    to.groupLaneId = from.groupLaneId;
    to.ownerLaneId = from.ownerLaneId;
    to.ownerChatSessionId = from.ownerChatSessionId;
    to.ownerClaimedAt = from.ownerClaimedAt;
    to.ownerLastActiveAt = from.ownerLastActiveAt;
    to.ownerLeaseExpiresAt = from.ownerLeaseExpiresAt;
    to.agentNavigationGuard = from.agentNavigationGuard ? { ...from.agentNavigationGuard } : null;
  };

  const tabMatchesOwnerInput = (
    tab: BrowserTabState,
    input: Pick<BuiltInBrowserClaimArgs, "laneId" | "chatSessionId"> = {},
  ): boolean => {
    const laneId = stringOrNull(input.laneId);
    const chatSessionId = stringOrNull(input.chatSessionId);
    // A handed-off tab is still the agent's tab — just held by a human for the
    // moment — so match on the lease waiting to be restored. Without this the
    // requesting agent could not even see the tab in `browser status` while it
    // waits, and `browser open` would silently start a second tab, stranding
    // the sign-in the person just completed.
    const ownerLaneId = tab.ownerLaneId ?? tab.handoff?.previousOwner.laneId ?? null;
    const ownerChatSessionId = tab.ownerChatSessionId ?? tab.handoff?.previousOwner.chatSessionId ?? null;
    if (chatSessionId) {
      return ownerChatSessionId === chatSessionId && (!laneId || !ownerLaneId || ownerLaneId === laneId);
    }
    if (laneId) return ownerLaneId === laneId && !ownerChatSessionId;
    return false;
  };

  /**
   * What a caller may SEE, which is wider than what it may reuse.
   *
   * A lane-only caller (an agent shell with no chat id) sees every tab its
   * lane's chats hold, so it can tell why the browser is full and which tab is
   * idle. It still cannot drive one under a live foreign lease —
   * `assertTabLeaseAvailable` refuses that — and `reusableOwnedTabForInput`
   * keeps using the narrow predicate so an `open` never adopts another chat's
   * tab by accident.
   */
  const tabVisibleToInput = (
    tab: BrowserTabState,
    input: Pick<BuiltInBrowserClaimArgs, "laneId" | "chatSessionId">,
  ): boolean => {
    if (tabMatchesOwnerInput(tab, input)) return true;
    const laneId = stringOrNull(input.laneId);
    if (stringOrNull(input.chatSessionId) || !laneId) return false;
    const ownerLaneId = tab.ownerLaneId ?? tab.handoff?.previousOwner.laneId ?? null;
    return ownerLaneId === laneId;
  };

  /**
   * Free for the taking: no live lease and no handoff waiting to be handed
   * back. A lapsed lease counts as free — nothing else ever lets go of a tab
   * when its chat finishes, so treating a stale owner as an owner hid every
   * finished chat's tabs from other agents forever. They filled the tab limit
   * and no agent could see them to close them (2026-10-18).
   */
  const isUnownedTab = (tab: BrowserTabState): boolean =>
    !tab.handoff?.previousOwner.laneId
    && !tab.handoff?.previousOwner.chatSessionId
    && ((!tab.ownerLaneId && !tab.ownerChatSessionId) || isLeaseExpired(tab.ownerLeaseExpiresAt));

  /**
   * The tab-limit refusal, naming the tabs this caller should close so an
   * agent can free a slot itself instead of waiting on a person.
   *
   * Only tabs an agent opened that no person kept: the caller's own, and free
   * ones whose chat let go. A tab a person opened (their mail, a page with
   * unsaved work) is never offered, and neither is one another chat holds;
   * the message counts them so the agent knows to ask the user (ledger T4).
   */
  const tabLimitError = (input: Pick<BuiltInBrowserClaimArgs, "laneId" | "chatSessionId"> = {}): Error => {
    const live = tabs.filter((tab) => !tab.webContents.isDestroyed());
    const agentWork = (tab: BrowserTabState): boolean => tab.openedBy === "chat" && !tab.keptByPerson;
    const describe = (tab: BrowserTabState): string => `${tab.id} (${emptyToNull(tab.webContents.getURL()) ?? "blank"})`;
    const own = live.filter((tab) => agentWork(tab) && tabMatchesOwnerInput(tab, input));
    const free = live.filter((tab) => agentWork(tab) && !own.includes(tab) && isUnownedTab(tab));
    const byPerson = live.filter((tab) => !agentWork(tab)).length;
    const heldByOthers = live.length - own.length - free.length - byPerson;
    const parts: string[] = [];
    if (own.length > 0) parts.push(`Your tabs: ${own.map(describe).join(", ")}.`);
    if (free.length > 0) parts.push(`Free tabs an agent opened and no chat holds: ${free.map(describe).join(", ")}.`);
    const others = [
      heldByOthers > 0 ? `${heldByOthers} held by other chats` : null,
      byPerson > 0 ? `${byPerson} opened or kept by the user` : null,
    ].filter(Boolean).join(", ");
    const hint = own.length + free.length > 0
      ? ` Close one with \`ade browser close --tab <id>\`. ${parts.join(" ")}${others ? ` Leave the rest (${others}).` : ""}`
      : ` None is yours or free to close (${others || "every tab is in use"}). Ask the user to close a tab, or to raise "Tabs per project" in Settings › Browser. Closing a tab another chat holds stops that chat's work, so do it only if the user agrees.`;
    return new Error(`${BRAND.NAME} browser is limited to ${tabLimit()} tabs for this project, and all are open.${hint} \`${BRAND.CLI} browser status\` lists every tab with its owner.`);
  };

  const reusableOwnedTabForInput = (
    input: BuiltInBrowserClaimArgs = {},
    accept: (tab: BrowserTabState) => boolean = () => true,
  ): BrowserTabState | null => {
    pruneDestroyedTabs();
    const matches = (entry: BrowserTabState): boolean => tabMatchesOwnerInput(entry, input) && accept(entry);
    // Prefer the tab the user most recently activated for this lane; otherwise
    // fall back to the newest matching tab (reverse creation order) so a lane
    // with multiple owned tabs doesn't keep driving the oldest one.
    const current = activeTab();
    if (current && matches(current)) return current;
    return [...tabs].reverse().find(matches) ?? null;
  };

  const clearSelectionInternal = (): void => {
    const hadSelection = Boolean(lastSelectedItem);
    lastSelectedItem = null;
    lastSelectedTabId = null;
    if (!hadSelection) return;
    emit({ type: "selection-cleared", item: null, clearedAt: new Date().toISOString() });
  };

  const notifyTabActivity = (tab: BrowserTabState | null): void => {
    if (!tab || tab.webContents.isDestroyed() || tab.waiters.size === 0) return;
    const waiters = [...tab.waiters];
    tab.waiters.clear();
    for (const notify of waiters) notify();
  };

  const noteNetworkActivity = (tab: BrowserTabState | null, happenedAtMs = Date.now()): void => {
    if (!tab || tab.webContents.isDestroyed()) return;
    tab.lastNetworkActivityAtMs = happenedAtMs;
    notifyTabActivity(tab);
  };

  const waitForTabActivity = async (tab: BrowserTabState, timeoutMs: number): Promise<void> => {
    if (timeoutMs <= 0 || tab.webContents.isDestroyed()) return;
    await new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const done = (): void => {
        if (timer) clearTimeout(timer);
        tab.waiters.delete(done);
        resolve();
      };
      timer = setTimeout(done, timeoutMs);
      tab.waiters.add(done);
    });
  };

  /**
   * Publishes the tab's error tally.
   *
   * Emitted on change only, and only from the two paths that can move it, so
   * the Work pane's red dot is push-driven: nothing polls `observe` to find out
   * whether a page is broken.
   */
  const publishTabDiagnostics = (tab: BrowserTabState): void => {
    emit({
      type: "diagnostics",
      tabId: tab.id,
      consoleErrorCount: tab.consoleErrorCount,
      failedRequestCount: tab.failedRequestCount,
      updatedAt: new Date().toISOString(),
    });
  };

  /**
   * Coalesced tally publish, matching App Control's identical surface.
   *
   * A page in an error loop (a `console.error` inside a render, a failing
   * retry) produced one IPC event per error, fanned out to every window, to
   * move the same red dot. 250 ms is the debounce the Work-tools state service
   * already uses for this class of signal.
   */
  const DIAGNOSTICS_COALESCE_MS = 250;
  const diagnosticsTimers = new Map<string, ReturnType<typeof setTimeout>>();

  const emitTabDiagnostics = (tab: BrowserTabState): void => {
    if (diagnosticsTimers.has(tab.id)) return;
    const timer = setTimeout(() => {
      diagnosticsTimers.delete(tab.id);
      publishTabDiagnostics(tab);
    }, DIAGNOSTICS_COALESCE_MS);
    timer.unref?.();
    diagnosticsTimers.set(tab.id, timer);
  };

  const cancelPendingTabDiagnostics = (tabId: string): void => {
    const timer = diagnosticsTimers.get(tabId);
    if (!timer) return;
    clearTimeout(timer);
    diagnosticsTimers.delete(tabId);
  };

  /** A navigation is a fresh page, so its predecessor's errors stop counting. */
  const resetTabDiagnosticCounts = (tab: BrowserTabState): void => {
    if (tab.consoleErrorCount === 0 && tab.failedRequestCount === 0) return;
    tab.consoleErrorCount = 0;
    tab.failedRequestCount = 0;
    // A reset is a state transition, not a storm: publish it now, and cancel a
    // coalesced emit so the old tally cannot land after the zero.
    cancelPendingTabDiagnostics(tab.id);
    publishTabDiagnostics(tab);
  };

  const pushConsoleDiagnostic = (
    tab: BrowserTabState,
    diagnostic: BuiltInBrowserDiagnostics["console"][number],
  ): void => {
    tab.consoleDiagnostics = [...tab.consoleDiagnostics, diagnostic].slice(-MAX_BROWSER_CONSOLE_DIAGNOSTICS);
    if (diagnostic.level === "error") {
      tab.consoleErrorCount += 1;
      emitTabDiagnostics(tab);
    }
    notifyTabActivity(tab);
  };

  const pushNetworkDiagnostic = (
    tab: BrowserTabState,
    diagnostic: BuiltInBrowserDiagnostics["network"][number],
  ): void => {
    tab.networkDiagnostics = [...tab.networkDiagnostics, diagnostic].slice(-MAX_BROWSER_NETWORK_DIAGNOSTICS);
    // A transport failure or a 4xx/5xx both read as "this page is broken" to
    // the person glancing at the corner card; a 304 or a 200 does not.
    if (diagnostic.error != null || (diagnostic.statusCode != null && diagnostic.statusCode >= 400)) {
      tab.failedRequestCount += 1;
      emitTabDiagnostics(tab);
    }
    notifyTabActivity(tab);
  };

  const tabForWebContentsId = (webContentsId: unknown): BrowserTabState | null => {
    const id = typeof webContentsId === "number" && Number.isFinite(webContentsId) ? webContentsId : null;
    if (id == null) return null;
    pruneDestroyedTabs();
    return tabs.find((entry) => entry.webContents.id === id) ?? null;
  };

  const snapshotDiagnostics = (tab: BrowserTabState): BuiltInBrowserDiagnostics => ({
    capturedAt: new Date().toISOString(),
    pendingRequestCount: tab.pendingNetworkRequests.size,
    console: tab.consoleDiagnostics.slice(-MAX_BROWSER_CONSOLE_DIAGNOSTICS),
    network: tab.networkDiagnostics.slice(-MAX_BROWSER_NETWORK_DIAGNOSTICS),
    // The full request log is opt-in, so an observation only carries it while
    // `setNetworkLogging` is on for this tab. Keeps the default payload small.
    ...(tab.networkLoggingEnabled
      ? {
          networkLog: {
            enabled: true as const,
            recordedCount: tab.networkLog.size,
            droppedCount: tab.networkLog.droppedCount,
            recent: tab.networkLog.list().slice(-BUILT_IN_BROWSER_OBSERVATION_NETWORK_LOG_LIMIT),
          },
        }
      : {}),
  });

  const trackNetworkRequestStart = (details: Record<string, unknown>): void => {
    const tab = tabForWebContentsId(details.webContentsId);
    if (!tab) return;
    const requestId = requestIdFromWebRequestDetails(details) ?? randomUUID();
    const startedAtMs = Date.now();
    tab.pendingNetworkRequests.set(requestId, {
      id: requestId,
      url: stringOrNull(details.url) ?? "about:blank",
      method: stringOrNull(details.method),
      resourceType: stringOrNull(details.resourceType),
      startedAt: new Date().toISOString(),
      startedAtMs,
    });
    noteNetworkActivity(tab, startedAtMs);
  };

  const trackNetworkRequestEnd = (details: Record<string, unknown>, error: string | null): void => {
    const tab = tabForWebContentsId(details.webContentsId);
    if (!tab) return;
    const requestId = requestIdFromWebRequestDetails(details);
    const pending = requestId ? tab.pendingNetworkRequests.get(requestId) ?? null : null;
    if (requestId) tab.pendingNetworkRequests.delete(requestId);
    const endedAtMs = Date.now();
    const statusCode = optionalFiniteNumber(details.statusCode);
    noteNetworkActivity(tab, endedAtMs);
    if (!error && statusCode != null && statusCode < 400) return;
    pushNetworkDiagnostic(tab, {
      url: stringOrNull(details.url) ?? pending?.url ?? "about:blank",
      method: stringOrNull(details.method) ?? pending?.method ?? null,
      resourceType: stringOrNull(details.resourceType) ?? pending?.resourceType ?? null,
      statusCode,
      error,
      startedAt: pending?.startedAt ?? null,
      endedAt: new Date(endedAtMs).toISOString(),
      durationMs: pending ? Math.max(0, endedAtMs - pending.startedAtMs) : null,
    });
  };

  const beginActionTrace = (
    tab: BrowserTabState,
    action: string,
    input: Record<string, unknown>,
  ): BrowserActionTraceDraft => ({
    id: `trace-${Date.now()}-${randomUUID()}`,
    action,
    startedAt: new Date().toISOString(),
    startedAtMs: Date.now(),
    before: tabSnapshotForTrace(tab),
    target: actionTargetForTrace(action, input),
  });

  const finishActionTrace = (
    tab: BrowserTabState,
    draft: BrowserActionTraceDraft,
    status: BuiltInBrowserActionTraceEntry["status"],
    extra: { sessionId?: string | null; observationId?: string | null; error?: unknown } = {},
  ): BuiltInBrowserActionTraceEntry => {
    const endedAtMs = Date.now();
    const entry: BuiltInBrowserActionTraceEntry = {
      id: draft.id,
      tabId: tab.id,
      sessionId: extra.sessionId ?? null,
      action: draft.action,
      status,
      startedAt: draft.startedAt,
      endedAt: new Date(endedAtMs).toISOString(),
      durationMs: Math.max(0, endedAtMs - draft.startedAtMs),
      before: draft.before,
      after: tabSnapshotForTrace(tab),
      target: draft.target,
      observationId: extra.observationId ?? null,
      error: extra.error == null ? null : errorMessage(extra.error),
    };
    tab.actionTrace = [...tab.actionTrace, entry].slice(-MAX_BROWSER_TRACE_ENTRIES);
    // Pushed as well as buffered: surfaces that caption "what the agent just
    // did" (the Work tab's corner card) would otherwise have to poll `getTrace`
    // on a timer to notice. Agent actions are human-paced, so this is a handful
    // of events per minute, not a stream.
    emit({ type: "trace", tabId: tab.id, entry });
    return entry;
  };

  /**
   * The action in flight on each tab, and what it learned before sending
   * input: the element it hit and the page state to compare the post-action
   * observation with. Keyed by tab so the locate helpers and `actionResult`,
   * which the tab-capability module also calls, need no extra parameter.
   */
  const actionEffectTrackers = new WeakMap<BrowserTabState, ActionEffectEntry>();

  /**
   * Answer JavaScript dialogs while an agent action runs.
   *
   * A page that calls `alert`, `confirm` or `beforeunload` otherwise puts up a
   * native sheet, and the action hangs until a person clicks it. The guard
   * enables the Page domain for the action and answers each dialog the moment
   * it opens. The choices are the conservative ones: `alert` and `beforeunload`
   * accept (OK / leave, because the agent did ask to go), `confirm` and
   * `prompt` dismiss (cancel / null), because a page must not get a yes it did
   * not earn. Every answer is logged with its text.
   *
   * An HTTP sign-in (`login`) is not a dialog the guard may answer: only a
   * person signs in. When one starts during the action, the action stops
   * waiting and fails with what the page asks for and what to do, and the
   * sign-in stays open for the person (`withHttpAuthGuard`).
   */
  const withDialogGuard = async <T>(tab: BrowserTabState, fn: () => Promise<T>): Promise<T> => {
    const wc = tab.webContents;
    return withTemporaryDebugger(wc, async () => withHttpAuthGuard(tab, async () => {
      await sendDebuggerCommand(wc, "Page.enable");
      const dispose = onDebuggerMessage(wc, (method, params) => {
        if (method !== "Page.javascriptDialogOpening") return;
        const type = typeof params.type === "string" ? params.type : "alert";
        const accept = type === "alert" || type === "beforeunload";
        const message = typeof params.message === "string" ? params.message.slice(0, 500) : null;
        void sendDebuggerCommand(wc, "Page.handleJavaScriptDialog", { accept })
          .then(() => {
            logger()?.info("built_in_browser.dialog_answered", { tabId: tab.id, type, accept, message });
          })
          .catch((error) => {
            // The action can still be waiting on the sheet; do not claim the
            // dialog was answered when the protocol refused.
            logger()?.warn("built_in_browser.dialog_answer_failed", {
              tabId: tab.id,
              type,
              error: error instanceof Error ? error.message : String(error),
            });
          });
      });
      try {
        return await fn();
      } finally {
        dispose();
      }
    }));
  };

  /** An agent action that fails, rather than waits, when the page starts an HTTP sign-in (`raceHttpAuthChallenge`). */
  const withHttpAuthGuard = <T>(tab: BrowserTabState, fn: () => Promise<T>): Promise<T> =>
    raceHttpAuthChallenge(tab.webContents, fn, (challenge) => {
      logger()?.info("built_in_browser.agent_action_waits_on_http_auth", {
        tabId: tab.id,
        origin: challenge.origin,
        isProxy: challenge.isProxy,
      });
    });

  const runTracedAgentAction = async (
    tab: BrowserTabState,
    action: string,
    input: BuiltInBrowserAgentActionArgs,
    fn: () => Promise<BuiltInBrowserAgentActionResult>,
  ): Promise<BuiltInBrowserAgentActionResult> => {
    const sessionEntry = sessionFromInput(input);
    const traceDraft = beginActionTrace(tab, action, input as Record<string, unknown>);
    const effectEntry: ActionEffectEntry = { action, tracker: createAgentActionEffectTracker(), navigationApproval: null };
    actionEffectTrackers.set(tab, effectEntry);
    let inFlight = false;
    try {
      // Only an action that can start a download moves this mark. `wait` and
      // `observe` between the click and `downloads wait` used to move it past
      // the finished file, so the wait timed out on a download it had made.
      if (DOWNLOAD_TRIGGER_ACTIONS.has(action)) tab.lastActionAtMs = Date.now();
      tab.lastAgentInputAtMs = Date.now();
      await prepareAgentActionTab(tab, input);
      // Counted from here, not before the access check, the wake and the
      // recording viewport: a person using the tab while the agent waits on
      // those is still a person.
      if (AGENT_INPUT_ACTIONS.has(action)) {
        tab.lastAgentInputAtMs = Date.now();
        tab.agentActionsInFlight += 1;
        inFlight = true;
      }
      // A tab nobody is looking at has no compositor surface, and Chromium
      // drops synthesized input to it: a click found its element, was sent,
      // and nothing happened. Hold the tab parked (attached, off screen) for
      // the whole action, as observe already does for its screenshot.
      const result = await withCaptureSurface(tab, () => withDialogGuard(tab, fn));
      const trace = finishActionTrace(tab, traceDraft, "ok", {
        sessionId: sessionEntry?.id ?? null,
        observationId: result.observation?.id ?? null,
      });
      touchSession(sessionEntry, { lastTraceEntryId: trace.id });
      return {
        ...result,
        trace,
        session: sessionEntry ? sessionSnapshot(sessionEntry) : result.session,
      };
    } catch (error) {
      const trace = finishActionTrace(tab, traceDraft, "error", {
        sessionId: sessionEntry?.id ?? null,
        error,
      });
      touchSession(sessionEntry, { lastTraceEntryId: trace.id });
      throw error;
    } finally {
      if (inFlight) tab.agentActionsInFlight = Math.max(0, tab.agentActionsInFlight - 1);
      tab.lastAgentInputAtMs = Date.now();
      if (actionEffectTrackers.get(tab) === effectEntry) actionEffectTrackers.delete(tab);
    }
  };

  /**
   * The pre-action page state for an action that locates nothing first (a
   * point, or whatever has focus). One collector pass, no screenshot. A
   * failure only costs the effect check, never the action.
   */
  const captureActionBaseline = async (
    tab: BrowserTabState,
    input: Pick<BuiltInBrowserAgentActionArgs, "observe" | "maxElements">,
  ): Promise<void> => {
    const tracker = actionEffectTrackers.get(tab)?.tracker;
    if (!tracker || tracker.before || input.observe === false) return;
    try {
      noteAgentActionBaseline(
        tracker,
        await evaluateBrowserDom(tab.webContents, {
          maxElements: normalizeObservationMaxElements(input.maxElements),
        }),
      );
    } catch (error) {
      logger()?.debug("built_in_browser.action_baseline_failed", {
        err: error instanceof Error ? error.message : String(error),
      });
    }
  };

  /**
   * Trace a capability that reads or configures a tab rather than driving the
   * page — emulation, zoom, find, DevTools, network logging, recording.
   *
   * Same shape as {@link runTracedAgentAction} minus the agent-action consent
   * gate and the result decoration, and it stamps the same `sessionId` and
   * advances the same `session.lastTraceEntryId`. Before this existed the three
   * hand-traced capabilities landed entries with `sessionId: null` that never
   * moved the session cursor, so `ade browser proof` and the Work-tab corner
   * card disagreed about where a session got to depending on which capability
   * was used.
   *
   * THE RULE for a new capability: it drives the page → `runTracedAgentAction`;
   * it reads or configures the tab → this. The only capabilities that leave no
   * entry at all are `getStatus`, `getTrace` and `getNetworkLog`, which read a
   * buffer the caller already owns and change nothing — an entry per call there
   * would only pad the trace the corner card and `ade browser proof` render.
   */
  const runTracedTabCapability = async <T>(
    tab: BrowserTabState,
    action: string,
    input: BuiltInBrowserTabTargetArgs,
    fn: () => Promise<T>,
  ): Promise<T> => {
    const sessionEntry = sessionFromInput(input);
    const traceDraft = beginActionTrace(tab, action, input as Record<string, unknown>);
    try {
      const result = await fn();
      const trace = finishActionTrace(tab, traceDraft, "ok", { sessionId: sessionEntry?.id ?? null });
      touchSession(sessionEntry, { lastTraceEntryId: trace.id });
      return result;
    } catch (error) {
      const trace = finishActionTrace(tab, traceDraft, "error", {
        sessionId: sessionEntry?.id ?? null,
        error,
      });
      touchSession(sessionEntry, { lastTraceEntryId: trace.id });
      throw error;
    }
  };

  /**
   * Trace entry for a recording that ended without the agent asking for it.
   *
   * `stopRecording` is traced by `runTracedTabCapability`. The two automatic
   * endings — the wall-clock cap and a login hand-off — are not on that path,
   * and used to leave behind only a log line that no agent and no surface
   * reads: the REC pill just vanished, and the agent's next `stopRecording`
   * threw a generic "is not recording". `ade browser trace` is the one place
   * the skill tells an agent to look, so both endings write the same
   * `stopRecording`-shaped entry there with `endedBy` naming what did it.
   */
  const traceAutoEndedRecording = (
    tab: BrowserTabState,
    endedBy: BuiltInBrowserRecordingEndedBy,
    extra: { durationMs?: number | null; frameCount?: number | null } = {},
  ): void => {
    try {
      const draft = beginActionTrace(tab, "stopRecording", {
        endedBy,
        ...(extra.durationMs == null ? {} : { durationMs: extra.durationMs }),
        ...(extra.frameCount == null ? {} : { frameCount: extra.frameCount }),
      });
      finishActionTrace(tab, draft, "ok");
    } catch (error) {
      // Never let bookkeeping break the ending it is describing.
      logger()?.debug("built_in_browser.recording_auto_stop_trace_failed", {
        tabId: tab.id,
        err: errorMessage(error),
      });
    }
  };

  const recoverTabAfterRenderProcessGone = async (
    tab: BrowserTabState,
    details: Electron.RenderProcessGoneDetails,
  ): Promise<void> => {
    const crashedWebContents = tab.webContents;
    if (renderProcessRecoveryTabs.has(tab.id) || crashedWebContents.isDestroyed()) return;
    const crashedUrl = emptyToNull(crashedWebContents.getURL()) ?? "about:blank";
    const reason = details.reason || "unknown";
    if (reason === "clean-exit") {
      notifyTabActivity(tab);
      emitStatus();
      return;
    }
    renderProcessRecoveryTabs.add(tab.id);
    const exitCode = Number.isFinite(details.exitCode) ? `, exit code ${details.exitCode}` : "";
    const exitMessage = `${BRAND.NAME} browser tab renderer exited (${reason}${exitCode}).`;
    try {
      tab.pendingNetworkRequests.clear();
      pushNetworkDiagnostic(tab, {
        url: crashedUrl,
        method: null,
        resourceType: "mainFrame",
        statusCode: null,
        error: exitMessage,
        startedAt: null,
        endedAt: new Date().toISOString(),
        durationMs: null,
      });
      if (tab.id === activeTabId) {
        clearSelectionInternal();
        await stopInspectQuietly("built_in_browser.render_process_gone_stop_inspect_failed");
      }
      if (tab.webContents !== crashedWebContents) {
        emitError(new Error(`${exitMessage} Recovery skipped because the tab target changed.`));
        return;
      }
      if (crashedWebContents.isDestroyed()) {
        emitError(new Error(`${exitMessage} Recovery skipped because the browser tab was destroyed.`));
        return;
      }
      await crashedWebContents.loadURL("about:blank");
      emitError(new Error(`${exitMessage} Recovered the tab to a blank page.`));
    } catch (error) {
      logger()?.warn("built_in_browser.render_process_recovery_failed", {
        tabId: tab.id,
        reason,
        err: errorMessage(error),
      });
      emitError(new Error(`${BRAND.NAME} browser tab renderer exited and recovery failed: ${errorMessage(error)}`));
    } finally {
      renderProcessRecoveryTabs.delete(tab.id);
      notifyTabActivity(tab);
      emitStatus();
    }
  };

  const configureBrowserWebContents = (wc: WebContents): void => {
    if (configuredWebContents.has(wc)) return;
    configuredWebContents.add(wc);
    MANAGED_BROWSER_WEB_CONTENTS.add(wc);
    wc.once("destroyed", () => {
      MANAGED_BROWSER_WEB_CONTENTS.delete(wc);
    });
    // Media that starts while the tab is heard (on screen, so unmuted) keeps
    // playing when the person leaves the tab; a new document starts over.
    wc.on("media-started-playing", () => {
      if (!wc.isDestroyed() && !wc.isAudioMuted()) BACKGROUND_AUDIO_WEB_CONTENTS.add(wc);
    });
    wc.on("did-navigate", () => {
      if (!BACKGROUND_AUDIO_WEB_CONTENTS.delete(wc)) return;
      const tab = tabForWebContents(wc);
      if (tab && !(visible && tab.id === activeTabId)) applyTabLifecycle(tab, false);
    });
    announceBuiltInBrowserWebContents(wc);
    const httpAuth = configureBuiltInBrowserAuthentication({
      webContents: wc,
      resolveParentWindow: () => (win && !win.isDestroyed() ? win : null),
      // The desktop's sign-in window opens only over a tab the person sees.
      // Any other tab's challenge waits for a viewer on another machine, or
      // for the person to switch to it (`promptHttpAuthOnScreen`).
      isShownLocally: () => {
        const tab = tabForWebContents(wc);
        return Boolean(tab && tabShownLocally(tab.id));
      },
      getAgentIdentity: () => tabForWebContents(wc)?.agentNavigationGuard ?? null,
      recordAuthenticatedOrigin: (url, identity) => {
        args.agentAccessController.recordHumanAuthentication(url, identity);
      },
      getLogger: args.getLogger,
    });
    httpAuth.subscribe((challenge) => {
      // A navigation stops waiting for a load that waits on a person.
      if (challenge) urlLoader.noteHttpAuthRequested(wc);
      emitStatus();
    });
    wc.on("certificate-error", (event, url, error, certificate, callback, isMainFrame) => {
      // Not handled means refused: Electron denies an error nobody prevents.
      const trust = args.certificateTrust;
      const tab = tabForWebContents(wc);
      if (!trust || !tab) return;
      const problem = certificateProblemFor(url, error, certificate);
      if (!problem) return;
      if (trust.isTrusted(tab.isolation?.partition ?? BROWSER_PARTITION, problem)) {
        event.preventDefault();
        callback(true);
        return;
      }
      // Offered only for the page itself: a subresource on another local
      // endpoint is trusted by opening that endpoint once, where it can be
      // seen, not from a prompt about a page that never named it.
      if (isMainFrame) tab.pendingCertificate = problem;
      logger()?.info("built_in_browser.certificate_untrusted", {
        host: problem.host,
        port: problem.port,
        error: problem.error,
        isMainFrame,
      });
    });
    wc.on("context-menu", (_event, params) => {
      // Only for the page a person is looking at, in a window they are using:
      // an agent's synthetic right-click on a background tab must not pop a
      // menu over whatever the person is doing.
      const tab = tabForWebContents(wc);
      const host = win;
      if (!tab || !host || host.isDestroyed() || !host.isFocused()) return;
      if (!visible || tab.id !== activeTabId) return;
      const tabId = tab.id;
      // The menu can outlive the page: every action re-finds it first.
      const live = (): BrowserTabState | null => (wc.isDestroyed() ? null : tabById(tabId));
      const runTabAction = (action: (input: BuiltInBrowserTabTargetArgs) => Promise<unknown>) => {
        if (!live()) return;
        void action({ tabId }).catch(emitError);
      };
      const template = buildBuiltInBrowserPageContextMenuTemplate(params, {
        editTarget: wc,
        canGoBack: wc.canGoBack(),
        canGoForward: wc.canGoForward(),
        back: () => runTabAction(goBack),
        forward: () => runTabAction(goForward),
        reload: () => runTabAction(reload),
        copySelection: () => {
          if (live()) wc.copy();
        },
        copyText: (text) => clipboard.writeText(text),
        copyImageAt: (x, y) => {
          if (live()) wc.copyImageAt(x, y);
        },
        inspectAt: (x, y) => {
          if (live()) wc.inspectElement(x, y);
        },
        print: () => {
          if (live()) wc.print({}, () => {});
        },
      });
      Menu.buildFromTemplate(template).popup({ window: host });
    });
    wc.on("console-message", (_event, level, message, line, sourceId) => {
      const tab = tabForWebContents(wc);
      if (!tab) return;
      pushConsoleDiagnostic(tab, {
        level: normalizeConsoleLevel(level),
        message: String(message ?? "").slice(0, 2_000),
        sourceId: stringOrNull(sourceId),
        line: optionalFiniteNumber(line),
        column: null,
        timestamp: new Date().toISOString(),
      });
    });
    wc.setWindowOpenHandler((details) => {
      const opener = tabForWebContents(wc) ?? activeTab();
      const popupUrl = popupUrlForOpen(details.url);
      if (!popupUrl) return { action: "deny" };
      const guard = opener?.agentNavigationGuard;
      if (
        guard
        && args.agentAccessController.isUrlAccessRequiredSync(popupUrl, guard)
      ) {
        emitError(new Error(
          `Blocked an agent-triggered popup to ${popupUrl}: the user has not allowed this agent to use the ${BRAND.NAME} browser. Open it with ${BRAND.CLI} browser open so ${BRAND.NAME} can ask them.`,
        ));
        return { action: "deny" };
      }
      return {
        action: "allow",
        createWindow: (options) => {
          const activate = details.disposition !== "background-tab";
          const popupWebContents = (
            options as Electron.BrowserWindowConstructorOptions & { webContents?: WebContents }
          ).webContents;
          // Chromium opens a popup in its opener's partition, so an isolated
          // tab's popup (an OAuth window, a "share" link) keeps its sign-in.
          const nextView = popupWebContents
            ? new WebContentsView({ webContents: popupWebContents })
            : new WebContentsView({ webPreferences: browserWebPreferences(opener?.isolation?.partition) });
          const tab = createPopupTabStateFromView(popupUrl, opener, nextView, { activate });
          if (!popupWebContents) {
            void loadUrlSafely(tab.webContents, popupUrl).catch((error) => {
              emitError(new Error(`Could not load deferred browser popup: ${errorMessage(error)}`));
            });
          }
          return tab.webContents;
        },
      };
    });
    const enforceAgentNavigation = (
      event: Electron.Event,
      url: string,
      kind: "navigation" | "redirect",
    ): void => {
      if (!isAllowedNavigationUrl(url)) {
        event.preventDefault();
        emitError(new Error(`Blocked unsupported browser navigation protocol: ${url}`));
        return;
      }
      const tab = tabForWebContents(wc);
      const guard = tab?.agentNavigationGuard;
      if (
        !guard
        || !args.agentAccessController.isUrlAccessRequiredSync(url, guard)
      ) {
        return;
      }
      event.preventDefault();
      urlLoader.noteHeldForApproval(wc, browserOriginOf(url) ?? url);
      // The action that caused this (a click on a cross-origin link, a submit
      // that redirects) is usually still in flight. Its answer must say the
      // navigation is held for the user, not "nothing changed".
      const effectEntry = tab ? actionEffectTrackers.get(tab) ?? null : null;
      const approval: NonNullable<ActionEffectEntry["navigationApproval"]> = {
        origin: browserOriginOf(url) ?? url,
        state: "pending",
      };
      if (effectEntry) effectEntry.navigationApproval = approval;
      void args.agentAccessController.authorizeUrl(
        url,
        guard,
        kind === "redirect"
          ? "An agent-triggered request is redirecting to another browser origin."
          : "An agent-triggered page action is navigating to another browser origin.",
      ).then(async (result) => {
        approval.state = result.granted ? "allowed" : "blocked";
        if (!result.granted || wc.isDestroyed()) {
          if (!result.granted) {
            emitError(new Error(
              `Blocked agent-triggered ${kind} to ${result.origin ?? url}.`,
            ));
          }
          return;
        }
        if (kind === "redirect") {
          emitError(new Error(
            `Blocked agent-triggered redirect to ${result.origin ?? url} after recording approval. Retry the original navigation to continue safely.`,
          ));
          return;
        }
        await loadUrlSafely(wc, url);
      }).catch(emitError);
    };
    wc.on("will-navigate", (event, url) => enforceAgentNavigation(event, url, "navigation"));
    wc.on("will-redirect", (event, url) => enforceAgentNavigation(event, url, "redirect"));
    wc.on("did-start-loading", () => {
      const tab = tabForWebContents(wc);
      if (tab) {
        tab.loadError = null;
        tab.pendingCertificate = null;
      }
      noteNetworkActivity(tab);
      if (tab) demoTrackRegistry.noteLoad(builtInBrowserRecordingKey(tab.id), "start");
      emitStatus();
    });
    wc.on("did-stop-loading", () => {
      const tab = tabForWebContents(wc);
      noteNetworkActivity(tab);
      if (tab) demoTrackRegistry.noteLoad(builtInBrowserRecordingKey(tab.id), "end");
      emitStatus();
    });
    wc.on("did-navigate", (_event, url: string) => {
      const tab = tabForWebContents(wc);
      notifyTabActivity(tab);
      if (tab) {
        tab.pendingRestoreUrl = null;
        resetTabDiagnosticCounts(tab);
        // A URL means this is a real page now, not a launchpad.
        if (tab.isLaunchpad && originOrNull(url) != null) tab.isLaunchpad = false;
        // Chromium only pushes `page-favicon-updated` when the new document has
        // one, so a site without a favicon would otherwise keep wearing the
        // previous origin's icon.
        const nextOrigin = originOrNull(url);
        if (tab.faviconOrigin !== nextOrigin) {
          tab.faviconUrl = null;
          tab.faviconSourceUrl = null;
          tab.faviconOrigin = nextOrigin;
        }
      }
      if (tab?.id === lastSelectedTabId) {
        clearSelectionInternal();
      }
      // Chromium tracks zoom per origin, so a cross-origin navigation drops the
      // tab's zoom. Re-apply the tab's own factor so the setting is per tab.
      if (tab && tab.zoomFactor !== BUILT_IN_BROWSER_DEFAULT_ZOOM_FACTOR) {
        tabCapabilities.applyTabZoom(tab, tab.zoomFactor);
      }
      if (tab) tabCapabilities.reapplyTabEmulation(tab);
      if (tab) refreshRecordingViewport(tab);
      emitStatus();
    });
    // A person clicking or typing in the page makes an agent's tab theirs:
    // ADE never closes it on its own after that. Opening or looking at a tab
    // does not count, and neither does an agent's own synthetic input, which
    // also arrives through these events (hence the quiet window after any
    // agent action).
    const noteHumanInput = () => {
      const tab = tabForWebContents(wc);
      if (!tab || tab.keptByPerson || tab.openedBy !== "chat") return;
      if (tab.agentActionsInFlight > 0) return;
      if (tab.lastAgentInputAtMs != null && Date.now() - tab.lastAgentInputAtMs < AGENT_INPUT_QUIET_MS) return;
      if (tab.id !== activeTabId || !visible || !win || win.isDestroyed() || !win.isFocused()) return;
      keepTabForPerson(tab, "input");
    };
    wc.on("before-input-event", (_event, input) => {
      if (input.type === "keyDown") noteHumanInput();
    });
    // A sleeping tab sent anywhere new (an agent's navigate, a load from
    // elsewhere) is awake on that page: forget the remembered one, or status
    // would keep reporting it and the next wake would restore it over this.
    wc.on("did-start-navigation", (details) => {
      if (!details.isMainFrame || details.isSameDocument || details.url === "about:blank") return;
      const tab = tabForWebContents(wc);
      if (!tab?.sleeping) return;
      tab.sleeping = null;
      emitStatus();
    });
    (wc as unknown as { on: (event: string, listener: (event: unknown, mouse: { type?: string }) => void) => void })
      .on("before-mouse-event", (_event, mouse) => {
        if (mouse?.type === "mouseDown") noteHumanInput();
      });
    wc.on("page-favicon-updated", (_event, favicons: string[]) => {
      const tab = tabForWebContents(wc);
      if (!tab) return;
      const next = pickBrowserFaviconUrl(favicons);
      if (!next || next === tab.faviconSourceUrl) return;
      tab.faviconSourceUrl = next;
      tab.faviconUrl = next;
      tab.faviconOrigin = wc.isDestroyed() ? null : originOrNull(wc.getURL());
      emitStatus();
      void inlineTabFavicon(tab, next);
    });
    wc.on("found-in-page", (_event, result) => {
      const tab = tabForWebContents(wc);
      if (!tab) return;
      emit({
        type: "found-in-page",
        tabId: tab.id,
        requestId: result.requestId,
        activeMatchOrdinal: result.activeMatchOrdinal ?? null,
        matches: result.matches ?? null,
        finalUpdate: Boolean(result.finalUpdate),
        foundAt: new Date().toISOString(),
      });
    });
    wc.on("devtools-opened", () => {
      const tab = tabForWebContents(wc);
      if (!tab) return;
      if (!tab.devToolsMode) tab.devToolsMode = "right";
      emitStatus();
    });
    wc.on("devtools-closed", () => {
      const tab = tabForWebContents(wc);
      if (!tab) return;
      tab.devToolsMode = null;
      emitStatus();
    });
    wc.on("did-navigate-in-page", () => {
      const tab = tabForWebContents(wc);
      notifyTabActivity(tab);
      if (tab?.id === lastSelectedTabId) {
        clearSelectionInternal();
      }
      emitStatus();
    });
    wc.on("page-title-updated", () => {
      notifyTabActivity(tabForWebContents(wc));
      emitStatus();
    });
    wc.on("render-process-gone", (_event, details) => {
      const tab = tabForWebContents(wc);
      logger()?.warn("built_in_browser.render_process_gone", {
        reason: details.reason,
        exitCode: details.exitCode,
        tabId: tab?.id ?? null,
        url: tab && !wc.isDestroyed() ? urlForBrowserLog(wc.getURL()) : null,
      });
      if (!tab) {
        emitStatus();
        return;
      }
      void recoverTabAfterRenderProcessGone(tab, details).catch((error) => {
        emitError(new Error(`${BRAND.NAME} browser tab renderer recovery failed: ${errorMessage(error)}`));
        emitStatus();
      });
    });
    wc.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      const tab = tabForWebContents(wc);
      const failedUrl = stringOrNull(validatedURL) ?? emptyToNull(wc.getURL());
      const failure = errorDescription || `Browser load failed with code ${errorCode}`;
      if (tab) {
        // Chromium paints a failed main-frame load as a plain white page. The
        // status carries the failure so a preview can step aside rather than
        // float that white page, and an agent can read why.
        tab.loadError = {
          code: errorCode,
          description: failure,
          url: failedUrl,
          certificate: certificateForFailedLoad(tab, errorCode, failedUrl),
        };
        noteNetworkActivity(tab);
        pushNetworkDiagnostic(tab, {
          url: failedUrl ?? "about:blank",
          method: null,
          resourceType: "mainFrame",
          statusCode: null,
          error: failure,
          startedAt: null,
          endedAt: new Date().toISOString(),
          durationMs: null,
        });
      }
      logger()?.warn("built_in_browser.did_fail_load", {
        errorCode,
        errorDescription,
        validatedURL,
      });
      emitError(new Error(failure));
      emitStatus();
    });
  };

  /**
   * The certificate a failed main-frame load can offer to trust, taken from
   * the `certificate-error` that preceded it. Only a certificate failure
   * (-200..-299) for the same endpoint qualifies, so a stale problem from an
   * earlier request can never label an unrelated failure.
   */
  const certificateForFailedLoad = (
    tab: BrowserTabState,
    errorCode: number,
    failedUrl: string | null,
  ): BuiltInBrowserCertificateProblem | null => {
    const pending = tab.pendingCertificate;
    tab.pendingCertificate = null;
    if (!pending || !failedUrl || errorCode > -200 || errorCode <= -300) return null;
    try {
      const parsed = new URL(failedUrl);
      const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
      const port = parsed.port ? Number(parsed.port) : 443;
      return parsed.protocol === "https:" && host === pending.host && port === pending.port ? pending : null;
    } catch {
      return null;
    }
  };

  const browserWebPreferences = (partition: string = BROWSER_PARTITION): Electron.WebPreferences => ({
    partition,
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
    backgroundThrottling: false,
    // Chromium's own PDF viewer, as in Chrome: a PDF link opens the document
    // in the tab instead of downloading it. Electron gates the viewer on this.
    plugins: true,
  });

  const createTabStateForView = (
    nextView: WebContentsView,
    isolation: BrowserTabIsolation | null = null,
    restoredId: string | null = null,
  ): BrowserTabState => {
    // Match a normal browser canvas. Many sites leave their root background
    // transparent, so a dark ADE-specific backing color makes light pages
    // unreadable even though the site's own text remains dark.
    nextView.setBackgroundColor("#ffffff");
    nextView.setBounds(toElectronRect(bounds));
    nextView.setVisible(false);

    const wc = nextView.webContents;
    configureBrowserWebContents(wc);
    return {
      id: restoredId ?? `tab-${randomUUID()}`,
      view: nextView,
      isolation,
      webContents: wc,
      ownsWebContents: true,
      consoleDiagnostics: [],
      networkDiagnostics: [],
      pendingNetworkRequests: new Map(),
      lastNetworkActivityAtMs: Date.now(),
      waiters: new Set(),
      actionTrace: [],
      groupLaneId: null,
      ownerLaneId: null,
      ownerChatSessionId: null,
      ownerClaimedAt: null,
      ownerLastActiveAt: null,
      ownerLeaseExpiresAt: null,
      openedBy: "human",
      openedByChatSessionId: null,
      openedByLaneId: null,
      keptByPerson: false,
      autoCloseAtMs: null,
      lastAgentInputAtMs: null,
      agentActionsInFlight: 0,
      lastUsedAtMs: Date.now(),
      sleeping: null,
      pendingRestoreUrl: null,
      createdAt: new Date().toISOString(),
      lastActionAtMs: null,
      agentNavigationGuard: null,
      handoff: null,
      zoomFactor: BUILT_IN_BROWSER_DEFAULT_ZOOM_FACTOR,
      emulation: null,
      isLaunchpad: false,
      loadError: null,
      pendingCertificate: null,
      faviconUrl: null,
      faviconSourceUrl: null,
      faviconOrigin: null,
      devToolsMode: null,
      networkLoggingEnabled: false,
      networkLog: createBuiltInBrowserNetworkLog(),
      networkLogPending: new Map(),
      recording: null,
      recordingStarting: false,
      consoleErrorCount: 0,
      failedRequestCount: 0,
      debuggerHolds: new Set(),
      cdpListener: null,
      findRequestId: null,
      findWaiters: new Set(),
      lastPanelRect: null,
    };
  };

  const createTabState = (
    isolation: BrowserTabIsolation | null = null,
    restoredId: string | null = null,
  ): BrowserTabState => {
    configureBrowserSession();
    if (isolation) isolatedSessions.ensure(isolation, browserDownloadListener);
    return createTabStateForView(new WebContentsView({
      webPreferences: browserWebPreferences(isolation?.partition),
    }), isolation, restoredId);
  };

  const popupUrlForOpen = (url: string): string | null => {
    const popupUrl = stringOrNull(url) ?? "about:blank";
    if (!isAllowedNavigationUrl(popupUrl)) {
      emitError(new Error(`Blocked unsupported browser popup protocol: ${url}`));
      return null;
    }
    if (tabs.length >= tabLimit()) {
      emitError(tabLimitError());
      return null;
    }
    return popupUrl;
  };

  const createPopupTabStateFromView = (
    popupUrl: string,
    opener: BrowserTabState | null,
    nextView: WebContentsView,
    options: { activate: boolean },
  ): BrowserTabState => {
    configureBrowserSession();
    const tab = createTabStateForView(nextView, opener?.isolation ?? null);
    copyTabOwner(opener, tab);
    copyOpenedBy(opener, tab);
    tabs = [...tabs, tab];
    const shouldActivate = options.activate || !activeTab();
    if (shouldActivate) {
      // Clicks in flight and any inspect start still waiting on this tab are
      // dropped now; the teardown itself waits its turn behind them.
      inspectGeneration += 1;
      if (inspecting) {
        inspecting = false;
        void stopInspectQuietly("built_in_browser.popup_stop_inspect_failed");
      }
      activeTabId = tab.id;
      clearSelectionInternal();
    }
    attachViewsToCurrentWindow();
    if (shouldActivate) {
      requestOpenPanel({ url: popupUrl, tabId: tab.id });
    }
    emitStatus();
    return tab;
  };

  const ensureActiveTab = (): BrowserTabState => {
    const existing = activeTab();
    if (existing) return existing;
    const tab = createTabState();
    tabs = [...tabs, tab];
    activeTabId = tab.id;
    attachViewsToCurrentWindow();
    emitStatus();
    return tab;
  };

  /**
   * Where a tab nobody is looking at but somebody is *previewing* gets put.
   *
   * A `WebContentsView` that has been removed from the window — or merely
   * `setVisible(false)` — has no compositor surface, and with no surface every
   * capture path fails: `capturePage()` resolves an empty image and CDP
   * `Page.captureScreenshot` never answers at all. That is fatal for the Work
   * tab's corner card, whose whole job is to picture a browser the panel is NOT
   * showing.
   *
   * Parking it past every display keeps the view attached and visible — so
   * Chromium keeps compositing it — while nothing on any screen can intersect
   * it. Only tabs with a live preview subscriber pay for this; everything else
   * is still detached outright.
   *
   * The park point is deliberately NOT "one window-width to the right". Child
   * view bounds are window-relative and are written once, at the moment of the
   * park; a window that later widens, maximises or moves to a bigger display
   * would otherwise grow over a stale park point and paint a live page on top
   * of the ADE UI. Anchoring past the union of every display's bounds — in both
   * axes — means no window on any screen can reach it, whatever it does next.
   * `attachViewsToCurrentWindow` is re-run on geometry changes as well, so the
   * two defences are independent.
   */
  const displayUnionBottomRight = (): { right: number; bottom: number } => {
    let right = 0;
    let bottom = 0;
    try {
      for (const display of screen.getAllDisplays?.() ?? []) {
        const rect = display?.bounds;
        if (!rect) continue;
        if (Number.isFinite(rect.x) && Number.isFinite(rect.width)) {
          right = Math.max(right, rect.x + rect.width);
        }
        if (Number.isFinite(rect.y) && Number.isFinite(rect.height)) {
          bottom = Math.max(bottom, rect.y + rect.height);
        }
      }
    } catch {
      // `screen` is unavailable before `app.ready`; the window's own bounds
      // below are still a correct (if less paranoid) anchor.
    }
    return { right, bottom };
  };

  /**
   * The size a parked view is laid out at while nobody watches it on screen.
   * Window-relative placement is `parkedPreviewRect`'s job; this is only the box.
   */
  const parkedPreviewSize = (tab: BrowserTabState): { width: number; height: number } => {
    // A recording tab is laid out at the recording viewport whatever its box, so
    // its park box IS that size: scale 1, and every frame recorded while
    // nobody watches it is the full page, not a shrunk copy of the pane.
    if (tabUsesRecordingViewport(tab)) {
      return { width: BUILT_IN_BROWSER_RECORDING_VIEWPORT.width, height: BUILT_IN_BROWSER_RECORDING_VIEWPORT.height };
    }
    // A device preset draws the device at the pane's letterbox scale, pinned
    // to the view's top-left corner, so any larger box frames it with blank
    // space. Boxed at the device's drawn size, every frame is the device alone.
    if (tab.emulation) {
      const scale = tabCapabilities.emulationInputScale(tab);
      return {
        width: Math.max(1, Math.round(tab.emulation.width * scale)),
        height: Math.max(1, Math.round(tab.emulation.height * scale)),
      };
    }
    // The size the person gave it. A tab the pane has shown is parked at
    // exactly the pane's last settled rect, however narrow, so parking never
    // resizes the page: not on the way out, not on the way back. An agent that
    // needs a desktop layout asks for one (`narrowPageHint` on its
    // observation tells it how).
    //
    // The floor is only for a tab the pane never showed: it has no rect to
    // reuse, and a zero-sized view captures nothing.
    const panelRect = tab.lastPanelRect;
    if (panelRect && panelRect.width > 0 && panelRect.height > 0) {
      return { width: panelRect.width, height: panelRect.height };
    }
    return { width: BUILT_IN_BROWSER_PARKED_PREVIEW_MIN_WIDTH, height: BUILT_IN_BROWSER_PARKED_PREVIEW_MIN_HEIGHT };
  };

  /** The park point past every display, at `size` (window-relative, as `setBounds` is). */
  const parkedPreviewRect = (size: { width: number; height: number }): Electron.Rectangle => {
    const content = win && !win.isDestroyed()
      ? win.getContentBounds()
      : { x: 0, y: 0, width: 0, height: 0 };
    const union = displayUnionBottomRight();
    const right = Math.max(union.right, content.x + Math.max(0, content.width));
    const bottom = Math.max(union.bottom, content.y + Math.max(0, content.height));
    return {
      x: Math.max(0, right - content.x) + BUILT_IN_BROWSER_PARKED_PREVIEW_MARGIN,
      y: Math.max(0, bottom - content.y) + BUILT_IN_BROWSER_PARKED_PREVIEW_MARGIN,
      width: size.width,
      height: size.height,
    };
  };

  /**
   * Was the host window actually on screen for this warm?
   *
   * The overlap only produces a surface if there was something to overlap with.
   * A window that was minimised, hidden or on another Space for the whole
   * ~120 ms may never have had one allocated, and marking the tab surfaced on
   * that evidence is how the black corner card comes back: nothing re-warms it
   * until the view next leaves the window.
   */
  const hostWindowIsOnScreen = (): boolean => Boolean(
    win
    && !win.isDestroyed()
    && win.isVisible?.() !== false
    && win.isMinimized?.() !== true,
  );

  /**
   * Where a watched view goes for the first ~two frames after it is attached.
   *
   * Parking preserves a compositor surface; it cannot create one. A view whose
   * bounds have never intersected the window's content rect has no surface at
   * all, and `capturePage()` on it resolves an EMPTY image — forever, silently,
   * because an empty frame is "nothing to show right now" rather than an error.
   * That is the whole of the black corner card: an agent's background tab, a
   * launchpad tab, a tab switched to while the pane was on Terminal — none of
   * them had ever been on screen, so none of them could ever be photographed.
   *
   * Overlapping the window by a single pixel is enough for Chromium to allocate
   * the surface, at the view's full size. So the view is placed with exactly its
   * top-left pixel inside the window's bottom-right corner, held there for two
   * frames, and then moved to the real park point — which it survives, because
   * from that moment on there IS a surface to preserve.
   *
   * The size is the parked size, not a token 1x1: the page must lay out once, at
   * the size it will be captured at, rather than resize again on the way out.
   *
   * That one pixel is a live web page composited over the ADE UI, so it is kept
   * as close to nothing as Electron allows. The bottom-right *content* corner is
   * chosen because every modern window manager masks it away with the window's
   * own rounded corner, so on macOS and Windows 11 it is not drawn at all; on a
   * square-cornered window `warmingCornerRadius` clips it instead. Electron 41
   * exposes no hit-test opt-out for a `View` — `setBorderRadius` is a layer
   * mask, not a hit-test mask — so a click landing on exactly that pixel inside
   * the warm window would still reach the page. `BUILT_IN_BROWSER_PREVIEW_WARM_MS`
   * (120 ms) is the bound that makes that unreachable in practice, and is the
   * reason this must not be lengthened.
   */
  const warmingPreviewRect = (size: { width: number; height: number }): Electron.Rectangle | null => {
    const content = win && !win.isDestroyed()
      ? win.getContentBounds()
      : null;
    // No content rect to overlap by a pixel means no surface to be had here,
    // and placing the view at 0,0 at full size would put a live page over the
    // whole UI for the warming window. Park it and take the empty frames.
    if (!content || !(content.width > 0) || !(content.height > 0)) return null;
    // A window that is not on screen has no surface to lend, so warming against
    // it burns the pixel budget for nothing and — worse — would re-arm the timer
    // every 120 ms for as long as the window stayed hidden, because the warm can
    // never be marked complete. Park directly and warm when the window is back.
    if (!hostWindowIsOnScreen()) return null;
    return {
      x: Math.round(content.width) - 1,
      y: Math.round(content.height) - 1,
      width: size.width,
      height: size.height,
    };
  };

  /**
   * Corner radius applied for the warm only, so the single overlapping pixel is
   * outside the view's painted shape on a window the OS does not round itself.
   * Two pixels: enough to clip the corner, small enough that a preview frame
   * captured mid-warm is indistinguishable from a square one.
   */
  const warmingCornerRadius = 2;

  /**
   * Tabs whose view currently holds a compositor surface.
   *
   * Dropped whenever the view leaves the window, so the next park warms again
   * rather than trusting a surface that may have been released — a 1px pixel for
   * two frames is a cheaper thing to spend than a card that is black forever.
   */
  const surfacedTabIds = new Set<string>();
  /**
   * The size each surfaced view was last given while it overlapped the window.
   *
   * Chromium does not re-lay out a view whose bounds lie wholly off the window,
   * so a park at a different size would keep the old layout — a page laid out
   * at the width of a pane caught mid-close stays that sliver inside the park
   * box, and the corner card shows a strip. A park whose size differs from this
   * warms again, so the resize lands while the view overlaps by one pixel.
   *
   * Recorded from the rect handed to `setBounds`, not read back with
   * `getBounds`: the comparison must be against exactly what the park asks for,
   * or a rounding difference would re-warm on every attach pass.
   */
  const surfacedSizes = new Map<string, { width: number; height: number }>();
  const noteSurfacedSize = (tabId: string, rect: { width: number; height: number }): void => {
    if (rect.width > 0 && rect.height > 0) surfacedSizes.set(tabId, { width: rect.width, height: rect.height });
    else surfacedSizes.delete(tabId);
  };
  /** `lastPanelRect` is the size the pane settled at (`createPanelRectSettler`). */
  const panelRectSettler = createPanelRectSettler({
    isStillShownAt: (tab, rect) => {
      if (disposed || tab.webContents.isDestroyed()) return false;
      if (!visible || tab.id !== activeTabId || parkedTabIds.has(tab.id)) return false;
      const current = toElectronRect(bounds);
      return current.width === rect.width && current.height === rect.height;
    },
  });
  /**
   * Per tab, not one shared handle: two watched tabs warm independently, and a
   * single timer meant the second one cancelled the first — leaving that view
   * sitting on its warming rect, with its one pixel showing, for good.
   */
  const warmingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /**
   * Capture holds waiting for a warm to finish. Resolved when the warm timer
   * fires (the view is now parked with a surface) or is cancelled (the view
   * left the window or became attended) — never left pending.
   */
  const warmWaiters = new Map<string, Array<() => void>>();
  const resolveWarmWaiters = (tabId: string): void => {
    const waiters = warmWaiters.get(tabId);
    if (!waiters) return;
    warmWaiters.delete(tabId);
    for (const resolve of waiters) resolve();
  };
  const clearWarmingTimer = (tabId: string): void => {
    const handle = warmingTimers.get(tabId);
    if (handle == null) return;
    clearTimeout(handle);
    warmingTimers.delete(tabId);
    resolveWarmWaiters(tabId);
  };
  const clearWarmingTimers = (): void => {
    for (const handle of warmingTimers.values()) clearTimeout(handle);
    warmingTimers.clear();
    for (const tabId of [...warmWaiters.keys()]) resolveWarmWaiters(tabId);
  };
  const scheduleParkAfterWarming = (tabId: string): void => {
    if (warmingTimers.has(tabId)) return;
    const handle = setTimeout(() => {
      warmingTimers.delete(tabId);
      if (hostWindowIsOnScreen()) surfacedTabIds.add(tabId);
      attachViewsToCurrentWindow();
      resolveWarmWaiters(tabId);
    }, BUILT_IN_BROWSER_PREVIEW_WARM_MS);
    handle.unref?.();
    warmingTimers.set(tabId, handle);
  };

  /** Resolves once this tab has no warm in flight. Immediate when none is. */
  const waitForWarmToFinish = (tabId: string): Promise<void> => {
    if (!warmingTimers.has(tabId)) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const waiters = warmWaiters.get(tabId) ?? [];
      waiters.push(resolve);
      warmWaiters.set(tabId, waiters);
    });
  };

  /**
   * Take a capture hold on a tab: park it (attached, visible, off every screen)
   * if nobody is showing it, so `capturePage()` and CDP screenshots have a
   * compositor surface to read. Returns an idempotent release.
   *
   * Shares the preview watchers' parking — `needsParkedSurface` is the single
   * question `attachViewsToCurrentWindow` asks — so holds and watchers compose
   * by construction: the tab stays parked while either count is non-zero, and
   * the attended tab is never parked or detached by a release, because the
   * attended branch wins before either count is read.
   */
  const acquireCaptureHold = (tabId: string): (() => void) => {
    const hadSurfaceNeed = needsParkedSurface(tabId);
    captureHoldCounts.set(tabId, (captureHoldCounts.get(tabId) ?? 0) + 1);
    if (!hadSurfaceNeed && !disposed) attachViewsToCurrentWindow();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = (captureHoldCounts.get(tabId) ?? 0) - 1;
      if (next > 0) {
        captureHoldCounts.set(tabId, next);
        return;
      }
      captureHoldCounts.delete(tabId);
      if (disposed || needsParkedSurface(tabId)) return;
      attachViewsToCurrentWindow();
    };
  };

  /**
   * Run `fn` with the tab held parked and — if the park had to warm a view that
   * never had a surface — only after the warm has moved it to the real park
   * point. Nested calls on the same tab just add a reference.
   */
  const withCaptureSurface = async <T>(tab: BrowserTabState, fn: () => Promise<T>): Promise<T> => {
    const release = acquireCaptureHold(tab.id);
    try {
      await waitForWarmToFinish(tab.id);
      // Parking a recording-viewport tab refits it to scale 1; a capture taken
      // before that lands is the previous pane's shrunk page.
      await settleRecordingViewport(tab);
      return await fn();
    } finally {
      release();
    }
  };

  /**
   * Rounds the page itself to match the frame it is shown in.
   *
   * Only meaningful while the view is attended: a parked view is off every
   * screen, and leaving a radius on it would round the corners of the frames
   * the corner card captures from it. Feature-detected rather than assumed —
   * `setBorderRadius` is recent, and a build without it must degrade to today's
   * square corners rather than crash the whole attach pass.
   */
  const applyTabViewCornerRadius = (tab: BrowserTabState, radius: number): void => {
    const view = tab.view as (WebContentsView & { setBorderRadius?: (radius: number) => void }) | null;
    if (!view || typeof view.setBorderRadius !== "function") return;
    try {
      view.setBorderRadius(Math.max(0, Math.round(radius)));
    } catch {
      // A view mid-teardown, or a platform that cannot round one: the square
      // corner is a cosmetic regression, not a reason to abort the attach.
    }
  };

  const returnFocusToHostWindow = (): void => {
    if (!win || win.isDestroyed()) return;
    // `WebContents.focus()` is not a DOM-only operation: Electron activates the
    // owner window with it on every platform. Handing the keyboard back is only
    // ever meant for a window the user is already in, so a window that is not
    // the foreground one is left alone rather than raised from the background.
    //
    // What that leaves behind, deliberately: parking neither detaches nor hides
    // the view, so a page that had the caret keeps it while parked off screen.
    // On a window that is not frontmost nothing else releases that focus, so
    // when the user next activates the window Chromium restores focus to the
    // last-focused `WebContents` — the invisible parked page — and keystrokes
    // go there until they click something. There is no non-activating
    // `WebContents.blur()` to fix this with; a real fix would have to hand
    // focus back once the window next becomes focused. Raising a background
    // window is the worse of the two, so the guard stays.
    if (!win.isFocused?.()) return;
    try {
      win.webContents?.focus?.();
    } catch {
      // A window mid-teardown has nothing to focus; not worth a log line.
    }
  };

  /* ── Recording viewport (see `builtInBrowserRecordingViewport.ts`) ─────── */

  const recordingViewport = createBuiltInBrowserRecordingViewport({
    tabs: () => tabs,
    reattachViews: () => attachViewsToCurrentWindow(),
    acquireDebuggerHold: (tab, owner) => acquireDebuggerHold(tab, owner),
    releaseDebuggerHold: (tab, owner) => releaseDebuggerHold(tab, owner),
    sendDebuggerCommand: (wc, method, params) => sendDebuggerCommand(wc, method, params),
    logger,
  });
  const syncRecordingViewport = recordingViewport.sync;
  const refreshRecordingViewport = recordingViewport.refresh;
  const reconcileRecordingViewports = recordingViewport.reconcile;
  const settleRecordingViewport = recordingViewport.settle;

  const attachViewsToCurrentWindow = (): void => {
    if (!win || win.isDestroyed()) return;
    const electronRect = toElectronRect(bounds);
    for (const tab of tabs) {
      if (tab.webContents.isDestroyed()) continue;
      if (!tab.view) {
        applyTabLifecycle(tab, visible && tab.id === activeTabId);
        continue;
      }
      const isActive = tab.id === activeTabId;
      const shouldAttach = visible && isActive;
      if (shouldAttach || tabCapabilities.hasPreviewWatchers(tab.id)) void wakeTab(tab);
      if (!shouldAttach) {
        // Leaving the screen: the size it was passing through is not a size
        // the person chose.
        panelRectSettler.cancel(tab.id);
        const wasAttended = win.contentView.children.includes(tab.view) && !parkedTabIds.has(tab.id);
        if (wasAttended && surfacedTabIds.has(tab.id)) {
          recentlyAttendedUntil.set(tab.id, Date.now() + RECENTLY_ATTENDED_GRACE_MS);
          scheduleRecentlyAttendedExpiry();
        }
        const graceOnly = !needsParkedSurface(tab.id) && inRecentlyAttendedGrace(tab.id);
        if (needsParkedSurface(tab.id) || graceOnly) {
          const wasAttached = win.contentView.children.includes(tab.view);
          const wasParked = parkedTabIds.has(tab.id);
          if (!wasAttached) win.contentView.addChildView(tab.view);
          // A grace park keeps the page exactly as it was on screen: same size,
          // no recording viewport, so the way back is a move and not a relayout.
          const graceSize = graceOnly ? tab.lastPanelRect : null;
          const targetRect = parkedPreviewRect(graceSize ?? parkedPreviewSize(tab));
          // A surface laid out at another size cannot be resized from off the
          // window (see `surfacedSizes`), so it is warmed again at the new one.
          const surfacedSize = surfacedSizes.get(tab.id);
          if (
            surfacedTabIds.has(tab.id)
            && !warmingTimers.has(tab.id)
            && surfacedSize
            && (surfacedSize.width !== targetRect.width || surfacedSize.height !== targetRect.height)
          ) {
            surfacedTabIds.delete(tab.id);
          }
          // Warm first if this view has no surface yet; the timer moves it to
          // the real park point two frames later.
          const warming = surfacedTabIds.has(tab.id) ? null : warmingPreviewRect(targetRect);
          // The warm lays the page out at the park size; that is the size the
          // surface now holds, whether this warm or an earlier one set it.
          if (warming) noteSurfacedSize(tab.id, warming);
          // Square while parked: the rounded corners belong to the panel's
          // frame, and a preview frame with four transparent notches in it is
          // not what the corner card is asking for. The one exception is the
          // warm, where the radius exists to clip the pixel that overlaps the
          // UI rather than to decorate anything.
          applyTabViewCornerRadius(tab, warming ? warmingCornerRadius : 0);
          const parkedRect = warming ?? targetRect;
          tab.view.setBounds(parkedRect);
          if (graceSize) syncRecordingViewport(tab);
          else syncRecordingViewport(tab, parkedRect);
          if (warming) scheduleParkAfterWarming(tab.id);
          tab.view.setVisible(true);
          // Active parked surfaces (preview watchers, capture holds, recordings)
          // run at full speed; a grace-only park only preserves the compositor
          // surface for instant return and can throttle idle background JS.
          setTabBackgroundThrottling(tab, graceOnly ? detachedTabMayThrottle(tab) : false);
          // Still not the active tab: parked means composited, not attended, so
          // it stays muted like any other background tab.
          applyTabLifecycle(tab, false);
          parkedTabIds.add(tab.id);
          // Attended → parked, once. The page was on screen and may well have
          // had the caret; without this the next keystroke goes to a page the
          // user cannot see.
          if (wasAttached && !wasParked) returnFocusToHostWindow();
          continue;
        }
        parkedTabIds.delete(tab.id);
        tab.view.setVisible(false);
        removeTabViewFromWindow(tab);
        applyTabLifecycle(tab, false);
        syncRecordingViewport(tab, null);
        setTabBackgroundThrottling(tab, detachedTabMayThrottle(tab));
        continue;
      }
      // Parked (off screen) or detached a moment ago: Chromium can present the
      // returning view black until something invalidates it.
      const cameOnScreen = parkedTabIds.has(tab.id) || !win.contentView.children.includes(tab.view);
      recentlyAttendedUntil.delete(tab.id);
      parkedTabIds.delete(tab.id);
      if (!win.contentView.children.includes(tab.view)) {
        win.contentView.addChildView(tab.view);
      }
      if (electronRect.width > 0 && electronRect.height > 0) {
        panelRectSettler.note(tab, electronRect);
      }
      applyTabViewCornerRadius(tab, BUILT_IN_BROWSER_VIEW_CORNER_RADIUS);
      // On screen at real bounds: whatever else happens, this view has a surface.
      surfacedTabIds.add(tab.id);
      const viewRect = tabUsesRecordingViewport(tab) ? recordingViewportViewRect(electronRect) : electronRect;
      tab.view.setBounds(viewRect);
      noteSurfacedSize(tab.id, viewRect);
      syncRecordingViewport(tab, viewRect);
      setTabBackgroundThrottling(tab, false);
      tab.view.setVisible(true);
      applyTabLifecycle(tab, true);
      if (cameOnScreen) repaintTab(tab);
    }
  };

  /**
   * Ask Chromium for a fresh frame now and again a few frames later. A view
   * that was off screen, hidden, or behind another app keeps no frame worth
   * showing, and without this it stays black until the pointer moves over it.
   */
  const repaintTab = (tab: BrowserTabState): void => {
    const invalidate = () => {
      try {
        if (!tab.webContents.isDestroyed()) tab.webContents.invalidate?.();
      } catch {
        // a renderer mid-swap repaints on its own
      }
    };
    invalidate();
    const timer = setTimeout(invalidate, 60);
    timer.unref?.();
  };

  /** The window came back (shown, restored, refocused): repaint the page the person sees. */
  const repaintAttendedTab = (): void => {
    if (!visible) return;
    const tab = activeTab();
    if (tab?.view) repaintTab(tab);
  };

  /**
   * Hidden tabs run at Chromium's background speed (timers batched to once a
   * second, no animation frames), as in Chrome. Every tab starts with
   * throttling off (`browserWebPreferences`), because an agent, a recording or
   * a preview needs a hidden page at full speed. So throttling turns on only
   * for a tab that is off the window (not on screen, not parked) and that
   * nothing uses: no agent action, capture hold, recording, sign-in handoff,
   * DevTools or sound, no live agent lease, and no agent touch in the last
   * two minutes. A wake (every agent action starts with one), a park and an
   * attach turn it off again before the page is used.
   */
  const throttledTabWebContents = new WeakSet<WebContents>();
  const setTabBackgroundThrottling = (tab: BrowserTabState, throttle: boolean): void => {
    const wc = tab.webContents;
    if (wc.isDestroyed() || throttledTabWebContents.has(wc) === throttle) return;
    try {
      if (typeof wc.setBackgroundThrottling !== "function") return;
      wc.setBackgroundThrottling(throttle);
    } catch {
      return;
    }
    if (throttle) throttledTabWebContents.add(wc);
    else throttledTabWebContents.delete(wc);
  };
  const detachedTabMayThrottle = (tab: BrowserTabState): boolean => {
    const wc = tab.webContents;
    if (wc.isDestroyed() || tab.sleeping) return false;
    if (tab.agentActionsInFlight > 0 || needsParkedSurface(tab.id)) return false;
    if (tab.recording || tab.recordingStarting || tab.handoff || tab.devToolsMode) return false;
    if ((tab.ownerLaneId || tab.ownerChatSessionId) && !isLeaseExpired(tab.ownerLeaseExpiresAt)) return false;
    const lastAgentTouch = Math.max(
      tab.ownerLastActiveAt ? Date.parse(tab.ownerLastActiveAt) || 0 : 0,
      tab.lastAgentInputAtMs ?? 0,
    );
    if (Date.now() - lastAgentTouch < HIDDEN_TAB_AGENT_FULL_SPEED_MS) return false;
    try {
      if (wc.isCurrentlyAudible() || BACKGROUND_AUDIO_WEB_CONTENTS.has(wc)) return false;
    } catch {
      return false;
    }
    return true;
  };
  /** For the periodic sweep: a detached tab whose agent went quiet slows down now. */
  const refreshDetachedTabThrottling = (tab: BrowserTabState): void => {
    if (!tab.view || (visible && tab.id === activeTabId) || parkedTabIds.has(tab.id)) return;
    if (win && !win.isDestroyed() && win.contentView.children.includes(tab.view)) return;
    setTabBackgroundThrottling(tab, detachedTabMayThrottle(tab));
  };

  const applyTabLifecycle = (tab: BrowserTabState, active: boolean): void => {
    const wc = tab.webContents;
    if (wc.isDestroyed()) return;
    try {
      wc.setAudioMuted(!active && !BACKGROUND_AUDIO_WEB_CONTENTS.has(wc));
    } catch {
      // ignore optional platform support differences
    }
  };

  const browserSessionForProfile = () => openBuiltInBrowserSession();

  const removeBrowserDownloadListener = (): void => {
    if (!browserDownloadListener) return;
    const browserSession = configuredBrowserSession as (ReturnType<typeof browserSessionForProfile> & {
      off?: (event: "will-download", listener: BrowserDownloadListener) => void;
      removeListener?: (event: "will-download", listener: BrowserDownloadListener) => void;
    }) | null;
    try {
      if (typeof browserSession?.off === "function") {
        browserSession.off("will-download", browserDownloadListener);
      } else {
        browserSession?.removeListener?.("will-download", browserDownloadListener);
      }
    } catch {
      // ignore session teardown races
    }
    browserDownloadListener = null;
  };

  /** Session setup every tab's profile gets, shared or isolated. */
  const configureTabSession = (browserSession: Electron.Session): void => {
    configureBuiltInBrowserSessionWebAuthn(browserSession, logger);
    registerBrowserMediaPreload(browserSession, logger);
    args.permissionController.configureSession(browserSession);
    args.networkRouter.configureSession(browserSession);
    applyOsSpellCheckerLanguages(browserSession);
  };

  const isolatedSessions = createBuiltInBrowserIsolatedSessions({
    ownerKey: `${args.collection.key}\u0000${randomUUID()}`,
    configureSession: configureTabSession,
    logger,
  });

  const releaseUnusedIsolatedSessions = (): void => {
    const released = isolatedSessions.release(new Set(tabs.flatMap((tab) => (
      tab.isolation && !tab.webContents.isDestroyed() ? [tab.isolation.partition] : []
    ))));
    // A throwaway sign-in's trusted certificates are part of what is thrown away.
    for (const partition of released) args.certificateTrust?.forgetPartition(partition);
  };

  const configureBrowserSession = (): void => {
    if (browserSessionConfigured) return;
    const browserSession = browserSessionForProfile();
    configuredBrowserSession = browserSession;
    configureTabSession(browserSession);
    unsubscribeNetworkObserver = args.networkRouter.subscribe({
      onRequestStarted: trackNetworkRequestStart,
      onRequestFinished: trackNetworkRequestEnd,
    });
    browserDownloadListener = (event, item, downloadWebContents) => {
      const tab = tabForWebContents(downloadWebContents);
      if (!tab) {
        if (downloadWebContents && MANAGED_BROWSER_WEB_CONTENTS.has(downloadWebContents)) return;
        event.preventDefault();
        emitError(new Error(`Blocked ${BRAND.NAME} browser download from unmanaged webContents.`));
        return;
      }
      const startedAt = new Date().toISOString();
      const downloadUrl = stringOrNull(item.getURL());
      const fileName = sanitizeDownloadFilename(item.getFilename());
      let savePath: string | null = null;
      try {
        // A configured folder that vanished (unmounted drive, deleted) falls
        // back to the OS Downloads folder rather than failing the download.
        let downloadDir = args.resolveDownloadDirectory?.() ?? null;
        // A hand-edited state file could name a relative path; resolving that
        // against the app's cwd would write somewhere nobody chose.
        if (downloadDir && !path.isAbsolute(downloadDir)) downloadDir = null;
        if (downloadDir) {
          try {
            mkdirSync(downloadDir, { recursive: true });
            // `mkdirSync` succeeds on an existing directory even when it is not
            // writable, so probe it; otherwise every download lands there and
            // comes back interrupted instead of falling back.
            assertWritableDirectory(downloadDir);
          } catch (error) {
            logger()?.warn("built_in_browser.download_dir_unavailable", {
              error: error instanceof Error ? error.message : String(error),
            });
            downloadDir = null;
          }
        }
        savePath = builtInBrowserDownloadPath(fileName, RESERVED_BROWSER_DOWNLOAD_PATH_KEYS, downloadDir);
        item.setSavePath(savePath);
        RESERVED_BROWSER_DOWNLOAD_PATH_KEYS.add(downloadPathReservationKey(savePath));
      } catch (error) {
        event.preventDefault();
        emitError(new Error(`Could not start ${BRAND.NAME} browser download: ${errorMessage(error)}`));
        return;
      }
      const download: BuiltInBrowserDownload = {
        id: randomUUID(),
        tabId: tab.id,
        ownerChatSessionId: tab.ownerChatSessionId,
        ownerLaneId: tab.ownerLaneId,
        fileName,
        savePath,
        // Redacted like the diagnostics: a signed URL can carry a token.
        url: downloadUrlForDiagnostics(downloadUrl),
        state: "started",
        startedAt,
        endedAt: null,
      };
      downloads.record(download);
      logger()?.info("built_in_browser.download_started", {
        urlOrigin: downloadUrlOrigin(downloadUrl),
        fileName,
        tabId: tab?.id ?? null,
      });

      item.once("done", (_doneEvent, state) => {
        if (savePath) RESERVED_BROWSER_DOWNLOAD_PATH_KEYS.delete(downloadPathReservationKey(savePath));
        const endedAt = new Date().toISOString();
        downloads.settle(download, state, endedAt);
        const error = state === "completed" ? null : `Download ${state}`;
        if (tab) {
          pushNetworkDiagnostic(tab, {
            url: downloadUrlForDiagnostics(downloadUrl) ?? "about:blank",
            method: "GET",
            resourceType: "download",
            statusCode: null,
            error,
            startedAt,
            endedAt,
            durationMs: Math.max(0, Date.parse(endedAt) - Date.parse(startedAt)),
          });
          noteNetworkActivity(tab);
        }
        logger()?.info(state === "completed" ? "built_in_browser.download_completed" : "built_in_browser.download_finished_non_success", {
          urlOrigin: downloadUrlOrigin(downloadUrl),
          fileName,
          state,
          tabId: tab?.id ?? null,
        });
        if (error) emitError(new Error(error));
        emitStatus();
      });
    };
    browserSession.on("will-download", browserDownloadListener);
    browserSessionConfigured = true;
  };

  async function readClipboard(
    input: BuiltInBrowserClipboardReadArgs = {},
  ): Promise<BuiltInBrowserClipboardReadResult> {
    args.agentAccessController.assertUrlAccessSync(null, input);
    return readClipboardContents({ observationRootPath });
  }

  async function writeClipboard(
    input: BuiltInBrowserClipboardWriteArgs = {},
  ): Promise<BuiltInBrowserClipboardWriteResult> {
    args.agentAccessController.assertUrlAccessSync(null, input);
    return writeClipboardContents({
      projectRoot: args.collection.projectRoot,
      observationRootPath,
      input,
    });
  }

  /**
   * Gate a downloads read.
   *
   * A downloads read is not an action on a tab: with no `--tab` it must not
   * claim the active one (that would be a write from a `read` action), and it
   * must not be refused because somebody else's tab is in front. A named tab
   * goes through the read gate, which is also what a download belongs to.
   */
  const gateDownloadsRead = (
    input: BuiltInBrowserListDownloadsArgs | BuiltInBrowserWaitForDownloadArgs,
  ): void => {
    const tab = tabById(stringOrNull(input.tabId));
    if (tab) {
      prepareAgentReadTab(tab, input);
      return;
    }
    args.agentAccessController.assertUrlAccessSync(null, input);
  };

  /**
   * Downloads a caller may see: the whole collection for a human, and for an
   * agent only tabs it can see or that nobody owns. Another chat's file names
   * and save paths are not its business.
   */
  const downloadMatchesInput = (
    input: BuiltInBrowserListDownloadsArgs | BuiltInBrowserWaitForDownloadArgs,
  ): ((download: BuiltInBrowserDownload) => boolean) => {
    const tabId = stringOrNull(input.tabId);
    const identity = {
      laneId: stringOrNull(input.laneId),
      chatSessionId: stringOrNull(input.chatSessionId),
    };
    const agent = Boolean(identity.laneId || identity.chatSessionId);
    return (download) => {
      if (tabId && download.tabId !== tabId) return false;
      if (!agent) return true;
      const tab = tabById(download.tabId);
      if (!tab) {
        // The tab closed, so its owner is not available; the record kept it.
        return Boolean(identity.chatSessionId)
          ? download.ownerChatSessionId === identity.chatSessionId
          : download.ownerLaneId === identity.laneId;
      }
      return tabVisibleToInput(tab, identity) || isUnownedTab(tab);
    };
  };

  const listDownloads = (input: BuiltInBrowserListDownloadsArgs): BuiltInBrowserDownloadsResult => {
    gateDownloadsRead(input);
    const limit = Math.min(MAX_TRACKED_DOWNLOADS, Math.max(1, Math.trunc(optionalFiniteNumber(input.limit) ?? 20)));
    return {
      downloads: downloads.list(downloadMatchesInput(input), limit).map((download) => ({ ...download })),
    };
  };

  /**
   * Wait for the next completion.
   *
   * A click and this call are separate commands, and a small file can finish
   * between them, so a completion inside {@link RECENT_DOWNLOAD_GRACE_MS} is
   * the answer rather than a missed event — but only when the caller named the
   * tab, and only for a file that started after its last action.
   */
  const waitForDownload = async (
    input: BuiltInBrowserWaitForDownloadArgs,
  ): Promise<BuiltInBrowserWaitForDownloadResult> => {
    gateDownloadsRead(input);
    const tabId = stringOrNull(input.tabId);
    const timeoutMs = Math.min(
      MAX_DOWNLOAD_WAIT_MS,
      Math.max(1_000, Math.trunc(optionalFiniteNumber(input.timeoutMs) ?? DEFAULT_DOWNLOAD_WAIT_MS)),
    );
    const baseMatches = downloadMatchesInput(input);
    const matches = (download: BuiltInBrowserDownload): boolean =>
      !deliveredDownloadIds.has(download.id) && baseMatches(download);
    const actionFloor = (tabId ? tabById(tabId) : null)?.lastActionAtMs ?? 0;
    const recent = tabId
      ? downloads.recent(matches, actionFloor, RECENT_DOWNLOAD_GRACE_MS, Date.now())
      : null;
    if (recent) {
      deliveredDownloadIds.add(recent.id);
      if (deliveredDownloadIds.size > MAX_TRACKED_DOWNLOADS) {
        const oldest = deliveredDownloadIds.values().next().value;
        if (oldest) deliveredDownloadIds.delete(oldest);
      }
      return {
        download: { ...recent },
        timedOut: false,
        downloads: listDownloads({ ...input, limit: 20 }).downloads,
      };
    }
    const download = await downloads.wait({ matches, timeoutMs });
    if (download) deliveredDownloadIds.add(download.id);
    return {
      download: download ? { ...download } : null,
      timedOut: download == null,
      downloads: listDownloads({ ...input, limit: 20 }).downloads,
    };
  };

  /**
   * Window events that can invalidate a parked view's position. The screen
   * events that do the same without the window moving at all live on the
   * process-wide `screen` registry above, because `screen` is a singleton and
   * these services are not.
   */
  /** The window coming back into view; the attended page repaints on each. */
  const WINDOW_REVEAL_EVENTS = ["show", "restore", "focus"] as const;
  let winRevealListener: (() => void) | null = null;

  const WINDOW_GEOMETRY_EVENTS = [
    "resize",
    "move",
    "enter-full-screen",
    "leave-full-screen",
    "maximize",
    "unmaximize",
  ] as const;

  /** Is any tab currently sitting off-screen for a preview watcher? */
  const hasParkedTab = (): boolean => tabs.some((tab) => (
    tab.view != null
    && !tab.webContents.isDestroyed()
    && !(visible && tab.id === activeTabId)
    && needsParkedSurface(tab.id)
  ));

  const clearGeometryDebounce = (): void => {
    if (geometryDebounceTimer == null) return;
    clearTimeout(geometryDebounceTimer);
    geometryDebounceTimer = null;
  };

  const scheduleParkedViewRecheck = (): void => {
    clearGeometryDebounce();
    geometryDebounceTimer = setTimeout(() => {
      geometryDebounceTimer = null;
      if (!win || win.isDestroyed()) return;
      // Only parked views are position-sensitive here; the attended view is
      // repositioned by the renderer's own ResizeObserver, which is still
      // mounted whenever there is one.
      if (!hasParkedTab()) return;
      attachViewsToCurrentWindow();
    }, BUILT_IN_BROWSER_PARKED_PREVIEW_REPARK_DEBOUNCE_MS);
    geometryDebounceTimer.unref?.();
  };

  /**
   * Release every preview subscription this window owned.
   *
   * `hasPreviewWatchers` is what decides whether a tab stays parked, so a
   * subscriber that outlived its renderer does not just leak a timer — it
   * pins a composited page off-screen for the rest of the session.
   */
  const stopPreviewStreamsForWindow = (): void => {
    // Owner-scoped: the gone renderer's own subscriptions and no others. A
    // second consumer (another window, the CLI) watching the same tab keeps its
    // card alive. `hostWebContentsId` is snapshotted at registration because
    // reading `.id` off a destroyed `webContents` is not safe.
    const owner = hostWebContentsId == null ? null : String(hostWebContentsId);
    let stoppedAny = false;
    // These two paths drop subscriptions without going through
    // `onPreviewWatchersChanged`, so they release the presence hold themselves.
    if (owner) {
      const ended = tabCapabilities.stopPreviewStreamsForOwner(owner);
      for (const tabId of ended) presenceHolds.releaseHoldForTab(tabId);
      stoppedAny = ended.length > 0;
    } else {
      for (const tab of tabs) {
        if (!hasPreviewWatchers(tab.id)) continue;
        tabCapabilities.stopPreviewStreamsForTab(tab.id);
        presenceHolds.releaseHoldForTab(tab.id);
        stoppedAny = true;
      }
    }
    if (!stoppedAny) return;
    logger()?.debug("built_in_browser.preview_streams_released_for_window", {
      windowId: win && !win.isDestroyed() ? win.id : null,
      owner,
    });
    // `stopPreviewStreamsForTab` drops the loop without going through the
    // refcount, so nothing else would unpark the views it was keeping alive.
    attachViewsToCurrentWindow();
  };

  const unregisterWindowWatchers = (): void => {
    clearGeometryDebounce();
    if (win && !win.isDestroyed() && winGeometryListener) {
      const emitter = asGeometryEmitter(win);
      for (const event of WINDOW_GEOMETRY_EVENTS) {
        try {
          emitter.removeListener?.(event, winGeometryListener);
        } catch {
          // ignore teardown races
        }
      }
    }
    if (win && !win.isDestroyed() && winRevealListener) {
      const emitter = asGeometryEmitter(win);
      for (const event of WINDOW_REVEAL_EVENTS) {
        try {
          emitter.removeListener?.(event, winRevealListener);
        } catch {
          // ignore teardown races
        }
      }
    }
    winGeometryListener = null;
    winRevealListener = null;
    releaseScreenGeometryWatcher?.();
    releaseScreenGeometryWatcher = null;
    if (hostWebContents && hostRendererGoneListener) {
      try {
        if (!hostWebContents.isDestroyed()) {
          hostWebContents.removeListener("render-process-gone", hostRendererGoneListener);
          hostWebContents.removeListener("destroyed", hostRendererGoneListener);
        }
      } catch {
        // ignore teardown races
      }
    }
    hostWebContents = null;
    hostWebContentsId = null;
    hostRendererGoneListener = null;
  };

  const registerWindowWatchers = (nextWin: BrowserWindow): void => {
    unregisterWindowWatchers();
    winGeometryListener = () => scheduleParkedViewRecheck();
    const windowEmitter = asGeometryEmitter(nextWin);
    for (const event of WINDOW_GEOMETRY_EVENTS) {
      try {
        windowEmitter.on?.(event, winGeometryListener);
      } catch {
        // A platform without one of these events is not a failure.
      }
    }
    winRevealListener = () => {
      repaintAttendedTab();
      // A sign-in that waited while the window was hidden or minimized opens now.
      promptHttpAuthOnScreen();
    };
    for (const event of WINDOW_REVEAL_EVENTS) {
      try {
        windowEmitter.on?.(event, winRevealListener);
      } catch {
        // A platform without one of these events is not a failure.
      }
    }
    releaseScreenGeometryWatcher = addScreenGeometryWatcher(() => scheduleParkedViewRecheck());
    const wc = nextWin.webContents ?? null;
    if (!wc || wc.isDestroyed?.()) return;
    hostWebContents = wc;
    hostWebContentsId = typeof wc.id === "number" ? wc.id : null;
    hostRendererGoneListener = () => {
      // The pane that would come back to a grace-parked page is gone with it.
      const hadGrace = recentlyAttendedUntil.size > 0;
      recentlyAttendedUntil.clear();
      stopPreviewStreamsForWindow();
      if (hadGrace) attachViewsToCurrentWindow();
    };
    try {
      wc.on("render-process-gone", hostRendererGoneListener);
      wc.once("destroyed", hostRendererGoneListener);
    } catch {
      hostWebContents = null;
      hostWebContentsId = null;
      hostRendererGoneListener = null;
    }
  };

  const attachToWindow = (nextWin: BrowserWindow): void => {
    if (nextWin.isDestroyed?.()) return;
    if (win === nextWin) {
      attachViewsToCurrentWindow();
      emitStatus();
      return;
    }
    if (win && winClosedListener) {
      win.removeListener("closed", winClosedListener);
      winClosedListener = null;
    }
    unregisterWindowWatchers();
    removeTabViewsFromWindow();

    win = nextWin;
    winClosedListener = () => {
      unregisterWindowWatchers();
      win = null;
      winClosedListener = null;
      emitStatus();
    };
    win.once("closed", winClosedListener);
    registerWindowWatchers(nextWin);
    attachViewsToCurrentWindow();
    emitStatus();
  };

  const detachFromWindow = (shouldEmitStatus = true): void => {
    if (win && winClosedListener) {
      win.removeListener("closed", winClosedListener);
      winClosedListener = null;
    }
    unregisterWindowWatchers();
    removeTabViewsFromWindow();
    win = null;
    visible = false;
    if (shouldEmitStatus) emitStatus();
  };

  function getStatus(): BuiltInBrowserStatus {
    pruneDestroyedTabs();
    const currentTab = activeTab();
    const wc = currentTab?.webContents ?? null;
    const tabSnapshots = tabs
      .filter((tab) => !tab.webContents.isDestroyed())
      .map(tabStatus);
    return {
      attached: Boolean(
        win
        && !win.isDestroyed()
        && currentTab
        && (!currentTab.view || win.contentView.children.includes(currentTab.view))
      ),
      partition: BROWSER_PARTITION,
      storageProfileKey: "global",
      collectionKey: args.collection.key,
      collectionProjectRoot: args.collection.projectRoot,
      persistentProfile: true,
      visible,
      bounds,
      activeTabId: currentTab?.id ?? null,
      tabs: tabSnapshots,
      tabCount: tabSnapshots.length,
      tabLimit: tabLimit(),
      url: wc ? emptyToNull(wc.getURL()) : null,
      title: wc ? emptyToNull(wc.getTitle()) : null,
      isLoading: wc?.isLoading() ?? false,
      canGoBack: wc?.canGoBack() ?? false,
      canGoForward: wc?.canGoForward() ?? false,
      isInspecting: inspecting,
      hasSelection: lastSelectedItem !== null,
      ownerLaneId: currentTab?.ownerLaneId ?? null,
      ownerChatSessionId: currentTab?.ownerChatSessionId ?? null,
      ownerClaimedAt: currentTab?.ownerClaimedAt ?? null,
      ownerLastActiveAt: currentTab?.ownerLastActiveAt ?? null,
      ownerLeaseExpiresAt: currentTab?.ownerLeaseExpiresAt ?? null,
    };
  }

  function scopeStatusForInput(status: BuiltInBrowserStatus, input: unknown): BuiltInBrowserStatus {
    const record = isRecord(input) ? input : {};
    const identity = {
      laneId: stringOrNull(record.laneId),
      chatSessionId: stringOrNull(record.chatSessionId),
    };
    if (!identity.laneId && !identity.chatSessionId) return status;
    const liveTabs = tabs.filter((tab) => !tab.webContents.isDestroyed());
    const visibleTabIds = new Set(
      liveTabs.filter((tab) => tabVisibleToInput(tab, identity)).map((tab) => tab.id),
    );
    // Every agent sees every tab. Hiding another chat's tabs left `ade browser
    // status` printing `tabs 9 of 10` over 8 rows, and an agent at the limit
    // could not tell whose tabs filled it. A free tab is marked `claimable`;
    // one another chat holds is marked `heldByOtherChat`, so the agent knows to
    // leave it alone unless its task needs it.
    const claimableTabIds = new Set(
      liveTabs
        .filter((tab) => !visibleTabIds.has(tab.id) && isUnownedTab(tab))
        .map((tab) => tab.id),
    );
    const scopedTabs = status.tabs.map((tab) => {
      if (visibleTabIds.has(tab.id)) return tab;
      if (claimableTabIds.has(tab.id)) return { ...tab, claimable: true as const };
      return { ...tab, heldByOtherChat: true as const };
    });
    if (status.activeTabId && visibleTabIds.has(status.activeTabId)) {
      return { ...status, tabs: scopedTabs };
    }
    return {
      ...status,
      attached: false,
      activeTabId: null,
      tabs: scopedTabs,
      url: null,
      title: null,
      isLoading: false,
      canGoBack: false,
      canGoForward: false,
      isInspecting: false,
      hasSelection: false,
      ownerLaneId: null,
      ownerChatSessionId: null,
      ownerClaimedAt: null,
      ownerLastActiveAt: null,
      ownerLeaseExpiresAt: null,
    };
  }

  function getStatusForInput(input: BuiltInBrowserTabTargetArgs = {}): BuiltInBrowserStatus {
    if (tabs.length > 0 && (input.tabId || input.sessionId)) {
      const tab = targetTabFromInput(input, "No active browser tab.");
      prepareAgentReadTab(tab, input);
    }
    return scopeStatusForInput(getStatus(), input);
  }

  /*
    Agent tabs clean themselves up.

    Agents rarely close what they open, and a tab nobody holds just sits in
    the cap until a person finds it. So the brain tells every desktop when a
    chat starts a turn, goes idle, or ends (`chatBrowserLifecycle`), and the
    chat's agent tabs close 15 minutes after it goes idle, or at once when it
    ends or its lane is archived. A tab a person kept — clicked or typed in,
    navigated, attached to a chat, or pressed Keep on — is never closed by
    ADE. A tab that is on screen, recording, being watched or being signed in
    on waits and is tried again a few minutes later.
  */
  const chatIdleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /**
   * Bumped on every lifecycle word for a chat. A close pass that started
   * before the chat came back to work sees a newer generation and stops, so
   * a tab never closes in the middle of a turn.
   */
  const chatLifecycleGenerations = new Map<string, number>();
  const chatGeneration = (chatSessionId: string): number => chatLifecycleGenerations.get(chatSessionId) ?? 0;
  const bumpChatGeneration = (chatSessionId: string): void => {
    // Read before the delete (the delete only moves the chat to the newest end).
    const next = chatGeneration(chatSessionId) + 1;
    chatLifecycleGenerations.delete(chatSessionId);
    chatLifecycleGenerations.set(chatSessionId, next);
    // Bounded: only the most recent chats can still have a pass in flight.
    if (chatLifecycleGenerations.size > 1_000) {
      const oldest = chatLifecycleGenerations.keys().next().value;
      if (oldest !== undefined) chatLifecycleGenerations.delete(oldest);
    }
  };

  const isAgentWorkTab = (tab: BrowserTabState): boolean => tab.openedBy === "chat" && !tab.keptByPerson;
  const tabBelongsToChat = (tab: BrowserTabState, chatSessionId: string): boolean => (
    tab.ownerChatSessionId === chatSessionId
    || (!tab.ownerChatSessionId && tab.openedByChatSessionId === chatSessionId)
  );
  const tabsOfChat = (chatSessionId: string): BrowserTabState[] => tabs.filter((tab) => (
    !tab.webContents.isDestroyed() && isAgentWorkTab(tab) && tabBelongsToChat(tab, chatSessionId)
  ));
  /** Not now: someone is looking at it, recording it, watching it or signing in on it. */
  const tabBusyForAutoClose = (tab: BrowserTabState): boolean => Boolean(
    tab.handoff
    || tab.recording
    || tabCapabilities.hasPreviewWatchers(tab.id)
    || (tab.id === activeTabId && visible),
  );

  const setAutoCloseAt = (chatSessionId: string, atMs: number | null): void => {
    let changed = false;
    for (const tab of tabsOfChat(chatSessionId)) {
      if (tab.autoCloseAtMs === atMs) continue;
      tab.autoCloseAtMs = atMs;
      changed = true;
    }
    if (changed) emitStatus();
  };

  const cancelChatIdleClose = (chatSessionId: string): void => {
    const timer = chatIdleTimers.get(chatSessionId);
    if (timer) clearTimeout(timer);
    chatIdleTimers.delete(chatSessionId);
    setAutoCloseAt(chatSessionId, null);
  };

  /** Close a chat's agent tabs that can close now; true when some had to wait. */
  const closeChatTabsNow = async (chatSessionId: string, reason: "idle" | "ended" | "lane"): Promise<boolean> => {
    let deferred = false;
    const generation = chatGeneration(chatSessionId);
    for (const tab of tabsOfChat(chatSessionId)) {
      // The chat went back to work (or the person kept the tab) while an
      // earlier close in this pass was awaited: leave the rest open.
      if (chatGeneration(chatSessionId) !== generation) return false;
      if (!isAgentWorkTab(tab) || tab.webContents.isDestroyed()) continue;
      if (tabBusyForAutoClose(tab)) {
        deferred = true;
        continue;
      }
      try {
        await closeTab({ tabId: tab.id });
        logger()?.info("built_in_browser.tab_auto_closed", { tabId: tab.id, reason });
      } catch (error) {
        logger()?.warn("built_in_browser.tab_auto_close_failed", {
          tabId: tab.id,
          reason,
          err: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return deferred;
  };

  function armChatIdleClose(chatSessionId: string, delayMs: number): void {
    const existing = chatIdleTimers.get(chatSessionId);
    if (existing) clearTimeout(existing);
    if (disposed || tabsOfChat(chatSessionId).length === 0) {
      chatIdleTimers.delete(chatSessionId);
      return;
    }
    const timer = setTimeout(() => {
      chatIdleTimers.delete(chatSessionId);
      void closeChatTabsNow(chatSessionId, "idle").then((deferred) => {
        if (deferred) armChatIdleClose(chatSessionId, AUTO_CLOSE_RETRY_MS);
        else setAutoCloseAt(chatSessionId, null);
      });
    }, delayMs);
    (timer as { unref?: () => void }).unref?.();
    chatIdleTimers.set(chatSessionId, timer);
    setAutoCloseAt(chatSessionId, Date.now() + delayMs);
  }

  /**
   * The brain's word on one chat: `running` (a turn started; nothing closes),
   * `idle` (a turn ended; its agent tabs close in 15 minutes), `ended` (the
   * chat was closed or deleted; they close now). Returns how many of this
   * collection's tabs the chat holds.
   */
  function chatBrowserLifecycle(chatSessionId: string, state: "running" | "idle" | "ended"): number {
    bumpChatGeneration(chatSessionId);
    const count = tabsOfChat(chatSessionId).length;
    if (state === "running") {
      cancelChatIdleClose(chatSessionId);
      return count;
    }
    if (state === "idle") {
      if (count > 0) armChatIdleClose(chatSessionId, CHAT_IDLE_CLOSE_MS);
      return count;
    }
    cancelChatIdleClose(chatSessionId);
    if (count > 0) {
      void closeChatTabsNow(chatSessionId, "ended").then((deferred) => {
        if (deferred) armChatIdleClose(chatSessionId, AUTO_CLOSE_RETRY_MS);
      });
    }
    return count;
  }

  const lastAgentTouchMs = (tab: BrowserTabState): number => Math.max(
    Date.parse(tab.createdAt) || 0,
    tab.ownerLastActiveAt ? Date.parse(tab.ownerLastActiveAt) || 0 : 0,
    tab.lastAgentInputAtMs ?? 0,
  );
  const sweepStaleAgentTabs = (): void => {
    if (disposed) return;
    for (const tab of [...tabs]) refreshDetachedTabThrottling(tab);
    for (const tab of [...tabs]) {
      void maybeSleepTab(tab).catch((error: unknown) => logger()?.warn("built_in_browser.tab_sleep_failed", {
        tabId: tab.id,
        err: error instanceof Error ? error.message : String(error),
      }));
    }
    const cutoff = Date.now() - STALE_AGENT_TAB_MS;
    for (const tab of [...tabs]) {
      if (tab.webContents.isDestroyed() || !isAgentWorkTab(tab) || tab.autoCloseAtMs != null) continue;
      if (tabBusyForAutoClose(tab) || lastAgentTouchMs(tab) > cutoff) continue;
      void closeTab({ tabId: tab.id }).then(
        () => logger()?.info("built_in_browser.tab_auto_closed", { tabId: tab.id, reason: "stale" }),
        (error: unknown) => logger()?.warn("built_in_browser.tab_auto_close_failed", {
          tabId: tab.id,
          reason: "stale",
          err: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  };
  const staleSweepTimer = setInterval(sweepStaleAgentTabs, STALE_SWEEP_INTERVAL_MS);
  (staleSweepTimer as { unref?: () => void }).unref?.();

  /** Each tab's queued remote input (`sendRemoteHumanInput`); an entry lives only while input runs. */
  const remoteInputChains = new Map<string, Promise<void>>();

  /** The person keeps a tab: ADE will not close it on its own. */
  function keepTabForPerson(tab: BrowserTabState, reason: "input" | "keep"): void {
    if (tab.keptByPerson) return;
    tab.keptByPerson = true;
    tab.autoCloseAtMs = null;
    logger()?.info("built_in_browser.tab_kept", { tabId: tab.id, reason });
    emitStatus();
  }

  /** This collection holds the tab (and it is alive). */
  function hasLiveTab(tabId: string): boolean {
    return tabs.some((tab) => tab.id === tabId && !tab.webContents.isDestroyed());
  }

  /**
   * A frame of one tab for a viewer on another machine (a desktop pinned to
   * this one, the phone), with what the tab is showing. See
   * `watchTabForRemote` for the lease the poll renews.
   */
  function captureTabFrameForRemote(input: {
    tabId: string;
    maxWidth?: number | null;
    viewport?: BuiltInBrowserRemoteViewport | null;
  }): BuiltInBrowserRemoteTabFrame | null {
    const tab = tabs.find((entry) => entry.id === input.tabId && !entry.webContents.isDestroyed());
    if (!tab) return null;
    const { frame, ...viewport } = tabCapabilities.watchTabForRemote({
      tabId: tab.id,
      maxWidth: input.maxWidth ?? null,
      viewport: input.viewport ?? null,
    });
    const status = tabStatus(tab);
    return {
      tabId: tab.id,
      url: status.url,
      title: status.title,
      isLoading: status.isLoading,
      frame,
      ...viewport,
      pendingHttpAuth: status.pendingHttpAuth ?? null,
      // The reason only; the URL is already in the frame.
      loadError: status.loadError ? { code: status.loadError.code, description: status.loadError.description } : null,
      // Tells a desktop or web viewer it may send `viewport.mobile: false`.
      supportsDesktopViewport: true,
    };
  }

  /**
   * A person on another machine took control and clicked, scrolled or typed.
   * Coordinates arrive as fractions of the frame they saw, so the viewer's
   * picture size never matters. A person's input keeps the tab theirs.
   */
  async function sendRemoteHumanInput(input: { tabId: string; event: BuiltInBrowserRemoteInputEvent }): Promise<{ ok: boolean }> {
    const tab = tabs.find((entry) => entry.id === input.tabId && !entry.webContents.isDestroyed());
    if (!tab) return { ok: false };
    const wc = tab.webContents;
    const event = input.event;
    if (event.type === "httpAuth") {
      // Only the pending challenge's own id is answered: a viewer that saw an
      // older one (answered on the desktop, or replaced by a retry) is refused.
      const answered = httpAuthControllerFor(wc)?.answer(
        event.challengeId,
        event.cancel ? null : { username: event.username, password: event.password },
      );
      if (!answered?.ok) return { ok: false };
      keepTabForPerson(tab, "input");
      return { ok: true };
    }
    // One event at a time per tab, in arrival order: a keystroke routed into
    // a cross-site frame waits on the debugger, and the next one must not
    // overtake it (characters dropped or swapped). The chain removes itself
    // once it drains, so a closed tab leaves nothing behind.
    const previous = remoteInputChains.get(tab.id) ?? Promise.resolve();
    const run = previous.then(() => dispatchRemoteHumanInput(tab, event));
    const tail = run.then(() => undefined, () => undefined);
    remoteInputChains.set(tab.id, tail);
    void tail.then(() => {
      if (remoteInputChains.get(tab.id) === tail) remoteInputChains.delete(tab.id);
    });
    return run;
  }

  /** One remote click, scroll, key or text, after every earlier one for this tab finished. */
  async function dispatchRemoteHumanInput(
    tab: BrowserTabState,
    event: Exclude<BuiltInBrowserRemoteInputEvent, { type: "httpAuth" }>,
  ): Promise<{ ok: boolean }> {
    // The tab may have closed while earlier input ran.
    if (tab.webContents.isDestroyed() || !tabs.includes(tab)) return { ok: false };
    const wc = tab.webContents;
    // The frame is the page as drawn, so a fraction of it is a fraction of the
    // page's viewport. Under a device preset or the recording viewport
    // Chromium draws the page smaller (the override's `scale`) and reads input
    // in drawn pixels, the same mapping `dispatchPageMouseEvent` makes.
    // `css` is the page's viewport point (what the hit test reads), `drawn`
    // the same point as `sendInputEvent` takes it.
    const locatePoint = async (at: { x: number; y: number }): Promise<{
      css: { x: number; y: number };
      drawn: { x: number; y: number };
    } | null> => {
      const fx = Math.min(1, Math.max(0, Number(at.x) || 0));
      const fy = Math.min(1, Math.max(0, Number(at.y) || 0));
      // Under an emulation the drawn picture is the device's size. Not
      // `innerWidth`: a mobile page with no viewport meta lays out at 980 CSS
      // pixels inside a 390-wide device, and a tap mapped by that misses.
      if (tab.emulation) {
        const scale = tabCapabilities.emulationInputScale(tab);
        const css = { x: fx * tab.emulation.width, y: fy * tab.emulation.height };
        return { css, drawn: { x: Math.round(css.x * scale), y: Math.round(css.y * scale) } };
      }
      // Null when the page cannot say its size (mid-navigation, crashed, or
      // blocked on HTTP sign-in): bounded so a suspended renderer never stalls
      // the tab's remote input queue.
      const size = await withTimeout(
        wc.executeJavaScript("[window.innerWidth, window.innerHeight]", true),
        1_500,
        "Remote viewport size read timed out.",
      ).catch(() => null) as [number, number] | null;
      if (!size || !(size[0] > 0) || !(size[1] > 0)) return null;
      const zoom = wc.getZoomFactor?.() ?? 1;
      const drawScale = recordingViewport.inputScale(tab);
      const css = { x: fx * size[0], y: fy * size[1] };
      return { css, drawn: { x: Math.round(css.x * zoom * drawScale), y: Math.round(css.y * zoom * drawScale) } };
    };
    const point = async (at: { x: number; y: number }): Promise<{ x: number; y: number } | null> =>
      (await locatePoint(at))?.drawn ?? null;
    if (event.type === "click") {
      const at = await locatePoint(event);
      if (!at) return { ok: false };
      // On a tab the desktop has not focused, a click over a cross-site
      // iframe goes to that frame's session; scroll stays on the page.
      const routed = await sendRemoteClickToCrossSiteFrame(tab, at.css);
      if (routed === "failed") return { ok: false };
      if (routed === "frame") {
        keepTabForPerson(tab, "input");
        return { ok: true };
      }
      const { x, y } = at.drawn;
      wc.sendInputEvent({ type: "mouseMove", x, y });
      wc.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
      wc.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
    } else if (event.type === "scroll") {
      const at = await point(event);
      if (!at) return { ok: false };
      const { x, y } = at;
      const deltaY = Math.max(-2_000, Math.min(2_000, Number(event.deltaY) || 0));
      wc.sendInputEvent({ type: "mouseWheel", x, y, deltaX: 0, deltaY: -deltaY, canScroll: true } as Electron.MouseWheelInputEvent);
    } else if (event.type === "key") {
      const key = typeof event.key === "string" ? event.key.slice(0, 32) : "";
      if (!key) return { ok: false };
      const keyEvents = remoteKeyEvents(key);
      const routed = keyEvents
        ? await sendRemoteInputToFocusedFrame(wc, async (sessionId) => {
          await sendDebuggerCommand(wc, "Input.dispatchKeyEvent", keyEvents.down, sessionId);
          await sendDebuggerCommand(wc, "Input.dispatchKeyEvent", keyEvents.up, sessionId);
        })
        : "tab";
      if (routed === "failed") return { ok: false };
      if (routed === "tab") {
        wc.sendInputEvent({ type: "keyDown", keyCode: key });
        wc.sendInputEvent({ type: "keyUp", keyCode: key });
      }
    } else if (event.type === "text") {
      const text = typeof event.text === "string" ? event.text.slice(0, 2_000) : "";
      if (!text) return { ok: false };
      const routed = await sendRemoteInputToFocusedFrame(wc, (sessionId) =>
        sendDebuggerCommand(wc, "Input.insertText", { text }, sessionId).then(() => undefined));
      if (routed === "failed") return { ok: false };
      if (routed === "tab") wc.insertText(text);
    } else {
      return { ok: false };
    }
    keepTabForPerson(tab, "input");
    return { ok: true };
  }

  /**
   * A remote viewer's typing into a tab the desktop has not focused, whose
   * focus is inside a cross-site iframe (Stripe card fields, embedded SSO):
   * the tab's own input path drops it, so it goes to that frame's session,
   * as an agent's typing does (`createBrowserFocusedFrameInput`).
   * `tab`: send it the usual way. `failed`: the frame went away mid-input.
   */
  async function sendRemoteInputToFocusedFrame(
    wc: WebContents,
    send: (sessionId: string) => Promise<void>,
  ): Promise<"frame" | "tab" | "failed"> {
    if (typeof wc.isFocused === "function" && wc.isFocused()) return "tab";
    try {
      return await withTemporaryDebugger(wc, () => focusedFrameInput.withInputSession(wc, async (sessionId) => {
        if (!sessionId) return "tab" as const;
        await send(sessionId);
        return "frame" as const;
      }));
    } catch (error) {
      logger()?.warn("built_in_browser.remote_frame_input_failed", { err: errorMessage(error) });
      return "failed";
    }
  }

  /**
   * A remote viewer's click on a tab the desktop has not focused, over a
   * cross-site iframe: the tab's own input path lands it on the outer page,
   * so it goes to that frame's session, as an agent's click does
   * (`createBrowserPointFrameInput`). `tab`: send it the usual way. `failed`:
   * the frame went away mid-click.
   */
  async function sendRemoteClickToCrossSiteFrame(
    tab: BrowserTabState,
    point: { x: number; y: number },
  ): Promise<"frame" | "tab" | "failed"> {
    const wc = tab.webContents;
    if (typeof wc.isFocused === "function" && wc.isFocused()) return "tab";
    try {
      const routed = await withTemporaryDebugger(wc, () =>
        clickInCrossSiteFrameAt(tab, point, { button: "left", clickCount: 1 }));
      return routed ? "frame" : "tab";
    } catch (error) {
      logger()?.warn("built_in_browser.remote_frame_click_failed", { err: errorMessage(error) });
      return "failed";
    }
  }

  /** The tab strip's Keep: renderer-only, never an agent command. */
  function keepTab(input: BuiltInBrowserTabArgs): BuiltInBrowserStatus {
    const tabId = input.tabId?.trim();
    if (!tabId) throw new Error("Browser tab id is required.");
    const tab = tabs.find((entry) => entry.id === tabId);
    if (!tab) throw new AdeExpectedError(`Browser tab not found: ${tabId}`, "user");
    keepTabForPerson(tab, "keep");
    return scopeStatusForInput(getStatus(), input);
  }

  /**
   * A lane was deleted or archived. Its agent tabs nobody kept close now (or
   * when they stop being on screen); every other tab it held stays open and
   * becomes free. Its chats are gone, so nothing would ever renew or drop
   * their leases, and every other agent would see the tabs as taken until the
   * lease ran out. A handed-off tab is handed back to nobody.
   */
  function releaseLane(laneId: string): number {
    const laneChats = new Set<string>();
    for (const tab of tabs) {
      if (tab.webContents.isDestroyed() || !isAgentWorkTab(tab)) continue;
      const tabLane = tab.ownerLaneId ?? tab.openedByLaneId;
      const chat = tab.ownerChatSessionId ?? tab.openedByChatSessionId;
      if (tabLane === laneId && chat) laneChats.add(chat);
    }
    for (const chatSessionId of laneChats) {
      cancelChatIdleClose(chatSessionId);
      void closeChatTabsNow(chatSessionId, "lane").then((deferred) => {
        if (deferred) armChatIdleClose(chatSessionId, AUTO_CLOSE_RETRY_MS);
      });
    }
    let released = 0;
    for (const tab of tabs) {
      let changed = false;
      if (tab.ownerLaneId === laneId) {
        tab.ownerLaneId = null;
        tab.ownerChatSessionId = null;
        tab.ownerClaimedAt = null;
        tab.ownerLastActiveAt = null;
        tab.ownerLeaseExpiresAt = null;
        tab.agentNavigationGuard = null;
        changed = true;
      }
      if (tab.handoff?.previousOwner.laneId === laneId) {
        tab.handoff.previousOwner = { laneId: null, chatSessionId: null };
        changed = true;
      }
      if (tab.groupLaneId === laneId) {
        tab.groupLaneId = null;
        changed = true;
      }
      if (changed) released += 1;
    }
    if (released > 0) emitStatus();
    return released;
  }

  async function requestOriginAccess(
    input: BuiltInBrowserRequestOriginAccessArgs = {},
  ): Promise<BuiltInBrowserOriginAccessResult> {
    await args.waitForProfileMigration();
    await tabRestorationPromise;
    // The answer covers the caller, not a tab, so asking needs no tab. A named
    // tab or session is still resolved (and must exist) so it can be claimed.
    const targetsTab = Boolean(stringOrNull(input.tabId) || stringOrNull(input.sessionId));
    const isAgent = Boolean(stringOrNull(input.chatSessionId) || stringOrNull(input.laneId));
    // An agent asking with no tab named claims its own tab, never the one in front.
    const tab = targetsTab
      ? targetTabFromInput(input, "No active browser tab.")
      : isAgent
        ? reusableOwnedTabForInput(input)
        : tabs.length > 0 ? targetTabFromInput(input, "No active browser tab.") : null;
    if (tab) {
      assertHandoffAllowsAgentAction(tab, input);
      assertTabLeaseAvailable(tab, input);
    }
    const result = await args.agentAccessController.authorizeUrl(
      tab?.webContents.getURL() ?? null,
      input,
      `The agent asked to use the ${BRAND.NAME} browser.`,
      { waitBudgetMs: BUILT_IN_BROWSER_APPROVAL_CALL_BUDGET_MS },
    );
    if (!result.granted) {
      throw new BuiltInBrowserApprovalBlockedError(stringOrNull(input.chatSessionId) ? "chat" : "lane");
    }
    if (!tab) return { ...result, status: scopeStatusForInput(getStatus(), input) };
    reclaimTabForHumanNavigation(tab, input);
    claimTabOwnerFromInput(tab, input);
    emitStatus();
    return { ...result, status: scopeStatusForInput(getStatus(), input) };
  }

  function claim(input: BuiltInBrowserClaimArgs = {}): BuiltInBrowserStatus {
    const tabId = stringOrNull(input.tabId);
    const tab = tabId ? tabById(tabId) : activeTab();
    if (tabId && !tab) throw new AdeExpectedError(`Browser tab not found: ${tabId}`, "user");
    if (tab) assertHandoffAllowsAgentAction(tab, input);
    if (tab) prepareAgentReadTab(tab, input);
    emitStatus();
    return scopeStatusForInput(getStatus(), input);
  }

  /* ── Login handoff ─────────────────────────────────────────────────────── */

  const notifyHandoffListener = (event: BuiltInBrowserHandoffLifecycleEvent): void => {
    try {
      args.onHandoff?.(event);
    } catch (error) {
      // The hand-raise is a courtesy on top of the ownership flip. If the chat
      // side throws, the browser must still be in the human's hands.
      logger()?.warn("built_in_browser.handoff_listener_failed", {
        kind: event.kind,
        tabId: event.tabId,
        err: error instanceof Error ? error.message : String(error),
      });
    }
  };

  /**
   * Close an open handoff and put the tab back in the agent's hands.
   *
   * Every exit path funnels through here — the human's `Hand back`, the auto
   * hand-back offer, the timeout timer, and tab close — so the lease restore,
   * the trace entry, the event, and the waiter wake-up cannot drift apart.
   */
  const endHandoffInternal = (
    tab: BrowserTabState,
    endedBy: BuiltInBrowserHandoffEndedBy,
  ): { handoff: BuiltInBrowserTabHandoff; durationMs: number } | null => {
    const handoff = tab.handoff;
    if (!handoff) return null;
    if (handoff.timer) clearTimeout(handoff.timer);
    const snapshot = handoffSnapshot(handoff)!;
    const durationMs = Math.max(0, Date.now() - handoff.startedAtMs);
    tab.handoff = null;
    // Re-issue the suspended lease to the same owner with a fresh TTL. Restoring
    // the ORIGINAL expiry would hand back a tab whose lease had already lapsed
    // during the sign-in the agent itself asked for.
    if (handoff.previousOwner.laneId || handoff.previousOwner.chatSessionId) {
      tab.ownerLaneId = handoff.previousOwner.laneId;
      tab.ownerChatSessionId = handoff.previousOwner.chatSessionId;
      const restoredAt = new Date().toISOString();
      tab.ownerClaimedAt = restoredAt;
      tab.ownerLastActiveAt = restoredAt;
      tab.ownerLeaseExpiresAt = new Date(Date.now() + normalizeLeaseTtlMs(null)).toISOString();
    }
    const traceDraft = beginActionTrace(tab, "handoff-end", {
      reason: handoff.reason,
      endedBy,
      durationMs,
    });
    finishActionTrace(tab, traceDraft, "ok");
    const endedAt = new Date().toISOString();
    emit({ type: "handoff-ended", tabId: tab.id, handoff: snapshot, endedBy, durationMs, endedAt });
    const waiters = [...handoff.waiters];
    handoff.waiters.clear();
    for (const notify of waiters) notify({ endedBy, durationMs });
    notifyHandoffListener({ kind: "ended", tabId: tab.id, handoff: snapshot, endedBy, durationMs });
    logger()?.info("built_in_browser.handoff_ended", {
      tabId: tab.id,
      endedBy,
      durationMs,
    });
    return { handoff: snapshot, durationMs };
  };

  /** Tab teardown path: a closed or crashed tab can never be handed back. */
  const endHandoffForClosedTab = (tab: BrowserTabState): void => {
    if (!tab.handoff) return;
    endHandoffInternal(tab, "tab-closed");
    emitStatus();
  };

  /**
   * Stop the agent's capture surfaces for the duration of a login handoff.
   *
   * A handoff exists precisely because the human is about to type a password,
   * a TOTP code, or walk an OAuth redirect. `assertHandoffAllowsAgentAction`
   * only refuses *new* agent calls; a recording and a network log armed before
   * the handoff keep running through the sign-in and are readable again the
   * moment the tab comes back. So both sinks are closed here, and the buffered
   * log is dropped — an IdP callback carries the authorization code in its URL.
   *
   * Nothing re-arms on hand-back: an agent that wants to record again has to
   * ask again, which is the only version of this the human can reason about.
   */
  const suspendAgentCaptureForHandoff = (tab: BrowserTabState): void => {
    // Flip the flags first and synchronously: `startHandoff` must not return
    // while a CDP network frame or a video chunk can still land in a buffer.
    const recording = tab.recording;
    const wasLoggingNetwork = tab.networkLoggingEnabled;
    tab.recording = null;
    tab.networkLoggingEnabled = false;
    if (recording) {
      // `abort` leaves the partial file in the tab's scratch directory rather
      // than promoting it to a result: it is not proof of anything the agent did.
      try {
        recording.abort();
      } catch (error) {
        logger()?.debug("built_in_browser.handoff_recording_abort_failed", { err: errorMessage(error) });
      }
      emit({
        type: "recording",
        tabId: tab.id,
        recording: null,
        frameCount: 0,
        endedBy: "handoff",
        tabTitle: builtInBrowserTabTitle(tab),
        updatedAt: new Date().toISOString(),
      });
      traceAutoEndedRecording(tab, "handoff");
    }
    if (wasLoggingNetwork) {
      tab.networkLog.clear();
      tab.networkLogPending.clear();
      releaseDebuggerHold(tab, "network");
      const wc = tab.webContents;
      if (!wc.isDestroyed()) {
        void sendDebuggerCommand(wc, "Network.disable").catch((error) => {
          logger()?.debug("built_in_browser.handoff_network_disable_failed", { err: errorMessage(error) });
        });
      }
    }
    if (recording || wasLoggingNetwork) {
      logger()?.info("built_in_browser.handoff_capture_suspended", {
        tabId: tab.id,
        recording: Boolean(recording),
        networkLogging: wasLoggingNetwork,
      });
    }
  };

  function startHandoff(input: BuiltInBrowserStartHandoffArgs): BuiltInBrowserHandoffResult {
    const reason = stringOrNull(input.reason);
    if (!reason) {
      throw new Error("A login handoff needs a --reason so the human knows what to sign in to.");
    }
    const tab = targetTabFromInput(input, "No active browser tab. Open the page that needs a sign-in first.");
    if (tab.handoff) {
      // Idempotent for the requester (a retried CLI call), refused for anyone
      // else so two agents cannot queue behind one human.
      const requester = stringOrNull(input.chatSessionId);
      if (requester && requester === tab.handoff.requestedByChatSessionId) {
        return {
          tabId: tab.id,
          handoff: handoffSnapshot(tab.handoff),
          status: scopeStatusForInput(getStatus(), input),
        };
      }
      throw new BuiltInBrowserHandoffActiveError(tab.id, tab.handoff.reason);
    }
    assertTabLeaseAvailable(tab, input);
    const timeoutMs = normalizeHandoffTimeoutMs(input.timeoutMs);
    const startedAtMs = Date.now();
    const currentUrl = tab.webContents.isDestroyed() ? null : emptyToNull(tab.webContents.getURL());
    const handoff: BrowserTabHandoffState = {
      reason,
      startedAt: new Date(startedAtMs).toISOString(),
      expiresAt: new Date(startedAtMs + timeoutMs).toISOString(),
      requestedByChatSessionId: stringOrNull(input.chatSessionId),
      requestedByLaneId: stringOrNull(input.laneId),
      startedAtOrigin: handoffOrigin(currentUrl),
      previousOwner: {
        laneId: tab.ownerLaneId ?? stringOrNull(input.laneId),
        chatSessionId: tab.ownerChatSessionId ?? stringOrNull(input.chatSessionId),
      },
      startedAtMs,
      timer: null,
      waiters: new Set(),
    };
    tab.handoff = handoff;
    // Suspend the lease rather than leave it in place: the pane's owner text has
    // to read "you own this tab", and a lapsed-lease sweep must not hand the tab
    // to a different agent while the human is mid-login.
    tab.ownerLaneId = null;
    tab.ownerChatSessionId = null;
    tab.ownerClaimedAt = null;
    tab.ownerLastActiveAt = null;
    tab.ownerLeaseExpiresAt = null;
    // The navigation guard exists to keep an agent on the origin it was granted.
    // The human is about to be redirected through an identity provider, so it
    // would block exactly the sign-in the agent asked for.
    tab.agentNavigationGuard = null;
    suspendAgentCaptureForHandoff(tab);
    // A phone watching at phone size gives the tab back: the person signs in
    // at the desktop's own size. `tab.handoff` already blocks it coming back.
    void tabCapabilities.releaseRemoteViewport(tab);
    handoff.timer = setTimeout(() => {
      if (tab.handoff !== handoff) return;
      endHandoffInternal(tab, "timeout");
      emitStatus();
    }, timeoutMs);
    handoff.timer.unref?.();

    const traceDraft = beginActionTrace(tab, "handoff-start", { reason, timeoutMs });
    finishActionTrace(tab, traceDraft, "ok", { sessionId: sessionFromInput(input)?.id ?? null });
    const snapshot = handoffSnapshot(handoff)!;
    emit({ type: "handoff-started", tabId: tab.id, handoff: snapshot, startedAt: handoff.startedAt });
    // Reveal the pane through the same open-request the renderer already honours
    // only when the window is on the Work tab — a handoff must not yank a user
    // out of the tab they are actually looking at.
    requestOpenPanel({ tabId: tab.id });
    emitStatus();
    notifyHandoffListener({ kind: "started", tabId: tab.id, handoff: snapshot });
    logger()?.info("built_in_browser.handoff_started", {
      tabId: tab.id,
      chatSessionId: snapshot.requestedByChatSessionId,
      laneId: snapshot.requestedByLaneId,
      timeoutMs,
    });
    return { tabId: tab.id, handoff: snapshot, status: scopeStatusForInput(getStatus(), input) };
  }

  function endHandoff(input: BuiltInBrowserEndHandoffArgs = {}): BuiltInBrowserHandoffResult {
    const tab = targetTabFromInput(input, "No active browser tab to hand back.");
    const endedBy: BuiltInBrowserHandoffEndedBy = input.endedBy === "auto-offer" ? "auto-offer" : "human";
    const result = endHandoffInternal(tab, endedBy);
    if (result) emitStatus();
    return {
      tabId: tab.id,
      handoff: result?.handoff ?? null,
      status: scopeStatusForInput(getStatus(), input),
    };
  }

  /**
   * Block until the tab's handoff ends. This is what makes `ade browser handoff`
   * naturally pause the agent's next step instead of leaving it to poll status.
   */
  async function waitForHandoff(
    input: BuiltInBrowserWaitForHandoffArgs = {},
  ): Promise<BuiltInBrowserHandoffWaitResult> {
    const tab = targetTabFromInput(input, "No active browser tab to wait on.");
    const handoff = tab.handoff;
    if (!handoff) {
      return { tabId: tab.id, ended: true, endedBy: null, durationMs: null, handoff: null };
    }
    const snapshot = handoffSnapshot(handoff)!;
    const remainingMs = Math.max(1_000, Date.parse(handoff.expiresAt) - Date.now());
    const waitMs = typeof input.timeoutMs === "number" && Number.isFinite(input.timeoutMs)
      ? Math.max(1_000, Math.floor(input.timeoutMs))
      : remainingMs + 5_000;
    const outcome = await new Promise<{ endedBy: BuiltInBrowserHandoffEndedBy; durationMs: number } | null>(
      (resolve) => {
        const notify = (result: { endedBy: BuiltInBrowserHandoffEndedBy; durationMs: number }): void => {
          clearTimeout(timer);
          resolve(result);
        };
        const timer = setTimeout(() => {
          handoff.waiters.delete(notify);
          resolve(null);
        }, waitMs);
        timer.unref?.();
        handoff.waiters.add(notify);
      },
    );
    return {
      tabId: tab.id,
      ended: Boolean(outcome),
      endedBy: outcome?.endedBy ?? null,
      durationMs: outcome?.durationMs ?? null,
      handoff: outcome ? null : snapshot,
    };
  }

  function startSession(input: BuiltInBrowserStartSessionArgs = {}): BuiltInBrowserSessionResult {
    const tab = targetTabFromInput(input, "No active browser tab. Open a tab before starting a browser session.");
    prepareAgentReadTab(tab, input);
    const now = new Date().toISOString();
    const sessionEntry: BrowserSessionState = {
      id: `bs-${Date.now()}-${randomUUID()}`,
      tabId: tab.id,
      createdAt: now,
      updatedAt: now,
      endedAt: null,
      ownerLaneId: stringOrNull(input.laneId) ?? tab.ownerLaneId,
      ownerChatSessionId: stringOrNull(input.chatSessionId) ?? tab.ownerChatSessionId,
      lastObservationId: null,
      lastTraceEntryId: null,
    };
    browserSessions = [...browserSessions, sessionEntry];
    pruneBrowserSessions();
    emitStatus();
    return { session: sessionSnapshot(sessionEntry), status: scopeStatusForInput(getStatus(), input) };
  }

  function listSessions(input: BuiltInBrowserListSessionsArgs = {}): BuiltInBrowserSessionsResult {
    pruneDestroyedTabs();
    const tabId = stringOrNull(input.tabId);
    const laneId = stringOrNull(input.laneId);
    const chatSessionId = stringOrNull(input.chatSessionId);
    if (tabId) {
      const tab = tabById(tabId);
      if (!tab) throw new AdeExpectedError(`Browser tab not found: ${tabId}`, "user");
      prepareAgentReadTab(tab, input);
    }
    const sessions = browserSessions
      .filter((entry) => (input.includeEnded ? true : !entry.endedAt))
      .filter((entry) => (tabId ? entry.tabId === tabId : true))
      .filter((entry) => (chatSessionId ? entry.ownerChatSessionId === chatSessionId : true))
      .filter((entry) => (laneId ? entry.ownerLaneId === laneId : true))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .map(sessionSnapshot);
    return { sessions };
  }

  function endSession(input: BuiltInBrowserEndSessionArgs): BuiltInBrowserSessionResult {
    const sessionId = stringOrNull(input.sessionId);
    if (!sessionId) throw new Error("Browser session id is required.");
    const entry = browserSessions.find((sessionEntry) => sessionEntry.id === sessionId) ?? null;
    if (!entry) throw new AdeExpectedError(`Browser session not found: ${sessionId}`, "user");
    const tab = tabById(entry.tabId);
    if (tab) prepareAgentReadTab(tab, input);
    if (!input.force) {
      const laneId = stringOrNull(input.laneId);
      const chatSessionId = stringOrNull(input.chatSessionId);
      if (chatSessionId && entry.ownerChatSessionId && chatSessionId !== entry.ownerChatSessionId) {
        throw new Error(`Browser session ${sessionId} is owned by chat ${entry.ownerChatSessionId}.`);
      }
      if (laneId && entry.ownerLaneId && laneId !== entry.ownerLaneId) {
        throw new Error(`Browser session ${sessionId} is owned by lane ${entry.ownerLaneId}.`);
      }
    }
    if (!entry.endedAt) {
      const now = new Date().toISOString();
      entry.endedAt = now;
      entry.updatedAt = now;
    }
    pruneBrowserSessions();
    emitStatus();
    return { session: sessionSnapshot(entry), status: scopeStatusForInput(getStatus(), input) };
  }

  const requestOpenPanel = (input: BuiltInBrowserOpenPanelArgs = {}): BuiltInBrowserStatus => {
    const status = getStatus();
    const requestedTab = tabById(input.tabId) ?? activeTab();
    const tabId = stringOrNull(input.tabId) ?? requestedTab?.id ?? status.activeTabId;
    const url = stringOrNull(input.url) ?? (requestedTab && !requestedTab.webContents.isDestroyed() ? emptyToNull(requestedTab.webContents.getURL()) : null) ?? status.url;
    emit({
      type: "open-request",
      status,
      tabId,
      url,
      requestedAt: new Date().toISOString(),
    });
    return scopeStatusForInput(status, input);
  };

  async function showPanel(input: BuiltInBrowserOpenPanelArgs = {}): Promise<BuiltInBrowserStatus> {
    const tabId = stringOrNull(input.tabId);
    const url = stringOrNull(input.url);
    if (url) {
      return navigate({
        projectRoot: input.projectRoot,
        url,
        tabId,
        openPanel: true,
        laneId: input.laneId,
        chatSessionId: input.chatSessionId,
        force: input.force,
        leaseTtlMs: input.leaseTtlMs,
      });
    }
    if (tabId) {
      return switchTab({
        projectRoot: input.projectRoot,
        tabId,
        openPanel: true,
        laneId: input.laneId,
        chatSessionId: input.chatSessionId,
        force: input.force,
        leaseTtlMs: input.leaseTtlMs,
      });
    }
    return requestOpenPanel(input);
  }

  async function setBounds(nextBounds: BuiltInBrowserBoundsArgs): Promise<BuiltInBrowserStatus> {
    await tabRestorationPromise;
    if (disposed) return scopeStatusForInput(getStatus(), nextBounds);
    const normalized: BuiltInBrowserFrame = {
      x: normalizeDimension(nextBounds.x),
      y: normalizeDimension(nextBounds.y),
      width: normalizeDimension(nextBounds.width),
      height: normalizeDimension(nextBounds.height),
    };
    const nextVisible = nextBounds.visible && normalized.width > 0 && normalized.height > 0;
    // A hidden tab is parked at its device's full size, whatever fit the
    // closing pane last measured (0 once it reaches nothing). A visible pane's
    // tiny fit is the smallest scale, not "no scale" (which the clamp reads as 1).
    const nextScale = clampBuiltInBrowserEmulationViewScale(
      typeof nextBounds.scale === "number" && nextVisible
        ? Math.max(nextBounds.scale, BUILT_IN_BROWSER_MIN_EMULATION_VIEW_SCALE)
        : 1,
    );
    const scaleChanged = nextScale !== emulationViewScale;
    const unchanged = (
      normalized.x === bounds.x
      && normalized.y === bounds.y
      && normalized.width === bounds.width
      && normalized.height === bounds.height
      && nextVisible === visible
      && !scaleChanged
    );
    if (unchanged) {
      // The same placement again is how a pane says "the page should be on
      // screen and is not". When the front tab's view has left the window
      // (another surface's hide, a window rebind), attach it again rather
      // than answer "nothing changed" over a blank pane.
      const front = visible ? activeTab() : null;
      if (front?.view && win && !win.isDestroyed() && !win.contentView.children.includes(front.view)) {
        logger()?.info("built_in_browser.view_reattached", { tabId: front.id });
        attachViewsToCurrentWindow();
      }
      return scopeStatusForInput(getStatus(), nextBounds);
    }
    bounds = normalized;
    visible = nextVisible;
    emulationViewScale = nextScale;
    // A resize changes the fit factor, and the fit factor is part of the
    // override. Only emulating tabs care; everything else is already laid out
    // at the view's own size.
    if (scaleChanged) {
      for (const tab of tabs) {
        if (tab.emulation) tabCapabilities.reapplyTabEmulation(tab);
      }
    }
    // Showing the pane must not conjure a tab: closing the last tab is how a
    // person says "I'm done", and re-opening one behind their back is what made
    // the browser reappear on google.com every time. Zero tabs is a valid state
    // and the pane renders its launchpad for it.
    if (visible || tabs.length) {
      attachViewsToCurrentWindow();
    }
    emitStatus();
    return scopeStatusForInput(getStatus(), nextBounds);
  }

  async function navigate(input: BuiltInBrowserNavigateArgs): Promise<BuiltInBrowserStatus> {
    addSentryBreadcrumb("browser", "navigate: waiting for profile migration");
    await args.waitForProfileMigration();
    addSentryBreadcrumb("browser", "navigate: waiting for tab restore");
    await tabRestorationPromise;
    const targetUrl = normalizeBrowserUrl(input.url);
    const isolation = isolatedSessions.forInput(input);
    const explicitNewTab = Boolean(input.newTab);
    const reuseOwnedTab = Boolean(input.reuseOwnedTab) && !explicitNewTab && !input.tabId;
    // A chat never drifts between identities by reusing a tab: only a tab in
    // the sign-in this call asked for (the shared one when it asked for none).
    const inRequestedSignIn = (tab: BrowserTabState): boolean => (
      (tab.isolation?.partition ?? null) === (isolation?.partition ?? null)
    );
    const reusableOwnedTab = reuseOwnedTab ? reusableOwnedTabForInput(input, inRequestedSignIn) : null;
    // An isolated open never lands in whatever tab happens to be active: that
    // tab is in some other sign-in.
    let createNewTab = explicitNewTab
      || (reuseOwnedTab && !reusableOwnedTab)
      || (Boolean(isolation) && !input.tabId && !reusableOwnedTab);
    const shouldActivate = input.openPanel === true || input.activate !== false || !activeTabId;
    if (createNewTab && tabs.length >= tabLimit()) {
      throw tabLimitError(input);
    }
    // Validate tabId BEFORE any side effects (stopInspect/clearSelection) so an invalid id
    // doesn't leave the service with cleared inspect/selection state.
    let existingTab: BrowserTabState | null = null;
    if (!createNewTab && input.tabId) {
      existingTab = tabs.find((entry) => entry.id === input.tabId) ?? null;
      if (!existingTab) throw new AdeExpectedError(`Browser tab not found: ${input.tabId}`, "user");
      if (isolation && existingTab.isolation?.partition !== isolation.partition) {
        throw new Error(
          `Browser tab ${input.tabId} is not in the isolated profile "${isolation.profile}". A tab's sign-in is fixed when it opens; open a new tab with that profile instead.`,
        );
      }
    } else if (reusableOwnedTab) {
      existingTab = reusableOwnedTab;
    }
    const leaseTarget = createNewTab ? null : existingTab ?? activeTab();
    if (leaseTarget) assertHandoffAllowsAgentAction(leaseTarget, input);
    if (leaseTarget) assertTabLeaseAvailable(leaseTarget, input);
    await args.agentAccessController.requireUrlAccess(
      targetUrl,
      input,
      "The agent requested navigation to this browser origin.",
      { waitBudgetMs: BUILT_IN_BROWSER_APPROVAL_CALL_BUDGET_MS },
    );
    // Decide reuse again now that approval is in: the answer can take a human
    // minutes, and every open this chat issued meanwhile waited on the same
    // prompt. Deciding before the wait let each of them see "no owned tab yet"
    // and open its own — three example.com tabs for one intent.
    if (reuseOwnedTab && !reusableOwnedTab) {
      const ownedNow = reusableOwnedTabForInput(input, inRequestedSignIn);
      if (ownedNow) {
        assertHandoffAllowsAgentAction(ownedNow, input);
        assertTabLeaseAvailable(ownedNow, input);
        existingTab = ownedNow;
        createNewTab = false;
      }
    }
    // A sign-in whose last tab just closed is still being wiped; a tab made in
    // it now would lose whatever it signs in to when the wipe lands.
    if (createNewTab && isolation) await isolatedSessions.whenReady(isolation);
    const targetTabBeforeNavigate = createNewTab ? null : existingTab ?? activeTab();
    const targetIsInspectTab = Boolean(inspecting && targetTabBeforeNavigate && targetTabBeforeNavigate.id === activeTabId);
    const nextActiveTabId = shouldActivate ? existingTab?.id ?? null : activeTabId;
    const switchingTabs = shouldActivate && (createNewTab || (nextActiveTabId ? nextActiveTabId !== activeTabId : input.tabId && input.tabId !== activeTabId));
    if (switchingTabs || targetIsInspectTab) {
      await stopInspectQuietly("built_in_browser.navigate_stop_inspect_failed");
    }
    if (switchingTabs) {
      clearSelectionInternal();
    }
    let tab = createNewTab ? createTabState(isolation) : null;
    if (tab) {
      stampOpenedBy(tab, input);
      tabs = [...tabs, tab];
      if (shouldActivate) activeTabId = tab.id;
    } else if (existingTab) {
      tab = existingTab;
      if (shouldActivate) activeTabId = tab.id;
    } else {
      tab = ensureActiveTab();
    }
    reclaimTabForHumanNavigation(tab, input);
    claimTabOwnerFromInput(tab, input);
    assignTabGroupLane(tab, input);
    armAgentNavigationGuard(tab, input);
    const wc = tab.webContents;
    attachViewsToCurrentWindow();
    void noteDemoAction(tab, input, "navigate", { label: demoUrlHost(targetUrl) });
    addSentryBreadcrumb("browser", "navigate: loading", { origin: urlForBrowserLog(targetUrl) });
    tab.pendingRestoreUrl = null;
    await loadUrlSafely(wc, targetUrl);
    if (input.openPanel) {
      requestOpenPanel({ url: targetUrl, tabId: tab.id, laneId: input.laneId, chatSessionId: input.chatSessionId });
    }
    emitStatus();
    return { ...scopeStatusForInput(getStatus(), input), targetTabId: tab.id, targetTabCreated: createNewTab };
  }

  async function createTab(input: BuiltInBrowserCreateTabArgs = {}): Promise<BuiltInBrowserStatus> {
    await args.waitForProfileMigration();
    await tabRestorationPromise;
    if (tabs.length >= tabLimit()) {
      throw tabLimitError(input);
    }
    // Normalize URL and profile up front so we don't leave an orphan tab, or
    // side effects, on invalid input.
    const normalizedUrl = input.url ? normalizeBrowserUrl(input.url) : null;
    const isolation = isolatedSessions.forInput(input);
    await args.agentAccessController.requireUrlAccess(
      normalizedUrl,
      input,
      "The agent requested a new tab at this browser origin.",
      { waitBudgetMs: BUILT_IN_BROWSER_APPROVAL_CALL_BUDGET_MS },
    );
    const willActivate = input.activate !== false || !activeTabId;
    if (willActivate) {
      await stopInspectQuietly("built_in_browser.create_tab_stop_inspect_failed");
      clearSelectionInternal();
    }
    if (isolation) await isolatedSessions.whenReady(isolation);
    const tab = createTabState(isolation);
    // No URL means "give me somewhere to start": the tab stays on about:blank
    // and the pane renders its launchpad. ADE never picks a home page for you,
    // and never issues a request you did not ask for.
    tab.isLaunchpad = !normalizedUrl;
    stampOpenedBy(tab, input);
    claimTabOwnerFromInput(tab, input);
    assignTabGroupLane(tab, input);
    armAgentNavigationGuard(tab, input);
    tabs = [...tabs, tab];
    if (willActivate) activeTabId = tab.id;
    attachViewsToCurrentWindow();
    if (normalizedUrl) {
      await loadUrlSafely(tab.webContents, normalizedUrl);
    }
    if (input.openPanel) {
      requestOpenPanel({ url: normalizedUrl, tabId: tab.id, laneId: input.laneId, chatSessionId: input.chatSessionId });
    }
    emitStatus();
    return { ...scopeStatusForInput(getStatus(), input), targetTabId: tab.id, targetTabCreated: true };
  }

  /**
   * "Attach to chat": the person hands a tab to one chat. The tab's lease moves
   * to that chat (or is dropped, for a chat that does not exist yet), so the
   * agent's `ade browser claim` is not refused by another chat's lease.
   * Renderer-only — deliberately absent from the desktop-bridge allowlist, so
   * an agent can never reassign a tab this way.
   */
  function handTabToChat(input: BuiltInBrowserTabArgs): BuiltInBrowserStatus {
    const tabId = input.tabId?.trim();
    if (!tabId) throw new Error("Browser tab id is required.");
    const tab = tabs.find((entry) => entry.id === tabId);
    if (!tab) throw new AdeExpectedError(`Browser tab not found: ${tabId}`, "user");
    if (tab.handoff) throw new Error("Someone is signing in on this tab. Hand it back before attaching it to a chat.");
    const chatSessionId = stringOrNull(input.chatSessionId);
    const laneId = chatSessionId ? stringOrNull(input.laneId) : null;
    tab.keptByPerson = true;
    tab.autoCloseAtMs = null;
    tab.ownerChatSessionId = chatSessionId;
    tab.ownerLaneId = laneId;
    tab.ownerClaimedAt = chatSessionId ? new Date().toISOString() : null;
    tab.ownerLastActiveAt = chatSessionId ? tab.ownerClaimedAt : null;
    tab.ownerLeaseExpiresAt = chatSessionId
      ? new Date(Date.now() + normalizeLeaseTtlMs(null)).toISOString()
      : null;
    tab.agentNavigationGuard = null;
    assignTabGroupLane(tab, { laneId });
    emitStatus();
    return scopeStatusForInput(getStatus(), input);
  }

  async function switchTab(input: BuiltInBrowserTabArgs): Promise<BuiltInBrowserStatus> {
    const tabId = input.tabId?.trim();
    if (!tabId) throw new Error("Browser tab id is required.");
    const tab = tabs.find((entry) => entry.id === tabId);
    if (!tab) throw new AdeExpectedError(`Browser tab not found: ${tabId}`, "user");
    await prepareAgentReadTabAsync(tab, input, "The agent requested access to switch to this browser tab.");
    const wasDifferentTab = tab.id !== activeTabId;
    if (wasDifferentTab) {
      await stopInspectQuietly("built_in_browser.switch_tab_stop_inspect_failed");
    }
    activeTabId = tab.id;
    if (wasDifferentTab) {
      clearSelectionInternal();
    }
    attachViewsToCurrentWindow();
    if (input.openPanel) {
      requestOpenPanel({ tabId: tab.id, laneId: input.laneId, chatSessionId: input.chatSessionId });
    }
    emitStatus();
    return scopeStatusForInput(getStatus(), input);
  }

  async function closeTab(input: BuiltInBrowserTabArgs): Promise<BuiltInBrowserStatus> {
    const tabId = input.tabId?.trim();
    if (!tabId) throw new Error("Browser tab id is required.");
    const closing = tabs.find((entry) => entry.id === tabId);
    if (!closing) throw new AdeExpectedError(`Browser tab not found: ${tabId}`, "user");
    // Any agent may close any tab, one another chat holds included: a tab whose
    // chat stopped working would otherwise sit in the cap until a person found
    // it. The skill tells agents to check the owner first. Two things still
    // stop it: a person signing in on the tab (handoff), and the person's
    // answer on whether this chat may use the browser at all.
    await args.waitForProfileMigration();
    assertHandoffAllowsAgentAction(closing, input);
    await args.agentAccessController.requireUrlAccess(
      closing.webContents.isDestroyed() ? null : closing.webContents.getURL(),
      input,
      "The agent requested access to close this browser tab.",
      { waitBudgetMs: BUILT_IN_BROWSER_APPROVAL_CALL_BUDGET_MS },
    );
    const closedTab = closing.webContents.isDestroyed() ? null : tabStatus(closing);
    if (tabId === activeTabId) {
      await stopInspectQuietly("built_in_browser.close_tab_stop_inspect_failed");
    }
    // Find the tab again after the awaits: closes run concurrently (the
    // cleanup sweep, a group's "Close tabs"), and a position taken before
    // them would now name a different tab.
    const index = tabs.indexOf(closing);
    if (index < 0) return { ...scopeStatusForInput(getStatus(), input), closedTab };
    const [removed] = tabs.splice(index, 1);
    if (removed) {
      parkedTabIds.delete(removed.id);
      loginOffers.forgetTab(removed.id);
      // The close path removes the view itself rather than going through
      // `removeTabViewFromWindow`, so it has to drop the same warming state:
      // an armed timer fires after the tab is gone, re-adds a dead id to
      // `surfacedTabIds` and runs a pointless attach pass, and both collections
      // then grow with every closed tab for the life of the window.
      surfacedTabIds.delete(removed.id);
      surfacedSizes.delete(removed.id);
      clearWarmingTimer(removed.id);
      panelRectSettler.cancel(removed.id);
      tabCapabilities.stopPreviewStreamsForTab(removed.id);
      teardownTabCapabilities(removed);
      MANAGED_BROWSER_WEB_CONTENTS.delete(removed.webContents);
      endSessionsForTab(removed.id);
      if (removed.view && win && !win.isDestroyed()) {
        try {
          win.contentView.removeChildView(removed.view);
        } catch {
          // ignore stale view/window links
        }
      }
      if (removed.ownsWebContents) {
        try {
          removed.webContents.close();
        } catch {
          // ignore shutdown races
        }
      }
    }
    if (lastSelectedTabId === tabId) {
      clearSelectionInternal();
    }
    if (activeTabId === tabId) {
      activeTabId = tabs[Math.max(0, index - 1)]?.id ?? tabs[0]?.id ?? null;
    }
    releaseUnusedIsolatedSessions();
    attachViewsToCurrentWindow();
    emitStatus();
    return { ...scopeStatusForInput(getStatus(), input), closedTab };
  }

  async function reload(input: BuiltInBrowserTabTargetArgs = {}): Promise<BuiltInBrowserStatus> {
    const tab = await prepareTabCapability(input, {
      emptyMessage: "No active browser tab. Open a tab before reloading.",
      consentReason: "The agent requested access to reload this browser tab.",
    });
    reclaimTabForHumanNavigation(tab, input);
    armAgentNavigationGuard(tab, input);
    tab.webContents.reload();
    emitStatus();
    return scopeStatusForInput(getStatus(), input);
  }

  async function goBack(input: BuiltInBrowserTabTargetArgs = {}): Promise<BuiltInBrowserStatus> {
    const tab = await prepareTabCapability(input, {
      emptyMessage: "No active browser tab. Open a tab before navigating back.",
      consentReason: "The agent requested backward navigation in this browser tab.",
    });
    reclaimTabForHumanNavigation(tab, input);
    armAgentNavigationGuard(tab, input);
    const wc = tab.webContents;
    if (wc.canGoBack()) wc.goBack();
    emitStatus();
    return scopeStatusForInput(getStatus(), input);
  }

  async function goForward(input: BuiltInBrowserTabTargetArgs = {}): Promise<BuiltInBrowserStatus> {
    const tab = await prepareTabCapability(input, {
      emptyMessage: "No active browser tab. Open a tab before navigating forward.",
      consentReason: "The agent requested forward navigation in this browser tab.",
    });
    reclaimTabForHumanNavigation(tab, input);
    armAgentNavigationGuard(tab, input);
    const wc = tab.webContents;
    if (wc.canGoForward()) wc.goForward();
    emitStatus();
    return scopeStatusForInput(getStatus(), input);
  }

  /**
   * The person chose to trust the certificate this tab's page failed on.
   *
   * Renderer-only (see the coordinator's `trustCertificate`). The fingerprint
   * must be the one the person was shown: if the page reloaded onto another
   * certificate in between, that one has not been approved.
   */
  async function trustCertificate(input: BuiltInBrowserTrustCertificateArgs): Promise<BuiltInBrowserStatus> {
    const tab = tabById(input.tabId);
    if (!tab) throw new BuiltInBrowserNoTabError("Browser tab not found", input.tabId);
    const problem = tab.loadError?.certificate ?? null;
    const failedUrl = tab.loadError?.url ?? null;
    if (!problem || !failedUrl) {
      throw new AdeExpectedError("This tab has no certificate waiting for approval.", "user");
    }
    if (problem.fingerprint !== input.fingerprint) {
      throw new AdeExpectedError("The page's certificate changed. Reload the page and check it again.", "user");
    }
    if (!args.certificateTrust) throw new Error(`Certificate trust is not available in this ${BRAND.NAME} build.`);
    await args.certificateTrust.trust(tab.isolation?.partition ?? BROWSER_PARTITION, problem);
    if (!tab.webContents.isDestroyed()) {
      tab.loadError = null;
      void loadUrlSafely(tab.webContents, failedUrl).catch(emitError);
    }
    emitStatus();
    return getStatus();
  }

  async function stop(input: BuiltInBrowserTabTargetArgs = {}): Promise<BuiltInBrowserStatus> {
    const tab = await prepareTabCapability(input, {
      emptyMessage: "No active browser tab. Open a tab before stopping a load.",
      consentReason: "The agent requested access to stop this browser tab.",
    });
    const wc = tab.webContents;
    if (wc.isLoading()) wc.stop();
    emitStatus();
    return scopeStatusForInput(getStatus(), input);
  }

  /**
   * Inspect starts and stops run one at a time, so a stop can never land in
   * the middle of a start (or the reverse) and tear down half of a newer run.
   */
  const serializeInspectTransition = <T>(transition: () => Promise<T>): Promise<T> => {
    const next = inspectTransition.then(transition, transition);
    inspectTransition = next.catch(() => {});
    return next;
  };

  function startInspect(input: BuiltInBrowserTabTargetArgs = {}): Promise<BuiltInBrowserStatus> {
    return serializeInspectTransition(() => startInspectNow(input));
  }

  function stopInspect(input: BuiltInBrowserTabTargetArgs = {}): Promise<BuiltInBrowserStatus> {
    return serializeInspectTransition(() => stopInspectNow(input, null));
  }

  /** Stop the inspect run `generation` only; a newer run is left alone. */
  function stopInspectRun(generation: number): Promise<BuiltInBrowserStatus> {
    return serializeInspectTransition(() => stopInspectNow({}, generation));
  }

  async function startInspectNow(input: BuiltInBrowserTabTargetArgs): Promise<BuiltInBrowserStatus> {
    const requestedGeneration = inspectGeneration;
    const tab = await prepareTabCapability(input, {
      emptyMessage: "No active browser tab. Open a tab before starting inspect.",
      consentReason: "The agent requested DOM inspection for this browser tab.",
    });
    // Another tab took focus (a popup) while access was being prepared.
    if (requestedGeneration !== inspectGeneration) return scopeStatusForInput(getStatus(), input);
    inspectGeneration += 1;
    const wc = tab.webContents;
    attachViewsToCurrentWindow();
    attachDebuggerListeners(wc);
    try {
      await ensureDebuggerAttached(wc, "inspect");
      await sendDebuggerCommand(wc, "DOM.enable");
      await sendDebuggerCommand(wc, "Runtime.enable");
      await ensureInspectBinding(wc);
      await sendDebuggerCommand(wc, "Runtime.evaluate", {
        expression: inspectOverlayInstallScript(INSPECT_BINDING_NAME),
        returnByValue: true,
        awaitPromise: false,
        silent: true,
      });
      // Iframes are a bonus: the top document's picker works without them.
      await frameInspector.start(wc).catch((error) => {
        logger()?.warn("built_in_browser.inspect_frames_unavailable", {
          err: error instanceof Error ? error.message : String(error),
        });
      });
      inspecting = true;
      emitStatus();
      return scopeStatusForInput(getStatus(), input);
    } catch (error) {
      inspecting = false;
      if (debuggerAttachedForInspect) {
        detachDebuggerIfOwned(wc);
      } else {
        detachDebuggerListeners(wc);
      }
      emitStatus();
      throw error;
    }
  }

  async function stopInspectNow(
    input: BuiltInBrowserTabTargetArgs,
    onlyGeneration: number | null,
  ): Promise<BuiltInBrowserStatus> {
    if (onlyGeneration !== null && onlyGeneration !== inspectGeneration) return scopeStatusForInput(getStatus(), input);
    const inspectWc = inspectListenerWebContents && !inspectListenerWebContents.isDestroyed()
      ? inspectListenerWebContents
      : null;
    const wc = inspectWc ?? currentWebContents();
    const tab = wc ? tabForWebContents(wc) : null;
    if (tab) await prepareAgentReadTabAsync(tab, input, "The agent requested access to stop DOM inspection.");
    inspecting = false;
    inspectGeneration += 1;
    await teardownInspectWebContents(wc);
    emitStatus();
    return scopeStatusForInput(getStatus(), input);
  }

  const teardownInspectWebContents = async (wc: WebContents | null): Promise<void> => {
    const ownsInspectDebugger = Boolean(
      wc
      && inspectListenerWebContents === wc
      && debuggerAttachedForInspect,
    );
    if (wc && inspectListenerWebContents === wc) {
      detachDebuggerListeners(wc);
      if (ownsInspectDebugger) {
        debuggerAttachedForInspect = false;
      }
    }
    if (wc?.debugger.isAttached()) {
      // Each step runs on its own: a page mid-navigation can refuse the first
      // and must still give back its iframe sessions.
      await sendDebuggerCommand(wc, "Runtime.evaluate", {
        expression: inspectOverlayCleanupScript(),
        returnByValue: true,
        awaitPromise: false,
        silent: true,
      }).catch((error) => {
        logger()?.debug("built_in_browser.stop_inspect_cleanup_failed", {
          err: error instanceof Error ? error.message : String(error),
        });
      });
      await sendDebuggerCommand(wc, "Runtime.removeBinding", { name: INSPECT_BINDING_NAME }).catch(() => {});
      await frameInspector.stop(wc);
      if (ownsInspectDebugger) {
        try {
          if (wc.debugger.isAttached()) wc.debugger.detach();
        } catch {
          // ignore debugger detach races
        }
      }
    }
  };

  async function captureScreenshot(input: BuiltInBrowserTabTargetArgs = {}): Promise<BuiltInBrowserScreenshot> {
    const tab = await prepareTabCapability(input, {
      emptyMessage: "No active browser tab. Open a tab before capturing a screenshot.",
      consentReason: "The agent requested a screenshot of this browser tab.",
    });
    // Held parked for the length of the capture: a tab the pane is not showing
    // (pane closed, another tab active, Work home screen) is otherwise detached
    // or hidden, has no compositor surface, and both capture paths below time
    // out against it.
    return withCaptureSurface(tab, () => captureTabScreenshot(tab));
  }

  const captureTabScreenshot = async (tab: BrowserTabState): Promise<BuiltInBrowserScreenshot> => {
    const wc = tab.webContents;
    try {
      return await capturePageScreenshot(wc);
    } catch (error) {
      logger()?.debug("built_in_browser.capture_page_failed", {
        err: error instanceof Error ? error.message : String(error),
      });
      try {
        return await captureCdpScreenshot(wc);
      } catch (cdpError) {
        // Both paths need a surface, so both fail together for a view that
        // still has none — a minimised or hidden host window, no host window
        // at all, or a view mid-teardown. Tagged rather than re-thrown raw so
        // the trusted-renderer boundary can answer `{ ok: false }` and observe
        // can return its DOM half, while callers that require pixels (proof)
        // still see a real failure.
        throw new BuiltInBrowserCaptureUnavailableError(
          `Browser screenshot is unavailable for tab ${tab.id}: ${
            cdpError instanceof Error ? cdpError.message : String(cdpError)
          }`,
          { cause: cdpError },
        );
      }
    }
  };

  async function observe(input: BuiltInBrowserObservationArgs = {}): Promise<BuiltInBrowserObservation> {
    const sessionEntry = sessionFromInput(input);
    const tab = await prepareTabCapability(input, {
      emptyMessage: "No active browser tab. Open a tab before observing.",
      consentReason: "The agent requested page content from this browser tab.",
    });
    // One hold across the screenshot, the DOM read and the element map, so the
    // view is parked once rather than parked and detached per capture.
    const { screenshot, screenshotUnavailable, dom, elementMapScreenshot } = await withCaptureSurface(tab, async () => {
      let shot: BuiltInBrowserScreenshot | null = null;
      let unavailable: string | null = null;
      try {
        shot = await captureScreenshot({ tabId: tab.id });
      } catch (error) {
        // A DOM observation with no image is still useful to an agent, and a
        // wait or action whose follow-up observation cannot capture has still
        // done its job. Only a caller that needs the pixels (proof) fails here.
        if (input.requireScreenshot === true || !isBuiltInBrowserCaptureUnavailableError(error)) throw error;
        unavailable = error.message;
        logger()?.warn("built_in_browser.observe_screenshot_unavailable", {
          tabId: tab.id,
          err: unavailable,
        });
      }
      const snapshot = input.includeDom === false
        ? null
        : await readDomSnapshot(tab.webContents, input).catch((error) => {
            logger()?.debug("built_in_browser.observe_dom_failed", {
              err: error instanceof Error ? error.message : String(error),
            });
            return null;
          });
      // No base screenshot means no surface; the map capture would only spend
      // another timeout learning the same thing.
      const mapShot = input.includeElementMap && snapshot && shot
        ? await captureElementMapScreenshot(tab.webContents, snapshot).catch((error) => {
            logger()?.debug("built_in_browser.observe_element_map_failed", {
              err: error instanceof Error ? error.message : String(error),
            });
            return null;
          })
        : null;
      return { screenshot: shot, screenshotUnavailable: unavailable, dom: snapshot, elementMapScreenshot: mapShot };
    });
    const diagnostics = input.includeDiagnostics === false ? null : snapshotDiagnostics(tab);
    const observation = await writeObservation(
      tab,
      screenshot,
      input,
      dom,
      elementMapScreenshot,
      diagnostics,
      sessionEntry?.id ?? null,
      screenshotUnavailable,
    );
    touchSession(sessionEntry, { lastObservationId: observation.id });
    return observation;
  }

  function getTrace(input: BuiltInBrowserTraceArgs = {}): BuiltInBrowserTraceResult {
    const sessionEntry = sessionFromInput(input);
    const tab = targetTabFromInput(input, "No active browser tab. Open a tab before reading browser trace.");
    prepareAgentReadTab(tab, input);
    const limit = normalizeTraceLimit(input.limit);
    const entries = sessionEntry
      ? tab.actionTrace.filter((entry) => entry.sessionId === sessionEntry.id)
      : tab.actionTrace;
    return {
      tabId: tab.id,
      sessionId: sessionEntry?.id ?? null,
      entries: entries.slice(-limit),
    };
  }

  /** An action on a tab that is recording, for its demo track (see `noteDemoPageAction`). */
  async function noteDemoAction(
    tab: BrowserTabState,
    input: { chatSessionId?: string | null },
    kind: DemoTrackEventKind,
    target: DemoPageActionTarget,
  ): Promise<boolean> {
    return noteDemoPageAction({
      key: builtInBrowserRecordingKey(tab.id),
      kind,
      by: input.chatSessionId ? "agent" : "user",
      target,
      readViewport: async () => tab.webContents.isDestroyed()
        ? null
        : parseDemoViewport(await tab.webContents.executeJavaScriptInIsolatedWorld(
          DEMO_VIEWPORT_ISOLATED_WORLD_ID,
          [{ code: DEMO_VIEWPORT_SOURCE }],
        )),
    });
  }

  async function click(input: BuiltInBrowserClickArgs): Promise<BuiltInBrowserAgentActionResult> {
    const tab = targetTabFromInput(input, "No active browser tab. Open a tab before clicking.");
    return runTracedAgentAction(tab, "click", input, async () => {
      const wc = tab.webContents;
      const { x, y, element } = await resolveClickTarget(tab, input);
      await noteDemoAction(tab, input, "click", { point: { x, y }, element, label: demoElementLabel(element) });
      const button = normalizeMouseButton(input.button);
      const clickCount = normalizeClickCount(input.clickCount);
      await withTemporaryDebugger(wc, async () => {
        if (await clickInCrossSiteFrameAt(tab, { x, y }, { button, clickCount })) return;
        await dispatchPageMouseEvent(tab, {
          type: "mousePressed",
          x,
          y,
          button,
          clickCount,
        });
        await dispatchPageMouseEvent(tab, {
          type: "mouseReleased",
          x,
          y,
          button,
          clickCount,
        });
      });
      emitStatus();
      return actionResult(tab, input);
    });
  }

  /**
   * All at once, or (while the tab records) a few characters at a time, as a person types.
   *
   * `followFocusIntoFrames` lets an agent's typing reach a field inside a
   * cross-site iframe of an unfocused tab (`createBrowserFocusedFrameInput`).
   * Saved-password fills leave it off: they focus a field of the tab's own
   * page and must never follow a page script's focus into another origin.
   */
  async function insertTextForAction(
    tab: BrowserTabState,
    text: string,
    typing: ReturnType<typeof demoTypingPlan> | null,
    options: { followFocusIntoFrames?: boolean } = {},
  ): Promise<void> {
    const wc = tab.webContents;
    await withTemporaryDebugger(wc, () => {
      const type = (sessionId: string | undefined) =>
        typeDemoText(text, typing, (piece) => sendDebuggerCommand(wc, "Input.insertText", { text: piece }, sessionId));
      return options.followFocusIntoFrames ? focusedFrameInput.withInputSession(wc, type) : type(undefined);
    });
  }

  async function typeText(input: BuiltInBrowserTypeTextArgs): Promise<BuiltInBrowserAgentActionResult> {
    const tab = targetTabFromInput(input, "No active browser tab. Open a tab before typing.");
    return runTracedAgentAction(tab, "typeText", input, async () => {
      const text = stringOrNull(input.text);
      if (!text) throw new Error("Text is required.");
      await captureActionBaseline(tab, input);
      // No label: what had focus is unknown, so the text may be a secret.
      const typing = demoTypingPlan(text);
      const recording = await noteDemoAction(tab, input, "type", { seconds: typing.seconds });
      await insertTextForAction(tab, text, recording ? typing : null, { followFocusIntoFrames: true });
      emitStatus();
      return actionResult(tab, input);
    });
  }

  async function dispatchKey(input: BuiltInBrowserDispatchKeyArgs): Promise<BuiltInBrowserAgentActionResult> {
    const tab = targetTabFromInput(input, "No active browser tab. Open a tab before dispatching a key.");
    return runTracedAgentAction(tab, "dispatchKey", input, async () => {
      const key = stringOrNull(input.key);
      if (!key) throw new Error("Key is required.");
      // Parsed before any side effect, so a refused key records nothing.
      const events = keyEventsForAgentInput(key);
      let element: BuiltInBrowserElementSnapshot | null = null;
      if (hasElementTarget(input)) {
        element = await focusElementTarget(tab, input, { select: false });
      } else {
        await captureActionBaseline(tab, input);
      }
      await noteDemoAction(tab, input, "key", { element, label: key });
      const wc = tab.webContents;
      await withTemporaryDebugger(wc, () =>
        focusedFrameInput.withInputSession(wc, async (sessionId) => {
          await sendDebuggerCommand(wc, "Input.dispatchKeyEvent", events.down, sessionId);
          await sendDebuggerCommand(wc, "Input.dispatchKeyEvent", events.up, sessionId);
        }));
      emitStatus();
      return actionResult(tab, input);
    });
  }

  async function scroll(input: BuiltInBrowserScrollArgs): Promise<BuiltInBrowserAgentActionResult> {
    const tab = targetTabFromInput(input, "No active browser tab. Open a tab before scrolling.");
    return runTracedAgentAction(tab, "scroll", input, async () => {
      const deltaX = finiteNumber(input.deltaX) ?? 0;
      const deltaY = finiteNumber(input.deltaY) ?? 0;
      if (deltaX === 0 && deltaY === 0) throw new Error("Scroll requires deltaX or deltaY.");
      await captureActionBaseline(tab, input);
      const scrollX = finiteNumber(input.x);
      const scrollY = finiteNumber(input.y);
      await noteDemoAction(tab, input, "scroll", {
        point: scrollX != null && scrollY != null ? { x: normalizeDimension(scrollX), y: normalizeDimension(scrollY) } : null,
      });
      await withTemporaryDebugger(tab.webContents, async () => {
        await dispatchPageMouseEvent(tab, {
          type: "mouseWheel",
          x: normalizeDimension(finiteNumber(input.x)),
          y: normalizeDimension(finiteNumber(input.y)),
          deltaX,
          deltaY,
          button: "none",
        });
      });
      emitStatus();
      return actionResult(tab, input);
    });
  }

  async function fill(input: BuiltInBrowserFillArgs): Promise<BuiltInBrowserAgentActionResult> {
    const tab = targetTabFromInput(input, "No active browser tab. Open a tab before filling.");
    return runTracedAgentAction(tab, "fill", input, async () => {
      const text = typeof input.value === "string"
        ? input.value
        : (typeof input.text === "string" ? input.text : null);
      if (text == null) throw new Error("Fill text is required.");
      const element = await focusElementTarget(tab, input, { select: true, clear: true });
      const typing = demoTypingPlan(text);
      const recording = await noteDemoAction(tab, input, "type", { element, label: demoTypedLabel(text, element), seconds: typing.seconds });
      await insertTextForAction(tab, text, recording ? typing : null, { followFocusIntoFrames: true });
      emitStatus();
      return actionResult(tab, input);
    });
  }

  /**
   * Sign in to the tab's site with a saved login from Passwords.
   *
   * The site is the tab's own top-frame URL, never one the caller names, and
   * the login must belong to it (Passwords checks the site again). Values go
   * from this computer's brain straight into the page; the result names the
   * site, the account and which fields were filled, never a value.
   */
  async function signin(input: BuiltInBrowserSigninArgs): Promise<BuiltInBrowserAgentActionResult> {
    const tab = targetTabFromInput(input, "No active browser tab. Open the site's sign-in page first.");
    const passwords = args.passwords;
    if (!passwords) throw new AdeExpectedError("Passwords & Secrets isn't available on this computer.", "user");
    return runTracedAgentAction(tab, "signin", input, async () => {
      const pageUrl = tab.webContents.getURL();
      const target = passwordFillTarget(pageUrl);
      if (!target) {
        throw new AdeExpectedError(/^https?:/i.test(pageUrl) ? "Saved logins are only filled on https pages." : "Open the site's sign-in page first.", "user");
      }
      const site = target.host;
      const expectedSite = stringOrNull(input.expectedSite)?.toLowerCase() ?? null;
      if (expectedSite && expectedSite !== site) {
        throw new AdeExpectedError(`browser signin --site ${expectedSite} does not match the tab's page (${site}). The site is always the tab's own page; drop --site or open ${expectedSite} in the tab.`, "user");
      }
      const wanted = stringOrNull(input.username);
      // An agent's sign-in (`passwords.signin`) asks for the login's exact
      // saved address; the person's key button matches the whole site.
      const exactOrigin = input.exactOrigin === true;
      const askedItemId = stringOrNull(input.itemId);
      // A login saved a moment ago on another computer (the sign-in card
      // saves on the chat's machine) reaches this one on its next sync, so a
      // miss syncs once before it says there is none.
      const pick = async () => {
        if (askedItemId) {
          const values = await passwords.resolveForFill({ itemId: askedItemId, pageUrl, exactOrigin });
          return values ? { values, username: null as string | null, itemId: askedItemId } : null;
        }
        const logins = await passwords.loginsForPage(pageUrl, { exactOrigin });
        const chosen = (wanted ? logins.find((login) => login.username === wanted) : null) ?? (wanted ? null : logins[0] ?? null);
        if (!chosen) return null;
        const values = await passwords.resolveForFill({ itemId: chosen.id, pageUrl, exactOrigin });
        return values ? { values, username: chosen.username, itemId: chosen.id } : null;
      };
      let picked = await pick();
      if (!picked) {
        await passwords.sync();
        picked = await pick();
      }
      if (!picked) {
        // Not an error: the caller (passwords.signin) may ask the person.
        emitStatus();
        const result = await actionResult(tab, input);
        return { ...result, signin: { site, username: wanted, filled: [], needsLogin: true, pageUrl } } as BuiltInBrowserAgentActionResult;
      }
      const { values } = picked;
      const username = picked.username;
      const pageOrigin = target.origin;
      // The page must still be the one the login was picked for: a redirect
      // mid-fill must not receive the password.
      const assertSamePage = () => {
        let current: string | null = null;
        try {
          current = new URL(tab.webContents.getURL()).origin;
        } catch {
          current = null;
        }
        if (current !== pageOrigin) throw new AdeExpectedError(`The page left ${site} before ${BRAND.NAME} could sign in. Nothing was filled.`, "user");
      };
      const fields = await tab.webContents.executeJavaScriptInIsolatedWorld(BUILT_IN_BROWSER_LOGIN_WORLD_ID, [{ code: LOGIN_FIELD_FINDER }]) as { username: boolean; password: boolean; code?: boolean } | null;
      const filled: string[] = [];
      if (fields?.username && values.username) {
        assertSamePage();
        await focusElementTarget(tab, { selector: '[data-ade-fill-target="username"]' }, { select: true, clear: true });
        await insertTextForAction(tab, values.username, null);
        filled.push("username");
      }
      if (fields?.password) {
        assertSamePage();
        await focusElementTarget(tab, { selector: '[data-ade-fill-target="password"]' }, { select: true, clear: true });
        await insertTextForAction(tab, values.password, null);
        filled.push("password");
      }
      if (fields?.code && values.code) {
        assertSamePage();
        await focusElementTarget(tab, { selector: '[data-ade-fill-target="code"]' }, { select: true, clear: true });
        await insertTextForAction(tab, values.code, null);
        filled.push("code");
      }
      if (filled.length === 0) {
        throw new AdeExpectedError(fields?.code
          ? `${site} asks for a code, and the saved login has no authenticator. Read the code from Messages or email (\`ade code wait\`), then type it.`
          : `No sign-in fields were found on ${site}.`, "user");
      }
      logger()?.info("built_in_browser.signin_filled", { tabId: tab.id, fields: filled.join(",") });
      emitStatus();
      const result = await actionResult(tab, input);
      return { ...result, signin: { site, username: username ?? values.username, filled, itemId: picked.itemId } } as BuiltInBrowserAgentActionResult;
    });
  }

  /**
   * Make a new account's password: generate one, type it into the tab's
   * sign-up form (the password and its confirm box), check the form kept all
   * of it, then save the login to Passwords. The site is the tab's own page,
   * as for `signin`; the result names the site and the account, never the
   * password. Nothing is submitted: the agent sends the form.
   */
  async function signup(input: BuiltInBrowserSigninArgs): Promise<BuiltInBrowserAgentActionResult> {
    const tab = targetTabFromInput(input, "No active browser tab. Open the site's sign-up page first.");
    const passwords = args.passwords;
    if (!passwords) throw new AdeExpectedError("Passwords & Secrets isn't available on this computer.", "user");
    return runTracedAgentAction(tab, "signup", input, async () => {
      if (!(await passwords.enabled())) {
        throw new AdeExpectedError("Passwords & Secrets is off on this computer. The person can turn it on in Settings › Passwords & Secrets.", "user");
      }
      const pageUrl = tab.webContents.getURL();
      const target = passwordFillTarget(pageUrl);
      if (!target) {
        throw new AdeExpectedError(/^https?:/i.test(pageUrl) ? "New passwords are only made on https pages." : "Open the site's sign-up page first.", "user");
      }
      const site = target.host;
      const expectedSite = stringOrNull(input.expectedSite)?.toLowerCase() ?? null;
      if (expectedSite && expectedSite !== site) {
        throw new AdeExpectedError(`browser signup --site ${expectedSite} does not match the tab's page (${site}). The site is always the tab's own page; drop --site or open ${expectedSite} in the tab.`, "user");
      }
      const fields = await tab.webContents.executeJavaScriptInIsolatedWorld(BUILT_IN_BROWSER_LOGIN_WORLD_ID, [{ code: SIGNUP_FIELD_FINDER }]) as { passwords: number; maxLength: number; username: string | null } | null;
      if (!fields?.passwords) throw new AdeExpectedError(`No new-password field was found on ${site}. Open the sign-up form first.`, "user");
      if (fields.maxLength > 0 && fields.maxLength < 12) {
        throw new AdeExpectedError(`${site}'s password box takes at most ${fields.maxLength} characters, and ${BRAND.NAME} makes passwords of at least 12. Nothing was filled; hand the tab to the person to choose one.`, "user");
      }
      const username = stringOrNull(input.username) ?? fields.username;
      if (username && (await passwords.loginsForPage(pageUrl, { exactOrigin: true })).some((login) => login.username === username)) {
        throw new AdeExpectedError(`Passwords already has a login for ${username} on ${site}. Sign in with \`ade browser signin\`; the person can change it in Settings › Passwords & Secrets.`, "user");
      }
      const password = generateSitePassword(fields.maxLength >= 12 ? Math.min(20, fields.maxLength) : 20);
      const fieldSelector = (index: number) => `[data-ade-fill-target="new-password-${index}"]`;
      const clearFields = async () => {
        for (let index = 0; index < fields.passwords; index += 1) {
          // Best effort while already failing: the error says the form is not to be sent.
          await focusElementTarget(tab, { selector: fieldSelector(index) }, { select: true, clear: true })
            .catch((error: unknown) => logger()?.warn("built_in_browser.signup_clear_failed", { err: error instanceof Error ? error.message : String(error) }));
        }
      };
      const filled: string[] = [];
      for (let index = 0; index < fields.passwords; index += 1) {
        let current: string | null = null;
        try {
          current = new URL(tab.webContents.getURL()).origin;
        } catch {
          current = null;
        }
        if (current !== target.origin) {
          throw new AdeExpectedError(`The page left ${site} before ${BRAND.NAME} finished. Nothing was saved; open the sign-up form again.`, "user");
        }
        await focusElementTarget(tab, { selector: fieldSelector(index) }, { select: true, clear: true });
        await insertTextForAction(tab, password, null);
        filled.push(index === 0 ? "password" : "confirm password");
      }
      // Saved only once the form holds exactly that password (a page script
      // can trim, refuse or change characters): what Passwords keeps is what
      // the site gets. Compared as SHA-256 in ADE's isolated world; neither
      // the value nor its hash comes back, only whether each box matches.
      const passwordHash = createHash("sha256").update(password, "utf8").digest("hex");
      const kept = await tab.webContents.executeJavaScriptInIsolatedWorld(BUILT_IN_BROWSER_LOGIN_WORLD_ID, [{
        code: `(async () => {
          const hex = (buffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
          const boxes = Array.from(document.querySelectorAll('[data-ade-fill-target^="new-password-"]'));
          const matches = [];
          for (const box of boxes) matches.push(hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(box.value))) === ${JSON.stringify(passwordHash)});
          return matches;
        })()`,
      }]) as boolean[] | null;
      if (!Array.isArray(kept) || kept.length !== fields.passwords || kept.some((matches) => matches !== true)) {
        await clearFields();
        throw new AdeExpectedError(`${site}'s form changed the new password, so nothing was saved and the boxes were cleared. Hand the tab to the person to choose one.`, "user");
      }
      let itemId: string;
      try {
        const saved = await passwords.saveLogin({ origins: [target.origin], ...(username ? { username } : {}), password });
        if (!saved) throw new Error("Passwords did not answer.");
        itemId = saved.id;
      } catch (error) {
        await clearFields();
        throw new AdeExpectedError(`${BRAND.NAME} could not save the new password for ${site}, so the boxes were cleared; do not submit the form. ${error instanceof Error ? error.message : ""}`.trim(), "user");
      }
      logger()?.info("built_in_browser.signup_filled", { tabId: tab.id, fields: filled.join(",") });
      emitStatus();
      const result = await actionResult(tab, input);
      return { ...result, signin: { site, username, filled, itemId, created: true } };
    });
  }

  /* ── Passwords for the person: the key button and "Save to Passwords?" ── */

  const loginOffers = createBuiltInBrowserLoginOffers({
    passwords: args.passwords ?? null,
    emit: (tabId, offer) => emit({ type: "login-offer", tabId, offer }),
    warn: (event, data) => logger()?.warn(event, data),
  });

  /** A login form the person sent in one of this window's tabs; false when the tab is not ours. */
  function handleLoginSubmission(wc: WebContents, mainFrame: boolean, submission: BuiltInBrowserLoginSubmission): boolean {
    const tab = tabForWebContents(wc);
    if (!tab) return false;
    // An agent's own click or key that sent the form is not the person
    // signing in (ADE's fills are skipped in the tab already).
    if (tab.lastActionAtMs !== null && Date.now() - tab.lastActionAtMs < 3_000) return true;
    void loginOffers.handleSubmission({ tabId: tab.id, pageUrl: wc.getURL(), mainFrame, submission });
    return true;
  }

  /** The key button: saved logins for the tab's own page (never a value). */
  async function savedLoginsForTab(input: BuiltInBrowserTabArgs): Promise<Array<{ id: string; username: string | null; sites: string[] }>> {
    const tab = tabs.find((entry) => entry.id === input.tabId) ?? null;
    // A tab closed while the key button's read was on its way has no page.
    if (!tab || tab.webContents.isDestroyed() || !args.passwords) return [];
    const pageUrl = tab.webContents.getURL();
    if (!loginOfferTarget(pageUrl)) return [];
    if (!(await args.passwords.enabled())) return [];
    return (await args.passwords.loginsForPage(pageUrl)).map((login) => ({ id: login.id, username: login.username, sites: login.sites }));
  }

  /** The key button's pick: fill that login into the tab's own page. */
  async function fillSavedLogin(input: BuiltInBrowserTabArgs & { itemId: string }): Promise<{ filled: string[] }> {
    const result = await signin({ tabId: input.tabId, itemId: input.itemId });
    if (result.signin?.needsLogin) throw new AdeExpectedError("That saved login is not for this page.", "user");
    const filled = result.signin?.filled ?? [];
    if (filled.length && result.signin) {
      void args.passwords?.recordUse({ itemId: input.itemId, target: result.signin.site })
        .catch((error: unknown) => logger()?.warn("built_in_browser.passwords_activity_failed", { err: error instanceof Error ? error.message : String(error) }));
    }
    return { filled };
  }

  async function clear(input: BuiltInBrowserClearArgs): Promise<BuiltInBrowserAgentActionResult> {
    const tab = targetTabFromInput(input, "No active browser tab. Open a tab before clearing.");
    return runTracedAgentAction(tab, "clear", input, async () => {
      await focusElementTarget(tab, input, { select: true, clear: true });
      emitStatus();
      return actionResult(tab, input);
    });
  }

  async function wait(input: BuiltInBrowserWaitArgs): Promise<BuiltInBrowserAgentActionResult> {
    const tab = targetTabFromInput(input, "No active browser tab. Open a tab before waiting.");
    return runTracedAgentAction(tab, "wait", input, async () => {
      await waitForBrowserCondition(tab, input);
      emitStatus();
      return actionResult(tab, input);
    });
  }

  /* ── Per-tab CDP holds ─────────────────────────────────────────────────── */

  // Page actions attach the debugger only for the duration of one command
  // (`withTemporaryDebugger`). Network logging and recording need it to stay
  // attached across many commands, so they take a named hold: the first hold
  // attaches and installs a per-tab message listener, the last one released
  // detaches again (unless inspect mode still owns the debugger).
  const tabCdpMessageListener = (tab: BrowserTabState): DebuggerMessageListener =>
    (_event, method, params) => {
      if (method.startsWith("Network.")) {
        tabCapabilities.handleNetworkCdpEvent(tab, method, params);
      }
    };

  const ensureTabCdpListener = (tab: BrowserTabState): void => {
    if (tab.cdpListener) return;
    const listener = tabCdpMessageListener(tab);
    tab.cdpListener = listener;
    try {
      tab.webContents.debugger.on("message", listener);
    } catch (error) {
      tab.cdpListener = null;
      throw error;
    }
  };

  const removeTabCdpListener = (tab: BrowserTabState): void => {
    const listener = tab.cdpListener;
    if (!listener) return;
    tab.cdpListener = null;
    try {
      if (!tab.webContents.isDestroyed()) tab.webContents.debugger.off("message", listener);
    } catch {
      // ignore listener detach races
    }
  };

  const acquireDebuggerHold = async (
    tab: BrowserTabState,
    owner: BrowserDebuggerHoldOwner,
  ): Promise<void> => {
    ensureTabCdpListener(tab);
    try {
      await ensureDebuggerAttached(tab.webContents, "hold");
    } catch (error) {
      if (tab.debuggerHolds.size === 0) removeTabCdpListener(tab);
      throw new Error(
        `Could not attach the ${BRAND.NAME} browser debugger to tab ${tab.id}: ${errorMessage(error)}. Close DevTools for this tab and retry.`,
      );
    }
    tab.debuggerHolds.add(owner);
  };

  const releaseDebuggerHold = (
    tab: BrowserTabState,
    owner: BrowserDebuggerHoldOwner,
  ): void => {
    tab.debuggerHolds.delete(owner);
    if (tab.debuggerHolds.size > 0) return;
    removeTabCdpListener(tab);
    // Inspect mode owns its own attach/detach lifecycle; never yank it here.
    if (inspecting && inspectListenerWebContents === tab.webContents) return;
    // A temporary borrow is still running: the last one detaches when it ends.
    const borrow = temporaryDebuggerBorrows.get(tab.webContents);
    if (borrow) {
      borrow.attachedHere = true;
      return;
    }
    try {
      if (!tab.webContents.isDestroyed() && tab.webContents.debugger.isAttached()) {
        tab.webContents.debugger.detach();
      }
    } catch {
      // ignore debugger detach races
    }
  };

  const teardownTabCapabilities = (tab: BrowserTabState): void => {
    // A tab that is going away can never be handed back, so close the handoff
    // here — the single choke point for close, crash-prune and dispose — rather
    // than leaving the chat's hand raised against a tab that no longer exists.
    endHandoffForClosedTab(tab);
    // Nothing may publish a tally for a tab that is going away.
    cancelPendingTabDiagnostics(tab.id);
    if (tab.recording) {
      tab.recording.abort();
      tab.recording = null;
    }
    // Outstanding releases become no-ops against a missing entry; nothing is
    // left to park for a tab that no longer exists.
    captureHoldCounts.delete(tab.id);
    resolveWarmWaiters(tab.id);
    tab.networkLoggingEnabled = false;
    tab.networkLogPending.clear();
    tab.debuggerHolds.clear();
    removeTabCdpListener(tab);
  };

  async function selectPoint(input: BuiltInBrowserSelectPointArgs): Promise<BuiltInBrowserSelectResult> {
    return selectPointUnless(input, () => false);
  }

  /** `superseded` is asked right before publishing; a picker click whose inspect run ended publishes nothing. */
  async function selectPointUnless(
    input: BuiltInBrowserSelectPointArgs,
    superseded: () => boolean,
  ): Promise<BuiltInBrowserSelectResult> {
    const tab = await prepareTabCapability(input, {
      emptyMessage: "No active browser tab. Open a tab before selecting a point.",
      consentReason: "The agent requested element inspection in this browser tab.",
    });
    const wc = tab.webContents;
    const x = normalizeDimension(input.x);
    const y = normalizeDimension(input.y);
    return withTemporaryDebugger(wc, async () => {
      await sendDebuggerCommand(wc, "DOM.enable");
      await sendDebuggerCommand(wc, "Runtime.enable");
      const metadata = await hitTester.readNodeMetadataAtViewportPoint(wc, { x, y });
      if (!metadata) {
        return { item: null };
      }
      const screenshotDataUrl = input.includeScreenshot === false
        ? null
        : await captureElementScreenshot(wc, metadata.frame, metadata.viewport).catch((error) => {
            logger()?.debug("built_in_browser.point_element_screenshot_failed", {
              err: error instanceof Error ? error.message : String(error),
            });
            return null;
          });
      if (superseded()) return { item: null };
      const item = createContextItem(wc, metadata, screenshotDataUrl);
      lastSelectedItem = item;
      lastSelectedTabId = tab.id;
      emit({ type: "selection", item });
      emitStatus();
      return { item };
    });
  }

  async function selectCurrent(input: BuiltInBrowserTabTargetArgs = {}): Promise<BuiltInBrowserSelectResult> {
    const tab = lastSelectedItem && lastSelectedTabId ? tabById(lastSelectedTabId) : activeTab();
    if (lastSelectedItem && !tab) clearSelectionInternal();
    if (tab) await prepareAgentReadTabAsync(tab, input, "The agent requested selected page content.");
    if (lastSelectedItem) {
      emit({ type: "selection", item: lastSelectedItem });
    }
    return { item: lastSelectedItem };
  }

  async function clearSelection(input: BuiltInBrowserTabTargetArgs = {}): Promise<{ ok: true }> {
    const tab = lastSelectedItem && lastSelectedTabId ? tabById(lastSelectedTabId) : activeTab();
    if (lastSelectedItem && !tab) clearSelectionInternal();
    if (tab) await prepareAgentReadTabAsync(tab, input, "The agent requested access to clear browser selection.");
    if (lastSelectedItem) {
      clearSelectionInternal();
    } else {
      emit({ type: "selection-cleared", item: null, clearedAt: new Date().toISOString() });
    }
    emitStatus();
    return { ok: true };
  }

  function dispose(): void {
    disposed = true;
    for (const timer of chatIdleTimers.values()) clearTimeout(timer);
    chatIdleTimers.clear();
    tabCapabilities.stopRemoteWatches();
    clearInterval(staleSweepTimer);
    if (recentlyAttendedTimer) clearTimeout(recentlyAttendedTimer);
    recentlyAttendedTimer = null;
    recentlyAttendedUntil.clear();
    // Clear inspecting flags up front so any in-flight debugger callbacks that fire
    // during teardown don't act on torn-down state. stopInspect() is async, but the
    // synchronous flag flip here protects the message listener (handleInspectNodeRequested
    // bails when inspecting is false) and the detach handler.
    inspecting = false;
    debuggerAttachedForInspect = false;
    if (inspectListenerWebContents && !inspectListenerWebContents.isDestroyed()) {
      detachDebuggerListeners(inspectListenerWebContents);
    } else {
      debuggerMessageListener = null;
      debuggerDetachListener = null;
      inspectListenerWebContents = null;
    }
    void stopInspect().catch(() => {});
    if (win && winClosedListener) {
      win.removeListener("closed", winClosedListener);
      winClosedListener = null;
    }
    unregisterWindowWatchers();
    clearWarmingTimers();
    panelRectSettler.dispose();
    tabCapabilities.dispose();
    removeBrowserDownloadListener();
    downloads.dispose();
    deliveredDownloadIds.clear();
    unsubscribeNetworkObserver?.();
    unsubscribeNetworkObserver = null;
    removeTabViewsFromWindow();
    for (const tab of tabs) {
      teardownTabCapabilities(tab);
      MANAGED_BROWSER_WEB_CONTENTS.delete(tab.webContents);
      if (tab.ownsWebContents) {
        try {
          tab.webContents.close();
        } catch {
          // ignore shutdown races
        }
      }
    }
    win = null;
    tabs = [];
    browserSessions = [];
    activeTabId = null;
    releaseUnusedIsolatedSessions();
    configuredBrowserSession = null;
  }

  const attachDebuggerListeners = (wc: WebContents): void => {
    if (inspectListenerWebContents && inspectListenerWebContents !== wc) {
      detachDebuggerListeners(inspectListenerWebContents);
    }
    if (debuggerMessageListener || debuggerDetachListener) return;
    debuggerMessageListener = (_event, method, params, sessionId) => {
      frameInspector.handleDebuggerMessage(wc, method, params, sessionId || undefined);
      if (method === "Runtime.bindingCalled") {
        const call = parseInspectBindingPoint(params);
        if (!call) return;
        const generation = inspectGeneration;
        if (call.executionContextId === null) {
          if (!sessionId) void handleInspectPointRequested(wc, call, generation).catch(emitError);
          return;
        }
        void frameInspector.viewportPointForBinding(wc, { ...call, executionContextId: call.executionContextId }, sessionId || undefined)
          .then((point) => (point ? handleInspectPointRequested(wc, point, generation) : undefined))
          .catch(emitError);
        return;
      }
      if (method === "Overlay.inspectNodeRequested") {
        const backendNodeId = isRecord(params) ? params.backendNodeId : null;
        if (typeof backendNodeId !== "number" || !Number.isFinite(backendNodeId)) return;
        void handleInspectNodeRequested(wc, backendNodeId).catch(emitError);
      }
    };
    debuggerDetachListener = (_event, reason) => {
      logger()?.debug("built_in_browser.debugger_detached", { reason });
      inspecting = false;
      debuggerAttachedForInspect = false;
      debuggerMessageListener = null;
      debuggerDetachListener = null;
      inspectListenerWebContents = null;
      emitStatus();
    };
    wc.debugger.on("message", debuggerMessageListener);
    wc.debugger.on("detach", debuggerDetachListener);
    inspectListenerWebContents = wc;
  };

  const detachDebuggerListeners = (wc: WebContents): void => {
    const target = !wc.isDestroyed() ? wc : null;
    if (debuggerMessageListener) {
      try {
        target?.debugger.off("message", debuggerMessageListener);
      } catch {
        // ignore listener detach races
      }
      debuggerMessageListener = null;
    }
    if (debuggerDetachListener) {
      try {
        target?.debugger.off("detach", debuggerDetachListener);
      } catch {
        // ignore listener detach races
      }
      debuggerDetachListener = null;
    }
    if (inspectListenerWebContents === wc) {
      inspectListenerWebContents = null;
    }
  };

  /** Overlapping `withTemporaryDebugger` calls per page; an entry lives only while one runs. */
  const temporaryDebuggerBorrows = new WeakMap<WebContents, { depth: number; attachedHere: boolean }>();

  const ensureDebuggerAttached = async (
    wc: WebContents,
    owner: "inspect" | "screenshot" | "hold",
  ): Promise<boolean> => {
    if (wc.debugger.isAttached()) return false;
    wc.debugger.attach("1.3");
    if (owner === "inspect") debuggerAttachedForInspect = true;
    return true;
  };

  const detachDebuggerIfOwned = (wc: WebContents): void => {
    detachDebuggerListeners(wc);
    if (!debuggerAttachedForInspect) return;
    debuggerAttachedForInspect = false;
    const borrow = temporaryDebuggerBorrows.get(wc);
    if (borrow) {
      borrow.attachedHere = true;
      return;
    }
    try {
      if (!wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach();
    } catch {
      // ignore debugger detach races
    }
  };

  const sendDebuggerCommand = async <T = unknown>(
    wc: WebContents,
    command: string,
    params?: Record<string, unknown>,
    /** A flattened child session (a cross-process iframe) instead of the tab's own. */
    sessionId?: string,
  ): Promise<T> => {
    return withTimeout(
      sessionId ? wc.debugger.sendCommand(command, params ?? {}, sessionId) : wc.debugger.sendCommand(command, params),
      DEBUGGER_TIMEOUT_MS,
      `${command} timed out after ${DEBUGGER_TIMEOUT_MS}ms`,
    ) as Promise<T>;
  };

  /**
   * Listen for CDP events on one tab until the returned dispose runs.
   *
   * Scoped to the caller: the tab's long-lived listener (`tabCdpMessageListener`)
   * exists for holds that span many commands, while an action that waits for
   * one event — a file chooser opening — must not leave a listener behind.
   * Events arrive only while the debugger is attached, so callers hold this
   * inside `withTemporaryDebugger`.
   */
  const onDebuggerMessage = (
    wc: WebContents,
    listener: (method: string, params: Record<string, unknown>) => void,
  ): (() => void) => {
    const handler: DebuggerMessageListener = (_event, method, params) => {
      listener(method, isRecord(params) ? params : {});
    };
    wc.debugger.on("message", handler);
    return () => {
      try {
        if (!wc.isDestroyed()) wc.debugger.off("message", handler);
      } catch {
        // ignore listener detach races
      }
    };
  };

  const ensureInspectBinding = async (wc: WebContents): Promise<void> => {
    await sendDebuggerCommand(wc, "Runtime.removeBinding", { name: INSPECT_BINDING_NAME }).catch(() => {});
    await sendDebuggerCommand(wc, "Runtime.addBinding", { name: INSPECT_BINDING_NAME });
  };

  const hitTester = createBrowserHitTester<NodeMetadata>({
    sendDebuggerCommand,
    readNodeMetadata: (wc, backendNodeId, point, sessionId) => readNodeMetadata(wc, backendNodeId, point, sessionId),
    readObjectMetadata: (wc, objectId, point) => readObjectMetadata(wc, objectId, point),
    logger,
  });

  const focusedFrameInput = createBrowserFocusedFrameInput({ sendDebuggerCommand, logger });
  const pointFrameInput = createBrowserPointFrameInput({ sendDebuggerCommand, logger });

  const frameInspector = createBrowserFrameInspector({
    sendDebuggerCommand,
    installScript: inspectOverlayInstallScript,
    cleanupScript: inspectOverlayCleanupScript,
    logger,
  });

  /** A picker click from the inspect run `generation`; stale once that run has stopped. */
  const handleInspectPointRequested = async (
    wc: WebContents,
    point: BrowserInspectPoint,
    generation: number,
  ): Promise<void> => {
    const superseded = () => generation !== inspectGeneration || !inspecting;
    if (handlingInspectNode || superseded()) return;
    handlingInspectNode = true;
    try {
      const ownerTab = tabForWebContents(wc);
      await selectPointUnless({
        ...(ownerTab ? { tabId: ownerTab.id } : {}),
        x: point.x,
        y: point.y,
        includeScreenshot: true,
      }, superseded);
    } finally {
      // Only end the run this click came from, never a newer one.
      if (!superseded()) {
        await stopInspectRun(generation).catch((error) => {
          logger()?.debug("built_in_browser.inspect_cleanup_failed", {
            err: error instanceof Error ? error.message : String(error),
          });
        });
      }
      handlingInspectNode = false;
    }
  };

  const handleInspectNodeRequested = async (
    wc: WebContents,
    backendNodeId: number,
  ): Promise<void> => {
    if (handlingInspectNode) return;
    const ownerTab = tabForWebContents(wc);
    if (!ownerTab) return;
    handlingInspectNode = true;
    try {
      const metadata = await readNodeMetadata(wc, backendNodeId, currentCursorPointInView());
      const screenshotDataUrl = await captureElementScreenshot(wc, metadata.frame, metadata.viewport).catch((error) => {
        logger()?.debug("built_in_browser.element_screenshot_failed", {
          err: error instanceof Error ? error.message : String(error),
        });
        return null;
      });
      const item = createContextItem(wc, metadata, screenshotDataUrl);
      lastSelectedItem = item;
      lastSelectedTabId = ownerTab.id;
      emit({ type: "selection", item });
    } finally {
      if (inspecting) {
        await stopInspect().catch((error) => {
          logger()?.debug("built_in_browser.inspect_cleanup_failed", {
            err: error instanceof Error ? error.message : String(error),
          });
        });
      }
      handlingInspectNode = false;
    }
  };

  const createContextItem = (
    wc: WebContents,
    metadata: NodeMetadata,
    screenshotDataUrl: string | null,
  ): BuiltInBrowserContextItem => {
    const ownerTab = tabForWebContents(wc);
    const frameworkSource = isRecord(metadata.metadata.frameworkSource) ? metadata.metadata.frameworkSource : null;
    const exactSource = frameworkSource?.confidence === "exact" ? frameworkSource : null;
    return {
      kind: "built_in_browser_element",
      id: `built-in-browser:${randomUUID()}`,
      provider: "cdp",
      componentId: buildComponentId(metadata),
      url: metadata.url ?? emptyToNull(wc.getURL()),
      title: metadata.title ?? emptyToNull(wc.getTitle()),
      sourceFile: stringOrNull(exactSource?.file),
      sourceLine: typeof exactSource?.line === "number" ? exactSource.line : null,
      frame: metadata.frame,
      pixelFrame: scaleFrame(metadata.frame, metadata.pixelRatio),
      metadata: {
        ...metadata.metadata,
        ownerTabId: ownerTab?.id ?? null,
        ownerLaneId: ownerTab?.ownerLaneId ?? null,
        ownerChatSessionId: ownerTab?.ownerChatSessionId ?? null,
      },
      screenshotDataUrl,
      selectedAt: new Date().toISOString(),
    };
  };

  const readNodeMetadata = async (
    wc: WebContents,
    backendNodeId: number,
    point: BrowserInspectPoint | null = null,
    sessionId?: string,
  ): Promise<NodeMetadata> => {
    const resolved = await sendDebuggerCommand<CdpResolveNodeResponse>(wc, "DOM.resolveNode", {
      backendNodeId,
    }, sessionId);
    const objectId = resolved.object?.objectId;
    if (!objectId) {
      throw new Error("Unable to resolve selected browser node.");
    }
    return readObjectMetadata(wc, objectId, point, sessionId);
  };

  const readObjectMetadata = async (
    wc: WebContents,
    objectId: string,
    point: BrowserInspectPoint | null,
    sessionId?: string,
  ): Promise<NodeMetadata> => {
    try {
      const response = await sendDebuggerCommand<CdpCallFunctionResponse>(wc, "Runtime.callFunctionOn", {
        objectId,
        returnByValue: true,
        silent: true,
        functionDeclaration: NODE_METADATA_FUNCTION,
        arguments: point ? [{ value: point }] : [],
      }, sessionId);
      if (response.exceptionDetails) {
        throw new Error("Selected browser node metadata evaluation failed.");
      }
      return normalizeNodeMetadata(response.result?.value);
    } finally {
      await sendDebuggerCommand(wc, "Runtime.releaseObject", { objectId }, sessionId).catch(() => {});
    }
  };

  const capturePageScreenshot = async (
    wc: WebContents,
    rect?: Electron.Rectangle,
    timeoutMs = SCREENSHOT_TIMEOUT_MS,
  ): Promise<BuiltInBrowserScreenshot> => {
    const image = await withTimeout(
      // No `stayHidden`: a tab the panel is not currently showing has no
      // compositor surface, and asking for one to stay hidden resolves an empty
      // image. Raising the capturer count for the length of the capture is the
      // only thing that makes a background or parked tab answer at all — and it
      // is what keeps this path from falling through to the CDP fallback, where
      // `Page.enable` on a surfaceless view simply never returns.
      wc.capturePage(rect),
      timeoutMs,
      `capturePage timed out after ${timeoutMs}ms`,
    );
    if (image.isEmpty()) {
      throw new Error("Browser screenshot capture returned an empty image.");
    }
    const dataUrl = image.toDataURL();
    const size = image.getSize();
    return {
      capturedAt: new Date().toISOString(),
      width: size.width,
      height: size.height,
      dataUrl,
    };
  };

  const captureCdpScreenshot = async (
    wc: WebContents,
  ): Promise<BuiltInBrowserScreenshot> => withTemporaryDebugger(wc, async () => {
    await sendDebuggerCommand(wc, "Page.enable");
    const result = await sendDebuggerCommand<CdpScreenshotResponse>(wc, "Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
    });
    if (!result.data) {
      throw new Error("Page.captureScreenshot returned no image data.");
    }
    const dataUrl = `data:image/png;base64,${result.data}`;
    const size = nativeImage.createFromDataURL(dataUrl).getSize();
    return {
      capturedAt: new Date().toISOString(),
      width: size.width,
      height: size.height,
      dataUrl,
    };
  });

  const captureElementScreenshot = async (
    wc: WebContents,
    frame: BuiltInBrowserFrame,
    viewport: BuiltInBrowserFrame,
  ): Promise<string | null> => {
    const clipped = clipFrameToViewport(frame, viewport);
    if (clipped.width <= 0 || clipped.height <= 0) return null;
    const screenshot = await capturePageScreenshot(
      wc,
      toElectronRect(clipped),
      ELEMENT_SCREENSHOT_TIMEOUT_MS,
    );
    return screenshot.dataUrl;
  };

  const captureElementMapScreenshot = async (
    wc: WebContents,
    dom: BuiltInBrowserDomSnapshot,
  ): Promise<BuiltInBrowserScreenshot | null> => {
    if (!dom.elements.length) return null;
    const payload = {
      elements: dom.elements.slice(0, MAX_ELEMENT_MAP_ELEMENTS),
    };
    await evaluateElementMapOverlay(wc, payload);
    try {
      return await capturePageScreenshot(wc);
    } finally {
      await evaluateElementMapOverlay(wc, { clear: true }).catch((error) => {
        logger()?.debug("built_in_browser.element_map_cleanup_failed", {
          err: error instanceof Error ? error.message : String(error),
        });
      });
    }
  };

  /**
   * Keep the tab's debugger attached for `fn`. Calls overlap (two remote
   * keystrokes, an observation during an action), so borrows are counted per
   * page: the first one attaches if nothing has, and the debugger detaches
   * only when the last one ends, and only if a borrow attached it, no hold
   * (`acquireDebuggerHold`) needs it and inspect mode does not own it.
   */
  const withTemporaryDebugger = async <T>(
    wc: WebContents,
    fn: () => Promise<T>,
  ): Promise<T> => {
    let borrow = temporaryDebuggerBorrows.get(wc);
    if (!borrow) {
      // Synchronous, so a second caller in the same tick joins this borrow.
      const attachedHere = !wc.debugger.isAttached();
      if (attachedHere) wc.debugger.attach("1.3");
      borrow = { depth: 0, attachedHere };
      temporaryDebuggerBorrows.set(wc, borrow);
    }
    borrow.depth += 1;
    try {
      return await fn();
    } finally {
      borrow.depth -= 1;
      if (borrow.depth === 0) {
        temporaryDebuggerBorrows.delete(wc);
        const held = (tabForWebContents(wc)?.debuggerHolds.size ?? 0) > 0;
        if (borrow.attachedHere && !inspecting && !held) {
          try {
            if (!wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach();
          } catch {
            // ignore debugger detach races
          }
        }
      }
    }
  };

  const cdpEvaluateDeps = { sendDebuggerCommand, withTemporaryDebugger };

  const evaluateBrowserDom = (wc: WebContents, payload: Record<string, unknown>): Promise<unknown> =>
    evaluateInTab(
      cdpEvaluateDeps,
      wc,
      `(${AGENT_DOM_COLLECTOR_FUNCTION})(${JSON.stringify(payload)})`,
      "Browser DOM evaluation failed.",
    );

  const evaluateElementMapOverlay = async (
    wc: WebContents,
    payload: Record<string, unknown>,
  ): Promise<void> => {
    await evaluateInTab(
      cdpEvaluateDeps,
      wc,
      `(${AGENT_ELEMENT_MAP_OVERLAY_FUNCTION})(${JSON.stringify(payload)})`,
      "Browser element map overlay evaluation failed.",
    );
  };

  const readDomSnapshot = async (
    wc: WebContents,
    input: BuiltInBrowserObservationArgs,
  ): Promise<BuiltInBrowserDomSnapshot | null> => {
    const result = await evaluateBrowserDom(wc, {
      maxElements: normalizeObservationMaxElements(input.maxElements),
    });
    return normalizeDomSnapshot(isRecord(result) ? result.snapshot : null);
  };

  /**
   * Send a synthesized mouse event at a point in CSS viewport pixels.
   *
   * Chromium reads `Input.dispatchMouseEvent` coordinates in the space it
   * draws the page in, and an emulation override with `scale` draws CSS pixels
   * smaller: the recording viewport (1280×800) fitted into a narrower pane, or a
   * device preset letterboxed into it. Element rects, handles and `--x/--y`
   * are CSS pixels, so without this a click aimed at an element's centre
   * landed at centre ÷ scale, on some other element or off the page, and was
   * "delivered" without doing anything. Every synthesized mouse event goes
   * through here.
   */
  const dispatchPageMouseEvent = async (
    tab: BrowserTabState,
    params: { type: string; x: number; y: number } & Record<string, unknown>,
    /** A cross-site frame's session (`createBrowserPointFrameInput`); `x/y` are then that frame's. */
    sessionId?: string,
  ): Promise<void> => {
    const scale = tab.emulation
      ? tabCapabilities.emulationInputScale(tab)
      : recordingViewport.inputScale(tab);
    await sendDebuggerCommand(
      tab.webContents,
      "Input.dispatchMouseEvent",
      scale === 1 ? params : { ...params, x: params.x * scale, y: params.y * scale },
      sessionId,
    );
  };

  /**
   * A click at a viewport point (CSS pixels) on the cross-site frame under it,
   * when the tab is unfocused and one is there (`createBrowserPointFrameInput`):
   * a click on the tab's own session would land on the outer page. Hold the
   * tab's debugger around this call. False: send it on the tab's own session.
   */
  const clickInCrossSiteFrameAt = async (
    tab: BrowserTabState,
    point: { x: number; y: number },
    options: { button: string; clickCount: number },
  ): Promise<boolean> =>
    pointFrameInput.withPointSession(tab.webContents, point, async (target) => {
      if (!target) return false;
      const { x, y } = target.point;
      await dispatchPageMouseEvent(tab, { type: "mouseMoved", x, y, button: "none" }, target.sessionId);
      await dispatchPageMouseEvent(tab, { type: "mousePressed", x, y, ...options }, target.sessionId);
      await dispatchPageMouseEvent(tab, { type: "mouseReleased", x, y, ...options }, target.sessionId);
      return true;
    });

  const resolveClickTarget = async (
    tab: BrowserTabState,
    input: Pick<BuiltInBrowserClickArgs, "selector" | "text" | "testId" | "elementIndex" | "handle" | "x" | "y" | "maxElements">,
  ): Promise<{ x: number; y: number; element: BuiltInBrowserElementSnapshot | null }> => {
    const x = optionalFiniteNumber(input.x);
    const y = optionalFiniteNumber(input.y);
    if (x != null || y != null) {
      if (x == null || y == null) {
        throw new Error("Browser click requires both x and y when using coordinates.");
      }
      await captureActionBaseline(tab, input);
      return { x: normalizeDimension(x), y: normalizeDimension(y), element: null };
    }

    if (!hasElementTarget(input)) {
      throw new Error("Browser click requires x/y, selector, text, testId, elementIndex, or handle.");
    }

    const result = await evaluateBrowserDom(tab.webContents, {
      maxElements: normalizeObservationMaxElements(input.maxElements),
      locate: await elementLocatePayloadForInput(tab, input),
    });
    const record = isRecord(result) ? result : {};
    const error = stringOrNull(record.error);
    if (error) throw new Error(error);
    const target = normalizeElementSnapshot(record.target);
    if (!target) {
      throw new Error("No matching browser element was found for click.");
    }
    if (target.disabled) throw new Error("Matching browser element is disabled.");
    const tracker = actionEffectTrackers.get(tab)?.tracker;
    noteAgentActionBaseline(tracker, record);
    noteAgentActionResolved(tracker, target, input.handle);
    return {
      x: normalizeDimension(target.center.x),
      y: normalizeDimension(target.center.y),
      element: target,
    };
  };

  const focusElementTarget = async (
    tab: BrowserTabState,
    input: BuiltInBrowserElementTargetInput,
    options: { select?: boolean; clear?: boolean } = {},
  ): Promise<BuiltInBrowserElementSnapshot> => {
    if (!hasElementTarget(input)) {
      throw new Error("Browser element target requires selector, text, testId, elementIndex, or handle.");
    }
    const result = await evaluateBrowserDom(tab.webContents, {
      maxElements: normalizeObservationMaxElements(input.maxElements),
      focus: true,
      select: options.select === true,
      clear: options.clear === true,
      editableRequired: options.clear === true,
      locate: await elementLocatePayloadForInput(tab, input),
    });
    const record = isRecord(result) ? result : {};
    const error = stringOrNull(record.error);
    if (error) throw new Error(error);
    const target = normalizeElementSnapshot(record.target);
    if (!target) throw new Error("No matching browser element was found.");
    if (target.disabled) throw new Error("Matching browser element is disabled.");
    const tracker = actionEffectTrackers.get(tab)?.tracker;
    noteAgentActionBaseline(tracker, record);
    noteAgentActionResolved(tracker, target, input.handle);
    return target;
  };

  const waitForBrowserCondition = async (
    tab: BrowserTabState,
    input: BuiltInBrowserWaitArgs,
  ): Promise<void> => {
    const timeoutMs = normalizeBrowserWaitTimeoutMs(input.timeoutMs);
    const deadline = Date.now() + timeoutMs;
    let lastError: string | null = null;
    do {
      try {
        const matched = await browserWaitConditionMatched(tab, input);
        if (matched) return;
        // Only a check that is still failing at the deadline is an error.
        lastError = null;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) break;
      await waitForTabActivity(tab, browserWaitWakeTimeoutMs(tab, input, remainingMs));
    } while (Date.now() < deadline);
    // A condition that never came true is the agent's answer; a check that kept failing is not.
    if (lastError) throw new Error(lastError);
    throw new AdeExpectedError(`Timed out waiting for browser condition after ${timeoutMs}ms.`, "user");
  };

  const browserWaitWakeTimeoutMs = (
    tab: BrowserTabState,
    input: BuiltInBrowserWaitArgs,
    remainingMs: number,
  ): number => {
    const loadState = normalizeLoadState(input.loadState);
    if (loadState === "network-idle" && !tab.webContents.isLoading() && tab.pendingNetworkRequests.size === 0) {
      const idleRemainingMs = normalizeBrowserNetworkIdleMs(input.networkIdleMs) - (Date.now() - tab.lastNetworkActivityAtMs);
      if (idleRemainingMs > 0) return Math.max(1, Math.min(remainingMs, idleRemainingMs));
    }
    return Math.min(remainingMs, 1_000);
  };

  const browserWaitConditionMatched = async (
    tab: BrowserTabState,
    input: BuiltInBrowserWaitArgs,
  ): Promise<boolean> => {
    const expectedUrl = stringOrNull(input.url);
    if (expectedUrl && !tab.webContents.getURL().includes(expectedUrl)) return false;

    if (input.loadState != null && !normalizeLoadState(input.loadState)) {
      throw new Error("Browser wait loadState must be domcontentloaded, load, or network-idle.");
    }
    const loadState = normalizeLoadState(input.loadState);
    if (loadState) {
      if (loadState === "network-idle") {
        if (tab.webContents.isLoading()) return false;
        if (tab.pendingNetworkRequests.size > 0) return false;
        if (Date.now() - tab.lastNetworkActivityAtMs < normalizeBrowserNetworkIdleMs(input.networkIdleMs)) return false;
      }
      const readyState = await readDocumentReadyState(tab.webContents).catch(() => null);
      if (loadState === "domcontentloaded" && readyState !== "interactive" && readyState !== "complete") return false;
      if ((loadState === "load" || loadState === "network-idle") && readyState !== "complete") return false;
    }

    if (hasElementTarget(input)) {
      const result = await evaluateBrowserDom(tab.webContents, {
        maxElements: normalizeObservationMaxElements(input.maxElements),
        locate: await elementLocatePayloadForInput(tab, input),
      });
      const record = isRecord(result) ? result : {};
      const target = normalizeElementSnapshot(record.target);
      return Boolean(target && !target.disabled);
    }
    return true;
  };

  const readDocumentReadyState = async (wc: WebContents): Promise<string | null> => {
    const result = await evaluateBrowserDom(wc, { readyState: true, maxElements: 1 });
    const record = isRecord(result) ? result : {};
    return stringOrNull(record.readyState);
  };

  const elementLocatePayloadForInput = (
    tab: BrowserTabState,
    input: BuiltInBrowserElementTargetInput,
  ): Promise<Record<string, unknown>> =>
    resolveAgentElementLocatePayload(input, (handle) =>
      readObservationElementHandle(tab, handle));

  const readObservationElementHandle = async (
    tab: BrowserTabState,
    handle: string,
  ): Promise<BuiltInBrowserElementSnapshot> => {
    const parsed = parseObservationElementHandle(handle);
    if (!parsed) {
      throw new Error("Browser element handle must look like obs-...:e:<index>.");
    }
    const jsonPath = path.join(
      observationDirectory(tab),
      `${sanitizeObservationPathSegment(parsed.observationId)}.json`,
    );
    let parsedObservation: unknown;
    try {
      parsedObservation = JSON.parse(await fs.readFile(jsonPath, "utf8"));
    } catch {
      throw new Error("Browser element handle expired or was pruned from scratch observations.");
    }
    const observation = isRecord(parsedObservation) ? parsedObservation : {};
    if (stringOrNull(observation.tabId) !== tab.id) {
      throw new Error("Browser element handle belongs to a different browser tab.");
    }
    const dom = isRecord(observation.dom) ? observation.dom : {};
    const elements = Array.isArray(dom.elements)
      ? dom.elements
          .map(normalizeElementSnapshot)
          .filter((entry): entry is BuiltInBrowserElementSnapshot => Boolean(entry))
      : [];
    const element = elements.find((entry) => entry.index === parsed.index) ?? null;
    if (!element) {
      throw new Error("Browser element handle no longer points to a saved element.");
    }
    return element;
  };

  const actionResult = async (
    tab: BrowserTabState,
    input: BuiltInBrowserAgentActionArgs,
  ): Promise<BuiltInBrowserAgentActionResult> => {
    const sessionEntry = sessionFromInput(input);
    if (input.observe !== false) {
      const waitMs = normalizeActionObserveDelayMs(input.waitAfterMs);
      if (waitMs > 0) await delay(waitMs);
    }
    // The action already ran. An observation that fails after it (a full
    // disk, a scratch folder it cannot make) must not turn it into a failure:
    // the agent would run it again, and a second click is a second submit.
    let observation: BuiltInBrowserObservation | null = null;
    let observationError: string | null = null;
    if (input.observe !== false) {
      try {
        observation = await observe({ ...input, tabId: tab.id });
      } catch (error) {
        observationError = error instanceof Error ? error.message : String(error);
        logger()?.warn("built_in_browser.action_observation_failed", { tabId: tab.id, err: observationError });
      }
    }
    const effectEntry = actionEffectTrackers.get(tab);
    const tracker = effectEntry?.tracker ?? createAgentActionEffectTracker();
    return {
      ok: true,
      observation,
      status: scopeStatusForInput(getStatus(), input),
      trace: null,
      session: sessionEntry ? sessionSnapshot(sessionEntry) : null,
      resolved: tracker.resolved,
      effect: navigationApprovalEffect(effectEntry?.navigationApproval ?? null)
        ?? (observationError
          ? {
            status: "not_checked",
            reason: `the action ran, but the observation after it failed: ${observationError}. Do not repeat the action; run \`ade browser observe\` to see the page.`,
          }
          : agentActionEffect(tracker, {
            action: effectEntry?.action ?? "action",
            observed: observation != null,
            after: observation?.dom,
          })),
      ...(observationError ? { observationError } : {}),
    };
  };

  const writeObservation = async (
    tab: BrowserTabState,
    screenshot: BuiltInBrowserScreenshot | null,
    input: BuiltInBrowserObservationArgs,
    dom: BuiltInBrowserDomSnapshot | null,
    elementMapScreenshot: BuiltInBrowserScreenshot | null,
    diagnostics: BuiltInBrowserDiagnostics | null,
    sessionId: string | null,
    screenshotUnavailable: string | null = null,
  ): Promise<BuiltInBrowserObservation> => {
    if (!observationRelativeBasePath) {
      throw new Error("Browser observations are unavailable because no scratch root is configured.");
    }
    const keepCount = normalizeObservationKeepCount(input.keepCount);
    const id = `obs-${Date.now()}-${randomUUID()}`;
    const dir = observationDirectory(tab);
    const elementMapPath = path.join(dir, `${id}.map.png`);
    const jsonPath = path.join(dir, `${id}.json`);
    await fs.mkdir(dir, { recursive: true });
    // No image means no `.png` and a null path: the sidecar JSON still keeps the
    // DOM handles resolvable, and readers that look for `filePath` (proof, the
    // Work-tools frame list) skip it rather than filing a missing file.
    const image = screenshot ? decodeDataUrl(screenshot.dataUrl) : null;
    const filePath = image ? path.join(dir, `${id}.png`) : null;
    if (image && filePath) await fs.writeFile(filePath, image.buffer);
    // Agents read these paths; they use forward slashes on every OS.
    const relativePath = filePath ? normalizeRelative(path.relative(observationRelativeBasePath, filePath)) : null;
    const domWithHandles = dom ? applyObservationHandles(dom, id) : null;
    let elementMap: BuiltInBrowserObservationElementMap | null = null;
    if (elementMapScreenshot) {
      const elementMapImage = decodeDataUrl(elementMapScreenshot.dataUrl);
      await fs.writeFile(elementMapPath, elementMapImage.buffer);
      elementMap = {
        filePath: elementMapPath,
        relativePath: normalizeRelative(path.relative(observationRelativeBasePath, elementMapPath)),
        width: elementMapScreenshot.width,
        height: elementMapScreenshot.height,
        mimeType: elementMapImage.mimeType,
        elementCount: domWithHandles?.elements.length ?? 0,
        ...(input.includeDataUrl ? { dataUrl: elementMapScreenshot.dataUrl } : {}),
      };
    }
    const pageHint = narrowPageHint(tab, screenshot?.width ?? null);
    const observation: BuiltInBrowserObservation = {
      id,
      tabId: tab.id,
      sessionId,
      url: tab.webContents.isDestroyed() ? null : emptyToNull(tab.webContents.getURL()),
      title: tab.webContents.isDestroyed() ? null : emptyToNull(tab.webContents.getTitle()),
      capturedAt: screenshot?.capturedAt ?? new Date().toISOString(),
      width: screenshot?.width ?? null,
      height: screenshot?.height ?? null,
      mimeType: image?.mimeType ?? null,
      filePath,
      relativePath,
      ...(screenshotUnavailable ? { screenshotUnavailable } : {}),
      ...(pageHint ? { narrowPageHint: pageHint } : {}),
      ...(input.includeDataUrl && screenshot ? { dataUrl: screenshot.dataUrl } : {}),
      ...(domWithHandles ? { dom: domWithHandles } : {}),
      ...(elementMap ? { elementMap } : {}),
      ...(diagnostics ? { diagnostics } : {}),
      ownerLaneId: tab.ownerLaneId,
      ownerChatSessionId: tab.ownerChatSessionId,
      cleanup: {
        keepCount,
        keptCount: 1,
        deletedCount: 0,
      },
    };
    await fs.writeFile(jsonPath, `${JSON.stringify({ ...observation, filePath, relativePath }, null, 2)}\n`, "utf8");
    observation.cleanup = await pruneObservationDirectory(dir, keepCount);
    void pruneObservationCacheRoot(
      path.join(observationRootPath!, sanitizeObservationPathSegment(args.collection.key)),
      DEFAULT_OBSERVATION_MAX_AGE_MS,
    ).catch((error) => {
      logger()?.debug("built_in_browser.observation_stale_prune_failed", {
        err: error instanceof Error ? error.message : String(error),
      });
    });
    await fs.writeFile(jsonPath, `${JSON.stringify(observation, null, 2)}\n`, "utf8");
    return observation;
  };

  const restorePersistedTabs = async (): Promise<void> => {
    if (disposed) return;
    const restored = args.restoredState;
    if (!restored?.tabs.length) return;
    // A tab a chat opened was work for one task. Nobody may sit at this
    // machine to close it, so bringing it back at every start filled the cap
    // with dead dev servers and stale sign-in pages (ledger T1). It comes back
    // only when a person kept it.
    const activeSaved = restored.tabs[restored.activeIndex] ?? null;
    const seenIds = new Set<string>();
    const saved = restored.tabs
      .filter((tab) => tab.openedBy !== "chat" || tab.keptByPerson === true)
      .slice(0, tabLimit());
    if (saved.length === 0) {
      logger()?.info("built_in_browser.tabs_restore_skipped", {
        collectionKey: args.collection.key,
        droppedAgentTabCount: restored.tabs.length,
      });
      return;
    }
    restoringTabs = true;
    const restoredTabs = saved.map((entry) => {
      const id = entry.id && !seenIds.has(entry.id) && !args.isTabIdLive?.(entry.id) ? entry.id : null;
      if (id) seenIds.add(id);
      // The same id after a restart, so an id an agent saved, or one in an
      // earlier error, still names this tab (ledger T3).
      const tab = createTabState(null, id);
      tab.openedBy = entry.openedBy ?? "human";
      tab.openedByChatSessionId = entry.openedByChatSessionId ?? null;
      tab.openedByLaneId = entry.openedByLaneId ?? null;
      tab.groupLaneId = entry.groupLaneId ?? null;
      tab.keptByPerson = entry.keptByPerson === true;
      tab.pendingRestoreUrl = entry.url ?? null;
      return tab;
    });
    tabs = restoredTabs;
    const activeIndex = activeSaved ? saved.indexOf(activeSaved) : -1;
    activeTabId = restoredTabs[activeIndex]?.id ?? restoredTabs[0]?.id ?? null;
    logger()?.info("built_in_browser.tabs_restore_started", {
      collectionKey: args.collection.key,
      tabCount: restoredTabs.length,
      droppedAgentTabCount: restored.tabs.length - saved.length,
    });
    const results = await Promise.allSettled(restoredTabs.map((tab, index) => (
      loadUrlSafely(tab.webContents, saved[index]?.url ?? "about:blank")
    )));
    restoringTabs = false;
    if (disposed) return;
    logger()?.info("built_in_browser.tabs_restore_completed", {
      collectionKey: args.collection.key,
      tabCount: restoredTabs.length,
      failedCount: results.filter((result) => result.status === "rejected").length,
    });
    emitStatus();
  };

  /**
   * Per-tab capability surface — emulation, zoom, find, DevTools, the network
   * log and HAR, the extra page actions, the preview stream and recording.
   *
   * Constructed here, at the bottom of the factory, rather than where the
   * sections used to sit: the deps below include closures declared later in
   * this function (`actionResult`, `resolveClickTarget`, `sendDebuggerCommand`
   * …), and an object literal built any earlier would read them in their
   * temporal dead zone. Everything that calls back into these does so from
   * inside a function body, so the ordering is safe.
   */
  const tabCapabilities = createBuiltInBrowserTabCapabilities({
    logger,
    demoEngine: args.demoEngine ?? null,
    emit,
    emitStatus,
    statusForInput: (input) => scopeStatusForInput(getStatus(), input),
    getActiveTabId: () => activeTabId,
    getWindow: () => win,
    getEmulationViewScale: () => emulationViewScale,
    tabById,
    targetTabFromInput,
    prepareTabCapability,
    runTracedTabCapability,
    runTracedAgentAction,
    actionResult,
    acquireDebuggerHold,
    releaseDebuggerHold,
    sendDebuggerCommand,
    withTemporaryDebugger,
    onDebuggerMessage,
    dispatchPageMouseEvent,
    resolveClickTarget,
    focusElementTarget,
    noteDemoAction,
    observationDirectory,
    observationRootPath,
    observationRelativeBasePath,
    traceAutoEndedRecording,
    getCollectionProjectRoot: () => args.collection.projectRoot,
    // A tab that gains or loses its last watcher has to be re-placed: parked
    // just outside the window while somebody previews it, detached once nobody
    // does. `attachViewsToCurrentWindow` is the one place that decides that.
    onPreviewWatchersChanged: (tabId) => {
      // A preview/observe subscription is the other thing that runs for minutes
      // with no command behind it — the Work tab's corner card watching a tab
      // the agent set up and is now reading. Same hold API as a recording, and
      // released the moment the last subscriber leaves.
      if (tabCapabilities.hasPreviewWatchers(tabId)) {
        presenceHolds.holdForTab(tabId);
      } else {
        presenceHolds.releaseHoldForTab(tabId);
      }
      attachViewsToCurrentWindow();
    },
    // A parked tab is boxed at its device's size (see `parkedPreviewRect`).
    onTabEmulationChanged: () => attachViewsToCurrentWindow(),
    // In front of the person: the pane's tab, in a window that has focus.
    isTabOnScreen: (tabId) => Boolean(
      tabId === activeTabId
      && visible
      && win
      && !win.isDestroyed()
      && win.isVisible()
      && !win.isMinimized()
      && win.isFocused(),
    ),
    onRemoteEmulationCleared: (tab) => refreshRecordingViewport(tab),
    isTabSurfaced: (tabId) => surfacedTabIds.has(tabId),
    holdCaptureSurface: async (tabId) => {
      const release = acquireCaptureHold(tabId);
      await waitForWarmToFinish(tabId);
      return release;
    },
    // Pin the tab to the fixed recording viewport and wait for the override to
    // land before the recorder negotiates its first frame, so the video opens
    // at 1280×800 rather than the pane's size.
    prepareRecordingViewport: async (tab) => {
      reconcileRecordingViewports();
      await settleRecordingViewport(tab);
    },
    createRecordingWindow: args.createRecordingWindow ?? null,
    createTabRecorder: args.createTabRecorder ?? null,
  });

  hasPreviewWatchers = (tabId) => tabCapabilities.hasPreviewWatchers(tabId);

  const tabRestorationPromise = args.waitForProfileMigration()
    .then(restorePersistedTabs)
    .catch((error) => {
      restoringTabs = false;
      if (disposed) return;
      logger()?.warn("built_in_browser.tabs_restore_failed", {
        collectionKey: args.collection.key,
        error: error instanceof Error ? error.message : String(error),
      });
    });

  return {
    attachToWindow,
    detachFromWindow,
    getStatus,
    getStatusForInput,
    /**
     * Every tab this collection holds, including ones whose `webContents` are
     * already gone.
     *
     * `getStatus` filters destroyed tabs out — correct for a status nobody can
     * act on, wrong for teardown, which is exactly the moment the tabs are being
     * destroyed and the last moment their ids are knowable.
     */
    listTabIds: (): string[] => tabs.map((tab) => tab.id),
    /** This collection's tab id for a `WebContents`, or null. */
    tabIdForWebContents: (wc: WebContents): string | null => tabForWebContents(wc)?.id ?? null,
    describeTabForWebContents: (wc: WebContents) => {
      const tab = tabForWebContents(wc);
      return tab
        ? {
            openedBy: tab.openedBy,
            ownerLaneId: tab.ownerLaneId,
            ownerChatSessionId: tab.ownerChatSessionId,
            ownerLeaseExpiresAt: tab.ownerLeaseExpiresAt,
          }
        : null;
    },
    requestOriginAccess,
    claim,
    releaseLane,
    chatBrowserLifecycle,
    keepTab,
    hasLiveTab,
    captureTabFrameForRemote,
    sendRemoteHumanInput,
    startHandoff,
    endHandoff,
    waitForHandoff,
    startSession,
    listSessions,
    endSession,
    showPanel,
    setBounds,
    navigate,
    createTab,
    switchTab,
    handTabToChat,
    closeTab,
    reload,
    goBack,
    goForward,
    stop,
    trustCertificate,
    observe,
    getTrace,
    click,
    typeText,
    dispatchKey,
    scroll,
    fill,
    signin,
    signup,
    handleLoginSubmission,
    savedLoginsForTab,
    fillSavedLogin,
    loginOfferForTab: (tabId: string) => loginOffers.offerForTab(tabId),
    acceptLoginOffer: (offerId: string) => loginOffers.accept(offerId),
    dismissLoginOffer: (offerId: string) => loginOffers.dismiss(offerId),
    clear,
    wait,
    startInspect,
    stopInspect,
    captureScreenshot,
    selectPoint,
    selectCurrent,
    clearSelection,
    setEmulation: async (input: BuiltInBrowserSetEmulationArgs) => {
      const result = await tabCapabilities.setEmulation(input);
      // Clearing a preset clears Chromium's override outright, ours included
      // when no preset was on; put the recording viewport back if it still applies.
      const tab = tabById(result.tabId);
      if (tab) refreshRecordingViewport(tab);
      return result;
    },
    setZoom: tabCapabilities.setZoom,
    findInPage: tabCapabilities.findInPage,
    stopFindInPage: tabCapabilities.stopFindInPage,
    readText: tabCapabilities.readText,
    setDevTools: tabCapabilities.setDevTools,
    setNetworkLogging: tabCapabilities.setNetworkLogging,
    getNetworkLog: tabCapabilities.getNetworkLog,
    listDownloads,
    waitForDownload,
    readClipboard,
    writeClipboard,
    exportHar: tabCapabilities.exportHar,
    hover: tabCapabilities.hover,
    drag: tabCapabilities.drag,
    selectOption: tabCapabilities.selectOption,
    uploadFile: tabCapabilities.uploadFile,
    dropFiles: tabCapabilities.dropFiles,
    paste: tabCapabilities.paste,
    startRecording: tabCapabilities.startRecording,
    stopRecording: tabCapabilities.stopRecording,
    startPreviewStream: tabCapabilities.startPreviewStream,
    stopPreviewStream: tabCapabilities.stopPreviewStream,
    dispose,
  };
}

export type BuiltInBrowserService = ReturnType<typeof createBuiltInBrowserService>;

/** Origin of an http(s) URL; `null` for `about:blank` and anything unparsable. */
function originOrNull(value: string | null | undefined): string | null {
  const url = emptyToNull(value ?? "");
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/** Inline icons a page can hand us before any network round trip. */
const MAX_INLINE_FAVICON_CHARS = 32 * 1024;

/**
 * Picks the favicon to show for a tab.
 *
 * Prefers a real http(s) URL — the renderer points an `<img>` at it and lets
 * Chromium's cache do the work, so main never fetches anything. A `data:` icon
 * is accepted as a fallback but only under 32 KB: some pages inline a full PNG
 * sprite, and copying that into every status event would put megabytes on the
 * IPC path for a 16 px square.
 */
function pickBrowserFaviconUrl(favicons: unknown): string | null {
  if (!Array.isArray(favicons)) return null;
  let inlineFallback: string | null = null;
  for (const entry of favicons) {
    if (typeof entry !== "string") continue;
    const value = entry.trim();
    if (!value) continue;
    if (/^https?:\/\//i.test(value)) return value;
    if (inlineFallback == null && /^data:image\//i.test(value) && value.length <= MAX_INLINE_FAVICON_CHARS) {
      inlineFallback = value;
    }
  }
  return inlineFallback;
}

/**
 * The most favicon *bytes* this process will inline into a tab's state.
 *
 * A favicon is a 16px square; anything past this is a sprite sheet or a
 * mislabelled download, and copying it into every status event would put it on
 * the IPC path repeatedly. Over the cap the tab keeps the raw http(s) URL.
 */
const MAX_FETCHED_FAVICON_BYTES = 64 * 1024;

/** How long a favicon fetch may take before the raw URL stands as the answer. */
const FAVICON_FETCH_TIMEOUT_MS = 5_000;

/** Icons remembered per service. Favicons repeat hard across tabs and reloads. */
const FAVICON_CACHE_MAX_ENTRIES = 200;

/** Mime types that may be spliced into a `data:` URL. */
const FAVICON_MIME_PATTERN = /^image\/[a-z0-9.+-]+$/u;

/**
 * The favicon URL this process may fetch, or `null`.
 *
 * Deliberately narrower than "the URL Chromium handed us": the bytes come back
 * through the tab's own session, so this is a request made on the page's
 * behalf and it inherits the page's cookies. It must therefore refuse the same
 * addresses the recents list refuses — a credential in the query or fragment
 * (an icon URL is not supposed to carry one, and a redirect chain that lands on
 * one must not be inlined and stored), an embedded userinfo, and loopback on an
 * ephemeral port, which is somebody else's short-lived local server rather
 * than a dev server the human chose.
 */
function faviconFetchTarget(value: string): URL | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (faviconParamsCarryCredential(url.searchParams)) return null;
  if (url.hash.length > 1 && faviconParamsCarryCredential(new URLSearchParams(url.hash.slice(1)))) {
    return null;
  }
  if (isLoopbackHostname(url.hostname)) {
    const port = Number(url.port);
    if (Number.isInteger(port) && port >= EPHEMERAL_LOOPBACK_PORT_MIN) return null;
  }
  return url;
}

function faviconParamsCarryCredential(params: URLSearchParams): boolean {
  for (const name of params.keys()) {
    if (isRedactedBuiltInBrowserQueryParam(name)) return true;
  }
  return false;
}

/**
 * Pulls a favicon's bytes through a tab's session and returns them as a
 * `data:` URL, or `null` when the raw URL should stand instead.
 *
 * The renderer runs under a CSP whose `img-src` list is a fixed set of known
 * hosts, so an `<img src="https://news.ycombinator.com/favicon.ico">` is simply
 * blocked and the row wears the fallback globe. Widening the CSP to `https:`
 * would let any page ADE has ever visited become an image the renderer fetches;
 * fetching here instead keeps that request inside the browser session that
 * already made it, and hands the renderer bytes it is always allowed to draw.
 *
 * Every failure is silent and returns `null`: a missing icon is cosmetic, and
 * the caller keeps the http(s) URL, which still works wherever the CSP allows.
 */
async function fetchFaviconDataUrl(wc: WebContents, value: string): Promise<string | null> {
  const target = faviconFetchTarget(value);
  if (!target) return null;
  const session = wc.isDestroyed() ? null : wc.session;
  if (!session || typeof session.fetch !== "function") return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FAVICON_FETCH_TIMEOUT_MS);
  timer.unref?.();
  try {
    const response = await Promise.race([
      session.fetch(target.toString(), {
        method: "GET",
        // The page's own cookies and nothing else: no Authorization header, no
        // credentials this process invents.
        credentials: "include",
        redirect: "follow",
        signal: controller.signal,
      }),
      // Electron's `net.fetch` honours the signal, but a body that trickles in
      // forever would still hold the promise open, so the deadline is enforced
      // here too rather than trusted to the abort.
      new Promise<null>((resolve) => {
        const deadline = setTimeout(() => resolve(null), FAVICON_FETCH_TIMEOUT_MS);
        deadline.unref?.();
      }),
    ]);
    if (!response || !response.ok) return null;
    const mime = (response.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (!FAVICON_MIME_PATTERN.test(mime)) return null;
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > MAX_FETCHED_FAVICON_BYTES) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_FETCHED_FAVICON_BYTES) return null;
    return `data:${mime};base64,${bytes.toString("base64")}`;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

function tabStatus(tab: BrowserTabState): BuiltInBrowserTab {
  const wc = tab.webContents;
  const url = tab.sleeping ? tab.sleeping.url : (wc.isDestroyed() ? null : (emptyToNull(wc.getURL()) ?? tab.pendingRestoreUrl));
  // A launchpad tab stops being one the moment it points at a real page, even
  // if the flag has not been cleared yet (a redirect chain, a restored tab).
  const isLaunchpad = tab.isLaunchpad && (url == null || url === "about:blank");
  return {
    id: tab.id,
    url,
    title: isLaunchpad ? "New tab" : tab.sleeping ? tab.sleeping.title : (wc.isDestroyed() ? null : emptyToNull(wc.getTitle())),
    sleeping: tab.sleeping != null,
    isLaunchpad,
    loadError: tab.loadError,
    isolatedProfile: tab.isolation?.profile ?? null,
    faviconUrl: tab.faviconUrl,
    isLoading: wc.isDestroyed() ? false : wc.isLoading(),
    canGoBack: wc.isDestroyed() ? false : wc.canGoBack(),
    canGoForward: wc.isDestroyed() ? false : wc.canGoForward(),
    groupLaneId: tab.groupLaneId,
    ownerLaneId: tab.ownerLaneId,
    ownerChatSessionId: tab.ownerChatSessionId,
    ownerClaimedAt: tab.ownerClaimedAt,
    ownerLastActiveAt: tab.ownerLastActiveAt,
    ownerLeaseExpiresAt: tab.ownerLeaseExpiresAt,
    openedBy: tab.openedBy,
    openedByChatSessionId: tab.openedByChatSessionId,
    openedByLaneId: tab.openedByLaneId,
    keptByPerson: tab.keptByPerson,
    autoCloseAt: tab.autoCloseAtMs != null && !tab.keptByPerson ? new Date(tab.autoCloseAtMs).toISOString() : null,
    createdAt: tab.createdAt,
    zoomFactor: tab.zoomFactor,
    devToolsOpen: tab.devToolsMode !== null,
    emulation: tab.emulation,
    agentViewport: tabUsesRecordingViewport(tab)
      ? { width: BUILT_IN_BROWSER_RECORDING_VIEWPORT.width, height: BUILT_IN_BROWSER_RECORDING_VIEWPORT.height }
      : null,
    networkLogging: tab.networkLoggingEnabled,
    recording: tab.recording
      ? { startedAt: tab.recording.startedAt, fps: tab.recording.fps }
      : null,
    handoff: handoffSnapshot(tab.handoff),
    pendingHttpAuth: pendingHttpAuthFor(tab.webContents),
  };
}

/** A remote viewer's key names (Electron's) as the agent key names CDP events are built from. */
const REMOTE_KEY_TO_AGENT_KEY: Record<string, string> = {
  Up: "ArrowUp",
  Down: "ArrowDown",
  Left: "ArrowLeft",
  Right: "ArrowRight",
};

/** CDP key events for a remote viewer's key; null for a key CDP has no name for (it goes the native way only). */
function remoteKeyEvents(key: string): ReturnType<typeof keyEventsForAgentInput> | null {
  try {
    return keyEventsForAgentInput(REMOTE_KEY_TO_AGENT_KEY[key] ?? key);
  } catch {
    return null;
  }
}

/** Strip the runtime-only timer/waiter fields before the state crosses a wire. */
function handoffSnapshot(handoff: BrowserTabHandoffState | null): BuiltInBrowserTabHandoff | null {
  if (!handoff) return null;
  return {
    reason: handoff.reason,
    startedAt: handoff.startedAt,
    expiresAt: handoff.expiresAt,
    requestedByChatSessionId: handoff.requestedByChatSessionId,
    requestedByLaneId: handoff.requestedByLaneId,
    startedAtOrigin: handoff.startedAtOrigin,
    previousOwner: { ...handoff.previousOwner },
  };
}

function toElectronRect(frame: BuiltInBrowserFrame): Electron.Rectangle {
  return {
    x: Math.max(0, Math.round(frame.x)),
    y: Math.max(0, Math.round(frame.y)),
    width: Math.max(0, Math.round(frame.width)),
    height: Math.max(0, Math.round(frame.height)),
  };
}

function normalizeObservationKeepCount(value: unknown): number {
  const raw = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : DEFAULT_OBSERVATION_KEEP_COUNT;
  return Math.max(1, Math.min(MAX_OBSERVATION_KEEP_COUNT, raw));
}

function normalizeObservationMaxElements(value: unknown): number {
  const raw = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : DEFAULT_OBSERVATION_MAX_ELEMENTS;
  return Math.max(1, Math.min(MAX_OBSERVATION_MAX_ELEMENTS, raw));
}

function normalizeActionObserveDelayMs(value: unknown): number {
  const raw = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : DEFAULT_ACTION_OBSERVE_DELAY_MS;
  return Math.max(0, Math.min(MAX_ACTION_OBSERVE_DELAY_MS, raw));
}

function normalizeBrowserWaitTimeoutMs(value: unknown): number {
  const raw = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : DEFAULT_BROWSER_WAIT_TIMEOUT_MS;
  return Math.max(1, Math.min(MAX_BROWSER_WAIT_TIMEOUT_MS, raw));
}

function normalizeBrowserNetworkIdleMs(value: unknown): number {
  const raw = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : DEFAULT_BROWSER_NETWORK_IDLE_MS;
  return Math.max(0, Math.min(MAX_BROWSER_NETWORK_IDLE_MS, raw));
}

function normalizeTraceLimit(value: unknown): number {
  const raw = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : DEFAULT_BROWSER_TRACE_LIMIT;
  return Math.max(1, Math.min(MAX_BROWSER_TRACE_LIMIT, raw));
}

function normalizeLeaseTtlMs(value: unknown): number {
  const raw = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : DEFAULT_TAB_LEASE_TTL_MS;
  return Math.max(1_000, Math.min(MAX_TAB_LEASE_TTL_MS, raw));
}

function builtInBrowserDownloadPath(
  filename: string,
  reservedPaths: ReadonlySet<string>,
  directory: string | null = null,
): string {
  const downloadsDir = directory ?? app.getPath("downloads");
  return uniqueDownloadPath(downloadsDir, filename, reservedPaths);
}

function sanitizeDownloadFilename(value: string | null | undefined): string {
  const base = path.basename(value?.trim() || "");
  const sanitized = base.replace(DOWNLOAD_FILENAME_UNSAFE_RE, "_").trim();
  if (sanitized && sanitized !== "." && sanitized !== "..") return sanitized;
  return `ade-browser-download-${Date.now()}`;
}

function uniqueDownloadPath(directory: string, filename: string, reservedPaths: ReadonlySet<string>): string {
  const parsed = path.parse(filename);
  let candidate = path.join(directory, filename);
  for (let index = 1; index < 1_000 && downloadPathUnavailable(candidate, reservedPaths); index += 1) {
    candidate = path.join(directory, `${parsed.name} (${index})${parsed.ext}`);
  }
  if (downloadPathUnavailable(candidate, reservedPaths)) {
    throw new Error(`Could not find an unused download filename for ${filename}`);
  }
  return candidate;
}

function downloadPathUnavailable(candidate: string, reservedPaths: ReadonlySet<string>): boolean {
  return existsSync(candidate) || reservedPaths.has(downloadPathReservationKey(candidate));
}

function downloadPathReservationKey(filePath: string): string {
  const normalized = path.normalize(path.resolve(filePath));
  if (process.platform === "darwin" || process.platform === "win32") {
    return normalized.toLocaleLowerCase("en-US");
  }
  return normalized;
}

function downloadUrlOrigin(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.origin === "null" ? url.protocol : url.origin;
  } catch {
    return null;
  }
}

function downloadUrlForDiagnostics(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.origin === "null") return url.protocol;
    return `${url.origin}${url.pathname}`;
  } catch {
    return null;
  }
}

function isLeaseExpired(value: string | null): boolean {
  if (!value) return true;
  const timestamp = Date.parse(value);
  return !Number.isFinite(timestamp) || timestamp <= Date.now();
}

function normalizeLoadState(value: unknown): BuiltInBrowserWaitArgs["loadState"] | null {
  return value === "domcontentloaded" || value === "load" || value === "network-idle" ? value : null;
}

function normalizeClickCount(value: unknown): number {
  const raw = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : 1;
  return Math.max(1, Math.min(3, raw));
}

function normalizeMouseButton(value: unknown): CdpInputMouseButton {
  return value === "middle" || value === "right" ? value : "left";
}

function normalizeConsoleLevel(value: unknown): BuiltInBrowserDiagnostics["console"][number]["level"] {
  if (value === "error" || value === 3) return "error";
  if (value === "warning" || value === "warn" || value === 2) return "warning";
  if (value === "debug" || value === "verbose" || value === 0) return "debug";
  return "info";
}

function tabSnapshotForTrace(tab: BrowserTabState): { url: string | null; title: string | null } {
  const wc = tab.webContents;
  return {
    url: wc.isDestroyed() ? null : emptyToNull(wc.getURL()),
    title: wc.isDestroyed() ? null : emptyToNull(wc.getTitle()),
  };
}

/**
 * Bounded, redacted description of what a browser action targeted.
 *
 * The shared helper owns the locator keys and the typed-secret rule (`typeText`
 * text becomes a length); everything below is genuinely browser-only — drag
 * destinations, emulation presets, recording settings, upload path counts, and
 * the handoff bookends.
 */
function actionTargetForTrace(action: string, input: Record<string, unknown>): Record<string, unknown> | null {
  return agentActionTargetForTrace(action, input, {
    stringKeys: ["toSelector", "toTestId", "toHandle", "label", "preset", "mode"],
    numberKeys: ["toElementIndex", "toX", "toY", "steps", "index", "factor", "fps", "width", "height"],
    booleanKeys: ["open", "enabled", "mobile", "matchCase", "forward"],
    decorate: (target, { copyString, copyNumber }) => {
      if (action === "uploadFile" && Array.isArray(input.paths)) {
        // Never copy the paths themselves into a trace an agent can read back.
        target.pathCount = input.paths.length;
      }
      if (action === "selectOption" && typeof input.value === "string") {
        target.value = input.value.slice(0, 300);
      }
      // A login handoff is the one gap in a trace where the agent did nothing at
      // all, so the entries have to explain themselves: why the human was asked,
      // and how the tab came back.
      if (action === "handoff-start" || action === "handoff-end") {
        copyString("reason");
        copyString("endedBy");
        copyNumber("durationMs");
      }
      // A recording the agent did not stop is the other self-explaining entry:
      // without `endedBy` the trace shows a `stopRecording` the agent knows it
      // never called. `frameCount`/`durationMs` say how much it actually got.
      if (action === "stopRecording") {
        copyString("endedBy");
        copyNumber("durationMs");
        copyNumber("frameCount");
      }
    },
  });
}

function requestIdFromWebRequestDetails(details: Record<string, unknown>): string | null {
  const raw = stringOrNull(details.id) ?? stringOrNull(details.requestId);
  if (raw) return raw;
  for (const key of ["id", "requestId"]) {
    const value = details[key];
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return null;
}

function decodeDataUrl(dataUrl: string): { buffer: Buffer; mimeType: string } {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl);
  if (!match) throw new Error("Browser observation screenshot is not a base64 data URL.");
  return {
    mimeType: match[1] || "image/png",
    buffer: Buffer.from(match[2] ?? "", "base64"),
  };
}

function scaleFrame(frame: BuiltInBrowserFrame, scale: number): BuiltInBrowserFrame {
  const normalizedScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return {
    x: frame.x * normalizedScale,
    y: frame.y * normalizedScale,
    width: frame.width * normalizedScale,
    height: frame.height * normalizedScale,
  };
}

function clipFrameToViewport(
  frame: BuiltInBrowserFrame,
  viewport: BuiltInBrowserFrame,
): BuiltInBrowserFrame {
  const x = Math.max(0, frame.x);
  const y = Math.max(0, frame.y);
  const right = Math.min(viewport.width, frame.x + frame.width);
  const bottom = Math.min(viewport.height, frame.y + frame.height);
  return {
    x,
    y,
    width: Math.max(0, right - x),
    height: Math.max(0, bottom - y),
  };
}

function delay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function normalizeNodeMetadata(value: unknown): NodeMetadata {
  const record = isRecord(value) ? value : {};
  const frame = normalizeFrame(record.frame);
  const pixelRatio = finiteNumber(record.pixelRatio, 1);
  const metadata = isRecord(record.metadata) ? record.metadata : {};
  const viewportRecord = isRecord(metadata.viewport) ? metadata.viewport : null;
  const viewport = {
    x: 0,
    y: 0,
    width: Math.max(0, finiteNumber(viewportRecord?.width, frame.width)),
    height: Math.max(0, finiteNumber(viewportRecord?.height, frame.height)),
  };
  return {
    tagName: stringOrNull(record.tagName),
    role: stringOrNull(record.role),
    label: stringOrNull(record.label),
    value: stringOrNull(record.value),
    selector: stringOrNull(record.selector),
    testId: stringOrNull(record.testId),
    text: stringOrNull(record.text),
    frame,
    viewport,
    pixelRatio: pixelRatio > 0 ? pixelRatio : 1,
    url: stringOrNull(record.url),
    title: stringOrNull(record.title),
    metadata,
  };
}

function buildComponentId(metadata: NodeMetadata): string {
  if (metadata.testId) return `testid:${metadata.testId}`;
  if (metadata.selector) return metadata.selector;
  if (metadata.tagName) return metadata.tagName;
  return "browser-element";
}

function parseInspectBindingPoint(params: unknown): BrowserInspectBindingCall | null {
  if (!isRecord(params)) return null;
  const bindingParams = params as CdpRuntimeBindingCalledParams;
  const fromFrame = bindingParams.name === INSPECT_FRAME_BINDING_NAME;
  if ((!fromFrame && bindingParams.name !== INSPECT_BINDING_NAME) || typeof bindingParams.payload !== "string") return null;
  const executionContextId = fromFrame && typeof bindingParams.executionContextId === "number"
    ? bindingParams.executionContextId
    : null;
  if (fromFrame && executionContextId === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(bindingParams.payload);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.type !== "select") return null;
  const x = typeof parsed.x === "number" && Number.isFinite(parsed.x) ? Math.round(parsed.x) : null;
  const y = typeof parsed.y === "number" && Number.isFinite(parsed.y) ? Math.round(parsed.y) : null;
  if (x === null || y === null) return null;
  return { x, y, executionContextId };
}

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timeout: NodeJS.Timeout | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
    timeout.unref?.();
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timeout) clearTimeout(timeout);
  });
}

/**
 * Page-side helpers shared by the inspect overlay and the node metadata probe.
 * The preview sets a CSS zoom on <body>. Under that zoom, elementFromPoint can
 * answer in layout pixels while the pointer is in viewport pixels. So each hit
 * test also probes the point divided and multiplied by the zoom.
 */
const ZOOM_HIT_PROBES_SNIPPET = String.raw`
  const bodyZoom = () => {
    const raw = document.body ? window.getComputedStyle(document.body).zoom : "1";
    const parsed = parseFloat(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
  };
  const zoomHitProbes = (point) => {
    const zoom = bodyZoom();
    const probes = [{ x: point.x, y: point.y }];
    if (zoom !== 1) {
      probes.push({ x: point.x / zoom, y: point.y / zoom });
      probes.push({ x: point.x * zoom, y: point.y * zoom });
    }
    return probes;
  };
`;

function inspectOverlayCleanupScript(): string {
  return `
(() => {
  const current = window.__adeBuiltInBrowserInspector;
  if (current && typeof current.dispose === "function") {
    current.dispose();
  }
})();
`;
}

function inspectOverlayInstallScript(bindingName: string): string {
  const bindingLiteral = JSON.stringify(bindingName);
  return `
(() => {
  const bindingName = ${bindingLiteral};
  const existing = window.__adeBuiltInBrowserInspector;
  if (existing && typeof existing.dispose === "function") {
    existing.dispose();
  }

  // Body carries the preview's CSS zoom. A fixed box appended there is
  // painted in pre-zoom pixels, so a viewport rect lands left of the element
  // whenever zoom is below 1 (and right of it when zoom is above 1). Host the
  // outline on the document element, outside that zoom.
  const host = document.documentElement || document.body;
  if (!host) return;

  const overlay = document.createElement("div");
  overlay.setAttribute("data-ade-browser-inspector", "true");
  Object.assign(overlay.style, {
    position: "fixed",
    left: "0px",
    top: "0px",
    width: "0px",
    height: "0px",
    opacity: "0",
    pointerEvents: "none",
    border: "2px solid rgba(168, 85, 247, 0.98)",
    boxSizing: "border-box",
    borderRadius: "3px",
    background: "rgba(168, 85, 247, 0.08)",
    boxShadow: "0 0 0 1px rgba(168, 85, 247, 0.35), 0 10px 28px rgba(88, 28, 135, 0.22)",
    transform: "none",
    zoom: "1",
    transition: "left 90ms cubic-bezier(0.2, 0.8, 0.2, 1), top 90ms cubic-bezier(0.2, 0.8, 0.2, 1), width 90ms cubic-bezier(0.2, 0.8, 0.2, 1), height 90ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 70ms ease",
    zIndex: "2147483647"
  });
  host.appendChild(overlay);

  const root = document.documentElement;
  const previousCursor = root ? root.style.cursor : "";
  if (root) root.style.cursor = "crosshair";

  let disposed = false;
  let selected = false;
  const interactiveSelector = "button,a,input,select,textarea,summary,[role='button'],[role='link'],[role='menuitem'],[role='tab'],[role='checkbox'],[role='radio'],[role='switch']";
  const inlineOrDecorativeTags = new Set(["span", "strong", "em", "small", "b", "i", "svg", "path", "g", "use", "rect", "circle", "line", "polyline", "polygon"]);
  const svgChildTags = new Set(["path", "g", "use", "rect", "circle", "line", "polyline", "polygon"]);

  const rectContainsPoint = (rect, point) => (
    rect
    && rect.width > 0
    && rect.height > 0
    && point.x >= rect.left
    && point.x <= rect.right
    && point.y >= rect.top
    && point.y <= rect.bottom
  );

  const containsPoint = (node, point) => {
    if (!node || typeof node.getClientRects !== "function") return false;
    for (const rect of Array.from(node.getClientRects())) {
      if (rectContainsPoint(rect, point)) return true;
    }
    const rect = typeof node.getBoundingClientRect === "function" ? node.getBoundingClientRect() : null;
    return rectContainsPoint(rect, point);
  };

  const visibleAtPoint = (node, point) => {
    if (!node || node === overlay || !containsPoint(node, point)) return false;
    const style = window.getComputedStyle(node);
    return style.display !== "none"
      && style.visibility !== "hidden"
      && style.pointerEvents !== "none"
      && Number(style.opacity || "1") > 0.01;
  };

  const areaFor = (node) => {
    const rect = node.getBoundingClientRect();
    return Math.max(1, rect.width * rect.height);
  };

  const depthFor = (node) => {
    let depth = 0;
    let current = node;
    while (current && current.nodeType === Node.ELEMENT_NODE) {
      depth += 1;
      current = current.parentElement;
    }
    return depth;
  };

  const normalizeCandidate = (node, point) => {
    const tagName = (node.localName || node.tagName || "").toLowerCase();
    if (inlineOrDecorativeTags.has(tagName)) {
      const control = node.closest(interactiveSelector);
      if (control && visibleAtPoint(control, point)) return control;
      if (svgChildTags.has(tagName)) {
        const svg = node.closest("svg");
        if (svg && visibleAtPoint(svg, point)) return svg;
      }
    }
    return node;
  };

  const qualityFor = (node) => {
    if (node.matches(interactiveSelector)) return 0;
    if (node.matches("[data-testid],[data-test-id],[data-cy],[aria-label],[aria-labelledby],[role]")) return 1;
    const tagName = (node.localName || node.tagName || "").toLowerCase();
    if (["img", "svg", "canvas", "video", "iframe"].includes(tagName)) return 2;
    if ((node.innerText || node.textContent || "").replace(/\\s+/g, " ").trim()) return 3;
    return 4;
  };

  const smallestElementAtPoint = (fallback, point) => {
    if (!fallback || !point) return fallback;
    const candidates = [];
    const seen = new Set();
    const addCandidate = (node) => {
      if (!node || node.nodeType !== Node.ELEMENT_NODE) return;
      const normalized = normalizeCandidate(node, point);
      if (!normalized || seen.has(normalized) || !visibleAtPoint(normalized, point)) return;
      seen.add(normalized);
      candidates.push({
        node: normalized,
        area: areaFor(normalized),
        depth: depthFor(normalized),
        quality: qualityFor(normalized)
      });
    };
    const visitRoot = (rootNode) => {
      const stack = [rootNode];
      let visited = 0;
      while (stack.length && visited < 1200) {
        const node = stack.pop();
        visited += 1;
        if (!node || node.nodeType !== Node.ELEMENT_NODE) continue;
        if (!visibleAtPoint(node, point)) continue;
        addCandidate(node);
        const children = Array.from(node.children || []);
        for (let index = children.length - 1; index >= 0; index -= 1) {
          stack.push(children[index]);
        }
      }
    };
    visitRoot(fallback);
    const hits = typeof document.elementsFromPoint === "function"
      ? document.elementsFromPoint(point.x, point.y)
      : [];
    for (const hit of hits) {
      if (hit === overlay) continue;
      addCandidate(hit);
      visitRoot(hit);
      let current = hit.parentElement;
      while (current && current !== document.documentElement) {
        addCandidate(current);
        current = current.parentElement;
      }
    }
    if (!candidates.length) return fallback;
    candidates.sort((a, b) => (
      a.area - b.area
      || a.quality - b.quality
      || b.depth - a.depth
    ));
    return candidates[0].node || fallback;
  };

  const pointFromEvent = (event) => ({
    x: Math.round(event.clientX),
    y: Math.round(event.clientY)
  });

${ZOOM_HIT_PROBES_SNIPPET}
  // elementFromPoint under CSS zoom can answer in layout pixels while the
  // pointer and getBoundingClientRect are viewport pixels. Keep the candidate
  // whose box actually contains the pointer.
  const elementAtViewportPoint = (point) => {
    let fallback = null;
    for (const probe of zoomHitProbes(point)) {
      const hit = document.elementFromPoint(probe.x, probe.y);
      if (!hit || hit === overlay) continue;
      if (!fallback) fallback = hit;
      if (containsPoint(hit, point)) return hit;
    }
    return fallback;
  };

  const moveOutline = (point) => {
    if (disposed || selected) return;
    const fallback = elementAtViewportPoint(point);
    const element = smallestElementAtPoint(fallback, point);
    if (!element || element === overlay || !containsPoint(element, point)) {
      overlay.style.opacity = "0";
      return;
    }
    const rect = element.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      overlay.style.opacity = "0";
      return;
    }
    overlay.style.opacity = "1";
    overlay.style.transform = "none";
    overlay.style.left = Math.round(rect.left) + "px";
    overlay.style.top = Math.round(rect.top) + "px";
    overlay.style.width = Math.max(1, Math.round(rect.width)) + "px";
    overlay.style.height = Math.max(1, Math.round(rect.height)) + "px";
  };

  let moveRaf = null;
  let pendingMovePoint = null;
  const onMove = (event) => {
    pendingMovePoint = pointFromEvent(event);
    if (moveRaf !== null) return;
    moveRaf = window.requestAnimationFrame(() => {
      moveRaf = null;
      const point = pendingMovePoint;
      pendingMovePoint = null;
      if (!disposed && point) moveOutline(point);
    });
  };

  const sendSelection = (point) => {
    const binding = window[bindingName];
    if (typeof binding !== "function") return;
    binding(JSON.stringify({ type: "select", x: point.x, y: point.y }));
  };

  const onSelect = (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (selected) return;
    const point = pointFromEvent(event);
    moveOutline(point);
    selected = true;
    sendSelection(point);
  };

  const swallowAfterSelect = (event) => {
    if (!selected) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  document.addEventListener("pointermove", onMove, true);
  document.addEventListener("pointerdown", onSelect, true);
  document.addEventListener("mousedown", onSelect, true);
  document.addEventListener("click", swallowAfterSelect, true);

  window.__adeBuiltInBrowserInspector = {
    dispose() {
      if (disposed) return;
      disposed = true;
      if (moveRaf !== null) {
        window.cancelAnimationFrame(moveRaf);
        moveRaf = null;
      }
      document.removeEventListener("pointermove", onMove, true);
      document.removeEventListener("pointerdown", onSelect, true);
      document.removeEventListener("mousedown", onSelect, true);
      document.removeEventListener("click", swallowAfterSelect, true);
      if (root) root.style.cursor = previousCursor;
      overlay.remove();
      if (window.__adeBuiltInBrowserInspector === this) {
        delete window.__adeBuiltInBrowserInspector;
      }
    }
  };
})();
`;
}

/** In-page collectors for the HTML, computed CSS and source location of an inspected element. */
const ELEMENT_CONTEXT_SNIPPET = String.raw`
  // Attribute names that tend to carry credentials; their values never reach the agent.
  const sensitiveAttributePattern = /token|secret|passw|auth|csrf|xsrf|session|api[-_]?key|nonce|signature|credential/i;
  const isSensitiveAttributeName = (name) => sensitiveAttributePattern.test(name);
  // Markup the agent can match against source. Field values, script bodies and
  // secret-looking attributes are dropped; a large subtree keeps only its open tag.
  const HTML_SUBTREE_LIMIT = 300;
  const inputTypesWithLabelValues = new Set(["button", "submit", "reset", "checkbox", "radio", "image", "color", "range"]);
  // A field's value is what the user typed or the server prefilled; only
  // label-like inputs (buttons, checkboxes) carry a value worth showing.
  const hidesValue = (node) => node.localName === "input"
    && !inputTypesWithLabelValues.has(String(node.getAttribute("type") || "text").toLowerCase());
  const scrubForPrompt = (node) => {
    for (const attr of Array.from(node.attributes || [])) {
      if (isSensitiveAttributeName(attr.name)) node.setAttribute(attr.name, "[redacted]");
    }
    if (hidesValue(node)) node.removeAttribute("value");
    if (node.localName === "textarea" || node.localName === "script") node.textContent = "";
  };
  const hasMoreDescendantsThan = (root, limit) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let count = 0;
    while (walker.nextNode()) {
      count += 1;
      if (count > limit) return true;
    }
    return false;
  };
  // A scrubbed copy of the element; past the subtree limit it has no children.
  const scrubbedCloneFor = (element) => {
    try {
      const deep = !hasMoreDescendantsThan(element, HTML_SUBTREE_LIMIT);
      const clone = element.cloneNode(deep);
      scrubForPrompt(clone);
      if (deep) {
        for (const node of Array.from(clone.querySelectorAll ? clone.querySelectorAll("*") : [])) scrubForPrompt(node);
      }
      return { clone, deep };
    } catch {
      return null;
    }
  };
  const elementHtmlFor = (scrubbed) => {
    if (!scrubbed) return null;
    const markup = scrubbed.deep
      ? scrubbed.clone.outerHTML
      : scrubbed.clone.outerHTML.replace(/<\/[^>]+>$/, "") + "<!-- children omitted -->";
    return markup.length > 2000 ? markup.slice(0, 2000) + "<!-- truncated -->" : markup;
  };
  // innerText skips script and field contents only for a rendered element; for
  // an unrendered one (hidden, a script) it is raw textContent, so use the
  // scrubbed copy's text there instead.
  const elementTextFor = (element, scrubbed) => {
    const isRendered = typeof element.getClientRects === "function" && element.getClientRects().length > 0;
    const rendered = isRendered && typeof element.innerText === "string" ? element.innerText.trim() : "";
    const raw = rendered || (scrubbed && scrubbed.deep ? scrubbed.clone.textContent || "" : "");
    return raw.replace(/\s+/g, " ").trim().slice(0, 500);
  };
  // The computed values that decide how the element looks, minus defaults.
  const computedStyleFor = (element) => {
    try {
      const style = window.getComputedStyle(element);
      const out = {};
      const props = [
        "display", "position", "box-sizing", "width", "height", "margin", "padding", "gap",
        "flex-direction", "justify-content", "align-items", "grid-template-columns",
        "color", "background-color", "background-image", "border", "border-radius", "box-shadow",
        "font-family", "font-size", "font-weight", "line-height", "letter-spacing", "text-align",
        "opacity", "z-index", "overflow", "cursor", "transform"
      ];
      const defaults = new Set(["", "none", "normal", "auto", "0px", "static", "visible", "rgba(0, 0, 0, 0)", "start", "content-box"]);
      for (const prop of props) {
        const propValue = style.getPropertyValue(prop).trim();
        if (defaults.has(propValue) || propValue.startsWith("0px none")) continue;
        if (prop === "opacity" && propValue === "1") continue;
        if (prop === "flex-direction" && !/flex/.test(style.display)) continue;
        if (prop === "font-weight" && propValue === "400") continue;
        if (prop === "cursor" && propValue === "default") continue;
        out[prop] = propValue;
      }
      return out;
    } catch {
      return null;
    }
  };
  // Where the element was written, as the page's own dev build reports it.
  // Production builds carry none of this, so null is the common case there.
  const frameworkSourceFor = (element) => {
    try {
      let host = element;
      for (let hops = 0; host && hops < 10; hops += 1) {
        const fiberKey = Object.keys(host).find((key) => key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$"));
        if (fiberKey) {
          const components = [];
          let source = null;
          let fiber = host[fiberKey];
          for (let depth = 0; fiber && depth < 60; depth += 1) {
            if (!source && fiber._debugSource && fiber._debugSource.fileName) {
              // Only the element's own fiber says where it was written; an
              // ancestor's source is the enclosing JSX, so it is a lead, not exact.
              const onSelf = hops === 0 && depth === 0;
              source = {
                file: fiber._debugSource.fileName,
                line: fiber._debugSource.lineNumber ?? null,
                column: fiber._debugSource.columnNumber ?? null,
                confidence: onSelf ? "exact" : "approximate",
                via: onSelf ? "react _debugSource" : "react _debugSource (enclosing element)"
              };
            }
            // React 19 dropped _debugSource; the JSX call site lives in _debugStack.
            if (!source && fiber._debugStack && typeof fiber._debugStack.stack === "string") {
              for (const frame of fiber._debugStack.stack.split("\n").slice(1)) {
                const match = frame.match(/\(?((?:https?|file|webpack[^:]*):\/\/[^\s)]+?):(\d+):(\d+)\)?\s*$/);
                if (!match || /node_modules|react-dom|react_jsx|jsx-dev-runtime/.test(match[1])) continue;
                let file = match[1].replace(/[?#].*$/, "");
                try {
                  if (/^https?:/.test(file)) file = new URL(file).pathname;
                } catch {}
                source = { file, line: Number(match[2]), column: Number(match[3]), confidence: "approximate", via: "react _debugStack (dev-server path, bundled line)" };
                break;
              }
            }
            const type = fiber.type;
            if (type && typeof type !== "string" && components.length < 8) {
              const name = type.displayName || type.name || (type.render && (type.render.displayName || type.render.name));
              if (name && components[components.length - 1] !== name) components.push(name);
            }
            fiber = fiber.return;
          }
          return { framework: "react", componentStack: components, ...(source || {}) };
        }
        const vue = host.__vueParentComponent || (host.__vue__ && { type: host.__vue__.$options });
        if (vue && vue.type && vue.type.__file) {
          return { framework: "vue", file: vue.type.__file, line: null, confidence: "component-file", via: "vue __file", componentStack: [vue.type.name || vue.type.__name].filter(Boolean) };
        }
        const svelteLoc = host.__svelte_meta && host.__svelte_meta.loc;
        if (svelteLoc && svelteLoc.file) {
          return { framework: "svelte", file: svelteLoc.file, line: svelteLoc.line ?? null, column: svelteLoc.column ?? null, confidence: "approximate", via: "svelte __svelte_meta" };
        }
        host = host.parentElement;
      }
      return null;
    } catch {
      return null;
    }
  };
`;

const NODE_METADATA_FUNCTION = String.raw`
function(pointArg) {
  const original = this;
  const originalElement = original && original.nodeType === Node.ELEMENT_NODE
    ? original
    : original && original.parentElement
      ? original.parentElement
      : null;
  const finiteNumber = (value) => typeof value === "number" && Number.isFinite(value) ? value : null;
  const inspectPoint = pointArg && typeof pointArg === "object"
    ? { x: finiteNumber(pointArg.x), y: finiteNumber(pointArg.y) }
    : null;
  const hasInspectPoint = inspectPoint && inspectPoint.x !== null && inspectPoint.y !== null;
${ZOOM_HIT_PROBES_SNIPPET}${ELEMENT_CONTEXT_SNIPPET}  const rectContainsPoint = (rect, point) => (
    rect
    && rect.width > 0
    && rect.height > 0
    && point.x >= rect.left
    && point.x <= rect.right
    && point.y >= rect.top
    && point.y <= rect.bottom
  );
  const containsPoint = (node, point) => {
    if (!node || typeof node.getClientRects !== "function") return false;
    for (const rect of Array.from(node.getClientRects())) {
      if (rectContainsPoint(rect, point)) return true;
    }
    const rect = typeof node.getBoundingClientRect === "function" ? node.getBoundingClientRect() : null;
    return rectContainsPoint(rect, point);
  };
  const visibleAtPoint = (node, point) => {
    if (!containsPoint(node, point)) return false;
    const style = window.getComputedStyle(node);
    return style.display !== "none" && style.visibility !== "hidden" && style.pointerEvents !== "none" && Number(style.opacity || "1") > 0.01;
  };
  const areaFor = (node) => {
    const rect = node.getBoundingClientRect();
    return Math.max(1, rect.width * rect.height);
  };
  const depthFor = (node) => {
    let depth = 0;
    let current = node;
    while (current && current.nodeType === Node.ELEMENT_NODE) {
      depth += 1;
      current = current.parentElement;
    }
    return depth;
  };
  const interactiveSelector = "button,a,input,select,textarea,summary,[role='button'],[role='link'],[role='menuitem'],[role='tab'],[role='checkbox'],[role='radio'],[role='switch']";
  const inlineOrDecorativeTags = new Set(["span", "strong", "em", "small", "b", "i", "svg", "path", "g", "use", "rect", "circle", "line", "polyline", "polygon"]);
  const normalizeCandidate = (node, point) => {
    const tagName = (node.localName || node.tagName || "").toLowerCase();
    if (inlineOrDecorativeTags.has(tagName)) {
      const control = node.closest(interactiveSelector);
      if (control && visibleAtPoint(control, point)) return control;
      if (["path", "g", "use", "rect", "circle", "line", "polyline", "polygon"].includes(tagName)) {
        const svg = node.closest("svg");
        if (svg && visibleAtPoint(svg, point)) return svg;
      }
    }
    return node;
  };
  const qualityFor = (node) => {
    if (node.matches(interactiveSelector)) return 0;
    if (node.matches("[data-testid],[data-test-id],[data-cy],[aria-label],[aria-labelledby],[role]")) return 1;
    const tagName = (node.localName || node.tagName || "").toLowerCase();
    if (["img", "svg", "canvas", "video", "iframe"].includes(tagName)) return 2;
    if ((node.innerText || node.textContent || "").replace(/\s+/g, " ").trim()) return 3;
    return 4;
  };
  const smallestElementAtPoint = (fallback, point) => {
    if (!fallback || !point) return fallback;
    const candidates = [];
    const seen = new Set();
    const addCandidate = (node) => {
      if (!node || node.nodeType !== Node.ELEMENT_NODE) return;
      const normalized = normalizeCandidate(node, point);
      if (!normalized || seen.has(normalized) || !visibleAtPoint(normalized, point)) return;
      seen.add(normalized);
      candidates.push({
        node: normalized,
        area: areaFor(normalized),
        depth: depthFor(normalized),
        quality: qualityFor(normalized)
      });
    };
    const visitRoot = (root) => {
      const stack = [root];
      let visited = 0;
      while (stack.length && visited < 1200) {
        const node = stack.pop();
        visited += 1;
        if (!node || node.nodeType !== Node.ELEMENT_NODE) continue;
        if (!visibleAtPoint(node, point)) continue;
        addCandidate(node);
        const children = Array.from(node.children || []);
        for (let index = children.length - 1; index >= 0; index -= 1) {
          stack.push(children[index]);
        }
      }
    };
    visitRoot(fallback);
    const hits = [];
    const seenHits = new Set();
    for (const probe of zoomHitProbes(point)) {
      const probeHits = typeof document.elementsFromPoint === "function"
        ? document.elementsFromPoint(probe.x, probe.y)
        : [];
      for (const hit of probeHits) {
        if (!hit || seenHits.has(hit)) continue;
        seenHits.add(hit);
        hits.push(hit);
      }
    }
    for (const hit of hits) {
      addCandidate(hit);
      visitRoot(hit);
      let current = hit.parentElement;
      while (current && current !== document.documentElement) {
        addCandidate(current);
        current = current.parentElement;
      }
    }
    if (!candidates.length) return fallback;
    candidates.sort((a, b) => (
      a.area - b.area
      || a.quality - b.quality
      || b.depth - a.depth
    ));
    return candidates[0].node || fallback;
  };
  const element = hasInspectPoint
    ? smallestElementAtPoint(originalElement, inspectPoint)
    : originalElement;
  if (!element) {
    return {
      tagName: null,
      role: null,
      label: null,
      value: null,
      selector: null,
      testId: null,
      text: null,
      frame: { x: 0, y: 0, width: 0, height: 0 },
      pixelRatio: window.devicePixelRatio || 1,
      url: location.href,
      title: document.title,
      metadata: { nodeType: original ? original.nodeType : null, hitTest: hasInspectPoint ? { x: inspectPoint.x, y: inspectPoint.y, strategy: "none" } : null }
    };
  }

  const escapeIdent = (value) => {
    if (window.CSS && typeof window.CSS.escape === "function") return window.CSS.escape(value);
    return String(value).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
  };
  const quoteAttr = (value) => String(value).replace(/\\/g, "\\\\").replace(/"/g, "\\\"");
  const selectorFor = (node) => {
    const parts = [];
    let current = node;
    while (current && current.nodeType === Node.ELEMENT_NODE && parts.length < 6) {
      let part = current.localName || current.tagName.toLowerCase();
      const testId = current.getAttribute("data-testid")
        || current.getAttribute("data-test-id")
        || current.getAttribute("data-cy");
      if (current.id) {
        part += "#" + escapeIdent(current.id);
        parts.unshift(part);
        break;
      }
      if (testId) {
        part += "[data-testid=\"" + quoteAttr(testId) + "\"]";
        parts.unshift(part);
        break;
      }
      const parent = current.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter((candidate) => candidate.localName === current.localName);
        if (siblings.length > 1) {
          part += ":nth-of-type(" + (siblings.indexOf(current) + 1) + ")";
        }
      }
      parts.unshift(part);
      current = parent;
    }
    return parts.join(" > ");
  };
  const attributes = {};
  for (const attr of Array.from(element.attributes || [])) {
    if (Object.keys(attributes).length >= 80) break;
    if (attr.name === "value" && hidesValue(element)) continue;
    attributes[attr.name] = isSensitiveAttributeName(attr.name) ? "[redacted]" : attr.value;
  }
  const labelledBy = element.getAttribute("aria-labelledby");
  const labelledByText = labelledBy
    ? labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent || "")
        .join(" ")
        .replace(/\s+/g, " ")
        .trim()
    : "";
  const scrubbed = scrubbedCloneFor(element);
  const text = elementTextFor(element, scrubbed);
  const ariaLabel = element.getAttribute("aria-label") || labelledByText || "";
  const title = element.getAttribute("title") || "";
  const label = (ariaLabel || title || text || element.getAttribute("alt") || element.getAttribute("name") || "").slice(0, 300) || null;
  const rect = element.getBoundingClientRect();
  const testId = element.getAttribute("data-testid")
    || element.getAttribute("data-test-id")
    || element.getAttribute("data-cy")
    || null;
  const isSecretInput = element.tagName === "INPUT"
    && typeof element.type === "string"
    && (element.type.toLowerCase() === "password" || element.type.toLowerCase() === "hidden");
  const value = isSecretInput
    ? null
    : "value" in element ? String(element.value).slice(0, 300) : null;
  const html = elementHtmlFor(scrubbed);
  const computedStyle = computedStyleFor(element);
  const frameworkSource = frameworkSourceFor(element);
  return {
    tagName: element.tagName ? element.tagName.toLowerCase() : null,
    role: element.getAttribute("role"),
    label,
    value,
    selector: selectorFor(element),
    testId,
    text,
    frame: {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height
    },
    pixelRatio: window.devicePixelRatio || 1,
    url: location.href,
    title: document.title,
    metadata: {
      tagName: element.tagName ? element.tagName.toLowerCase() : null,
      role: element.getAttribute("role"),
      label,
      value,
      selector: selectorFor(element),
      testId,
      text,
      attributes,
      href: element instanceof HTMLAnchorElement ? element.href : null,
      inputType: element instanceof HTMLInputElement ? element.type : null,
      disabled: "disabled" in element ? Boolean(element.disabled) : null,
      checked: "checked" in element ? Boolean(element.checked) : null,
      html,
      computedStyle,
      frameworkSource,
      hitTest: hasInspectPoint ? {
        x: inspectPoint.x,
        y: inspectPoint.y,
        strategy: "smallest-visible-descendant",
        originalTagName: originalElement && originalElement.tagName ? originalElement.tagName.toLowerCase() : null,
        selectedTagName: element.tagName ? element.tagName.toLowerCase() : null
      } : null,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      scroll: { x: window.scrollX, y: window.scrollY }
    }
  };
}
`;
