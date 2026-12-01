import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createQuickPromptWindowController,
  QUICK_PROMPT_IDLE_DESTROY_MS,
  type QuickPromptBoxEvents,
} from "./quickPromptWindowController";
import { createQuickPromptBoxWindow, isQuickPromptWindow } from "./quickPromptWindow";
import { shouldSendPtyDataToWebContents } from "../pty/ptyDataSubscriptions";

const electron = vi.hoisted(() => {
  let nextId = 1;
  class FakeWebContents {
    id = nextId++;
    setWindowOpenHandler() {}
    on() { return this; }
    once() { return this; }
    focus() {}
    getOSProcessId() { return 4242; }
  }
  class FakeBrowserWindow {
    static instances: FakeBrowserWindow[] = [];
    constructor() { FakeBrowserWindow.instances.push(this); }
    webContents = new FakeWebContents();
    destroyed = false;
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    on() { return this; }
    once() { return this; }
    loadURL() { return Promise.resolve(); }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
    static getFocusedWindow() { return null; }
  }
  return { FakeBrowserWindow };
});

vi.mock("electron", () => ({
  app: { hide: () => {} },
  BrowserWindow: electron.FakeBrowserWindow,
}));

/** A stand-in for the Electron window: what was done to it, and its events. */
function fakeBoxes() {
  let nextId = 100;
  const made: Array<{ id: number; events: QuickPromptBoxEvents; visible: boolean; destroyed: boolean }> = [];
  return {
    made,
    create: (events: QuickPromptBoxEvents) => {
      const box = { id: nextId++, events, visible: false, destroyed: false };
      made.push(box);
      return {
        webContentsId: box.id,
        isDestroyed: () => box.destroyed,
        show: () => { box.visible = true; },
        hide: () => { box.visible = false; },
        resize: () => {},
        destroy: () => { box.destroyed = true; box.visible = false; },
      };
    },
  };
}

function harness(projectWindows = { count: 1 }) {
  const boxes = fakeBoxes();
  const shownTo: number[] = [];
  const controller = createQuickPromptWindowController({
    create: boxes.create,
    placement: (height) => ({ x: 0, y: 0, width: 620, height }),
    projectWindowCount: () => projectWindows.count,
    notifyShown: (id) => shownTo.push(id),
    setTimer: (callback, ms) => setTimeout(callback, ms),
    clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    now: () => Date.now(),
  });
  return { controller, boxes, shownTo, projectWindows };
}

describe("quick prompt window controller", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("makes nothing before the first press, shows once the page is ready, and hides on a second press", () => {
    const { controller, boxes, shownTo } = harness();
    expect(boxes.made).toHaveLength(0);

    expect(controller.press()).toBe("opening");
    expect(boxes.made).toHaveLength(1);
    expect(boxes.made[0]!.visible).toBe(false);

    boxes.made[0]!.events.onReady();
    expect(boxes.made[0]!.visible).toBe(true);
    expect(shownTo).toEqual([100]);
    expect(controller.ownsWebContents(100)).toBe(true);
    expect(controller.ownsWebContents(7)).toBe(false);

    expect(controller.press()).toBe("hidden");
    expect(boxes.made[0]!.visible).toBe(false);
  });

  it("reuses the hidden box while warm, and destroys it after ten minutes hidden", () => {
    const { controller, boxes } = harness();
    controller.press();
    boxes.made[0]!.events.onReady();
    boxes.made[0]!.events.onBlur();
    expect(boxes.made[0]!.visible).toBe(false);

    // Back within the idle window: the same window, shown, and its timer gone.
    vi.advanceTimersByTime(QUICK_PROMPT_IDLE_DESTROY_MS - 1_000);
    expect(controller.press()).toBe("shown");
    expect(boxes.made).toHaveLength(1);
    vi.advanceTimersByTime(QUICK_PROMPT_IDLE_DESTROY_MS * 2);
    expect(boxes.made[0]!.destroyed).toBe(false);

    // Hidden for the full window: the window and its renderer go.
    controller.hide();
    vi.advanceTimersByTime(QUICK_PROMPT_IDLE_DESTROY_MS);
    expect(boxes.made[0]!.destroyed).toBe(true);
    expect(controller.phase()).toBe("none");

    // The next press starts cold.
    controller.press();
    expect(boxes.made).toHaveLength(2);
  });

  it("does not hide on the blur its own file dialog causes", () => {
    const { controller, boxes } = harness();
    controller.press();
    boxes.made[0]!.events.onReady();
    controller.holdOpen(true);
    boxes.made[0]!.events.onBlur();
    expect(boxes.made[0]!.visible).toBe(true);
    controller.holdOpen(false);
    boxes.made[0]!.events.onBlur();
    expect(boxes.made[0]!.visible).toBe(false);
  });

  // The box is never a project window: with no project window left it goes
  // too, so it can never be the window that keeps DAEX running (or the reason
  // the last window's close does not quit).
  it("makes no box without a project window, and goes away with the last one", () => {
    const { controller, boxes, projectWindows } = harness({ count: 0 });
    expect(controller.press()).toBe("no-window");
    expect(boxes.made).toHaveLength(0);

    projectWindows.count = 1;
    controller.press();
    boxes.made[0]!.events.onReady();
    controller.hide();

    projectWindows.count = 0;
    controller.projectWindowsChanged();
    expect(boxes.made[0]!.destroyed).toBe(true);
    expect(controller.webContentsId()).toBeNull();
    // No timer is left behind to touch a destroyed window.
    expect(vi.getTimerCount()).toBe(0);
  });

  // `main.ts` leaves out of its project-window count (`adeWindows()`) and of
  // every broadcast each window this says is the box; the box's page gets no
  // terminal output however many terminals run.
  it("marks the real box window as not a project window and sends it no terminal output", () => {
    const events = { onReady: () => {}, onBlur: () => {}, onGone: () => {} };
    const projectWindow = new electron.FakeBrowserWindow();
    createQuickPromptBoxWindow({
      preloadPath: "quickPrompt.cjs",
      url: "file:///renderer/index.html#/quick-prompt",
      height: 160,
      logger: { info: () => {}, warn: () => {} },
      events,
    });
    const box = electron.FakeBrowserWindow.instances.at(-1)!;
    expect(box).not.toBe(projectWindow);
    expect(isQuickPromptWindow(box as never)).toBe(true);
    expect(isQuickPromptWindow(projectWindow as never)).toBe(false);
    expect(shouldSendPtyDataToWebContents(box.webContents as never, "pty-1")).toBe(false);
    expect(shouldSendPtyDataToWebContents(projectWindow.webContents as never, "pty-1")).toBe(true);
  });

  it("forgets a box whose renderer died, and a press makes a new one", () => {
    const { controller, boxes } = harness();
    controller.press();
    boxes.made[0]!.events.onReady();
    boxes.made[0]!.events.onGone();
    expect(controller.ownsWebContents(100)).toBe(false);
    controller.press();
    expect(boxes.made).toHaveLength(2);
  });
});
