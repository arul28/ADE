import type { OpenCodeEvent } from "@opencode/client";
import { describe, expect, it } from "vitest";
import { createOpenCodeTurnMapper, openCodeUsageLimit } from "./openCodeEventMapper";

function makeMapper() {
  return createOpenCodeTurnMapper({
    turnId: "turn-1",
    deps: {
      activityForToolName: (tool: string) => ({ activity: "working" as const, detail: `Running ${tool}` }),
      reasoningDetail: "Thinking",
      workingDetail: "Working",
    },
    reasoningModel: false,
    contextWindow: null,
    model: undefined,
    now: () => "2026-01-01T00:00:00.000Z",
  });
}

describe("OpenCode turn mapper tool failures", () => {
  // A failed tool is the model's to read and carry on from: the failed row is
  // the whole report, and a chat-level `error` drew a turn-failure card over a
  // turn that kept going.
  it.each([
    [{ id: "call-1", error: { message: "command failed", type: "ShellError" } }, "command failed", "ShellError"],
    [{ id: "call-1" }, "Tool failed", null],
  ])("reports session.tool.failed as a failed tool_result, never a chat-level error (%#)", (data, message, errorType) => {
    const mapper = makeMapper();
    mapper.map({ type: "session.tool.input.started", data: { id: "call-1", name: "bash" } } as OpenCodeEvent);

    const out = mapper.map({ type: "session.tool.failed", data } as OpenCodeEvent);

    expect(out.map((entry) => entry.event.type)).toEqual(["tool_result"]);
    expect(out[0].event).toMatchObject({
      type: "tool_result",
      tool: "bash",
      status: "failed",
      result: { error: message, errorType },
      turnId: "turn-1",
    });
    expect(out.some((entry) => entry.event.type === "error")).toBe(false);
  });

  it("ignores a repeated end for a tool call already finished", () => {
    const mapper = makeMapper();
    mapper.map({ type: "session.tool.input.started", data: { id: "call-1", name: "bash" } } as OpenCodeEvent);

    const first = mapper.map({ type: "session.tool.failed", data: { id: "call-1" } } as OpenCodeEvent);
    const second = mapper.map({
      type: "session.tool.failed",
      data: { id: "call-1", error: { message: "again" } },
    } as OpenCodeEvent);

    expect(first).toHaveLength(1);
    expect(second).toEqual([]);
  });
});

describe("openCodeUsageLimit", () => {
  const zenBody = (name: string) => JSON.stringify({ type: "error", error: { type: name, message: "Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go" } });
  // Stored by 2.4.2 on a Zen free model's failed step and execution.
  const freeLimit242 = {
    type: "provider.free-limit",
    message: "Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.",
    status: 429,
    response: { body: zenBody("FreeUsageLimitError") },
    retryAfterMs: 26_730_000,
  };
  // The same Zen refusal as 2.0.29 stored it.
  const quota2029 = {
    type: "provider.quota",
    message: "Free usage limit reached. Free models work in OpenCode (https://opencode.ai); subscribe to OpenCode Go to keep going: https://opencode.ai/go",
    status: 429,
    response: { body: zenBody("FreeUsageLimitError") },
  };
  it.each([
    ["2.4.2 free limit", freeLimit242, "free-allowance"],
    ["2.0.29 free limit", quota2029, "free-allowance"],
    ["a thrown error carrying it as cause", Object.assign(new Error("OpenCode turn failed."), { cause: freeLimit242 }), "free-allowance"],
    ["2.4.2 Go limit", { type: "provider.go-limit", message: "OpenCode Go usage limit reached.", status: 429 }, "plan-limit"],
    ["2.0.29 quota that is not the free allowance", { ...quota2029, response: { body: zenBody("GoUsageLimitError") } }, "plan-limit"],
    ["a transient rate limit", { type: "provider.rate-limit", message: "Too many requests", status: 429, retryAfterMs: 2_000 }, null],
    ["a tool error", { type: "ShellError", message: "command failed" }, null],
    ["no error", null, null],
  ])("classifies %s", (_label, error, kind) => {
    expect(openCodeUsageLimit(error)?.kind ?? null).toBe(kind);
  });
});
