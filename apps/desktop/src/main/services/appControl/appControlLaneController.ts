import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { AdeExpectedError, carryExpected } from "../../../shared/expectedError";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { isPathInside } from "../shared/pathCompare";
import { CdpClient } from "../shared/cdpClient";
import type {
  AppControlClaimArgs,
  AppControlClickArgs,
  AppControlConnectArgs,
  AppControlConsoleDiagnostic,
  AppControlContextItem,
  AppControlCoordinateSpace,
  AppControlDriver,
  AppControlDriverCapability,
  AppControlDriversResult,
  AppControlElement,
  AppControlEventPayload,
  AppControlFrame,
  AppControlInspectPointArgs,
  AppControlInspectResult,
  AppControlLaunchArgs,
  AppControlNetworkDiagnostic,
  AppControlScreencastFrame,
  AppControlScreenshot,
  AppControlSelectResult,
  AppControlSession,
  AppControlSessionTargetArgs,
  AppControlSnapshot,
  AppControlSnapshotArgs,
  AppControlSourceMatch,
  AppControlStatus,
  AppControlStopArgs,
  AppControlSwitchWindowArgs,
  AppControlTarget,
  AppControlTypeTextArgs,
  AppControlWindowsResult,
  WindowsShellKind,
} from "../../../shared/types";
import {
  MAX_APP_CONTROL_CONSOLE_DIAGNOSTICS,
  MAX_APP_CONTROL_NETWORK_DIAGNOSTICS,
  isRecord,
  stringOrNull,
} from "./appControlObservations";
import { createAppControlAgentActions } from "./appControlAgentActions";
import type {
  createAppControlRecording} from "./appControlRecording";
import {
  appControlRecordingKey,
  type AppControlScreencastRecorderBackend,
  type AppControlWindowRecorder,
} from "./appControlRecording";
import { demoTrackRegistry } from "../demoVideo/demoTrackRegistry";
import type { DemoEngine } from "../../../shared/demoVideo/demoContract";
import type { ComputerUseArtifactIngestionRequest, ComputerUseArtifactIngestionResult } from "../../../shared/types/computerUseArtifacts";
import { killWindowsProcessTreeAsync } from "../shared/processExecution";
import { subscribeCdpPageDiagnostics, type CdpPendingRequest } from "../shared/cdpPageDiagnostics";
import type { Logger } from "../logging/logger";
import type { LinuxLaneLaunchEnv } from "../linuxDesktop/linuxDesktopSeatProvider";
import type { createPtyService } from "../pty/ptyService";
import { base64ImageDimensions, imageDimensions } from "../shared/imageDimensions";
import { frameToParentRect, frameTransformFromBox, type CdpBoxModelResponse } from "../shared/cdpFrameTransform";
import {
  commandForwardsAppControlDebug,
  commandLooksLikeDirectElectronLaunch,
  commandLooksLikePackageScriptLaunch,
  insertDebugFlagsIntoDirectElectronCommand,
  resolveDirectElectronLaunch,
  resolvePackageScriptElectronLaunch,
  rewritePackageScriptElectronLaunch,
  shellQuote,
  unquoteShellValue,
} from "./appControlLaunchCommand";
import { BRAND } from "../../../shared/brand";
import { ADE_DIR_NAMES } from "../../../shared/adeDirNames";
import { ENV_NAME_PREFIX_SOURCE } from "../../../shared/envAliases";

const CDP_POLL_MS = 500;
const CDP_HEALTH_POLL_MS = 2_000;
const MAX_DOM_ELEMENTS = 450;
const SOURCE_FILE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".html", ".css"]);
/** The `{DAEX_APP_CONTROL_DEBUG_FLAGS}` placeholder (either variable name). */
const DEBUG_FLAGS_PLACEHOLDER = new RegExp(String.raw`\{${ENV_NAME_PREFIX_SOURCE}_APP_CONTROL_DEBUG_FLAGS\}`);
/** The debug-flags variable named anywhere in a command (either variable name). */
const DEBUG_FLAGS_NAME = new RegExp(String.raw`\b${ENV_NAME_PREFIX_SOURCE}_APP_CONTROL_DEBUG_FLAGS\b`);
const SOURCE_SKIP_DIRS = new Set([".git", ...ADE_DIR_NAMES, "node_modules", "dist", "build", "out", "coverage", ".next", ".vite"]);
const SOURCE_FILE_CACHE_MAX = 200;
const MAX_PENDING_NETWORK_REQUESTS = 500;
/**
 * Chromium flags every App Control launch gets beside the debug port. A window
 * that another window covers is "occluded": Chromium stops painting it and
 * throttles its timers, so a screenshot shows the last frame painted and the
 * DOM moves on without it. An agent then reads a transcript that the page no
 * longer shows. These keep an occluded or background window rendering.
 */
const APP_CONTROL_RENDER_FLAGS = [
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
] as const;

/** The flags a launch passes (or exports as `ADE_APP_CONTROL_DEBUG_FLAGS`) for one CDP port. */
function appControlDebugFlags(debugPort: number): string[] {
  return [
    `--remote-debugging-port=${debugPort}`,
    "--remote-debugging-address=127.0.0.1",
    ...APP_CONTROL_RENDER_FLAGS,
  ];
}

/** How long a relaunch waits for the old app's shell to exit before using a new shell. */
const RELAUNCH_SHELL_EXIT_WAIT_MS = 5_000;

export function cleanClaimId(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

type AppControlPtyService = ReturnType<typeof createPtyService>;

export type CreateAppControlServiceArgs = {
  projectRoot: string;
  logger: Logger;
  ptyService?: ReturnType<typeof createPtyService> | null;
  resolveLaneId?: (args: {
    projectRoot: string;
    cwd: string;
    laneId?: string | null;
    chatSessionId?: string | null;
  }) => Promise<string | null> | string | null;
  /**
   * The lane a chat belongs to, or null. Used for calls that name a chat and
   * no lane. When absent, `resolveLaneId` is asked with the chat id instead.
   */
  resolveChatLaneId?: ((chatSessionId: string) => Promise<string | null> | string | null) | null;
  /**
   * The worktree of a lane, or null. A launch with no `cwd` runs there, not in
   * the project root: the project root is the primary checkout, so a lane's
   * agent used to start the primary checkout's app instead of its own.
   */
  resolveLaneWorktreePath?: ((laneId: string) => Promise<string | null> | string | null) | null;
  /**
   * The project's primary lane. A chat on another machine (`remote-work-…`)
   * runs its app in a terminal of this lane, in its work copy, as
   * `ade shell start --machine` does; without it such a launch is refused.
   */
  resolvePrimaryLaneId?: (() => string | null) | null;
  /** Archives a terminal: the one a chat on another machine runs its app in is archived from the start. */
  archiveTerminal?: ((sessionId: string) => void) | null;
  onEvent?: ((payload: AppControlEventPayload) => void) | null;
  /**
   * macOS recording engine. Defaults to a private `ade-desktop-driver` that is
   * spawned on the first recording. Pass null to turn window recording off.
   */
  windowRecorder?: AppControlWindowRecorder | null;
  /**
   * Windows/Linux recording engine: the MediaRecorder host in the ADE desktop
   * app on this machine. Read at each start; null means no desktop app here,
   * and a start is refused with "needs the ADE desktop app".
   */
  getScreencastRecorder?: (() => AppControlScreencastRecorderBackend | null) | null;
  /**
   * The ADE desktop app's Chromium demo engine, which renders the screencast's
   * `.aderaw` capture into the demo. Read at each stop; null without a desktop
   * app on this machine.
   */
  getChromiumDemoEngine?: (() => DemoEngine | null) | null;
  /** Files a captioned recording as proof (the artifact broker's `ingest`). */
  ingestArtifacts?: ((request: ComputerUseArtifactIngestionRequest) =>
    Promise<ComputerUseArtifactIngestionResult> | ComputerUseArtifactIngestionResult) | null;
  /** The lane's primary pull request URL; it becomes a `github_pr` proof owner. */
  resolvePrimaryPrUrl?: ((laneId: string) => Promise<string | null> | string | null) | null;
  /** The lane's name, for the caption of a recording that filed itself. */
  resolveLaneName?: ((laneId: string) => Promise<string | null> | string | null) | null;
  /**
   * The lane whose Mac Desktop display holds this process's windows, or null.
   * Connecting to such an app from any other lane is refused: it sits on that
   * lane's screen. The mirror of Mac Desktop's `appControlLaneForProcess`.
   */
  macDesktopLaneForProcess?: ((pid: number) => Promise<string | null> | string | null) | null;
  /**
   * Linux: the environment that puts a process's windows on the lane's own
   * screen (Linux Desktop), starting that screen when `start` is set. Null off
   * Linux or with no lane screen service in this process. Mac Desktop's
   * `laneScreenLaunchEnv`.
   */
  laneScreenLaunchEnv?: ((args: { laneId: string; start: boolean }) => Promise<LinuxLaneLaunchEnv | null>) | null;
  /**
   * An app on that screen was driven (a click, typing, a screenshot): the
   * screen counts it as use, so its idle sweep does not take the app away.
   */
  noteLaneScreenUse?: ((laneId: string) => void) | null;
};

/** How a call names its lane: directly, by the session it holds, or by its chat. */
export type AppControlLaneRef = {
  laneId?: string | null;
  chatSessionId?: string | null;
  sessionId?: string | null;
  /**
   * Set by the RPC server for agent callers, never taken from them. An agent's
   * status lists only its own lane's session, never every lane's.
   */
  agentCaller?: boolean | null;
};

/** An event as a lane controller emits it; the controller adds its `laneId`. */
type LaneEventPayload = AppControlEventPayload extends infer P
  ? P extends { laneId: unknown } ? Omit<P, "laneId"> : never
  : never;

type CdpTarget = {
  id: string;
  type: string;
  title?: string;
  url?: string;
  webSocketDebuggerUrl?: string;
};

type CdpScreenshotResponse = {
  data: string;
};

type CdpRuntimeEvaluateResponse<T> = {
  result?: {
    type?: string;
    value?: T;
    description?: string;
  };
  exceptionDetails?: unknown;
};

type CdpDomGetNodeForLocationResponse = {
  backendNodeId?: number;
  frameId?: string;
  nodeId?: number;
};

type CdpDomResolveNodeResponse = {
  object?: {
    objectId?: string;
  };
};

type CdpRuntimeCallFunctionOnResponse<T> = {
  result?: {
    type?: string;
    value?: T;
    description?: string;
  };
  exceptionDetails?: unknown;
};

type CdpInputPageState = {
  hasFocus: boolean;
  visibilityState: string;
};

type CdpDomClickResult = {
  ok: boolean;
  target: string | null;
  label: string | null;
};

type DomSnapshotPayload = {
  url: string | null;
  title: string | null;
  viewport: { width: number; height: number; devicePixelRatio: number };
  elements: Array<{
    tagName: string | null;
    role: string | null;
    label: string | null;
    value: string | null;
    selector: string | null;
    testId: string | null;
    rect: AppControlFrame;
    metadata: Record<string, unknown>;
  }>;
};

type PointViewport = {
  x: number;
  y: number;
};

type ResolvedLaunch = {
  label: string;
  cwd: string;
  commandForDisplay: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  windowsStartupCommands?: Partial<Record<WindowsShellKind, string>>;
};

function nowIso(): string {
  return new Date().toISOString();
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function roundFrame(frame: AppControlFrame): AppControlFrame {
  return {
    x: round(frame.x),
    y: round(frame.y),
    width: round(frame.width),
    height: round(frame.height),
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function asPositiveInt(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535 ? parsed : null;
}

export function normalizeProjectRoot(projectRoot: string | null | undefined, fallback: string): string {
  const raw = projectRoot?.trim();
  return path.resolve(raw?.length ? raw : fallback);
}

export function normalizeCwd(cwd: string | null | undefined, projectRoot: string): string {
  const raw = cwd?.trim();
  if (!raw?.length) return path.resolve(projectRoot);
  return path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(projectRoot, raw);
}

function ensureCwdInsideRoot(cwd: string, projectRoot: string): void {
  const root = path.resolve(projectRoot);
  // The same check `resolveLaneLaunchCwd` uses, so a lane cwd it accepts is
  // never refused here over drive-letter or folded case.
  if (isPathInside(cwd, root)) return;
  throw new Error(
    `App Control launch must run inside the current lane. cwd ${cwd} is outside ${root}.`,
  );
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : null;
      server.close((error) => {
        if (error) reject(error);
        else if (port) resolve(port);
        else reject(new Error("Could not allocate an App Control debug port."));
      });
    });
  });
}

function httpGetJson<T>(url: string, timeoutMs = 2_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer | string) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      res.on("end", () => {
        if (res.statusCode && res.statusCode >= 400) {
          reject(new Error(`HTTP ${res.statusCode} from ${url}`));
          return;
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")) as T);
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on("timeout", () => {
      req.destroy(new Error(`Timed out reading ${url}`));
    });
    req.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "ECONNREFUSED") {
        reject(error);
        return;
      }
      // An agent pointing App Control at a port nothing listens on: say so,
      // instead of a bare socket error.
      reject(Object.assign(
        new Error(`APP_CONTROL_DEBUG_PORT_CLOSED: Nothing is listening at ${url}. Launch the app with a debug port, or connect to the port it uses.`, { cause: error }),
        { code: error.code },
      ));
    });
  });
}

async function listCdpTargets(port: number): Promise<CdpTarget[]> {
  const targets = await httpGetJson<CdpTarget[]>(`http://127.0.0.1:${port}/json/list`);
  return Array.isArray(targets) ? targets : [];
}

function pickCdpTarget(targets: CdpTarget[]): CdpTarget | null {
  const pageTargets = targets.filter((target) => target.type === "page" && target.webSocketDebuggerUrl);
  return (
    pageTargets.find((target) => {
      const title = `${target.title ?? ""} ${target.url ?? ""}`.toLowerCase();
      return !title.includes("devtools") && !title.includes("developer tools");
    })
    ?? pageTargets[0]
    ?? targets.find((target) => Boolean(target.webSocketDebuggerUrl))
    ?? null
  );
}

function cdpDomSnapshotScript(maxElements: number): string {
  return `(() => {
    const roleFor = (el) => {
      const explicit = el.getAttribute("role");
      if (explicit) return explicit;
      const tag = el.tagName.toLowerCase();
      if (tag === "button") return "button";
      if (tag === "a") return "link";
      if (tag === "input") return el.type === "checkbox" ? "checkbox" : "textbox";
      if (tag === "textarea") return "textbox";
      if (tag === "select") return "combobox";
      if (/^h[1-6]$/.test(tag)) return "heading";
      return null;
    };
    const textFor = (el) => {
      const aria = el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("title") || "";
      const text = (aria || el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim();
      return text.slice(0, 180) || null;
    };
    const selectorFor = (el) => {
      if (el.id) return "#" + CSS.escape(el.id);
      const testId = el.getAttribute("data-testid") || el.getAttribute("data-test") || el.getAttribute("data-qa");
      if (testId) return "[data-testid='" + String(testId).replace(/'/g, "\\\\'") + "']";
      const parts = [];
      let current = el;
      while (current && current.nodeType === Node.ELEMENT_NODE && current !== document.body && parts.length < 5) {
        let part = current.tagName.toLowerCase();
        const classes = Array.from(current.classList || []).filter((value) => !/[:\\[\\]\\/]/.test(value)).slice(0, 2);
        if (classes.length) part += "." + classes.map((value) => CSS.escape(value)).join(".");
        const parent = current.parentElement;
        if (parent) {
          const siblings = Array.from(parent.children).filter((child) => child.tagName === current.tagName);
          if (siblings.length > 1) part += ":nth-of-type(" + (siblings.indexOf(current) + 1) + ")";
        }
        parts.unshift(part);
        current = parent;
      }
      return parts.length ? parts.join(" > ") : null;
    };
    const viewport = { width: window.innerWidth, height: window.innerHeight, devicePixelRatio: window.devicePixelRatio || 1 };
    const all = Array.from(document.querySelectorAll("body *"));
    const scored = [];
    for (const el of all) {
      const rect = el.getBoundingClientRect();
      if (!rect || rect.width < 2 || rect.height < 2) continue;
      if (rect.bottom < 0 || rect.right < 0 || rect.left > viewport.width || rect.top > viewport.height) continue;
      const style = window.getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity || "1") < 0.05) continue;
      const label = textFor(el);
      const role = roleFor(el);
      const testId = el.getAttribute("data-testid") || el.getAttribute("data-test") || el.getAttribute("data-qa") || null;
      const interactive = Boolean(role || testId || el.matches("button,a,input,textarea,select,[tabindex],[contenteditable='true'],[onclick]"));
      const score = (interactive ? 10000 : 0) + (label ? 1000 : 0) - Math.min(rect.width * rect.height, 500000) / 1000;
      scored.push({ el, rect, label, role, testId, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return {
      url: location.href || null,
      title: document.title || null,
      viewport,
      elements: scored.slice(0, ${maxElements}).map(({ el, rect, label, role, testId }) => ({
        tagName: el.tagName.toLowerCase(),
        role,
        label,
        value: "value" in el && typeof el.value === "string" ? el.value.slice(0, 180) : null,
        selector: selectorFor(el),
        testId,
        rect: {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height
        },
        metadata: {
          id: el.id || null,
          className: typeof el.className === "string" ? el.className.slice(0, 240) : null,
          ariaLabel: el.getAttribute("aria-label"),
          name: el.getAttribute("name"),
          href: el.getAttribute("href"),
          type: el.getAttribute("type")
        }
      }))
    };
  })()`;
}

function cdpPointSnapshotScript(point: PointViewport): string {
  const pointJson = JSON.stringify({
    x: point.x,
    y: point.y,
  });
  return `(() => {
    const point = ${pointJson};
    const roleFor = (el) => {
      const explicit = el.getAttribute("role");
      if (explicit) return explicit;
      const tag = el.tagName.toLowerCase();
      if (tag === "button") return "button";
      if (tag === "a") return "link";
      if (tag === "input") return el.type === "checkbox" ? "checkbox" : "textbox";
      if (tag === "textarea") return "textbox";
      if (tag === "select") return "combobox";
      if (/^h[1-6]$/.test(tag)) return "heading";
      return null;
    };
    const textFor = (el) => {
      const aria = el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("title") || "";
      const text = (aria || el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim();
      return text.slice(0, 180) || null;
    };
    const selectorFor = (el) => {
      if (el.id) return "#" + CSS.escape(el.id);
      const testId = el.getAttribute("data-testid") || el.getAttribute("data-test") || el.getAttribute("data-qa");
      if (testId) return "[data-testid='" + String(testId).replace(/'/g, "\\\\'") + "']";
      const parts = [];
      let current = el;
      while (current && current.nodeType === Node.ELEMENT_NODE && current !== document.body && parts.length < 5) {
        let part = current.tagName.toLowerCase();
        const classes = Array.from(current.classList || []).filter((value) => !/[:\\[\\]\\/]/.test(value)).slice(0, 2);
        if (classes.length) part += "." + classes.map((value) => CSS.escape(value)).join(".");
        const parent = current.parentElement;
        if (parent) {
          const siblings = Array.from(parent.children).filter((child) => child.tagName === current.tagName);
          if (siblings.length > 1) part += ":nth-of-type(" + (siblings.indexOf(current) + 1) + ")";
        }
        parts.unshift(part);
        current = parent;
      }
      return parts.length ? parts.join(" > ") : null;
    };
    const viewport = { width: window.innerWidth, height: window.innerHeight, devicePixelRatio: window.devicePixelRatio || 1 };
    const cssX = point.x;
    const cssY = point.y;
    const seen = new Set();
    const candidates = [];
    const isElement = (value) => value && value.nodeType === Node.ELEMENT_NODE;
    const isInteractive = (el) => Boolean(roleFor(el) || el.getAttribute("data-testid") || el.getAttribute("data-test") || el.getAttribute("data-qa") || el.matches("button,a,input,textarea,select,[tabindex],[contenteditable='true'],[onclick]"));
    const add = (el) => {
      if (!isElement(el) || seen.has(el)) return;
      seen.add(el);
      if (el === document.body || el === document.documentElement) return;
      const rect = el.getBoundingClientRect();
      if (!rect || rect.width < 1 || rect.height < 1) return;
      if (rect.bottom < 0 || rect.right < 0 || rect.left > viewport.width || rect.top > viewport.height) return;
      const style = window.getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity || "1") < 0.05) return;
      const role = roleFor(el);
      const testId = el.getAttribute("data-testid") || el.getAttribute("data-test") || el.getAttribute("data-qa") || null;
      const interactive = isInteractive(el);
      const area = rect.width * rect.height;
      const label = interactive || area < 50000 ? textFor(el) : null;
      const score = (interactive ? 10000 : 0) + (testId ? 4000 : 0) + (role ? 2000 : 0) + (label ? 500 : 0) - Math.min(area, 500000) / 1000;
      candidates.push({ el, rect, label, role, testId, score });
    };
    const stack = typeof document.elementsFromPoint === "function"
      ? document.elementsFromPoint(cssX, cssY)
      : [document.elementFromPoint(cssX, cssY)].filter(Boolean);
    for (const raw of stack) {
      add(raw);
      let current = raw?.parentElement ?? null;
      while (current && current !== document.body) {
        if (isInteractive(current)) {
          add(current);
          break;
        }
        current = current.parentElement;
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    return {
      url: location.href || null,
      title: document.title || null,
      viewport,
      elements: candidates.slice(0, 20).map(({ el, rect, label, role, testId }) => ({
        tagName: el.tagName.toLowerCase(),
        role,
        label,
        value: "value" in el && typeof el.value === "string" ? el.value.slice(0, 180) : null,
        selector: selectorFor(el),
        testId,
        rect: {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height
        },
        metadata: {
          id: el.id || null,
          className: typeof el.className === "string" ? el.className.slice(0, 240) : null,
          ariaLabel: el.getAttribute("aria-label"),
          name: el.getAttribute("name"),
          href: el.getAttribute("href"),
          type: el.getAttribute("type")
        }
      }))
    };
  })()`;
}

const CDP_NODE_METADATA_FUNCTION = String.raw`
function() {
  const roleFor = (el) => {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === "button") return "button";
    if (tag === "a") return "link";
    if (tag === "input") return el.type === "checkbox" ? "checkbox" : "textbox";
    if (tag === "textarea") return "textbox";
    if (tag === "select") return "combobox";
    if (/^h[1-6]$/.test(tag)) return "heading";
    return null;
  };
  const escapeIdent = (value) => {
    if (window.CSS && typeof window.CSS.escape === "function") return window.CSS.escape(value);
    return String(value).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
  };
  const quoteAttr = (value) => String(value).replace(/\\/g, "\\\\").replace(/"/g, "\\\"");
  const selectorFor = (node) => {
    if (!node) return null;
    const testId = node.getAttribute("data-testid")
      || node.getAttribute("data-test")
      || node.getAttribute("data-test-id")
      || node.getAttribute("data-qa")
      || node.getAttribute("data-cy");
    if (node.id) return "#" + escapeIdent(node.id);
    if (testId) return node.tagName.toLowerCase() + "[data-testid=\"" + quoteAttr(testId) + "\"]";
    const parts = [];
    let current = node;
    while (current && current.nodeType === Node.ELEMENT_NODE && current !== document.body && parts.length < 6) {
      let part = current.tagName.toLowerCase();
      const classes = Array.from(current.classList || []).filter((value) => !/[:\[\]\/]/.test(value)).slice(0, 2);
      if (classes.length) part += "." + classes.map((value) => escapeIdent(value)).join(".");
      const parent = current.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter((child) => child.tagName === current.tagName);
        if (siblings.length > 1) part += ":nth-of-type(" + (siblings.indexOf(current) + 1) + ")";
      }
      parts.unshift(part);
      current = parent;
    }
    return parts.length ? parts.join(" > ") : null;
  };
  const textFor = (el) => {
    const labelledBy = el.getAttribute("aria-labelledby");
    const labelledByText = labelledBy
      ? labelledBy
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent || "")
          .join(" ")
          .replace(/\s+/g, " ")
          .trim()
      : "";
    const aria = el.getAttribute("aria-label") || labelledByText || el.getAttribute("alt") || el.getAttribute("title") || "";
    const text = (aria || el.innerText || el.textContent || el.getAttribute("name") || "").replace(/\s+/g, " ").trim();
    return text.slice(0, 180) || null;
  };
  const isInteractive = (el) => Boolean(
    roleFor(el)
    || el.getAttribute("data-testid")
    || el.getAttribute("data-test")
    || el.getAttribute("data-test-id")
    || el.getAttribute("data-qa")
    || el.getAttribute("data-cy")
    || el.matches("button,a,input,textarea,select,summary,[tabindex],[contenteditable='true'],[onclick]")
  );
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    if (!rect || rect.width < 1 || rect.height < 1) return false;
    const style = window.getComputedStyle(el);
    return style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity || "1") >= 0.05;
  };
  const pickElement = (raw) => {
    let element = raw && raw.nodeType === Node.ELEMENT_NODE
      ? raw
      : raw && raw.parentElement
        ? raw.parentElement
        : null;
    if (!element) return null;
    const stack = [];
    let current = element;
    while (current && current !== document.body && current !== document.documentElement) {
      stack.push(current);
      current = current.parentElement;
    }
    const interactive = stack.find((candidate) => isInteractive(candidate) && visible(candidate));
    if (interactive) return interactive;
    const labelled = stack.find((candidate) => textFor(candidate) && visible(candidate));
    return labelled || (visible(element) ? element : null);
  };
  const element = pickElement(this);
  const viewport = { width: window.innerWidth, height: window.innerHeight, devicePixelRatio: window.devicePixelRatio || 1 };
  if (!element) {
    return {
      url: location.href || null,
      title: document.title || null,
      viewport,
      elements: []
    };
  }
  const rect = element.getBoundingClientRect();
  const tagName = element.tagName ? element.tagName.toLowerCase() : null;
  const role = roleFor(element);
  const testId = element.getAttribute("data-testid")
    || element.getAttribute("data-test")
    || element.getAttribute("data-test-id")
    || element.getAttribute("data-qa")
    || element.getAttribute("data-cy")
    || null;
  const isPasswordInput = element.tagName === "INPUT"
    && typeof element.type === "string"
    && element.type.toLowerCase() === "password";
  return {
    url: location.href || null,
    title: document.title || null,
    viewport,
    elements: [{
      tagName,
      role,
      label: textFor(element),
      value: isPasswordInput ? null : ("value" in element && typeof element.value === "string" ? element.value.slice(0, 180) : null),
      selector: selectorFor(element),
      testId,
      rect: {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height
      },
      metadata: {
        id: element.id || null,
        className: typeof element.className === "string" ? element.className.slice(0, 240) : null,
        ariaLabel: element.getAttribute("aria-label"),
        name: element.getAttribute("name"),
        href: element instanceof HTMLAnchorElement ? element.href : element.getAttribute("href"),
        type: element.getAttribute("type"),
        disabled: "disabled" in element ? Boolean(element.disabled) : null,
        checked: "checked" in element ? Boolean(element.checked) : null
      }
    }]
  };
}
`;

function cdpDomClickScript(point: { x: number; y: number }): string {
  const pointJson = JSON.stringify({
    x: point.x,
    y: point.y,
  });
  return `(() => {
    const point = ${pointJson};
    const x = Number(point.x);
    const y = Number(point.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, target: null, label: null };
    const originalTarget = document.elementFromPoint(x, y);
    if (!originalTarget) return { ok: false, target: null, label: null };
    const target = originalTarget instanceof Element ? originalTarget : originalTarget.parentElement;
    if (!target) return { ok: false, target: null, label: null };
    const eventTarget = target.closest("button,a,input,textarea,select,[role='button'],[role='menuitem'],[tabindex],[contenteditable='true']") || target;
    const base = {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: x,
      clientY: y,
      screenX: x,
      screenY: y,
      button: 0,
      view: window
    };
    const dispatchMouse = (type, buttons, detail = 0) => {
      eventTarget.dispatchEvent(new MouseEvent(type, { ...base, buttons, detail }));
    };
    const dispatchPointer = (type, buttons) => {
      if (typeof PointerEvent !== "function") return;
      eventTarget.dispatchEvent(new PointerEvent(type, {
        ...base,
        buttons,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true
      }));
    };
    if (typeof eventTarget.focus === "function") {
      try { eventTarget.focus({ preventScroll: true }); } catch { try { eventTarget.focus(); } catch {} }
    }
    dispatchPointer("pointerover", 0);
    dispatchMouse("mouseover", 0);
    dispatchPointer("pointermove", 0);
    dispatchMouse("mousemove", 0);
    dispatchPointer("pointerdown", 1);
    dispatchMouse("mousedown", 1);
    dispatchPointer("pointerup", 0);
    dispatchMouse("mouseup", 0);
    dispatchMouse("click", 0, 1);
    const label = (
      eventTarget.getAttribute?.("aria-label")
      || eventTarget.getAttribute?.("title")
      || eventTarget.textContent
      || ""
    ).replace(/\\s+/g, " ").trim().slice(0, 120) || null;
    return {
      ok: true,
      target: eventTarget.tagName ? eventTarget.tagName.toLowerCase() : null,
      label
    };
  })()`;
}

function collectSourceFiles(root: string, cache: Map<string, string[]>): string[] {
  const cached = cache.get(root);
  if (cached) {
    // LRU touch: re-insert to mark as most recently used.
    cache.delete(root);
    cache.set(root, cached);
    return cached;
  }
  const out: string[] = [];
  const visit = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SOURCE_SKIP_DIRS.has(entry.name)) visit(fullPath);
        continue;
      }
      if (!entry.isFile() || !SOURCE_FILE_EXTENSIONS.has(path.extname(entry.name))) continue;
      out.push(fullPath);
      if (out.length >= 5_000) return;
    }
  };
  visit(root);
  cache.set(root, out);
  // Bounded LRU eviction: drop oldest entries when over capacity.
  while (cache.size > SOURCE_FILE_CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return out;
}

function readSourceSnippet(projectRoot: string, sourceFile: string | null, sourceLine: number | null): string | null {
  if (!sourceFile || !sourceLine) return null;
  const fullPath = path.resolve(projectRoot, sourceFile);
  if (!fullPath.startsWith(path.resolve(projectRoot) + path.sep) && fullPath !== path.resolve(projectRoot)) return null;
  let text: string;
  try {
    text = fs.readFileSync(fullPath, "utf8");
  } catch {
    return null;
  }
  const lines = text.split(/\r?\n/);
  const start = Math.max(0, sourceLine - 4);
  const end = Math.min(lines.length, sourceLine + 3);
  return lines.slice(start, end).map((line, index) => `${start + index + 1}: ${line}`).join("\n");
}

function sourceTermsForElement(element: AppControlElement): Array<{ term: string; reason: string; confidence: AppControlSourceMatch["confidence"] }> {
  const raw: Array<{ value: string | null | undefined; reason: string; confidence: AppControlSourceMatch["confidence"] }> = [
    { value: element.testId, reason: "data-testid", confidence: "exact" },
    { value: element.label, reason: "visible text", confidence: "candidate" },
    { value: element.value, reason: "input value", confidence: "candidate" },
    { value: element.role, reason: "ARIA role", confidence: "candidate" },
  ];
  const seen = new Set<string>();
  const out: Array<{ term: string; reason: string; confidence: AppControlSourceMatch["confidence"] }> = [];
  for (const item of raw) {
    const normalized = item.value?.trim();
    if (!normalized || normalized.length < 2) continue;
    const candidates = [
      normalized,
      ...normalized.split(/\s+[·•|]\s+|[,;:]/).map((part) => part.trim()).filter((part) => part.length >= 3),
    ];
    for (const candidate of candidates) {
      const key = candidate.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ term: candidate, reason: item.reason, confidence: item.confidence });
    }
  }
  const selector = element.selector ?? "";
  const classCandidates = selector.match(/\.[A-Za-z0-9_-]{3,}/g)?.map((value) => value.slice(1)) ?? [];
  for (const className of classCandidates.slice(0, 3)) {
    const key = className.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ term: className, reason: "CSS class", confidence: "candidate" });
  }
  return out;
}

function findSourceMatches(
  projectRoot: string | null | undefined,
  element: AppControlElement,
  cache: Map<string, string[]>,
  options: { maxMs?: number; includeCandidates?: boolean } = {},
): AppControlSourceMatch[] {
  if (!projectRoot) return [];
  const root = path.resolve(projectRoot);
  if (!fs.existsSync(root)) return [];
  const startedAt = Date.now();
  const maxMs = options.maxMs ?? 350;
  const terms = sourceTermsForElement(element)
    .filter((term) => options.includeCandidates !== false || term.confidence === "exact");
  if (!terms.length) return [];
  const matches: AppControlSourceMatch[] = [];
  for (const filePath of collectSourceFiles(root, cache)) {
    if (Date.now() - startedAt > maxMs) break;
    let text: string;
    try {
      text = fs.readFileSync(filePath, "utf8");
    } catch {
      continue;
    }
    const lower = text.toLowerCase();
    for (const term of terms) {
      const index = lower.indexOf(term.term.toLowerCase());
      if (index < 0) continue;
      const sourceLine = text.slice(0, index).split(/\r?\n/).length;
      const sourceFile = path.relative(root, filePath);
      matches.push({
        sourceFile,
        sourceLine,
        confidence: term.confidence,
        reason: `${term.reason} matched ${JSON.stringify(term.term)}`,
        snippet: readSourceSnippet(root, sourceFile, sourceLine),
      });
    }
  }
  const score = (match: AppControlSourceMatch): number => {
    let value = match.confidence === "exact" ? 100 : 40;
    if (/data-testid/.test(match.reason)) value += 50;
    if (/\.(tsx|jsx)$/.test(match.sourceFile)) value += 20;
    if (/src|app|components|renderer/.test(match.sourceFile)) value += 10;
    return value;
  };
  const deduped = new Map<string, AppControlSourceMatch>();
  for (const match of matches) {
    const key = `${match.sourceFile}:${match.sourceLine}:${match.reason}`;
    if (!deduped.has(key)) deduped.set(key, match);
  }
  return Array.from(deduped.values())
    .sort((a, b) => score(b) - score(a) || a.sourceFile.localeCompare(b.sourceFile) || a.sourceLine - b.sourceLine)
    .slice(0, 5);
}

function compactElement(element: AppControlElement | null): Record<string, unknown> | null {
  if (!element) return null;
  return {
    ref: element.ref,
    provider: element.provider,
    tagName: element.tagName,
    role: element.role,
    label: element.label,
    value: element.value,
    selector: element.selector,
    testId: element.testId,
    screenshotFrame: element.pixelFrame,
  };
}

function nearbyElements(snapshot: AppControlSnapshot, selected: AppControlElement): Array<Record<string, unknown>> {
  const centerX = selected.pixelFrame.x + selected.pixelFrame.width / 2;
  const centerY = selected.pixelFrame.y + selected.pixelFrame.height / 2;
  return snapshot.elements
    .filter((element) => element.id !== selected.id)
    .map((element) => {
      const otherX = element.pixelFrame.x + element.pixelFrame.width / 2;
      const otherY = element.pixelFrame.y + element.pixelFrame.height / 2;
      return {
        distance: Math.hypot(otherX - centerX, otherY - centerY),
        element,
      };
    })
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 8)
    .map(({ element }) => compactElement(element) ?? {});
}

function findSmallestElementAt(elements: AppControlElement[], x: number, y: number): AppControlElement | null {
  return elements
    .filter((element) => {
      const frame = element.pixelFrame;
      return x >= frame.x && y >= frame.y && x <= frame.x + frame.width && y <= frame.y + frame.height;
    })
    .sort((a, b) => {
      const score = (element: AppControlElement): number => {
        const tag = element.tagName ?? "";
        return (
          (element.testId ? 4000 : 0)
          + (element.role ? 2000 : 0)
          + (/^(button|a|input|textarea|select)$/.test(tag) ? 1000 : 0)
          + (element.label ? 100 : 0)
          - Math.min(element.pixelFrame.width * element.pixelFrame.height, 500000) / 1000
        );
      };
      return score(b) - score(a) || (a.pixelFrame.width * a.pixelFrame.height) - (b.pixelFrame.width * b.pixelFrame.height);
    })[0] ?? null;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms.`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * The pid of the app's Electron main process: the one that owns its windows.
 *
 * The launch terminal's pid is the shell (or npm), never Electron. CDP's
 * browser target reports the browser process directly; the process listening
 * on the debug port is the same process, and is the fallback when a target
 * refuses `SystemInfo`.
 */
export async function readAppProcessId(port: number): Promise<number | null> {
  try {
    const version = await httpGetJson<{ webSocketDebuggerUrl?: string }>(`http://127.0.0.1:${port}/json/version`);
    if (version?.webSocketDebuggerUrl) {
      const client = await withTimeout(CdpClient.connect(version.webSocketDebuggerUrl), 2_000, "CDP browser connect");
      try {
        const info = await withTimeout(
          client.send<{ processInfo?: Array<{ type?: string; id?: number }> }>("SystemInfo.getProcessInfo"),
          3_000,
          "SystemInfo.getProcessInfo",
        );
        const browser = info.processInfo?.find((entry) =>
          entry.type === "browser" && typeof entry.id === "number" && Number.isInteger(entry.id) && entry.id > 0);
        if (browser?.id && browser.id !== process.pid) return browser.id;
      } finally {
        void client.close();
      }
    }
  } catch {
    // Fall through to the port owner.
  }
  return await readListeningProcessId(port);
}

function readListeningProcessId(port: number): Promise<number | null> {
  // Only the macOS window recording needs the pid, and the stop fallback is a
  // best effort; Windows has no `lsof`.
  if (process.platform === "win32") return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile(
      "lsof",
      ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
      { encoding: "utf8", timeout: 3_000, windowsHide: true },
      (error, stdout) => {
        if (error && !stdout) {
          resolve(null);
          return;
        }
        const pid = String(stdout ?? "")
          .split(/\s+/)
          .map((value) => Number(value))
          .find((value) => Number.isInteger(value) && value > 1 && value !== process.pid);
        resolve(pid ?? null);
      },
    );
  });
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // ESRCH: gone. EPERM: it exists but belongs to another user, so it is not
    // the app ADE launched. Either way there is nothing for ADE to kill.
    return false;
  }
}

function readPsField(pid: number, field: "ppid" | "pgid"): Promise<number | null> {
  return new Promise((resolve) => {
    execFile(
      "ps",
      ["-o", `${field}=`, "-p", String(pid)],
      { encoding: "utf8", timeout: 3_000, windowsHide: true },
      (error, stdout) => {
        const value = Number(String(stdout ?? "").trim());
        resolve(!error && Number.isInteger(value) && value >= 0 ? value : null);
      },
    );
  });
}

/**
 * POSIX: true when `pid` descends from `ancestorPid`, walking `ps -o ppid=`.
 * The fallback kill target comes from CDP or from whoever listens on the debug
 * port, so on a port collision it can be an unrelated app; only a process in
 * the launch terminal's tree is ADE's to kill.
 */
async function isPosixDescendantOf(pid: number, ancestorPid: number): Promise<boolean> {
  let current = pid;
  for (let depth = 0; depth < 64; depth += 1) {
    if (current === ancestorPid) return true;
    if (current <= 1) return false;
    const parent = await readPsField(current, "ppid");
    if (parent == null || parent === current) return false;
    current = parent;
  }
  return false;
}

/**
 * Kills an app ADE launched, with its children, when its launcher's tree kill
 * missed it (a launcher that detached it, or one that exited first). The
 * caller has already checked the pid belongs to the launch terminal's tree.
 * Windows goes through the canonical `taskkill /T /F`. POSIX signals the
 * app's process group when the app leads its own group (so its helpers go
 * with it), else the pid alone — never a group it merely belongs to, which
 * would be the launcher's — SIGTERM and then SIGKILL after the grace.
 */
async function killProcessTreeIfAlive(
  pid: number,
  options: { force: boolean; graceMs: number; logger: Logger },
): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return;
  await delay(options.graceMs);
  if (!processIsAlive(pid)) return;
  options.logger.info("app_control.stop_kill_app_process", { pid, force: options.force });
  if (process.platform === "win32") {
    await killWindowsProcessTreeAsync(pid, (detail) => {
      options.logger.debug("app_control.stop_taskkill_failed", { pid, status: detail.status });
    });
    return;
  }
  const target = (await readPsField(pid, "pgid")) === pid ? -pid : pid;
  try {
    process.kill(target, options.force ? "SIGKILL" : "SIGTERM");
  } catch {
    return;
  }
  if (options.force) return;
  await delay(1_500);
  if (!processIsAlive(pid)) return;
  try {
    process.kill(target, "SIGKILL");
  } catch {
    // Gone between the check and the kill.
  }
}

// ---------------------------------------------------------------------
// Driver capability gate
//
// `cdp` is the only implemented driver. `computer_use` is typed and listed
// so callers can discover it, but selecting it fails with a typed error
// instead of silently falling back to CDP.
// ---------------------------------------------------------------------
// Both facts, in one sentence: the driver does not exist in this build on any
// platform, and even when it does it will be macOS-only. Saying only the
// second told a Windows user the feature works if they switch to a Mac — it
// does not; on macOS the same driver reports "not implemented".
const COMPUTER_USE_PLATFORM_REASON =
  "The computer-use App Control driver is not implemented in this build; native app control would be macOS only.";
// Windows has a route for native app control today, so its reason names it.
const COMPUTER_USE_WINDOWS_REASON =
  `${COMPUTER_USE_PLATFORM_REASON} On Windows, drive native apps through the lane's Windows screen instead (\`ade screen\`).`;
const COMPUTER_USE_UNIMPLEMENTED_REASON =
  "The computer-use App Control driver is not implemented in this build.";

const computerUseCapability = (): AppControlDriverCapability => (
  process.platform === "darwin"
    ? { driver: "computer_use", status: "unavailable", reason: COMPUTER_USE_UNIMPLEMENTED_REASON, implemented: false }
    : { driver: "computer_use", status: "unavailable", reason: process.platform === "win32" ? COMPUTER_USE_WINDOWS_REASON : COMPUTER_USE_PLATFORM_REASON, implemented: false }
);

export const listDriversFor = (activeSession: AppControlSession | null): AppControlDriversResult => ({
  platform: process.platform,
  activeDriver: activeSession?.driver ?? null,
  drivers: [
    {
      driver: "cdp",
      status: "available",
      reason: null,
      implemented: true,
    },
    computerUseCapability(),
  ],
});

const normalizeDriver = (value: AppControlDriver | null | undefined): AppControlDriver => {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw || raw === "cdp") return "cdp";
  if (raw === "computer_use" || raw === "computer-use") return "computer_use";
  throw new Error(`Unknown App Control driver '${raw}'. Supported drivers: cdp, computer_use.`);
};

export const requireSupportedDriver = (value: AppControlDriver | null | undefined): AppControlDriver => {
  const driver = normalizeDriver(value);
  if (driver === "cdp") return driver;
  const capability = computerUseCapability();
  throw new Error(`App Control driver 'computer_use' is unavailable: ${capability.reason}`);
};

export const providersFor = (activeSession: AppControlSession | null): AppControlStatus["providers"] => {
  const waitingForCdp = activeSession
    && (activeSession.status === "starting" || activeSession.status === "running")
    && activeSession.cdpPort
    && !activeSession.cdpEndpoint;
  const cdpDetail = activeSession?.cdpEndpoint
    ?? (waitingForCdp && activeSession?.cdpPort
      ? `Waiting for CDP on 127.0.0.1:${activeSession.cdpPort}. ${BRAND.NAME} forwards debug flags for common package-script and Electron launches; if this stays blank, quit old app instances or wire DAEX_APP_CONTROL_DEBUG_FLAGS into the launcher.`
      : "Launch Electron with --remote-debugging-port or connect to an existing CDP port.");
  return [
    {
      provider: "cdp",
      available: Boolean(activeSession?.cdpPort && activeSession.status === "connected"),
      detail: cdpDetail,
    },
    {
      provider: "computer-use",
      // Proof (screenshots and recordings) works on every platform; macOS adds
      // window capture and OS-level input.
      available: true,
      detail: process.platform === "darwin"
        ? "Proof: screenshots and window recordings. macOS OS-level input can complement CDP."
        : "Proof: screenshots and screencast recordings through CDP.",
    },
  ];
};

/** What a lane controller needs from its service. */
export type AppControlLaneControllerContext = {
  args: CreateAppControlServiceArgs;
  recording: ReturnType<typeof createAppControlRecording>;
  /** The service's bounded source-file cache, shared by every lane. */
  sourceFileCache: Map<string, string[]>;
  /**
   * Whether anything shows or records this lane's frames. Absent means always:
   * the screencast then streams whenever a session is attached.
   */
  isFrameDemanded?: () => boolean;
};

/**
 * How long a lane keeps streaming after its last viewer goes, so a pane that
 * remounts or a card that flips does not restart the screencast.
 */
const APP_CONTROL_FRAME_DEMAND_GRACE_MS = 5_000;

const APP_CONTROL_SCREENCAST_PARAMS = {
  format: "jpeg",
  // 78 is the empirical sweet spot for JPEG over CDP — visibly clean text
  // without ballooning per-frame payload (which would re-introduce lag
  // through the IPC + base64 hop).
  quality: 78,
  maxWidth: 1600,
  maxHeight: 1000,
  everyNthFrame: 1,
} as const;

/**
 * Resolves once the shell has no live process. False when it still has one
 * after `timeoutMs`: a stop that could not end the old app in time.
 */
export const waitForShellExit = async (
  ptyService: AppControlPtyService,
  terminalSessionId: string,
  timeoutMs: number,
): Promise<boolean> => {
  if (!ptyService.hasLivePty(terminalSessionId)) return true;
  return await new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve(!ptyService.hasLivePty(terminalSessionId));
    };
    const unsubscribe = ptyService.onExit((event) => {
      if (event.sessionId === terminalSessionId) finish();
    });
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
  });
};

/**
 * One lane's App Control session and everything that hangs off it: the CDP
 * pollers, the screencast socket, the diagnostics tallies and the agent
 * trace. The service keeps one of these per lane.
 */
export function createAppControlLaneController(context: AppControlLaneControllerContext, laneId: string) {
  const { args, recording, sourceFileCache } = context;
  const isFrameDemanded = context.isFrameDemanded ?? (() => true);
  let activeSession: AppControlSession | null = null;
  let lastSelectedItem: AppControlContextItem | null = null;
  let cdpPollTimer: NodeJS.Timeout | null = null;
  let cdpHealthTimer: NodeJS.Timeout | null = null;
  let cdpAttachmentEpoch = 0;
  let screencastClient: CdpClient | null = null;
  let screencastSessionId: string | null = null;
  let screencastTargetId: string | null = null;
  let screencastEndpoint: string | null = null;
  let screencastGeneration = 0;
  let lastScreencastFrame: AppControlScreencastFrame | null = null;
  // The CDP client stays attached for diagnostics; only the frame stream
  // follows demand. A paused stream costs the app no encoding and this
  // process no frames.
  let screencastStreaming = false;
  let frameDemandPauseTimer: NodeJS.Timeout | null = null;
  // Agent-observation state. Diagnostics ride along on the persistent
  // screencast client so `observe` can report console errors, failed requests,
  // and in-flight request count without opening another socket per call.
  let consoleDiagnostics: AppControlConsoleDiagnostic[] = [];
  let networkDiagnostics: AppControlNetworkDiagnostic[] = [];
  const pendingNetworkRequests = new Map<string, CdpPendingRequest>();
  let lastNetworkActivityAtMs = Date.now();
  // Trace before/after context. The controlled app has no tab bar to read, so
  // observations and waits keep the last known document identity here.

  /**
   * Error tallies since the app's last navigation or reattach — the number the
   * Work tools pane's red dot reports. Kept as counters rather than derived
   * from the diagnostic buffers, which are capped rolling windows: an app that
   * logs 200 errors would otherwise report only the last 50.
   */
  let consoleErrorCount = 0;
  let failedRequestCount = 0;

  const resetDiagnostics = (): void => {
    consoleDiagnostics = [];
    networkDiagnostics = [];
    pendingNetworkRequests.clear();
    lastNetworkActivityAtMs = Date.now();
    if (consoleErrorCount === 0 && failedRequestCount === 0) return;
    consoleErrorCount = 0;
    failedRequestCount = 0;
    // A reset is a state transition, not a storm: publish it now, and cancel
    // any coalesced emit so the old tally cannot land after the zero.
    forceEmitDiagnostics();
  };

  const emit = (payload: LaneEventPayload) => {
    const full = { ...payload, laneId } as AppControlEventPayload;
    if (full.type === "frame") recording.noteFrame(laneId, full.frame);
    args.onEvent?.(full);
  };

  /**
   * Publishes the session's error tally. Emitted on change only, and only from
   * the paths that can move it, so nothing has to poll `observe` to find out
   * whether the app under control is broken.
   *
   * Coalesced on a trailing edge because the target of App Control is by
   * construction an app under active debugging: a render loop calling
   * `console.error` produced one IPC event per error, fanned out to every
   * subscribed window and CLI listener, to move the same red dot. 250 ms
   * matches the debounce the Work-tools state service already uses for this
   * class of signal. `flushDiagnostics` exists for the paths that must publish
   * now (a reset, a teardown).
   */
  const DIAGNOSTICS_COALESCE_MS = 250;
  let diagnosticsTimer: ReturnType<typeof setTimeout> | null = null;

  const publishDiagnostics = (): void => {
    const sessionId = activeSession?.id;
    if (!sessionId) return;
    emit({
      type: "diagnostics",
      sessionId,
      consoleErrorCount,
      failedRequestCount,
      updatedAt: nowIso(),
    });
  };

  /** Publish immediately, cancelling any coalesced emit. */
  const forceEmitDiagnostics = (): void => {
    if (diagnosticsTimer) {
      clearTimeout(diagnosticsTimer);
      diagnosticsTimer = null;
    }
    publishDiagnostics();
  };

  /** Publish a coalesced emit that is still pending, if there is one. */
  const flushDiagnostics = (): void => {
    if (!diagnosticsTimer) return;
    forceEmitDiagnostics();
  };

  const emitDiagnostics = (): void => {
    if (diagnosticsTimer) return;
    diagnosticsTimer = setTimeout(() => {
      diagnosticsTimer = null;
      publishDiagnostics();
    }, DIAGNOSTICS_COALESCE_MS);
    diagnosticsTimer.unref?.();
  };

  const updateSession = (patch: Partial<AppControlSession>) => {
    if (!activeSession) return null;
    const previousStatus = activeSession.status;
    activeSession = { ...activeSession, ...patch };
    emit({ type: "session-updated", session: activeSession });
    // The app went away (quit, crash, lost target): a recording of it stops
    // and files what it has. An explicit stop handles its own recording.
    const nextStatus = activeSession.status;
    if (
      nextStatus !== previousStatus
      && (nextStatus === "exited" || nextStatus === "failed" || nextStatus === "stopped"
        || (previousStatus === "connected" && nextStatus === "running"))
    ) {
      void recording.stopForAppClosed(laneId);
    }
    return activeSession;
  };

  const stopCdpPoller = () => {
    if (cdpPollTimer) {
      clearTimeout(cdpPollTimer);
      cdpPollTimer = null;
    }
  };

  const stopCdpHealthCheck = () => {
    if (cdpHealthTimer) {
      clearTimeout(cdpHealthTimer);
      cdpHealthTimer = null;
    }
  };

  const closeScreencastClient = async (client: CdpClient | null): Promise<void> => {
    if (!client) return;
    await client.send("Page.stopScreencast").catch(() => {});
    await Promise.race([
      client.close(),
      delay(750),
    ]);
  };

  const clearFrameDemandPauseTimer = (): void => {
    if (!frameDemandPauseTimer) return;
    clearTimeout(frameDemandPauseTimer);
    frameDemandPauseTimer = null;
  };

  const stopScreencast = async () => {
    screencastGeneration += 1;
    screencastStreaming = false;
    clearFrameDemandPauseTimer();
    const client = screencastClient;
    screencastClient = null;
    screencastSessionId = null;
    screencastTargetId = null;
    screencastEndpoint = null;
    // Drop the cached frame so a subsequent getSnapshot doesn't return a stale
    // image from the previous target after the user switches windows or the
    // app exits.
    lastScreencastFrame = null;
    resetDiagnostics();
    await closeScreencastClient(client);
  };

  const pushConsoleDiagnostic = (entry: AppControlConsoleDiagnostic): void => {
    consoleDiagnostics = [...consoleDiagnostics, entry].slice(-MAX_APP_CONTROL_CONSOLE_DIAGNOSTICS);
    if (entry.level === "error") {
      consoleErrorCount += 1;
      emitDiagnostics();
    }
  };

  const pushNetworkDiagnostic = (entry: AppControlNetworkDiagnostic): void => {
    networkDiagnostics = [...networkDiagnostics, entry].slice(-MAX_APP_CONTROL_NETWORK_DIAGNOSTICS);
    // A transport failure and a 4xx/5xx both read as "this app is broken" to
    // the person glancing at the tools pane; a 200 does not.
    if (entry.error != null || (entry.statusCode != null && entry.statusCode >= 400)) {
      failedRequestCount += 1;
      emitDiagnostics();
    }
  };

  /**
   * Console + network capture for `observe`. Registered on the long-lived
   * screencast client so observations carry the same diagnostics the built-in
   * browser reports, and so a failed fetch is visible to the agent even when
   * the UI looks unchanged.
   */
  const subscribeDiagnostics = (client: CdpClient): void => {
    // Page loads of the main frame, for a running recording's demo track (a
    // no-op when the lane is not recording). A page target's main frame id is
    // its target id.
    const noteLoad = (phase: "start" | "end") => (params: unknown): void => {
      if (isRecord(params) && params.frameId === screencastTargetId) {
        demoTrackRegistry.noteLoad(appControlRecordingKey(laneId), phase);
      }
    };
    client.on("Page.frameStartedLoading", noteLoad("start"));
    client.on("Page.frameStoppedLoading", noteLoad("end"));
    subscribeCdpPageDiagnostics(client, {
      pushConsole: pushConsoleDiagnostic,
      pushNetwork: pushNetworkDiagnostic,
      pendingRequests: pendingNetworkRequests,
      noteNetworkActivity: () => { lastNetworkActivityAtMs = Date.now(); },
      onMainFrameNavigated: () => resetDiagnostics(),
    }, {
      consoleValues: "json",
      logEntries: true,
      exceptions: false,
      failedRequestFields: "event-first",
      httpErrorIsActivity: false,
      maxPendingRequests: MAX_PENDING_NETWORK_REQUESTS,
    });
  };

  /** Starts the frame stream on `client`. Streaming is marked first, so the first frame is kept. */
  const beginFrameStream = async (client: CdpClient, generation: number): Promise<boolean> => {
    screencastStreaming = true;
    try {
      await client.send("Page.startScreencast", APP_CONTROL_SCREENCAST_PARAMS);
      return true;
    } catch (error) {
      if (screencastGeneration === generation && screencastClient === client) screencastStreaming = false;
      args.logger.debug?.("app_control.screencast_start_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  };

  const startScreencast = async (sessionId: string, targetId: string | null, cdpEndpoint: string): Promise<void> => {
    if (
      screencastClient
      && screencastSessionId === sessionId
      && screencastTargetId === targetId
      && screencastEndpoint === cdpEndpoint
      && !screencastClient.isClosed()
    ) {
      return;
    }
    const generation = screencastGeneration + 1;
    screencastGeneration = generation;
    const previousClient = screencastClient;
    screencastClient = null;
    screencastSessionId = null;
    screencastTargetId = null;
    screencastEndpoint = null;
    lastScreencastFrame = null;
    screencastStreaming = false;
    clearFrameDemandPauseTimer();
    await closeScreencastClient(previousClient);
    let client: CdpClient;
    try {
      client = await CdpClient.connect(cdpEndpoint);
    } catch (error) {
      args.logger.debug?.("app_control.screencast_connect_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (
      screencastGeneration !== generation
      || !activeSession
      || activeSession.id !== sessionId
      || activeSession.cdpTargetId !== targetId
      || activeSession.cdpEndpoint !== cdpEndpoint
    ) {
      await client.close();
      return;
    }
    screencastClient = client;
    screencastSessionId = sessionId;
    screencastTargetId = targetId;
    screencastEndpoint = cdpEndpoint;
    resetDiagnostics();
    subscribeDiagnostics(client);
    try {
      await client.send("Page.enable");
    } catch {
      // continue — startScreencast will fail loudly if it really isn't ready
    }
    client.on("Page.screencastFrame", (params) => {
      if (
        screencastGeneration !== generation
        || screencastClient !== client
        || screencastSessionId !== sessionId
        || screencastTargetId !== targetId
        || activeSession?.id !== sessionId
        || activeSession.cdpTargetId !== targetId
      ) {
        return;
      }
      if (!params || typeof params !== "object") return;
      if (!screencastStreaming) {
        // A frame already in flight when the stream paused: ack it, keep none.
        const late = (params as { sessionId?: unknown }).sessionId;
        if (typeof late === "number") client.send("Page.screencastFrameAck", { sessionId: late }).catch(() => {});
        return;
      }
      const record = params as {
        data?: string;
        sessionId?: number;
        metadata?: { offsetTop?: number; pageScaleFactor?: number; deviceWidth?: number; deviceHeight?: number; scrollOffsetX?: number; scrollOffsetY?: number; timestamp?: number };
      };
      const data = typeof record.data === "string" ? record.data : "";
      if (!data) return;
      const meta = record.metadata ?? {};
      const encodedDimensions = base64ImageDimensions(data);
      const viewportWidth = typeof meta.deviceWidth === "number" && meta.deviceWidth > 0
        ? meta.deviceWidth
        : encodedDimensions?.width ?? 0;
      const viewportHeight = typeof meta.deviceHeight === "number" && meta.deviceHeight > 0
        ? meta.deviceHeight
        : encodedDimensions?.height ?? 0;
      const bitmapWidth = encodedDimensions?.width ?? viewportWidth;
      const bitmapHeight = encodedDimensions?.height ?? viewportHeight;
      const scaleX = viewportWidth > 0 && bitmapWidth > 0 ? bitmapWidth / viewportWidth : 1;
      const scaleY = viewportHeight > 0 && bitmapHeight > 0 ? bitmapHeight / viewportHeight : scaleX;
      const devicePixelRatio = typeof meta.pageScaleFactor === "number" && meta.pageScaleFactor > 0
        ? meta.pageScaleFactor
        : scaleX || 1;
      const frame: AppControlScreencastFrame = Object.freeze({
        sessionId,
        laneId,
        cdpTargetId: targetId,
        data,
        mimeType: "image/jpeg",
        // Whole pixels on the wire: CDP reports fractional device sizes at
        // some zoom levels, and the iOS client decodes these as integers.
        // The scales above keep the exact ratio.
        width: Math.round(bitmapWidth),
        height: Math.round(bitmapHeight),
        scale: scaleX || 1,
        viewportWidth: Math.round(viewportWidth),
        viewportHeight: Math.round(viewportHeight),
        devicePixelRatio,
        scaleX,
        scaleY,
        capturedAt: typeof meta.timestamp === "number"
          ? new Date(meta.timestamp * 1000).toISOString()
          : nowIso(),
      });
      lastScreencastFrame = frame;
      emit({ type: "frame", frame });
      const ack = typeof record.sessionId === "number" ? record.sessionId : null;
      if (ack != null) {
        client.send("Page.screencastFrameAck", { sessionId: ack }).catch(() => {});
      }
    });
    if (!isFrameDemanded()) return;
    const started = await beginFrameStream(client, generation);
    if (!started && screencastGeneration === generation) await stopScreencast();
  };

  /**
   * Start or pause the frame stream to match demand. Starting is immediate; a
   * pause waits out a short grace. A paused lane drops its cached frame so a
   * screenshot or a new viewer captures the app as it is now, not as it was.
   */
  const refreshFrameDemand = (): void => {
    const client = screencastClient;
    if (!client || client.isClosed()) return;
    if (isFrameDemanded()) {
      clearFrameDemandPauseTimer();
      if (screencastStreaming) return;
      const generation = screencastGeneration;
      void beginFrameStream(client, generation).then((started) => {
        // As on the first start: a client that cannot stream is torn down, so
        // the reconnect paths attach afresh instead of finding it open.
        if (!started && screencastGeneration === generation && screencastClient === client) {
          void stopScreencast();
        }
      });
      return;
    }
    if (!screencastStreaming || frameDemandPauseTimer) return;
    frameDemandPauseTimer = setTimeout(() => {
      frameDemandPauseTimer = null;
      if (screencastClient !== client || !screencastStreaming || isFrameDemanded()) return;
      screencastStreaming = false;
      lastScreencastFrame = null;
      void client.send("Page.stopScreencast").catch(() => {});
    }, APP_CONTROL_FRAME_DEMAND_GRACE_MS);
    frameDemandPauseTimer.unref?.();
  };

  const startCdpPoller = (sessionId: string, port: number) => {
    stopCdpPoller();
    const poll = async () => {
      cdpPollTimer = null;
      if (!activeSession || activeSession.id !== sessionId) return;
      if (activeSession.status === "connected" || activeSession.status === "stopping" || activeSession.status === "stopped") return;
      const pollEpoch = cdpAttachmentEpoch;
      const desiredTargetId = activeSession.cdpTargetId;
      try {
        const targets = await listCdpTargets(port);
        if (!activeSession || activeSession.id !== sessionId || cdpAttachmentEpoch !== pollEpoch) return;
        const stickyTarget = desiredTargetId
          ? targets.find((candidate) => candidate.id === desiredTargetId && candidate.webSocketDebuggerUrl)
          : null;
        const target = stickyTarget ?? pickCdpTarget(targets);
        if (target?.webSocketDebuggerUrl) {
          updateSession({
            cdpEndpoint: target.webSocketDebuggerUrl,
            cdpTargetId: target.id,
            connectedAt: nowIso(),
            status: "connected",
            lastError: null,
          });
          startCdpHealthCheck(sessionId, port);
          void startScreencast(sessionId, target.id, target.webSocketDebuggerUrl).catch(() => {});
          return;
        }
      } catch {
        // The app may not have opened its CDP renderer yet. Keep observing.
      }
      if (activeSession?.id === sessionId) {
        cdpPollTimer = setTimeout(() => void poll(), CDP_POLL_MS);
      }
    };
    cdpPollTimer = setTimeout(() => void poll(), CDP_POLL_MS);
  };

  // Once we're connected, keep watching the CDP target list so a quit app
  // (Cmd+Q while the launch terminal stays alive, or a crash) flips the
  // session back to "running"/"failed" instead of leaving the panel showing
  // a stale "Connected" state.
  const startCdpHealthCheck = (sessionId: string, port: number) => {
    stopCdpHealthCheck();
    const poll = async () => {
      cdpHealthTimer = null;
      if (!activeSession || activeSession.id !== sessionId) return;
      if (activeSession.status === "stopping" || activeSession.status === "stopped" || activeSession.status === "exited" || activeSession.status === "failed") return;
      const pollEpoch = cdpAttachmentEpoch;
      const pollTargetId = activeSession.cdpTargetId;
      let target: CdpTarget | null = null;
      let listError: Error | null = null;
      try {
        const targets = await listCdpTargets(port);
        if (!activeSession || activeSession.id !== sessionId || cdpAttachmentEpoch !== pollEpoch || activeSession.cdpTargetId !== pollTargetId) {
          return;
        }
        // CRITICAL: prefer the user's currently-attached target if it's still
        // listed. Falling back to pickCdpTarget on every health tick would
        // silently re-attach to whatever target shows up first in /json/list,
        // overwriting the user's window choice every 2 seconds.
        const stickyTarget = activeSession.cdpTargetId
          ? targets.find((candidate) => candidate.id === activeSession?.cdpTargetId && candidate.webSocketDebuggerUrl)
          : null;
        target = stickyTarget ?? pickCdpTarget(targets);
      } catch (error) {
        listError = error instanceof Error ? error : new Error(String(error));
      }
      if (!activeSession || activeSession.id !== sessionId || cdpAttachmentEpoch !== pollEpoch || activeSession.cdpTargetId !== pollTargetId) {
        return;
      }
      if (target?.webSocketDebuggerUrl) {
        if (activeSession.status !== "connected" || activeSession.cdpEndpoint !== target.webSocketDebuggerUrl) {
          updateSession({
            cdpEndpoint: target.webSocketDebuggerUrl,
            cdpTargetId: target.id,
            connectedAt: activeSession.connectedAt ?? nowIso(),
            status: "connected",
            lastError: null,
          });
        }
      } else if (activeSession.status === "connected") {
        // Target vanished after being connected — the controlled app is gone
        // even if the launch terminal's shell is still alive (Ctrl+C in
        // npm-style scripts leaves the shell running). Mark the session as
        // exited so the UI hides Stop and surfaces relaunch as the next step.
        // We keep a poller running so a fresh launch from the same shell
        // reconnects us automatically.
        const terminalAlive = Boolean(activeSession.terminalSessionId);
        updateSession({
          cdpEndpoint: null,
          cdpTargetId: activeSession.cdpTargetId,
          status: terminalAlive ? "running" : "exited",
          lastError: listError ? listError.message : "App Control lost the CDP target. The app may have quit.",
        });
        if (terminalAlive) startCdpPoller(sessionId, port);
        return;
      }
      if (activeSession?.id !== sessionId) return;
      const stillTracking = activeSession.status === "connected" || activeSession.status === "running" || activeSession.status === "starting";
      if (!stillTracking) return;
      cdpHealthTimer = setTimeout(() => void poll(), CDP_HEALTH_POLL_MS);
    };
    cdpHealthTimer = setTimeout(() => void poll(), CDP_HEALTH_POLL_MS);
  };

  const unsubscribePtyExit = args.ptyService?.onExit((event) => {
    if (!activeSession?.terminalSessionId || event.sessionId !== activeSession.terminalSessionId) return;
    stopCdpPoller();
    stopCdpHealthCheck();
    updateSession({
      status: activeSession.status === "stopping"
        ? "stopped"
        : event.exitCode === 0
          ? "exited"
          : "failed",
      lastError: event.exitCode === 0 ? null : `Terminal exited with code ${event.exitCode ?? "unknown"}.`,
    });
  }) ?? null;

  /** Hands the lane's session to a chat. A session never changes lanes. */
  const claim = (claimArgs: AppControlClaimArgs = {}): AppControlSession | null => {
    if (!activeSession) return null;
    const chatSessionId = cleanClaimId(claimArgs.chatSessionId);
    if (!chatSessionId) return activeSession;
    activeSession = { ...activeSession, chatSessionId };
    emit({ type: "session-updated", session: activeSession });
    return activeSession;
  };

  const resolveLaunch = (launchArgs: AppControlLaunchArgs, debugPort: number): ResolvedLaunch => {
    const projectRoot = normalizeProjectRoot(launchArgs.projectRoot, args.projectRoot);
    const debugFlags = appControlDebugFlags(debugPort);
    // The flags ADE inserts into a launch command by itself carry no address
    // flag, as they did before the render flags were added.
    const autoDebugFlags = debugFlags.filter((flag) => !flag.startsWith("--remote-debugging-address"));

    if (launchArgs.command?.trim()) {
      const cwd = normalizeCwd(launchArgs.cwd, projectRoot);
      ensureCwdInsideRoot(cwd, projectRoot);
      const rawCommand = launchArgs.command.trim();
      // Reject commands that try to step outside the lane via `cd <other path>`.
      // App Control source-matches against the lane root, so running an app
      // from a sibling repo would surface unrelated source matches.
      const cdMatches = Array.from(rawCommand.matchAll(/(?:^|[;&|]\s*)cd\s+((?:"[^"]+"|'[^']+'|[^\s;&|]+))\s*&&/g));
      for (const match of cdMatches) {
        const target = match[1] ? unquoteShellValue(match[1]) : "";
        if (!target) continue;
        const resolvedTarget = path.resolve(cwd, target);
        const laneRoot = path.resolve(projectRoot);
        // Same case-aware check as `ensureCwdInsideRoot`: a lane cwd on a
        // case-insensitive platform must not be refused over folded case.
        if (!isPathInside(resolvedTarget, laneRoot)) {
          throw new Error(
            `App Control launch must run inside the current lane. The command tried to \`cd\` to ${resolvedTarget}, which is outside ${laneRoot}. Run the app from this lane instead.`,
          );
        }
      }
      let command = rawCommand;
      let windowsStartupCommands: Partial<Record<WindowsShellKind, string>> | undefined;
      if (!commandForwardsAppControlDebug(command)) {
        if (process.platform === "win32") {
          const structuredPackage = resolvePackageScriptElectronLaunch(
            command,
            autoDebugFlags,
            cwd,
            { platform: process.platform },
          );
          if (structuredPackage) {
            return {
              label: launchArgs.label?.trim() || rawCommand,
              cwd: structuredPackage.cwd,
              command: structuredPackage.command,
              args: structuredPackage.args,
              env: structuredPackage.env,
              commandForDisplay: structuredPackage.commandForDisplay,
            };
          }
          const structuredDirect = resolveDirectElectronLaunch(
            command,
            autoDebugFlags,
            { platform: process.platform },
          );
          if (structuredDirect) {
            return {
              label: launchArgs.label?.trim() || rawCommand,
              cwd,
              command: structuredDirect.command,
              args: structuredDirect.args,
              env: structuredDirect.env,
              commandForDisplay: structuredDirect.commandForDisplay,
            };
          }
        }

        if (commandLooksLikePackageScriptLaunch(command)) {
          if (process.platform === "win32") {
            const originalCommand = command;
            windowsStartupCommands = Object.fromEntries(
              (["powershell", "cmd", "git-bash"] as const)
                .map((shell) => [
                  shell,
                  rewritePackageScriptElectronLaunch(originalCommand, autoDebugFlags, cwd, {
                    platform: "win32",
                    shell,
                  }),
                ] as const)
                .filter((entry): entry is readonly [WindowsShellKind, string] => Boolean(entry[1])),
            ) as Partial<Record<WindowsShellKind, string>>;
            command = windowsStartupCommands.powershell
              ?? `${originalCommand} -- ${autoDebugFlags.map(shellQuote).join(" ")}`;
          } else {
            command = rewritePackageScriptElectronLaunch(command, autoDebugFlags, cwd, {
              platform: process.platform,
            }) ?? `${command} -- ${autoDebugFlags.map(shellQuote).join(" ")}`;
          }
        } else if (commandLooksLikeDirectElectronLaunch(command)) {
          command = insertDebugFlagsIntoDirectElectronCommand(command, autoDebugFlags);
        }
      } else if (
        /(?:^|\s)--remote-debugging-port(?:=|\s)/.test(command)
        && !DEBUG_FLAGS_PLACEHOLDER.test(command)
        && !DEBUG_FLAGS_NAME.test(command)
      ) {
        command = insertDebugFlagsIntoDirectElectronCommand(command, [...APP_CONTROL_RENDER_FLAGS]);
      }
      const inlineDebugFlags = debugFlags.map(shellQuote).join(" ");
      if (process.platform !== "win32") {
        // The launch terminal is the user's shell, and zsh — the macOS default
        // — does not word-split an unquoted parameter: `$ADE_APP_CONTROL_DEBUG_FLAGS`
        // reached the app as ONE argument, Electron could not read a port out
        // of it and bound a different one, and App Control waited on the port
        // it had asked for until the user gave up. ADE knows the flags, so a
        // reference to the variable is inlined here, quoted or not, the same
        // way the `{ADE_APP_CONTROL_DEBUG_FLAGS}` placeholder is.
        // A quote pair is dropped only when it wraps the variable alone:
        // `bash -c "… $ADE_APP_CONTROL_DEBUG_FLAGS"` keeps its closing quote.
        command = command.replace(
          new RegExp(String.raw`("?)\$(?:\{${ENV_NAME_PREFIX_SOURCE}_APP_CONTROL_DEBUG_FLAGS\}|${ENV_NAME_PREFIX_SOURCE}_APP_CONTROL_DEBUG_FLAGS\b)\1`, "g"),
          inlineDebugFlags,
        );
      }
      if (DEBUG_FLAGS_PLACEHOLDER.test(command)) {
        command = command.replace(new RegExp(DEBUG_FLAGS_PLACEHOLDER.source, "g"), inlineDebugFlags);
      }
      return {
        label: launchArgs.label?.trim() || rawCommand,
        cwd,
        commandForDisplay: command,
        ...(windowsStartupCommands && Object.keys(windowsStartupCommands).length
          ? { windowsStartupCommands }
          : {}),
      };
    }

    throw new Error("App Control launch requires a command.");
  };

  /** The Electron main process of the attached app, keyed by session and endpoint. */
  let appPidCache: { key: string; pid: number } | null = null;
  const resolveAppProcessId = async (): Promise<number | null> => {
    const session = activeSession;
    if (!session?.cdpPort) return null;
    const key = `${session.id}:${session.cdpEndpoint ?? ""}`;
    if (appPidCache?.key === key) return appPidCache.pid;
    const pid = await readAppProcessId(session.cdpPort);
    if (pid && activeSession?.id === session.id) appPidCache = { key, pid };
    return pid;
  };

  /**
   * Stops the lane's session.
   *
   * An app ADE launched is quit, whole process tree: Ctrl+C to the launch
   * terminal, then a tree kill through the terminal service (taskkill /T on
   * Windows), then the Electron main process itself if it outlived its
   * launcher. An app ADE attached to is only detached; it keeps running.
   * A running recording is stopped first, and filed when it has a caption.
   */
  const stop = async (stopArgs: AppControlStopArgs = {}): Promise<{ ok: true; previousSession: AppControlSession | null }> => {
    const previousSession = activeSession;
    if (previousSession) sessionsOnLaneScreen.delete(previousSession.id);
    if (previousSession && recording.isRecording(laneId)) {
      await recording.stopRecording(laneId, cleanClaimId(stopArgs.chatSessionId)).catch((error: unknown) => {
        args.logger.debug("app_control.stop_recording_failed", {
          laneId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
    // Read while the app still answers CDP and its launcher still runs; it is
    // the fallback kill target. On POSIX it must sit in the launch terminal's
    // tree: the pid comes from CDP or the debug port's owner, and a port
    // collision would otherwise name an unrelated app. Windows' target goes
    // through the taskkill tree kill instead.
    const resolvedAppPid = previousSession?.terminalSessionId
      ? await resolveAppProcessId().catch(() => null)
      : null;
    const launcherPid = previousSession?.pid ?? null;
    const launchedAppPid = resolvedAppPid && (
      process.platform === "win32"
      || (launcherPid != null && await isPosixDescendantOf(resolvedAppPid, launcherPid).catch(() => false))
    )
      ? resolvedAppPid
      : null;
    if (resolvedAppPid && !launchedAppPid) {
      args.logger.info("app_control.stop_kill_target_not_in_tree", { laneId, pid: resolvedAppPid, launcherPid });
    }
    cdpAttachmentEpoch += 1;
    stopCdpPoller();
    stopCdpHealthCheck();
    lastSelectedItem = null;
    if (previousSession) {
      activeSession = { ...previousSession, status: "stopping", lastError: null };
      emit({ type: "session-updated", session: activeSession });
    }
    const terminalSessionId = previousSession?.terminalSessionId ?? null;
    if (terminalSessionId && args.ptyService) {
      args.ptyService.retireAgentShell({ sessionId: terminalSessionId, reason: "stop" });
      try {
        args.ptyService.signalTerminal({ terminalId: terminalSessionId, signal: stopArgs.force ? "SIGKILL" : "SIGINT" });
        if (!stopArgs.force) {
          await new Promise((resolve) => setTimeout(resolve, 1_500));
          const currentSession = activeSession;
          if (currentSession && currentSession.id === previousSession?.id && currentSession.status === "stopping") {
            args.ptyService.signalTerminal({ terminalId: terminalSessionId, signal: "SIGTERM" });
          }
        }
      } catch (error) {
        args.logger.debug("app_control.stop_failed", { error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (launchedAppPid) {
      await killProcessTreeIfAlive(launchedAppPid, {
        force: stopArgs.force === true,
        graceMs: stopArgs.force ? 250 : 1_000,
        logger: args.logger,
      });
    }
    appPidCache = null;
    await stopScreencast();
    // For terminal-backed sessions, keep state as "stopping" — the PTY onExit
    // callback will publish the final "stopped"/"exited"/"failed" state when
    // the process actually exits. For non-terminal sessions, finalize now.
    const finalSession = previousSession
      ? terminalSessionId
        ? (activeSession ?? { ...previousSession, status: "stopping" as const })
        : { ...(activeSession ?? previousSession), status: "stopped" as const }
      : null;
    activeSession = finalSession;
    if (activeSession) emit({ type: "session-updated", session: activeSession });
    emit({ type: "session-stopped", previousSession });
    return { ok: true, previousSession: finalSession };
  };

  const connect = async (connectArgs: AppControlConnectArgs): Promise<AppControlSession> => {
    requireSupportedDriver(connectArgs.driver);
    const replaceableSession = activeSession && ["exited", "failed", "stopped"].includes(activeSession.status);
    if (activeSession && !replaceableSession && !connectArgs.force) {
      throw new AdeExpectedError("App Control already has an active session on this lane. Pass force=true to replace it.", "user");
    }
    if (activeSession) await stop({ force: true });
    const projectRoot = normalizeProjectRoot(connectArgs.projectRoot, args.projectRoot);
    const cdpPort = asPositiveInt(connectArgs.cdpPort);
    if (!cdpPort) throw new Error("A valid cdpPort is required.");
    const target = pickCdpTarget(await listCdpTargets(cdpPort));
    // The port answers but lists no page to attach to: a Node inspector (9229), or
    // a debugger already attached. The caller picked the port, so this is its answer.
    if (!target?.webSocketDebuggerUrl) {
      throw new AdeExpectedError(`No debuggable renderer target was found on CDP port ${cdpPort}.`, "user");
    }
    cdpAttachmentEpoch += 1;
    activeSession = {
      id: randomUUID(),
      appKind: "electron",
      label: connectArgs.label?.trim() || target.title || `Electron app on ${cdpPort}`,
      projectRoot,
      laneId,
      cwd: null,
      command: null,
      pid: null,
      terminalSessionId: null,
      terminalPtyId: null,
      cdpPort,
      cdpEndpoint: target.webSocketDebuggerUrl,
      cdpTargetId: target.id,
      provider: "cdp",
      driver: "cdp",
      chatSessionId: connectArgs.chatSessionId ?? null,
      startedAt: nowIso(),
      connectedAt: nowIso(),
      status: "connected",
      lastError: null,
      lastObservationId: null,
      lastTraceEntryId: null,
    };
    emit({ type: "session-started", session: activeSession });
    startCdpHealthCheck(activeSession.id, cdpPort);
    await startScreencast(activeSession.id, target.id, target.webSocketDebuggerUrl);
    return activeSession;
  };

  /**
   * Launches on this lane run one at a time. Two at once (the panel always
   * forces) would both pick the same shell to reuse and run two processes in
   * one row; in turn, the second simply replaces the first.
   */
  let launchQueue: Promise<unknown> = Promise.resolve();
  /**
   * Set by `dispose`, never by the `stop` a replacement runs: a launch still
   * waiting (on the lane screen, the old app's stop, a free port) when the
   * controller goes away must not open a terminal for it afterwards.
   */
  let disposed = false;
  const throwIfDisposed = (): void => {
    if (disposed) throw new AdeExpectedError("App Control on this lane was closed before the app started.", "user");
  };
  const launch = (launchArgs: AppControlLaunchArgs = {}): Promise<AppControlSession> => {
    const run = launchQueue.then(() => launchNow(launchArgs));
    launchQueue = run.catch(() => {});
    return run;
  };

  const launchNow = async (launchArgs: AppControlLaunchArgs): Promise<AppControlSession> => {
    throwIfDisposed();
    requireSupportedDriver(launchArgs.driver);
    const replaceableSession = activeSession && ["exited", "failed", "stopped"].includes(activeSession.status);
    if (activeSession && !replaceableSession && !launchArgs.force) {
      throw new AdeExpectedError("App Control already has an active session on this lane. Pass --force to replace it.", "user");
    }
    if (!args.ptyService) {
      throw new Error(`App Control terminal launch requires the ${BRAND.NAME} terminal service.`);
    }
    const ptyService = args.ptyService;
    // Before the previous app stops and before the session exists: a lane
    // screen that cannot start refuses the launch with its own reason, leaves
    // the running app as it is, and is never mistaken for a debug port that
    // never opened. Only a launch's own env can name a display (the resolved
    // command adds env on Windows only).
    const screenEnv = await laneScreenEnv(explicitLaunchEnv(launchArgs));
    throwIfDisposed();
    const previousShellId = activeSession?.terminalSessionId ?? null;
    const reuseCandidate = relaunchShellCandidate(launchArgs);
    // The hold keeps the dead-shell sweep from deleting the shell before the
    // new process takes it.
    const releaseShell = reuseCandidate ? ptyService.holdAgentShell(reuseCandidate) : () => {};
    try {
      if (previousShellId && !reuseCandidate) {
        // The shell of the app being replaced is pure noise once the new one runs.
        ptyService.retireAgentShell({ sessionId: previousShellId, reason: "relaunch" });
      }
      if (activeSession) await stop({ force: true });
      const reuseShellId = reuseCandidate
        ? await claimShellForRelaunch(ptyService, reuseCandidate, cleanClaimId(launchArgs.chatSessionId))
        : null;
      throwIfDisposed();
      return await launchInShell(ptyService, launchArgs, reuseShellId, screenEnv);
    } finally {
      releaseShell();
    }
  };

  /**
   * The shell this launch may run in: the last launch's, when the same chat
   * (or, chatless, no chat) launches again on this lane, so an
   * edit/rebuild/relaunch loop is one shell rather than one per launch.
   * `newShell` opts out.
   */
  const relaunchShellCandidate = (launchArgs: AppControlLaunchArgs): string | null => {
    const previousShellId = activeSession?.terminalSessionId ?? null;
    if (!previousShellId || launchArgs.newShell === true) return null;
    const sameOwner = cleanClaimId(activeSession?.chatSessionId) === cleanClaimId(launchArgs.chatSessionId);
    return sameOwner ? previousShellId : null;
  };

  /**
   * Waits for the old app's process to leave the shell, then confirms the
   * shell may be reused. On a no (still running, typed into, archived, or
   * gone) the launch takes a new shell and the old one goes like any replaced
   * shell.
   */
  const claimShellForRelaunch = async (
    ptyService: AppControlPtyService,
    shellId: string,
    chatSessionId: string | null,
  ): Promise<string | null> => {
    const exited = await waitForShellExit(ptyService, shellId, RELAUNCH_SHELL_EXIT_WAIT_MS);
    if (exited && ptyService.canRelaunchAgentShell(shellId, { laneId, chatSessionId })) return shellId;
    ptyService.retireAgentShell({ sessionId: shellId, reason: "relaunch" });
    return null;
  };


  /**
   * Sessions launched onto the lane's Linux screen. Their App Control calls
   * count as use of that screen (`noteLaneScreenUse`). Ids only, a few per lane.
   */
  const sessionsOnLaneScreen = new Set<string>();

  /** The env a launch names itself, with unset values as empty. */
  const explicitLaunchEnv = (launchArgs: AppControlLaunchArgs): Record<string, string> => Object.fromEntries(
    Object.entries(launchArgs.env ?? {}).map(([key, value]) => [key, value == null ? "" : value]),
  );

  /**
   * Linux: the screen the app's windows open on, as terminal env.
   *
   * ADE with no display of its own (a server, an ADE Cloud computer, a brain
   * service) has nowhere to put them: Chrome and Electron exit with "Missing X
   * server or $DISPLAY" before the debug port opens. There the launch runs on
   * the lane's Linux Desktop screen, started for it, so `ade screen` sees the
   * same window. The test is this process's own `DISPLAY`/`WAYLAND_DISPLAY`,
   * because that is exactly what the app would inherit; a person's desktop
   * keeps getting the app, as before, unless the lane's screen is already
   * running, which is the lane's screen on any machine. A launch that sets
   * `DISPLAY` or `WAYLAND_DISPLAY` itself keeps it. Cleared keys are set
   * empty: the terminal merges this over the host's environment.
   */
  const laneScreenEnv = async (explicitEnv: Record<string, string>): Promise<Record<string, string>> => {
    if (process.platform !== "linux" || !args.laneScreenLaunchEnv) return {};
    const hasValue = (value: string | undefined): boolean => Boolean(value?.trim());
    if (hasValue(explicitEnv.DISPLAY) || hasValue(explicitEnv.WAYLAND_DISPLAY)) return {};
    const hostHasDisplay = hasValue(process.env.DISPLAY) || hasValue(process.env.WAYLAND_DISPLAY);
    let screen: LinuxLaneLaunchEnv | null;
    try {
      screen = await args.laneScreenLaunchEnv({ laneId, start: !hostHasDisplay });
    } catch (error) {
      // A screen error's message starts with its code (`CODE: sentence`); the sentence is the reason.
      const message = error instanceof Error ? error.message : String(error);
      const code = (error as { code?: unknown } | null)?.code;
      const reason = typeof code === "string" && message.startsWith(`${code}:`) ? message.slice(code.length + 1).trim() : message;
      const why = hostHasDisplay
        ? "App Control runs the app on this lane's Linux Desktop screen, and that screen could not be reached."
        : "This machine has no display for the app, so App Control runs it on the lane's Linux Desktop screen, and that screen did not start.";
      throw carryExpected(error, new Error(`${why} ${reason}`, { cause: error }));
    }
    if (!screen) return {};
    return { ...Object.fromEntries(screen.unset.map((key) => [key, ""])), ...screen.set };
  };

  const launchInShell = async (
    ptyService: AppControlPtyService,
    launchArgs: AppControlLaunchArgs,
    reuseShellId: string | null,
    screenEnv: Record<string, string>,
  ): Promise<AppControlSession> => {
    cdpAttachmentEpoch += 1;
    const debugPort = asPositiveInt(launchArgs.debugPort ?? launchArgs.cdpPort) ?? await findFreePort();
    throwIfDisposed();
    const resolved = resolveLaunch(launchArgs, debugPort);
    const launchEnv = explicitLaunchEnv(launchArgs);
    const projectRoot = normalizeProjectRoot(launchArgs.projectRoot, args.projectRoot);
    const session: AppControlSession = {
      id: randomUUID(),
      appKind: "electron",
      label: resolved.label,
      projectRoot,
      laneId,
      cwd: resolved.cwd,
      command: resolved.commandForDisplay,
      pid: null,
      terminalSessionId: null,
      terminalPtyId: null,
      cdpPort: debugPort,
      cdpEndpoint: null,
      cdpTargetId: null,
      provider: "cdp",
      driver: "cdp",
      chatSessionId: launchArgs.chatSessionId ?? null,
      startedAt: nowIso(),
      connectedAt: null,
      status: "starting",
      lastError: null,
      lastObservationId: null,
      lastTraceEntryId: null,
    };
    activeSession = session;
    const inheritedEnv = Object.fromEntries(
      Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    );
    const env: Record<string, string> = {
      ...inheritedEnv,
      ...screenEnv,
      ...launchEnv,
      ...(resolved.env ?? {}),
      ADE_APP_CONTROL: "1",
      ADE_APP_CONTROL_SESSION_ID: session.id,
      ADE_APP_CONTROL_CDP_PORT: String(debugPort),
      ADE_APP_CONTROL_REMOTE_DEBUGGING_PORT: String(debugPort),
      ADE_APP_CONTROL_REMOTE_DEBUGGING_ADDRESS: "127.0.0.1",
      ADE_APP_CONTROL_DEBUG_FLAGS: appControlDebugFlags(debugPort).join(" "),
    };
    args.logger.info("app_control.launch", {
      cwd: resolved.cwd,
      command: resolved.commandForDisplay,
      debugPort,
      ...(screenEnv.DISPLAY ? { laneScreenDisplay: screenEnv.DISPLAY } : {}),
    });
    if (Object.keys(screenEnv).length > 0) sessionsOnLaneScreen.add(session.id);
    emit({ type: "session-started", session });
    try {
      const terminal = await ptyService.create({
        laneId,
        cwd: resolved.cwd,
        allowExternalCwd: true,
        cols: 120,
        rows: 36,
        title: `App Control: ${resolved.label}`,
        tracked: true,
        // Use "shell" so the session shows up in the chat sidebar nested under
        // its parent chat.
        toolType: "shell",
        startupCommand: resolved.commandForDisplay,
        ...(resolved.windowsStartupCommands
          ? { windowsStartupCommands: resolved.windowsStartupCommands }
          : {}),
        ...(resolved.command
          ? { command: resolved.command, args: resolved.args ?? [] }
          : {}),
        env,
        chatSessionId: launchArgs.chatSessionId ?? null,
        launchedBy: "agent",
        // `allowNewSessionId`: if the shell went away after the check, the
        // launch still runs, in a new row under the same id.
        ...(reuseShellId ? { sessionId: reuseShellId, allowNewSessionId: true, freshRun: true } : {}),
      });
      const updated = updateSession({
        pid: terminal.pid ?? null,
        terminalSessionId: terminal.sessionId,
        terminalPtyId: terminal.ptyId,
        status: "running",
      }) ?? session;
      startCdpPoller(session.id, debugPort);
      return updated;
    } catch (error) {
      stopCdpPoller();
      return updateSession({
        status: "failed",
        lastError: error instanceof Error ? error.message : String(error),
      }) ?? session;
    }
  };

  const ensureConnectedSession = async (): Promise<AppControlSession> => {
    if (!activeSession) throw new Error("No active App Control session. Launch or connect first.");
    if (activeSession.cdpPort && (!activeSession.cdpEndpoint || activeSession.status !== "connected")) {
      const targets = await listCdpTargets(activeSession.cdpPort);
      // Prefer the user's previously-attached target if it still exists. Falling
      // back to pickCdpTarget on every transient disconnect would silently
      // re-attach to a different window than the one the user picked.
      const stickyTarget = activeSession.cdpTargetId
        ? targets.find((candidate) => candidate.id === activeSession?.cdpTargetId && candidate.webSocketDebuggerUrl)
        : null;
      const target = stickyTarget ?? pickCdpTarget(targets);
      if (target?.webSocketDebuggerUrl) {
        const reconnected = updateSession({
          cdpEndpoint: target.webSocketDebuggerUrl,
          cdpTargetId: target.id,
          connectedAt: activeSession.connectedAt ?? nowIso(),
          status: "connected",
          lastError: null,
        }) ?? activeSession;
        startCdpHealthCheck(reconnected.id, activeSession.cdpPort);
        void startScreencast(reconnected.id, target.id, target.webSocketDebuggerUrl).catch(() => {});
        return reconnected;
      }
    }
    if (!activeSession.cdpEndpoint) throw new Error(activeSession.lastError ?? "Active App Control session has no CDP endpoint.");
    if (
      (!screencastClient
        || screencastClient.isClosed()
        || screencastSessionId !== activeSession.id
        || screencastTargetId !== activeSession.cdpTargetId
        || screencastEndpoint !== activeSession.cdpEndpoint)
      && activeSession.status === "connected"
    ) {
      void startScreencast(activeSession.id, activeSession.cdpTargetId, activeSession.cdpEndpoint).catch(() => {});
    }
    return activeSession;
  };

  const withCdp = async <T>(fn: (client: CdpClient, session: AppControlSession) => Promise<T>): Promise<T> => {
    const session = await ensureConnectedSession();
    if (!session.cdpEndpoint) throw new Error("Active App Control session has no CDP endpoint.");
    // Driving an app on the lane's Linux screen is use of that screen.
    if (sessionsOnLaneScreen.has(session.id)) args.noteLaneScreenUse?.(laneId);
    // Reuse the persistent screencast client when it's connected to the same
    // session. This avoids opening a new WebSocket per click/scroll/key — under
    // a wheel gesture that's 30+ short-lived sockets, which CDP starts to
    // queue or drop.
    if (
      screencastClient
      && !screencastClient.isClosed()
      && screencastSessionId === session.id
      && screencastTargetId === session.cdpTargetId
      && screencastEndpoint === session.cdpEndpoint
    ) {
      return await fn(screencastClient, session);
    }
    const client = await CdpClient.connect(session.cdpEndpoint);
    try {
      return await fn(client, session);
    } finally {
      void client.close();
    }
  };

  const enablePageDomain = async (client: CdpClient): Promise<void> => {
    await client.send("Page.enable").catch(() => {});
  };

  const setWindowState = async (windowState: "normal" | "minimized"): Promise<{ ok: true }> => {
    await withCdp(async (client) => {
      let browserWindowError: Error | null = null;
      try {
        const windowInfo = await client.send<{ windowId?: number }>("Browser.getWindowForTarget");
        if (typeof windowInfo.windowId !== "number") {
          throw new Error("The active CDP target does not expose a browser window id.");
        }
        await client.send("Browser.setWindowBounds", {
          windowId: windowInfo.windowId,
          bounds: { windowState },
        });
        if (windowState === "normal") {
          await client.send("Page.bringToFront").catch(() => {});
        }
        return;
      } catch (error) {
        browserWindowError = error instanceof Error ? error : new Error(String(error));
      }
      if (process.platform === "darwin") {
        throw new Error(
          `Could not ${windowState === "normal" ? "show" : "minimize"} the controlled app window: `
          + `${browserWindowError?.message ?? "CDP window controls are unavailable."} `
          + `${BRAND.NAME} does not fall back to title-only macOS scripting because it can target the wrong app window.`,
        );
      }
      throw new Error(
        `Could not ${windowState === "normal" ? "show" : "minimize"} the controlled app window: `
        + `${browserWindowError?.message ?? "CDP window controls are unavailable."}`,
      );
    });
    return { ok: true };
  };

  const captureScreenshotWithClient = async (
    client: CdpClient,
    session: AppControlSession,
    options: { png?: boolean } = {},
  ): Promise<AppControlScreenshot> => {
    // Prefer the most recent screencast frame: it's already the latest paint
    // the user can see, and reuses 0 CDP commands. Falls back to an explicit
    // capture only when streaming hasn't produced a frame yet. A caller that
    // writes a .png file asks for `png`: the live frame is a JPEG.
    if (
      !options.png
      && lastScreencastFrame
      && lastScreencastFrame.sessionId === session.id
      && lastScreencastFrame.cdpTargetId === session.cdpTargetId
      && lastScreencastFrame.width > 0
      && lastScreencastFrame.height > 0
    ) {
      return {
        sessionId: session.id,
        cdpTargetId: session.cdpTargetId,
        capturedAt: lastScreencastFrame.capturedAt,
        width: lastScreencastFrame.width,
        height: lastScreencastFrame.height,
        dataUrl: `data:${lastScreencastFrame.mimeType};base64,${lastScreencastFrame.data}`,
      };
    }
    await enablePageDomain(client);
    // Bound the captureScreenshot call independently of the global CDP timeout.
    // A backgrounded or slow renderer can sit on this for 15s otherwise, and
    // the caller (getSnapshot) almost always has the option to fall back to a
    // live frame on the next tick.
    let captureTimeoutHandle: ReturnType<typeof setTimeout> | null = null;
    const captureTimeout = new Promise<never>((_, reject) => {
      captureTimeoutHandle = setTimeout(() => reject(new Error("Page.captureScreenshot timed out after 3000ms.")), 3000);
      captureTimeoutHandle.unref?.();
    });
    const response = await Promise.race([
      client.send<CdpScreenshotResponse>("Page.captureScreenshot", { format: "png", fromSurface: true }),
      captureTimeout,
    ]).finally(() => {
      if (captureTimeoutHandle) clearTimeout(captureTimeoutHandle);
    });
    const buffer = Buffer.from(response.data, "base64");
    const dimensions = imageDimensions(buffer) ?? { width: 0, height: 0 };
    return {
      sessionId: session.id,
      cdpTargetId: session.cdpTargetId,
      capturedAt: nowIso(),
      width: dimensions.width,
      height: dimensions.height,
      dataUrl: `data:image/png;base64,${response.data}`,
    };
  };

  const screenshot = async (options: { png?: boolean } = {}): Promise<AppControlScreenshot> =>
    withCdp((client, session) => captureScreenshotWithClient(client, session, options));

  /** The lane's newest frame, when it is of the app and window attached now. */
  const currentFrame = (): AppControlScreencastFrame | null => {
    const session = activeSession;
    const frame = lastScreencastFrame;
    if (!session || !frame) return null;
    if (frame.sessionId !== session.id || frame.cdpTargetId !== session.cdpTargetId) return null;
    return frame;
  };

  let frameRequest: Promise<AppControlScreencastFrame | null> | null = null;

  /**
   * The current picture for a new viewer (the floating player, a pane that
   * mounts, a sync subscriber).
   *
   * The CDP screencast sends a frame only when the page paints, so a viewer
   * that arrives while the app is still would wait forever. The newest frame
   * is kept for it. When there is none yet, one `Page.captureScreenshot` in
   * the screencast's own format takes its place, and it is published as a
   * frame so every viewer of the lane gets it. Concurrent callers share one
   * capture.
   */
  const getLatestFrame = async (): Promise<AppControlScreencastFrame | null> => {
    const cached = currentFrame();
    if (cached) return cached;
    const session = activeSession;
    if (!session || session.status !== "connected" || !session.cdpEndpoint) return null;
    if (frameRequest) return await frameRequest;
    const request = (async (): Promise<AppControlScreencastFrame | null> => {
      try {
        return await withCdp(async (client, connected) => {
          await enablePageDomain(client);
          let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
          const timeout = new Promise<never>((_, reject) => {
            timeoutHandle = setTimeout(() => reject(new Error("Page.captureScreenshot timed out after 3000ms.")), 3000);
            timeoutHandle.unref?.();
          });
          const [response, metrics] = await Promise.race([
            Promise.all([
              client.send<CdpScreenshotResponse>("Page.captureScreenshot", { format: "jpeg", quality: 78, fromSurface: true }),
              client.send<{ cssVisualViewport?: { clientWidth?: number; clientHeight?: number } }>("Page.getLayoutMetrics")
                .catch(() => null),
            ]),
            timeout,
          ]).finally(() => {
            if (timeoutHandle) clearTimeout(timeoutHandle);
          });
          // A screencast frame, or another app, may have landed meanwhile.
          const raced = currentFrame();
          if (raced) return raced;
          if (activeSession?.id !== connected.id || activeSession.cdpTargetId !== connected.cdpTargetId) return null;
          const data = typeof response?.data === "string" ? response.data : "";
          if (!data) return null;
          const dimensions = base64ImageDimensions(data);
          if (!dimensions || dimensions.width <= 0 || dimensions.height <= 0) return null;
          const cssWidth = metrics?.cssVisualViewport?.clientWidth;
          const cssHeight = metrics?.cssVisualViewport?.clientHeight;
          const viewportWidth = typeof cssWidth === "number" && cssWidth > 0 ? Math.round(cssWidth) : dimensions.width;
          const viewportHeight = typeof cssHeight === "number" && cssHeight > 0 ? Math.round(cssHeight) : dimensions.height;
          const scaleX = dimensions.width / viewportWidth;
          const scaleY = dimensions.height / viewportHeight;
          const frame: AppControlScreencastFrame = Object.freeze({
            sessionId: connected.id,
            laneId,
            cdpTargetId: connected.cdpTargetId,
            data,
            mimeType: "image/jpeg",
            width: dimensions.width,
            height: dimensions.height,
            scale: scaleX || 1,
            viewportWidth,
            viewportHeight,
            devicePixelRatio: scaleX || 1,
            scaleX,
            scaleY,
            capturedAt: nowIso(),
          });
          // Kept only while the lane streams: a paused lane's capture would be
          // served to the next screenshot as if it were the app as it is now.
          if (screencastStreaming) lastScreencastFrame = frame;
          emit({ type: "frame", frame });
          return frame;
        });
      } catch (error) {
        args.logger.debug?.("app_control.latest_frame_failed", {
          laneId,
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      }
    })();
    frameRequest = request;
    try {
      return await request;
    } finally {
      if (frameRequest === request) frameRequest = null;
    }
  };

  const readDomSnapshotWithClient = async (client: CdpClient): Promise<DomSnapshotPayload | null> => {
    const evaluated = await client.send<CdpRuntimeEvaluateResponse<DomSnapshotPayload>>("Runtime.evaluate", {
      expression: cdpDomSnapshotScript(MAX_DOM_ELEMENTS),
      returnByValue: true,
      awaitPromise: true,
    });
    return evaluated.result?.value ?? null;
  };

  /**
   * A node inside an iframe is measured in that frame's viewport. Shift its
   * boxes by the iframe's content origin so callers get top-level viewport
   * pixels, like every other snapshot.
   */
  const moveIframeSnapshotToViewport = async (
    client: CdpClient,
    frameId: string | undefined,
    payload: DomSnapshotPayload,
    metrics: { cssLayoutViewport?: { clientWidth?: number; clientHeight?: number } } | null,
  ): Promise<DomSnapshotPayload> => {
    if (!frameId) return payload;
    const tree = await client.send<{ frameTree?: { frame?: { id?: string } } }>("Page.getFrameTree").catch(() => null);
    const mainFrameId = tree?.frameTree?.frame?.id;
    if (!mainFrameId || frameId === mainFrameId) return payload;
    const owner = await client.send<{ backendNodeId?: number }>("DOM.getFrameOwner", { frameId });
    if (typeof owner.backendNodeId !== "number") return payload;
    const box = await client.send<CdpBoxModelResponse>("DOM.getBoxModel", { backendNodeId: owner.backendNodeId });
    const transform = frameTransformFromBox(box);
    const width = metrics?.cssLayoutViewport?.clientWidth;
    const height = metrics?.cssLayoutViewport?.clientHeight;
    return {
      ...payload,
      viewport: {
        ...payload.viewport,
        ...(Number.isFinite(width) && Number(width) > 0 ? { width: Number(width) } : {}),
        ...(Number.isFinite(height) && Number(height) > 0 ? { height: Number(height) } : {}),
      },
      elements: payload.elements.map((element) => ({
        ...element,
        rect: frameToParentRect(element.rect, transform),
        metadata: {
          ...element.metadata,
          iframe: { frameId, url: payload.url, origin: { x: transform.originX, y: transform.originY } },
        },
      })),
    };
  };

  const readPointSnapshotWithClient = async (
    client: CdpClient,
    point: PointViewport,
  ): Promise<DomSnapshotPayload | null> => {
    try {
      await client.send("DOM.enable").catch(() => {});
      // The point is in viewport pixels; DOM.getNodeForLocation hit-tests in
      // document pixels, so a scrolled document needs its scroll offset added.
      const metrics = await client.send<{
        cssLayoutViewport?: { pageX?: number; pageY?: number; clientWidth?: number; clientHeight?: number };
      }>("Page.getLayoutMetrics")
        .catch(() => null);
      const scrollX = Number.isFinite(metrics?.cssLayoutViewport?.pageX) ? Number(metrics?.cssLayoutViewport?.pageX) : 0;
      const scrollY = Number.isFinite(metrics?.cssLayoutViewport?.pageY) ? Number(metrics?.cssLayoutViewport?.pageY) : 0;
      const located = await client.send<CdpDomGetNodeForLocationResponse>("DOM.getNodeForLocation", {
        x: Math.max(0, Math.round(point.x + scrollX)),
        y: Math.max(0, Math.round(point.y + scrollY)),
        includeUserAgentShadowDOM: true,
        // Match what the pointer sees: pointer-events:none layers do not win.
        ignorePointerEventsNone: false,
      });
      const backendNodeId = located.backendNodeId;
      if (typeof backendNodeId === "number") {
        const resolved = await client.send<CdpDomResolveNodeResponse>("DOM.resolveNode", { backendNodeId });
        const objectId = resolved.object?.objectId;
        if (objectId) {
          const called = await client.send<CdpRuntimeCallFunctionOnResponse<DomSnapshotPayload>>("Runtime.callFunctionOn", {
            objectId,
            functionDeclaration: CDP_NODE_METADATA_FUNCTION,
            returnByValue: true,
            awaitPromise: true,
          });
          const payload = called.result?.value;
          if (payload) return await moveIframeSnapshotToViewport(client, located.frameId, payload, metrics);
        }
      }
    } catch {
      // Fall back to in-page hit testing when a target omits DOM.getNodeForLocation.
    }
    const evaluated = await client.send<CdpRuntimeEvaluateResponse<DomSnapshotPayload>>("Runtime.evaluate", {
      expression: cdpPointSnapshotScript(point),
      returnByValue: true,
      awaitPromise: true,
    });
    return evaluated.result?.value ?? null;
  };

  const buildSnapshot = (
    session: AppControlSession,
    shot: AppControlScreenshot | null,
    dom: DomSnapshotPayload | null,
    snapshotArgs: AppControlSnapshotArgs,
    screenshotError: string | null = null,
  ): AppControlSnapshot => {
    const fallbackScale = dom?.viewport?.devicePixelRatio || 1;
    const viewport = dom?.viewport ?? {
      width: shot?.width ?? 0,
      height: shot?.height ?? 0,
      devicePixelRatio: fallbackScale,
    };
    const screenWidth = shot?.width ?? Math.round((viewport.width || 0) * fallbackScale);
    const screenHeight = shot?.height ?? Math.round((viewport.height || 0) * fallbackScale);
    const scaleX = viewport.width > 0 ? screenWidth / viewport.width : fallbackScale;
    const scaleY = viewport.height > 0 ? screenHeight / viewport.height : fallbackScale;
    const scale = Number.isFinite(scaleX) && scaleX > 0 ? scaleX : viewport.devicePixelRatio || 1;
    const elements: AppControlElement[] = (dom?.elements ?? []).map((element, index) => {
      const frame = roundFrame(element.rect);
      return {
        id: `cdp:${index + 1}`,
        ref: `@e${index + 1}`,
        provider: "cdp",
        tagName: element.tagName,
        role: element.role,
        label: element.label,
        value: element.value,
        selector: element.selector,
        testId: element.testId,
        frame,
        pixelFrame: roundFrame({
          x: frame.x * scaleX,
          y: frame.y * scaleY,
          width: frame.width * scaleX,
          height: frame.height * scaleY,
        }),
        metadata: element.metadata ?? {},
      };
    });
    const x = typeof snapshotArgs.x === "number" ? snapshotArgs.x : null;
    const y = typeof snapshotArgs.y === "number" ? snapshotArgs.y : null;
    const hitX = snapshotArgs.coordinateSpace === "viewport" && x != null ? x * scaleX : x;
    const hitY = snapshotArgs.coordinateSpace === "viewport" && y != null ? y * scaleY : y;
    return {
      session,
      capturedAt: shot?.capturedAt ?? nowIso(),
      screenshot: shot,
      screen: {
        width: screenWidth || viewport.width,
        height: screenHeight || viewport.height,
        scale,
        viewportWidth: viewport.width,
        viewportHeight: viewport.height,
        devicePixelRatio: viewport.devicePixelRatio,
        scaleX,
        scaleY,
      },
      elements,
      hitElement: hitX == null || hitY == null ? null : findSmallestElementAt(elements, hitX, hitY),
      providers: [
        { provider: "screenshot", available: Boolean(shot), error: screenshotError },
        { provider: "cdp", available: true, elementCount: elements.length },
      ],
      url: dom?.url ?? null,
      title: dom?.title ?? null,
    };
  };

  const getSnapshotWithClient = async (
    client: CdpClient,
    session: AppControlSession,
    snapshotArgs: AppControlSnapshotArgs = {},
    options: { allowScreenshotFailure?: boolean; captureScreenshot?: boolean } = {},
  ): Promise<AppControlSnapshot> => {
    let shot: AppControlScreenshot | null = null;
    let screenshotError: string | null = null;
    if (options.captureScreenshot !== false) {
      try {
        shot = await captureScreenshotWithClient(client, session);
      } catch (error) {
        if (!options.allowScreenshotFailure) throw error;
        screenshotError = error instanceof Error ? error.message : String(error);
      }
    }
    const dom = await readDomSnapshotWithClient(client);
    return buildSnapshot(session, shot, dom, snapshotArgs, screenshotError);
  };

  const getPointSnapshotWithClient = async (
    client: CdpClient,
    session: AppControlSession,
    point: AppControlInspectPointArgs,
  ): Promise<AppControlSnapshot> => {
    let shot: AppControlScreenshot | null = null;
    let screenshotError: string | null = null;
    if (point.includeScreenshot) {
      try {
        shot = await captureScreenshotWithClient(client, session);
      } catch (error) {
        screenshotError = error instanceof Error ? error.message : String(error);
      }
    }
    const viewportPoint = await normalizeViewportPoint(client, point);
    const dom = await readPointSnapshotWithClient(client, viewportPoint);
    return buildSnapshot(
      session,
      shot,
      dom,
      { projectRoot: point.projectRoot, x: viewportPoint.x, y: viewportPoint.y, coordinateSpace: "viewport" },
      screenshotError,
    );
  };

  const getViewportScale = async (client: CdpClient): Promise<number> => {
    const evaluated = await client.send<CdpRuntimeEvaluateResponse<{ devicePixelRatio?: number }>>("Runtime.evaluate", {
      expression: "({ devicePixelRatio: window.devicePixelRatio || 1 })",
      returnByValue: true,
      awaitPromise: true,
    });
    const scale = evaluated.result?.value?.devicePixelRatio;
    return typeof scale === "number" && Number.isFinite(scale) && scale > 0 ? scale : 1;
  };

  const normalizeViewportPoint = async (
    client: CdpClient,
    point: { x: number; y: number; scale?: number | null; coordinateSpace?: AppControlCoordinateSpace | null },
  ): Promise<PointViewport> => {
    if (point.coordinateSpace === "viewport") {
      return {
        x: Math.max(0, round(point.x)),
        y: Math.max(0, round(point.y)),
      };
    }
    // Screenshot-space input is in the pixels of the observation screenshot
    // (`Page.captureScreenshot`), which is full-fidelity at the device scale
    // factor. The live screencast frame is a different image: `Page.startScreencast`
    // downscales it to `maxWidth`/`maxHeight`, so its scale is smaller than the
    // screenshot's whenever the window is larger than that cap. Dividing
    // screenshot coordinates by the screencast's scale landed every point low
    // and to the right. Use the explicit `--scale` when given, else the app's
    // own device pixel ratio — the scale the screenshot was taken at.
    const explicitScale = typeof point.scale === "number" && Number.isFinite(point.scale) && point.scale > 0
      ? point.scale
      : null;
    const scale = explicitScale ?? await getViewportScale(client);
    return {
      x: Math.max(0, round(point.x / scale)),
      y: Math.max(0, round(point.y / scale)),
    };
  };

  const getInputPageState = async (client: CdpClient): Promise<CdpInputPageState> => {
    const evaluated = await client.send<CdpRuntimeEvaluateResponse<CdpInputPageState>>("Runtime.evaluate", {
      expression: "({ hasFocus: document.hasFocus(), visibilityState: document.visibilityState })",
      returnByValue: true,
      awaitPromise: true,
    });
    const value = evaluated.result?.value;
    return {
      hasFocus: Boolean(value?.hasFocus),
      visibilityState: typeof value?.visibilityState === "string" ? value.visibilityState : "unknown",
    };
  };

  const dispatchDomClick = async (client: CdpClient, point: { x: number; y: number }): Promise<CdpDomClickResult> => {
    const evaluated = await client.send<CdpRuntimeEvaluateResponse<CdpDomClickResult>>("Runtime.evaluate", {
      expression: cdpDomClickScript(point),
      returnByValue: true,
      awaitPromise: true,
    });
    return evaluated.result?.value ?? { ok: false, target: null, label: null };
  };

  const getSnapshot = async (snapshotArgs: AppControlSnapshotArgs = {}): Promise<AppControlSnapshot> => withCdp(async (client, session) => {
    // Tolerate screenshot failure so that a slow or backgrounded renderer
    // doesn't take the whole snapshot down. The DOM elements still arrive,
    // and the renderer falls back to whatever live frame it last received.
    return getSnapshotWithClient(client, session, snapshotArgs, { allowScreenshotFailure: true });
  });

  const contextItemFromElement = (
    element: AppControlElement,
    snapshot: AppControlSnapshot,
    screenshotDataUrl?: string | null,
    projectRootOverride?: string | null,
  ): AppControlContextItem => {
    const projectRoot = normalizeProjectRoot(projectRootOverride ?? snapshot.session?.projectRoot ?? activeSession?.projectRoot, args.projectRoot);
    const sourceMatches = findSourceMatches(projectRoot, element, sourceFileCache);
    const exact = sourceMatches.find((match) => match.confidence === "exact") ?? null;
    const candidate = sourceMatches[0] ?? null;
    const sourceFile = exact?.sourceFile ?? candidate?.sourceFile ?? null;
    const sourceLine = exact?.sourceLine ?? candidate?.sourceLine ?? null;
    const sourceSnippet = readSourceSnippet(projectRoot, sourceFile, sourceLine);
    return {
      kind: "app_control_element",
      id: randomUUID(),
      appKind: "electron",
      sessionId: snapshot.session?.id ?? null,
      provider: element.provider,
      componentId: element.testId ?? element.label ?? element.selector ?? element.role ?? element.tagName ?? "Electron element",
      sourceFile,
      sourceLine,
      frame: element.pixelFrame,
      metadata: {
        appControlPacketVersion: 1,
        provider: element.provider,
        selectedElement: compactElement(element),
        nearbyElements: nearbyElements(snapshot, element),
        screen: snapshot.screen,
        url: snapshot.url,
        title: snapshot.title,
        sourceConfidence: exact ? "exact" : candidate ? "candidate" : "none",
        sourceResolution: exact ? "source-search-exact" : candidate ? "source-search-candidate" : "none",
        sourceCandidates: sourceMatches,
        sourceSnippet,
        label: element.label,
        value: element.value,
        role: element.role,
        tagName: element.tagName,
        selector: element.selector,
        testId: element.testId,
        session: snapshot.session,
        selectionExplanation: `The user selected this UI element from ${BRAND.NAME} App Control. The screenshot or crop attachment is visual evidence for this packet; frames are in screenshot pixels.`,
      },
      screenshotDataUrl: screenshotDataUrl ?? undefined,
      selectedAt: nowIso(),
    };
  };

  const coordinateFallbackItem = (
    point: { x: number; y: number },
    snapshot: AppControlSnapshot,
    screenshotDataUrl?: string | null,
  ): AppControlContextItem => ({
    kind: "app_control_element",
    id: randomUUID(),
    appKind: "electron",
    sessionId: snapshot.session?.id ?? null,
    provider: "coordinate-fallback",
    componentId: "App coordinate",
    sourceFile: null,
    sourceLine: null,
    frame: { x: Math.round(point.x), y: Math.round(point.y), width: 1, height: 1 },
    metadata: {
      appControlPacketVersion: 1,
      provider: "coordinate-fallback",
      selectedElement: {
        provider: "coordinate-fallback",
        screenshotFrame: { x: Math.round(point.x), y: Math.round(point.y), width: 1, height: 1 },
      },
      screen: snapshot.screen,
      url: snapshot.url,
      title: snapshot.title,
      sourceConfidence: "none",
      session: snapshot.session,
      note: "No DOM element matched this point; App Control preserved the selected coordinate and screenshot.",
    },
    screenshotDataUrl: screenshotDataUrl ?? undefined,
    selectedAt: nowIso(),
  });

  const screenshotPointFromInspectArgs = (
    point: AppControlInspectPointArgs,
    snapshot: AppControlSnapshot,
  ): { x: number; y: number } => point.coordinateSpace === "viewport"
    ? {
      x: point.x * (snapshot.screen.scaleX ?? snapshot.screen.scale),
      y: point.y * (snapshot.screen.scaleY ?? snapshot.screen.scale),
    }
    : { x: point.x, y: point.y };

  const inspectPoint = async (point: AppControlInspectPointArgs): Promise<AppControlInspectResult> => {
    const snapshot = await withCdp((client, session) => getPointSnapshotWithClient(client, session, point));
    if (!snapshot.hitElement) {
      return {
        item: coordinateFallbackItem(
          screenshotPointFromInspectArgs(point, snapshot),
          snapshot,
          point.includeScreenshot ? snapshot.screenshot?.dataUrl : null,
        ),
        source: "coordinate-fallback",
        snapshot,
      };
    }
    return {
      item: contextItemFromElement(snapshot.hitElement, snapshot, point.includeScreenshot ? snapshot.screenshot?.dataUrl : null, point.projectRoot),
      source: snapshot.hitElement.provider,
      snapshot,
    };
  };

  const selectPoint = async (point: AppControlInspectPointArgs): Promise<AppControlSelectResult> => {
    const snapshot = await withCdp((client, session) => getPointSnapshotWithClient(client, session, point));
    const fallbackPoint = screenshotPointFromInspectArgs(point, snapshot);
    const item = snapshot.hitElement
      ? contextItemFromElement(snapshot.hitElement, snapshot, snapshot.screenshot?.dataUrl, point.projectRoot)
      : coordinateFallbackItem(fallbackPoint, snapshot, snapshot.screenshot?.dataUrl);
    lastSelectedItem = item;
    emit({ type: "selection", item });
    return { item, source: snapshot.hitElement?.provider ?? "coordinate-fallback", snapshot };
  };

  const click = async (clickArgs: AppControlClickArgs): Promise<{ ok: true }> => {
    await withCdp(async (client) => {
      await enablePageDomain(client);
      const point = await normalizeViewportPoint(client, clickArgs);
      const pageState = await getInputPageState(client).catch(() => null);
      if (pageState?.visibilityState === "hidden") {
        const domResult = await dispatchDomClick(client, point);
        if (domResult.ok) return;
      }
      // Send the click directly. Some Electron renderers can stall a standalone
      // mouseMoved CDP command, and awaiting it here means the press/release
      // never reach the app. The pressed/released events carry coordinates, so
      // Chromium still targets the element under the point.
      await client.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: point.x,
        y: point.y,
        button: "left",
        clickCount: 1,
      });
      await client.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: point.x,
        y: point.y,
        button: "left",
        clickCount: 1,
      });
    });
    return { ok: true };
  };

  const typeText = async (typeArgs: AppControlTypeTextArgs): Promise<{ ok: true }> => {
    const text = typeArgs.text;
    if (!text) return { ok: true };
    await withCdp(async (client) => {
      await enablePageDomain(client);
      await client.send("Input.insertText", { text });
    });
    return { ok: true };
  };

  const scroll = async (scrollArgs: {
    x: number;
    y: number;
    deltaX: number;
    deltaY: number;
    scale?: number | null;
    coordinateSpace?: AppControlCoordinateSpace | null;
  }): Promise<{ ok: true }> => {
    const deltaX = Math.round(scrollArgs.deltaX);
    const deltaY = Math.round(scrollArgs.deltaY);
    await withCdp(async (client) => {
      const point = await normalizeViewportPoint(client, scrollArgs);
      await client.send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x: Math.round(point.x),
        y: Math.round(point.y),
        deltaX,
        deltaY,
        button: "none",
        modifiers: 0,
      });
    });
    return { ok: true };
  };

  type KeyEventArgs = {
    type: "keyDown" | "keyUp" | "rawKeyDown" | "char";
    key?: string | null;
    code?: string | null;
    text?: string | null;
    unmodifiedText?: string | null;
    modifiers?: number | null;
    autoRepeat?: boolean | null;
    isKeypad?: boolean | null;
    location?: number | null;
    windowsVirtualKeyCode?: number | null;
    nativeVirtualKeyCode?: number | null;
  };
  const dispatchKey = async (keyArgs: KeyEventArgs): Promise<{ ok: true }> => {
    const payload: Record<string, unknown> = { type: keyArgs.type };
    if (keyArgs.key) payload.key = keyArgs.key;
    if (keyArgs.code) payload.code = keyArgs.code;
    if (keyArgs.text) payload.text = keyArgs.text;
    if (keyArgs.unmodifiedText) payload.unmodifiedText = keyArgs.unmodifiedText;
    if (typeof keyArgs.modifiers === "number") payload.modifiers = keyArgs.modifiers;
    if (typeof keyArgs.autoRepeat === "boolean") payload.autoRepeat = keyArgs.autoRepeat;
    if (typeof keyArgs.isKeypad === "boolean") payload.isKeypad = keyArgs.isKeypad;
    if (typeof keyArgs.location === "number") payload.location = keyArgs.location;
    if (typeof keyArgs.windowsVirtualKeyCode === "number") payload.windowsVirtualKeyCode = keyArgs.windowsVirtualKeyCode;
    if (typeof keyArgs.nativeVirtualKeyCode === "number") payload.nativeVirtualKeyCode = keyArgs.nativeVirtualKeyCode;
    await withCdp(async (client) => {
      await enablePageDomain(client);
      await client.send("Input.dispatchKeyEvent", payload);
    });
    return { ok: true };
  };

  const listTargets = async (): Promise<AppControlTarget[]> => {
    if (!activeSession?.cdpPort) return [];
    let targets: CdpTarget[];
    try {
      targets = await listCdpTargets(activeSession.cdpPort);
    } catch {
      // The controlled app may have just exited or hasn't bound the CDP port
      // yet. Treat as "no targets" rather than surfacing a connection error
      // every poll.
      return [];
    }
    const activeTargetId = activeSession.cdpTargetId;
    return targets
      .filter((target) => target.type === "page" && Boolean(target.webSocketDebuggerUrl))
      .filter((target) => {
        const title = `${target.title ?? ""} ${target.url ?? ""}`.toLowerCase();
        return !title.includes("devtools") && !title.includes("developer tools");
      })
      .map((target) => ({
        id: target.id,
        title: target.title ?? null,
        url: target.url ?? null,
        type: target.type,
        active: target.id === activeTargetId,
      }))
      // Stable ordering: /json/list returns targets in arbitrary order which
      // can swap between polls, making any positional label ("Window 1") lie
      // about which underlying target it refers to. Sort by id so the same
      // target is always at the same position.
      .sort((a, b) => a.id.localeCompare(b.id));
  };

  const attachToTarget = async (targetId: string): Promise<AppControlSession> => {
    if (!activeSession || !activeSession.cdpPort) {
      throw new Error("No active App Control session.");
    }
    const id = (targetId ?? "").trim();
    if (!id) throw new Error("attachToTarget requires a targetId.");
    const sessionId = activeSession.id;
    const cdpPort = activeSession.cdpPort;
    const attachEpoch = cdpAttachmentEpoch + 1;
    cdpAttachmentEpoch = attachEpoch;
    stopCdpHealthCheck();
    const targets = await listCdpTargets(cdpPort);
    if (!activeSession || activeSession.id !== sessionId || cdpAttachmentEpoch !== attachEpoch) {
      if (!activeSession) throw new Error("No active App Control session.");
      return activeSession;
    }
    const target = targets.find((candidate) => candidate.id === id && candidate.webSocketDebuggerUrl);
    if (!target?.webSocketDebuggerUrl) {
      startCdpHealthCheck(sessionId, cdpPort);
      throw new Error(`No CDP target with id '${id}' is currently debuggable.`);
    }
    await stopScreencast();
    const updated = updateSession({
      cdpEndpoint: target.webSocketDebuggerUrl,
      cdpTargetId: target.id,
      connectedAt: nowIso(),
      status: "connected",
      lastError: null,
    }) ?? activeSession;
    await startScreencast(updated.id, target.id, target.webSocketDebuggerUrl);
    if (updated.cdpPort) startCdpHealthCheck(updated.id, updated.cdpPort);
    return updated;
  };

  const requireTerminalSessionId = (): string => {
    const terminalId = activeSession?.terminalSessionId;
    if (!terminalId) throw new Error("App Control has no launch terminal for the active session.");
    if (!args.ptyService) throw new Error(`App Control terminal access requires the ${BRAND.NAME} terminal service.`);
    return terminalId;
  };

  const readTerminal = async (terminalArgs: { maxBytes?: number | null; since?: number | null } = {}) => {
    const terminalId = requireTerminalSessionId();
    return await args.ptyService!.readTerminal({
      terminalId,
      maxBytes: terminalArgs.maxBytes,
      since: terminalArgs.since,
    });
  };

  const writeTerminal = async (terminalArgs: { data?: string | null }): Promise<{ ok: true }> => {
    const terminalId = requireTerminalSessionId();
    if (typeof terminalArgs?.data !== "string") throw new Error("App Control terminal write requires data.");
    return await args.ptyService!.writeTerminal({ terminalId, data: terminalArgs.data });
  };

  const signalTerminal = (terminalArgs: { signal?: "SIGINT" | "SIGTERM" | "SIGKILL" | null } = {}): { ok: true } => {
    const terminalId = requireTerminalSessionId();
    return args.ptyService!.signalTerminal({ terminalId, signal: terminalArgs.signal ?? "SIGINT" });
  };

  // =====================================================================
  // Agent action model
  //
  // The agent surface (observe + the eight `agentX` actions + the trace) lives
  // in `appControlAgentActions.ts`; it is one responsibility that reaches the
  // session machinery only through the deps below. The legacy `click` /
  // `typeText` / `scroll` / `dispatchKey` primitives above stay here for the
  // renderer's live-frame input.
  // =====================================================================

  const agentActions = createAppControlAgentActions({
    logger: args.logger,
    resolveProjectRoot: (sessionProjectRoot) => normalizeProjectRoot(sessionProjectRoot, args.projectRoot),
    getActiveSession: () => activeSession,
    updateSession,
    withCdp,
    enablePageDomain,
    normalizeViewportPoint,
    snapshotDiagnostics: () => ({
      capturedAt: nowIso(),
      pendingRequestCount: pendingNetworkRequests.size,
      console: [...consoleDiagnostics],
      network: [...networkDiagnostics],
    }),
    isNetworkIdle: (idleMs) => (
      pendingNetworkRequests.size === 0 && Date.now() - lastNetworkActivityAtMs >= idleMs
    ),
    getLastScreencastFrame: () => lastScreencastFrame,
    imageDimensions,
  });

  const {
    agentSessionFor,
    observe,
    agentClick,
    agentHover,
    agentFill,
    agentClear,
    agentType,
    agentPress,
    agentScroll,
    agentWait,
    getTrace,
  } = agentActions;

  const windows = async (input: AppControlSessionTargetArgs = {}): Promise<AppControlWindowsResult> => {
    const session = agentSessionFor(input);
    return {
      sessionId: session.id,
      activeTargetId: session.cdpTargetId,
      windows: await listTargets(),
    };
  };

  const switchWindow = async (input: AppControlSwitchWindowArgs): Promise<AppControlWindowsResult> => {
    agentSessionFor(input);
    const targetId = stringOrNull(input.targetId);
    if (!targetId) throw new Error("App Control switchWindow requires a targetId.");
    const updated = await attachToTarget(targetId);
    // A different window means a different document: handles minted against
    // the previous target no longer resolve (`readObservationElementHandle`
    // rejects them by `cdpTargetId`), so start the trace ledger clean rather
    // than letting stale entries look current.
    agentActions.resetTrace();
    return {
      sessionId: updated.id,
      activeTargetId: updated.cdpTargetId,
      windows: await listTargets(),
    };
  };

  const focusWindow = (): Promise<{ ok: true }> => setWindowState("normal");
  const minimizeWindow = (): Promise<{ ok: true }> => setWindowState("minimized");

  return {
    laneId,
    getSession: (): AppControlSession | null => activeSession,
    getLastFrame: (): AppControlScreencastFrame | null => lastScreencastFrame,
    getLatestFrame,
    refreshFrameDemand,
    getLastSelectedItem: (): AppControlContextItem | null => lastSelectedItem,
    getTargetTitle: async (): Promise<string | null> => {
      const session = activeSession;
      if (!session?.cdpPort || !session.cdpTargetId) return null;
      const targets = await listCdpTargets(session.cdpPort).catch(() => [] as CdpTarget[]);
      return targets.find((target) => target.id === session.cdpTargetId)?.title?.trim() || null;
    },
    resolveAppProcessId,
    claim,
    launch,
    connect,
    stop,
    focusWindow,
    minimizeWindow,
    screenshot,
    getSnapshot,
    inspectPoint,
    selectPoint,
    click,
    typeText,
    readTerminal,
    writeTerminal,
    signalTerminal,
    scroll,
    dispatchKey,
    listTargets,
    attachToTarget,
    listDrivers: (): AppControlDriversResult => listDriversFor(activeSession),
    observe,
    agentClick,
    agentHover,
    agentFill,
    agentClear,
    agentType,
    agentPress,
    agentScroll,
    agentWait,
    getTrace,
    windows,
    switchWindow,
    dispose: (): void => {
      disposed = true;
      unsubscribePtyExit?.();
      flushDiagnostics();
      stopCdpPoller();
      stopCdpHealthCheck();
      void stopScreencast();
      void stop({ force: true }).catch(() => {});
    },
  };
}

export type AppControlLaneController = ReturnType<typeof createAppControlLaneController>;
