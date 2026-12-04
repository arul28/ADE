import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC } from "../../../shared/ipc";
import type { QuickPromptStatus } from "../../../shared/quickPrompt";
import type { OpenProjectBinding } from "../../../shared/types";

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
    events = new Map<string, () => void>();
    constructor() { contentsById.set(this.id, this); }
    send(channel: string, payload?: unknown) { this.sent.push([channel, payload]); }
    isDestroyed() { return false; }
    isLoading() { return false; }
    on(event: string, cb: () => void) { this.events.set(event, cb); return this; }
    once(event: string, cb: () => void) { this.events.set(event, cb); return this; }
    setWindowOpenHandler() {}
    focus() {}
    getOSProcessId() { return 1; }
  }
  class FakeBrowserWindow {
    static made: FakeBrowserWindow[] = [];
    static nextWindowId = 1;
    id = FakeBrowserWindow.nextWindowId++;
    webContents = new FakeContents();
    visible = false;
    destroyed = false;
    events = new Map<string, () => void>();
    constructor() { FakeBrowserWindow.made.push(this); }
    on(event: string, cb: () => void) { this.events.set(event, cb); return this; }
    once(event: string, cb: () => void) { this.events.set(event, cb); return this; }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setMenuBarVisibility() {}
    setBounds() {}
    setIgnoreMouseEvents() {}
    show() { this.visible = true; }
    showInactive() { this.visible = true; }
    hide() { this.visible = false; }
    focus() {}
    isVisible() { return this.visible; }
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
  app: { on: () => {}, once: () => {}, removeListener: () => {}, isHidden: () => false, isPackaged: false },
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
const { createProjectWindowOpener } = await import("./projectWindowOpener");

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

/** A project on another machine, as main binds a window to it. */
const REMOTE_BINDING: OpenProjectBinding = {
  kind: "remote",
  key: "remote:target-studio:/Users/me/repo-b",
  targetId: "target-studio",
  runtimeName: "Mac Studio",
  projectId: "project-b",
  rootPath: "/Users/me/repo-b",
  displayName: "repo-b",
};

/** Two project windows: one on a local project, one on a project on another machine. */
function start(saved: { enabled: boolean; accelerator: string | null }) {
  fs.writeFileSync(statePath, JSON.stringify({ quickPrompt: saved }));
  const localWindow = new electron.FakeBrowserWindow();
  const remoteWindow = new electron.FakeBrowserWindow();
  const windows = {
    owner: localWindow as InstanceType<typeof electron.FakeBrowserWindow> | null,
    broughtForward: [] as unknown[],
  };
  // Keyed as main keys a project window: its binding's key.
  const windowTarget = (win: unknown) => (win === remoteWindow
    ? { ownerWindowId: remoteWindow.id, key: REMOTE_BINDING.key, project: null, binding: REMOTE_BINDING }
    : { ownerWindowId: localWindow.id, key: "local:/Users/me/repo-a", project: null, binding: null });
  registered = registerQuickPrompt({
    logger,
    globalStatePath: statePath,
    savedSettings: saved,
    mayBeOnByDefault: false,
    popupUrl: () => `${RENDERER_URL}#/quick-prompt`,
    popupWebPreferences: () => ({}),
    projectWindows: () => [localWindow as never, remoteWindow as never],
    ownerWindow: () => windows.owner as never,
    windowTarget,
    bindPopupSession: () => {},
    releasePopupSession: () => {},
    opener: createProjectWindowOpener({
      projectWindows: () => [localWindow as never, remoteWindow as never],
      ownerWindow: () => windows.owner as never,
      windowKey: (win) => windowTarget(win).key,
      bringForward: (win) => { windows.broughtForward.push(win); },
    }),
    notch: { notch: () => null, send: () => {}, setQuickPromptOn: () => {}, onLost: () => {} },
    openProjectWindow: () => {},
  });
  const setSettings = (patch: unknown) =>
    electron.handlers.get(IPC.quickPromptSetSettings)!(settingsEvent, patch) as QuickPromptStatus;
  return { localWindow, remoteWindow, windows, setSettings };
}

const realPlatform = process.platform;

beforeEach(() => {
  // The quick prompt is macOS and Windows only; CI runs on Linux.
  Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
  vi.stubEnv("VITE_DEV_SERVER_URL", "http://localhost:5199");
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-quick-prompt-"));
  statePath = path.join(dir, "ade-state.json");
  electron.handlers.clear();
  electron.shortcuts.clear();
  electron.takenByOthers.clear();
});

afterEach(() => {
  registered?.dispose();
  registered = null;
  Object.defineProperty(process, "platform", { value: realPlatform, configurable: true });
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

  // The pop-up's channels answer its current page only: never a project
  // window, never the page of a pop-up that was closed and made again. A chat
  // it opens goes to the window showing the press's project, by the key main
  // gave the page with the show, with the chat's own pin; never without one.
  // An open no window can take leaves the pop-up on screen to say so.
  it("hands a chat open from the pop-up's current page to the press's project window, pin and all", async () => {
    const { localWindow, remoteWindow, windows } = start({ enabled: true, accelerator: KEY });
    const send = (channel: string, senderId: number, input?: unknown) =>
      Promise.resolve().then(() => electron.handlers.get(channel)!({ sender: { id: senderId } }, input));
    const openedIn = (win: InstanceType<typeof electron.FakeBrowserWindow>) =>
      win.webContents.sent.filter(([channel]) => channel === IPC.quickPromptOpenInWindow).map(([, open]) => open);

    // The press is in the window on the other machine's project.
    windows.owner = remoteWindow;
    electron.shortcuts.get(KEY)!();
    const popup = electron.FakeBrowserWindow.made.at(-1)!;
    await send(IPC.quickPromptPopupListening, popup.webContents.id);
    const show = popup.webContents.sent.find(([channel]) => channel === IPC.quickPromptPopupShow)?.[1] as { seq: number; projectKey: string | null };
    expect(show.projectKey).toBe(REMOTE_BINDING.key);
    await send(IPC.quickPromptPopupReady, popup.webContents.id, { seq: show.seq, zoomFactor: 1 });
    expect(popup.isVisible()).toBe(true);

    // The person is back in the other window by the time they press Open.
    windows.owner = localWindow;
    const open = { kind: "chat", sessionId: "chat-1", laneId: "lane-1", pin: REMOTE_BINDING, projectKey: show.projectKey };
    await expect(send(IPC.quickPromptPopupOpenInMain, localWindow.webContents.id, open)).rejects.toThrow();
    await expect(send(IPC.quickPromptPopupOpenInMain, popup.webContents.id, { ...open, pin: null })).resolves.toEqual({ ok: false });
    await expect(send(IPC.quickPromptPopupOpenInMain, popup.webContents.id, { ...open, pin: { kind: "remote", key: REMOTE_BINDING.key } })).resolves.toEqual({ ok: false });
    // No window shows the project and none is in use: refused, the pop-up stays up.
    windows.owner = null;
    await expect(send(IPC.quickPromptPopupOpenInMain, popup.webContents.id, { ...open, projectKey: "local:/Users/me/gone" })).resolves.toEqual({ ok: false });
    expect(popup.isVisible()).toBe(true);
    expect(windows.broughtForward).toEqual([]);

    windows.owner = localWindow;
    await expect(send(IPC.quickPromptPopupOpenInMain, popup.webContents.id, open)).resolves.toEqual({ ok: true });
    expect(popup.isVisible()).toBe(false);
    expect(windows.broughtForward).toEqual([remoteWindow]);
    expect(openedIn(remoteWindow)).toEqual([{ ...open, pin: expect.objectContaining(REMOTE_BINDING), project: null }]);
    expect(openedIn(localWindow)).toEqual([]);

    popup.destroy();
    electron.shortcuts.get(KEY)!();
    const nextPopup = electron.FakeBrowserWindow.made.at(-1)!;
    expect(nextPopup).not.toBe(popup);
    await expect(send(IPC.quickPromptPopupOpenInMain, popup.webContents.id, open)).rejects.toThrow();
  });
});
