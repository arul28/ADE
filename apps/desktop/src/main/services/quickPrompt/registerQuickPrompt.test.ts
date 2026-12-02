import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC } from "../../../shared/ipc";
import type { QuickPromptStatus } from "../../../shared/quickPrompt";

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
    popupUrl: () => `${RENDERER_URL}#/quick-prompt`,
    popupWebPreferences: () => ({}),
    projectWindows: () => [projectWindow as never],
    target: () => ({ ownerWindowId: projectWindow.id, key: "local:/repo", project: null, binding: null }),
    bindPopupSession: () => {},
    releasePopupSession: () => {},
    windowForOpen: () => projectWindow as never,
    bringForward: () => {},
  });
  const setSettings = (patch: unknown) =>
    electron.handlers.get(IPC.quickPromptSetSettings)!(settingsEvent, patch) as QuickPromptStatus;
  return { projectWindow, setSettings };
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

  // The pop-up's channels answer its current page only: never a project
  // window, never the page of a pop-up that was closed and made again. An
  // open it asks for goes to the project window, pin and all.
  it("takes opens from the pop-up's current page only, and hands them to the project window", async () => {
    const { projectWindow } = start({ enabled: true, accelerator: KEY });
    const open = { kind: "chat", sessionId: "chat-1", laneId: "lane-1", pin: null, projectKey: "local:/repo" };
    const openFrom = (senderId: number) =>
      Promise.resolve().then(() => electron.handlers.get(IPC.quickPromptPopupOpenInMain)!({ sender: { id: senderId } }, open));
    const opened = () => projectWindow.webContents.sent.filter(([channel]) => channel === IPC.quickPromptOpenInWindow);

    await expect(openFrom(projectWindow.webContents.id)).rejects.toThrow();

    electron.shortcuts.get(KEY)!();
    const firstPopup = electron.FakeBrowserWindow.made.at(-1)!;
    expect(firstPopup).not.toBe(projectWindow);
    await expect(openFrom(firstPopup.webContents.id)).resolves.toEqual({ ok: true });
    expect(opened()).toEqual([[IPC.quickPromptOpenInWindow, open]]);

    firstPopup.destroy();
    electron.shortcuts.get(KEY)!();
    const secondPopup = electron.FakeBrowserWindow.made.at(-1)!;
    expect(secondPopup).not.toBe(firstPopup);
    await expect(openFrom(firstPopup.webContents.id)).rejects.toThrow();
    await expect(openFrom(secondPopup.webContents.id)).resolves.toEqual({ ok: true });
    expect(opened()).toHaveLength(2);
  });
});
