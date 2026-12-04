import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultNotchSettings, type NotchDeskEvent } from "../../../shared/notch";
import { createNotchPeeks, NOTCH_BANNER_HOLD_MS, notchChatSubject } from "./notchPeeks";

const done: NotchDeskEvent = {
  kind: "done",
  sessionId: "chat-1",
  entry: "chat-1:done:1",
  title: "Fix the build",
  detail: "",
  lane: null,
  laneColor: null,
  insertions: null,
  deletions: null,
  toolType: null,
  machine: null,
  open: { kind: "route", route: "/work", projectKey: null },
  projectIds: [],
  machineKey: null,
};

function start() {
  const state = { away: false, notch: true, muted: false, account: "user-1", peeks: [] as string[], banners: 0, summaryBanners: 0 };
  const peeks = createNotchPeeks({
    now: () => Date.now(),
    settings: () => defaultNotchSettings(true),
    daexInFront: () => false,
    away: () => state.away,
    account: () => state.account,
    allow: () => (state.muted ? "quiet" : "show"),
    draw: (peek) => {
      if (state.notch) state.peeks.push(peek.id);
      return state.notch;
    },
    avatar: () => null,
    open: () => {},
    summaryBanner: () => { state.summaryBanners += 1; },
  });
  return {
    state,
    report: (windowId = 1, entry = done.entry) => peeks.report({ entered: [{ ...done, entry }], left: [] }, windowId),
    lose: () => peeks.lost(),
    appear: () => peeks.peekEvent({ type: "shown", ids: [state.peeks.at(-1)!] }),
    banner: () => peeks.holdBanner(notchChatSubject("chat-1", "done"), () => { state.banners += 1; }),
    drop: () => peeks.peekEvent({ type: "dropped", id: state.peeks.at(-1)!, reason: "quiet" }),
    wait: (ms: number) => vi.advanceTimersByTime(ms),
  };
}

type Rig = ReturnType<typeof start>;

function comeBack(rig: Rig, meanwhile: () => void = () => {}): void {
  rig.state.away = true;
  rig.banner();
  rig.report();
  rig.wait(60_000);
  meanwhile();
  rig.state.away = false;
  rig.wait(5_000);
}

describe("createNotchPeeks", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  // The banner and the windows' report come from two processes, in any order.
  it.each<[string, (rig: Rig) => void, { peeks: number; banners: number; summaryBanners: number }]>([
    ["the notch takes it", (r) => { r.banner(); r.wait(1_000); r.report(); r.report(2); }, { peeks: 1, banners: 0, summaryBanners: 0 }],
    ["no window reports it", (r) => { r.banner(); }, { peeks: 0, banners: 1, summaryBanners: 0 }],
    ["the report comes after the banner", (r) => { r.banner(); r.wait(NOTCH_BANNER_HOLD_MS); r.report(); }, { peeks: 0, banners: 1, summaryBanners: 0 }],
    ["the Mac drops the peek while the banner waits", (r) => { r.banner(); r.report(); r.drop(); }, { peeks: 1, banners: 1, summaryBanners: 0 }],
    ["the Mac drops the peek after the banner gave way", (r) => { r.banner(); r.report(); r.wait(NOTCH_BANNER_HOLD_MS); r.drop(); }, { peeks: 1, banners: 1, summaryBanners: 0 }],
    ["the notch goes before a peek nobody saw gives way to the chat's next one", (r) => {
      r.banner();
      r.report();
      r.wait(NOTCH_BANNER_HOLD_MS);
      r.state.notch = false;
      r.report(1, "chat-1:done:2");
    }, { peeks: 1, banners: 1, summaryBanners: 0 }],
    ["none when the chat was muted before the Mac dropped its peek", (r) => {
      r.banner();
      r.report();
      r.wait(NOTCH_BANNER_HOLD_MS);
      r.state.muted = true;
      r.drop();
    }, { peeks: 1, banners: 0, summaryBanners: 0 }],
    ["none when another account signed in before the Mac dropped its peek", (r) => {
      r.banner();
      r.report();
      r.wait(NOTCH_BANNER_HOLD_MS);
      r.state.account = "user-2";
      r.drop();
    }, { peeks: 1, banners: 0, summaryBanners: 0 }],
    ["one for each turn of a chat that finishes twice", (r) => { r.banner(); r.report(); r.report(2); r.wait(5_000); r.banner(); r.report(); r.report(2); }, { peeks: 2, banners: 0, summaryBanners: 0 }],
    ["the notch helper crashed before the peek showed", (r) => { r.banner(); r.report(); r.lose(); }, { peeks: 1, banners: 1, summaryBanners: 0 }],
    ["the notch helper crashed with the peek on screen", (r) => { r.banner(); r.report(); r.appear(); r.wait(NOTCH_BANNER_HOLD_MS); r.lose(); }, { peeks: 1, banners: 0, summaryBanners: 0 }],
    ["the lid closed with the peek on screen", (r) => { r.banner(); r.report(); r.appear(); r.wait(NOTCH_BANNER_HOLD_MS); r.drop(); }, { peeks: 1, banners: 0, summaryBanners: 0 }],
    ["back from an absence", (r) => { comeBack(r); }, { peeks: 1, banners: 0, summaryBanners: 0 }],
    ["the Mac drops the summary of an absence", (r) => { comeBack(r); r.drop(); }, { peeks: 1, banners: 0, summaryBanners: 1 }],
    ["the lid closed during the absence", (r) => { comeBack(r, () => { r.state.notch = false; }); }, { peeks: 0, banners: 0, summaryBanners: 1 }],
    ["none for a chat muted during the absence", (r) => { comeBack(r, () => { r.state.muted = true; }); }, { peeks: 0, banners: 0, summaryBanners: 0 }],
  ])("shows one alert for an event: %s", (_name, play, expected) => {
    const rig = start();
    play(rig);
    rig.wait(NOTCH_BANNER_HOLD_MS * 2);
    expect({ peeks: rig.state.peeks.length, banners: rig.state.banners, summaryBanners: rig.state.summaryBanners }).toEqual(expected);
  });
});
