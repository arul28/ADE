import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, screen, webContents, type IpcMainInvokeEvent } from "electron";
import { IPC } from "../../../shared/ipc";
import {
  QUICK_PROMPT_BOX_MAX_HEIGHT,
  QUICK_PROMPT_BOX_MIN_HEIGHT,
  QUICK_PROMPT_BOX_WIDTH,
  QUICK_PROMPT_COPY,
  QUICK_PROMPT_MAX_FILES,
  QUICK_PROMPT_SUGGESTED_ACCELERATOR,
  keyboardPlatformOf,
  quickPromptSupport,
  sanitizeQuickPromptSettings,
  type QuickPromptContext,
  type QuickPromptError,
  type QuickPromptFile,
  type QuickPromptHostAnswer,
  type QuickPromptHostRequest,
  type QuickPromptOpenRef,
  type QuickPromptResult,
  type QuickPromptSettings,
  type QuickPromptStatus,
  type QuickPromptSubmit,
} from "../../../shared/quickPrompt";
import { acceleratorChord } from "../../../shared/globalAccelerator";
import { LEGACY_MAX_CHAT_ATTACHMENT_BYTES } from "../../../shared/chatAttachmentLimits";
import type { Logger } from "../logging/logger";
import { readGlobalState, readGlobalStateForUpdate, writeGlobalState } from "../state/globalState";
import { createTrustedIpcHandle } from "../ipc/trustedRendererSender";
import { pickCaptureGestureWindow } from "../capture/captureGestureTarget";
import { createQuickPromptHotkey } from "./quickPromptHotkey";
import { createQuickPromptRelay, type QuickPromptRelayOutcome } from "./quickPromptRelay";
import { createQuickPromptBoxWindow } from "./quickPromptWindow";
import { createQuickPromptWindowController, quickPromptBoxBounds } from "./quickPromptWindowController";

/** How long the box waits for each kind of answer from the project window. */
const CONTEXT_TIMEOUT_MS = 5_000;
const OPEN_TIMEOUT_MS = 5_000;
/** A send can wake the CTO's computer first. */
const SUBMIT_TIMEOUT_MS = 90_000;
/** "Check it" listens this long for a press, then stops on its own. */
const CHECK_MODE_MS = 20_000;
const MAX_TEXT_CHARS = 100_000;

/**
 * The quick prompt in main: the person's setting, the key, the box window, and
 * the relay to the project window that sends. Off until the person turns it
 * on: no key is registered and no window exists before then.
 */
export function registerQuickPrompt(args: {
  logger: Logger;
  globalStatePath: string;
  rendererUrl: () => string;
  /** DAEX's project windows, live, never the box. */
  projectWindows: () => BrowserWindow[];
  lastFocusedProjectWindowId: () => number | null;
  /** Bring one project window to the front, DAEX with it. */
  bringForward: (win: BrowserWindow) => void;
}): { dispose: () => void } {
  const { logger } = args;
  const platform = keyboardPlatformOf(process.platform);
  const support = quickPromptSupport({
    platform: process.platform,
    sessionType: process.env.XDG_SESSION_TYPE ?? null,
    waylandDisplay: process.env.WAYLAND_DISPLAY ?? null,
  });

  const readSettings = (): QuickPromptSettings =>
    sanitizeQuickPromptSettings(readGlobalState(args.globalStatePath).quickPrompt, platform);
  const writeSettings = (next: QuickPromptSettings): void => {
    const current = readGlobalStateForUpdate(args.globalStatePath);
    writeGlobalState(args.globalStatePath, { ...current, quickPrompt: next });
  };

  // ── "Check it": one window listens for a press instead of opening the box.
  let checkMode: { webContentsId: number; until: number } | null = null;

  // ── The box window.
  const preloadPath = path.join(__dirname, "../preload/quickPrompt.cjs");
  const controller = createQuickPromptWindowController({
    create: (events) => createQuickPromptBoxWindow({
      preloadPath,
      url: `${args.rendererUrl()}#/quick-prompt`,
      height: QUICK_PROMPT_BOX_MIN_HEIGHT + 48,
      logger,
      events,
    }),
    placement: (height) => {
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      return quickPromptBoxBounds(display.workArea, { width: QUICK_PROMPT_BOX_WIDTH, height });
    },
    projectWindowCount: () => args.projectWindows().length,
    notifyShown: (id) => webContents.fromId(id)?.send(IPC.quickPromptBoxShown),
    setTimer: (callback, ms) => {
      const timer = setTimeout(callback, ms);
      timer.unref?.();
      return timer;
    },
    clearTimer: (timer) => clearTimeout(timer as NodeJS.Timeout),
    now: () => performance.now(),
    log: (event, fields) => logger.info(event, fields),
    initialHeight: QUICK_PROMPT_BOX_MIN_HEIGHT + 48,
  });

  const onPress = (): void => {
    if (checkMode && checkMode.until > Date.now()) {
      const contents = webContents.fromId(checkMode.webContentsId);
      if (contents && !contents.isDestroyed()) {
        contents.send(IPC.quickPromptCheckPressed);
        return;
      }
    }
    checkMode = null;
    controller.press();
  };

  const hotkey = createQuickPromptHotkey({
    register: (accelerator, handler) => globalShortcut.register(accelerator, handler),
    unregister: (accelerator) => globalShortcut.unregister(accelerator),
    onPress,
    log: (event, fields) => logger.warn(event, fields),
  });

  const status = (settings: QuickPromptSettings = readSettings()): QuickPromptStatus => {
    const held = hotkey.state();
    const keyState: QuickPromptStatus["keyState"] = !support.supported
      ? "unsupported"
      : !settings.enabled || !settings.accelerator
        ? "off"
        : held.refused === settings.accelerator
          ? "taken"
          : held.registered === settings.accelerator ? "ready" : "off";
    return {
      platform,
      support,
      settings,
      suggestedAccelerator: QUICK_PROMPT_SUGGESTED_ACCELERATOR[platform],
      keyState,
      activeAccelerator: held.registered,
      refusedAccelerator: held.refused,
    };
  };

  const broadcastStatus = (next: QuickPromptStatus): void => {
    for (const win of args.projectWindows()) {
      try {
        win.webContents.send(IPC.quickPromptStatusChanged, next);
      } catch {
        // A closing window has nothing to show it in.
      }
    }
  };

  const applySettings = (settings: QuickPromptSettings): QuickPromptStatus => {
    if (support.supported) hotkey.apply(settings);
    if (!settings.enabled) controller.dispose();
    return status(settings);
  };

  // Register at launch only when the person turned it on.
  const initial = readSettings();
  if (initial.enabled && support.supported) applySettings(initial);

  // ── The relay to the project window that sends.
  const relay = createQuickPromptRelay({
    send: (webContentsId, request: QuickPromptHostRequest) => {
      const contents = webContents.fromId(webContentsId);
      if (!contents || contents.isDestroyed()) return false;
      watchHost(contents);
      contents.send(IPC.quickPromptHostRequest, request);
      return true;
    },
    newId: () => randomUUID(),
    setTimer: (callback, ms) => setTimeout(callback, ms),
    clearTimer: (timer) => clearTimeout(timer as NodeJS.Timeout),
  });
  const watchedHosts = new Set<number>();
  const watchHost = (contents: Electron.WebContents): void => {
    if (watchedHosts.has(contents.id)) return;
    const id = contents.id;
    watchedHosts.add(id);
    const gone = () => {
      watchedHosts.delete(id);
      relay.hostGone(id);
    };
    contents.once("destroyed", gone);
    contents.once("render-process-gone", gone);
    // A reload is a new page that never heard the request.
    contents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) relay.hostGone(id);
    });
  };

  /** The project window that sends: the one in front, else the one used last. */
  const hostWindow = (): BrowserWindow | null => {
    const live = args.projectWindows().filter((win) => !win.isDestroyed() && !win.webContents.isDestroyed());
    const focused = BrowserWindow.getFocusedWindow();
    return pickCaptureGestureWindow({
      liveWindows: live,
      focused: focused && live.includes(focused) ? focused : null,
      lastFocusedId: args.lastFocusedProjectWindowId(),
    });
  };

  const relayFailure = (outcome: Extract<QuickPromptRelayOutcome, { ok: false }>): QuickPromptError =>
    outcome.reason === "window-closed"
      ? { kind: "window-closed", message: QUICK_PROMPT_COPY.windowClosed, action: "retry" }
      : { kind: "timed-out", message: QUICK_PROMPT_COPY.timedOut, action: "open-cto" };
  const noWindow: QuickPromptError = { kind: "no-window", message: QUICK_PROMPT_COPY.noWindow, action: "open-daex" };

  // ── IPC: Settings and the banner (DAEX's own windows).
  const trustedHandle = createTrustedIpcHandle(logger);
  trustedHandle(IPC.quickPromptGetStatus, () => status());
  trustedHandle(IPC.quickPromptSetSettings, (_event, input: unknown) => {
    const patch = input && typeof input === "object" ? input as { enabled?: unknown; accelerator?: unknown } : {};
    const current = readSettings();
    let accelerator = current.accelerator;
    if (typeof patch.accelerator === "string") {
      const trimmed = patch.accelerator.trim();
      if (!acceleratorChord(trimmed, platform)) throw new Error("That key can't be used for the quick prompt.");
      accelerator = trimmed;
    } else if (patch.accelerator === null) {
      accelerator = null;
    }
    const enabled = typeof patch.enabled === "boolean" ? patch.enabled : current.enabled;
    const next: QuickPromptSettings = { enabled: enabled && accelerator != null, accelerator };
    writeSettings(next);
    const result = applySettings(next);
    broadcastStatus(result);
    return result;
  });
  trustedHandle(IPC.quickPromptSetCheckMode, (event, input: unknown) => {
    const on = Boolean(input && typeof input === "object" && (input as { on?: unknown }).on === true);
    checkMode = on ? { webContentsId: event.sender.id, until: Date.now() + CHECK_MODE_MS } : null;
    return { listening: on };
  });
  trustedHandle(IPC.quickPromptHostAnswer, (event, input: unknown) => {
    const record = input && typeof input === "object" ? input as { requestId?: unknown; answer?: unknown } : {};
    if (typeof record.requestId !== "string" || !record.answer || typeof record.answer !== "object") return { accepted: false };
    return { accepted: relay.answer(event.sender.id, record.requestId, record.answer as QuickPromptHostAnswer) };
  });

  // ── IPC: the box's own page, and nothing else.
  const fromBox = (event: Pick<IpcMainInvokeEvent, "sender">, channel: string): boolean => {
    if (controller.ownsWebContents(event.sender.id)) return true;
    logger.warn("ipc.untrusted_sender", { channel });
    return false;
  };
  const boxOnly = (channel: string, listener: (event: IpcMainInvokeEvent, input: unknown) => unknown) => {
    ipcMain.handle(channel, (event, input: unknown) => {
      if (!fromBox(event, channel)) throw new Error("Only the quick prompt box may ask.");
      return listener(event, input);
    });
  };

  boxOnly(IPC.quickPromptBoxGetContext, async (): Promise<QuickPromptContext> => {
    const host = hostWindow();
    if (!host) return { ok: false, error: noWindow };
    const outcome = await relay.request(host.webContents.id, { kind: "context" }, CONTEXT_TIMEOUT_MS);
    if (!outcome.ok) return { ok: false, error: relayFailure(outcome) };
    return outcome.answer.kind === "context" ? outcome.answer.context : { ok: false, error: noWindow };
  });

  boxOnly(IPC.quickPromptBoxSubmit, (event, input: unknown) => {
    const submit = readSubmit(input);
    const requestId = randomUUID();
    const boxId = event.sender.id;
    const reply = (result: QuickPromptResult) => {
      const contents = webContents.fromId(boxId);
      if (contents && !contents.isDestroyed()) contents.send(IPC.quickPromptBoxResult, { requestId, result });
    };
    if (!submit) {
      reply({ ok: false, error: { kind: "send-failed", message: "Write a message first." } });
      return { requestId };
    }
    const host = hostWindow();
    if (!host) {
      reply({ ok: false, error: noWindow });
      return { requestId };
    }
    void relay.request(host.webContents.id, { kind: "submit", submit }, SUBMIT_TIMEOUT_MS).then((outcome) => {
      if (!outcome.ok) reply({ ok: false, error: relayFailure(outcome) });
      else if (outcome.answer.kind === "submit") reply(outcome.answer.result);
      else reply({ ok: false, error: { kind: "send-failed", message: "The message didn't go out. Try again." } });
    });
    return { requestId };
  });

  boxOnly(IPC.quickPromptBoxOpen, async (_event, input: unknown) => {
    const ref = readOpenRef(input);
    const host = hostWindow();
    controller.hide();
    if (!host) return { ok: false };
    args.bringForward(host);
    const outcome = await relay.request(host.webContents.id, { kind: "open", open: ref }, OPEN_TIMEOUT_MS);
    return { ok: outcome.ok && outcome.answer.kind === "open" && outcome.answer.ok };
  });

  boxOnly(IPC.quickPromptBoxPickFiles, async (event) => {
    const box = BrowserWindow.fromWebContents(event.sender);
    if (!box) return { files: [], refused: null };
    // The file dialog takes the keyboard; that is not the person leaving the box.
    controller.holdOpen(true);
    try {
      const picked = await dialog.showOpenDialog(box, {
        title: "Attach files",
        properties: ["openFile", "multiSelections"],
      });
      if (picked.canceled) return { files: [], refused: null };
      return readPickedFiles(picked.filePaths);
    } finally {
      controller.holdOpen(false);
      if (!box.isDestroyed()) box.focus();
    }
  });

  ipcMain.on(IPC.quickPromptBoxHide, (event) => {
    if (!fromBox(event, IPC.quickPromptBoxHide)) return;
    controller.hide();
  });
  ipcMain.on(IPC.quickPromptBoxFit, (event, height: unknown) => {
    if (!fromBox(event, IPC.quickPromptBoxFit) || typeof height !== "number" || !Number.isFinite(height)) return;
    controller.setHeight(Math.round(Math.min(QUICK_PROMPT_BOX_MAX_HEIGHT, Math.max(QUICK_PROMPT_BOX_MIN_HEIGHT, height))));
  });

  // Settings "Open it now": the same box the key opens, for a person who wants
  // to see it first (and for checking the box without a keyboard).
  trustedHandle(IPC.quickPromptOpenBox, () => ({
    outcome: support.supported && readSettings().enabled ? controller.press() : "no-window",
  }));

  // With no project window left the box goes too, so it never keeps DAEX open.
  const onWindowCreated = (_event: Electron.Event, win: BrowserWindow): void => {
    win.once("closed", () => setImmediate(() => controller.projectWindowsChanged()));
  };
  app.on("browser-window-created", onWindowCreated);

  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    app.removeListener("browser-window-created", onWindowCreated);
    hotkey.dispose();
    relay.dispose();
    controller.dispose();
  };
  app.once("will-quit", dispose);
  return { dispose };
}

function readSubmit(input: unknown): QuickPromptSubmit | null {
  if (!input || typeof input !== "object") return null;
  const record = input as { target?: unknown; text?: unknown; files?: unknown };
  const target = record.target && typeof record.target === "object" && (record.target as { kind?: unknown }).kind === "cto"
    ? { kind: "cto" as const }
    : null;
  if (!target) return null;
  const text = typeof record.text === "string" ? record.text.slice(0, MAX_TEXT_CHARS) : "";
  const files: QuickPromptFile[] = [];
  if (Array.isArray(record.files)) {
    for (const raw of record.files.slice(0, QUICK_PROMPT_MAX_FILES)) {
      if (!raw || typeof raw !== "object") continue;
      const file = raw as Partial<QuickPromptFile>;
      if (typeof file.name !== "string" || typeof file.dataBase64 !== "string") continue;
      // Base64 is four characters for every three bytes.
      if (file.dataBase64.length > Math.ceil(LEGACY_MAX_CHAT_ATTACHMENT_BYTES / 3) * 4 + 8) continue;
      files.push({
        name: file.name.slice(0, 200),
        mimeType: typeof file.mimeType === "string" ? file.mimeType.slice(0, 120) : "",
        dataBase64: file.dataBase64,
        size: typeof file.size === "number" && Number.isFinite(file.size) ? file.size : 0,
      });
    }
  }
  if (!text.trim() && files.length === 0) return null;
  return { target, text, files };
}

function readOpenRef(input: unknown): QuickPromptOpenRef {
  const record = input && typeof input === "object" ? input as { sessionId?: unknown } : {};
  return {
    target: { kind: "cto" },
    sessionId: typeof record.sessionId === "string" && record.sessionId.trim() ? record.sessionId.trim() : null,
  };
}

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

/** The picked files, read here so the box never gets a path; too many or too large are named, not read. */
function readPickedFiles(filePaths: readonly string[]): { files: QuickPromptFile[]; refused: string | null } {
  const files: QuickPromptFile[] = [];
  let refused: string | null = null;
  for (const filePath of filePaths) {
    if (files.length >= QUICK_PROMPT_MAX_FILES) {
      refused = `Only ${QUICK_PROMPT_MAX_FILES} files can go with one message.`;
      break;
    }
    const name = path.basename(filePath);
    try {
      const size = fs.statSync(filePath).size;
      if (size > LEGACY_MAX_CHAT_ATTACHMENT_BYTES) {
        refused = `${name} is larger than 10 MB.`;
        continue;
      }
      const data = fs.readFileSync(filePath);
      files.push({
        name,
        mimeType: MIME_BY_EXTENSION[path.extname(name).toLowerCase()] ?? "",
        dataBase64: data.toString("base64"),
        size,
      });
    } catch {
      refused = `${name} couldn't be read.`;
    }
  }
  return { files, refused };
}
