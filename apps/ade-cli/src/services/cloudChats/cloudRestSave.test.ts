import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { CLOUD_CAPSULE_MAX_BYTES, CLOUD_CAPSULE_MAX_PART_BYTES, CLOUD_PR_WAKE_MAX_PER_COMPUTER } from "../../../../account-directory/src/cloud/contract";
import type { CloudApiClient } from "../../../../desktop/src/shared/cloudApiClient";
import type { AdeRuntime } from "../../bootstrap";
import type { CloudChatUploadPendingResult } from "./cloudChatUploader";
import { createCloudRestSave, splitCapsule } from "./cloudRestSave";
import type { PrWatchRestSnapshot } from "../../../../desktop/src/main/services/prs/prWatchService";

describe("splitCapsule", () => {
  const bytes = (length: number) => Uint8Array.from({ length }, (_, index) => index % 251);

  it.each([
    ["one byte", 1, 1],
    ["exactly one part", CLOUD_CAPSULE_MAX_PART_BYTES, 1],
    ["one byte over a part", CLOUD_CAPSULE_MAX_PART_BYTES + 1, 2],
    ["exactly the capsule cap", CLOUD_CAPSULE_MAX_BYTES, Math.ceil(CLOUD_CAPSULE_MAX_BYTES / CLOUD_CAPSULE_MAX_PART_BYTES)],
  ])("splits %s into parts the server takes, in order, with nothing lost", (_label, length, partCount) => {
    const input = bytes(length);
    const parts = splitCapsule(input)!;
    expect(parts).toHaveLength(partCount);
    for (const part of parts) {
      expect(part.byteLength).toBeGreaterThan(0);
      expect(part.byteLength).toBeLessThanOrEqual(CLOUD_CAPSULE_MAX_PART_BYTES);
    }
    expect(Buffer.concat(parts.map((part) => Buffer.from(part))).equals(Buffer.from(input))).toBe(true);
  });

  it.each([
    ["an empty capsule", 0],
    ["a capsule over the cap", CLOUD_CAPSULE_MAX_BYTES + 1],
  ])("saves no parts for %s (the restore replays the transcript)", (_label, length) => {
    expect(splitCapsule(bytes(length))).toBeNull();
  });
});

describe("createCloudRestSave capsules", () => {
  /** One Claude chat on an open project; the account server keeps what it is sent. */
  const setup = (forkTransport: Record<string, unknown> = { provider: "claude", kind: "claude-jsonl", nativeSessionId: "native-1", mainFile: { name: "native-1.jsonl", contentBase64Gzip: gzipSync("hi").toString("base64"), uncompressedBytes: 2 } }) => {
    const chat = { lastActivityAt: "2026-11-20T10:00:00.000Z" };
    let idle = true;
    let onPrepare = () => {};
    let hang = false;
    // ADE's transcript as the capsule copies it: its newest turn ended at 10:00, event 3.
    const transcript = gzipSync(Buffer.from([
      { sessionId: "chat-1", timestamp: "2026-11-20T09:59:00.000Z", sequence: 2, event: { type: "user_message", text: "Fix it." } },
      { sessionId: "chat-1", timestamp: "2026-11-20T10:00:00.000Z", sequence: 3, event: { type: "done", status: "completed" } },
      { sessionId: "chat-1", timestamp: "2026-11-20T10:00:01.000Z", sequence: 4, event: { type: "status", text: "idle" } },
    ].map((line) => JSON.stringify(line)).join("\n"))).toString("base64");
    const prepareCloudRestCapsule = vi.fn(async (args: { sourceSessionId: string }) => {
      onPrepare();
      // A preparation that never ends: the save's own end comes first.
      if (hang) {
        setImmediate(() => vi.advanceTimersByTime(60_000));
        return await new Promise<never>(() => {});
      }
      return {
        capsule: {
          version: 1,
          source: { provider: "claude", sessionId: args.sourceSessionId },
          forkTransport,
          transcriptEnvelopes: { contentBase64Gzip: transcript, uncompressedBytes: 2, truncated: false },
        },
      };
    });
    const runtime = {
      projectId: "project-1",
      projectRoot: "/nowhere",
      sessionService: {
        list: () => [{ id: "chat-1", toolType: "claude-chat", laneId: "lane-1", tracked: true, transcriptPath: null, status: "completed", startedAt: chat.lastActivityAt, lastActivityAt: chat.lastActivityAt }],
      },
      laneService: { list: async () => [] },
      agentChatService: {
        getSessionSummary: async () => ({ provider: "claude", model: "claude-sonnet-5", modelId: "anthropic/claude-sonnet-5", surface: "work", lastActivityAt: chat.lastActivityAt }),
        prepareCloudRestCapsule,
      },
    } as unknown as AdeRuntime;
    const uploaded: Array<{ part: number; bytes: Uint8Array }> = [];
    const commits: Array<Record<string, unknown>> = [];
    const api = {
      putCapsulePart: vi.fn(async (_machine: string, _chat: string, part: number, _instance: string, bytes: Uint8Array) => {
        uploaded.push({ part, bytes });
        return { ok: true, bytes: bytes.byteLength, uploadId: "0".repeat(32) };
      }),
      commitCapsule: vi.fn(async (_machine: string, _chat: string, body: Record<string, unknown>) => {
        commits.push(body);
        return {};
      }),
      putEventWakes: async () => null,
    } as unknown as CloudApiClient;
    const adeHome = fs.mkdtempSync(path.join(os.tmpdir(), "ade-rest-save-"));
    const saver = createCloudRestSave({
      adeHome,
      instanceId: "instance-1",
      logger: { info: () => {}, warn: () => {} },
      api: async () => api,
      machineKey: () => "machine-1",
      openRuntimes: async () => [{ projectId: "project-1", runtime }],
      flushChats: async () => ({}) as CloudChatUploadPendingResult,
      accountUserId: () => null,
    });
    const idleSave = () => saver.save({ budgetMs: 60_000, reason: "idle", stillIdle: () => idle });
    return {
      adeHome,
      chat,
      hangPrepare: (next: boolean) => {
        hang = next;
      },
      uploaded,
      commits,
      prepareCloudRestCapsule,
      idleSave,
      useComputerWhilePacking: () => {
        onPrepare = () => {
          idle = false;
        };
      },
      leaveIdle: () => {
        onPrepare = () => {};
        idle = true;
      },
    };
  };

  it("the idle step saves a changed chat's history once, and again only after the chat changes", async () => {
    const rest = setup();
    expect((await rest.idleSave()).capsules).toBe(1);
    expect(rest.commits).toEqual([expect.objectContaining({ provider: "claude", transportKind: "claude-jsonl", sessionKind: "chat", laneId: "lane-1", parts: 1 })]);
    // What the restore reads: the provider's history, without the capsule's own transcript copy.
    const saved = JSON.parse(gunzipSync(Buffer.from(rest.uploaded[0]!.bytes)).toString("utf8")) as { v: number; capsule: Record<string, unknown>; transcriptEnd: unknown };
    expect(saved.v).toBe(1);
    expect(saved.capsule.forkTransport).toMatchObject({ kind: "claude-jsonl", nativeSessionId: "native-1" });
    expect(saved.capsule.transcriptEnvelopes).toBeUndefined();
    // Where the chat stood: its newest turn, so a restore can tell the capsule is older than the chat.
    expect(saved.transcriptEnd).toEqual({ at: "2026-11-20T10:00:00.000Z", sequence: 3 });

    expect((await rest.idleSave()).capsules).toBe(0);
    expect(rest.prepareCloudRestCapsule).toHaveBeenCalledTimes(1);

    rest.chat.lastActivityAt = "2026-11-20T11:00:00.000Z";
    expect((await rest.idleSave()).capsules).toBe(1);
    expect(rest.commits).toHaveLength(2);
  });

  it("sends no part once the computer is in use, so the capsule saved before stays whole, and sends it at the next save", async () => {
    const rest = setup();
    rest.useComputerWhilePacking();
    expect((await rest.idleSave()).capsules).toBe(0);
    expect(rest.uploaded).toHaveLength(0);

    rest.leaveIdle();
    expect((await rest.idleSave()).capsules).toBe(1);
    expect(rest.uploaded.map((entry) => entry.part)).toEqual([1]);
  });

  it("waits for a capsule no longer than the save's own time, and tries it again at the next save", async () => {
    const rest = setup();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      rest.hangPrepare(true);
      expect(await rest.idleSave()).toMatchObject({ capsules: 0, skipped: 1 });
      expect(rest.uploaded).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }

    rest.hangPrepare(false);
    expect((await rest.idleSave()).capsules).toBe(1);
    expect(rest.prepareCloudRestCapsule).toHaveBeenCalledTimes(2);
  });

  it("sends the provider's history redacted: a key in a tool result is gone, and every line still parses for the resume", async () => {
    const key = "sk-ant-api03-" + "a".repeat(40);
    const signature = "Ab+/".repeat(100);
    const pack = (text: string) => ({ contentBase64Gzip: gzipSync(Buffer.from(text, "utf8")).toString("base64"), uncompressedBytes: Buffer.byteLength(text, "utf8") });
    const main = [
      { type: "assistant", uuid: "u1", message: { content: [{ type: "thinking", thinking: "Use the key.", signature }] } },
      { type: "user", uuid: "u2", parentUuid: "u1", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: `ANTHROPIC_API_KEY=${key}` }] }, toolUseResult: { stdout: `export TOKEN=${key}`, token: "plain-value" } },
    ].map((line) => JSON.stringify(line)).join("\n")
      // A number JavaScript can't hold, on a line that is redacted: written back as it was.
      + `\n{"type":"user","uuid":"u3","runId":9007199254740993,"ratio":1.0,"message":{"content":"key ${key}"}}\n`;
    const privateKey = `-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----`;
    const rest = setup({
      provider: "claude",
      kind: "claude-jsonl",
      nativeSessionId: "native-1",
      mainFile: { name: "native-1.jsonl", ...pack(main) },
      sideFiles: [
        { relPath: "native-1/subagents/agent-1.jsonl", ...pack(`${JSON.stringify({ type: "user", message: { content: `key ${key}` } })}\n`) },
        { relPath: "native-1/tool-results/t1.txt", ...pack(`line one\nkey=${key}\n`) },
        // A JSON record, then a private key over several lines of text.
        { relPath: "native-1/tool-results/t2.txt", ...pack(`{"ok":true}\n${privateKey}\nafter\n`) },
      ],
    });
    // A capsule saved before this redaction, for the chat as it is now: it is sent again, redacted.
    fs.mkdirSync(path.join(rest.adeHome, "cloud"), { recursive: true });
    fs.writeFileSync(path.join(rest.adeHome, "cloud", "rest-save.json"), JSON.stringify({
      v: 1,
      machineKey: "machine-1",
      capsules: { "chat-1": `${rest.chat.lastActivityAt}|anthropic/claude-sonnet-5` },
    }));
    expect((await rest.idleSave()).capsules).toBe(1);
    const saved = JSON.parse(gunzipSync(Buffer.from(rest.uploaded[0]!.bytes)).toString("utf8")) as {
      capsule: { forkTransport: { mainFile: { contentBase64Gzip: string; uncompressedBytes: number }; sideFiles: Array<{ relPath: string; contentBase64Gzip: string; uncompressedBytes: number }> } };
    };
    const unpack = (file: { contentBase64Gzip: string; uncompressedBytes: number }) => {
      const text = gunzipSync(Buffer.from(file.contentBase64Gzip, "base64")).toString("utf8");
      // The restore refuses a file whose size does not match.
      expect(Buffer.byteLength(text, "utf8")).toBe(file.uncompressedBytes);
      return text;
    };
    const { forkTransport } = saved.capsule;
    const all = [forkTransport.mainFile, ...forkTransport.sideFiles].map(unpack).join("\n");
    expect(all).not.toContain(key);
    expect(all).not.toContain("plain-value");
    expect(all).not.toContain("MIIEvQIBADANBgkqhkiG9w0BAQEFAASC");

    const lines = unpack(forkTransport.mainFile).trim().split("\n").map((line) => JSON.parse(line) as Record<string, any>);
    expect(lines).toHaveLength(3);
    expect(unpack(forkTransport.mainFile)).toContain('"runId":9007199254740993,"ratio":1.0,');
    // What the resume reads back as it is: ids and the thinking signature.
    expect(lines[0]!.message.content[0].signature).toBe(signature);
    expect(lines[1]).toMatchObject({ uuid: "u2", parentUuid: "u1", message: { content: [{ type: "tool_result", tool_use_id: "t1" }] } });
    expect(forkTransport.sideFiles.map((file) => file.relPath)).toEqual(["native-1/subagents/agent-1.jsonl", "native-1/tool-results/t1.txt", "native-1/tool-results/t2.txt"]);
    expect(unpack(forkTransport.sideFiles[1]!)).toContain("line one");
    expect(unpack(forkTransport.sideFiles[2]!)).toMatch(/^\{"ok":true\}\n[\s\S]*\nafter\n$/);
  });
});

describe("createCloudRestSave @ menu", () => {
  it("saves each project's @ menu once and again only after it changes; a refused, unkept or partial save keeps the menu saved before and tries again", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-rest-mentions-"));
    fs.mkdirSync(path.join(root, ".git"));
    fs.writeFileSync(path.join(root, ".git", "config"), '[remote "origin"]\n\turl = https://github.com/acme/widgets.git\n');
    const worktree = fs.mkdtempSync(path.join(os.tmpdir(), "ade-rest-mentions-lane-"));
    let title = "upload-fix";
    let complete = true;
    const runtime = {
      projectId: "project-1",
      projectRoot: root,
      sessionService: { list: () => [] },
      laneService: {
        list: async () => [
          { id: "lane-main", laneType: "primary", worktreePath: root },
          { id: "lane-1", laneType: "worktree", worktreePath: worktree },
        ],
      },
      agentChatService: { listMentionSnapshotRows: async () => ({ rows: [{ kind: "lane", id: "lane-1", title }], complete }) },
      fileService: {
        listQuickOpenPaths: vi.fn(async () => [
          { path: "src", score: 99, isDirectory: true },
          { path: "src/app.ts", score: 98 },
        ]),
      },
    } as unknown as AdeRuntime;
    let refuse = false;
    let kept = false;
    const saved: Array<{ projectKey: string; snapshot: Record<string, unknown> }> = [];
    const api = {
      putMentionSnapshot: vi.fn(async (_machine: string, body: { projectKey: string; snapshot: Record<string, unknown> }) => {
        if (refuse) throw new Error("ADE Cloud has no such computer.");
        saved.push(body);
        return { ok: true, kept };
      }),
      putGitSummary: async () => ({ kept: false }),
      putEventWakes: async () => null,
    } as unknown as CloudApiClient;
    const options = {
      adeHome: fs.mkdtempSync(path.join(os.tmpdir(), "ade-rest-save-")),
      instanceId: "instance-1",
      logger: { info: () => {}, warn: () => {} },
      api: async () => api,
      machineKey: () => "machine-1",
      openRuntimes: async () => [{ projectId: "project-1", runtime }],
      flushChats: async () => ({}) as CloudChatUploadPendingResult,
      accountUserId: () => null,
    };
    const saver = createCloudRestSave(options);
    // Set to run the save out of time before the PR step.
    let budgetSpent = false;
    let clockSpy: { mockRestore: () => void } | null = null;
    const stillIdle = () => {
      if (budgetSpent && !clockSpy) {
        const late = Date.now() + 10 * 60_000;
        clockSpy = vi.spyOn(Date, "now").mockReturnValue(late);
      }
      return true;
    };
    const save = async () => {
      try {
        await saver.save({ budgetMs: 60_000, reason: "idle", stillIdle });
      } finally {
        clockSpy?.mockRestore();
        clockSpy = null;
      }
    };

    await save();
    // The computer's own lane: its main checkout is left out, as the lane lists leave it out.
    expect(saved).toEqual([{
      instanceId: "instance-1",
      projectKey: "github.com/acme/widgets",
      snapshot: expect.objectContaining({
        rows: [{ kind: "lane", id: "lane-1", title: "upload-fix" }],
        files: { "lane-1": { files: ["src/app.ts"], directories: ["src"], truncated: false } },
      }),
    }]);
    await save();
    expect(api.putMentionSnapshot).toHaveBeenCalledTimes(1);

    // A roster that failed to read never replaces the menu saved before.
    title = "upload-fix-2";
    complete = false;
    await save();
    expect(api.putMentionSnapshot).toHaveBeenCalledTimes(1);
    complete = true;
    refuse = true;
    await save();
    refuse = false;
    // The server already holds a newer copy (the clock went back): not recorded, so it goes again.
    kept = true;
    await save();
    kept = false;
    await save();
    await save();
    expect(api.putMentionSnapshot).toHaveBeenCalledTimes(4);
    expect(saved.map((body) => (body.snapshot.rows as Array<{ title: string }>)[0]!.title)).toEqual(["upload-fix", "upload-fix-2", "upload-fix-2"]);

    // A computer that lost its record still sends a failed roster only marked partial: the server keeps what it holds.
    complete = false;
    await createCloudRestSave({ ...options, adeHome: fs.mkdtempSync(path.join(os.tmpdir(), "ade-rest-save-")) })
      .save({ budgetMs: 60_000, reason: "idle", stillIdle: () => true });
    expect(saved.map((body) => (body as { partial?: boolean }).partial ?? false)).toEqual([false, false, false, true]);
  });
});

describe("createCloudRestSave PR wakes", () => {
  // The server watches a resting computer's PRs and wakes it on news; it
  // compares against what the computer last sent, so each rest sends the
  // whole list. One left on the server after its watch ended wakes a paid
  // computer for nothing; one the server can't watch needs the computer's own wake.
  it("sends every rest's watches (one per PR, CI pending when any watch waits on it), clears once when none are left, keeps the server's list when a read fails, and says whether the server watches them", async () => {
    const oldSha = "a".repeat(40);
    const shaOf8 = "b".repeat(40);
    const snapshot = (patch: Partial<PrWatchRestSnapshot>): PrWatchRestSnapshot => ({
      repoOwner: "acme", repoName: "widgets", githubPrNumber: 7,
      headSha: null, updatedAt: null, checksPending: false, ...patch,
    });
    let watches: PrWatchRestSnapshot[] = [
      snapshot({ headSha: oldSha, updatedAt: "2026-12-01T10:00:00.000Z", checksPending: true }),
      snapshot({ repoOwner: "ACME", headSha: null, updatedAt: "2026-12-01T11:00:00.000Z" }),
      snapshot({ githubPrNumber: 8, headSha: shaOf8, updatedAt: "2026-12-01T09:00:00.000Z" }),
      // A repository the server would refuse is left out; it never costs the others their wakes.
      snapshot({ repoOwner: "acme/evil", githubPrNumber: 9 }),
      snapshot({ repoName: "..", githubPrNumber: 10 }),
    ];
    let readFails = false;
    const runtime = {
      projectId: "project-1",
      projectRoot: fs.mkdtempSync(path.join(os.tmpdir(), "ade-rest-prs-")),
      sessionService: { list: () => [] },
      laneService: { list: async () => [] },
      prWatchService: {
        listActiveWatchSnapshots: () => {
          if (readFails) throw new Error("db closed");
          return watches;
        },
      },
    } as unknown as AdeRuntime;
    let answer: { watches: number; serverWatched: boolean } | null | "throws" = { watches: 2, serverWatched: true };
    const sent: unknown[] = [];
    const api = {
      putGitSummary: async () => ({ kept: false }),
      putEventWakes: async () => null,
      setPrWakes: vi.fn(async (_instance: string, list: unknown[]) => {
        if (answer === "throws") throw new Error("502");
        sent.push(list);
        return answer;
      }),
    } as unknown as CloudApiClient;
    const statuses: boolean[] = [];
    const saver = createCloudRestSave({
      adeHome: fs.mkdtempSync(path.join(os.tmpdir(), "ade-rest-save-")),
      instanceId: "instance-1",
      logger: { info: () => {}, warn: () => {} },
      api: async () => api,
      machineKey: () => "machine-1",
      openRuntimes: async () => [{ projectId: "project-1", runtime }],
      flushChats: async () => ({}) as CloudChatUploadPendingResult,
      accountUserId: () => null,
      onPrWakesSynced: (serverWatched) => statuses.push(serverWatched),
    });
    // Set to run the save out of time before the PR step.
    let budgetSpent = false;
    let clockSpy: { mockRestore: () => void } | null = null;
    const stillIdle = () => {
      if (budgetSpent && !clockSpy) {
        const late = Date.now() + 10 * 60_000;
        clockSpy = vi.spyOn(Date, "now").mockReturnValue(late);
      }
      return true;
    };
    const save = async () => {
      try {
        await saver.save({ budgetMs: 60_000, reason: "idle", stillIdle });
      } finally {
        clockSpy?.mockRestore();
        clockSpy = null;
      }
    };

    await save();
    await save();
    const list = [
      // Two chats watch #7: one row, CI pending, the newer change's time, the older one's head (the newer has none).
      { repoOwner: "ACME", repoName: "widgets", prNumber: 7, headSha: oldSha, updatedAt: "2026-12-01T11:00:00.000Z", checksPending: true },
      { repoOwner: "acme", repoName: "widgets", prNumber: 8, headSha: shaOf8, updatedAt: "2026-12-01T09:00:00.000Z", checksPending: false },
    ];
    // Unchanged, it still goes at every rest: the server's baseline is the last rest's.
    expect(sent).toEqual([list, list]);
    expect(statuses.at(-1)).toBe(true);
    // The request gets only the time the save has left.
    expect(api.setPrWakes).toHaveBeenLastCalledWith("instance-1", list, { timeoutMs: expect.any(Number) });
    expect((vi.mocked(api.setPrWakes).mock.calls.at(-1)?.[2] as { timeoutMs: number }).timeoutMs).toBeGreaterThan(0);

    // A head that is no commit id goes as none, never failing the list.
    watches = [snapshot({ githubPrNumber: 8, headSha: "not-a-sha", updatedAt: "2026-12-01T09:00:00.000Z" }), ...watches.slice(0, 2)];
    await save();
    expect(sent.at(-1)).toEqual([list[0], { ...list[1], headSha: null }]);

    // A list that can't be read is unknown, not empty: nothing goes, so the server keeps its rows,
    // and the computer wakes itself meanwhile.
    readFails = true;
    await save();
    expect(api.setPrWakes).toHaveBeenCalledTimes(3);
    expect(statuses.at(-1)).toBe(false);
    readFails = false;

    // No GitHub App sign-in (or an older server, or a failed send): the computer wakes itself.
    answer = { watches: 2, serverWatched: false };
    await save();
    answer = null;
    await save();
    answer = "throws";
    await save();
    expect(statuses.slice(-3)).toEqual([false, false, false]);

    // Out of time before the PR step: nothing goes, and the computer wakes itself.
    answer = { watches: 2, serverWatched: true };
    budgetSpent = true;
    await save();
    budgetSpent = false;
    expect(api.setPrWakes).toHaveBeenCalledTimes(6);
    expect(statuses.at(-1)).toBe(false);

    // More PRs than the server takes: it watches the first ones, the computer still wakes itself for the rest.
    const saved = watches;
    watches = Array.from({ length: CLOUD_PR_WAKE_MAX_PER_COMPUTER + 1 }, (_, index) =>
      snapshot({ githubPrNumber: 100 + index, updatedAt: `2026-12-01T10:${String(index).padStart(2, "0")}:00.000Z` }));
    await save();
    expect((sent.at(-1) as unknown[]).length).toBe(CLOUD_PR_WAKE_MAX_PER_COMPUTER);
    expect(statuses.at(-1)).toBe(false);
    watches = saved;

    // The watches ended: the server's rows are cleared once, then left alone.
    answer = { watches: 0, serverWatched: true };
    watches = [];
    await save();
    await save();
    expect(sent.slice(-1)).toEqual([[]]);
    expect(api.setPrWakes).toHaveBeenCalledTimes(8);
    expect(statuses.at(-1)).toBe(false);
  });
});
