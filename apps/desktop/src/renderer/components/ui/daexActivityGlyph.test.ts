import { describe, expect, it } from "vitest";
import {
  DAEX_ACTIVITY_KINDS,
  GLYPH_FRAMES,
  getActivityGlyphStrip,
} from "./daexActivityGlyph";
import { resolveWorkingIndicatorKind } from "../chat/AgentChatMessageList";
import type { ChatWorkLogEntry } from "../chat/chatTranscriptRows";

function makeToolEntry(overrides: Partial<ChatWorkLogEntry>): ChatWorkLogEntry {
  return {
    id: "e1",
    entryKind: "tool",
    label: "Tool",
    status: "running",
    ...overrides,
  } as ChatWorkLogEntry;
}

describe("daexActivityGlyph", () => {
  it("generates and caches 80 valid SVG frames for every Tier 2 activity kind", () => {
    for (const kind of DAEX_ACTIVITY_KINDS) {
      const strip = getActivityGlyphStrip(kind);
      expect(strip).toHaveLength(GLYPH_FRAMES);
      expect(getActivityGlyphStrip(kind)).toBe(strip);

      for (const frame of strip) {
        expect(frame.strokes.length).toBeGreaterThan(0);
        for (const stroke of frame.strokes) {
          expect(stroke.d.startsWith("M")).toBe(true);
          expect(stroke.d).not.toContain("NaN");
          expect(stroke.opacity).toBeGreaterThan(0);
          expect(stroke.opacity).toBeLessThanOrEqual(1);
          expect(stroke.strokeWidth).toBeGreaterThan(0);
        }
      }
    }
  });

  it("renders blinking bot eyes on morphed subagent frames and hides them at rest", () => {
    const strip = getActivityGlyphStrip("subagent");
    expect(strip[0]!.eyes).toBeUndefined();

    const openFrame = strip[Math.floor(GLYPH_FRAMES * 0.4)]!;
    const blinkFrame = strip[Math.floor(GLYPH_FRAMES * 0.51)]!;
    expect(openFrame.eyes).toHaveLength(2);
    expect(blinkFrame.eyes).toHaveLength(2);
    expect(blinkFrame.eyes![0]!.ry).toBeLessThan(openFrame.eyes![0]!.ry);
  });
});

describe("resolveWorkingIndicatorKind", () => {
  it("maps typed activity events and priority overrides accurately", () => {
    expect(resolveWorkingIndicatorKind("thinking")).toBe("thinking");
    expect(resolveWorkingIndicatorKind("searching")).toBe("searching");
    expect(resolveWorkingIndicatorKind("web_searching")).toBe("web_searching");
    expect(resolveWorkingIndicatorKind("editing_file")).toBe("editing");
    expect(resolveWorkingIndicatorKind("running_command")).toBe("command");
    expect(resolveWorkingIndicatorKind("reading")).toBe("reading");
    expect(resolveWorkingIndicatorKind("spawning_agent")).toBe("subagent");
    expect(resolveWorkingIndicatorKind("working")).toBe("working");
    expect(resolveWorkingIndicatorKind("thinking", [], { retrying: true })).toBe("retrying");
    expect(resolveWorkingIndicatorKind("searching", [], { waking: true })).toBe("working");
  });

  it("derives the semantic kind from the newest running tool when activity is generic", () => {
    expect(
      resolveWorkingIndicatorKind("tool_calling", [makeToolEntry({ toolName: "grep_search" })]),
    ).toBe("searching");
    expect(
      resolveWorkingIndicatorKind("tool_calling", [makeToolEntry({ toolName: "read_file" })]),
    ).toBe("reading");
    expect(
      resolveWorkingIndicatorKind("tool_calling", [makeToolEntry({ toolName: "Edit" })]),
    ).toBe("editing");
    expect(
      resolveWorkingIndicatorKind("tool_calling", [makeToolEntry({ entryKind: "command" })]),
    ).toBe("command");
    expect(
      resolveWorkingIndicatorKind("tool_calling", [makeToolEntry({ entryKind: "web_search" })]),
    ).toBe("web_searching");
    expect(
      resolveWorkingIndicatorKind("tool_calling", [makeToolEntry({ toolName: "invoke_subagent" })]),
    ).toBe("subagent");
    expect(
      resolveWorkingIndicatorKind("tool_calling", [makeToolEntry({ toolName: "SpawnAgent" })]),
    ).toBe("subagent");
    expect(
      resolveWorkingIndicatorKind("tool_calling", [makeToolEntry({ toolName: "spawn_worker" })]),
    ).toBe("subagent");
    expect(
      resolveWorkingIndicatorKind("tool_calling", [makeToolEntry({ toolName: "ApplyPatch" })]),
    ).toBe("editing");
    expect(
      resolveWorkingIndicatorKind("tool_calling", [makeToolEntry({ toolName: "search_replace" })]),
    ).toBe("editing");
    expect(
      resolveWorkingIndicatorKind("tool_calling", [makeToolEntry({ toolName: "Create" })]),
    ).toBe("editing");
    // Completed entries do not override the fallback.
    expect(
      resolveWorkingIndicatorKind("working", [makeToolEntry({ toolName: "grep_search", status: "completed" })]),
    ).toBe("working");
  });
});
