// Deterministic local PTY streaming & per-chunk signal pipeline benchmark.
// Measures:
//   1. derivePreviewFromChunk throughput on 4 MB of ANSI build/seq logs (1 KB chunks)
//   2. Per-chunk signal pipeline (runtimeStateFromOsc133Chunk + detectDevServersInChunk) across 4,000 chunks
//   3. 8 concurrent @xterm/headless terminals receiving 2 MB total + snapshot extraction
//   4. Real SupervisedPtyHost / ptyHostWorker throughput (4 MB flood) & interactive echo latency
//
// Usage (from apps/ade-cli):
//   npx tsx ../../scripts/perf/service/pty-streaming.bench.mts [--runs 3]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { createRequire } from "node:module";
import { flag, median } from "./bench-kit.mts";
import { derivePreviewFromChunk, type PreviewCursorState } from "../../../apps/desktop/src/main/utils/terminalPreview";
import { runtimeStateFromOsc133Chunk } from "../../../apps/desktop/src/main/utils/terminalSessionSignals";
import { detectDevServersInChunk } from "../../../apps/desktop/src/main/services/devServers/devServerRegistry";
import { createSupervisedPtyLoader } from "../../../apps/desktop/src/main/services/pty/supervisedPtyHost";

const desktopRequire = createRequire(path.resolve(import.meta.dirname, "../../../apps/desktop/package.json"));
const xtermHeadless = desktopRequire("@xterm/headless") as typeof import("@xterm/headless");
const xtermSerialize = desktopRequire("@xterm/addon-serialize") as typeof import("@xterm/addon-serialize");

const runs = Math.max(1, Number(flag("--runs") ?? "3"));

// Build deterministic 4 MB ANSI-colored build log split into ~1 KB chunks.
const CHUNKS: string[] = [];
{
  const lineTemplate = (i: number) =>
    `\x1b[32m[${String(i).padStart(6, "0")}]\x1b[0m \x1b[1mcompiling\x1b[0m src/module_${i % 64}/component_${i % 32}.tsx — 42ms (ok)\r\n`;
  let buf = "";
  let lineNo = 0;
  let totalBytes = 0;
  while (totalBytes < 4 * 1024 * 1024) {
    buf += lineTemplate(lineNo++);
    if (buf.length >= 1024) {
      CHUNKS.push(buf);
      totalBytes += buf.length;
      buf = "";
    }
  }
  if (buf) CHUNKS.push(buf);
}

function benchPreviewFlood(): { ms: number; chunks: number; bytes: number; finalPreview: string | null } {
  let line = "";
  let preview: string | null = null;
  let cursor: PreviewCursorState | null = null;
  let bytes = 0;
  const t0 = performance.now();
  for (const chunk of CHUNKS) {
    bytes += chunk.length;
    const res = derivePreviewFromChunk({
      previousLine: line,
      previousPreview: preview,
      chunk,
      previousCursor: cursor,
    });
    line = res.nextLine;
    preview = res.preview;
    cursor = res.nextCursor;
  }
  return { ms: performance.now() - t0, chunks: CHUNKS.length, bytes, finalPreview: preview };
}

function benchChunkSignals(): { ms: number; osc133Ms: number; devServerMs: number; detections: number } {
  let state: "idle" | "running" | "waiting_for_input" = "idle";
  const t0 = performance.now();
  for (const chunk of CHUNKS) {
    state = runtimeStateFromOsc133Chunk(chunk, state);
  }
  const t1 = performance.now();
  let carry = "";
  let detections = 0;
  for (let i = 0; i < CHUNKS.length; i += 1) {
    const chunk = i === Math.floor(CHUNKS.length / 2)
      ? `${CHUNKS[i]}  \x1b[32m➜\x1b[39m  \x1b[1mLocal\x1b[22m:   \x1b[36mhttp://localhost:5173/\x1b[39m\n`
      : CHUNKS[i]!;
    const out = detectDevServersInChunk(chunk, carry);
    carry = out.carry;
    detections += out.detections.length;
  }
  const t2 = performance.now();
  return { ms: t2 - t0, osc133Ms: t1 - t0, devServerMs: t2 - t1, detections };
}

async function benchXtermHeadlessPool(): Promise<{
  writeMs: number;
  serializeMs: number;
  heapDeltaMb: number;
}> {
  const count = 8;
  const subChunks = CHUNKS.slice(0, 256); // ~256 KB per terminal = 2 MB total
  const heapBefore = process.memoryUsage().heapUsed;
  const pool = Array.from({ length: count }, () => {
    const term = new xtermHeadless.Terminal({ cols: 120, rows: 36, scrollback: 2000, allowProposedApi: true });
    const serialize = new xtermSerialize.SerializeAddon();
    term.loadAddon(serialize);
    return { term, serialize };
  });

  const t0 = performance.now();
  await Promise.all(
    pool.map(({ term }) => new Promise<void>((resolve) => {
      for (let i = 0; i < subChunks.length; i += 1) {
        if (i === subChunks.length - 1) term.write(subChunks[i]!, resolve);
        else term.write(subChunks[i]!);
      }
    })),
  );
  const t1 = performance.now();

  for (const { term, serialize } of pool) {
    serialize.serialize({ scrollback: 2000 });
    serialize.serialize({ scrollback: 0 });
    const buf = term.buffer.active;
    const lines: string[] = [];
    for (let y = 0; y < term.rows; y += 1) {
      const line = buf.getLine(buf.viewportY + y);
      if (line) lines.push(line.translateToString(true));
    }
    void lines;
  }
  const t2 = performance.now();
  const heapAfter = process.memoryUsage().heapUsed;
  for (const { term } of pool) term.dispose();
  return {
    writeMs: t1 - t0,
    serializeMs: t2 - t1,
    heapDeltaMb: (heapAfter - heapBefore) / (1024 * 1024),
  };
}

async function benchSupervisedPtyHost(): Promise<{
  floodWallMs: number;
  floodIpcChunks: number;
  floodBytes: number;
  echoP50Ms: number;
  echoP95Ms: number;
}> {
  const workerPath = path.resolve(import.meta.dirname, "../../../apps/ade-cli/dist/ptyHostWorker.cjs");
  if (!fs.existsSync(workerPath)) {
    throw new Error(`Missing built worker at ${workerPath}. Run: npm --prefix apps/ade-cli run build`);
  }
  process.env.ADE_PTY_HOST_WORKER_PATH = workerPath;
  const noop = () => {};
  const logger = {
    info: noop,
    warn: (msg: unknown, extra?: unknown) => console.error("[ptyHost warn]", msg, extra ?? ""),
    error: (msg: unknown, extra?: unknown) => console.error("[ptyHost error]", msg, extra ?? ""),
    debug: noop,
  } as unknown as Parameters<typeof createSupervisedPtyLoader>[0]["logger"];
  const loader = createSupervisedPtyLoader({ logger });
  const host = loader();

  const cleanEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === "string" && k !== "NODE_OPTIONS" && !k.startsWith("TSX_")) cleanEnv[k] = v;
  }

  try {
    // 1. Flood test: 4 MB of ANSI lines printed in small writes
    const floodScript = [
      'const line = "\\x1b[32m[build]\\x1b[0m compiling src/index.ts ok 0123456789abcdef\\r\\n";',
      'const chunk = line.repeat(8);',
      'let sent = 0;',
      'while (sent < 4 * 1024 * 1024) { process.stdout.write(chunk); sent += chunk.length; }',
    ].join(" ");
    let floodIpcChunks = 0;
    let floodBytes = 0;
    const floodT0 = performance.now();
    await new Promise<void>((resolve, reject) => {
      const pty = host.spawn(process.execPath, ["-e", floodScript], {
        name: "xterm-256color",
        cols: 120,
        rows: 36,
        cwd: os.tmpdir(),
        env: cleanEnv,
      });
      const timeout = setTimeout(() => reject(new Error("flood pty timeout")), 30_000);
      timeout.unref();
      pty.onData((data) => {
        floodIpcChunks += 1;
        floodBytes += data.length;
      });
      pty.onExit((ev) => {
        clearTimeout(timeout);
        if (floodIpcChunks === 0) console.error("[flood exit]", ev);
        resolve();
      });
    });
    const floodWallMs = performance.now() - floodT0;

    // 2. Interactive echo latency test (25 single-keystroke pings spaced 30ms apart)
    const echoScript = [
      'process.stdin.setRawMode && process.stdin.setRawMode(true);',
      'process.stdin.resume();',
      'process.stdout.write("READY\\n");',
      'process.stdin.on("data", (d) => {',
      '  const s = d.toString("utf8");',
      '  if (s.includes("Q")) process.exit(0);',
      '  process.stdout.write(s);',
      '});',
    ].join(" ");
    const echoLatencies: number[] = [];
    await new Promise<void>((resolve, reject) => {
      const pty = host.spawn(process.execPath, ["-e", echoScript], {
        name: "xterm-256color",
        cols: 80,
        rows: 24,
        cwd: os.tmpdir(),
        env: cleanEnv,
      });
      let ready = false;
      let expectedChar = "";
      let sentAt = 0;
      let sampleIdx = 0;
      let nextTimer: ReturnType<typeof setTimeout> | null = null;
      const totalSamples = 25;
      const clearTimers = () => {
        clearTimeout(timeout);
        if (nextTimer) {
          clearTimeout(nextTimer);
          nextTimer = null;
        }
      };
      const timeout = setTimeout(() => {
        clearTimers();
        reject(new Error("echo pty timeout"));
      }, 20_000);
      timeout.unref();
      const sendNext = () => {
        nextTimer = null;
        if (sampleIdx >= totalSamples) {
          pty.write("Q");
          return;
        }
        expectedChar = String.fromCharCode(97 + (sampleIdx % 20)); // a-t
        sampleIdx += 1;
        sentAt = performance.now();
        pty.write(expectedChar);
      };
      pty.onData((data) => {
        if (!ready) {
          if (data.includes("READY")) {
            ready = true;
            nextTimer = setTimeout(sendNext, 25);
          }
          return;
        }
        if (expectedChar && data.includes(expectedChar)) {
          echoLatencies.push(performance.now() - sentAt);
          expectedChar = "";
          nextTimer = setTimeout(sendNext, 30);
        }
      });
      pty.onExit((ev) => {
        clearTimers();
        if (echoLatencies.length === 0) console.error("[echo exit]", ev);
        resolve();
      });
    });
    const sorted = [...echoLatencies].sort((a, b) => a - b);
    const p50 = sorted[Math.floor(sorted.length * 0.5)] ?? 0;
    const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;

    return {
      floodWallMs,
      floodIpcChunks,
      floodBytes,
      echoP50Ms: p50,
      echoP95Ms: p95,
    };
  } finally {
    loader.dispose();
  }
}

const previewRuns: number[] = [];
const osc133Runs: number[] = [];
const devServerRuns: number[] = [];
const xtermWriteRuns: number[] = [];
const xtermSerializeRuns: number[] = [];
const xtermHeapRuns: number[] = [];
const hostFloodMsRuns: number[] = [];
const hostIpcChunksRuns: number[] = [];
const hostEchoP50Runs: number[] = [];
const hostEchoP95Runs: number[] = [];

// Warm up V8
benchPreviewFlood();
benchChunkSignals();

for (let r = 0; r < runs; r += 1) {
  const prev = benchPreviewFlood();
  previewRuns.push(prev.ms);

  const sig = benchChunkSignals();
  osc133Runs.push(sig.osc133Ms);
  devServerRuns.push(sig.devServerMs);

  const xterm = await benchXtermHeadlessPool();
  xtermWriteRuns.push(xterm.writeMs);
  xtermSerializeRuns.push(xterm.serializeMs);
  xtermHeapRuns.push(xterm.heapDeltaMb);

  const hostRes = await benchSupervisedPtyHost();
  hostFloodMsRuns.push(hostRes.floodWallMs);
  hostIpcChunksRuns.push(hostRes.floodIpcChunks);
  hostEchoP50Runs.push(hostRes.echoP50Ms);
  hostEchoP95Runs.push(hostRes.echoP95Ms);
}

console.log(JSON.stringify({
  platform: process.platform,
  node: process.version,
  runs,
  previewFlood4MbMs: +median(previewRuns).toFixed(2),
  osc133Scan4MbMs: +median(osc133Runs).toFixed(2),
  devServerScan4MbMs: +median(devServerRuns).toFixed(2),
  xterm8SessionsWrite2MbMs: +median(xtermWriteRuns).toFixed(2),
  xterm8SessionsSerializeMs: +median(xtermSerializeRuns).toFixed(2),
  xterm8SessionsHeapDeltaMb: +median(xtermHeapRuns).toFixed(2),
  ptyHostFlood4MbWallMs: +median(hostFloodMsRuns).toFixed(2),
  ptyHostFlood4MbIpcChunks: Math.round(median(hostIpcChunksRuns)),
  ptyHostEchoP50Ms: +median(hostEchoP50Runs).toFixed(2),
  ptyHostEchoP95Ms: +median(hostEchoP95Runs).toFixed(2),
}, null, 2));
process.exit(0);
