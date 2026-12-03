import { describe, expect, it, vi } from "vitest";
import type { BuiltInBrowserEmulationState } from "../../../shared/types/builtInBrowser";
import { normalizeBuiltInBrowserRemoteViewport } from "../../../shared/builtInBrowserEmulation";
import { createRemoteViewport } from "./builtInBrowserRemoteViewport";
import type { BrowserTabState } from "./builtInBrowserService";

/*
  Phone size is applied over awaited CDP calls, and the watch, the desktop and
  the tab can all move during those awaits. These are the races where the
  tab could be left at phone size with nobody watching, lose a size someone
  else set, or get state recorded against a tab that already closed.
*/

const PHONE = { width: 390, height: 700, deviceScaleFactor: 3 };
const DESKTOP = { width: 1_200, height: 760, deviceScaleFactor: 2, mobile: false };
const PRESET = { presetId: "iphone-17", label: "iPhone 17", width: 402, height: 874 } as BuiltInBrowserEmulationState;

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function setup(options: { onScreen?: () => boolean } = {}) {
  let destroyed = false;
  const tab = {
    id: "tab-1",
    emulation: null,
    webContents: { isDestroyed: () => destroyed },
    debuggerHolds: new Set<string>(),
    recording: null,
    recordingStarting: false,
    devToolsMode: null,
    handoff: null,
  } as unknown as BrowserTabState;
  let watched = true;
  // Each CDP send waits for the test to let it land.
  const sends: Array<{ next: BuiltInBrowserEmulationState | null; land: () => void }> = [];
  const viewport = createRemoteViewport({
    logger: () => null,
    tabById: (tabId) => (tabId === tab.id && !destroyed ? tab : null),
    isWatched: () => watched,
    ...(options.onScreen ? { isTabOnScreen: options.onScreen } : {}),
    acquireDebuggerHold: async (target, owner) => { target.debuggerHolds.add(owner); },
    releaseDebuggerHold: (target, owner) => { target.debuggerHolds.delete(owner); },
    sendEmulationCommands: (_target, next) => {
      const gate = deferred();
      sends.push({ next, land: gate.resolve });
      return gate.promise;
    },
    reapplyTabEmulation: vi.fn(),
    onLayoutChanged: () => {},
  });
  /** Lets every queued CDP send land, in order, until the tab is idle. */
  const settle = async (): Promise<void> => {
    for (let round = 0; round < 20; round += 1) {
      await new Promise((done) => setImmediate(done));
      const next = sends.shift();
      if (next) next.land();
    }
  };
  return {
    tab,
    viewport,
    sends,
    settle,
    endWatch: () => { watched = false; viewport.end(tab.id); },
    close: () => { destroyed = true; viewport.forget(tab.id); },
  };
}

describe("remote viewport (phone size)", () => {
  it("comes off when the watch lapses while the first apply is on its way", async () => {
    const { tab, viewport, sends, settle, endWatch } = setup();
    viewport.sync(tab, PHONE);
    await new Promise((done) => setImmediate(done));
    expect(sends.map((send) => send.next?.width)).toEqual([390]);
    endWatch();
    await settle();
    expect(tab.emulation).toBeNull();
    expect(tab.debuggerHolds.has("emulation")).toBe(false);
  });

  it("keeps a size someone set while phone size was coming off", async () => {
    const { tab, viewport, sends, settle, endWatch } = setup();
    viewport.sync(tab, PHONE);
    await settle();
    expect(tab.emulation?.width).toBe(390);
    endWatch();
    await new Promise((done) => setImmediate(done));
    expect(sends.map((send) => send.next)).toEqual([null]);
    // The toolbar's device control lands during the clear's await.
    tab.debuggerHolds.add("emulation");
    tab.emulation = PRESET;
    await settle();
    expect(tab.emulation).toBe(PRESET);
    expect(tab.debuggerHolds.has("emulation")).toBe(true);
  });

  it("records nothing against a tab that closed during the apply", async () => {
    const { tab, viewport, sends, settle, close } = setup();
    viewport.sync(tab, PHONE);
    await new Promise((done) => setImmediate(done));
    expect(sends).toHaveLength(1);
    close();
    await settle();
    expect(tab.emulation).toBeNull();
  });

  it("is off once release resolves, before a recording or DevTools takes the tab", async () => {
    const { tab, viewport, settle } = setup();
    viewport.sync(tab, PHONE);
    await settle();
    expect(tab.emulation?.width).toBe(390);
    tab.recordingStarting = true;
    const released = viewport.release(tab);
    await settle();
    await released;
    expect(tab.emulation).toBeNull();
    expect(tab.debuggerHolds.has("emulation")).toBe(false);
    // A read while the recording starts does not put it back.
    expect(viewport.sync(tab, PHONE)).toMatchObject({ viewportApplied: false });
  });
});

describe("remote viewport (desktop or web viewer)", () => {
  it.each([
    {
      name: "a desktop viewer keeps desktop bounds and its flag",
      input: { width: 3_000, height: 1_800, deviceScaleFactor: 2, mobile: false },
      expected: { width: 3_000, height: 1_800, deviceScaleFactor: 2, mobile: false },
    },
    {
      name: "a desktop viewer is clamped to a 4K screen and scale 1–3",
      input: { width: 9_000, height: 9_000, deviceScaleFactor: 8, mobile: false },
      expected: { width: 3_840, height: 2_160, deviceScaleFactor: 3, mobile: false },
    },
    {
      name: "a desktop viewer with no scale is scale 1",
      input: { width: 800, height: 600, mobile: false },
      expected: { width: 800, height: 600, deviceScaleFactor: 1, mobile: false },
    },
    {
      name: "an older phone (no flag) stays a phone, clamped to tablet bounds",
      input: { width: 3_000, height: 1_800, deviceScaleFactor: 2 },
      expected: { width: 1_366, height: 1_800, deviceScaleFactor: 2 },
    },
    { name: "too small to lay out is none", input: { width: 200, height: 600, mobile: false }, expected: null },
  ])("normalizes: $name", ({ input, expected }) => {
    expect(normalizeBuiltInBrowserRemoteViewport(input)).toEqual(expected);
  });

  it("lays the page out at the viewer's size as a desktop page: no touch, the desktop's own user agent", async () => {
    const { tab, viewport, sends, settle } = setup();
    expect(viewport.sync(tab, DESKTOP)).toMatchObject({ viewportNote: null });
    await new Promise((done) => setImmediate(done));
    expect(sends[0]?.next).toMatchObject({ width: 1_200, height: 760, mobile: false, hasTouch: false, userAgent: null });
    await settle();
    expect(tab.emulation).toMatchObject({ label: "Remote view · 1200×760", mobile: false });
    expect(viewport.sync(tab, DESKTOP)).toEqual({ viewportApplied: true, viewportNote: null });
  });

  it("switches between a phone viewer and a desktop viewer of the same size", async () => {
    const { tab, viewport, sends, settle } = setup();
    const size = { width: 800, height: 900, deviceScaleFactor: 2 };
    viewport.sync(tab, size);
    await settle();
    expect(tab.emulation).toMatchObject({ mobile: true, hasTouch: true });
    viewport.sync(tab, { ...size, mobile: false });
    await new Promise((done) => setImmediate(done));
    expect(sends.at(-1)?.next).toMatchObject({ mobile: false, hasTouch: false, userAgent: null });
    await settle();
    expect(tab.emulation).toMatchObject({ mobile: false, hasTouch: false, userAgent: null });
  });

  it("yields to the person at the desktop the moment the tab is on screen there", async () => {
    let onScreen = false;
    const { tab, viewport, settle } = setup({ onScreen: () => onScreen });
    viewport.sync(tab, DESKTOP);
    await settle();
    expect(tab.emulation?.width).toBe(1_200);
    onScreen = true;
    expect(viewport.sync(tab, DESKTOP)).toMatchObject({ viewportApplied: false, viewportNote: expect.stringContaining("desktop") });
    await settle();
    expect(tab.emulation).toBeNull();
  });
});

