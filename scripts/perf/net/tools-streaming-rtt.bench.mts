// Deterministic cross-machine PTY streaming benchmark across simulated WAN RTTs
// (local0=0ms, lan40=40ms, relay120=120ms, cloud220=220ms) using an isolated
// sync-ON host brain (measure-brain.mjs: no-github.cjs, no-agents.cjs, guard-sync-port.cjs)
// and slow-proxy.mjs.
//
// Measures per RTT profile:
//   1. Remote PTY 2 MB ANSI flood: wall time, pty_data event count, wire down KB,
//      and concurrent RPC latency (session.get p50/p95 while PTY floods)
//   2. Remote PTY interactive single-keystroke echo latency (p50/p95 across 12 keys)
//
// Usage (from apps/ade-cli):
//   npx tsx ../../scripts/perf/net/tools-streaming-rtt.bench.mts --dir <scratch-dir> \
//     [--profiles local0,lan40,relay120,cloud220] [--runs 1]
//
// Safe on macOS, Windows, and Linux: never touches ~/.ade, port 8787, GitHub, or agents.
import { execFileSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { createRequire } from "node:module";
import { flag, medianOrNull as median } from "../service/bench-kit.mts";
import { openSyncRuntimeTransport, buildDesktopPairedHello } from "../../../apps/desktop/src/main/services/remoteRuntime/syncRuntimeTransport";
import { RuntimeRpcClient } from "../../../apps/desktop/src/main/services/remoteRuntime/runtimeRpcClient";
import { DESKTOP_CLIENT_NAMES } from "../../../apps/desktop/src/shared/runtimeClientNames";
import type { DesktopPairedMachineCredentials } from "../../../apps/desktop/src/shared/types/pairedRuntime";
import { encodeSyncEnvelope, parseSyncEnvelopeFrame } from "../../../apps/ade-cli/src/services/sync/syncProtocol";
// @ts-expect-error plain ESM helper
import { startSlowProxy } from "./slow-proxy.mjs";
// @ts-expect-error plain CJS helper
import scratchPathGuard from "./scratch-path-guard.cjs";

const WebSocket = createRequire(path.resolve(import.meta.dirname, "../../../apps/ade-cli/package.json"))("ws") as typeof import("ws").default;

const repoRoot = path.resolve(import.meta.dirname, "../../..");

const scratchDir = path.resolve(flag("--dir") ?? path.join(os.tmpdir(), "ade-perf-tools-streaming-rtt"));
scratchPathGuard.assertScratchPath(scratchDir, {
  label: "--dir",
  extra: [[repoRoot, "the repo worktree"]],
});

const profiles = (flag("--profiles") ?? "local0,lan40,relay120,cloud220")
  .split(",")
  .map((p) => p.trim())
  .filter(Boolean);
const runs = Math.max(1, Number(flag("--runs") ?? "1"));
const cliPath = path.resolve(flag("--cli") ?? path.join(repoRoot, "apps/ade-cli/dist/cli.cjs"));
const tsxCli = path.join(repoRoot, "apps/ade-cli/node_modules/tsx/dist/cli.mjs");
const PIN = "424242";

function runNode(args: string[], options: { cwd?: string } = {}): string {
  return execFileSync(process.execPath, args, {
    cwd: options.cwd ?? repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
}

function ensureProject(projectDir: string): { laneId: string } {
  const markerPath = path.join(projectDir, ".ade", "tools-bench-meta.json");
  if (fs.existsSync(markerPath) && fs.existsSync(path.join(projectDir, ".ade", "ade.db"))) {
    return JSON.parse(fs.readFileSync(markerPath, "utf8"));
  }
  fs.mkdirSync(path.dirname(projectDir), { recursive: true });
  runNode(
    [tsxCli, path.join(repoRoot, "scripts/perf/net/make-synthetic-project.mts"), projectDir, "--chats", "20", "--lanes", "2", "--big-turns", "10"],
    { cwd: path.join(repoRoot, "apps/ade-cli") },
  );
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  const db = new DatabaseSync(path.join(projectDir, ".ade", "ade.db"), { readOnly: true });
  let laneId = "";
  try {
    const row = db.prepare("select id from lanes where archived_at is null order by id limit 1").get() as { id?: string } | undefined;
    laneId = String(row?.id ?? "");
  } finally {
    db.close();
  }
  if (!laneId) throw new Error("No lane found in synthetic project");
  fs.writeFileSync(markerPath, `${JSON.stringify({ laneId }, null, 2)}\n`);
  return { laneId };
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

function sendAndWait(
  ws: import("ws").default,
  envelope: Record<string, unknown>,
  matchTypes: ReadonlySet<string>,
  timeoutMs: number,
  label: string,
): Promise<ReturnType<typeof parseSyncEnvelopeFrame>> {
  return new Promise((resolve, reject) => {
    const onMessage = (data: Buffer, isBinary: boolean) => {
      const parsed = parseSyncEnvelopeFrame(isBinary ? data : data.toString("utf8"));
      if (matchTypes.has(parsed.type)) {
        clearTimeout(timer);
        ws.off("message", onMessage);
        resolve(parsed);
      }
    };
    const timer = setTimeout(() => {
      ws.off("message", onMessage);
      reject(new Error(`${label} timed out`));
    }, timeoutMs);
    ws.on("message", onMessage);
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
  let pairEnvelope: ReturnType<typeof parseSyncEnvelopeFrame>;
  try {
    pairEnvelope = await sendAndWait(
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
  } finally {
    ws.close();
  }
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
  let hello: ReturnType<typeof parseSyncEnvelopeFrame>;
  try {
    hello = await sendAndWait(
      probe,
      { type: "hello", requestId: "hello", payload: buildDesktopPairedHello(credentials) },
      new Set(["hello_ok", "hello_error"]),
      20_000,
      "hello",
    );
  } finally {
    probe.close();
  }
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

type ListedProject = { projectId?: string; id?: string };
type ActionEnvelope = { ok?: boolean; isError?: boolean; error?: unknown; message?: unknown; result?: unknown };
type RuntimeEventNotificationParams = {
  event?: {
    payload?: {
      type?: string;
      event?: { ptyId?: string; data?: unknown };
    };
  };
};

async function openClient(credentials: DesktopPairedMachineCredentials, endpoint: string) {
  const transport = await openSyncRuntimeTransport({ credentials, endpoint, appVersion: "perf" });
  const client = new RuntimeRpcClient(transport);
  await client.call("ade/initialize", { clientInfo: { name: DESKTOP_CLIENT_NAMES.remote, version: "perf" } });
  const projectsResp = await client.call<ListedProject[] | { projects?: ListedProject[] }>("projects.list", {});
  const projects = Array.isArray(projectsResp) ? projectsResp : (projectsResp?.projects ?? []);
  return { client, projects };
}

function callAction<T = unknown>(client: RuntimeRpcClient, projectId: string, domain: string, action: string, args: Record<string, unknown>): Promise<T> {
  return client.call<ActionEnvelope>("ade/actions/call", {
    projectId,
    name: "run_ade_action",
    arguments: { domain, action, args },
  }).then((raw) => {
    if (raw?.ok === false || raw?.isError === true) {
      throw new Error(`Action ${domain}.${action} failed: ${String(raw?.error ?? raw?.message ?? JSON.stringify(raw))}`);
    }
    return (raw?.result ?? raw) as T;
  });
}

function pct(values: number[], q: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * q))] ?? 0;
}

async function main(): Promise<void> {
  const projectDir = path.join(scratchDir, "project");
  const brainDir = path.join(scratchDir, "host-brain");
  const helperDir = path.join(scratchDir, "helpers");
  fs.mkdirSync(brainDir, { recursive: true });
  fs.mkdirSync(helperDir, { recursive: true });
  const FLOOD_TARGET_BYTES = 2 * 1024 * 1024;
  const floodScriptPath = path.join(helperDir, "flood.mjs");
  const echoScriptPath = path.join(helperDir, "echo.mjs");
  // Keep sentinel strings out of the shell command line (and avoid PowerShell
  // vs POSIX inline-code quoting issues) by invoking small .mjs helper scripts.
  fs.writeFileSync(
    floodScriptPath,
    [
      'const line = "\\x1b[32m[remote-build]\\x1b[0m compiling module_abcdef_0123456789.ts ok\\r\\n";',
      "const chunk = line.repeat(8);",
      `let written = 0; while (written < ${FLOOD_TARGET_BYTES}) { process.stdout.write(chunk); written += chunk.length; }`,
      'process.stdout.write("__FLOOD_" + "DONE__\\r\\n");',
      "",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    echoScriptPath,
    [
      "if (process.stdin.setRawMode) process.stdin.setRawMode(true);",
      "process.stdin.resume();",
      'process.stdout.write("__ECHO_" + "READY__");',
      'process.stdin.on("data", (d) => {',
      '  const s = d.toString("utf8");',
      '  if (s.includes("Q")) process.exit(0);',
      "  process.stdout.write(s);",
      "});",
      "",
    ].join("\n"),
    "utf8",
  );
  const buildShellNodeCommand = (scriptPath: string): string => {
    if (process.platform === "win32") {
      // PowerShell-compatible invocation using single-quoted paths (`''` escapes `'`).
      const psQuote = (value: string) => `'${value.replace(/'/g, "''")}'`;
      return `& ${psQuote(process.execPath)} ${psQuote(scriptPath)}\r`;
    }
    return `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)}\r`;
  };
  const { laneId } = ensureProject(projectDir);
  const measureBrainScript = path.join(repoRoot, "scripts/perf/net/measure-brain.mjs");

  try { runNode([measureBrainScript, "stop", "--dir", brainDir, "--n", "host"]); } catch { /* not running */ }

  let started = false;
  try {
    runNode([measureBrainScript, "start", "--dir", brainDir, "--n", "host", "--cli", cliPath]);
    started = true;
    runNode([measureBrainScript, "cli", "--dir", brainDir, "--n", "host", "--cli", cliPath, "--cwd", projectDir, "--", "projects", "add", projectDir]);
    runNode([measureBrainScript, "stop", "--dir", brainDir, "--n", "host"]);
    const restartOut = runNode([measureBrainScript, "start", "--dir", brainDir, "--n", "host", "--cli", cliPath]);
    const restartedInfo = JSON.parse(restartOut.trim().split("\n").pop()!);
    const syncPort = Number(restartedInfo.syncPort);
    if (!syncPort || syncPort === 8787) throw new Error(`Unsafe syncPort=${syncPort}`);

    const secretsDir = path.join(brainDir, "home", ".ade", "secrets");
    fs.mkdirSync(secretsDir, { recursive: true });
    fs.writeFileSync(path.join(secretsDir, "sync-pin.json"), JSON.stringify({ pin: PIN, updatedAt: new Date().toISOString() }));

    const desktopCreds = await pairDesktop(syncPort, "tools-desktop");
    let probe: Awaited<ReturnType<typeof openClient>> | null = null;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        probe = await openClient(desktopCreds, `ws://127.0.0.1:${syncPort}`);
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    if (!probe) throw new Error("Failed to bootstrap paired runtime client");
    let projectId = "";
    try {
      projectId = String(probe.projects[0]?.projectId ?? probe.projects[0]?.id ?? "");
      if (!projectId) throw new Error("Project not found");
      await callAction(probe.client, projectId, "lane", "list", { includeArchived: false, includeStatus: false });
    } finally {
      probe.client.close();
    }

    const rows: Array<Record<string, unknown>> = [];

    for (const profile of profiles) {
      for (let run = 1; run <= runs; run += 1) {
        const proxy = await startSlowProxy({ targetHost: "127.0.0.1", targetPort: syncPort, profile });
        const endpoint = `ws://127.0.0.1:${proxy.port}`;
        let client: RuntimeRpcClient | null = null;
        try {
          const opened = await openClient(desktopCreds, endpoint);
          client = opened.client;

          let ptyEvents = 0;
          let ptyChars = 0;
          let floodTail = "";
          let activePtyId = "";
          let floodDoneResolve: (() => void) | null = null;
          let echoResolve: ((data: string) => void) | null = null;

          client.onNotification("runtime/event", (rawParams: unknown) => {
            const params = rawParams as RuntimeEventNotificationParams | undefined;
            const ev = params?.event;
            const payload = ev?.payload;
            if (!payload || typeof payload !== "object") return;
            const inner = payload.event;
            if (payload.type === "pty_data" && inner?.ptyId === activePtyId) {
              const d = String(inner.data ?? "");
              ptyEvents += 1;
              ptyChars += d.length;
              floodTail = (floodTail + d).slice(-64);
              if (ptyChars >= FLOOD_TARGET_BYTES && floodTail.includes("__FLOOD_DONE__")) floodDoneResolve?.();
              echoResolve?.(d);
            } else if (payload.type === "pty_exit" && inner?.ptyId === activePtyId) {
              floodDoneResolve?.();
            }
          });

          // 1. Remote 2 MB PTY flood + concurrent session.get RPC latency
          const created = await callAction<{ ptyId: string; sessionId: string }>(client, projectId, "pty", "create", {
            laneId,
            cols: 120,
            rows: 36,
            title: `remote-flood-${profile}`,
            tracked: true,
            toolType: "shell",
          });
          activePtyId = created.ptyId;
          const subRes = await client.call<{ subscriptionId?: string }>("runtimeEvents.subscribe", {
            projectId,
            cursor: 0,
            limit: 100,
            replay: false,
            ptyDataIds: [activePtyId],
          });
          const subscriptionId = subRes?.subscriptionId;
          await new Promise((r) => setTimeout(r, 350));

          proxy.resetStats();
          ptyEvents = 0;
          ptyChars = 0;
          floodTail = "";
          const rpcRtts: number[] = [];
          let flooding = true;
          const floodPromise = new Promise<void>((resolve, reject) => {
            const timer = setTimeout(
              () => reject(new Error(`flood timeout on ${profile} (events=${ptyEvents}, chars=${ptyChars})`)),
              60_000,
            );
            timer.unref();
            floodDoneResolve = () => {
              clearTimeout(timer);
              resolve();
            };
          });
          const floodT0 = performance.now();
          await callAction(client, projectId, "pty", "write", {
            ptyId: activePtyId,
            data: buildShellNodeCommand(floodScriptPath),
          });

          const probeLoop = (async () => {
            while (flooding) {
              const t = performance.now();
              await callAction(client!, projectId, "session", "get", { sessionId: created.sessionId });
              rpcRtts.push(performance.now() - t);
              if (flooding) await new Promise((r) => setTimeout(r, 80));
            }
          })();

          try {
            await floodPromise;
          } finally {
            flooding = false;
            await probeLoop.catch(() => {});
          }
          const floodWallMs = Math.round(performance.now() - floodT0);
          const floodStats = proxy.stats();
          await callAction(client, projectId, "pty", "dispose", { ptyId: activePtyId, sessionId: created.sessionId });

          // 2. Remote interactive keystroke echo latency (12 single-char pings)
          const echoCreated = await callAction<{ ptyId: string; sessionId: string }>(client, projectId, "pty", "create", {
            laneId,
            cols: 80,
            rows: 24,
            title: `remote-echo-${profile}`,
            tracked: true,
            toolType: "shell",
          });
          activePtyId = echoCreated.ptyId;
          await client.call("runtimeEvents.setPtyDataFilter", {
            projectId,
            ...(subscriptionId ? { subscriptionId } : {}),
            ptyDataIds: [activePtyId],
          });
          await new Promise((r) => setTimeout(r, 350));
          await new Promise<void>((resolve, reject) => {
            let acc = "";
            const timer = setTimeout(() => {
              echoResolve = null;
              reject(new Error(`echo ready timeout on ${profile}`));
            }, 20_000);
            timer.unref();
            echoResolve = (d) => {
              acc += d;
              if (acc.includes("__ECHO_READY__")) {
                clearTimeout(timer);
                echoResolve = null;
                resolve();
              }
            };
            void callAction(client!, projectId, "pty", "write", {
              ptyId: activePtyId,
              data: buildShellNodeCommand(echoScriptPath),
            });
          });

          const echoMs: number[] = [];
          for (let k = 0; k < 12; k += 1) {
            const ch = String.fromCharCode(97 + (k % 20));
            const t0 = performance.now();
            await new Promise<void>((resolve, reject) => {
              const timer = setTimeout(() => reject(new Error(`echo key timeout ${profile}`)), 10_000);
              echoResolve = (d) => {
                if (d.includes(ch)) {
                  clearTimeout(timer);
                  echoResolve = null;
                  resolve();
                }
              };
              void callAction(client!, projectId, "pty", "write", { ptyId: activePtyId, data: ch });
            });
            echoMs.push(performance.now() - t0);
            await new Promise((r) => setTimeout(r, 30));
          }
          await callAction(client, projectId, "pty", "write", { ptyId: activePtyId, data: "Q" }).catch(() => {});
          await callAction(client, projectId, "pty", "dispose", { ptyId: activePtyId, sessionId: echoCreated.sessionId }).catch(() => {});

          const row = {
            profile,
            run,
            floodWallMs,
            floodPtyEvents: ptyEvents,
            floodChars: ptyChars,
            floodDownKB: +(floodStats.downBytes / 1024).toFixed(1),
            floodRpcP50Ms: +pct(rpcRtts, 0.5).toFixed(1),
            floodRpcP95Ms: +pct(rpcRtts, 0.95).toFixed(1),
            echoP50Ms: +pct(echoMs, 0.5).toFixed(1),
            echoP95Ms: +pct(echoMs, 0.95).toFixed(1),
          };
          rows.push(row);
          console.log(JSON.stringify(row));
        } finally {
          client?.close();
          await proxy.close();
        }
      }
    }

    const summary = profiles.map((profile) => {
      const sub = rows.filter((r) => r.profile === profile);
      return {
        profile,
        floodWallMs: median(sub.map((r) => Number(r.floodWallMs))),
        floodPtyEvents: median(sub.map((r) => Number(r.floodPtyEvents))),
        floodDownKB: median(sub.map((r) => Number(r.floodDownKB))),
        floodRpcP50Ms: median(sub.map((r) => Number(r.floodRpcP50Ms))),
        floodRpcP95Ms: median(sub.map((r) => Number(r.floodRpcP95Ms))),
        echoP50Ms: median(sub.map((r) => Number(r.echoP50Ms))),
        echoP95Ms: median(sub.map((r) => Number(r.echoP95Ms))),
      };
    });
    console.log(JSON.stringify({ summary, platform: process.platform, node: process.version }));
  } finally {
    if (started) {
      try { runNode([measureBrainScript, "stop", "--dir", brainDir, "--n", "host"]); } catch { /* best effort */ }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
