import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentToolSignInFetch, type AgentToolSignInFetchDeps } from "./agentToolSignInFetch";

/**
 * The contract: a sign-in that shows up after launch starts its provider's
 * tool download once, without a restart, and only where the launch rule
 * would (signs of use, `ADE_TOOLS_PREFETCH=signals`, tool missing). An ask
 * for one provider's models starts that provider's tool at once, under any
 * prefetch policy, only with a sign, and never restarts a failed download.
 */
function harness(overrides: Partial<AgentToolSignInFetchDeps> & { signed?: string[]; missing?: string[]; failed?: string[] } = {}) {
  const started: string[] = [];
  // Tools whose last download failed (the tools cache keeps that failure).
  const failed = new Set(overrides.failed ?? []);
  const signed = new Set(overrides.signed ?? []);
  const missing = new Set(overrides.missing ?? ["copilot", "kimi", "devin"]);
  const fetcher = createAgentToolSignInFetch({
    env: {},
    listPinned: () => ["claude-code", "copilot", "kimi", "devin"],
    selectDemand: (pinned) => ({ fetch: pinned.filter((tool) => signed.has(tool)), skip: pinned.filter((tool) => !signed.has(tool)) }),
    needsFetch: (tool, retryFailed) => missing.has(tool) && (retryFailed || !failed.has(tool)),
    start: (tool) => {
      started.push(tool);
      missing.delete(tool);
    },
    ...overrides,
  });
  return {
    fetcher,
    started,
    signIn: (tool: string) => signed.add(tool),
    advance: (ms: number) => vi.advanceTimersByTime(ms),
    flush: () => vi.runOnlyPendingTimers(),
  };
}

describe("agentToolSignInFetch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts a signed-in provider's missing tool once for a burst of login changes", () => {
    const h = harness({ signed: ["copilot"] });
    h.fetcher.request({ reason: "login-changed", provider: "copilot" });
    h.fetcher.request({ reason: "login-changed", provider: "Copilot" });
    h.fetcher.request({ reason: "login-changed", provider: "kimi" });
    h.flush();
    expect(h.started).toEqual(["copilot"]);
    // The tool is there now: a later change starts nothing.
    h.fetcher.request({ reason: "login-changed", provider: "copilot" });
    h.flush();
    expect(h.started).toEqual(["copilot"]);
  });

  it("sees a sign-in made outside DAEX on a status read, at most once per interval", () => {
    const h = harness();
    h.fetcher.request({ reason: "status-read" });
    h.flush();
    expect(h.started).toEqual([]);
    h.signIn("kimi");
    h.advance(10_000);
    h.fetcher.request({ reason: "status-read" });
    h.flush();
    expect(h.started).toEqual([]);
    h.advance(25_000);
    h.fetcher.request({ reason: "status-read" });
    h.fetcher.request({ reason: "status-read" });
    h.flush();
    expect(h.started).toEqual(["kimi"]);
  });

  it("never restarts a failed download from a status read, only from that provider's sign-in", () => {
    const h = harness({ signed: ["copilot"], failed: ["copilot"] });
    h.fetcher.request({ reason: "status-read" });
    h.flush();
    expect(h.started).toEqual([]);
    h.advance(60_000);
    h.fetcher.request({ reason: "status-read" });
    h.flush();
    expect(h.started).toEqual([]);
    // A new sign-in may be what the download lacked: it retries.
    h.fetcher.request({ reason: "login-changed", provider: "copilot" });
    h.flush();
    expect(h.started).toEqual(["copilot"]);
  });

  it("takes a saved key as the sign, with no sign on disk", () => {
    const h = harness();
    h.fetcher.request({ reason: "saved-key", provider: "devin" });
    h.flush();
    expect(h.started).toEqual(["devin"]);
  });

  it.each([
    ["ADE_TOOLS_PREFETCH=used", { ADE_TOOLS_PREFETCH: "used" }],
    ["ADE_TOOLS_PREFETCH=off", { ADE_TOOLS_PREFETCH: "off" }],
    ["ADE_DISABLE_TOOLS_FETCH=1", { ADE_DISABLE_TOOLS_FETCH: "1" }],
  ])("starts nothing under %s", (_label, env) => {
    const h = harness({ env, signed: ["copilot"] });
    h.fetcher.request({ reason: "login-changed", provider: "copilot" });
    h.fetcher.request({ reason: "saved-key", provider: "devin" });
    h.flush();
    expect(h.started).toEqual([]);
  });

  it("starts the asked provider's missing tool at once on a computer that fetches only used tools, and only that one", () => {
    const h = harness({ env: { ADE_TOOLS_PREFETCH: "used" }, signed: ["kimi", "devin"] });
    expect(h.fetcher.askForModels("Kimi")).toEqual(["kimi"]);
    // Synchronous: a status read right after the ask sees the download.
    expect(h.started).toEqual(["kimi"]);
    // Asked again while it downloads or after it landed: nothing new.
    expect(h.fetcher.askForModels("kimi")).toEqual([]);
    h.flush();
    expect(h.started).toEqual(["kimi"]);
  });

  it("never restarts a failed download on an ask, however often the page asks", () => {
    const h = harness({ signed: ["devin"], failed: ["devin"] });
    for (let ask = 0; ask < 5; ask += 1) {
      expect(h.fetcher.askForModels("devin")).toEqual([]);
      h.advance(60_000);
    }
    expect(h.started).toEqual([]);
  });

  it("downloads nothing for a provider with no sign of use, and checks its signs again only after a while", () => {
    const selectDemand = vi.fn((pinned: readonly string[]) => ({ fetch: [] as string[], skip: [...pinned] }));
    const h = harness({ selectDemand });
    expect(h.fetcher.askForModels("copilot")).toEqual([]);
    expect(h.fetcher.askForModels("copilot")).toEqual([]);
    expect(selectDemand).toHaveBeenCalledTimes(1);
    h.advance(31_000);
    expect(h.fetcher.askForModels("copilot")).toEqual([]);
    expect(selectDemand).toHaveBeenCalledTimes(2);
    expect(h.started).toEqual([]);
  });

  it("asks nothing under ADE_DISABLE_TOOLS_FETCH=1", () => {
    const h = harness({ env: { ADE_DISABLE_TOOLS_FETCH: "1" }, signed: ["kimi"] });
    expect(h.fetcher.askForModels("kimi")).toEqual([]);
    expect(h.started).toEqual([]);
  });
});
