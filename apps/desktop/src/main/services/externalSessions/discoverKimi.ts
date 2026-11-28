import path from "node:path";
import { kimiCodeConfigHome } from "../shared/providerConfigHomes";
import {
  asEpochMs,
  asRecord,
  asString,
  cleanSessionTitle,
  cwdIsInScope,
  extractText,
  normalizeExternalSessionLimit,
  normalizeProviderCwd,
  readJsonlRecordsFromSuffix,
  resolveHomeDir,
  safeReadDir,
  safeStat,
  type ExternalSessionConfigHome,
  type ExternalSessionDiscoveryArgs,
  type ExternalSessionDiscoveryRecord,
} from "./discoveryUtils";
import { adeHarnessConfigHomes, uniqueByPath } from "./adeConfigHomes";
import {
  acpDiscoveryRecord,
  collectNewestSessions,
  compact,
  neutralRecord,
  readJsonlWindow,
  readSmallJson,
  safeLookupId,
  startsWithAdeGuidance,
  summarizeNeutralRecords,
  type NeutralSessionRecord,
} from "./discoverAcpShared";

/**
 * Kimi Code (written against 0.39.1; layout re-checked on 2.3.1 and 2.8.1).
 *
 * The layout below was read from the shipped `kimi` bundle and, on 2.3.1 and
 * 2.8.1, from no-prompt sessions in a scratch home; no real prompted session
 * was available. Every read is defensive — any missing or unexpected piece
 * yields a thinner row or no row, never a throw.
 *
 * Layout (`KIMI_CODE_HOME`, default `~/.kimi-code`):
 *
 * - `projects.json` (2.8+) — `{ schema_version: 2, projects: {
 *   "wd_<slug>_<sha256(root)[:12]>": { root, name, kind, … } } }`, migrated
 *   once from `workspaces.json` — `{ workspaces: { "wd_…":
 *   { root, name, created_at, last_opened_at } } }`, which older builds write.
 *   See {@link readKimiWorkspaceRoots}.
 * - `session_index.jsonl` — `{ sessionId, sessionDir, workDir }` rows, and
 *   `{ sessionId, deleted: true }` tombstones.
 * - `sessions/<workspaceId>/<sessionId>/state.json` — `{ title, customTitle,
 *   isCustomTitle, lastPrompt, workDir, archived, custom }`.
 * - `sessions/<workspaceId>/<sessionId>/agents/main/wire.jsonl` — agent
 *   records: `context.append_message` (`message: { role, content, origin }`),
 *   `turn_begin` (`userInput`, `time`), `turn.prompt`, loop events. Sessions
 *   migrated from the legacy CLI keep `context.jsonl` (`{ role, content }`) at
 *   the session root instead.
 */
function kimiHome(args: ExternalSessionDiscoveryArgs): string {
  return kimiCodeConfigHome({ env: args.env ?? process.env, homeDir: resolveHomeDir(args) });
}

/** The default home, then each preset and route home ADE runs Kimi on (`KIMI_CODE_HOME`). */
function kimiHomes(args: ExternalSessionDiscoveryArgs): Array<{ home: string; configHome: ExternalSessionConfigHome | null }> {
  return uniqueByPath([
    { home: kimiHome(args), configHome: null },
    ...adeHarnessConfigHomes("kimi", args).map((configHome) => ({ home: configHome.dir, configHome })),
  ], (entry) => entry.home);
}

/**
 * Kimi's workspace registry, `bucket id -> root`. Kimi 2.8 moved it from
 * `workspaces.json` (`{ workspaces: { … } }`) to `projects.json`
 * (`{ schema_version: 2, projects: { … } }`): it migrates once and leaves the
 * old file behind, and an older Kimi on the same home keeps writing the old
 * one. Both are read; `projects.json` wins for an id in both.
 */
export function readKimiWorkspaceRoots(home: string): Map<string, string> {
  const roots = new Map<string, string>();
  for (const [file, key] of [["projects.json", "projects"], ["workspaces.json", "workspaces"]] as const) {
    const entries = asRecord(readSmallJson(path.join(home, file), 4 * 1024 * 1024)?.[key]);
    for (const [id, value] of Object.entries(entries ?? {})) {
      const root = asString(asRecord(value)?.root);
      if (root && !roots.has(id)) roots.set(id, root);
    }
  }
  return roots;
}

/** `sessionId -> workDir` from the global index, minus deleted sessions. */
function readSessionIndex(home: string): { workDirs: Map<string, string>; deleted: Set<string> } {
  const workDirs = new Map<string, string>();
  const deleted = new Set<string>();
  for (const row of readJsonlRecordsFromSuffix(path.join(home, "session_index.jsonl"))) {
    const record = asRecord(row);
    const sessionId = asString(record?.sessionId);
    if (!record || !sessionId) continue;
    if (record.deleted === true) {
      deleted.add(sessionId);
      workDirs.delete(sessionId);
      continue;
    }
    deleted.delete(sessionId);
    const workDir = asString(record.workDir);
    if (workDir) workDirs.set(sessionId, workDir);
  }
  return { workDirs, deleted };
}

/** Kimi's own `titleFromState`. */
function kimiTitle(state: Record<string, unknown> | null): string | null {
  if (!state) return null;
  if (typeof state.isCustomTitle === "boolean" && typeof state.title === "string") return state.title;
  return asString(state.customTitle) ?? asString(state.title);
}

function recordTime(record: Record<string, unknown>): number | string | null {
  const time = record.time ?? record.created_at ?? record.timestamp;
  return typeof time === "number" || typeof time === "string" ? time : null;
}

/** User turns Kimi counts as typed by the person (mirrors `isUserVisibleTurnRecord`). */
export function isKimiUserOrigin(message: Record<string, unknown>): boolean {
  const origin = asRecord(message.origin);
  const kind = asString(origin?.kind);
  if (kind == null || kind === "user") return true;
  if (kind === "skill_activation" || kind === "plugin_command") return origin?.trigger === "user-slash";
  if (kind === "shell_command") return origin?.phase === "input";
  return false;
}

function neutralKimiRecord(record: Record<string, unknown>): NeutralSessionRecord | null {
  if (record.type === "context.append_message") {
    const message = asRecord(record.message);
    const role = asString(message?.role);
    if (!message || (role !== "user" && role !== "assistant")) return null;
    if (role === "user" && !isKimiUserOrigin(message)) return null;
    return neutralRecord(role, extractText(message.content), recordTime(record));
  }
  if (record.type === "turn_begin") return neutralRecord("user", asString(record.userInput), recordTime(record));
  // Legacy `context.jsonl` rows are bare `{ role, content }` messages; the
  // `_system_prompt` / `_checkpoint` / `_usage` roles are bookkeeping.
  const role = asString(record.role);
  if (record.type == null && (role === "user" || role === "assistant")) {
    return neutralRecord(role, extractText(record.content), recordTime(record));
  }
  return null;
}

/**
 * A wire log can carry both `turn_begin` and `context.append_message` for the
 * same prompt. Keep `turn_begin` only when the log has no user messages of the
 * newer form, so one prompt is never counted twice.
 */
function neutralKimiRecords(records: Record<string, unknown>[]): NeutralSessionRecord[] {
  const hasAppendUser = records.some((record) => (
    record.type === "context.append_message" && asString(asRecord(record.message)?.role) === "user"
  ));
  return compact(records
    .filter((record) => !(hasAppendUser && record.type === "turn_begin"))
    .map(neutralKimiRecord));
}

type KimiCandidate = {
  id: string;
  sessionDir: string;
  workspaceRoot: string | null;
  historyPath: string;
  mtimeMs: number;
  size: number;
};

type KimiHomeCandidate = KimiCandidate & {
  indexWorkDirs: Map<string, string>;
  configHome: ExternalSessionConfigHome | null;
};

function kimiHistoryFile(sessionDir: string): { filePath: string; stat: NonNullable<ReturnType<typeof safeStat>> } | null {
  for (const filePath of [
    path.join(sessionDir, "agents", "main", "wire.jsonl"),
    path.join(sessionDir, "context.jsonl"),
  ]) {
    const stat = safeStat(filePath);
    if (stat?.isFile()) return { filePath, stat };
  }
  return null;
}

function listKimiCandidates(
  args: ExternalSessionDiscoveryArgs,
  home: string,
  lookupId: string | null,
): KimiCandidate[] {
  const sessionsDir = path.join(home, "sessions");
  const workspaceRoots = readKimiWorkspaceRoots(home);
  const candidates: KimiCandidate[] = [];
  for (const workspaceEntry of safeReadDir(sessionsDir)) {
    if (!workspaceEntry.isDirectory()) continue;
    const workspaceRoot = workspaceRoots.get(workspaceEntry.name) ?? null;
    // A bucket is one workspace root; its sessions run there or below it.
    if (workspaceRoot && !cwdIsInScope(workspaceRoot, args.scopeRoots)) continue;
    const workspaceDir = path.join(sessionsDir, workspaceEntry.name);
    const ids = lookupId
      ? [lookupId]
      : safeReadDir(workspaceDir).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    for (const id of ids) {
      const sessionDir = path.join(workspaceDir, id);
      const history = kimiHistoryFile(sessionDir);
      if (!history) continue;
      candidates.push({
        id,
        sessionDir,
        workspaceRoot,
        historyPath: history.filePath,
        mtimeMs: Math.floor(history.stat.mtimeMs),
        size: history.stat.size,
      });
    }
  }
  return candidates;
}

function kimiRecordFromCandidate(
  candidate: KimiCandidate,
  indexWorkDirs: Map<string, string>,
  scopeRoots: readonly string[] | null | undefined,
  includeAdeOwned = false,
): ExternalSessionDiscoveryRecord | null {
  const state = readSmallJson(path.join(candidate.sessionDir, "state.json"));
  if (state?.archived === true) return null;
  const custom = asRecord(state?.custom);
  // Child sessions are subagent runs, not something the user resumes.
  if (asString(custom?.child_session_kind) === "child" || asString(custom?.parent_session_id)) return null;
  const cwd = normalizeProviderCwd(
    asString(state?.workDir)
      ?? asString(state?.cwd)
      ?? asString(custom?.cwd)
      ?? indexWorkDirs.get(candidate.id)
      ?? candidate.workspaceRoot,
  );
  if (!cwdIsInScope(cwd, scopeRoots)) return null;

  const window = readJsonlWindow(candidate.historyPath, candidate.size);
  const head = neutralKimiRecords(window.head);
  // Kimi's ACP server cannot be told apart by any file marker, so ADE's own
  // chats are recognised the same way as Qwen's: by the ADE guidance block
  // that opens their first prompt.
  const firstUser = head.find((record) => record.type === "user");
  if (!includeAdeOwned && startsWithAdeGuidance(firstUser?.message.content)) return null;

  const summary = summarizeNeutralRecords("kimi", {
    head,
    tail: neutralKimiRecords(window.tail),
    all: window.all ? neutralKimiRecords(window.all) : null,
  });
  if (!summary.hasPrompt) return null;

  const times = [...window.head, ...window.tail]
    .map((record) => asEpochMs(recordTime(record)))
    .filter((value): value is number => value != null);
  const model = asString(state?.model) ?? asString(custom?.model);

  return acpDiscoveryRecord({
    provider: "kimi",
    id: candidate.id,
    cwd,
    title: cleanSessionTitle(kimiTitle(state)),
    preview: summary.preview,
    messages: summary.messages,
    createdAt: asEpochMs(state?.createdAt) ?? (times.length ? Math.min(...times) : null),
    updatedAt: Math.max(asEpochMs(state?.updatedAt) ?? 0, times.length ? Math.max(...times) : 0, candidate.mtimeMs) || null,
    messageCount: summary.messageCount,
    launch: model ? { model } : null,
    filePath: candidate.historyPath,
    sourceMtimeMs: candidate.mtimeMs,
    sizeBytes: candidate.size,
  });
}

/** Lists Kimi sessions from the provider's own on-disk store. */
export async function discoverKimiSessions(
  args: ExternalSessionDiscoveryArgs = {},
): Promise<ExternalSessionDiscoveryRecord[]> {
  const lookupId = safeLookupId(args.sessionId);
  if (lookupId === false) return [];
  const candidates: KimiHomeCandidate[] = [];
  for (const { home, configHome } of kimiHomes(args)) {
    if (!safeStat(path.join(home, "sessions"))?.isDirectory()) continue;
    // Listed first, so a home with no Kimi session never has its index read.
    const found = listKimiCandidates(args, home, lookupId);
    if (!found.length) continue;
    const index = readSessionIndex(home);
    for (const candidate of found) {
      if (index.deleted.has(candidate.id)) continue;
      candidates.push({ ...candidate, indexWorkDirs: index.workDirs, configHome });
    }
  }
  return collectNewestSessions({
    candidates,
    limit: normalizeExternalSessionLimit(args.limit),
    lookupId,
    read: (candidate) => {
      const record = kimiRecordFromCandidate(candidate, candidate.indexWorkDirs, args.scopeRoots, args.includeAdeOwned === true);
      // The ADE home the session lives in, so an import resumes it there.
      if (record && candidate.configHome) record.configHome = candidate.configHome;
      return record;
    },
  });
}
