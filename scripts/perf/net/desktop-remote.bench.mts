// cd apps/ade-cli && npx tsx ../../scripts/perf/net/desktop-remote.bench.mts <command> [options]
//
// A headless "desktop connected to another machine's brain", through the slow-network proxy. It runs
// the desktop's own paired-runtime code (openSyncRuntimeTransport + RuntimeRpcClient from
// apps/desktop/src/main/services/remoteRuntime): the same hello, the same permessage-deflate socket,
// the same JSON-RPC over sync `rpc` envelopes. It does not run the renderer, so "project usable" is
// the first reads a Work tab makes (lanes, sessions, chats), not a painted window.
//
// Commands:
//   pair --target host:port --pin 123456 --state <file>   PIN-pair as a desktop (direct PIN pairing
//                                                          grants runtime RPC); writes credentials
//   run  --target host:port --state <file> --project <registry id> --chat <session id>
//        [--profiles 3g,lte,lan] [--runs 3] [--json <out.jsonl>] [--pipelined]
//        --pipelined sends projects.list right behind ade/initialize, as pairedRuntimeBootstrap does now
//   deadlink --target ... --state <file> --project <id> --chat <id> [--profiles lan,3g] [--runs 5]
//        [--warmups 2] [--liveness legacy|current|probe|pending|pending-legacy] [--faults blackhole,close,stall10,busy]
//        [--cap-ms 120000]
//        How long the desktop takes to notice a link that died. One check is what the 30 s maintenance
//        of remoteConnectionService runs on a connected machine: `legacy` is the code before the
//        dead-link work (one `ping` on the RPC client's default 10-minute wait, and a timeout kept the
//        link), `current` is remoteLinkLiveness.checkLinkAlive, `probe` the pool's old timed-out-call probe
//        (shared/rpcLiveness, whose 12 s "recent traffic" shortcut counts a frame from before the fault).
//        `pending` / `pending-legacy`: a read is waiting when the fault hits, and nothing else checks
//        (a dev build): the pool's quiet-link watch, or the code before (a stream read's 30 s budget,
//        then the probe); see pendingReadOutcome. Faults, through slow-proxy:
//          blackhole   the path goes silent, nothing closes (a host asleep, a Wi-Fi switch): must be noticed
//          close       the connection closes (a brain that restarts): must be noticed at once
//          stall10     silent for 10 s, then back (a stalled brain, a blip): must NOT be noticed
//          busy        a 256 KiB chat page is in flight when the check runs: must NOT be noticed
//        noticeMs counts from the fault to the verdict, the check starting at the fault; the
//        maintenance tick comes on top (0 to 30 s, 15 s on average).
//   pty-stream --target ... --state <file> --project <id> --brain <brain json> --root <project root> --lane <id>
//        [--seconds 40] [--runs 2]   bytes a push subscription carries while a shell nobody shows prints, with and
//        without `ptyDataIds: []` (see ptyStreamOnce)
//   reconnect-reads --target ... --state <file> --project <id> [--profiles lan,3g] [--runs 5] [--warmups 2]
//        The first Work reads after a reconnect (lane.list with status, session.list, chat.listSessions),
//        sent conditionally as remoteConnectionPool sends replay-safe reads, with the pool's own
//        ConditionalActionCache. Two arms per run: `cleared` (the cache forgotten on the drop, the code
//        before) and `kept`. Bytes down through the proxy and time from the redial to the last read.
//
// Steps timed from the moment the socket starts to open:
//   connected     transport up (socket + hello_ok), ade/initialize and projects.list answered
//                 (what bootstrapPairedRuntime does before the desktop shows the machine as connected)
//   projectUsable lane.list, session.list and chat.listSessions for the project, in parallel
//   chatOpen      chat.getChatEventHistory for the big chat (maxEvents 1000, maxBytes 256 KiB, the
//                 chat pane's first read)
// Then the link drops (every proxied connection cut at once) and `reconnect` times a fresh
// bootstrap + one lane.list. The desktop's automatic reconnect also waits its backoff first
// (remoteConnectionService); that wait is policy, reported in the docs, not timed here.
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { medianOrNull as median } from "../service/bench-kit.mts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { openSyncRuntimeTransport } from "../../../apps/desktop/src/main/services/remoteRuntime/syncRuntimeTransport";
import { RuntimeRpcClient } from "../../../apps/desktop/src/main/services/remoteRuntime/runtimeRpcClient";
import { DESKTOP_CLIENT_NAMES } from "../../../apps/desktop/src/shared/runtimeClientNames";
import type { DesktopPairedMachineCredentials } from "../../../apps/desktop/src/shared/types/pairedRuntime";
import { encodeSyncEnvelope, parseSyncEnvelopeFrame } from "../../../apps/ade-cli/src/services/sync/syncProtocol";
// @ts-expect-error plain ESM helper without types
import { startSlowProxy, NETWORK_PROFILES } from "./slow-proxy.mjs";
import { ConditionalActionCache } from "../../../apps/desktop/src/main/services/remoteRuntime/conditionalActionCache";
import { CONDITIONAL_ACTION_IF_NONE_MATCH_PARAM, CONDITIONAL_ACTION_PARAM } from "../../../apps/desktop/src/shared/conditionalActionResult";

const WebSocket = createRequire(path.resolve(import.meta.dirname, "../../../apps/ade-cli/package.json"))("ws") as typeof import("ws").default;

const argv = process.argv.slice(2);
const command = argv[0] ?? "run";
const read = (name: string): string | null => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] ?? null : null;
};
const targetText = read("--target");
if (!targetText) throw new Error("--target host:port is required");
const target = { host: targetText.slice(0, targetText.lastIndexOf(":")) || "127.0.0.1", port: Number(targetText.slice(targetText.lastIndexOf(":") + 1)) };
if (target.port === 8787) throw new Error("Refusing to measure 8787: that is the machine brain.");
const statePath = read("--state") ?? path.join(os.tmpdir(), "ade-desktop-remote-state.json");

async function pair(): Promise<void> {
  const pin = read("--pin");
  if (!pin) throw new Error("--pin is required");
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const dpopPrivateKey = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  const dpopPublicKey = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]).toString("base64");
  const deviceId = `perf-desktop-${randomUUID()}`;
  const siteId = randomUUID().replace(/-/g, "");
  const ws = new WebSocket(`ws://${target.host}:${target.port}/`);
  await new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("error", reject); });
  const result = await new Promise<any>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("pairing timed out")), 20_000);
    ws.on("message", (data: Buffer, isBinary: boolean) => {
      const parsed = parseSyncEnvelopeFrame(isBinary ? data : data.toString("utf8"));
      if (parsed.type === "pairing_result") { clearTimeout(timer); resolve(parsed.payload); }
    });
    ws.send(encodeSyncEnvelope({
      type: "pairing_request",
      requestId: "pair",
      payload: {
        code: pin,
        peer: { deviceId, deviceName: "ADE perf desktop", platform: "macOS", deviceType: "desktop", siteId, dbVersion: 0 },
        dpopPublicKey,
      },
      compressionCodec: "none",
    }));
  });
  ws.close();
  if (!result?.ok || !result.secret) throw new Error(`pairing failed: ${JSON.stringify(result)}`);
  // The host's identity comes from its hello_ok; read it with the new secret.
  const now = new Date().toISOString();
  const credentials: DesktopPairedMachineCredentials = {
    version: 1,
    hostIdentity: { deviceId: "", siteId: "", name: "", platform: "macOS", deviceType: "desktop" },
    deviceId: result.deviceId ?? deviceId,
    siteId,
    deviceName: "ADE perf desktop",
    secret: result.secret,
    dpopPrivateKey,
    dpopPublicKey,
    endpoints: [`ws://${target.host}:${target.port}`],
    createdAt: now,
    updatedAt: now,
  };
  const probe = new WebSocket(`ws://${target.host}:${target.port}/`);
  await new Promise<void>((resolve, reject) => { probe.once("open", () => resolve()); probe.once("error", reject); });
  const { buildDesktopPairedHello } = await import("../../../apps/desktop/src/main/services/remoteRuntime/syncRuntimeTransport");
  const hello = await new Promise<any>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("hello timed out")), 20_000);
    probe.on("message", (data: Buffer, isBinary: boolean) => {
      const parsed = parseSyncEnvelopeFrame(isBinary ? data : data.toString("utf8"));
      if (parsed.type === "hello_ok" || parsed.type === "hello_error") { clearTimeout(timer); resolve(parsed); }
    });
    probe.send(encodeSyncEnvelope({ type: "hello", requestId: "hello", payload: buildDesktopPairedHello(credentials), compressionCodec: "none" }));
  });
  probe.close();
  if (hello.type !== "hello_ok") throw new Error(`paired hello failed: ${JSON.stringify(hello.payload).slice(0, 300)}`);
  const brain = hello.payload.brain;
  credentials.hostIdentity = { deviceId: brain.deviceId, siteId: brain.siteId, name: brain.deviceName, platform: brain.platform, deviceType: brain.deviceType };
  fs.writeFileSync(statePath, `${JSON.stringify(credentials, null, 2)}\n`, { mode: 0o600 });
  console.log(JSON.stringify({ paired: true, deviceId: credentials.deviceId, rpcChannel: hello.payload.features?.rpcChannel === true }));
}

type Timed = { scenario: "connect" | "reconnect"; profile: string; run: number; ms: Record<string, number>; proxy: { connections: number; upBytes: number; downBytes: number }; calls: number };

// Where a bootstrap spends its time: transport (socket + hello_ok), then the RPC calls.
const bootstrapSplits: Array<{ transport: number; rpc: number }> = [];

async function bootstrap(credentials: DesktopPairedMachineCredentials, endpoint: string) {
  const started = performance.now();
  const transport = await openSyncRuntimeTransport({ credentials, endpoint, appVersion: "perf" });
  const transportMs = performance.now() - started;
  const client = new RuntimeRpcClient(transport);
  const note = () => bootstrapSplits.push({ transport: Math.round(transportMs), rpc: Math.round(performance.now() - started - transportMs) });
  if (argv.includes("--pipelined")) {
    // pairedRuntimeBootstrap since P1: projects.list goes out right behind initialize.
    const initializing = client.initialize(DESKTOP_CLIENT_NAMES.remote, "perf");
    const projects = client.call("projects.list", {});
    projects.catch(() => {});
    await initializing;
    await projects;
    note();
    return client;
  }
  await client.initialize(DESKTOP_CLIENT_NAMES.remote, "perf");
  await client.call("projects.list", {});
  note();
  return client;
}

function action(client: RuntimeRpcClient, projectId: string, domain: string, name: string, args: Record<string, unknown>) {
  return client.call("ade/actions/call", {
    projectId,
    name: "run_ade_action",
    arguments: { domain, action: name, args },
  });
}

async function runOnce(credentials: DesktopPairedMachineCredentials, profile: string, run: number, projectId: string, chatId: string): Promise<Timed[]> {
  const proxy = await startSlowProxy({ targetHost: target.host, targetPort: target.port, profile });
  const endpoint = `ws://127.0.0.1:${proxy.port}`;
  const out: Timed[] = [];
  let client: RuntimeRpcClient | null = null;
  try {
    const t0 = performance.now();
    client = await bootstrap(credentials, endpoint);
    const connected = performance.now() - t0;
    const sized = async (label: string, promise: Promise<unknown>) => {
      const result = await promise;
      // DESKTOP_REMOTE_SIZES=1: each read's decoded reply size and when it landed.
      if (process.env.DESKTOP_REMOTE_SIZES === "1") {
        process.stderr.write(`[desktop] ${label} ${Math.round(JSON.stringify(result ?? null).length / 1024)} KB decoded at ${Math.round(performance.now() - t0)} ms\n`);
      }
      return result;
    };
    await Promise.all([
      sized("lane.list", action(client, projectId, "lane", "list", { includeArchived: false, includeStatus: true })),
      sized("session.list", action(client, projectId, "session", "list", { limit: 200 })),
      sized("chat.listSessions", action(client, projectId, "chat", "listSessions", {})),
    ]);
    const projectUsable = performance.now() - t0;
    await sized("chat.getChatEventHistory", action(client, projectId, "chat", "getChatEventHistory", { sessionId: chatId, maxEvents: 1000, maxBytes: 256 * 1024 }));
    const chatOpen = performance.now() - t0;
    const split = bootstrapSplits.at(-1)!;
    out.push({ scenario: "connect", profile, run, ms: { connected: Math.round(connected), transport: split.transport, bootstrapRpc: split.rpc, projectUsable: Math.round(projectUsable), chatOpen: Math.round(chatOpen) }, proxy: proxy.stats(), calls: 7 });

    // Drop the link, then time the fresh bootstrap a reconnect does.
    proxy.dropAll();
    client.close();
    client = null;
    proxy.resetStats();
    const t1 = performance.now();
    client = await bootstrap(credentials, endpoint);
    const reconnected = performance.now() - t1;
    await action(client, projectId, "lane", "list", { includeArchived: false, includeStatus: true });
    const firstRead = performance.now() - t1;
    const resplit = bootstrapSplits.at(-1)!;
    out.push({ scenario: "reconnect", profile, run, ms: { connected: Math.round(reconnected), transport: resplit.transport, bootstrapRpc: resplit.rpc, firstRead: Math.round(firstRead) }, proxy: proxy.stats(), calls: 3 });
  } finally {
    client?.close();
    await proxy.close();
  }
  return out;
}

type Proxy = { port: number; stats(): { connections: number; upBytes: number; downBytes: number }; resetStats(): void; dropAll(): void; setMode(mode: "pass" | "blackhole"): void; close(): Promise<void> };
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const slowest = (values: number[]) => {
  const finite = values.filter(Number.isFinite);
  return finite.length ? Math.max(...finite) : null;
};

/** The maintenance check before the dead-link work: one ping on the client's default wait; a timeout kept the link. */
async function legacyCheck(client: RuntimeRpcClient): Promise<{ alive: boolean }> {
  try {
    await client.call("ping", { link: {} });
    return { alive: true };
  } catch (error) {
    // isImplicitConnectionFailure: only a closed connection was a drop; a timeout left the link in place.
    const message = error instanceof Error ? error.message : String(error);
    return { alive: !/connection (?:was )?(?:interrupted|closed|failed)|stream closed|channel closed|socket closed|ECONNRESET/i.test(message) };
  }
}

/** `valid`: false for a `busy` sample whose page had finished before the check began (it tested nothing). */
type DeadLinkRow = { scenario: "deadlink"; fault: string; profile: string; run: number; liveness: string; valid: boolean; noticed: boolean; noticeMs: number | null; pings: number | null; capped: boolean };

/**
 * A read waiting on the link when the fault hits (the 256 KiB page itself for `busy`). `pending`: the
 * pool's watch (remoteConnectionPool.watchQuietLink): after REMOTE_PENDING_SILENCE_CHECK_MS with the call
 * waiting and nothing received, checkLinkAlive; a link found down closes and the read fails. The
 * timer is RuntimeRpcClient.onQuietWhileWaiting itself. `pending-legacy`: the code before, where a
 * stream read caught it: its 30 s budget, then the 15 s probe (an action's timeout was rethrown
 * with no probe at all). Noticed: the link was declared down; a read that answered is not.
 */
async function pendingReadOutcome(client: RuntimeRpcClient, liveness: string, projectId: string, busy: Promise<unknown> | null): Promise<{ noticed: boolean; pings: number | null }> {
  let pings: number | null = null;
  if (liveness === "pending") {
    const { checkLinkAlive } = await import("../../../apps/desktop/src/main/services/remoteRuntime/remoteLinkLiveness");
    const { REMOTE_PENDING_SILENCE_CHECK_MS } = await import("../../../apps/desktop/src/shared/remoteConnectionPhase");
    client.onQuietWhileWaiting(REMOTE_PENDING_SILENCE_CHECK_MS, () => {
      void checkLinkAlive(client).then((verdict) => {
        pings = (pings ?? 0) + verdict.pings;
        if (!verdict.alive && !client.isClosed()) client.close(verdict.error);
      });
    });
  }
  const read = busy ?? action(client, projectId, "lane", "list", { includeArchived: false, includeStatus: false });
  const budgetMs = liveness === "pending" ? 25_000 : 30_000;
  const timed = Promise.race([read, sleep(budgetMs + 1_000).then(() => { throw new Error("Remote ADE service timed out waiting for method read"); })]);
  try {
    // `busy` swallowed its own failure: a closed client is what tells it apart.
    await timed;
    return { noticed: client.isClosed(), pings };
  } catch (error) {
    if (client.isClosed()) return { noticed: true, pings };
    if (liveness === "pending") return { noticed: false, pings };
    const { probeRpcLiveness } = await import("../../../apps/desktop/src/shared/rpcLiveness");
    const alive = await probeRpcLiveness(client, new WeakMap());
    return { noticed: !alive, pings: 1 };
  }
}

async function deadLinkOnce(credentials: DesktopPairedMachineCredentials, profile: string, run: number, fault: string, projectId: string, chatId: string): Promise<DeadLinkRow> {
  const liveness = read("--liveness") ?? "current";
  const capMs = Number(read("--cap-ms") ?? 120_000);
  const proxy = await startSlowProxy({ targetHost: target.host, targetPort: target.port, profile }) as Proxy;
  let client: RuntimeRpcClient | null = null;
  try {
    client = await bootstrap(credentials, `ws://127.0.0.1:${proxy.port}`);
    await action(client, projectId, "lane", "list", { includeArchived: false, includeStatus: false });
    const check = liveness === "legacy"
      ? (c: RuntimeRpcClient) => legacyCheck(c).then((r) => ({ ...r, pings: 1 }))
      : liveness === "probe"
      // The pool's probe before this round (shared/rpcLiveness.probeRpcLiveness), started at the fault.
      ? async (c: RuntimeRpcClient) => {
        const { probeRpcLiveness, hasRecentTraffic } = await import("../../../apps/desktop/src/shared/rpcLiveness");
        const recent = hasRecentTraffic(c.lastInboundAt());
        return { alive: await probeRpcLiveness(c, new WeakMap()), pings: recent ? 0 : 1 };
      }
      : async (c: RuntimeRpcClient) => {
        // Loaded only in this mode: the module is the dead-link work itself.
        const { checkLinkAlive } = await import("../../../apps/desktop/src/main/services/remoteRuntime/remoteLinkLiveness");
        const verdict = await checkLinkAlive(c, { link: {} });
        return { alive: verdict.alive, pings: verdict.pings };
      };
    let busy: Promise<unknown> | null = null;
    let busySettled = false;
    if (fault === "busy") {
      // The check must run while the page is arriving: wait for its first bytes, not a fixed time. A page that
      // finished before that (a fast LAN) tests nothing, and the sample is marked invalid below.
      const inboundBefore = client.lastInboundAt();
      busy = action(client, projectId, "chat", "getChatEventHistory", { sessionId: chatId, maxEvents: 1000, maxBytes: 256 * 1024 })
        .catch(() => null)
        .finally(() => { busySettled = true; });
      const giveUpAt = performance.now() + 10_000;
      while (!busySettled && client.lastInboundAt() === inboundBefore && performance.now() < giveUpAt) await sleep(1);
    }
    // The busy fault is a test only while its page is still in flight when the check starts.
    const valid = fault !== "busy" || !busySettled;
    const t0 = performance.now();
    if (fault === "blackhole" || fault === "stall10") proxy.setMode("blackhole");
    if (fault === "close") proxy.dropAll();
    if (fault === "stall10") setTimeout(() => proxy.setMode("pass"), 10_000);
    if (liveness === "pending" || liveness === "pending-legacy") {
      const outcome = await Promise.race([pendingReadOutcome(client, liveness, projectId, busy), sleep(capMs).then(() => null)]);
      const elapsed = Math.round(performance.now() - t0);
      return { scenario: "deadlink", fault, profile, run, liveness, valid, noticed: outcome?.noticed ?? false, noticeMs: outcome?.noticed ? elapsed : null, pings: outcome?.pings ?? null, capped: outcome == null };
    }
    const verdict = await Promise.race([check(client), sleep(capMs).then(() => null)]);
    const elapsed = Math.round(performance.now() - t0);
    await busy;
    return { scenario: "deadlink", fault, profile, run, liveness, valid, noticed: verdict ? !verdict.alive : false, noticeMs: verdict && !verdict.alive ? elapsed : null, pings: verdict?.pings ?? null, capped: verdict == null };
  } finally {
    proxy.setMode("pass");
    client?.close();
    await proxy.close();
  }
}

type ReadsRow = { scenario: "reconnect-reads"; arm: "cleared" | "kept"; profile: string; run: number; ms: number; downKB: number; notModified: number; reads: number };

const WORK_READS: Array<[string, string, Record<string, unknown>]> = [
  ["lane", "list", { includeArchived: false, includeStatus: true }],
  ["session", "list", { limit: 200 }],
  ["chat", "listSessions", {}],
];

/** The Work reads as the pool sends replay-safe reads: conditional, with the kept copy's etag. */
async function conditionalReads(client: RuntimeRpcClient, cache: ConditionalActionCache, projectId: string): Promise<number> {
  let notModified = 0;
  await Promise.all(WORK_READS.map(async ([domain, name, args]) => {
    const request = { domain, action: name, args };
    const key = cache.key("bench-target", projectId, request);
    const etag = cache.etagFor(key);
    const reply = await client.call("ade/actions/call", {
      projectId,
      name: "run_ade_action",
      [CONDITIONAL_ACTION_PARAM]: true,
      ...(etag ? { [CONDITIONAL_ACTION_IF_NONE_MATCH_PARAM]: etag } : {}),
      arguments: { domain, action: name, args },
    }) as Record<string, unknown>;
    if (reply?.notModified === true) notModified += 1;
    if (reply && typeof reply === "object" && reply.ok !== false) cache.resolve("bench-target", key, reply);
  }));
  return notModified;
}

async function reconnectReadsOnce(credentials: DesktopPairedMachineCredentials, profile: string, run: number, projectId: string): Promise<ReadsRow[]> {
  const out: ReadsRow[] = [];
  for (const arm of ["cleared", "kept"] as const) {
    const proxy = await startSlowProxy({ targetHost: target.host, targetPort: target.port, profile }) as Proxy;
    const endpoint = `ws://127.0.0.1:${proxy.port}`;
    const cache = new ConditionalActionCache();
    let client: RuntimeRpcClient | null = null;
    try {
      client = await bootstrap(credentials, endpoint);
      await conditionalReads(client, cache, projectId);
      proxy.dropAll();
      client.close();
      client = null;
      // The code before cleared the pool's kept results on every drop.
      if (arm === "cleared") cache.forgetTarget("bench-target");
      proxy.resetStats();
      const t0 = performance.now();
      client = await bootstrap(credentials, endpoint);
      const notModified = await conditionalReads(client, cache, projectId);
      out.push({ scenario: "reconnect-reads", arm, profile, run, ms: Math.round(performance.now() - t0), downKB: +(proxy.stats().downBytes / 1024).toFixed(1), notModified, reads: WORK_READS.length });
    } finally {
      client?.close();
      await proxy.close();
    }
  }
  return out;
}

type PtyStreamRow = { scenario: "pty-stream"; arm: "all" | "filtered"; profile: string; run: number; seconds: number; downKB: number; events: Record<string, number> };

/**
 * A desktop's push subscription (`runtimeEvents.subscribe`, as remoteConnectionPool opens it) while one shell on
 * the brain prints 4 lines a second and no view on the desktop shows it. `all`: no `ptyDataIds`, what a window
 * that never said which terminals it shows subscribes with today (ptyDataSubscriptions.ts: null = every
 * terminal's output). `filtered`: `ptyDataIds: []`. Bytes down through the proxy during the print, and the
 * events received by type (lifecycle, chat and session events must still arrive).
 */
async function ptyStreamOnce(credentials: DesktopPairedMachineCredentials, profile: string, run: number, projectId: string): Promise<PtyStreamRow[]> {
  const brainJson = read("--brain");
  const root = read("--root");
  const laneId = read("--lane");
  if (!brainJson || !root || !laneId) throw new Error("pty-stream needs --brain <brain json> --root <project root> --lane <lane id>");
  const seconds = Number(read("--seconds") ?? 40);
  const { connectBrain } = await import("./brain-rpc.mts");
  const out: PtyStreamRow[] = [];
  for (const arm of ["all", "filtered"] as const) {
    const proxy = await startSlowProxy({ targetHost: target.host, targetPort: target.port, profile }) as Proxy;
    let client: RuntimeRpcClient | null = null;
    const brain = await connectBrain(JSON.parse(fs.readFileSync(brainJson, "utf8")).socket, "pty-stream");
    try {
      await brain.addProject(root);
      client = await bootstrap(credentials, `ws://127.0.0.1:${proxy.port}`);
      const events: Record<string, number> = {};
      client.onNotification("runtime/event", (params: any) => {
        const type = String(params?.event?.payload?.type ?? params?.event?.category ?? "?");
        events[type] = (events[type] ?? 0) + 1;
      });
      await client.call("runtimeEvents.subscribe", { projectId, replay: false, ...(arm === "filtered" ? { ptyDataIds: [] } : {}) });
      const created = await brain.action("run_ade_action", { domain: "pty", action: "create", args: { laneId, cols: 120, rows: 36, tracked: true, title: `pty-stream ${arm}` } });
      const ptyId = created?.result?.ptyId;
      await sleep(2_000);
      proxy.resetStats();
      const until = performance.now() + seconds * 1000;
      let i = 0;
      while (performance.now() < until) {
        await brain.action("run_ade_action", { domain: "pty", action: "write", args: { ptyId, data: `echo line-${i++}-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\r` } });
        await sleep(250);
      }
      const downKB = +(proxy.stats().downBytes / 1024).toFixed(1);
      await brain.action("run_ade_action", { domain: "pty", action: "write", args: { ptyId, data: "exit\r" } });
      await sleep(2_500);
      out.push({ scenario: "pty-stream", arm, profile, run, seconds, downKB, events });
    } finally {
      brain.close();
      client?.close();
      await proxy.close();
    }
  }
  return out;
}

function emit(row: unknown): void {
  console.log(JSON.stringify(row));
  const json = read("--json");
  if (json) fs.appendFileSync(json, `${JSON.stringify(row)}\n`);
}

if (command === "pair") {
  await pair();
} else if (command === "pty-stream") {
  const credentials = JSON.parse(fs.readFileSync(statePath, "utf8")) as DesktopPairedMachineCredentials;
  const projectId = read("--project");
  if (!projectId) throw new Error("--project is required");
  const runs = Number(read("--runs") ?? 2);
  for (let run = 1; run <= runs; run += 1) {
    for (const profile of (read("--profiles") ?? "lan").split(",").filter(Boolean)) {
      for (const row of await ptyStreamOnce(credentials, profile, run, projectId)) emit(row);
    }
  }
} else if (command === "deadlink" || command === "reconnect-reads") {
  const credentials = JSON.parse(fs.readFileSync(statePath, "utf8")) as DesktopPairedMachineCredentials;
  const projectId = read("--project");
  const chatId = read("--chat") ?? "";
  if (!projectId) throw new Error("--project is required");
  if (command === "deadlink" && !chatId) throw new Error("--chat is required for deadlink (the busy fault reads it)");
  const profiles = (read("--profiles") ?? "lan,3g").split(",").filter(Boolean);
  for (const profile of profiles) if (!NETWORK_PROFILES[profile]) throw new Error(`Unknown profile ${profile}`);
  const runs = Number(read("--runs") ?? 5);
  const warmups = Number(read("--warmups") ?? 2);
  const faults = (read("--faults") ?? "blackhole,close,stall10,busy").split(",").filter(Boolean);
  const rows: Array<DeadLinkRow | ReadsRow> = [];
  for (let run = 1 - warmups; run <= runs; run += 1) {
    for (const profile of profiles) {
      // Faults run one after another: a busy brain must not slow another fault's check.
      const got: Array<DeadLinkRow | ReadsRow> = [];
      if (command === "deadlink") for (const fault of faults) got.push(await deadLinkOnce(credentials, profile, run, fault, projectId, chatId));
      else got.push(...await reconnectReadsOnce(credentials, profile, run, projectId));
      for (const row of got) {
        if (run < 1) continue;
        emit(row);
        rows.push(row);
      }
    }
  }
  const groups = new Map<string, Array<DeadLinkRow | ReadsRow>>();
  for (const row of rows) {
    const key = row.scenario === "deadlink" ? `deadlink ${row.liveness} ${row.fault} ${row.profile}` : `reconnect-reads ${row.arm} ${row.profile}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  for (const [key, group] of groups) {
    if (group[0]!.scenario === "deadlink") {
      const all = group as DeadLinkRow[];
      // Invalid samples are counted, never summarised.
      const dl = all.filter((row) => row.valid);
      const times = dl.map((row) => row.noticeMs ?? Number.NaN);
      emit({ summary: key, runs: dl.length, invalid: all.length - dl.length, noticed: dl.filter((row) => row.noticed).length, capped: dl.filter((row) => row.capped).length, noticeMsMedian: median(times), noticeMsSlowest: slowest(times) });
    } else {
      const rr = group as ReadsRow[];
      emit({ summary: key, runs: rr.length, msMedian: median(rr.map((row) => row.ms)), msSlowest: slowest(rr.map((row) => row.ms)), downKBMedian: median(rr.map((row) => row.downKB)), downKBSlowest: slowest(rr.map((row) => row.downKB)), notModifiedMedian: median(rr.map((row) => row.notModified)) });
    }
  }
} else {
  const credentials = JSON.parse(fs.readFileSync(statePath, "utf8")) as DesktopPairedMachineCredentials;
  const projectId = read("--project");
  const chatId = read("--chat");
  if (!projectId || !chatId) throw new Error("--project and --chat are required");
  const profiles = (read("--profiles") ?? "3g,lte,lan").split(",").filter(Boolean);
  for (const profile of profiles) if (!NETWORK_PROFILES[profile]) throw new Error(`Unknown profile ${profile}`);
  const runs = Number(read("--runs") ?? 3);
  const json = read("--json");
  const results: Timed[] = [];
  for (let run = 1; run <= runs; run += 1) {
    for (const profile of profiles) {
      for (const row of await runOnce(credentials, profile, run, projectId, chatId)) {
        console.log(JSON.stringify(row));
        results.push(row);
        if (json) fs.appendFileSync(json, `${JSON.stringify(row)}\n`);
      }
    }
  }
  const groups = new Map<string, Timed[]>();
  for (const row of results) groups.set(`${row.scenario} ${row.profile}`, [...(groups.get(`${row.scenario} ${row.profile}`) ?? []), row]);
  for (const [key, rows] of groups) {
    const steps = Object.keys(rows[0]!.ms);
    console.log(JSON.stringify({
      summary: key,
      runs: rows.length,
      ms: Object.fromEntries(steps.map((step) => [step, median(rows.map((row) => row.ms[step]!))])),
      downKB: +((median(rows.map((row) => row.proxy.downBytes)) ?? 0) / 1024).toFixed(1),
      upKB: +((median(rows.map((row) => row.proxy.upBytes)) ?? 0) / 1024).toFixed(1),
      connections: median(rows.map((row) => row.proxy.connections)),
    }));
  }
}
process.exit(0);
