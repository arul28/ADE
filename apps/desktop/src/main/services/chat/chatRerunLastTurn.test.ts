import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentChatEventEnvelope } from "../../../shared/types";
import {
  findLastTurnUserMessage,
  transcriptHoldsSequenceSync,
  truncateTranscriptFromSequenceSync,
} from "./chatRerunLastTurn";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function transcriptFile(contents: string): { dir: string; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-chat-rerun-"));
  tempDirs.push(dir);
  const file = path.join(dir, "history.jsonl");
  fs.writeFileSync(file, contents);
  return { dir, file };
}

function envelope(sequence: number, event: Record<string, unknown>): AgentChatEventEnvelope {
  return {
    sessionId: "session-1",
    timestamp: "2026-09-29T00:00:00.000Z",
    sequence,
    event,
  } as unknown as AgentChatEventEnvelope;
}

describe("chat rerun history", () => {
  it("treats a provider-started turn as delivered even when it later fails", () => {
    const last = findLastTurnUserMessage([
      envelope(4, { type: "user_message", text: "Try the operation again." }),
      envelope(5, { type: "status", turnStatus: "started", turnId: "provider-turn" }),
      envelope(6, { type: "error", message: "The provider rejected the turn." }),
      envelope(7, { type: "done", status: "failed", turnId: "provider-turn" }),
    ]);

    expect(last?.delivered).toBe(true);
    expect(last?.turnId).toBe("provider-turn");
    expect(last?.envelope.sequence).toBe(4);
  });

  it("reruns a queued message delivered as its own turn, never a mid-turn shell row", () => {
    // Rerun cuts the transcript at the message it picks: the wrong pick drops a
    // turn the person sent and its reply.
    const queuedThenDelivered = [
      envelope(1, { type: "user_message", text: "first" }),
      envelope(2, { type: "status", turnStatus: "started", turnId: "turn-a" }),
      envelope(3, { type: "user_message", text: "queued one", steerId: "q1", turnId: "turn-a", deliveryState: "queued" }),
      envelope(4, { type: "done", status: "completed", turnId: "turn-a" }),
      envelope(5, { type: "user_message", text: "queued one", steerId: "q1", deliveryState: "delivered" }),
      envelope(6, { type: "status", turnStatus: "started", turnId: "turn-b" }),
    ];
    const rerun = findLastTurnUserMessage(queuedThenDelivered);
    expect(rerun?.event.text).toBe("queued one");
    expect(rerun?.envelope.sequence).toBe(5);
    expect(rerun?.turnId).toBe("turn-b");

    // A `delivered` row carrying the open turn's id ran inside it (Codex `!`).
    const midTurnShell = findLastTurnUserMessage([
      ...queuedThenDelivered.slice(0, 2),
      envelope(3, { type: "user_message", text: "!ls", steerId: "s1", turnId: "turn-a", deliveryState: "delivered" }),
    ]);
    expect(midTurnShell?.event.text).toBe("first");
    expect(midTurnShell?.envelope.sequence).toBe(1);

    // A CTO chat gives that shell row a messageId; it still rode in turn-a.
    const ctoShell = findLastTurnUserMessage([
      ...queuedThenDelivered.slice(0, 2),
      envelope(3, { type: "user_message", text: "!ls", steerId: "s1", turnId: "turn-a", deliveryState: "delivered", messageId: "cto-msg" }),
    ]);
    expect(ctoShell?.event.text).toBe("first");

    // Codex's own queue writes the delivered row after its turn started, on
    // that turn's id; it waited in the queue, so it opened that turn.
    const nativeQueue = findLastTurnUserMessage([
      ...queuedThenDelivered.slice(0, 4),
      envelope(5, { type: "status", turnStatus: "started", turnId: "turn-b" }),
      envelope(6, { type: "user_message", text: "queued one", steerId: "q1", turnId: "turn-b", deliveryState: "delivered" }),
      envelope(7, { type: "error", message: "The provider failed the turn." }),
      envelope(8, { type: "done", status: "failed", turnId: "turn-b" }),
    ]);
    expect(nativeQueue?.event.text).toBe("queued one");
    expect(nativeQueue?.envelope.sequence).toBe(6);
    // The provider took it (its turn started first), so rerun rolls it back.
    expect(nativeQueue?.delivered).toBe(true);
  });

  it("cuts a transcript line spanning the reverse-read chunk boundary", () => {
    const previous = `${JSON.stringify({ sequence: 1, event: "kept" })}\n`;
    const target = `${JSON.stringify({ sequence: 2, payload: "x".repeat(300_000) })}\n`;
    const later = JSON.stringify({ sequence: 3, event: "also removed" });
    const { file } = transcriptFile(previous + target + later);
    const bytesToRemove = Buffer.byteLength(target + later);

    expect(transcriptHoldsSequenceSync(file, 2)).toBe(true);
    expect(truncateTranscriptFromSequenceSync(file, 2)).toBe(bytesToRemove);
    expect(fs.readFileSync(file, "utf8")).toBe(previous);
  });

  it.each([
    [
      "a final line without a newline",
      `${JSON.stringify({ sequence: 1 })}\n${JSON.stringify({ sequence: 2 })}`,
      Buffer.byteLength(JSON.stringify({ sequence: 2 })),
      `${JSON.stringify({ sequence: 1 })}\n`,
    ],
    ["missing the target sequence", `${JSON.stringify({ sequence: 1 })}\n`, null, `${JSON.stringify({ sequence: 1 })}\n`],
  ])("handles history with %s", (_caseName, contents, bytesRemoved, expectedContents) => {
    const { file } = transcriptFile(contents);

    expect(truncateTranscriptFromSequenceSync(file, 2)).toBe(bytesRemoved);
    expect(fs.readFileSync(file, "utf8")).toBe(expectedContents);
    expect(transcriptHoldsSequenceSync(file, 2)).toBe(false);
  });
});
