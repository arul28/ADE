import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC } from "../../../shared/ipc";
import type { QuickPromptResult, QuickPromptStatus } from "../../../shared/quickPrompt";

/**
 * The quick prompt's main half through its real IPC handlers. Electron is
 * faked at its boundary: `ipcMain`, `globalShortcut` (with keys another app
 * holds), windows and their pages.
 */
const electron = vi.hoisted(() => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const shortcuts = new Map<string, () => void>();
  const takenByOthers = new Set<string>();
  const contentsById = new Map<number, { id: number; send: (channel: string, payload?: unknown) => void }>();
  let nextId = 500;
  class FakeContents {
    id = nextId++;
    sent: Array<[string, unknown]> = [];
    constructor() { contentsById.set(this.id, this); }
    send(channel: string, payload?: unknown) { this.sent.push([channel, payload]); }
    isDestroyed() { return false; }
    isLoading() { return false; }
    on() { return this; }
    once() { return this; }
    setWindowOpenHandler() {}
    focus() {}
    getOSProcessId() { return 1; }
  }
  class FakeBrowserWindow {
    static made: FakeBrowserWindow[] = [];
    webContents = new FakeContents();
    destroyed = false;
    events = new Map<string, () => void>();
    constructor() { FakeBrowserWindow.made.push(this); }
    on(event: string, cb: () => void) { this.events.set(event, cb); return this; }
    once(event: string, cb: () => void) { this.events.set(event, cb); return this; }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    loadURL() { return Promise.resolve(); }
    isDestroyed() { return this.destroyed; }
    destroy() {
      this.destroyed = true;
      this.events.get("closed")?.();
    }
    static getFocusedWindow() { return null; }
    static fromWebContents() { return { isDestroyed: () => false }; }
  }
  return { handlers, shortcuts, takenByOthers, contentsById, FakeBrowserWindow };
});

vi.mock("electron", () => ({
  app: { on: () => {}, once: () => {}, removeListener: () => {}, hide: () => {}, isPackaged: false },
  BrowserWindow: electron.FakeBrowserWindow,
  dialog: {},
  globalShortcut: {
    register: (accelerator: string, handler: () => void) => {
      if (electron.takenByOthers.has(accelerator)) return false;
      electron.shortcuts.set(accelerator, handler);
      return true;
    },
    unregister: (accelerator: string) => { electron.shortcuts.delete(accelerator); },
  },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => electron.handlers.set(channel, fn),
    on: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => electron.handlers.set(channel, fn),
  },
  screen: {
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1200, height: 800 } }),
  },
  webContents: { fromId: (id: number) => electron.contentsById.get(id) ?? null },
}));

const { registerQuickPrompt } = await import("./registerQuickPrompt");

const RENDERER_URL = "http://localhost:5199/";
const KEY = "Control+Shift+F8";
const OTHER_KEY = "Control+Shift+F9";
/** Settings, in a DAEX window. */
const settingsEvent = { sender: { id: 1, isDestroyed: () => false, getURL: () => RENDERER_URL }, senderFrame: { url: RENDERER_URL } };
const logger = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as never;

let dir = "";
let statePath = "";
let registered: { dispose: () => void } | null = null;

function savedQuickPrompt(): unknown {
  return (JSON.parse(fs.readFileSync(statePath, "utf8")) as { quickPrompt?: unknown }).quickPrompt;
}

function start(saved: { enabled: boolean; accelerator: string | null }) {
  fs.writeFileSync(statePath, JSON.stringify({ quickPrompt: saved }));
  const projectWindow = new electron.FakeBrowserWindow();
  registered = registerQuickPrompt({
    logger,
    globalStatePath: statePath,
    savedSettings: saved,
    rendererUrl: () => RENDERER_URL,
    projectWindows: () => [projectWindow as never],
    lastFocusedProjectWindowId: () => null,
    windowShowsProject: () => true,
    bringForward: () => {},
  });
  const setSettings = (patch: unknown) =>
    electron.handlers.get(IPC.quickPromptSetSettings)!(settingsEvent, patch) as QuickPromptStatus;
  const submitFrom = (senderId: number) => electron.handlers.get(IPC.quickPromptBoxSubmit)!({ sender: { id: senderId } }, {});
  return { projectWindow, setSettings, submitFrom };
}

beforeEach(() => {
  vi.stubEnv("VITE_DEV_SERVER_URL", "http://localhost:5199");
  vi.stubEnv("XDG_SESSION_TYPE", "x11");
  vi.stubEnv("WAYLAND_DISPLAY", "");
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-quick-prompt-"));
  statePath = path.join(dir, "ade-state.json");
  electron.handlers.clear();
  electron.shortcuts.clear();
  electron.takenByOthers.clear();
});

afterEach(() => {
  registered?.dispose();
  registered = null;
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("registerQuickPrompt", () => {
  // A refused change keeps the key that works, in the OS and on disk, so it
  // still works after a restart.
  it("saves a new key only once the OS took it", () => {
    const { setSettings } = start({ enabled: true, accelerator: KEY });
    expect([...electron.shortcuts.keys()]).toEqual([KEY]);

    electron.takenByOthers.add(OTHER_KEY);
    const refused = setSettings({ accelerator: OTHER_KEY });
    expect(refused).toMatchObject({ keyState: "taken", activeAccelerator: KEY, refusedAccelerator: OTHER_KEY });
    expect([...electron.shortcuts.keys()]).toEqual([KEY]);
    expect(savedQuickPrompt()).toEqual({ enabled: true, accelerator: KEY });

    electron.takenByOthers.clear();
    expect(setSettings({ accelerator: OTHER_KEY })).toMatchObject({ keyState: "ready", activeAccelerator: OTHER_KEY });
    expect(savedQuickPrompt()).toEqual({ enabled: true, accelerator: OTHER_KEY });
  });

  // Main holds the key to the same shape rules as the recorder, whatever the
  // window sends: a bare Escape would take the Mac desktop takeover's key.
  it("refuses a key of the wrong shape from Settings, and saves and registers nothing", () => {
    const { setSettings } = start({ enabled: false, accelerator: null });
    expect(() => setSettings({ enabled: true, accelerator: "Escape" })).toThrow();
    expect([...electron.shortcuts.keys()]).toEqual([]);
    expect(savedQuickPrompt()).toEqual({ enabled: false, accelerator: null });
  });

  // The box's channels answer its current page only: never a project window,
  // never a page of a box that was closed and made again.
  // What reaches a full-auto CTO: never the text without a file the person
  // added, and never a "sent" the host did not fully report.
  it("refuses a message that would lose a file, and settles a send only on a complete answer", async () => {
    const { projectWindow } = start({ enabled: true, accelerator: KEY });
    electron.shortcuts.get(KEY)!();
    const box = electron.FakeBrowserWindow.made.at(-1)!;
    const submit = (input: unknown) => electron.handlers.get(IPC.quickPromptBoxSubmit)!({ sender: { id: box.webContents.id } }, input);
    const results = () => box.webContents.sent
      .filter(([channel]) => channel === IPC.quickPromptBoxResult)
      .map(([, payload]) => (payload as { result: QuickPromptResult }).result);
    const hostRequests = () => projectWindow.webContents.sent.filter(([channel]) => channel === IPC.quickPromptHostRequest);
    const message = { target: { kind: "cto" }, text: "Why is CI red?", clientSendId: "send-1", projectKey: "/repo" };

    submit({ ...message, files: [{ name: "shot.png" }] });
    expect(results()).toMatchObject([{ ok: false, error: { kind: "attachment-failed" } }]);
    expect(hostRequests()).toEqual([]);

    submit({ ...message, files: [] });
    const request = hostRequests()[0]![1] as { requestId: string };
    const hostEvent = {
      sender: { id: projectWindow.webContents.id, isDestroyed: () => false, getURL: () => RENDERER_URL },
      senderFrame: { url: RENDERER_URL },
    };
    const answer = (payload: unknown) =>
      electron.handlers.get(IPC.quickPromptHostAnswer)!(hostEvent, { requestId: request.requestId, answer: payload });
    expect(answer({ kind: "submit", result: { ok: true } })).toEqual({ accepted: false });
    expect(answer({ kind: "submit", result: { ok: false } })).toEqual({ accepted: false });
    const sent = { target: { kind: "cto" }, sessionId: "cto-session", projectName: "ADE", machineName: null };
    expect(answer({ kind: "submit", result: { ok: true, sent } })).toEqual({ accepted: true });
    await new Promise((resolve) => setImmediate(resolve));
    expect(results()).toEqual([expect.objectContaining({ ok: false }), { ok: true, sent }]);
  });

  // A "sent" settles only when it is a whole `QuickPromptSent`: the box clears
  // the draft and names the project and chat from it.
  const SENT = { target: { kind: "cto" }, sessionId: "cto-session", projectName: "ADE", machineName: null };
  it.each<[string, unknown]>([
    ["an empty session id", { ...SENT, sessionId: "" }],
    ["a blank project name", { ...SENT, projectName: "   " }],
    ["no target", { sessionId: SENT.sessionId, projectName: SENT.projectName, machineName: null }],
    ["another target kind", { ...SENT, target: { kind: "chat" } }],
    ["a machine name that is not a string or null", { ...SENT, machineName: 42 }],
  ])("does not settle a send whose \"sent\" has %s", async (_name, sent) => {
    const { projectWindow } = start({ enabled: true, accelerator: KEY });
    electron.shortcuts.get(KEY)!();
    const box = electron.FakeBrowserWindow.made.at(-1)!;
    electron.handlers.get(IPC.quickPromptBoxSubmit)!(
      { sender: { id: box.webContents.id } },
      { target: { kind: "cto" }, text: "Why is CI red?", files: [], clientSendId: "send-1", projectKey: "/repo" },
    );
    const request = projectWindow.webContents.sent.find(([channel]) => channel === IPC.quickPromptHostRequest)![1] as { requestId: string };
    const hostEvent = {
      sender: { id: projectWindow.webContents.id, isDestroyed: () => false, getURL: () => RENDERER_URL },
      senderFrame: { url: RENDERER_URL },
    };
    const answer = (payload: unknown) =>
      electron.handlers.get(IPC.quickPromptHostAnswer)!(hostEvent, { requestId: request.requestId, answer: payload });
    expect(answer({ kind: "submit", result: { ok: true, sent } })).toEqual({ accepted: false });
    expect(answer({ kind: "submit", result: { ok: true, sent: SENT } })).toEqual({ accepted: true });
  });

  it("answers the box's channels from the box's current page only", async () => {
    const { projectWindow, submitFrom } = start({ enabled: true, accelerator: KEY });
    expect(() => submitFrom(projectWindow.webContents.id)).toThrow();

    electron.shortcuts.get(KEY)!();
    const firstBox = electron.FakeBrowserWindow.made.at(-1)!;
    expect(firstBox).not.toBe(projectWindow);
    expect(submitFrom(firstBox.webContents.id)).toMatchObject({ requestId: expect.any(String) });
    expect(() => submitFrom(projectWindow.webContents.id)).toThrow();

    firstBox.destroy();
    electron.shortcuts.get(KEY)!();
    const secondBox = electron.FakeBrowserWindow.made.at(-1)!;
    expect(secondBox).not.toBe(firstBox);
    expect(() => submitFrom(firstBox.webContents.id)).toThrow();
    expect(submitFrom(secondBox.webContents.id)).toMatchObject({ requestId: expect.any(String) });
  });
});
