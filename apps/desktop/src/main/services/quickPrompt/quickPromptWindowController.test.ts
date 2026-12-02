import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createQuickPromptWindowController,
  QUICK_PROMPT_IDLE_DESTROY_MS,
  QUICK_PROMPT_READY_TIMEOUT_MS,
  quickPromptPopupBounds,
  type QuickPromptPopupEvents,
  type QuickPromptTarget,
} from "./quickPromptWindowController";

type Target = QuickPromptTarget<string, string>;

/** A stand-in for the Electron window: what was done to it, and its events. */
function fakePopups() {
  let nextId = 100;
  const made: Array<{
    id: number;
    events: QuickPromptPopupEvents;
    visible: boolean;
    destroyed: boolean;
    hides: Array<{ opening: boolean }>;
  }> = [];
  return {
    made,
    create: (_target: Target, events: QuickPromptPopupEvents) => {
      const popup = { id: nextId++, events, visible: false, destroyed: false, hides: [] as Array<{ opening: boolean }> };
      made.push(popup);
      return {
        webContentsId: popup.id,
        isDestroyed: () => popup.destroyed,
        send: () => {},
        show: () => { popup.visible = true; },
        hide: (options: { opening: boolean }) => { popup.visible = false; popup.hides.push(options); },
        destroy: () => { popup.destroyed = true; popup.visible = false; },
      };
    },
  };
}

function harness(options: { windows?: number; target?: Target } = {}) {
  const popups = fakePopups();
  const state = { windows: options.windows ?? 1, target: options.target ?? { ownerWindowId: 1, key: "local:/a", project: "/a", binding: null } };
  const shows: Array<{ id: number; seq: number; projectKey: string | null }> = [];
  const binds: Array<string | null> = [];
  const controller = createQuickPromptWindowController<string, string>({
    create: popups.create,
    bind: (_handle, target) => binds.push(target.key),
    sendShow: (handle, show) => shows.push({ id: handle.webContentsId, ...show }),
    sendHidden: () => {},
    target: () => state.target,
    placement: () => ({ x: 0, y: 0, width: 720, height: 740 }),
    projectWindowCount: () => state.windows,
    setTimer: (callback, ms) => setTimeout(callback, ms),
    clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    now: () => Date.now(),
  });
  return { controller, popups, shows, binds, state };
}

describe("quick prompt pop-up controller", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  // No empty window flashes: it shows only when its page says this show's box painted.
  it("makes nothing before the first press, and shows only on the ready of the current show", () => {
    const { controller, popups, shows } = harness();
    expect(popups.made).toHaveLength(0);

    expect(controller.press()).toBe("opening");
    expect(popups.made).toHaveLength(1);
    expect(shows).toHaveLength(0);
    popups.made[0]!.events.onLoaded();
    expect(shows).toEqual([{ id: 100, seq: 1, projectKey: "local:/a" }]);

    controller.ready(100, 0, 1.1);
    controller.ready(7, 1, 1.1);
    expect(popups.made[0]!.visible).toBe(false);
    controller.ready(100, 1, 1.1);
    expect(popups.made[0]!.visible).toBe(true);

    expect(controller.press()).toBe("hidden");
    expect(popups.made[0]!.visible).toBe(false);
  });

  it("shows a page that never answers after the ready timeout, so the key never looks dead", () => {
    const { controller, popups } = harness();
    controller.press();
    popups.made[0]!.events.onLoaded();
    vi.advanceTimersByTime(QUICK_PROMPT_READY_TIMEOUT_MS);
    expect(popups.made[0]!.visible).toBe(true);
  });

  it("reuses the hidden pop-up while warm, and destroys it after ten idle minutes with no timer left", () => {
    const { controller, popups, shows } = harness();
    controller.press();
    popups.made[0]!.events.onLoaded();
    controller.ready(100, 1, 1.1);
    popups.made[0]!.events.onBlur();
    expect(popups.made[0]!.visible).toBe(false);

    vi.advanceTimersByTime(QUICK_PROMPT_IDLE_DESTROY_MS - 1_000);
    expect(controller.press()).toBe("opening");
    expect(popups.made).toHaveLength(1);
    expect(shows.at(-1)).toMatchObject({ id: 100, seq: 2 });
    controller.ready(100, 2, 1.1);
    vi.advanceTimersByTime(QUICK_PROMPT_IDLE_DESTROY_MS * 2);
    expect(popups.made[0]!.destroyed).toBe(false);

    controller.hide("escape");
    vi.advanceTimersByTime(QUICK_PROMPT_IDLE_DESTROY_MS);
    expect(popups.made[0]!.destroyed).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    controller.press();
    expect(popups.made).toHaveLength(2);
  });

  // A chat still starting in a hidden pop-up must not die with its renderer.
  it("keeps a hidden pop-up with a launch under way past the idle time", () => {
    const { controller, popups } = harness();
    controller.press();
    popups.made[0]!.events.onLoaded();
    controller.ready(100, 1, 1.1);
    controller.setBusy(100, true);
    controller.hide("sent-timeout");
    vi.advanceTimersByTime(QUICK_PROMPT_IDLE_DESTROY_MS * 3);
    expect(popups.made[0]!.destroyed).toBe(false);
    controller.setBusy(100, false);
    vi.advanceTimersByTime(QUICK_PROMPT_IDLE_DESTROY_MS);
    expect(popups.made[0]!.destroyed).toBe(true);
  });

  // The pop-up starts the chat in the project the person is in at the press.
  it("binds the warm pop-up again when the press names another project", () => {
    const { controller, popups, shows, binds, state } = harness();
    controller.press();
    popups.made[0]!.events.onLoaded();
    controller.ready(100, 1, 1.1);
    controller.hide("escape");

    controller.press();
    controller.ready(100, 2, 1.1);
    controller.hide("escape");
    expect(binds).toEqual([]);

    state.target = { ownerWindowId: 2, key: "remote:b", project: "/b", binding: "b" };
    controller.press();
    expect(binds).toEqual(["remote:b"]);
    expect(shows.at(-1)).toMatchObject({ seq: 3, projectKey: "remote:b" });
  });

  it.each<["blur" | "other-window"]>([["blur"], ["other-window"]])(
    "does not hide on a %s its own file dialog causes, and does after",
    (cause) => {
      const { controller, popups } = harness();
      controller.press();
      popups.made[0]!.events.onLoaded();
      controller.ready(100, 1, 1.1);
      const away = () => (cause === "blur" ? popups.made[0]!.events.onBlur() : controller.otherWindowFocused());
      controller.holdOpen(100, true);
      away();
      expect(popups.made[0]!.visible).toBe(true);
      controller.holdOpen(100, false);
      away();
      expect(popups.made[0]!.visible).toBe(false);
    },
  );

  // "Open" brings a project window forward; every other hide leaves the person in their app.
  it.each<["escape" | "sent-timeout" | "open", boolean]>([
    ["escape", false],
    ["sent-timeout", false],
    ["open", true],
  ])("a %s hide opens a project window: %s", (reason, opening) => {
    const { controller, popups } = harness();
    controller.press();
    popups.made[0]!.events.onLoaded();
    controller.ready(100, 1, 1.1);
    controller.hide(reason);
    expect(popups.made[0]!.hides).toEqual([{ opening }]);
  });

  // The pop-up is never a project window: it can never keep DAEX running.
  it("makes no pop-up without a project window, and goes away with the last one", () => {
    const { controller, popups, state } = harness({ windows: 0 });
    expect(controller.press()).toBe("no-window");
    expect(popups.made).toHaveLength(0);

    state.windows = 1;
    controller.press();
    popups.made[0]!.events.onLoaded();
    controller.ready(100, 1, 1.1);
    controller.hide("escape");

    state.windows = 0;
    controller.projectWindowsChanged();
    expect(popups.made[0]!.destroyed).toBe(true);
    expect(controller.ownsWebContents(100)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  // Only the pop-up's current page may use its channels.
  it("forgets a pop-up whose renderer died, and only the new page owns the channels", () => {
    const { controller, popups } = harness();
    controller.press();
    popups.made[0]!.events.onLoaded();
    controller.ready(100, 1, 1.1);
    controller.holdOpen(100, true);
    popups.made[0]!.events.onGone();
    expect(controller.ownsWebContents(100)).toBe(false);

    controller.press();
    popups.made[1]!.events.onLoaded();
    controller.ready(101, 2, 1.1);
    expect(controller.ownsWebContents(101)).toBe(true);
    // The dead page's hold does not stop the new one hiding on a click away.
    popups.made[1]!.events.onBlur();
    expect(popups.made[1]!.visible).toBe(false);
  });

  it.each([
    [1, { x: 340, y: 180, width: 720, height: 740 }],
    [2, { x: 0, y: 0, width: 1400, height: 1080 }],
  ])("places the pop-up on the work area at zoom %s, never larger than it", (factor, bounds) => {
    expect(quickPromptPopupBounds({ x: 0, y: 0, width: 1400, height: 1080 }, { width: 720, height: 740 }, factor)).toEqual(bounds);
  });
});
