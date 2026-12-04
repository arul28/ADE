import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { CloudSavedChatRowInput } from "../../../../desktop/src/shared/cloudSavedChats";
import { createCloudChatUploader } from "./cloudChatUploader";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("the saved copy of a cloud chat", () => {
  it("gets a title or a setting changed after the last turn, with no new transcript text, before the computer sleeps", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-uploader-"));
    dirs.push(root);
    const transcripts = path.join(root, "transcripts");
    fs.mkdirSync(transcripts);
    const sessionId = "chat-1";
    fs.writeFileSync(path.join(transcripts, `${sessionId}.jsonl`), `${JSON.stringify({ sessionId, timestamp: "2026-11-18T00:00:00.000Z", event: { type: "user_message", text: "hi" } })}\n`);

    let title = "";
    let settings: CloudSavedChatRowInput["settings"] = { reasoningEffort: "high" };
    const puts: Array<{ url: string; text: string; title: string | null; settings?: unknown }> = [];
    const uploader = createCloudChatUploader({
      env: { ADE_CLOUD_INSTANCE_ID: "inst1" },
      adeDir: path.join(root, ".ade"),
      chatTranscriptsDir: transcripts,
      directoryBaseUrl: () => "https://account.test",
      getAccessToken: async () => "token",
      getMachineKey: () => "machine1",
      readChatRow: async () => ({ title, laneId: "lane1", laneName: "lane", status: "idle", settings } as CloudSavedChatRowInput),
      flushTranscript: async () => {},
      redactSecrets: (text) => text,
      fetch: (async (url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { text: string; row: { title: string | null; settings?: unknown } };
        puts.push({ url, text: body.text, title: body.row.title, settings: body.row.settings });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    });

    uploader.noteTurnEnded(sessionId, "completed");
    await uploader.uploadPending(5_000);
    expect(puts.map((put) => put.title)).toEqual([""]);

    // The name arrives after the turn ended; the transcript does not grow.
    title = "Ready Reply Check";
    uploader.noteRowChanged(sessionId);
    await uploader.uploadPending(5_000);

    expect(puts).toHaveLength(2);
    expect(puts[1]).toMatchObject({ text: "", title: "Ready Reply Check" });
    expect(puts[1]!.url).toMatch(/\/parts\/2$/);

    // A thinking level picked with nothing sent: no signal, found at the next rest save.
    settings = { reasoningEffort: "xhigh" };
    await uploader.uploadPending(5_000);
    expect(puts).toHaveLength(3);
    expect(puts[2]).toMatchObject({ text: "", settings: { reasoningEffort: "xhigh" } });
    expect(puts[2]!.url).toMatch(/\/parts\/3$/);
    // The same settings again send nothing; settings that went away are an unread summary, not a change.
    await uploader.uploadPending(5_000);
    settings = null;
    await uploader.uploadPending(5_000);
    expect(puts).toHaveLength(3);
    uploader.dispose();
  });

  it("exists before the computer rests when the chat's first turn never ended (it waits on an approval)", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-uploader-"));
    dirs.push(root);
    const transcripts = path.join(root, "transcripts");
    fs.mkdirSync(transcripts);
    const sessionId = "chat-1";
    const sent: string[] = [];
    const uploader = createCloudChatUploader({
      env: { ADE_CLOUD_INSTANCE_ID: "inst1" },
      adeDir: path.join(root, ".ade"),
      chatTranscriptsDir: transcripts,
      directoryBaseUrl: () => "https://account.test",
      getAccessToken: async () => "token",
      getMachineKey: () => "machine1",
      readChatRow: async () => ({ title: "t", laneId: "lane1", laneName: "lane", status: "waiting" } as CloudSavedChatRowInput),
      flushTranscript: async () => {},
      redactSecrets: (text) => text,
      fetch: (async (_url: string, init?: RequestInit) => {
        sent.push((JSON.parse(String(init?.body ?? "{}")) as { text: string }).text);
        return new Response("{}", { status: 200 });
      }) as typeof fetch,
    });

    uploader.noteTurnStarted(sessionId);
    fs.writeFileSync(path.join(transcripts, `${sessionId}.jsonl`), `${JSON.stringify({ sessionId, timestamp: "2026-12-03T00:00:00.000Z", event: { type: "approval_request", itemId: "a1" } })}\n`);
    expect(await uploader.uploadPending(5_000)).toMatchObject({ uploaded: 1, remaining: 0 });
    expect(sent.join("")).toContain("approval_request");
    uploader.dispose();
  });

  it("sends a line written after the turn ended (a diff summary, a notice) before the computer rests, and counts it until it is sent", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-uploader-"));
    dirs.push(root);
    const transcripts = path.join(root, "transcripts");
    fs.mkdirSync(transcripts);
    const sessionId = "chat-1";
    const file = path.join(transcripts, `${sessionId}.jsonl`);
    const line = (event: unknown) => `${JSON.stringify({ sessionId, timestamp: "2026-11-26T00:00:00.000Z", event })}\n`;
    fs.writeFileSync(file, line({ type: "user_message", text: "hi" }) + line({ type: "done", turnId: "t1", status: "completed" }));

    let failPuts = false;
    const sent: string[] = [];
    const uploader = createCloudChatUploader({
      env: { ADE_CLOUD_INSTANCE_ID: "inst1" },
      adeDir: path.join(root, ".ade"),
      chatTranscriptsDir: transcripts,
      directoryBaseUrl: () => "https://account.test",
      getAccessToken: async () => "token",
      getMachineKey: () => "machine1",
      readChatRow: async () => ({ title: "t", laneId: "lane1", laneName: "lane", status: "idle" } as CloudSavedChatRowInput),
      flushTranscript: async () => {},
      redactSecrets: (text) => text,
      fetch: (async (_url: string, init?: RequestInit) => {
        if (failPuts) return new Response("{}", { status: 503 });
        sent.push((JSON.parse(String(init?.body ?? "{}")) as { text: string }).text);
        return new Response("{}", { status: 200 });
      }) as typeof fetch,
    });

    uploader.noteTurnEnded(sessionId, "completed");
    await uploader.uploadPending(5_000);
    expect(sent.join("")).toContain("user_message");

    // The diff summary lands after `done`; nothing marks the chat.
    fs.appendFileSync(file, line({ type: "turn_diff_summary", turnId: "t1", files: [{ path: "a.ts" }] }));
    failPuts = true;
    expect(await uploader.uploadPending(5_000)).toMatchObject({ remaining: 1, timedOut: false });

    failPuts = false;
    expect(await uploader.uploadPending(5_000)).toMatchObject({ uploaded: 1, remaining: 0 });
    expect(sent.join("")).toContain("turn_diff_summary");

    // Nothing new: nothing sent.
    const before = sent.length;
    expect(await uploader.uploadPending(5_000)).toMatchObject({ remaining: 0 });
    expect(sent).toHaveLength(before);
    uploader.dispose();
  });

  it("takes a settle or unsettle a client made while it rested into its chat, and sends its own settle instead of clearing the account's", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-uploader-"));
    dirs.push(root);
    const transcripts = path.join(root, "transcripts");
    fs.mkdirSync(transcripts);
    const sessionId = "chat-1";
    fs.writeFileSync(
      path.join(transcripts, `${sessionId}.jsonl`),
      `${JSON.stringify({ sessionId, timestamp: "2026-12-03T09:00:00.000Z", event: { type: "user_message", text: "hi" } })}\n`,
    );

    // The account copy's settle, and this computer's local session (which never saw it).
    let accountSettle: string | null = null;
    let localSettle: string | null = null;
    const applied: Array<{ sessionId: string; settledAt: string | null }> = [];
    const puts: Array<{ text: string; settledAt: string | null | undefined }> = [];
    const listUrls: string[] = [];
    const uploader = createCloudChatUploader({
      env: { ADE_CLOUD_INSTANCE_ID: "inst1" },
      adeDir: path.join(root, ".ade"),
      chatTranscriptsDir: transcripts,
      directoryBaseUrl: () => "https://account.test",
      getAccessToken: async () => "token",
      getMachineKey: () => "machine1",
      readChatRow: async () => ({
        title: "t", laneId: "lane1", laneName: "lane", status: "idle", settledAt: localSettle,
      } as CloudSavedChatRowInput),
      applySavedSettle: async (chatId, settledAt) => {
        applied.push({ sessionId: chatId, settledAt });
        if (settledAt === localSettle) return false;
        localSettle = settledAt;
        return true;
      },
      flushTranscript: async () => {},
      redactSecrets: (text) => text,
      fetch: (async (url: string, init?: RequestInit) => {
        if (new URL(String(url)).pathname === "/cloud/chats") {
          listUrls.push(String(url));
          return new Response(JSON.stringify({
            chats: [{ chatId: sessionId, settledAt: accountSettle }],
            nextCursor: null,
          }), { status: 200 });
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as { text: string; row: { settledAt?: string | null } };
        puts.push({ text: body.text, settledAt: body.row.settledAt });
        return new Response("{}", { status: 200 });
      }) as typeof fetch,
    });

    // The copy exists from before the rest, with no settle on this computer.
    uploader.noteTurnEnded(sessionId, "completed");
    await uploader.uploadPending(5_000);
    expect(puts).toHaveLength(1);
    expect(puts[0]?.settledAt).toBeNull();

    // While it rested, a client settled the chat on the account.
    accountSettle = "2026-12-03T10:00:00.000Z";
    expect(await uploader.applySavedSettles()).toBe(1);
    expect(listUrls[0]).toContain("machine=machine1");
    expect(applied).toEqual([{ sessionId, settledAt: "2026-12-03T10:00:00.000Z" }]);

    // The next save sends the settle with the row; it must not clear what the client chose.
    await uploader.uploadPending(5_000);
    expect(puts).toHaveLength(2);
    expect(puts[1]?.settledAt).toBe("2026-12-03T10:00:00.000Z");

    // An unsettle made while it rested comes back the same way.
    accountSettle = null;
    expect(await uploader.applySavedSettles()).toBe(1);
    await uploader.uploadPending(5_000);
    expect(puts.at(-1)?.settledAt).toBeNull();
    uploader.dispose();
  });

  it("does not clear a settled chat on the first boot of a copy saved before rows carried a settle", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ade-uploader-"));
    dirs.push(root);
    const transcripts = path.join(root, "transcripts");
    fs.mkdirSync(transcripts);
    const sessionId = "chat-1";
    fs.writeFileSync(
      path.join(transcripts, `${sessionId}.jsonl`),
      `${JSON.stringify({ sessionId, timestamp: "2026-12-03T09:00:00.000Z", event: { type: "user_message", text: "hi" } })}\n`,
    );
    // The copy predates settles: its entry has no `settledAt`, and migration
    // 0104 leaves the account row's `settled_at` null. The local session is
    // settled, and the account's null must not read as a client's unsettle.
    const adeDir = path.join(root, ".ade");
    fs.mkdirSync(path.join(adeDir, "cloud"), { recursive: true });
    fs.writeFileSync(path.join(adeDir, "cloud", "saved-chats.json"), JSON.stringify({
      v: 1,
      machineKey: "machine1",
      chats: { [sessionId]: { offset: 0, seq: 1, dirty: false, laneId: "lane1" } },
      deletes: [],
    }));
    const applied: Array<{ sessionId: string; settledAt: string | null }> = [];
    const uploader = createCloudChatUploader({
      env: { ADE_CLOUD_INSTANCE_ID: "inst1" },
      adeDir,
      chatTranscriptsDir: transcripts,
      directoryBaseUrl: () => "https://account.test",
      getAccessToken: async () => "token",
      getMachineKey: () => "machine1",
      readChatRow: async () => ({
        title: "t", laneId: "lane1", laneName: "lane", status: "idle", settledAt: "2026-12-01T09:00:00.000Z",
      } as CloudSavedChatRowInput),
      applySavedSettle: async (chatId, settledAt) => {
        applied.push({ sessionId: chatId, settledAt });
        return true;
      },
      flushTranscript: async () => {},
      redactSecrets: (text) => text,
      fetch: (async () => new Response(JSON.stringify({
        chats: [{ chatId: sessionId, settledAt: null }],
        nextCursor: null,
      }), { status: 200 })) as typeof fetch,
    });

    expect(await uploader.applySavedSettles()).toBe(0);
    expect(applied).toEqual([]);

    // An explicit settle on the account is unambiguous: it is applied.
    const settledUploader = createCloudChatUploader({
      env: { ADE_CLOUD_INSTANCE_ID: "inst1" },
      adeDir: path.join(root, "other"),
      chatTranscriptsDir: transcripts,
      directoryBaseUrl: () => "https://account.test",
      getAccessToken: async () => "token",
      getMachineKey: () => "machine1",
      readChatRow: async () => ({ title: "t", laneId: "lane1", laneName: "lane", status: "idle" } as CloudSavedChatRowInput),
      applySavedSettle: async (chatId, settledAt) => {
        applied.push({ sessionId: chatId, settledAt });
        return true;
      },
      flushTranscript: async () => {},
      redactSecrets: (text) => text,
      fetch: (async () => new Response(JSON.stringify({
        chats: [{ chatId: sessionId, settledAt: "2026-12-03T10:00:00.000Z" }],
        nextCursor: null,
      }), { status: 200 })) as typeof fetch,
    });
    expect(await settledUploader.applySavedSettles()).toBe(1);
    expect(applied).toEqual([{ sessionId, settledAt: "2026-12-03T10:00:00.000Z" }]);
    uploader.dispose();
    settledUploader.dispose();
  });
});
