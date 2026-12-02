import { describe, expect, it } from "vitest";
import { readDroidLoopToolResult } from "./droidLoopScheduledWork";

// A mirrored loop is a durable DAEX cron: reading a refused or dead loop as
// live leaves a row that fires for nothing, and losing the loop id leaves a
// row no cancel can reach. Shapes from the droid 1.23.0 binary's schemas.
const loop = (overrides: Record<string, unknown> = {}) => ({
  id: "loop-1",
  status: "active",
  schedule: { expression: "*/15 * * * *", recurring: true, nextRunAt: "2026-11-29T12:15:00.000Z", timezone: "UTC" },
  payload: { type: "prompt", prompt: "Check the deploy", target: { type: "same_session" } },
  ...overrides,
});

describe("readDroidLoopToolResult", () => {
  it.each([
    ["JSON text", "loop_create", JSON.stringify({ loop: loop() })],
    ["text blocks", "loop_create", [{ type: "text", text: JSON.stringify({ loop: loop() }) }]],
    ["an object", "LoopCreate", { loop: loop() }],
  ])("reads a created loop from %s", (_label, tool, result) => {
    expect(readDroidLoopToolResult(tool, { prompt: "ignored", cron: "0 * * * *" }, result)).toEqual({
      action: "create",
      loopId: "loop-1",
      cron: "*/15 * * * *",
      prompt: "Check the deploy",
      nextRunAt: Date.parse("2026-11-29T12:15:00.000Z"),
      expiresAt: null,
      paused: false,
    });
  });

  it.each([
    ["a cancelled loop", { loop: loop({ status: "cancelled" }) }],
    ["an expired loop", { loop: loop({ status: "expired" }) }],
    ["no loop id", { loop: loop({ id: "" }) }],
    ["an error text", "Error: Expected a standard 5-field cron expression"],
  ])("mirrors nothing for %s", (_label, result) => {
    expect(readDroidLoopToolResult("loop_create", { prompt: "p", cron: "0 * * * *" }, result)).toBeNull();
  });

  it("cancels by the loop id from the result, else the input", () => {
    expect(readDroidLoopToolResult("loop_cancel", { loopId: "from-input" }, JSON.stringify({ loopId: "loop-9" })))
      .toEqual({ action: "cancel", loopId: "loop-9" });
    expect(readDroidLoopToolResult("loop_cancel", { loopId: "from-input" }, "Cancelled."))
      .toEqual({ action: "cancel", loopId: "from-input" });
  });
});
