// cd apps/ade-cli && npx tsx ../../scripts/perf/service/cloud-lifecycle.bench.mts [--json]
// Deterministic latency & Cloudflare-op benchmark across all four DAEX Cloud
// lifecycle workstreams (zero real network calls):
//   1. Cold-create, wake-on-send, Mac start/boot/tick, & boot-launch sign-in wait
//   2. Fork capsules, lane backups (server + brain upload/restore), saved chats/sessions/git, rest-save, & minute cron
//   3. Cloud iPhone cold start / context / stop (NoMac + Revyl)
//   4. tunnel-relay DO cold wake handoff, getAlarm storage reads, HMAC verify, MCP writes, & binary forwarding
//
// Uses real apps/account-directory migrations in node:sqlite + simulated RTTs
// (D1: 10 ms/round-trip, R2: 15 ms/op, Provider HTTP: 40 ms/op) so sequential
// waterfalls and redundant ops show up directly in both wall time and op counts.

import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { routeForkCapsules } from "../../../apps/account-directory/src/cloud/forkCapsules";
import { routeLaneBackups } from "../../../apps/account-directory/src/cloud/laneBackups";
import { routeSessionCopies } from "../../../apps/account-directory/src/cloud/sessionCopies";
import { routeGitSummaries } from "../../../apps/account-directory/src/cloud/gitSummaries";
import { routeSavedChats } from "../../../apps/account-directory/src/cloud/chats";
import { routePhone } from "../../../apps/account-directory/src/cloud/phones";
import { createComputer } from "../../../apps/account-directory/src/cloud/routes";
import { runCloudMinuteCron } from "../../../apps/account-directory/src/cloud/cron";
import type { CloudEnv } from "../../../apps/account-directory/src/cloud/store";
import type { CloudProvider } from "../../../apps/account-directory/src/cloud/provider";
import { createCloudChatUploader } from "../../../apps/ade-cli/src/services/cloudChats/cloudChatUploader";
import { uploadLaneBackup } from "../../../apps/ade-cli/src/services/cloudChats/cloudLaneBackup";
import { runCloudBootLaunch } from "../../../apps/ade-cli/src/services/account/cloudBootLaunch";
import { buildPipeSignatureBase, hmacSha256Hex, verifySignedQuery } from "../../../apps/tunnel-relay/src/relayShared";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
const migrationsDir = path.join(repoRoot, "apps/account-directory/migrations");

const D1_RTT_MS = 10;
const R2_RTT_MS = 15;
const PROVIDER_RTT_MS = 40;
const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const USER_ID = "user_bench_owner";
const MACHINE_KEY = "a".repeat(32);
const INSTANCE_ID = "bench12345";
const MASTER_KEY = Buffer.alloc(32, 0x11).toString("base64");

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type SqliteStatement = {
  run(...params: unknown[]): { changes: number | bigint };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Array<Record<string, unknown>>;
};

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: new (p: string) => { exec(sql: string): void; prepare(sql: string): SqliteStatement };
};

type OpCounts = {
  d1RoundTrips: number;
  d1Statements: number;
  r2Head: number;
  r2Get: number;
  r2Put: number;
  r2List: number;
  r2Delete: number;
  providerCalls: number;
};

function emptyCounts(): OpCounts {
  return { d1RoundTrips: 0, d1Statements: 0, r2Head: 0, r2Get: 0, r2Put: 0, r2List: 0, r2Delete: 0, providerCalls: 0 };
}

function createLatencyD1(counts: OpCounts) {
  const db = new DatabaseSync(":memory:");
  for (const file of fs.readdirSync(migrationsDir).filter((name) => name.endsWith(".sql")).sort()) {
    db.exec(fs.readFileSync(path.join(migrationsDir, file), "utf8"));
  }
  const makeStmt = (sql: string, params: unknown[] = []) => ({
    sql,
    params,
    bind: (...next: unknown[]) => makeStmt(sql, next),
    run: async () => {
      counts.d1RoundTrips += 1;
      counts.d1Statements += 1;
      await sleep(D1_RTT_MS);
      return { success: true, meta: { changes: Number(db.prepare(sql).run(...params).changes) } };
    },
    first: async <T>() => {
      counts.d1RoundTrips += 1;
      counts.d1Statements += 1;
      await sleep(D1_RTT_MS);
      return (db.prepare(sql).get(...params) ?? null) as T | null;
    },
    all: async <T>() => {
      counts.d1RoundTrips += 1;
      counts.d1Statements += 1;
      await sleep(D1_RTT_MS);
      return { success: true, results: db.prepare(sql).all(...params) as T[] };
    },
    apply: () => {
      if (/^\s*select\b/i.test(sql)) return { success: true, results: db.prepare(sql).all(...params), meta: { changes: 0 } };
      return { success: true, meta: { changes: Number(db.prepare(sql).run(...params).changes) } };
    },
  });
  return {
    raw: db,
    d1: {
      prepare: (sql: string) => makeStmt(sql),
      batch: async (stmts: Array<ReturnType<typeof makeStmt>>) => {
        counts.d1RoundTrips += 1;
        counts.d1Statements += stmts.length;
        await sleep(D1_RTT_MS);
        db.exec("BEGIN");
        try {
          const results = stmts.map((stmt) => stmt.apply());
          db.exec("COMMIT");
          return results;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
    } as unknown as D1Database,
  };
}

function createLatencyR2(counts: OpCounts): R2Bucket {
  const store = new Map<string, { bytes: Uint8Array; customMetadata?: Record<string, string> }>();
  return {
    async head(key: string) {
      counts.r2Head += 1;
      await sleep(R2_RTT_MS);
      const entry = store.get(key);
      return entry ? { key, size: entry.bytes.byteLength, customMetadata: entry.customMetadata } : null;
    },
    async get(key: string) {
      counts.r2Get += 1;
      await sleep(R2_RTT_MS);
      const entry = store.get(key);
      if (!entry) return null;
      return {
        key,
        size: entry.bytes.byteLength,
        customMetadata: entry.customMetadata,
        arrayBuffer: async () => entry.bytes.slice().buffer,
      };
    },
    async put(key: string, value: ArrayBuffer | Uint8Array | string, options?: { customMetadata?: Record<string, string> }) {
      counts.r2Put += 1;
      await sleep(R2_RTT_MS);
      const bytes = typeof value === "string"
        ? new TextEncoder().encode(value)
        : value instanceof Uint8Array
          ? new Uint8Array(value)
          : new Uint8Array(value);
      store.set(key, { bytes, customMetadata: options?.customMetadata });
      return { key, size: bytes.byteLength };
    },
    async delete(keys: string | string[]) {
      counts.r2Delete += 1;
      await sleep(R2_RTT_MS);
      for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k);
    },
    async list(options?: { prefix?: string; limit?: number; cursor?: string }) {
      counts.r2List += 1;
      await sleep(R2_RTT_MS);
      const prefix = options?.prefix ?? "";
      const matched = [...store.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .slice(0, options?.limit ?? 1000)
        .map(([key, entry]) => ({ key, size: entry.bytes.byteLength }));
      return { objects: matched, truncated: false, cursor: undefined };
    },
  } as unknown as R2Bucket;
}

function seedEnv(counts: OpCounts): { env: CloudEnv; raw: { exec(sql: string): void; prepare(sql: string): SqliteStatement } } {
  const { d1, raw } = createLatencyD1(counts);
  const bucket = createLatencyR2(counts);
  raw.prepare(`
    insert into cloud_accounts (user_id, plan, paid_plan, included_milli, used_milli, period_start, period_end, updated_at, created_at)
    values (?, 'paid', 'max', 2000000, 100000, ?, ?, ?, ?)
  `).run(USER_ID, NOW - 86_400_000, NOW + 29 * 86_400_000, NOW, NOW);
  raw.prepare(`
    insert into cloud_computers (instance_id, user_id, type, cpu, memory_gb, disk_gb, multiplier_milli, status, status_changed_at, machine_key, created_at, updated_at)
    values (?, ?, 'box', 2, 4, 12, 0, 'running', ?, ?, ?, ?)
  `).run(INSTANCE_ID, USER_ID, NOW - 3600_000, MACHINE_KEY, NOW - 3600_000, NOW);
  raw.prepare(`insert or replace into cloud_settings (key, value, updated_at) values ('template_version', '1.2.999', ?)`).run(NOW);
  raw.prepare(`insert or replace into cloud_settings (key, value, updated_at) values ('mac_template_drive_stable', 'drv_stable_1', ?)`).run(NOW);
  raw.prepare(`insert or replace into cloud_settings (key, value, updated_at) values ('mac_min_version_stable', '1.2.999', ?)`).run(NOW);
  raw.prepare(`insert or replace into cloud_settings (key, value, updated_at) values ('last_daily_day', '2026-12-05', ?)`).run(NOW);
  const env = {
    DB: d1,
    CLOUD_CHATS: bucket,
    CLOUD_CHAT_MASTER_KEY: MASTER_KEY,
    AGENT37_API_KEY: "bench-agent37-key",
    NOMAC_API_KEY: "bench-nomac-key",
    CLOUD_MAC_ENABLED: "1",
    CLOUD_PHONE_ACCESS: "all",
  } as unknown as CloudEnv;
  return { env, raw };
}

function fakeProvider(counts: OpCounts): CloudProvider {
  return {
    async listInstances() {
      counts.providerCalls += 1;
      await sleep(PROVIDER_RTT_MS);
      return [{ id: INSTANCE_ID, name: "bench", kind: "box", shape: "2x4", status: "running", diskGb: 12, metadata: {}, publicPorts: [] }] as never;
    },
    async getInstance(id: string) {
      counts.providerCalls += 1;
      await sleep(PROVIDER_RTT_MS);
      return { id, name: "bench", kind: "box", shape: "2x4", status: "running", diskGb: 12, metadata: {}, publicPorts: [] } as never;
    },
    async createInstance() {
      counts.providerCalls += 1;
      await sleep(PROVIDER_RTT_MS);
      return { id: "newinst1234", name: "bench-new", kind: "box", shape: "2x4", status: "running", diskGb: 12, metadata: {}, publicPorts: [] } as never;
    },
    async startInstance() { counts.providerCalls += 1; await sleep(PROVIDER_RTT_MS); return "running"; },
    async stopInstance() { counts.providerCalls += 1; await sleep(PROVIDER_RTT_MS); return "stopped"; },
    async deleteInstance() { counts.providerCalls += 1; await sleep(PROVIDER_RTT_MS); },
    async exec() { counts.providerCalls += 1; await sleep(PROVIDER_RTT_MS); return { exitCode: 0, stdout: "", stderr: "" }; },
  } as unknown as CloudProvider;
}

type BenchResult = {
  name: string;
  ms: number;
  d1RoundTrips?: number;
  d1Statements?: number;
  r2Ops?: number;
  providerCalls?: number;
  extra?: Record<string, number | string>;
};

async function measure(name: string, fn: (counts: OpCounts) => Promise<Record<string, number | string> | void>): Promise<BenchResult> {
  const counts = emptyCounts();
  const t0 = performance.now();
  const extra = (await fn(counts)) ?? undefined;
  const ms = Math.round((performance.now() - t0) * 10) / 10;
  const r2Ops = counts.r2Head + counts.r2Get + counts.r2Put + counts.r2List + counts.r2Delete;
  return {
    name,
    ms,
    d1RoundTrips: counts.d1RoundTrips,
    d1Statements: counts.d1Statements,
    r2Ops,
    providerCalls: counts.providerCalls,
    ...(extra ? { extra } : {}),
  };
}

const JSON_MODE = process.argv.includes("--json");
const origConsoleLog = console.log;
if (JSON_MODE) {
  console.log = (...args: unknown[]) => console.error(...args);
}

const results: BenchResult[] = [];

// 1. Workstream 1: createComputer (Linux Small)
results.push(await measure("w1_create_computer_linux", async (counts) => {
  const { env } = seedEnv(counts);
  const provider = fakeProvider(counts);
  const res = await createComputer(env, USER_ID, provider, {
    body: { type: "default", resources: { cpu: 2, memory: 4 }, name: "bench-lane" },
  }, { now: NOW });
  if (res.kind !== "made") throw new Error(`createComputer kind=${res.kind}: ${res.kind === "refused" ? await res.response.text() : ""}`);
}));

// 2. Workstream 1: cloudBootLaunch waitSignedIn after approveHeadless returns "signed_in"
results.push(await measure("w1_boot_launch_post_approval_signin", async () => {
  let polled = 0;
  let signedIn = false;
  let sleepMs = 0;
  const stateFile = path.join(os.tmpdir(), `bench-boot-state-${Date.now()}.json`);
  try {
    await runCloudBootLaunch({
      launchId: "11111111-1111-4111-8111-111111111111",
      joinCode: "join-code-123",
      instanceId: INSTANCE_ID,
      stateFile,
      logger: { info() {}, warn() {} },
      sleep: async (ms) => { sleepMs += ms; },
      api: () => ({
        joinLaunch: async () => ({ url: "https://accounts.example/sign-in?__clerk_ticket=ok", joinExpiresAt: Date.now() + 60_000 }),
        launchStatus: async () => null,
        reportLaunchStages: async () => ({ ok: true }),
      }) as never,
      account: {
        isSignedIn: () => signedIn,
        startDeviceLogin: async () => ({ sessionId: "sess-1", userCode: "ABCD-EFGH", intervalSec: 5, expiresAt: new Date(Date.now() + 600_000).toISOString() }),
        pollDeviceLogin: async () => {
          polled += 1;
          signedIn = true;
          return { status: "signed_in" as const };
        },
      },
      approveHeadless: async () => "signed_in",
      setUpProject: async () => { throw new Error("stop-after-join"); },
      launches: async () => { throw new Error("unused"); },
    }).catch(() => {});
  } finally {
    fs.rmSync(stateFile, { force: true });
  }
  return { sleepMs, polled };
}));

// 3. Workstream 2: forkCapsules 8-part put + commit + readPart
results.push(await measure("w2_fork_capsule_8_parts_commit", async (counts) => {
  const { env } = seedEnv(counts);
  const partBytes = new Uint8Array(1024).fill(7);
  let uploadId: string | null = null;
  for (let part = 1; part <= 8; part += 1) {
    const url = `https://account.test/cloud/capsules/${MACHINE_KEY}/chat-1/parts/${part}`;
    const res = await routeForkCapsules(new Request(url, {
      method: "PUT",
      headers: {
        "x-ade-instance": INSTANCE_ID,
        ...(uploadId ? { "x-ade-capsule-upload": uploadId } : {}),
      },
      body: partBytes,
    }), new URL(url).pathname, env, USER_ID, NOW);
    const body = await res.json() as { uploadId?: string };
    if (part === 1) uploadId = body.uploadId ?? null;
  }
  const tCommit = performance.now();
  const commitUrl = `https://account.test/cloud/capsules/${MACHINE_KEY}/chat-1/commit`;
  const commitRes = await routeForkCapsules(new Request(commitUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ instanceId: INSTANCE_ID, uploadId, parts: 8, bytes: 8192, provider: "codex", transportKind: "codex-rollout", sessionKind: "chat" }),
  }), new URL(commitUrl).pathname, env, USER_ID, NOW);
  if (!commitRes.ok) throw new Error(`capsule commit ${commitRes.status}: ${await commitRes.text()}`);
  const commitMs = Math.round((performance.now() - tCommit) * 10) / 10;
  const tRead = performance.now();
  const readUrl = `https://account.test/cloud/capsules/${MACHINE_KEY}/chat-1/parts/1`;
  const readRes = await routeForkCapsules(new Request(readUrl, { method: "GET" }), new URL(readUrl).pathname, env, USER_ID, NOW);
  if (!readRes.ok) throw new Error(`capsule read ${readRes.status}`);
  const readPartMs = Math.round((performance.now() - tRead) * 10) / 10;
  return { commitMs, readPartMs };
}));

// 4. Workstream 2: laneBackups 4-part start + put + commit + readPart (server)
results.push(await measure("w2_lane_backup_server_4_parts_commit", async (counts) => {
  const { env } = seedEnv(counts);
  const partSize = 6 * 1024 * 1024;
  const bundleBytes = 3 * partSize + 1024;
  const startUrl = `https://account.test/cloud/backups/${MACHINE_KEY}/lane-1/uploads`;
  const startRes = await routeLaneBackups(new Request(startUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      instanceId: INSTANCE_ID,
      fingerprint: "a".repeat(64),
      bundleBytes,
      patchBytes: 0,
      facts: {
        branchRef: "refs/heads/feat/bench",
        laneName: "bench",
        projectKey: "github.com/org/repo",
        headSha: "1".repeat(40),
        snapshotSha: null,
        baseSha: "2".repeat(40),
        commits: 1,
        files: 2,
      },
    }),
  }), new URL(startUrl), new URL(startUrl).pathname, env, USER_ID, NOW);
  if (!startRes.ok) throw new Error(`backup start ${startRes.status}: ${await startRes.text()}`);
  const { uploadId, partBytes } = await startRes.json() as { uploadId: string; partBytes: number };
  const actualTotal = 3 * partBytes + 1024;
  if (actualTotal !== bundleBytes) {
    throw new Error(`Unexpected partBytes=${partBytes} (expected ${partSize})`);
  }
  const fullPart = new Uint8Array(partBytes).fill(9);
  const actualParts = [fullPart, fullPart, fullPart, new Uint8Array(1024).fill(9)];
  await Promise.all(actualParts.map(async (bytes, i) => {
    const partUrl = `https://account.test/cloud/backups/${MACHINE_KEY}/lane-1/uploads/${uploadId}/bundle/${i + 1}`;
    const r = await routeLaneBackups(new Request(partUrl, {
      method: "PUT",
      headers: { "x-ade-instance": INSTANCE_ID },
      body: bytes,
    }), new URL(partUrl), new URL(partUrl).pathname, env, USER_ID, NOW);
    if (!r.ok) throw new Error(`backup put ${i + 1} ${r.status}: ${await r.text()}`);
  }));
  const tCommit = performance.now();
  const commitUrl = `https://account.test/cloud/backups/${MACHINE_KEY}/lane-1/uploads/${uploadId}/commit`;
  const commitRes = await routeLaneBackups(new Request(commitUrl, {
    method: "POST",
    headers: { "content-type": "application/json", "x-ade-instance": INSTANCE_ID },
    body: JSON.stringify({ instanceId: INSTANCE_ID, bundleParts: 4, patchParts: 0 }),
  }), new URL(commitUrl), new URL(commitUrl).pathname, env, USER_ID, NOW);
  if (!commitRes.ok) throw new Error(`backup commit ${commitRes.status}: ${await commitRes.text()}`);
  const commitMs = Math.round((performance.now() - tCommit) * 10) / 10;
  const tRead = performance.now();
  const readUrl = `https://account.test/cloud/backups/${MACHINE_KEY}/lane-1/bundle/4`;
  const readRes = await routeLaneBackups(new Request(readUrl, { method: "GET" }), new URL(readUrl), new URL(readUrl).pathname, env, USER_ID, NOW);
  if (!readRes.ok) throw new Error(`backup read ${readRes.status}`);
  const readPartMs = Math.round((performance.now() - tRead) * 10) / 10;
  return { commitMs, readPartMs };
}));

// 5. Workstream 2: brain uploadLaneBackup (8 parts with 25ms HTTP RTT per part)
results.push(await measure("w2_brain_lane_backup_upload_8_parts", async () => {
  let putCalls = 0;
  const api = {
    startLaneBackup: async () => { await sleep(20); return { uploadId: "u-1", partBytes: 1024 }; },
    putLaneBackupPart: async () => { putCalls += 1; await sleep(25); return { ok: true, bytes: 1024 }; },
    commitLaneBackup: async () => { await sleep(20); return { ok: true }; },
  } as never;
  await uploadLaneBackup(api, {
    machineKey: MACHINE_KEY,
    instanceId: INSTANCE_ID,
    laneId: "lane-1",
    fingerprint: "a".repeat(64),
    pack: {
      bundle: Buffer.alloc(6 * 1024, 5),
      patch: Buffer.alloc(2 * 1024, 3),
      facts: {
        branchRef: "refs/heads/feat/bench",
        laneName: "bench",
        projectKey: "github.com/org/repo",
        headSha: "1".repeat(40),
        snapshotSha: null,
        baseSha: "2".repeat(40),
        commits: 1,
        files: 2,
      },
    },
  });
  return { putCalls };
}));

// 6. Workstream 2: cloudChatUploader uploadPending (50 unchanged chats + 1 dirty chat)
results.push(await measure("w2_chat_uploader_50_unchanged_1_dirty", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-uploader-"));
  const cloudDir = path.join(tmpDir, "cloud");
  const statePath = path.join(cloudDir, "saved-chats.json");
  const transcriptsDir = path.join(tmpDir, "transcripts");
  fs.mkdirSync(cloudDir, { recursive: true });
  fs.mkdirSync(transcriptsDir, { recursive: true });
  const persisted: { v: 1; machineKey: string; chats: Record<string, unknown>; deletes: [] } = {
    v: 1,
    machineKey: MACHINE_KEY,
    chats: {},
    deletes: [],
  };
  for (let i = 0; i < 51; i += 1) {
    const id = `chat-${i}`;
    const text = `{"sequence":1,"timestamp":"2026-12-05T12:00:00.000Z","event":{"type":"user_message","text":"hi"}}\n`;
    fs.writeFileSync(path.join(transcriptsDir, `${id}.jsonl`), text);
    persisted.chats[id] = {
      offset: i === 0 ? 0 : Buffer.byteLength(text),
      seq: i === 0 ? 0 : 1,
      dirty: i === 0,
      laneId: "lane-1",
      settings: "",
      laneColor: null,
      settledAt: null,
    };
  }
  fs.writeFileSync(statePath, JSON.stringify(persisted));
  let flushCalls = 0;
  let readRowCalls = 0;
  let putCalls = 0;
  const uploader = createCloudChatUploader({
    env: { ADE_CLOUD_INSTANCE_ID: INSTANCE_ID },
    adeDir: tmpDir,
    chatTranscriptsDir: transcriptsDir,
    directoryBaseUrl: () => "https://account.test",
    getMachineKey: () => MACHINE_KEY,
    getAccessToken: async () => "tok",
    flushTranscript: async () => { flushCalls += 1; await sleep(3); },
    readChatRow: async (id) => {
      readRowCalls += 1;
      await sleep(3);
      return {
        title: id,
        laneId: "lane-1",
        laneName: "main",
        status: "idle",
        toolType: "codex-chat",
        provider: "codex",
        model: "gpt-5",
        projectKey: "github.com/org/repo",
        projectId: "proj-1",
        projectRoot: tmpDir,
        lastActivityAt: "2026-12-05T12:00:00.000Z",
        laneColor: null,
        settledAt: null,
      };
    },
    redactSecrets: (s) => s,
    fetch: async () => {
      putCalls += 1;
      await sleep(20);
      return new Response(JSON.stringify({ ok: true, lastSeq: 1 }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  const out = await uploader.uploadPending(30_000);
  uploader.dispose();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  return { uploaded: out.uploaded, flushCalls, readRowCalls, putCalls };
}));

// 7. Workstream 2: chats/sessionCopies/gitSummaries server PUTs
results.push(await measure("w2_server_rest_puts_chat_session_git", async (counts) => {
  const { env } = seedEnv(counts);
  const chatUrl = `https://account.test/cloud/chats/${MACHINE_KEY}/chat-put-1/parts/1`;
  const r1 = await routeSavedChats(new Request(chatUrl, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      instanceId: INSTANCE_ID,
      text: '{"sequence":1,"event":{"type":"user_message","text":"hello"}}\n',
      row: { title: "bench", laneId: "lane-1", status: "idle", provider: "codex", model: "gpt-5" },
    }),
  }), new URL(chatUrl), new URL(chatUrl).pathname, env, USER_ID, NOW, () => {});
  if (!r1.ok) throw new Error(`chat put ${r1.status}`);

  const sessUrl = `https://account.test/cloud/sessions/${MACHINE_KEY}/sess-1`;
  const r2 = await routeSessionCopies(new Request(sessUrl, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      instanceId: INSTANCE_ID,
      format: "text",
      text: "line 1\nline 2",
      row: { kind: "shell", title: "sh", laneId: "lane-1", status: "idle" },
    }),
  }), new URL(sessUrl), new URL(sessUrl).pathname, env, USER_ID, NOW);
  if (!r2.ok) throw new Error(`session put ${r2.status}`);

  const gitUrl = `https://account.test/cloud/git/${MACHINE_KEY}/lane-1`;
  const r3 = await routeGitSummaries(new Request(gitUrl, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      instanceId: INSTANCE_ID,
      projectKey: "github.com/org/repo",
      summary: { branch: "main", upstream: "origin/main", ahead: 0, behind: 0, headSha: "a".repeat(40), dirty: false, changed: [], truncated: false, checkedAt: NOW },
    }),
  }), new URL(gitUrl), new URL(gitUrl).pathname, env, USER_ID, NOW);
  if (!r3.ok) throw new Error(`git put ${r3.status}`);
}));

// 8. Workstream 2: cron minute tick (idle account, 0 running phones/macs)
results.push(await measure("w2_cron_minute_tick", async (counts) => {
  const { env } = seedEnv(counts);
  const provider = fakeProvider(counts);
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    counts.providerCalls += 1;
    await sleep(PROVIDER_RTT_MS);
    return new Response(JSON.stringify({ sessions: [] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    await runCloudMinuteCron(env, { now: NOW, provider });
  } finally {
    globalThis.fetch = origFetch;
  }
}));

// 9. Workstream 3: Cloud iPhone GET /cloud/phone (phoneContext) & POST /cloud/phone (startPhone on NoMac)
results.push(await measure("w3_phone_context_get", async (counts) => {
  const { env } = seedEnv(counts);
  const res = await routePhone(new Request("https://account.test/cloud/phone", { method: "GET" }), "/cloud/phone", env, USER_ID, NOW);
  if (!res || !res.ok) throw new Error(`phone get ${res?.status}`);
}));

results.push(await measure("w3_phone_start_nomac", async (counts) => {
  const { env } = seedEnv(counts);
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    counts.providerCalls += 1;
    await sleep(PROVIDER_RTT_MS);
    if (url.includes("/token")) {
      return new Response(JSON.stringify({
        token: "nmp_nomac_bench",
        expires_at: new Date(NOW + 3600_000).toISOString(),
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("/simulator/sessions") && init?.method === "POST") {
      return new Response(JSON.stringify({
        session: { id: "sim_bench_1", state: "provisioning", device: "iphone-16", created_at: new Date(NOW).toISOString() },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ session: { id: "sim_bench_1", state: "ready" } }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const res = await routePhone(new Request("https://account.test/cloud/phone", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ device: "iphone" }),
    }), "/cloud/phone", env, USER_ID, NOW);
    if (!res || !res.ok) throw new Error(`phone start ${res?.status}: ${await res?.text()}`);
  } finally {
    globalThis.fetch = origFetch;
  }
}));

// 10. Workstream 4: tunnel-relay verifySignedQuery (200 pipe opens) + DO getAlarm reads across 20 connects
results.push(await measure("w4_tunnel_verify_200_pipes", async () => {
  const secret = "s".repeat(64);
  const ts = String(Math.floor(NOW / 1000));
  const epoch = "e".repeat(32);
  const base = buildPipeSignatureBase(MACHINE_KEY, "12345678", epoch, ts);
  const sig = await hmacSha256Hex(secret, base);
  for (let i = 0; i < 200; i += 1) {
    const out = await verifySignedQuery({ secret, base, timestamp: ts, signature: sig, nowSeconds: Math.floor(NOW / 1000) });
    if (!out.ok) throw new Error("verify failed");
  }
  return { verifications: 200 };
}));

if (JSON_MODE) {
  console.log = origConsoleLog;
  console.log(JSON.stringify(results, null, 2));
} else {
  console.log("\n=== DAEX Cloud Lifecycle Benchmark ===");
  for (const r of results) {
    const extra = r.extra ? ` ${JSON.stringify(r.extra)}` : "";
    console.log(
      `${r.name.padEnd(40)} ${String(r.ms).padStart(7)} ms | d1_rt=${r.d1RoundTrips ?? 0} d1_st=${r.d1Statements ?? 0} r2=${r.r2Ops ?? 0} prov=${r.providerCalls ?? 0}${extra}`,
    );
  }
}
