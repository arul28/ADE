import { describe, expect, it } from "vitest";
import type { ChatTranscriptGroupedEnvelope, ChatWorkLogEntry } from "../chatTranscriptRows";
import {
  ctoChipForEntry,
  ctoChipsForEntries,
  deriveCtoTurnTrackedSpawns,
  drawsCtoChips,
} from "./ctoToolWords";

function toolEntry(overrides: Partial<ChatWorkLogEntry> & { toolName: string }): ChatWorkLogEntry {
  return {
    id: overrides.id ?? "e-1",
    entryKind: "tool",
    toolName: overrides.toolName,
    label: overrides.toolName,
    tone: "neutral",
    status: overrides.status ?? "completed",
    args: overrides.args ?? {},
    result: overrides.result ?? { success: true },
    timestamp: "2026-12-03T12:00:00.000Z",
    createdAt: "2026-12-03T12:00:00.000Z",
    turnId: overrides.turnId ?? "t-1",
  } as unknown as ChatWorkLogEntry;
}

describe("ctoToolWords Part 5 chips & combined spawns", () => {
  it("prefers short title over description on trackWork and falls back when title is absent", () => {
    const withTitle = ctoChipForEntry(toolEntry({
      toolName: "mcp__ade__trackWork",
      args: { title: "Scout chat fixes", text: "After Friday's stable, fix desktop, web and iPhone quotes." },
      result: { success: true, title: "Scout chat fixes", text: "After Friday's stable, fix desktop, web and iPhone quotes." },
    }));
    expect(withTitle?.verb).toBe("Tracking");
    expect(withTitle?.text).toBe("Scout chat fixes");
    expect(withTitle?.tooltip).toContain("After Friday's stable");

    const withoutTitle = ctoChipForEntry(toolEntry({
      toolName: "mcp__ade__trackWork",
      args: { text: "Fallback description when no title is set" },
      result: { success: true, text: "Fallback description when no title is set" },
    }));
    expect(withoutTitle?.text).toBe("Fallback description when no title is set");
  });

  it("labels finishWork clearly as Closed to-do and shows title + outcome", () => {
    const chip = ctoChipForEntry(toolEntry({
      toolName: "mcp__ade__finishWork",
      args: { id: "ow-1", outcome: "Moved into the scout chat fixes lane" },
      result: {
        success: true,
        id: "ow-1",
        title: "Scout chat follow-up",
        text: "Long description text...",
        outcome: "Moved into the scout chat fixes lane",
      },
    }));
    expect(chip?.verb).toBe("Closed to-do");
    expect(chip?.text).toBe("Scout chat follow-up");
    expect(chip?.detail).toBe("Moved into the scout chat fixes lane");
  });

  it("merges same-turn trackWork linked to a started local or remote chat by chatSessionId, keeping PR/unlinked/failed/other-turn chips separate", () => {
    const localTrack = toolEntry({
      id: "tw-local",
      turnId: "t-1",
      toolName: "mcp__ade__trackWork",
      args: { title: "PR links", text: "Open PR tab directly", chatSessionId: "child-1" },
      result: { success: true, title: "PR links", text: "Open PR tab directly", link: { kind: "chat", sessionId: "child-1" } },
    });
    const remoteSpawn = toolEntry({
      id: "sp-remote",
      turnId: "t-1",
      toolName: "mcp__ade__spawnChat",
      args: { title: "Cloud build", modelId: "openai/gpt-5" },
      result: { success: true, adeCloud: true, sessionId: "cloud-1", laneId: "lane-1", requestedTitle: "Cloud build" },
    });
    const remoteTrack = toolEntry({
      id: "tw-remote",
      turnId: "t-1",
      toolName: "mcp__ade__trackWork",
      args: { title: "Cloud build", text: "Track cloud build", chatSessionId: "cloud-1" },
      result: { success: true, title: "Cloud build", text: "Track cloud build", link: { kind: "chat", sessionId: "cloud-1" } },
    });
    const prTrack = toolEntry({
      id: "tw-pr",
      turnId: "t-1",
      toolName: "mcp__ade__trackWork",
      args: { title: "Land PR #42", text: "Wait for checks", prNumber: 42 },
      result: { success: true, title: "Land PR #42", text: "Wait for checks", link: { kind: "pr", number: 42 } },
    });
    const failedTrack = toolEntry({
      id: "tw-failed",
      turnId: "t-1",
      toolName: "mcp__ade__trackWork",
      status: "failed",
      args: { title: "Broken", chatSessionId: "child-1" },
      result: { success: false, error: "Boom" },
    });
    const otherTurnTrack = toolEntry({
      id: "tw-other-turn",
      turnId: "t-2",
      toolName: "mcp__ade__trackWork",
      args: { title: "Later track", chatSessionId: "child-1" },
      result: { success: true, title: "Later track", link: { kind: "chat", sessionId: "child-1" } },
    });

    const rows = [
      {
        key: "spawn-1",
        timestamp: "2026-12-03T12:00:00.000Z",
        // Real `subagent_spawn_anchor` rows carry no `turnId` field!
        event: { type: "subagent_spawn_anchor", childSessionId: "child-1" },
      },
      {
        key: "wg-1",
        timestamp: "2026-12-03T12:00:01.000Z",
        event: { type: "work_log_group", turnId: "t-1", entries: [remoteSpawn, localTrack, remoteTrack, prTrack, failedTrack] },
      },
      {
        key: "done-1",
        timestamp: "2026-12-03T12:00:02.000Z",
        event: { type: "done", turnId: "t-1", status: "completed" },
      },
      {
        key: "wg-2",
        timestamp: "2026-12-03T12:05:00.000Z",
        event: { type: "work_log_group", turnId: "t-2", entries: [otherTurnTrack] },
      },
    ] as unknown as ChatTranscriptGroupedEnvelope[];

    const { trackedByRowKey, suppressedSessionIdsByRowKey } = deriveCtoTurnTrackedSpawns(rows);
    expect(trackedByRowKey.get("spawn-1")?.get("child-1")?.title).toBe("PR links");
    expect(trackedByRowKey.get("wg-1")?.get("cloud-1")?.title).toBe("Cloud build");
    expect(suppressedSessionIdsByRowKey.get("wg-1")).toEqual(new Set(["child-1", "cloud-1"]));
    expect(suppressedSessionIdsByRowKey.get("wg-2")).toBeUndefined();

    // Only the remote spawn row, PR chip, and failed chip remain in t-1; both linked trackWork chips are suppressed.
    const t1Chips = ctoChipsForEntries([remoteSpawn, localTrack, remoteTrack, prTrack, failedTrack], suppressedSessionIdsByRowKey.get("wg-1"));
    expect(t1Chips.map((c) => c.id)).toEqual(["sp-remote", "tw-pr", "tw-failed"]);
    // A group containing ONLY the matched trackWork draws nothing.
    expect(drawsCtoChips([localTrack], suppressedSessionIdsByRowKey.get("wg-1"))).toBe(false);
    // In turn t-2, tracking child-1 (started in t-1) stays a visible chip!
    expect(drawsCtoChips([otherTurnTrack], suppressedSessionIdsByRowKey.get("wg-2"))).toBe(true);
  });
});
