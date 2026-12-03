import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildTrackedCliResumeCommand,
  buildTrackedCliResumeLaunchCommand,
  harnessPresetLaunchEnv,
  isRouteHomeId,
  trackedCliResumePresetId,
  type TrackedCliPresetLaunch,
  withCodexNoAltScreen,
  type TrackedCliUserMcp,
} from "../../../shared/cliLaunch";
import type {
  AgentChatImportExternalSessionArgs,
  AgentChatImportExternalSessionResult,
  ExternalSessionCapabilities,
  ExternalSessionDetail,
  ExternalSessionDetailArgs,
  ExternalSessionImportArgs,
  ExternalSessionImportResult,
  ExternalSessionListArgs,
  ExternalSessionProvider,
  ExternalSessionSummary,
  PtyCreateArgs,
  PtyCreateResult,
  TerminalResumeMetadata,
  TerminalSessionSummary,
  TerminalToolType,
} from "../../../shared/types";
import { execFileOffThread, offThreadSpawnEnabled } from "../shared/offThreadSpawn";
import { markFeatureFound } from "../onboarding/featureFound";
import { transplantClaudeSession } from "./claudeSessionTransplant";
import { liveClaudeSessionIds } from "./claudeLiveSessions";
import { claudeConfigDir } from "./discoverClaude";
import { codexHomeDir } from "./discoverCodex";
import { EXTERNAL_SESSION_DISCOVERERS } from "./discoverers";
import { validateExternalSessionId } from "./sessionIds";
import { loadExternalSessionDetail } from "./externalSessionDetail";
import { createSessionHomeResolver, type SessionHomeLane, type SessionHomeResolver } from "./sessionHome";
import { importRejectionReason } from "../../../shared/externalSessionPolicy";
import { PROVIDER_INSTANCE_ENV_KEY } from "../../../shared/types/providerInstances";
import {
  EXTERNAL_SESSION_PROVIDER_CAPABILITIES,
  EXTERNAL_SESSION_PROVIDERS,
  EXTERNAL_SESSION_PROVIDERS_WITH_MANAGED_STORE,
} from "../../../shared/types/externalSessions";
import { resolveCodexComputerUseMcpConfig } from "../../utils/codexComputerUse";
import { resolveTrackedCliUserMcp } from "../mcp/trackedCliUserMcp";
import { CLAUDE_SESSION_POINTER_MAX_LIMIT } from "../sessions/sessionService";
import { moveProviderThread } from "../chat/providerThreadMove";
import { resolveTrackedCliPreset, routeConfigHomeId } from "../chat/harnessPresetLaunch";
import { prepareHarnessLaunch } from "../chat/harnessLaunchPrepare";
import { listApiCredentials } from "../ai/apiKeyStore";
import { credentialStoreProviderForHarness } from "../../../shared/harnessCredentialProviders";
import { isRoutePresetId } from "../../../shared/harnessRoutes";
import { resolveProviderInstanceForLaunch } from "../../../../../ade-cli/src/services/providerInstances/providerInstanceStore";
import { createImportedSessionStore, type ImportedSessionStore } from "./importedSessionStore";
import {
  commandArrayToLine,
  cwdIsInScope,
  directShellLaunchForCommandLine,
  isAdeContinuityPrompt,
  isAdeProbeSession,
  normalizeExternalSessionLimit,
  pathContains,
  realishPath,
  sortDiscoveryRecords,
  type ExternalSessionConfigHome,
  type ExternalSessionDiscoveryArgs,
  type ExternalSessionDiscoveryRecord,
} from "./discoveryUtils";
import { ADE_HARNESS_HOME_ENV_KEY, isAdeHarnessHomeProvider, isAdeLaunchConfigHome } from "./adeConfigHomes";
import { pathsEqual } from "../shared/pathCompare";
import { resolveCliSpawnInvocation } from "../shared/processExecution";
import { resolveDroidExecutable } from "../ai/droidExecutable";
import { providerSelfUpdateEnv } from "../../../shared/pinnedToolSpawnEnv";
import { resolveAdeLayout } from "../../../shared/adeLayout";
import {
  liveChatProviderRefsFromPersistedState,
  type ImportedChatSessionRef,
} from "./liveChatProviderRefs";
import {
  handleInspectionUnavailableMessage,
  handleIsOwnedByTrackedPty,
  handlesForSession,
  inspectLiveProviderSessions,
  type LiveProviderSessionIndex,
  type RunCommand,
} from "./providerSessionHandles";

export interface ExternalChatImporter {
  /**
   * Any importer provider. A continue keeps the provider session; a fork is
   * a native fork (same family) or a full-transcript replay into `model`.
   * `instanceId`/`configHome` name the account the source transcript lives on
   * and the account the new chat should run on.
   */
  importExternalChatSession(
    args: AgentChatImportExternalSessionArgs,
  ): Promise<AgentChatImportExternalSessionResult>;
}

export type { ImportedChatSessionRef } from "./liveChatProviderRefs";

type ChatImportedRefsProvider = () =>
  | ImportedChatSessionRef[]
  | Promise<ImportedChatSessionRef[]>;

type LoggerLike = {
  warn: (message: string, fields?: Record<string, unknown>) => void;
  info?: (message: string, fields?: Record<string, unknown>) => void;
};

type LaneServiceLike = {
  /** Live lanes, for naming each session's home lane. */
  list?: (args?: { includeArchived?: boolean; includeStatus?: boolean }) => Promise<SessionHomeLane[]> | SessionHomeLane[];
  getLaneWorktreePath?: (laneId: string) => string;
  getLaneBaseAndBranch?: (laneId: string) => { worktreePath?: string | null };
};

type SessionServiceLike = {
  list: (args: { limit: number | null }) => TerminalSessionSummary[];
  get?: (sessionId: string) => TerminalSessionSummary | null;
  listClaudeSessionPointers?: (args?: { laneId?: string; limit?: number }) => Array<{
    sessionId: string;
    chatSessionId?: string | null;
  }>;
};

type PtyServiceLike = {
  create: (args: PtyCreateArgs) => Promise<PtyCreateResult>;
  listLiveTrackedCliPids?: () => number[];
};

type ExternalSessionsServiceArgs = {
  projectRoot: string;
  laneService: LaneServiceLike;
  sessionService: SessionServiceLike;
  ptyService: PtyServiceLike;
  logger: LoggerLike;
  chatImporter?: ExternalChatImporter | null;
  chatImportedRefsProvider?: ChatImportedRefsProvider | null;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  /** Overrides the installed-droid `--fork` probe (tests / callers that already know). */
  droidForkSupported?: boolean;
  /** Overrides the machine-local durable import log (tests). */
  importedSessionStore?: ImportedSessionStore;
  /** Directory of persisted ADE chat JSON (`*.json`). Live chats only. */
  chatSessionsDir?: string;
  /** Test seam for process/handle inspection. */
  inspectLiveSessions?: (args: {
    extraPids?: readonly number[];
  }) => LiveProviderSessionIndex | Promise<LiveProviderSessionIndex>;
  runHandleCommand?: RunCommand;
  /**
   * One call per import attempt that passed argument checks, after it ran or
   * failed. The host turns it into a content-free analytics event; nothing
   * here may carry an id, path, or title.
   */
  onImportOutcome?: (outcome: ExternalSessionImportOutcome) => void;
};

export type ExternalSessionImportOutcome = {
  provider: ExternalSessionProvider;
  target: ExternalSessionImportArgs["target"];
  mode: ExternalSessionImportArgs["mode"];
  outcome: "completed" | "failed";
};

type LaneScopedExternalSessionImportArgs = ExternalSessionImportArgs & {
  enforceLaneScopeCwd?: string | null;
};

const PROVIDERS: ExternalSessionProvider[] = [...EXTERNAL_SESSION_PROVIDERS];
const PROJECT_SCOPE_DISCOVERY_LIMIT = 200;
/** Originals re-listed per call after their ADE copy absorbed them (see `list`). */
const MAX_RESCUED_COPY_ORIGINALS = 25;

type ImportedSessionRef = NonNullable<ExternalSessionSummary["importedSessionRef"]>;

const CHAT_SESSION_TOOL_TYPES = new Set<TerminalToolType>([
  "codex-chat",
  "claude-chat",
  "opencode-chat",
  "cursor",
  "droid-chat",
  "pi-chat",
  "muse-chat",
]);

function isChatToolType(toolType: TerminalToolType | null | undefined): boolean {
  return toolType != null && CHAT_SESSION_TOOL_TYPES.has(toolType);
}

function providerSet(raw: ExternalSessionProvider[] | undefined): ExternalSessionProvider[] {
  if (!Array.isArray(raw) || raw.length === 0) return PROVIDERS;
  const allowed = new Set(PROVIDERS);
  return Array.from(new Set(raw.filter((provider): provider is ExternalSessionProvider => allowed.has(provider))));
}

function safeDirectoryExists(filePath: string, cache?: Map<string, boolean>): boolean {
  const cacheKey = path.resolve(filePath);
  const cached = cache?.get(cacheKey);
  if (cached !== undefined) return cached;
  let exists = false;
  try {
    exists = fs.statSync(filePath).isDirectory();
  } catch {
    exists = false;
  }
  cache?.set(cacheKey, exists);
  return exists;
}

function deriveProjectScopeRoots(projectRoot: string): string[] {
  const roots = new Set<string>();
  const raw = path.resolve(projectRoot);
  const resolved = realishPath(projectRoot);
  roots.add(raw);
  roots.add(resolved);
  const marker = `${path.sep}.ade${path.sep}worktrees${path.sep}`;
  for (const root of [raw, resolved]) {
    const markerIdx = root.indexOf(marker);
    if (markerIdx >= 0) {
      roots.add(root.slice(0, markerIdx));
    }
  }
  return Array.from(roots);
}

function resolveLaneCwd(laneService: LaneServiceLike, laneId: string): string {
  const clean = laneId.trim();
  if (!clean) throw new Error("laneId is required.");
  const direct = laneService.getLaneWorktreePath?.(clean);
  const worktreePath = direct ?? laneService.getLaneBaseAndBranch?.(clean)?.worktreePath ?? null;
  if (!worktreePath?.trim()) throw new Error(`Lane '${clean}' has no worktree configured.`);
  return realishPath(worktreePath);
}

/**
 * Whether a session's recorded cwd names the same folder as the requested lane.
 *
 * Compared with `pathsEqual`, not `===`: `fs.realpathSync` does not canonicalize
 * case on Windows — it hands `C:\...\ADE` and `c:\...\ade` straight back
 * unchanged — and PowerShell keeps whatever casing the user typed after `cd`, so
 * a CLI run in the lane folder routinely records a different spelling than the
 * one ADE stores. An `===` here reads that as "different folder" and drops the
 * "belongs to this lane" badge on a session that plainly does belong.
 */
function cwdMatches(cwd: string | null, requestedCwd: string | null): boolean | null {
  if (!requestedCwd) return null;
  if (!cwd) return null;
  return pathsEqual(realishPath(cwd), realishPath(requestedCwd));
}

function refRank(ref: ImportedSessionRef | null): number {
  if (ref?.kind === "chat") return 2;
  if (ref?.kind === "cli") return 1;
  return 0;
}

function putImportedRef(
  refs: Map<string, ImportedSessionRef | null>,
  key: string | null | undefined,
  ref: ImportedSessionRef | null,
): void {
  const cleanKey = key?.trim();
  if (!cleanKey) return;
  if (!refs.has(cleanKey) || refRank(ref) > refRank(refs.get(cleanKey) ?? null)) {
    refs.set(cleanKey, ref);
  }
}

type ImportedRefIndex = {
  refs: Map<string, ImportedSessionRef | null>;
};

async function importedSessionRefs(
  sessionService: SessionServiceLike,
  chatImportedRefsProvider: ChatImportedRefsProvider | null | undefined,
  importedStore: ImportedSessionStore,
  logger: LoggerLike,
  chatSessionsDir?: string | null,
): Promise<ImportedRefIndex> {
  const refs = new Map<string, ImportedSessionRef | null>();
  const liveAdeSessionIds = new Set<string>();
  for (const session of sessionService.list({ limit: null })) {
    if (session.archivedAt) continue;
    liveAdeSessionIds.add(session.id);
    const metadata = session.resumeMetadata as (TerminalResumeMetadata & {
      importedFrom?: { provider?: ExternalSessionProvider; targetId?: string | null; mode?: "resume" | "fork" };
    }) | null | undefined;
    const ref: ImportedSessionRef = {
      kind: isChatToolType(session.toolType) ? "chat" : "cli",
      sessionId: session.id,
    };
    if (metadata?.provider && metadata.targetId) {
      putImportedRef(refs, `${metadata.provider}:${metadata.targetId}`, ref);
    }
    if (metadata?.importedFrom?.provider && metadata.importedFrom.targetId) {
      // A copy leaves the original untouched: list it again, with the
      // "imported before" hint, instead of hiding it behind the copy.
      putImportedRef(
        refs,
        `${metadata.importedFrom.provider}:${metadata.importedFrom.targetId}`,
        metadata.importedFrom.mode === "fork" ? null : ref,
      );
    }
    if (isChatToolType(session.toolType) && chatSessionsDir) {
      for (const chatRef of await liveChatProviderRefsFromPersistedState(chatSessionsDir, session.id)) {
        putImportedRef(refs, `${chatRef.provider}:${chatRef.externalId}`, {
          kind: "chat",
          sessionId: session.id,
        });
      }
    }
  }
  // The durable log is the only source that survives deleting the ADE session,
  // and the only one that knows the provider id a fork import created.
  for (const record of importedStore.list()) {
    const ref: ImportedSessionRef | null = liveAdeSessionIds.has(record.adeSessionId)
      ? { kind: record.kind, sessionId: record.adeSessionId }
      : null;
    putImportedRef(refs, `${record.provider}:${record.externalId}`, record.mode === "fork" ? null : ref);
    if (record.targetId) {
      putImportedRef(refs, `${record.provider}:${record.targetId}`, ref);
    }
  }
  // Claude pointers are one of the imported-marking sources; ask for all of them
  // rather than a page, at exactly the ceiling `sessionService` enforces.
  for (const pointer of sessionService.listClaudeSessionPointers?.({ limit: CLAUDE_SESSION_POINTER_MAX_LIMIT }) ?? []) {
    const sessionId = pointer.sessionId?.trim();
    if (!sessionId) continue;
    const chatSessionId = pointer.chatSessionId?.trim();
    // A pointer outlives the chat it names (deleting a chat keeps it), so it
    // only opens a chat that still exists; otherwise the session lists again
    // as "imported before" instead of staying hidden for good.
    putImportedRef(
      refs,
      `claude:${sessionId}`,
      chatSessionId && liveAdeSessionIds.has(chatSessionId) ? { kind: "chat", sessionId: chatSessionId } : null,
    );
  }
  if (chatImportedRefsProvider) {
    try {
      for (const chatRef of await chatImportedRefsProvider()) {
        const provider = chatRef.provider.trim();
        const externalId = chatRef.externalId.trim();
        const chatSessionId = chatRef.chatSessionId.trim();
        if (!provider || !externalId || !chatSessionId) continue;
        putImportedRef(refs, `${provider}:${externalId}`, { kind: "chat", sessionId: chatSessionId });
      }
    } catch (error) {
      logger.warn("external_sessions.chat_import_refs_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { refs };
}

/**
 * The strongest ref among the ids this row stands for. Discovery collapses
 * continuation chains and fork parents, so the id a session was imported under
 * is often no longer the id it is listed under.
 */
function resolveImportedRef(
  index: ImportedRefIndex,
  record: Pick<ExternalSessionDiscoveryRecord, "id" | "provider" | "lineageIds">,
): { imported: boolean; ref: ImportedSessionRef | null } {
  let imported = false;
  let ref: ImportedSessionRef | null = null;
  for (const id of [record.id, ...(record.lineageIds ?? [])]) {
    const key = `${record.provider}:${id}`;
    if (!index.refs.has(key)) continue;
    imported = true;
    const candidate = index.refs.get(key) ?? null;
    if (refRank(candidate) > refRank(ref)) ref = candidate;
  }
  return { imported, ref };
}

function isSessionLiveNow(
  session: Pick<ExternalSessionDiscoveryRecord, "id" | "provider" | "sourceMtimeMs">,
  liveHandles: LiveProviderSessionIndex,
  liveClaudeIds: Set<string> | null,
  availability: LiveProviderSessionIndex["availability"],
): boolean {
  if (session.provider === "claude" && liveClaudeIds?.has(session.id)) return true;
  if (handlesForSession(liveHandles, session.provider, session.id).length > 0) return true;
  if (availability.available) return false;
  const activeCutoffMs = Date.now() - 2 * 60_000;
  return typeof session.sourceMtimeMs === "number" && session.sourceMtimeMs >= activeCutoffMs;
}

function toolTypeForProvider(provider: ExternalSessionProvider): TerminalToolType {
  if (provider === "cursor") return "cursor-cli";
  return provider;
}


function targetKindForProvider(provider: ExternalSessionProvider): TerminalResumeMetadata["targetKind"] {
  return provider === "codex" ? "thread" : "session";
}

/**
 * The launch settings an import runs with, resolved once from the user's request
 * and whatever discovery recovered from the session. Passed around whole: every
 * consumer — the resume command, each fork command, the stored metadata — needs
 * the same set, and the codex-only `codexComputerUse` is added at the one call
 * site that can await it.
 */
type LaunchOverrides = {
  model: string | null;
  reasoningEffort: string | null;
  fastMode: boolean | null;
  permissionMode: TerminalResumeMetadata["launch"]["permissionMode"];
  codexApprovalPolicy: TerminalResumeMetadata["launch"]["codexApprovalPolicy"];
  codexSandbox: TerminalResumeMetadata["launch"]["codexSandbox"];
  codexConfigSource: TerminalResumeMetadata["launch"]["codexConfigSource"];
  /** The user's own MCP servers for this launch; never stored in the metadata. */
  userMcp?: TrackedCliUserMcp | null;
};

function metadataForImport(args: {
  provider: ExternalSessionProvider;
  targetId: string | null;
  originalTargetId: string;
  mode: "resume" | "fork";
  overrides: LaunchOverrides;
  /**
   * The account/preset/API-key home the source transcript lives in, when it is
   * not the provider's default home. Recording it lets a later resume of the
   * imported terminal land in the same home instead of a fresh default one.
   */
  launchIdentity?: ExternalSessionConfigHome | null;
}): TerminalResumeMetadata {
  const overrides = args.overrides;
  const instanceId = args.launchIdentity?.instanceId?.trim() || null;
  const presetId = args.launchIdentity?.presetId?.trim() || null;
  const credentialId = presetId ? null : args.launchIdentity?.credentialId?.trim() || null;
  // A route home ADE could not name again: keep the home itself, so a later
  // resume of this terminal runs there and not in the default store.
  const routeHomeId = !instanceId && !presetId && !credentialId && isRouteHomeId(args.launchIdentity?.routeHomeId)
    ? args.launchIdentity.routeHomeId
    : null;
  const launch = {
    ...(overrides.model ? { model: overrides.model } : {}),
    ...(overrides.reasoningEffort ? { reasoningEffort: overrides.reasoningEffort } : {}),
    ...(typeof overrides.fastMode === "boolean" ? { fastMode: overrides.fastMode } : {}),
    ...(overrides.permissionMode ? { permissionMode: overrides.permissionMode } : {}),
    ...(overrides.codexApprovalPolicy ? { codexApprovalPolicy: overrides.codexApprovalPolicy } : {}),
    ...(overrides.codexSandbox ? { codexSandbox: overrides.codexSandbox } : {}),
    ...(overrides.codexConfigSource ? { codexConfigSource: overrides.codexConfigSource } : {}),
    ...(instanceId ? { instanceId } : {}),
    ...(presetId ? { presetId } : {}),
    ...(credentialId ? { credentialId } : {}),
    ...(routeHomeId ? { routeHomeId } : {}),
  };
  return {
    provider: args.provider,
    targetKind: targetKindForProvider(args.provider),
    targetId: args.targetId,
    launch,
    // Writers set both the launch config and this mirror.
    ...(instanceId ? { instanceId } : {}),
    ...(presetId ? { presetId } : {}),
    ...(credentialId ? { credentialId } : {}),
    importedFrom: {
      provider: args.provider,
      targetId: args.originalTargetId,
      mode: args.mode,
      importedAt: new Date().toISOString(),
    },
  } as TerminalResumeMetadata;
}

/** Display names for providers whose copy is refused; any other provider shows its id. */
const COPY_REFUSAL_LABELS: Partial<Record<ExternalSessionProvider, string>> = {
  kimi: "Kimi",
  copilot: "Copilot",
  muse: "Muse",
  antigravity: "Antigravity",
};

async function forkCommandFor(args: {
  provider: ExternalSessionProvider;
  metadata: TerminalResumeMetadata;
  targetId: string;
  overrides: LaunchOverrides;
  transplantedClaude: boolean;
}): Promise<string> {
  const forkMetadata = { ...args.metadata, targetId: args.targetId };

  if (args.provider === "claude") {
    const command = buildTrackedCliResumeCommand(forkMetadata, args.overrides);
    return args.transplantedClaude ? command : `${command} --fork-session`;
  }

  if (args.provider === "codex") {
    const resume = buildTrackedCliResumeCommand(forkMetadata, {
      ...args.overrides,
      codexComputerUse: await resolveCodexComputerUseMcpConfig(),
    });
    return withCodexNoAltScreen(resume.replace(/\bresume\b/u, "fork"));
  }

  if (args.provider === "droid") {
    return commandArrayToLine(["droid", "--fork", validateExternalSessionId("droid", args.targetId)]);
  }

  if (args.provider === "opencode") {
    return `${buildTrackedCliResumeCommand(forkMetadata, args.overrides)} --fork`;
  }

  if (args.provider === "pi") {
    return commandArrayToLine(["pi", "--fork", validateExternalSessionId("pi", args.targetId)]);
  }

  // Qwen and Grok both copy with `--fork-session` on top of their resume
  // selector (`qwen --resume <id>`, `grok -r <id>`); the copy gets a new id
  // and stays in the source folder.
  if (args.provider === "qwen") {
    return `${buildTrackedCliResumeCommand(forkMetadata, args.overrides)} --fork-session`;
  }

  if (args.provider === "grok") {
    // The resume launch carries Grok's supervision env; a copy must run under
    // the same posture, so it rides in front of the line as `NAME=value`.
    const launch = buildTrackedCliResumeLaunchCommand(forkMetadata, args.overrides, { platform: "linux" });
    const envPrefix = Object.entries(launch.env ?? {}).map(([key, value]) => commandArrayToLine([`${key}=${value}`]));
    return [...envPrefix, `${launch.startupCommand} --fork-session`].join(" ");
  }

  if (args.provider === "cursor") throw new Error("Cursor sessions cannot be forked.");
  throw new Error(`${COPY_REFUSAL_LABELS[args.provider] ?? args.provider} sessions cannot be copied.`);
}

export function createExternalSessionsService(args: ExternalSessionsServiceArgs) {
  const importedStore = args.importedSessionStore ?? createImportedSessionStore({
    ...(args.homeDir ? { homeDir: args.homeDir } : {}),
    ...(args.env ? { env: args.env } : {}),
    logger: args.logger,
  });
  // Factory's docs describe `droid --fork`, but installed CLIs predating it only
  // expose `--resume`; offering fork against such a binary launches a failing command.
  let droidForkProbe: boolean | null = typeof args.droidForkSupported === "boolean" ? args.droidForkSupported : null;
  // `null` means the probe did not answer — see the no-output branch below.
  let droidForkProbePromise: Promise<boolean | null> | null = null;
  const startDroidForkProbe = (): Promise<boolean | null> => {
    if (droidForkProbe !== null) return Promise.resolve(droidForkProbe);
    if (droidForkProbePromise) return droidForkProbePromise;
    droidForkProbePromise = new Promise((resolve) => {
      const env = args.env ?? process.env;
      // ADE's pinned Droid (a native `droid[.exe]`), the one a forked chat
      // would run; never a `droid` from the PATH. Not downloaded yet means
      // the answer is unknown, and the next caller probes again.
      const droid = resolveDroidExecutable({ env });
      if (droid.source === "fallback-command") {
        droidForkProbePromise = null;
        resolve(null);
        return;
      }
      const invocation = resolveCliSpawnInvocation(
        droid.path,
        ["--help"],
        { ...env, ...providerSelfUpdateEnv("droid") },
      );
      const onProbe = (error: unknown, stdout: string | null | undefined, stderr: string | null | undefined) => {
        const help = `${stdout ?? ""}\n${stderr ?? ""}`;
        // A probe that printed nothing did not answer the question — the binary
        // failed to launch, or was killed by the timeout. Caching `false` for
        // that is what permanently disabled fork import on a perfectly good
        // droid: the negative sticks for the lifetime of the service and every
        // later import reports "does not support forking". Leave the answer
        // unknown instead, and let the next caller re-probe.
        if (!help.trim()) {
          args.logger?.warn?.("external_sessions.droid_fork_probe_failed", {
            command: invocation.command,
            error: error instanceof Error ? error.message : error ? String(error) : "no output",
          });
          droidForkProbePromise = null;
          resolve(null);
          return;
        }
        droidForkProbe = /(^|\s)--fork\b/u.test(help);
        resolve(droidForkProbe);
      };
      // The probe runs while a project opens. On Windows a process start runs
      // on the calling thread, and Droid's start held the brain ~700 ms there,
      // so it starts on the off-thread spawner (a native droid.exe needs no
      // verbatim cmd.exe arguments; a shim keeps the direct start).
      if (offThreadSpawnEnabled() && !invocation.windowsVerbatimArguments) {
        void execFileOffThread(invocation.command, invocation.args, { cwd: os.tmpdir(), env, timeoutMs: 1500 })
          .then((result) => onProbe(result.error, result.stdout, result.stderr));
        return;
      }
      execFile(invocation.command, invocation.args, {
        timeout: 1500,
        encoding: "utf8",
        env,
        cwd: os.tmpdir(),
        windowsHide: true,
        windowsVerbatimArguments: invocation.windowsVerbatimArguments,
      }, onProbe);
    });
    return droidForkProbePromise;
  };
  const droidForkAvailable = (): boolean => {
    if (droidForkProbe !== null) return droidForkProbe;
    void startDroidForkProbe();
    return false;
  };
  /**
   * Blocking answer, used on the import path where being wrong costs the user
   * the whole operation. An inconclusive probe is retried once — the eager
   * startup probe can lose a race with a slow shim or a cold binary, and
   * refusing the import on that is exactly the failure this guard is meant to
   * prevent. A second silent probe is treated as a genuine "no".
   */
  const resolveDroidForkAvailable = async (): Promise<boolean> => {
    if (droidForkProbe !== null) return droidForkProbe;
    const first = await startDroidForkProbe();
    if (first !== null) return first;
    return (await startDroidForkProbe()) ?? false;
  };
  void startDroidForkProbe();
  const capabilitiesFor = (
    provider: ExternalSessionProvider,
    session?: Pick<ExternalSessionDiscoveryRecord, "cwd" | "configHome" | "adeOwned"> | null,
    cwdExistenceCache?: Map<string, boolean>,
  ): ExternalSessionCapabilities => {
    const providerBase = provider !== "droid"
      ? EXTERNAL_SESSION_PROVIDER_CAPABILITIES[provider]
      : (() => {
          const fork = droidForkAvailable();
          return { ...EXTERNAL_SESSION_PROVIDER_CAPABILITIES.droid, fork, forkIntoDifferentCwd: fork };
        })();
    // Continuing as an ADE chat seeds the provider's session pointer into a
    // chat that runs on ADE's own default home, where a session from a preset,
    // API-key or route home does not exist. A terminal continue (which runs in
    // that home) and a chat copy (which reads the transcript) still work.
    const base = isAdeHarnessHomeProvider(provider) && isAdeLaunchConfigHome(session?.configHome)
      ? { ...providerBase, importToChat: false }
      : providerBase;
    if (provider === "opencode" && session && session.adeOwned !== true) {
      // The user's own OpenCode store is not the store ADE's managed server
      // reads. Continuing or forking a CLI there would start a fresh session;
      // the ADE-chat copy still reads the transcript and stays available.
      return {
        ...base,
        resumeInPlace: false,
        resumeInDifferentCwd: false,
        fork: false,
        forkIntoDifferentCwd: false,
        importToChat: false,
      };
    }
    if (session === undefined || provider === "codex") return base;
    const cwd = session?.cwd?.trim() ?? "";
    const cwdAvailable = cwd.length > 0 && safeDirectoryExists(cwd, cwdExistenceCache);
    if (cwdAvailable) return base;
    if (provider === "claude" && cwd.length > 0) {
      return {
        ...base,
        resumeInPlace: false,
      };
    }
    if (provider === "droid") {
      // Droid forks are created in the destination lane and do not depend on
      // the source cwd remaining available. Only in-place resume is lost.
      return {
        ...base,
        resumeInPlace: false,
        resumeInDifferentCwd: false,
      };
    }
    return {
      resumeInPlace: false,
      resumeInDifferentCwd: false,
      fork: false,
      forkIntoDifferentCwd: false,
      importToChat: false,
    };
  };

  // Lanes change rarely compared with how often the importer lists, but a
  // stale lane name is worse than a slow list: re-read on every call.
  //
  // `knownLane` is the lane an import targets. It is added when the lane list
  // does not have it, so the import guard never mistakes the target lane's
  // own sessions for sessions from another folder.
  const loadLanes = async (): Promise<SessionHomeLane[]> => {
    try {
      return [...(await args.laneService.list?.({ includeArchived: false, includeStatus: false }) ?? [])];
    } catch (error) {
      args.logger.warn("external_sessions.lane_list_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  };
  const loadHomeResolver = async (knownLane?: SessionHomeLane | null): Promise<SessionHomeResolver> => {
    const lanes = await loadLanes();
    if (knownLane && !lanes.some((lane) => lane.id === knownLane.id)) lanes.push(knownLane);
    return createSessionHomeResolver(lanes);
  };

  type ListInputs = {
    imported: ImportedRefIndex;
    extraPids: number[];
    liveHandles: LiveProviderSessionIndex;
  };
  // Shared while in flight only: calls that start together (the dialog's
  // per-provider scan) share one load, and the next call after it settles
  // reads fresh state — a chat deleted a moment ago must list again.
  let listInputs: Promise<ListInputs> | null = null;
  let laneSnapshot: Promise<SessionHomeLane[]> | null = null;
  const loadListInputs = async (): Promise<ListInputs> => {
    const imported = await importedSessionRefs(
      args.sessionService,
      args.chatImportedRefsProvider,
      importedStore,
      args.logger,
      args.chatSessionsDir ?? resolveAdeLayout(args.projectRoot).chatSessionsDir,
    );
    const extraPids = args.ptyService.listLiveTrackedCliPids?.() ?? [];
    const liveHandles = await (args.inspectLiveSessions?.({ extraPids })
      ?? inspectLiveProviderSessions({
        homeDir: args.homeDir,
        env: args.env,
        extraPids,
        runCommand: args.runHandleCommand,
      }));
    if (!liveHandles.availability.available) {
      args.logger.warn?.("external_sessions.handle_inspection_unavailable", {
        reason: liveHandles.availability.reason,
        detail: handleInspectionUnavailableMessage(liveHandles.availability.reason),
      });
    }
    return { imported, extraPids, liveHandles };
  };
  const sharedListInputs = (): Promise<ListInputs> => {
    if (!listInputs) {
      const value = loadListInputs();
      listInputs = value;
      const clear = () => {
        if (listInputs === value) listInputs = null;
      };
      value.then(clear, clear);
    }
    return listInputs;
  };
  const sharedLanes = (): Promise<SessionHomeLane[]> => {
    if (!laneSnapshot) {
      const value = loadLanes();
      laneSnapshot = value;
      const clear = () => {
        if (laneSnapshot === value) laneSnapshot = null;
      };
      value.then(clear, clear);
    }
    return laneSnapshot;
  };
  const sharedHomeResolver = async (): Promise<SessionHomeResolver> => createSessionHomeResolver(await sharedLanes());
  /**
   * The project's folders plus every live lane's worktree. A lane can live
   * anywhere — a sibling `repo-worktrees/feature` checkout is as much a lane as
   * one under `.ade/worktrees/` — and a session recorded there belongs to this
   * project.
   */
  const projectScopeRoots = async (): Promise<string[]> => {
    const roots = new Set(deriveProjectScopeRoots(args.projectRoot));
    for (const lane of await sharedLanes()) {
      for (const root of [lane.worktreePath, lane.attachedRootPath]) {
        const trimmed = root?.trim();
        if (trimmed) roots.add(trimmed);
      }
    }
    return Array.from(roots);
  };
  const dropListSnapshot = () => {
    listInputs = null;
  };

  const list = async (rawArgs: ExternalSessionListArgs = {}): Promise<ExternalSessionSummary[]> => {
    const hasRequestedSessionId = rawArgs.sessionId != null;
    const requestedSessionId = rawArgs.sessionId?.trim() || null;
    if (hasRequestedSessionId && !requestedSessionId) return [];
    const limit = requestedSessionId ? 1 : normalizeExternalSessionLimit(rawArgs.limit);
    const projectScoped = rawArgs.scope !== "all";
    const discoveryLimit = requestedSessionId
      ? 1
      : projectScoped
        ? Math.max(limit, PROJECT_SCOPE_DISCOVERY_LIMIT)
        : limit;
    const requestedProviders = providerSet(rawArgs.providers);
    const providers = requestedSessionId
      ? requestedProviders.filter((provider) => {
          try {
            validateExternalSessionId(provider, requestedSessionId);
            return true;
          } catch {
            return false;
          }
        })
      : requestedProviders;
    if (providers.length === 0) return [];
    const requestedLaneCwd = rawArgs.laneId ? resolveLaneCwd(args.laneService, rawArgs.laneId) : null;
    const requestedCwd = rawArgs.cwd?.trim() ? realishPath(rawArgs.cwd) : requestedLaneCwd;
    const scopeRoots = projectScoped ? await projectScopeRoots() : [];
    const discoveryArgs: ExternalSessionDiscoveryArgs = {
      homeDir: args.homeDir,
      env: args.env,
      cwd: requestedCwd,
      projectRoot: args.projectRoot,
      limit: discoveryLimit,
      sessionId: requestedSessionId,
      scopeRoots: projectScoped ? scopeRoots : null,
      logger: args.logger,
    };

    const settled = await Promise.all(providers.map(async (provider) => {
      try {
        // OpenCode is the one provider with two stores: the user's own and
        // ADE's managed server. Both hold sessions the person expects to see.
        return await EXTERNAL_SESSION_DISCOVERERS[provider]({
          ...discoveryArgs,
          ...(EXTERNAL_SESSION_PROVIDERS_WITH_MANAGED_STORE.has(provider) ? { includeAdeOwned: true } : {}),
        });
      } catch (error) {
        args.logger.warn("external_sessions.discovery_failed", {
          provider,
          error: error instanceof Error ? error.message : String(error),
        });
        if (providers.length === 1) throw error;
        return [] as ExternalSessionDiscoveryRecord[];
      }
    }));

    // The dialog scans each provider in its own call, and each call used to
    // redo the same machine-wide work (every chat record, a `ps` + `lsof`
    // sweep, the lane list): ten calls took ~11 s. Concurrent calls now share
    // one in-flight load; an import drops it at once.
    const { imported, extraPids, liveHandles } = await sharedListInputs();
    const liveClaudeIds = providers.includes("claude")
      ? liveClaudeSessionIds({ homeDir: args.homeDir, env: args.env })
      : null;
    const cwdExistenceCache = new Map<string, boolean>();
    const homeOf = await sharedHomeResolver();
    const discovered = sortDiscoveryRecords(settled.flat(), discoveryLimit * providers.length);
    // `scopeRoots` is non-empty whenever `projectScoped`, so the util's
    // empty-roots-means-everything behaviour is never reached here.
    const inScope = projectScoped
      ? discovered.filter((session) => cwdIsInScope(session.cwd, scopeRoots))
      : discovered;
    const adePids = new Set(extraPids);
    const isLiveAdeTracked = (
      session: Pick<ExternalSessionDiscoveryRecord, "id" | "provider" | "lineageIds">,
    ): boolean => {
      const { ref } = resolveImportedRef(imported, session);
      if (ref) return true;
      const owners = [
        session.id,
        ...(session.lineageIds ?? []),
      ].flatMap((id) => handlesForSession(liveHandles, session.provider, id));
      return owners.some((handle) => handleIsOwnedByTrackedPty(handle, adePids));
    };
    // ADE's own context-restore sessions start with its continuity header. A
    // provider may keep it as the title (Droid) and show a later prompt as the
    // preview, so both are checked.
    const isAdeContinuitySession = (
      session: Pick<ExternalSessionDiscoveryRecord, "preview" | "title">,
    ): boolean => isAdeContinuityPrompt(session.preview) || isAdeContinuityPrompt(session.title);
    const isEmptyOfUserPrompts = (
      session: Pick<ExternalSessionDiscoveryRecord, "messageCount">,
    ): boolean => session.messageCount === 0;
    // An exact lookup names the session the caller wants and must resolve even
    // when that session is ADE-tracked or empty.
    const scoped = requestedSessionId
      ? inScope
      : inScope.filter((session) => (
        // OpenCode rows stay visible even when ADE already tracks them: the
        // import dialog marks them "Already in ADE" and opens the existing
        // chat/terminal. The other providers keep the duplicate guard.
        (!isLiveAdeTracked(session) || session.provider === "opencode")
        && !isEmptyOfUserPrompts(session)
        && !isAdeContinuitySession(session)
        && !isAdeProbeSession(session)
      ));

    // Discovery folds a session into a newer one that shares its history — a
    // Claude continuation, a Codex fork. A copy ADE made shares that history
    // too, so the untouched original folded into ADE's own (hidden) copy and
    // vanished from the list. An original with a copy receipt (a null ref: it
    // was imported as a copy, never continued) is looked up on its own again.
    // A folded ancestor the user *continued* has a live ref and stays folded.
    if (!requestedSessionId) {
      const listed = new Set(scoped.map((session) => `${session.provider}:${session.id}`));
      const rescued: Array<{ provider: ExternalSessionProvider; id: string }> = [];
      for (const session of inScope) {
        if (!session.lineageIds?.length || !isLiveAdeTracked(session)) continue;
        for (const lineageId of session.lineageIds) {
          const key = `${session.provider}:${lineageId}`;
          if (listed.has(key) || !imported.refs.has(key) || imported.refs.get(key) != null) continue;
          listed.add(key);
          rescued.push({ provider: session.provider, id: lineageId });
        }
      }
      const found = await Promise.all(rescued.slice(0, MAX_RESCUED_COPY_ORIGINALS).map(async (entry) => {
        try {
          const [record] = await EXTERNAL_SESSION_DISCOVERERS[entry.provider]({ ...discoveryArgs, sessionId: entry.id, limit: 1 });
          return record && record.id === entry.id ? record : null;
        } catch {
          return null;
        }
      }));
      for (const record of found) {
        if (!record) continue;
        if (projectScoped && !cwdIsInScope(record.cwd, scopeRoots)) continue;
        if (isLiveAdeTracked(record) || isEmptyOfUserPrompts(record)) continue;
        scoped.push(record);
      }
    }

    const summaries = scoped
      .map((session): ExternalSessionSummary => {
        const { imported: previouslyImported, ref: importedRef } = resolveImportedRef(imported, session);
        const liveNow = isSessionLiveNow(session, liveHandles, liveClaudeIds, liveHandles.availability);
        return {
          provider: session.provider,
          id: session.id,
          cwd: session.cwd,
          title: session.title,
          preview: session.preview,
          messages: session.messages,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          messageCount: session.messageCount,
          launch: session.launch ?? null,
          alreadyImported: importedRef != null,
          importedBefore: previouslyImported && importedRef == null ? true : undefined,
          importedSessionRef: importedRef,
          possiblyActive: liveNow,
          cwdMatchesRequestedLane: cwdMatches(session.cwd, requestedCwd),
          capabilities: capabilitiesFor(session.provider, session, cwdExistenceCache),
          home: homeOf(session.cwd),
          sizeBytes: session.sizeBytes ?? null,
          accountId: session.configHome?.instanceId ?? null,
        };
      })
      .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0));
    // Every provider discovers up to `discoveryLimit` of its own, so an unscoped
    // union would otherwise hand back `limit x providers` rows for a caller that
    // asked for `limit`.
    return summaries.slice(0, limit);
  };

  /**
   * A lane-scoped import's resolved source. It carries the config home and the
   * exact transcript the session lives in, which never leave the main process.
   */
  type ImportSourceSummary = ExternalSessionSummary & {
    configHome?: ExternalSessionConfigHome | null;
    sourcePath?: string | null;
  };
  const findExternalSummary = async (
    provider: ExternalSessionProvider,
    sessionId: string,
    destinationCwd: string,
    destinationLaneId: string,
  ): Promise<ImportSourceSummary | null> => {
    // OpenCode can omit `directory` from list rows. Its CLI scopes the list by
    // the cwd it runs in, so an exact lookup for a lane-scoped import may use
    // that resolved destination as the missing row's cwd. Keep other providers
    // and unscoped browse discovery conservative: their cwd must come from the
    // provider's own session metadata.
    const openCodeScopeRoots = provider === "opencode"
      ? await projectScopeRoots()
      : null;
    const [session] = await EXTERNAL_SESSION_DISCOVERERS[provider]({
      homeDir: args.homeDir,
      env: args.env,
      ...(provider === "opencode" ? { cwd: destinationCwd } : {}),
      ...(EXTERNAL_SESSION_PROVIDERS_WITH_MANAGED_STORE.has(provider) ? { includeAdeOwned: true } : {}),
      projectRoot: args.projectRoot,
      sessionId,
      limit: 1,
      scopeRoots: openCodeScopeRoots,
      logger: args.logger,
    });
    if (!session || session.id !== sessionId) return null;
    const liveHandles = await (args.inspectLiveSessions?.({ extraPids: args.ptyService.listLiveTrackedCliPids?.() ?? [] })
      ?? inspectLiveProviderSessions({
        homeDir: args.homeDir,
        env: args.env,
        extraPids: args.ptyService.listLiveTrackedCliPids?.() ?? [],
        runCommand: args.runHandleCommand,
      }));
    const liveClaudeIds = provider === "claude"
      ? liveClaudeSessionIds({ homeDir: args.homeDir, env: args.env })
      : null;
    const homeOf = await loadHomeResolver({
      id: destinationLaneId,
      name: destinationLaneId,
      branchRef: "",
      color: null,
      laneType: "worktree",
      worktreePath: destinationCwd,
    });
    return {
      provider: session.provider,
      id: session.id,
      cwd: session.cwd,
      title: session.title,
      preview: session.preview,
      messages: session.messages,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      messageCount: session.messageCount,
      launch: session.launch ?? null,
      alreadyImported: false,
      importedSessionRef: null,
      possiblyActive: isSessionLiveNow(session, liveHandles, liveClaudeIds, liveHandles.availability),
      cwdMatchesRequestedLane: cwdMatches(session.cwd, destinationCwd),
      capabilities: capabilitiesFor(provider, session),
      home: homeOf(session.cwd),
      sizeBytes: session.sizeBytes ?? null,
      configHome: session.configHome ?? null,
      sourcePath: session.sourcePath ?? null,
    };
  };

  /**
   * Where an account-aware import reads from, runs in, and (when the user
   * picked another account) copies to. Pure: every refusal check here happens
   * before anything is written.
   */
  type ImportAccountPlan = {
    accountProvider: "claude" | "codex" | null;
    requestedAccount: { id: string; configHome: string } | null;
    sourceConfigHome: ExternalSessionConfigHome | null;
    /** The home the CLI must run with, when it is not the provider's default. */
    launchConfigHome: string | null;
    /** Where a fork transcript goes, and where a launch reads its session from. */
    targetConfigHome: string | null;
    /** Set only when the transcript must be copied into another account's home. */
    copyFromHomeDir: string | null;
    copyToHomeDir: string | null;
  };

  const resolveImportAccountPlan = (
    provider: ExternalSessionProvider,
    rawAccountId: string | null | undefined,
    summary: ImportSourceSummary,
  ): ImportAccountPlan => {
    const accountProvider = provider === "claude" || provider === "codex" ? provider : null;
    const requestedAccountId = rawAccountId?.trim() || null;
    if (requestedAccountId && !accountProvider) {
      throw new Error(`${provider} sessions have no accounts to choose; leave the account out of this import.`);
    }
    const requestedAccount = accountProvider && requestedAccountId
      ? resolveProviderInstanceForLaunch(accountProvider, requestedAccountId)
      : null;
    // A removed account id resolves to the provider's default, which is the
    // right fallback for resuming a stored terminal but the wrong answer here:
    // the user asked for an account, and silently moving the session onto the
    // default one would be a different import than the picker promised.
    if (requestedAccountId && accountProvider && requestedAccount?.id !== requestedAccountId) {
      throw new Error(`The ${accountProvider} account '${requestedAccountId}' is no longer on this machine.`);
    }
    const sourceConfigHome = accountProvider ? summary.configHome ?? null : null;
    const defaultConfigHome = accountProvider === "claude"
      ? claudeConfigDir({ env: args.env, homeDir: args.homeDir })
      : accountProvider === "codex"
        ? codexHomeDir({ env: args.env, homeDir: args.homeDir })
        : null;
    const sourceHomeDir = sourceConfigHome?.dir ?? defaultConfigHome;
    const targetConfigHome = requestedAccount
      ? path.resolve(requestedAccount.configHome)
      : sourceHomeDir
        ? path.resolve(sourceHomeDir)
        : null;
    // Only a home that is not the provider's default has to be named to the CLI.
    const launchConfigHome = targetConfigHome && defaultConfigHome && !pathsEqual(targetConfigHome, defaultConfigHome)
      ? targetConfigHome
      : null;
    const copyToHomeDir = targetConfigHome && sourceHomeDir && !pathsEqual(targetConfigHome, sourceHomeDir)
      ? targetConfigHome
      : null;
    return {
      accountProvider,
      requestedAccount: requestedAccount
        ? { id: requestedAccount.id, configHome: path.resolve(requestedAccount.configHome) }
        : null,
      sourceConfigHome,
      launchConfigHome,
      targetConfigHome,
      copyFromHomeDir: copyToHomeDir && sourceHomeDir ? path.resolve(sourceHomeDir) : null,
      copyToHomeDir,
    };
  };

  /**
   * The CLI finds a session by id only inside the home it runs with, so using
   * another account means placing the transcript there first (`moveProviderThread`
   * copies; the source account keeps its copy). Call it only after every
   * refusal check, so a rejected import mutates nothing.
   */
  const placeTranscriptInAccount = async (
    provider: "claude" | "codex",
    sessionId: string,
    summary: ImportSourceSummary,
    plan: ImportAccountPlan,
  ): Promise<void> => {
    if (!plan.copyFromHomeDir || !plan.copyToHomeDir) return;
    const moved = await moveProviderThread({
      provider,
      threadId: sessionId,
      fromConfigHome: plan.copyFromHomeDir,
      toConfigHome: plan.copyToHomeDir,
      ...(provider === "claude" && summary.sourcePath ? { sourcePath: summary.sourcePath } : {}),
    });
    if (!moved.ok) {
      throw new Error(`Could not copy this session into the chosen ${provider} account: ${moved.message}`);
    }
  };

  /**
   * The route preset id (`route.<…>`) whose private home is `routeHomeId`.
   * A route home is named by a hash of that id and holds no record of it, so
   * the only source is ADE's own launch records: the resume metadata of the
   * tracked terminal that ran there, archived ones included.
   */
  const routePresetIdForHome = (routeHomeId: string | null | undefined): string | null => {
    const wanted = routeHomeId?.trim().toLowerCase();
    if (!wanted) return null;
    for (const session of args.sessionService.list({ limit: null })) {
      const presetId = trackedCliResumePresetId(session.resumeMetadata ?? null);
      if (presetId && isRoutePresetId(presetId) && routeConfigHomeId(presetId) === wanted) return presetId;
    }
    return null;
  };

  /**
   * The stored key a key home belongs to. The home's folder is the key id in
   * lower case (`configHomeSegment` in harnessPresetConfigHomes.ts), but the
   * key store matches ids exactly, so "Work" must be named again from it.
   */
  const storedCredentialId = (provider: ExternalSessionProvider, folderId: string): string => {
    const wanted = folderId.toLowerCase();
    try {
      return listApiCredentials(credentialStoreProviderForHarness(provider))
        .find((credential) => credential.credentialId.toLowerCase() === wanted)?.credentialId ?? folderId;
    } catch (error) {
      args.logger.warn("external_sessions.import_credential_lookup_failed", {
        provider,
        error: error instanceof Error ? error.message : String(error),
      });
      return folderId;
    }
  };

  /**
   * The launch identity of the home a transcript lives in: an account, a saved
   * preset, a stored key, or a route named again from ADE's records. A route
   * nobody recorded keeps only its folder; the import still runs there, on the
   * CLI's own sign-in, and says so in the log.
   */
  const launchIdentityOf = (
    provider: ExternalSessionProvider,
    home: ExternalSessionConfigHome,
  ): ExternalSessionConfigHome => {
    if (home.presetId) return home;
    if (home.credentialId) {
      const credentialId = storedCredentialId(provider, home.credentialId);
      return credentialId === home.credentialId ? home : { ...home, credentialId };
    }
    if (!home.routeHomeId) return home;
    const presetId = routePresetIdForHome(home.routeHomeId);
    if (!presetId) {
      args.logger.warn("external_sessions.import_route_unresolved", { provider, routeHomeId: home.routeHomeId });
      return home;
    }
    return { ...home, presetId };
  };

  /**
   * The environment a preset or API-key home needs besides its folder: the
   * stored key, the proxy endpoint, the model table. Best-effort: a deleted
   * preset or key must not make the import fail — the CLI comes back on its
   * own sign-in, in the same home. A route through ADE's proxy resolves only
   * once the proxy runs, so it is prepared first, as every launch does.
   */
  const presetEnvFor = async (
    provider: ExternalSessionProvider,
    identity: ExternalSessionConfigHome | null,
  ): Promise<TrackedCliPresetLaunch | null> => {
    if (!identity?.presetId && !identity?.credentialId) return null;
    const launchIdentity = {
      provider,
      presetId: identity.presetId ?? null,
      credentialId: identity.credentialId ?? null,
    };
    await prepareHarnessLaunch(launchIdentity).catch((error: unknown) => {
      args.logger.warn("external_sessions.import_preset_prepare_failed", {
        provider,
        error: error instanceof Error ? error.message : String(error),
      });
    });
    try {
      const preset = resolveTrackedCliPreset(provider, launchIdentity)?.preset ?? null;
      if (!preset) {
        args.logger.warn("external_sessions.import_preset_unresolved", {
          provider,
          error: "The preset or API key this session ran on is not available on this machine.",
        });
      }
      return preset;
    } catch (error) {
      args.logger.warn("external_sessions.import_preset_unresolved", {
        provider,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  };

  // An import creates ADE sessions and receipts that the next list must see,
  // so it drops the shared snapshot however it ends.
  const importExternalSession = async (
    importArgs: LaneScopedExternalSessionImportArgs,
  ): Promise<ExternalSessionImportResult> => {
    const report = (outcome: ExternalSessionImportOutcome["outcome"]): void => {
      if (!PROVIDERS.includes(importArgs.provider)) return;
      try {
        args.onImportOutcome?.({ provider: importArgs.provider, target: importArgs.target, mode: importArgs.mode, outcome });
      } catch {
        // Analytics never changes an import's result.
      }
    };
    try {
      const result = await runImport(importArgs);
      report("completed");
      markFeatureFound("import-chats");
      return result;
    } catch (error) {
      report("failed");
      throw error;
    } finally {
      dropListSnapshot();
    }
  };

  const runImport = async (
    importArgs: LaneScopedExternalSessionImportArgs,
  ): Promise<ExternalSessionImportResult> => {
    const provider = importArgs.provider;
    if (!PROVIDERS.includes(provider)) throw new Error(`Unsupported external session provider '${provider}'.`);
    const sessionId = validateExternalSessionId(provider, importArgs.sessionId);
    const laneId = importArgs.laneId.trim();
    const laneCwd = resolveLaneCwd(args.laneService, laneId);
    // Resolved before any discovery work, so an import that cannot run fails
    // before it reads the provider's session store. Binding the importer here is
    // also what lets the branch below use it without asserting it exists.
    const chatImport = importArgs.target === "chat"
      ? (() => {
          if (!args.chatImporter) {
            throw new Error("Chat import unavailable: external chat importer is not configured.");
          }
          return { provider, importer: args.chatImporter };
        })()
      : null;
    const summary = await findExternalSummary(provider, sessionId, laneCwd, laneId);
    if (!summary) {
      throw new Error(`${provider} external session '${sessionId}' was not found or is not resumable.`);
    }
    const sourceCwd = summary?.cwd ?? null;
    // Claude and Codex transcripts are not always under the provider's default
    // home: ADE runs its own CLI on a per-account (or preset / API-key) config
    // home. The transcript only answers `--resume` when the process runs under
    // the home that holds it, so the import carries the account into the launch
    // and into the stored resume metadata, and can move the transcript when the
    // user picks a different account.
    const accountPlan = resolveImportAccountPlan(provider, importArgs.accountId, summary);
    const { accountProvider, requestedAccount, sourceConfigHome } = accountPlan;
    // The same for the other harnesses ADE runs on a home of its own (Droid,
    // Grok, Kimi, Pi): no accounts, only the preset, key or route home.
    const harnessHome = !accountProvider
      && isAdeHarnessHomeProvider(provider)
      && summary.configHome
      && isAdeLaunchConfigHome(summary.configHome)
      ? launchIdentityOf(provider, summary.configHome)
      : null;
    // Only a launch that stays in the source home needs its identity; picking
    // another account runs under that account instead.
    const sourceIdentity = !requestedAccount && sourceConfigHome && isAdeLaunchConfigHome(sourceConfigHome)
      ? launchIdentityOf(provider, sourceConfigHome)
      : sourceConfigHome;
    const enforceLaneScopeCwd = importArgs.enforceLaneScopeCwd?.trim();
    if (enforceLaneScopeCwd) {
      const scopeRoot = realishPath(enforceLaneScopeCwd);
      if (!sourceCwd || !pathContains(scopeRoot, realishPath(sourceCwd))) {
        throw new Error("External session import is not permitted for this lane.");
      }
    }
    // The list answers the droid `--fork` probe without waiting; an import
    // must not be refused because that probe had not finished yet.
    if (provider === "droid" && importArgs.target === "cli" && importArgs.mode === "fork") {
      const forkAvailable = await resolveDroidForkAvailable();
      if (!forkAvailable) {
        throw new Error("The installed droid CLI does not support forking (--fork unavailable) — resume the session in its original folder or update droid.");
      }
      summary.capabilities = capabilitiesFor(provider, summary);
    }
    // Same plan every client renders: an action the dialog would not offer
    // for this lane is refused here too, in the same words.
    const rejection = importRejectionReason(summary, {
      target: importArgs.target,
      mode: importArgs.mode,
      laneId,
    });
    if (rejection) throw new Error(rejection);
    if (
      chatImport
      && provider === "claude"
      && importArgs.mode === "resume"
      && cwdMatches(sourceCwd, laneCwd) !== true
    ) {
      throw new Error("Claude sessions from another folder must be copied into the target lane; continuing the original across folders is not supported.");
    }
    // Everything that can refuse the import has run; only now touch another
    // account's home.
    if (accountProvider) {
      await placeTranscriptInAccount(accountProvider, sessionId, summary, accountPlan);
    }

    if (chatImport) {
      const { importer } = chatImport;
      const result = await importer.importExternalChatSession({
        provider: chatImport.provider,
        externalSessionId: sessionId,
        laneId,
        cwd: sourceCwd,
        fork: importArgs.mode === "fork",
        ...(summary?.title ? { title: summary.title } : {}),
        ...(importArgs.model?.trim() ? { model: importArgs.model.trim() } : {}),
        sourceModel: summary.launch?.model?.trim() || null,
        sourceReasoningEffort: summary.launch?.reasoningEffort?.trim() || null,
        // The chat resumes from its account's home, and the importer reads the
        // source transcript from the home it was discovered in. A session from
        // an account home defaults to that account, not ADE's own default.
        ...(requestedAccount?.id || sourceConfigHome?.instanceId
          ? { instanceId: requestedAccount?.id ?? sourceConfigHome?.instanceId }
          : {}),
        ...(sourceConfigHome?.dir ? { configHome: sourceConfigHome.dir } : {}),
      });
      // A fork import binds the chat to a provider id that did not exist when
      // the user picked the row; both ids have to be marked, or the fork lists
      // back as a fresh session and the original loses its badge.
      const providerTargetId = result.providerTargetId?.trim() || null;
      const forkImport = importArgs.mode === "fork";
      // A replay copy has no provider id until its first turn runs. The copy is
      // ADE's own chat, so only the original needs a receipt: it stays listed,
      // with the "copied before" hint.
      const replayCopy = forkImport
        && (!providerTargetId || providerTargetId === sessionId)
        && provider !== "claude"
        && provider !== "codex";
      if (replayCopy) {
        importedStore.record({
          provider,
          externalId: sessionId,
          targetId: null,
          kind: "chat",
          adeSessionId: result.chatSessionId,
          mode: "fork",
        });
      } else if (forkImport && (!providerTargetId || providerTargetId === sessionId)) {
        // A fork always mints a new provider id; without it the copy cannot be
        // marked ADE-created, and a source-only receipt would claim this import
        // is accounted for while the copy lists back as a fresh session. Leave
        // both rows unmarked and say why — the chat itself is already imported.
        args.logger.warn("external_sessions.chat_fork_target_unknown", {
          provider,
          sessionId,
          adeSessionId: result.chatSessionId,
        });
      } else {
        importedStore.record({
          provider,
          externalId: sessionId,
          targetId: providerTargetId && providerTargetId !== sessionId ? providerTargetId : null,
          kind: "chat",
          adeSessionId: result.chatSessionId,
          mode: forkImport ? "fork" : "continue",
        });
      }
      return {
        kind: "chat",
        chatSessionId: result.chatSessionId,
        laneId,
        chatSummary: result.chatSummary,
      };
    }

    if (provider === "cursor" && importArgs.mode === "fork") {
      throw new Error("Cursor external sessions do not support fork import.");
    }

    let runCwd = laneCwd;
    let launchTargetId = sessionId;
    let metadataTargetId: string | null = sessionId;
    let transplantedClaude = false;

    if (importArgs.mode === "resume") {
      if (provider !== "codex" && !summary.capabilities.resumeInPlace) {
        throw new Error(`${provider} session '${sessionId}' cannot be resumed because its original folder is unavailable.`);
      }
      if (provider === "codex") {
        runCwd = laneCwd;
      } else {
        if (!sourceCwd) throw new Error(`${provider} session '${sessionId}' has no recoverable cwd and cannot be resumed in place.`);
        runCwd = sourceCwd;
      }
    } else {
      const canFork = provider === "droid" ? await resolveDroidForkAvailable() : summary.capabilities.fork;
      if (!canFork) {
        throw new Error(provider === "droid"
          ? "The installed droid CLI does not support forking (--fork unavailable) — resume the session in its original folder or update droid."
          : `${provider} sessions do not support fork import.`);
      }
      if (provider === "claude") {
        if (!sourceCwd) throw new Error("Claude fork import requires the source session cwd.");
        // Same folder under a different spelling must take the cheap in-place
        // `--fork-session`, not the transplant: transplanting duplicates the
        // whole transcript under a fresh uuid, and a case-sensitive `===` would
        // trigger that on Windows any time the CLI recorded `c:\...` for a lane
        // ADE spells `C:\...`.
        if (!pathsEqual(realishPath(sourceCwd), realishPath(laneCwd))) {
          const transplant = await transplantClaudeSession({
            sessionId,
            sourceCwd,
            targetCwd: laneCwd,
            fork: true,
            configDir: accountPlan.targetConfigHome ?? claudeConfigDir({ env: args.env, homeDir: args.homeDir }),
          });
          launchTargetId = transplant.newSessionId;
          metadataTargetId = transplant.newSessionId;
          transplantedClaude = true;
          runCwd = laneCwd;
        } else {
          metadataTargetId = null;
          runCwd = sourceCwd;
        }
      } else if (provider === "droid" || provider === "codex") {
        metadataTargetId = null;
        runCwd = laneCwd;
      } else if (provider === "opencode" || provider === "pi" || provider === "qwen" || provider === "grok") {
        // These CLIs key a session to the folder it ran in, so the copy is
        // made and run there — a subfolder of the home lane, or the original
        // folder of a session no live lane owns. The policy guard above has
        // already refused a copy into any other lane.
        const label = { opencode: "OpenCode", pi: "Pi", qwen: "Qwen", grok: "Grok" }[provider];
        if (!sourceCwd) throw new Error(`${label} fork import requires the source session cwd.`);
        metadataTargetId = null;
        runCwd = sourceCwd;
      }
    }

    // An explicit permission mode replaces the discovered codex permission
    // triple wholesale; keeping half of each would launch a mix the user never
    // chose. Normalized once so a blank string arriving over IPC counts as "no
    // explicit mode" for both decisions rather than discarding the discovered
    // triple and then falling back to defaults anyway.
    const requestedPermissionMode = importArgs.permissionMode?.trim() || null;
    const preserveDiscoveredCodexPermissions = provider === "codex" && requestedPermissionMode == null;
    const overrides: LaunchOverrides = {
      model: importArgs.model?.trim() || summary.launch?.model?.trim() || null,
      reasoningEffort: importArgs.reasoningEffort?.trim()
        || summary.launch?.reasoningEffort?.trim()
        || null,
      fastMode: typeof importArgs.fastMode === "boolean"
        ? importArgs.fastMode
        : summary.launch?.fastMode ?? summary.launch?.codexFastMode ?? null,
      permissionMode: (requestedPermissionMode
        || summary.launch?.permissionMode?.trim()
        || null) as TerminalResumeMetadata["launch"]["permissionMode"],
      codexApprovalPolicy: preserveDiscoveredCodexPermissions
        ? summary.launch?.codexApprovalPolicy ?? null
        : null,
      codexSandbox: preserveDiscoveredCodexPermissions
        ? summary.launch?.codexSandbox ?? null
        : null,
      codexConfigSource: preserveDiscoveredCodexPermissions
        ? summary.launch?.codexConfigSource ?? null
        : null,
    };
    const metadata = metadataForImport({
      provider,
      targetId: metadataTargetId,
      originalTargetId: sessionId,
      mode: importArgs.mode,
      overrides,
      ...(accountPlan.launchConfigHome
        ? {
            launchIdentity: requestedAccount
              ? { dir: accountPlan.launchConfigHome, instanceId: requestedAccount.id }
              : sourceIdentity,
          }
        : harnessHome
          ? { launchIdentity: harnessHome }
          : {}),
    });
    // Kept as a named const rather than inlined into buildTrackedCliResumeCommand:
    // the Windows launch path below needs to know whether this was a resume, so it
    // can recover argv instead of typing a POSIX line into PowerShell.
    // `npx` MCP servers without npm's launcher, for the Claude or Codex this
    // import starts (it runs on the machine's own login).
    const userMcp = await resolveTrackedCliUserMcp({ provider, cwd: runCwd, projectRoot: args.projectRoot });
    const resumeOverrides = importArgs.mode === "resume"
      ? {
          ...overrides,
          ...(provider === "codex" ? { codexComputerUse: await resolveCodexComputerUseMcpConfig() } : {}),
          ...(userMcp ? { userMcp } : {}),
        }
      : null;
    const startupCommand = resumeOverrides
      ? buildTrackedCliResumeCommand(metadata, resumeOverrides)
      : await forkCommandFor({
          provider,
          metadata,
          targetId: launchTargetId,
          overrides: userMcp ? { ...overrides, userMcp } : overrides,
          transplantedClaude,
        });

    // `startupCommand` is the canonical POSIX rendering — what gets persisted and
    // shown. What actually launches has to be argv, because the Windows PTY lands
    // in a shell that does not read POSIX quoting. Droid's resume line is the one
    // shape that is genuinely a shell script rather than a command, so take the
    // platform-aware structured launch when one exists and recover argv from the
    // canonical line otherwise.
    const structuredResumeLaunch = resumeOverrides
      ? buildTrackedCliResumeLaunchCommand(metadata, resumeOverrides, { platform: process.platform })
      : null;
    const launchFields = structuredResumeLaunch?.command
      ? {
          command: structuredResumeLaunch.command,
          args: structuredResumeLaunch.args,
          ...(structuredResumeLaunch.env ? { env: structuredResumeLaunch.env } : {}),
        }
      : directShellLaunchForCommandLine(startupCommand);
    // A preset or API-key home is only usable with the environment that goes
    // with it (a stored key or proxy is passed in env, never written to the
    // home). When the launch stays in that source home, re-resolve it here;
    // an account home needs no preset env of its own.
    const sourcePreset = accountProvider
      ? (sourceIdentity
          && accountPlan.targetConfigHome
          && pathsEqual(accountPlan.targetConfigHome, sourceIdentity.dir)
          ? await presetEnvFor(accountProvider, sourceIdentity)
          : null)
      : await presetEnvFor(provider, harnessHome);
    // The account's home outranks any inherited env: this terminal exists to
    // resume a transcript that lives there. The preset's own env names the
    // same home and comes last, as on every other launch path.
    const launchEnv: Record<string, string> = {
      ...(launchFields.env ?? {}),
      ...(accountPlan.launchConfigHome && accountProvider
        ? { [PROVIDER_INSTANCE_ENV_KEY[accountProvider]]: accountPlan.launchConfigHome }
        : {}),
      ...(harnessHome && isAdeHarnessHomeProvider(provider)
        ? { [ADE_HARNESS_HOME_ENV_KEY[provider]]: harnessHome.dir }
        : {}),
      ...harnessPresetLaunchEnv(sourcePreset),
    };

    const ptyArgs: PtyCreateArgs = {
      laneId,
      cwd: runCwd,
      // Only a genuinely different folder is "external". A spelling difference
      // is not one, and claiming otherwise loosens a lane containment guard for
      // no reason.
      allowExternalCwd: !pathsEqual(realishPath(runCwd), realishPath(laneCwd)),
      cols: 120,
      rows: 36,
      title: summary?.title ?? `${provider} ${importArgs.mode} ${sessionId.slice(0, 8)}`,
      tracked: true,
      toolType: toolTypeForProvider(provider),
      startupCommand,
      resumeMetadata: metadata,
      ...launchFields,
      ...(Object.keys(launchEnv).length ? { env: launchEnv } : {}),
      // A resumed Droid's settings, as data: the PTY host adds DAEX's MCP
      // servers to them. A copy (`droid --fork`) writes none.
      ...(structuredResumeLaunch?.droidSettings ? { droidSettings: structuredResumeLaunch.droidSettings } : {}),
    };

    const created = await args.ptyService.create(ptyArgs);
    importedStore.record({
      provider,
      externalId: sessionId,
      // Only a Claude transplant produces a new provider id ADE knows here; a
      // Codex/Droid CLI fork mints its id inside the launched process.
      targetId: launchTargetId !== sessionId ? launchTargetId : null,
      kind: "cli",
      adeSessionId: created.sessionId,
      mode: importArgs.mode === "fork" ? "fork" : "continue",
    });
    args.logger.info?.("external_sessions.imported_cli", {
      provider,
      sessionId,
      laneId,
      mode: importArgs.mode,
      ptyId: created.ptyId,
      adeSessionId: created.sessionId,
    });
    const session = args.sessionService.get?.(created.sessionId) ?? undefined;
    return {
      kind: "cli",
      sessionId: created.sessionId,
      ptyId: created.ptyId,
      laneId,
      ...(session ? { session } : {}),
    };
  };

  /** Reads the provider's own store; `maxEvents` shrinks the page (the phone asks for fewer). */
  const getDetail = (
    detailArgs: ExternalSessionDetailArgs,
    options: { maxEvents?: number } = {},
  ): Promise<ExternalSessionDetail> => loadExternalSessionDetail(detailArgs, {
    ...options,
    ...(args.homeDir ? { homeDir: args.homeDir } : {}),
    ...(args.env ? { env: args.env } : {}),
  });

  return {
    list,
    importExternalSession,
    import: importExternalSession,
    getDetail,
  };
}

export type ExternalSessionsService = ReturnType<typeof createExternalSessionsService>;
