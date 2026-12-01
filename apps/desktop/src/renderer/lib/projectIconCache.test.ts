/* @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdeAccountStatus } from "../../shared/types";

/**
 * The last icon seen for a project on another machine keeps its tab's logo
 * while that machine is offline, also after a restart. It is another
 * machine's data: saved for the signed-in account on desktop only, and gone
 * on a sign-out or another account.
 */

const ICON_A = "data:image/png;base64,AAAA";
const ICON_B = "data:image/png;base64,BBBB";
const STORAGE_KEY = "ade.remoteProjectIcons.v1";

function status(userId: string | null): AdeAccountStatus {
  return { signedIn: userId != null, userId, email: null, name: null, expiresAt: null, provider: null, imageUrl: null } as AdeAccountStatus;
}

async function launch(userId: string | null) {
  vi.resetModules();
  const { publishAccountStatus } = await import("./account");
  (await import("../state/accountScopedStorage")).accountScope();
  publishAccountStatus(status(userId));
  const cache = await import("./projectIconCache");
  return { ...cache, publishAccountStatus };
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  window.localStorage.clear();
  delete (window as unknown as { __adeWebClient?: boolean }).__adeWebClient;
});

describe("last-known remote project icons", () => {
  it("survive a restart under the same account on desktop, and not under another", async () => {
    const first = await launch("user-a");
    first.rememberRemoteProjectIcon(["repo:github.com/o/split", "remote:t:p"], ICON_A);
    expect(window.localStorage.getItem(STORAGE_KEY)).toContain(ICON_A);

    const again = await launch("user-a");
    expect(again.getLastKnownRemoteIcon(["repo:github.com/o/split"])).toBe(ICON_A);
    expect(again.getLastKnownRemoteIcon([null, "remote:t:p"])).toBe(ICON_A);

    const other = await launch("user-b");
    expect(other.getLastKnownRemoteIcon(["repo:github.com/o/split", "remote:t:p"])).toBeNull();
  });

  it("are never saved on the hosted web client", async () => {
    (window as unknown as { __adeWebClient?: boolean }).__adeWebClient = true;
    const web = await launch("user-a");
    web.rememberRemoteProjectIcon(["remote:t:p"], ICON_A);
    expect(web.getLastKnownRemoteIcon(["remote:t:p"])).toBe(ICON_A);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it.each([
    { name: "a sign-out", next: null },
    { name: "another account", next: "user-b" },
  ])("are dropped from memory and storage on $name", async ({ next }) => {
    const app = await launch("user-a");
    app.rememberRemoteProjectIcon(["remote:t:p"], ICON_A);
    app.publishAccountStatus(status(next));
    expect(app.getLastKnownRemoteIcon(["remote:t:p"])).toBeNull();
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("skip unsafe values, forget on request, and keep at most 24 entries", async () => {
    const app = await launch("user-a");
    app.rememberRemoteProjectIcon(["bad"], "javascript:alert(1)");
    app.rememberRemoteProjectIcon(["big"], `data:image/png;base64,${"A".repeat(40_000)}`);
    expect(app.getLastKnownRemoteIcon(["bad", "big"])).toBeNull();

    app.rememberRemoteProjectIcon(["k"], ICON_A);
    app.forgetRemoteProjectIcon(["k"]);
    expect(app.getLastKnownRemoteIcon(["k"])).toBeNull();

    for (let index = 0; index < 30; index += 1) app.rememberRemoteProjectIcon([`key-${index}`], ICON_B);
    expect(app.getLastKnownRemoteIcon(["key-5"])).toBeNull();
    expect(app.getLastKnownRemoteIcon(["key-6"])).toBe(ICON_B);
    expect((JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}") as { value: unknown[] }).value).toHaveLength(24);
  });

  it("malformed storage starts empty", async () => {
    window.localStorage.setItem(STORAGE_KEY, "{not json");
    const app = await launch("user-a");
    expect(app.getLastKnownRemoteIcon(["remote:t:p"])).toBeNull();
  });
});

describe("resolveRemoteTabIconDataUrl", () => {
  const LIVE = "data:image/png;base64,TElWRQ==";
  const TAB = "data:image/png;base64,VEFC";
  const RECORD = "data:image/png;base64,UkVD";
  const CACHED = "data:image/png;base64,Q0FDSA==";

  it.each([
    { name: "the live host's icon wins", live: LIVE, connected: true, tab: TAB, record: RECORD, cleared: false, want: LIVE },
    { name: "then the tab's own", live: null, connected: false, tab: TAB, record: RECORD, cleared: false, want: TAB },
    { name: "then the account's custom icon", live: null, connected: false, tab: null, record: RECORD, cleared: false, want: RECORD },
    { name: "then the last one seen while offline", live: null, connected: false, tab: null, record: null, cleared: false, want: CACHED },
    { name: "a connected host with no icon doesn't bring back the cached one", live: null, connected: true, tab: null, record: null, cleared: false, want: null },
    { name: "an icon cleared on the account doesn't either", live: null, connected: false, tab: null, record: null, cleared: true, want: null },
  ])("$name", async ({ live, connected, tab, record, cleared, want }) => {
    const app = await launch("user-a");
    app.rememberRemoteProjectIcon(["repo:github.com/o/split"], CACHED);
    expect(app.resolveRemoteTabIconDataUrl({
      liveHostIcon: live,
      hostConnected: connected,
      tabIcon: tab,
      recordIcon: record,
      recordCleared: cleared,
      cacheKeys: ["repo:github.com/o/split", "remote:t:p"],
    })).toBe(want);
  });
});
