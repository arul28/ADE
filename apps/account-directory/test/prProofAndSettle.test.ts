import { describe, expect, it } from "vitest";
import {
  deleteAllAccountPrProof,
  handlePublicPrProofRequest,
  handleUploadPrProof,
  isPublicPrProofRequest,
  PR_PROOF_DAILY_MAX_FILES,
} from "../src/cloud/prProof";
import { routeSavedChats } from "../src/cloud/chats";
import type { CloudEnv } from "../src/cloud/store";
import { sqliteD1 } from "./sqliteD1";

function memoryR2() {
  const store = new Map<string, { bytes: Uint8Array; httpMetadata?: { contentType?: string } }>();
  return {
    store,
    bucket: {
      async put(key: string, value: ArrayBuffer | Uint8Array | string, options?: { httpMetadata?: { contentType?: string } }) {
        const bytes = typeof value === "string"
          ? new TextEncoder().encode(value)
          : value instanceof Uint8Array
            ? new Uint8Array(value)
            : new Uint8Array(value);
        store.set(key, { bytes, httpMetadata: options?.httpMetadata });
      },
      async get(key: string) {
        const entry = store.get(key);
        if (!entry) return null;
        return {
          size: entry.bytes.byteLength,
          httpMetadata: entry.httpMetadata,
          body: new ReadableStream({
            start(controller) {
              controller.enqueue(entry.bytes);
              controller.close();
            },
          }),
          async arrayBuffer() {
            return entry.bytes.buffer.slice(entry.bytes.byteOffset, entry.bytes.byteOffset + entry.bytes.byteLength);
          },
          async text() {
            return new TextDecoder().decode(entry.bytes);
          },
        };
      },
      async head(key: string) {
        const entry = store.get(key);
        if (!entry) return null;
        return { size: entry.bytes.byteLength, httpMetadata: entry.httpMetadata };
      },
      async delete(keyOrKeys: string | string[]) {
        for (const key of Array.isArray(keyOrKeys) ? keyOrKeys : [keyOrKeys]) {
          store.delete(key);
        }
      },
      async list({ prefix = "" }: { prefix?: string } = {}) {
        const objects = [...store.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key }));
        return { objects, truncated: false };
      },
    } as unknown as R2Bucket,
  };
}

describe("prProof (ADE-343)", () => {
  it("uploads a PNG, serves it publicly without auth, enforces daily cap, and cleans up on account delete", async () => {
    const { DB: db } = sqliteD1();
    const r2 = memoryR2();
    const env = { DB: db, CLOUD_CHATS: r2.bucket } as unknown as CloudEnv;
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const now = 1_700_000_000_000;

    const badType = await handleUploadPrProof(
      new Request("https://dir.test/cloud/pr-proof", { method: "POST", headers: { "content-type": "text/plain" }, body: "hi" }),
      new URL("https://dir.test/cloud/pr-proof"),
      env,
      "user-1",
      now,
    );
    expect(badType.status).toBe(415);

    const res = await handleUploadPrProof(
      new Request("https://dir.test/cloud/pr-proof", { method: "POST", headers: { "content-type": "image/png" }, body: png }),
      new URL("https://dir.test/cloud/pr-proof"),
      env,
      "user-1",
      now,
    );
    expect(res.status).toBe(201);
    const body = await res.json() as { id: string; url: string; bytes: number; contentType: string };
    expect(body.bytes).toBe(png.byteLength);
    expect(body.contentType).toBe("image/png");
    expect(body.url).toMatch(/^https:\/\/dir\.test\/pr-proof\/[0-9a-f]{32}\.png$/);

    const publicUrl = new URL(body.url);
    expect(isPublicPrProofRequest(publicUrl)).toBe(true);
    const fetched = await handlePublicPrProofRequest(new Request(body.url, { method: "GET" }), publicUrl, env);
    expect(fetched.status).toBe(200);
    expect(fetched.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await fetched.arrayBuffer())).toEqual(png);

    // Fill remaining daily quota and verify the next upload is refused with 429.
    for (let i = 1; i < PR_PROOF_DAILY_MAX_FILES; i += 1) {
      const next = await handleUploadPrProof(
        new Request("https://dir.test/cloud/pr-proof", { method: "POST", headers: { "content-type": "image/png" }, body: png }),
        new URL("https://dir.test/cloud/pr-proof"),
        env,
        "user-1",
        now + i,
      );
      expect(next.status).toBe(201);
    }
    const overCap = await handleUploadPrProof(
      new Request("https://dir.test/cloud/pr-proof", { method: "POST", headers: { "content-type": "image/png" }, body: png }),
      new URL("https://dir.test/cloud/pr-proof"),
      env,
      "user-1",
      now + 100,
    );
    expect(overCap.status).toBe(429);

    const removed = await deleteAllAccountPrProof(env, "user-1");
    expect(removed).toBe(PR_PROOF_DAILY_MAX_FILES);
    const afterDelete = await handlePublicPrProofRequest(new Request(body.url, { method: "GET" }), publicUrl, env);
    expect(afterDelete.status).toBe(404);
  });
});

describe("saved chats settle/unsettle (ADE-325)", () => {
  it("settles and unsettles saved chats via POST /cloud/chats/:machine/settle and returns settledAt in GET /cloud/chats", async () => {
    const { DB: db, exec } = sqliteD1();
    const r2 = memoryR2();
    const masterKey = Buffer.alloc(32, 7).toString("base64");
    const env = { DB: db, CLOUD_CHATS: r2.bucket, CLOUD_CHAT_MASTER_KEY: masterKey } as unknown as CloudEnv;
    const now = 1_700_000_000_000;

    // Seed an owned computer so PUT /parts/1 succeeds, then mark it deleted before settling.
    exec(
      `insert into cloud_computers (instance_id, user_id, machine_key, name, type, cpu, memory_gb, disk_gb, multiplier_milli, status, status_changed_at, created_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      "inst-1", "user-1", "mk-deleted", "Deleted box", "container", 2, 4, 20, 1000, "running", now, now,
    );

    // Seed one saved chat via PUT /cloud/chats/:machine/:chat/parts/1
    const putUrl = new URL("https://dir.test/cloud/chats/mk-deleted/chat-1/parts/1");
    const putReq = new Request(putUrl.toString(), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        instanceId: "inst-1",
        text: JSON.stringify({ sessionId: "chat-1", sequence: 1, timestamp: new Date(now).toISOString(), event: { type: "text", text: "done" } }) + "\n",
        row: {
          title: "Cloud chat",
          laneId: "lane-1",
          laneName: "Deleted cloud lane",
          status: "completed",
          toolType: "claude-chat",
          provider: "claude",
          model: null,
          projectKey: "github.com/acme/repo",
          projectId: "proj-1",
          projectRoot: "/repo",
          lastActivityAt: new Date(now).toISOString(),
        },
      }),
    });
    const putRes = await routeSavedChats(putReq, putUrl, putUrl.pathname, env, "user-1", now);
    expect(putRes.status).toBe(200);

    // Delete the cloud computer; settling its saved chat still succeeds without waking anything.
    exec("update cloud_computers set deleted_at = ?, status = 'deleted' where instance_id = ?", now + 1000, "inst-1");

    // Settle it without waking any computer
    const settleUrl = new URL("https://dir.test/cloud/chats/mk-deleted/settle");
    const settleRes = await routeSavedChats(
      new Request(settleUrl.toString(), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chatIds: ["chat-1"], settled: true }),
      }),
      settleUrl,
      settleUrl.pathname,
      env,
      "user-1",
      now + 5000,
    );
    expect(settleRes.status).toBe(200);
    const settleBody = await settleRes.json() as { ok: true; chatIds: string[]; settledAt: string | null };
    expect(settleBody.chatIds).toEqual(["chat-1"]);
    expect(settleBody.settledAt).toBe(new Date(now + 5000).toISOString());

    // Another computer's key names no row here: a lane that moved away is never
    // changed through its old address.
    const foreignUrl = new URL("https://dir.test/cloud/chats/mk-other/settle");
    const foreignRes = await routeSavedChats(
      new Request(foreignUrl.toString(), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chatIds: ["chat-1"], settled: false }),
      }),
      foreignUrl,
      foreignUrl.pathname,
      env,
      "user-1",
      now + 5500,
    );
    expect(foreignRes.status).toBe(200);
    expect((await foreignRes.json() as { chatIds: string[] }).chatIds).toEqual([]);

    // List saved chats -> settledAt is present
    const listUrl = new URL("https://dir.test/cloud/chats");
    const listRes = await routeSavedChats(new Request(listUrl.toString(), { method: "GET" }), listUrl, listUrl.pathname, env, "user-1", now + 6000);
    const listBody = await listRes.json() as { chats: Array<{ chatId: string; settledAt: string | null }> };
    expect(listBody.chats[0]?.settledAt).toBe(new Date(now + 5000).toISOString());

    // Unsettle it
    const unsettleRes = await routeSavedChats(
      new Request(settleUrl.toString(), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chatIds: ["chat-1"], settled: false }),
      }),
      settleUrl,
      settleUrl.pathname,
      env,
      "user-1",
      now + 7000,
    );
    expect(unsettleRes.status).toBe(200);
    const unsettleBody = await unsettleRes.json() as { ok: true; chatIds: string[]; settledAt: string | null };
    expect(unsettleBody.settledAt).toBeNull();

    const listAfter = await routeSavedChats(new Request(listUrl.toString(), { method: "GET" }), listUrl, listUrl.pathname, env, "user-1", now + 8000);
    const listAfterBody = await listAfter.json() as { chats: Array<{ chatId: string; settledAt: string | null }> };
    expect(listAfterBody.chats[0]?.settledAt).toBeNull();
  });
});
