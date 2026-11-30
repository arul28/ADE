import { describe, expect, it } from "vitest";
import { createAgentToolSignInFetch, type AgentToolSignInFetchDeps } from "./agentToolSignInFetch";

/**
 * The contract: a sign-in that shows up after launch starts its provider's
 * tool download once, without a restart, and only where the launch rule
 * would (signs of use, `ADE_TOOLS_PREFETCH=signals`, tool missing).
 */
function harness(overrides: Partial<AgentToolSignInFetchDeps> & { signed?: string[]; missing?: string[] } = {}) {
  let clock = 0;
  const timers: Array<() => void> = [];
  const started: string[] = [];
  const signed = new Set(overrides.signed ?? []);
  const missing = new Set(overrides.missing ?? ["copilot", "kimi", "devin"]);
  const fetcher = createAgentToolSignInFetch({
    env: {},
    now: () => clock,
    listPinned: () => ["claude-code", "copilot", "kimi", "devin"],
    toolsForProvider: (provider) => ({ claude: ["claude-code"], copilot: ["copilot"], kimi: ["kimi"], devin: ["devin"] })[provider] ?? [],
    selectDemand: (pinned) => ({ fetch: pinned.filter((tool) => signed.has(tool)), skip: pinned.filter((tool) => !signed.has(tool)) }),
    needsFetch: (tool) => missing.has(tool),
    start: (tool) => {
      started.push(tool);
      missing.delete(tool);
    },
    schedule: (run) => {
      timers.push(run);
    },
    ...overrides,
  });
  return {
    fetcher,
    started,
    signIn: (tool: string) => signed.add(tool),
    advance: (ms: number) => {
      clock += ms;
    },
    flush: () => {
      for (const run of timers.splice(0)) run();
    },
  };
}

describe("agentToolSignInFetch", () => {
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
});
