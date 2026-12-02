/**
 * Dialect claims vs captured initialize responses from real binaries.
 *
 * These fixtures were recorded on 2026-10-05 against the latest CLI releases:
 * Grok 1.0.46, Qwen Code 0.29.1 (re-captured 2026-11-29), Kimi Code 2.8.1 (re-captured 2026-11-28), and Devin
 * 3000.11.3. Each one was diffed against the older build installed on the
 * capture machine; the handshakes differ only in the version string.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { devinDialect, grokDialect, kimiDialect, qwenDialect, readGrokPromptUsage } from "./acpDialects";
import { normalizeAcpConfigOptions, type AcpInitializeResponse } from "./acpProtocolTypes";

const fixturesDir = path.join(__dirname, "fixtures");

function loadFixture<T>(name: string): T {
  return JSON.parse(readFileSync(path.join(fixturesDir, name), "utf8")) as T;
}

describe("captured initialize fixtures", () => {

  it("grok remains first-class while preserving its honest capability gates", () => {
    const init = loadFixture<AcpInitializeResponse>("grok.initialize.json");
    expect(init.protocolVersion).toBe(1);
    expect(init.agentCapabilities?.loadSession).toBe(true);
    expect(init.agentCapabilities?.promptCapabilities?.image).toBe(true);
    expect(init.agentCapabilities?.mcpCapabilities).toEqual({ http: true, sse: true });
    expect(init.agentCapabilities?.sessionCapabilities).toMatchObject({
      list: {},
      resume: {},
      close: {},
    });
    expect(grokDialect.loadPolicy).toBe("resume_preferred");
    expect(grokDialect.tier).toBe("first_class");
    expect(grokDialect.closeStyle).toBe("close_request");
    expect(grokDialect.imagePrompts.declared).toBe(true);
    expect(grokDialect.mcpInjection.declared).toBe(true);
    expect(grokDialect.cancelStyle).toBe("notification");
    expect(grokDialect.advertiseFsCapability).toBe(false);
  });

  it("grok usage reader accepts the nested 1.0.13 prompt _meta", () => {
    const meta = loadFixture<Record<string, unknown>>("grok.promptResult.meta.json");
    const usage = readGrokPromptUsage(meta);

    // 86_649_000 ticks at 10^10 ticks to the dollar (docs.x.ai cost
    // tracking). Grok 1.0.92 turns match xAI's published per-token rates to
    // the tick at that scale; 10^9 billed every Grok turn at ten times its cost.
    expect(usage?.costUsd).toBeCloseTo(0.008_664_9, 9);
    // `inputTokens` on the wire counts the cache; ADE reports the uncached
    // share, with the cache in its own field.
    expect(usage).toMatchObject({
      cacheReadTokens: 5888,
      cacheWriteTokens: 0,
      inputTokens: 29805 - 5888,
      outputTokens: 32,
      reasoningTokens: 27,
      totalTokens: 29837,
      requestCount: 1,
      servedModel: "grok-4.6-build",
    });
  });

  it("a later live Grok ping also lands in cents, not hundreds of dollars", () => {
    const report = loadFixture<{
      steps: Array<{
        step: string;
        usage?: { rawMeta?: Record<string, unknown>; inputTokens?: number; outputTokens?: number; cachedReadTokens?: number };
      }>;
    }>("grok.followup-probe.json");
    const ping = report.steps.find((step) => step.step === "cheap-ping");
    const meta = ping?.usage?.rawMeta;
    expect(meta).toBeTruthy();
    const usage = readGrokPromptUsage(meta);
    const input = ping?.usage?.inputTokens ?? 0;
    const output = ping?.usage?.outputTokens ?? 0;
    const cached = ping?.usage?.cachedReadTokens ?? 0;
    const uncached = Math.max(0, input - cached);
    // grok-4.5 list: $2.00/M input, $0.30/M cached, $6.00/M output.
    const publishedUsd = (uncached * 2 + cached * 0.3 + output * 6) / 1_000_000;
    expect(publishedUsd).toBeGreaterThan(0.01);
    expect(publishedUsd).toBeLessThan(0.1);
    expect(usage?.costUsd).toBeGreaterThan(0.01);
    expect(usage?.costUsd).toBeLessThan(1);
  });


  it("qwen 0.29.1 advertises resume and image/audio, not close", () => {
    const init = loadFixture<AcpInitializeResponse>("qwen.initialize.json");
    expect(init.protocolVersion).toBe(1);
    expect(init.agentInfo?.version).toBe("0.29.1");
    expect(init.agentCapabilities?.loadSession).toBe(true);
    expect(init.agentCapabilities?.promptCapabilities).toEqual({
      image: true,
      audio: true,
      embeddedContext: true,
    });
    expect(init.agentCapabilities?.mcpCapabilities).toEqual({ sse: true, http: true });
    expect(init.agentCapabilities?.sessionCapabilities).toEqual({ list: {}, resume: {} });
    expect(init.agentCapabilities?.sessionCapabilities).not.toHaveProperty("close");
    expect(init.authMethods?.map((method) => method.id)).toEqual(["openai"]);
    expect(qwenDialect.closeStyle).toBe("kill_process");
    expect(qwenDialect.oneProcessPerSession).toBe(true);
    expect(qwenDialect.loadPolicy).toBe("resume_preferred");
    expect(qwenDialect.imagePrompts.declared).toBe(true);
    expect(qwenDialect.authProbe.methodId).toBe("openai");
    expect(qwenDialect.cancelStyle).toBe("notification");
  });

  it("kimi 2.8.1 advertises close, fork, login terminal-auth, and reads usage_update", () => {
    const init = loadFixture<AcpInitializeResponse>("kimi.initialize.json");
    expect(init.protocolVersion).toBe(1);
    expect(init.agentInfo?.version).toBe("2.8.1");
    expect(init.agentCapabilities?.loadSession).toBe(true);
    expect(init.agentCapabilities?.promptCapabilities).toEqual({
      image: true,
      audio: false,
      embeddedContext: true,
    });
    expect(init.agentCapabilities?.mcpCapabilities).toEqual({ http: true, sse: true });
    expect(init.agentCapabilities?.sessionCapabilities).toMatchObject({
      list: {},
      resume: {},
      close: {},
      // Kimi's native Fork and side chats call `session/fork`.
      fork: {},
    });
    expect(init.authMethods?.[0]).toMatchObject({
      id: "login",
      type: "terminal",
    });
    expect(kimiDialect.closeStyle).toBe("close_request");
    expect(kimiDialect.oneProcessPerSession).toBe(false);
    expect(kimiDialect.usageUpdateAfterTurn).toBe(true);
    expect(kimiDialect.authProbe.methodId).toBe("login");
    expect(kimiDialect.imagePrompts.declared).toBe(true);
    expect(kimiDialect.sessionConfig.declared).toBe(true);
    expect([...kimiDialect.configOptionIds]).toEqual(["mode", "model", "thinking"]);
    expect(kimiDialect.cancelStyle).toBe("notification");
  });

  it("devin 3000.15.14 advertises load, list and close, not resume or set_model", () => {
    const init = loadFixture<AcpInitializeResponse>("devin.initialize.json");
    expect(init.protocolVersion).toBe(1);
    expect(init.agentCapabilities?.loadSession).toBe(true);
    expect(init.agentCapabilities?.promptCapabilities).toMatchObject({
      image: true,
      audio: false,
      embeddedContext: true,
    });
    expect(init.agentCapabilities?.mcpCapabilities).toEqual({ http: true, sse: true });
    expect(init.agentCapabilities?.sessionCapabilities).toMatchObject({ list: {}, delete: {}, close: {} });
    expect(init.agentCapabilities?.sessionCapabilities).not.toHaveProperty("resume");
    expect(devinDialect.closeStyle).toBe("close_request");
    // `session/close` ends one session, so chats share a process.
    expect(devinDialect.oneProcessPerSession).toBe(false);
    expect(devinDialect.loadPolicy).toBe("load_only");
    expect(devinDialect.resumeSession.declared).toBe(false);
    expect(devinDialect.cancelStyle).toBe("notification");
    // Devin has no `session/set_model`; the model is the `model` config option.
    expect(devinDialect.modelSelection.declared).toBe(false);
    expect(devinDialect.sessionConfig.declared).toBe(true);
    expect(devinDialect.imagePrompts.declared).toBe(true);
  });
});
