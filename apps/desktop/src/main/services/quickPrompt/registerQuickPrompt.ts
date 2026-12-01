import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, screen, webContents, type IpcMainInvokeEvent } from "electron";
import { IPC } from "../../../shared/ipc";
import {
  QUICK_PROMPT_BOX_MAX_HEIGHT,
  QUICK_PROMPT_BOX_MIN_HEIGHT,
  QUICK_PROMPT_BOX_WIDTH,
  QUICK_PROMPT_CHECK_MS,
  QUICK_PROMPT_COPY,
  QUICK_PROMPT_ERROR_KINDS,
  QUICK_PROMPT_MAX_FILES,
  QUICK_PROMPT_MAX_TEXT_CHARS,
  QUICK_PROMPT_SUGGESTED_ACCELERATOR,
  keyboardPlatformOf,
  quickPromptKeyState,
  quickPromptSupport,
  sanitizeQuickPromptSettings,
  type QuickPromptBoxHideReason,
  type QuickPromptContext,
  type QuickPromptError,
  type QuickPromptFile,
  type QuickPromptHostAnswer,
  type QuickPromptHostRequest,
  type QuickPromptOpenRef,
  type QuickPromptResult,
  type QuickPromptSentTo,
  type QuickPromptSettings,
  type QuickPromptStatus,
  type QuickPromptSubmit,
} from "../../../shared/quickPrompt";
import { acceleratorShapeRefusal } from "../../../shared/globalAccelerator";
import { QUICK_PROMPT_ROUTE_HASH } from "../../../shared/quickPromptRoute";
import { LEGACY_MAX_CHAT_ATTACHMENT_BYTES } from "../../../shared/chatAttachmentLimits";
import type { Logger } from "../logging/logger";
import { readGlobalStateForUpdate, writeGlobalState } from "../state/globalState";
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
/** The longest send id kept (the chat send ledger's own cap). */
const MAX_SEND_ID_CHARS = 128;

/**
 * The quick prompt in main: the person's setting, the key, the box window, and
 * the relay to the project window that sends. Off until the person turns it
 * on: no key is registered, no window exists, nothing is pushed to any window
 * and no file is read for it (the setting comes from main's launch read and is
 * kept in memory; a change writes through).
 */
export function registerQuickPrompt(args: {
  logger: Logger;
  globalStatePath: string;
  /** `quickPrompt` from the state file main read at launch. */
  savedSettings: unknown;
  rendererUrl: () => string;
  /** DAEX's project windows, live, never the box (`projectWindows.ts`). */
  projectWindows: () => BrowserWindow[];
  lastFocusedProjectWindowId: () => number | null;
  /**
   * Whether this window's project in front is the one with this key
   * (`QuickPromptContext.projectKey`). Only a preference for where a send
   * goes: the host itself refuses a message for another project.
   */
  windowShowsProject: (win: BrowserWindow, projectKey: string) => boolean;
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

  let settings: QuickPromptSettings = sanitizeQuickPromptSettings(args.savedSettings, platform);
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
      url: `${args.rendererUrl()}${QUICK_PROMPT_ROUTE_HASH}`,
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

  const status = (): QuickPromptStatus => {
    const held = hotkey.state();
    return {
      platform,
      support,
      settings,
      suggestedAccelerator: QUICK_PROMPT_SUGGESTED_ACCELERATOR[platform],
      keyState: quickPromptKeyState({ supported: support.supported, settings, registered: held.registered, refused: held.refused }),
      activeAccelerator: held.registered,
      refusedAccelerator: held.refused,
    };
  };

  const sendStatus = (win: BrowserWindow, next: QuickPromptStatus): void => {
    try {
      if (!win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(IPC.quickPromptStatusChanged, next);
    } catch {
      // A closing window has nothing to show it in.
    }
  };
  const broadcastStatus = (next: QuickPromptStatus): void => {
    for (const win of args.projectWindows()) sendStatus(win, next);
  };

  // ── Project windows, watched only while the quick prompt is on: the box
  // goes with the last one, and each page learns the key's state when it
  // loads (the preload keeps the last push, so the banner asks nothing).
  const watchedWindows = new WeakSet<BrowserWindow>();
  const watchProjectWindow = (win: BrowserWindow): void => {
    if (watchedWindows.has(win) || win.isDestroyed()) return;
    watchedWindows.add(win);
    win.once("closed", () => setImmediate(() => controller.projectWindowsChanged()));
    win.webContents.on("did-finish-load", () => {
      if (settings.enabled) sendStatus(win, status());
    });
  };
  const onWindowCreated = (_event: Electron.Event, win: BrowserWindow): void => {
    if (!settings.enabled) return;
    // Main marks a project window right after it is made, so look once the
    // current task is done.
    setImmediate(() => {
      if (args.projectWindows().includes(win)) watchProjectWindow(win);
    });
  };
  app.on("browser-window-created", onWindowCreated);

  // Register at launch only when the person turned it on.
  if (settings.enabled && support.supported) {
    hotkey.apply(settings);
    for (const win of args.projectWindows()) watchProjectWindow(win);
    // Windows already loaded hear it now; one still loading hears it on load.
    broadcastStatus(status());
  }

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
  const hostWindow = (projectKey?: string): BrowserWindow | null => {
    const all = args.projectWindows().filter((win) => !win.webContents.isDestroyed());
    // A send goes through a window showing its project when one does (else the
    // window used last, which refuses it as another project's).
    const showing = projectKey ? all.filter((win) => args.windowShowsProject(win, projectKey)) : [];
    const live = showing.length ? showing : all;
    const focused = BrowserWindow.getFocusedWindow();
    return pickCaptureGestureWindow({
      liveWindows: live,
      focused: focused && live.includes(focused) ? focused : null,
      lastFocusedId: args.lastFocusedProjectWindowId(),
    });
  };

  const noWindow: QuickPromptError = { kind: "no-window", message: QUICK_PROMPT_COPY.noProject, action: "open-daex" };
  /**
   * A request that never reached a window did nothing: not sent. One whose
   * window went away or stopped answering may have gone out, even as a steer
   * (main can't know), so the box can't say it didn't, and won't send it again.
   */
  const submitFailure = (outcome: Extract<QuickPromptRelayOutcome, { ok: false }>): QuickPromptError =>
    outcome.reason === "not-delivered"
      ? noWindow
      : { kind: outcome.reason, message: QUICK_PROMPT_COPY.unconfirmedLocked, action: "open-cto", steerAttempted: true };

  // ── IPC: Settings and the banner (DAEX's own windows).
  const trustedHandle = createTrustedIpcHandle(logger);
  trustedHandle(IPC.quickPromptGetStatus, () => status());
  trustedHandle(IPC.quickPromptSetSettings, (_event, input: unknown) => {
    const patch = input && typeof input === "object" ? input as { enabled?: unknown; accelerator?: unknown } : {};
    let accelerator = settings.accelerator;
    if (typeof patch.accelerator === "string") {
      const trimmed = patch.accelerator.trim();
      // Main holds the key to the same shape rules the recorder does.
      const refusal = acceleratorShapeRefusal(trimmed, platform);
      if (refusal) throw new Error(refusal);
      accelerator = trimmed;
    } else if (patch.accelerator === null) {
      accelerator = null;
    }
    const enabled = typeof patch.enabled === "boolean" ? patch.enabled : settings.enabled;
    const next: QuickPromptSettings = { enabled: enabled && accelerator != null, accelerator };
    const previous = settings;
    const held = support.supported ? hotkey.apply(next) : hotkey.state();
    // Saved only once the OS took the key: after a refusal the old key stays
    // the saved one, so it still works after a restart.
    const taken = !support.supported || !next.enabled || held.registered === next.accelerator;
    if (taken) {
      try {
        writeSettings(next);
      } catch (error) {
        if (support.supported) hotkey.apply(previous);
        throw error;
      }
      settings = next;
    }
    if (!settings.enabled) controller.dispose();
    else for (const win of args.projectWindows()) watchProjectWindow(win);
    const result = status();
    broadcastStatus(result);
    return result;
  });
  trustedHandle(IPC.quickPromptSetCheckMode, (event, input: unknown) => {
    const on = Boolean(input && typeof input === "object" && (input as { on?: unknown }).on === true);
    checkMode = on ? { webContentsId: event.sender.id, until: Date.now() + QUICK_PROMPT_CHECK_MS } : null;
    return { listening: on };
  });
  trustedHandle(IPC.quickPromptHostAnswer, (event, input: unknown) => {
    const record = input && typeof input === "object" ? input as { requestId?: unknown; answer?: unknown } : {};
    const answer = readHostAnswer(record.answer);
    if (typeof record.requestId !== "string" || !answer) return { accepted: false };
    return { accepted: relay.answer(event.sender.id, record.requestId, answer) };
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
    if (outcome.ok && outcome.answer.kind === "context") return outcome.answer.context;
    if (!outcome.ok && outcome.reason === "not-delivered") return { ok: false, error: noWindow };
    return { ok: false, error: { kind: "context-failed", message: QUICK_PROMPT_COPY.contextFailed } };
  });

  boxOnly(IPC.quickPromptBoxSubmit, (event, input: unknown) => {
    const read = readSubmit(input);
    const requestId = randomUUID();
    const boxId = event.sender.id;
    const reply = (result: QuickPromptResult) => {
      const contents = webContents.fromId(boxId);
      if (contents && !contents.isDestroyed()) contents.send(IPC.quickPromptBoxResult, { requestId, result });
    };
    if (!read.ok) {
      reply({ ok: false, error: read.error });
      return { requestId };
    }
    const host = hostWindow(read.submit.projectKey);
    if (!host) {
      reply({ ok: false, error: noWindow });
      return { requestId };
    }
    void relay.request(host.webContents.id, { kind: "submit", submit: read.submit }, SUBMIT_TIMEOUT_MS).then((outcome) => {
      if (!outcome.ok) reply({ ok: false, error: submitFailure(outcome) });
      else if (outcome.answer.kind === "submit") reply(outcome.answer.result);
      else reply({ ok: false, error: { kind: "send-unconfirmed", message: QUICK_PROMPT_COPY.unconfirmedLocked, action: "open-cto", steerAttempted: true } });
    });
    return { requestId };
  });

  boxOnly(IPC.quickPromptBoxOpen, async (_event, input: unknown) => {
    const ref = readOpenRef(input);
    // A window showing the message's project, so its CTO is the one opened.
    const host = hostWindow(ref.projectKey ?? undefined);
    controller.hide("open");
    if (!host) return { ok: false };
    args.bringForward(host);
    const outcome = await relay.request(host.webContents.id, { kind: "open", open: ref }, OPEN_TIMEOUT_MS);
    return { ok: outcome.ok && outcome.answer.kind === "open" && outcome.answer.ok };
  });

  boxOnly(IPC.quickPromptBoxPickFiles, async (event) => {
    const box = BrowserWindow.fromWebContents(event.sender);
    if (!box) return { files: [], refused: null };
    // The file dialog takes the keyboard; that is not the person leaving the box.
    controller.holdOpen(event.sender.id, true);
    try {
      const picked = await dialog.showOpenDialog(box, {
        title: "Attach files",
        properties: ["openFile", "multiSelections"],
      });
      if (picked.canceled) return { files: [], refused: null };
      return await readPickedFiles(picked.filePaths);
    } finally {
      controller.holdOpen(event.sender.id, false);
      if (!box.isDestroyed()) box.focus();
    }
  });

  ipcMain.on(IPC.quickPromptBoxHide, (event, reason: unknown) => {
    if (!fromBox(event, IPC.quickPromptBoxHide)) return;
    controller.hide(readHideReason(reason));
  });
  ipcMain.on(IPC.quickPromptBoxFit, (event, height: unknown) => {
    if (!fromBox(event, IPC.quickPromptBoxFit) || typeof height !== "number" || !Number.isFinite(height)) return;
    controller.setHeight(Math.round(Math.min(QUICK_PROMPT_BOX_MAX_HEIGHT, Math.max(QUICK_PROMPT_BOX_MIN_HEIGHT, height))));
  });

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

/*
 * The host's answers, checked field for field against their types in
 * `shared/quickPrompt.ts`: every required field present, of its type, and a
 * name or id that means a real value is not empty or blank.
 */
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object";
const isFilled = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const isNameOrNull = (value: unknown): boolean => value === null || typeof value === "string";
const ERROR_KINDS: ReadonlySet<string> = new Set(QUICK_PROMPT_ERROR_KINDS);
const ERROR_ACTIONS: ReadonlySet<unknown> = new Set(["open-daex", "open-cto", "retry"]);

/** `QuickPromptSentTo`: the CTO home and chat a send went to. */
function isSentTo(value: unknown): boolean {
  return isObject(value) && isFilled(value.homeKey) && isFilled(value.sessionId) && isNameOrNull(value.machineName);
}

/** `QuickPromptError`: a known kind, a sentence, and its optional fields of their types. */
function isHostError(value: unknown): boolean {
  return isObject(value)
    && typeof value.kind === "string" && ERROR_KINDS.has(value.kind)
    && isFilled(value.message)
    && (value.action === undefined || ERROR_ACTIONS.has(value.action))
    && (value.steerAttempted === undefined || value.steerAttempted === true)
    && (value.sentTo === undefined || isSentTo(value.sentTo));
}

/** `QuickPromptSent`: the CTO target, the chat, the project, and the home's name or null. */
function isHostSent(value: unknown): boolean {
  return isObject(value)
    && isObject(value.target) && value.target.kind === "cto"
    && isFilled(value.sessionId)
    && isFilled(value.projectName)
    && isNameOrNull(value.machineName);
}

/** `QuickPromptResult`: a "sent" (`QuickPromptSent`), or a failure the box can show. */
function isHostResult(value: unknown): boolean {
  if (!isObject(value)) return false;
  if (value.ok === true) return isHostSent(value.sent);
  return value.ok === false && isHostError(value.error);
}

/** `QuickPromptContext`: a project with its name, key and the CTO home's name or null, or a failure. */
function isHostContext(value: unknown): boolean {
  if (!isObject(value)) return false;
  if (value.ok === true) {
    return isFilled(value.projectName) && isFilled(value.projectKey) && isNameOrNull(value.ctoMachineName);
  }
  return value.ok === false && isHostError(value.error);
}

/**
 * A host's answer, only when it carries the payload its kind and `ok` need. A
 * malformed answer settles nothing: its request ends by its window or its
 * timeout, and a submit that ends that way is "couldn't confirm" and locked
 * (never "sent", never sent again as it is).
 */
function readHostAnswer(value: unknown): QuickPromptHostAnswer | null {
  if (!isObject(value)) return null;
  switch (value.kind) {
    case "submit":
      return isHostResult(value.result) ? value as QuickPromptHostAnswer : null;
    case "context":
      return isHostContext(value.context) ? value as QuickPromptHostAnswer : null;
    case "open":
      return typeof value.ok === "boolean" ? value as QuickPromptHostAnswer : null;
    default:
      return null;
  }
}

function readHideReason(value: unknown): QuickPromptBoxHideReason {
  return value === "sent-timeout" ? "sent-timeout" : "escape";
}

type ReadSubmit = { ok: true; submit: QuickPromptSubmit } | { ok: false; error: QuickPromptError };

function readSubmit(input: unknown): ReadSubmit {
  const empty: ReadSubmit = { ok: false, error: { kind: "send-failed", message: QUICK_PROMPT_COPY.writeFirst } };
  if (!input || typeof input !== "object") return empty;
  const record = input as { target?: unknown; text?: unknown; files?: unknown; clientSendId?: unknown; projectKey?: unknown; sentTo?: unknown };
  const target = record.target && typeof record.target === "object" && (record.target as { kind?: unknown }).kind === "cto"
    ? { kind: "cto" as const }
    : null;
  // The project the box showed; without it there is nothing to bind the send to.
  const projectKey = typeof record.projectKey === "string" ? record.projectKey : "";
  if (!target || !projectKey) return empty;
  const text = typeof record.text === "string" ? record.text : "";
  // Refused, never cut: a cut message would be reported as sent.
  if (text.length > QUICK_PROMPT_MAX_TEXT_CHARS) return { ok: false, error: { kind: "too-long", message: QUICK_PROMPT_COPY.tooLong } };
  // Every file the person added goes, or nothing does: never the text without them.
  const files: QuickPromptFile[] = [];
  const rawFiles: unknown[] = Array.isArray(record.files) ? record.files : [];
  if (rawFiles.length > QUICK_PROMPT_MAX_FILES) {
    return { ok: false, error: { kind: "attachment-failed", message: QUICK_PROMPT_COPY.tooManyFiles } };
  }
  for (const raw of rawFiles) {
    const file = raw && typeof raw === "object" ? raw as Partial<QuickPromptFile> : null;
    if (!file || typeof file.name !== "string" || typeof file.dataBase64 !== "string") {
      return { ok: false, error: { kind: "attachment-failed", message: QUICK_PROMPT_COPY.filesUnreadable } };
    }
    // Base64 is four characters for every three bytes.
    if (file.dataBase64.length > Math.ceil(LEGACY_MAX_CHAT_ATTACHMENT_BYTES / 3) * 4 + 8) {
      return { ok: false, error: { kind: "attachment-failed", message: QUICK_PROMPT_COPY.fileTooLarge(file.name, LEGACY_MAX_CHAT_ATTACHMENT_BYTES) } };
    }
    files.push({
      name: file.name.slice(0, 200),
      mimeType: typeof file.mimeType === "string" ? file.mimeType.slice(0, 120) : "",
      dataBase64: file.dataBase64,
      size: typeof file.size === "number" && Number.isFinite(file.size) ? file.size : 0,
    });
  }
  if (!text.trim() && files.length === 0) return empty;
  // The box makes one id per message; a box that sent none gets a fresh one (no retry can match it).
  const sentId = typeof record.clientSendId === "string" ? record.clientSendId.trim().slice(0, MAX_SEND_ID_CHARS) : "";
  // A retry's first destination; a malformed one refuses the retry rather than send it unbound.
  if (record.sentTo !== undefined && record.sentTo !== null && !isSentTo(record.sentTo)) return empty;
  const sentTo = record.sentTo ? record.sentTo as QuickPromptSentTo : null;
  return { ok: true, submit: { target, text, files, clientSendId: sentId || randomUUID(), projectKey, sentTo } };
}

function readOpenRef(input: unknown): QuickPromptOpenRef {
  const record = input && typeof input === "object" ? input as { sessionId?: unknown; projectKey?: unknown } : {};
  return {
    target: { kind: "cto" },
    sessionId: typeof record.sessionId === "string" && record.sessionId.trim() ? record.sessionId.trim() : null,
    projectKey: typeof record.projectKey === "string" && record.projectKey ? record.projectKey : null,
  };
}

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

/** Opening a FIFO waits for a writer; non-blocking, it opens at once (and is then refused). Windows has no such flag. */
const OPEN_READ_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0);

/**
 * One picked file, read off main's thread and never past the limit. Anything
 * but a regular file is refused before it is opened (and again once open, in
 * case the path changed between). At most its size plus one byte is read, so
 * a file that grew after the size check is refused, never cut.
 */
async function readPickedFile(filePath: string, limit: number): Promise<{ file: QuickPromptFile } | { refused: string }> {
  const name = path.basename(filePath);
  let handle: fs.promises.FileHandle | null = null;
  try {
    const before = await fs.promises.stat(filePath);
    if (!before.isFile()) return { refused: QUICK_PROMPT_COPY.notAFile(name) };
    if (before.size > limit) return { refused: QUICK_PROMPT_COPY.fileTooLarge(name, limit) };
    handle = await fs.promises.open(filePath, OPEN_READ_FLAGS);
    const stat = await handle.stat();
    if (!stat.isFile()) return { refused: QUICK_PROMPT_COPY.notAFile(name) };
    if (stat.size > limit) return { refused: QUICK_PROMPT_COPY.fileTooLarge(name, limit) };
    const buffer = Buffer.alloc(stat.size + 1);
    let read = 0;
    while (read < buffer.length) {
      const { bytesRead } = await handle.read(buffer, read, buffer.length - read, read);
      if (bytesRead === 0) break;
      read += bytesRead;
    }
    // More than its size said: it grew while being read.
    if (read > stat.size) return { refused: QUICK_PROMPT_COPY.fileUnreadable(name) };
    return {
      file: {
        name,
        mimeType: MIME_BY_EXTENSION[path.extname(name).toLowerCase()] ?? "",
        dataBase64: buffer.subarray(0, read).toString("base64"),
        size: read,
      },
    };
  } catch {
    return { refused: QUICK_PROMPT_COPY.fileUnreadable(name) };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/** The picked files, read here so the box never gets a path; too many or too large are named, not read. */
async function readPickedFiles(filePaths: readonly string[]): Promise<{ files: QuickPromptFile[]; refused: string | null }> {
  const files: QuickPromptFile[] = [];
  let refused: string | null = null;
  for (const filePath of filePaths) {
    if (files.length >= QUICK_PROMPT_MAX_FILES) {
      refused = QUICK_PROMPT_COPY.tooManyFiles;
      break;
    }
    const outcome = await readPickedFile(filePath, LEGACY_MAX_CHAT_ATTACHMENT_BYTES);
    if ("file" in outcome) files.push(outcome.file);
    else refused = outcome.refused;
  }
  return { files, refused };
}
