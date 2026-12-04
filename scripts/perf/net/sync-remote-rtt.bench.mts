// Deterministic sync-ON 2-brain + simulated RTT + wire-level RPC/frame/byte counter benchmark.
//
// Runs two isolated measurement components:
//   - An isolated sync-ON host brain (measure-brain.mjs: own HOME/ADE_HOME, no-github.cjs,
//     no-agents.cjs, guard-sync-port.cjs) serving a seeded 1,000-chat / 20-lane synthetic project.
//   - A paired desktop RPC client + optional replica peer wired through slow-proxy.mjs across
//     simulated RTT profiles (local0=0ms, lan40=40ms, relay120=120ms, cloud220=220ms).
//
// Usage (from apps/ade-cli):
//   npx tsx ../../scripts/perf/net/sync-remote-rtt.bench.mts --dir <scratch-dir> \
//     [--profiles local0,lan40,relay120,cloud220] [--runs 2] [--idle-sec 15] [--json <out.jsonl>]
//
// Safe on any OS (macOS, Windows, Linux): never touches ~/.ade, port 8787, GitHub, or agents.
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { medianOrNull as median } from "../service/bench-kit.mts";
import { openSyncRuntimeTransport, buildDesktopPairedHello } from "../../../apps/desktop/src/main/services/remoteRuntime/syncRuntimeTransport";
import { RuntimeRpcClient } from "../../../apps/desktop/src/main/services/remoteRuntime/runtimeRpcClient";
import { ConditionalActionCache } from "../../../apps/desktop/src/main/services/remoteRuntime/conditionalActionCache";
import {
  CONDITIONAL_ACTION_IF_NONE_MATCH_PARAM,
  CONDITIONAL_ACTION_PARAM,
} from "../../../apps/desktop/src/shared/conditionalActionResult";
import { DESKTOP_CLIENT_NAMES } from "../../../apps/desktop/src/shared/runtimeClientNames";
import type { DesktopPairedMachineCredentials } from "../../../apps/desktop/src/shared/types/pairedRuntime";
import { encodeSyncEnvelope, parseSyncEnvelopeFrame } from "../../../apps/ade-cli/src/services/sync/syncProtocol";
// @ts-expect-error plain ESM helper
import { startSlowProxy } from "./slow-proxy.mjs";
// @ts-expect-error plain CJS helper
import scratchPathGuard from "./scratch-path-guard.cjs";

const WebSocket = createRequire(path.resolve(import.meta.dirname, "../../../apps/ade-cli/package.json"))("ws") as typeof import("ws").default;

const repoRoot = path.resolve(import.meta.dirname, "../../..");
const argv = process.argv.slice(2);
const readArg = (name: string, fallback: string | null = null): string | null => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] ?? fallback : fallback;
};

const dirArg = readArg("--dir");
const scratchDir = path.resolve(
  dirArg ?? path.join(os.tmpdir(), "ade-perf-sync-remote-rtt"),
);
scratchPathGuard.assertScratchPath(scratchDir, {
  label: "--dir",
  extra: [[repoRoot, "the repo worktree"]],
});

const profiles = (readArg("--profiles", "local0,lan40,relay120,cloud220") ?? "local0,lan40,relay120,cloud220")
  .split(",")
  .map((p) => p.trim())
  .filter(Boolean);
const runs = Math.max(1, Number(readArg("--runs", "2")));
const idleSec = Math.max(0, Number(readArg("--idle-sec", "15")));
const jsonOut = readArg("--json");
const cliPath = path.resolve(readArg("--cli") ?? path.join(repoRoot, "apps/ade-cli/dist/cli.cjs"));
const tsxCli = path.join(repoRoot, "apps/ade-cli/node_modules/tsx/dist/cli.mjs");
const PIN = "424242";

function emit(record: Record<string, unknown>): void {
  const line = JSON.stringify(record);
  console.log(line);
  if (jsonOut) fs.appendFileSync(jsonOut, `${line}\n`);
}

function runNode(args: string[], options: { cwd?: string } = {}): string {
  return execFileSync(process.execPath, args, {
    cwd: options.cwd ?? repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
}

function ensureSyntheticProject(projectDir: string): { projectId: string; bigChatId: string; laneIds: string[] } {
  const markerPath = path.join(projectDir, ".ade", "synth-meta.json");
  if (fs.existsSync(markerPath) && fs.existsSync(path.join(projectDir, ".ade", "ade.db"))) {
    return JSON.parse(fs.readFileSync(markerPath, "utf8"));
  }
  fs.mkdirSync(path.dirname(projectDir), { recursive: true });
  const raw = runNode(
    [tsxCli, path.join(repoRoot, "scripts/perf/net/make-synthetic-project.mts"), projectDir],
    { cwd: path.join(repoRoot, "apps/ade-cli") },
  );
  const parsed = JSON.parse(raw.trim().split("\n").pop()!);
  // Discover lane ids from the synthetic sqlite DB (read-only).
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  const db = new DatabaseSync(path.join(projectDir, ".ade", "ade.db"), { readOnly: true });
  let laneIds: string[] = [];
  try {
    laneIds = (db.prepare("select id from lanes where archived_at is null order by id limit 6").all() as Array<{ id: string }>)
      .map((r) => String(r.id));
  } finally {
    db.close();
  }
  const meta = { projectId: String(parsed.projectId), bigChatId: String(parsed.bigChatId), laneIds };
  fs.writeFileSync(markerPath, `${JSON.stringify(meta, null, 2)}\n`);
  return meta;
}

async function openSocket(url: string): Promise<import("ws").default> {
  const ws = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  return ws;
}

async function openWsWithRetry(url: string, attempts = 20): Promise<import("ws").default> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await openSocket(url);
    } catch (error) {
      lastError = error;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw lastError;
}

type ParsedEnvelope = ReturnType<typeof parseSyncEnvelopeFrame>;

function sendAndWait(
  ws: import("ws").default,
  envelope: Record<string, unknown>,
  matchTypes: ReadonlySet<string>,
  timeoutMs: number,
  label: string,
  onSend?: () => void,
): Promise<ParsedEnvelope> {
  return new Promise<ParsedEnvelope>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out`)), timeoutMs);
    const onMessage = (data: Buffer, isBinary: boolean) => {
      const parsed = parseSyncEnvelopeFrame(isBinary ? data : data.toString("utf8"));
      if (matchTypes.has(parsed.type)) {
        clearTimeout(timer);
        ws.off("message", onMessage);
        resolve(parsed);
      }
    };
    ws.on("message", onMessage);
    onSend?.();
    ws.send(encodeSyncEnvelope({ ...envelope, compressionCodec: "none" } as Parameters<typeof encodeSyncEnvelope>[0]));
  });
}

async function pairDesktop(syncPort: number, name: string): Promise<DesktopPairedMachineCredentials> {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const dpopPrivateKey = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  const dpopPublicKey = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x, "base64url"),
    Buffer.from(jwk.y, "base64url"),
  ]).toString("base64");
  const deviceId = `perf-${name}-${randomUUID()}`;
  const siteId = randomUUID().replace(/-/g, "");
  const ws = await openWsWithRetry(`ws://127.0.0.1:${syncPort}/`);
  const pairEnvelope = await sendAndWait(
    ws,
    {
      type: "pairing_request",
      requestId: "pair",
      payload: {
        code: PIN,
        peer: { deviceId, deviceName: `ADE perf ${name}`, platform: "macOS", deviceType: "desktop", siteId, dbVersion: 0 },
        dpopPublicKey,
      },
    },
    new Set(["pairing_result"]),
    20_000,
    "pairing",
  );
  ws.close();
  const result = pairEnvelope.payload as { ok?: boolean; secret?: string; deviceId?: string } | undefined;
  if (!result?.ok || !result.secret) throw new Error(`pairing failed: ${JSON.stringify(result)}`);

  const now = new Date().toISOString();
  const credentials: DesktopPairedMachineCredentials = {
    version: 1,
    hostIdentity: { deviceId: "", siteId: "", name: "", platform: "macOS", deviceType: "desktop" },
    deviceId: result.deviceId ?? deviceId,
    siteId,
    deviceName: `ADE perf ${name}`,
    secret: result.secret,
    dpopPrivateKey,
    dpopPublicKey,
    endpoints: [`ws://127.0.0.1:${syncPort}`],
    createdAt: now,
    updatedAt: now,
  };
  const probe = await openSocket(`ws://127.0.0.1:${syncPort}/`);
  const hello = await sendAndWait(
    probe,
    {
      type: "hello",
      requestId: "hello",
      payload: buildDesktopPairedHello(credentials),
    },
    new Set(["hello_ok", "hello_error"]),
    20_000,
    "hello",
  );
  probe.close();
  if (hello.type !== "hello_ok") throw new Error(`paired hello failed: ${JSON.stringify(hello.payload)}`);
  const brain = (hello.payload as { brain: { deviceId: string; siteId: string; deviceName: string; platform: string; deviceType: string } }).brain;
  credentials.hostIdentity = {
    deviceId: brain.deviceId,
    siteId: brain.siteId,
    name: brain.deviceName,
    platform: brain.platform,
    deviceType: brain.deviceType,
  };
  return credentials;
}

class WireRpcMeter {
  rpcCount = 0;
  notModifiedCount = 0;
  readonly client: RuntimeRpcClient;

  constructor(client: RuntimeRpcClient) {
    this.client = client;
  }

  reset(): void {
    this.rpcCount = 0;
    this.notModifiedCount = 0;
  }

  call<T = unknown>(method: string, params: Record<string, unknown>): Promise<T> {
    this.rpcCount += 1;
    return this.client.call(method, params) as Promise<T>;
  }

  action<T = unknown>(
    projectId: string,
    domain: string,
    name: string,
    args: Record<string, unknown>,
    conditional?: { cache: ConditionalActionCache; targetId: string },
  ): Promise<T> {
    this.rpcCount += 1;
    const req = { domain, action: name, args };
    const cacheKey = conditional ? conditional.cache.key(conditional.targetId, projectId, req) : null;
    const etag = conditional && cacheKey ? conditional.cache.etagFor(cacheKey) : null;
    const params: Record<string, unknown> = {
      projectId,
      name: "run_ade_action",
      arguments: req,
    };
    if (conditional) {
      params[CONDITIONAL_ACTION_PARAM] = true;
      if (etag) params[CONDITIONAL_ACTION_IF_NONE_MATCH_PARAM] = etag;
    }
    return this.client.call("ade/actions/call", params).then((raw) => {
      if (raw && typeof raw === "object") {
        const reply = raw as Record<string, unknown>;
        if (reply.ok === false || reply.isError === true) {
          throw new Error(`Action ${domain}.${name} failed: ${String(reply.error ?? reply.message ?? JSON.stringify(reply))}`);
        }
        if (!conditional || !cacheKey) return raw as T;
        if (reply.notModified === true) this.notModifiedCount += 1;
        return (conditional.cache.resolve(conditional.targetId, cacheKey, reply) ?? reply) as T;
      }
      return raw as T;
    });
  }
}

async function bootstrapClient(
  credentials: DesktopPairedMachineCredentials,
  endpoint: string,
): Promise<{ client: RuntimeRpcClient; meter: WireRpcMeter; projects: any[]; ms: number }> {
  const t0 = performance.now();
  const transport = await openSyncRuntimeTransport({ credentials, endpoint, appVersion: "perf" });
  const client = new RuntimeRpcClient(transport);
  const meter = new WireRpcMeter(client);
  const initializing = meter.call("ade/initialize", {
    clientInfo: { name: DESKTOP_CLIENT_NAMES.remote, version: "perf" },
  });
  const projectsPromise = meter.call<{ projects: any[] }>("projects.list", {});
  projectsPromise.catch(() => {});
  await initializing;
  const projectsResp = await projectsPromise;
  const projects = Array.isArray(projectsResp) ? projectsResp : (projectsResp?.projects ?? []);
  return { client, meter, projects, ms: performance.now() - t0 };
}

async function measureIdleChatter(
  syncPort: number,
  credentials: DesktopPairedMachineCredentials,
  projectId: string,
  seconds: number,
): Promise<{ durationSec: number; framesIn: number; framesOut: number; byType: Record<string, number>; downKBPerMin: number; upKBPerMin: number }> {
  const proxy = await startSlowProxy({ targetHost: "127.0.0.1", targetPort: syncPort, profile: "relay120" });
  const endpoint = `ws://127.0.0.1:${proxy.port}`;
  let ws: import("ws").default | null = null;
  const byType: Record<string, number> = {};
  let framesIn = 0;
  let framesOut = 0;
  try {
    ws = await openSocket(endpoint);
    const sendEnv = (env: Record<string, unknown>) => {
      framesOut += 1;
      ws!.send(encodeSyncEnvelope({ ...env, compressionCodec: "none" } as Parameters<typeof encodeSyncEnvelope>[0]));
    };
    await sendAndWait(
      ws,
      {
        type: "hello",
        requestId: "idle-hello",
        payload: {
          ...buildDesktopPairedHello(credentials),
          projectId,
        },
      },
      new Set(["hello_ok"]),
      15_000,
      "idle hello",
      () => { framesOut += 1; },
    );
    // Subscribe to roster so we capture real steady-state roster + heartbeat chatter.
    sendEnv({ type: "roster_subscribe", requestId: "idle-roster", payload: {} });
    // Let initial snapshot settle for 1.5s, then reset counters for clean steady-state idle measurement.
    await new Promise((r) => setTimeout(r, 1_500));
    proxy.resetStats();
    framesIn = 0;
    framesOut = 0;
    for (const key of Object.keys(byType)) delete byType[key];
    ws.on("message", (data: Buffer, isBinary: boolean) => {
      framesIn += 1;
      try {
        const parsed = parseSyncEnvelopeFrame(isBinary ? data : data.toString("utf8"));
        byType[parsed.type] = (byType[parsed.type] ?? 0) + 1;
      } catch {
        byType.unknown = (byType.unknown ?? 0) + 1;
      }
    });
    await new Promise((r) => setTimeout(r, seconds * 1000));
    const stats = proxy.stats();
    const scale = 60 / seconds;
    return {
      durationSec: seconds,
      framesIn,
      framesOut,
      byType,
      downKBPerMin: +(((stats.downBytes / 1024) * scale)).toFixed(2),
      upKBPerMin: +(((stats.upBytes / 1024) * scale)).toFixed(2),
    };
  } finally {
    ws?.close();
    await proxy.close();
  }
}

async function main(): Promise<void> {
  const projectDir = path.join(scratchDir, "synth-project");
  const brainDir = path.join(scratchDir, "host-brain");
  fs.mkdirSync(brainDir, { recursive: true });

  const synth = ensureSyntheticProject(projectDir);
  const measureBrainScript = path.join(repoRoot, "scripts/perf/net/measure-brain.mjs");

  // Always stop any stale brain in this scratch dir before starting.
  try { runNode([measureBrainScript, "stop", "--dir", brainDir, "--n", "host"]); } catch { /* not running */ }

  let started = false;
  try {
    const startOut = runNode([measureBrainScript, "start", "--dir", brainDir, "--n", "host", "--cli", cliPath]);
    started = true;
    const brainInfo = JSON.parse(startOut.trim().split("\n").pop()!);
    let syncPort = Number(brainInfo.syncPort);
    if (!syncPort || syncPort === 8787) throw new Error(`Refusing unsafe syncPort=${syncPort}`);

    // Register synthetic project on host brain, then restart it once so it hosts
    // the project at start and enables `allowDirectPinRuntimeHost` (`rpcChannel: true`)
    // deterministically across macOS, Linux, and Windows (matches rig.mjs).
    runNode([measureBrainScript, "cli", "--dir", brainDir, "--n", "host", "--cli", cliPath, "--cwd", projectDir, "--", "projects", "add", projectDir]);
    runNode([measureBrainScript, "stop", "--dir", brainDir, "--n", "host"]);
    const restartOut = runNode([measureBrainScript, "start", "--dir", brainDir, "--n", "host", "--cli", cliPath]);
    const restartedInfo = JSON.parse(restartOut.trim().split("\n").pop()!);
    syncPort = Number(restartedInfo.syncPort);
    if (!syncPort || syncPort === 8787) throw new Error(`Refusing unsafe syncPort=${syncPort}`);
    const secretsDir = path.join(brainDir, "home", ".ade", "secrets");
    fs.mkdirSync(secretsDir, { recursive: true });
    fs.writeFileSync(
      path.join(secretsDir, "sync-pin.json"),
      JSON.stringify({ pin: PIN, updatedAt: new Date().toISOString() }),
    );

    // Pair desktop credentials and locate registry projectId. Wait briefly if
    // the host is still promoting from the projectless fallback to project host.
    const desktopCreds = await pairDesktop(syncPort, "desktop");
    let probe: Awaited<ReturnType<typeof bootstrapClient>> | null = null;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        probe = await bootstrapClient(desktopCreds, `ws://127.0.0.1:${syncPort}`);
        break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (attempt < 19 && (/runtime RPC support/i.test(msg) || /ECONNREFUSED|closed|socket/i.test(msg))) {
          await new Promise((r) => setTimeout(r, 250));
          continue;
        }
        throw err;
      }
    }
    if (!probe) throw new Error("Failed to bootstrap paired runtime client.");
    const resolvedProjectDir = path.resolve(projectDir);
    const matchesProjectRoot = (candidate: unknown): boolean => {
      const resolved = path.resolve(String(candidate ?? ""));
      if (resolved === resolvedProjectDir) return true;
      return process.platform !== "linux" && resolved.toLowerCase() === resolvedProjectDir.toLowerCase();
    };
    const registryProject = probe.projects.find((p: Record<string, unknown>) => matchesProjectRoot(p.rootPath)) ?? probe.projects[0];
    const projectId = String(registryProject?.projectId ?? registryProject?.id ?? "");
    if (!projectId) throw new Error(`Synthetic project not found in projects.list: ${JSON.stringify(probe.projects)}`);
    // Warm project runtime once so cold DB boot doesn't skew profile 1 vs profile 4, and probe bundle support.
    await probe.meter.action(projectId, "lane", "list", { includeArchived: false, includeStatus: false });
    let supportsOpenBundle = false;
    try {
      const bundleProbe = await probe.meter.action<{ ok?: boolean; isError?: boolean; result?: { history?: unknown } }>(
        projectId,
        "chat",
        "openBundle",
        {
          sessionId: synth.bigChatId,
          maxEvents: 10,
          maxBytes: 16 * 1024,
        },
      );
      supportsOpenBundle = Boolean(bundleProbe && bundleProbe.ok !== false && bundleProbe.isError !== true && bundleProbe.result?.history);
    } catch {
      supportsOpenBundle = false;
    }
    probe.client.close();

    const targetLaneId = synth.laneIds[1] ?? synth.laneIds[0] ?? "";
    const results: Array<Record<string, unknown>> = [];

    for (const profile of profiles) {
      for (let run = 1; run <= runs; run += 1) {
        const proxy = await startSlowProxy({ targetHost: "127.0.0.1", targetPort: syncPort, profile });
        const endpoint = `ws://127.0.0.1:${proxy.port}`;
        let client: RuntimeRpcClient | null = null;
        try {
          // 1. Cold connect + bootstrap
          proxy.resetStats();
          const boot = await bootstrapClient(desktopCreds, endpoint);
          client = boot.client;
          const meter = boot.meter;
          const connectStats = proxy.stats();
          const connectMs = Math.round(boot.ms);
          const connectRpcs = meter.rpcCount;

          // 2. Open remote chat (composite chat.openBundle when supported, else legacy multi-RPC set)
          proxy.resetStats();
          meter.reset();
          const chatT0 = performance.now();
          let chatOpenMode = supportsOpenBundle ? "bundle" : "legacy";
          if (supportsOpenBundle) {
            await meter.action(projectId, "chat", "openBundle", {
              sessionId: synth.bigChatId,
              laneId: targetLaneId || undefined,
              maxEvents: 1000,
              maxBytes: 256 * 1024,
              includeSessions: true,
              includeAiStatus: true,
              includeSlashCommands: true,
              includeProjectConfig: true,
            });
          } else {
            // Real multi-RPC set AgentChatPane fires on remote chat open.
            await Promise.all([
              meter.action(projectId, "chat", "getChatEventHistory", {
                sessionId: synth.bigChatId,
                maxEvents: 1000,
                maxBytes: 256 * 1024,
              }),
              meter.action(projectId, "chat", "listSessions", { laneId: targetLaneId || undefined }),
              meter.action(projectId, "ai", "getStatus", {}),
              meter.action(projectId, "config", "getProjectConfig", {}),
              meter.action(projectId, "chat", "getSlashCommands", { sessionId: synth.bigChatId }),
            ]);
          }
          const chatOpenMs = Math.round(performance.now() - chatT0);
          const chatOpenStats = proxy.stats();
          const chatOpenRpcs = meter.rpcCount;

          // 3. Switch remote lane (Lanes/Git overview reads)
          proxy.resetStats();
          meter.reset();
          const laneT0 = performance.now();
          await Promise.all([
            meter.action(projectId, "lane", "list", { includeArchived: false, includeStatus: true }),
            meter.action(projectId, "session", "list", { laneId: targetLaneId || undefined, limit: 200 }),
            meter.action(projectId, "git", "listRecentCommits", { laneId: targetLaneId || undefined, limit: 40, includeCoAuthors: true }),
            meter.action(projectId, "git", "getSyncStatus", { laneId: targetLaneId || undefined }),
            meter.action(projectId, "diff", "getChanges", { laneId: targetLaneId || undefined }),
          ]);
          const laneSwitchMs = Math.round(performance.now() - laneT0);
          const laneSwitchStats = proxy.stats();
          const laneSwitchRpcs = meter.rpcCount;

          // 4. Warm reconnect conditional reads (prime cache, drop, reconnect, re-read)
          const cache = new ConditionalActionCache();
          const cond = { cache, targetId: "perf-host" };
          await Promise.all([
            meter.action(projectId, "lane", "list", { includeArchived: false, includeStatus: true }, cond),
            meter.action(projectId, "session", "list", { limit: 200 }, cond),
            meter.action(projectId, "chat", "listSessions", {}, cond),
            meter.action(projectId, "pr", "listAll", {}, cond),
          ]);
          proxy.dropAll();
          client.close();
          client = null;

          proxy.resetStats();
          const reconT0 = performance.now();
          const reboot = await bootstrapClient(desktopCreds, endpoint);
          client = reboot.client;
          const remeter = reboot.meter;
          await Promise.all([
            remeter.action(projectId, "lane", "list", { includeArchived: false, includeStatus: true }, cond),
            remeter.action(projectId, "session", "list", { limit: 200 }, cond),
            remeter.action(projectId, "chat", "listSessions", {}, cond),
            remeter.action(projectId, "pr", "listAll", {}, cond),
          ]);
          const reconnectWarmMs = Math.round(performance.now() - reconT0);
          const reconnectStats = proxy.stats();

          const row = {
            profile,
            run,
            connectMs,
            connectRpcs,
            connectDownKB: +(connectStats.downBytes / 1024).toFixed(1),
            chatOpenMode,
            chatOpenMs,
            chatOpenRpcs,
            chatOpenDownKB: +(chatOpenStats.downBytes / 1024).toFixed(1),
            chatOpenUpKB: +(chatOpenStats.upBytes / 1024).toFixed(1),
            laneSwitchMs,
            laneSwitchRpcs,
            laneSwitchDownKB: +(laneSwitchStats.downBytes / 1024).toFixed(1),
            reconnectWarmMs,
            reconnectNotModified: remeter.notModifiedCount,
            reconnectDownKB: +(reconnectStats.downBytes / 1024).toFixed(1),
          };
          results.push(row);
          emit(row);
        } finally {
          client?.close();
          await proxy.close();
        }
      }
    }

    // 5. Idle sync chatter (optional, skipped if --idle-sec 0)
    let idle: Record<string, unknown> | null = null;
    if (idleSec > 0) {
      const idleCreds = await pairDesktop(syncPort, "idle-peer");
      idle = await measureIdleChatter(syncPort, idleCreds, projectId, idleSec);
      emit({ scenario: "idleChatter", ...idle });
    }

    // Per-profile median summary
    const summary = profiles.map((profile) => {
      const subset = results.filter((r) => r.profile === profile);
      return {
        profile,
        connectMs: median(subset.map((r) => Number(r.connectMs))),
        chatOpenMode: subset[0]?.chatOpenMode,
        chatOpenMs: median(subset.map((r) => Number(r.chatOpenMs))),
        chatOpenRpcs: median(subset.map((r) => Number(r.chatOpenRpcs))),
        chatOpenDownKB: median(subset.map((r) => Number(r.chatOpenDownKB))),
        laneSwitchMs: median(subset.map((r) => Number(r.laneSwitchMs))),
        laneSwitchDownKB: median(subset.map((r) => Number(r.laneSwitchDownKB))),
        reconnectWarmMs: median(subset.map((r) => Number(r.reconnectWarmMs))),
        reconnectNotModified: median(subset.map((r) => Number(r.reconnectNotModified))),
        reconnectDownKB: median(subset.map((r) => Number(r.reconnectDownKB))),
      };
    });
    emit({ summary, idle, platform: process.platform, node: process.version });
  } finally {
    if (started) {
      try { runNode([measureBrainScript, "stop", "--dir", brainDir, "--n", "host"]); } catch { /* best effort */ }
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
