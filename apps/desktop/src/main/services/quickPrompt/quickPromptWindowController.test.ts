import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createQuickPromptWindowController,
  QUICK_PROMPT_IDLE_DESTROY_MS,
  type QuickPromptBoxEvents,
  type QuickPromptHideReason,
} from "./quickPromptWindowController";
import { createQuickPromptBoxWindow } from "./quickPromptWindow";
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
  const made: Array<{
    id: number;
    events: QuickPromptBoxEvents;
    visible: boolean;
    destroyed: boolean;
    hides: Array<{ returnFocus: boolean }>;
  }> = [];
  return {
    made,
    create: (events: QuickPromptBoxEvents) => {
      const box = { id: nextId++, events, visible: false, destroyed: false, hides: [] as Array<{ returnFocus: boolean }> };
      made.push(box);
      return {
        webContentsId: box.id,
        isDestroyed: () => box.destroyed,
        show: () => { box.visible = true; },
        hide: (options: { returnFocus: boolean }) => { box.visible = false; box.hides.push(options); },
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

    // Hidden for the full window: the window and its renderer go, no timer stays.
    controller.hide("escape");
    vi.advanceTimersByTime(QUICK_PROMPT_IDLE_DESTROY_MS);
    expect(boxes.made[0]!.destroyed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    // The next press starts cold.
    controller.press();
    expect(boxes.made).toHaveLength(2);
  });

  it("does not hide on the blur its own file dialog causes", () => {
    const { controller, boxes } = harness();
    controller.press();
    boxes.made[0]!.events.onReady();
    controller.holdOpen(100, true);
    boxes.made[0]!.events.onBlur();
    expect(boxes.made[0]!.visible).toBe(true);
    controller.holdOpen(100, false);
    boxes.made[0]!.events.onBlur();
    expect(boxes.made[0]!.visible).toBe(false);
  });

  // A box that went away with its file dialog up must not leave the next box
  // unable to hide when the person clicks away.
  it("hides the next box on a blur after a box died with its file dialog up", () => {
    const { controller, boxes } = harness();
    controller.press();
    boxes.made[0]!.events.onReady();
    controller.holdOpen(100, true);
    boxes.made[0]!.events.onGone();

    controller.press();
    boxes.made[1]!.events.onReady();
    boxes.made[1]!.events.onBlur();
    expect(boxes.made[1]!.visible).toBe(false);
    // The dead box's dialog closing later changes nothing for the new one.
    controller.holdOpen(100, false);
    expect(controller.ownsWebContents(101)).toBe(true);
  });

  // On a Mac, a hide may hand the keyboard back to the app in use by hiding
  // DAEX (`app.hide()`). Only a hide the person asked for may: a click into a
  // DAEX window or "Open in DAEX" would otherwise hide all of DAEX.
  it.each<[QuickPromptHideReason, boolean]>([
    ["escape", true],
    ["toggle", true],
    ["sent-timeout", true],
    ["blur", false],
    ["open", false],
  ])("a %s hide may hand focus back: %s", (reason, returnFocus) => {
    const { controller, boxes } = harness();
    controller.press();
    boxes.made[0]!.events.onReady();
    if (reason === "toggle") controller.press();
    else if (reason === "blur") boxes.made[0]!.events.onBlur();
    else controller.hide(reason);
    expect(boxes.made[0]!.hides).toEqual([{ returnFocus }]);
  });

  it("never hands focus back for a box that never showed (the key pressed again before it painted)", () => {
    const { controller, boxes } = harness();
    controller.press();
    expect(controller.press()).toBe("hidden");
    boxes.made[0]!.events.onReady();
    expect(boxes.made[0]!.visible).toBe(false);
    expect(boxes.made[0]!.hides).toEqual([]);
  });

  // Something else may show the box (a second launch focusing "a window"):
  // the controller takes it as shown, so Escape and a click away still work.
  it("takes a box shown behind its back as shown", () => {
    const { controller, boxes, shownTo } = harness();
    controller.press();
    boxes.made[0]!.events.onReady();
    controller.hide("escape");
    boxes.made[0]!.visible = true;
    boxes.made[0]!.events.onShown();
    expect(shownTo).toEqual([100, 100]);
    boxes.made[0]!.events.onBlur();
    expect(boxes.made[0]!.visible).toBe(false);
    // The idle clock it was on is gone; the blur started a fresh one.
    expect(vi.getTimerCount()).toBe(1);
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
    controller.hide("escape");

    projectWindows.count = 0;
    controller.projectWindowsChanged();
    expect(boxes.made[0]!.destroyed).toBe(true);
    expect(controller.ownsWebContents(100)).toBe(false);
    // No timer is left behind to touch a destroyed window.
    expect(vi.getTimerCount()).toBe(0);
  });

  // The box's page gets no terminal output however many terminals run.
  it("sends the real box window no terminal output", () => {
    createQuickPromptBoxWindow({
      preloadPath: "quickPrompt.cjs",
      url: "file:///renderer/index.html#/quick-prompt",
      height: 160,
      logger: { info: () => {}, warn: () => {} },
      events: { onReady: () => {}, onBlur: () => {}, onShown: () => {}, onGone: () => {} },
    });
    const box = electron.FakeBrowserWindow.instances.at(-1)!;
    expect(shouldSendPtyDataToWebContents(box.webContents as never, "pty-1")).toBe(false);
  });

  // Only the box's current page may use the box's channels: a box that died
  // and was made again answers to its new page only.
  it("forgets a box whose renderer died, and a press makes a new one that only its own page owns", () => {
    const { controller, boxes } = harness();
    controller.press();
    boxes.made[0]!.events.onReady();
    boxes.made[0]!.events.onGone();
    expect(controller.ownsWebContents(100)).toBe(false);
    controller.press();
    expect(boxes.made).toHaveLength(2);
    expect(controller.ownsWebContents(100)).toBe(false);
    expect(controller.ownsWebContents(101)).toBe(true);
  });
});
