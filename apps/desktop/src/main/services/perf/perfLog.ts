import { appendFileSync, mkdirSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { resolveDefaultAdeHome } from "../../../shared/adeDirNames";

/**
 * The single source of truth for event kinds: the type is derived from this
 * list and `isPerfEventKind` validates against it, so a new kind cannot be
 * added to one and forgotten in the other.
 */
const PERF_EVENT_KINDS = [
  "scenarioStart",
  "scenarioEnd",
  "manualStep",
  "mark",
  "measure",
  "webVital",
  "longTask",
  "ipcInvoke",
  "processMetrics",
  "rendererMemory",
  "mainLoopDelay",
  "chatTextFlush",
  "streamSmoothness",
  "note",
] as const;

export type PerfEventKind = (typeof PERF_EVENT_KINDS)[number];

const VALID_EVENT_KINDS: ReadonlySet<string> = new Set<PerfEventKind>(PERF_EVENT_KINDS);

/** Runtime guard for kinds arriving over IPC from the renderer. */
export function isPerfEventKind(kind: string): kind is PerfEventKind {
  return VALID_EVENT_KINDS.has(kind);
}

export type PerfEvent = {
  ts: number;
  kind: PerfEventKind;
} & Record<string, unknown>;

type PerfRunConfig = {
  runId: string;
  scenario: string | null;
  initialRoute: string | null;
  allowClaude: boolean;
  modelOverride: string | null;
  startedAt: number;
  dir: string;
  eventsPath: string;
  summaryPath: string;
};

let active: PerfRunConfig | null = null;

function readEnvRunId(): string | null {
  const raw = process.env.ADE_PERF_RUN_ID;
  if (!raw || raw.length === 0) return null;
  const sanitized = raw
    .trim()
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .replace(/^\.+/, "")
    .replace(/\.\.+/g, ".")
    .slice(0, 120);
  return sanitized.length > 0 ? sanitized : null;
}

function readEnvScenario(): string | null {
  const raw = process.env.ADE_PERF_SCENARIO;
  return raw && raw.length > 0 ? raw : null;
}

function ensureDir(path: string): void {
  if (!existsSync(path)) mkdirSync(path, { recursive: true });
}

export function initPerfRunFromEnv(): PerfRunConfig | null {
  if (active) return active;
  const runId = readEnvRunId();
  if (!runId) return null;
  const dir = join(resolveDefaultAdeHome(null, homedir()), "perf-runs", runId);
  ensureDir(dir);
  active = {
    runId,
    scenario: readEnvScenario(),
    initialRoute: process.env.ADE_PERF_INITIAL_ROUTE ?? null,
    allowClaude: process.env.ADE_PERF_ALLOW_CLAUDE === "1",
    modelOverride: process.env.ADE_MODEL_OVERRIDE ?? null,
    startedAt: Date.now(),
    dir,
    eventsPath: join(dir, "events.jsonl"),
    summaryPath: join(dir, "summary.json"),
  };
  appendEvent({
    kind: "note",
    ts: active.startedAt,
    note: "perfRunStarted",
    runId: active.runId,
    scenario: active.scenario,
    initialRoute: active.initialRoute,
    allowClaude: active.allowClaude,
    modelOverride: active.modelOverride,
  });
  return active;
}

export function getActiveRun(): PerfRunConfig | null {
  return active;
}

export function isRunActive(): boolean {
  return active !== null;
}

export function finishPerfRun(runId: string): void {
  if (active?.runId === runId) {
    active = null;
  }
}

/**
 * More than one process can be writing this file at once — Electron main and
 * the `ade` runtime daemon both host chat sessions and both append here. Keep
 * this a SINGLE `appendFileSync` of one already newline-terminated string: that
 * is one O_APPEND write per event, which the kernel will not interleave with
 * another writer's line. Never split the payload and the newline into two
 * writes, and never build a line across multiple calls.
 */
export function appendEvent(event: PerfEvent): void {
  if (!active) return;
  try {
    appendFileSync(active.eventsPath, JSON.stringify(event) + "\n");
  } catch {
    // Swallow — perf logging never breaks the app.
  }
}
