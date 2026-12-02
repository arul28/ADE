import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentChatEventEnvelope } from "../../../shared/types/chat";
import {
  CHAT_EVENT_HISTORY_PAGE_DEFAULT_BYTES,
  CHAT_EVENT_HISTORY_PAGE_MAX_BYTES,
  CHAT_EVENT_HISTORY_PAGE_MIN_BYTES,
  clampHistoryPageBytes,
  findTranscriptOffsetForSequence,
  omittedHistoryRowMayHoldMessage,
  readTranscriptHistoryPage,
  readTranscriptHistoryPageAfterOffset,
  readTranscriptHistoryPageBeforeSequence,
  readTranscriptHistoryWindowAroundSequence,
} from "./chatTranscriptHistoryPager";

const SESSION_ID = "session-pager";

let tmpRoot = "";
let transcriptPath = "";

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ade-transcript-pager-"));
  transcriptPath = path.join(tmpRoot, `${SESSION_ID}.chat.jsonl`);
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

function envelopeLine(args: {
  text: string;
  sessionId?: string;
  sequence?: number;
  /** Pad `text` with "x" until the serialized line (incl. trailing \n) is exactly this many BYTES. */
  exactLineBytes?: number;
  targetKind?: string;
  /** The event's `type` (default "text"). */
  eventType?: string;
  /** Serialize `sequence` before `event`, unlike the chat service's envelopes. */
  sequenceFirst?: boolean;
}): string {
  const makeEvent = (text: string) => ({ type: args.eventType ?? "text", text }) as AgentChatEventEnvelope["event"];
  const envelope: AgentChatEventEnvelope = {
    sessionId: args.sessionId ?? SESSION_ID,
    timestamp: "2026-06-10T10:00:00.000Z",
    ...(args.sequenceFirst && args.sequence != null ? { sequence: args.sequence } : {}),
    event: makeEvent(args.text),
    ...(args.sequence != null ? { sequence: args.sequence } : {}),
    ...(args.targetKind ? { provenance: { targetKind: args.targetKind } } : {}),
  };
  let line = `${JSON.stringify(envelope)}\n`;
  if (args.exactLineBytes != null) {
    const padding = args.exactLineBytes - Buffer.byteLength(line, "utf8");
    if (padding < 0) throw new Error(`fixture line already exceeds ${args.exactLineBytes} bytes`);
    envelope.event = makeEvent(args.text + "x".repeat(padding));
    line = `${JSON.stringify(envelope)}\n`;
    expect(Buffer.byteLength(line, "utf8")).toBe(args.exactLineBytes);
  }
  return line;
}

function writeTranscript(lines: string[]): { size: number; lineOffsets: number[] } {
  const lineOffsets: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineOffsets.push(offset);
    offset += Buffer.byteLength(line, "utf8");
  }
  fs.writeFileSync(transcriptPath, lines.join(""), "utf8");
  expect(fs.statSync(transcriptPath).size).toBe(offset);
  return { size: offset, lineOffsets };
}

function eventText(envelope: AgentChatEventEnvelope): string {
  return envelope.event.type === "text" ? envelope.event.text : "";
}

describe("clampHistoryPageBytes", () => {
  it("defaults, clamps low, and clamps high", () => {
    expect(clampHistoryPageBytes(undefined)).toBe(CHAT_EVENT_HISTORY_PAGE_DEFAULT_BYTES);
    expect(clampHistoryPageBytes(null)).toBe(CHAT_EVENT_HISTORY_PAGE_DEFAULT_BYTES);
    expect(clampHistoryPageBytes(Number.NaN)).toBe(CHAT_EVENT_HISTORY_PAGE_DEFAULT_BYTES);
    expect(clampHistoryPageBytes(1)).toBe(CHAT_EVENT_HISTORY_PAGE_MIN_BYTES);
    expect(clampHistoryPageBytes(10_000_000)).toBe(CHAT_EVENT_HISTORY_PAGE_MAX_BYTES);
    expect(clampHistoryPageBytes(500_000)).toBe(500_000);
  });
});

describe("readTranscriptHistoryPage", () => {
  it("returns identical events from a compressed transcript", async () => {
    const { size } = writeTranscript([
      envelopeLine({ text: "compressed first", sequence: 1 }),
      envelopeLine({ text: "compressed second", sequence: 2 }),
    ]);
    const compressedPath = `${transcriptPath}.gz`;
    fs.writeFileSync(compressedPath, gzipSync(fs.readFileSync(transcriptPath)));
    fs.unlinkSync(transcriptPath);

    const page = await readTranscriptHistoryPage({
      transcriptPath: compressedPath,
      sessionId: SESSION_ID,
      beforeOffset: size,
    });

    expect(page.envelopes.map(eventText)).toEqual(["compressed first", "compressed second"]);
  });

  it("serves concurrent compressed pages without whole-file promise reads", async () => {
    const { size } = writeTranscript([
      envelopeLine({ text: "compressed first", sequence: 1, exactLineBytes: 40_000 }),
      envelopeLine({ text: "compressed second", sequence: 2, exactLineBytes: 40_000 }),
      envelopeLine({ text: "compressed third", sequence: 3, exactLineBytes: 40_000 }),
    ]);
    const compressedPath = `${transcriptPath}.gz`;
    fs.writeFileSync(compressedPath, gzipSync(fs.readFileSync(transcriptPath)));
    fs.unlinkSync(transcriptPath);
    const readFile = vi.spyOn(fs.promises, "readFile");

    const [first, duplicate] = await Promise.all([
      readTranscriptHistoryPage({
        transcriptPath: compressedPath,
        sessionId: SESSION_ID,
        beforeOffset: size,
        maxBytes: CHAT_EVENT_HISTORY_PAGE_MIN_BYTES,
      }),
      readTranscriptHistoryPage({
        transcriptPath: compressedPath,
        sessionId: SESSION_ID,
        beforeOffset: size,
        maxBytes: CHAT_EVENT_HISTORY_PAGE_MIN_BYTES,
      }),
    ]);
    const older = await readTranscriptHistoryPage({
      transcriptPath: compressedPath,
      sessionId: SESSION_ID,
      beforeOffset: first.startOffset,
      maxBytes: CHAT_EVENT_HISTORY_PAGE_MIN_BYTES,
    });

    expect(duplicate).toEqual(first);
    expect(older.startOffset).toBeLessThan(first.startOffset);
    expect(readFile.mock.calls.filter(([filePath]) => filePath === compressedPath)).toHaveLength(0);
  });

  it("returns an empty head-reached page for beforeOffset <= 0", async () => {
    writeTranscript([envelopeLine({ text: "a" })]);
    for (const beforeOffset of [0, -1, Number.NaN]) {
      const page = await readTranscriptHistoryPage({ transcriptPath, sessionId: SESSION_ID, beforeOffset });
      expect(page.envelopes).toEqual([]);
      expect(page.startOffset).toBe(0);
      expect(page.hasMore).toBe(false);
    }
  });

  it("clamps beforeOffset beyond the file size to the file size", async () => {
    const { size } = writeTranscript([
      envelopeLine({ text: "first", sequence: 1 }),
      envelopeLine({ text: "second", sequence: 2 }),
    ]);
    const page = await readTranscriptHistoryPage({
      transcriptPath,
      sessionId: SESSION_ID,
      beforeOffset: size + 50_000,
    });
    expect(page.envelopes.map(eventText)).toEqual(["first", "second"]);
    expect(page.startOffset).toBe(0);
    expect(page.hasMore).toBe(false);
  });

  it("throws when the transcript file is missing (caller decides the fallback)", async () => {
    await expect(readTranscriptHistoryPage({
      transcriptPath: path.join(tmpRoot, "missing.jsonl"),
      sessionId: SESSION_ID,
      beforeOffset: 100,
    })).rejects.toThrow();
  });

  it("walks the whole transcript backwards with strictly decreasing line-start cursors and no gaps or overlaps", async () => {
    // ~40KB lines so the (min-clamped) 64KB window holds ~1 complete line per page.
    const lines = Array.from({ length: 12 }, (_, index) =>
      envelopeLine({ text: `line-${index}-`, sequence: index, exactLineBytes: 40_000 }));
    const { size, lineOffsets } = writeTranscript(lines);

    const collectedTexts: string[] = [];
    const cursors: number[] = [];
    let beforeOffset = size;
    for (let guard = 0; guard < 100 && beforeOffset > 0; guard += 1) {
      const page = await readTranscriptHistoryPage({
        transcriptPath,
        sessionId: SESSION_ID,
        beforeOffset,
        maxBytes: 1, // clamped up to 64k
      });
      expect(page.startOffset).toBeLessThan(beforeOffset);
      expect(page.startOffset).toBeGreaterThanOrEqual(0);
      // Cursors always land on a line start.
      expect(lineOffsets.includes(page.startOffset) || page.startOffset === 0).toBe(true);
      cursors.push(page.startOffset);
      collectedTexts.unshift(...page.envelopes.map(eventText));
      expect(page.hasMore).toBe(page.startOffset > 0);
      beforeOffset = page.startOffset;
    }

    expect(beforeOffset).toBe(0);
    expect(collectedTexts.map((text) => text.slice(0, text.indexOf("-", 5) + 1)))
      .toEqual(Array.from({ length: 12 }, (_, index) => `line-${index}-`));
    // Strictly decreasing cursor sequence.
    for (let index = 1; index < cursors.length; index += 1) {
      expect(cursors[index]!).toBeLessThan(cursors[index - 1]!);
    }
  });

  it("keeps a complete first line when the window boundary lands exactly on a line start", async () => {
    const headLine = envelopeLine({ text: "head", sequence: 0, exactLineBytes: 10_000 });
    // Tail line sized so `end - pageBytes` lands exactly at its first byte.
    const tailLine = envelopeLine({ text: "tail", sequence: 1, exactLineBytes: CHAT_EVENT_HISTORY_PAGE_MIN_BYTES });
    const { size, lineOffsets } = writeTranscript([headLine, tailLine]);

    const page = await readTranscriptHistoryPage({
      transcriptPath,
      sessionId: SESSION_ID,
      beforeOffset: size,
      maxBytes: CHAT_EVENT_HISTORY_PAGE_MIN_BYTES,
    });
    // The window is exactly the tail line — it must be returned, not dropped.
    expect(page.envelopes).toHaveLength(1);
    expect(eventText(page.envelopes[0]!).startsWith("tail")).toBe(true);
    expect(page.startOffset).toBe(lineOffsets[1]);
    expect(page.hasMore).toBe(true);
  });

  it("expands a small requested window to recover one larger JSONL row", async () => {
    const before = envelopeLine({ text: "before-giant", sequence: 0, exactLineBytes: 5_000 });
    const giant = envelopeLine({ text: "giant", sequence: 1, exactLineBytes: 3 * CHAT_EVENT_HISTORY_PAGE_MIN_BYTES });
    const after = envelopeLine({ text: "after-giant", sequence: 2, exactLineBytes: 5_000 });
    const { size } = writeTranscript([before, giant, after]);

    const seenTexts: string[] = [];
    let beforeOffset = size;
    for (let guard = 0; guard < 100 && beforeOffset > 0; guard += 1) {
      const page = await readTranscriptHistoryPage({
        transcriptPath,
        sessionId: SESSION_ID,
        beforeOffset,
        maxBytes: CHAT_EVENT_HISTORY_PAGE_MIN_BYTES,
      });
      expect(page.startOffset).toBeLessThan(beforeOffset);
      seenTexts.unshift(...page.envelopes.map(eventText));
      beforeOffset = page.startOffset;
    }

    expect(beforeOffset).toBe(0);
    expect(seenTexts.some((text) => text.startsWith("before-giant"))).toBe(true);
    expect(seenTexts.some((text) => text.startsWith("giant"))).toBe(true);
    expect(seenTexts.some((text) => text.startsWith("after-giant"))).toBe(true);
    expect(
      seenTexts.findIndex((text) => text.startsWith("before-giant")),
    ).toBeLessThan(seenTexts.findIndex((text) => text.startsWith("after-giant")));
  });

  // A row above the page ceiling is never loaded, but never skipped silently
  // either: its page is exactly that row, it stands in as a marked notice
  // without a sequence, and paging continues from the row's start.
  it.each([
    {
      name: "just over the ceiling, between normal rows",
      rows: [
        { text: "head", sequence: 1 },
        { text: "giant", sequence: 2, bytes: CHAT_EVENT_HISTORY_PAGE_MAX_BYTES + 1_000 },
        { text: "tail", sequence: 3 },
      ],
      expected: ["head", "omitted", "tail"],
    },
    {
      name: "at the head of the file, with no newline before it",
      rows: [{ text: "giant", sequence: 1, bytes: 3_000_000 }, { text: "tail", sequence: 2 }],
      expected: ["omitted", "tail"],
    },
    {
      name: "with CRLF line endings",
      crlf: true,
      rows: [
        { text: "head", sequence: 1 },
        { text: "giant", sequence: 2, bytes: 3_000_000 },
        { text: "tail", sequence: 3 },
      ],
      expected: ["head", "omitted", "tail"],
    },
    {
      name: "of another chat, which the normal parse drops too",
      rows: [
        { text: "head", sequence: 1 },
        { text: "giant", sequence: 2, bytes: 3_000_000, sessionId: "someone-else" },
        { text: "tail", sequence: 3 },
      ],
      expected: ["head", "tail"],
    },
    {
      // Not parsed: still stood in for (the file is this chat's) and dated
      // from the row's leading timestamp.
      name: "past the 8 MB parse bound",
      rows: [
        { text: "head", sequence: 1 },
        { text: "giant", sequence: 2, bytes: 9 * 1024 * 1024 },
        { text: "tail", sequence: 3 },
      ],
      expected: ["head", "omitted", "tail"],
    },
    {
      name: "past the 8 MB parse bound, of another chat",
      rows: [
        { text: "head", sequence: 1 },
        { text: "giant", sequence: 2, bytes: 9 * 1024 * 1024, sessionId: "someone-else" },
        { text: "tail", sequence: 3 },
      ],
      expected: ["head", "tail"],
    },
    {
      // Unparsed, but its usual start names the event's type: not a message.
      name: "past the 8 MB parse bound, a tool result",
      rows: [
        { text: "head", sequence: 1 },
        { text: "giant", sequence: 2, bytes: 9 * 1024 * 1024, eventType: "tool_result" },
        { text: "tail", sequence: 3 },
      ],
      expected: ["head", "omitted:not-a-message", "tail"],
    },
    {
      // An unusual start leaves the type unknown: possibly a message.
      name: "past the 8 MB parse bound, with an unusual start",
      rows: [
        { text: "head", sequence: 1 },
        { text: "giant", sequence: 2, bytes: 9 * 1024 * 1024, eventType: "tool_result", sequenceFirst: true },
        { text: "tail", sequence: 3 },
      ],
      expected: ["head", "omitted", "tail"],
    },
  ])("pages past a row above the page ceiling: $name", async ({ rows, crlf, expected }) => {
    const lines = rows.map((row) => {
      const line = envelopeLine({
        text: row.text,
        sequence: row.sequence,
        ...("sessionId" in row && row.sessionId ? { sessionId: row.sessionId } : {}),
        ...("bytes" in row && row.bytes ? { exactLineBytes: row.bytes } : {}),
        ...("eventType" in row && row.eventType ? { eventType: row.eventType } : {}),
        ...("sequenceFirst" in row && row.sequenceFirst ? { sequenceFirst: true } : {}),
      });
      return crlf ? line.replace(/\n$/, "\r\n") : line;
    });
    const { size, lineOffsets } = writeTranscript(lines);

    const seen: string[] = [];
    const cursors: number[] = [];
    let beforeOffset = size;
    for (let guard = 0; guard < 20 && beforeOffset > 0; guard += 1) {
      const page = await readTranscriptHistoryPage({
        transcriptPath,
        sessionId: SESSION_ID,
        beforeOffset,
        maxBytes: CHAT_EVENT_HISTORY_PAGE_MIN_BYTES,
      });
      expect(page.startOffset).toBeLessThan(beforeOffset);
      expect(lineOffsets).toContain(page.startOffset);
      expect(page.envelopeStartOffsets).toHaveLength(page.envelopes.length);
      expect(page.hasMore).toBe(page.startOffset > 0);
      cursors.push(page.startOffset);
      seen.unshift(...page.envelopes.map((envelope) => {
        if (envelope.event.type !== "system_notice") return eventText(envelope).replace(/x+$/, "");
        expect(envelope.event.status).toBe("history_row_omitted");
        expect(envelope.timestamp).toBe("2026-06-10T10:00:00.000Z");
        // Display-only: never the real row's sequence.
        expect(envelope.sequence).toBeUndefined();
        // "omitted" when transcript reads must report it as a possible message.
        return omittedHistoryRowMayHoldMessage(envelope) ? "omitted" : "omitted:not-a-message";
      }));
      beforeOffset = page.startOffset;
    }

    expect(beforeOffset).toBe(0);
    expect(seen).toEqual(expected);
    // The cursor stopped on every row start, the oversized one included.
    expect([...cursors].reverse()).toEqual(lineOffsets);
  });

  it("keeps byte cursors on line boundaries when lines contain multi-byte UTF-8", async () => {
    // Multi-byte payloads make byte length != char length; offsets must stay
    // byte-accurate or pages would split codepoints / skip lines.
    const emoji = "🚀汉字Ωé".repeat(1_000);
    const lines = [
      envelopeLine({ text: `early-${emoji}`, sequence: 0, exactLineBytes: 45_000 }),
      envelopeLine({ text: `multibyte-${emoji}`, sequence: 1 }),
      envelopeLine({ text: "tail-ascii", sequence: 2, exactLineBytes: 50_000 }),
    ];
    const { size, lineOffsets } = writeTranscript(lines);

    const collected: string[] = [];
    let beforeOffset = size;
    for (let guard = 0; guard < 50 && beforeOffset > 0; guard += 1) {
      const page = await readTranscriptHistoryPage({
        transcriptPath,
        sessionId: SESSION_ID,
        beforeOffset,
        maxBytes: CHAT_EVENT_HISTORY_PAGE_MIN_BYTES,
      });
      expect(page.startOffset).toBeLessThan(beforeOffset);
      expect(lineOffsets.includes(page.startOffset) || page.startOffset === 0).toBe(true);
      collected.unshift(...page.envelopes.map(eventText));
      beforeOffset = page.startOffset;
    }

    expect(collected).toHaveLength(3);
    expect(collected[0]!.startsWith("early-🚀汉字Ωé")).toBe(true);
    expect(collected[1]).toBe(`multibyte-${emoji}`);
    expect(collected[2]!.startsWith("tail-ascii")).toBe(true);
  });

  it("filters envelopes to the requested session while still advancing the cursor", async () => {
    const { size } = writeTranscript([
      envelopeLine({ text: "mine-1", sequence: 1 }),
      envelopeLine({ text: "other", sessionId: "someone-else", sequence: 2 }),
      envelopeLine({ text: "mine-2", sequence: 3 }),
    ]);
    const page = await readTranscriptHistoryPage({ transcriptPath, sessionId: SESSION_ID, beforeOffset: size });
    expect(page.envelopes.map(eventText)).toEqual(["mine-1", "mine-2"]);
    expect(page.startOffset).toBe(0);
    expect(page.hasMore).toBe(false);
  });

  it("returns identical pages for the same cursor while the file is concurrently appended", async () => {
    const lines = Array.from({ length: 4 }, (_, index) =>
      envelopeLine({ text: `stable-${index}`, sequence: index, exactLineBytes: 30_000 }));
    const { size } = writeTranscript(lines);

    const first = await readTranscriptHistoryPage({
      transcriptPath,
      sessionId: SESSION_ID,
      beforeOffset: size,
      maxBytes: CHAT_EVENT_HISTORY_PAGE_MIN_BYTES,
    });
    // Concurrent append after the cursor was issued.
    fs.appendFileSync(transcriptPath, envelopeLine({ text: "appended-later", sequence: 99 }), "utf8");
    const second = await readTranscriptHistoryPage({
      transcriptPath,
      sessionId: SESSION_ID,
      beforeOffset: size,
      maxBytes: CHAT_EVENT_HISTORY_PAGE_MIN_BYTES,
    });

    expect(second.startOffset).toBe(first.startOffset);
    expect(second.hasMore).toBe(first.hasMore);
    expect(second.envelopes.map(eventText)).toEqual(first.envelopes.map(eventText));
    expect(second.envelopes.map(eventText)).not.toContain("appended-later");
  });
});

describe("readTranscriptHistoryPageBeforeSequence", () => {
  const sequenceOf = (envelope: AgentChatEventEnvelope) => envelope.sequence;

  it("pages the persisted events older than a sequence, oldest first, within the byte cap", async () => {
    // 400 rows of 1 KB, with an unsequenced legacy row and a foreign session
    // row mixed in; probes must skip both.
    const lines: string[] = [];
    for (let sequence = 1; sequence <= 400; sequence += 1) {
      lines.push(envelopeLine({ text: `row-${sequence}`, sequence, exactLineBytes: 1_024 }));
      if (sequence === 150) lines.push(envelopeLine({ text: "legacy-unsequenced", exactLineBytes: 1_024 }));
      if (sequence === 151) lines.push(envelopeLine({ text: "other", sessionId: "other", sequence: 9_999, exactLineBytes: 1_024 }));
    }
    const { lineOffsets } = writeTranscript(lines);

    const page = await readTranscriptHistoryPageBeforeSequence({
      transcriptPath,
      sessionId: SESSION_ID,
      beforeSequence: 300,
      maxBytes: 64 * 1024,
    });
    const sequences = page.envelopes.map(sequenceOf);
    expect(sequences[sequences.length - 1]).toBe(299);
    expect(sequences).toEqual(Array.from({ length: 64 }, (_, index) => 236 + index));
    expect(page.hasMore).toBe(true);
    // Row offsets stay exact, so a later chat_tool_result hint still works.
    expect(page.envelopeStartOffsets[0]).toBe(lineOffsets[lines.findIndex((line) => line.includes("row-236x"))]);

    // Paging continues by the oldest sequence the client kept.
    const older = await readTranscriptHistoryPageBeforeSequence({
      transcriptPath,
      sessionId: SESSION_ID,
      beforeSequence: 152,
      maxBytes: 64 * 1024,
    });
    const olderSequences = older.envelopes.map(sequenceOf);
    expect(olderSequences[olderSequences.length - 1]).toBe(151);
    expect(olderSequences.every((sequence) => sequence == null || sequence < 152)).toBe(true);
    // The unsequenced legacy row is in the byte range and comes back in order.
    expect(older.envelopes.some((envelope) => (envelope.event as { text: string }).text.startsWith("legacy-unsequenced"))).toBe(true);
  });

  it("reaches the head and reports no more history", async () => {
    writeTranscript(Array.from({ length: 5 }, (_, index) => envelopeLine({ text: `r${index + 1}`, sequence: index + 1 })));
    const page = await readTranscriptHistoryPageBeforeSequence({
      transcriptPath,
      sessionId: SESSION_ID,
      beforeSequence: 4,
    });
    expect(page.envelopes.map(sequenceOf)).toEqual([1, 2, 3]);
    expect(page.hasMore).toBe(false);
    expect(page.startOffset).toBe(0);
    const empty = await readTranscriptHistoryPageBeforeSequence({ transcriptPath, sessionId: SESSION_ID, beforeSequence: 1 });
    expect(empty.envelopes).toEqual([]);
    expect(empty.hasMore).toBe(false);
  });

  it("answers a sequence past the end with the newest page, and finds offsets for sparse sequences", async () => {
    const { size, lineOffsets } = writeTranscript([2, 4, 6, 8].map((sequence) => envelopeLine({ text: `s${sequence}`, sequence })));
    expect(await findTranscriptOffsetForSequence({ transcriptPath, sessionId: SESSION_ID, sequence: 5 })).toBe(lineOffsets[2]);
    expect(await findTranscriptOffsetForSequence({ transcriptPath, sessionId: SESSION_ID, sequence: 1 })).toBe(0);
    expect(await findTranscriptOffsetForSequence({ transcriptPath, sessionId: SESSION_ID, sequence: 99 })).toBe(size);
    const page = await readTranscriptHistoryPageBeforeSequence({ transcriptPath, sessionId: SESSION_ID, beforeSequence: 99 });
    expect(page.envelopes.map(sequenceOf)).toEqual([2, 4, 6, 8]);
  });

  // The client's next request is its oldest sequence, so a sequence-cursor
  // reply must hold a sequenced row it can see, older than the cursor, or say
  // `hasMore: false`: else it asks for the same page forever. Rows 1 and 2
  // sit below each run; `isVisible` is the service's filter (Codex subagent
  // rows hidden).
  const MB9 = 9 * 1024 * 1024;
  type Fill = "big" | "big9" | "otherBig9" | "other1k" | "legacy1k" | "subagent1k";
  it.each<{ name: string; fill: Array<[Fill, number]> }>([
    { name: "one big row", fill: [["big", 1]] },
    { name: "a run of big rows past the parse bound", fill: [["big9", 3]] },
    { name: "another chat's big row", fill: [["otherBig9", 1]] },
    { name: "two of another chat's big rows", fill: [["otherBig9", 2]] },
    { name: "a big row over windows of another chat's rows", fill: [["other1k", 200], ["big", 1]] },
    { name: "windows of another chat's rows", fill: [["other1k", 200]] },
    { name: "a big row over pages of legacy unsequenced rows", fill: [["legacy1k", 200], ["big", 1]] },
    { name: "pages of legacy unsequenced rows", fill: [["legacy1k", 200]] },
    { name: "a big row over pages of hidden subagent rows", fill: [["subagent1k", 200], ["big", 1]] },
    { name: "pages of hidden subagent rows", fill: [["subagent1k", 200]] },
  ])("moves a sequence cursor past $name", async ({ fill }) => {
    let sequence = 3;
    const lines = [envelopeLine({ text: "r1", sequence: 1 }), envelopeLine({ text: "r2", sequence: 2 })];
    let ownBigRows = 0;
    for (const [kind, count] of fill) {
      for (let index = 0; index < count; index += 1) {
        if (kind === "big" || kind === "big9") ownBigRows += 1;
        lines.push(envelopeLine({
          text: kind,
          ...(kind === "legacy1k" ? {} : { sequence: sequence++ }),
          ...(kind === "otherBig9" || kind === "other1k" ? { sessionId: "someone-else" } : {}),
          ...(kind === "subagent1k" ? { targetKind: "codex_subagent" } : {}),
          exactLineBytes: kind === "big" ? 3_000_000 : kind.endsWith("9") ? MB9 : 1_024,
        }));
      }
    }
    lines.push(envelopeLine({ text: "top", sequence }));
    writeTranscript(lines);
    const isVisible = (envelope: AgentChatEventEnvelope) => envelope.provenance?.targetKind !== "codex_subagent";
    const page = await readTranscriptHistoryPageBeforeSequence({
      transcriptPath,
      sessionId: SESSION_ID,
      beforeSequence: sequence,
      maxBytes: CHAT_EVENT_HISTORY_PAGE_MIN_BYTES,
      isVisible,
    });
    const seen = page.envelopes.filter(isVisible);
    expect(seen.filter((envelope) => typeof envelope.sequence === "number").map((envelope) => envelope.sequence))
      .toEqual([1, 2]);
    expect(seen.filter((envelope) => envelope.event.type === "system_notice")).toHaveLength(ownBigRows);
    expect(page.envelopeStartOffsets).toHaveLength(page.envelopes.length);
    expect(page.hasMore).toBe(false);
  });

  it("never returns a row at or above the cursor from a file whose numbering restarted", async () => {
    // Legacy: numbering restarted at 1 after a host restart.
    writeTranscript([1, 2, 3, 1, 2, 3].map((sequence, index) => envelopeLine({ text: `r${index}`, sequence })));
    const page = await readTranscriptHistoryPageBeforeSequence({ transcriptPath, sessionId: SESSION_ID, beforeSequence: 3 });
    expect(page.envelopes.every((envelope) => (envelope.sequence ?? 0) < 3)).toBe(true);
    expect(page.envelopeStartOffsets).toHaveLength(page.envelopes.length);
  });
});

describe("anchored history window and newer pages", () => {
  const sequenceOf = (envelope: AgentChatEventEnvelope) => envelope.sequence;

  /** `count` rows of 1 KB with sequences 1..count. */
  function writeSequencedRows(count: number, lineBytes = 1_024) {
    const lines = Array.from({ length: count }, (_, index) =>
      envelopeLine({ text: `row-${index + 1}`, sequence: index + 1, exactLineBytes: lineBytes }));
    return { lines, ...writeTranscript(lines) };
  }

  /** Every sequence from the window to both ends, by the window's own cursors. */
  async function walkBothWays(path: string, window: { startOffset: number; hasMore: boolean; endOffset: number; hasNewer: boolean; envelopes: AgentChatEventEnvelope[] }) {
    const sequences = window.envelopes.map(sequenceOf);
    let before = window.startOffset;
    let more = window.hasMore;
    while (more) {
      const page = await readTranscriptHistoryPage({ transcriptPath: path, sessionId: SESSION_ID, beforeOffset: before });
      expect(page.startOffset).toBeLessThan(before);
      sequences.unshift(...page.envelopes.map(sequenceOf));
      before = page.startOffset;
      more = page.hasMore;
    }
    let after = window.endOffset;
    let newer = window.hasNewer;
    while (newer) {
      const page = await readTranscriptHistoryPageAfterOffset({ transcriptPath: path, sessionId: SESSION_ID, afterOffset: after });
      expect(page.startOffset).toBe(after);
      expect(page.endOffset).toBeGreaterThan(after);
      sequences.push(...page.envelopes.map(sequenceOf));
      after = page.endOffset;
      newer = page.hasNewer;
    }
    return { sequences, after };
  }

  it.each([
    { name: "early", target: 3 },
    { name: "middle", target: 1_000 },
    { name: "late", target: 1_998 },
  ])("reads a bounded window around an $name sequence, and its cursors reach both ends with no gap or overlap", async ({ target }) => {
    const { size, lineOffsets } = writeSequencedRows(2_000);
    const window = await readTranscriptHistoryWindowAroundSequence({
      transcriptPath,
      sessionId: SESSION_ID,
      aroundSequence: target,
    });
    const sequences = window.envelopes.map(sequenceOf);
    expect(sequences).toContain(target);
    expect(window.anchorOffset).toBe(lineOffsets[target - 1]);
    // Bounded: one quarter page back (the 64 KB minimum) and one page forward.
    expect(window.envelopes.length).toBeLessThanOrEqual(64 + 256);
    expect(sequences.filter((sequence) => (sequence ?? 0) < target).length).toBeLessThanOrEqual(64);
    expect(window.startOffset).toBe(window.envelopeStartOffsets[0]);
    expect(window.hasMore).toBe(window.startOffset > 0);
    expect(window.hasNewer).toBe(window.endOffset < size);
    expect(lineOffsets.includes(window.endOffset) || window.endOffset === size).toBe(true);

    const walked = await walkBothWays(transcriptPath, window);
    expect(walked.sequences).toEqual(Array.from({ length: 2_000 }, (_, index) => index + 1));
    expect(walked.after).toBe(size);
  });

  it("answers the first and last sequences at the file's edges", async () => {
    const { size } = writeSequencedRows(50);
    const first = await readTranscriptHistoryWindowAroundSequence({ transcriptPath, sessionId: SESSION_ID, aroundSequence: 1 });
    expect(first.startOffset).toBe(0);
    expect(first.hasMore).toBe(false);
    expect(first.envelopes.map(sequenceOf)).toEqual(Array.from({ length: 50 }, (_, index) => index + 1));
    expect(first.endOffset).toBe(size);
    expect(first.hasNewer).toBe(false);

    const last = await readTranscriptHistoryWindowAroundSequence({ transcriptPath, sessionId: SESSION_ID, aroundSequence: 50 });
    expect(last.envelopes.map(sequenceOf)).toContain(50);
    expect(last.endOffset).toBe(size);
    expect(last.hasNewer).toBe(false);
  });

  it("answers a sequence past the end, or a transcript with no sequences, with the newest page", async () => {
    const { size } = writeSequencedRows(20);
    const past = await readTranscriptHistoryWindowAroundSequence({ transcriptPath, sessionId: SESSION_ID, aroundSequence: 999 });
    expect(past.anchorOffset).toBe(size);
    expect(past.envelopes.map(sequenceOf)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    expect(past.hasNewer).toBe(false);

    writeTranscript([envelopeLine({ text: "legacy-a" }), envelopeLine({ text: "legacy-b" })]);
    const legacy = await readTranscriptHistoryWindowAroundSequence({ transcriptPath, sessionId: SESSION_ID, aroundSequence: 1 });
    expect(legacy.envelopes.map(eventText)).toEqual(["legacy-a", "legacy-b"]);
    expect(legacy.hasNewer).toBe(false);
  });

  it("reads the same window from a compressed transcript", async () => {
    writeSequencedRows(600);
    const plain = await readTranscriptHistoryWindowAroundSequence({ transcriptPath, sessionId: SESSION_ID, aroundSequence: 300 });
    const compressedPath = `${transcriptPath}.gz`;
    fs.writeFileSync(compressedPath, gzipSync(fs.readFileSync(transcriptPath)));
    fs.unlinkSync(transcriptPath);
    const compressed = await readTranscriptHistoryWindowAroundSequence({
      transcriptPath: compressedPath,
      sessionId: SESSION_ID,
      aroundSequence: 300,
    });
    expect(compressed).toEqual(plain);
    const walked = await walkBothWays(compressedPath, compressed);
    expect(walked.sequences).toEqual(Array.from({ length: 600 }, (_, index) => index + 1));
  });

  it("reaches a match at the head of a transcript larger than the 32 MB client window in one bounded read", async () => {
    // 34 MB: 340 rows of 100 KB. Paging from the tail would need the whole file.
    writeSequencedRows(340, 100_000);
    const window = await readTranscriptHistoryWindowAroundSequence({ transcriptPath, sessionId: SESSION_ID, aroundSequence: 4 });
    const sequences = window.envelopes.map(sequenceOf);
    expect(sequences).toContain(4);
    expect(sequences.length).toBeLessThanOrEqual(5);
    expect(window.hasNewer).toBe(true);
  });

  it("keeps a row still being written out of a newer page, and ends there", async () => {
    const { size, lines } = writeSequencedRows(3, 200);
    fs.appendFileSync(transcriptPath, lines[0]!.slice(0, 50).replace(/"sequence":1/, "\"sequence\":4"));
    const page = await readTranscriptHistoryPageAfterOffset({ transcriptPath, sessionId: SESSION_ID, afterOffset: 0 });
    expect(page.envelopes.map(sequenceOf)).toEqual([1, 2, 3]);
    expect(page.endOffset).toBe(size);
    expect(page.hasNewer).toBe(false);

    const atEnd = await readTranscriptHistoryPageAfterOffset({ transcriptPath, sessionId: SESSION_ID, afterOffset: size + 999 });
    expect(atEnd.envelopes).toEqual([]);
    expect(atEnd.hasNewer).toBe(false);
  });

  it("moves a cursor inside a row to the next row start", async () => {
    const { lineOffsets } = writeSequencedRows(5, 300);
    const page = await readTranscriptHistoryPageAfterOffset({
      transcriptPath,
      sessionId: SESSION_ID,
      afterOffset: lineOffsets[1]! + 10,
    });
    expect(page.startOffset).toBe(lineOffsets[2]);
    expect(page.envelopes.map(sequenceOf)).toEqual([3, 4, 5]);
    expect(page.envelopeStartOffsets).toEqual(lineOffsets.slice(2));
  });

  it("reads the row after a large row a cursor sat inside in full, not as a stand-in", async () => {
    // Reaching the large row's end uses all but ~110 bytes of the widest read.
    const lines = [
      envelopeLine({ text: "r1", sequence: 1 }),
      envelopeLine({ text: "large", sequence: 2, exactLineBytes: CHAT_EVENT_HISTORY_PAGE_MAX_BYTES - 100 }),
      envelopeLine({ text: "r3", sequence: 3, exactLineBytes: 300 }),
      envelopeLine({ text: "r4", sequence: 4, exactLineBytes: 300 }),
    ];
    const { lineOffsets, size } = writeTranscript(lines);
    const page = await readTranscriptHistoryPageAfterOffset({
      transcriptPath,
      sessionId: SESSION_ID,
      afterOffset: lineOffsets[1]! + 10,
      maxBytes: CHAT_EVENT_HISTORY_PAGE_MIN_BYTES,
    });
    expect(page.envelopes.map(sequenceOf)).toEqual([3, 4]);
    expect(page.envelopeStartOffsets).toEqual(lineOffsets.slice(2));
    expect(page.endOffset).toBe(size);
    expect(page.hasNewer).toBe(false);
  });

  it("steps over a row too large to page with a stand-in, and never stalls", async () => {
    const lines = [
      envelopeLine({ text: "r1", sequence: 1 }),
      envelopeLine({ text: "big", sequence: 2, eventType: "tool_result", exactLineBytes: 3_000_000 }),
      envelopeLine({ text: "r3", sequence: 3 }),
    ];
    const { lineOffsets, size } = writeTranscript(lines);
    const page = await readTranscriptHistoryPageAfterOffset({
      transcriptPath,
      sessionId: SESSION_ID,
      afterOffset: lineOffsets[1]!,
      maxBytes: CHAT_EVENT_HISTORY_PAGE_MIN_BYTES,
    });
    expect(page.envelopes).toHaveLength(1);
    expect(page.envelopes[0]!.event.type).toBe("system_notice");
    expect(omittedHistoryRowMayHoldMessage(page.envelopes[0]!)).toBe(false);
    expect(page.endOffset).toBe(lineOffsets[2]);
    expect(page.hasNewer).toBe(true);
    const next = await readTranscriptHistoryPageAfterOffset({ transcriptPath, sessionId: SESSION_ID, afterOffset: page.endOffset });
    expect(next.envelopes.map(sequenceOf)).toEqual([3]);
    expect(next.endOffset).toBe(size);
  });

  it("returns identical newer pages for the same cursor while the file is appended", async () => {
    const { lineOffsets } = writeSequencedRows(400);
    const first = await readTranscriptHistoryPageAfterOffset({
      transcriptPath,
      sessionId: SESSION_ID,
      afterOffset: lineOffsets[10]!,
      maxBytes: CHAT_EVENT_HISTORY_PAGE_MIN_BYTES,
    });
    fs.appendFileSync(transcriptPath, envelopeLine({ text: "appended-later", sequence: 401 }));
    const again = await readTranscriptHistoryPageAfterOffset({
      transcriptPath,
      sessionId: SESSION_ID,
      afterOffset: lineOffsets[10]!,
      maxBytes: CHAT_EVENT_HISTORY_PAGE_MIN_BYTES,
    });
    expect(again).toEqual(first);
  });
});
