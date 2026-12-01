import fs from "node:fs";
import { applyDaexEnvAliases, withDaexEnvAliases } from "../../../shared/envAliases";
import { AdeExpectedError, markExpected } from "../../../shared/expectedError";
import { cloudMacCliGuidance } from "../adeCloud/cloudComputerRules";
import { isChatToolType } from "../../../shared/sessionSpawnNesting";
import { summarizeBackgroundWork } from "../../../shared/sessionCanonicalState";
import { readProcChildren, readPtyForeground, type ProcChildren } from "./procForeground";
import { agentCliInterruptKeys, isAgentCliInterruptWrite } from "./agentCliKeys";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFile, spawnSync } from "node:child_process";
import type { IPty, IWindowsPtyForkOptions } from "node-pty";
import type * as ptyNs from "node-pty";
import * as HeadlessXterm from "@xterm/headless";
import type { IBufferCell } from "@xterm/headless";
import * as XtermSerialize from "@xterm/addon-serialize";
import type { Logger } from "../logging/logger";
import type { JevService } from "../jev/jevService";
import type { createLaneService } from "../lanes/laneService";
import { resolveLaneLaunchContext } from "../lanes/laneLaunchContext";
import type { createSessionService } from "../sessions/sessionService";
import { writeCarriesTypedInput, type AgentShellRelaunchScope, type AgentShellRetireReason } from "../sessions/agentShellCleanup";
import { writeIsTerminalReport } from "../../../shared/terminalReports";
import type { ProcessRegistryService } from "../runtime/processRegistryService";
import type { createAiIntegrationService } from "../ai/aiIntegrationService";
import type { createProjectConfigService } from "../config/projectConfigService";
import type { DiskPressureMonitor } from "../storage/diskPressure";
import { readHistoryFileSync, reinflateHistoryFile } from "../storage/historyCompression";
import {
  resolveCodexComputerUseMcpConfig,
  type CodexComputerUseMcpConfig,
} from "../../utils/codexComputerUse";
import {
  resolveTrackedCliUserMcp,
  syncAntigravityTerminalMcp,
  syncLaneTerminalMcp,
  writeCursorMcpPlugin,
  openCodeTerminalMcpServers,
  trackedCliTakesMcpServers,
  writeDroidLaunchSettingsWithMcp,
  writePiMcpExtension,
} from "../mcp/trackedCliUserMcp";
import { runGit } from "../git/git";
import { signalProcessGroup } from "../shared/utils";
import { attachOpenCodeTerminal, listAdeOpenCodeSessions } from "../opencode/openCodeTerminal";
import { isAdeFreeModelId } from "../../../shared/adeFreeModels";
import { ADE_FREE_MODELS_CHAT_ONLY_MESSAGE } from "../freeModels/adeFreeModelsLaunch";
import type { OpenCodeServerLease } from "../opencode/openCodeServer";
import { SESSION_ACTIVITY_SESSION_ID_ENV } from "../../../shared/sessionActivity";
import {
  acquirePiSessionLease,
  piSessionCreationLeaseTarget,
  piSessionLeaseIsHeld,
  type PiSessionLease,
} from "../chat/piSessionLease";
import {
  piSessionCouldBelongToTerminal,
  piSessionIsAdoptableByTerminal,
  recordPiSessionOwner,
} from "../chat/piSessionOwnership";
import {
  listPiSessionFilesForCwd,
  piSessionHeaderMatchesCwd,
  piSessionRootForEnvironment,
  repositoryOverridesPiSessionDir,
  resolvePiSessionFile,
} from "../chat/piSessionStore";
import {
  killWindowsProcessTreeAsync,
  resolveCliSpawnInvocation,
  shouldUseWindowsCmdWrapper,
  windowsCommandLineOverLimitMessage,
  windowsPowerShellCommand,
  windowsTaskkillInvocation,
} from "../shared/processExecution";
import { pathKey, pathsEqual } from "../shared/pathCompare";
import { stripHostRuntimeEnv, withAdeTerminalIdentityEnv } from "../shared/hostRuntimeEnv";
import type { TerminalShellPreferenceStore } from "./terminalShells";
import type { TerminalShellSettings } from "../../../shared/types/terminalShells";
import { detectDevServersInChunk, devServerRegistry } from "../devServers/devServerRegistry";
import { noteSessionInputOrigin } from "../chat/sessionInputOrigins";
import { buildCliHelperModelCandidates, hasModelControlMarkup, isNamingMetaReply } from "../chat/sessionNaming";
import { tidyGeneratedTitle } from "../../../shared/titleDelimiters";
import type { ResourceAttributionRoot, ResourceAttributionRootKind } from "./resourceUsageSampling";
import { isPtyOutputHeld, onPtyOutputHoldChange } from "./ptyOutputFlowControl";
import { noteLiveTurn, plannedStopRecordedFor, registerPlannedStopCliSource } from "../runtime/liveTurnProjects";
import { trackedCliReopensAfterRestart } from "../../../shared/cliChildSession";
import { CLI_NOT_REOPENED_NOTICE, isCliRestartMessage } from "../../../shared/chatAutoResume";
import { createCliTurnRecorder, recordCliSessionsToReopen, resetCliCrashReopenCount, type CliReopenEntry } from "./cliReopenAfterRestart";
import { ensureNodePtySpawnHelperExecutable } from "./nodePtySpawnHelper";
import { CODEX_LARGE_PASTE_CHARS, codexComposerPasteState } from "./codexPasteSubmit";
import { remoteWorkLaneIdFor } from "../remoteWork/remoteWorkCopyService";
import { parseForeignCallerSessionId } from "../../../shared/runtimeClientNames";
import {
  augmentProcessPathWithShellAndKnownCliDirs,
  getPathEnvValue,
  setPathEnvValue,
} from "../ai/cliExecutableResolver";
import type {
  PtyDataEvent,
  PtyExitEvent,
  PtyCreateArgs,
  PtyCreateResult,
  PtyDisposeResult,
  PtyResumeSessionArgs,
  PtyResumeSessionResult,
  PtyRestartAgentCliArgs,
  PtyRestartAgentCliResult,
  PtyReleaseSignInHoldArgs,
  PtyReleaseSignInHoldResult,
  TerminalSignInNeed,
  AgentCliInterruptResult,
  PtySendToSessionArgs,
  PtySendToSessionResult,
  ChatTerminalActiveForChatArgs,
  ChatTerminalListArgs,
  ChatTerminalReadArgs,
  ChatTerminalReadResult,
  ChatTerminalReattachArgs,
  ChatTerminalReattachResult,
  ChatTerminalResizeArgs,
  ChatTerminalSession,
  ChatTerminalSignalArgs,
  ChatTerminalWriteArgs,
  ChatTerminalPreviewArgs,
  ChatTerminalPreviewResult,
  TerminalScreenSnapshot,
  TerminalSerializedSnapshot,
  TerminalSnapshotCell,
  TerminalSnapshotRow,
  TerminalResumeMetadata,
  TerminalResumeProvider,
  TerminalRuntimeState,
  TerminalSessionStatus,
  TerminalSessionSummary,
  TerminalToolType,
} from "../../../shared/types";
import {
  isTrackedAgentCliToolType,
  PTY_SEND_PRE_DELIVERY_ERROR_CODE,
} from "../../../shared/types";
import { isProviderSlashCommandInput } from "../../../shared/chatSlashCommands";
import type { JevAnswer } from "../../../shared/types/jev";
import {
  claudeAccountPromptCacheEnv,
  providerInstanceEnvPatch,
  resolveProviderInstanceForLaunch,
} from "../../../../../ade-cli/src/services/providerInstances/providerInstanceStore";
import {
  buildTrackedCliSessionActivityGuidance,
  buildTrackedCliLaunchCommand,
  buildTrackedCliResumeLaunchCommand,
  claudeArgsResumeExistingSession,
  claudeInvocationInCommandLine,
  isClaudeBinaryCommand,
  isLaunchProfile,
  isPreassignedSessionIdProvider,
  isProviderBinaryCommand,
  preassignedSessionIdArgs,
  preassignedSessionIdInArgs,
  providerArgsResumeExistingSession,
  providerInvocationInCommandLine,
  withPreassignedSessionIdInCommandLine,
  type PreassignedSessionIdProvider,
  sanitizeTrackedCliPromptSeed,
  shellCommandLineArgIndex,
  trackedCliResumeCredentialId,
  trackedCliResumeInstanceId,
  trackedCliResumePresetId,
  trackedCliResumeRouteHomeId,
  trackedCliTitleFromPromptSeed,
  type ProviderInstanceLaunchTarget,
  type TrackedCliLaunchCommand,
  type TrackedCliPresetLaunch,
  type TrackedCliUserMcp,
  type WindowsShellLaunchMode,
  agentCliReadsFreePrompt,
  LAUNCH_PROFILE_TITLE,
  LAUNCH_PROFILE_TOOL_TYPE,
  launchProfileForTerminalSession,
  withClaudePluginInCommandLine,
  withClaudeSessionIdInCommandLine,
  withClaudeSettingsInCommandLine,
  withCodexNoAltScreen,
  withPowerShellProviderCommand,
  withProviderCommandWord,
  missingCliFolderTrustArgs,
  missingCliFlagValueArgs,
  droidLaunchLineSettings,
  withArgsAfterProviderCommandWord,
  quotePowerShellArg,
  resolveWindowsShellLaunchFields,
  resolveWindowsShellKind,
  CODEX_DEVELOPER_INSTRUCTIONS_KEY,
  isCodexDeveloperInstructionsArg,
} from "../../../shared/cliLaunch";
import { buildAdeRuntimeSocketEnv } from "../../../shared/adeCliGuidance";
import { resolveTrackedCliPreset } from "../chat/harnessPresetLaunch";
import { prepareHarnessLaunch } from "../chat/harnessLaunchPrepare";
import {
  cmdLineCannotCarryArg,
  commandArrayToLine,
  commandArrayToWindowsShellLine,
  quoteShellArg,
  resolveCanonicalCommandLineLaunch,
} from "../../../shared/shell";
import { claudeProjectSlugForCwd } from "../externalSessions/discoveryUtils";
import { discoverPiSessions } from "../externalSessions/discoverPi";
import { cursorCliChatIdsCreatedBetween } from "../externalSessions/discoverCursor";
import { droidProjectSlugForCwd } from "../externalSessions/discoverDroid";
import { readKimiWorkspaceRoots } from "../externalSessions/discoverKimi";
import { adeHarnessConfigHomes, providerConfigHomeDirs, routeHomeLaunchEnv } from "../externalSessions/adeConfigHomes";
import { resolveClaudeSdkTranscriptPath } from "../chat/claudeThinkingTranscriptRepair";
import {
  captureProviderSessionFromPidTree,
  PROVIDER_SESSION_HANDLE_CAPTURE_DELAYS_MS,
} from "../externalSessions/providerSessionHandles";
import { claudeAgentSkillPluginRoots } from "../skills/agentSkillRuntimeService";
import { cliNativeSkillLaunch, isCliNativeSkillProvider } from "./cliNativeSkills";
import {
  createCliHookHttpServer,
  reuseCopilotCustomInstructions,
  writeCopilotCustomInstructions,
  writeCopilotTurnHookPlugin,
  type CliHookReport,
} from "./cliHookHttpServer";
import { stripAnsi } from "../../../shared/ansiStrip";
import { parseClaudeGoalCommand } from "../../../shared/chatGoals";
import {
  buildCliStatusRequest,
  classifyCliStatus,
  CLI_STATUS_QUESTIONS,
  cliStatusScreenTextFromOutputTail,
} from "./cliStatusInspector";
import {
  applyCliSubagentChange,
  buildClaudeTurnHookSettings,
  claudeHookSubagentChange,
  createCliSubagentTracker,
  CLI_SUBAGENT_LIVE_MAX_AGE_MS,
  oldestCountedCliSubagentStart,
  pruneCliSubagentsSince,
  type CliSubagentTracker,
  claudeHookGoalChange,
  claudeHookTranscriptGoal,
  sameCliGoalCondition,
  reduceCliGoal,
  type CliGoalHookChange,
  type CliGoalState,
  claudeHookTurnSignal,
  copilotHookSubagentChange,
  copilotHookTurnSignalFor,
  cliTurnQuietEndAllowed,
  isHookCliTurnSource,
  cliTurnHooksOverdue,
  CLI_TURN_HOOK_COMMAND,
  CLI_TURN_HOOK_SOCKET_ENV,
  codexOscTurnSignal,
  antigravityOscTurnSignal,
  vendorOscTurnSignal,
  VENDOR_OSC_TURN_CLIS,
  OSC_7501_PROBE_REPLY,
  createCliTurnState,
  CLI_TURN_HOOK_TOKEN_ENV,
  isExactCliTurnSource,
  mergeClaudeHookSettings,
  noteCliTurnSubmit,
  openCodeEventReplyText,
  openCodeEventTurnSignal,
  openCodeEventGoal,
  openCodeGoalState,
  OPENCODE_GOAL_RPC_ID,
  agentCliSubtitleLine,
  claudeHookSubtitle,
  buildCodexReplyHookConfigArgs,
  codexHookReplyIsStale,
  hasVendorFirstRunPrompts,
  vendorFirstRunPromptOnScreen,
  codexHookTrustPreimage,
  codexReplyHookCommand,
  parseInlineClaudeSettings,
  reduceCliTurn,
  runtimeStateForCliTurnPhase,
  withClaudeTurnHookArgs,
  type CliTurnPhase,
  type CliTurnSignal,
  type CliTurnSource,
  type CliTurnState,
  type CliTurnTransition,
  type TrackedCliTurnEndedEvent,
  type TrackedCliTurnStartedEvent,
} from "./cliTurnSignals";
import { CLAUDE_LANES_NOT_WORKTREES_PROMPT, claudeCliMachineSettings, mergeClaudeLaunchSettings } from "../chat/claudeMachineLaunch";
import { readProviderMachineSettings } from "../ai/providerMachineSettings";
import { summarizeTerminalSession } from "../../utils/sessionSummary";
import { isSelfHostedModelRef, openCodeCliModelRef } from "../chat/selfHostedModel";
import { derivePreviewFromChunk, type PreviewCursorState } from "../../utils/terminalPreview";
import { claudeConfigHome, codexConfigHome, copilotConfigHome, factoryConfigHome, grokConfigHome, kimiCodeConfigHome } from "../shared/providerConfigHomes";
import { checkKimiWindowsPrerequisites } from "../ai/acpExecutables";
import {
  PINNED_CLI_PROVIDERS,
  pinnedCliBinaries,
  pinnedCliDownloadingLine,
  pinnedCliEnv,
  pinnedCliProviderForToolType,
  pinnedProviderCliState,
  requirePinnedProviderCli,
  type PinnedCliProvider,
  type PinnedProviderCli,
} from "./pinnedProviderCli";
import { listDevinSessionCandidates, readDevinLastAssistantMessage, selectDevinLaunchSession, selectDevinSoleSession } from "./devinSessionCapture";
import { copilotLastReplyFromEvents, copilotPermissionStateFromEvents, readCopilotEventsTail } from "./copilotSessionState";
import { providerDisplayLabel } from "../../../shared/pendingInputLabels";
import { antigravityCredentialEnv, readAntigravitySettings } from "../ai/antigravityAuth";
import {
  antigravityConversationFile,
  findAntigravityTerminalConversation,
  readAntigravityLastReply,
} from "../chat/acpHost/acpDialects/antigravitySessionLog";
import { ensureCliFolderTrust } from "./cliFolderTrust";
import { readCliLaunchSignIn, signedOutScreenIn, SIGN_IN_REFUSALS, SIGNED_OUT_SCREENS } from "./cliSignInGate";
import { reportProviderRuntimeAuthFailure } from "../ai/providerRuntimeHealth";
import { isDefaultProviderInstanceId } from "../../../shared/types/providerInstances";
import { holdToolInstalls } from "../../../../../ade-cli/src/services/tools/inUse";
import { museCredentialEnv } from "../ai/museAuth";
import { withClaudePassEnv } from "../claudePass/claudePassLaunch";
import { claudeCodeRefusesBypassHere, claudeRootRuleApplies, rootFullAccessAllowed } from "../chat/claudeRootFullAccess";
import { withCopilotCarriedEnv } from "../providerLogins/providerLoginCopilotEnv";
import { awaitCliProviderLogin } from "../providerLogins/providerLoginHooks";
import { findMuseSessionForCwd } from "../externalSessions/discoverMuse";
import {
  buildTrackedCliResumeCommand,
  defaultResumeCommandForTool,
  extractResumeCommandFromOutput,
  normalizeResumeCommand,
  parseTrackedCliLaunchConfig,
  parseTrackedCliResumeCommand,
  agentCliStateFromChunk,
  providerFromTool,
  runtimeStateFromOsc133Chunk,
  sanitizeResumeTargetId,
} from "../../utils/terminalSessionSignals";
import { BRAND } from "../../../shared/brand";
import { qwenExecutionSandboxRefusal } from "../../../shared/chatErrorPresentation";
import { ADE_DIR_NAMES, resolveProjectAdeDir } from "../../../shared/adeDirNames";

type HeadlessXtermModule = typeof HeadlessXterm;
type XtermSerializeModule = typeof XtermSerialize;

const headlessXtermModule = ((HeadlessXterm as unknown as { default?: HeadlessXtermModule }).default
  ?? HeadlessXterm) as HeadlessXtermModule;
const xtermSerializeModule = ((XtermSerialize as unknown as { default?: XtermSerializeModule }).default
  ?? XtermSerialize) as XtermSerializeModule;
const { Terminal: HeadlessTerminal } = headlessXtermModule;
const { SerializeAddon } = xtermSerializeModule;

/** Delay before auto-generating a title from CLI output; keep in sync with tests. */
export const PTY_AI_TITLE_DEBOUNCE_MS = 6000;
export const PTY_AI_TITLE_TIMEOUT_MS = 60_000;
// Delay before the early CLI title pass so a slice of session output exists to
// summarize (seed + transcript). The deterministic name shows until then.
export const EARLY_CLI_AI_TITLE_DELAY_MS = 5_000;
const MAX_STARTUP_COMMAND_DELAY_MS = 1000;
/** What Copilot CLI prints when Ctrl-C stops its turn (1.0.117). */
const COPILOT_CANCEL_NOTICE = "Operation cancelled by user";
/** How long after a Copilot turn's end its cancel notice still marks that turn stopped. */
const COPILOT_CANCEL_NOTICE_LATE_MS = 3_000;

function normalizeStartupCommandDelayMs(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.min(MAX_STARTUP_COMMAND_DELAY_MS, Math.floor(value)))
    : 0;
}

export function materializeRuntimeCliLaunch(
  runtimeCliLaunch: NonNullable<PtyCreateArgs["runtimeCliLaunch"]>,
  laneWorktreePath: string,
  options: {
    sessionActivityReportingEnabled?: boolean;
    userMcp?: TrackedCliUserMcp | null;
    spawnLineage?: PtyCreateArgs["spawnLineage"];
  } = {},
): TrackedCliLaunchCommand {
  const provider = String(runtimeCliLaunch.provider);
  if (!isLaunchProfile(provider) || provider === "shell") {
    throw new Error(`Unsupported runtime CLI launch provider '${provider}'.`);
  }
  // Every CLI that accepts a caller-chosen id for a new session gets one, so
  // the resume target is known before the process starts.
  const sessionId = runtimeCliLaunch.sessionId?.trim()
    || (provider === "claude" || isPreassignedSessionIdProvider(provider) ? randomUUID() : undefined);
  const instance = resolveProviderInstanceForLaunch(provider, runtimeCliLaunch.instanceId);
  // The CLI gate is locked here as well as at the chat seam: this is the path a
  // remote runtime materializes, and a gated harness must launch natively there
  // too rather than inheriting a half-applied preset environment.
  const trackedPreset = resolveTrackedCliPreset(provider, {
    presetId: runtimeCliLaunch.presetId ?? null,
    credentialId: runtimeCliLaunch.credentialId ?? null,
  });
  return buildTrackedCliLaunchCommand({
    ...runtimeCliLaunch,
    provider,
    laneWorktreePath,
    ...(sessionId ? { sessionId } : {}),
    ...(instance ? { instance } : {}),
    ...(trackedPreset?.preset
      ? {
        preset: trackedPreset.preset,
        ...(trackedPreset.model ? { model: trackedPreset.model } : {}),
      }
      : {}),
    sessionActivityReportingEnabled: options.sessionActivityReportingEnabled,
    ...(options.userMcp ? { userMcp: options.userMcp } : {}),
    ...(options.spawnLineage ? { spawnLineage: options.spawnLineage } : {}),
    machineGuidance: cloudMacCliGuidance(),
  });
}

/**
 * Every agent CLI's terminal (all 13 launch profiles): its title comes from the
 * first prompt the person submitted, never from its startup screen. A TUI's
 * screen is its own chrome (Grok's header, Copilot's "GitHub Sessions, Issues,
 * Pull Requests" tab bar), so a title read from it names the vendor's UI.
 */
const CLI_USER_TITLE_TOOL_TYPES = new Set<TerminalToolType>(
  Object.values(LAUNCH_PROFILE_TOOL_TYPE).filter((tool) => tool !== "shell"),
);

/**
 * The CLIs whose own window title (OSC 0/2) is the conversation's: Claude
 * Code's session summary, Codex's thread name and the like. Grok's is its
 * status line (spinner, activity, "grok"), so the others keep their prompt
 * title instead. OpenCode's TUI title ran the prompt and the reply together
 * ("Reply with only the word pineapple. Pineapple"), so it keeps the person's
 * prompt too.
 */
const CLI_RUNTIME_WINDOW_TITLE_TOOL_TYPES = new Set<TerminalToolType>(["claude", "codex", "cursor-cli", "droid", "pi", "muse"]);

function shouldScheduleOutputSnippetTitle(tool: TerminalToolType | null): boolean {
  if (!tool || tool === "shell") return false;
  return !CLI_USER_TITLE_TOOL_TYPES.has(tool);
}

const CLI_USER_TITLE_SEED_MIN_LEN = 3;
const CODEX_THREAD_NAME_SCAN_BYTES = 512 * 1024;
const CLAUDE_TITLE_SCAN_BYTES = 512 * 1024;
const CLAUDE_STORAGE_MATCH_START_SKEW_MS = 1_000;
/** A resumed PTY that exits nonzero within this window never actually launched. */
const RESUME_LAUNCH_FAILURE_WINDOW_MS = 5_000;
// Live capture itself stops after 60 seconds. Ninety seconds covers Codex CLI
// startup plus modest write/timestamp skew without admitting unrelated launches
// several minutes later; storage backfill keeps its wider historical window.
const CODEX_LIVE_CAPTURE_MAX_START_DELTA_MS = 90_000;
// ADE's delivered text lands after session_meta plus any restored context, so
// the ownership scan reaches well past the first few KB while staying bounded.
const CODEX_OWNERSHIP_NEEDLE_SCAN_BYTES = 160 * 1024;
/** Shorter slices are not distinctive enough to prove a rollout is ours. */
const CODEX_OWNERSHIP_NEEDLE_MIN_LEN = 24;
// The needle is the whole delivered prompt, not a short head slice: two
// launches whose prompts share a long prefix and diverge later are only told
// apart by a needle that reaches past the shared part. The cap keeps the
// `includes()` scan bounded for pasted-in prompts of arbitrary length.
const CODEX_OWNERSHIP_NEEDLE_MAX_LEN = 2_000;
/**
 * Codex copies this env var verbatim into `session_meta.payload.originator`
 * (checked against codex-cli 0.146.0 for both the `source: "cli"` TUI launches
 * ADE makes and `codex exec`). It is the one per-launch channel ADE controls
 * that reaches the rollout without adding a single token to the conversation
 * the model sees, so it — not the prompt text — is the primary ownership proof.
 */
const CODEX_ORIGINATOR_OVERRIDE_ENV = "CODEX_INTERNAL_ORIGINATOR_OVERRIDE";
/**
 * Prefixed `ade` so usage attribution keeps counting these launches as
 * ADE-originated, and deliberately not the bare `ade_desktop` the app-server
 * client reports, which other services match exactly.
 */
const CODEX_LAUNCH_ORIGINATOR_PREFIX = "ade_pty_";
const CLAUDE_STORAGE_MATCH_END_SKEW_MS = 5_000;
const PTY_DATA_BATCH_INTERVAL_MS = 50;
// Echo latency is dominated by the data batch window. After a user keystroke
// the very next flush races the user's perception, so batch on a much shorter
// window for a brief period following any write to the PTY.
const PTY_DATA_INTERACTIVE_BATCH_INTERVAL_MS = 8;
const PTY_DATA_INTERACTIVE_WINDOW_MS = 1_000;
const PTY_DATA_BATCH_MAX_CHARS = 64 * 1024;
const PTY_DATA_SUMMARY_INTERVAL_MS = 10_000;
const PTY_LIVE_SESSION_RESYNC_INTERVAL_MS = 1_000;
const DEFAULT_TERMINAL_READ_MAX_BYTES = 220_000;
const LIVE_TRANSCRIPT_TAIL_BUFFER_CHARS = 2_000_000;
// The live tail may overshoot its cap by this much before it is cut back.
// Cutting on every chunk copied the whole 2M-char tail per PTY read, which
// pinned the brain at ~100% CPU under an output flood and stalled every other
// request for tens of seconds. Readers go through `readRecentOutputTail`, so
// they still never see more than the cap.
const LIVE_TRANSCRIPT_TAIL_TRIM_SLACK_CHARS = 500_000;
// How often a running terminal's on-disk snapshot catches up with its output.
// Every live reader (terminal preview, screen hydrate) serializes the live
// mirror or flushes first, and exit and dispose flush, so this cadence only
// bounds how stale the file is if the brain dies. Each write serializes the
// whole scrollback, so keep it slow.
const TERMINAL_SNAPSHOT_DEBOUNCE_MS = 5_000;
const TERMINAL_SNAPSHOT_SCROLLBACK = 2_000;
const TERMINAL_SNAPSHOT_TRANSCRIPT_FALLBACK_BYTES = 220_000;
const PTY_SEND_DEFAULT_COLS = 100;
const PTY_SEND_DEFAULT_ROWS = 30;
const AGENT_CLI_INPUT_CLEAR_TO_END_KEY = "\x05";
/**
 * The End key. Copilot 1.0.117 opens its "Where should this session run?"
 * picker on Ctrl-E in an empty composer before the first message, and the
 * picker swallows the text typed after it.
 */
const COPILOT_CLI_INPUT_END_KEY = "\x1b[F";
const AGENT_CLI_INPUT_CLEAR_TO_START_KEY = "\x15";
const AGENT_CLI_BRACKETED_PASTE_START = "\x1b[200~";
const AGENT_CLI_BRACKETED_PASTE_END = "\x1b[201~";
const AGENT_CLI_INPUT_CHUNK_SIZE = 64;
const AGENT_CLI_INPUT_CHUNK_DELAY_MS = 5;
const AGENT_CLI_INPUT_CLEAR_DELAY_MS = 25;
const AGENT_CLI_LINE_SUBMIT_KEY = "\r";
/** Enter after typed text, for a CLI with no paste-burst detector (`agentCliSubmitDelayMs`). */
const AGENT_CLI_SUBMIT_DELAY_MS = 25;
/**
 * Enter after a bracketed paste, for every CLI but Codex (its own 180 ms) and
 * Cursor: a paste can take the CLI longer to take in than typed text, and an
 * Enter that comes too soon can land in the paste.
 */
const AGENT_CLI_PASTE_SUBMIT_DELAY_MS = 100;
/**
 * Enter after typed text for a CLI with a paste-burst detector (Codex's
 * design): text that arrives faster than a person types is taken as a paste,
 * and an Enter soon after it becomes a line break. Kimi 2.8.1 holds that
 * window 120 ms after the last character (`PASTE_ENTER_SUPPRESS_WINDOW_MS`);
 * Antigravity 1.5.20 ships a `paste_burst.go` DAEX could not time. Devin
 * 3000.15.14 has one too (it took an Enter 25-50 ms after typed text as a line
 * break, live pass 21), but gets its text as a bracketed paste instead.
 */
const AGENT_CLI_PASTE_BURST_SUBMIT_DELAY_MS = 250;
const AGENT_CLI_PASTE_BURST_PROVIDERS: ReadonlySet<TerminalResumeProvider> = new Set<TerminalResumeProvider>(["kimi", "antigravity"]);
/** The least Codex waits between a paste and its Enter (see `submitCodexPaste`). */
const CODEX_CLI_PASTE_SUBMIT_DELAY_MS = 180;
/** How long a paste Codex shows as a chip may take to land before DAEX gives up on it. */
const CODEX_CLI_PASTE_LAND_TIMEOUT_MS = 15_000;
/** How long Codex may take to clear its composer after the Enter, per attempt. */
const CODEX_CLI_PASTE_SUBMIT_CONFIRM_MS = 5_000;
const CODEX_CLI_PASTE_POLL_MS = 25;
const CURSOR_CLI_PASTE_SUBMIT_DELAY_MS = 500;
const AGENT_CLI_READY_TIMEOUT_MS = 20_000;
/**
 * How long a launch's typed first message waits for the CLI's prompt. Long on
 * purpose: Copilot 1.0.117 spends up to a minute on "waiting for MCP server",
 * and a folder-trust dialog waits for a person.
 */
const AGENT_CLI_LAUNCH_READY_TIMEOUT_MS = 180_000;
const CODEX_CLI_READY_TIMEOUT_MS = 60_000;
/**
 * How long a message waits for a CLI that a resume just started. Covers
 * Codex's no-OSC fallback (composer + CODEX_CLI_FIRST_STATE_WAIT_MS + quiet)
 * and a resumed Copilot, Kimi or Qwen still loading its MCP servers.
 */
const AGENT_CLI_RESUME_READY_TIMEOUT_MS = CODEX_CLI_READY_TIMEOUT_MS;
/** How long Codex's composer may show before its first OSC 7501 report (seen up to ~9 s at a cold start). */
const CODEX_CLI_FIRST_STATE_WAIT_MS = 20_000;
const AGENT_CLI_READY_POLL_MS = 100;
const AGENT_CLI_READY_QUIET_MS = 600;
const PTY_PROCESS_TREE_KILL_DELAY_MS = 1500;
const PTY_PROCESS_SCAN_SIGNAL_DELAY_MS = 100;
const PTY_PROCESS_SCAN_TIMEOUT_MS = 250;
const PTY_PROCESS_SCAN_MAX_BYTES = 512 * 1024;
const PTY_EXIT_SCAN_RETRY_MS = 2_000;

function killPidBestEffort(pid: number, signal: NodeJS.Signals): void {
  if (!Number.isFinite(pid) || pid <= 0 || pid === process.pid) return;
  try {
    process.kill(Math.trunc(pid), signal);
  } catch {
    // The process may have already exited.
  }
}

function killPtyProcessGroupBestEffort(rootPid: number, signal: NodeJS.Signals): boolean {
  if (process.platform === "win32" || !Number.isFinite(rootPid) || rootPid <= 0) return false;
  try {
    // node-pty's POSIX backend uses forkpty(3); forkpty's login_tty(3) creates
    // a new session, making the child both session and process-group leader.
    // Targeting `-pid` therefore signals the PTY group in one syscall, instead
    // of recursively running synchronous `pgrep` calls on the main thread.
    signalProcessGroup(Math.trunc(rootPid), signal);
    return true;
  } catch {
    return false;
  }
}

type PtyTreeProcess = {
  pid: number;
  parentPid: number;
  processGroupId: number;
  foregroundProcessGroupId: number;
};

type PtyTreeProcessScan = {
  processes: PtyTreeProcess[];
  succeeded: boolean;
};

type StoppingPty = {
  laneId: string;
  sessionId: string;
  row: TerminalSessionSummary | null;
  confirmation: Promise<boolean>;
  retry?: { after: number; scan: () => Promise<boolean> };
  hasExited?: () => boolean;
};

function retryPtyExitCheck(stopping: StoppingPty, immediate = false): Promise<boolean> {
  const retry = stopping.retry;
  if (retry && (immediate || Date.now() >= retry.after)) {
    stopping.retry = undefined;
    stopping.confirmation = retry.scan();
  }
  return stopping.confirmation;
}

function parsePtyTreeProcesses(
  stdout: string,
  rootPid: number,
  knownProcessGroupIds: ReadonlySet<number> = new Set(),
  knownPids: ReadonlySet<number> = new Set(),
): PtyTreeProcess[] {
  const rows = stdout.split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s*$/);
    if (!match) return [];
    const [pid, parentPid, processGroupId, foregroundProcessGroupId] = match.slice(1).map((value) =>
      Number.parseInt(value, 10)
    );
    if (![pid, parentPid, processGroupId, foregroundProcessGroupId].every(Number.isFinite)) return [];
    return [{ pid, parentPid, processGroupId, foregroundProcessGroupId }];
  });
  // Windows keeps a child's recorded parent PID after the parent exits.
  const selectedPids = new Set([rootPid, ...knownPids]);
  const selectedProcessGroups = new Set<number>(knownProcessGroupIds);
  for (const row of rows) {
    if (
      knownProcessGroupIds.has(row.processGroupId)
      || knownProcessGroupIds.has(row.foregroundProcessGroupId)
    ) selectedPids.add(row.pid);
  }
  let added = true;
  while (added) {
    added = false;
    for (const row of rows) {
      if (
        !selectedPids.has(row.pid)
        && (selectedPids.has(row.parentPid) || selectedProcessGroups.has(row.processGroupId))
      ) {
        selectedPids.add(row.pid);
        added = true;
      }
      if (!selectedPids.has(row.pid)) continue;
      if (row.processGroupId > 1 && !selectedProcessGroups.has(row.processGroupId)) {
        selectedProcessGroups.add(row.processGroupId);
        added = true;
      }
      if (
        row.foregroundProcessGroupId > 1
        && !selectedProcessGroups.has(row.foregroundProcessGroupId)
      ) {
        selectedProcessGroups.add(row.foregroundProcessGroupId);
        added = true;
      }
    }
  }
  return rows.filter((row) =>
    selectedPids.has(row.pid) || selectedProcessGroups.has(row.processGroupId)
  );
}

function collectPtyTreeProcesses(
  rootPid: number,
  knownProcessGroupIds: ReadonlySet<number> = new Set(),
  knownPids?: ReadonlySet<number>,
): Promise<PtyTreeProcessScan> {
  if (!Number.isFinite(rootPid) || rootPid <= 0) {
    return Promise.resolve({ processes: [], succeeded: false });
  }
  const windows = process.platform === "win32";
  const command = windows ? windowsPowerShellCommand() : "ps";
  const args = windows
    ? ["-NoProfile", "-NonInteractive", "-Command",
        "$ErrorActionPreference = 'Stop'; Get-CimInstance Win32_Process | ForEach-Object { [Console]::Out.WriteLine(\"$($_.ProcessId) $($_.ParentProcessId) 0 0\") }"]
    : ["-axo", "pid=,ppid=,pgid=,tpgid="];
  return new Promise((resolve) => {
    try {
      execFile(
        command,
        args,
        {
          encoding: "utf8",
          timeout: windows ? 15_000 : PTY_PROCESS_SCAN_TIMEOUT_MS,
          maxBuffer: PTY_PROCESS_SCAN_MAX_BYTES,
          windowsHide: true,
        },
        (error, stdout) => {
          resolve(error
            ? { processes: [], succeeded: false }
            : {
                processes: parsePtyTreeProcesses(String(stdout ?? ""), rootPid, knownProcessGroupIds, knownPids),
                succeeded: true,
              });
        },
      );
    } catch {
      resolve({ processes: [], succeeded: false });
    }
  });
}

function signalPtyTreeProcesses(
  processes: readonly PtyTreeProcess[],
  signal: NodeJS.Signals,
): void {
  const processGroups = new Set(processes
    .map((entry) => entry.processGroupId)
    .filter((processGroupId) => processGroupId > 1 && processGroupId !== process.pid));
  for (const processGroupId of processGroups) {
    try {
      signalProcessGroup(processGroupId, signal);
    } catch {
      // A group may have exited between the process scan and signal.
    }
  }
  for (const { pid } of [...processes].reverse()) {
    killPidBestEffort(pid, signal);
  }
}

type CodexStorageSessionMatch = {
  id: string;
  filePath: string;
  threadName: string | null;
  /** Which ownership layer proved this rollout belongs to the caller's launch. */
  ownership: "launch-nonce" | "launch-text" | "window";
};

type ClaudeStorageSessionMatch = {
  id: string;
  filePath: string;
  title: string | null;
};

type ClaudeStorageSessionLookupArgs = {
  cwd: string;
  startedAt?: string | null;
  endedAt?: string | null;
  maxStartDeltaMs?: number;
};

function hasEnvValue(env: NodeJS.ProcessEnv, key: string): boolean {
  return typeof env[key] === "string" && env[key]!.trim().length > 0;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Between OpenCode's or Devin's two cancel presses: the first arms "esc again to interrupt". */
const AGENT_CLI_REPEAT_CANCEL_KEY_DELAY_MS = 200;
/** How long a CLI restart waits for the old process to exit before resuming. */
const AGENT_CLI_RESTART_EXIT_WAIT_MS = 5_000;

/** Resolves once `pid` is gone, or after `timeoutMs`. Signal 0 only tests the process, on every OS. */
async function waitForProcessExit(pid: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      // EPERM: it exists but belongs to someone else, so it is still running.
      if ((error as NodeJS.ErrnoException)?.code !== "EPERM") return;
    }
    await delay(100);
  }
}

function ptySendPreDeliveryError(
  message: string,
): Error & { code: typeof PTY_SEND_PRE_DELIVERY_ERROR_CODE } {
  return Object.assign(new Error(message), { code: PTY_SEND_PRE_DELIVERY_ERROR_CODE });
}

function hasEnvKey(env: NodeJS.ProcessEnv, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(env, key);
}

/** An environment that names a terminal program of its own, not the host's. */
function setsOwnTermProgram(env: NodeJS.ProcessEnv, hostEnv: NodeJS.ProcessEnv = process.env): boolean {
  if (!hasEnvKey(env, "TERM_PROGRAM")) return false;
  return env.TERM_PROGRAM !== hostEnv.TERM_PROGRAM;
}

function withInteractiveTerminalColorEnv(
  env: NodeJS.ProcessEnv,
  opts: { preserveNoColor?: boolean } = {},
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env };
  if (!opts.preserveNoColor) {
    delete next.NO_COLOR;
  }
  const term = next.TERM?.trim().toLowerCase() ?? "";
  if (!term || term === "dumb") {
    next.TERM = "xterm-256color";
  }
  if (!hasEnvValue(next, "COLORTERM")) {
    next.COLORTERM = "truecolor";
  }
  if (!hasEnvKey(next, "NO_COLOR") && !hasEnvValue(next, "FORCE_COLOR")) {
    next.FORCE_COLOR = "1";
  }
  return next;
}

/**
 * Orchestration identity the host itself may carry (a desktop or brain
 * started from an agent's shell). A work-copy shell belongs to a chat on
 * another machine, so none of it is that chat's.
 */
const WORK_COPY_FOREIGN_IDENTITY_ENV_KEYS = ["ADE_RUN_ID", "ADE_STEP_ID", "ADE_ATTEMPT_ID", "ADE_OWNER_ID"] as const;

function withAdeTerminalContextEnv(env: NodeJS.ProcessEnv, args: {
  projectRoot: string;
  laneId: string;
  chatSessionId: string | null;
  ownerSessionId?: string | null;
  spawnLineage?: PtyCreateArgs["spawnLineage"];
  /**
   * A shell for a chat on another machine, in its work copy here: the copy's
   * lane id (`remote-work-…`) and folder, not the primary lane its row is
   * filed under, so an `ade` call from the shell acts on the copy, never on
   * this machine's main checkout.
   */
  workCopy?: { laneId: string; path: string } | null;
}): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = {
    ...env,
    ADE_PROJECT_ROOT: args.projectRoot,
    ADE_LANE_ID: args.workCopy?.laneId ?? args.laneId,
  };
  if (args.workCopy) {
    next.ADE_WORKSPACE_ROOT = args.workCopy.path;
    for (const key of WORK_COPY_FOREIGN_IDENTITY_ENV_KEYS) delete next[key];
  }
  const terminalOwnerSessionId = args.chatSessionId ?? args.ownerSessionId ?? null;
  if (terminalOwnerSessionId) {
    next.ADE_CHAT_SESSION_ID = terminalOwnerSessionId;
  } else {
    delete next.ADE_CHAT_SESSION_ID;
  }
  if (args.spawnLineage) {
    next.ADE_PARENT_CHAT_SESSION_ID = args.spawnLineage.parentChatSessionId;
    next.ADE_SPAWN_KIND = args.spawnLineage.spawnKind ?? "";
  } else {
    // The daemon itself may run inside a spawned agent shell that inherited
    // these; without lineage they must not leak into unrelated terminals.
    delete next.ADE_PARENT_CHAT_SESSION_ID;
    delete next.ADE_SPAWN_KIND;
  }
  return next;
}

function isCliPlaceholderTitle(title: string | null | undefined, toolType: TerminalToolType | null | undefined): boolean {
  const normalized = String(title ?? "").trim().toLowerCase();
  if (!normalized.length) return true;
  if (isProviderSlashCommandInput(normalized)) return true;
  if (toolType === "codex") return normalized === "codex" || normalized === "codex cli" || normalized === "codex session";
  if (toolType === "claude") return normalized === "claude" || normalized === "claude cli" || normalized === "claude session" || normalized === "claude code";
  if (normalized === "terminal") return true;
  // Any other CLI: the tab title its launch profile opens with ("Grok CLI"),
  // or the bare vendor name its own window title shows ("OpenCode").
  const profile = toolType ? launchProfileForTerminalSession({ toolType, resumeMetadata: null }) : null;
  if (profile == null || profile === "shell") return false;
  const profileTitle = LAUNCH_PROFILE_TITLE[profile].trim().toLowerCase();
  return normalized === profileTitle || normalized === profileTitle.replace(/\s+cli$/u, "");
}

/**
 * A CLI session that already took its first prompt (`tryCliUserTitleFromWrite`
 * records it as the goal) or carries a real title: a later prompt, DAEX's
 * reopen message, or the CLI's own window title does not rename it.
 */
function cliSessionHasFirstPromptTitle(session: {
  goal?: string | null;
  title?: string | null;
  toolType?: TerminalToolType | null;
  endedAt?: string | null;
}): boolean {
  if (session.goal?.trim()) return true;
  // A run that ended under a real title (named before goals were recorded).
  return Boolean(session.endedAt) && !isCliPlaceholderTitle(session.title, session.toolType ?? null);
}

/**
 * Text that opens with an absolute path (`C:\…`, `\\server\…`, `/usr/…`).
 * Windows puts the program's path in a console's window title
 * (`C:\…\opencode.exe`, `C:\WINDOWS\system32\cmd.exe - opencode`), and a
 * reopened OpenCode TUI's row took it as its name. No chat is named that.
 */
function startsWithAbsolutePath(text: string): boolean {
  return /^["'`]?(?:[A-Za-z]:[\\/]|\\\\[^\\\s]|\/[^/\s]+\/)/u.test(text.trim());
}

/**
 * A line that is only a program's absolute path, maybe quoted and followed by
 * flags: a launch command typed into the terminal's shell, not the person's
 * first prompt.
 */
function isProgramLaunchLine(raw: string): boolean {
  const text = raw.trim();
  const quoted = /^"([^"]+)"(.*)$/u.exec(text) ?? /^'([^']+)'(.*)$/u.exec(text);
  const program = quoted ? quoted[1]! : text.split(/\s+/u)[0] ?? "";
  const rest = quoted ? quoted[2]! : text.slice(program.length);
  return startsWithAbsolutePath(program) && (!rest.trim() || /^\s+-/u.test(rest));
}

function normalizePtySessionTitle(title: unknown): string {
  const trimmed = typeof title === "string" ? title.trim() : "";
  return trimmed.length ? trimmed : "Terminal";
}

function sanitizeGeneratedCliTitle(raw: string): string {
  // A model's raw tokens or tool-call markup is no title (`hasModelControlMarkup`).
  if (hasModelControlMarkup(raw)) return "";
  // Tidied again after the cut, which can end inside a quote.
  let title = tidyGeneratedTitle(tidyGeneratedTitle(stripAnsi(raw)
    .replace(/\p{Extended_Pictographic}/gu, "")
    .replace(/\s+/g, " ")).slice(0, 80));
  if (!title.length) return "";
  if (startsWithAbsolutePath(title)) return "";
  if (isProviderSlashCommandInput(title)) return "";
  if (title.startsWith("/")) {
    title = title.slice(1).trim();
    if (!title.length) return "";
  }
  const collapsed = title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const rejected = new Set([
    "model", "models", "status", "help", "clear", "compact", "resume",
    "chat", "session", "claude", "claude code", "claude chat", "claude cli", "codex", "codex cli",
    "untitled", "untitled chat", "new chat", "new session",
    "completed", "done", "finished", "success",
  ]);
  if (/^(new session|new chat|untitled chat|untitled)\b/u.test(collapsed)) return "";
  // A model's note about the request ("The user asked for only a title…") is no title.
  if (isNamingMetaReply(title)) return "";
  return rejected.has(collapsed) ? "" : title;
}

function extractLatestOscWindowTitle(entry: PtyEntry, data: string): string {
  const combined = `${entry.runtimeWindowTitleScanBuffer}${data}`.slice(-2048);
  const titlePattern = /\x1b\](?:0|2);([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
  let match: RegExpExecArray | null;
  let latestRawTitle = "";
  let latestEnd = 0;
  while ((match = titlePattern.exec(combined))) {
    latestRawTitle = match[1] ?? "";
    latestEnd = titlePattern.lastIndex;
  }

  const partialStart = combined.lastIndexOf("\x1b]");
  entry.runtimeWindowTitleScanBuffer = partialStart >= latestEnd
    ? combined.slice(partialStart)
    : "";

  if (!latestRawTitle.trim()) return "";
  return sanitizeGeneratedCliTitle(
    latestRawTitle
      .replace(/^[\s\u2800-\u28ff\u2022\u00b7.:-]+/u, "")
      .trim(),
  );
}

function isSessionManuallyNamed(
  sessionService: ReturnType<typeof createSessionService>,
  sessionId: string,
): boolean {
  return sessionService.get(sessionId)?.manuallyNamed === true;
}

type PtyOutputPauseReason = "transcript-rollover" | "client-backlog";

/** A tracked agent CLI that waits on its sign-in (`PtyEntry.signInHold`). */
type PtySignInHold = {
  need: TerminalSignInNeed;
  /** Ends the wait; `pty.releaseSignInHold` calls it once. */
  release: (action: PtyReleaseSignInHoldArgs["action"]) => Promise<void> | void;
  /** A first message that stopped for this wait, to go in once the CLI's prompt opens. */
  resumeFirstMessage: (() => void) | null;
};

type PtyEntry = {
  pty: IPty;
  laneId: string;
  laneWorktreePath: string;
  boundCwd: string;
  sessionId: string;
  chatSessionId: string | null;
  tracked: boolean;
  transcriptPath: string;
  transcriptStream: fs.WriteStream | null;
  /** Logical UTF-8 byte offset immediately after all output observed so far. */
  transcriptBytesWritten: number;
  /** Logical offset represented by byte zero of the retained transcript file. */
  transcriptBaseOffset: number;
  /** Bytes currently retained in the transcript file (including buffered writes). */
  transcriptRetainedBytes: number;
  transcriptRolloverInProgress: boolean;
  transcriptRolloverPromise: Promise<void> | null;
  transcriptRolloverPendingChunks: Buffer[];
  transcriptRolloverPendingBytes: number;
  transcriptRolloverPendingTrimmed: boolean;
  transcriptPausedForRollover: boolean;
  /** Why the PTY is not being read; it resumes when the last reason clears. */
  outputPauseReasons: Set<PtyOutputPauseReason>;
  /** Output in the current busy-detection window (see PTY_BUSY_OUTPUT_*). */
  outputWindowStartedAt: number;
  outputWindowChars: number;
  transcriptWriteDisabled: boolean;
  transcriptLastErrorAt: number;
  lastPreviewWriteAt: number;
  lastSessionResyncCheckAt: number;
  previewCurrentLine: string;
  /** Cursor + split-escape carry for the preview parser (see terminalPreview). */
  previewCursor: PreviewCursorState | null;
  latestPreviewLine: string | null;
  lastPreviewWritten: string | null;
  toolTypeHint: TerminalToolType | null;
  /**
   * The newest finished reply text the CLI's own events carried since the
   * last submitted line (OpenCode's `session.text.ended`): a CLI child's
   * report, never read back from the screen. Cleared on each submit.
   */
  cliReplyText?: string | null;
  /** A Copilot terminal's `COPILOT_HOME`, whose `session-state` holds its event log (`copilotSessionState.ts`). */
  cliCopilotHome?: string | null;
  /** The Devin session this terminal's replies were read from (`readCliReplyAtTurnEnd`). */
  cliDevinSessionId?: string | null;
  /** The agy conversation this terminal's replies were read from (`readCliReplyAtTurnEnd`). */
  cliAntigravityConversationId?: string | null;
  /**
   * The line the person last sent to this CLI (typed, DAEX's typed message,
   * or the launch's first prompt): a report's screen fallback reads only what
   * follows its echo (`readCliTurnPrompt`).
   */
  cliLastSentPrompt?: string | null;
  /**
   * A line Enter sent to an idle CLI that reports its own turns, held until
   * the CLI starts that turn: an Enter the CLI took as a line break (Devin's
   * paste burst, live pass 21) sent nothing, so it never becomes the row's line.
   */
  cliPendingSubtitlePrompt?: string | null;
  resumeCommand: string | null;
  resumeCommandIsFallback: boolean;
  resumeScanBuffer: string;
  resumeScanAt: number;
  resumeScanTimer: ReturnType<typeof setTimeout> | null;
  /** Trailing partial line held back by the dev-server sniffer. */
  devServerScanCarry: string;
  lastRuntimeSignalAt: number;
  lastRuntimeSignalState: TerminalRuntimeState;
  lastRuntimeSignalPreview: string | null;
  /** The live agent ids the last runtime signal carried; a change emits at once. */
  lastRuntimeSignalAgents: string;
  attentionRequested: boolean;
  /**
   * This entry raised a `cli_prompt` hand (the idle-terminal check). Output
   * while waiting only reads the session row when this is set. It mirrors
   * that hand: every path that clears the hand clears this too.
   */
  cliPromptAttentionRaised: boolean;
  /**
   * The provider sign-in this CLI waits on (`cliSignInGate.ts`), and how the
   * wait ends. Shown on the row as `signInNeeded`; never persisted.
   */
  signInHold?: PtySignInHold | null;
  /**
   * The CLI has not started: its launch line waits on DAEX's copy of it or on
   * its sign-in. The shell under it is quiet, which is not a finished turn, so
   * the row never reads "Done" meanwhile (`enrichSessions`).
   */
  cliLaunchPending?: boolean;
  /** The caller's create args, to start the CLI again after a sign-in. Tracked agent CLIs only. */
  signInRelaunchArgs?: PtyCreateArgs | null;
  /** `fresh` for a new launch (its relaunch keeps nothing of this run), `resume` for a resume. */
  signInRelaunchMode?: "fresh" | "resume";
  /** Stops the signed-out screen watch: the first message went in. */
  signInScreenWatchStop?: (() => void) | null;
  /** This launch carries a first message (typed, or in its argv) that a relaunch sends again. */
  signInFirstMessage?: boolean;
  /** The CLI runs on the provider's default sign-in, so a signed-out CLI marks it for chats too. */
  signInReportsHealth?: boolean;
  /** The CLI's own device sign-in screen is up (`CLI_DEVICE_SIGN_IN_SCREENS`): the row waits on the person. */
  cliDeviceSignInShown?: boolean;
  /** When that screen was last looked for, so a spinner's frames do not each read the screen. */
  cliDeviceSignInCheckedAt?: number;
  /** A vendor's first-run question is up (`trackVendorFirstRunPrompt`): the row waits on the person. */
  vendorPromptShown?: boolean;
  /** When that question was last looked for. */
  vendorPromptCheckedAt?: number;
  /** One look after output goes quiet, for a question drawn inside the once-a-second window. */
  vendorPromptTrailingTimer?: ReturnType<typeof setTimeout> | null;
  disposed: boolean;
  /** How this process itself exited, even when closeEntry kept the prior row's end state. */
  processExitCode: number | null;
  createdAt: number;
  cleanupPaths: string[];
  lastResizeCols: number | null;
  lastResizeRows: number | null;
  /** Last size set by a non-mobile caller, restored when a phone detaches. */
  lastDesktopCols: number | null;
  lastDesktopRows: number | null;
  /**
   * A subscribed mobile/web viewport currently owns the live PTY size.
   * Desktop fit-resizes remember lastDesktop* but must not fight the phone.
   */
  mobileViewportActive: boolean;
  pendingDataChunks: string[];
  pendingDataChars: number;
  pendingDataTimer: ReturnType<typeof setTimeout> | null;
  /** A trailing UTF-16 high surrogate held until the next PTY output chunk. */
  pendingOutputHighSurrogate: string;
  /** Routes canonical Unicode output through every live/transcript consumer. */
  processOutputData: ((data: string) => void) | null;
  /** Epoch ms of the last user write; shortens the data batch window. */
  lastUserInputAt: number;
  /** Monotonic generation used to detect user takeover of deferred input. */
  userInputGeneration: number;
  /** `userInputGeneration` at the last submitted line (Enter). */
  submittedInputGeneration: number;
  /**
   * App Control started this shell and nobody has typed into it yet, so it is
   * still a candidate for `agentShellCleanup`. Cleared on first typing.
   */
  agentShellCleanupCandidate: boolean;
  terminalSnapshot: TerminalSnapshotMirror | null;
  recentOutputTail: string;
  shellPromptVisible: boolean;
  cliStatusLastTailHash: string | null;
  runtimeWindowTitleScanBuffer: string;
  /** The row's title came from the CLI's window title, before any first prompt named it. */
  runtimeWindowTitleAdopted: boolean;
  /** Output-snippet title timer (skipped for interactive Claude/Codex; see CLI user-title path). */
  aiTitleTimer: ReturnType<typeof setTimeout> | null;
  /** Retry timer for the open-handle resume-target capture; cleared on close. */
  sessionHandleCaptureTimer: ReturnType<typeof setTimeout> | null;
  startupTimer: ReturnType<typeof setTimeout> | null;
  initialInputTimer: ReturnType<typeof setTimeout> | null;
  /** Cancels a readiness wait that is not a plain timer (Pi's quiescence wait). */
  initialInputCancel: (() => void) | null;
  /**
   * While a typed first message waits: told of each key the person presses,
   * with the generation before it, so a key that answers a launch dialog
   * does not count as taking over (`launchDialogVisible`).
   */
  initialInputUserKey: ((generationBefore: number) => void) | null;
  /** While a typed first message is pending: says in the terminal that it was not sent, when the CLI exits first. */
  initialInputExitNotice: (() => void) | null;
  cliUserTitleLineBuffer: string;
  cliUserTitleCommitted: boolean;
  /** Reopened or resumed under the title its first prompt gave it: nothing renames it (`cliSessionHasFirstPromptTitle`). */
  cliTitleLockedAtLaunch: boolean;
  /**
   * The newest state the agent CLI reported through its OSC 7501 signal
   * (`working`, `idle`, `done`), or null when it never reported one. Codex
   * 0.167+ reports; older builds and most other CLIs do not.
   */
  agentCliState: string | null;
  agentCliStateCarry: string;
  /**
   * The turn of a tracked agent CLI (working / idle / needs you), fed by the
   * CLI's own signals when it has them (cliTurnSignals.ts). Null for shells.
   */
  cliTurn: CliTurnState | null;
  /**
   * When an exact signal last moved the turn to idle, the user-input count at
   * that moment, and whether keys typed since the last Enter (a draft) were
   * at the prompt then; null while working or before any.
   */
  cliTurnEnd: { at: number; inputGeneration: number; draftAtEnd: boolean } | null;
  /** The secret this launch's Claude, Copilot or Codex hooks send back (`CLI_TURN_HOOK_TOKEN_ENV`); null without hooks. */
  cliTurnHookToken: string | null;
  /**
   * Agents the CLI reported starting and not yet stopping (Claude's
   * SubagentStart / SubagentStop hooks), by agent id, with the time each
   * started. A background agent keeps running after its turn's Stop; while any
   * is live the row shows background work instead of done. Null until the
   * CLI's first subagent hook arrives, so a CLI without these hooks never
   * reports agent ids.
   */
  cliSubagents: CliSubagentTracker | null;
  /** After an Esc / Ctrl-C in a Claude turn: end it once the screen goes quiet. */
  cliTurnInterruptTimer: ReturnType<typeof setTimeout> | null;
  /**
   * The person sent the CLI's interrupt key during the open turn (Ctrl-C, or
   * Esc where Esc interrupts: not Copilot). A turn that then ends with no
   * reason of its own (the quiet fallback) was stopped.
   */
  cliTurnInterruptKeyAt?: number | null;
  /** The CLI printed its own cancel notice in the open turn (Copilot: "Operation cancelled by user"). */
  cliTurnCancelNoticeSeen?: boolean;
  /** The resting CLI's last turn was stopped: its row reads Stopped, not Done. Cleared by the next turn. */
  cliLastTurnInterrupted?: boolean;
  /** A Claude terminal's goal, from its hooks (`claudeHookGoalChange`); shown on its row and header. */
  cliGoal: CliGoalState | null;
  /** After a Stop with a goal in force: "reached" once the screen goes quiet (`scheduleCliGoalReachedCheck`). */
  cliGoalCheckTimer: ReturnType<typeof setTimeout> | null;
  /**
   * The line typed into a Claude terminal since its last Enter
   * (`noteCliGoalTypedLine`): Claude's `/goal clear` runs locally and fires
   * no hook, so the typed line is the only sign of it.
   */
  cliGoalTypedLine?: string;
  /**
   * The line typed into a tracked agent CLI since its last Enter
   * (`noteCliPromptTyping`), null when keys that move the cursor or recall
   * history made it unknowable. The line sent becomes the row's subtitle.
   */
  cliPromptLine?: string | null;
  /** Inside a bracketed paste: its line breaks are part of the prompt, not Enter. */
  cliPromptInPaste?: boolean;
  /**
   * The write a menu just took as its answer (`cliKeyAnswersMenu`), so the
   * first-prompt capture of the same write skips it (`tryCliUserTitleFromWrite`).
   */
  cliMenuKeyWrite?: string | null;
  /**
   * The next line sent is DAEX's own restart message (`isCliRestartMessage`):
   * it names nothing and sets no goal (`tryCliUserTitleFromWrite`).
   */
  cliTitleSkipNextLine?: boolean;
  /**
   * The CLI ran a turn in this process (one announced to turn listeners), or
   * took over a session that had. Until then its idle row reads "Ready", not
   * "Done" (`awaitingFirstPrompt`).
   */
  cliTurnRan?: boolean;
  /**
   * This process of the CLI ran a turn. A reopen counts as "has run" for the
   * row's label (`cliTurnRan`), but its startup redraws are still no turn
   * (`isCliStartupChatter`): an OpenCode TUI read "Working" for minutes after
   * a silent reopen.
   */
  cliTurnSeenThisLaunch?: boolean;
  /** Records the turn again when the oldest live agent stops counting (`recordCliTurnRunning`). */
  cliSubagentRecheckTimer: ReturnType<typeof setTimeout> | null;
  /**
   * For a resume/reattach launch only: the terminal end state this launch took
   * over. If the new process dies immediately (a launch failure — a bad flag,
   * a missing binary, a shell usage error), closeEntry restores this instead
   * of stamping the row `failed`, so a still-resumable session does not become
   * permanently dead-looking. `running` is deliberately unrepresentable here.
   */
  priorEndState: {
    status: Exclude<TerminalSessionStatus, "running">;
    exitCode: number | null;
    endedAt: string | null;
  } | null;
  piSessionLease: PiSessionLease | null;
  /** Lease on ADE's OpenCode server that the tracked OpenCode TUI is attached to. */
  openCodeLease: OpenCodeServerLease | null;
  piSessionDir: string | null;
  piLaunchEnv: NodeJS.ProcessEnv | null;
  piSessionLeaseIsCreation: boolean;
  /** Native sessions present before this PTY was spawned. */
  piPreexistingSessionFiles: ReadonlySet<string>;
  piPreexistingSessionIds: ReadonlySet<string>;
  /** `--fork` parent must never be mistaken for the forked child. */
  piForkParentSessionId: string | null;
  piSessionLeaseUpgradeInFlight: boolean;
  piSessionLeaseUpgradeTimer: ReturnType<typeof setTimeout> | null;
  piSessionLeaseUpgradeAttempts: number;
};

function isHighSurrogateCodeUnit(codeUnit: number): boolean {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

function isLowSurrogateCodeUnit(codeUnit: number): boolean {
  return codeUnit >= 0xdc00 && codeUnit <= 0xdfff;
}

function replaceUnpairedSurrogates(value: string): string {
  let normalized = "";
  let segmentStart = 0;
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (isHighSurrogateCodeUnit(codeUnit)) {
      if (index + 1 < value.length && isLowSurrogateCodeUnit(value.charCodeAt(index + 1))) {
        index += 1;
        continue;
      }
    } else if (!isLowSurrogateCodeUnit(codeUnit)) {
      continue;
    }
    normalized += `${value.slice(segmentStart, index)}\uFFFD`;
    segmentStart = index + 1;
  }
  return segmentStart === 0 ? value : `${normalized}${value.slice(segmentStart)}`;
}

/**
 * A per-launch ownership nonce, carried to Codex through
 * `CODEX_INTERNAL_ORIGINATOR_OVERRIDE` and written back out as the rollout's
 * `session_meta.payload.originator`. Unlike the text needle below it is unique
 * per launch by construction, so it separates two launches that share a
 * worktree, a launch window, and the exact same prompt.
 */
function newCodexLaunchOriginator(): string {
  return `${CODEX_LAUNCH_ORIGINATOR_PREFIX}${randomUUID().replace(/-/g, "")}`;
}

/**
 * A per-launch ownership marker: a bounded, contiguous slice of the text ADE
 * itself delivers to this Codex process. Codex writes that text into its
 * rollout, so finding the slice there proves the rollout belongs to this
 * launch — not to some other Codex process that happens to share the worktree
 * and the launch window.
 *
 * The slice is taken from the user's own prompt when there is one. A Work-tab
 * launch now puts that prompt first, so the slice starts the text; an older
 * launch put ADE's fixed session-guidance preamble (which every ADE Codex
 * launch emits, so it cannot tell two apart) ahead of a "User prompt:" label.
 */
function codexOwnershipNeedleFromDeliveredText(raw: string | null | undefined): string | null {
  const text = String(raw ?? "").replace(/\r\n?/g, "\n");
  if (!text.trim().length) return null;
  const promptMarker = /\bUser prompt:[ \t]*\n?/iu.exec(text);
  const distinctive = promptMarker
    ? text.slice(promptMarker.index + promptMarker[0].length)
    : text;
  const trimmed = distinctive.trim();
  if (!trimmed.length) return null;
  let needle = trimmed.slice(0, CODEX_OWNERSHIP_NEEDLE_MAX_LEN);
  // A slice that ends mid-surrogate would JSON-escape differently than the
  // whole pair Codex wrote, so drop the dangling half.
  if (needle.length > 0 && isHighSurrogateCodeUnit(needle.charCodeAt(needle.length - 1))) {
    needle = needle.slice(0, -1);
  }
  needle = needle.trimEnd();
  return needle.length >= CODEX_OWNERSHIP_NEEDLE_MIN_LEN ? needle : null;
}

/**
 * Codex launches carry ADE's prompt one of two ways: typed into the PTY as
 * initial input, or pushed onto argv as the trailing positional prompt (see
 * `usePromptArg` in shared/cliLaunch). Either is text we know this process
 * received; nothing else on the command line is ours to claim.
 */
function codexLaunchOwnershipNeedle(args: {
  initialInput: string;
  args: readonly string[];
}): string | null {
  const fromInitialInput = codexOwnershipNeedleFromDeliveredText(args.initialInput);
  if (fromInitialInput) return fromInitialInput;
  const trailingArg = args.args.length ? args.args[args.args.length - 1] ?? "" : "";
  if (trailingArg.startsWith("-")) return null;
  return codexOwnershipNeedleFromDeliveredText(trailingArg);
}

/**
 * Rollout JSONL holds the delivered text inside JSON strings, so newlines and
 * quotes arrive escaped. Match the raw slice (it may sit in a plain-text field)
 * and its JSON-escaped form (the usual case).
 */
function rolloutTextContainsOwnershipNeedle(rolloutText: string, needle: string): boolean {
  if (rolloutText.includes(needle)) return true;
  const escaped = JSON.stringify(needle).slice(1, -1);
  return escaped !== needle && rolloutText.includes(escaped);
}

function takeCanonicalPtyOutput(entry: PtyEntry, data: string, final = false): string {
  let value = entry.pendingOutputHighSurrogate
    ? `${entry.pendingOutputHighSurrogate}${data}`
    : data;
  entry.pendingOutputHighSurrogate = "";
  if (!final && value.length > 0 && isHighSurrogateCodeUnit(value.charCodeAt(value.length - 1))) {
    entry.pendingOutputHighSurrogate = value.slice(-1);
    value = value.slice(0, -1);
  }
  return replaceUnpairedSurrogates(value);
}

type HostReadyPty = IPty & {
  __adePtyHostReady?: Promise<void>;
};

function terminatePtyProcessTree(
  entry: Pick<PtyEntry, "pty" | "sessionId" | "toolTypeHint">,
  signal: NodeJS.Signals,
  logger: Logger,
  onScansComplete?: (scan: PtyTreeProcessScan) => void,
): void {
  const rootPid = typeof entry.pty.pid === "number" && Number.isFinite(entry.pty.pid)
    ? Math.trunc(entry.pty.pid)
    : null;
  if (!rootPid) {
    try {
      entry.pty.kill(signal);
    } catch {
      // No numeric PID is available for a direct fallback.
    }
    onScansComplete?.({ processes: [], succeeded: false });
    return;
  }
  if (process.platform === "win32") {
    const runTaskkill = (force: boolean): void => {
      const invocation = windowsTaskkillInvocation(rootPid, { force });
      try {
        execFile(
          invocation.command,
          invocation.args,
          { timeout: 5_000, maxBuffer: 64 * 1024, windowsHide: true },
          (error, _stdout, stderr) => {
            if (error) {
              // Kill behavior is unchanged (node-pty's own kill still runs);
              // this only makes a failed tree kill visible.
              logger.warn("pty.taskkill_failed", {
                sessionId: entry.sessionId,
                toolType: entry.toolTypeHint,
                rootPid,
                force,
                code: (error as NodeJS.ErrnoException).code ?? null,
                error: error.message.slice(0, 300),
                stderr: String(stderr ?? "").trim().slice(0, 300),
              });
              return;
            }
            if (!force) return;
            logger.warn("pty.process_tree_force_killed", {
              sessionId: entry.sessionId,
              toolType: entry.toolTypeHint,
              rootPid,
              pids: [rootPid],
            });
          },
        );
      } catch (error) {
        // taskkill may be unavailable; node-pty's own kill path still runs.
        logger.warn("pty.taskkill_failed", {
          sessionId: entry.sessionId,
          rootPid,
          force,
          error: (error instanceof Error ? error.message : String(error)).slice(0, 300),
        });
      }
    };

    // Capture the process tree while the ConPTY leader still exists. Waiting
    // until after node-pty kills the leader can orphan descendants, at which
    // point `taskkill /PID <leader> /T` can no longer discover them.
    runTaskkill(signal === "SIGKILL");
    try {
      entry.pty.kill(signal);
    } catch {
      killPidBestEffort(rootPid, signal);
    }
    if (signal === "SIGKILL") return;
    const timer = setTimeout(() => {
      runTaskkill(true);
    }, PTY_PROCESS_TREE_KILL_DELAY_MS);
    timer.unref?.();
    return;
  }

  let initialScan: PtyTreeProcessScan = { processes: [], succeeded: false };
  let initialSignalDispatched = false;
  const dispatchInitialSignal = (processes: readonly PtyTreeProcess[]) => {
    if (initialSignalDispatched) return;
    initialSignalDispatched = true;
    killPtyProcessGroupBestEffort(rootPid, signal);
    try {
      entry.pty.kill(signal);
    } catch {
      killPidBestEffort(rootPid, signal);
    }
    signalPtyTreeProcesses(processes, signal);
  };
  const initialProcessScan = collectPtyTreeProcesses(rootPid);
  const signalFallbackTimer = setTimeout(() => {
    dispatchInitialSignal([]);
  }, PTY_PROCESS_SCAN_SIGNAL_DELAY_MS);
  signalFallbackTimer.unref?.();
  void initialProcessScan.then((scan) => {
    initialScan = scan;
    clearTimeout(signalFallbackTimer);
    const signalAlreadyDispatched = initialSignalDispatched;
    dispatchInitialSignal(scan.processes);
    if (signalAlreadyDispatched) signalPtyTreeProcesses(scan.processes, signal);
  });
  if (signal === "SIGKILL") return;
  const timer = setTimeout(() => {
    const initialProcesses = initialScan.processes;
    const knownProcessGroupIds = new Set(initialProcesses.flatMap((process) => [
      process.processGroupId,
      process.foregroundProcessGroupId,
    ]).filter((processGroupId) => processGroupId > 1));
    const knownPids = new Set(initialProcesses.map(({ pid }) => pid));
    void collectPtyTreeProcesses(rootPid, knownProcessGroupIds, knownPids).then(({ processes: currentProcesses, succeeded }) => {
      onScansComplete?.({
        processes: [...initialProcesses, ...currentProcesses],
        succeeded: initialScan.succeeded && succeeded,
      });
      if (!succeeded) {
        // A saturated host can time out the fallback `ps` scan precisely when
        // cleanup matters most. Do not interpret an unavailable scan as proof
        // that the tree exited: force the known PTY/root groups once more so a
        // surviving child cannot keep a lane worktree busy indefinitely.
        killPtyProcessGroupBestEffort(rootPid, "SIGKILL");
        killPidBestEffort(rootPid, "SIGKILL");
        signalPtyTreeProcesses(initialProcesses, "SIGKILL");
        logger.warn("pty.process_tree_force_killed", {
          sessionId: entry.sessionId,
          toolType: entry.toolTypeHint,
          rootPid,
          pids: Array.from(new Set([rootPid, ...initialProcesses.map(({ pid }) => pid)])),
          processScanFailed: true,
        });
        return;
      }
      if (currentProcesses.length === 0) return;
      signalPtyTreeProcesses(currentProcesses, "SIGKILL");
      logger.warn("pty.process_tree_force_killed", {
        sessionId: entry.sessionId,
        toolType: entry.toolTypeHint,
        rootPid,
        pids: Array.from(new Set(currentProcesses.map(({ pid }) => pid))),
      });
    });
  }, PTY_PROCESS_TREE_KILL_DELAY_MS);
  timer.unref?.();
}

/** One live terminal, for the cloud busy list. */
export type CloudBusyTerminalFacts = {
  kind: "agent_cli" | "shell";
  state: TerminalRuntimeState;
  atPrompt: boolean | null;
  foreground: string | null;
  /** The foreground process's command line, or null. */
  foregroundArgs: string[] | null;
  lastOutputAt: number;
  lastInputAt: number;
};

type RuntimeStateEntry = {
  state: TerminalRuntimeState;
  updatedAt: number;
  lastActivityAt: number;
  /**
   * When the CURRENT run of work started — set on a non-running→running
   * transition and cleared when the session goes quiet. Deliberately not
   * `lastActivityAt`, which is re-stamped on every output tick (it feeds the
   * 3-hour stale detector) and therefore renders as "time since last write"
   * rather than "time this turn has been running".
   */
  runningSince: number | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
};

type PtyDataListener = (event: PtyDataEvent & { laneId: string }) => void;

type PtyExitListener = (event: PtyExitEvent & { laneId: string }) => void;

type ShellSpec = { file: string; args: string[]; env?: Record<string, string> };

type HeadlessTerminalInstance = InstanceType<typeof HeadlessTerminal>;
type SerializeAddonInstance = InstanceType<typeof SerializeAddon>;

type TerminalSnapshotMirror = {
  terminal: HeadlessTerminalInstance;
  serializeAddon: SerializeAddonInstance;
  flushTimer: ReturnType<typeof setTimeout> | null;
  lastErrorAt: number;
  writeDisabled: boolean;
  /** Writes the headless terminal has not parsed yet; it parses on a later tick. */
  pendingWrites: number;
};

function cleanShellSpec(file: string): ShellSpec {
  const name = path.basename(file).toLowerCase();
  if (name === "zsh") return { file, args: ["-f"], env: { ZDOTDIR: "/var/empty" } };
  if (name === "bash") return { file, args: ["--noprofile", "--norc"], env: { BASH_ENV: "" } };
  if (name === "fish") return { file, args: ["--no-config"] };
  return { file, args: [], env: { ENV: "" } };
}

/**
 * A shell the person opens to type in. macOS starts a login shell, as
 * Terminal and iTerm do. Linux starts an interactive non-login shell, as GNOME
 * Terminal, Konsole and VS Code do: a login shell runs /etc/profile, which on
 * Debian sets PATH from scratch and drops ADE's `ade` and `gh` shims. The
 * login shell's PATH still arrives, resolved into the terminal's environment
 * (withResolvedCliLaunchPath), and ~/.bashrc or ~/.zshrc still runs.
 */
function loginShellSpec(file: string): ShellSpec {
  if (process.platform === "linux") return { file, args: [] };
  const name = path.basename(file).toLowerCase();
  if (name === "zsh" || name === "bash") return { file, args: ["-l"] };
  if (name === "fish") return { file, args: ["--login"] };
  return { file, args: [] };
}

function resolveShellCandidates(mode: WindowsShellLaunchMode = "interactive"): ShellSpec[] {
  if (process.platform === "win32") {
    const explicit = resolveWindowsShellLaunchFields(process.env.SHELL, { mode });
    const fallbacks = [
      resolveWindowsShellLaunchFields("powershell.exe", { mode }),
      resolveWindowsShellLaunchFields("pwsh.exe", { mode }),
      resolveWindowsShellLaunchFields("cmd.exe", { mode }),
    ];
    const seen = new Set<string>();
    return [explicit, ...fallbacks]
      .filter((candidate): candidate is NonNullable<typeof candidate> => Boolean(candidate))
      .filter((candidate) => {
        const key = candidate.command.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map(({ command: file, args, env }) => ({ file, args, ...(env ? { env } : {}) }));
  }
  const candidates: string[] = [];
  const fromEnv = process.env.SHELL?.trim();
  if (fromEnv) candidates.push(fromEnv);
  candidates.push("/bin/zsh", "/bin/bash", "/bin/sh");
  // Only shells that are there. A PTY spawn of a missing file still "starts"
  // (the child fails in execvp and exits 1), so a missing first choice never
  // falls through to the next one. A brain started by a service or a
  // container has no SHELL, and a Linux machine often has no zsh.
  const installed = Array.from(new Set(candidates.filter(Boolean).map(installedShellPath)))
    .filter((file): file is string => file !== null);
  const uniq = installed.length ? installed : ["/bin/sh"];
  return uniq.map((file) => {
    if (mode === "clean") return cleanShellSpec(file);
    if (mode === "login") return loginShellSpec(file);
    return { file, args: [] };
  });
}

/** The shell's path when it is installed: a bare name (`SHELL=fish`) is looked up on PATH, as execvp would. */
function installedShellPath(file: string): string | null {
  if (file.includes("/")) return isExecutableFile(file) ? file : null;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, file);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

function isExecutableFile(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** The launch for a shell the machine detected, in the same modes Automatic uses. */
function shellSpecForInstalledShell(file: string, mode: WindowsShellLaunchMode): ShellSpec | null {
  if (process.platform === "win32") {
    const fields = resolveWindowsShellLaunchFields(file, { mode });
    return fields ? { file: fields.command, args: fields.args, ...(fields.env ? { env: fields.env } : {}) } : null;
  }
  if (mode === "clean") return cleanShellSpec(file);
  if (mode === "login") return loginShellSpec(file);
  return { file, args: [] };
}

/**
 * The environment of a command that another machine runs here once. The
 * command runs in a terminal that nobody types in, so a program that waits
 * for a key waits forever, and `ade shell start --wait` does not end. The
 * usual causes are a pager (git log, man, systemctl; `more` on Debian waits
 * at the end even for one line) and the password prompt of git. So the
 * pagers print through `cat`, and git fails on a missing password instead of
 * asking for it. A command that sets these itself (`GIT_PAGER=less …`) wins.
 */
const REMOTE_RUN_ONCE_ENV: Readonly<Record<string, string>> = {
  PAGER: "cat",
  GIT_PAGER: "cat",
  GIT_TERMINAL_PROMPT: "0",
};

/**
 * How to run one command once, for a chat on another machine
 * (`ade shell start --machine … --wait`): this machine's shell, started clean
 * (no rc files, as for every command ADE runs), not interactive, so the output
 * is the command's and the process ends with its exit code. The command is
 * its argv when the caller had one (`-- npm test`), rendered for the shell
 * that runs it, else a line with shell syntax that goes to the shell as written.
 *
 * `preferredShellPath` is the machine's saved terminal shell, when it has one.
 * On Windows, PowerShell runs it (pwsh when that is the saved shell) with
 * `-EncodedCommand`, so no quoting is lost on the way, and with this run's
 * execution policy bypassed so npm's `.ps1` shims start; Git Bash runs it when
 * that is the saved shell. cmd.exe is never used: its quoting cannot carry an
 * arbitrary line.
 */
export function remoteRunOnceShellLaunch(
  command: { argv: string[] } | { line: string },
  preferredShellPath: string | null,
  platform: NodeJS.Platform = process.platform,
): { command: string; args: string[]; env: Record<string, string> } {
  const preferred = preferredShellPath ? shellSpecForInstalledShell(preferredShellPath, "clean") : null;
  const posixLine = "argv" in command ? posixArgvLine(command.argv) : command.line;
  if (platform !== "win32") {
    const spec = preferred ?? resolveShellCandidates("clean")[0] ?? { file: "/bin/sh", args: [] };
    return { command: spec.file, args: [...spec.args, "-c", posixLine], env: { ...spec.env, ...REMOTE_RUN_ONCE_ENV } };
  }
  const preferredKind = preferred ? resolveWindowsShellKind(preferred.file) : null;
  if (preferred && preferredKind === "git-bash") {
    return { command: preferred.file, args: [...preferred.args, "-c", posixLine], env: { ...preferred.env, ...REMOTE_RUN_ONCE_ENV } };
  }
  const usePwsh = Boolean(preferred && /pwsh(\.exe)?$/i.test(preferred.file));
  const shellPath = usePwsh ? preferred!.file : "powershell.exe";
  let body: string;
  if ("argv" in command) {
    // Leading `NAME=value` words set the command's environment, as in sh.
    const argv = [...command.argv];
    const assignments: string[] = [];
    while (argv.length > 1 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[0]!)) {
      const word = argv.shift()!;
      const equals = word.indexOf("=");
      // PowerShell also ends a single-quoted string at the curly quotes: double them too.
      assignments.push(`$env:${word.slice(0, equals)} = '${word.slice(equals + 1).replace(/['\u2018\u2019\u201A\u201B]/g, "$&$&")}'`);
    }
    body = [...assignments, commandArrayToWindowsShellLine(argv, { kind: "powershell", shellPath })].join("\n");
  } else {
    body = command.line;
  }
  // One statement per line, so a trailing comment in the command cannot
  // swallow them. `$?` is read before anything else runs: the `if` would reset
  // it. A command that never ran leaves $LASTEXITCODE null; its success decides then.
  const script = `${body}\n$adeOk = $?\nif ($null -eq $LASTEXITCODE) { exit [int](-not $adeOk) }\nexit $LASTEXITCODE`;
  return {
    command: shellPath,
    args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    env: { ...REMOTE_RUN_ONCE_ENV },
  };
}

/**
 * An argv as one POSIX line. Leading `NAME=value` words stay assignments, as
 * on Windows: only the value is quoted, else the shell runs the word as a command.
 */
function posixArgvLine(argv: string[]): string {
  let leading = true;
  return argv.map((word, index) => {
    const assignment = leading && index < argv.length - 1 ? /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/.exec(word) : null;
    if (!assignment) {
      leading = false;
      return quotePosixShellArg(word);
    }
    return `${assignment[1]}=${quotePosixShellArg(assignment[2]!)}`;
  }).join(" ");
}

function quotePosixShellArg(value: string): string {
  if (!value.length) return "''";
  // A leading `=` is zsh's `=cmd` expansion: quote it.
  if (/^[a-zA-Z0-9_./:@%+=,-]+$/.test(value) && !value.startsWith("=")) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * Quote for a line that Windows has to be able to read back.
 *
 * A POSIX line only survives on Windows if the launch boundary can recover argv
 * from it, and that recovery is gated on re-rendering the line byte for byte
 * with `shared/shell`'s quoter. This one therefore has to be that quoter — the
 * single-quote shape above, valid POSIX though it is, would fail the check and
 * silently drop the launch back to typing POSIX at PowerShell. Only Windows
 * needs this; leave the established rendering alone everywhere else.
 */
function quoteCanonicalShellArg(value: string): string {
  return process.platform === "win32"
    ? quoteShellArg(value, { platform: "linux" })
    : quotePosixShellArg(value);
}

/**
 * A direct spawn can still fail (a missing shim, an unreadable exe), in which
 * case the launch falls back to typing a line at the interactive shell. Produce
 * that line in ADE's canonical POSIX form on every platform; the write site
 * renders it for whichever Windows shell actually won.
 */
function buildDirectCommandShellFallback(command: string, args: string[]): string | null {
  if (process.platform === "win32") {
    // No `exec`: the line has to stay recoverable as plain argv.
    return [command, ...args].map(quoteCanonicalShellArg).join(" ");
  }
  return ["exec", command, ...args].map(quotePosixShellArg).join(" ");
}

/** See the twin in externalSessions/discoveryUtils.ts for why Windows differs. */
function directShellLaunchForCommandLine(
  commandLine: string,
): Pick<PtyCreateArgs, "command" | "args" | "env"> {
  const trimmed = commandLine.trim();
  if (!trimmed) return {};
  if (process.platform === "win32") {
    const launch = resolveCanonicalCommandLineLaunch(trimmed);
    if (!launch) return {};
    return {
      command: launch.command,
      args: launch.args,
      ...(launch.env ? { env: launch.env } : {}),
    };
  }
  return {
    command: "/bin/bash",
    args: ["--noprofile", "--norc", "-lc", trimmed],
  };
}

function isOpenCodeToolType(toolType: TerminalToolType | null): boolean {
  return toolType === "opencode" || toolType === "opencode-chat" || toolType === "opencode-orchestrated";
}

/**
 * A tracked agent CLI process that never got a prompt: no turn ran in it (or
 * in the session it took over), nothing was sent with Enter, and its launch
 * carried no prompt. Answering a vendor's question with Enter counts as sent,
 * the safe side. Its reopen says nothing, its row reads Ready, and nothing
 * names it.
 */
function cliNeverPrompted(entry: Pick<PtyEntry, "cliTurn" | "cliTurnRan" | "cliTurnSeenThisLaunch" | "submittedInputGeneration">): boolean {
  return entry.cliTurn != null
    && entry.cliTurnRan !== true
    && entry.cliTurnSeenThisLaunch !== true
    && entry.submittedInputGeneration === 0
    && entry.cliTurn.submittedSinceEnd !== true
    && entry.cliTurn.turnAnnounced !== true;
}

/** Muse's Windows sandbox setup question is on `screen` (any case). */
function museSandboxSetupOnScreen(screen: string): boolean {
  const text = screen.toLowerCase();
  return text.includes("set up the windows sandbox") && text.includes("esc exits");
}

export /**
 * Pi's continuation flags. `-r` is Pi's interactive session *picker* and `-c`
 * is "continue the most recent session" — neither is a resume ADE can target,
 * so both are stripped when ADE rebuilds a launch.
 */
const PI_CONTINUATION_FLAG_RE = /(?:^|\s)(?:--continue|-c|-r)(?:\s|$)/iu;

/** Drop `--session <id>` and any continuation flag from a Pi argv. */
function stripPiContinuationArgs(args: string[]): string[] {
  return args.filter((arg, index, all) => arg !== "--session"
    && all[index - 1] !== "--session"
    && !/^(?:--continue|-c|-r)$/iu.test(arg));
}

export function isPiExecutableCommand(command: string): boolean {
  const basename = command.trim().replace(/^['"]|['"]$/g, "").split(/[\\/]/).pop()?.toLowerCase() ?? "";
  return basename === "pi" || basename === "pi.exe" || basename === "pi.cmd" || basename === "pi.bat";
}

function isPosixShellCommand(command: string): boolean {
  const base = command.trim().replace(/^['"]|['"]$/g, "").split(/[\\/]/).pop()?.toLowerCase() ?? "";
  return base === "bash" || base === "sh" || base === "zsh" || base === "dash";
}

/** The parts of a launch that can name a provider CLI, rewritten together. */
type ProviderLaunchParts = { directCommand: string; directArgs: string[]; startupCommand: string };

/**
 * The provider whose pinned CLI this launch runs: the terminal's own provider,
 * or, for a shell (a sign-in terminal, a quick command), the provider whose
 * CLI its command starts. ADE never runs a provider CLI from the PATH; only a
 * plain shell the user types into does.
 */
function pinnedCliProviderForLaunch(
  toolType: TerminalToolType | null,
  parts: ProviderLaunchParts,
): PinnedCliProvider | null {
  const own = pinnedCliProviderForToolType(toolType);
  const candidates = own ? [own] : toolType == null || toolType === "shell" ? PINNED_CLI_PROVIDERS : [];
  for (const provider of candidates) {
    // Every name counts in a shell too: the chat's sign-in card can start
    // Cursor's login as `agent login`, its legacy name.
    if (launchNamesProviderCli(parts, pinnedCliBinaries(provider))) return provider;
  }
  return null;
}

/** Stands in for an entry path to test whether a launch has a CLI word to swap. */
const PROBE_ENTRY = "\u0000ade-pinned-cli";

function launchNamesProviderCli(parts: ProviderLaunchParts, binaries: readonly string[]): boolean {
  const probed = withPinnedProviderArgv(parts, binaries, [PROBE_ENTRY]);
  return probed.directCommand !== parts.directCommand
    || probed.directArgs.some((arg, index) => arg !== parts.directArgs[index])
    || probed.startupCommand !== parts.startupCommand;
}

/**
 * Put `argv` (an absolute entry and its leading arguments) where the launch
 * names one of `binaries`: the spawned command itself, the `-c` line of a
 * POSIX shell wrapper, the `-Command` line of Windows Droid's PowerShell, and
 * the startup line a shell fallback types. Every other word stays as it is,
 * so `--plugin-dir`, session ids and resume flags added earlier survive.
 */
function withPinnedProviderArgv(
  parts: ProviderLaunchParts,
  binaries: readonly string[],
  argv: readonly string[],
): ProviderLaunchParts {
  const [entry, ...leadingArgs] = argv;
  let { directCommand, directArgs } = parts;
  if (directCommand && binaries.some((binary) => isProviderBinaryCommand(directCommand, binary))) {
    directCommand = entry!;
    directArgs = [...leadingArgs, ...directArgs];
  } else if (directCommand && isPosixShellCommand(directCommand)) {
    const index = shellCommandLineArgIndex(directArgs);
    if (index >= 0) {
      directArgs = directArgs.slice();
      directArgs[index] = withProviderCommandWord(directArgs[index]!, binaries, argv.map(quotePosixShellArg).join(" "));
    }
  } else if (directCommand && resolveWindowsShellKind(directCommand) === "powershell") {
    const index = directArgs.findIndex((arg) => /^-command$/i.test(arg)) + 1;
    if (index > 0 && index < directArgs.length) {
      directArgs = directArgs.slice();
      directArgs[index] = withPowerShellProviderCommand(directArgs[index]!, binaries, argv.map(quotePowerShellArg).join(" "));
    }
  }
  return { directCommand, directArgs, startupCommand: withPinnedStartupLine(parts.startupCommand, binaries, argv) };
}

/**
 * The startup line with its provider CLI swapped for `argv`. ADE's canonical
 * POSIX line on every platform, except Windows Droid's PowerShell line.
 */
function withPinnedStartupLine(line: string, binaries: readonly string[], argv: readonly string[]): string {
  if (!line) return line;
  if (process.platform === "win32") {
    const powerShell = withPowerShellProviderCommand(line, binaries, argv.map(quotePowerShellArg).join(" "));
    if (powerShell !== line) return powerShell;
  }
  return withProviderCommandWord(line, binaries, argv.map(quoteCanonicalShellArg).join(" "));
}

function withPinnedProviderCli(parts: ProviderLaunchParts, cli: PinnedProviderCli): ProviderLaunchParts {
  return withPinnedProviderArgv(parts, pinnedCliBinaries(cli.provider), [cli.command, ...cli.leadingArgs]);
}

/**
 * The line to type into a shell for a launch whose CLI downloaded after the
 * shell started, or null when the launch cannot be expressed as one. A POSIX
 * direct launch keeps its full argv (`exec …`); otherwise the launch's own
 * startup line, which on Windows already keeps long text off the command line.
 */
function pinnedLaunchShellLine(parts: ProviderLaunchParts, cli: PinnedProviderCli): string | null {
  const binaries = pinnedCliBinaries(cli.provider);
  const swapped = withPinnedProviderCli(parts, cli);
  const directNamesCli = Boolean(parts.directCommand)
    && binaries.some((binary) => isProviderBinaryCommand(parts.directCommand, binary));
  if (directNamesCli && (process.platform !== "win32" || !parts.startupCommand)) {
    return buildDirectCommandShellFallback(swapped.directCommand, swapped.directArgs);
  }
  if (parts.startupCommand && swapped.startupCommand !== parts.startupCommand) return swapped.startupCommand;
  return null;
}

function clampDims(cols: number, rows: number): { cols: number; rows: number } {
  const safeCols = Number.isFinite(cols) ? Math.max(20, Math.min(400, Math.floor(cols))) : 80;
  const safeRows = Number.isFinite(rows) ? Math.max(6, Math.min(200, Math.floor(rows))) : 24;
  return { cols: safeCols, rows: safeRows };
}

function statusFromExit(exitCode: number | null): TerminalSessionStatus {
  if (exitCode == null) return "completed";
  if (exitCode === 0) return "completed";
  if (exitCode === 130 || exitCode === 143 || exitCode === 0xC000013A || exitCode === -1073741510) return "disposed";
  return "failed";
}

function tailString(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  const tail = value.slice(value.length - maxChars);
  return tail.length > 0 && isLowSurrogateCodeUnit(tail.charCodeAt(0))
    ? tail.slice(1)
    : tail;
}

function clearResumeScanTimer(entry: Pick<PtyEntry, "resumeScanTimer">): void {
  if (!entry.resumeScanTimer) return;
  clearTimeout(entry.resumeScanTimer);
  entry.resumeScanTimer = null;
}

/**
 * Whether the bottom of a CLI's screen shows a selection menu: a pointer on a
 * numbered option ("❯ 1. Yes") or a menu's key hints ("↑↓ to navigate",
 * "Enter to select", "Esc to cancel"). Only the last lines count; a menu
 * closed earlier can still be in an output tail above them.
 */
function cliScreenShowsSelectionMenu(screen: string): boolean {
  const bottom = screen.split("\n").filter((line) => line.trim()).slice(-14).join("\n").toLowerCase();
  if (!bottom) return false;
  return /^[ \t│|]*[❯›▶►●→][ \t]*\d{1,2}[.)][ \t]/mu.test(bottom)
    || /(?:↑\s*\/?\s*↓|up\s*\/\s*down|arrow keys)[^\n]{0,24}\b(?:navigate|move|select|choose)\b/u.test(bottom)
    || /\b(?:enter|return|⏎)\s+to\s+(?:select|confirm|choose|apply)\b/u.test(bottom)
    || /\besc(?:ape)?\s+to\s+(?:cancel|close|go back|dismiss)\b/u.test(bottom);
}

/** The live output tail, cut back to its cap (appends let it overshoot). */
function readRecentOutputTail(entry: Pick<PtyEntry, "recentOutputTail">): string {
  if (entry.recentOutputTail.length > LIVE_TRANSCRIPT_TAIL_BUFFER_CHARS) {
    entry.recentOutputTail = tailString(entry.recentOutputTail, LIVE_TRANSCRIPT_TAIL_BUFFER_CHARS);
  }
  return entry.recentOutputTail;
}

function computeSuffixPrefixOverlap(left: string, right: string, maxChars = 12_000): number {
  if (!left.length || !right.length) return 0;
  const cap = Math.min(maxChars, left.length, right.length);
  if (cap <= 0) return 0;

  const rightHead = right.slice(0, cap);
  const leftTail = left.slice(left.length - cap);
  const prefixLengths = new Array<number>(rightHead.length).fill(0);
  for (let index = 1, matched = 0; index < rightHead.length; index += 1) {
    while (matched > 0 && rightHead[index] !== rightHead[matched]) {
      matched = prefixLengths[matched - 1] ?? 0;
    }
    if (rightHead[index] === rightHead[matched]) matched += 1;
    prefixLengths[index] = matched;
  }

  let matched = 0;
  for (let index = 0; index < leftTail.length; index += 1) {
    while (matched > 0 && leftTail[index] !== rightHead[matched]) {
      matched = prefixLengths[matched - 1] ?? 0;
    }
    if (leftTail[index] === rightHead[matched]) matched += 1;
    if (matched === rightHead.length && index < leftTail.length - 1) {
      matched = prefixLengths[matched - 1] ?? 0;
    }
  }
  return matched;
}

function mergeTranscriptTailWithLiveOutput(transcriptTail: string, liveOutputTail: string, maxChars: number): string {
  if (!liveOutputTail) return tailString(transcriptTail, maxChars);
  if (!transcriptTail) return tailString(liveOutputTail, maxChars);
  const overlap = computeSuffixPrefixOverlap(transcriptTail, liveOutputTail, maxChars);
  return tailString(`${transcriptTail}${liveOutputTail.slice(overlap)}`, maxChars);
}

/**
 * Forward-scan to the first safe place a transcript page may start: the byte
 * after a newline, or an ESC (0x1B) opening a fresh escape sequence — so a
 * page never begins mid-escape-sequence. Returns 0 (raw start) when the page
 * contains neither.
 */
export function scanToTranscriptPageBoundary(page: Buffer): number {
  for (let index = 0; index < page.length; index += 1) {
    const byte = page[index];
    if (byte === 0x1b) return index;
    if (byte === 0x0a) return index + 1;
  }
  return 0;
}

function runtimeFromStatus(status: TerminalSessionStatus): TerminalRuntimeState {
  if (status === "running") return "running";
  if (status === "disposed") return "killed";
  return "exited";
}

function normalizeToolType(raw: unknown): TerminalToolType | null {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!value) return null;
  // Every member of `TerminalToolType`. The `satisfies` binding is the point:
  // a tool type added to the union but missed here silently normalises to
  // "other", which strips the session of every tracked-CLI behaviour — turn
  // markers, resume capture and the disk-pressure gate — with nothing to show
  // for it.
  const allowed = [
    "shell",
    "claude",
    "codex",
    "cursor-cli",
    "droid",
    "opencode",
    "pi",
    "claude-orchestrated",
    "codex-orchestrated",
    "opencode-orchestrated",
    "codex-chat",
    "claude-chat",
    "opencode-chat",
    "pi-chat",
    "muse",
    "muse-chat",
    "cursor",
    "droid-chat",
    "qwen",
    "kimi",
    "grok",
    "copilot",
    "devin",
    "antigravity",
    "qwen-chat",
    "kimi-chat",
    "grok-chat",
    "copilot-chat",
    "devin-chat",
    "antigravity-chat",
    "aider",
    "continue",
    "other",
  ] as const satisfies readonly TerminalToolType[];
  return (allowed as readonly string[]).includes(value) ? (value as TerminalToolType) : "other";
}

/** Extract --session-id <uuid> from a Claude startup command if present. */
function extractClaudeSessionIdFromCommand(command: string): string | null {
  const match = command.match(/--session-id(?:=|\s+)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  return match?.[1] ?? null;
}

function extractClaudeSessionIdFromArgs(args: readonly string[]): string | null {
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === "--session-id") {
      return args[index + 1]?.trim() || null;
    }
    if (token?.startsWith("--session-id=")) {
      return token.slice("--session-id=".length).trim() || null;
    }
  }
  return null;
}

/**
 * Give a fresh Claude launch a deterministic `--session-id` so ADE knows the
 * provider session id without waiting for the transcript to appear.
 *
 * Placement follows the same rule as the bundled-plugin flag: `args` is the
 * argv of whatever is actually spawned, which for resume/reattach launches is
 * `/bin/bash --noprofile --norc -lc "<command line>"`. Prepending a Claude
 * flag to a shell's argv makes bash exit 2 with "invalid option", so the flag
 * goes into the -lc command line instead. Continuation launches
 * (`--resume`/`--continue`) get no assignment at all — `--session-id` starts a
 * new conversation and cannot be combined with them.
 */
function assignClaudeLaunchSessionId(args: {
  command: string | null;
  startupCommand: string;
  commandArgs: string[];
}): { startupCommand: string; commandArgs: string[]; assignedId: string | null } {
  const shellCommandLine = isClaudeBinaryCommand(args.command) || !args.command?.trim()
    ? null
    : args.commandArgs[shellCommandLineArgIndex(args.commandArgs)] ?? null;
  const existing = extractClaudeSessionIdFromArgs(args.commandArgs)
    ?? extractClaudeSessionIdFromCommand(shellCommandLine ?? "")
    ?? extractClaudeSessionIdFromCommand(args.startupCommand);
  if (existing) {
    return { startupCommand: args.startupCommand, commandArgs: args.commandArgs, assignedId: existing };
  }
  const resumesExistingSession = claudeArgsResumeExistingSession(args.commandArgs)
    || claudeArgsResumeExistingSession(claudeInvocationInCommandLine(shellCommandLine ?? "")?.claudeArgs ?? [])
    || claudeArgsResumeExistingSession(claudeInvocationInCommandLine(args.startupCommand)?.claudeArgs ?? []);
  if (resumesExistingSession) {
    return { startupCommand: args.startupCommand, commandArgs: args.commandArgs, assignedId: null };
  }

  const assignedId = randomUUID();
  let commandArgs = args.commandArgs;
  if (shellCommandLine != null) {
    const index = shellCommandLineArgIndex(args.commandArgs);
    const rewritten = withClaudeSessionIdInCommandLine(shellCommandLine, assignedId);
    if (rewritten === shellCommandLine) {
      // The wrapped command line does not invoke `claude`; leave it alone
      // rather than smuggling the flag into someone else's argv.
      return { startupCommand: args.startupCommand, commandArgs: args.commandArgs, assignedId: null };
    }
    commandArgs = args.commandArgs.slice();
    commandArgs[index] = rewritten;
  } else if (args.command?.trim()) {
    commandArgs = ["--session-id", assignedId, ...args.commandArgs];
  }

  // argv and the startup command line describe the same launch, so they have to
  // agree about the id: the direct spawn can fail and fall back to typing
  // `startupCommand` at the shell. An empty startup command stays empty —
  // `create()` fills it with the real fallback line rather than a fabricated one.
  let startupCommand = args.startupCommand;
  if (args.startupCommand.trim()) {
    startupCommand = withClaudeSessionIdInCommandLine(args.startupCommand, assignedId);
    if (startupCommand === args.startupCommand) {
      // The startup line does not invoke `claude` anywhere reachable; assigning
      // an id only to argv would make the two disagree.
      return { startupCommand: args.startupCommand, commandArgs: args.commandArgs, assignedId: null };
    }
  } else if (commandArgs === args.commandArgs) {
    // Nothing carries the flag: no command, no startup line.
    return { startupCommand: args.startupCommand, commandArgs: args.commandArgs, assignedId: null };
  }
  return { startupCommand, commandArgs, assignedId };
}

/**
 * Qwen/Grok/Copilot twin of {@link assignClaudeLaunchSessionId}: give a fresh
 * tracked launch a pre-assigned session id (`--session-id` / Grok `-s`) so the
 * resume target exists from the first byte, not only once a transcript file
 * shows up. Same placement rules — direct argv for a direct spawn, the -lc
 * command line for a shell-wrapped one, and the startup line kept in agreement
 * — and the same refusal for continuation launches, where the flag would name
 * a NEW session instead of the one being resumed.
 */
function assignProviderLaunchSessionId(args: {
  provider: PreassignedSessionIdProvider;
  command: string | null;
  startupCommand: string;
  commandArgs: string[];
}): { startupCommand: string; commandArgs: string[]; assignedId: string | null } {
  const { provider } = args;
  const unchanged = (assignedId: string | null) => ({
    startupCommand: args.startupCommand,
    commandArgs: args.commandArgs,
    assignedId,
  });
  const directSpawn = isProviderBinaryCommand(args.command, provider);
  const shellIndex = directSpawn || !args.command?.trim() ? -1 : shellCommandLineArgIndex(args.commandArgs);
  const shellCommandLine = shellIndex >= 0 ? args.commandArgs[shellIndex] ?? null : null;
  const invocationArgs = [
    ...(directSpawn ? [args.commandArgs] : []),
    ...(shellCommandLine != null ? [providerInvocationInCommandLine(shellCommandLine, provider)?.providerArgs ?? []] : []),
    providerInvocationInCommandLine(args.startupCommand, provider)?.providerArgs ?? [],
  ];
  for (const candidate of invocationArgs) {
    const existing = preassignedSessionIdInArgs(provider, candidate);
    if (existing) return unchanged(existing);
  }
  if (invocationArgs.some((candidate) => providerArgsResumeExistingSession(provider, candidate))) {
    return unchanged(null);
  }

  const assignedId = randomUUID();
  let commandArgs = args.commandArgs;
  if (shellCommandLine != null) {
    const rewritten = withPreassignedSessionIdInCommandLine(shellCommandLine, provider, assignedId);
    if (rewritten === shellCommandLine) return unchanged(null);
    commandArgs = args.commandArgs.slice();
    commandArgs[shellIndex] = rewritten;
  } else if (directSpawn) {
    commandArgs = [...preassignedSessionIdArgs(provider, assignedId), ...args.commandArgs];
  } else if (args.command?.trim()) {
    // Some other wrapper (e.g. a PowerShell script line). Never smuggle the
    // flag into another program's argv; the handle capture covers this launch.
    return unchanged(null);
  }

  let startupCommand = args.startupCommand;
  if (args.startupCommand.trim()) {
    startupCommand = withPreassignedSessionIdInCommandLine(args.startupCommand, provider, assignedId);
    if (startupCommand === args.startupCommand) return unchanged(null);
  } else if (commandArgs === args.commandArgs) {
    return unchanged(null);
  }
  return { startupCommand, commandArgs, assignedId };
}

function buildInitialResumeMetadata(args: {
  toolType: TerminalToolType | null;
  startupCommand: string;
}): TerminalResumeMetadata | null {
  const parsedLaunch = parseTrackedCliLaunchConfig(args.startupCommand, args.toolType);
  const parsedResume = parseTrackedCliResumeCommand(args.startupCommand, args.toolType);
  const trackedProvider = providerFromTool(args.toolType);
  const isClaude = isClaudeTrackedCliToolType(args.toolType);
  const isCodex = args.toolType === "codex" || args.toolType === "codex-orchestrated";
  const isCursor = args.toolType === "cursor-cli";
  const isDroid = args.toolType === "droid";
  const isOpenCode = args.toolType === "opencode" || args.toolType === "opencode-orchestrated";
  const isPi = args.toolType === "pi" || args.toolType === "pi-chat";

  // Extract pre-assigned --session-id from Claude startup command. Other
  // providers expose their resume target directly in the parsed command.
  const preAssignedId = isClaude ? extractClaudeSessionIdFromCommand(args.startupCommand) : null;
  const parsedTargetId = parsedResume?.targetId ?? null;
  const initialTargetId = preAssignedId ?? parsedTargetId;

  if (parsedLaunch) {
    const provider = trackedProvider;
    if (!provider) return null;
    return {
      provider,
      targetKind: isCodex ? "thread" : "session",
      targetId: initialTargetId,
      launch: parsedLaunch,
    };
  }

  if (isClaude) {
    return { provider: "claude", targetKind: "session", targetId: initialTargetId, launch: {} };
  }
  if (isCodex) {
    return { provider: "codex", targetKind: "thread", targetId: null, launch: {} };
  }
  if (isCursor) {
    return { provider: "cursor", targetKind: "session", targetId: null, launch: {} };
  }
  if (isDroid) {
    return { provider: "droid", targetKind: "session", targetId: null, launch: {} };
  }
  if (isOpenCode) {
    return { provider: "opencode", targetKind: "session", targetId: null, launch: {} };
  }
  if (isPi) {
    return { provider: "pi", targetKind: "session", targetId: null, launch: {} };
  }
  if (trackedProvider) {
    return { provider: trackedProvider, targetKind: trackedProvider === "codex" ? "thread" : "session", targetId: null, launch: {} };
  }
  return null;
}

export type PtyResourceAttribution = {
  activePtyCount: number;
  roots: ResourceAttributionRoot[];
};

// Explicit spawn metadata → disjoint attribution role. Shell-like terminals
// stay "shell"; anything without a recognized provider identity is "unknown"
// rather than guessed from command lines.
function attributionRootKindForToolType(toolType: TerminalToolType | null): ResourceAttributionRootKind {
  if (toolType == null || toolType === "shell") return "shell";
  if (toolType === "other") return "unknown";
  return "provider-agent";
}

function isCodexTrackedCliToolType(toolType: TerminalToolType | null | undefined): toolType is "codex" | "codex-orchestrated" {
  return toolType === "codex" || toolType === "codex-orchestrated";
}

function isClaudeTrackedCliToolType(toolType: TerminalToolType | null | undefined): toolType is "claude" | "claude-orchestrated" {
  return toolType === "claude" || toolType === "claude-orchestrated";
}

function hasClaudePluginRoot(args: string[], pluginRoot: string): boolean {
  return args.some((arg, index) =>
    (arg === "--plugin-dir" && args[index + 1] === pluginRoot)
    || arg === `--plugin-dir=${pluginRoot}`,
  );
}

/**
 * `args` are the argv of whatever `command` is actually spawned — which is the
 * Claude binary for ordinary launches but `/bin/bash ... -lc "<command line>"`
 * for resume and reattach launches. Prepending Claude flags to a shell's argv
 * makes bash die with "invalid option", so the flag goes wherever the `claude`
 * token really lives: the argv for a direct Claude spawn, the -lc command line
 * for a shell wrapper, and the startup command written into an interactive
 * shell.
 */
function withBundledClaudePlugin(
  command: string | null,
  args: string[],
  startupCommand: string,
  toolType: TerminalToolType | null,
  env: NodeJS.ProcessEnv,
): { args: string[]; startupCommand: string } {
  if (!isClaudeTrackedCliToolType(toolType)) {
    return { args, startupCommand };
  }
  const pluginRoot = claudeAgentSkillPluginRoots(env)[0];
  if (!pluginRoot) return { args, startupCommand };

  let normalizedArgs = args;
  if (isClaudeBinaryCommand(command)) {
    if (!hasClaudePluginRoot(args, pluginRoot)) {
      normalizedArgs = ["--plugin-dir", pluginRoot, ...args];
    }
  } else if (command?.trim()) {
    const commandLineIndex = shellCommandLineArgIndex(args);
    if (commandLineIndex >= 0) {
      const rewritten = withClaudePluginInCommandLine(args[commandLineIndex]!, pluginRoot);
      if (rewritten !== args[commandLineIndex]) {
        normalizedArgs = args.slice();
        normalizedArgs[commandLineIndex] = rewritten;
      }
    }
  }
  return {
    args: normalizedArgs,
    startupCommand: withClaudePluginInCommandLine(startupCommand, pluginRoot),
  };
}

/**
 * Antigravity's first-run wizard (agy 1.5.20, on a machine where its
 * onboarding never finished). Signed out, it opens on sign-in first
 * ("Welcome to the Antigravity CLI. You are currently not signed in." /
 * "Select login method:", captured on a fresh DAEX Cloud computer), which
 * DAEX's sign-in gate catches before the TUI starts; after sign-in come a
 * color scheme, then its terms with the data-use consent, which agy saves
 * with the account. Lower case, as the readiness checks compare. The whole
 * wizard is the person's: DAEX never accepts Google's terms for them and
 * types nothing into it. The Work row asks for them, and a waiting first
 * message goes in once agy's prompt opens (`runLaunchDialogStep`).
 */
const ANTIGRAVITY_FIRST_RUN_SCREENS = ["choose your color scheme:", "terms of service & data use"] as const;

/**
 * A CLI's own device sign-in, which a person reaches by picking Open anyway on
 * a signed-out launch: it shows a link and a code and waits, with a spinner,
 * so the screen never goes quiet and the row read Working. Muse 1.4.25's
 * strings ("Open the link to log in to Muse, and enter the code …", "Waiting
 * for authorization"). The other CLIs' sign-in screens are menus that go
 * quiet, which the idle screen check already reads.
 */
const CLI_DEVICE_SIGN_IN_SCREENS: Partial<Record<TerminalToolType, { needles: readonly string[]; message: string }>> = {
  muse: {
    needles: ["open the link to log in to muse", "waiting for authorization"],
    message: "Muse is waiting for you to sign in: open the link it shows and enter the code.",
  },
};
/** How often a CLI that may be on its device sign-in has its screen read. */
const CLI_DEVICE_SIGN_IN_CHECK_MS = 1_000;
/** How long output stays quiet before the vendor-question look runs once more (`trackVendorFirstRunPrompt`). */
const VENDOR_PROMPT_TRAILING_LOOK_MS = 400;

/**
 * How DAEX answers a folder-trust dialog in a lane's CLI, so no question
 * waits there (the owner's rule: a lane is trusted for every CLI). Pre-trust
 * (`cliFolderTrust.ts`) normally keeps the dialog from opening; this is the
 * answer when it opens anyway. `when`: every string is on screen (lower
 * case). `keys`: what to type, from each CLI's own source or capture:
 *
 * - Claude 0.3.332: "Quick safety check…", a two-item confirm that lists
 *   "No, exit" first and focuses it (`cancelFirst`, `focus:"cancel"`), so
 *   DAEX moves the pointer onto "Yes, I trust this folder", then Enter.
 * - Cursor 2026.11.22: "Workspace Trust Required" with key options; `w`
 *   ("Trust this workspace, but don't enable all MCP servers", shown only
 *   when the folder has MCP servers) else `a` ("Trust this workspace").
 * - Droid 1.23.0: "1. Trust this folder" is the selected row by default
 *   (`selected: !declineSelected`), Enter.
 * - Pi 1.7.0: "Trust project folder?" lists "Trust" first, selected, Enter.
 * - Muse 1.4.7: "Trust and continue" is 1 ("Use Up/Down or 1/2, then Enter").
 * - Kimi 2.8.1: "Trust and continue" is the first, selected option, Enter.
 * - Qwen 0.28.7: "Trust folder (<name>)" is the first option, Enter.
 * - Grok 1.0.92: "Enter or y to trust", `y`.
 * - Copilot 1.0.117: "Yes" is the first item ("Pressing Enter … on the folder
 *   trust prompt trusts the folder", its changelog), Enter.
 * - Devin 3000.15.14: "❭ 1 Yes, trust" is selected (captured), Enter.
 * - Antigravity 1.5.19: "Yes, I trust this folder" (binary); its position is
 *   not captured, so DAEX moves the pointer onto it, then Enter.
 *
 * Codex's dialog never shows (its `config.toml` entry), and OpenCode has none.
 */
type LaunchDialogAnswer = {
  when: readonly string[];
  /** Keys to type, or "select" to move the pointer onto the trust option and press Enter. */
  keys: ((screen: string) => string[]) | { select: (label: string) => boolean };
};

const ENTER_KEY = "\r";
const ARROW_DOWN = "\x1b[B";
const ARROW_UP = "\x1b[A";

const LAUNCH_DIALOG_ANSWERS: Partial<Record<TerminalResumeProvider, LaunchDialogAnswer>> = {
  claude: {
    when: ["quick safety check", "yes, i trust this folder"],
    keys: { select: (label) => label.startsWith("yes, i trust this folder") },
  },
  cursor: {
    when: ["workspace trust required"],
    keys: (screen) => [screen.includes("don't enable all mcp servers") ? "w" : "a"],
  },
  droid: { when: ["trust this folder?", "exit without trusting"], keys: () => [ENTER_KEY] },
  pi: { when: ["trust project folder?"], keys: () => [ENTER_KEY] },
  muse: { when: ["do you trust this workspace?", "trust and continue"], keys: () => ["1", ENTER_KEY] },
  kimi: { when: ["trust this folder?", "trust and continue"], keys: () => [ENTER_KEY] },
  qwen: { when: ["do you trust this folder?", "trust folder"], keys: () => [ENTER_KEY] },
  grok: { when: ["do you trust the contents of this directory?"], keys: () => ["y"] },
  copilot: { when: ["confirm folder trust"], keys: () => [ENTER_KEY] },
  devin: { when: ["do you trust the authors of this directory"], keys: () => [ENTER_KEY] },
  antigravity: {
    when: ["yes, i trust this folder"],
    keys: { select: (label) => label.startsWith("yes, i trust this folder") },
  },
};

/** The selection pointers these CLIs draw in front of the highlighted option. */
const OPTION_POINTERS = [">", "❯", "›", "❭", "→", "⟩", "▶", "▸", "➤"];

/**
 * One screen line read as a menu option: whether the pointer is on it, and
 * its label in lower case, without box borders, a leading number, or anything
 * after a border (a TUI list can share rows with a preview box).
 */
function readOptionLine(line: string): { pointed: boolean; label: string } {
  let text = line.replace(/^[\s│┃║|]+/u, "");
  const pointer = OPTION_POINTERS.find((glyph) => text.startsWith(glyph));
  if (pointer) text = text.slice(pointer.length);
  const label = text.split(/[│┃║]/u)[0]!.trim().replace(/^\d+[.)]?\s+/u, "").trim().toLowerCase();
  return { pointed: Boolean(pointer), label };
}

/**
 * Keys that move the pointer onto the option `matches` picks and confirm it:
 * Enter once it is there, else one arrow toward it. Null when the screen
 * shows no pointer or no such option: DAEX does not guess.
 */
function selectOptionKeys(screen: string, matches: (label: string) => boolean): string[] | null {
  const options = screen.split(/\r?\n/u).map(readOptionLine);
  const target = options.findIndex((option) => matches(option.label));
  if (target < 0) return null;
  if (options[target]!.pointed) return [ENTER_KEY];
  const pointer = options.findIndex((option) => option.pointed && option.label.length > 0);
  if (pointer < 0) return null;
  return [pointer < target ? ARROW_DOWN : ARROW_UP];
}

/**
 * Add a provider's folder-trust flags (`CLI_FOLDER_TRUST_ARGS`) right after
 * its command word, wherever the launch names it: the spawned command, the
 * `-c` line of a POSIX shell wrapper, and the startup line a shell fallback
 * types. Flags already present are not added twice. The native skill flags
 * (`cliNativeSkills.ts`) take the same path with `missingCliFlagValueArgs`.
 */
/**
 * A top-level string key of a TOML file (before its first table), in any of
 * TOML's four string forms. Not a TOML parser: enough for one key a person
 * writes by hand. Null when the file or the key is missing.
 */
function readTopLevelTomlString(file: string, key: string): string | null {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const firstTable = text.search(/^\s*\[/m);
  const head = firstTable >= 0 ? text.slice(0, firstTable) : text;
  const match = new RegExp(`^[ \\t]*${key}[ \\t]*=[ \\t]*`, "m").exec(head);
  if (!match) return null;
  const rest = head.slice(match.index + match[0].length);
  const multi = /^("""|''')\r?\n?([\s\S]*?)\1/.exec(rest);
  if (multi) {
    const body = multi[2]!;
    if (multi[1] === "'''") return body;
    try {
      return JSON.parse(`"${body.replace(/\r?\n/g, "\\n").replace(/(?<!\\)"/g, "\\\"")}"`) as string;
    } catch {
      return body;
    }
  }
  const basic = /^"((?:[^"\\\r\n]|\\.)*)"/.exec(rest);
  if (basic) {
    try {
      return JSON.parse(`"${basic[1]}"`) as string;
    } catch {
      return null;
    }
  }
  const literal = /^'([^'\r\n]*)'/.exec(rest);
  return literal ? literal[1]! : null;
}

/**
 * A Codex launch carries DAEX's guidance as `-c developer_instructions=…`
 * (cliLaunch.ts). A `-c` override replaces the config's value, so the
 * person's own `developer_instructions` from the config this launch reads is
 * put back in front of DAEX's. Unchanged when they have none.
 */
function withCodexDeveloperInstructions(args: string[], env: NodeJS.ProcessEnv): string[] {
  const index = args.findIndex((arg, at) => args[at - 1] === "-c" && isCodexDeveloperInstructionsArg(arg));
  if (index < 0) return args;
  const own = readTopLevelTomlString(path.join(codexConfigHome({ env }), "config.toml"), CODEX_DEVELOPER_INSTRUCTIONS_KEY)?.trim();
  if (!own) return args;
  let daex: unknown;
  try {
    daex = JSON.parse(args[index]!.slice(CODEX_DEVELOPER_INSTRUCTIONS_KEY.length + 1));
  } catch {
    return args;
  }
  if (typeof daex !== "string") return args;
  const next = args.slice();
  next[index] = `${CODEX_DEVELOPER_INSTRUCTIONS_KEY}=${JSON.stringify(`${own}\n\n${daex}`)}`;
  return next;
}

function withCliFolderTrustArgs(
  parts: ProviderLaunchParts,
  binaries: readonly string[],
  trustArgs: readonly string[],
  missingArgs: (args: readonly string[], extraArgs: readonly string[]) => string[] = missingCliFolderTrustArgs,
): ProviderLaunchParts {
  if (!trustArgs.length) return parts;
  let { directArgs } = parts;
  const { directCommand } = parts;
  if (directCommand && binaries.some((binary) => isProviderBinaryCommand(directCommand, binary))) {
    const missing = missingArgs(directArgs, trustArgs);
    if (missing.length) directArgs = [...missing, ...directArgs];
  } else if (directCommand && isPosixShellCommand(directCommand)) {
    const index = shellCommandLineArgIndex(directArgs);
    if (index >= 0) {
      directArgs = directArgs.slice();
      directArgs[index] = withArgsAfterProviderCommandWord(directArgs[index]!, binaries, trustArgs, missingArgs);
    }
  }
  return {
    directCommand,
    directArgs,
    startupCommand: parts.startupCommand
      ? withArgsAfterProviderCommandWord(parts.startupCommand, binaries, trustArgs, missingArgs)
      : parts.startupCommand,
  };
}

/**
 * Add ADE's turn hooks (cliTurnSignals.ts) to a tracked Claude launch, where
 * the `claude` token lives — the same placement rule as the bundled plugin.
 * Null when the launch cannot carry them: no `ade` to run, no runtime endpoint
 * to report to, a Windows `.cmd` shim (exec-form hooks cannot start one), or a
 * `--settings` file ADE does not rewrite. Such a launch keeps the screen
 * heuristics.
 */
function withClaudeTurnHooks(
  command: string | null,
  args: string[],
  startupCommand: string,
  hook: { cliPath: string | null; socketPath: string | null; sessionId: string },
): { args: string[]; startupCommand: string } | null {
  const cliPath = hook.cliPath?.trim() ?? "";
  if (!cliPath || !hook.socketPath?.trim() || !path.isAbsolute(cliPath)) return null;
  if (process.platform === "win32" && /\.(?:cmd|bat)$/i.test(cliPath)) return null;
  const settings = buildClaudeTurnHookSettings({ cliPath, sessionId: hook.sessionId });
  const mergeInline = (existing: string | null): string | null => {
    if (existing == null) return JSON.stringify(settings);
    const parsed = parseInlineClaudeSettings(existing);
    return parsed ? JSON.stringify(mergeClaudeHookSettings(parsed, settings)) : null;
  };

  let nextArgs = args;
  let applied = false;
  if (isClaudeBinaryCommand(command)) {
    const rewritten = withClaudeTurnHookArgs(args, settings);
    if (!rewritten) return null;
    nextArgs = rewritten;
    applied = true;
  } else if (command?.trim()) {
    const commandLineIndex = shellCommandLineArgIndex(args);
    if (commandLineIndex >= 0) {
      const line = args[commandLineIndex]!;
      const rewritten = withClaudeSettingsInCommandLine(line, mergeInline);
      if (rewritten !== line) {
        nextArgs = args.slice();
        nextArgs[commandLineIndex] = rewritten;
        applied = true;
      }
    }
  }
  const nextStartup = startupCommand.trim()
    ? withClaudeSettingsInCommandLine(startupCommand, mergeInline)
    : startupCommand;
  if (nextStartup !== startupCommand) applied = true;
  return applied ? { args: nextArgs, startupCommand: nextStartup } : null;
}

const CLAUDE_FULL_ACCESS_PATTERN = /(?:^|\s)(?:--dangerously-skip-permissions|--permission-mode[\s=]+["']?bypassPermissions)(?=["'\s]|$)/;

/** A Claude terminal launched at Full access (`--dangerously-skip-permissions`, or bypass mode). */
function claudeLaunchIsFullAccess(command: string | null, args: string[], startupCommand: string): boolean {
  const direct = isClaudeBinaryCommand(command) ? args : [];
  if (direct.includes("--dangerously-skip-permissions")) return true;
  const modeIndex = direct.findIndex((arg) => arg === "--permission-mode");
  if (modeIndex >= 0 && direct[modeIndex + 1] === "bypassPermissions") return true;
  if (direct.includes("--permission-mode=bypassPermissions")) return true;
  const lines = [startupCommand];
  if (!isClaudeBinaryCommand(command) && command?.trim()) {
    const index = shellCommandLineArgIndex(args);
    if (index >= 0) lines.push(args[index]!);
  }
  return lines.some((line) => CLAUDE_FULL_ACCESS_PATTERN.test(line));
}

/**
 * This machine's Claude choices (Settings › Providers › Claude) on a Claude
 * terminal DAEX launches: Claude keeps its history, and its own worktree
 * tools stay off (`claudeMachineLaunch.ts`). Merged into the launch's inline
 * `--settings` where the `claude` token lives, like the turn hooks. Unchanged
 * when the launch names a `--settings` file DAEX does not rewrite.
 */
function withClaudeMachineLaunchSettings(
  command: string | null,
  args: string[],
  startupCommand: string,
  cliPath: string | null,
): { args: string[]; startupCommand: string } {
  const settings = readProviderMachineSettings();
  const path0 = cliPath?.trim() ?? "";
  // The PreToolUse guard runs DAEX's CLI; a `.cmd` shim cannot start from an exec-form hook.
  const hookCommand = path0 && path.isAbsolute(path0) && !(process.platform === "win32" && /\.(?:cmd|bat)$/i.test(path0))
    ? { cliPath: path0, hookArg: CLI_TURN_HOOK_COMMAND }
    : null;
  const addition = claudeCliMachineSettings(settings, hookCommand);
  // Full access shows no prompts: Claude's own "Bypass Permissions" warning is
  // skipped only by a settings key, and a DAEX provider home has none of the
  // person's own `~/.claude/settings.json`. Flag settings count (Claude 2.x).
  if (claudeLaunchIsFullAccess(command, args, startupCommand)) {
    addition.skipDangerousModePermissionPrompt = true;
  }
  if (!Object.keys(addition).length) return { args, startupCommand };
  const mergeInline = (existing: string | null): string | null => {
    if (existing == null) return JSON.stringify(addition);
    const parsed = parseInlineClaudeSettings(existing);
    return parsed ? JSON.stringify(mergeClaudeLaunchSettings(parsed, addition)) : null;
  };
  let nextArgs = args;
  if (isClaudeBinaryCommand(command)) {
    const index = args.findIndex((arg) => arg === "--settings" || arg.startsWith("--settings="));
    if (index < 0) {
      nextArgs = ["--settings", JSON.stringify(addition), ...args];
    } else {
      const inline = args[index]!.startsWith("--settings=");
      const merged = mergeInline(inline ? args[index]!.slice("--settings=".length) : args[index + 1] ?? null);
      if (merged) {
        nextArgs = args.slice();
        if (inline) nextArgs[index] = `--settings=${merged}`;
        else nextArgs[index + 1] = merged;
      }
    }
    // The lane line rides the system prompt DAEX already appends.
    if (!settings.claudeAllowOwnWorktrees) {
      const promptIndex = nextArgs.indexOf("--append-system-prompt");
      if (promptIndex >= 0 && typeof nextArgs[promptIndex + 1] === "string") {
        nextArgs = nextArgs === args ? args.slice() : nextArgs;
        nextArgs[promptIndex + 1] = `${nextArgs[promptIndex + 1]}\n\n${CLAUDE_LANES_NOT_WORKTREES_PROMPT}`;
      }
    }
  } else if (command?.trim()) {
    const commandLineIndex = shellCommandLineArgIndex(args);
    if (commandLineIndex >= 0) {
      const line = args[commandLineIndex]!;
      const rewritten = withClaudeSettingsInCommandLine(line, mergeInline);
      if (rewritten !== line) {
        nextArgs = args.slice();
        nextArgs[commandLineIndex] = rewritten;
      }
    }
  }
  const nextStartup = startupCommand.trim()
    ? withClaudeSettingsInCommandLine(startupCommand, mergeInline)
    : startupCommand;
  return { args: nextArgs, startupCommand: nextStartup };
}

function isPersistedChatToolType(toolType: TerminalToolType | null): boolean {
  return toolType === "codex-chat"
    || toolType === "claude-chat"
    || toolType === "opencode-chat"
    || toolType === "cursor"
    || toolType === "droid-chat"
    || toolType === "muse-chat"
    || toolType === "qwen-chat"
    || toolType === "kimi-chat"
    || toolType === "grok-chat"
    || toolType === "copilot-chat"
    || toolType === "devin-chat"
    || toolType === "antigravity-chat";
}

function inferSessionCwdFromTranscriptPath(transcriptPath: string | null | undefined): string | null {
  if (!transcriptPath) return null;
  const normalized = transcriptPath.replace(/\\/g, "/");
  const markerIndex = Math.max(...ADE_DIR_NAMES.map((name) => normalized.indexOf(`/${name}/transcripts/`)));
  if (markerIndex < 0) return null;
  return transcriptPath.slice(0, markerIndex) || null;
}

function withResolvedCliLaunchPath(
  env: NodeJS.ProcessEnv,
  options: { includeInteractiveShell?: boolean } = {},
): NodeJS.ProcessEnv {
  const next = { ...env };
  setPathEnvValue(next, augmentProcessPathWithShellAndKnownCliDirs({
    env: next,
    includeInteractiveShell: options.includeInteractiveShell,
  }));
  return next;
}

function isCodexCliUpdateTranscript(text: string): boolean {
  const normalized = stripAnsi(text).replace(/\r/g, "\n").toLowerCase();
  if (!normalized.trim()) return false;
  return normalized.includes("update available!")
    || normalized.includes("updating codex via")
    || normalized.includes("npm install -g @openai/codex")
    || normalized.includes("update ran successfully! please restart codex")
    || normalized.includes("please restart codex");
}

function hasProviderStorageBackfillEvidence(provider: TerminalResumeProvider, text: string): boolean {
  const visible = stripAnsi(text).replace(/\r/g, "\n");
  const normalized = visible.toLowerCase();
  if (!normalized.trim()) return false;
  if (provider === "codex") {
    if (isCodexCliUpdateTranscript(visible)) return false;
    return /OpenAI Codex/i.test(visible)
      || /\bmodel:\s*(?!loading\b)\S+/i.test(visible)
      || visible.includes("›");
  }
  if (provider === "claude") {
    return normalized.includes("claude code") || visible.includes("❯");
  }
  if (provider === "droid") {
    return /\bfactory droid\b/i.test(visible)
      || /\bdroid\s+(?:session|chat|workspace|permission|autonomy|mode|ready)\b/i.test(visible);
  }
  if (provider === "pi") {
    if (
      normalized.includes("login required")
      || normalized.includes("authentication required")
      || normalized.includes("not authenticated")
      || normalized.includes("please log in")
      || normalized.includes("sign in")
      || normalized.includes("api key required")
      || normalized.includes("no api key")
      || normalized.includes("provider not configured")
      || normalized.includes("no provider configured")
    ) return false;
    return /\bpi\b.*(?:what do you want|message|thinking|model)/i.test(visible)
      || /\bpi\s*[›❯]/i.test(visible);
  }
  if (provider === "muse") {
    // Muse draws `Muse Code <version>` above its composer on every start and
    // resume (1.4.7). A terminal that never got past that has no session.
    return /\bMuse Code \d+\.\d+/u.test(visible);
  }
  if (provider === "cursor") {
    // Cursor draws "ctrl+c to stop" only while a turn runs (2026.10.16 and
    // 2026.11.22). A terminal that never sent a message has no chat to resume.
    return normalized.includes("ctrl+c to stop");
  }
  if (provider === "opencode") {
    if (
      normalized.includes("login required")
      || normalized.includes("authentication required")
      || normalized.includes("not authenticated")
      || normalized.includes("please log in")
      || normalized.includes("sign in")
      || normalized.includes("api key required")
      || normalized.includes("no api key")
      || normalized.includes("provider not configured")
      || normalized.includes("no provider configured")
      || normalized.includes("update available")
      || normalized.includes("update required")
    ) {
      return false;
    }
    return /^\s*opencode\s*$/im.test(visible)
      || normalized.includes("message opencode")
      || normalized.includes("what do you want")
      || normalized.includes("thought for")
      || normalized.includes("tokens");
  }
  return false;
}

function resumeProviderDisplayName(provider: TerminalResumeProvider): string {
  return providerDisplayLabel(provider, "Agent");
}

const MAX_TRANSCRIPT_BYTES = 16 * 1024 * 1024;
const TRANSCRIPT_ROLLOVER_TARGET_BYTES = MAX_TRANSCRIPT_BYTES / 2;
const TRANSCRIPT_ROLLOVER_STATE_VERSION = 1;
const RESUME_TARGET_MISSING_COOLDOWN_MS = 10 * 60_000;
const RESUME_SCAN_WINDOW_MS = 60_000;
/** A terminal printing at least this much per window counts as busy for flow control. */
const PTY_BUSY_OUTPUT_WINDOW_MS = 200;
const PTY_BUSY_OUTPUT_CHARS = 16 * 1024;
const RESUME_SCAN_BUFFER_CHARS = 12_000;
const RESUME_SCAN_INTERVAL_MS = 250;
/** Muse writes its session folder at TUI start; the tail covers a slow first launch. */
const MUSE_CAPTURE_POLL_DELAYS_MS = [1_500, 4_000, 10_000, 25_000, 60_000] as const;
const MUSE_CAPTURE_MAX_START_DELTA_MS = 120_000;
/** Devin opens its session at the first message, which can come long after the TUI starts. */
const DEVIN_CAPTURE_POLL_DELAYS_MS = [3_000, 10_000, 30_000, 60_000, 120_000, 300_000, 600_000, 1_200_000] as const;

type TranscriptRolloverState = {
  version: typeof TRANSCRIPT_ROLLOVER_STATE_VERSION;
  baseOffset: number;
  retainedBytes: number;
};

type TranscriptRolloverJournal = {
  version: typeof TRANSCRIPT_ROLLOVER_STATE_VERSION;
  previousBaseOffset: number;
  previousRetainedBytes: number;
  nextBaseOffset: number;
  nextRetainedBytes: number;
};

type ResolvedTranscriptRolloverState = TranscriptRolloverState & {
  recoveredJournal: boolean;
};

function transcriptRolloverStatePath(transcriptPath: string): string {
  return `${transcriptPath}.rollover.json`;
}

function transcriptRolloverJournalPath(transcriptPath: string): string {
  return `${transcriptPath}.rollover.pending.json`;
}

function transcriptRolloverBackupPath(transcriptPath: string): string {
  return `${transcriptPath}.rollover.previous`;
}

function transcriptRolloverTempPattern(transcriptPath: string): RegExp {
  const escapedName = path.basename(transcriptPath).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `^${escapedName}(?:\\.rollover(?:\\.pending)?\\.json)?\\.\\d+\\.[^.]+\\.tmp$`,
  );
}

function removeTranscriptRolloverTempFilesSync(transcriptPath: string): void {
  const directory = path.dirname(transcriptPath);
  const pattern = transcriptRolloverTempPattern(transcriptPath);
  let names: string[] = [];
  try {
    names = fs.readdirSync(directory);
  } catch {
    return;
  }
  for (const name of names) {
    if (!pattern.test(name)) continue;
    try {
      fs.unlinkSync(path.join(directory, name));
    } catch {
      // Best-effort cleanup of a temp file left by an interrupted atomic write.
    }
  }
}

function removeTranscriptRolloverArtifactsSync(transcriptPath: string): void {
  for (const artifactPath of [
    transcriptRolloverStatePath(transcriptPath),
    transcriptRolloverJournalPath(transcriptPath),
    transcriptRolloverBackupPath(transcriptPath),
  ]) {
    try {
      fs.unlinkSync(artifactPath);
    } catch {
      // Deletion is best effort and idempotent.
    }
  }
  removeTranscriptRolloverTempFilesSync(transcriptPath);
}

/**
 * A shell's transcript files: the log, its compressed generation, and rollover
 * leftovers. Returns the files that exist but could not be removed (a missing
 * file is the goal state, not a failure).
 */
function removeShellTranscriptFilesSync(transcriptPath: string): Array<{ path: string; code: string }> {
  const failed: Array<{ path: string; code: string }> = [];
  for (const filePath of [transcriptPath, `${transcriptPath}.gz`]) {
    try {
      fs.unlinkSync(filePath);
    } catch (error) {
      const code = typeof error === "object" && error != null && "code" in error
        ? String((error as { code?: unknown }).code ?? "")
        : "";
      if (code !== "ENOENT") failed.push({ path: filePath, code });
    }
  }
  removeTranscriptRolloverArtifactsSync(transcriptPath);
  return failed;
}

function isSafeTranscriptOffset(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function parseTranscriptRolloverState(raw: unknown): TranscriptRolloverState | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<TranscriptRolloverState>;
  if (
    candidate.version !== TRANSCRIPT_ROLLOVER_STATE_VERSION
    || !isSafeTranscriptOffset(candidate.baseOffset)
    || !isSafeTranscriptOffset(candidate.retainedBytes)
  ) return null;
  return candidate as TranscriptRolloverState;
}

function parseTranscriptRolloverJournal(raw: unknown): TranscriptRolloverJournal | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<TranscriptRolloverJournal>;
  if (
    candidate.version !== TRANSCRIPT_ROLLOVER_STATE_VERSION
    || !isSafeTranscriptOffset(candidate.previousBaseOffset)
    || !isSafeTranscriptOffset(candidate.previousRetainedBytes)
    || !isSafeTranscriptOffset(candidate.nextBaseOffset)
    || !isSafeTranscriptOffset(candidate.nextRetainedBytes)
  ) return null;
  return candidate as TranscriptRolloverJournal;
}

function readJsonFileBestEffort(filePath: string): unknown {
  try {
    return JSON.parse(String(fs.readFileSync(filePath, "utf8")));
  } catch {
    return null;
  }
}

/**
 * Resolve the logical byte window represented by the retained file. Old
 * transcripts have no sidecar and therefore retain the legacy [0, size)
 * mapping. The small journal makes the file replacement + sidecar update
 * recoverable if the process exits between those two atomic renames.
 */
function loadTranscriptRolloverStateSync(
  transcriptPath: string,
  retainedBytes: number,
): ResolvedTranscriptRolloverState {
  const state = parseTranscriptRolloverState(
    readJsonFileBestEffort(transcriptRolloverStatePath(transcriptPath)),
  );
  const journal = parseTranscriptRolloverJournal(
    readJsonFileBestEffort(transcriptRolloverJournalPath(transcriptPath)),
  );

  if (journal) {
    if (state?.baseOffset === journal.nextBaseOffset) {
      return { ...state, retainedBytes, recoveredJournal: true };
    }
    // During replacement the previous file is atomically renamed aside before
    // the new retained tail takes its place. Presence of both files therefore
    // identifies the new generation even when old/new byte sizes are equal.
    if (fs.existsSync(transcriptRolloverBackupPath(transcriptPath)) && fs.existsSync(transcriptPath)) {
      return {
        version: TRANSCRIPT_ROLLOVER_STATE_VERSION,
        baseOffset: journal.nextBaseOffset,
        retainedBytes,
        recoveredJournal: true,
      };
    }
    return {
      version: TRANSCRIPT_ROLLOVER_STATE_VERSION,
      baseOffset: journal.previousBaseOffset,
      retainedBytes,
      recoveredJournal: true,
    };
  }

  return {
    version: TRANSCRIPT_ROLLOVER_STATE_VERSION,
    baseOffset: state?.baseOffset ?? 0,
    retainedBytes,
    recoveredJournal: false,
  };
}

async function writeFileDurableTemp(filePath: string, data: Buffer | string): Promise<string> {
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  let handle: fs.promises.FileHandle | null = null;
  try {
    handle = await fs.promises.open(tmpPath, "wx", 0o600);
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    handle = null;
    return tmpPath;
  } catch (error) {
    await handle?.close().catch(() => {});
    await fs.promises.unlink(tmpPath).catch(() => {});
    throw error;
  }
}

async function writeFileAtomicAsync(filePath: string, data: Buffer | string): Promise<void> {
  const tmpPath = await writeFileDurableTemp(filePath, data);
  try {
    await fs.promises.rename(tmpPath, filePath);
  } catch (error) {
    await fs.promises.unlink(tmpPath).catch(() => {});
    throw error;
  }
}

async function restoreInterruptedTranscriptReplacement(transcriptPath: string): Promise<void> {
  const journal = parseTranscriptRolloverJournal(
    readJsonFileBestEffort(transcriptRolloverJournalPath(transcriptPath)),
  );
  if (!journal) return;
  const backupPath = transcriptRolloverBackupPath(transcriptPath);
  if (!fs.existsSync(backupPath) || fs.existsSync(transcriptPath)) return;
  await fs.promises.rename(backupPath, transcriptPath);
}

async function clearCompletedTranscriptRolloverTransaction(transcriptPath: string): Promise<void> {
  const backupPath = transcriptRolloverBackupPath(transcriptPath);
  try {
    await fs.promises.unlink(backupPath);
  } catch {
    // Keep the journal if a material backup still exists; the next process can
    // retry cleanup without mistaking the backup for an active transaction.
    if (fs.existsSync(backupPath)) return;
  }
  await fs.promises.unlink(transcriptRolloverJournalPath(transcriptPath)).catch(() => {});
}

async function readFileTailBuffer(filePath: string, maxBytes: number): Promise<{ tail: Buffer; size: number }> {
  let handle: fs.promises.FileHandle | null = null;
  try {
    handle = await fs.promises.open(filePath, "r");
    const stat = await handle.stat();
    const size = Math.max(0, Number(stat.size) || 0);
    const start = Math.max(0, size - Math.max(0, maxBytes));
    const buffer = Buffer.alloc(size - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    return { tail: buffer.subarray(0, Math.max(0, bytesRead)), size };
  } finally {
    await handle?.close().catch(() => {});
  }
}

function utf8SafeTail(buffer: Buffer, maxBytes: number): Buffer {
  let start = Math.max(0, buffer.length - Math.max(0, maxBytes));
  while (start < buffer.length && (buffer[start]! & 0b1100_0000) === 0b1000_0000) {
    start += 1;
  }
  return buffer.subarray(start);
}

function utf8CompletePrefixLength(buffer: Buffer): number {
  if (buffer.length === 0) return 0;
  let lead = buffer.length - 1;
  while (lead >= 0 && (buffer[lead]! & 0b1100_0000) === 0b1000_0000) {
    lead -= 1;
  }
  if (lead < 0) return 0;
  const leadByte = buffer[lead]!;
  const expectedLength = (leadByte & 0b1000_0000) === 0
    ? 1
    : (leadByte & 0b1110_0000) === 0b1100_0000
      ? 2
      : (leadByte & 0b1111_0000) === 0b1110_0000
        ? 3
        : (leadByte & 0b1111_1000) === 0b1111_0000
          ? 4
          : 1;
  return lead + expectedLength <= buffer.length ? buffer.length : lead;
}

function decodeTranscriptPage(
  page: Buffer,
  startOffset: number,
  boundary: number,
): { data: string; startOffset: number; endOffset: number } {
  const completeEnd = utf8CompletePrefixLength(page);
  if (completeEnd <= boundary) {
    const emptyOffset = startOffset + completeEnd;
    return { data: "", startOffset: emptyOffset, endOffset: emptyOffset };
  }
  return {
    data: page.subarray(boundary, completeEnd).toString("utf8"),
    startOffset: startOffset + boundary,
    endOffset: startOffset + completeEnd,
  };
}

function isNoSpaceError(error: unknown): boolean {
  const code = typeof error === "object" && error != null && "code" in error
    ? String((error as { code?: unknown }).code ?? "")
    : "";
  if (code === "ENOSPC" || code === "EDQUOT") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /\b(ENOSPC|EDQUOT|no space left on device|disk quota exceeded)\b/i.test(message);
}

function getPtyHostReadyPromise(pty: IPty): Promise<void> | null {
  const ready = (pty as HostReadyPty).__adePtyHostReady;
  if (ready && typeof ready.then === "function") {
    return ready;
  }
  return null;
}

/**
 * A PTY once its host has started it. A hosted PTY whose host failed (it
 * exited, or timed out) already reported its exit before anyone listened, so
 * it is never returned: a caller that kept it would record a session as
 * running with no process behind it, a blank terminal that never ends.
 */
async function spawnPtyWhenReady(spawnPty: () => IPty): Promise<IPty> {
  const pty = spawnPty();
  const hostReady = getPtyHostReadyPromise(pty);
  if (hostReady) await hostReady;
  return pty;
}

function resumeTargetIdForProvider(
  session: TerminalSessionSummary,
  provider: TerminalResumeProvider,
): string | null {
  const metadataTargetId = session.resumeMetadata?.provider === provider
    ? sanitizeResumeTargetId(session.resumeMetadata.targetId ?? null)
    : null;
  if (metadataTargetId) return metadataTargetId;

  const parsedResumeCommand = parseTrackedCliResumeCommand(session.resumeCommand, session.toolType);
  return parsedResumeCommand?.provider === provider
    ? sanitizeResumeTargetId(parsedResumeCommand.targetId ?? null)
    : null;
}

const KIMI_WORKDIR_SLUG_MAX = 40;
const KIMI_BUCKET_ID_RE = /^wd_[a-z0-9._-]*_[0-9a-f]{12}$/;

function isWindowsAbsoluteKimiPath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+/.test(value);
}

/**
 * Kimi Code's session bucket name for a working directory, reproduced from
 * `encodeWorkDirKey` in kimi 0.39.1 (`packages/agent-core/src/session/store/
 * workdir-key.ts`): `wd_<slug>_<sha256(normalized)[:12]>`, where `normalized`
 * is `path.resolve(workDir)` (Windows: `win32.resolve` with `/` separators)
 * and `slug` is the lowercased basename with runs of `[^a-z0-9._-]` turned
 * into `-`, trimmed of `-`, capped at 40 characters (`workspace` when empty).
 * Checked against the real `~/.kimi-code/workspaces.json` entry
 * `wd_admin_2151c536b962` for `/Users/admin`.
 */
export function kimiWorkDirKey(workDir: string): string {
  const normalized = isWindowsAbsoluteKimiPath(workDir)
    ? path.win32.resolve(workDir).replaceAll("\\", "/")
    : path.posix.resolve(workDir);
  const base = normalized.split("/").filter(Boolean).pop() ?? "";
  let slug = base.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  slug = slug.slice(0, KIMI_WORKDIR_SLUG_MAX).replace(/^-+|-+$/g, "");
  if (slug === "" || slug === "." || slug === "..") slug = "workspace";
  const hash = createHash("sha256").update(normalized).digest("hex").slice(0, 12);
  return `wd_${slug}_${hash}`;
}

export type KimiSessionCandidate = {
  id: string;
  sessionDir: string;
  /** When the session began: `state.json` createdAt, else the folder's birth time. */
  createdAtMs: number;
  /** `state.json` `workDir` (or legacy `custom.cwd`), when recorded. */
  recordedCwd: string | null;
};

function kimiCwdSpellings(cwd: string): string[] {
  const spellings = [path.resolve(cwd)];
  try {
    const real = fs.realpathSync.native(cwd);
    if (!spellings.includes(real)) spellings.push(real);
  } catch {
    // A cwd that no longer exists still has its resolved spelling.
  }
  return spellings;
}

function kimiTimestampMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    // Seconds vs milliseconds: anything before 2001 in ms is a seconds value.
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * List the Kimi sessions stored for `cwd`, reading Kimi's real layout:
 * `<kimiHome>/sessions/wd_<slug>_<hash12>/<sessionId>/` holding `state.json`,
 * `agents/main/wire.jsonl` (legacy: `context.jsonl`). The bucket comes from
 * {@link kimiWorkDirKey} for each spelling of the cwd, plus any entry of
 * Kimi's workspace registry (`projects.json`, older `workspaces.json`) whose
 * `root` is the cwd — Kimi can alias a workspace to an id it minted earlier.
 */
export function listKimiSessionCandidates(args: { kimiHome: string; cwd: string }): KimiSessionCandidate[] {
  const sessionsBase = path.join(args.kimiHome, "sessions");
  const spellings = kimiCwdSpellings(args.cwd);
  const bucketIds = new Set(spellings.map((spelling) => kimiWorkDirKey(spelling)));
  // No or unreadable registry: the computed bucket still applies.
  for (const [id, root] of readKimiWorkspaceRoots(args.kimiHome)) {
    // The id becomes a folder name: only Kimi's own `wd_<slug>_<hash>` shape,
    // so a hand-edited entry cannot point the scan outside `sessions/`.
    if (KIMI_BUCKET_ID_RE.test(id) && spellings.some((spelling) => pathsEqual(root, spelling))) bucketIds.add(id);
  }

  const candidates: KimiSessionCandidate[] = [];
  for (const bucketId of bucketIds) {
    const bucketDir = path.join(sessionsBase, bucketId);
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(bucketDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const id = entry.name;
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{2,127}$/.test(id) || !sanitizeResumeTargetId(id)) continue;
      const sessionDir = path.join(bucketDir, id);
      let state: Record<string, unknown> | null = null;
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(sessionDir, "state.json"), "utf8")) as unknown;
        state = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
      } catch {
        state = null;
      }
      const hasHistory = [
        path.join(sessionDir, "agents", "main", "wire.jsonl"),
        path.join(sessionDir, "context.jsonl"),
      ].some((file) => fs.existsSync(file));
      // Neither a state file nor a history file: not a session (yet).
      if (!state && !hasHistory) continue;
      const custom = state?.custom && typeof state.custom === "object" ? state.custom as Record<string, unknown> : null;
      const recordedCwdRaw = typeof state?.workDir === "string"
        ? state.workDir
        : typeof custom?.cwd === "string" ? custom.cwd : "";
      let createdAtMs = kimiTimestampMs(state?.createdAt) ?? kimiTimestampMs(state?.created_at);
      if (createdAtMs == null) {
        try {
          const stat = fs.statSync(sessionDir);
          createdAtMs = stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs;
        } catch {
          continue;
        }
      }
      candidates.push({
        id,
        sessionDir,
        createdAtMs,
        recordedCwd: recordedCwdRaw.trim() ? recordedCwdRaw.trim() : null,
      });
    }
  }
  return candidates;
}

/**
 * Pick the Kimi session a tracked launch created: born inside the launch
 * window, recorded for this cwd (when it records one), and not already adopted
 * by another terminal. A session that proved its cwd outranks one that did not.
 */
export function selectKimiLaunchSession(args: {
  candidates: readonly KimiSessionCandidate[];
  cwd: string;
  startedAtMs: number | null;
  excludedIds: ReadonlySet<string>;
  maxStartDeltaMs: number;
}): (KimiSessionCandidate & { cwdMatched: boolean }) | null {
  const spellings = kimiCwdSpellings(args.cwd);
  const eligible: Array<KimiSessionCandidate & { cwdMatched: boolean }> = [];
  for (const candidate of args.candidates) {
    if (args.excludedIds.has(candidate.id)) continue;
    if (args.startedAtMs !== null) {
      // A session born before this PTY started belongs to an earlier run.
      if (candidate.createdAtMs < args.startedAtMs - 1_000) continue;
      if (candidate.createdAtMs - args.startedAtMs > args.maxStartDeltaMs) continue;
    }
    if (candidate.recordedCwd && !spellings.some((spelling) => pathsEqual(candidate.recordedCwd!, spelling))) continue;
    eligible.push({ ...candidate, cwdMatched: candidate.recordedCwd !== null });
  }
  eligible.sort((a, b) => {
    if (a.cwdMatched !== b.cwdMatched) return a.cwdMatched ? -1 : 1;
    if (args.startedAtMs === null) return b.createdAtMs - a.createdAtMs;
    return Math.abs(a.createdAtMs - args.startedAtMs) - Math.abs(b.createdAtMs - args.startedAtMs);
  });
  return eligible[0] ?? null;
}

export type PiStorageSessionCandidate = {
  id: string;
  /** Native header cwd. A candidate without one can never be owned. */
  cwd?: string | null;
  sourcePath?: string | null;
  createdAt?: number | null;
  updatedAt?: number | null;
};

/**
 * Pick the native Pi session that belongs to a launch.
 *
 * Implicit and fork launches begin with a directory creation lease because Pi
 * does not expose their JSONL path until it writes the header. A timestamp-only
 * lookup is unsafe: a recent session that predates the launch (or a fork's
 * parent) can win. The snapshot/parent exclusions are therefore part of the
 * selector's contract, not a caller-side hint.
 */
export function selectPiStorageSessionCandidate(args: {
  candidates: readonly PiStorageSessionCandidate[];
  /**
   * Working directory that must own the session, compared exactly. Discovery
   * scopes by containment so a project's whole tree is browsable, but a lane
   * worktree sits inside the primary lane's root — selecting by containment
   * would hand one directory's launch a session belonging to another, which
   * every downstream consumer then rejects.
   */
  cwd: string;
  startedAt?: string | null;
  maxStartDeltaMs?: number;
  excludedIds?: ReadonlySet<string>;
  excludedFiles?: ReadonlySet<string>;
  /** Called only for candidates that already passed every in-memory filter. */
  isOwnedByAnotherWriter?: (filePath: string) => boolean;
}): { id: string; filePath: string | null } | null {
  const requestedStartedAtMs = Date.parse(args.startedAt ?? "");
  const hasStartedAt = Number.isFinite(requestedStartedAtMs);
  let best: { candidate: PiStorageSessionCandidate; score: number; timestamp: number } | null = null;

  for (const candidate of args.candidates) {
    const id = sanitizeResumeTargetId(candidate.id);
    if (!id || args.excludedIds?.has(id)) continue;
    if (!piSessionHeaderMatchesCwd({ cwd: candidate.cwd ?? "" }, args.cwd)) continue;
    const sourcePath = typeof candidate.sourcePath === "string" && candidate.sourcePath.trim()
      ? candidate.sourcePath.trim()
      : null;
    if (sourcePath && args.excludedFiles) {
      let excluded = false;
      for (const excludedFile of args.excludedFiles) {
        if (pathsEqual(sourcePath, excludedFile)) {
          excluded = true;
          break;
        }
      }
      if (excluded) continue;
    }
    // Matching against a launch time compares CREATION times only. A session
    // created days ago whose file was appended to a moment ago has a current
    // mtime, and scoring on that let a fresh terminal adopt an old transcript
    // — including one an ADE chat had just written to, now that chat and CLI
    // share a single native store.
    const timestamp = hasStartedAt
      ? candidate.createdAt ?? 0
      : candidate.createdAt ?? candidate.updatedAt ?? 0;
    if (!Number.isFinite(timestamp) || timestamp <= 0) continue;
    if (sourcePath && args.isOwnedByAnotherWriter?.(sourcePath)) continue;
    const score = hasStartedAt ? Math.abs(timestamp - requestedStartedAtMs) : 0;
    if (hasStartedAt && typeof args.maxStartDeltaMs === "number" && score > args.maxStartDeltaMs) continue;
    if (
      !best
      || (hasStartedAt ? score < best.score : timestamp > best.timestamp)
      || (hasStartedAt && score === best.score && timestamp > best.timestamp)
    ) {
      best = { candidate, score, timestamp };
    }
  }

  if (!best) return null;
  return {
    id: sanitizeResumeTargetId(best.candidate.id)!,
    filePath: typeof best.candidate.sourcePath === "string" && best.candidate.sourcePath.trim()
      ? best.candidate.sourcePath.trim()
      : null,
  };
}

export function piForkParentIdFromCommand(command: string | null | undefined): string | null {
  const match = /(?:^|\s)--fork(?:=|\s+)(?:["']?)([^\s"']+)/iu.exec(command ?? "");
  return sanitizeResumeTargetId(match?.[1] ?? null);
}

export function createPtyService({
  projectRoot,
  transcriptsDir,
  laneService,
  sessionService,
  processRegistry,
  aiIntegrationService,
  projectConfigService,
  jevService,
  getLaneRuntimeEnv,
  getSessionLinearEnv,
  getSessionGithubEnv,
  getAdeCliAgentEnv,
  runtimeSocketPath,
  sessionActivityReportingEnabled,
  logger,
  broadcastData,
  broadcastExit,
  onSessionEnded,
  onSessionRuntimeSignal,
  onSessionAttentionRequested,
  onSessionAttentionResolved,
  diskPressureMonitor,
  launchRefusal,
  launchSpendNotice,
  releaseChatBrowser,
  appVersion,
  terminalShellPreferences,
  loadPty,
  disposePtyBackend
}: {
  projectRoot: string;
  transcriptsDir: string;
  laneService: ReturnType<typeof createLaneService>;
  sessionService: ReturnType<typeof createSessionService>;
  processRegistry?: ProcessRegistryService | null;
  aiIntegrationService?: ReturnType<typeof createAiIntegrationService>;
  projectConfigService?: ReturnType<typeof createProjectConfigService>;
  jevService?: JevService | null;
  getLaneRuntimeEnv?: (laneId: string) => Promise<Record<string, string>> | Record<string, string>;
  /**
   * Per-session Linear context env (`ADE_LINEAR_ISSUE_IDS`,
   * `ADE_LINEAR_CONTEXT_FILE`) for a CLI terminal agent, keyed by the session's
   * chat/session id. Lets a CLI agent read its attached Linear issues without
   * Linear creds, mirroring the SDK chat path's `buildAgentRuntimeEnv`.
   */
  getSessionLinearEnv?: (args: { sessionId: string; chatSessionId: string | null }) => Record<string, string> | null;
  /**
   * `GH_TOKEN` for `gh` from the ADE account's GitHub App sign-in, when the
   * shell's environment and `gh` have no GitHub sign-in of their own
   * (githubSessionEnv.ts). Given the environment the shell would get.
   */
  getSessionGithubEnv?: (env: NodeJS.ProcessEnv) => Promise<Record<string, string> | null>;
  getAdeCliAgentEnv?: (baseEnv?: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
  /** Exact RPC endpoint served by this runtime; absent endpoints disable activity reporting. */
  runtimeSocketPath?: string | null;
  /** Embedded runtimes without a served RPC socket cannot accept agent activity reports. */
  sessionActivityReportingEnabled?: boolean;
  logger: Logger;
  broadcastData: (ev: PtyDataEvent) => void;
  broadcastExit: (ev: PtyExitEvent) => void;
  onSessionEnded?: (args: { laneId: string; sessionId: string; exitCode: number | null }) => void;
  onSessionRuntimeSignal?: (args: {
    laneId: string;
    sessionId: string;
    runtimeState: TerminalRuntimeState;
    lastOutputPreview: string | null;
    at: string;
    /** The state comes from the CLI's own signals, not output timing. */
    exactTurnState?: boolean;
    /** Agents the CLI reported still running (Claude hooks); absent for a CLI without those hooks. */
    backgroundAgentIds?: string[];
  }) => void;
  onSessionAttentionRequested?: (args: { sessionId: string; message: string; source: "cli_prompt" }) => boolean;
  onSessionAttentionResolved?: (args: { laneId: string; sessionId: string }) => void;
  diskPressureMonitor?: DiskPressureMonitor | null;
  /**
   * A sentence when this host must not start a new process now, else null.
   * An ADE Cloud computer that the server deletes gives one
   * (`cloudDeleteFreeze.ts`): a terminal opened then would be lost with it.
   * Absent: no such refusal.
   */
  launchRefusal?: (() => string | null) | null;
  /**
   * The spend cap's sentence for a tracked agent CLI that just started, or
   * null. DAEX can't stop a CLI's turn, so a reached cap is said in the
   * terminal and never refuses the launch (`budgetCapService.checkSpendCap`
   * with surface `cli`).
   */
  launchSpendNotice?: ((args: { provider: string; laneId: string }) => Promise<string | null>) | null;
  /**
   * A tracked agent CLI with no owning chat ended: let go of anything it held
   * outside ADE (the brain detaches its `ade browser attach`).
   */
  releaseChatBrowser?: ((chatSessionId: string) => void) | null;
  /** ADE's version, published to terminals as `TERM_PROGRAM_VERSION`. */
  appVersion?: string | null;
  /**
   * The machine's default-shell choice for new user shells. Absent (tests,
   * older embedders): every shell uses Automatic, today's behaviour.
   */
  terminalShellPreferences?: TerminalShellPreferenceStore | null;
  loadPty: () => typeof ptyNs;
  disposePtyBackend?: () => void;
}) {
  const ptys = new Map<string, PtyEntry>();
  const stoppingPtys = new Map<string, StoppingPty>();

  function stopPtyAndTrackExit(ptyId: string, entry: PtyEntry): void {
    const pid = entry.pty.pid;
    const windows = process.platform === "win32";
    const knownPids = new Set<number>();
    const knownGroups = new Set<number>();
    if (pid > 0) knownPids.add(pid);
    if (!windows && pid > 1) knownGroups.add(pid);

    async function confirmExit({ processes, succeeded }: PtyTreeProcessScan): Promise<boolean> {
      for (const child of processes) {
        knownPids.add(child.pid);
        if (child.processGroupId > 1) knownGroups.add(child.processGroupId);
        if (child.foregroundProcessGroupId > 1) knownGroups.add(child.foregroundProcessGroupId);
      }
      if (!succeeded || !pid) {
        logger.warn("pty.dispose_exit_receipt_unavailable", { sessionId: entry.sessionId });
        if (pid > 0) {
          stopping.retry = {
            after: Date.now() + PTY_EXIT_SCAN_RETRY_MS,
            scan: () => collectPtyTreeProcesses(pid, knownGroups, knownPids).then(confirmExit),
          };
        }
        return false;
      }

      const ids = [...knownPids, ...Array.from(knownGroups, (group) => -group)];
      stopping.hasExited = () => ids.every((id) => {
        try {
          process.kill(id, 0);
          return false;
        } catch (error) {
          return (error as NodeJS.ErrnoException).code === "ESRCH";
        }
      });
      const deadline = Date.now() + 5_000;
      while (!stopping.hasExited() && Date.now() < deadline) await delay(100);
      if (stopping.hasExited()) {
        stoppingPtys.delete(ptyId);
        return true;
      }
      logger.warn("pty.dispose_exit_receipt_timed_out", { sessionId: stopping.sessionId });
      return false;
    }

    // On Windows, wait for taskkill's tree result before using node-pty's
    // fallback. Closing the ConPTY first can reparent its children.
    const scan = windows
      ? killWindowsProcessTreeAsync(pid, () => {
          logger.warn("pty.dispose_exit_receipt_tree_kill_failed", { sessionId: entry.sessionId });
        }).then((killed) => {
          if (!killed) terminatePtyProcessTree(entry, "SIGTERM", logger);
          return { processes: [], succeeded: killed };
        })
      : new Promise<PtyTreeProcessScan>((resolve) => {
          terminatePtyProcessTree(entry, "SIGTERM", logger, resolve);
        });
    const stopping: StoppingPty = {
      laneId: entry.laneId,
      sessionId: entry.sessionId,
      row: sessionService.get(entry.sessionId),
      confirmation: scan.then(confirmExit),
    };
    stoppingPtys.set(ptyId, stopping);
  }
  /**
   * The account a new CLI session starts on when it names none, the same pick
   * a new chat makes. Set once the chat service exists, which is created after
   * this service; until then a launch keeps the machine's own login.
   */
  let pickNewCliSessionAccount: ((provider: string, modelId: string | null) => string | null | undefined) | null = null;
  /**
   * Where a tracked CLI that moved to another machine now continues, or null.
   * Set once the chat service (which owns moves) exists; a resume of a moved
   * CLI is refused with it.
   */
  let movedAwayCliLock: ((sessionId: string) => { targetMachineName: string; targetSessionId: string } | null) | null = null;
  /**
   * A new CLI session that names no account starts on the one a new chat
   * would (smart balance, else the default), and its resume metadata records
   * it, so it keeps that account until it ends. A named account, a harness
   * preset, a stored key, a resume, or a session that already exists keeps
   * what it has.
   */
  const withNewCliSessionAccount = (args: PtyCreateArgs): PtyCreateArgs["runtimeCliLaunch"] => {
    const launch = args.runtimeCliLaunch;
    if (!launch || !pickNewCliSessionAccount) return launch;
    if (launch.instanceId?.trim() || launch.presetId?.trim() || launch.credentialId?.trim()) return launch;
    if (args.resumeMetadata) return launch;
    const requestedSessionId = typeof args.sessionId === "string" ? args.sessionId.trim() : "";
    if (requestedSessionId && sessionService.get(requestedSessionId)) return launch;
    const instanceId = pickNewCliSessionAccount(String(launch.provider), launch.model?.trim() || null);
    return instanceId ? { ...launch, instanceId } : launch;
  };
  const runtimeStates = new Map<string, RuntimeStateEntry>();
  const dataListeners = new Set<PtyDataListener>();
  const exitListeners = new Set<PtyExitListener>();
  const transcriptDependentWorkBySession = new Map<string, Promise<void>>();
  const terminalChatSessions = new Map<string, string>();
  const activeTerminalByChatSession = new Map<string, string>();
  const activeAuxiliaryTerminalByChatSession = new Map<string, string>();
  const missingResumeTargetBackfillFailures = new Map<string, { toolType: TerminalToolType | null; checkedAtMs: number }>();
  const claudeTitleCaptureKeys = new Set<string>();
  const resumeRuntimeFlights = new Map<string, Promise<PtyCreateResult>>();
  const submitInputFlights = new Map<string, Promise<boolean>>();
  // Dedup concurrent reattachChatCli calls for the same chatSessionId so we
  // never spawn two PTYs racing to `claude --resume <same-id>`.
  const reattachChatCliFlights = new Map<string, Promise<ChatTerminalReattachResult>>();
  let ptyDataSummaryTimer: ReturnType<typeof setTimeout> | null = null;
  let ptyDataSummaryStartedAt = Date.now();
  let ptyDataChunkCount = 0;
  let ptyDataBatchCount = 0;
  let ptyDataCharCount = 0;
  let ptyDataMaxBatchChars = 0;
  const terminalSnapshotDir = path.join(resolveProjectAdeDir(projectRoot), "cache", "terminal-snapshots");
  const ownerPid = processRegistry?.pid ?? null;
  const ownerProcessStartedAt = processRegistry?.startedAt ?? null;
  /**
   * Which tracked CLIs have a turn running, by their own exact signal, kept on
   * disk so the next runtime can tell them to continue after a crash
   * (`cliReopenAfterRestart.ts`). Keyed by the same owner the session rows get.
   */
  let cliTurnRecordFailureLogged = false;
  const cliTurnRecorder = ownerPid != null
    ? createCliTurnRecorder(projectRoot, { pid: ownerPid, ownerStartedAt: ownerProcessStartedAt }, (error) => {
        if (cliTurnRecordFailureLogged) return;
        cliTurnRecordFailureLogged = true;
        logger.warn("pty.cli_turn_record_failed", { error: error instanceof Error ? error.message : String(error) });
      })
    : null;
  /**
   * The one rule for "this CLI is owed a continue if it stops now". Its own
   * exact turn report (Claude hooks, Codex OSC) says working, or it reported
   * background agents (Claude hooks) that still count as live: the stop kills
   * them, and the CLI would wait for their report forever. An agent older than
   * `CLI_SUBAGENT_LIVE_MAX_AGE_MS` does not count: its stop most likely never
   * reached ADE. A CLI with no exact report counts only with `screenFallback`
   * (a planned stop): still printing and not at its prompt, or live agents.
   */
  const cliTurnOwedContinue = (
    entry: PtyEntry,
    options: { screenFallback?: TerminalResumeProvider | null } = {},
  ): boolean => {
    const agentsLive = oldestCountedCliSubagentStart(entry.cliSubagents, Date.now()) != null;
    const turn = entry.cliTurn;
    if (turn && isExactCliTurnSource(turn.source)) return turn.phase === "working" || agentsLive;
    const provider = options.screenFallback;
    if (provider == null) return false;
    const screenRunning = runtimeStates.get(entry.sessionId)?.state === "running"
      && !agentCliInputReadyNow(entry.sessionId, provider);
    return screenRunning || agentsLive;
  };
  /**
   * Only an exact signal counts as running: a turn guessed from output is not
   * evidence enough to continue it (see `cliTurnOwedContinue`). A CLI with no
   * exact signal (Cursor), or one before its first report, whose guess is in a turn someone started (a
   * submitted line, not startup chatter or a repaint) is recorded as
   * `guessed`: after a crash it is told why it came back, not to continue.
   * While live agents alone keep it owed, it is checked again when the oldest
   * of them stops counting, so an idle CLI does not stay recorded as mid-turn.
   */
  const recordCliTurnRunning = (entry: PtyEntry): void => {
    if (!cliTurnRecorder || !entry.tracked) return;
    if (entry.cliSubagentRecheckTimer) {
      clearTimeout(entry.cliSubagentRecheckTimer);
      entry.cliSubagentRecheckTimer = null;
    }
    const running = !entry.disposed && cliTurnOwedContinue(entry);
    const guessed = !running
      && !entry.disposed
      && entry.cliTurn != null
      && !isExactCliTurnSource(entry.cliTurn.source)
      && cliTurnInProgress(entry);
    cliTurnRecorder.setTurn(entry.sessionId, running ? "running" : guessed ? "guessed" : null);
    // The next brain opens this project at once if this one crashes mid-turn.
    noteLiveTurn(projectRoot, `cli:${entry.sessionId}`, running);
    const oldestAgent = running ? oldestCountedCliSubagentStart(entry.cliSubagents, Date.now()) : null;
    if (oldestAgent != null) {
      const timer = setTimeout(() => {
        entry.cliSubagentRecheckTimer = null;
        recordCliTurnRunning(entry);
      }, Math.max(0, oldestAgent + CLI_SUBAGENT_LIVE_MAX_AGE_MS - Date.now()) + 1_000);
      timer.unref?.();
      entry.cliSubagentRecheckTimer = timer;
    }
  };
  /**
   * The tracked agent CLIs still open here, for the project's next runtime to
   * reopen (`cliReopenAfterRestart.ts`), each with whether it is owed a
   * continue. Mid-turn, by the best signal the CLI gives: its own turn report
   * (Claude hooks, Codex OSC) when it has one, else still printing and not at
   * its prompt. Claude draws its input box while it works, so for it the
   * screen check alone misses any quiet moment. A CLI waiting on background
   * agents it started (Stop came when they started) is owed one too: the stop
   * kills them, and it would wait for their report forever. Waiting on the
   * person (a permission prompt, a question) is not a turn to continue, but
   * it is kept (`awaitingUser`): the stop clears the row's raised hand, and
   * the reopened CLI is told why its prompt is gone. When in doubt it only
   * reopens: a message typed into an idle CLI spends a turn nobody asked
   * for. A CLI ADE cannot reopen (Devin) is left out, with one line.
   */
  const plannedCliReopenEntries = (): CliReopenEntry[] => {
    const entries: CliReopenEntry[] = [];
    for (const entry of ptys.values()) {
      if (entry.disposed || !entry.tracked || !isTrackedAgentCliToolType(entry.toolTypeHint)) continue;
      const session = sessionService.get(entry.sessionId);
      if (!session || session.archivedAt || !isTrackedAgentCliToolType(session.toolType)) continue;
      if (!trackedCliReopensAfterRestart(session.toolType)) {
        logger.info("pty.cli_reopen_not_supported", { sessionId: entry.sessionId, toolType: session.toolType });
        // Its terminal ends with the stop; the line it keeps says why it stays closed.
        entry.processOutputData?.(`\r\n${CLI_NOT_REOPENED_NOTICE}\r\n`);
        continue;
      }
      const provider = session.resumeMetadata?.provider ?? providerFromTool(session.toolType);
      const turnQuestion = entry.cliTurn?.phase === "needs-input";
      const waiting = Boolean(session.attentionRequestedAt) || turnQuestion;
      // A CLI that never got a prompt has nothing to continue or explain,
      // whatever its row says (Grok's consent raises its hand before any prompt).
      const neverPrompted = cliNeverPrompted(entry);
      // A vendor's own question (consent, first run, sign-in, launch dialog)
      // is no turn's question: the reopened CLI asks it again.
      const vendorPrompt = waiting && !turnQuestion && (
        entry.vendorPromptShown === true
        || vendorQuestionOnScreen(entry, provider)
        || (provider != null && launchDialogVisible(entry, provider))
      );
      // Written only for a real wait on the person: an older runtime that
      // takes this list reads `awaitingUser` alone.
      const awaitingUser = waiting && !vendorPrompt && !neverPrompted;
      const midTurn = provider != null
        && !waiting
        && !neverPrompted
        && cliTurnOwedContinue(entry, { screenFallback: provider });
      entries.push({
        sessionId: entry.sessionId,
        midTurn,
        ...(awaitingUser ? { awaitingUser: true as const } : {}),
        ...(vendorPrompt ? { vendorPrompt: true as const } : {}),
        ...(neverPrompted ? { neverPrompted: true as const } : {}),
      });
    }
    return entries;
  };
  // A planned brain stop saves this list first, before any slow teardown.
  const unregisterPlannedStopCliSource = registerPlannedStopCliSource(projectRoot, plannedCliReopenEntries);
  const piLeaseIdentity = processRegistry
    ? {
        processStartedAt: ownerProcessStartedAt,
        isProcessIdentityLive: (pid: number, startedAt: string) => processRegistry.isProcessIdentityLive(pid, startedAt),
      }
    : {};

  const getResourceAttribution = (): PtyResourceAttribution => {
    const liveEntries = Array.from(ptys.values()).filter((entry) => !entry.disposed);
    const roots: ResourceAttributionRoot[] = [];
    for (const entry of liveEntries) {
      const pid = entry.pty.pid;
      if (typeof pid !== "number" || !Number.isFinite(pid) || pid <= 0) continue;
      roots.push({ pid, kind: attributionRootKindForToolType(entry.toolTypeHint) });
    }
    return { activePtyCount: liveEntries.length, roots };
  };

  const isOwnedByLivePeerRuntime = (session: {
    ownerPid?: number | null;
    ownerProcessStartedAt?: string | null;
  }): boolean => {
    if (ownerPid == null) return false;
    if (session.ownerPid == null) return false;
    if (session.ownerPid === ownerPid) return false;
    const ownerStartedAt = typeof session.ownerProcessStartedAt === "string"
      ? session.ownerProcessStartedAt.trim()
      : "";
    if (ownerStartedAt) {
      return processRegistry?.isProcessIdentityLive(session.ownerPid, ownerStartedAt) === true;
    }
    return processRegistry?.isPidLive(session.ownerPid) === true;
  };

  /**
   * The saved default shell as a launch, or null for Automatic. A saved shell
   * that is gone (uninstalled, a moved Git install) falls back to Automatic
   * rather than failing the terminal; Settings says so.
   */
  const resolvePreferredShellSpec = async (
    mode: WindowsShellLaunchMode,
    context: { ptyId: string; sessionId: string },
  ): Promise<ShellSpec | null> => {
    if (!terminalShellPreferences) return null;
    try {
      const shellId = await terminalShellPreferences.readDefaultShellId();
      if (!shellId) return null;
      const shell = await terminalShellPreferences.findShell(shellId);
      if (!shell) {
        logger.warn("pty.default_shell_missing", { ...context, shellId });
        return null;
      }
      return shellSpecForInstalledShell(shell.path, mode);
    } catch (error) {
      logger.warn("pty.default_shell_resolve_failed", {
        ...context,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  };

  const readShellSettings = async (options: { refresh?: boolean } = {}): Promise<TerminalShellSettings> => {
    if (!terminalShellPreferences) throw new Error("Choosing a shell is not available on this machine.");
    const [defaultShellId, shells] = await Promise.all([
      terminalShellPreferences.readDefaultShellId(),
      terminalShellPreferences.listShells(options),
    ]);
    return {
      defaultShellId,
      savedShellMissing: Boolean(defaultShellId) && !shells.some((shell) => shell.id === defaultShellId),
      automaticShell: resolveShellCandidates("login")[0]?.file ?? null,
      shells,
    };
  };

  const safeTerminalSnapshotPathFor = (sessionId: string): string => {
    const safeName = sessionId.replace(/[^a-zA-Z0-9._-]/g, "_");
    return path.join(terminalSnapshotDir, `${safeName}.json`);
  };

  const fgColorMode = (cell: { isFgPalette(): boolean; isFgRGB(): boolean }): TerminalSnapshotCell["fgMode"] => {
    if (cell.isFgRGB()) return "rgb";
    if (cell.isFgPalette()) return "palette";
    return "default";
  };

  const bgColorMode = (cell: { isBgDefault(): boolean; isBgPalette(): boolean; isBgRGB(): boolean }): TerminalSnapshotCell["bgMode"] => {
    if (cell.isBgRGB()) return "rgb";
    if (cell.isBgPalette()) return "palette";
    return "default";
  };

  type TerminalCellLike = IBufferCell;

  const snapshotCellFromXtermCell = (cell: TerminalCellLike | undefined): TerminalSnapshotCell => {
    if (!cell || cell.getWidth() === 0 || cell.isInvisible()) {
      return { text: " ", fg: null, bg: null, fgMode: "default", bgMode: "default" };
    }
    const fgMode = fgColorMode(cell);
    const bgMode = bgColorMode(cell);
    return {
      text: cell.getChars() || " ",
      fg: fgMode === "default" ? null : cell.getFgColor(),
      bg: bgMode === "default" ? null : cell.getBgColor(),
      fgMode,
      bgMode,
      ...(cell.isBold() ? { bold: true } : {}),
      ...(cell.isDim() ? { dim: true } : {}),
      ...(cell.isItalic() ? { italic: true } : {}),
      ...(cell.isUnderline() ? { underline: true } : {}),
      ...(cell.isInverse() ? { inverse: true } : {}),
      ...(cell.isStrikethrough() ? { strikethrough: true } : {}),
    };
  };

  const visibleRowsFromTerminal = (terminal: HeadlessTerminalInstance): TerminalSnapshotRow[] => {
    const buffer = terminal.buffer.active;
    const start = Math.max(0, buffer.viewportY);
    const reusable = buffer.getNullCell() as unknown as TerminalCellLike;
    const rows: TerminalSnapshotRow[] = [];
    for (let y = 0; y < terminal.rows; y += 1) {
      const line = buffer.getLine(start + y);
      if (!line) {
        rows.push({ cells: [], text: "", wrapped: false });
        continue;
      }
      const cells: TerminalSnapshotCell[] = [];
      for (let x = 0; x < terminal.cols; x += 1) {
        cells.push(snapshotCellFromXtermCell(line.getCell(x, reusable) as unknown as TerminalCellLike | undefined));
      }
      rows.push({
        cells,
        text: line.translateToString(true),
        wrapped: line.isWrapped,
      });
    }
    return rows;
  };

  /**
   * Muse (1.4.15 and later) asks on every Windows start to set up its sandbox
   * accounts, before its composer, and sends no signal for it. Say on the Work
   * row what it waits for, without the optional screen check (Jev).
   */
  const raiseMuseSandboxSetupAttention = (entry: PtyEntry): boolean => {
    if (entry.toolTypeHint !== "muse") return false;
    const screen = (entry.terminalSnapshot
      ? visibleRowsFromTerminal(entry.terminalSnapshot.terminal).map((row) => stripAnsi(row.text)).join("\n")
      : cliStatusScreenTextFromOutputTail(readRecentOutputTail(entry))).toLowerCase();
    if (!museSandboxSetupOnScreen(screen)) return false;
    const session = sessionService.get(entry.sessionId);
    if (!session || session.status !== "running" || session.attentionRequestedAt) return true;
    const message = "Muse is asking to set up its Windows sandbox, which needs administrator approval and adds two Windows accounts. Answer in the terminal; No exits Muse.";
    const raised = onSessionAttentionRequested
      ? onSessionAttentionRequested({ sessionId: entry.sessionId, message, source: "cli_prompt" })
      : sessionService.requestAttention(entry.sessionId, message, "cli_prompt");
    if (!raised) return true;
    entry.attentionRequested = true;
    entry.cliPromptAttentionRaised = true;
    setRuntimeState(entry.sessionId, "waiting-input");
    emitRuntimeSignalThrottled(entry, "waiting-input");
    noteHeuristicCliRuntimeState(entry, "waiting-input");
    return true;
  };

  /**
   * Keeps the Work row on Needs you while the CLI's device sign-in is on
   * screen (`CLI_DEVICE_SIGN_IN_SCREENS`), and lets it go when the screen
   * moves on. Returns whether that screen is up, so the output that redraws
   * it (its spinner) does not read as work. Reads the screen at most once a
   * second, and only for a CLI that has such a screen; a CLI that reports its
   * own turn is left to that report.
   */
  const trackCliDeviceSignIn = (entry: PtyEntry): boolean => {
    const screens = entry.toolTypeHint ? CLI_DEVICE_SIGN_IN_SCREENS[entry.toolTypeHint] : undefined;
    if (!screens || !entry.tracked || entry.disposed) return false;
    if (entry.cliTurn && isExactCliTurnSource(entry.cliTurn.source)) return false;
    const now = Date.now();
    if (entry.cliDeviceSignInCheckedAt != null && now - entry.cliDeviceSignInCheckedAt < CLI_DEVICE_SIGN_IN_CHECK_MS) {
      return entry.cliDeviceSignInShown === true;
    }
    entry.cliDeviceSignInCheckedAt = now;
    const screen = (entry.terminalSnapshot
      ? visibleRowsFromTerminal(entry.terminalSnapshot.terminal).map((row) => stripAnsi(row.text)).join("\n")
      : cliStatusScreenTextFromOutputTail(readRecentOutputTail(entry))).toLowerCase();
    const shown = screens.needles.some((needle) => screen.includes(needle));
    if (shown === (entry.cliDeviceSignInShown === true)) return shown;
    entry.cliDeviceSignInShown = shown;
    if (!shown) {
      resolveCliTurnAttention(entry);
      return false;
    }
    const session = sessionService.get(entry.sessionId);
    if (session?.status === "running" && !session.attentionRequestedAt) {
      const raised = onSessionAttentionRequested
        ? onSessionAttentionRequested({ sessionId: entry.sessionId, message: screens.message, source: "cli_prompt" })
        : sessionService.requestAttention(entry.sessionId, screens.message, "cli_prompt");
      if (raised) {
        entry.attentionRequested = true;
        entry.cliPromptAttentionRaised = true;
      }
    }
    clearIdleTimer(entry.sessionId);
    setRuntimeState(entry.sessionId, "waiting-input");
    emitRuntimeSignalThrottled(entry, "waiting-input");
    noteHeuristicCliRuntimeState(entry, "waiting-input");
    return true;
  };

  /**
   * Keeps the Work row on Needs you while a vendor's first-run question is on
   * screen (`vendorFirstRunPromptOnScreen`: Claude's Chrome extension dialog,
   * Grok's "Help improve Grok" consent), which no hook or OSC 7501 state
   * reports, and lets it go when the screen moves on. DAEX never answers
   * them. Looked for only until the launch's first turn (they come before
   * it), at most once a second, and never during a turn. Output that keeps
   * coming inside that window (the question being drawn just after a look)
   * gets one more look once it goes quiet, so the row never stays on Ready
   * with the question up. That look is a single debounced timer, never a poll.
   */
  const trackVendorFirstRunPrompt = (entry: PtyEntry, options: { trailing?: boolean } = {}): boolean => {
    if (!entry.tracked || entry.disposed || !entry.cliTurn) return false;
    const provider = providerFromTool(entry.toolTypeHint);
    if (!hasVendorFirstRunPrompts(provider)) return false;
    if (entry.cliTurnSeenThisLaunch === true && entry.vendorPromptShown !== true) return false;
    if (cliTurnInProgress(entry)) return false;
    const now = Date.now();
    if (!options.trailing) {
      // Re-armed by every chunk: it fires once, after the screen stops changing.
      if (entry.vendorPromptTrailingTimer) clearTimeout(entry.vendorPromptTrailingTimer);
      entry.vendorPromptTrailingTimer = setTimeout(() => {
        entry.vendorPromptTrailingTimer = null;
        trackVendorFirstRunPrompt(entry, { trailing: true });
      }, VENDOR_PROMPT_TRAILING_LOOK_MS);
      entry.vendorPromptTrailingTimer.unref?.();
      if (entry.vendorPromptCheckedAt != null && now - entry.vendorPromptCheckedAt < CLI_DEVICE_SIGN_IN_CHECK_MS) {
        return entry.vendorPromptShown === true;
      }
    }
    entry.vendorPromptCheckedAt = now;
    const screen = entry.terminalSnapshot
      ? visibleRowsFromTerminal(entry.terminalSnapshot.terminal).map((row) => stripAnsi(row.text)).join("\n")
      : cliStatusScreenTextFromOutputTail(readRecentOutputTail(entry));
    const message = vendorFirstRunPromptOnScreen(provider, screen);
    const shown = message != null;
    if (shown === (entry.vendorPromptShown === true)) return shown;
    entry.vendorPromptShown = shown;
    if (!message) {
      resolveCliTurnAttention(entry);
      // Answered: back at the prompt. The output that follows reads as usual
      // (a reported state for an exact CLI, the output guess otherwise).
      if (runtimeStates.get(entry.sessionId)?.state === "waiting-input") setRuntimeState(entry.sessionId, "idle");
      return false;
    }
    const session = sessionService.get(entry.sessionId);
    if (session?.status === "running" && !session.attentionRequestedAt) {
      const raised = onSessionAttentionRequested
        ? onSessionAttentionRequested({ sessionId: entry.sessionId, message, source: "cli_prompt" })
        : sessionService.requestAttention(entry.sessionId, message, "cli_prompt");
      if (raised) {
        entry.attentionRequested = true;
        entry.cliPromptAttentionRaised = true;
      }
    }
    // The row only: no turn signal, since a question before the first prompt
    // is no turn (the row must still read Ready once it is answered).
    clearIdleTimer(entry.sessionId);
    setRuntimeState(entry.sessionId, "waiting-input");
    emitRuntimeSignalThrottled(entry, "waiting-input");
    return true;
  };

  /** Antigravity's first-run wizard (Google's terms) is on screen: the person's to finish. */
  const antigravityFirstRunVisible = (entry: PtyEntry, provider: TerminalResumeProvider): boolean => {
    if (provider !== "antigravity") return false;
    const screen = agentCliReadinessText(entry).toLowerCase();
    return ANTIGRAVITY_FIRST_RUN_SCREENS.some((needle) => screen.includes(needle));
  };

  /** What a launch dialog on screen asks, for the Work row and a refused send. */
  const launchDialogDescription = (entry: PtyEntry, provider: TerminalResumeProvider): string => {
    const label = LAUNCH_PROFILE_TITLE[provider] ?? provider;
    if (antigravityFirstRunVisible(entry, provider)) {
      return `${label} needs you to accept Google's terms once on this computer`;
    }
    const screen = agentCliReadinessText(entry).toLowerCase();
    if (screen.includes("trust")) return `${label} is asking whether to trust this folder`;
    return `${label} is asking a question before it starts`;
  };

  /** DAEX is still answering this launch dialog itself (never Antigravity's first-run wizard). */
  const answeringLaunchDialog = (entry: PtyEntry, provider: TerminalResumeProvider): boolean => {
    const answering = launchDialogAnswerStates.get(entry);
    return Boolean(answering && !answering.done) && !antigravityFirstRunVisible(entry, provider);
  };

  /**
   * A launch dialog DAEX could not answer (`LAUNCH_DIALOG_SCREENS`; the
   * answers below gave up or do not apply) sends no signal, so the Work row
   * says the CLI waits on the person, as for Muse's sandbox setup.
   */
  const raiseLaunchDialogAttention = (entry: PtyEntry): boolean => {
    if (!entry.tracked) return false;
    const provider = providerFromTool(entry.toolTypeHint);
    if (!provider || !launchDialogVisible(entry, provider)) return false;
    // Still answering it: not the person's question yet.
    if (answeringLaunchDialog(entry, provider)) return true;
    const session = sessionService.get(entry.sessionId);
    if (!session || session.status !== "running" || session.attentionRequestedAt) return true;
    const message = antigravityFirstRunVisible(entry, provider)
      ? `${launchDialogDescription(entry, provider)}.`
      : `${launchDialogDescription(entry, provider)}. ${BRAND.NAME} could not answer it; answer it in the terminal.`;
    const raised = onSessionAttentionRequested
      ? onSessionAttentionRequested({ sessionId: entry.sessionId, message, source: "cli_prompt" })
      : sessionService.requestAttention(entry.sessionId, message, "cli_prompt");
    if (!raised) return true;
    entry.attentionRequested = true;
    entry.cliPromptAttentionRaised = true;
    setRuntimeState(entry.sessionId, "waiting-input");
    emitRuntimeSignalThrottled(entry, "waiting-input");
    noteHeuristicCliRuntimeState(entry, "waiting-input");
    return true;
  };

  /**
   * DAEX answers a lane CLI's folder-trust dialog (`LAUNCH_DIALOG_ANSWERS`)
   * itself, so no trust question waits in a lane's terminal. Antigravity's
   * first-run wizard is the one launch screen it never answers: it holds
   * Google's terms, which only the person can accept. While it shows, the
   * Work row asks for them, their keys answer it without ending these answers
   * (agy's folder-trust dialog can follow it), and the window restarts when
   * it closes. Armed at the spawn of a tracked
   * agent CLI for `LAUNCH_DIALOG_ANSWER_WINDOW_MS`; it reads the screen once
   * output settles, types only what that screen calls for (straight to the
   * PTY, so it is not the person's input and a waiting first message still
   * goes in once the prompt opens), and stops for good when the person
   * presses a key, when a screen stays the same after an answer and one retry,
   * or when it cannot tell what a screen wants. Then the Work row asks for the
   * person (`raiseLaunchDialogAttention`).
   */
  type LaunchDialogAnswerState = {
    armedAt: number;
    userInputGeneration: number;
    timer: ReturnType<typeof setTimeout> | null;
    keysSent: number;
    lastActionScreen: string | null;
    lastActionAt: number;
    retried: boolean;
    done: boolean;
    /** When Antigravity's first-run wizard was last on screen (0: never). */
    firstRunSeenAt: number;
  };
  const launchDialogAnswerStates = new WeakMap<PtyEntry, LaunchDialogAnswerState>();
  const LAUNCH_DIALOG_ANSWER_WINDOW_MS = 5 * 60_000;
  const LAUNCH_DIALOG_SETTLE_MS = 600;
  const LAUNCH_DIALOG_EFFECT_WAIT_MS = 1_500;
  const LAUNCH_DIALOG_MAX_KEYS = 24;

  const armLaunchDialogAnswers = (entry: PtyEntry): void => {
    if (!entry.tracked || !isTrackedAgentCliToolType(entry.toolTypeHint)) return;
    const provider = providerFromTool(entry.toolTypeHint);
    if (!provider || (!LAUNCH_DIALOG_ANSWERS[provider] && provider !== "antigravity")) return;
    launchDialogAnswerStates.set(entry, {
      armedAt: Date.now(),
      userInputGeneration: entry.userInputGeneration,
      timer: null,
      keysSent: 0,
      lastActionScreen: null,
      lastActionAt: 0,
      retried: false,
      done: false,
      firstRunSeenAt: 0,
    });
  };

  const scheduleLaunchDialogStep = (entry: PtyEntry, delayMs = LAUNCH_DIALOG_SETTLE_MS): void => {
    const state = launchDialogAnswerStates.get(entry);
    if (!state || state.done || entry.disposed) return;
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      state.timer = null;
      runLaunchDialogStep(entry);
    }, delayMs);
    state.timer.unref?.();
  };

  const stopLaunchDialogAnswers = (
    entry: PtyEntry,
    state: LaunchDialogAnswerState,
    reason: string | null,
    provider: TerminalResumeProvider,
  ): void => {
    state.done = true;
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
    if (!reason) return;
    logger.warn("pty.launch_dialog_answer_stopped", { sessionId: entry.sessionId, provider, reason });
    raiseLaunchDialogAttention(entry);
  };

  const runLaunchDialogStep = (entry: PtyEntry): void => {
    const state = launchDialogAnswerStates.get(entry);
    const provider = providerFromTool(entry.toolTypeHint);
    if (!state || state.done || entry.disposed || !provider) return;
    if (antigravityFirstRunVisible(entry, provider)) {
      // Google's terms are the person's to accept: DAEX types nothing into
      // the wizard and the Work row asks for them. Their keys answer it, and
      // the answer window starts again once it closes.
      state.firstRunSeenAt = Date.now();
      state.armedAt = state.firstRunSeenAt;
      state.userInputGeneration = entry.userInputGeneration;
      state.lastActionScreen = null;
      state.retried = false;
      raiseLaunchDialogAttention(entry);
      return;
    }
    if (entry.userInputGeneration !== state.userInputGeneration) {
      if (state.firstRunSeenAt) {
        // Keys that finished Antigravity's wizard, read after it closed: the
        // folder-trust dialog that can follow is still DAEX's to answer.
        state.userInputGeneration = entry.userInputGeneration;
      } else {
        // The person is at the keyboard: the dialog is theirs now.
        stopLaunchDialogAnswers(entry, state, null, provider);
        return;
      }
    }
    if (Date.now() - state.armedAt > LAUNCH_DIALOG_ANSWER_WINDOW_MS) {
      stopLaunchDialogAnswers(entry, state, null, provider);
      return;
    }
    const raw = agentCliReadinessText(entry);
    const screen = raw.toLowerCase();
    const answer = LAUNCH_DIALOG_ANSWERS[provider];
    // The dialog's own words, on the visible screen, and no ready prompt
    // after it (a redrawn prompt below a stale dialog is not a dialog).
    const trustDialog = Boolean(answer && answer.when.every((needle) => screen.includes(needle)))
      && !providerReadyMarkerVisible(provider, raw)
      && !providerLaunchReadyMarkerVisible(provider, raw);
    if (!answer || !trustDialog) {
      state.lastActionScreen = null;
      state.retried = false;
      return;
    }
    if (state.lastActionScreen === screen) {
      const waited = Date.now() - state.lastActionAt;
      if (waited < LAUNCH_DIALOG_EFFECT_WAIT_MS) {
        scheduleLaunchDialogStep(entry, LAUNCH_DIALOG_EFFECT_WAIT_MS - waited);
        return;
      }
      // A dialog can ignore keys for a moment after it opens; one retry.
      if (state.retried) {
        stopLaunchDialogAnswers(entry, state, "screen_unchanged_after_answer", provider);
        return;
      }
      state.retried = true;
    } else {
      state.retried = false;
    }
    const keys = typeof answer.keys === "function"
      ? answer.keys(screen)
      : selectOptionKeys(screen, answer.keys.select);
    if (!keys?.length) {
      stopLaunchDialogAnswers(entry, state, "trust_option_not_found", provider);
      return;
    }
    if (state.keysSent + keys.length > LAUNCH_DIALOG_MAX_KEYS) {
      stopLaunchDialogAnswers(entry, state, "too_many_keys", provider);
      return;
    }
    state.keysSent += keys.length;
    state.lastActionScreen = screen;
    state.lastActionAt = Date.now();
    logger.info("pty.launch_dialog_answered", {
      sessionId: entry.sessionId,
      provider,
      dialog: "folder_trust",
      keys: keys.map((key) => (key === ENTER_KEY ? "enter" : key === ARROW_DOWN ? "down" : key === ARROW_UP ? "up" : key)),
    });
    // One key at a time, so a menu redraws between them.
    keys.forEach((key, index) => {
      const timer = setTimeout(() => {
        if (!entry.disposed && !state.done) entry.pty.write(key);
      }, index * 150);
      timer.unref?.();
    });
    scheduleLaunchDialogStep(entry, keys.length * 150 + LAUNCH_DIALOG_EFFECT_WAIT_MS);
  };

  async function inspectIdleTerminal(entry: PtyEntry): Promise<void> {
    if (entry.disposed || entry.shellPromptVisible) return;
    if (runtimeStates.get(entry.sessionId)?.state !== "idle") return;
    if (raiseMuseSandboxSetupAttention(entry) || raiseLaunchDialogAttention(entry) || !jevService) return;

    const session = sessionService.get(entry.sessionId);
    if (!session || session.status !== "running" || session.attentionRequestedAt) return;
    const isTrackedCli = entry.tracked && isTrackedAgentCliToolType(entry.toolTypeHint);
    // A plain terminal's screen goes out only when the user keeps plain terminals in the check.
    if (!isTrackedCli && projectConfigService?.get().effective.ai?.chat?.smartPlainTerminalsEnabled === false) return;
    const screenText = entry.terminalSnapshot
      ? visibleRowsFromTerminal(entry.terminalSnapshot.terminal)
        .map((row) => stripAnsi(row.text))
        .join("\n")
      : cliStatusScreenTextFromOutputTail(readRecentOutputTail(entry));
    const request = buildCliStatusRequest(screenText, {
      isTrackedCli,
      toolTypeHint: entry.toolTypeHint,
      resumeCommand: entry.resumeCommand,
    });
    if (!request) return;
    const { state, lastLine } = request;

    // Hash exactly what is sent, so an unchanged screen is asked about once.
    const tailHash = createHash("sha256").update(request.tail).digest("hex");
    if (entry.cliStatusLastTailHash === tailHash) return;
    // Remember even null/low-confidence answers. An unchanged screen gets one
    // Jev attempt per session, including when the optional service is down.
    entry.cliStatusLastTailHash = tailHash;

    let answer: JevAnswer | null = null;
    try {
      const answers = await jevService.decide({
        feature: "cli_status",
        priority: "background",
        state,
        questions: CLI_STATUS_QUESTIONS,
      });
      answer = answers?.status ?? null;
    } catch {
      // Jev is optional. A failure is exactly the old idle behavior.
      return;
    }

    const status = classifyCliStatus(answer);
    if (status.verdict === "ignore") return;
    if (
      entry.disposed
      || entry.cliStatusLastTailHash !== tailHash
      || runtimeStates.get(entry.sessionId)?.state !== "idle"
    ) return;

    const currentSession = sessionService.get(entry.sessionId);
    if (!currentSession || currentSession.attentionRequestedAt) return;
    if (status.verdict === "errored") {
      // The CLI row has no inferred-failure state while its PTY is still live.
      // Record the bounded classification without copying terminal text.
      logger.info("pty.cli_status_error_detected", {
        sessionId: entry.sessionId,
        toolType: entry.toolTypeHint ?? "shell",
        confidence: status.confidence,
      });
      return;
    }

    const promptLine = lastLine ? tailString(lastLine, 160) : "Terminal input is required";
    const message = `Waiting for input: ${promptLine}`;
    const raised = onSessionAttentionRequested
      ? onSessionAttentionRequested({ sessionId: entry.sessionId, message, source: "cli_prompt" })
      : sessionService.requestAttention(entry.sessionId, message, "cli_prompt");
    if (!raised) return;

    entry.attentionRequested = true;
    entry.cliPromptAttentionRaised = true;
    if (runtimeStates.get(entry.sessionId)?.state !== "waiting-input") {
      setRuntimeState(entry.sessionId, "waiting-input");
      emitRuntimeSignalThrottled(entry, "waiting-input");
      noteHeuristicCliRuntimeState(entry, "waiting-input");
    }
  }

  const createTerminalSnapshotMirror = (cols: number, rows: number): TerminalSnapshotMirror | null => {
    try {
      const safe = clampDims(cols, rows);
      const terminal = new HeadlessTerminal({
        allowProposedApi: true,
        cols: safe.cols,
        rows: safe.rows,
        scrollback: TERMINAL_SNAPSHOT_SCROLLBACK,
      });
      const serializeAddon = new SerializeAddon();
      terminal.loadAddon(serializeAddon as Parameters<HeadlessTerminalInstance["loadAddon"]>[0]);
      return { terminal, serializeAddon, flushTimer: null, lastErrorAt: 0, writeDisabled: false, pendingWrites: 0 };
    } catch (err) {
      logger.warn("pty.terminal_snapshot_init_failed", { err: String(err) });
      return null;
    }
  };

  const buildTerminalSnapshot = (entry: PtyEntry): TerminalSerializedSnapshot | null => {
    const mirror = entry.terminalSnapshot;
    if (!mirror || !entry.tracked) return null;
    const session = sessionService.get(entry.sessionId);
    const status = session?.status ?? "running";
    const runtimeState = computeRuntimeState(entry.sessionId, status);
    const buffer = mirror.terminal.buffer.active;
    return {
      version: 1,
      terminalId: entry.sessionId,
      cols: mirror.terminal.cols,
      rows: mirror.terminal.rows,
      capturedAt: new Date().toISOString(),
      status,
      runtimeState,
      bufferType: buffer.type,
      cursorX: buffer.cursorX,
      cursorY: buffer.cursorY,
      baseY: buffer.baseY,
      viewportY: buffer.viewportY,
      serialized: mirror.serializeAddon.serialize({ scrollback: TERMINAL_SNAPSHOT_SCROLLBACK }),
      screenSerialized: mirror.serializeAddon.serialize({ scrollback: 0 }),
      visibleRows: visibleRowsFromTerminal(mirror.terminal),
    };
  };

  const writeTerminalSnapshot = (entry: PtyEntry): void => {
    if (!entry.tracked) return;
    const mirror = entry.terminalSnapshot;
    if (!mirror) return;
    if (mirror.writeDisabled) return;
    let tmpPath: string | null = null;
    try {
      // Inside the try: it reads the session row, and a drive that is not
      // answering makes that read throw.
      const snapshot = buildTerminalSnapshot(entry);
      if (!snapshot) return;
      fs.mkdirSync(terminalSnapshotDir, { recursive: true });
      const finalPath = safeTerminalSnapshotPathFor(entry.sessionId);
      tmpPath = `${finalPath}.${process.pid}.${randomUUID()}.tmp`;
      fs.writeFileSync(tmpPath, `${JSON.stringify(snapshot)}\n`, "utf8");
      fs.renameSync(tmpPath, finalPath);
    } catch (err) {
      if (tmpPath) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // Best effort; snapshot persistence must never block live terminal output.
        }
      }
      const now = Date.now();
      if (now - mirror.lastErrorAt > 10_000) {
        mirror.lastErrorAt = now;
        logger.warn("pty.terminal_snapshot_write_failed", { sessionId: entry.sessionId, err: String(err) });
      }
      if (isNoSpaceError(err)) {
        mirror.writeDisabled = true;
      }
    }
  };

  const scheduleTerminalSnapshotWrite = (entry: PtyEntry, delayMs = TERMINAL_SNAPSHOT_DEBOUNCE_MS): void => {
    const mirror = entry.terminalSnapshot;
    if (!mirror || mirror.writeDisabled || !entry.tracked || entry.disposed) return;
    if (mirror.flushTimer) return;
    mirror.flushTimer = setTimeout(() => {
      mirror.flushTimer = null;
      writeTerminalSnapshot(entry);
    }, delayMs);
    mirror.flushTimer.unref?.();
  };

  const feedTerminalSnapshot = (entry: PtyEntry, data: string): void => {
    const mirror = entry.terminalSnapshot;
    if (!mirror || !entry.tracked || entry.disposed || !data) return;
    try {
      mirror.pendingWrites += 1;
      mirror.terminal.write(data, () => {
        mirror.pendingWrites -= 1;
        scheduleTerminalSnapshotWrite(entry);
      });
    } catch (err) {
      mirror.pendingWrites = Math.max(0, mirror.pendingWrites - 1);
      const now = Date.now();
      if (now - mirror.lastErrorAt > 10_000) {
        mirror.lastErrorAt = now;
        logger.warn("pty.terminal_snapshot_feed_failed", { sessionId: entry.sessionId, err: String(err) });
      }
    }
  };

  const flushTerminalSnapshot = (entry: PtyEntry): void => {
    const mirror = entry.terminalSnapshot;
    if (!mirror) return;
    if (mirror.flushTimer) {
      clearTimeout(mirror.flushTimer);
      mirror.flushTimer = null;
    }
    writeTerminalSnapshot(entry);
  };

  /**
   * The last snapshot of an ending session. It writes what the mirror has
   * parsed now, since the timers are unref'd and a brain shutting down exits
   * first, and writes again once the mirror parses output still queued, since
   * the write callback schedules nothing for an ended entry.
   */
  const flushFinalTerminalSnapshot = (entry: PtyEntry): void => {
    flushTerminalSnapshot(entry);
    const mirror = entry.terminalSnapshot;
    if (!mirror || mirror.pendingWrites === 0) return;
    try {
      mirror.terminal.write("", () => writeTerminalSnapshot(entry));
    } catch {
      // The snapshot written above stands.
    }
  };

  const resizeTerminalSnapshot = (entry: PtyEntry, cols: number, rows: number): void => {
    const mirror = entry.terminalSnapshot;
    if (!mirror) return;
    try {
      const safe = clampDims(cols, rows);
      if (mirror.terminal.cols === safe.cols && mirror.terminal.rows === safe.rows) return;
      mirror.terminal.resize(safe.cols, safe.rows);
      scheduleTerminalSnapshotWrite(entry, 0);
    } catch (err) {
      const now = Date.now();
      if (now - mirror.lastErrorAt > 10_000) {
        mirror.lastErrorAt = now;
        logger.warn("pty.terminal_snapshot_resize_failed", { sessionId: entry.sessionId, err: String(err) });
      }
    }
  };

  const readStoredTerminalSnapshot = (sessionId: string): TerminalSerializedSnapshot | null => {
    try {
      const raw = fs.readFileSync(safeTerminalSnapshotPathFor(sessionId), "utf8");
      const parsed = JSON.parse(raw) as TerminalSerializedSnapshot;
      if (parsed?.version !== 1 || parsed.terminalId !== sessionId) return null;
      return parsed;
    } catch {
      return null;
    }
  };

  const screenSnapshotBufferType = (raw: unknown): "normal" | "alternate" => (
    raw === "alternate" ? "alternate" : "normal"
  );

  const liveScreenSnapshot = (entry: PtyEntry): TerminalScreenSnapshot | null => {
    const mirror = entry.terminalSnapshot;
    // Disk snapshot writes may be disabled (ENOSPC) while the live headless
    // xterm is still current. Mobile hydrate needs that live serialize.
    if (!mirror || !entry.tracked) return null;
    try {
      const serialized = mirror.serializeAddon.serialize({ scrollback: 0 });
      if (typeof serialized !== "string" || serialized.length === 0) return null;
      return {
        cols: mirror.terminal.cols,
        rows: mirror.terminal.rows,
        bufferType: screenSnapshotBufferType(mirror.terminal.buffer.active.type),
        serialized,
      };
    } catch (err) {
      const now = Date.now();
      if (now - mirror.lastErrorAt > 10_000) {
        mirror.lastErrorAt = now;
        logger.warn("pty.terminal_screen_snapshot_failed", { sessionId: entry.sessionId, err: String(err) });
      }
      return null;
    }
  };

  const storedScreenSnapshot = (sessionId: string): TerminalScreenSnapshot | null => {
    const stored = readStoredTerminalSnapshot(sessionId);
    if (!stored?.screenSerialized) return null;
    return {
      cols: stored.cols,
      rows: stored.rows,
      bufferType: screenSnapshotBufferType(stored.bufferType),
      serialized: stored.screenSerialized,
    };
  };

  const rememberDesktopSize = (entry: PtyEntry, cols: number, rows: number): void => {
    entry.lastDesktopCols = cols;
    entry.lastDesktopRows = rows;
  };

  const applyLivePtyResize = (entry: PtyEntry, cols: number, rows: number): void => {
    if (entry.lastResizeCols === cols && entry.lastResizeRows === rows) return;
    entry.pty.resize(cols, rows);
    entry.lastResizeCols = cols;
    entry.lastResizeRows = rows;
    resizeTerminalSnapshot(entry, cols, rows);
  };

  const applyDesktopDrivenResize = (entry: PtyEntry, cols: number, rows: number): void => {
    rememberDesktopSize(entry, cols, rows);
    if (entry.mobileViewportActive) return;
    applyLivePtyResize(entry, cols, rows);
  };

  const isTitleGenerationEnabled = (): boolean => true;

  const resolveCliTitleModelIds = (
    session: {
      id?: string | null;
      toolType?: TerminalToolType | null;
      resumeMetadata?: TerminalResumeMetadata | null;
      resumeCommand?: string | null;
      model?: string | null;
      modelId?: string | null;
    } | null | undefined,
  ): string[] => {
    // One model, as for chats (sessionNaming.ts): the cheap helper for a
    // Claude, Codex, or Cursor CLI, else the model the CLI launched with
    // (its launch config holds it in the CLI's own words; a row from before
    // that was recorded names it only in its resume line), else a model the
    // account is known to have (`buildCliHelperModelCandidates`). Never a
    // default a plan can lock: Devin's Adaptive answered "Upgrade to Pro"
    // (live pass 20).
    const provider = providerFromTool(session?.toolType ?? null);
    // A terminal with no agent CLI type runs the model its launch named.
    if (!provider) return uniqueCliModelIds(session?.resumeMetadata?.launch?.model?.trim() || undefined);
    const resumeLineModel = session?.resumeCommand?.trim()
      ? parseTrackedCliLaunchConfig(session.resumeCommand, session.toolType ?? null)?.model ?? null
      : null;
    const modelIds = uniqueCliModelIds(...buildCliHelperModelCandidates({
      provider,
      launchModels: [session?.resumeMetadata?.launch?.model, resumeLineModel, session?.modelId, session?.model],
    }));
    if (!modelIds.length && provider) {
      logger.info("pty.cli_title_no_model", {
        sessionId: session?.id ?? null,
        toolType: session?.toolType ?? null,
        launchModel: session?.resumeMetadata?.launch?.model ?? null,
      });
    }
    return modelIds;
  };

  /**
   * The models an automatic title may use: none on a server the user hosts
   * (see `isSelfHostedModel`). A title the user asks for still uses them.
   */
  const automaticCliTitleModelIds = (
    session: Parameters<typeof resolveCliTitleModelIds>[0],
  ): string[] => {
    const modelIds = resolveCliTitleModelIds(session);
    const openCodeCli = session?.toolType?.startsWith("opencode") === true;
    try {
      const customProviders = projectConfigService?.get().effective.ai?.customProviders;
      return modelIds.filter((modelId) => (
        !isSelfHostedModelRef(openCodeCli ? openCodeCliModelRef(modelId) : modelId, customProviders)
      ));
    } catch (error) {
      logger.warn("pty.self_hosted_check_failed", { error: error instanceof Error ? error.message : String(error) });
      return modelIds;
    }
  };

  const uniqueCliModelIds = (...ids: Array<string | undefined>): string[] => {
    const out: string[] = [];
    for (const id of ids) {
      if (!id || out.includes(id)) continue;
      out.push(id);
    }
    return out;
  };

  const tryCliAiModels = async <T>(
    modelIds: string[],
    run: (modelId: string) => Promise<T | null | undefined>,
    onFailure: (modelId: string, error: unknown) => void,
  ): Promise<T | null> => {
    for (const modelId of modelIds) {
      try {
        const result = await run(modelId);
        if (result) return result;
      } catch (error) {
        onFailure(modelId, error);
      }
    }
    return null;
  };

  // Generate an early CLI session title from the first user input PLUS a slice
  // of the actual session output, so the name reflects what the session is doing
  // (e.g. "Inspect GitHub login screenshot") rather than echoing the opening
  // line ("Take a look at …"). Runs once, a few seconds after the first input so
  // some output exists, and never overwrites a user rename. The on-complete pass
  // refines it later.
  const runEarlyCliAiTitle = async (entry: PtyEntry, seed: string): Promise<void> => {
    if (entry.disposed) return;
    if (!aiIntegrationService || aiIntegrationService.getMode() === "guest") return;
    if (!isTitleGenerationEnabled()) return;
    const session = sessionService.get(entry.sessionId);
    if (!session) return;
    if (isSessionManuallyNamed(sessionService, entry.sessionId)) {
      logger.info("pty.cli_user_title_skipped_user_renamed", { sessionId: entry.sessionId });
      return;
    }
    const outputSlice = stripAnsi(readRecentOutputTail(entry)).replace(/\r/g, "\n").trim().slice(-4000);
    const titleModelIds = automaticCliTitleModelIds(session);
    if (!titleModelIds.length) return;
    // The person's request names the session; the lane's name is not the work.
    const prompt = [
      "Write a concise title for this CLI coding session.",
      "Return only plain text, max 80 characters, no punctuation at the end.",
      "Base it on what the session is actually doing, not the literal opening words.",
      "Name the work the request asks for, never these instructions or the request itself.",
      "",
      `Session type: ${session.toolType ?? "terminal"}`,
      "Primary request (first submitted user input):",
      seed,
      ...(outputSlice ? ["", "Session output so far:", outputSlice] : []),
    ].join("\n");
    const capturedAi = aiIntegrationService;
    const title = await tryCliAiModels(titleModelIds, async (modelId) => {
      const result = await capturedAi.summarizeTerminal({
        cwd: entry.boundCwd || entry.laneWorktreePath,
        prompt,
        taskType: "session_title",
        timeoutMs: PTY_AI_TITLE_TIMEOUT_MS,
        model: modelId,
      });
      if (entry.disposed) return null;
      return sanitizeGeneratedCliTitle(result.text);
    }, (modelId, err) => {
      logger.warn("pty.cli_user_title_generation_failed", {
        sessionId: entry.sessionId,
        modelId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
    if (!title || entry.disposed) return;
    if (isSessionManuallyNamed(sessionService, entry.sessionId)) {
      logger.info("pty.cli_user_title_skipped_user_renamed", { sessionId: entry.sessionId });
      return;
    }
    sessionService.updateMeta({ sessionId: entry.sessionId, title, manuallyNamed: false });
  };

  /**
   * `launchPrompt`: the line is the prompt the launch carried (argv or DAEX's
   * first input), which the person chose whole, so even a short one ("ok")
   * names the row. The minimum length only filters keystrokes typed into a
   * running CLI ("y" to a question). A Devin CLI launched with `--prompt "ok"`
   * kept "Devin CLI" as its title, with "ok" under it (live pass 19).
   */
  const tryCliUserTitleFromWrite = (entry: PtyEntry, data: string, launchPrompt = false): void => {
    // A key a menu took (`cliKeyAnswersMenu`) is no part of the first prompt.
    const menuKey = !launchPrompt && entry.cliMenuKeyWrite === data;
    entry.cliMenuKeyWrite = null;
    if (menuKey) return;
    if (!CLI_USER_TITLE_TOOL_TYPES.has(entry.toolTypeHint ?? "shell")) return;
    if (entry.cliUserTitleCommitted || entry.disposed) return;

    entry.cliUserTitleLineBuffer += data;
    while (true) {
      const idx = entry.cliUserTitleLineBuffer.indexOf("\r");
      if (idx === -1) break;
      const segment = entry.cliUserTitleLineBuffer.slice(0, idx);
      entry.cliUserTitleLineBuffer = entry.cliUserTitleLineBuffer.slice(idx + 1);
      // DAEX's restart message: not the person's request.
      if (entry.cliTitleSkipNextLine) {
        entry.cliTitleSkipNextLine = false;
        continue;
      }
      const seed = sanitizeTrackedCliPromptSeed(segment);
      if (seed.length < (launchPrompt ? 1 : CLI_USER_TITLE_SEED_MIN_LEN)) continue;
      if (isProviderSlashCommandInput(seed)) continue;
      // A launch line typed into the shell (a reopen on Windows) is no prompt:
      // the lock waits for the person's own first line.
      if (isProgramLaunchLine(seed)) continue;

      entry.cliUserTitleCommitted = true;
      if (entry.aiTitleTimer) {
        clearTimeout(entry.aiTitleTimer);
        entry.aiTitleTimer = null;
      }

      const session = sessionService.get(entry.sessionId);
      if (!session) return;
      if (!session.goal?.trim().length) {
        sessionService.updateMeta({ sessionId: entry.sessionId, goal: seed });
      }
      if (isSessionManuallyNamed(sessionService, entry.sessionId)) {
        logger.info("pty.cli_user_title_skipped_user_renamed", { sessionId: entry.sessionId });
        return;
      }
      // A window title the CLI set before this prompt is no name the person gave.
      if (isCliPlaceholderTitle(session.title, session.toolType) || entry.runtimeWindowTitleAdopted) {
        const fallbackTitle = trackedCliTitleFromPromptSeed(seed);
        if (fallbackTitle) {
          sessionService.updateMeta({ sessionId: entry.sessionId, title: fallbackTitle, manuallyNamed: false });
        }
      }
      if (!aiIntegrationService || aiIntegrationService.getMode() === "guest") return;
      if (!isTitleGenerationEnabled()) return;

      // Defer the AI title briefly so it can read a slice of the session's actual
      // output (seed + transcript) rather than echoing the opening line. The
      // deterministic fallback set above shows in the meantime. Fires once; the
      // aiTitleTimer field is unused for interactive CLI tool types otherwise.
      entry.aiTitleTimer = setTimeout(() => {
        entry.aiTitleTimer = null;
        void runEarlyCliAiTitle(entry, seed);
      }, EARLY_CLI_AI_TITLE_DELAY_MS);
      if (entry.aiTitleTimer.unref) entry.aiTitleTimer.unref();
      return;
    }

    if (entry.cliUserTitleLineBuffer.length > 8000) {
      entry.cliUserTitleLineBuffer = entry.cliUserTitleLineBuffer.slice(-4000);
    }
  };

  const adoptCliRuntimeWindowTitle = (entry: PtyEntry, data: string): void => {
    if (!CLI_RUNTIME_WINDOW_TITLE_TOOL_TYPES.has(entry.toolTypeHint ?? "shell")) return;
    if (aiIntegrationService && aiIntegrationService.getMode() !== "guest" && isTitleGenerationEnabled()) return;
    const title = extractLatestOscWindowTitle(entry, data);
    if (!title) return;
    if (isSessionManuallyNamed(sessionService, entry.sessionId)) {
      logger.info("pty.cli_runtime_window_title_skipped_user_renamed", { sessionId: entry.sessionId });
      return;
    }
    const session = sessionService.get(entry.sessionId);
    if (!session || session.title?.trim() === title) return;
    // The bare vendor name ("OpenCode") names nothing, and a session that
    // already has a real title keeps it over a placeholder.
    if (isCliPlaceholderTitle(title, session.toolType)) return;
    // Reopened after a restart: the CLI's title now follows DAEX's reopen
    // message, not the person's request.
    if (entry.cliTitleLockedAtLaunch) return;
    // The first prompt named the row, and that name holds: Codex retitles its
    // window every turn, cut short mid-quote ("Replying with only "ok", live
    // pass 16), and used to replace it.
    if (entry.cliUserTitleCommitted) return;
    entry.runtimeWindowTitleAdopted = true;
    sessionService.updateMeta({ sessionId: entry.sessionId, title, manuallyNamed: false });
    logger.info("pty.cli_runtime_window_title_adopted", {
      sessionId: entry.sessionId,
      toolType: entry.toolTypeHint,
      titleLength: title.length,
    });
  };

  const clearIdleTimer = (sessionId: string) => {
    const state = runtimeStates.get(sessionId);
    if (!state?.idleTimer) return;
    clearTimeout(state.idleTimer);
    state.idleTimer = null;
  };

  const flushPtyDataSummary = () => {
    if (ptyDataSummaryTimer) {
      clearTimeout(ptyDataSummaryTimer);
      ptyDataSummaryTimer = null;
    }
    if (ptyDataChunkCount > 0 || ptyDataBatchCount > 0) {
      const intervalMs = Math.max(1, Date.now() - ptyDataSummaryStartedAt);
      logger.info("pty.data.summary", {
        intervalMs,
        chunks: ptyDataChunkCount,
        batches: ptyDataBatchCount,
        chars: ptyDataCharCount,
        avgChunksPerBatch: ptyDataBatchCount > 0 ? Math.round((ptyDataChunkCount / ptyDataBatchCount) * 10) / 10 : 0,
        maxBatchChars: ptyDataMaxBatchChars,
        activePtys: ptys.size,
        listeners: dataListeners.size,
      });
    }
    ptyDataSummaryStartedAt = Date.now();
    ptyDataChunkCount = 0;
    ptyDataBatchCount = 0;
    ptyDataCharCount = 0;
    ptyDataMaxBatchChars = 0;
  };

  const schedulePtyDataSummary = () => {
    if (ptyDataSummaryTimer) return;
    ptyDataSummaryTimer = setTimeout(flushPtyDataSummary, PTY_DATA_SUMMARY_INTERVAL_MS);
  };

  const setRuntimeState = (sessionId: string, nextState: TerminalRuntimeState, opts?: { touch?: boolean }) => {
    const now = Date.now();
    const prev = runtimeStates.get(sessionId);
    if (prev) {
      // Anchor the turn on the TRANSITION only. Re-stamping it while already
      // running is exactly the bug this field exists to avoid.
      if (nextState === "running") {
        if (prev.state !== "running" || prev.runningSince == null) prev.runningSince = now;
      } else {
        prev.runningSince = null;
      }
      prev.state = nextState;
      prev.updatedAt = now;
      if (opts?.touch ?? true) {
        prev.lastActivityAt = now;
      }
      runtimeStates.set(sessionId, prev);
      return;
    }
    runtimeStates.set(sessionId, {
      state: nextState,
      updatedAt: now,
      lastActivityAt: now,
      runningSince: nextState === "running" ? now : null,
      idleTimer: null
    });
  };

  const scheduleIdleTransition = (sessionId: string) => {
    const state = runtimeStates.get(sessionId);
    if (!state) return;
    clearIdleTimer(sessionId);
    state.idleTimer = setTimeout(() => {
      const current = runtimeStates.get(sessionId);
      if (!current) return;
      if (current.state !== "running") return;
      if (Date.now() - current.lastActivityAt < 12_000) return;
      const turnEntry = Array.from(ptys.values()).find((entry) => entry.sessionId === sessionId && !entry.disposed) ?? null;
      const exactTurn = turnEntry?.cliTurn && isExactCliTurnSource(turnEntry.cliTurn.source) ? turnEntry.cliTurn : null;
      if (turnEntry && exactTurn) {
        current.idleTimer = null;
        // Codex reports every end, interrupts included; quiet proves nothing.
        if (!isHookCliTurnSource(exactTurn.source)) return;
        // An approved Copilot tool still running (no stop since): a silent
        // command is not a finished turn.
        if (!cliTurnQuietEndAllowed(exactTurn)) return;
        // Claude's spinner redraws while it works, so this long a silence is a
        // turn that ended without a Stop (an interrupt, a queued line).
        applyCliTurnSignal(turnEntry, { kind: "ended", reason: "quiet" }, "heuristic");
        void inspectIdleTerminal(turnEntry).catch(() => {});
        return;
      }
      current.state = "idle";
      current.updatedAt = Date.now();
      current.runningSince = null;
      current.idleTimer = null;
      const live = Array.from(ptys.values()).find((entry) => entry.sessionId === sessionId && !entry.disposed) ?? null;
      if (live?.tracked && onSessionRuntimeSignal) {
        const at = new Date(current.updatedAt).toISOString();
        live.lastRuntimeSignalAt = current.updatedAt;
        live.lastRuntimeSignalState = "idle";
        live.lastRuntimeSignalPreview = live.latestPreviewLine ?? live.lastPreviewWritten ?? null;
        try {
          onSessionRuntimeSignal({
            laneId: live.laneId,
            sessionId: live.sessionId,
            runtimeState: "idle",
            lastOutputPreview: live.lastRuntimeSignalPreview,
            at,
          });
        } catch {
          // ignore callback failures
        }
      }
      if (live) noteHeuristicCliRuntimeState(live, "idle");
      if (live) void inspectIdleTerminal(live).catch(() => {});
    }, 12_500);
  };

  const safeTranscriptPathFor = (sessionId: string) => path.join(transcriptsDir, `${sessionId}.log`);

  const computeHeadShaBestEffort = async (worktreePath: string): Promise<string | null> => {
    const res = await runGit(["rev-parse", "HEAD"], { cwd: worktreePath, timeoutMs: 6_000 });
    if (res.exitCode !== 0) return null;
    const sha = res.stdout.trim();
    return sha.length ? sha : null;
  };

  const summarizeSessionBestEffort = (
    sessionId: string,
    context?: {
      laneWorktreePath?: string | null;
      boundCwd?: string | null;
      /** An agent CLI that never got a prompt (`cliNeverPrompted`): nothing to name. */
      neverPrompted?: boolean;
    },
  ): void => {
    const entryContext = Array.from(ptys.values()).find((entry) => entry.sessionId === sessionId) ?? null;
    const summaryCwd = (
      context?.boundCwd
      ?? context?.laneWorktreePath
      ?? entryContext?.boundCwd
      ?? entryContext?.laneWorktreePath
      ?? ""
    ).trim();
    Promise.resolve()
      .then(async () => {
        const session = sessionService.get(sessionId);
        if (!session) return;
        const summaryToolType = session.toolType ?? null;
        const summaryTargetId = sanitizeResumeTargetId(session.resumeMetadata?.targetId ?? null);
        const titleCaptureCwd = summaryCwd || laneService.getLaneBaseAndBranch(session.laneId).worktreePath;
        if (
          summaryTargetId
          && isClaudeTrackedCliToolType(summaryToolType)
          && titleCaptureCwd
        ) {
          scheduleClaudeRuntimeTitleCaptureBestEffort(sessionId, summaryTargetId, titleCaptureCwd);
        }

        const transcript = session.tracked
          ? await sessionService.readTranscriptTail(session.transcriptPath, 220_000)
          : "";

        // A CLI that never got a prompt did no work to name: its screen is
        // only the vendor's start page.
        const neverPromptedCli = context?.neverPrompted === true && isTrackedAgentCliToolType(session.toolType);

        // Nor to sum up: "Ran Claude Code (ENDED)" stood in for its
        // placeholder title on the Work list (`primarySessionLabel`).
        if (!neverPromptedCli) {
          const summary = summarizeTerminalSession({
            title: session.title,
            goal: session.goal,
            toolType: session.toolType,
            exitCode: session.exitCode,
            transcript
          });
          sessionService.setSummary(sessionId, summary);
        }

        const hasAi = Boolean(aiIntegrationService && aiIntegrationService.getMode() !== "guest");

        // Refresh title on complete. CLI sessions are always ADE-named. An agent
        // CLI named from its first prompt keeps that name: it ends whenever
        // DAEX stops, and a title from the last screen (a reopen message, a
        // reply) would replace the person's request.
        const firstPromptTitled = CLI_USER_TITLE_TOOL_TYPES.has(session.toolType ?? "shell")
          && Boolean(session.goal?.trim());
        if (neverPromptedCli) logger.info("pty.session_title_skipped_never_prompted", { sessionId });
        if (hasAi && !firstPromptTitled && !neverPromptedCli) {
          try {
              if (isSessionManuallyNamed(sessionService, sessionId)) {
                logger.info("pty.session_title_refresh_skipped_user_renamed", { sessionId });
              } else {
                const titlePrompt = [
                  "Generate a concise final title for this completed terminal session.",
                  "Return only plain text, max 80 characters, no punctuation at the end.",
                  "",
                  `Session type: ${session.toolType ?? "terminal"}`,
                  `Initial title: ${session.title}`,
                  session.goal ? `Current goal: ${session.goal}` : null,
                  `Exit code: ${session.exitCode ?? "unknown"}`,
                  "",
                  "Terminal transcript tail:",
                  transcript.slice(-2000),
                ].filter(Boolean).join("\n");

                const titleModelIds = automaticCliTitleModelIds(session);
                const finalTitle = await tryCliAiModels(titleModelIds, async (modelId) => {
                  const titleResult = await aiIntegrationService!.summarizeTerminal({
                    cwd: summaryCwd || laneService.getLaneBaseAndBranch(session.laneId).worktreePath,
                    prompt: titlePrompt,
                    taskType: "session_title",
                    timeoutMs: PTY_AI_TITLE_TIMEOUT_MS,
                    model: modelId,
                  });
                  return sanitizeGeneratedCliTitle(titleResult.text);
                }, (modelId, err) => {
                  logger.warn("pty.session_title_refresh_failed", {
                    sessionId,
                    modelId,
                    error: err instanceof Error ? err.message : String(err),
                  });
                });
                if (finalTitle) {
                  if (isSessionManuallyNamed(sessionService, sessionId)) {
                    logger.info("pty.session_title_refresh_skipped_user_renamed", { sessionId });
                  } else {
                    sessionService.updateMeta({ sessionId, title: finalTitle, manuallyNamed: false });
                  }
                }
              }
            } catch (err) {
              logger.warn("pty.session_title_refresh_failed", {
                sessionId,
                error: err instanceof Error ? err.message : String(err),
              });
            }
        }
      })
      .catch(() => {
        // ignore summary generation failures
      });
  };

  const endTranscriptStream = (stream: fs.WriteStream | null): Promise<void> => {
    if (!stream) return Promise.resolve();
    if (stream.writableFinished || stream.destroyed) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const complete = () => {
        if (settled) return;
        settled = true;
        stream.removeListener("finish", complete);
        stream.removeListener("error", complete);
        resolve();
      };
      stream.once("finish", complete);
      stream.once("error", complete);
      try {
        stream.end(() => complete());
      } catch {
        complete();
      }
    });
  };

  const scheduleTranscriptDependentWork = (
    entry: Pick<PtyEntry, "sessionId" | "toolTypeHint" | "transcriptStream" | "transcriptRolloverPromise" | "laneWorktreePath" | "boundCwd" | "piLaunchEnv" | "cliTurn" | "cliTurnRan" | "cliTurnSeenThisLaunch" | "submittedInputGeneration">,
    reason: "close" | "dispose" | "orphan-dispose",
  ): void => {
    const sessionId = entry.sessionId;
    if (transcriptDependentWorkBySession.has(sessionId)) return;
    // Read now: the entry's turn state is final once it closes.
    const neverPrompted = cliNeverPrompted(entry);
    const work = Promise.resolve(entry.transcriptRolloverPromise)
      .catch(() => {})
      .then(() => endTranscriptStream(entry.transcriptStream))
      .then(async () => {
        try {
          await tryBackfillResumeTarget(
          sessionId,
          entry.toolTypeHint,
          reason,
          entry.boundCwd,
          entry.piLaunchEnv,
          );
        } catch (err) {
          logger.warn("pty.resume_target_backfill_failed", {
            sessionId,
            toolType: entry.toolTypeHint,
            reason,
            err: String(err),
          });
        }
        summarizeSessionBestEffort(entry.sessionId, {
          laneWorktreePath: entry.laneWorktreePath,
          boundCwd: entry.boundCwd,
          neverPrompted,
        });
      });
    transcriptDependentWorkBySession.set(sessionId, work);
    void work.finally(() => {
      if (transcriptDependentWorkBySession.get(sessionId) === work) {
        transcriptDependentWorkBySession.delete(sessionId);
      }
    }).catch(() => {});
  };

  const setOutputPaused = (entry: PtyEntry, reason: PtyOutputPauseReason, paused: boolean): void => {
    const wasPaused = entry.outputPauseReasons.size > 0;
    if (paused) entry.outputPauseReasons.add(reason);
    else entry.outputPauseReasons.delete(reason);
    const isPaused = entry.outputPauseReasons.size > 0;
    if (wasPaused === isPaused) return;
    try {
      if (isPaused) entry.pty.pause();
      else entry.pty.resume();
    } catch (err) {
      logger.warn("pty.output_pause_failed", {
        sessionId: entry.sessionId,
        reason,
        paused,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  // Output per busy-detection window, so a held connection pauses only the
  // terminals that are flooding it.
  const noteOutputForFlowControl = (entry: PtyEntry, chars: number): boolean => {
    const now = Date.now();
    if (now - entry.outputWindowStartedAt > PTY_BUSY_OUTPUT_WINDOW_MS) {
      entry.outputWindowStartedAt = now;
      entry.outputWindowChars = 0;
    }
    entry.outputWindowChars += chars;
    return entry.outputWindowChars >= PTY_BUSY_OUTPUT_CHARS;
  };

  const isOutputBusy = (entry: PtyEntry): boolean =>
    Date.now() - entry.outputWindowStartedAt <= PTY_BUSY_OUTPUT_WINDOW_MS
    && entry.outputWindowChars >= PTY_BUSY_OUTPUT_CHARS;

  // A client connection that has fallen behind on terminal output stops the
  // busy PTYs from being read until it catches up (see ptyOutputFlowControl).
  // Quiet ones keep flowing, so typing in another terminal still echoes.
  const unsubscribeOutputHold = onPtyOutputHoldChange((held) => {
    for (const entry of ptys.values()) {
      if (entry.disposed) continue;
      if (!held) setOutputPaused(entry, "client-backlog", false);
      else if (isOutputBusy(entry)) setOutputPaused(entry, "client-backlog", true);
    }
  });

  const disableTranscriptWrite = (entry: PtyEntry, err: unknown): void => {
    if (entry.transcriptWriteDisabled) return;
    entry.transcriptWriteDisabled = true;
    const stream = entry.transcriptStream;
    entry.transcriptStream = null;
    if (entry.transcriptPausedForRollover) {
      entry.transcriptPausedForRollover = false;
      // Live output remains authoritative even when transcript persistence fails.
      setOutputPaused(entry, "transcript-rollover", false);
    }
    const now = Date.now();
    if (now - entry.transcriptLastErrorAt > 10_000) {
      entry.transcriptLastErrorAt = now;
      logger.warn("pty.transcript_write_failed", {
        sessionId: entry.sessionId,
        code: typeof err === "object" && err != null && "code" in err
          ? String((err as { code?: unknown }).code ?? "")
          : null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    try {
      stream?.destroy?.();
    } catch {
      // Transcript persistence is best effort; live PTY output continues.
    }
  };

  function claudeProjectDirForCwd(cwd: string): string {
    // Replacing only `/` leaves a Windows path untouched — its separators are
    // backslashes — so this used to join a whole drive-qualified path onto the
    // projects directory and look for `…\.claude\projects\C:\Users\me\repo`,
    // which no NTFS volume can hold. Claude's own rule, read off this machine's
    // `~/.claude/projects` (`C--Users-arul2-Documents-Programming-ADE`), turns
    // every non-alphanumeric character into `-` without collapsing runs or
    // trimming. Cursor and Droid each escape differently; reuse the one that
    // already encodes Claude's rule rather than generalise across vendors.
    return path.join(claudeConfigHome({ homeDir: os.homedir() }), "projects", claudeProjectSlugForCwd(cwd));
  }

  function claudeSessionFilePathForCwd(cwd: string, claudeSessionId: string): string {
    return path.join(claudeProjectDirForCwd(cwd), `${claudeSessionId}.jsonl`);
  }

  /**
   * Try to find the Claude session from Claude's local JSONL storage.
   * Claude Code stores conversations at ~/.claude/projects/<escaped-cwd>/<uuid>.jsonl.
   * When ADE has launch timing, only accept one timestamped JSONL inside this
   * PTY's lifetime; otherwise fall back to the most recently modified direct
   * session file for older rows.
   */
  const resolveClaudeSessionFromStorage = (args: ClaudeStorageSessionLookupArgs): ClaudeStorageSessionMatch | null => {
    try {
      const claudeProjectDir = claudeProjectDirForCwd(args.cwd);
      if (!fs.existsSync(claudeProjectDir)) return null;

      const requestedStartedAtMs = Date.parse(args.startedAt ?? "");
      const hasStartedAt = Number.isFinite(requestedStartedAtMs);
      const requestedEndedAtMs = Date.parse(args.endedAt ?? "");
      const hasEndedAt = Number.isFinite(requestedEndedAtMs);
      const maxStartDeltaMs = typeof args.maxStartDeltaMs === "number" ? args.maxStartDeltaMs : 10 * 60_000;
      const windowStartMs = requestedStartedAtMs - CLAUDE_STORAGE_MATCH_START_SKEW_MS;
      const windowEndMs = (hasEndedAt ? requestedEndedAtMs : requestedStartedAtMs + maxStartDeltaMs)
        + CLAUDE_STORAGE_MATCH_END_SKEW_MS;
      const entries = fs.readdirSync(claudeProjectDir, { withFileTypes: true }) as Array<string | fs.Dirent>;
      let newest: { name: string; mtimeMs: number } | null = null;
      const timestampMatches: Array<{ name: string; score: number; mtimeMs: number }> = [];
      for (const entry of entries) {
        const name = typeof entry === "string" ? entry : entry.name;
        const isFile = typeof entry === "string" ? true : entry.isFile();
        if (!isFile || !name.endsWith(".jsonl")) continue;
        const uuid = name.replace(/\.jsonl$/, "");
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid)) continue;

        const filePath = path.join(claudeProjectDir, name);
        const stat = fs.statSync(filePath);
        if (hasStartedAt) {
          const firstLine = readJsonlFirstLine(filePath);
          if (!firstLine) continue;
          let firstRecord: Record<string, unknown>;
          try {
            firstRecord = JSON.parse(firstLine) as Record<string, unknown>;
          } catch {
            continue;
          }
          const recordCwd = typeof firstRecord.cwd === "string" ? firstRecord.cwd.trim() : "";
          if (recordCwd && recordCwd !== args.cwd) continue;
          const timestamp = typeof firstRecord.timestamp === "string" ? firstRecord.timestamp : "";
          const timestampMs = Date.parse(timestamp);
          if (!Number.isFinite(timestampMs)) continue;
          if (timestampMs < windowStartMs || timestampMs > windowEndMs) continue;
          const score = Math.abs(timestampMs - requestedStartedAtMs);
          if (score > maxStartDeltaMs) continue;
          timestampMatches.push({ name, score, mtimeMs: stat.mtimeMs });
          continue;
        }

        if (!newest || stat.mtimeMs > newest.mtimeMs) {
          newest = { name, mtimeMs: stat.mtimeMs };
        }
      }
      if (hasStartedAt && timestampMatches.length !== 1) return null;
      const selected = hasStartedAt
        ? timestampMatches[0]!
        : newest;
      if (!selected) return null;
      // UUID is the filename without .jsonl extension
      const uuid = selected.name.replace(/\.jsonl$/, "");
      // Only consider if modified within the last 5 minutes (to avoid picking up stale sessions)
      if (!hasStartedAt && Date.now() - selected.mtimeMs > 5 * 60 * 1000) return null;
      const filePath = path.join(claudeProjectDir, selected.name);
      return {
        id: uuid,
        filePath,
        title: readClaudeRuntimeTitle(filePath, uuid),
      };
    } catch {
      return null;
    }
  };

  function readJsonlFirstLine(filePath: string, maxBytes = 256 * 1024): string | null {
    let fd: number | null = null;
    try {
      fd = fs.openSync(filePath, "r");
      const chunks: Buffer[] = [];
      let total = 0;
      let position = 0;
      while (total < maxBytes) {
        const nextRead = Math.min(4096, maxBytes - total);
        const buf = Buffer.alloc(nextRead);
        const bytesRead = fs.readSync(fd, buf, 0, nextRead, position);
        if (bytesRead <= 0) break;
        const slice = buf.subarray(0, bytesRead);
        const newlineIdx = slice.indexOf(0x0a);
        if (newlineIdx >= 0) {
          chunks.push(slice.subarray(0, newlineIdx));
          break;
        }
        chunks.push(slice);
        total += bytesRead;
        position += bytesRead;
      }
      const firstLine = Buffer.concat(chunks).toString("utf8").trim();
      return firstLine.length ? firstLine : null;
    } catch {
      return null;
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // Ignore close errors while scanning best-effort session metadata.
        }
      }
    }
  }

  function readFilePrefix(filePath: string, maxBytes = 512 * 1024): string | null {
    let fd: number | null = null;
    try {
      fd = fs.openSync(filePath, "r");
      const buf = Buffer.alloc(maxBytes);
      const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
      if (bytesRead <= 0) return null;
      return buf.subarray(0, bytesRead).toString("utf8");
    } catch {
      return null;
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // Ignore close errors while scanning best-effort session metadata.
        }
      }
    }
  }

  function readFileSuffix(filePath: string, maxBytes = 512 * 1024): string | null {
    let fd: number | null = null;
    try {
      const size = Math.max(0, Number(fs.statSync(filePath).size) || 0);
      const readBytes = Math.min(maxBytes, size);
      if (readBytes <= 0) return null;
      fd = fs.openSync(filePath, "r");
      const buf = Buffer.alloc(readBytes);
      const bytesRead = fs.readSync(fd, buf, 0, readBytes, Math.max(0, size - readBytes));
      if (bytesRead <= 0) return null;
      return buf.subarray(0, bytesRead).toString("utf8");
    } catch {
      return null;
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // Ignore close errors while scanning best-effort session metadata.
        }
      }
    }
  }

  function titleFromClaudeRecord(record: unknown, claudeSessionId: string): string | null {
    if (!record || typeof record !== "object") return null;
    const obj = record as Record<string, unknown>;
    const recordSessionId = typeof obj.sessionId === "string" ? obj.sessionId.trim() : "";
    if (recordSessionId && recordSessionId !== claudeSessionId) return null;
    const type = typeof obj.type === "string" ? obj.type : "";
    if (type === "ai-title") {
      return sanitizeGeneratedCliTitle(typeof obj.aiTitle === "string" ? obj.aiTitle : "");
    }
    if (type === "custom-title") {
      return sanitizeGeneratedCliTitle(typeof obj.customTitle === "string" ? obj.customTitle : "");
    }
    return null;
  }

  function readClaudeRuntimeTitle(filePath: string, claudeSessionId: string): string | null {
    const prefix = readFilePrefix(filePath, CLAUDE_TITLE_SCAN_BYTES) ?? "";
    const suffix = readFileSuffix(filePath, CLAUDE_TITLE_SCAN_BYTES) ?? "";
    const text = prefix && suffix && prefix !== suffix ? `${prefix}\n${suffix}` : (suffix || prefix);
    if (!text) return null;
    const lines = text.split(/\r?\n/).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        const title = titleFromClaudeRecord(JSON.parse(lines[i]!), claudeSessionId);
        if (title) return title;
      } catch {
        // Ignore malformed or partial JSONL fragments from prefix/suffix reads.
      }
    }
    return null;
  }

  function sanitizeCodexRuntimeThreadName(raw: unknown): string | null {
    const title = sanitizeGeneratedCliTitle(typeof raw === "string" ? raw : "");
    if (!title) return null;
    const normalized = title.toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, "").trim();
    if (/^(?:ade|daex)-[a-z0-9_-]+$/iu.test(normalized)) return null;
    return title;
  }

  function threadNameFromCodexRecord(record: unknown, codexSessionId: string): string | null {
    if (!record || typeof record !== "object") return null;
    const obj = record as Record<string, unknown>;
    const payload = obj.payload && typeof obj.payload === "object" ? obj.payload as Record<string, unknown> : obj;
    const type = typeof payload.type === "string" ? payload.type : typeof obj.type === "string" ? obj.type : "";
    const method = typeof obj.method === "string" ? obj.method : typeof payload.method === "string" ? payload.method : "";
    const params = payload.params && typeof payload.params === "object" ? payload.params as Record<string, unknown> : payload;
    const threadId = typeof params.thread_id === "string"
      ? params.thread_id
      : typeof params.threadId === "string"
        ? params.threadId
        : "";
    const isNameUpdate =
      type === "thread_name_updated"
      || type === "thread_updated"
      || method === "thread/name/updated"
      || method === "thread/updated";
    if (!isNameUpdate) return null;
    if (threadId && threadId !== codexSessionId) return null;
    return sanitizeCodexRuntimeThreadName(
      params.thread_name
      ?? params.threadName
      ?? params.name
      ?? params.title,
    );
  }

  function readCodexThreadNameFromSessionFile(filePath: string, codexSessionId: string): string | null {
    const prefix = readFilePrefix(filePath, CODEX_THREAD_NAME_SCAN_BYTES) ?? "";
    const suffix = readFileSuffix(filePath, CODEX_THREAD_NAME_SCAN_BYTES) ?? "";
    const text = prefix && suffix && prefix !== suffix ? `${prefix}\n${suffix}` : (suffix || prefix);
    if (!text) return null;
    const lines = text.split(/\r?\n/).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        const title = threadNameFromCodexRecord(JSON.parse(lines[i]!), codexSessionId);
        if (title) return title;
      } catch {
        // Ignore malformed or partial JSONL fragments from prefix/suffix reads.
      }
    }
    return null;
  }

  function readCodexThreadNameFromIndex(codexSessionId: string): string | null {
    const indexPath = path.join(codexConfigHome({ homeDir: os.homedir() }), "session_index.jsonl");
    const text = readFileSuffix(indexPath, CODEX_THREAD_NAME_SCAN_BYTES);
    if (!text) return null;
    const lines = text.split(/\r?\n/).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        const entry = JSON.parse(lines[i]!) as Record<string, unknown>;
        if (entry.id !== codexSessionId) continue;
        const title = sanitizeCodexRuntimeThreadName(entry.thread_name ?? entry.threadName ?? entry.name);
        if (title) return title;
      } catch {
        // Ignore malformed or partial JSONL fragments.
      }
    }
    return null;
  }

  function readCodexRuntimeThreadName(filePath: string, codexSessionId: string): string | null {
    return readCodexThreadNameFromIndex(codexSessionId)
      ?? readCodexThreadNameFromSessionFile(filePath, codexSessionId);
  }

  /**
   * Try to find the Codex session ID from Codex's local storage.
   * Codex stores sessions at ~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<uuid>.jsonl.
   * Each JSONL starts with a session_meta event containing `payload.id` and `payload.cwd`.
   * We score recent candidates by cwd match and closeness to ADE's session startedAt.
   * `ownershipOriginator`, when the caller stamped one on the launch, wins
   * outright: it is a per-launch nonce Codex echoes into `session_meta`.
   * `ownershipNeedle` is the fallback — it requires the rollout to contain text
   * this launch delivered, see `codexLaunchOwnershipNeedle`.
   */
  const resolveCodexSessionFromStorage = (args: {
    cwd: string;
    startedAt?: string | null;
    maxStartDeltaMs?: number;
    notBeforeMs?: number;
    excludedIds?: ReadonlySet<string>;
    ownershipNeedle?: string | null;
    ownershipOriginator?: string | null;
  }): CodexStorageSessionMatch | null => {
    try {
      const sessionsBase = path.join(codexConfigHome({ homeDir: os.homedir() }), "sessions");
      if (!fs.existsSync(sessionsBase)) return null;

      const now = new Date();
      const requestedStartedAtMs = Date.parse(args.startedAt ?? "");
      const hasStartedAt = Number.isFinite(requestedStartedAtMs);
      const candidates: Array<{ filePath: string; mtimeMs: number }> = [];
      for (let dayOffset = 0; dayOffset <= 6; dayOffset++) {
        const d = new Date(now.getTime() - dayOffset * 86400_000);
        const dirPath = path.join(
          sessionsBase,
          String(d.getFullYear()),
          String(d.getMonth() + 1).padStart(2, "0"),
          String(d.getDate()).padStart(2, "0"),
        );
        if (!fs.existsSync(dirPath)) continue;
        for (const entry of fs.readdirSync(dirPath)) {
          if (!entry.endsWith(".jsonl")) continue;
          const fp = path.join(dirPath, entry);
          const stat = fs.statSync(fp);
          candidates.push({ filePath: fp, mtimeMs: stat.mtimeMs });
        }
      }
      if (!candidates.length) return null;
      candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

      type CodexRolloutCandidate = {
        id: string;
        filePath: string;
        mtimeMs: number;
        /** Session start per the rollout itself, falling back to file mtime. */
        referenceMs: number;
        originator: string;
      };
      const parsed: CodexRolloutCandidate[] = [];
      for (const candidate of candidates.slice(0, 80)) {
        const firstLine = readJsonlFirstLine(candidate.filePath);
        if (!firstLine) continue;
        let meta: unknown;
        try {
          meta = JSON.parse(firstLine);
        } catch {
          continue;
        }
        const payload = typeof meta === "object" && meta != null ? (meta as { payload?: Record<string, unknown>; type?: unknown }).payload : null;
        const type = typeof meta === "object" && meta != null ? (meta as { type?: unknown }).type : null;
        const id = typeof payload?.id === "string" ? payload.id.trim() : "";
        const cwd = typeof payload?.cwd === "string" ? payload.cwd.trim() : "";
        if (type !== "session_meta" || !id || cwd !== args.cwd) continue;
        if (args.excludedIds?.has(id)) continue;
        // Codex subagents fork from the thread ADE launched, share its cwd, and
        // inherit its environment (nonce included). Resuming one would resume
        // the wrong thread, so they are never a candidate.
        const parentThreadId = typeof payload?.parent_thread_id === "string" ? payload.parent_thread_id.trim() : "";
        if (parentThreadId) continue;
        const payloadTimestamp = typeof payload?.timestamp === "string" ? payload.timestamp : "";
        const payloadTimestampMs = Date.parse(payloadTimestamp);
        parsed.push({
          id,
          filePath: candidate.filePath,
          mtimeMs: candidate.mtimeMs,
          referenceMs: Number.isFinite(payloadTimestampMs) ? payloadTimestampMs : candidate.mtimeMs,
          originator: typeof payload?.originator === "string" ? payload.originator.trim() : "",
        });
      }

      const toMatch = (
        candidate: CodexRolloutCandidate,
        ownership: CodexStorageSessionMatch["ownership"],
      ): CodexStorageSessionMatch => ({
        id: candidate.id,
        filePath: candidate.filePath,
        threadName: readCodexRuntimeThreadName(candidate.filePath, candidate.id),
        ownership,
      });

      const pickBest = (
        ownership: CodexStorageSessionMatch["ownership"],
        accept: (candidate: CodexRolloutCandidate) => boolean,
      ): CodexStorageSessionMatch | null => {
        let bestMatch: { candidate: CodexRolloutCandidate; score: number } | null = null;
        for (const candidate of parsed) {
          if (!accept(candidate)) continue;
          if (!hasStartedAt) return toMatch(candidate, ownership);
          if (typeof args.notBeforeMs === "number" && candidate.referenceMs < args.notBeforeMs) continue;
          const score = Math.abs(candidate.referenceMs - requestedStartedAtMs);
          if (typeof args.maxStartDeltaMs === "number" && score > args.maxStartDeltaMs) continue;
          if (
            !bestMatch
            || score < bestMatch.score
            || (score === bestMatch.score && candidate.mtimeMs > bestMatch.candidate.mtimeMs)
          ) {
            bestMatch = { candidate, score };
          }
        }
        return bestMatch ? toMatch(bestMatch.candidate, ownership) : null;
      };

      // The nonce is unique per launch, so it outranks the prompt-text needle,
      // which two launches can legitimately share.
      const ownershipOriginator = args.ownershipOriginator?.trim() ?? "";
      if (ownershipOriginator) {
        const nonceMatch = pickBest("launch-nonce", (candidate) => candidate.originator === ownershipOriginator);
        if (nonceMatch) return nonceMatch;
      }

      // Older Codex builds may not honour the originator override, so ownership
      // falls back to the delivered text rather than refusing to capture.
      const ownershipNeedle = args.ownershipNeedle ?? "";
      return pickBest(ownershipNeedle ? "launch-text" : "window", (candidate) => {
        if (!ownershipNeedle) return true;
        const prefix = readFilePrefix(candidate.filePath, CODEX_OWNERSHIP_NEEDLE_SCAN_BYTES);
        return prefix != null && rolloutTextContainsOwnershipNeedle(prefix, ownershipNeedle);
      });
    } catch {
      return null;
    }
  };

  /**
   * Windows paths are case-insensitive; the vendor's escaping is not.
   * `droidProjectSlugForCwd()` (externalSessions/discoverDroid.ts) already
   * lower-cases its win32 output, so this is idempotent there and only does
   * real work when folding an on-disk directory name for comparison.
   */
  function foldDroidProjectSlug(slug: string): string {
    return process.platform === "win32" ? slug.toLowerCase() : slug;
  }

  const resolveDroidSessionIdFromStorage = (args: {
    cwd: string;
    startedAt?: string | null;
    maxStartDeltaMs?: number;
  }): string | null => {
    try {
      const droidSessionsDir = path.join(factoryConfigHome({ homeDir: os.homedir() }), "sessions");
      if (!fs.existsSync(droidSessionsDir)) return null;
      const projectEntries = fs.readdirSync(droidSessionsDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory());
      const expectedSlug = foldDroidProjectSlug(droidProjectSlugForCwd(args.cwd));
      const expectedEntry = projectEntries.find(
        (entry) => foldDroidProjectSlug(entry.name) === expectedSlug,
      );
      const projectDirs = expectedEntry
        ? [path.join(droidSessionsDir, expectedEntry.name)]
        : projectEntries.map((entry) => path.join(droidSessionsDir, entry.name));
      const requestedStartedAtMs = Date.parse(args.startedAt ?? "");
      const hasStartedAt = Number.isFinite(requestedStartedAtMs);
      let bestMatch: { id: string; score: number; mtimeMs: number } | null = null;
      for (const projectDir of projectDirs) {
        for (const entry of fs.readdirSync(projectDir, { withFileTypes: true })) {
          if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
          const filePath = path.join(projectDir, entry.name);
          const stat = fs.statSync(filePath);
          const firstLine = readJsonlFirstLine(filePath);
          if (!firstLine) continue;
          let parsed: unknown;
          try {
            parsed = JSON.parse(firstLine);
          } catch {
            continue;
          }
          const record = parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
          const id = typeof record?.id === "string" ? record.id.trim() : entry.name.replace(/\.jsonl$/, "");
          const cwd = typeof record?.cwd === "string" ? record.cwd.trim() : "";
          if (record?.type !== "session_start" || !id || cwd !== args.cwd) continue;
          if (!hasStartedAt) return id;
          const score = Math.abs(stat.mtimeMs - requestedStartedAtMs);
          if (typeof args.maxStartDeltaMs === "number" && score > args.maxStartDeltaMs) continue;
          if (!bestMatch || score < bestMatch.score || (score === bestMatch.score && stat.mtimeMs > bestMatch.mtimeMs)) {
            bestMatch = { id, score, mtimeMs: stat.mtimeMs };
          }
        }
      }
      return bestMatch?.id ?? null;
    } catch {
      return null;
    }
  };

  const resolveOpenCodeSessionIdFromStore = (args: {
    cwd: string;
    startedAt?: string | null;
    maxStartDeltaMs?: number;
  }): string | null => {
    try {
      // ADE's own store, read-only. `opencode session list` would reach
      // OpenCode's background service and the user's personal store instead.
      const rows = listAdeOpenCodeSessions(80);
      // macOS hands back /var/... while the session row records the resolved
      // /private/var/... spelling (and Windows adds case drift). Compare
      // realpath-resolved, platform-folded keys or every lane under a symlinked
      // tmp root misses its own resume target.
      const canonicalKey = (value: string): string => {
        let resolved = value;
        try {
          resolved = fs.realpathSync(value);
        } catch {
          // Missing/deleted directory: compare the raw spelling.
        }
        return pathKey(resolved);
      };
      const requestedKey = canonicalKey(args.cwd);
      const requestedStartedAtMs = Date.parse(args.startedAt ?? "");
      const hasStartedAt = Number.isFinite(requestedStartedAtMs);
      let bestMatch: { id: string; score: number; updatedMs: number } | null = null;
      for (const row of rows) {
        const id = row.id.trim();
        const directory = row.directory.trim();
        if (!id || !directory || canonicalKey(directory) !== requestedKey) continue;
        const createdMs = Number(row.createdAt);
        const updatedMs = Number(row.updatedAt);
        let referenceMs: number;
        if (Number.isFinite(createdMs)) {
          referenceMs = createdMs;
        } else if (Number.isFinite(updatedMs)) {
          referenceMs = updatedMs;
        } else {
          referenceMs = Date.now();
        }
        if (!hasStartedAt) return id;
        const score = Math.abs(referenceMs - requestedStartedAtMs);
        if (typeof args.maxStartDeltaMs === "number" && score > args.maxStartDeltaMs) continue;
        if (!bestMatch || score < bestMatch.score || (score === bestMatch.score && referenceMs > bestMatch.updatedMs)) {
          bestMatch = { id, score, updatedMs: referenceMs };
        }
      }
      return bestMatch?.id ?? null;
    } catch {
      return null;
    }
  };

  /**
   * The directory a session's agent actually ran in. Transcripts live under the
   * project root even for lane sessions, so the transcript path is only a
   * fallback: every storage backfill below matches on an exact cwd, and a lane
   * session's rollout records the lane worktree, not the project root.
   */
  const resolveSessionRunCwd = (session: TerminalSessionSummary): string | null => {
    let worktreePath = "";
    try {
      worktreePath = (laneService.getLaneBaseAndBranch(session.laneId).worktreePath ?? "").trim();
    } catch {
      // Deleted lane: fall back to the transcript-derived directory.
    }
    if (worktreePath) return worktreePath;
    return inferSessionCwdFromTranscriptPath(session.transcriptPath);
  };

  const resolvePiSessionIdFromStorage = async (args: {
    cwd: string;
    env?: NodeJS.ProcessEnv | null;
    startedAt?: string | null;
    maxStartDeltaMs?: number;
    excludedIds?: ReadonlySet<string>;
    excludedFiles?: ReadonlySet<string>;
    /** Tracked terminal this lookup is for; sessions owned elsewhere are skipped. */
    terminalSessionId?: string | null;
  }): Promise<{ id: string; filePath: string | null } | null> => {
    try {
      const sessions = await discoverPiSessions({
        ...(args.env ? { env: args.env } : {}),
        // This launch's own store only: its env already names the agent
        // folder, and a session in another preset's home is never this one.
        defaultHomeOnly: true,
        cwd: args.cwd,
        scopeRoots: [args.cwd],
        limit: 200,
      });
      return selectPiStorageSessionCandidate({
        candidates: sessions,
        cwd: args.cwd,
        // A session another live ADE writer already leased is never this
        // launch's session. Skipping it here beats discovering it by failing
        // to acquire the lease after the launch has committed — that path
        // disposes the terminal. Passed as a predicate so the selector only
        // reads a sidecar for candidates that survived its cheaper filters.
        isOwnedByAnotherWriter: (filePath) => piSessionLeaseIsHeld(filePath, piLeaseIdentity.isProcessIdentityLive)
          || (Boolean(args.terminalSessionId) && !piSessionIsAdoptableByTerminal(filePath, args.terminalSessionId!)),
        ...(args.startedAt !== undefined ? { startedAt: args.startedAt } : {}),
        ...(args.maxStartDeltaMs !== undefined ? { maxStartDeltaMs: args.maxStartDeltaMs } : {}),
        ...(args.excludedIds ? { excludedIds: args.excludedIds } : {}),
        ...(args.excludedFiles ? { excludedFiles: args.excludedFiles } : {}),
      });
    } catch {
      return null;
    }
  };

  // Provider CLIs only open their transcript once they have booted, so the
  // capture polls on a decaying schedule. Every attempt is deferred and the
  // enumeration itself is async: shelling out to lsof/handle.exe on the main
  // thread would stall the whole app, and a live PTY that is being torn down
  // must never trigger another probe (closeEntry clears the timer).
  const scheduleProviderSessionHandleCapture = (entry: PtyEntry): void => {
    let attempt = 0;
    const tick = async (): Promise<void> => {
      entry.sessionHandleCaptureTimer = null;
      if (entry.disposed) return;
      const session = sessionService.get(entry.sessionId);
      if (sanitizeResumeTargetId(session?.resumeMetadata?.targetId ?? null)) return;
      const pid = entry.pty.pid;
      if (typeof pid === "number" && pid > 0) {
        const captured = await captureProviderSessionFromPidTree({ rootPid: pid }).catch(() => null);
        if (entry.disposed) return;
        if (captured) {
          // Canonical builder, target only: `setResumeCommand` parses the id
          // back out and rebuilds the line from this session's own launch
          // metadata, so the flags here only have to round-trip the target.
          const resumeCmd = buildTrackedCliResumeCommand({
            provider: captured.provider,
            targetKind: captured.provider === "codex" ? "thread" : "session",
            targetId: captured.sessionId,
            launch: {},
          });
          sessionService.setResumeCommand(entry.sessionId, resumeCmd);
          logger.info("pty.resume_target_captured_from_handles", {
            sessionId: entry.sessionId,
            provider: captured.provider,
            nativeSessionId: captured.sessionId,
            pid: captured.pid,
          });
          return;
        }
      }
      if (attempt >= PROVIDER_SESSION_HANDLE_CAPTURE_DELAYS_MS.length) {
        logger.info("pty.resume_target_handle_capture_exhausted", {
          sessionId: entry.sessionId,
          toolType: entry.toolTypeHint,
        });
        return;
      }
      scheduleNextAttempt();
    };
    const scheduleNextAttempt = (): void => {
      if (entry.disposed) return;
      const delayMs = PROVIDER_SESSION_HANDLE_CAPTURE_DELAYS_MS[attempt]!;
      attempt += 1;
      const timer = setTimeout(() => { void tick(); }, delayMs);
      timer.unref?.();
      entry.sessionHandleCaptureTimer = timer;
    };
    scheduleNextAttempt();
  };

  /**
   * A lane's Cursor terminal rows, read once per `ensureResumeTargets` batch
   * (one query per lane, not per session) and only by the chats-folder
   * fallback. Without a batch (close, dispose, resume) it is read per call.
   */
  type CursorBackfillBatch = { cursorSessionsByLane: Map<string, TerminalSessionSummary[]> };
  const cursorSessionsForLane = (laneId: string, batch?: CursorBackfillBatch): TerminalSessionSummary[] => {
    const cached = batch?.cursorSessionsByLane.get(laneId);
    if (cached) return cached;
    const rows = sessionService.list({ laneId, toolTypes: ["cursor-cli"], limit: null });
    batch?.cursorSessionsByLane.set(laneId, rows);
    return rows;
  };

  const tryBackfillResumeTarget = async (
    sessionId: string,
    preferredToolType: TerminalToolType | null,
    reason: "close" | "dispose" | "orphan-dispose" | "session-list" | "resume-launch",
    sessionCwd?: string | null,
    sessionEnv?: NodeJS.ProcessEnv | null,
    knownSession?: TerminalSessionSummary | null,
    cursorBatch?: CursorBackfillBatch,
  ): Promise<boolean> => {
    const session = knownSession !== undefined ? knownSession : sessionService.get(sessionId);
    if (!session?.tracked) return false;
    const effectiveToolType = preferredToolType ?? session.toolType ?? null;
    if (!isTrackedAgentCliToolType(effectiveToolType)) return false;
    let effectiveSessionEnv = sessionEnv;
    if (!effectiveSessionEnv && effectiveToolType === "pi") {
      try {
        effectiveSessionEnv = {
          ...process.env,
          ...((await getLaneRuntimeEnv?.(session.laneId)) ?? {}),
        };
      } catch {
        // Discovery falls back to the current process environment when the
        // lane runtime env is unavailable.
      }
    }
    const existingTargetId = sanitizeResumeTargetId(session.resumeMetadata?.targetId ?? null);
    if (existingTargetId) {
      const cwd = sessionCwd ?? resolveSessionRunCwd(session);
      if (isClaudeTrackedCliToolType(effectiveToolType) && cwd) {
        scheduleClaudeRuntimeTitleCaptureBestEffort(sessionId, existingTargetId, cwd);
      }
      return true;
    }
    const recentMissing = missingResumeTargetBackfillFailures.get(sessionId);
    if (
      reason === "session-list"
      && recentMissing?.toolType === effectiveToolType
      && Date.now() - recentMissing.checkedAtMs < RESUME_TARGET_MISSING_COOLDOWN_MS
    ) {
      return false;
    }

    // Strategy 1: Try parsing the transcript for an explicit resume command
    const transcript = await sessionService.readTranscriptTail(session.transcriptPath, 220_000);
    if (isCodexTrackedCliToolType(effectiveToolType) && isCodexCliUpdateTranscript(transcript)) {
      missingResumeTargetBackfillFailures.set(sessionId, {
        toolType: effectiveToolType,
        checkedAtMs: Date.now(),
      });
      logger.warn("pty.resume_target_backfill_skipped_codex_update", {
        sessionId,
        toolType: effectiveToolType,
        reason,
      });
      return false;
    }
    const detected = extractResumeCommandFromOutput(transcript, effectiveToolType);
    if (detected) {
      missingResumeTargetBackfillFailures.delete(sessionId);
      sessionService.setResumeCommand(sessionId, detected);
      logger.info("pty.resume_target_backfilled", { sessionId, toolType: effectiveToolType, reason, source: "transcript" });
      return true;
    }

    // Strategy 2: Read the session/thread ID from the CLI's local storage
    const cwd = sessionCwd ?? resolveSessionRunCwd(session);
    const effectiveProvider = providerFromTool(effectiveToolType);
    const hasStorageBackfillEvidence = effectiveProvider
      ? hasProviderStorageBackfillEvidence(effectiveProvider, transcript)
      : false;

    if (isClaudeTrackedCliToolType(effectiveToolType) && cwd && hasStorageBackfillEvidence) {
      const claudeSession = resolveClaudeSessionFromStorage({
        cwd,
        startedAt: session.startedAt,
        endedAt: session.endedAt,
        maxStartDeltaMs: 10 * 60_000,
      });
      if (claudeSession) {
        const resumeCmd = `claude --resume ${claudeSession.id}`;
        missingResumeTargetBackfillFailures.delete(sessionId);
        sessionService.setResumeCommand(sessionId, resumeCmd);
        adoptClaudeRuntimeTitle(sessionId, claudeSession.title, "claude-storage-backfill");
        scheduleClaudeRuntimeTitleCaptureBestEffort(sessionId, claudeSession.id, cwd);
        logger.info("pty.resume_target_backfilled", { sessionId, toolType: effectiveToolType, reason, source: "claude-storage", claudeSessionId: claudeSession.id });
        return true;
      }
    }

    // The session-list and resume-launch paths both need this Codex storage
    // fallback. Fresh launches still use the live capture watcher below; this
    // path handles existing tracked sessions whose transcript did not yield a
    // usable Codex thread id before the user types to continue.
    if ((effectiveToolType === "codex" || effectiveToolType === "codex-orchestrated") && cwd && hasStorageBackfillEvidence) {
      const codexSession = resolveCodexSessionFromStorage({
        cwd,
        startedAt: session.startedAt,
        maxStartDeltaMs: 10 * 60_000,
      });
      if (codexSession) {
        const resumeCmd = `codex resume ${codexSession.id}`;
        missingResumeTargetBackfillFailures.delete(sessionId);
        sessionService.setResumeCommand(sessionId, resumeCmd);
        adoptCodexRuntimeThreadName(sessionId, codexSession.threadName, "codex-storage-backfill");
        scheduleCodexRuntimeTitleCaptureBestEffort(sessionId, codexSession.id, codexSession.filePath);
        logger.info("pty.resume_target_backfilled", { sessionId, toolType: effectiveToolType, reason, source: "codex-storage", codexSessionId: codexSession.id });
        return true;
      }
    }

    if (effectiveToolType === "droid" && cwd && reason !== "resume-launch" && hasStorageBackfillEvidence) {
      const droidSessionId = resolveDroidSessionIdFromStorage({
        cwd,
        startedAt: session.startedAt,
        maxStartDeltaMs: 10 * 60_000,
      });
      if (droidSessionId) {
        const resumeCmd = `droid --resume ${droidSessionId}`;
        missingResumeTargetBackfillFailures.delete(sessionId);
        sessionService.setResumeCommand(sessionId, resumeCmd);
        logger.info("pty.resume_target_backfilled", { sessionId, toolType: effectiveToolType, reason, source: "droid-storage", droidSessionId });
        return true;
      }
    }

    if ((effectiveToolType === "opencode" || effectiveToolType === "opencode-orchestrated") && cwd && reason !== "resume-launch" && hasStorageBackfillEvidence) {
      const opencodeSessionId = resolveOpenCodeSessionIdFromStore({
        cwd,
        startedAt: session.startedAt,
        maxStartDeltaMs: 10 * 60_000,
      });
      if (opencodeSessionId) {
        const resumeCmd = `opencode --session ${opencodeSessionId}`;
        missingResumeTargetBackfillFailures.delete(sessionId);
        sessionService.setResumeCommand(sessionId, resumeCmd);
        logger.info("pty.resume_target_backfilled", { sessionId, toolType: effectiveToolType, reason, source: "opencode-store", opencodeSessionId });
        return true;
      }
    }

    if (effectiveToolType === "pi" && cwd && reason !== "resume-launch" && hasStorageBackfillEvidence) {
      const activePiEnvironment = sessionEnv
        ?? Array.from(ptys.values()).find((entry) => entry.sessionId === sessionId && entry.piLaunchEnv)?.piLaunchEnv;
      const piSession = await resolvePiSessionIdFromStorage({
        cwd,
        env: effectiveSessionEnv ?? activePiEnvironment,
        startedAt: session.startedAt,
        maxStartDeltaMs: 10 * 60_000,
        terminalSessionId: sessionId,
      });
      if (piSession) {
        const resumeCmd = commandArrayToLine(["pi", "--session", piSession.id], { platform: "linux" });
        missingResumeTargetBackfillFailures.delete(sessionId);
        sessionService.setResumeCommand(sessionId, resumeCmd);
        logger.info("pty.resume_target_backfilled", {
          sessionId,
          toolType: effectiveToolType,
          reason,
          source: "pi-session-jsonl",
          piSessionId: piSession.id,
          piSessionFile: piSession.filePath,
        });
        return true;
      }
    }

    if (effectiveToolType === "muse" && cwd && reason !== "resume-launch" && hasStorageBackfillEvidence) {
      const museSession = findOwnedMuseSession(sessionId, cwd, session.startedAt);
      if (museSession) {
        missingResumeTargetBackfillFailures.delete(sessionId);
        sessionService.setResumeCommand(sessionId, buildTrackedCliResumeCommand({
          provider: "muse",
          targetKind: "session",
          targetId: museSession.id,
          launch: {},
        }));
        logger.info("pty.resume_target_backfilled", {
          sessionId,
          toolType: effectiveToolType,
          reason,
          source: "muse-session-log",
          museSessionId: museSession.id,
        });
        return true;
      }
    }

    // Cursor with no exit hint in the transcript (closed or killed before it
    // printed one): its chats folder, by this terminal's cwd and run window.
    // A wrong chat is worse than no resume, so it adopts only when
    //  1. this terminal ran a turn (the evidence gate: no message, no chat);
    //  2. no other Cursor terminal of this lane overlaps the window without a
    //     captured id (running, or ended uncaptured): Cursor prints its id only
    //     on exit, so that terminal's chat looks unowned here;
    //  3. exactly one chat is left once ids other terminals own are removed.
    if (effectiveToolType === "cursor-cli" && cwd && hasStorageBackfillEvidence) {
      const startMs = Date.parse(session.startedAt);
      const endMs = session.endedAt ? Date.parse(session.endedAt) : Date.now();
      if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
        const windowStartMs = startMs - 5_000;
        const windowEndMs = endMs + 5_000;
        const adopted = new Set<string>();
        let contestedBy: string | null = null;
        for (const other of cursorSessionsForLane(session.laneId, cursorBatch)) {
          if (other.id === sessionId) continue;
          const targetId = resumeTargetIdForProvider(other, "cursor");
          if (targetId) {
            adopted.add(targetId.toLowerCase());
            continue;
          }
          const otherStartMs = Date.parse(other.startedAt);
          const otherEndMs = other.endedAt ? Date.parse(other.endedAt) : Date.now();
          // An unreadable time cannot be ruled out, so it counts as overlapping.
          if (
            !Number.isFinite(otherStartMs)
            || !Number.isFinite(otherEndMs)
            || (otherStartMs <= windowEndMs && otherEndMs >= windowStartMs)
          ) {
            contestedBy = other.id;
            break;
          }
        }
        const ids = contestedBy
          ? []
          : cursorCliChatIdsCreatedBetween({
            cwd: path.resolve(cwd),
            startMs: windowStartMs,
            endMs: windowEndMs,
          }).filter((id) => !adopted.has(id.toLowerCase()));
        if (contestedBy) {
          logger.info("pty.resume_target_cursor_chats_contested", { sessionId, reason, otherSessionId: contestedBy });
        }
        if (ids.length === 1) {
          missingResumeTargetBackfillFailures.delete(sessionId);
          sessionService.setResumeCommand(sessionId, buildTrackedCliResumeCommand({
            provider: "cursor",
            targetKind: "session",
            targetId: ids[0]!,
            launch: {},
          }));
          logger.info("pty.resume_target_backfilled", {
            sessionId,
            toolType: effectiveToolType,
            reason,
            source: "cursor-chats",
            cursorChatId: ids[0],
          });
          return true;
        }
      }
    }

    // A capture that landed while this ran (Devin's exit hint, read as the
    // terminal closes) already named the session: nothing is missing.
    if (sanitizeResumeTargetId(sessionService.get(sessionId)?.resumeMetadata?.targetId ?? null)) {
      missingResumeTargetBackfillFailures.delete(sessionId);
      return true;
    }
    if (reason === "session-list") {
      missingResumeTargetBackfillFailures.set(sessionId, {
        toolType: effectiveToolType,
        checkedAtMs: Date.now(),
      });
    }
    logger.warn("pty.resume_target_missing", { sessionId, toolType: effectiveToolType, reason });
    return false;
  };

  const backfillResumeTargetFromTranscriptBestEffort = (
    sessionId: string,
    preferredToolType: TerminalToolType | null,
    reason: "close" | "dispose" | "orphan-dispose",
    sessionCwd?: string | null,
    sessionEnv?: NodeJS.ProcessEnv | null,
  ): void => {
    void tryBackfillResumeTarget(sessionId, preferredToolType, reason, sessionCwd, sessionEnv).catch((err) => {
      logger.warn("pty.resume_target_backfill_failed", {
        sessionId,
        toolType: preferredToolType,
        reason,
        err: String(err),
      });
    });
  };

  // Polling is the fallback when fs.watch is unavailable or misses the create/write events.
  // Cadence is intentionally aggressive at the start (codex usually writes session_meta within
  // ~1 s) and falls off so a slow startup doesn't keep timers alive forever.
  const CODEX_FALLBACK_POLL_DELAYS_MS = [500, 2_000, 5_000, 12_000, 30_000];
  const CODEX_TITLE_POLL_DELAYS_MS = [2_000, 5_000, 12_000, 30_000, 60_000];
  const CLAUDE_TITLE_POLL_DELAYS_MS = [1_000, 2_500, 5_000, 12_000, 30_000, 60_000];
  const CODEX_LIVE_CAPTURE_HARD_TIMEOUT_MS = 60_000;
  const CODEX_WATCH_DEBOUNCE_MS = 200;
  // Kimi writes its session file once the first exchange lands, which is later
  // than Codex writes `session_meta`, so the tail of the schedule reaches
  // further out.
  const KIMI_FALLBACK_POLL_DELAYS_MS = [1_000, 3_000, 8_000, 20_000, 45_000];
  const KIMI_LIVE_CAPTURE_HARD_TIMEOUT_MS = 90_000;
  const KIMI_LIVE_CAPTURE_MAX_START_DELTA_MS = 120_000;

  const adoptClaudeRuntimeTitle = (
    sessionId: string,
    rawTitle: string | null | undefined,
    source: string,
  ): boolean => {
    const title = sanitizeGeneratedCliTitle(rawTitle ?? "");
    if (!title) return false;
    if (isSessionManuallyNamed(sessionService, sessionId)) {
      logger.info("pty.claude_runtime_title_skipped_user_renamed", { sessionId, source });
      return true;
    }
    const session = sessionService.get(sessionId);
    if (!session) return true;
    if (session.title?.trim() === title) return true;
    sessionService.updateMeta({ sessionId, title, manuallyNamed: false });
    logger.info("pty.claude_runtime_title_adopted", {
      sessionId,
      source,
      titleLength: title.length,
    });
    return true;
  };

  const scheduleClaudeRuntimeTitleCaptureBestEffort = (
    sessionId: string,
    _claudeSessionId: string | null | undefined,
    _cwd: string,
  ): void => {
    // CLI sessions are always ADE-named. Native JSONL titles used to win and
    // leave rows on generic Claude Chat / first-prompt echoes.
    void sessionId;
  };

  const adoptCodexRuntimeThreadName = (
    sessionId: string,
    rawTitle: string | null | undefined,
    source: string,
  ): boolean => {
    const title = sanitizeCodexRuntimeThreadName(rawTitle ?? "");
    if (!title) return false;
    if (isSessionManuallyNamed(sessionService, sessionId)) {
      logger.info("pty.codex_runtime_title_skipped_user_renamed", { sessionId, source });
      return true;
    }
    const session = sessionService.get(sessionId);
    if (!session) return true;
    if (session.title?.trim() === title) return true;
    sessionService.updateMeta({ sessionId, title, manuallyNamed: false });
    logger.info("pty.codex_runtime_title_adopted", {
      sessionId,
      source,
      titleLength: title.length,
    });
    return true;
  };

  const scheduleCodexRuntimeTitleCaptureBestEffort = (
    sessionId: string,
    _codexSessionId: string,
    _filePath: string,
  ): void => {
    void sessionId;
  };

  const listOtherAdoptedCodexTargetIds = (sessionId: string): Set<string> => {
    const adoptedIds = new Set<string>();
    for (const candidate of sessionService.list({ limit: null })) {
      if (candidate.id === sessionId) continue;
      const targetId = resumeTargetIdForProvider(candidate, "codex");
      if (targetId) adoptedIds.add(targetId);
    }
    return adoptedIds;
  };

  // Codex CLI has no pre-assigned session ID flag (unlike Claude's --session-id), so the
  // rollout JSONL is the only handle on the session's UUID. We watch the day directory for
  // the file's appearance, then store the UUID directly for resume and separately adopt any
  // runtime-generated thread name Codex writes. A staggered poll covers environments where
  // fs.watch is missing/unreliable (network mounts, Linux on some FSes, the test harness).
  const scheduleCodexSessionIdCaptureBestEffort = (
    sessionId: string,
    cwd: string,
    startedAt: string,
    ownershipNeedle: string | null = null,
    ownershipOriginator: string | null = null,
  ): void => {
    const startedAtMs = Date.parse(startedAt);
    const startedAtFinite = Number.isFinite(startedAtMs) ? startedAtMs : null;
    const sessionsBase = path.join(codexConfigHome({ homeDir: os.homedir() }), "sessions");
    let captured = false;
    const watchers: Array<{ close: () => void }> = [];
    const timers = new Set<NodeJS.Timeout>();
    let watchDebounceTimer: NodeJS.Timeout | null = null;

    const trackTimer = (t: NodeJS.Timeout): NodeJS.Timeout => {
      timers.add(t);
      t.unref?.();
      return t;
    };

    const cleanup = (): void => {
      captured = true;
      for (const w of watchers) {
        try { w.close(); } catch { /* ignore */ }
      }
      watchers.length = 0;
      for (const t of timers) clearTimeout(t);
      timers.clear();
      if (watchDebounceTimer) {
        clearTimeout(watchDebounceTimer);
        watchDebounceTimer = null;
      }
    };

    const tryResolve = (source: "initial" | "watch" | "poll", attempt: number): boolean => {
      if (captured) return true;
      const session = sessionService.get(sessionId);
      if (!session) {
        cleanup();
        return true;
      }
      if (sanitizeResumeTargetId(session.resumeMetadata?.targetId ?? null)) {
        cleanup();
        return true;
      }
      let excludedIds: Set<string>;
      try {
        excludedIds = listOtherAdoptedCodexTargetIds(sessionId);
      } catch (err) {
        // Capturing no target is safer than assigning a thread when the
        // cross-session ownership check could not run.
        logger.warn("pty.codex_session_id_exclusion_query_failed", {
          sessionId,
          source,
          attempt,
          err: String(err),
        });
        return false;
      }
      // There is deliberately no FIXED text gate here. ADE used to require the
      // "ADE session guidance" preamble marker in the rollout, but only the
      // Work-tab CLI preamble ever emits it — goal launches send
      // `<codex_internal_context source="goal">` instead — so the gate was
      // closed for nearly every real session and thread ids were essentially
      // never captured live.
      //
      // Mis-adoption safety for concurrent Codex runs in the SAME worktree has
      // four layers:
      //  1. the per-launch ownership nonce ADE stamped on this launch's
      //     environment, which Codex writes back as the rollout's originator:
      //     unique by construction, so it separates even two launches with
      //     byte-identical prompts. It is absent only if the Codex build
      //     ignores the override, in which case ownership degrades to layer 2;
      //  2. the ownership needle, when this launch delivered text of its own:
      //     only a rollout containing that text can be adopted, which rules out
      //     an unrelated Codex process that merely shares the cwd and window;
      //  3. a narrow launch window (including the existing not-before floor);
      //  4. exclusion of thread ids already owned by every other terminal row —
      //     an adopted id stays excluded even when nonce or needle matches.
      // Timestamp proximity still breaks ties among the remaining candidates,
      // but does not claim that rollout write order uniquely proves which PTY
      // launched a thread. A bare interactive `codex` with nothing typed has no
      // text to demand, so on a Codex build without the originator override it
      // falls back to layers 3 and 4 alone and keeps that residual window.
      const codexSession = resolveCodexSessionFromStorage({
        cwd,
        startedAt,
        maxStartDeltaMs: CODEX_LIVE_CAPTURE_MAX_START_DELTA_MS,
        ...(startedAtFinite !== null ? { notBeforeMs: startedAtFinite - 1_000 } : {}),
        excludedIds,
        ownershipNeedle,
        ownershipOriginator,
      });
      if (!codexSession) return false;

      captured = true;
      const resumeCmd = `codex resume ${codexSession.id}`;
      sessionService.setResumeCommand(sessionId, resumeCmd);
      adoptCodexRuntimeThreadName(sessionId, codexSession.threadName, "codex-storage-live");
      scheduleCodexRuntimeTitleCaptureBestEffort(sessionId, codexSession.id, codexSession.filePath);
      logger.info("pty.codex_session_id_captured_live", {
        sessionId,
        codexSessionId: codexSession.id,
        source,
        attempt,
        ownership: codexSession.ownership,
      });
      cleanup();
      return true;
    };

    if (tryResolve("initial", 0)) return;

    if (typeof (fs as { watch?: unknown }).watch === "function") {
      const now = new Date();
      for (let dayOffset = 0; dayOffset <= 1; dayOffset++) {
        const d = new Date(now.getTime() + dayOffset * 86_400_000);
        const dirPath = path.join(
          sessionsBase,
          String(d.getFullYear()),
          String(d.getMonth() + 1).padStart(2, "0"),
          String(d.getDate()).padStart(2, "0"),
        );
        try {
          try { fs.mkdirSync(dirPath, { recursive: true }); } catch { /* ignore */ }
          const watcher = fs.watch(dirPath, { persistent: false }, (_event, filename) => {
            if (captured) return;
            if (typeof filename === "string" && filename && !filename.endsWith(".jsonl")) return;
            if (watchDebounceTimer) return;
            watchDebounceTimer = setTimeout(() => {
              watchDebounceTimer = null;
              if (!captured) tryResolve("watch", 0);
            }, CODEX_WATCH_DEBOUNCE_MS);
            watchDebounceTimer.unref?.();
          });
          watcher.unref?.();
          watchers.push(watcher);
        } catch (err) {
          logger.warn("pty.codex_session_id_watch_failed", { sessionId, dirPath, err: String(err) });
        }
      }
    }

    for (let i = 0; i < CODEX_FALLBACK_POLL_DELAYS_MS.length; i++) {
      const attempt = i;
      trackTimer(setTimeout(() => {
        try {
          if (captured) return;
          tryResolve("poll", attempt);
        } catch (err) {
          logger.warn("pty.codex_session_id_capture_failed", { sessionId, attempt, err: String(err) });
        }
      }, CODEX_FALLBACK_POLL_DELAYS_MS[i]));
    }

    trackTimer(setTimeout(() => {
      cleanup();
    }, CODEX_LIVE_CAPTURE_HARD_TIMEOUT_MS));
  };

  /**
   * The Muse session a tracked terminal started, proven by folder, TUI origin,
   * launch window, and no other terminal owning it (see `findMuseSessionForCwd`).
   */
  const findOwnedMuseSession = (
    sessionId: string,
    cwd: string,
    startedAt: string,
  ): { id: string } | null => {
    const excludedIds = new Set<string>();
    for (const candidate of sessionService.list({ limit: null })) {
      if (candidate.id === sessionId) continue;
      const targetId = resumeTargetIdForProvider(candidate, "muse");
      if (targetId) excludedIds.add(targetId.toLowerCase());
    }
    return findMuseSessionForCwd({
      cwd,
      startedAt,
      maxStartDeltaMs: MUSE_CAPTURE_MAX_START_DELTA_MS,
      excludedIds,
    });
  };

  /**
   * Muse takes no session id at launch, but its TUI creates the session folder
   * the moment it starts, before any prompt. Poll for it so a terminal knows
   * its resume target while it runs, on every platform: handle capture covers
   * macOS and Linux, but Windows may have no handle tool, and the exit line
   * ("To continue this session, run muse resume <id>") only arrives at exit.
   */
  const scheduleMuseSessionIdCaptureBestEffort = (sessionId: string, cwd: string, startedAt: string): void => {
    let done = false;
    const timers = new Set<NodeJS.Timeout>();
    const finish = (): void => {
      done = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    };
    const attempt = (index: number): void => {
      if (done) return;
      const session = sessionService.get(sessionId);
      if (!session || sanitizeResumeTargetId(session.resumeMetadata?.targetId ?? null)) {
        finish();
        return;
      }
      let found: { id: string } | null = null;
      try {
        found = findOwnedMuseSession(sessionId, cwd, startedAt);
      } catch (err) {
        logger.warn("pty.muse_session_id_capture_failed", { sessionId, attempt: index, err: String(err) });
        return;
      }
      if (!found) return;
      sessionService.setResumeCommand(sessionId, buildTrackedCliResumeCommand({
        provider: "muse",
        targetKind: "session",
        targetId: found.id,
        launch: {},
      }));
      logger.info("pty.muse_session_id_captured_live", { sessionId, museSessionId: found.id, attempt: index });
      finish();
    };
    MUSE_CAPTURE_POLL_DELAYS_MS.forEach((delayMs, index) => {
      const timer = setTimeout(() => attempt(index + 1), delayMs);
      timer.unref?.();
      timers.add(timer);
    });
  };

  const listOtherAdoptedKimiTargetIds = (sessionId: string): Set<string> => {
    const adoptedIds = new Set<string>();
    for (const candidate of sessionService.list({ limit: null })) {
      if (candidate.id === sessionId) continue;
      const targetId = resumeTargetIdForProvider(candidate, "kimi");
      if (targetId) adoptedIds.add(targetId);
    }
    return adoptedIds;
  };

  /**
   * Adopt the session id Kimi minted for a tracked terminal launch.
   *
   * Kimi cannot be handed a session id at launch — unlike Claude's
   * `--session-id` or Grok's `-s` — so the only handle on the conversation is
   * the session folder the CLI creates under
   * `~/.kimi-code/sessions/wd_<slug>_<hash12>/<sessionId>/`. Ownership layers:
   *
   *  1. the bucket itself is keyed by this terminal's cwd, and `state.json`
   *     `workDir` must agree when it is recorded;
   *  2. a narrow launch window around this PTY's start;
   *  3. exclusion of ids already adopted by any other terminal row.
   *
   * A capture that cannot prove ownership is skipped, never guessed: resuming
   * the wrong conversation is worse than offering no resume at all.
   */
  const scheduleKimiSessionIdCaptureBestEffort = (
    sessionId: string,
    cwd: string,
    startedAt: string,
  ): void => {
    const startedAtMs = Date.parse(startedAt);
    const startedAtFinite = Number.isFinite(startedAtMs) ? startedAtMs : null;
    const kimiHome = kimiCodeConfigHome({ homeDir: os.homedir() });
    let captured = false;
    const timers = new Set<NodeJS.Timeout>();

    const cleanup = (): void => {
      captured = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    };

    const tryResolve = (attempt: number): boolean => {
      if (captured) return true;
      const session = sessionService.get(sessionId);
      if (!session) {
        cleanup();
        return true;
      }
      if (sanitizeResumeTargetId(session.resumeMetadata?.targetId ?? null)) {
        cleanup();
        return true;
      }
      let excludedIds: Set<string>;
      try {
        excludedIds = listOtherAdoptedKimiTargetIds(sessionId);
      } catch (err) {
        // Capturing nothing is safer than adopting an id when the cross-session
        // ownership check could not run.
        logger.warn("pty.kimi_session_id_exclusion_query_failed", { sessionId, attempt, err: String(err) });
        return false;
      }

      const best = selectKimiLaunchSession({
        candidates: listKimiSessionCandidates({ kimiHome, cwd }),
        cwd,
        startedAtMs: startedAtFinite,
        excludedIds,
        maxStartDeltaMs: KIMI_LIVE_CAPTURE_MAX_START_DELTA_MS,
      });
      if (!best) return false;

      captured = true;
      sessionService.setResumeCommand(sessionId, buildTrackedCliResumeCommand({
        provider: "kimi",
        targetKind: "session",
        targetId: best.id,
        launch: {},
      }));
      logger.info("pty.kimi_session_id_captured_live", {
        sessionId,
        kimiSessionId: best.id,
        attempt,
        ownership: best.cwdMatched ? "session-cwd" : "window",
      });
      cleanup();
      return true;
    };

    if (tryResolve(0)) return;

    for (let i = 0; i < KIMI_FALLBACK_POLL_DELAYS_MS.length; i++) {
      const attempt = i + 1;
      const timer = setTimeout(() => {
        try {
          if (!captured) tryResolve(attempt);
        } catch (err) {
          logger.warn("pty.kimi_session_id_capture_failed", { sessionId, attempt, err: String(err) });
        }
      }, KIMI_FALLBACK_POLL_DELAYS_MS[i]);
      timer.unref?.();
      timers.add(timer);
    }

    const hardTimeout = setTimeout(() => cleanup(), KIMI_LIVE_CAPTURE_HARD_TIMEOUT_MS);
    hardTimeout.unref?.();
    timers.add(hardTimeout);
  };

  /**
   * A Devin terminal's last capture attempt, run once as its process exits
   * (`closeEntry`), with the end of what the terminal printed.
   */
  const devinFinalCaptures = new Map<string, (exitOutputTail: string) => void>();
  /** Enough of the output's end to hold Devin's exit hint, not the whole tail. */
  const DEVIN_EXIT_HINT_SCAN_CHARS = 4_096;

  /**
   * Adopt the session Devin opened for a tracked terminal launch. Devin takes
   * no id at launch and creates the session only once the first message is
   * sent. At exit it prints "devin -r <id> — resumes this session", which is
   * the proof this terminal ran that session: the exit attempt reads it first.
   * Before that, the session's lock file naming this terminal's pid
   * (`devinSessionCapture.ts`) is the proof; on Windows it is held open while
   * Devin runs and then names Devin's child process, so it rarely helps there.
   * A terminal killed before its hint falls back, at exit only, to the one
   * session Devin opened in this folder since the launch, when no other Devin
   * chat or terminal ran in the lane meanwhile. Otherwise nothing is adopted,
   * and Resume says so.
   */
  const scheduleDevinSessionIdCaptureBestEffort = (
    sessionId: string,
    laneId: string,
    cwd: string,
    startedAt: string,
    ptyPid: number | null,
  ): void => {
    const startedAtMs = Date.parse(startedAt);
    const sinceMs = Number.isFinite(startedAtMs) ? startedAtMs : Date.now();
    let done = false;
    const timers = new Set<NodeJS.Timeout>();
    const finish = (): void => {
      done = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      devinFinalCaptures.delete(sessionId);
    };
    const adopt = (devinSessionId: string, source: string, attempt: number): void => {
      // The launch's own metadata (its Devin mode) rides along: the store
      // keeps the current `launch` and only takes the id from this command.
      sessionService.setResumeCommand(sessionId, buildTrackedCliResumeCommand({
        provider: "devin",
        targetKind: "session",
        targetId: devinSessionId,
        launch: {},
      }));
      logger.info("pty.devin_session_id_captured_live", { sessionId, devinSessionId, attempt, source });
      finish();
    };
    const attempt = (index: number, exitOutputTail: string | null): void => {
      if (done) return;
      const session = sessionService.get(sessionId);
      if (!session || sanitizeResumeTargetId(session.resumeMetadata?.targetId ?? null)) {
        finish();
        return;
      }
      if (exitOutputTail) {
        const hinted = extractResumeCommandFromOutput(exitOutputTail, "devin");
        const hintedId = hinted ? parseTrackedCliResumeCommand(hinted, "devin")?.targetId ?? null : null;
        if (hintedId) {
          adopt(hintedId, "exit-hint", index);
          return;
        }
      }
      const excludedIds = new Set<string>();
      let otherDevinRanHere = false;
      for (const other of sessionService.list({ limit: null })) {
        if (other.id === sessionId) continue;
        const targetId = resumeTargetIdForProvider(other, "devin");
        if (targetId) excludedIds.add(targetId);
        if (
          other.laneId === laneId
          && (other.toolType === "devin" || other.toolType === "devin-chat")
          && (other.status === "running" || (other.endedAt != null && Date.parse(other.endedAt) >= sinceMs))
        ) {
          otherDevinRanHere = true;
        }
      }
      const candidates = listDevinSessionCandidates({ cwd, sinceMs });
      const owned = selectDevinLaunchSession({ candidates, ptyPid, excludedIds });
      if (owned) {
        adopt(owned.id, "lock-pid", index);
        return;
      }
      if (exitOutputTail === null) return;
      const sole = selectDevinSoleSession({ candidates, excludedIds, otherDevinRanHere });
      if (sole) adopt(sole.id, "sole-session", index);
    };
    const safeAttempt = (index: number, exitOutputTail: string | null): void => {
      try {
        attempt(index, exitOutputTail);
      } catch (err) {
        logger.warn("pty.devin_session_id_capture_failed", { sessionId, attempt: index, err: String(err) });
      }
    };
    devinFinalCaptures.set(sessionId, (exitOutputTail) => {
      safeAttempt(-1, exitOutputTail);
      finish();
    });
    // The polls end on their own; the exit attempt stays armed until exit.
    DEVIN_CAPTURE_POLL_DELAYS_MS.forEach((delayMs, index) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        safeAttempt(index + 1, null);
      }, delayMs);
      timer.unref?.();
      timers.add(timer);
    });
  };

  const flushPendingPtyOutput = (entry: PtyEntry): void => {
    const trailing = takeCanonicalPtyOutput(entry, "", true);
    if (trailing) entry.processOutputData?.(trailing);
  };

  const closeEntry = (ptyId: string, exitCode: number | null) => {
    const entry = ptys.get(ptyId);
    if (!entry) return;
    if (entry.disposed) return;
    flushPendingPtyOutput(entry);
    // Before the row ends, with Devin's last words: its exit hint names the session.
    devinFinalCaptures.get(entry.sessionId)?.(entry.recentOutputTail.slice(-DEVIN_EXIT_HINT_SCAN_CHARS));
    // After the CLI's own last words (Kimi 2.8.1: `Model "…" is not configured
    // in config.toml`), before the output closes.
    const initialInputExitNotice = entry.initialInputExitNotice;
    entry.initialInputExitNotice = null;
    initialInputExitNotice?.();
    // Qwen's one-line refusal of `tools.executionSandbox` names ACP and LSP,
    // not the settings fix, so the fix follows it in the terminal.
    if (entry.toolTypeHint === "qwen") {
      const sandboxRefusal = qwenExecutionSandboxRefusal(entry.recentOutputTail.slice(-4_096), "terminal");
      if (sandboxRefusal) entry.processOutputData?.(`\r\n${BRAND.NAME}: ${sandboxRefusal}\r\n`);
    }
    entry.processOutputData = null;
    if (entry.piSessionLeaseUpgradeTimer) {
      clearTimeout(entry.piSessionLeaseUpgradeTimer);
      entry.piSessionLeaseUpgradeTimer = null;
    }
    entry.piSessionLease?.release();
    entry.piSessionLease = null;
    entry.openCodeLease?.release();
    entry.openCodeLease = null;
    entry.disposed = true;
    recordCliTurnRunning(entry);
    entry.attentionRequested = false;
    // The process that was serving those ports is gone, so the launchpad chips
    // must go with it rather than pointing at a dead port.
    devServerRegistry.forgetSession(entry.sessionId);
    sessionService.clearAttentionRequest(entry.sessionId);
    if (!entry.chatSessionId && isTrackedAgentCliToolType(entry.toolTypeHint)) {
      releaseChatBrowser?.(entry.sessionId);
    }
    if (entry.aiTitleTimer) {
      clearTimeout(entry.aiTitleTimer);
      entry.aiTitleTimer = null;
    }
    if (entry.sessionHandleCaptureTimer) {
      clearTimeout(entry.sessionHandleCaptureTimer);
      entry.sessionHandleCaptureTimer = null;
    }
    if (entry.startupTimer) {
      clearTimeout(entry.startupTimer);
      entry.startupTimer = null;
    }
    flushResumeCommandScan(entry);
    if (entry.initialInputTimer) {
      clearTimeout(entry.initialInputTimer);
      entry.initialInputCancel?.();
      entry.initialInputCancel = null;
      entry.initialInputTimer = null;
    }
    cleanupEntryPaths(entry);
    flushPreview(entry);
    // Release the live-tail buffer (up to LIVE_TRANSCRIPT_TAIL_BUFFER_CHARS
    // per session). Disposed entries linger in the `ptys` map for replacement
    // lookups; without this, every ended terminal would keep its 2 MB tail
    // pinned indefinitely.
    entry.recentOutputTail = "";

    entry.processExitCode = exitCode;
    const endedAt = new Date().toISOString();
    let status = statusFromExit(exitCode);
    let endExitCode = exitCode;
    let endEndedAt = endedAt;
    // A resume that dies on launch must not clobber the row it took over: the
    // prior session is still resumable, and stamping it failed/exit-2 makes it
    // look permanently dead. Only an *immediate* nonzero exit counts as a
    // launch failure (a bad flag, a missing binary, a shell usage error) —
    // once the CLI has actually been running, a real nonzero exit is its own.
    const priorEndState = entry.priorEndState;
    if (
      priorEndState
      && status === "failed"
      && Date.now() - entry.createdAt <= RESUME_LAUNCH_FAILURE_WINDOW_MS
    ) {
      logger.warn("pty.resume_launch_failed_status_preserved", {
        sessionId: entry.sessionId,
        ptyId,
        exitCode,
        priorStatus: priorEndState.status,
      });
      status = priorEndState.status;
      endExitCode = priorEndState.exitCode;
      endEndedAt = priorEndState.endedAt ?? endedAt;
    }
    sessionService.end({ sessionId: entry.sessionId, endedAt: endEndedAt, exitCode: endExitCode, status });
    // A shell App Control just replaced goes now, not on the next tick.
    if (entry.agentShellCleanupCandidate) sessionService.agentShells.sweepQuietly();
    flushFinalTerminalSnapshot(entry);
    scheduleTranscriptDependentWork(entry, "close");
    if (entry.cliTurnInterruptTimer) clearTimeout(entry.cliTurnInterruptTimer);
    entry.cliTurnInterruptTimer = null;
    if (entry.cliGoalCheckTimer) clearTimeout(entry.cliGoalCheckTimer);
    entry.cliGoalCheckTimer = null;
    if (entry.cliSubagentRecheckTimer) clearTimeout(entry.cliSubagentRecheckTimer);
    entry.cliSubagentRecheckTimer = null;
    if (entry.vendorPromptTrailingTimer) clearTimeout(entry.vendorPromptTrailingTimer);
    entry.vendorPromptTrailingTimer = null;
    // A prompt the terminal showed is gone with it; an agent's own ask stays.
    resolveCliTurnAttention(entry);
    clearIdleTimer(entry.sessionId);
    const finalRuntimeState = runtimeFromStatus(status);
    setRuntimeState(entry.sessionId, finalRuntimeState, { touch: false });
    runtimeStates.delete(entry.sessionId);
    if (
      entry.chatSessionId
      && isChatCliRoutingEntry(entry)
      && activeTerminalByChatSession.get(entry.chatSessionId) === entry.sessionId
    ) {
      const replacement = liveChatCliEntriesFor(entry.chatSessionId)[0] ?? null;
      if (replacement) {
        activeTerminalByChatSession.set(entry.chatSessionId, replacement.sessionId);
      } else {
        activeTerminalByChatSession.delete(entry.chatSessionId);
      }
    }
    if (
      entry.chatSessionId
      && isAuxiliaryRoutingEntry(entry)
      && activeAuxiliaryTerminalByChatSession.get(entry.chatSessionId) === entry.sessionId
    ) {
      const replacement = liveAuxiliaryEntriesFor(entry.chatSessionId)[0] ?? null;
      if (replacement) {
        activeAuxiliaryTerminalByChatSession.set(entry.chatSessionId, replacement.sessionId);
      } else {
        activeAuxiliaryTerminalByChatSession.delete(entry.chatSessionId);
      }
    }
    try {
      onSessionRuntimeSignal?.({
        laneId: entry.laneId,
        sessionId: entry.sessionId,
        runtimeState: finalRuntimeState,
        lastOutputPreview: entry.latestPreviewLine ?? entry.lastPreviewWritten ?? null,
        at: endedAt
      });
    } catch {
      // ignore callback failures
    }

    // Best-effort head SHA at end; never block exit.
    Promise.resolve()
      .then(async () => {
        const sha = await computeHeadShaBestEffort(entry.boundCwd || entry.laneWorktreePath);
        if (sha) sessionService.setHeadShaEnd(entry.sessionId, sha);
      })
      .catch(() => {})
      .finally(() => {
        if (!entry.tracked) return;
        try {
          onSessionEnded?.({ laneId: entry.laneId, sessionId: entry.sessionId, exitCode });
        } catch {
          // ignore
        }
      });

    flushQueuedPtyData(entry, { ptyId, sessionId: entry.sessionId });
    emitPtyExit(entry, { ptyId, sessionId: entry.sessionId, exitCode });
    ptys.delete(ptyId);
  };

  const attachTranscriptStreamErrorHandler = (entry: PtyEntry, stream: fs.WriteStream): void => {
    stream.on("error", (err) => disableTranscriptWrite(entry, err));
  };

  const queueTranscriptRolloverChunk = (entry: PtyEntry, chunk: Buffer): void => {
    entry.transcriptRolloverPendingChunks.push(chunk);
    entry.transcriptRolloverPendingBytes += chunk.length;
    if (entry.transcriptRolloverPendingBytes <= MAX_TRANSCRIPT_BYTES) return;

    // pause() provides the normal backpressure path. Keep a bounded tail as a
    // defensive fallback for a backend that cannot pause or has already
    // queued callbacks; older pending bytes cannot be part of the retained
    // contiguous window once they are dropped, so the rollover also drops the
    // preceding file tail.
    const tail = utf8SafeTail(
      Buffer.concat(entry.transcriptRolloverPendingChunks, entry.transcriptRolloverPendingBytes),
      MAX_TRANSCRIPT_BYTES,
    );
    entry.transcriptRolloverPendingChunks = [tail];
    entry.transcriptRolloverPendingBytes = tail.length;
    entry.transcriptRolloverPendingTrimmed = true;
  };

  const openTranscriptAppendStream = (entry: PtyEntry): fs.WriteStream => {
    const stream = fs.createWriteStream(entry.transcriptPath, { flags: "a" });
    attachTranscriptStreamErrorHandler(entry, stream);
    return stream;
  };

  const rollTranscript = async (entry: PtyEntry): Promise<void> => {
    try {
      // Output is normally paused, but loop if a backend delivered already-
      // queued chunks while the async file replacement was in flight.
      while (!entry.transcriptWriteDisabled) {
        const previousStream = entry.transcriptStream;
        entry.transcriptStream = null;
        await endTranscriptStream(previousStream);
        if (entry.transcriptWriteDisabled) return;

        const pendingChunks = entry.transcriptRolloverPendingChunks;
        const pendingBytes = entry.transcriptRolloverPendingBytes;
        const pendingTrimmed = entry.transcriptRolloverPendingTrimmed;
        const rolloverEndOffset = entry.transcriptBytesWritten;
        entry.transcriptRolloverPendingChunks = [];
        entry.transcriptRolloverPendingBytes = 0;
        entry.transcriptRolloverPendingTrimmed = false;

        const pending = pendingChunks.length === 1
          ? pendingChunks[0]!
          : Buffer.concat(pendingChunks, pendingBytes);
        const oldTailBudget = pendingTrimmed
          ? 0
          : Math.max(0, Math.min(
              TRANSCRIPT_ROLLOVER_TARGET_BYTES,
              MAX_TRANSCRIPT_BYTES - pending.length,
            ));
        const previous = await readFileTailBuffer(entry.transcriptPath, oldTailBudget);
        const oldTail = utf8SafeTail(previous.tail, oldTailBudget);
        const retained = oldTail.length > 0
          ? Buffer.concat([oldTail, pending], oldTail.length + pending.length)
          : pending;
        const nextBaseOffset = Math.max(0, rolloverEndOffset - retained.length);
        const state: TranscriptRolloverState = {
          version: TRANSCRIPT_ROLLOVER_STATE_VERSION,
          baseOffset: nextBaseOffset,
          retainedBytes: retained.length,
        };
        const journal: TranscriptRolloverJournal = {
          version: TRANSCRIPT_ROLLOVER_STATE_VERSION,
          previousBaseOffset: entry.transcriptBaseOffset,
          previousRetainedBytes: previous.size,
          nextBaseOffset,
          nextRetainedBytes: retained.length,
        };

        await writeFileAtomicAsync(
          transcriptRolloverJournalPath(entry.transcriptPath),
          `${JSON.stringify(journal)}\n`,
        );
        const retainedTmpPath = await writeFileDurableTemp(entry.transcriptPath, retained);
        const backupPath = transcriptRolloverBackupPath(entry.transcriptPath);
        await fs.promises.unlink(backupPath).catch(() => {});
        await fs.promises.rename(entry.transcriptPath, backupPath);
        try {
          await fs.promises.rename(retainedTmpPath, entry.transcriptPath);
        } catch (error) {
          await fs.promises.rename(backupPath, entry.transcriptPath).catch(() => {});
          await fs.promises.unlink(retainedTmpPath).catch(() => {});
          throw error;
        }
        entry.transcriptBaseOffset = nextBaseOffset;
        entry.transcriptRetainedBytes = retained.length;
        await writeFileAtomicAsync(
          transcriptRolloverStatePath(entry.transcriptPath),
          `${JSON.stringify(state)}\n`,
        );
        await clearCompletedTranscriptRolloverTransaction(entry.transcriptPath);
        if (entry.disposed) return;

        // If output arrived despite pause(), either append it while the file
        // still fits or run another bounded rollover without resuming first.
        if (
          entry.transcriptRolloverPendingTrimmed
          || entry.transcriptRetainedBytes + entry.transcriptRolloverPendingBytes > MAX_TRANSCRIPT_BYTES
        ) {
          continue;
        }

        const stream = openTranscriptAppendStream(entry);
        entry.transcriptStream = stream;
        for (const chunk of entry.transcriptRolloverPendingChunks) {
          stream.write(chunk);
          entry.transcriptRetainedBytes += chunk.length;
        }
        entry.transcriptRolloverPendingChunks = [];
        entry.transcriptRolloverPendingBytes = 0;
        entry.transcriptRolloverPendingTrimmed = false;
        entry.transcriptRolloverInProgress = false;
        if (entry.transcriptPausedForRollover) {
          entry.transcriptPausedForRollover = false;
          setOutputPaused(entry, "transcript-rollover", false);
        }
        return;
      }
    } catch (err) {
      disableTranscriptWrite(entry, err);
    } finally {
      entry.transcriptRolloverInProgress = false;
      entry.transcriptRolloverPromise = null;
      // pause() really stops reading now, so no exit path may leave it set.
      if (entry.transcriptPausedForRollover) {
        entry.transcriptPausedForRollover = false;
        setOutputPaused(entry, "transcript-rollover", false);
      }
    }
  };

  const beginTranscriptRollover = (entry: PtyEntry, firstChunk: Buffer): void => {
    entry.transcriptRolloverInProgress = true;
    queueTranscriptRolloverChunk(entry, firstChunk);
    // Publish the promise before pause(): a backend is allowed to surface an
    // exit synchronously from pause, and close/dispose must still await the
    // queued transcript replacement before transcript-dependent work starts.
    entry.transcriptRolloverPromise = Promise.resolve().then(() => rollTranscript(entry));
    // The bounded pending tail above is the fallback when pause is absent.
    entry.transcriptPausedForRollover = true;
    setOutputPaused(entry, "transcript-rollover", true);
  };

  const writeTranscript = (entry: PtyEntry, data: string) => {
    if (!entry.tracked || entry.transcriptWriteDisabled) return;
    try {
      const chunk = Buffer.from(data, "utf8");
      entry.transcriptBytesWritten += chunk.length;
      if (entry.transcriptRolloverInProgress) {
        queueTranscriptRolloverChunk(entry, chunk);
        return;
      }
      const stream = entry.transcriptStream;
      if (!stream || stream.destroyed) {
        disableTranscriptWrite(entry, new Error("Transcript stream is closed"));
        return;
      }
      if (entry.transcriptRetainedBytes + chunk.length > MAX_TRANSCRIPT_BYTES) {
        beginTranscriptRollover(entry, chunk);
        return;
      }
      stream.write(chunk);
      entry.transcriptRetainedBytes += chunk.length;
    } catch (err) {
      disableTranscriptWrite(entry, err);
    }
  };

  const runResumeCommandScan = (entry: PtyEntry) => {
    entry.resumeScanAt = Date.now();
    if (!entry.resumeScanBuffer) return;
    const detected = extractResumeCommandFromOutput(entry.resumeScanBuffer, entry.toolTypeHint);
    if (detected && detected !== entry.resumeCommand) {
      entry.resumeCommand = detected;
      entry.resumeCommandIsFallback = false;
      sessionService.setResumeCommand(entry.sessionId, detected);
    }
  };

  // The scan strips ANSI and runs its regexes over the whole 12K window, so
  // running it per chunk made a busy terminal's first minute cost ~45% of the
  // brain's CPU. Scan at most every RESUME_SCAN_INTERVAL_MS, with a trailing
  // scan so the last output is always looked at.
  const scheduleResumeCommandScan = (entry: PtyEntry) => {
    if (entry.resumeScanTimer) return;
    const waitMs = entry.resumeScanAt + RESUME_SCAN_INTERVAL_MS - Date.now();
    if (waitMs <= 0) {
      runResumeCommandScan(entry);
      return;
    }
    entry.resumeScanTimer = setTimeout(() => {
      entry.resumeScanTimer = null;
      if (!entry.disposed) runResumeCommandScan(entry);
    }, waitMs);
    entry.resumeScanTimer.unref?.();
  };

  /** On close, scan the output a pending throttled scan has not looked at yet. */
  const flushResumeCommandScan = (entry: PtyEntry) => {
    if (!entry.resumeScanTimer) return;
    clearResumeScanTimer(entry);
    runResumeCommandScan(entry);
  };

  const appendRecentOutput = (entry: PtyEntry, data: string) => {
    if (!data) return;
    const next = `${entry.recentOutputTail}${data}`;
    entry.recentOutputTail = next.length > LIVE_TRANSCRIPT_TAIL_BUFFER_CHARS + LIVE_TRANSCRIPT_TAIL_TRIM_SLACK_CHARS
      ? tailString(next, LIVE_TRANSCRIPT_TAIL_BUFFER_CHARS)
      : next;
  };

  const outputClearsSettledState = (entry: PtyEntry): boolean =>
    !(entry.tracked && isTrackedAgentCliToolType(entry.toolTypeHint));

  const flushPreview = (entry: PtyEntry) => {
    const candidate = (entry.latestPreviewLine ?? "").trim();
    if (!candidate) return;
    if (candidate === entry.lastPreviewWritten) return;
    entry.lastPreviewWritten = candidate;
    sessionService.setLastOutputPreview(entry.sessionId, candidate, {
      clearSettled: outputClearsSettledState(entry),
    });
  };

  /** A tracked agent CLI: its row line never comes off its screen (`setAgentCliSubtitle`). */
  const isAgentCliEntry = (entry: PtyEntry): boolean => isTrackedAgentCliToolType(entry.toolTypeHint);

  /**
   * A tracked agent CLI's row line, from a structured source only: the reply's
   * line a hook or server event handed over (Claude's and Codex's Stop,
   * OpenCode's text parts) or the CLI's own store kept (Copilot's event log,
   * Devin's `sessions.db`, `readCliReplyAtTurnEnd`), or the prompt the person sent (typed here, a launch's first
   * prompt, Claude's UserPromptSubmit, Copilot's userPromptSubmitted). Never
   * its screen: a TUI draws in pieces, so a line read back from it is a
   * fragment. A goal or a needs-you reason outranks it on the row.
   */
  const setAgentCliSubtitle = (entry: PtyEntry, line: string | null): void => {
    if (!line || entry.disposed) return;
    entry.latestPreviewLine = line;
    flushPreview(entry);
  };

  /**
   * Follows the line typed into a tracked agent CLI and returns the line an
   * Enter sent (null when none was sent, or when it cannot be known). Keys
   * that move the cursor or recall history (any escape sequence but a paste's
   * markers and focus reports) make the line unknowable until the next Enter;
   * a paste's line breaks are part of the prompt.
   */
  const noteCliPromptTyping = (entry: PtyEntry, data: string): string | null => {
    let line: string | null = entry.cliPromptLine ?? "";
    let inPaste = entry.cliPromptInPaste === true;
    let sent: string | null = null;
    for (let index = 0; index < data.length; index += 1) {
      const char = data[index]!;
      if (char === "\x1b") {
        if (data.startsWith("\x1b[200~", index)) {
          inPaste = true;
          index += 5;
          continue;
        }
        if (data.startsWith("\x1b[201~", index)) {
          inPaste = false;
          index += 5;
          continue;
        }
        if (!data.startsWith("\x1b[I", index) && !data.startsWith("\x1b[O", index)) line = null;
        const sequence = /^\x1b\[[0-?]*[ -/]*[@-~]/.exec(data.slice(index, index + 32));
        index += sequence ? sequence[0].length - 1 : 0;
        continue;
      }
      if ((char === "\r" || char === "\n") && !inPaste) {
        if (char === "\n" && data[index - 1] === "\r") continue;
        sent = line;
        line = "";
        continue;
      }
      if (line == null) continue;
      if (char === "\r" || char === "\n") line += " ";
      else if (char === "\x7f" || char === "\b") line = line.slice(0, -1);
      else if (char === "\x15" || char === "\x03") line = "";
      else if (char >= " " && line.length < 4_096) line += char;
    }
    entry.cliPromptLine = line;
    entry.cliPromptInPaste = inPaste;
    return sent;
  };

  /**
   * Whether one key written to a tracked CLI is a menu's answer, not the first
   * letter of a prompt: a lone number or letter while the CLI waits on the
   * person, or typed into an empty line while its screen shows a selection
   * menu (a slash command's, which raises no signal). Such a menu takes the
   * key with no Enter, so the typed line must not keep it. During a turn the
   * CLI reports itself, no menu is open but its asks, which are the first case.
   */
  const cliKeyAnswersMenu = (entry: PtyEntry, data: string, phase: CliTurnPhase): boolean => {
    if (!/^[0-9A-Za-z]$/.test(data)) return false;
    if (phase === "needs-input") return true;
    if (entry.cliPromptLine || entry.cliPromptInPaste) return false;
    if (phase === "working" && entry.cliTurn && isExactCliTurnSource(entry.cliTurn.source)) return false;
    const screen = entry.terminalSnapshot
      ? visibleRowsFromTerminal(entry.terminalSnapshot.terminal).map((row) => stripAnsi(row.text)).join("\n")
      : cliStatusScreenTextFromOutputTail(readRecentOutputTail(entry));
    return cliScreenShowsSelectionMenu(screen);
  };

  /**
   * The prompt the person just sent is the row's subtitle until the agent's
   * reply arrives through a structured source. A slash command, a menu answer
   * or a line with no words stays off the row.
   */
  const showSentPromptAsPreview = (entry: PtyEntry, sentLine: string): void => {
    const prompt = sanitizeTrackedCliPromptSeed(sentLine);
    if (!prompt || isProviderSlashCommandInput(prompt)) return;
    setAgentCliSubtitle(entry, agentCliSubtitleLine(prompt));
  };

  /**
   * A line an Enter sent. A CLI that reports its own turns (hooks, OSC 7501,
   * OpenCode's events) confirms it by starting the turn, so the line waits
   * for that (`applyCliTurnSignal`): Devin took an early Enter as a line break
   * and the row showed a line it never sent (live pass 21). A CLI DAEX can
   * only guess about, or one already mid-turn (the line is queued), shows it
   * at once.
   */
  const noteSentPromptForSubtitle = (entry: PtyEntry, sentLine: string, phaseBefore: CliTurnPhase): void => {
    const prompt = sanitizeTrackedCliPromptSeed(sentLine);
    if (prompt && !isProviderSlashCommandInput(prompt)) entry.cliLastSentPrompt = prompt;
    const turn = entry.cliTurn;
    if (turn && phaseBefore === "idle" && isExactCliTurnSource(turn.source)) {
      entry.cliPendingSubtitlePrompt = sentLine;
      return;
    }
    entry.cliPendingSubtitlePrompt = null;
    showSentPromptAsPreview(entry, sentLine);
  };

  /**
   * The CLI's own hook named the prompt it took (Claude's UserPromptSubmit,
   * Copilot's userPromptSubmitted): that text, not DAEX's typed line, is the
   * row's line, so the held typed line is dropped. `fullPrompt`, when the hook
   * carries the whole prompt, also becomes the last sent prompt.
   */
  const adoptHookPrompt = (entry: PtyEntry, fullPrompt: string | null): void => {
    entry.cliPendingSubtitlePrompt = null;
    const prompt = fullPrompt ? sanitizeTrackedCliPromptSeed(fullPrompt) : "";
    if (prompt) entry.cliLastSentPrompt = prompt;
  };

  const updatePreviewThrottled = (entry: PtyEntry, chunk: string) => {
    // A shell's row line is its screen's last line. An agent CLI's is set only
    // by `setAgentCliSubtitle`; its output only keeps the activity clock.
    if (!isAgentCliEntry(entry)) {
      const next = derivePreviewFromChunk({
        previousLine: entry.previewCurrentLine,
        previousPreview: entry.latestPreviewLine,
        previousCursor: entry.previewCursor,
        chunk,
        maxChars: 220,
      });
      entry.previewCurrentLine = next.nextLine;
      entry.previewCursor = next.nextCursor ?? null;
      entry.latestPreviewLine = next.preview;
    }

    const now = Date.now();
    if (now - entry.lastPreviewWriteAt < 900) return;
    entry.lastPreviewWriteAt = now;
    // Refresh the activity timestamp on every throttled output tick — even when
    // the derived preview line is blank or unchanged — so a tracked session
    // emitting steady but non-preview-changing output (spinners, repeated
    // status lines) is not wrongly flagged idle by the stale-session detector.
    // A new preview line writes the same timestamp with it, so such a tick is
    // one synced row write, not two: one busy terminal was about two database
    // versions a second, each sent to every synced device.
    //
    // An agent CLI's output counts only during a turn someone started
    // (`cliTurnInProgress`): its startup chatter, a late MCP connect, or a
    // redraw at its prompt would move an idle row's time to "now". Every
    // tracked CLI has a turn tracker; one without (none today) keeps the clock.
    const candidate = (entry.latestPreviewLine ?? "").trim();
    const previewWillWrite = Boolean(candidate) && candidate !== entry.lastPreviewWritten;
    const outputIsActivity = !isAgentCliEntry(entry) || !entry.cliTurn || cliTurnInProgress(entry);
    if (entry.tracked && !previewWillWrite && outputIsActivity) {
      sessionService.touchSessionActivity(
        entry.sessionId,
        new Date(now).toISOString(),
        { clearSettled: outputClearsSettledState(entry) },
      );
    }
    flushPreview(entry);
  };

  const emitRuntimeSignalThrottled = (entry: PtyEntry, reportedState: TerminalRuntimeState) => {
    if (!entry.tracked || !onSessionRuntimeSignal) return;
    // Startup chatter reads as the list reads it (`enrichSessions`): Ready.
    const runtimeState: TerminalRuntimeState = reportedState === "running" && isCliStartupChatter(entry) ? "idle" : reportedState;
    const now = Date.now();
    const preview = entry.latestPreviewLine ?? entry.lastPreviewWritten ?? null;
    const agentIds = entry.cliSubagents ? [...entry.cliSubagents.live.keys()] : null;
    const agentsKey = agentIds?.join("\n") ?? "";
    const stateChanged = runtimeState !== entry.lastRuntimeSignalState || agentsKey !== entry.lastRuntimeSignalAgents;
    const previewChanged = preview !== entry.lastRuntimeSignalPreview;
    const periodicHeartbeatDue = now - entry.lastRuntimeSignalAt >= 10_000;
    const previewEmitDue = previewChanged && now - entry.lastRuntimeSignalAt >= 1_200;
    if (!stateChanged && !previewEmitDue && !periodicHeartbeatDue) return;
    entry.lastRuntimeSignalAt = now;
    entry.lastRuntimeSignalState = runtimeState;
    entry.lastRuntimeSignalPreview = preview;
    entry.lastRuntimeSignalAgents = agentsKey;
    try {
      onSessionRuntimeSignal({
        laneId: entry.laneId,
        sessionId: entry.sessionId,
        runtimeState,
        lastOutputPreview: preview,
        at: new Date(now).toISOString(),
        ...(entry.cliTurn && isExactCliTurnSource(entry.cliTurn.source) ? { exactTurnState: true } : {}),
        // Sent whenever the tracker exists, also after the turn source fell
        // back to output timing, so a later stop still drains the push run.
        ...(agentIds ? { backgroundAgentIds: agentIds } : {}),
      });
    } catch {
      // ignore callback failures
    }
  };

  // --- Tracked agent CLI turns (cliTurnSignals.ts) ---------------------------

  const cliTurnStartedListeners = new Set<(event: TrackedCliTurnStartedEvent) => void>();
  /** A stopped CLI's process id until it has exited, for `stopAndWaitForExit` retries. */
  const pendingAgentCliExitPids = new Map<string, number>();
  const cliTurnEndedListeners = new Set<(event: TrackedCliTurnEndedEvent) => void>();

  const announceCliTurnTransition = (entry: PtyEntry, transition: CliTurnTransition, now: number): void => {
    if (!transition.announce) return;
    const at = new Date(now).toISOString();
    if (transition.to === "working" && transition.from !== "working") {
      const event: TrackedCliTurnStartedEvent = {
        laneId: entry.laneId,
        sessionId: entry.sessionId,
        startedAt: transition.turnStartedAt != null ? new Date(transition.turnStartedAt).toISOString() : at,
        source: transition.source,
      };
      for (const listener of cliTurnStartedListeners) {
        try { listener(event); } catch { /* a listener's failure is its own */ }
      }
      return;
    }
    if (transition.to === transition.from || transition.to === "working") return;
    const event: TrackedCliTurnEndedEvent = {
      laneId: entry.laneId,
      sessionId: entry.sessionId,
      turnStartedAt: transition.turnStartedAt != null ? new Date(transition.turnStartedAt).toISOString() : null,
      endedAt: at,
      // `cliLastTurnInterrupted` is set for this end just before (`applyCliTurnSignal`).
      outcome: transition.to === "needs-input"
        ? "needs-input"
        : transition.endReason === "failure"
          ? "failed"
          : entry.cliLastTurnInterrupted === true ? "interrupted" : "done",
      source: transition.source,
    };
    for (const listener of cliTurnEndedListeners) {
      try { listener(event); } catch { /* a listener's failure is its own */ }
    }
  };

  /** Raise the Work row's hand for what the CLI said it waits on; an agent's own ask is left alone. */
  const raiseCliTurnAttention = (entry: PtyEntry, message: string): void => {
    const session = sessionService.get(entry.sessionId);
    if (!session || session.status !== "running") return;
    if (session.attentionRequestedAt && session.attentionSource !== "cli_prompt") return;
    if (session.attentionRequestedAt && session.attentionMessage === message) return;
    const raised = onSessionAttentionRequested
      ? onSessionAttentionRequested({ sessionId: entry.sessionId, message, source: "cli_prompt" })
      : sessionService.requestAttention(entry.sessionId, message, "cli_prompt");
    if (!raised) return;
    entry.attentionRequested = true;
    entry.cliPromptAttentionRaised = true;
  };

  const resolveCliTurnAttention = (entry: PtyEntry): void => {
    if (!entry.cliPromptAttentionRaised) return;
    entry.cliPromptAttentionRaised = false;
    entry.attentionRequested = false;
    if (sessionService.get(entry.sessionId)?.attentionSource === "cli_prompt") {
      sessionService.clearAttentionRequest(entry.sessionId, "cli_prompt");
    }
    onSessionAttentionResolved?.({ laneId: entry.laneId, sessionId: entry.sessionId });
  };

  /**
   * The runtime state an exact-signal session shows. A raised hand the CLI did
   * not report (an agent's own `ade chat ask`, a dialog the screen check found
   * after a turn) keeps the row waiting after its turn, as for every CLI.
   */
  const exactCliRuntimeState = (entry: PtyEntry, turn: CliTurnState): TerminalRuntimeState => {
    if (turn.phase !== "working" && entry.attentionRequested) return "waiting-input";
    return runtimeStateForCliTurnPhase(turn.phase);
  };

  /**
   * A tracked CLI busy before anyone sent it a prompt: loading its MCP
   * servers or extensions, or saying "working" over OSC 7501 while it starts
   * (Grok did for 23 s; Codex and the screen guesses do too). No turn has
   * started, so the row reads "Ready", not "Working". A launch that carried a
   * first prompt, or a line sent since, is a real turn.
   */
  const isCliStartupChatter = (entry: PtyEntry): boolean => {
    const turn = entry.cliTurn;
    return Boolean(turn)
      && entry.cliTurnSeenThisLaunch !== true
      && entry.cliLaunchPending !== true
      && !turn!.turnAnnounced
      && !turn!.submittedSinceEnd;
  };

  /**
   * A tracked CLI is in a turn someone started: working, after a submitted
   * line (or a launch's first prompt) or a turn its own signal announced.
   * Working with neither is startup chatter or a redraw at its prompt (a late
   * MCP connect, Claude's idle repaint every 10–20 s), which only the output
   * guess (Cursor, Qwen, or a CLI before its first exact report) reads as
   * work.
   */
  const cliTurnInProgress = (entry: PtyEntry): boolean => {
    const turn = entry.cliTurn;
    return turn != null && turn.phase === "working" && (turn.turnAnnounced || turn.submittedSinceEnd);
  };

  /** The CLI's live agents changed: refresh the row and tell the push publisher now. */
  const publishCliSubagentsChanged = (entry: PtyEntry): void => {
    // A CLI waiting only on its agents is still owed a continue after a crash.
    recordCliTurnRunning(entry);
    try {
      sessionService.notifyChanged(entry.sessionId);
    } catch (error) {
      logger.warn("pty.cli_subagents_notify_failed", { sessionId: entry.sessionId, error: String(error) });
    }
    emitRuntimeSignalThrottled(entry, computeRuntimeState(entry.sessionId, "running"));
  };

  /**
   * A reply's line that arrives after its turn ended (Codex's Stop hook,
   * Copilot's event log, Devin's `sessions.db`). The turn's end was announced
   * before it, and the line's write alone tells no one: the row showed it
   * only at its next refresh, 10–20 s later. One change per turn, so the row
   * reads it now; the runtime signal's preview would wait for more output.
   */
  const showLateCliReplyLine = (entry: PtyEntry, line: string): void => {
    const before = entry.lastPreviewWritten;
    setAgentCliSubtitle(entry, line);
    if (entry.lastPreviewWritten === before) return;
    try {
      sessionService.notifyChanged(entry.sessionId);
    } catch (error) {
      logger.warn("pty.cli_reply_notify_failed", { sessionId: entry.sessionId, error: String(error) });
    }
    entry.lastRuntimeSignalAt = 0;
    emitRuntimeSignalThrottled(entry, computeRuntimeState(entry.sessionId, "running"));
  };

  /** Copilot's own session id for a terminal (pre-assigned at launch), or null. */
  const copilotSessionIdFor = (entry: PtyEntry): string | null => {
    const metadata = sessionService.get(entry.sessionId)?.resumeMetadata ?? null;
    return metadata?.provider === "copilot" ? metadata.targetId?.trim() || null : null;
  };

  /**
   * The Devin session a terminal holds: the one it named (`devin -r <id>`),
   * the one it read from before, the one whose lock names its process, else
   * the one Devin opened in its folder since it started (as a CLI child's
   * report reads it, `readDevinFinalMessage`). Two or more is no proof.
   */
  const devinSessionIdFor = (entry: PtyEntry): string | null => {
    const metadata = sessionService.get(entry.sessionId)?.resumeMetadata ?? null;
    const named = metadata?.provider === "devin" ? metadata.targetId?.trim() || null : null;
    if (named) return named;
    if (entry.cliDevinSessionId) return entry.cliDevinSessionId;
    const candidates = listDevinSessionCandidates({ cwd: entry.boundCwd, sinceMs: entry.createdAt });
    const owned = selectDevinLaunchSession({ candidates, ptyPid: entry.pty.pid ?? null, excludedIds: new Set() });
    const picked = owned ?? (candidates.length === 1 ? candidates[0]! : null);
    if (picked) entry.cliDevinSessionId = picked.id;
    return picked?.id ?? null;
  };

  /** How long after a turn's end a reply not yet in the CLI's store is looked for again, once. */
  const CLI_REPLY_STORE_RETRY_MS = 1_000;

  /**
   * The agy conversation a terminal holds: the one it resumed by id, the one
   * it was read from before, else the one agy started in its folder since the
   * terminal did (`findAntigravityTerminalConversation`). Read from agy's own
   * local log only; no Google API is called.
   */
  const antigravityConversationIdFor = (entry: PtyEntry): string | null => {
    const metadata = sessionService.get(entry.sessionId)?.resumeMetadata ?? null;
    const named = metadata?.provider === "antigravity" ? metadata.targetId?.trim() || null : null;
    if (named) return named;
    if (entry.cliAntigravityConversationId) return entry.cliAntigravityConversationId;
    if (!entry.boundCwd) return null;
    const found = findAntigravityTerminalConversation({ cwd: entry.boundCwd, sinceMs: entry.createdAt });
    if (found) entry.cliAntigravityConversationId = found;
    return found;
  };

  /**
   * Copilot's hooks and Devin's and Antigravity's OSC 7501 carry no reply,
   * but each CLI keeps it: Copilot in its event log (`copilotSessionState.ts`),
   * Devin in its `sessions.db` (`devinSessionCapture.ts`), Antigravity in its
   * conversation's SQLite log (`antigravitySessionLog.ts`). At the turn's end the reply's
   * first line becomes the row's line, as Claude's and Codex's Stop hooks
   * give it. One read of the store's tail, and one more a second later when
   * the reply was not written yet; nothing when a new line was sent meanwhile.
   */
  const readCliReplyAtTurnEnd = (entry: PtyEntry, attempt = 0): void => {
    const provider = providerFromTool(entry.toolTypeHint);
    if (provider !== "copilot" && provider !== "devin" && provider !== "antigravity") return;
    const sentGeneration = entry.submittedInputGeneration;
    const stillThisTurn = (): boolean =>
      !entry.disposed && entry.cliTurn?.phase === "idle" && entry.submittedInputGeneration === sentGeneration;
    const apply = (text: string | null): void => {
      if (!stillThisTurn()) return;
      if (!text) {
        if (attempt === 0) {
          const timer = setTimeout(() => readCliReplyAtTurnEnd(entry, 1), CLI_REPLY_STORE_RETRY_MS);
          timer.unref?.();
        }
        return;
      }
      const line = agentCliSubtitleLine(text);
      if (!line) return;
      // The whole reply, for a CLI child's report (`readCliReplyText`).
      entry.cliReplyText = text;
      showLateCliReplyLine(entry, line);
    };
    if (provider === "copilot") {
      const copilotSessionId = copilotSessionIdFor(entry);
      if (!copilotSessionId) return;
      void readCopilotEventsTail(entry.cliCopilotHome ?? copilotConfigHome(), copilotSessionId)
        .then((lines) => apply(lines ? copilotLastReplyFromEvents(lines) : null))
        .catch(() => {});
      return;
    }
    // Devin's and Antigravity's stores are SQLite, read synchronously: off
    // this call's stack.
    setImmediate(() => {
      if (!stillThisTurn()) return;
      try {
        if (provider === "antigravity") {
          const conversationId = antigravityConversationIdFor(entry);
          const file = conversationId ? antigravityConversationFile(conversationId) : null;
          apply(file ? readAntigravityLastReply(file) : null);
          return;
        }
        const devinSessionId = devinSessionIdFor(entry);
        apply(devinSessionId ? readDevinLastAssistantMessage({ sessionId: devinSessionId }) : null);
      } catch (error) {
        logger.warn("pty.cli_store_reply_read_failed", { sessionId: entry.sessionId, provider, error: String(error) });
      }
    });
  };

  const applyCliTurnSignal = (entry: PtyEntry, signal: CliTurnSignal, origin: CliTurnSource): void => {
    const turn = entry.cliTurn;
    if (!turn || entry.disposed) return;
    const wasExact = isExactCliTurnSource(turn.source);
    const now = Date.now();
    // A turn that ended with no Stop (an interrupt, or the quiet fallback
    // when the interrupt watch missed it) cancelled the agents it started.
    const interruptedTurnStartedAt = signal.kind === "ended"
      && (signal.reason === "interrupted" || signal.reason === "quiet")
      ? turn.turnStartedAt
      : null;
    const transition = reduceCliTurn(turn, signal, origin, now);
    if (
      interruptedTurnStartedAt != null
      && entry.cliSubagents
      && pruneCliSubagentsSince(entry.cliSubagents, interruptedTurnStartedAt)
    ) {
      publishCliSubagentsChanged(entry);
    }
    const exact = isExactCliTurnSource(turn.source);
    if (exact && !wasExact) {
      logger.info("pty.cli_turn_exact_source", { sessionId: entry.sessionId, source: turn.source });
    }
    // Before the transition check: the first exact signal can confirm a turn
    // the output already marked as working, with no phase change.
    recordCliTurnRunning(entry);
    if (!transition) return;
    // A stopped turn reads Stopped at the prompt, not Done. The CLI's own word
    // first (an OSC `idle` with no `done`, OpenCode's interrupted event, the
    // Claude interrupt check, Copilot's cancel notice); a turn that went quiet
    // after the person's interrupt key counts too. The next turn clears it.
    if (transition.to === "idle") {
      entry.cliLastTurnInterrupted = transition.announce && (
        transition.endReason === "interrupted"
        || (transition.endReason === "quiet" && entry.cliTurnInterruptKeyAt != null)
        || (transition.endReason !== "failure" && entry.cliTurnCancelNoticeSeen === true)
      );
      entry.cliTurnInterruptKeyAt = null;
      entry.cliTurnCancelNoticeSeen = false;
    } else if (transition.from === "idle") {
      entry.cliLastTurnInterrupted = false;
      entry.cliTurnInterruptKeyAt = null;
      entry.cliTurnCancelNoticeSeen = false;
    }
    // Startup chatter is not announced, so only a real turn ends "Ready".
    if (transition.announce && transition.to !== "idle") {
      entry.cliTurnRan = true;
      entry.cliTurnSeenThisLaunch = true;
    }
    // The CLI started the turn the held line asked for: now it was sent.
    if (transition.announce && transition.to !== "idle" && entry.cliPendingSubtitlePrompt) {
      const sent = entry.cliPendingSubtitlePrompt;
      entry.cliPendingSubtitlePrompt = null;
      showSentPromptAsPreview(entry, sent);
    }
    // A turn the CLI said failed shows Failed at its prompt, not Done; the
    // next turn's start clears it, as a chat's does. Written before the row's
    // runtime state moves, so the row never shows Done in between.
    if (transition.to === "idle" && transition.endReason === "failure") {
      sessionService.markLastTurnFailed(entry.sessionId, new Date(now).toISOString());
    } else if (transition.to === "working" && transition.from === "idle" && sessionService.get(entry.sessionId)?.lastTurnFailedAt) {
      sessionService.clearLastTurnFailed(entry.sessionId, { wakeSnoozed: false });
    }
    if (exact) {
      const runtimeState = exactCliRuntimeState(entry, turn);
      // The state, not output, says the turn moved; touch nothing so the quiet
      // fallback still measures from the last real output.
      setRuntimeState(entry.sessionId, runtimeState, { touch: false });
      entry.cliTurnEnd = transition.to === "idle"
        ? {
          at: now,
          inputGeneration: entry.userInputGeneration,
          draftAtEnd: entry.userInputGeneration !== entry.submittedInputGeneration,
        }
        : null;
      if (transition.to === "working" && transition.from === "idle") anchorTurnStart(entry.sessionId);
      // An answered approval or question goes on with the same turn: the row's
      // elapsed keeps its start instead of starting again at 0s.
      if (transition.to === "working" && transition.from === "needs-input" && turn.turnStartedAt != null) {
        const runtime = runtimeStates.get(entry.sessionId);
        if (runtime) runtime.runningSince = turn.turnStartedAt;
      }
      if (transition.to === "working" && isHookCliTurnSource(turn.source)) scheduleIdleTransition(entry.sessionId);
      else clearIdleTimer(entry.sessionId);
      if (transition.to !== "working" && entry.cliTurnInterruptTimer) {
        clearTimeout(entry.cliTurnInterruptTimer);
        entry.cliTurnInterruptTimer = null;
      }
      if (transition.to === "needs-input") {
        raiseCliTurnAttention(entry, turn.needsInputMessage ?? "Waiting for input in the terminal");
      } else if (transition.from === "needs-input") {
        resolveCliTurnAttention(entry);
      }
      // A turn that starts on its own (a queued line, an automation) un-settles
      // the row as a submitted line does.
      if (transition.to === "working" && transition.from === "idle" && transition.announce) {
        clearTrackedCliTurnStartMarkers(entry.sessionId);
      }
      emitRuntimeSignalThrottled(entry, runtimeState);
      try { sessionService.notifyChanged(entry.sessionId); } catch { /* best effort */ }
    }
    announceCliTurnTransition(entry, transition, now);
    // Copilot, Devin and Antigravity keep the reply only in their own stores.
    if (transition.to === "idle" && transition.announce && (transition.endReason === "stop" || transition.endReason === "quiet")) {
      readCliReplyAtTurnEnd(entry);
    }
  };

  /** The heuristic runtime state moved: tell the tracker, which ignores it once the CLI reports. */
  const noteHeuristicCliRuntimeState = (entry: PtyEntry, runtimeState: TerminalRuntimeState): void => {
    const turn = entry.cliTurn;
    if (!turn || isExactCliTurnSource(turn.source)) return;
    if (runtimeState === "running") applyCliTurnSignal(entry, { kind: "working" }, "heuristic");
    else if (runtimeState === "idle") applyCliTurnSignal(entry, { kind: "ended", reason: "quiet" }, "heuristic");
    else if (runtimeState === "waiting-input") {
      applyCliTurnSignal(entry, { kind: "needs-input", message: "Waiting for input in the terminal" }, "heuristic");
    }
  };

  const CLI_TURN_INTERRUPT_QUIET_MS = 2_500;
  const CLI_TURN_INTERRUPT_WATCH_MS = 10_000;

  /**
   * Claude has no hook for an interrupt: Esc or Ctrl-C stops the turn and it
   * waits at its prompt without a Stop. Its spinner redraws while it works, so
   * a short quiet after the key ends the turn.
   */
  const scheduleCliTurnInterruptCheck = (entry: PtyEntry): void => {
    if (entry.cliTurnInterruptTimer) clearTimeout(entry.cliTurnInterruptTimer);
    const startedAt = Date.now();
    const check = (): void => {
      entry.cliTurnInterruptTimer = null;
      const turn = entry.cliTurn;
      if (entry.disposed || !turn || turn.phase === "idle") return;
      const runtime = runtimeStates.get(entry.sessionId);
      const quietMs = runtime ? Date.now() - runtime.lastActivityAt : CLI_TURN_INTERRUPT_QUIET_MS;
      if (quietMs >= CLI_TURN_INTERRUPT_QUIET_MS) {
        applyCliTurnSignal(entry, { kind: "ended", reason: "interrupted" }, "heuristic");
        return;
      }
      if (Date.now() - startedAt >= CLI_TURN_INTERRUPT_WATCH_MS) return;
      entry.cliTurnInterruptTimer = setTimeout(check, CLI_TURN_INTERRUPT_QUIET_MS - quietMs + 50);
    };
    entry.cliTurnInterruptTimer = setTimeout(check, CLI_TURN_INTERRUPT_QUIET_MS);
  };

  const CLI_GOAL_REACHED_QUIET_MS = 3_000;
  const CLI_GOAL_REACHED_WATCH_MS = 120_000;

  const setCliGoal = (entry: PtyEntry, goal: CliGoalState | null): void => {
    const before = entry.cliGoal;
    entry.cliGoal = goal;
    if (before?.condition === goal?.condition && before?.status === goal?.status) return;
    try { sessionService.notifyChanged(entry.sessionId); } catch { /* best effort */ }
  };

  const cancelCliGoalReachedCheck = (entry: PtyEntry): void => {
    if (entry.cliGoalCheckTimer) clearTimeout(entry.cliGoalCheckTimer);
    entry.cliGoalCheckTimer = null;
  };

  /**
   * A Stop with a goal in force may be the end or a stop Claude's goal hook
   * blocked (`claudeHookGoalChange`). Claude's spinner redraws while it works
   * on, so the screen going quiet after the Stop, with the turn still idle,
   * says the goal was met. If Claude goes on after all, its next Stop arrives
   * with `stop_hook_active` and puts the goal back in force (`reduceCliGoal`).
   * A screen that never goes quiet within the watch leaves the goal in force;
   * an Esc / Ctrl-C cancels the check (an interrupt does not meet a goal).
   */
  const scheduleCliGoalReachedCheck = (entry: PtyEntry): void => {
    cancelCliGoalReachedCheck(entry);
    const stoppedAt = Date.now();
    const check = (): void => {
      entry.cliGoalCheckTimer = null;
      const goal = entry.cliGoal;
      if (entry.disposed || !goal || goal.status !== "active") return;
      if (entry.cliTurn && entry.cliTurn.phase !== "idle") return;
      const now = Date.now();
      const lastOutputAt = Math.max(stoppedAt, runtimeStates.get(entry.sessionId)?.lastActivityAt ?? stoppedAt);
      const quietMs = now - lastOutputAt;
      if (quietMs >= CLI_GOAL_REACHED_QUIET_MS) {
        setCliGoal(entry, { ...goal, status: "reached", updatedAt: now });
        return;
      }
      if (now - stoppedAt >= CLI_GOAL_REACHED_WATCH_MS) return;
      entry.cliGoalCheckTimer = setTimeout(check, CLI_GOAL_REACHED_QUIET_MS - quietMs + 50);
    };
    entry.cliGoalCheckTimer = setTimeout(check, CLI_GOAL_REACHED_QUIET_MS);
  };

  /** One Claude hook's meaning for the terminal's goal. */
  const applyClaudeGoalHook = (entry: PtyEntry, payload: Record<string, unknown>): void => {
    if (entry.disposed) return;
    // What Claude's transcript says first (`claudeTranscriptGoalSummary`): a
    // goal the person approved inside the TUI fired no hook of its own. Only
    // a change counts, so a goal DAEX already shows keeps its state; its
    // "reached" check runs on the Stop below as before.
    const recorded = claudeHookTranscriptGoal(payload);
    if (recorded) {
      const goal = entry.cliGoal;
      const same = sameCliGoalCondition(goal?.condition, recorded.condition);
      if (recorded.state === "active" && !same) {
        cancelCliGoalReachedCheck(entry);
        setCliGoal(entry, reduceCliGoal(goal, { kind: "set", condition: recorded.condition }, Date.now()).goal);
      } else if (recorded.state === "reached" && same && goal?.status === "active") {
        cancelCliGoalReachedCheck(entry);
        setCliGoal(entry, { ...goal, status: "reached", updatedAt: Date.now() });
      } else if (recorded.state === "cleared" && same) {
        cancelCliGoalReachedCheck(entry);
        setCliGoal(entry, null);
      }
    }
    const change = claudeHookGoalChange(payload);
    if (!change) return;
    // Anything but a Stop says Claude is not resting: a pending check is stale.
    if (change.kind !== "stop") cancelCliGoalReachedCheck(entry);
    const next = reduceCliGoal(entry.cliGoal, change, Date.now());
    setCliGoal(entry, next.goal);
    if (next.checkReached) scheduleCliGoalReachedCheck(entry);
  };

  /**
   * Claude's `/goal` command runs inside the TUI (a local command): `/goal
   * clear` fires no UserPromptSubmit and no other hook (Claude Code 2.1.325),
   * so a "Goal reached" or a cleared goal would stay on the row. The line the
   * person types is followed here, and a submitted `/goal …` line applies as
   * its hook would. Keys that move the cursor make the line unknowable, so
   * they drop it; a line with no `/goal` is never kept past its Enter.
   */
  const noteCliGoalTypedLine = (entry: PtyEntry, data: string, submitted: boolean): void => {
    let line = entry.cliGoalTypedLine ?? "";
    // Bracketed paste markers carry no text of their own.
    const text = data.replace(/\x1b\[20[01]~/g, "");
    for (const char of text) {
      if (char === "\r" || char === "\n") {
        const command = line.length <= 4_096 && /^\s*\/goal(?:\s|$)/u.test(line) ? parseClaudeGoalCommand(line) : null;
        line = "";
        if (!command || command.kind === "show") continue;
        cancelCliGoalReachedCheck(entry);
        const change: CliGoalHookChange = command.kind === "clear"
          ? { kind: "clear" }
          : { kind: "set", condition: command.condition.slice(0, 500) };
        setCliGoal(entry, reduceCliGoal(entry.cliGoal, change, Date.now()).goal);
        continue;
      }
      if (char === "\x7f" || char === "\b") {
        line = line.slice(0, -1);
      } else if (char === "\x15" || char === "\x03" || char === "\x1b") {
        // Ctrl-U, Ctrl-C, or the start of an escape sequence (Esc, arrows).
        line = "";
        if (char === "\x1b") break;
      } else if (char >= " ") {
        line += char;
      }
    }
    entry.cliGoalTypedLine = submitted ? "" : line.slice(-4_096);
  };

  /** Input written to a tracked agent CLI, before it reaches the terminal. */
  const noteCliTurnInput = (entry: PtyEntry, data: string | undefined, submitted: boolean): void => {
    const turn = entry.cliTurn;
    if (!turn) return;
    if (turn.source === "claude-hooks" && typeof data === "string" && data.length > 0) {
      noteCliGoalTypedLine(entry, data, submitted);
    }
    const before: CliTurnPhase = turn.phase;
    // A key a menu took on its own is no part of the next prompt: a "1" that
    // answered Copilot's /permissions menu read "1Use the shell…" on the row
    // and as the lane's chat name (live pass 23).
    const menuKey = typeof data === "string" && cliKeyAnswersMenu(entry, data, before);
    if (menuKey) {
      entry.cliPromptLine = "";
      entry.cliMenuKeyWrite = data;
    }
    const sentLine = !menuKey && typeof data === "string" && data.length > 0 ? noteCliPromptTyping(entry, data) : null;
    // An Enter while the CLI waits answers its menu; that is no prompt.
    if (sentLine != null && before !== "needs-input") noteSentPromptForSubtitle(entry, sentLine, before);
    // Copilot, Grok and Cursor go on working after Esc; Ctrl-C stops their turn.
    const interruptKey = isAgentCliInterruptWrite(providerFromTool(entry.toolTypeHint), data ?? "");
    if (interruptKey && before === "working") entry.cliTurnInterruptKeyAt = Date.now();
    if (isHookCliTurnSource(turn.source) && typeof data === "string" && data.length > 0) {
      const interrupt = data === "\x1b" || data === "\x03";
      // A key that picks in a Claude permission or question menu (Enter, a
      // number or letter, Esc) answers it; moving the selection does not. The
      // turn goes on until its Stop, or for Esc the interrupt check below.
      if (before === "needs-input" && (submitted || interrupt || /^[0-9A-Za-z]$/.test(data))) {
        // A Copilot approval answered: its tool may now run silently for a
        // long time, so the turn holds until that tool reports done.
        const answeredApproval = turn.source === "copilot-hooks" && turn.needsInputPrompt === "approval" && !interrupt;
        applyCliTurnSignal(entry, { kind: "working" }, turn.source);
        if (answeredApproval) turn.approvedToolSince = Date.now();
      }
      if ((before === "working" || before === "needs-input") && interrupt && (interruptKey || before === "needs-input")) {
        scheduleCliTurnInterruptCheck(entry);
      }
      // Claude may be working on toward its goal after a blocked Stop, with the
      // turn already idle here: an interrupt then is no goal reached.
      if (interrupt) cancelCliGoalReachedCheck(entry);
    }
    if (submitted) {
      noteCliTurnSubmit(turn, before);
      // A line sent while the output guess already reads working makes it a
      // turn now, with no new signal (`recordCliTurnRunning` writes only on a change).
      if (!isExactCliTurnSource(turn.source)) recordCliTurnRunning(entry);
    }
  };

  const resyncLiveSessionRowIfNeeded = (entry: PtyEntry, ptyId: string): void => {
    if (!entry.tracked || entry.disposed) return;
    const now = Date.now();
    if (now - entry.lastSessionResyncCheckAt < PTY_LIVE_SESSION_RESYNC_INTERVAL_MS) return;
    entry.lastSessionResyncCheckAt = now;

    const session = sessionService.get(entry.sessionId);
    if (!session) return;
    if (session.status === "running" && session.ptyId === ptyId) return;
    const previousStatus = session.status;
    const previousPtyId = session.ptyId ?? null;
    const previousEndedAt = session.endedAt ?? null;
    const toolType = session.toolType ?? entry.toolTypeHint ?? null;
    if (
      ownerPid != null
      && session.ownerPid != null
      && session.ownerPid !== ownerPid
      && processRegistry?.isProcessIdentityLive(session.ownerPid, session.ownerProcessStartedAt)
    ) {
      logger.warn("pty.live_session_row_resync_skipped_owned_by_peer", {
        ptyId,
        sessionId: entry.sessionId,
        ownerPid: session.ownerPid,
        currentPid: ownerPid,
        previousStatus,
      });
      return;
    }

    sessionService.reattach({
      sessionId: entry.sessionId,
      ptyId,
      startedAt: session.startedAt,
      ...(ownerPid != null ? { ownerPid } : {}),
      ...(ownerProcessStartedAt != null ? { ownerProcessStartedAt } : {}),
    });
    setRuntimeState(entry.sessionId, "running");
    logger.warn("pty.live_session_row_resynced", {
      ptyId,
      sessionId: entry.sessionId,
      previousStatus,
      previousPtyId,
      previousEndedAt,
      toolType,
    });
  };

  const cleanupEntryPaths = (entry: PtyEntry) => {
    for (const cleanupPath of entry.cleanupPaths) {
      try {
        fs.unlinkSync(cleanupPath);
      } catch {
        // best effort
      }
    }
  };

  const emitPtyDataNow = (entry: PtyEntry, event: PtyDataEvent) => {
    const scopedEvent = { ...event, projectRoot };
    broadcastData(scopedEvent);
    const enriched = { ...scopedEvent, laneId: entry.laneId };
    for (const listener of dataListeners) {
      try {
        listener(enriched);
      } catch {
        // ignore listener failures
      }
    }
  };

  const clearPendingDataTimer = (entry: PtyEntry) => {
    if (!entry.pendingDataTimer) return;
    clearTimeout(entry.pendingDataTimer);
    entry.pendingDataTimer = null;
  };

  const flushQueuedPtyData = (entry: PtyEntry, ids: { ptyId: string; sessionId: string }) => {
    clearPendingDataTimer(entry);
    if (entry.pendingDataChunks.length === 0) return;
    const data = entry.pendingDataChunks.join("");
    entry.pendingDataChunks.length = 0;
    entry.pendingDataChars = 0;
    if (!data) return;
    ptyDataBatchCount += 1;
    ptyDataMaxBatchChars = Math.max(ptyDataMaxBatchChars, data.length);
    // writeTranscript advances the logical UTF-8 byte counter synchronously in
    // the same onData tick. Rollover may move the retained file's byte zero,
    // but the live end offset therefore remains monotonic for dedupe/recovery.
    const offset = entry.tracked
      && !entry.transcriptWriteDisabled
      ? entry.transcriptBytesWritten
      : null;
    emitPtyDataNow(entry, { ...ids, data, offset });
  };

  const enqueuePtyData = (entry: PtyEntry, event: PtyDataEvent) => {
    if (!event.data) return;
    ptyDataChunkCount += 1;
    ptyDataCharCount += event.data.length;
    schedulePtyDataSummary();
    entry.pendingDataChunks.push(event.data);
    entry.pendingDataChars += event.data.length;
    const ids = { ptyId: event.ptyId, sessionId: event.sessionId };
    if (entry.pendingDataChars >= PTY_DATA_BATCH_MAX_CHARS) {
      flushQueuedPtyData(entry, ids);
      return;
    }
    if (entry.pendingDataTimer) return;
    const interactive = Date.now() - entry.lastUserInputAt < PTY_DATA_INTERACTIVE_WINDOW_MS;
    entry.pendingDataTimer = setTimeout(() => {
      flushQueuedPtyData(entry, ids);
    }, interactive ? PTY_DATA_INTERACTIVE_BATCH_INTERVAL_MS : PTY_DATA_BATCH_INTERVAL_MS);
  };

  const emitPtyExit = (entry: Pick<PtyEntry, "laneId" | "sessionId">, event: PtyExitEvent) => {
    const scopedEvent = { ...event, projectRoot };
    broadcastExit(scopedEvent);
    const enriched = { ...scopedEvent, laneId: entry.laneId };
    for (const listener of exitListeners) {
      try {
        listener(enriched);
      } catch {
        // ignore listener failures
      }
    }
  };

  const cleanOptionalId = (value: unknown): string | null => {
    const trimmed = typeof value === "string" ? value.trim() : "";
    return trimmed.length ? trimmed : null;
  };

  const liveEntryBySessionId = (sessionId: string): [string, PtyEntry] | null => (
    Array.from(ptys.entries()).find(([, entry]) => entry.sessionId === sessionId && !entry.disposed) ?? null
  );

  /** Sessions `noteSessionProjectedDetached` has logged, until they read live again. */
  const detachedProjectionLogged = new Set<string>();

  /**
   * New terminal rows whose terminal is not registered yet, with when the row
   * was written. The row is stored as running before the launch's awaits (its
   * env, the CLI's sign-in check, the spawn), and a list read in that gap used
   * to project it as ended for a moment. Honored for `LAUNCHING_ROW_MAX_MS` at
   * most, so a launch that threw before it ended its row is not starting forever.
   */
  const launchingSessions = new Map<string, number>();
  const LAUNCHING_ROW_MAX_MS = 120_000;
  const isLaunchingRow = (sessionId: string, now: number): boolean => {
    const since = launchingSessions.get(sessionId);
    if (since == null) return false;
    if (now - since < LAUNCHING_ROW_MAX_MS) return true;
    launchingSessions.delete(sessionId);
    return false;
  };

  /**
   * A terminal row stored as running that this runtime lists as ended
   * (`detached`: no live terminal here). A live test saw a live, idle Claude
   * CLI read as ended until a reload, with no exit logged; this names which
   * rule decided it and what this runtime held for the session. Once per
   * session until it reads live again.
   */
  const noteSessionProjectedDetached = (row: TerminalSessionSummary, ownedByLivePeer: boolean): void => {
    if (detachedProjectionLogged.has(row.id)) return;
    detachedProjectionLogged.add(row.id);
    const held = [...ptys.entries()].filter(([, entry]) => entry.sessionId === row.id);
    logger.info("pty.session_projected_detached", {
      sessionId: row.id,
      toolType: row.toolType ?? null,
      rowPtyId: row.ptyId ?? null,
      reason: ownedByLivePeer ? "owned_by_live_peer" : "no_live_terminal_here",
      rowOwnerPid: row.ownerPid ?? null,
      thisOwnerPid: ownerPid,
      heldEntries: held.map(([ptyId, entry]) => ({ ptyId, disposed: entry.disposed })),
      liveTerminals: ptys.size,
    });
  };

  /**
   * A Copilot terminal's HTTP turn hook (cliHookHttpServer.ts). Taken only
   * from that launch's own Copilot (its secret), and only for a live tracked
   * Copilot terminal; anything else is dropped quietly.
   */
  /** When a held Copilot ask is first checked: a call Copilot runs on its own posts its next hook within this. */
  const COPILOT_PERMISSION_ASK_HOLD_MS = 1_500;
  /** Between checks of the event log while the Assisted judge decides. */
  const COPILOT_PERMISSION_RECHECK_MS = 1_000;
  /** How long a held ask waits for Copilot to write its request before it is dropped. */
  const COPILOT_PERMISSION_WATCH_MS = 30_000;
  /** A request row written just before its hook landed still belongs to that hook. */
  const COPILOT_PERMISSION_EVENT_SLACK_MS = 3_000;
  /** A Copilot `permissionRequest` not yet shown as an ask, by session (`applyCopilotHookReport`). */
  const copilotPermissionHolds = new Map<string, { timer: ReturnType<typeof setTimeout> | null }>();

  /** Where this Copilot terminal's permission requests since `sinceMs` stand; null when its event log cannot be read. */
  const readCopilotPermissionState = async (entry: PtyEntry, sinceMs: number): Promise<"asking" | "decided" | "none" | null> => {
    const copilotSessionId = copilotSessionIdFor(entry);
    if (!copilotSessionId) return null;
    const lines = await readCopilotEventsTail(entry.cliCopilotHome ?? copilotConfigHome(), copilotSessionId);
    return lines ? copilotPermissionStateFromEvents(lines, sinceMs) : null;
  };

  /**
   * Copilot posts `permissionRequest` before it decides, also for a call it
   * then runs on its own (a read-only call, an Assisted judge's yes), and the
   * payload does not say which. Its event log does (`copilotSessionState.ts`):
   * a `permission.requested` row with no `permission.completed` is an ask on
   * screen. So the ask is held, then checked there: raised while Copilot
   * asks, dropped once the request was decided, and checked again while
   * nothing is written (the Assisted judge took ~3 s live, and the old 1.5 s
   * hold raised Needs you for a call it then approved). With no readable log
   * the ask counts as before: when no other hook follows it within a moment.
   */
  const holdCopilotPermissionAsk = (entry: PtyEntry, pending: CliTurnSignal): void => {
    const sessionId = entry.sessionId;
    const hold: { timer: ReturnType<typeof setTimeout> | null } = { timer: null };
    const heldSince = Date.now();
    const settle = (raise: boolean): void => {
      if (copilotPermissionHolds.get(sessionId) !== hold) return;
      copilotPermissionHolds.delete(sessionId);
      if (raise && !entry.disposed && entry.cliTurn?.phase === "working") applyCliTurnSignal(entry, pending, "copilot-hooks");
    };
    const check = async (): Promise<void> => {
      hold.timer = null;
      if (copilotPermissionHolds.get(sessionId) !== hold) return;
      if (entry.disposed || entry.cliTurn?.phase !== "working") {
        settle(false);
        return;
      }
      const state = await readCopilotPermissionState(entry, heldSince - COPILOT_PERMISSION_EVENT_SLACK_MS).catch(() => null);
      // Another hook came meanwhile, which cancels the hold.
      if (copilotPermissionHolds.get(sessionId) !== hold) return;
      if (state === null || state === "asking") {
        settle(true);
        return;
      }
      if (state === "decided" || Date.now() - heldSince >= COPILOT_PERMISSION_WATCH_MS) {
        settle(false);
        return;
      }
      hold.timer = setTimeout(() => void check(), COPILOT_PERMISSION_RECHECK_MS);
      hold.timer.unref?.();
    };
    copilotPermissionHolds.set(sessionId, hold);
    hold.timer = setTimeout(() => void check(), COPILOT_PERMISSION_ASK_HOLD_MS);
    hold.timer.unref?.();
  };

  const cancelCopilotPermissionHold = (sessionId: string): void => {
    const hold = copilotPermissionHolds.get(sessionId);
    if (!hold) return;
    if (hold.timer) clearTimeout(hold.timer);
    copilotPermissionHolds.delete(sessionId);
  };

  /**
   * A tool finished while the row waits on a Copilot ask: the call ran, so
   * Copilot is not asking any more (an Assisted judge's yes after the ask was
   * raised, or a raise with no readable event log). Unless its log still shows
   * an open request (a parallel call's tool finished meanwhile), the turn
   * works again.
   */
  const clearCopilotAskAfterTool = (entry: PtyEntry): void => {
    const since = entry.cliTurn?.phase === "needs-input" ? Date.now() - COPILOT_PERMISSION_WATCH_MS : null;
    if (since == null) return;
    void readCopilotPermissionState(entry, since).catch(() => null).then((state) => {
      if (state === "asking" || entry.disposed || entry.cliTurn?.phase !== "needs-input") return;
      applyCliTurnSignal(entry, { kind: "working" }, "copilot-hooks");
    });
  };

  const applyCopilotHookReport = (report: CliHookReport): void => {
    const entry = liveEntryBySessionId(report.sessionId)?.[1];
    if (!entry?.cliTurn || entry.disposed) return;
    if (!entry.cliTurnHookToken || report.token !== entry.cliTurnHookToken) return;
    if (providerFromTool(entry.toolTypeHint) !== "copilot") return;
    // The prompt as Copilot took it (also one recalled from history, which the
    // typed line cannot follow). Its agentStop carries no reply text
    // (Copilot CLI 1.0.117); the turn's end reads it from Copilot's event log
    // (`readCliReplyAtTurnEnd`).
    if (report.event === "userPromptSubmitted" && typeof report.payload.prompt === "string") {
      const prompt = report.payload.prompt.trim();
      if (prompt && !isProviderSlashCommandInput(prompt)) {
        // Copilot's own text outranks the typed line, which the turn start
        // below would otherwise show over it.
        adoptHookPrompt(entry, prompt);
        setAgentCliSubtitle(entry, agentCliSubtitleLine(prompt));
      }
    }
    // Any other hook means the held call went ahead (`holdCopilotPermissionAsk`).
    cancelCopilotPermissionHold(entry.sessionId);
    if (report.event === "permissionRequest") {
      // Allow All never asks.
      const launchMode = sessionService.get(entry.sessionId)?.resumeMetadata?.launch?.permissionMode ?? null;
      if (launchMode === "full-auto") return;
      const pending = copilotHookTurnSignalFor(entry.cliTurn, report.event, report.payload, Date.now());
      if (!pending) return;
      holdCopilotPermissionAsk(entry, pending);
      return;
    }
    if (report.event === "postToolUse" && entry.cliTurn.phase === "needs-input") clearCopilotAskAfterTool(entry);
    const signal = copilotHookTurnSignalFor(entry.cliTurn, report.event, report.payload, Date.now());
    if (signal) applyCliTurnSignal(entry, signal, "copilot-hooks");
    // A held stop, or an approved tool that finished: the quiet fallback may
    // end the turn again, so it is armed even if the screen stays still.
    else if ((report.event === "agentStop" || report.event === "postToolUse") && entry.cliTurn.phase === "working") {
      scheduleIdleTransition(entry.sessionId);
    }
    const change = copilotHookSubagentChange(report.event, report.payload);
    if (change) {
      entry.cliSubagents ??= createCliSubagentTracker();
      if (applyCliSubagentChange(entry.cliSubagents, change, Date.now())) publishCliSubagentsChanged(entry);
    }
  };
  // Bound on the first Copilot terminal that gets the hooks; idle otherwise.
  const cliHookHttp = createCliHookHttpServer(applyCopilotHookReport);

  const isChatCliRoutingEntry = (entry: PtyEntry): boolean =>
    isPersistedChatToolType(entry.toolTypeHint);

  const isAuxiliaryRoutingEntry = (entry: PtyEntry): boolean =>
    !isChatCliRoutingEntry(entry);

  const liveChatCliEntriesFor = (chatSessionId: string): PtyEntry[] =>
    Array.from(ptys.values())
      .filter((entry) => (
        entry.chatSessionId === chatSessionId
        && !entry.disposed
        && isChatCliRoutingEntry(entry)
      ))
      .sort((a, b) => b.createdAt - a.createdAt);

  const liveAuxiliaryEntriesFor = (chatSessionId: string): PtyEntry[] =>
    Array.from(ptys.values())
      .filter((entry) => (
        entry.chatSessionId === chatSessionId
        && !entry.disposed
        && isAuxiliaryRoutingEntry(entry)
      ))
      .sort((a, b) => b.createdAt - a.createdAt);

  const activeEntryFromMap = (
    map: Map<string, string>,
    chatSessionId: string,
    predicate: (entry: PtyEntry) => boolean,
  ): PtyEntry | null => {
    const sessionId = map.get(chatSessionId) ?? null;
    if (!sessionId) return null;
    const live = liveEntryBySessionId(sessionId);
    if (live && live[1].chatSessionId === chatSessionId && predicate(live[1])) return live[1];
    map.delete(chatSessionId);
    return null;
  };

  const activeChatCliEntryFor = (chatSessionId: string): PtyEntry | null => {
    const active = activeEntryFromMap(activeTerminalByChatSession, chatSessionId, isChatCliRoutingEntry);
    if (active) return active;
    const replacement = liveChatCliEntriesFor(chatSessionId)[0] ?? null;
    if (replacement) activeTerminalByChatSession.set(chatSessionId, replacement.sessionId);
    return replacement;
  };

  const activeAuxiliaryEntryFor = (chatSessionId: string): PtyEntry | null => {
    const active = activeEntryFromMap(activeAuxiliaryTerminalByChatSession, chatSessionId, isAuxiliaryRoutingEntry);
    if (active) return active;
    const replacement = liveAuxiliaryEntriesFor(chatSessionId)[0] ?? null;
    if (replacement) activeAuxiliaryTerminalByChatSession.set(chatSessionId, replacement.sessionId);
    return replacement;
  };

  const promoteActiveChatCliTerminal = (
    chatSessionId: string,
    sessionId: string,
    toolType: TerminalToolType | null,
  ): void => {
    if (!isPersistedChatToolType(toolType)) return;
    activeTerminalByChatSession.set(chatSessionId, sessionId);
  };

  const promoteActiveAuxiliaryTerminal = (
    chatSessionId: string,
    sessionId: string,
    toolType: TerminalToolType | null,
  ): void => {
    if (isPersistedChatToolType(toolType)) return;
    activeAuxiliaryTerminalByChatSession.set(chatSessionId, sessionId);
  };

  const promoteActiveChatTerminal = (
    chatSessionId: string,
    sessionId: string,
    toolType: TerminalToolType | null,
  ): void => {
    if (isPersistedChatToolType(toolType)) {
      promoteActiveChatCliTerminal(chatSessionId, sessionId, toolType);
    } else {
      promoteActiveAuxiliaryTerminal(chatSessionId, sessionId, toolType);
    }
  };

  const codexReadyRegion = (text: string): string => {
    const lastPrompt = text.lastIndexOf("›");
    if (lastPrompt < 0) return text;
    const lastHeader = text.lastIndexOf("OpenAI Codex", lastPrompt);
    const lastModel = text.lastIndexOf("model:", lastPrompt);
    const start = Math.max(0, lastHeader >= 0 ? lastHeader : lastModel >= 0 ? lastModel : lastPrompt - 4000);
    return text.slice(start);
  };

  const lastIndexOfAny = (text: string, needles: readonly string[]): number => {
    return needles.reduce((latest, needle) => Math.max(latest, text.lastIndexOf(needle)), -1);
  };

  // The composed Claude input box, matched as a *pair of border lines belonging
  // to the same box*. Scanning the whole capture with `/╭─+.*╮/s && /╰─+.*╯/s`
  // instead would pair any top border ever seen with any bottom border ever
  // seen -- a banner's opening corner plus an unrelated later box's closing one
  // satisfies it, permanently, from anywhere in the buffer. That matters more
  // than a missed marker: a false ready delivers the user's prompt into
  // whatever dialog happens to be on screen, including a credential prompt.
  const CLAUDE_INPUT_BOX_MAX_LINE_SPAN = 40;
  const CLAUDE_READY_REGION_CHARS = 8_000;

  const claudeInputBoxVisible = (text: string): boolean => {
    const lines = text.slice(-CLAUDE_READY_REGION_CHARS).split(/\r?\n/);
    let openedAt = -1;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      // Whole-line borders: `.` must not cross newlines here, or the two
      // corners stop being evidence that a box was actually drawn.
      if (/╭─[^╮\n]*╮/.test(line)) openedAt = index;
      if (openedAt >= 0
        && index > openedAt
        && index - openedAt <= CLAUDE_INPUT_BOX_MAX_LINE_SPAN
        && /╰─[^╯\n]*╯/.test(line)) {
        return true;
      }
    }
    return false;
  };

  const providerReadyMarkerVisible = (provider: TerminalResumeProvider, text: string): boolean => {
    // Only the CLIs listed in `agentCliReadsFreePrompt` have a check below.
    if (!agentCliReadsFreePrompt(provider)) return false;
    const normalized = text.toLowerCase();
    if (provider === "codex") {
      const codexText = codexReadyRegion(text);
      if (isCodexCliUpdateTranscript(codexText)) return false;
      // Codex 0.167 draws its header and an empty `›` composer while it is
      // still starting, with a bare `loading` line where the folder goes
      // (older builds printed `model: loading`, handled below). Text sent then
      // is lost when the real composer replaces it.
      if (/^\s*loading\s*$/im.test(codexText)) return false;
      const hasPrompt = codexText.includes("›");
      const hasSessionMarker =
        /OpenAI Codex/i.test(codexText)
        || /\bmodel:\s*\S+/i.test(codexText)
        || /\/model\s+to\s+change/i.test(codexText)
        || /\bgpt-[\w.-]+/i.test(codexText);
      const loadingIndex = codexText.search(/\bmodel:\s*loading\b/i);
      const loadedModelMatches = Array.from(codexText.matchAll(/\bmodel:\s*(?!loading\b)\S+/gi));
      const lastLoadedModelIndex = loadedModelMatches.at(-1)?.index ?? -1;
      const startingIndex = codexText.lastIndexOf("Starting MCP servers");
      const startupSettledIndex = Math.max(
        codexText.lastIndexOf("MCP startup incomplete"),
        codexText.lastIndexOf("MCP client for `"),
      );
      const noActiveThreadIndex = codexText.lastIndexOf("No active thread is available");
      const lastPromptIndex = codexText.lastIndexOf("›");
      return hasPrompt
        && hasSessionMarker
        && (loadingIndex < 0 || lastLoadedModelIndex > loadingIndex)
        && (startingIndex < 0 || startupSettledIndex > startingIndex)
        && (noActiveThreadIndex < 0 || lastPromptIndex > noActiveThreadIndex);
    }
    if (provider === "claude") {
      // `❯` is the prompt glyph older Claude Code builds drew, and it is still
      // the fastest signal where it appears. It is not sufficient on its own:
      // measured against claude.exe 2026-08 under ConPTY on Windows, the glyph
      // never appears at all — the only non-ASCII characters in a full startup
      // capture were box drawing. So also accept the composed input box
      // (`╭───╮` above, `╰───╯` below), which is what the current TUI actually
      // renders once it is accepting input.
      //
      // Both corners are required rather than either: the closing `╰…╯` is only
      // emitted once the box is fully drawn, so a half-painted frame mid-startup
      // cannot read as ready. The first-run "do you trust this folder?" gate
      // draws no box, so it correctly does not match. Its option pointer is a
      // `❯` too (0.3.332, "Quick safety check…"), so that screen is never ready.
      if (normalized.includes("quick safety check") && normalized.includes("yes, i trust this folder")) return false;
      if (text.includes("❯")) return true;
      return claudeInputBoxVisible(text);
    }
    if (provider === "cursor") {
      const lastBlockerIndex = lastIndexOfAny(normalized, [
        "workspace trust required",
        "do you trust the content of this directory",
        "login required",
        "authentication required",
        "not authenticated",
        "please log in",
        "sign in",
        "update available",
        "update required",
      ]);
      const lastReadyPromptIndex = Math.max(
        normalized.lastIndexOf("plan, search, build anything"),
        normalized.lastIndexOf("use /skills"),
        normalized.lastIndexOf("add a follow-up"),
      );
      return lastReadyPromptIndex >= 0 && lastReadyPromptIndex > lastBlockerIndex;
    }
    if (provider === "pi") {
      // Pi 1.7.0 opens with "Trust project folder?" and its selector ("↑↓
      // navigate enter select …"). The dialog's own text says "pi", one of the
      // loose ready words below, so it blocks while it is on screen.
      if (normalized.includes("trust project folder?") && normalized.includes("enter select")) return false;
      const lastBlockerIndex = lastIndexOfAny(normalized, [
        "login required",
        "authentication required",
        "not authenticated",
        "please log in",
        "sign in",
        "api key required",
        "no api key",
        "provider not configured",
        "no provider configured",
      ]);
      const lastReadyIndex = lastIndexOfAny(normalized, [
        "pi",
        "what do you want",
        "message",
        "thinking",
        "model:",
      ]);
      return lastReadyIndex >= 0 && lastReadyIndex > lastBlockerIndex;
    }
    if (provider === "opencode") {
      const lastBlockerIndex = lastIndexOfAny(normalized, [
        "login required",
        "authentication required",
        "not authenticated",
        "please log in",
        "sign in",
        "api key required",
        "no api key",
        "provider not configured",
        "no provider configured",
        "update available",
        "update required",
      ]);
      const lastReadyIndex = lastIndexOfAny(normalized, [
        "opencode",
        "what do you want",
        "message opencode",
        "thought for",
        "tokens",
      ]);
      return lastReadyIndex >= 0 && lastReadyIndex > lastBlockerIndex;
    }
    if (provider === "muse") {
      // Muse 1.4.7's composer is a `❯` line with a `────` rule under it (the
      // transcript echoes user turns as `❯ …` too, but only the composer has
      // the rule below it). Before it, a first run asks "Do you trust this
      // workspace?" (its choices use `⟩`, not `❯`), and a resume shows
      // progress lines; typing into either would answer the wrong thing.
      const lastBlockerIndex = lastIndexOfAny(normalized, [
        "do you trust this workspace",
        "preparing resume",
        "restoring conversation",
        "initializing runtime",
        "not logged in",
        "log in to",
        "please log in",
        "sign in",
        "authentication required",
      ]);
      const promptIndex = text.lastIndexOf("❯");
      return promptIndex >= 0
        && promptIndex > lastBlockerIndex
        && text.indexOf("───", promptIndex) > promptIndex;
    }
    if (provider === "droid") {
      const lastBlockerIndex = lastIndexOfAny(normalized, [
        // Droid 1.23.0's folder trust dialog (`folderTrust` strings in the
        // binary): "Trust this folder?" with "1. Trust this folder" and
        // "2. Exit without trusting".
        "trust this folder?",
        "exit without trusting",
        "login required",
        "authentication required",
        "not authenticated",
        "please log in",
        "sign in",
        "api key required",
        "no api key",
        "factory api key",
        "update available",
        "update required",
      ]);
      const lastReadyIndex = lastIndexOfAny(normalized, [
        "what do you want",
        "what would you like",
        "message droid",
      ]);
      return lastReadyIndex >= 0 && lastReadyIndex > lastBlockerIndex;
    }
    return false;
  };

  /**
   * When a launch's typed first message may go in, for the CLIs whose free
   * prompt ADE does not otherwise read (outside `agentCliReadsFreePrompt`).
   * Only that first message waits on these; Work input box messages to them
   * still type at once. Without them the first message had no ready signal at
   * all and was dropped after the wait, on every launch. Each is read from the
   * CLI's real screens; a dialog it shows first blocks.
   */
  const providerLaunchReadyMarkerVisible = (provider: TerminalResumeProvider, text: string): boolean => {
    const normalized = text.toLowerCase();
    if (provider === "copilot") {
      // Copilot 1.0.117 draws its `❯` composer at once, then asks "Confirm
      // folder trust … Do you trust the files in this folder?" in a new
      // folder, then loads with a "Loading: … still waiting on mcp: <name>"
      // footer for up to a minute. The footer turns into "… / commands · ?
      // help" once it takes input.
      const lastBlockerIndex = lastIndexOfAny(normalized, [
        "confirm folder trust",
        "do you trust the files in this folder",
        "loading:",
        "still waiting on mcp",
        "not logged in",
        "please log in",
        "/login",
      ]);
      const lastReadyIndex = normalized.lastIndexOf("? help");
      return lastReadyIndex >= 0 && lastReadyIndex > lastBlockerIndex;
    }
    if (provider === "kimi") {
      // Kimi 2.8.1: "Trust this folder?" in a new folder, then "Preparing Kimi
      // Code…" under an empty `>` box, then the box with a "context: 0%"
      // footer. Signed out, its welcome box says "Model: not set, run /login".
      if (normalized.includes("model: not set")) return false;
      const lastBlockerIndex = lastIndexOfAny(normalized, ["trust this folder?", "preparing kimi code"]);
      const lastReadyIndex = normalized.lastIndexOf("context:");
      return lastReadyIndex >= 0 && lastReadyIndex > lastBlockerIndex;
    }
    if (provider === "qwen") {
      // Qwen 0.28.7's empty composer reads "Type your message or
      // @path/to/file". It is hidden while "Do you trust this folder?" or,
      // signed out, "Connect a Provider" is up. Qwen also reports `blocked`
      // over OSC 7501 then, which `agentCliInputReadiness` honors.
      const lastBlockerIndex = lastIndexOfAny(normalized, [
        "do you trust this folder",
        "connect a provider",
        "authentication required",
      ]);
      const lastReadyIndex = normalized.lastIndexOf("type your message or @path/to/file");
      return lastReadyIndex >= 0 && lastReadyIndex > lastBlockerIndex;
    }
    return false;
  };

  const waitForAgentCliInputReady = async (
    sessionId: string,
    provider: TerminalResumeProvider,
    timeoutMs = AGENT_CLI_READY_TIMEOUT_MS,
    options: {
      /** A message to a CLI this launch started: also accept `providerLaunchReadyMarkerVisible`. */
      launch?: boolean;
    } = {},
  ): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    let stableReadyText = "";
    let stableReadySince = 0;
    let codexMarkerSince = 0;
    while (Date.now() < deadline) {
      // Waiting on its sign-in: the caller holds its text for after it.
      if (liveEntryBySessionId(sessionId)?.[1].signInHold) return false;
      const readiness = agentCliInputReadiness(sessionId, provider, options.launch === true);
      if (!readiness) return false;
      // Codex draws a composer while it is still starting, then swaps in the
      // real one when its session is up, the moment it first reports its state
      // (OSC 7501). An Enter typed into the first one can be lost (0.169 and
      // 0.172 alike), so wait for that report. A build that never reports one
      // gets the screen check alone after CODEX_CLI_FIRST_STATE_WAIT_MS.
      if (provider === "codex" && !readiness.stateReported) {
        if (readiness.markerVisible && codexMarkerSince === 0) codexMarkerSince = Date.now();
        if (codexMarkerSince === 0 || Date.now() - codexMarkerSince < CODEX_CLI_FIRST_STATE_WAIT_MS) {
          await delay(AGENT_CLI_READY_POLL_MS);
          continue;
        }
      }
      if (readiness.readyNow) return true;
      if (provider === "codex" && readiness.markerVisible) {
        if (readiness.text === stableReadyText) {
          if (stableReadySince > 0 && Date.now() - stableReadySince >= AGENT_CLI_READY_QUIET_MS) {
            return true;
          }
        } else {
          stableReadyText = readiness.text;
          stableReadySince = Date.now();
        }
      } else {
        stableReadyText = "";
        stableReadySince = 0;
      }
      await delay(AGENT_CLI_READY_POLL_MS);
    }
    logger.warn("pty.agent_cli_ready_wait_timeout", { sessionId, provider, timeoutMs });
    return false;
  };

  /** The screen readiness is read from: the visible rows, or the output tail before any. */
  const agentCliReadinessText = (entry: PtyEntry): string => {
    const visibleText = entry.terminalSnapshot
      ? visibleRowsFromTerminal(entry.terminalSnapshot.terminal)
        .map((row) => row.text)
        .join("\n")
      : "";
    return visibleText.trim().length > 0
      ? visibleText
      : stripAnsi(readRecentOutputTail(entry)).replace(/\r/g, "\n");
  };

  /**
   * Launch dialogs a person answers before the CLI's prompt opens, from the
   * same real screens as `providerLaunchReadyMarkerVisible` (Copilot 1.0.117,
   * Kimi 2.8.1, Qwen 0.28.7) and Pi 1.7.0's trust dialog. Only dialogs: a
   * loading screen ("Loading:", "Preparing Kimi Code…") already shows the
   * composer, so a key there is the person's own message.
   *
   * DAEX trusts every lane up front (`cliFolderTrust.ts`) and answers a
   * trust dialog that opens anyway (`LAUNCH_DIALOG_ANSWERS`), so these are
   * the screens it must never type a message into meanwhile. Droid 1.23.0
   * ("Trust this folder?", "2. Exit without trusting"), Devin 3000.15.14 ("Do
   * you trust the authors of this directory?", captured), Antigravity 1.5.19
   * ("Yes, I trust this folder", "Do you trust the contents of this
   * project?"), Claude 0.3.332 ("Quick safety check"), Cursor, Muse and Grok
   * come from the pinned builds. Antigravity's first-run wizard (1.5.20: its
   * sign-in screen first, captured, which DAEX does not answer; then "Choose
   * your color scheme:", captured, and "Terms of Service & Data Use", from
   * the binary) is never answered: Google's terms are the person's to accept.
   */
  const LAUNCH_DIALOG_SCREENS: Partial<Record<TerminalResumeProvider, readonly string[]>> = {
    claude: ["quick safety check: is this a project you created or one you trust"],
    cursor: ["workspace trust required"],
    muse: ["do you trust this workspace?"],
    grok: ["do you trust the contents of this directory?"],
    copilot: ["confirm folder trust", "do you trust the files in this folder"],
    kimi: ["trust this folder?"],
    qwen: ["do you trust this folder", "connect a provider"],
    pi: ["trust project folder?"],
    droid: ["trust this folder?", "exit without trusting"],
    devin: ["do you trust the authors of this directory"],
    antigravity: [
      "yes, i trust this folder",
      "do you trust the contents of this project",
      // 1.5.20 signed out opens on sign-in first (captured); a message typed
      // there would pick a login method.
      "you are currently not signed in",
      ...ANTIGRAVITY_FIRST_RUN_SCREENS,
    ],
  };

  /**
   * A CLI that takes a typed first message and then refuses it in its own
   * words. Kimi 2.8.1 signed out but launched with `-m` shows its ready prompt
   * with that model, then answers the message with `Error: Failed to start a
   * session: Model "kimi-code/…" is not configured in config.toml.`
   */
  const FIRST_MESSAGE_REFUSALS: Partial<Record<TerminalResumeProvider, RegExp>> = {
    kimi: /failed to (?:start a session|run prompt): [^\n]*/i,
  };

  // --- Sign-in holds (cliSignInGate.ts) --------------------------------------
  // A tracked agent CLI signed out on this machine waits behind the same
  // sign-in card chats show. The row and every surface read the wait from
  // `enrichSessions` (`signInNeeded`); `releaseSignInHold` ends it.

  /** How long a starting CLI's output is read for its signed-out screen. */
  const SIGNED_OUT_SCREEN_WATCH_MS = 90_000;

  const announceSignInHold = (entry: PtyEntry): void => {
    // The wait lives beside the row (`signInNeeded` is never stored), so no
    // row write tells a client it began or ended: a brain's runtime signal
    // reaches only the phone's push, so the Work row and the strip stayed on
    // "Sign in needed" after Open anyway. Every client re-reads the row on
    // this, as for a CLI turn change.
    try {
      sessionService.notifyChanged(entry.sessionId);
    } catch (error) {
      logger.warn("pty.sign_in_hold_notify_failed", { sessionId: entry.sessionId, error: String(error) });
    }
    if (!onSessionRuntimeSignal) return;
    try {
      onSessionRuntimeSignal({
        laneId: entry.laneId,
        sessionId: entry.sessionId,
        runtimeState: computeRuntimeState(entry.sessionId, "running"),
        lastOutputPreview: entry.latestPreviewLine ?? entry.lastPreviewWritten ?? null,
        at: new Date().toISOString(),
      });
    } catch {
      // A listener's failure is its own.
    }
  };

  const holdForSignIn = (
    entry: PtyEntry,
    need: Omit<TerminalSignInNeed, "since">,
    release: (hold: PtySignInHold, action: PtyReleaseSignInHoldArgs["action"]) => Promise<void> | void,
  ): PtySignInHold => {
    const hold: PtySignInHold = {
      need: { ...need, since: new Date().toISOString() },
      release: (action) => release(hold, action),
      resumeFirstMessage: null,
    };
    entry.signInHold = hold;
    logger.info("pty.sign_in_hold", { sessionId: entry.sessionId, provider: need.provider, reason: need.reason });
    announceSignInHold(entry);
    return hold;
  };

  /**
   * Starts the CLI again in the same session once its provider is signed in:
   * the one that drew its signed-out screen cannot see a sign-in made beside
   * it. The launch's first message goes in again (it never went in, or the
   * CLI refused it).
   */
  const relaunchCliAfterSignIn = async (entry: PtyEntry): Promise<void> => {
    const original = entry.signInRelaunchArgs;
    if (!original || entry.disposed) return;
    const ptyId = Array.from(ptys.entries()).find(([, candidate]) => candidate === entry)?.[0];
    const pid = entry.pty.pid ?? null;
    if (ptyId) service.dispose({ ptyId, sessionId: entry.sessionId });
    // The old process lets go of its files before the new one opens them.
    if (pid != null) await waitForProcessExit(pid, AGENT_CLI_RESTART_EXIT_WAIT_MS);
    await service.create(
      { ...original, sessionId: entry.sessionId, allowNewSessionId: true, freshRun: true },
      { signInRelaunch: entry.signInRelaunchMode ?? "resume" },
    );
  };

  /**
   * The CLI is up but signed out: it drew its signed-out screen, or refused
   * the first message on its sign-in. Same card as a launch held before it
   * started, and chats on this machine read the provider as signed out.
   */
  const holdRunningCliForSignIn = (
    entry: PtyEntry,
    provider: TerminalResumeProvider,
    reason: "signed-out-screen" | "refused",
    evidence: string,
  ): void => {
    if (entry.disposed || entry.signInHold) return;
    entry.signInScreenWatchStop?.();
    const label = LAUNCH_PROFILE_TITLE[provider] ?? provider;
    if (provider !== "opencode" && entry.signInReportsHealth) {
      reportProviderRuntimeAuthFailure(provider, `${label} is not signed in on this machine (${evidence}).`);
    }
    holdForSignIn(entry, { provider, reason, holdsFirstMessage: entry.signInFirstMessage === true }, async (hold, action) => {
      if (action === "signed-in") {
        await relaunchCliAfterSignIn(entry);
        return;
      }
      // Open anyway: the person signs in on the CLI's own screen, and the
      // first message goes in once its prompt opens.
      hold.resumeFirstMessage?.();
    });
  };

  /**
   * Reads a starting CLI's output for its signed-out screen
   * (`SIGNED_OUT_SCREENS`). Stops at the first one, when the first message
   * goes in, when the person types, or after `SIGNED_OUT_SCREEN_WATCH_MS`.
   */
  const watchSignedOutScreen = (entry: PtyEntry, ptyId: string, provider: TerminalResumeProvider): void => {
    if (!SIGNED_OUT_SCREENS[provider]) return;
    const userGeneration = entry.userInputGeneration;
    let seen = "";
    let stopped = false;
    const stop = (): void => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      unsubscribe();
      if (entry.signInScreenWatchStop === stop) entry.signInScreenWatchStop = null;
    };
    const unsubscribe = service.onData((event) => {
      if (event.ptyId !== ptyId) return;
      if (entry.disposed || entry.signInHold || entry.userInputGeneration !== userGeneration) {
        stop();
        return;
      }
      seen = (seen + stripAnsi(event.data)).slice(-4_000);
      const screen = signedOutScreenIn(provider, seen);
      if (!screen) return;
      stop();
      logger.warn("pty.cli_signed_out_screen", { ptyId, sessionId: entry.sessionId, provider });
      holdRunningCliForSignIn(entry, provider, "signed-out-screen", `it showed "${screen}"`);
    });
    const timer = setTimeout(stop, SIGNED_OUT_SCREEN_WATCH_MS);
    timer.unref?.();
    entry.signInScreenWatchStop = stop;
  };

  /**
   * A launch dialog is up now, and the CLI is not reporting a turn: a key
   * pressed now answers the dialog, not the CLI's prompt.
   */
  const launchDialogVisible = (entry: PtyEntry, provider: TerminalResumeProvider): boolean => {
    const screens = LAUNCH_DIALOG_SCREENS[provider];
    if (!screens || entry.disposed) return false;
    // `blocked` is the dialog itself (Qwen); any other report but idle is a turn.
    if (entry.agentCliState != null && !["idle", "done", "blocked"].includes(entry.agentCliState)) return false;
    const text = agentCliReadinessText(entry);
    if (lastIndexOfAny(text.toLowerCase(), screens) < 0) return false;
    return !providerReadyMarkerVisible(provider, text) && !providerLaunchReadyMarkerVisible(provider, text);
  };

  /**
   * A vendor's own question is on screen now, over or before the CLI's
   * prompt: a first-run or consent question (`vendorFirstRunPromptOnScreen`:
   * Grok's "Help improve Grok", Claude's Chrome dialog), its device sign-in,
   * or Muse's sandbox setup. A key pressed now answers it, so DAEX types
   * nothing (the person's to answer), and a restart's wait on it is no wait
   * on the person in a turn (`cliRestartMessage`). Launch dialogs are
   * `launchDialogVisible`.
   */
  const vendorQuestionOnScreen = (
    entry: PtyEntry,
    provider: TerminalResumeProvider | null,
    text: string = agentCliReadinessText(entry),
  ): boolean => {
    if (entry.disposed) return false;
    if (entry.cliDeviceSignInShown === true) return true;
    if (!provider) return false;
    if (provider === "muse") return museSandboxSetupOnScreen(text);
    return hasVendorFirstRunPrompts(provider) && vendorFirstRunPromptOnScreen(provider, text) != null;
  };

  const agentCliInputReadiness = (
    sessionId: string,
    provider: TerminalResumeProvider,
    launch = false,
  ): { markerVisible: boolean; readyNow: boolean; text: string; stateReported: boolean } | null => {
    const live = liveEntryBySessionId(sessionId);
    if (!live || live[1].disposed) return null;
    const entry = live[1];
    const readinessText = agentCliReadinessText(entry);
    const runtime = runtimeStates.get(sessionId);
    const quietForMs = runtime ? Date.now() - runtime.lastActivityAt : 0;
    // A CLI that reports its own state (OSC 7501) is ready only when it says
    // so; the screen check still has to agree. One that never reported falls
    // back to the screen alone. `error` (the OSC 7501 proposal's failed turn,
    // which agy reports) is a turn that ended.
    const reportedBusy = entry.agentCliState != null
      && entry.agentCliState !== "idle"
      && entry.agentCliState !== "done"
      && entry.agentCliState !== "error"
      // `clear` withdraws the report (Kimi, Muse and Grok send it on exit).
      && entry.agentCliState !== "clear";
    // A vendor's question over the prompt (Grok's consent shows while its
    // OSC 7501 state says done) takes no typed message: the Enter would answer it.
    const markerVisible = !reportedBusy && (
      providerReadyMarkerVisible(provider, readinessText)
      || (launch && !agentCliReadsFreePrompt(provider) && providerLaunchReadyMarkerVisible(provider, readinessText))
    ) && !vendorQuestionOnScreen(entry, provider, readinessText);
    return {
      markerVisible,
      readyNow: markerVisible && quietForMs >= AGENT_CLI_READY_QUIET_MS,
      text: readinessText,
      stateReported: entry.agentCliState != null,
    };
  };

  /**
   * The CLI reported (Claude Code's hooks, Codex's OSC 7501) that its main turn
   * ended at least `AGENT_CLI_READY_QUIET_MS` ago, with nothing typed since.
   * Its background agents redraw their timers every second, so the screen
   * never goes quiet while they run, yet its prompt takes a message. The
   * tracker's starting `idle` does not count: only a reported end does. A
   * draft at the prompt also does not, whether typed before the end or after:
   * typing a message clears the prompt line first.
   */
  const agentCliMainTurnEndedAndSettled = (entry: PtyEntry): boolean => {
    const turn = entry.cliTurn;
    const ended = entry.cliTurnEnd;
    return turn != null
      && ended != null
      && Date.now() - ended.at >= AGENT_CLI_READY_QUIET_MS
      && !ended.draftAtEnd
      && entry.userInputGeneration === ended.inputGeneration
      && isExactCliTurnSource(turn.source)
      && turn.phase === "idle"
      && !turn.submittedSinceEnd
      && turn.awaitingHookSince == null;
  };

  const agentCliInputReadyNow = (
    sessionId: string,
    provider: TerminalResumeProvider,
  ): boolean => {
    return agentCliInputReadiness(sessionId, provider)?.readyNow ?? false;
  };

  const writeAgentCliInput = async (
    write: (data: string) => boolean,
    inputText: string,
    provider: TerminalResumeProvider | null,
  ): Promise<boolean> => {
    // Codex binds Ctrl-U to "kill to beginning of line"; move to end first so
    // saved single-line drafts are cleared even when the cursor starts at col 0.
    // Send these as separate PTY writes. Some full-screen TUIs process batched
    // control bytes before their prompt state settles, leaving restored drafts
    // in the composer underneath ADE's pasted prompt.
    if (!write(provider === "copilot" ? COPILOT_CLI_INPUT_END_KEY : AGENT_CLI_INPUT_CLEAR_TO_END_KEY)) return false;
    await delay(AGENT_CLI_INPUT_CLEAR_DELAY_MS);
    if (!write(AGENT_CLI_INPUT_CLEAR_TO_START_KEY)) return false;
    await delay(AGENT_CLI_INPUT_CLEAR_DELAY_MS);
    return await writeAgentCliText(write, inputText, provider, agentCliTextNeedsPaste(provider, inputText));
  };

  /**
   * A CLI whose prompt ADE cannot read (`agentCliReadsFreePrompt`) gets text
   * with a line break or a tab as one paste: typed, the line break could
   * submit part of it and the tab could complete a word. The CLIs ADE reads
   * keep their own handling.
   */
  const agentCliTextNeedsPaste = (provider: TerminalResumeProvider | null, inputText: string): boolean =>
    !agentCliReadsFreePrompt(provider) && /[\r\n\t]/.test(inputText);

  /**
   * Codex, Muse and Devin take their text as a bracketed paste: Muse 1.4.7
   * takes one as a single multi-line message (typed newlines would submit it
   * line by line), and Devin 3000.15.14 reads typed text as a paste burst and
   * its Enter as a line break, while the paste's end marker lets an Enter
   * 25 ms later submit (measured in a pty, live pass 21).
   */
  const agentCliAlwaysPastes = (provider: TerminalResumeProvider | null): boolean =>
    provider === "codex" || provider === "muse" || provider === "devin";

  /**
   * How long the Enter waits after the text (`writeAgentCliText`), for every
   * CLI but Codex, which waits for its composer instead (`submitCodexPaste`).
   */
  const agentCliSubmitDelayMs = (provider: TerminalResumeProvider | null, pasted: boolean): number => {
    if (provider === "cursor") return CURSOR_CLI_PASTE_SUBMIT_DELAY_MS;
    if (pasted || agentCliAlwaysPastes(provider)) return AGENT_CLI_PASTE_SUBMIT_DELAY_MS;
    if (provider && AGENT_CLI_PASTE_BURST_PROVIDERS.has(provider)) return AGENT_CLI_PASTE_BURST_SUBMIT_DELAY_MS;
    return AGENT_CLI_SUBMIT_DELAY_MS;
  };

  /**
   * Puts text into an agent CLI's input without submitting it, as a bracketed
   * paste for the CLIs that need one (`agentCliAlwaysPastes`); `paste` sends
   * one to every CLI, for text with line breaks. The rest get the text typed.
   */
  const writeAgentCliText = async (
    write: (data: string) => boolean,
    inputText: string,
    provider: TerminalResumeProvider | null,
    paste: boolean,
  ): Promise<boolean> => {
    if (paste || agentCliAlwaysPastes(provider)) {
      return write(`${AGENT_CLI_BRACKETED_PASTE_START}${inputText}${AGENT_CLI_BRACKETED_PASTE_END}`);
    }
    for (let index = 0; index < inputText.length; index += AGENT_CLI_INPUT_CHUNK_SIZE) {
      if (!write(inputText.slice(index, index + AGENT_CLI_INPUT_CHUNK_SIZE))) return false;
      if (index + AGENT_CLI_INPUT_CHUNK_SIZE < inputText.length) {
        await delay(AGENT_CLI_INPUT_CHUNK_DELAY_MS);
      }
    }
    return true;
  };

  const codexScreenText = (entry: PtyEntry): string => {
    const visible = entry.terminalSnapshot
      ? visibleRowsFromTerminal(entry.terminalSnapshot.terminal).map((row) => row.text).join("\n")
      : "";
    return visible.trim().length > 0 ? visible : stripAnsi(readRecentOutputTail(entry)).replace(/\r/g, "\n");
  };

  /**
   * The Enter after a paste into Codex, once Codex has taken the paste in.
   * An Enter that comes while Codex still reads the paste becomes part of it
   * (see codexPasteSubmit.ts), so a fixed delay drops the first prompt.
   *
   * A short paste keeps the old 180 ms, stretched while its text has not shown
   * yet (up to 2 ms a character), and then gets its Enter either way. A paste
   * Codex shows as a chip must show up, and its Enter must clear the composer
   * (tried twice), or this returns false: the prompt was not sent.
   */
  const submitCodexPaste = async (
    entry: PtyEntry,
    inputText: string,
    writeEnter: () => boolean,
  ): Promise<boolean> => {
    const pastedAt = Date.now();
    const large = inputText.length > CODEX_LARGE_PASTE_CHARS;
    const pasteState = () => codexComposerPasteState(codexScreenText(entry), inputText);
    const waitUntil = async (done: () => boolean, deadline: number): Promise<boolean> => {
      while (!entry.disposed && !done() && Date.now() < deadline) await delay(CODEX_CLI_PASTE_POLL_MS);
      return !entry.disposed && done();
    };
    await delay(CODEX_CLI_PASTE_SUBMIT_DELAY_MS);
    const landDeadline = pastedAt + (large
      ? CODEX_CLI_PASTE_LAND_TIMEOUT_MS
      : Math.max(CODEX_CLI_PASTE_SUBMIT_DELAY_MS, inputText.length * 2));
    const landed = await waitUntil(() => pasteState() === "shown", landDeadline);
    if (entry.disposed) return false;
    if (!large) return writeEnter();
    if (!landed) {
      logger.warn("pty.codex_paste_not_landed", { sessionId: entry.sessionId, chars: inputText.length, waitedMs: Date.now() - pastedAt });
      return false;
    }
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      if (!writeEnter()) return false;
      if (await waitUntil(() => pasteState() !== "shown", Date.now() + CODEX_CLI_PASTE_SUBMIT_CONFIRM_MS)) return true;
      if (entry.disposed) return false;
    }
    logger.warn("pty.codex_paste_submit_unconfirmed", { sessionId: entry.sessionId, chars: inputText.length, waitedMs: Date.now() - pastedAt });
    return false;
  };

  const computeRuntimeState = (sessionId: string, fallbackStatus: TerminalSessionStatus): TerminalRuntimeState => {
    const runtime = runtimeStates.get(sessionId);
    return runtime ? runtime.state : runtimeFromStatus(fallbackStatus);
  };

  const terminalSessionFromSummary = (summary: TerminalSessionSummary): ChatTerminalSession => {
    const live = liveEntryBySessionId(summary.id);
    const chatSessionId = terminalChatSessions.get(summary.id)
      ?? live?.[1].chatSessionId
      ?? summary.chatSessionId
      ?? null;
    const fallbackStatus = live ? "running" : summary.status;
    let active = false;
    if (chatSessionId) {
      if (isPersistedChatToolType(summary.toolType)) {
        active = activeChatCliEntryFor(chatSessionId)?.sessionId === summary.id;
      } else {
        active = activeAuxiliaryEntryFor(chatSessionId)?.sessionId === summary.id;
      }
    }
    return {
      terminalId: summary.id,
      ptyId: live?.[0] ?? summary.ptyId ?? null,
      chatSessionId,
      laneId: summary.laneId,
      laneName: summary.laneName,
      title: summary.title,
      toolType: summary.toolType,
      goal: summary.goal,
      status: fallbackStatus,
      runtimeState: computeRuntimeState(summary.id, fallbackStatus),
      active,
      startedAt: summary.startedAt,
      endedAt: live ? null : summary.endedAt,
      exitCode: live ? null : summary.exitCode,
      pid: live?.[1].pty.pid ?? null,
      resumeCommand: summary.resumeCommand,
      resumeMetadata: summary.resumeMetadata ?? null,
      lastOutputPreview: live?.[1].latestPreviewLine ?? summary.lastOutputPreview,
      summary: summary.summary,
    };
  };

  const resolveTerminalId = (args: {
    terminalId?: string | null;
    ptyId?: string | null;
    chatSessionId?: string | null;
  }): string | null => {
    const terminalId = cleanOptionalId(args.terminalId);
    if (terminalId) {
      if (!sessionService.get(terminalId)) {
        const liveByPtyId = ptys.get(terminalId);
        if (liveByPtyId && !liveByPtyId.disposed) return liveByPtyId.sessionId;
      }
      return terminalId;
    }
    const ptyId = cleanOptionalId(args.ptyId);
    if (ptyId) return ptys.get(ptyId)?.sessionId ?? null;
    const chatSessionId = cleanOptionalId(args.chatSessionId);
    if (!chatSessionId) return null;
    // Auxiliary terminals (shell, App Control, etc.) — never route chat-CLI rows.
    return activeAuxiliaryEntryFor(chatSessionId)?.sessionId ?? null;
  };

  const buildSessionActionResult = (
    created: PtyCreateResult,
    flags: { resumed: boolean; reusedExistingRuntime: boolean },
  ): PtySendToSessionResult => {
    const session = sessionService.get(created.sessionId);
    const enriched = session ? service.enrichSessions([session])[0] ?? session : null;
    return {
      ...created,
      session: enriched,
      resumed: flags.resumed,
      reusedExistingRuntime: flags.reusedExistingRuntime,
    };
  };

  const assertAgentCliSessionAction = (
    sessionId: string,
    session: TerminalSessionSummary | null,
    action: "continued" | "resumed" | "interrupted" | "restarted" | "renamed",
  ): void => {
    if (session?.tracked === false) {
      throw ptySendPreDeliveryError(`Terminal session '${sessionId}' is not tracked and cannot be ${action}.`);
    }
    if (session && (session.toolType === "shell" || isPersistedChatToolType(session.toolType))) {
      throw ptySendPreDeliveryError(`Terminal session '${sessionId}' is not an agent CLI session.`);
    }
  };

  const resolveEndedResumeSession = async (
    sessionId: string,
    session: TerminalSessionSummary | null,
  ): Promise<{ session: TerminalSessionSummary; provider: TerminalResumeProvider }> => {
    if (!session) throw ptySendPreDeliveryError(`Terminal session '${sessionId}' was not found.`);
    // A CLI that moved to another machine continues there; starting it here
    // too would run two copies of one conversation (cliCrossMachineMove.ts).
    const movedTo = movedAwayCliLock?.(sessionId) ?? null;
    if (movedTo) {
      throw markExpected(ptySendPreDeliveryError(
        `This CLI session continues on ${movedTo.targetMachineName} (session ${movedTo.targetSessionId}). `
        + "Open it there, or choose Work here instead (Hand off › Another machine) to start it here again.",
      ), "user");
    }

    const provider = session.resumeMetadata?.provider ?? providerFromTool(session.toolType);
    if (!provider) throw ptySendPreDeliveryError(`Terminal session '${sessionId}' does not have a resumable CLI provider.`);

    const throwMissingResumeTarget = (): never => {
      const displayName = resumeProviderDisplayName(provider);
      // An answer: the CLI ended before it named a session, so there is nothing to resume.
      throw markExpected(ptySendPreDeliveryError(
        `${displayName} exited before ${BRAND.NAME} could capture a concrete resume target. Start a new ${displayName} session.`,
      ), "user");
    };
    let resolvedSession = session;
    let storedResumeTargetId = resumeTargetIdForProvider(resolvedSession, provider);
    if (!storedResumeTargetId && isTrackedAgentCliToolType(resolvedSession.toolType)) {
      const cwd = resolveSessionRunCwd(resolvedSession);
      let sessionEnv: NodeJS.ProcessEnv | undefined;
      if (provider === "pi") {
        try {
          sessionEnv = {
            ...process.env,
            ...((await getLaneRuntimeEnv?.(resolvedSession.laneId)) ?? {}),
          };
        } catch {
          // Discovery falls back to the current process environment when the
          // lane runtime env is unavailable.
        }
      }
      const backfilled = await tryBackfillResumeTarget(
        sessionId,
        resolvedSession.toolType,
        "resume-launch",
        cwd,
        sessionEnv,
      );
      const updatedSession = backfilled ? sessionService.get(sessionId) : null;
      if (updatedSession) {
        resolvedSession = updatedSession;
        storedResumeTargetId = resumeTargetIdForProvider(resolvedSession, provider);
      }
    }
    if (
      provider === "codex"
      && isCodexTrackedCliToolType(resolvedSession.toolType)
      && !storedResumeTargetId
    ) {
      const transcript = await sessionService.readTranscriptTail(resolvedSession.transcriptPath, 220_000);
      if (isCodexCliUpdateTranscript(transcript)) {
        throw ptySendPreDeliveryError(
          `Codex updated and exited before ${BRAND.NAME} could create a resumable thread. Start a new Codex session.`,
        );
      }
      return throwMissingResumeTarget();
    }
    // Cursor included: without a captured chat id the only fallback is
    // `cursor-agent --continue`, which reopens the most recent chat — not
    // necessarily this terminal's.
    if (!storedResumeTargetId) {
      throwMissingResumeTarget();
    }

    return { session: resolvedSession, provider };
  };

  const resumeLaunchOverrides = (
    args: Pick<
      PtySendToSessionArgs,
      | "model"
      | "reasoningEffort"
      | "fastMode"
      | "permissionMode"
      | "codexApprovalPolicy"
      | "codexSandbox"
      | "codexConfigSource"
    >,
  ) => ({
    model: typeof args.model === "string" && args.model.trim().length
      ? args.model.trim()
      : undefined,
    reasoningEffort: typeof args.reasoningEffort === "string" && args.reasoningEffort.trim().length
      ? args.reasoningEffort.trim()
      : undefined,
    fastMode: typeof args.fastMode === "boolean" ? args.fastMode : undefined,
    permissionMode: typeof args.permissionMode === "string" && args.permissionMode.trim().length
      ? args.permissionMode
      : undefined,
    codexApprovalPolicy: args.codexApprovalPolicy === "untrusted"
      || args.codexApprovalPolicy === "on-request"
      || args.codexApprovalPolicy === "on-failure"
      || args.codexApprovalPolicy === "never"
      ? args.codexApprovalPolicy
      : undefined,
    codexSandbox: args.codexSandbox === "read-only"
      || args.codexSandbox === "workspace-write"
      || args.codexSandbox === "danger-full-access"
      ? args.codexSandbox
      : undefined,
    codexConfigSource: args.codexConfigSource === "flags" || args.codexConfigSource === "config-toml"
      ? args.codexConfigSource
      : undefined,
  });

  const legacyResumeLaunch = (command: string): TrackedCliLaunchCommand => ({
    startupCommand: command,
    args: [],
    ...directShellLaunchForCommandLine(command),
  });

  /** Idempotent: the Windows builder already emitted the same entry. */
  const withProviderInstanceEnv = <T extends TrackedCliLaunchCommand | null>(
    launch: T,
    instance: ProviderInstanceLaunchTarget | null,
  ): T => {
    if (!launch || !instance) return launch;
    const patch = providerInstanceEnvPatch(instance);
    if (!Object.keys(patch).length) return launch;
    return { ...launch, env: { ...(launch.env ?? {}), ...patch } } as T;
  };

  /**
   * The same merge for a resumed harness preset, applied AFTER the account env
   * so a preset that owns its own config home wins — the rule every other
   * launch path in ADE follows.
   */
  const withHarnessPresetEnv = <T extends TrackedCliLaunchCommand | null>(
    launch: T,
    preset: TrackedCliPresetLaunch | null,
  ): T => {
    if (!launch || !preset?.env || !Object.keys(preset.env).length) return launch;
    return { ...launch, env: { ...(launch.env ?? {}), ...preset.env } } as T;
  };

  /**
   * Re-resolve the preset a tracked CLI launched under, for a resume.
   *
   * Gated harnesses never get one (see `harnessPresetCliGate.ts`), and a preset
   * that has since been deleted resolves to nothing — in both cases the
   * terminal comes back on the harness's native sign-in rather than failing.
   */
  const resolveResumePresetLaunch = (
    provider: string,
    metadata: Pick<TerminalResumeMetadata, "launch" | "presetId" | "credentialId"> | null | undefined,
  ): TrackedCliPresetLaunch | null => {
    if (!metadata) return null;
    const presetId = trackedCliResumePresetId(metadata);
    const credentialId = trackedCliResumeCredentialId(metadata);
    if (!presetId && !credentialId) {
      // An Import from a route home ADE could not name again: no route env,
      // only the home, so the CLI finds the session on its own sign-in.
      const routeHomeId = trackedCliResumeRouteHomeId(metadata);
      const env = routeHomeId ? routeHomeLaunchEnv(provider, routeHomeId) : null;
      return env ? { env } : null;
    }
    try {
      return resolveTrackedCliPreset(provider, { presetId, credentialId })?.preset ?? null;
    } catch {
      return null;
    }
  };

  /**
   * A routed preset whose model goes through ADE's proxy resolves only once
   * the proxy runs. After a brain restart nothing has started it, so a resume
   * came back with the right home but none of the route's env. New launches
   * prepare the same way before their synchronous resolve.
   */
  const prepareResumePresetLaunch = async (
    provider: string,
    metadata: Pick<TerminalResumeMetadata, "launch" | "presetId" | "credentialId"> | null | undefined,
  ): Promise<void> => {
    if (!metadata) return;
    const presetId = trackedCliResumePresetId(metadata);
    const credentialId = trackedCliResumeCredentialId(metadata);
    if (!presetId && !credentialId) return;
    await prepareHarnessLaunch({ provider, presetId, credentialId }).catch((error: unknown) => {
      logger.warn("pty.resume_preset_prepare_failed", {
        provider,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  };

  /** The sign-in gate before a CLI process starts (`awaitCliProviderLogin`). */
  const awaitCliLogin = (provider: string | null | undefined): Promise<void> =>
    awaitCliProviderLogin(provider, { event: "pty.provider_login_gate", logger });

  /**
   * The user's own MCP servers for resuming a tracked Claude or Codex CLI:
   * the machine login's servers its account lacks, and `npx` servers without
   * npm's launcher (`trackedCliUserMcp.ts`). Resolved before the resume
   * command is built, which stays synchronous.
   */
  const resolveResumeUserMcp = async (
    session: TerminalSessionSummary,
    provider: string,
  ): Promise<TrackedCliUserMcp | null> => {
    if (!trackedCliTakesMcpServers(provider)) return null;
    const metadata = session.resumeMetadata ?? null;
    return resolveTrackedCliUserMcp({
      provider,
      cwd: resolveSessionRunCwd(session),
      projectRoot,
      instance: metadata ? resolveProviderInstanceForLaunch(provider, trackedCliResumeInstanceId(metadata)) : null,
      presetEnv: resolveResumePresetLaunch(provider, metadata)?.env ?? null,
    });
  };

  /**
   * A CLI that ended before its first prompt never wrote its conversation, so
   * `claude --resume <id>` printed "No conversation found with session ID" and
   * the row stayed Stopped. True only when no config home this CLI can run
   * under (the default, every account, preset and route home, plus the
   * launch's own) holds the conversation: any doubt resumes, as before.
   * Claude (`<home>/projects/<cwd>/<id>.jsonl`), Grok
   * (`<home>/sessions/<cwd>/<id>/`) and Copilot (a `user.message` in
   * `<home>/session-state/<id>/events.jsonl`): the CLIs with a pre-assigned id
   * whose store layout is known. Qwen also pre-assigns one; its store is not
   * read here, so it resumes as before.
   */
  /** Grok's folders for session `id` (`<home>/sessions/<cwd>/<id>/`), across every home it can run under. */
  const grokSessionDirs = (id: string, launchEnv: Record<string, string> | undefined): string[] => {
    const homes = [grokConfigHome(), ...adeHarnessConfigHomes("grok").map((home) => home.dir)];
    const own = launchEnv?.GROK_HOME?.trim();
    if (own) homes.push(own);
    return homes.flatMap((home) => {
      const sessionsDir = path.join(home, "sessions");
      let buckets: string[];
      try {
        buckets = fs.readdirSync(sessionsDir);
      } catch {
        return [];
      }
      return buckets.map((bucket) => path.join(sessionsDir, bucket, id)).filter((dir) => fs.existsSync(dir));
    });
  };

  /**
   * A Grok session that exists but never took a prompt. Grok writes the
   * folder when the TUI opens (`chat_history.jsonl` then holds only the system
   * prompt and its skills reminder), so `--resume` works, but the row must
   * read Ready, not Done. Every prompted session on disk (1.0.92) had
   * `updates.jsonl`, and most `rewind_points.jsonl`; no unprompted one had
   * either. Any doubt reads as prompted.
   */
  const grokSessionNeverPrompted = (targetId: string | null, launchEnv: Record<string, string> | undefined): boolean => {
    const id = targetId?.trim() ?? "";
    if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) return false;
    try {
      const dirs = grokSessionDirs(id, launchEnv);
      return dirs.length > 0 && dirs.every((dir) =>
        !fs.existsSync(path.join(dir, "updates.jsonl")) && !fs.existsSync(path.join(dir, "rewind_points.jsonl")));
    } catch {
      return false;
    }
  };

  const cliConversationNeverWritten = (
    provider: TerminalResumeProvider,
    targetId: string | null,
    cwd: string | null,
    launchEnv: Record<string, string> | undefined,
  ): boolean => {
    const id = targetId?.trim() ?? "";
    if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) return false;
    try {
      if (provider === "claude") {
        const homes = providerConfigHomeDirs("claude", claudeConfigHome()).map((home) => home.dir);
        const own = launchEnv?.CLAUDE_CONFIG_DIR?.trim();
        if (own) homes.push(own);
        return homes.every((home) => resolveClaudeSdkTranscriptPath(id, cwd, home) === null);
      }
      if (provider === "grok") return grokSessionDirs(id, launchEnv).length === 0;
      if (provider === "copilot") {
        const homes = [copilotConfigHome()];
        const own = launchEnv?.COPILOT_HOME?.trim();
        if (own) homes.push(own);
        return homes.every((home) => {
          let fd: number | null = null;
          try {
            fd = fs.openSync(path.join(home, "session-state", id, "events.jsonl"), "r");
            // The first prompt is near the top; a long session is not read whole.
            const buffer = Buffer.alloc(256 * 1024);
            const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
            return !/"type"\s*:\s*"user\.message"/u.test(buffer.subarray(0, read).toString("utf8"));
          } catch {
            return true;
          } finally {
            if (fd !== null) fs.closeSync(fd);
          }
        });
      }
    } catch {
      return false;
    }
    return false;
  };

  const buildResumeCommandForSession = (
    session: TerminalSessionSummary,
    provider: TerminalResumeProvider,
    overrides: ReturnType<typeof resumeLaunchOverrides> & { prompt?: string | null },
    codexComputerUse: CodexComputerUseMcpConfig | null = null,
    userMcp: TrackedCliUserMcp | null = null,
  ): { launch: TrackedCliLaunchCommand | null; promptAtLaunch: boolean; neverPrompted: boolean } => {
    const prompt = typeof overrides.prompt === "string" && overrides.prompt.trim().length
      ? overrides.prompt
      : null;
    const parsedResumeCommand = parseTrackedCliResumeCommand(session.resumeCommand, session.toolType);
    const metadata = session.resumeMetadata
      ?? (parsedResumeCommand?.provider === provider
        ? {
            provider,
            targetKind: provider === "codex" ? "thread" : "session",
            targetId: parsedResumeCommand.targetId,
            launch: parseTrackedCliLaunchConfig(session.resumeCommand ?? "", session.toolType) ?? {},
          } satisfies TerminalResumeMetadata
        : null);
    // Resolved once and applied to BOTH resume renderings below: the Windows
    // builder emits the account env itself, while the POSIX path goes through
    // `legacyResumeLaunch`, which only carries a command line. Without the
    // merge a resumed Claude/Codex terminal would silently land in whichever
    // account the ambient environment names.
    const resumeInstance = metadata
      ? resolveProviderInstanceForLaunch(metadata.provider, trackedCliResumeInstanceId(metadata))
      : null;
    const resumePreset = resolveResumePresetLaunch(provider, metadata);
    const launchHomeEnv = withHarnessPresetEnv(
      withProviderInstanceEnv({ startupCommand: "", args: [] } as TrackedCliLaunchCommand, resumeInstance),
      resumePreset,
    ).env;
    const neverWritten = metadata != null
      && (provider === "claude" || provider === "grok" || provider === "copilot")
      && cliConversationNeverWritten(provider, metadata.targetId, resolveSessionRunCwd(session), launchHomeEnv);
    // A Grok session whose folder exists with no prompt in it resumes as
    // before; only its row's label changes (Ready, not Done).
    const neverPrompted = neverWritten
      || (metadata != null && provider === "grok" && grokSessionNeverPrompted(metadata.targetId, launchHomeEnv));
    // Copilot's `--resume=<id>` reopens a session with no turn; the other two
    // fail, so they start the conversation under the same id instead.
    const freshSession = neverWritten && provider !== "copilot";
    if (neverPrompted) {
      logger.info("pty.resume_never_prompted", { sessionId: session.id, provider, freshSession });
    }
    const baseOverrides = {
      ...overrides,
      ...(resumeInstance ? { instance: resumeInstance } : {}),
      ...(resumePreset ? { preset: resumePreset } : {}),
      ...(userMcp ? { userMcp } : {}),
      ...(freshSession ? { freshSession: true } : {}),
    };
    const metadataOverrides = provider === "cursor"
      ? { ...baseOverrides, prompt: null }
      : provider === "codex"
        ? { ...baseOverrides, codexComputerUse }
        : baseOverrides;
    const metadataResumeCommand = metadata
      ? buildTrackedCliResumeCommand(metadata, metadataOverrides)
      : null;
    const rawResumeCommand = metadataResumeCommand != null
      ? metadataResumeCommand
      : normalizeResumeCommand(session.resumeCommand, session.toolType);
    const command = provider === "codex" && rawResumeCommand
      ? withCodexNoAltScreen(rawResumeCommand)
      : rawResumeCommand;
    let promptAtLaunch = Boolean(prompt && metadataResumeCommand && provider !== "cursor");
    const launch = (() => {
      if (!metadata || process.platform !== "win32") {
        if (!command) return null;
        const legacy = legacyResumeLaunch(command);
        // The POSIX rendering is a command line only. A resumed Grok TUI still
        // needs the builder's env: the Claude-import kill switch and the config
        // overlay that keeps `-m` out of `~/.grok/config.toml`.
        const grokEnv = metadata?.provider === "grok"
          ? buildTrackedCliResumeLaunchCommand(metadata, metadataOverrides, { platform: process.platform }).env
          : undefined;
        return grokEnv ? { ...legacy, env: { ...(legacy.env ?? {}), ...grokEnv } } : legacy;
      }

      const candidate = buildTrackedCliResumeLaunchCommand(
        metadata,
        metadataOverrides,
        { platform: "win32" },
      );
      if (promptAtLaunch && candidate.initialInput !== undefined) {
        // The Windows builder already refused to put the prompt in argv — Droid
        // resumes through `powershell.exe -Command <line>`, where a `.cmd` shim
        // truncates a multi-line value at the first newline. Nothing to rebuild;
        // just stop claiming the launch delivered the text so the post-launch
        // PTY write below still happens. `initialInput` is a signal here, not a
        // delivery request: `getOrCreateResumeFlight` deliberately does not
        // forward it (see the note there).
        promptAtLaunch = false;
        return candidate;
      }
      if (
        promptAtLaunch
        && candidate.command
        && shouldUseWindowsCmdWrapper(candidate.command, "win32")
        // `copilot` is swapped for ADE's native copilot.exe and spawned with
        // no cmd.exe, so its `-i` prompt stays in argv. Typing it fails: the
        // send waits for a ready prompt Copilot never shows.
        && !(metadata.provider === "copilot" && pinnedProviderCliState("copilot").kind === "ready")
      ) {
        // cmd.exe expands percent-delimited environment variables before the
        // provider sees argv. Keep user text out of that command line and send
        // it through the PTY after the resumed provider is ready instead.
        promptAtLaunch = false;
        return buildTrackedCliResumeLaunchCommand(
          metadata,
          { ...metadataOverrides, prompt: null },
          { platform: "win32" },
        );
      }
      return candidate;
    })();
    return {
      launch: withHarnessPresetEnv(withProviderInstanceEnv(launch, resumeInstance), resumePreset),
      promptAtLaunch: Boolean(launch && promptAtLaunch),
      neverPrompted,
    };
  };

  const getOrCreateResumeFlight = (
    session: TerminalSessionSummary,
    resumeLaunch: TrackedCliLaunchCommand,
    args: Pick<PtySendToSessionArgs, "cols" | "rows">,
    promptAtLaunch = false,
    neverPrompted = false,
  ): { flight: Promise<PtyCreateResult>; created: boolean } => {
    let flight = resumeRuntimeFlights.get(session.id);
    if (flight) return { flight, created: false };

    const { cols, rows } = clampDims(
      typeof args.cols === "number" ? args.cols : PTY_SEND_DEFAULT_COLS,
      typeof args.rows === "number" ? args.rows : PTY_SEND_DEFAULT_ROWS,
    );
    flight = service.create({
      sessionId: session.id,
      laneId: session.laneId,
      cols,
      rows,
      title: session.goal?.trim() || session.title || "Terminal",
      tracked: session.tracked,
      toolType: session.toolType,
      startupCommand: resumeLaunch.startupCommand,
      ...(resumeLaunch.command ? { command: resumeLaunch.command } : {}),
      args: resumeLaunch.args,
      ...(resumeLaunch.env ? { env: resumeLaunch.env } : {}),
      ...(promptAtLaunch ? { promptSubmittedAtLaunch: true } : {}),
      ...(neverPrompted ? { reopenNeverPrompted: true } : {}),
      // `resumeLaunch.initialInput` is deliberately NOT forwarded. On a fresh
      // launch it means "deliver this after the TUI starts", and `create()`
      // does exactly that. On a resume it only records that the builder kept
      // the prompt off the command line; the caller below already re-sends the
      // same text through `writeSubmittedText`, which reports delivery failure
      // to the user instead of logging and moving on. Forwarding it here would
      // write the prompt twice.
    });
    resumeRuntimeFlights.set(session.id, flight);
    void flight
      .finally(() => {
        if (resumeRuntimeFlights.get(session.id) === flight) {
          resumeRuntimeFlights.delete(session.id);
        }
      })
      .catch(() => {});

    return { flight, created: true };
  };

  const clearTrackedCliTurnStartMarkers = (sessionId: string): void => {
    const session = sessionService.get(sessionId);
    if (
      session?.settledAt
      || session?.settleOverride
      || session?.attentionRequestedAt
      || session?.lastTurnFailedAt
    ) {
      sessionService.clearTurnStartMarkers(sessionId);
    }
  };

  /**
   * Whether a PTY write COMMITS a turn, as opposed to composing one.
   *
   * A submit is a line terminator at the very END of the write: that is a
   * literal Enter keystroke, and it is also the `AGENT_CLI_LINE_SUBMIT_KEY`
   * that `writeSubmittedText` sends as its own final write. Bracketed-paste
   * payloads can contain newlines anywhere but never end in one (they end with
   * the paste-end sequence), so multi-line prompt text does not count.
   */
  const isTurnSubmitWrite = (data: string): boolean =>
    data.endsWith("\r") || data.endsWith("\n");

  /**
   * Re-anchors the current turn.
   *
   * `setRuntimeState` deliberately stamps `runningSince` on the idle→running
   * TRANSITION only, which is right for "when did this session wake up" and
   * wrong for "when did THIS turn start": a CLI that never goes idle between
   * turns keeps the first anchor forever, so the UI reports an elapsed time
   * measured from a turn that finished long ago. Submission is the one event
   * that unambiguously starts a new turn, so it re-anchors — and only it, which
   * is why this is not called per keystroke.
   */
  const anchorTurnStart = (sessionId: string): void => {
    const state = runtimeStates.get(sessionId);
    if (state) state.runningSince = Date.now();
  };

  const markPtyUserInput = (entry: PtyEntry, data?: string): void => {
    const submitted = typeof data === "string" && isTurnSubmitWrite(data);
    // A line sent while a CLI's turn runs (Claude queues it) is no new turn:
    // the row's elapsed keeps that turn's start.
    if (submitted && !cliTurnInProgress(entry)) {
      anchorTurnStart(entry.sessionId);
    }
    entry.lastUserInputAt = Date.now();
    entry.userInputGeneration += 1;
    entry.initialInputUserKey?.(entry.userInputGeneration - 1);
    if (submitted) {
      entry.submittedInputGeneration = entry.userInputGeneration;
      // The reply text held so far answered the line before this one.
      entry.cliReplyText = null;
    }
    if (entry.cliTurn) noteCliTurnInput(entry, data, submitted);
    if (entry.tracked && isTrackedAgentCliToolType(entry.toolTypeHint)) {
      // A submitted line starts a turn, which is what un-settles a chat too.
      // A keystroke alone (scrolling, a half-typed line) does not undo a
      // settle, but it does answer a raised hand: CLI menus take one key.
      if (submitted) {
        clearTrackedCliTurnStartMarkers(entry.sessionId);
      } else if (sessionService.get(entry.sessionId)?.attentionRequestedAt) {
        sessionService.clearAttentionRequest(entry.sessionId);
      }
      entry.attentionRequested = false;
      onSessionAttentionResolved?.({ laneId: entry.laneId, sessionId: entry.sessionId });
      return;
    }
    if (entry.attentionRequested) {
      entry.attentionRequested = false;
      entry.cliPromptAttentionRaised = false;
      sessionService.clearAttentionRequest(entry.sessionId);
      onSessionAttentionResolved?.({ laneId: entry.laneId, sessionId: entry.sessionId });
    }
  };

  /**
   * The user typed into a shell App Control started: it is theirs now, so the
   * dead-shell cleanup must never delete or reuse it. Only the user write paths call
   * this — an agent's own `writeTerminal` input does not claim the shell.
   */
  const claimAgentShellForUser = (entry: PtyEntry, data: string): void => {
    if (!entry.agentShellCleanupCandidate || !writeCarriesTypedInput(data)) return;
    entry.agentShellCleanupCandidate = false;
    try {
      sessionService.agentShells.markUserInput(entry.sessionId);
    } catch (error) {
      logger.warn("pty.agent_shell_claim_failed", { sessionId: entry.sessionId, error: String(error) });
    }
  };

  const clearCommittedCliActivity = (entry: PtyEntry, data: string): void => {
    if (
      entry.tracked
      && isTrackedAgentCliToolType(entry.toolTypeHint)
      && isTurnSubmitWrite(data)
    ) {
      sessionService.clearSessionActivity(entry.sessionId);
    }
  };

  const removeShellTranscriptFiles = (transcriptPath: string): void => {
    const failed = removeShellTranscriptFilesSync(transcriptPath);
    if (failed.length) logger.warn("pty.shell_transcript_remove_failed", { files: failed });
  };

  // The process that owns the PTYs deletes their dead App Control shells, and
  // owns the transcript files they leave. A shell swept from its own exit has
  // not finished its close work yet (a rollover, the stream end), so its files
  // go once that work settles; it is registered as soon as the exit returns.
  sessionService.agentShells.start({
    onError: (error) => {
      logger.warn("pty.agent_shell_sweep_failed", { error: String(error) });
    },
    removeTranscript: (transcriptPath, sessionId) => {
      setImmediate(() => {
        const pending = transcriptDependentWorkBySession.get(sessionId);
        if (!pending) {
          removeShellTranscriptFiles(transcriptPath);
          return;
        }
        void pending.catch(() => {}).then(() => removeShellTranscriptFiles(transcriptPath));
      });
    },
  });

  /**
   * A line typed at once (`chat.typeIntoCli` with `when: "now"`, from older
   * desktops): its text into the CLI's input, then Enter after the CLI's
   * settle delay. Both writes happen here, so the link's jitter cannot put
   * the Enter inside the paste.
   * No clear keys: the CLI's input may hold text typed before, and the line
   * adds to it the way typing would. Lines to one terminal go in order. False
   * when the session has no live terminal. A repeat of one line is dropped by
   * the caller (`chat.typeIntoCli`'s message ids), not here.
   */
  const typeLineIntoAgentCli = async ({ sessionId, text, inputOrigin }: {
    sessionId: string;
    text: string;
    inputOrigin?: unknown;
  }): Promise<boolean> => {
    const live = liveEntryBySessionId(sessionId);
    if (!live) return false;
    const [ptyId, entry] = live;
    const line = text.replace(/\r\n?/g, "\n").replace(/\x1b/g, "\u241b");
    if (!line.trim()) return false;
    const session = sessionService.get(entry.sessionId);
    const toolType = session?.toolType ?? entry.toolTypeHint;
    // A line is a CLI prompt, never a shell command: an ordinary shell would
    // run the text. A tracked or untracked agent CLI terminal passes.
    if (!toolType || toolType === "shell") return false;
    const provider = session?.resumeMetadata?.provider ?? providerFromTool(toolType);
    // A pasted tab is text, not the CLI's completion key, and a line break must
    // stay one message: both go as a bracketed paste.
    const needsPaste = line.includes("\n") || line.includes("\t");
    const previous = submitInputFlights.get(entry.sessionId) ?? Promise.resolve(true);
    const flight = previous
      .catch(() => true)
      .then(async () => {
        if (entry.disposed) return false;
        const written = await writeAgentCliText((data) => {
          if (entry.disposed) return false;
          // A write that throws is not a delivered line: the caller puts it
          // back instead of reporting it typed.
          return service.write({ ptyId, data, inputOrigin });
        }, needsPaste ? line.replace(/\n/g, "\r") : line, provider, needsPaste);
        if (!written) return false;
        if (provider === "codex") {
          return await submitCodexPaste(entry, line, () =>
            !entry.disposed && service.write({ ptyId, data: AGENT_CLI_LINE_SUBMIT_KEY, inputOrigin }));
        }
        await delay(agentCliSubmitDelayMs(provider, needsPaste));
        if (entry.disposed) return false;
        return service.write({ ptyId, data: AGENT_CLI_LINE_SUBMIT_KEY, inputOrigin });
      });
    submitInputFlights.set(entry.sessionId, flight);
    try {
      return await flight;
    } finally {
      if (submitInputFlights.get(entry.sessionId) === flight) submitInputFlights.delete(entry.sessionId);
    }
  };

  const service = {
    async waitForResumeTargetBackfill(sessionId: string): Promise<void> {
      const work = transcriptDependentWorkBySession.get(sessionId.trim());
      if (work) await work;
    },

    async ensureResumeTargets(sessionIds: string[]): Promise<void> {
      const uniqueSessionIds = Array.from(new Set(
        sessionIds
          .map((sessionId) => (typeof sessionId === "string" ? sessionId.trim() : ""))
          .filter((sessionId) => sessionId.length > 0),
      ));
      // Cursor's chats-folder fallback reads each lane's Cursor rows once here.
      const cursorBatch: CursorBackfillBatch = { cursorSessionsByLane: new Map() };
      for (const sessionId of uniqueSessionIds) {
        try {
          const session = sessionService.get(sessionId);
          let sessionEnv: NodeJS.ProcessEnv | undefined;
          if (providerFromTool(session?.toolType) === "pi" && session) {
            try {
              sessionEnv = {
                ...process.env,
                ...((await getLaneRuntimeEnv?.(session.laneId)) ?? {}),
              };
            } catch {
              // Discovery falls back to the current process environment when
              // the lane runtime env is unavailable.
            }
          }
          await tryBackfillResumeTarget(sessionId, null, "session-list", undefined, sessionEnv, session, cursorBatch);
        } catch (err) {
          logger.warn("pty.resume_target_backfill_failed", {
            sessionId,
            toolType: null,
            reason: "session-list",
            err: String(err),
          });
        }
      }
    },

    /** See `pickNewCliSessionAccount`. */
    setNewCliSessionAccountPicker(picker: ((provider: string, modelId: string | null) => string | null | undefined) | null): void {
      pickNewCliSessionAccount = picker;
    },

    /** See `movedAwayCliLock`. */
    setMovedAwayCliLock(lock: ((sessionId: string) => { targetMachineName: string; targetSessionId: string } | null) | null): void {
      movedAwayCliLock = lock;
    },

    async create(
      args: PtyCreateArgs,
      internal: {
        /**
         * Starting the CLI again after its sign-in (`relaunchCliAfterSignIn`),
         * with no sign-in check. `fresh`: the caller's new launch again, keeping
         * none of the run that stopped on its signed-out screen (it made no
         * conversation). `resume`: the caller's resume again, as it was.
         */
        signInRelaunch?: "fresh" | "resume";
      } = {},
    ): Promise<PtyCreateResult> {
      const signInRelaunch = internal.signInRelaunch ?? null;
      const freshSignInRelaunch = signInRelaunch === "fresh";
      const { laneId } = args;
      const title = normalizePtySessionTitle(args.title);
      const chatSessionId = cleanOptionalId(args.chatSessionId);
      const launchContext = resolveLaneLaunchContext({
        laneService,
        projectRoot,
        laneId,
        requestedCwd: args.cwd,
        allowExternalCwd: args.allowExternalCwd === true,
        purpose: "start a terminal session",
      });
      const { laneWorktreePath: worktreePath, cwd } = launchContext;
      const { cols, rows } = clampDims(args.cols, args.rows);
      // ADE Free Models are paid for by sponsored cards a terminal can't show.
      if (isAdeFreeModelId(args.runtimeCliLaunch?.model)) throw new Error(ADE_FREE_MODELS_CHAT_ONLY_MESSAGE);
      let runtimeCliLaunch = withNewCliSessionAccount(args);
      // Claude Code exits at once when told to skip permissions as root. A
      // launch nobody could be asked about (an agent's, a batch's) starts in
      // Accept edits on a root machine the person hasn't allowed, not dead.
      if (
        runtimeCliLaunch?.provider === "claude"
        && runtimeCliLaunch.permissionMode === "full-auto"
        && claudeCodeRefusesBypassHere(process.env)
      ) {
        logger.warn("pty.claude_root_full_access_downgraded", { laneId: args.laneId });
        runtimeCliLaunch = { ...runtimeCliLaunch, permissionMode: "edit" };
      }
      if (runtimeCliLaunch) {
        await awaitCliLogin(String(runtimeCliLaunch.provider));
        // A routed CLI (Claude Code on an OpenAI-only model) needs ADE's proxy
        // running before the synchronous materializer resolves its endpoint.
        await prepareHarnessLaunch({
          provider: String(runtimeCliLaunch.provider),
          presetId: runtimeCliLaunch.presetId ?? null,
          credentialId: runtimeCliLaunch.credentialId ?? null,
        });
      }
      const runtimeUserMcp = runtimeCliLaunch
        ? await resolveTrackedCliUserMcp({
            provider: String(runtimeCliLaunch.provider),
            cwd: worktreePath,
            projectRoot,
            instance: resolveProviderInstanceForLaunch(String(runtimeCliLaunch.provider), runtimeCliLaunch.instanceId),
            presetEnv: resolveTrackedCliPreset(String(runtimeCliLaunch.provider), {
              presetId: runtimeCliLaunch.presetId ?? null,
              credentialId: runtimeCliLaunch.credentialId ?? null,
            })?.preset?.env ?? null,
          })
        : null;
      const materializedRuntimeLaunch = runtimeCliLaunch
        ? materializeRuntimeCliLaunch(runtimeCliLaunch, worktreePath, {
            sessionActivityReportingEnabled:
              sessionActivityReportingEnabled !== false && Boolean(runtimeSocketPath?.trim()),
            userMcp: runtimeUserMcp,
            spawnLineage: args.spawnLineage,
          })
        : null;
      let effectiveArgs: PtyCreateArgs = materializedRuntimeLaunch
        ? {
            ...args,
            startupCommand: materializedRuntimeLaunch.startupCommand,
            ...(materializedRuntimeLaunch.command !== undefined
              ? { command: materializedRuntimeLaunch.command }
              : {}),
            ...(materializedRuntimeLaunch.args !== undefined
              ? { args: materializedRuntimeLaunch.args }
              : {}),
            ...(materializedRuntimeLaunch.initialInput !== undefined
              ? { initialInput: materializedRuntimeLaunch.initialInput }
              : {}),
            ...(materializedRuntimeLaunch.initialInputDelayMs !== undefined
              ? { initialInputDelayMs: materializedRuntimeLaunch.initialInputDelayMs }
              : {}),
            ...(materializedRuntimeLaunch.promptInArgs ? { promptInArgs: true } : {}),
            ...(materializedRuntimeLaunch.customInstructions ? { customInstructions: materializedRuntimeLaunch.customInstructions } : {}),
            env: {
              ...(args.env ?? {}),
              ...(materializedRuntimeLaunch.env ?? {}),
            },
          }
        : args;
      // Every launch whose command line carries the first prompt (the desktop
      // launch above, DAEX's RPC and sync launches that spread a built launch
      // in) starts its first turn with no Enter typed.
      if (effectiveArgs.promptInArgs && effectiveArgs.promptSubmittedAtLaunch !== true) {
        effectiveArgs = { ...effectiveArgs, promptSubmittedAtLaunch: true };
      }

      const requestedSessionId = typeof args.sessionId === "string" ? args.sessionId.trim() : "";
      const allowNewSessionId = args.allowNewSessionId === true;
      const isResumeAttempt =
        typeof effectiveArgs.startupCommand === "string" && effectiveArgs.startupCommand.trim().length > 0;
      const existingSession = requestedSessionId.length
        ? sessionService.get(requestedSessionId)
        : null;
      if (requestedSessionId.length && !existingSession && isResumeAttempt && !allowNewSessionId) {
        throw ptySendPreDeliveryError(`Terminal session '${requestedSessionId}' was not found.`);
      }
      if (existingSession && existingSession.laneId !== laneId) {
        throw new Error(`Terminal session '${requestedSessionId}' belongs to lane '${existingSession.laneId}', not '${laneId}'.`);
      }
      if (existingSession && !existingSession.tracked) {
        throw ptySendPreDeliveryError(`Terminal session '${requestedSessionId}' is not tracked and cannot be resumed.`);
      }
      // A fresh run (App Control's relaunch in an ended shell) is a new process,
      // not a resume: it keeps no prior end state and gets its own start time.
      const freshRun = args.freshRun === true && Boolean(existingSession);
      // Snapshot only a real terminal end state before reattach/backfill can
      // overwrite it. A row may still say `running` after its owning brain
      // died; capturing that stale state would make closeEntry restore a dead
      // relaunch to `running`. Leaving it null makes closeEntry persist the new
      // failure, while detached/completed/failed restore byte-for-byte.
      const priorEndState = existingSession && existingSession.status !== "running" && !freshRun
        ? {
          status: existingSession.status,
          exitCode: existingSession.exitCode ?? null,
          endedAt: existingSession.endedAt ?? null,
        }
        : null;
      const liveAttachedEntry = existingSession
        ? Array.from(ptys.entries()).find(([, entry]) => entry.sessionId === existingSession.id && !entry.disposed)
        : null;
      if (existingSession && liveAttachedEntry) {
        const [attachedPtyId, attachedEntry] = liveAttachedEntry;
        if (chatSessionId) {
          attachedEntry.chatSessionId = chatSessionId;
          terminalChatSessions.set(existingSession.id, chatSessionId);
          promoteActiveChatTerminal(chatSessionId, existingSession.id, attachedEntry.toolTypeHint);
          if (existingSession.chatSessionId !== chatSessionId) {
            try { sessionService.setChatSessionId(existingSession.id, chatSessionId); } catch {}
          }
        }
        const needsSessionResync = existingSession.status !== "running" || existingSession.ptyId !== attachedPtyId;
        if (needsSessionResync) {
          sessionService.reattach({
            sessionId: existingSession.id,
            ptyId: attachedPtyId,
            startedAt: existingSession.startedAt,
            ...(ownerPid != null ? { ownerPid } : {}),
            ...(ownerProcessStartedAt != null ? { ownerProcessStartedAt } : {}),
          });
          setRuntimeState(existingSession.id, "running");
        }
        logger.info("pty.resume_reused_live_attachment", {
          sessionId: existingSession.id,
          ptyId: attachedPtyId,
          needsSessionResync,
        });
        return {
          ptyId: attachedPtyId,
          sessionId: existingSession.id,
          pid: attachedEntry.pty.pid ?? null,
        };
      }

      const ptyId = randomUUID();
      const sessionId = existingSession?.id ?? (requestedSessionId.length ? requestedSessionId : randomUUID());
      const startedAt = new Date().toISOString();
      const tracked = existingSession?.tracked ?? (args.tracked !== false);
      const toolTypeHint = normalizeToolType(args.toolType ?? existingSession?.toolType ?? null);
      // Reaching here always spawns a NEW PTY/process — the live-attach case
      // returned above — so resuming a tracked CLI session whose PTY is gone
      // is a new launch and must be gated too, not only brand-new sessions.
      const refusedLaunch = launchRefusal?.() ?? null;
      if (refusedLaunch) throw new Error(refusedLaunch);
      if (tracked && isTrackedAgentCliToolType(toolTypeHint)) {
        const decision = diskPressureMonitor?.canPerform("cli_launch");
        if (decision && !decision.allowed) {
          // The machine's full disk, not a defect: the person frees space.
          throw markExpected(Object.assign(new Error(decision.message), { code: decision.code }), "environment");
        }
        // A reached spend cap is said in the terminal; the CLI still starts.
        const cliProvider = launchSpendNotice ? providerFromTool(toolTypeHint) : null;
        if (cliProvider && launchSpendNotice) {
          void launchSpendNotice({ provider: cliProvider, laneId: args.laneId })
            .then((text) => {
              if (!text) return;
              // After the process is up and its first screen drawn.
              const timer = setTimeout(() => service.showSessionNotice(sessionId, text), 1_500);
              timer.unref?.();
            })
            .catch((error: unknown) => {
              // The CLI runs either way; only the notice is lost.
              logger.warn("pty.spend_cap_notice_failed", { error: error instanceof Error ? error.message : String(error) });
            });
        }
      }
      if (toolTypeHint === "kimi") {
        // Kimi's native binary runs its commands through Git Bash, so on
        // Windows it cannot start at all without Git for Windows. Failing here
        // with the install link beats a terminal that opens and dies with an
        // unrecognisable shell error.
        const preflight = checkKimiWindowsPrerequisites();
        if (!preflight.ok) throw new Error(preflight.message);
      }
      const requestedStartupCommandRaw = typeof effectiveArgs.startupCommand === "string" ? effectiveArgs.startupCommand.trim() : "";
      let requestedStartupCommand = requestedStartupCommandRaw;
      const launchAssignProvider = tracked && (!existingSession || freshSignInRelaunch)
        ? (isClaudeTrackedCliToolType(toolTypeHint)
          ? "claude" as const
          : isPreassignedSessionIdProvider(toolTypeHint) ? toolTypeHint : null)
        : null;
      let launchAssignedSessionId: string | null = null;
      if (launchAssignProvider) {
        const assignArgs = {
          command: typeof effectiveArgs.command === "string" ? effectiveArgs.command : null,
          startupCommand: requestedStartupCommandRaw,
          commandArgs: Array.isArray(effectiveArgs.args)
            ? effectiveArgs.args.filter((value): value is string => typeof value === "string")
            : [],
        };
        const assigned = launchAssignProvider === "claude"
          ? assignClaudeLaunchSessionId(assignArgs)
          : assignProviderLaunchSessionId({ ...assignArgs, provider: launchAssignProvider });
        launchAssignedSessionId = sanitizeResumeTargetId(assigned.assignedId);
        requestedStartupCommand = assigned.startupCommand;
        effectiveArgs = {
          ...effectiveArgs,
          startupCommand: assigned.startupCommand,
          args: assigned.commandArgs,
        };
      }
      const requestedInitialInput = typeof effectiveArgs.initialInput === "string" ? effectiveArgs.initialInput : "";
      let requestedResumeMetadata = args.resumeMetadata ?? null;
      // A resumed or imported conversation already carries its own title; a title
      // guessed from startup output (a banner, a trust prompt) would replace it.
      const resumesKnownConversation = Boolean(existingSession)
        || Boolean(sanitizeResumeTargetId(args.resumeMetadata?.targetId ?? null));
      if (
        launchAssignedSessionId
        && requestedResumeMetadata
        && requestedResumeMetadata.provider === launchAssignProvider
        && !sanitizeResumeTargetId(requestedResumeMetadata.targetId ?? null)
      ) {
        // The caller described the launch before ADE chose its id (a chat →
        // CLI handoff, an import copy). The id rides the launch argv now, so
        // record it as the target immediately instead of waiting on capture.
        requestedResumeMetadata = { ...requestedResumeMetadata, targetId: launchAssignedSessionId };
      }
      // A relaunch after a sign-in is a new run of the caller's launch: the run
      // that stopped on its signed-out screen made no conversation to resume.
      let initialResumeMetadata = (freshSignInRelaunch ? null : existingSession?.resumeMetadata)
        ?? requestedResumeMetadata
        ?? buildInitialResumeMetadata({
          toolType: toolTypeHint,
          startupCommand: requestedStartupCommand,
        });
      // Passive lineage rides on whichever record the launch resolved, so the
      // command-parsed launch fields (Codex sandbox, Claude permission mode)
      // are kept rather than replaced by a launcher-only record.
      const launchedBySessionId = args.launchedBySessionId?.trim();
      if (launchedBySessionId && initialResumeMetadata && !existingSession && !initialResumeMetadata.launchedBySessionId) {
        initialResumeMetadata = { ...initialResumeMetadata, launchedBySessionId };
      }
      // The model the CLI runs, recorded at create for every CLI: the runtime
      // launch's, else the `--model` its command line names. A caller's
      // metadata or an argv launch (no startup line) left it out, and a Devin
      // row's helper calls fell back to a model the account could not use
      // (live pass 20).
      const launchArgvLine = [
        typeof effectiveArgs.command === "string" ? effectiveArgs.command : "",
        ...(Array.isArray(effectiveArgs.args) ? effectiveArgs.args : []),
      ]
        .filter((part): part is string => typeof part === "string" && part.length > 0)
        .map((part) => (/[\s"]/.test(part) ? `'${part.replace(/'/g, "")}'` : part))
        .join(" ");
      const runtimeLaunchModel = (typeof runtimeCliLaunch?.model === "string" && runtimeCliLaunch.model.trim())
        || parseTrackedCliLaunchConfig(requestedStartupCommand, toolTypeHint)?.model?.trim()
        || parseTrackedCliLaunchConfig(launchArgvLine, toolTypeHint)?.model?.trim()
        || "";
      if (runtimeLaunchModel && initialResumeMetadata && !String(initialResumeMetadata.launch?.model ?? "").trim()) {
        initialResumeMetadata = {
          ...initialResumeMetadata,
          launch: {
            ...initialResumeMetadata.launch,
            model: runtimeLaunchModel,
          },
        };
        if (existingSession) {
          sessionService.updateMeta({ sessionId, resumeMetadata: initialResumeMetadata });
        }
      }
      // The RESOLVED id, not the requested one: if the caller named an account
      // that has since been removed, the launch already fell back to the
      // provider's default, and the resume must land in that same default
      // rather than re-resolving a dead id on every relaunch.
      const runtimeLaunchInstance = runtimeCliLaunch
        ? resolveProviderInstanceForLaunch(String(runtimeCliLaunch.provider), runtimeCliLaunch.instanceId)
        : null;
      const runtimeLaunchPresetId = runtimeCliLaunch?.presetId?.trim() || null;
      const runtimeLaunchCredentialId = runtimeCliLaunch?.credentialId?.trim() || null;
      if ((runtimeLaunchPresetId || runtimeLaunchCredentialId) && initialResumeMetadata) {
        // Mirrored onto both the metadata and its launch config, the same way
        // the account id is, so a reader that holds only one of the two can
        // still bring the terminal back on the same brain.
        initialResumeMetadata = {
          ...initialResumeMetadata,
          ...(runtimeLaunchPresetId ? { presetId: runtimeLaunchPresetId } : {}),
          ...(runtimeLaunchCredentialId ? { credentialId: runtimeLaunchCredentialId } : {}),
          launch: {
            ...initialResumeMetadata.launch,
            ...(runtimeLaunchPresetId ? { presetId: runtimeLaunchPresetId } : {}),
            ...(runtimeLaunchCredentialId ? { credentialId: runtimeLaunchCredentialId } : {}),
          },
        };
        if (existingSession) {
          sessionService.updateMeta({ sessionId, resumeMetadata: initialResumeMetadata });
        }
      }
      if (runtimeLaunchInstance && initialResumeMetadata) {
        initialResumeMetadata = {
          ...initialResumeMetadata,
          instanceId: runtimeLaunchInstance.id,
          launch: {
            ...initialResumeMetadata.launch,
            instanceId: runtimeLaunchInstance.id,
          },
        };
        if (existingSession) {
          sessionService.updateMeta({ sessionId, resumeMetadata: initialResumeMetadata });
        }
      }
      let initialResumeCommand = (freshSignInRelaunch ? null : existingSession?.resumeCommand)
        ?? (requestedResumeMetadata ? buildTrackedCliResumeCommand(requestedResumeMetadata) : defaultResumeCommandForTool(toolTypeHint));
      if (freshSignInRelaunch && existingSession) {
        sessionService.updateMeta({ sessionId, resumeCommand: initialResumeCommand, resumeMetadata: initialResumeMetadata });
      }
      const transcriptPath = tracked
        ? (existingSession?.transcriptPath?.trim() || safeTranscriptPathFor(sessionId))
        : "";
      let startupCommand = requestedStartupCommand.trim();
      const cleanupPaths: string[] = [];
      let piSessionLease: PiSessionLease | null = null;
      let openCodeLease: OpenCodeServerLease | null = null;
      // The session the attached OpenCode TUI runs on DAEX's server; its
      // events there are the terminal's turn state (`openCodeEventTurnSignal`).
      let openCodeTerminalSessionId: string | null = null;
      let piSessionDirForEntry: string | null = null;
      let piLaunchEnvForEntry: NodeJS.ProcessEnv | null = null;
      let piSessionLeaseIsCreation = false;
      let piPreexistingSessionFiles: ReadonlySet<string> = new Set<string>();
      let piPreexistingSessionIds: ReadonlySet<string> = new Set<string>();
      let piForkParentSessionId: string | null = null;

      let transcriptStream: fs.WriteStream | null = null;
      let transcriptBytesWritten = 0;
      let transcriptBaseOffset = 0;
      let transcriptRetainedBytes = 0;
      let transcriptJournalRecovered = false;
      let transcriptWriteDisabled = false;
      let transcriptLastErrorAt = 0;
      // `args.freshRun`, not `freshRun`: a row deleted mid-relaunch is recreated
      // under the same id and transcript path, and must not inherit its old log.
      if (tracked && args.freshRun === true) {
        // A fresh run starts a fresh log, so `app-control logs` shows this run
        // and not the one it replaces. The old run's close work (rollover, stream
        // end, summary) finishes first, so nothing it writes lands in the new log.
        await transcriptDependentWorkBySession.get(sessionId)?.catch(() => {});
        removeShellTranscriptFiles(transcriptPath);
      }
      if (tracked) {
        try {
          fs.mkdirSync(path.dirname(transcriptPath), { recursive: true });
          await restoreInterruptedTranscriptReplacement(transcriptPath);
          await reinflateHistoryFile(transcriptPath);
          try {
            transcriptRetainedBytes = fs.existsSync(transcriptPath) ? fs.statSync(transcriptPath).size : 0;
            const rolloverState = loadTranscriptRolloverStateSync(transcriptPath, transcriptRetainedBytes);
            transcriptBaseOffset = rolloverState.baseOffset;
            transcriptBytesWritten = transcriptBaseOffset + transcriptRetainedBytes;
            transcriptJournalRecovered = rolloverState.recoveredJournal;
          } catch {
            transcriptBytesWritten = 0;
            transcriptBaseOffset = 0;
            transcriptRetainedBytes = 0;
          }
          if (transcriptJournalRecovered) {
            await writeFileAtomicAsync(
              transcriptRolloverStatePath(transcriptPath),
              `${JSON.stringify({
                version: TRANSCRIPT_ROLLOVER_STATE_VERSION,
                baseOffset: transcriptBaseOffset,
                retainedBytes: transcriptRetainedBytes,
              } satisfies TranscriptRolloverState)}\n`,
            );
            await clearCompletedTranscriptRolloverTransaction(transcriptPath);
          }
          if (transcriptBaseOffset > 0 || transcriptJournalRecovered) {
            removeTranscriptRolloverTempFilesSync(transcriptPath);
          }
          transcriptStream = fs.createWriteStream(transcriptPath, { flags: "a" });
          transcriptStream.on("error", (err) => {
            const entry = ptys.get(ptyId);
            if (entry) {
              disableTranscriptWrite(entry, err);
              return;
            }
            const now = Date.now();
            if (now - transcriptLastErrorAt > 10_000) {
              transcriptLastErrorAt = now;
              logger.warn("pty.transcript_write_failed", {
                sessionId,
                code: typeof err === "object" && err != null && "code" in err
                  ? String((err as { code?: unknown }).code ?? "")
                  : null,
                error: err instanceof Error ? err.message : String(err),
              });
            }
            transcriptWriteDisabled = true;
          });
        } catch (err) {
          transcriptWriteDisabled = true;
          transcriptLastErrorAt = Date.now();
          logger.warn("pty.transcript_open_failed", {
            sessionId,
            code: typeof err === "object" && err != null && "code" in err
              ? String((err as { code?: unknown }).code ?? "")
              : null,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (!existingSession) {
        sessionService.create({
          sessionId,
          laneId,
          ptyId,
          tracked,
          title,
          startedAt,
          transcriptPath: tracked ? transcriptPath : "",
          toolType: toolTypeHint,
          resumeCommand: initialResumeCommand,
          resumeMetadata: initialResumeMetadata,
          chatSessionId,
          ownerPid,
          ownerProcessStartedAt,
        });
        // Listed as starting, not ended, until its terminal is registered below.
        launchingSessions.set(sessionId, Date.now());
        setRuntimeState(sessionId, "running");
        if (args.launchedBy === "agent") {
          try {
            sessionService.agentShells.markAgentLaunched(sessionId);
          } catch (error) {
            logger.warn("pty.agent_shell_mark_failed", { sessionId, error: String(error) });
          }
        }

        // Attach any requested Linear issues to the freshly-created session row
        // BEFORE env is built below, so getSessionLinearEnv resolves them and the
        // spawned CLI agent inherits ADE_LINEAR_* (and the lane-mirror link lands
        // now that the terminal row exists). Best-effort: never block the spawn.
        if (Array.isArray(args.linearIssues) && args.linearIssues.length) {
          try {
            laneService.attachLinearIssueToSession?.({
              chatSessionId: sessionId,
              issues: args.linearIssues,
              role: "worked",
              source: "chat_attach",
              includeInPr: true,
              closeOnMerge: false,
              evidence: { chatSessionId: sessionId },
            });
          } catch (error) {
            logger.warn("pty.session_linear_attach_failed", {
              sessionId,
              issueCount: args.linearIssues.length,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }

        // Best-effort head SHA at start; do not block terminal creation.
        Promise.resolve()
          .then(async () => {
            const sha = await computeHeadShaBestEffort(cwd || worktreePath);
            if (sha) sessionService.setHeadShaStart(sessionId, sha);
          })
          .catch(() => {});
      } else if (args.launchedBy !== "agent") {
        // Someone resumed this shell by hand: it is theirs now, so the
        // dead-shell cleanup must not delete it later. A no-op for any shell
        // the cleanup never tracked.
        try {
          sessionService.agentShells.markUserInput(sessionId);
        } catch (error) {
          logger.warn("pty.agent_shell_claim_failed", { sessionId, error: String(error) });
        }
      }

      const requestedDirectCommand = typeof effectiveArgs.command === "string" ? effectiveArgs.command.trim() : "";
      let directCommand = requestedDirectCommand;
      let directArgs = Array.isArray(effectiveArgs.args)
        ? effectiveArgs.args.filter((value): value is string => typeof value === "string")
        : [];

      // A shell a chat or terminal on another machine runs in its work copy
      // here (`pty.create` with `remoteWork`, owned by `remote:<device>:<chat>`
      // or `remote:<device>:terminal`). Its row sits in the primary lane, but
      // the primary lane's ports and host name are not the copy's. The copy is
      // keyed by the whole owner id, as the work copy service keys it.
      const workCopyOwnerId = args.allowExternalCwd && chatSessionId && parseForeignCallerSessionId(chatSessionId)
        ? chatSessionId
        : null;
      const workCopyShell = workCopyOwnerId != null;
      const laneRuntimeEnv = workCopyShell ? {} : (await getLaneRuntimeEnv?.(laneId)) ?? {};
      const sessionLinearEnv = getSessionLinearEnv?.({ sessionId, chatSessionId }) ?? {};
      const explicitNoColor = hasEnvKey(effectiveArgs.env ?? {}, "NO_COLOR") || hasEnvKey(laneRuntimeEnv, "NO_COLOR");
      const explicitForceColor = hasEnvKey(effectiveArgs.env ?? {}, "FORCE_COLOR") || hasEnvKey(laneRuntimeEnv, "FORCE_COLOR");
      // Host-only keys (the brain's ELECTRON_RUN_AS_NODE, its role, its
      // lifecycle keys) never reach a terminal, even when a caller such as App
      // Control passes a copy of process.env. Tracked agent CLIs set their
      // role explicitly below.
      const mergedLaunchEnv: NodeJS.ProcessEnv = {
        ...process.env,
        ...laneRuntimeEnv,
        ...sessionLinearEnv,
        ...(effectiveArgs.env ?? {})
      };
      // A caller's `DAEX_X` is folded into `ADE_X` first, so the host's own
      // values are stripped under either name and every `ADE_X` DAEX sets
      // below (role, session id, socket) wins over a caller's `DAEX_X`; the
      // spawn writes the `DAEX_*` copies back from the final values.
      applyDaexEnvAliases(mergedLaunchEnv);
      const baseLaunchEnv = stripHostRuntimeEnv(mergedLaunchEnv);
      if (explicitNoColor && !explicitForceColor) {
        delete baseLaunchEnv.FORCE_COLOR;
      }
      // Resume launches re-enter create() without args.spawnLineage — recover
      // it from the persisted resume metadata so a resumed spawned CLI keeps
      // its parent env (self-reporting + nested lineage).
      // The row's own lineage, which a CLI with no resume metadata keeps too.
      const persistedParentSessionId = isTrackedAgentCliToolType(toolTypeHint)
        ? existingSession?.orchestrationParentSessionId?.trim()
          || existingSession?.resumeMetadata?.orchestrationParentSessionId?.trim()
          || null
        : null;
      const effectiveSpawnLineage = args.spawnLineage
        ?? (persistedParentSessionId
          ? {
              parentChatSessionId: persistedParentSessionId,
              spawnKind: existingSession?.spawnKind ?? existingSession?.resumeMetadata?.spawnKind ?? null,
            }
          : null);
      const contextLaunchEnv = withAdeTerminalContextEnv(baseLaunchEnv, {
        projectRoot,
        laneId,
        chatSessionId,
        ownerSessionId: isTrackedAgentCliToolType(toolTypeHint) ? sessionId : null,
        spawnLineage: effectiveSpawnLineage,
        workCopy: workCopyOwnerId ? { laneId: remoteWorkLaneIdFor(workCopyOwnerId), path: cwd } : null,
      });
      let launchEnv = withInteractiveTerminalColorEnv(
        getAdeCliAgentEnv?.(contextLaunchEnv) ?? contextLaunchEnv,
        { preserveNoColor: explicitNoColor },
      );
      // The account's GitHub App token for `gh`, only when nothing else signs
      // `gh` in; checked against the environment this shell gets.
      const sessionGithubEnv = await getSessionGithubEnv?.(launchEnv).catch(() => null);
      if (sessionGithubEnv) Object.assign(launchEnv, sessionGithubEnv);
      // ADE renders this PTY, so it names itself rather than the terminal the
      // host happened to start in. A caller or lane that set TERM_PROGRAM keeps
      // it, unless the value is only a copy of the host's (App Control passes
      // its whole environment along).
      withAdeTerminalIdentityEnv(launchEnv, {
        version: appVersion,
        keepTermProgram: setsOwnTermProgram(effectiveArgs.env ?? {}) || setsOwnTermProgram(laneRuntimeEnv),
      });
      if (isTrackedAgentCliToolType(toolTypeHint)) {
        launchEnv.ADE_DEFAULT_ROLE = "agent";
        const activitySocketPath = sessionActivityReportingEnabled !== false
          ? runtimeSocketPath?.trim() || null
          : null;
        if (tracked && activitySocketPath) {
          launchEnv[SESSION_ACTIVITY_SESSION_ID_ENV] = sessionId;
          Object.assign(launchEnv, buildAdeRuntimeSocketEnv(activitySocketPath));
        }
        else delete launchEnv[SESSION_ACTIVITY_SESSION_ID_ENV];
      } else {
        delete launchEnv[SESSION_ACTIVITY_SESSION_ID_ENV];
      }
      // A Muse API key saved in ADE reaches the terminal through env only
      // (never argv). The user's own `META_API_KEY` wins, and a browser
      // sign-in needs nothing here: Muse reads its own auth.json.
      if (toolTypeHint === "muse") {
        const museCredentialId = runtimeLaunchCredentialId
          ?? trackedCliResumeCredentialId(initialResumeMetadata)
          ?? undefined;
        Object.assign(launchEnv, museCredentialEnv(launchEnv, museCredentialId));
      }
      // An Antigravity API key saved in ADE reaches the terminal as it does a
      // chat (env only): the method agy is set to picks the key. A Google
      // login needs nothing, so the shell keeps its own environment.
      if (toolTypeHint === "antigravity") {
        const method = readAntigravitySettings(launchEnv).method;
        if (method === "gemini-api-key" || method === "agent-platform") {
          launchEnv = antigravityCredentialEnv(launchEnv, method);
        }
        // agy reports its turn state over OSC 7501 only after a terminal
        // answers its `ESC ] 7501 ; ?` probe; DAEX's PTY does not, and
        // `AGY_CLI_OSC7501=on` is agy's switch for that case
        // (`antigravityOscTurnSignal`). The person's own value wins.
        if (!launchEnv.AGY_CLI_OSC7501?.trim()) launchEnv.AGY_CLI_OSC7501 = "on";
      }
      // Kimi 2.8 and Pi 1.7 (both pi-tui) report their turn over OSC 7501 once
      // the probe is answered, or always with `PI_PROGRAM_STATUS=1`; the switch
      // keeps a DA1 reply that beats the PTY's probe answer from turning it off
      // (`VENDOR_OSC_TURN_CLIS`). The person's own value wins.
      if ((toolTypeHint === "kimi" || toolTypeHint === "pi") && !launchEnv.PI_PROGRAM_STATUS?.trim()) launchEnv.PI_PROGRAM_STATUS = "1";
      // The account's own prompt cache choice, on the one path every fresh
      // launch and resume takes. A preset or stored credential bills another
      // endpoint, so it gets none.
      if (
        isClaudeTrackedCliToolType(toolTypeHint)
        && !runtimeLaunchPresetId
        && !runtimeLaunchCredentialId
        && !trackedCliResumePresetId(initialResumeMetadata)
        && !trackedCliResumeCredentialId(initialResumeMetadata)
      ) {
        Object.assign(launchEnv, claudeAccountPromptCacheEnv(
          runtimeLaunchInstance?.id ?? trackedCliResumeInstanceId(initialResumeMetadata),
          launchEnv,
        ));
      }
      launchEnv = withResolvedCliLaunchPath(launchEnv, {
        includeInteractiveShell: Boolean(directCommand || startupCommand),
      });
      const shouldBackfillResumeTarget =
        existingSession
        && isTrackedAgentCliToolType(toolTypeHint)
        && !sanitizeResumeTargetId(existingSession.resumeMetadata?.targetId ?? null);
      if (shouldBackfillResumeTarget) {
        const backfilled = await tryBackfillResumeTarget(sessionId, toolTypeHint, "resume-launch", cwd, launchEnv);
        const updatedSession = backfilled ? sessionService.get(sessionId) : null;
        if (updatedSession?.resumeCommand?.trim()) {
          initialResumeCommand = updatedSession.resumeCommand.trim();
          initialResumeMetadata = updatedSession.resumeMetadata ?? initialResumeMetadata;
          startupCommand = initialResumeCommand;
        }
      }
      const claudePluginLaunch = withBundledClaudePlugin(
        directCommand,
        directArgs,
        startupCommand,
        toolTypeHint,
        launchEnv,
      );
      directArgs = claudePluginLaunch.args;
      startupCommand = claudePluginLaunch.startupCommand;
      // This machine's Claude choices, on every Claude terminal DAEX starts.
      if (isClaudeTrackedCliToolType(toolTypeHint)) {
        const machineLaunch = withClaudeMachineLaunchSettings(
          directCommand,
          directArgs,
          startupCommand,
          launchEnv.ADE_CLI_PATH?.trim() || null,
        );
        directArgs = machineLaunch.args;
        startupCommand = machineLaunch.startupCommand;
      }
      // Claude says when its turn starts, ends and waits on the person through
      // hooks that report to this runtime (cliTurnSignals.ts).
      if (tracked && isClaudeTrackedCliToolType(toolTypeHint)) {
        const hookSocketPath = runtimeSocketPath?.trim() || null;
        const hookLaunch = withClaudeTurnHooks(directCommand, directArgs, startupCommand, {
          cliPath: launchEnv.ADE_CLI_PATH?.trim() || null,
          socketPath: hookSocketPath,
          sessionId,
        });
        if (hookLaunch && hookSocketPath) {
          directArgs = hookLaunch.args;
          startupCommand = hookLaunch.startupCommand;
          launchEnv[CLI_TURN_HOOK_SOCKET_ENV] = hookSocketPath;
          launchEnv[CLI_TURN_HOOK_TOKEN_ENV] = randomUUID();
        } else {
          delete launchEnv[CLI_TURN_HOOK_SOCKET_ENV];
          delete launchEnv[CLI_TURN_HOOK_TOKEN_ENV];
        }
      } else {
        delete launchEnv[CLI_TURN_HOOK_SOCKET_ENV];
        delete launchEnv[CLI_TURN_HOOK_TOKEN_ENV];
      }
      // Stamp a per-launch ownership nonce Codex echoes into its rollout, so
      // thread capture never has to infer ownership from prompt text alone. An
      // explicitly configured override wins: the caller's identity choice is
      // not ADE's to overwrite, capture just falls back to the text needle.
      let codexLaunchOriginator: string | null = null;
      if (
        (toolTypeHint === "codex" || toolTypeHint === "codex-orchestrated")
        && !hasEnvKey(args.env ?? {}, CODEX_ORIGINATOR_OVERRIDE_ENV)
        && !hasEnvKey(laneRuntimeEnv, CODEX_ORIGINATOR_OVERRIDE_ENV)
      ) {
        codexLaunchOriginator = newCodexLaunchOriginator();
        launchEnv[CODEX_ORIGINATOR_OVERRIDE_ENV] = codexLaunchOriginator;
      }

      let pty: IPty;
      let selectedShell: ShellSpec | null = null;
      const useLoginInteractiveShell = toolTypeHint === "shell" && !directCommand && !startupCommand;
      let shellMode: WindowsShellLaunchMode = "interactive";
      if (directCommand || startupCommand) shellMode = "clean";
      else if (useLoginInteractiveShell) shellMode = "login";
      let shellCandidates = resolveShellCandidates(shellMode);
      // The machine's chosen shell applies to a shell the user opens with
      // nothing to run. Commands, startup lines, agent CLIs and App Control's
      // agent shells keep Automatic: their lines are written for it.
      if (useLoginInteractiveShell && args.launchedBy !== "agent") {
        const preferred = await resolvePreferredShellSpec(shellMode, { ptyId, sessionId });
        if (preferred) {
          const preferredKey = pathKey(preferred.file);
          shellCandidates = [preferred, ...shellCandidates.filter((shell) => pathKey(shell.file) !== preferredKey)];
        }
      }
      // Linux opens this shell without `-l` (loginShellSpec), so its login PATH
      // comes from the probe above, which ran `$SHELL`. A saved shell other
      // than `$SHELL` (zsh picked, SHELL=/bin/bash) adds its own login PATH
      // (~/.zprofile), behind ADE's entries.
      const chosenShell = shellCandidates[0]?.file;
      if (
        process.platform === "linux"
        && useLoginInteractiveShell
        && chosenShell
        && pathKey(chosenShell) !== pathKey(launchEnv.SHELL?.trim() || "/bin/sh")
      ) {
        setPathEnvValue(launchEnv, getPathEnvValue(withResolvedCliLaunchPath({ ...launchEnv, SHELL: chosenShell })) ?? "");
      }
      let launchedDirectCommand = false;
      // Set when the launch names a provider CLI: its pinned copy runs, and a
      // caller's per-shell Windows lines (bare words) no longer apply.
      let pinnedCliApplied = false;
      // The secret of this Copilot launch's HTTP turn hooks, when it got them.
      let copilotHookToken: string | null = null;
      let pendingPinnedLaunch: {
        provider: PinnedCliProvider;
        label: string;
        done: Promise<void>;
        parts: ProviderLaunchParts;
        /** ADE's copy is downloading; false when only the sign-in holds the launch. */
        download: boolean;
        /** The launch waits for this provider's sign-in first (`cliSignInGate.ts`). */
        signInHold: TerminalResumeProvider | null;
      } | null = null;
      try {
        const piResumeTargetId = initialResumeMetadata?.provider === "pi"
          && initialResumeMetadata.targetKind === "session"
          ? sanitizeResumeTargetId(initialResumeMetadata.targetId ?? null)
          : null;
        if (toolTypeHint === "pi") {
          const piOwnershipCommands = [
            initialResumeCommand,
            startupCommand,
            directCommand,
            directArgs.join(" "),
          ].filter((value): value is string => Boolean(value));
          const isForkLaunch = piOwnershipCommands.some((command) => /(?:^|\s)--fork(?:=|\s|$)/iu.test(command));
          const isContinueLaunch = PI_CONTINUATION_FLAG_RE.test(initialResumeCommand ?? "")
            || PI_CONTINUATION_FLAG_RE.test(startupCommand);
          const piSessionDir = piSessionRootForEnvironment(launchEnv);
          piSessionDirForEntry = piSessionDir;
          piLaunchEnvForEntry = launchEnv;
          // The synthetic creation lease is the first file in this directory;
          // create the user-selected Pi session root before publishing it.
          fs.mkdirSync(piSessionDir, { recursive: true });
          if (isForkLaunch) {
            piForkParentSessionId = piForkParentIdFromCommand(piOwnershipCommands.join(" ")) ?? piResumeTargetId;
          }
          // Snapshot valid native headers before Pi starts. A recent file that
          // predates this PTY is not a candidate for the creation lease, even
          // if its timestamp is closest to ADE's launch time.
          const preexistingPiSessions = listPiSessionFilesForCwd({
            cwd,
            sessionRoot: piSessionDir,
            env: launchEnv,
          });
          piPreexistingSessionFiles = new Set(preexistingPiSessions.map((session) => session.filePath));
          piPreexistingSessionIds = new Set(preexistingPiSessions.map((session) => session.id));
          const piResumeFile = piResumeTargetId && !isForkLaunch
            ? resolvePiSessionFile({
                cwd,
                sessionId: piResumeTargetId,
                sessionRoot: piSessionDir,
                env: launchEnv,
              })
            : null;
          // A stored pointer at a session older than the terminal itself is
          // one ADE mis-assigned earlier — it cannot be this terminal's, since
          // a terminal creates its own session. Drop it and start fresh rather
          // than reopening a stranger's transcript on every relaunch.
          // Only ADE-inferred pointers are second-guessed. An imported session
          // is old by definition — the user picked it — so applying the
          // "older than the terminal" heuristic there would silently swap
          // their transcript for a blank one.
          const piResumeTargetWasChosenByUser = Boolean(initialResumeMetadata?.importedFrom);
          const piResumeTargetIsPlausible = piResumeFile !== null
            && (piResumeTargetWasChosenByUser || piSessionCouldBelongToTerminal({
              sessionFile: piResumeFile,
              terminalStartedAt: sessionService.get(sessionId)?.startedAt ?? null,
              // Matches the adoption window ADE itself uses when assigning a
              // session, so a target ADE just recorded is never rejected here.
              graceMs: 10 * 60_000,
            }));
          if (piResumeFile && !piResumeTargetIsPlausible) {
            logger.warn("pty.pi_resume_target_discarded", {
              sessionId,
              ptyId,
              piSessionId: piResumeTargetId ?? "",
              sessionFile: piResumeFile,
            });
            initialResumeCommand = null;
            // Rebuilt with no target rather than reduced to a bare `pi`. This
            // string is what gets typed when the direct spawn falls back to a
            // shell, so hardcoding the binary dropped the model, thinking and
            // tool flags that the argv path keeps — the two renderings are
            // meant to be the same launch.
            startupCommand = buildTrackedCliResumeLaunchCommand(
              {
                provider: "pi",
                targetKind: "session",
                targetId: null,
                launch: initialResumeMetadata?.launch ?? {},
              },
              {},
              { platform: "linux" },
            ).startupCommand;
            if (directCommand && isPiExecutableCommand(directCommand)) {
              directArgs = stripPiContinuationArgs(directArgs);
            }
            // The metadata has to go too: setResumeCommand(null) re-derives the
            // command from the stored resumeMetadata, which still holds the
            // bad target — so clearing only the command is a no-op.
            sessionService.updateMeta({ sessionId, resumeCommand: null, resumeMetadata: null });
            initialResumeMetadata = null;
          }
          if (piResumeFile && piResumeTargetIsPlausible) {
            piSessionLease = acquirePiSessionLease({
              sessionFile: piResumeFile,
              owner: "cli",
              ownerId: ptyId,
              ...piLeaseIdentity,
            });
            recordPiSessionOwner({ sessionFile: piResumeFile, owner: "cli", ownerSessionId: sessionId });
          } else if (piResumeTargetId && !isForkLaunch && !piResumeFile) {
            throw new Error(`Pi session '${piResumeTargetId}' was not found in the selected working directory.`);
          } else if (isContinueLaunch && !isForkLaunch) {
            // Resolve --continue/-c/-r before spawning whenever Pi already has
            // a concrete latest session. This removes the window where Pi can
            // begin writing that JSONL before ADE has upgraded its synthetic
            // directory lease to the adjacent session lease.
            const latest = await resolvePiSessionIdFromStorage({ cwd, env: launchEnv, terminalSessionId: sessionId });
            if (latest) {
              const piSessionFile = resolvePiSessionFile({
                cwd,
                sessionId: latest.id,
                sessionFile: latest.filePath,
                sessionRoot: piSessionDir,
                env: launchEnv,
              });
              if (!piSessionFile) {
                throw new Error(repositoryOverridesPiSessionDir(cwd)
                  ? `This repository's .pi/settings.json redirects Pi's session directory. ${BRAND.NAME} does not follow a checkout's setting, so it cannot track this session. Remove it, or set PI_CODING_AGENT_SESSION_DIR for your profile instead.`
                  : `Pi's most recent session for this directory (${latest.id}) could not be verified in ${piSessionDir}.`);
              }
              piSessionLease = acquirePiSessionLease({
                sessionFile: piSessionFile,
                owner: "cli",
                ownerId: ptyId,
                ...piLeaseIdentity,
              });
              recordPiSessionOwner({ sessionFile: piSessionFile, owner: "cli", ownerSessionId: sessionId });
              const piResumeCommand = `pi --session ${latest.id}`;
              initialResumeCommand = piResumeCommand;
              startupCommand = piResumeCommand;
              sessionService.setResumeCommand(sessionId, piResumeCommand);
              if (directCommand && isPiExecutableCommand(directCommand)) {
                directArgs = directArgs.filter((arg) => !/^(?:--continue|-c|-r)$/iu.test(arg));
                directArgs.push("--session", latest.id);
              }
            } else {
              piSessionLeaseIsCreation = true;
              piSessionLease = acquirePiSessionLease({
                sessionFile: piSessionCreationLeaseTarget(piSessionDir, cwd),
                owner: "cli",
                ownerId: ptyId,
                ...piLeaseIdentity,
              });
            }
          } else {
            // Fresh, --continue, and --fork launches do not know the native
            // JSONL path until Pi writes it. Hold a directory creation lease
            // for the entire PTY lifetime so two ADE launches cannot both
            // target the implicit "most recent" session at once.
            const creationTarget = piSessionCreationLeaseTarget(piSessionDir, cwd);
            piSessionLease = acquirePiSessionLease({
              sessionFile: creationTarget,
              owner: "cli",
              ownerId: ptyId,
              ...piLeaseIdentity,
            });
            piSessionLeaseIsCreation = true;
          }
          launchEnv.ADE_PI_SESSION_LEASE_PATH = piSessionLease.lockPath;
        }
        // Which pinned CLI this launch runs, decided now that resume backfill
        // and Pi's session work have settled the launch. OpenCode's TUI
        // attaches to ADE's server, which needs the binary before the PTY
        // exists, so its download is awaited here; every other CLI downloads
        // behind a terminal that says so.
        const pinnedCliProvider = pinnedCliProviderForLaunch(toolTypeHint, { directCommand, directArgs, startupCommand });
        let pinnedCliState = pinnedCliProvider ? pinnedProviderCliState(pinnedCliProvider) : null;
        if (pinnedCliProvider) Object.assign(launchEnv, pinnedCliEnv(pinnedCliProvider));
        if (pinnedCliProvider === "opencode" && pinnedCliState?.kind === "downloading") {
          pinnedCliState = { kind: "ready", cli: await requirePinnedProviderCli("opencode") };
        }
        if (pinnedCliState?.kind === "blocked") throw new Error(pinnedCliState.message);
        // Applied here, not earlier, because `startupCommand` is still being
        // rewritten above this point — resume-target backfill in particular
        // replaces it wholesale with the session's persisted `resumeCommand`.
        // Attaching rewrites the final command to point at ADE's server.
        if (isOpenCodeToolType(toolTypeHint)) {
          const openCodePermissionMode = args.runtimeCliLaunch?.permissionMode
            ?? initialResumeMetadata?.launch?.permissionMode
            ?? existingSession?.resumeMetadata?.launch?.permissionMode
            ?? null;
          const sessionActivityGuidance = tracked
            && sessionActivityReportingEnabled !== false
            && runtimeSocketPath?.trim()
            && launchEnv.ADE_CLI_PATH?.trim()
            ? buildTrackedCliSessionActivityGuidance({
                provider: "opencode",
                permissionMode: openCodePermissionMode,
              })
            : null;
          const attached = await attachOpenCodeTerminal({
            directCommand: directCommand || null,
            directArgs,
            startupCommand,
            env: launchEnv,
            cwd,
            laneWorktreePath: worktreePath,
            permissionMode: openCodePermissionMode,
            model: args.runtimeCliLaunch?.model?.trim() || initialResumeMetadata?.launch?.model?.trim() || null,
            reasoningEffort: args.runtimeCliLaunch?.reasoningEffort?.trim()
              || initialResumeMetadata?.launch?.reasoningEffort?.trim()
              || null,
            sessionActivityGuidance,
            projectConfig: projectConfigService?.get().effective ?? {},
            // The registry's servers: a set of its own means a server profile of
            // its own, so the shared server's sessions keep their tools.
            mcpServers: cwd ? openCodeTerminalMcpServers({ cwd, projectRoot }) : null,
            ownerId: ptyId,
            logger,
          });
          if (attached) {
            openCodeLease = attached.lease;
            openCodeTerminalSessionId = attached.sessionId;
            directArgs = attached.directArgs;
            startupCommand = attached.startupCommand;
            launchEnv = attached.env;
            // ADE created or chose the session, so the resume target is known
            // now rather than inferred from storage after the fact.
            if (tracked && sanitizeResumeTargetId(initialResumeMetadata?.targetId ?? null) !== attached.sessionId) {
              sessionService.setResumeCommand(sessionId, `opencode --session ${attached.sessionId}`);
              const updated = sessionService.get(sessionId);
              initialResumeCommand = updated?.resumeCommand ?? initialResumeCommand;
              initialResumeMetadata = updated?.resumeMetadata ?? initialResumeMetadata;
            }
          }
        }
        // Folder trust (cliFolderTrust.ts): a DAEX lane never opens on a
        // "trust this folder?" prompt. On this machine, which owns the lane:
        // the vendor's trust entry for this launch's own config home, and the
        // per-run flags, added to the bare launch so a fresh start, a resume
        // and a typed fallback line all carry them. Never blocks the spawn.
        const trustProvider = isTrackedAgentCliToolType(toolTypeHint) ? providerFromTool(toolTypeHint) : null;
        const trustLaneRoot = workCopyShell ? cwd : worktreePath;
        if (trustProvider && trustLaneRoot) {
          try {
            const { launchArgs } = ensureCliFolderTrust({
              provider: trustProvider,
              laneRoot: trustLaneRoot,
              projectRoot,
              cwd,
              env: launchEnv,
              logger,
            });
            const trustBinaries = pinnedCliProvider ? pinnedCliBinaries(pinnedCliProvider) : [];
            if (launchArgs.length && trustBinaries.length) {
              ({ directCommand, directArgs, startupCommand } = withCliFolderTrustArgs(
                { directCommand, directArgs, startupCommand },
                trustBinaries,
                launchArgs,
              ));
            }
          } catch (error) {
            logger.warn("pty.cli_folder_trust_failed", {
              sessionId,
              provider: trustProvider,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        // DAEX's bundled skills through the CLI's own skill loading
        // (cliNativeSkills.ts), from this machine's skill roots: flags after
        // the bare command word like the trust flags, or the launch env.
        if (isCliNativeSkillProvider(trustProvider) && trustLaneRoot && pinnedCliProvider) {
          try {
            const skillBinaries = pinnedCliBinaries(pinnedCliProvider);
            const providerArgs = [
              ...(skillBinaries.some((binary) => isProviderBinaryCommand(directCommand, binary)) ? directArgs : []),
              ...skillBinaries.flatMap((binary) => [
                ...(providerInvocationInCommandLine(directArgs[shellCommandLineArgIndex(directArgs)] ?? "", binary)?.providerArgs ?? []),
                ...(providerInvocationInCommandLine(startupCommand, binary)?.providerArgs ?? []),
              ]),
            ];
            const skills = cliNativeSkillLaunch({
              provider: trustProvider,
              env: launchEnv,
              cwd,
              laneWorktreePath: trustLaneRoot,
              projectRoot,
              providerArgs,
            });
            if (skills.args.length) {
              ({ directCommand, directArgs, startupCommand } = withCliFolderTrustArgs(
                { directCommand, directArgs, startupCommand },
                skillBinaries,
                skills.args,
                missingCliFlagValueArgs,
              ));
            }
            Object.assign(launchEnv, skills.env);
            logger.info("pty.cli_skill_delivery", {
              sessionId,
              provider: trustProvider,
              mechanism: skills.mechanism,
              rootCount: skills.rootCount,
              delivered: skills.delivered,
              ...(skills.reason ? { reason: skills.reason } : {}),
            });
          } catch (error) {
            logger.warn("pty.cli_skill_delivery_failed", {
              sessionId,
              provider: trustProvider,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        // Copilot says when its turn starts, ends and waits on the person
        // through hooks: a per-terminal plugin (`--plugin-dir`) whose HTTP
        // hooks post to this runtime's loopback listener (cliHookHttpServer.ts).
        // Copilot keeps a loopback or plain-http hook off unless these are set;
        // the person's own values win.
        if (tracked && trustProvider === "copilot" && pinnedCliProvider) {
          try {
            const token = randomUUID();
            const pluginDir = writeCopilotTurnHookPlugin({ baseUrl: await cliHookHttp.baseUrl(), sessionId, token });
            ({ directCommand, directArgs, startupCommand } = withCliFolderTrustArgs(
              { directCommand, directArgs, startupCommand },
              pinnedCliBinaries(pinnedCliProvider),
              ["--plugin-dir", pluginDir],
              missingCliFlagValueArgs,
            ));
            if (!launchEnv.COPILOT_HOOK_ALLOW_LOCALHOST?.trim()) launchEnv.COPILOT_HOOK_ALLOW_LOCALHOST = "1";
            if (!launchEnv.COPILOT_HOOK_ALLOW_HTTP_AUTH_HOOKS?.trim()) launchEnv.COPILOT_HOOK_ALLOW_HTTP_AUTH_HOOKS = "1";
            copilotHookToken = token;
          } catch (error) {
            logger.warn("pty.copilot_turn_hooks_failed", {
              sessionId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        // Codex hands its reply's text to a Stop hook DAEX adds as `-c`
        // overrides, trusted in the same layer (cliTurnSignals.ts). It reports
        // through `ade` with this launch's token, after the turn; the turn
        // state stays on OSC 7501. No `ade` or runtime endpoint: no hook, and
        // the row keeps the prompt's line.
        if (tracked && trustProvider === "codex" && pinnedCliProvider) {
          const hookSocketPath = runtimeSocketPath?.trim() || null;
          const cliPath = launchEnv.ADE_CLI_PATH?.trim() || null;
          if (hookSocketPath && cliPath && path.isAbsolute(cliPath)) {
            const command = codexReplyHookCommand(cliPath, sessionId, process.platform);
            const trustedHash = `sha256:${createHash("sha256").update(codexHookTrustPreimage(command)).digest("hex")}`;
            ({ directCommand, directArgs, startupCommand } = withCliFolderTrustArgs(
              { directCommand, directArgs, startupCommand },
              pinnedCliBinaries(pinnedCliProvider),
              buildCodexReplyHookConfigArgs({ command, trustedHash, platform: process.platform, systemDrive: process.env.SystemDrive }),
              missingCliFlagValueArgs,
            ));
            launchEnv[CLI_TURN_HOOK_SOCKET_ENV] = hookSocketPath;
            launchEnv[CLI_TURN_HOOK_TOKEN_ENV] = randomUUID();
          }
        }
        // DAEX's guidance rides Codex's developer instructions; the person's
        // own ones from the config this launch reads stay in front of it.
        if (tracked && trustProvider === "codex") {
          try {
            directArgs = withCodexDeveloperInstructions(directArgs, launchEnv);
          } catch (error) {
            logger.warn("pty.codex_developer_instructions_failed", {
              sessionId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        // DAEX's guidance for a Copilot terminal, out of view: a private
        // instructions file Copilot reads from `COPILOT_CUSTOM_INSTRUCTIONS_DIRS`
        // (cliLaunch.ts `customInstructions`). A resume reuses the file its
        // first launch wrote. The person's own directories stay in the list.
        if (tracked && trustProvider === "copilot") {
          try {
            const guidance = effectiveArgs.customInstructions?.trim();
            const instructionsDir = guidance
              ? writeCopilotCustomInstructions({ sessionId, text: guidance })
              : reuseCopilotCustomInstructions(sessionId);
            if (instructionsDir) {
              const existing = launchEnv.COPILOT_CUSTOM_INSTRUCTIONS_DIRS?.trim();
              launchEnv.COPILOT_CUSTOM_INSTRUCTIONS_DIRS = existing && !existing.split(",").includes(instructionsDir)
                ? `${existing},${instructionsDir}`
                : instructionsDir;
            }
          } catch (error) {
            logger.warn("pty.copilot_custom_instructions_failed", {
              sessionId,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        // The MCP registry's servers for CLIs that take them only through a
        // file (trackedCliUserMcp.ts): Pi's `--extension` that registers them,
        // Droid's `--settings` overlay (the launch line copies DAEX's file in
        // place of the one it would write). Both are private DAEX files, so
        // the command line names only a path, never a server's secrets.
        // Antigravity's TUI takes no MCP flag: the registry's web servers go in
        // the lane's own `.agents/mcp_config.json`, which agy reads at start
        // (add-only, no secret written, kept out of Git).
        if (trustProvider === "antigravity" && pinnedCliProvider && cwd) {
          const synced = await syncAntigravityTerminalMcp({ cwd, projectRoot });
          if (synced?.secret.length || synced?.leftAlone) {
            logger.info("pty.antigravity_workspace_mcp_partial", {
              sessionId,
              secretServers: synced.secret.length,
              leftAlone: synced.leftAlone,
            });
          }
        }
        // Kimi, Grok and Devin take no MCP flag either: the registry's servers
        // that need no secret go in each CLI's own project MCP file here
        // (laneMcpConfigFile.ts), the same add-only rules as Antigravity's.
        if ((trustProvider === "kimi" || trustProvider === "grok" || trustProvider === "devin") && pinnedCliProvider && cwd) {
          const synced = await syncLaneTerminalMcp({ provider: trustProvider, cwd, projectRoot });
          if (synced?.secret.length || synced?.leftAlone) {
            logger.info("pty.lane_mcp_partial", {
              sessionId,
              provider: trustProvider,
              secretServers: synced.secret.length,
              leftAlone: synced.leftAlone,
            });
          }
        }
        // Cursor: a private per-terminal plugin (`--plugin-dir`) whose
        // `.mcp.json` names the registry's servers, every value as `${env:…}`
        // with the values in this launch's env (trackedCliUserMcp.ts).
        if (trustProvider === "cursor" && pinnedCliProvider && cwd) {
          try {
            const plugin = writeCursorMcpPlugin({ sessionId, cwd, projectRoot });
            if (plugin) {
              ({ directCommand, directArgs, startupCommand } = withCliFolderTrustArgs(
                { directCommand, directArgs, startupCommand },
                pinnedCliBinaries(pinnedCliProvider),
                ["--plugin-dir", plugin.pluginDir],
                missingCliFlagValueArgs,
              ));
              Object.assign(launchEnv, plugin.env);
            }
          } catch (error) {
            logger.warn("pty.cli_mcp_delivery_failed", {
              sessionId,
              provider: trustProvider,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        if ((trustProvider === "pi" || trustProvider === "droid") && pinnedCliProvider && cwd) {
          try {
            if (trustProvider === "pi") {
              const extension = writePiMcpExtension({ cwd, projectRoot });
              if (extension) {
                ({ directCommand, directArgs, startupCommand } = withCliFolderTrustArgs(
                  { directCommand, directArgs, startupCommand },
                  pinnedCliBinaries(pinnedCliProvider),
                  ["--extension", extension],
                  missingCliFlagValueArgs,
                ));
              }
            } else {
              const lineIndex = shellCommandLineArgIndex(directArgs);
              const fromArgs = lineIndex >= 0 ? droidLaunchLineSettings(directArgs[lineIndex]!) : null;
              const fromStartup = droidLaunchLineSettings(startupCommand);
              const launchSettings = fromArgs ?? fromStartup;
              const file = launchSettings
                ? writeDroidLaunchSettingsWithMcp({ settings: launchSettings.settings, cwd, projectRoot })
                : null;
              if (file) {
                if (fromArgs) {
                  directArgs = directArgs.slice();
                  directArgs[lineIndex] = fromArgs.copyingFrom(file);
                }
                if (fromStartup) startupCommand = fromStartup.copyingFrom(file);
              }
            }
          } catch (error) {
            logger.warn("pty.cli_mcp_delivery_failed", {
              sessionId,
              provider: trustProvider,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        // The provider word becomes ADE's pinned copy last, after every step
        // above has read and rewritten the launch in its bare form (resume
        // flags, `--plugin-dir`, preassigned session ids, OpenCode's attach).
        // Nothing swapped is persisted: resume commands stay bare words.
        //
        // The sign-in gate (cliSignInGate.ts) reads this machine's saved
        // sign-in for the launch's own env first. Signed out: the CLI does not
        // start; a clean shell opens behind the sign-in card, and the launch is
        // typed once the person signs in or picks Open anyway. A launch that
        // brings its own sign-in (a preset, a key, a route home) is not read.
        const gateProvider = tracked && !signInRelaunch && pinnedCliProvider && isTrackedAgentCliToolType(toolTypeHint)
          ? providerFromTool(toolTypeHint)
          : null;
        const launchBringsOwnSignIn = Boolean(
          runtimeLaunchPresetId
          || runtimeLaunchCredentialId
          || initialResumeMetadata?.launch?.presetId?.trim()
          || initialResumeMetadata?.launch?.credentialId?.trim()
          || initialResumeMetadata?.launch?.routeHomeId?.trim(),
        );
        const launchSignIn = gateProvider && !launchBringsOwnSignIn
          ? await readCliLaunchSignIn(gateProvider, gateProvider === "claude" ? withClaudePassEnv(launchEnv) : launchEnv, { projectRoot })
          : null;
        const signInHoldProvider = launchSignIn === "signed-out" ? gateProvider : null;
        if (signInHoldProvider && effectiveArgs.awaitInitialInput) {
          // Nobody may be at this screen to sign in: say so instead of waiting.
          throw new AdeExpectedError(
            `${LAUNCH_PROFILE_TITLE[signInHoldProvider] ?? signInHoldProvider} isn't signed in on this machine. Sign in to it there, then start it again.`,
            "user",
          );
        }
        const signInHoldParts = signInHoldProvider
          && pinnedCliState?.kind === "ready"
          && pinnedLaunchShellLine({ directCommand, directArgs, startupCommand }, pinnedCliState.cli)
          ? { directCommand, directArgs, startupCommand }
          : null;
        if (signInHoldProvider) logger.info("pty.cli_launch_signed_out", { sessionId, provider: signInHoldProvider, held: Boolean(signInHoldParts) || pinnedCliState?.kind === "downloading" });
        if (pinnedCliProvider && pinnedCliState?.kind === "ready" && signInHoldParts) {
          pendingPinnedLaunch = {
            provider: pinnedCliProvider,
            label: LAUNCH_PROFILE_TITLE[signInHoldProvider!] ?? pinnedCliProvider,
            done: Promise.resolve(),
            parts: signInHoldParts,
            download: false,
            signInHold: signInHoldProvider,
          };
          directCommand = "";
          startupCommand = "";
          pinnedCliApplied = true;
        } else if (pinnedCliProvider && pinnedCliState?.kind === "ready") {
          ({ directCommand, directArgs, startupCommand } = withPinnedProviderCli(
            { directCommand, directArgs, startupCommand },
            pinnedCliState.cli,
          ));
          pinnedCliApplied = true;
        } else if (pinnedCliProvider && pinnedCliState?.kind === "downloading") {
          const parts = { directCommand, directArgs, startupCommand };
          const probeCli: PinnedProviderCli = { provider: pinnedCliProvider, command: PROBE_ENTRY, leadingArgs: [], env: {} };
          if (!pinnedLaunchShellLine(parts, probeCli)) {
            throw new Error(`${BRAND.NAME} is downloading ${pinnedCliState.label} for this machine. Open this terminal again when it finishes.`);
          }
          // Nothing runs until ADE's copy lands: a clean shell opens with the
          // download's line, and the launch is typed into it afterwards.
          pendingPinnedLaunch = {
            provider: pinnedCliProvider,
            label: pinnedCliState.label,
            done: pinnedCliState.done,
            parts,
            download: true,
            signInHold: signInHoldProvider,
          };
          directCommand = "";
          startupCommand = "";
          pinnedCliApplied = true;
        }
        const spawnHelperRepair = ensureNodePtySpawnHelperExecutable();
        if (spawnHelperRepair.status === "chmod_applied") {
          logger.info("pty.spawn_helper_chmod_applied", { path: spawnHelperRepair.path });
        } else if (spawnHelperRepair.status === "failed") {
          logger.warn("pty.spawn_helper_chmod_failed", {
            path: spawnHelperRepair.path ?? "",
            err: spawnHelperRepair.error,
          });
        }
        const ptyLib = loadPty();
        // A Claude CLI on a Claude pass account gets the pass here, at the
        // spawn: never in `launchEnv`, which a tracked command can carry. The
        // Copilot CLI on a cloud computer gets the account's Copilot token the same way.
        const claudePassEnv = isClaudeTrackedCliToolType(toolTypeHint) ? withClaudePassEnv(launchEnv) : null;
        // Claude CLI as root: the person allowed Full access for agents on this
        // machine (`claudeRootFullAccess.ts`), so Claude is told it runs in a sandbox.
        const claudeSpawnEnv = claudePassEnv && claudeRootRuleApplies(claudePassEnv) && rootFullAccessAllowed()
          ? { ...claudePassEnv, IS_SANDBOX: "1" }
          : claudePassEnv;
        const spawnEnv = claudeSpawnEnv
          ?? (toolTypeHint === "copilot" ? withCopilotCarriedEnv(launchEnv) : launchEnv);
        const opts: IWindowsPtyForkOptions = {
          name: "xterm-256color",
          cols,
          rows,
          cwd,
          // Every ADE_X the terminal gets also as DAEX_X (envAliases.ts).
          env: withDaexEnvAliases({ ...spawnEnv }),
        };
        let lastErr: unknown = null;
        let created: IPty | null = null;
        if (directCommand) {
          // Windows cannot start a command line past its limit, and conpty
          // does not say so: the spawn hangs, then the fallback below would
          // type the same line into a shell. Refused here, with the reason.
          const invocation = resolveCliSpawnInvocation(directCommand, directArgs, launchEnv);
          const ptyArgs = invocation.windowsVerbatimArguments
            ? invocation.args.join(" ")
            : invocation.args;
          if (process.platform === "win32") {
            const tooLong = windowsCommandLineOverLimitMessage(invocation.command, ptyArgs);
            if (tooLong) throw new AdeExpectedError(tooLong, "user");
          }
          try {
            created = await spawnPtyWhenReady(() => ptyLib.spawn(invocation.command, ptyArgs, opts));
            launchedDirectCommand = true;
          } catch (err) {
            lastErr = err;
            const shellFallbackCmd = buildDirectCommandShellFallback(directCommand, directArgs);
            if (shellFallbackCmd) startupCommand ||= shellFallbackCmd;
          }
        }
        if (!created && (!directCommand || startupCommand)) {
          for (const shell of shellCandidates) {
            try {
              created = await spawnPtyWhenReady(() => ptyLib.spawn(shell.file, shell.args, {
                ...opts,
                env: shell.env ? { ...opts.env, ...shell.env } : opts.env,
              }));
              selectedShell = shell;
              launchedDirectCommand = false;
              break;
            } catch (err) {
              lastErr = err;
              logger.warn("pty.spawn_retry", {
                ptyId,
                sessionId,
                shell: shell.file,
                cwd,
                toolType: toolTypeHint,
                startupCommandPresent: Boolean(startupCommand),
                envShell: process.env.SHELL ?? "",
                envPath: process.env.PATH ?? "",
                resourcesPath: process.resourcesPath ?? "",
                err: String(err),
              });
            }
          }
        }
        if (!created) {
          throw lastErr ?? new Error("Unable to spawn terminal shell.");
        }
        pty = created;
        // ADE's copy of the CLI stays on disk while the terminal runs it.
        if (pinnedCliState?.kind === "ready") {
          created.onExit(holdToolInstalls([pinnedCliState.cli.command, pinnedCliState.cli.leadingArgs[0]]));
        }
      } catch (err) {
        logger.error("pty.spawn_failed", {
          ptyId,
          sessionId,
          cwd,
          toolType: toolTypeHint,
          startupCommandPresent: Boolean(startupCommand),
          command: directCommand || null,
          args: directArgs,
          selectedShell: selectedShell?.file ?? null,
          shellCandidates: shellCandidates.map((shell) => shell.file),
          envShell: process.env.SHELL ?? "",
          envPath: process.env.PATH ?? "",
          resourcesPath: process.resourcesPath ?? "",
          // The Error itself, so `logBridge` lifts it into the Sentry event and
          // the issue groups by the real failure; `errorText` keeps the
          // sentence on disk, which `JSON.stringify` writes an Error without.
          error: err,
          errorText: String(err),
        });
        piSessionLease?.release();
        piSessionLease = null;
        openCodeLease?.release();
        openCodeLease = null;
        piSessionDirForEntry = null;
        piLaunchEnvForEntry = null;
        piSessionLeaseIsCreation = false;
        for (const cleanupPath of cleanupPaths) {
          try {
            fs.unlinkSync(cleanupPath);
          } catch {
            // best effort
          }
        }
        try {
          await endTranscriptStream(transcriptStream);
        } catch {
          // ignore
        }
        if (existingSession) throw err;
        launchingSessions.delete(sessionId);
        sessionService.end({ sessionId, endedAt: new Date().toISOString(), exitCode: null, status: "failed" });
        clearIdleTimer(sessionId);
        setRuntimeState(sessionId, "exited", { touch: false });
        runtimeStates.delete(sessionId);
        summarizeSessionBestEffort(sessionId, {
          laneWorktreePath: worktreePath,
          boundCwd: cwd,
          // The launch failed: an agent CLI here never got a prompt.
          neverPrompted: true,
        });
        broadcastExit({ ptyId, sessionId, projectRoot, exitCode: null });
        throw err;
      }

      if (existingSession) {
        sessionService.reattach({
          sessionId,
          ptyId,
          startedAt: freshRun ? startedAt : existingSession.startedAt,
          ...(ownerPid != null ? { ownerPid } : {}),
          ...(ownerProcessStartedAt != null ? { ownerProcessStartedAt } : {}),
        });
        setRuntimeState(sessionId, "running");
        if (freshRun && args.launchedBy === "agent") {
          // Only once the new process holds the row: App Control is running its
          // app again in this shell, so it is tracked again with its earlier
          // stop or replacement forgotten. A spawn that failed above leaves the
          // ended row exactly as it was.
          try {
            sessionService.agentShells.markAgentRelaunched(sessionId);
            // A relaunch may run a different command; the row names what runs now.
            if (title && existingSession.title !== title && !existingSession.manuallyNamed) {
              sessionService.updateMeta({ sessionId, title, manuallyNamed: false });
            }
          } catch (error) {
            logger.warn("pty.agent_shell_mark_failed", { sessionId, error: String(error) });
          }
        }
        Promise.resolve()
          .then(async () => {
            const sha = await computeHeadShaBestEffort(cwd || worktreePath);
            if (sha) sessionService.setHeadShaStart(sessionId, sha);
          })
          .catch(() => {});
      }

      // A reopened or resumed CLI already took its first prompt: what it is
      // sent now (DAEX's own reopen message, a later prompt) never names it.
      const cliTitleLockedAtLaunch = Boolean(existingSession && !freshRun && cliSessionHasFirstPromptTitle(existingSession));
      const entry: PtyEntry = {
        pty,
        laneId,
        laneWorktreePath: worktreePath,
        boundCwd: cwd,
        sessionId,
        chatSessionId,
        tracked,
        transcriptPath,
        transcriptStream,
        transcriptBytesWritten,
        transcriptBaseOffset,
        transcriptRetainedBytes,
        transcriptRolloverInProgress: false,
        transcriptRolloverPromise: null,
        transcriptRolloverPendingChunks: [],
        transcriptRolloverPendingBytes: 0,
        transcriptRolloverPendingTrimmed: false,
        transcriptPausedForRollover: false,
        outputPauseReasons: new Set(),
        outputWindowStartedAt: 0,
        outputWindowChars: 0,
        transcriptWriteDisabled,
        transcriptLastErrorAt,
        lastPreviewWriteAt: 0,
        lastSessionResyncCheckAt: 0,
        previewCurrentLine: "",
        previewCursor: null,
        latestPreviewLine: null,
        lastPreviewWritten: null,
        toolTypeHint,
        resumeCommand: initialResumeCommand,
        resumeCommandIsFallback: Boolean(initialResumeCommand),
        resumeScanBuffer: "",
        resumeScanAt: 0,
        resumeScanTimer: null,
        devServerScanCarry: "",
        lastRuntimeSignalAt: 0,
        lastRuntimeSignalState: "running",
        lastRuntimeSignalPreview: null,
        lastRuntimeSignalAgents: "",
        attentionRequested: false,
        cliPromptAttentionRaised: false,
        disposed: false,
        processExitCode: null,
        createdAt: Date.now(),
        cleanupPaths,
        lastResizeCols: null,
        lastResizeRows: null,
        lastDesktopCols: cols,
        lastDesktopRows: rows,
        mobileViewportActive: false,
        pendingDataChunks: [],
        pendingDataChars: 0,
        pendingDataTimer: null,
        pendingOutputHighSurrogate: "",
        processOutputData: null,
        lastUserInputAt: 0,
        userInputGeneration: 0,
        submittedInputGeneration: 0,
        // A relaunch in an ended App Control shell is the agent's again: its
        // exit sweeps and a keystroke still claims it for the user.
        agentShellCleanupCandidate: (!existingSession || freshRun) && args.launchedBy === "agent",
        terminalSnapshot: tracked ? createTerminalSnapshotMirror(cols, rows) : null,
        recentOutputTail: "",
        shellPromptVisible: false,
        cliStatusLastTailHash: null,
        runtimeWindowTitleScanBuffer: "",
        runtimeWindowTitleAdopted: false,
        aiTitleTimer: null,
        sessionHandleCaptureTimer: null,
        startupTimer: null,
        initialInputTimer: null,
        initialInputCancel: null,
        initialInputUserKey: null,
        initialInputExitNotice: null,
        cliUserTitleLineBuffer: "",
        cliUserTitleCommitted: cliTitleLockedAtLaunch,
        cliTitleLockedAtLaunch,
        agentCliState: null,
        agentCliStateCarry: "",
        cliTurn: tracked && isTrackedAgentCliToolType(toolTypeHint)
          ? createCliTurnState(
            // Codex's Stop hook sets the same env, but its turn is OSC 7501's.
            launchEnv[CLI_TURN_HOOK_SOCKET_ENV] && isClaudeTrackedCliToolType(toolTypeHint)
              ? "claude-hooks"
              : copilotHookToken
                ? "copilot-hooks"
                // An OpenCode TUI on DAEX's own server: its session's events
                // are the turn from the start, so the output guess (a redraw
                // on Enter) never takes a short turn's start first.
                : openCodeLease && openCodeTerminalSessionId ? "opencode-events" : "heuristic",
            { promptSubmitted: effectiveArgs.promptSubmittedAtLaunch === true },
          )
          : null,
        // A reopened session already ran turns; its idle row is Done. Not one
        // whose conversation holds none (it never got a prompt): that is Ready.
        cliTurnRan: priorEndState != null && effectiveArgs.reopenNeverPrompted !== true,
        cliTurnSeenThisLaunch: false,
        cliPromptLine: "",
        cliPromptInPaste: false,
        cliTurnInterruptTimer: null,
        cliGoal: null,
        cliGoalCheckTimer: null,
        cliSubagentRecheckTimer: null,
        cliTurnHookToken: launchEnv[CLI_TURN_HOOK_TOKEN_ENV] ?? copilotHookToken,
        cliCopilotHome: toolTypeHint === "copilot" ? copilotConfigHome({ env: launchEnv }) : null,
        cliTurnEnd: null,
        cliSubagents: null,
        priorEndState,
        piSessionLease,
        openCodeLease,
        piSessionDir: piSessionDirForEntry,
        piLaunchEnv: piLaunchEnvForEntry,
        piSessionLeaseIsCreation,
        piPreexistingSessionFiles,
        piPreexistingSessionIds,
        piForkParentSessionId,
        piSessionLeaseUpgradeInFlight: false,
        piSessionLeaseUpgradeTimer: null,
        piSessionLeaseUpgradeAttempts: 0,
      };
      ptys.set(ptyId, entry);
      launchingSessions.delete(sessionId);
      // A first prompt the launch carried in argv (Grok, Copilot, Devin, Codex,
      // Claude off Windows) is typed by no one, so it names the session here;
      // otherwise the person's second prompt would.
      const launchFirstPrompt = (runtimeCliLaunch?.initialPrompt ?? effectiveArgs.firstPrompt)?.trim() ?? "";
      const argvFirstPrompt = !effectiveArgs.initialInput?.trim() ? launchFirstPrompt : "";
      if (argvFirstPrompt && !entry.cliUserTitleCommitted) {
        try {
          tryCliUserTitleFromWrite(entry, `${argvFirstPrompt.replace(/[\r\n]+/g, " ")}\r`, true);
        } catch (error) {
          logger.warn("pty.cli_launch_prompt_title_failed", { sessionId, error: String(error) });
        }
      }
      // The launch's first prompt is the person's, sent by no keystroke here.
      if (argvFirstPrompt && entry.cliTurn) {
        entry.cliLastSentPrompt = sanitizeTrackedCliPromptSeed(argvFirstPrompt) || null;
        showSentPromptAsPreview(entry, argvFirstPrompt);
      }
      // An OpenCode TUI's turn, read from its session's events on DAEX's own
      // server: the listener is the lease's, so the lease's release on exit
      // drops it. No poll and no process; the stream is already open.
      if (entry.cliTurn && openCodeLease && openCodeTerminalSessionId) {
        const turnSessionId = openCodeTerminalSessionId;
        const turnLease = openCodeLease;
        // OpenCode 2.4's goal (`/goal` in the TUI) is its goal plugin's state:
        // read once here (a resumed session may hold one) and after a gap,
        // and followed through its `changed` event. A server without the
        // plugin answers with an error, which leaves the row without a goal.
        const readOpenCodeGoal = () => {
          void Promise.resolve()
            .then(() => turnLease.client.rpc.call({ rpcID: OPENCODE_GOAL_RPC_ID, method: "get", input: { sessionID: turnSessionId } }))
            .then((answer) => {
              if (!entry.disposed) setCliGoal(entry, openCodeGoalState(answer?.output, Date.now()));
            })
            .catch(() => undefined);
        };
        readOpenCodeGoal();
        turnLease.listen({
          onEvent: (event) => {
            if (entry.disposed || !entry.cliTurn) return;
            // A finished text part of the reply (never a delta): the row's line.
            const replyText = openCodeEventReplyText(event, turnSessionId);
            if (replyText) {
              setAgentCliSubtitle(entry, agentCliSubtitleLine(replyText));
              // The whole part, for a CLI child's report (`readCliReplyText`).
              if (replyText.trim()) entry.cliReplyText = replyText;
            }
            const goalChange = openCodeEventGoal(event, turnSessionId, Date.now());
            if (goalChange) setCliGoal(entry, goalChange.goal);
            const signal = openCodeEventTurnSignal(event, turnSessionId, entry.cliTurn.phase);
            if (signal) applyCliTurnSignal(entry, signal, "opencode-events");
          },
          // The stream is live-only: an end published in the gap is gone, so
          // ask the server once whether the session still runs.
          onReconnected: () => {
            if (entry.disposed) return;
            readOpenCodeGoal();
            if (entry.cliTurn?.source !== "opencode-events") return;
            void turnLease.client.session.active().then((active) => {
              if (entry.disposed || !entry.cliTurn) return;
              const running = Boolean(active[turnSessionId]);
              if (running) applyCliTurnSignal(entry, { kind: "working" }, "opencode-events");
              else if (entry.cliTurn.phase === "working") applyCliTurnSignal(entry, { kind: "ended", reason: "stop" }, "opencode-events");
            }).catch(() => undefined);
          },
        });
      }
      if (
        isTrackedAgentCliToolType(toolTypeHint)
        && !sanitizeResumeTargetId(initialResumeMetadata?.targetId ?? null)
      ) {
        scheduleProviderSessionHandleCapture(entry);
      }
      if (chatSessionId) {
        terminalChatSessions.set(sessionId, chatSessionId);
        promoteActiveChatTerminal(chatSessionId, sessionId, toolTypeHint);
        if (existingSession && existingSession.chatSessionId !== chatSessionId) {
          try { sessionService.setChatSessionId(sessionId, chatSessionId); } catch {}
        }
      }

      // Buffer initial output for AI title generation
      let titleOutputBuffer = "";
      let titleBufferFull = false;

      const schedulePiSessionLeaseUpgrade = (entry: PtyEntry, delayMs: number): void => {
        if (
          entry.disposed
          || entry.toolTypeHint !== "pi"
          || !entry.piSessionLeaseIsCreation
          || entry.piSessionLeaseUpgradeTimer
        ) return;
        entry.piSessionLeaseUpgradeTimer = setTimeout(() => {
          entry.piSessionLeaseUpgradeTimer = null;
          void maybeUpgradePiSessionLease(entry);
        }, delayMs);
        entry.piSessionLeaseUpgradeTimer.unref?.();
      };

      const maybeUpgradePiSessionLease = async (entry: PtyEntry): Promise<void> => {
        if (
          entry.disposed
          || entry.toolTypeHint !== "pi"
          || !entry.piSessionLeaseIsCreation
          || entry.piSessionLeaseUpgradeInFlight
          || !entry.piSessionLease
          || !entry.piSessionDir
          || !entry.piLaunchEnv
        ) return;
        const creationLease = entry.piSessionLease;
        entry.piSessionLeaseUpgradeInFlight = true;
        let candidateFound = false;
        try {
          const candidate = await resolvePiSessionIdFromStorage({
            cwd: entry.boundCwd,
            env: entry.piLaunchEnv,
            terminalSessionId: entry.sessionId,
            startedAt: sessionService.get(entry.sessionId)?.startedAt ?? null,
            maxStartDeltaMs: 10 * 60_000,
            excludedIds: new Set([
              ...entry.piPreexistingSessionIds,
              ...(entry.piForkParentSessionId ? [entry.piForkParentSessionId] : []),
            ]),
            excludedFiles: entry.piPreexistingSessionFiles,
          });
          if (!candidate) return;
          candidateFound = true;
          const sessionFile = resolvePiSessionFile({
            cwd: entry.boundCwd,
            sessionId: candidate.id,
            sessionFile: candidate.filePath,
            sessionRoot: entry.piSessionDir,
            env: entry.piLaunchEnv,
          });
          if (!sessionFile) throw new Error("Pi discovered a session outside the authorized native session directory.");
          if (entry.disposed || entry.piSessionLease !== creationLease) return;
          const concreteLease = acquirePiSessionLease({
            sessionFile,
            owner: "cli",
            ownerId: ptyId,
            ...piLeaseIdentity,
          });
          if (entry.disposed || entry.piSessionLease !== creationLease) {
            concreteLease.release();
            return;
          }
          // Recorded only once this terminal is the confirmed owner. The
          // sidecar is never deleted, so claiming on the losing branch would
          // permanently block every other terminal from the session.
          recordPiSessionOwner({ sessionFile, owner: "cli", ownerSessionId: entry.sessionId });
          entry.piSessionLease = concreteLease;
          entry.piSessionLeaseIsCreation = false;
          creationLease.release();
          entry.resumeCommand = `pi --session ${candidate.id}`;
          entry.resumeCommandIsFallback = false;
          sessionService.setResumeCommand(entry.sessionId, entry.resumeCommand);
          logger.info("pty.pi_session_lease_upgraded", {
            sessionId: entry.sessionId,
            ptyId,
            sessionIdFromHeader: candidate.id,
            sessionFile,
          });
        } catch (error) {
          logger.warn("pty.pi_session_lease_upgrade_failed", {
            sessionId: entry.sessionId,
            ptyId,
            candidateFound,
            error: error instanceof Error ? error.message : String(error),
          });
          // Once Pi has selected a concrete native session, failing to own it
          // is unsafe: leaving the process running would let two ADE writers
          // mutate the same JSONL. Terminate this launch and let the session
          // row remain resumable through its native pointer.
          if (candidateFound && !entry.disposed) {
            terminatePtyProcessTree(entry, "SIGTERM", logger);
            closeEntry(ptyId, 1);
          }
        } finally {
          entry.piSessionLeaseUpgradeInFlight = false;
          if (entry.piSessionLeaseIsCreation && !entry.disposed) {
            const delays = [250, 1_000, 3_000, 8_000, 20_000, 30_000];
            const attempt = entry.piSessionLeaseUpgradeAttempts;
            entry.piSessionLeaseUpgradeAttempts += 1;
            if (attempt < delays.length) schedulePiSessionLeaseUpgrade(entry, delays[attempt]!);
          }
        }
      };

      const processOutputData = (data: string): void => {
        // Late chunks can arrive after closeEntry()/dispose() has flushed the
        // final buffer and emitted ptyExit. Bail out so post-teardown data
        // can't re-arm pendingDataTimer, mutate previews/runtime state, or
        // emit ptyData after ptyExit while transcript summarization is in
        // flight.
        if (entry.disposed) return;
        // A terminal that starts flooding while a client is already behind.
        if (noteOutputForFlowControl(entry, data.length) && isPtyOutputHeld()) {
          setOutputPaused(entry, "client-backlog", true);
        }
        void maybeUpgradePiSessionLease(entry);
        resyncLiveSessionRowIfNeeded(entry, ptyId);
        appendRecentOutput(entry, data);
        // Copilot's own word that Ctrl-C stopped the turn. Its `agentStop` can
        // land either side of it, so a notice right after the end counts too.
        if (entry.toolTypeHint === "copilot" && entry.cliTurn && data.includes(COPILOT_CANCEL_NOTICE)) {
          if (entry.cliTurn.phase !== "idle") {
            entry.cliTurnCancelNoticeSeen = true;
          } else if (
            entry.cliTurnRan === true
            && !entry.cliLastTurnInterrupted
            && entry.cliTurnEnd
            && Date.now() - entry.cliTurnEnd.at <= COPILOT_CANCEL_NOTICE_LATE_MS
          ) {
            entry.cliLastTurnInterrupted = true;
            try { sessionService.notifyChanged(sessionId); } catch { /* best effort */ }
          }
        }
        // Cheap gate: a report, a carried half of one, or a chunk ending in what
        // may be the start of one.
        if (entry.agentCliStateCarry || data.includes("\x1b]7501;") || data.slice(-7).includes("\x1b")) {
          const reported = agentCliStateFromChunk(entry.agentCliStateCarry, data);
          entry.agentCliStateCarry = reported.carry;
          const vendorOscCli = entry.toolTypeHint && Object.hasOwn(VENDOR_OSC_TURN_CLIS, entry.toolTypeHint)
            ? VENDOR_OSC_TURN_CLIS[entry.toolTypeHint]!
            : null;
          // Answer the CLI's OSC 7501 support probe the way a terminal that
          // supports it does, at once: Kimi and Droid treat a DA1 reply (from the
          // renderer's terminal) that comes first as "unsupported".
          if (reported.queried && vendorOscCli && !entry.disposed) entry.pty.write(OSC_7501_PROBE_REPLY);
          if (reported.state) {
            entry.agentCliState = reported.state;
            if (entry.cliTurn && (entry.toolTypeHint === "codex" || entry.toolTypeHint === "codex-orchestrated")) {
              // In order: one chunk can carry a whole turn.
              for (const state of reported.states) {
                const signal = codexOscTurnSignal(state);
                if (signal) applyCliTurnSignal(entry, signal, "codex-osc");
              }
            } else if (entry.cliTurn && entry.toolTypeHint === "antigravity") {
              for (const state of reported.states) {
                const signal = antigravityOscTurnSignal(state);
                if (signal) applyCliTurnSignal(entry, signal, "antigravity-osc");
              }
            } else if (entry.cliTurn && vendorOscCli) {
              for (const report of reported.reports) {
                const signal = vendorOscTurnSignal(report, vendorOscCli);
                if (signal) applyCliTurnSignal(entry, signal, "vendor-osc");
              }
            }
          }
        }
        adoptCliRuntimeWindowTitle(entry, data);
        writeTranscript(entry, data);
        feedTerminalSnapshot(entry, data);
        updatePreviewThrottled(entry, data);
        enqueuePtyData(entry, { ptyId, sessionId, data });

        // A CLI that reports its own turn (cliTurnSignals.ts) is working, idle
        // or waiting because it said so; output only keeps the quiet clock.
        if (entry.cliTurn && cliTurnHooksOverdue(entry.cliTurn, Date.now())) {
          // Its hooks stopped arriving: guess again until one does.
          entry.cliTurn.source = "heuristic";
          entry.cliTurn.awaitingHookSince = null;
          recordCliTurnRunning(entry);
          logger.warn("pty.cli_turn_hooks_overdue", { sessionId });
        }
        const exactTurn = entry.cliTurn && isExactCliTurnSource(entry.cliTurn.source) ? entry.cliTurn : null;
        // A vendor's first-run question on screen (Claude's Chrome dialog,
        // Grok's consent) that no hook or OSC state reports: Needs you. Its
        // redraws are not work.
        const vendorPromptShown = trackVendorFirstRunPrompt(entry);
        if (exactTurn) {
          runtimeStateFromOsc133Chunk(data, "running", (marker) => {
            if (marker === "A") entry.shellPromptVisible = true;
            else if (marker === "B" || marker === "C") entry.shellPromptVisible = false;
          });
          const exactState = exactCliRuntimeState(entry, exactTurn);
          setRuntimeState(sessionId, exactState);
          if (exactTurn.phase === "working" && isHookCliTurnSource(exactTurn.source)) scheduleIdleTransition(sessionId);
          else clearIdleTimer(sessionId);
          emitRuntimeSignalThrottled(entry, exactState);
        }

        const prevState = runtimeStates.get(sessionId)?.state ?? "running";
        // Only a `cli_prompt` hand this entry raised can be cleared by output,
        // so skip the session-row read for every other waiting state.
        const attentionAtStart = !exactTurn && prevState === "waiting-input" && entry.cliPromptAttentionRaised
          ? sessionService.get(sessionId)
          : null;
        // The CLI's own device sign-in is up: its spinner is not work.
        const deviceSignInShown = !exactTurn && trackCliDeviceSignIn(entry);
        if (!exactTurn && !deviceSignInShown && !vendorPromptShown) {
          const markerState = runtimeStateFromOsc133Chunk(data, prevState, (marker) => {
            if (marker === "A") entry.shellPromptVisible = true;
            else if (marker === "B" || marker === "C") entry.shellPromptVisible = false;
          });
          const runtimeState = markerState === prevState
            && (prevState === "idle" || attentionAtStart?.attentionSource === "cli_prompt")
            && data.length > 0
            ? "running"
            : markerState;
          if (runtimeState === "running" && attentionAtStart?.attentionSource === "cli_prompt") {
            sessionService.clearAttentionRequest(sessionId, "cli_prompt");
            entry.attentionRequested = false;
            entry.cliPromptAttentionRaised = false;
            onSessionAttentionResolved?.({ laneId: entry.laneId, sessionId });
          }
          setRuntimeState(sessionId, runtimeState);
          if (runtimeState === "running") {
            scheduleIdleTransition(sessionId);
          } else {
            clearIdleTimer(sessionId);
          }
          emitRuntimeSignalThrottled(entry, runtimeState);
          if (entry.cliTurn && runtimeState !== prevState) noteHeuristicCliRuntimeState(entry, runtimeState);
        }

        // Continuation-command scanning runs an ANSI strip + 2 regex passes over a
        // 12KB rolling buffer on every output chunk. Claude/codex print the
        // resume command near startup, so cap the window — long-running
        // sessions otherwise pay this cost forever. Storage-based backfill
        // (tryBackfillResumeTarget) covers sessions that never print one.
        if (
          (!entry.resumeCommand || entry.resumeCommandIsFallback)
          && Date.now() - entry.createdAt < RESUME_SCAN_WINDOW_MS
        ) {
          entry.resumeScanBuffer = `${entry.resumeScanBuffer}${data}`.slice(-RESUME_SCAN_BUFFER_CHARS);
          scheduleResumeCommandScan(entry);
        } else if (entry.resumeScanBuffer.length > 0) {
          entry.resumeScanBuffer = "";
          clearResumeScanTimer(entry);
        }

        // Dev-server discovery rides this same chunk: one bounded regex pass so
        // the Browser tool's launchpad chips and the background auto-open are
        // driven by what the user's own command printed, never by probing.
        const devServerScan = detectDevServersInChunk(data, entry.devServerScanCarry);
        entry.devServerScanCarry = devServerScan.carry;
        for (const detection of devServerScan.detections) {
          devServerRegistry.record({
            port: detection.port,
            url: detection.url,
            sessionId: entry.sessionId,
            laneId: entry.laneId,
            // Stamped here because this is the only place that knows it: the
            // Browser service routes the chip by project, and a lane that has
            // never opened a tab leaves it nothing else to route by.
            projectRoot,
          });
        }

        // Accumulate initial output for session title generation
        if (!titleBufferFull) {
          titleOutputBuffer += data;
          if (titleOutputBuffer.length >= 800) {
            titleBufferFull = true;
          }
        }
      };
      entry.processOutputData = processOutputData;
      if (entry.piSessionLeaseIsCreation) void maybeUpgradePiSessionLease(entry);

      // A trust dialog or Antigravity's first-run wizard gets DAEX's answer
      // (LAUNCH_DIALOG_ANSWERS), read once its output settles.
      armLaunchDialogAnswers(entry);
      pty.onData((rawData) => {
        if (entry.disposed) return;
        const data = takeCanonicalPtyOutput(entry, rawData);
        if (data) processOutputData(data);
        if (data) scheduleLaunchDialogStep(entry);
      });

      pty.onExit(({ exitCode }) => {
        logger.info("pty.exit", { ptyId, sessionId, exitCode });
        closeEntry(ptyId, exitCode ?? null);
      });

      // Only type the startup command into the terminal when we launched an
      // interactive shell. Direct command launches already received argv; if a
      // direct launch fell back to shell, startupCommand keeps compatibility
      // with CLIs that are only available through shell startup files.
      const selectedWindowsShellKind = process.platform === "win32" && selectedShell
        ? resolveWindowsShellKind(selectedShell.file)
        : null;
      // `startupCommand` is ADE's canonical POSIX rendering. On macOS the shell
      // receiving it speaks POSIX, so it can be typed verbatim; the native
      // Windows shells do not, and each mangles it differently. Re-render it for
      // whichever shell actually won the spawn race, and only when it is plain
      // argv — a caller-supplied per-shell line always wins, and a line that is
      // not losslessly recoverable is left exactly as it is today.
      const renderForSelectedShell = (line: string): string => {
        if (!selectedWindowsShellKind || !selectedShell || !line) return line;
        const launch = resolveCanonicalCommandLineLaunch(line);
        if (!launch || launch.env) return line;
        return commandArrayToWindowsShellLine([launch.command, ...launch.args], {
          kind: selectedWindowsShellKind,
          shellPath: selectedShell.file,
        });
      };
      const selectedStartupCommand = selectedWindowsShellKind && !pinnedCliApplied
        ? effectiveArgs.windowsStartupCommands?.[selectedWindowsShellKind] ?? renderForSelectedShell(startupCommand)
        : renderForSelectedShell(startupCommand);
      const writeStartupLine = (line: string) => {
        entry.startupTimer = null;
        if (entry.disposed) return;
        try {
          pty.write(`${line}\r`);
          setRuntimeState(sessionId, "running");
          scheduleIdleTransition(sessionId);
        } catch (err) {
          logger.warn("pty.startup_command_failed", {
            ptyId,
            sessionId,
            cwd,
            toolType: toolTypeHint,
            envShell: process.env.SHELL ?? "",
            envPath: process.env.PATH ?? "",
            err: String(err),
          });
        }
      };
      const scheduleStartupLine = (line: string) => {
        const startupDelayMs = normalizeStartupCommandDelayMs(effectiveArgs.startupDelayMs);
        if (startupDelayMs > 0) {
          entry.startupTimer = setTimeout(() => writeStartupLine(line), startupDelayMs);
          entry.startupTimer.unref?.();
        } else {
          writeStartupLine(line);
        }
      };
      // cmd.exe is the last-resort shell (neither PowerShell started). It
      // expands `%NAME%` inside quoted text with no escape, so an agent CLI
      // launch whose argv carries `%` (a prompt on the command line: Grok,
      // Copilot and Antigravity `-i`, Muse, Devin's first message) is not typed
      // there. PowerShell and POSIX lines quote everything (`shared/shell.ts`).
      const cmdRefusesLaunchLine = (canonicalLine: string): boolean => {
        if (selectedWindowsShellKind !== "cmd" || !isTrackedAgentCliToolType(toolTypeHint)) return false;
        const launch = resolveCanonicalCommandLineLaunch(canonicalLine);
        const unsafe = launch
          ? [launch.command, ...launch.args].some(cmdLineCannotCarryArg)
          : cmdLineCannotCarryArg(canonicalLine);
        if (!unsafe) return false;
        logger.warn("pty.startup_line_refused_cmd", { ptyId, sessionId, toolType: toolTypeHint });
        entry.processOutputData?.(
          `${BRAND.NAME} did not start this CLI: only cmd.exe opened here, and cmd cannot pass a % in its text safely. Remove the %, or make PowerShell available, and start it again.\r\n`,
        );
        return true;
      };
      if (selectedStartupCommand && !launchedDirectCommand && selectedShell) {
        const callerLine = Boolean(selectedWindowsShellKind && !pinnedCliApplied
          && effectiveArgs.windowsStartupCommands?.[selectedWindowsShellKind]);
        if (callerLine || !cmdRefusesLaunchLine(startupCommand)) scheduleStartupLine(selectedStartupCommand);
      }
      // Sign-in (cliSignInGate.ts): what a relaunch after a sign-in needs, and
      // the watch for a CLI that opens signed out though the disk said yes.
      const signInWatchProvider = tracked && isTrackedAgentCliToolType(toolTypeHint) ? providerFromTool(toolTypeHint) : null;
      if (signInWatchProvider) {
        entry.signInRelaunchArgs = args;
        entry.signInRelaunchMode = !existingSession || freshSignInRelaunch ? "fresh" : "resume";
        entry.signInFirstMessage = requestedInitialInput.trim().length > 0 || effectiveArgs.promptSubmittedAtLaunch === true;
        const launchInstanceId = initialResumeMetadata?.launch?.instanceId?.trim() || initialResumeMetadata?.instanceId?.trim() || "";
        entry.signInReportsHealth = !launchInstanceId || isDefaultProviderInstanceId(launchInstanceId);
        // A prompt typed into a shell as part of the launch line is echoed,
        // and its words are the person's, not the CLI's screen.
        const launchLineEchoesPrompt = effectiveArgs.promptSubmittedAtLaunch === true && !launchedDirectCommand;
        if (!pendingPinnedLaunch?.signInHold && !launchLineEchoesPrompt) watchSignedOutScreen(entry, ptyId, signInWatchProvider);
      }
      // A provider CLI that was not on this machine yet (or signed out): say
      // so in the terminal, and type the launch once ADE's copy lands. A
      // failed or refused download ends the terminal with the reason; nothing
      // else runs. Resolves true once the launch line is written.
      const pending = pendingPinnedLaunch;
      if (pending && selectedShell) entry.cliLaunchPending = true;
      const pinnedLaunchStarted: Promise<boolean> | null = pending && selectedShell
        ? (async () => {
            const show = (text: string) => {
              if (!entry.disposed) entry.processOutputData?.(`${text}\r\n`);
            };
            // Signed out on this machine: nothing runs until the person signs
            // in (or picks Open anyway) on the card over this terminal. The
            // first message waits for the launch line, as it does for a download.
            const holdProvider = pending.signInHold;
            if (holdProvider) {
              const label = LAUNCH_PROFILE_TITLE[holdProvider] ?? holdProvider;
              show(`${BRAND.NAME} did not start ${label}: it isn't signed in on this machine. Sign in below, or choose Open anyway.`);
              const action = await new Promise<PtyReleaseSignInHoldArgs["action"]>((resolve) => {
                holdForSignIn(
                  entry,
                  { provider: holdProvider, reason: "no-login", holdsFirstMessage: entry.signInFirstMessage === true },
                  (_hold, chosen) => resolve(chosen),
                );
              });
              if (entry.disposed) return false;
              logger.info("pty.sign_in_hold_launch", { ptyId, sessionId, provider: holdProvider, action });
              // Signed in here: the CLI may still open signed out (another
              // config home, a login it turns down).
              if (action === "signed-in" && effectiveArgs.promptSubmittedAtLaunch !== true) {
                watchSignedOutScreen(entry, ptyId, holdProvider);
              }
            }
            if (pending.download) {
              show(pinnedCliDownloadingLine(pending.label));
              logger.info("pty.pinned_cli_download_wait", { ptyId, sessionId, provider: pending.provider });
            }
            let line: string | null = null;
            let reason = "";
            try {
              await pending.done;
              if (entry.disposed) return false;
              line = pinnedLaunchShellLine(pending.parts, await requirePinnedProviderCli(pending.provider));
            } catch (error) {
              reason = error instanceof Error ? error.message : String(error);
            }
            if (entry.disposed) return false;
            if (!line) {
              logger.warn("pty.pinned_cli_unavailable", { ptyId, sessionId, provider: pending.provider, reason });
              show(reason || `${BRAND.NAME} could not start ${pending.label} here.`);
              terminatePtyProcessTree(entry, "SIGTERM", logger);
              closeEntry(ptyId, 1);
              return false;
            }
            if (cmdRefusesLaunchLine(line)) return false;
            scheduleStartupLine(renderForSelectedShell(line));
            return true;
          })().finally(() => {
            entry.cliLaunchPending = false;
          })
        : null;

      if (requestedInitialInput.length > 0) {
        const normalizedInitialInput = requestedInitialInput.replace(/\r\n?/g, "\n");
        const provider = providerFromTool(toolTypeHint);
        const defaultInitialInputReadyTimeoutMs = provider === "codex"
          ? CODEX_CLI_READY_TIMEOUT_MS
          : AGENT_CLI_LAUNCH_READY_TIMEOUT_MS;
        const requestedInitialInputReadyTimeoutMs = effectiveArgs.initialInputReadyTimeoutMs;
        const parsedInitialInputReadyTimeoutMs = Math.floor(
          Number(requestedInitialInputReadyTimeoutMs ?? defaultInitialInputReadyTimeoutMs) || 0,
        );
        const initialInputReadyTimeoutMs = Math.max(
          AGENT_CLI_READY_TIMEOUT_MS,
          Math.min(
            300_000,
            parsedInitialInputReadyTimeoutMs,
          ),
        );
        if (
          requestedInitialInputReadyTimeoutMs != null
          && parsedInitialInputReadyTimeoutMs !== initialInputReadyTimeoutMs
        ) {
          logger.warn("pty.initial_input_ready_timeout_clamped", {
            ptyId,
            sessionId,
            requestedTimeoutMs: requestedInitialInputReadyTimeoutMs,
            effectiveTimeoutMs: initialInputReadyTimeoutMs,
            minTimeoutMs: AGENT_CLI_READY_TIMEOUT_MS,
            maxTimeoutMs: 300_000,
          });
        }
        // Any key the person presses cancels the first message, except one
        // pressed while a launch dialog (folder trust) is up and nothing they
        // typed before it counted: that answers the dialog, so it moves this
        // baseline and the first message goes in once the CLI's prompt shows.
        // Judged at the key, from the screen it was pressed on: the dialog may
        // be gone before the next readiness poll.
        let initialInputUserGeneration = entry.userInputGeneration;
        entry.initialInputUserKey = provider
          ? (generationBefore) => {
            if (generationBefore !== initialInputUserGeneration) return;
            if (launchDialogVisible(entry, provider)) initialInputUserGeneration = entry.userInputGeneration;
          }
          : null;
        // Said in the terminal itself: the launch already returned, so a log
        // line alone would leave an empty prompt with no reason.
        const showInitialInputNotSent = (reason: string): void => {
          if (entry.disposed) return;
          const label = provider ? LAUNCH_PROFILE_TITLE[provider] ?? provider : "The CLI";
          entry.processOutputData?.(`\r\n${BRAND.NAME} did not send your first message to ${label}: ${reason}\r\n`);
        };
        // A CLI that quits before its prompt opens (Kimi with no model set up)
        // ends the wait with the terminal already closed: say so as it closes.
        const armInitialInputExitNotice = (): void => {
          entry.initialInputExitNotice = () => {
            if (entry.userInputGeneration !== initialInputUserGeneration) return;
            showInitialInputNotSent("it exited before its prompt opened.");
          };
        };
        // The message went in, and the CLI may still refuse it (FIRST_MESSAGE_REFUSALS).
        const watchFirstMessageRefusal = (cli: TerminalResumeProvider): void => {
          const pattern = FIRST_MESSAGE_REFUSALS[cli];
          // A refusal on the CLI's sign-in (`SIGN_IN_REFUSALS`): the sign-in
          // card takes the terminal and the message goes again after it.
          const signInPattern = SIGN_IN_REFUSALS[cli];
          if (!pattern && !signInPattern) return;
          let seen = "";
          const stop = (): void => {
            clearTimeout(timer);
            unsubscribe();
          };
          const unsubscribe = service.onData((event) => {
            if (event.ptyId !== ptyId) return;
            seen = (seen + stripAnsi(event.data)).slice(-4_000);
            const signInRefusal = signInPattern?.exec(seen)?.[0].replace(/[\s│─╮╯]+$/u, "");
            const refusal = signInRefusal ?? pattern?.exec(seen)?.[0].replace(/[\s│─╮╯]+$/u, "");
            if (!refusal) return;
            stop();
            logger.warn("pty.initial_input_refused", { ptyId, sessionId, provider: cli, signIn: Boolean(signInRefusal) });
            if (entry.disposed) return;
            const label = LAUNCH_PROFILE_TITLE[cli] ?? cli;
            if (signInRefusal) {
              entry.processOutputData?.(`\r\n${BRAND.NAME} sent your first message, but ${label} did not take it: ${refusal}\r\n${label} is not signed in on this machine. Sign in below, and ${BRAND.NAME} sends the message again.\r\n`);
              holdRunningCliForSignIn(entry, cli, "refused", refusal);
              return;
            }
            entry.processOutputData?.(`\r\n${BRAND.NAME} sent your first message, but ${label} did not take it: ${refusal}\r\n`);
          });
          const timer = setTimeout(stop, 15_000);
          timer.unref?.();
        };
        const writeInitialInput = async (): Promise<void> => {
          entry.initialInputTimer = null;
          if (entry.disposed) throw new Error("Terminal session closed before initial input could be sent.");
          const userTookControl = (): boolean => entry.userInputGeneration !== initialInputUserGeneration;
          try {
            if (provider) {
              while (!await waitForAgentCliInputReady(sessionId, provider, initialInputReadyTimeoutMs, {
                launch: true,
              })) {
                if (entry.disposed || !liveEntryBySessionId(sessionId)) {
                  throw new Error("Terminal session closed before initial input could be sent.");
                }
                // Signed out (its screen): the message waits for the sign-in.
                // After a sign-in the CLI starts again and that launch sends
                // it; after Open anyway it goes in once this prompt opens.
                const signInHold = entry.signInHold;
                if (signInHold) {
                  if (args.awaitInitialInput) throw new Error(`${provider} CLI is not signed in; initial input was not sent.`);
                  let resumed = false;
                  signInHold.resumeFirstMessage = () => {
                    if (resumed || entry.disposed) return;
                    resumed = true;
                    void writeInitialInput().catch(failInitialInputLaunch);
                  };
                  logger.info("pty.initial_input_held_for_sign_in", { ptyId, sessionId, provider });
                  return;
                }
                if (userTookControl()) {
                  logger.info("pty.initial_input_cancelled_user_takeover", {
                    ptyId,
                    sessionId,
                    cwd,
                    toolType: toolTypeHint,
                    provider,
                  });
                  return;
                }
                // Antigravity's first-run wizard (Google's terms) waits on the
                // person for as long as they take; the message waits with it
                // and goes in once agy's prompt opens.
                const firstRunSeenAt = launchDialogAnswerStates.get(entry)?.firstRunSeenAt ?? 0;
                if (!args.awaitInitialInput && (antigravityFirstRunVisible(entry, provider)
                  || (firstRunSeenAt > 0 && Date.now() - firstRunSeenAt < LAUNCH_DIALOG_ANSWER_WINDOW_MS))) {
                  logger.info("pty.initial_input_held_for_first_run", { ptyId, sessionId, provider });
                  continue;
                }
                if (args.awaitInitialInput || provider !== "codex") {
                  // Skipping is deliberate and must stay: "not ready" is often
                  // "a blocking prompt is on screen", and Cursor's workspace
                  // trust gate or OpenCode's auth gate would otherwise receive
                  // the user's prompt as its answer. Typing user text into a
                  // credential dialog is far worse than not sending it.
                  //
                  // The cost is that a *wrong* readiness marker also drops the
                  // prompt, with only this log line to show for it — which is
                  // how the Windows Claude launch came up blank. The answer is
                  // to keep the markers honest (see providerReadyMarkerVisible),
                  // not to send into an unknown screen.
                  logger.warn("pty.initial_input_skipped_not_ready", {
                    ptyId,
                    sessionId,
                    cwd,
                    toolType: toolTypeHint,
                    provider,
                  });
                  showInitialInputNotSent("its prompt did not open. Type the message at its prompt.");
                  throw new Error(`${provider} CLI did not become ready; initial input was not sent.`);
                }
                logger.warn("pty.initial_input_retrying_not_ready", {
                  ptyId,
                  sessionId,
                  cwd,
                  toolType: toolTypeHint,
                  provider,
                  timeoutMs: initialInputReadyTimeoutMs,
                });
              }
              if (entry.disposed) throw new Error("Terminal session closed before initial input could be sent.");
              if (userTookControl()) {
                logger.info("pty.initial_input_cancelled_user_takeover", {
                  ptyId,
                  sessionId,
                  cwd,
                  toolType: toolTypeHint,
                  provider,
                });
                return;
              }
            }
            if (provider) {
              const submittedInitialInput = normalizedInitialInput.trim();
              if (submittedInitialInput.length > 0) {
                // From here the screen shows the person's words, not the CLI's.
                entry.signInScreenWatchStop?.();
                // The person's prompt names the session, never DAEX's guidance
                // that rides in front of it (Kimi, Muse, Cursor).
                const titlePrompt = (runtimeCliLaunch?.initialPrompt ?? effectiveArgs.firstPrompt)?.trim().replace(/[\r\n]+/g, " ")
                  || submittedInitialInput;
                tryCliUserTitleFromWrite(entry, `${titlePrompt}\r`, true);
                // The person's first prompt is the row's line; DAEX's own
                // message (a reopen) is not theirs and stays off it.
                const personPrompt = (runtimeCliLaunch?.initialPrompt ?? effectiveArgs.firstPrompt)?.trim();
                if (personPrompt) noteSentPromptForSubtitle(entry, personPrompt, entry.cliTurn?.phase ?? "idle");
                const wrote = await writeAgentCliInput((data) => {
                  pty.write(data);
                  return true;
                }, submittedInitialInput, provider);
                if (!wrote) throw new Error("PTY rejected initial input writes.");
                if (provider === "codex") {
                  let submitNoted = false;
                  watchFirstMessageRefusal(provider);
                  const submitted = await submitCodexPaste(entry, submittedInitialInput, () => {
                    if (entry.disposed) return false;
                    if (!submitNoted && entry.cliTurn) noteCliTurnSubmit(entry.cliTurn, entry.cliTurn.phase);
                    submitNoted = true;
                    pty.write(AGENT_CLI_LINE_SUBMIT_KEY);
                    return true;
                  });
                  if (!submitted) {
                    if (entry.disposed) throw new Error("Terminal session closed before initial input could be sent.");
                    throw new Error("Codex did not take the first prompt; it was not sent.");
                  }
                } else {
                  await delay(agentCliSubmitDelayMs(provider, agentCliTextNeedsPaste(provider, submittedInitialInput)));
                  if (entry.cliTurn) noteCliTurnSubmit(entry.cliTurn, entry.cliTurn.phase);
                  watchFirstMessageRefusal(provider);
                  pty.write(AGENT_CLI_LINE_SUBMIT_KEY);
                }
              }
            } else {
              pty.write(`\x1b[200~${normalizedInitialInput}\x1b[201~\r`);
            }
            // A CLI that reports its own turn start says so; a guess would race it.
            if (!entry.cliTurn || !isExactCliTurnSource(entry.cliTurn.source)) {
              setRuntimeState(sessionId, "running");
              scheduleIdleTransition(sessionId);
              noteHeuristicCliRuntimeState(entry, "running");
            }
          } catch (err) {
            logger.warn("pty.initial_input_failed", {
              ptyId,
              sessionId,
              cwd,
              toolType: toolTypeHint,
              err: String(err),
            });
            throw err;
          } finally {
            entry.initialInputUserKey = null;
            entry.initialInputExitNotice = null;
          }
        };
        const failInitialInputLaunch = (err: unknown): void => {
          if (entry.disposed) return;
          logger.warn("pty.initial_input_launch_failed", {
            ptyId,
            sessionId,
            cwd,
            toolType: toolTypeHint,
            err: String(err),
          });
        };
        const initialInputDelayMs = Math.max(0, Math.min(10_000, Math.floor(Number(effectiveArgs.initialInputDelayMs ?? 0) || 0)));
        /**
         * Wait for the TUI to stop drawing before typing into it.
         *
         * A fixed delay is a guess about how long a program takes to become
         * interactive, and Pi loses that race: it prints a banner, the skill
         * list, and a skill-conflict report before its prompt accepts input,
         * which on a large profile runs well past any delay worth hard-coding.
         * The first message was typed into a screen that was still painting and
         * vanished. Quiescence is the observable signal that it is ready.
         */
        const waitForPtyQuiet = async (quietMs: number, maxWaitMs: number): Promise<"quiet" | "timeout"> => {
          if (entry.disposed) return "timeout";
          return await new Promise((resolve) => {
            let quietTimer: ReturnType<typeof setTimeout> | null = null;
            const settle = (outcome: "quiet" | "timeout") => {
              entry.initialInputCancel = null;
              if (quietTimer) clearTimeout(quietTimer);
              clearTimeout(capTimer);
              unsubscribe();
              resolve(outcome);
            };
            const armQuietTimer = () => {
              if (quietTimer) clearTimeout(quietTimer);
              quietTimer = setTimeout(() => settle("quiet"), quietMs);
              quietTimer.unref?.();
            };
            const unsubscribe = service.onData((event) => {
              if (event.ptyId === ptyId) armQuietTimer();
            });
            // Parked on the entry so disposal cancels the wait, matching what
            // every sibling initial-input path does with initialInputTimer.
            entry.initialInputCancel = () => settle("timeout");
            const capTimer = setTimeout(() => settle("timeout"), maxWaitMs);
            capTimer.unref?.();
            armQuietTimer();
          });
        };
        if (effectiveArgs.awaitInitialInput) {
          try {
            if (pinnedLaunchStarted && !await pinnedLaunchStarted) {
              throw new Error("The provider CLI did not start; initial input was not sent.");
            }
            armInitialInputExitNotice();
            if (initialInputDelayMs > 0) await delay(initialInputDelayMs);
            await writeInitialInput();
          } catch (err) {
            logger.warn("pty.initial_input_await_failed_closing", {
              ptyId,
              sessionId,
              cwd,
              toolType: toolTypeHint,
              err: String(err),
            });
            terminatePtyProcessTree(entry, "SIGTERM", logger);
            closeEntry(ptyId, 1);
            throw err;
          }
        } else {
          const scheduleInitialInput = () => {
            armInitialInputExitNotice();
            if (toolTypeHint === "pi" && initialInputDelayMs > 0) {
              void (async () => {
                const readiness = await waitForPtyQuiet(initialInputDelayMs, 15_000);
                if (entry.disposed) return;
                logger.info("pty.pi_initial_input_ready", { ptyId, sessionId, readiness });
                await writeInitialInput().catch(failInitialInputLaunch);
              })();
            } else if (initialInputDelayMs > 0) {
              entry.initialInputTimer = setTimeout(() => {
                void writeInitialInput().catch(failInitialInputLaunch);
              }, initialInputDelayMs);
              entry.initialInputTimer.unref?.();
            } else {
              void writeInitialInput().catch(failInitialInputLaunch);
            }
          };
          // While a CLI downloads, the terminal is a bare shell: the input
          // waits for the launch line, or it would run as shell commands.
          if (pinnedLaunchStarted) {
            void pinnedLaunchStarted.then((started) => {
              if (started && !entry.disposed) scheduleInitialInput();
            });
          } else {
            scheduleInitialInput();
          }
        }
      }

      if (
        !existingSession
        && (toolTypeHint === "codex" || toolTypeHint === "codex-orchestrated")
        && cwd
      ) {
        // Derived from what this launch delivers, not from what it succeeds in
        // delivering: if the write never lands the rollout never carries the
        // needle, and capture is skipped rather than guessed at.
        scheduleCodexSessionIdCaptureBestEffort(
          sessionId,
          cwd,
          startedAt,
          codexLaunchOwnershipNeedle({ initialInput: requestedInitialInput, args: directArgs }),
          codexLaunchOriginator,
        );
      }
      if (!existingSession && tracked && toolTypeHint === "muse" && cwd) {
        scheduleMuseSessionIdCaptureBestEffort(sessionId, cwd, startedAt);
      }
      if (!existingSession && toolTypeHint === "kimi" && cwd) {
        // Kimi takes no session id at launch, so the id has to be adopted from
        // the file it writes. Fresh launches only: a resume already knows its id.
        scheduleKimiSessionIdCaptureBestEffort(sessionId, cwd, startedAt);
      }
      if (!existingSession && toolTypeHint === "devin" && cwd) {
        // Only a direct launch is the process that holds Devin's session; a
        // CLI typed into a shell (first-use download) has another pid.
        scheduleDevinSessionIdCaptureBestEffort(
          sessionId,
          laneId,
          cwd,
          startedAt,
          launchedDirectCommand && typeof pty.pid === "number" ? pty.pid : null,
        );
      }
      if (isClaudeTrackedCliToolType(toolTypeHint) && cwd) {
        scheduleClaudeRuntimeTitleCaptureBestEffort(
          sessionId,
          initialResumeMetadata?.provider === "claude" ? initialResumeMetadata.targetId : null,
          cwd,
        );
      }

      // Fire-and-forget: after 6s, attempt AI title from initial PTY output
      // (not used for interactive agent TUIs, which title from native runtime
      // storage or the first submitted user input).
      if (
        aiIntegrationService
        && aiIntegrationService.getMode() !== "guest"
        && shouldScheduleOutputSnippetTitle(toolTypeHint)
        && !resumesKnownConversation
      ) {
        const capturedAi = aiIntegrationService;
        entry.aiTitleTimer = setTimeout(() => {
          entry.aiTitleTimer = null;
          if (entry.disposed) return;

          if (!isTitleGenerationEnabled()) return;

          if (isSessionManuallyNamed(sessionService, sessionId)) {
            logger.info("pty.session_title_skipped_user_renamed", { sessionId });
            return;
          }

          const strippedOutput = stripAnsi(titleOutputBuffer).trim();
          if (strippedOutput.length < 10) return;

          // Check if session has a non-shell toolType (set by the renderer after creation)
          const session = sessionService.get(sessionId);
          if (!session) return;
          const toolType = session.toolType;
          if (!toolType || toolType === "shell") return;

          const prompt = [
            "Generate a concise terminal session title.",
            "Return only plain text, max 80 characters, no punctuation at the end.",
            "",
            "Initial output:",
            strippedOutput.slice(0, 800)
          ].join("\n");

          const titleModelIds = automaticCliTitleModelIds(session);
          if (!titleModelIds.length) return;
          void tryCliAiModels(titleModelIds, async (modelId) => {
            const result = await capturedAi.summarizeTerminal({
              cwd: entry.boundCwd || entry.laneWorktreePath,
              prompt,
              taskType: "session_title",
              timeoutMs: PTY_AI_TITLE_TIMEOUT_MS,
              model: modelId,
            });
            return sanitizeGeneratedCliTitle(result.text);
          }, (modelId, err) => {
            logger.warn("pty.session_title_generation_failed", {
              sessionId,
              modelId,
              error: err instanceof Error ? err.message : String(err),
            });
          }).then((title) => {
            if (!title) return;
            if (isSessionManuallyNamed(sessionService, sessionId)) {
              logger.info("pty.session_title_skipped_user_renamed", { sessionId });
              return;
            }
            sessionService.updateMeta({ sessionId, title, manuallyNamed: false });
          });
        }, PTY_AI_TITLE_DEBOUNCE_MS);
      }

      logger.info("pty.create", { ptyId, sessionId, laneId, cwd, shell: selectedShell?.file ?? "unknown" });

      return { ptyId, sessionId, pid: pty.pid ?? null };
    },

    canAcceptScheduledTurn(sessionId: string): boolean {
      const normalizedSessionId = sessionId.trim();
      const session = normalizedSessionId ? sessionService.get(normalizedSessionId) : null;
      if (!session?.tracked || !isTrackedAgentCliToolType(session.toolType)) return false;
      if (isOwnedByLivePeerRuntime(session)) return false;
      const live = liveEntryBySessionId(normalizedSessionId);
      if (!live) return true;
      const provider = session.resumeMetadata?.provider
        ?? providerFromTool(session.toolType ?? live[1].toolTypeHint);
      return provider != null && agentCliInputReadyNow(normalizedSessionId, provider);
    },

    /**
     * Whether a message may be typed at this CLI's prompt now: as
     * `canAcceptScheduledTurn`, or at the prompt with its main turn reported
     * over while only its background agents still run. For typing only:
     * a relaunch (restart, model or account change) must keep the stricter
     * check, or it would end those agents.
     *
     * Never while the CLI reported a menu or question (Claude's hooks,
     * Codex's OSC 7501): the Enter after the text would pick an option. A CLI
     * whose free prompt ADE cannot read (`agentCliReadsFreePrompt`) always
     * takes it, as the person's own keys would be typed; waiting for a prompt
     * ADE never sees would hold the text for good.
     */
    canTakeTypedMessage(sessionId: string): boolean {
      const normalizedSessionId = sessionId.trim();
      const live = normalizedSessionId ? liveEntryBySessionId(normalizedSessionId) : undefined;
      const turn = live?.[1].cliTurn;
      if (turn && isExactCliTurnSource(turn.source) && turn.phase === "needs-input") return false;
      // Never into a launch dialog (folder trust, Antigravity's first-run
      // consent): the Enter after the text would answer it for the person.
      const dialogProvider = live ? providerFromTool(live[1].toolTypeHint) : null;
      if (live && dialogProvider && launchDialogVisible(live[1], dialogProvider)) return false;
      // Nor into a vendor's consent, first-run or sign-in question.
      if (live && vendorQuestionOnScreen(live[1], dialogProvider)) return false;
      if (service.canAcceptScheduledTurn(normalizedSessionId)) return true;
      const session = normalizedSessionId ? sessionService.get(normalizedSessionId) : null;
      if (!session?.tracked || !isTrackedAgentCliToolType(session.toolType)) return false;
      if (isOwnedByLivePeerRuntime(session)) return false;
      if (!live) return false;
      const provider = session.resumeMetadata?.provider
        ?? providerFromTool(session.toolType ?? live[1].toolTypeHint);
      // A CLI that ADE cannot name (a Devin launch without resume metadata)
      // has no prompt that ADE can read either.
      if (provider == null || !agentCliReadsFreePrompt(provider)) return true;
      return (agentCliInputReadiness(normalizedSessionId, provider)?.markerVisible ?? false)
        && agentCliMainTurnEndedAndSettled(live[1]);
    },

    async sendToSession(args: PtySendToSessionArgs): Promise<PtySendToSessionResult> {
      const sessionId = typeof args.sessionId === "string" ? args.sessionId.trim() : "";
      const text = typeof args.text === "string" ? args.text.trim() : "";
      if (!sessionId) throw new Error("Session id is required.");
      if (!text) throw new Error("Message text is required.");

      const session = sessionService.get(sessionId);
      assertAgentCliSessionAction(sessionId, session, "continued");
      if (session && isOwnedByLivePeerRuntime(session)) {
        throw ptySendPreDeliveryError(
          `Terminal session '${sessionId}' is owned by another live ${BRAND.NAME} runtime.`,
        );
      }
      const writeSubmittedText = async (
        targetSessionId: string,
        inputText: string,
        /** Null for a running CLI that ADE cannot name (a Devin launch without resume metadata). */
        provider: TerminalResumeProvider | null,
        options: {
          waitForReady?: boolean;
          /** The CLI was just (re)started for this message: wait as for a launch's first message. */
          launched?: boolean;
        } = {},
      ): Promise<boolean> => {
        const previous = submitInputFlights.get(targetSessionId) ?? Promise.resolve(true);
        const submitKey = AGENT_CLI_LINE_SUBMIT_KEY;
        const flight = previous
          .catch(() => true)
          .then(async () => {
            if (options.waitForReady && provider) {
              // A resumed Copilot, Kimi or Qwen is ready only by its launch
              // markers. A resumed Codex build that never reports OSC 7501 is
              // let in by the screen alone only after its composer has shown
              // for CODEX_CLI_FIRST_STATE_WAIT_MS, which a 20 s wait never
              // reaches, so a launch waits as long as Codex's first message.
              const ready = await waitForAgentCliInputReady(
                targetSessionId,
                provider,
                options.launched && (provider === "codex" || !agentCliReadsFreePrompt(provider))
                  ? AGENT_CLI_RESUME_READY_TIMEOUT_MS
                  : AGENT_CLI_READY_TIMEOUT_MS,
                { launch: options.launched === true },
              );
              if (!ready) return false;
            }
            const textWritten = await writeAgentCliInput(
              (data) => service.writeBySessionId(targetSessionId, data),
              inputText,
              provider,
            );
            if (!textWritten) return false;
            if (provider === "codex") {
              const codexEntry = liveEntryBySessionId(targetSessionId)?.[1];
              if (!codexEntry) return false;
              return await submitCodexPaste(codexEntry, inputText, () =>
                service.writeBySessionId(targetSessionId, submitKey));
            }
            await delay(agentCliSubmitDelayMs(provider, agentCliTextNeedsPaste(provider, inputText)));
            return service.writeBySessionId(targetSessionId, submitKey);
          });
        submitInputFlights.set(targetSessionId, flight);
        try {
          return await flight;
        } finally {
          if (submitInputFlights.get(targetSessionId) === flight) {
            submitInputFlights.delete(targetSessionId);
          }
        }
      };

      const live = liveEntryBySessionId(sessionId);
      if (live) {
        const [ptyId, entry] = live;
        // A running CLI takes typed text without a provider ADE can name: only
        // a resume needs one.
        const provider = session?.resumeMetadata?.provider ?? providerFromTool(session?.toolType ?? entry.toolTypeHint);
        // Typing into a launch dialog would answer it (a folder trust, or
        // Antigravity's terms and data-use consent), so nothing is typed.
        if (provider && launchDialogVisible(entry, provider)) {
          throw ptySendPreDeliveryError(answeringLaunchDialog(entry, provider)
            ? `${launchDialogDescription(entry, provider)}, and ${BRAND.NAME} is answering it. Send your message again in a moment.`
            : `${launchDialogDescription(entry, provider)}. Answer it in the terminal, then send your message again; ${BRAND.NAME} did not type it.`);
        }
        // Nor into a vendor's consent, first-run or sign-in question: the Enter would answer it.
        if (vendorQuestionOnScreen(entry, provider)) {
          const label = provider ? LAUNCH_PROFILE_TITLE[provider] ?? provider : "The CLI";
          throw ptySendPreDeliveryError(`${label} is asking a question of its own. Answer it in the terminal, then send your message again; ${BRAND.NAME} did not type it.`);
        }
        // DAEX's own restart message never names the session or becomes its goal.
        if (isCliRestartMessage(text)) entry.cliTitleSkipNextLine = true;
        const written = await writeSubmittedText(sessionId, text, provider, {
          waitForReady: provider === "cursor",
        });
        if (!written) throw new Error(`Terminal session '${sessionId}' is not accepting input.`);
        return buildSessionActionResult(
          { ptyId, sessionId, pid: entry.pty.pid ?? null },
          { resumed: false, reusedExistingRuntime: true },
        );
      }

      const resolvedResume = await resolveEndedResumeSession(sessionId, session);
      let resumableSession = resolvedResume.session;
      const provider = resolvedResume.provider;
      const overrides = resumeLaunchOverrides(args);
      const resetsStoredCodexPermissionProfile = provider === "codex"
        && overrides.permissionMode !== undefined;
      const launchOverridePatch = {
        ...(overrides.model !== undefined ? { model: overrides.model } : {}),
        ...(overrides.reasoningEffort !== undefined ? { reasoningEffort: overrides.reasoningEffort } : {}),
        ...(overrides.fastMode !== undefined ? { fastMode: overrides.fastMode } : {}),
        ...(overrides.permissionMode !== undefined ? { permissionMode: overrides.permissionMode } : {}),
        ...(overrides.codexApprovalPolicy !== undefined
          ? { codexApprovalPolicy: overrides.codexApprovalPolicy }
          : resetsStoredCodexPermissionProfile
            ? { codexApprovalPolicy: null }
            : {}),
        ...(overrides.codexSandbox !== undefined
          ? { codexSandbox: overrides.codexSandbox }
          : resetsStoredCodexPermissionProfile
            ? { codexSandbox: null }
            : {}),
        ...(overrides.codexConfigSource !== undefined
          ? { codexConfigSource: overrides.codexConfigSource }
          : resetsStoredCodexPermissionProfile
            ? { codexConfigSource: null }
            : {}),
      };
      if (resumableSession.resumeMetadata && Object.keys(launchOverridePatch).length > 0) {
        resumableSession = sessionService.updateMeta({
          sessionId,
          resumeMetadata: {
            ...resumableSession.resumeMetadata,
            launch: {
              ...resumableSession.resumeMetadata.launch,
              ...launchOverridePatch,
            },
          },
        }) ?? resumableSession;
      }
      await awaitCliLogin(provider);
      const codexComputerUse = provider === "codex"
        ? await resolveCodexComputerUseMcpConfig()
        : null;
      await prepareResumePresetLaunch(provider, resumableSession.resumeMetadata);
      const resumeUserMcp = await resolveResumeUserMcp(resumableSession, provider);
      // Resolve Computer Use before this single-flight snapshot. Once the
      // snapshot is taken, command construction and flight creation must stay
      // synchronous so a concurrent send cannot also assume its prompt will be
      // embedded in the newly launched command.
      const resumeFlightAlreadyInProgress = resumeRuntimeFlights.has(sessionId);
      const builtResume = buildResumeCommandForSession(
        resumableSession,
        provider,
        {
          ...overrides,
          ...(!resumeFlightAlreadyInProgress ? { prompt: text } : {}),
        },
        codexComputerUse,
        resumeUserMcp,
      );
      const promptAtLaunch = !resumeFlightAlreadyInProgress
        && builtResume.promptAtLaunch;
      const resumeLaunch = builtResume.launch;
      if (!resumeLaunch) {
        throw ptySendPreDeliveryError(`Terminal session '${sessionId}' does not have a resume command.`);
      }

      const { flight, created: resumeFlightCreated } = getOrCreateResumeFlight(
        resumableSession,
        resumeLaunch,
        args,
        promptAtLaunch,
        builtResume.neverPrompted,
      );
      const created = await flight;
      // Held from launch: an exit removes the entry from the map, and the
      // failure below reads the code it recorded.
      const launchedEntry = ptys.get(created.ptyId);
      // The message itself may be embedded in the provider's launch command,
      // so there is not always a later PTY write that can mark the new turn.
      // Wait until launch succeeds before clearing the previous turn's state.
      clearTrackedCliTurnStartMarkers(sessionId);
      if (promptAtLaunch) {
        // This prompt was accepted as part of the launched command, so there
        // will be no Enter write to clear its prior activity report.
        sessionService.clearSessionActivity(sessionId);
        return buildSessionActionResult(created, { resumed: true, reusedExistingRuntime: false });
      }

      const written = await writeSubmittedText(created.sessionId, text, provider, {
        waitForReady: process.platform === "win32"
          || provider === "cursor"
          || resumeFlightAlreadyInProgress
          || !resumeFlightCreated,
        launched: true,
      });
      if (!written) {
        // The usual cause: the resumed CLI ended before its prompt was ready
        // (Sentry ADE-DESKTOP-D9, Windows, at ~2 s). Say so, with its exit
        // code, so the person and the report can tell it from a stuck prompt.
        const exited = !liveEntryBySessionId(created.sessionId);
        // The resumed process's own code: the session row may show the prior run's.
        const exitCode = exited ? launchedEntry?.processExitCode ?? null : null;
        logger.warn("pty.resume_send_input_failed_preserved", {
          sessionId,
          ptyId: created.ptyId,
          provider,
          exited,
          exitCode,
        });
        throw new Error(exited
          ? `Terminal session '${sessionId}' could not receive the message: its ${provider} CLI exited${exitCode != null ? ` (exit code ${exitCode})` : ""} before it was ready.`
          : `Terminal session '${sessionId}' could not receive the message.`);
      }

      return buildSessionActionResult(created, { resumed: true, reusedExistingRuntime: false });
    },

    async resumeSession(
      args: PtyResumeSessionArgs,
      options?: {
        /**
         * Set only by the reopen after a restart. Any other resume (a person, a
         * failed move) breaks the row of reopens after crashes, so it starts
         * that count again (`cliReopenAfterRestart.ts`).
         */
        reopenAfterRestart?: boolean;
        /**
         * The stopped process never got a prompt (`cliNeverPrompted`, from the
         * planned-stop list): the reopened row reads Ready, whatever the
         * provider's own files say.
         */
        neverPrompted?: boolean;
      },
    ): Promise<PtyResumeSessionResult & { neverPrompted?: boolean }> {
      const sessionId = typeof args.sessionId === "string" ? args.sessionId.trim() : "";
      if (!sessionId) throw new Error("Session id is required.");
      if (!options?.reopenAfterRestart) {
        try {
          resetCliCrashReopenCount(projectRoot, [sessionId]);
        } catch (error) {
          // The count left behind only keeps this session from reopening after
          // more crashes until it expires; the resume goes on.
          logger.warn("pty.cli_reopen_count_reset_failed", {
            sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      const session = sessionService.get(sessionId);
      assertAgentCliSessionAction(sessionId, session, "resumed");

      const live = liveEntryBySessionId(sessionId);
      if (live) {
        const [ptyId, entry] = live;
        return buildSessionActionResult(
          { ptyId, sessionId, pid: entry.pty.pid ?? null },
          { resumed: false, reusedExistingRuntime: true },
        );
      }

      const { session: resumableSession, provider } = await resolveEndedResumeSession(sessionId, session);
      await awaitCliLogin(provider);
      const codexComputerUse = provider === "codex"
        ? await resolveCodexComputerUseMcpConfig()
        : null;
      await prepareResumePresetLaunch(provider, resumableSession.resumeMetadata);
      const resumeUserMcp = await resolveResumeUserMcp(resumableSession, provider);
      const { launch: resumeLaunch, neverPrompted } = buildResumeCommandForSession(
        resumableSession,
        provider,
        resumeLaunchOverrides(args),
        codexComputerUse,
        resumeUserMcp,
      );
      if (!resumeLaunch) {
        throw new Error(`Terminal session '${sessionId}' does not have a resume command.`);
      }

      const reopensNeverPrompted = neverPrompted || options?.neverPrompted === true;
      const { flight } = getOrCreateResumeFlight(resumableSession, resumeLaunch, args, false, reopensNeverPrompted);
      const created = await flight;
      return {
        ...buildSessionActionResult(created, { resumed: true, reusedExistingRuntime: false }),
        ...(reopensNeverPrompted ? { neverPrompted: true } : {}),
      };
    },

    /**
     * Write one line of ADE's own into a live session's terminal, as the line
     * for a CLI download does: every viewer of the session (this desktop,
     * another computer, a phone) sees it, and the transcript keeps it. False
     * when the session has no live terminal here.
     */
    showSessionNotice(sessionId: string, text: string): boolean {
      const live = liveEntryBySessionId(sessionId.trim());
      const line = text.replace(/[\r\n]+/g, " ").trim();
      if (!live || live[1].disposed || !line || !live[1].processOutputData) return false;
      // On a line of its own: the output before it may not end in a newline.
      live[1].processOutputData(`\r\n${line}\r\n`);
      return true;
    },

    /**
     * Stop a tracked agent CLI's running turn with the provider's own cancel
     * key, leaving the process up (`ade chat interrupt` on a CLI session):
     * Esc for most TUIs, Esc twice for OpenCode and Devin, Ctrl-C for Cursor,
     * Copilot and Grok (`agentCliInterruptKeys`). Nothing is sent while the
     * CLI sits at a free prompt: a stray Ctrl-C there can exit Cursor, and
     * Devin's double Esc there opens its revert picker.
     */
    async interruptAgentCli(sessionId: string): Promise<AgentCliInterruptResult> {
      const normalizedSessionId = sessionId.trim();
      const session = normalizedSessionId ? sessionService.get(normalizedSessionId) : null;
      assertAgentCliSessionAction(normalizedSessionId, session, "interrupted");
      if (session && isOwnedByLivePeerRuntime(session)) {
        throw new Error(`Terminal session '${normalizedSessionId}' runs under another live ${BRAND.NAME} runtime; stop it from there.`);
      }
      const live = liveEntryBySessionId(normalizedSessionId);
      const provider = session?.resumeMetadata?.provider ?? providerFromTool(session?.toolType ?? live?.[1].toolTypeHint);
      if (!live || !provider) return { live: Boolean(live), interrupted: false, key: null };
      const [, entry] = live;
      const busy = runtimeStates.get(normalizedSessionId)?.state !== "idle"
        || !agentCliInputReadyNow(normalizedSessionId, provider);
      if (!busy) return { live: true, interrupted: false, key: null };
      const { keys, label } = agentCliInterruptKeys(provider);
      for (const [index, key] of keys.entries()) {
        if (index > 0) await delay(AGENT_CLI_REPEAT_CANCEL_KEY_DELAY_MS);
        if (entry.disposed) break;
        // The same note a person's Esc gets, so a CLI with no interrupt
        // signal of its own (Claude) ends its turn after the short quiet.
        noteCliTurnInput(entry, key, false);
        entry.pty.write(key);
      }
      logger.info("pty.agent_cli_interrupted", { sessionId: normalizedSessionId, provider, key: label });
      return { live: true, interrupted: true, key: label };
    },

    /**
     * Relaunch a tracked agent CLI in the same session row, resuming the
     * provider's own conversation (`ade chat restart` / `update` /
     * `switch-account` on a CLI). New launch settings and a new account are
     * saved on the row first, so every later resume keeps them. Refused
     * before anything is stopped when the CLI has nothing to resume, or when
     * its resume command cannot carry a requested setting.
     */
    async restartAgentCli(
      args: PtyRestartAgentCliArgs,
      options: {
        /**
         * Runs once the old process has let go of its conversation and before
         * the relaunch (an account switch copies the conversation here). When
         * it throws, the CLI relaunches with its previous settings and the
         * error is rethrown.
         */
        beforeResume?: () => Promise<void>;
      } = {},
    ): Promise<PtyRestartAgentCliResult> {
      const sessionId = typeof args.sessionId === "string" ? args.sessionId.trim() : "";
      if (!sessionId) throw new Error("Session id is required.");
      const session = sessionService.get(sessionId);
      assertAgentCliSessionAction(sessionId, session, "restarted");
      if (session && isOwnedByLivePeerRuntime(session)) {
        throw new Error(`Terminal session '${sessionId}' runs under another live ${BRAND.NAME} runtime; restart it from there.`);
      }
      if (session?.archivedAt) {
        throw markExpected(new Error(`Terminal session '${sessionId}' is archived. Unarchive it before restarting it.`), "user");
      }
      const { session: resolved, provider } = await resolveEndedResumeSession(sessionId, session);
      const overrides = resumeLaunchOverrides(args);
      const instanceId = typeof args.instanceId === "string" ? args.instanceId.trim() : "";
      const metadata = resolved.resumeMetadata ?? null;
      // A setting the provider's resume command cannot carry would be dropped
      // without a word; refuse it instead, naming the setting.
      if (metadata) {
        const baseline = buildTrackedCliResumeCommand(metadata);
        const unsupported = (["model", "reasoningEffort", "permissionMode"] as const).filter((field) => {
          const value = overrides[field];
          if (value === undefined || value === metadata.launch?.[field]) return false;
          return buildTrackedCliResumeCommand({ ...metadata, launch: { ...metadata.launch, [field]: value } }) === baseline;
        });
        if (unsupported.length) {
          const names: Record<(typeof unsupported)[number], string> = {
            model: "model",
            reasoningEffort: "reasoning effort",
            permissionMode: "permission mode",
          };
          throw markExpected(new Error(
            `${resumeProviderDisplayName(provider)} CLI cannot change its ${unsupported.map((field) => names[field]).join(" or ")} when it resumes. Start a new session with the setting you want.`,
          ), "user");
        }
      } else if (instanceId || Object.values(overrides).some((value) => value !== undefined)) {
        throw markExpected(new Error(
          `Terminal session '${sessionId}' predates ${BRAND.NAME}'s saved launch settings, so they cannot be changed. Start a new session with the setting you want.`,
        ), "user");
      }
      if (args.requireIdle && liveEntryBySessionId(sessionId) && service.canAcceptScheduledTurn(sessionId) !== true) {
        throw markExpected(new Error(
          `A turn is running in this CLI, and this change relaunches it. Wait for the turn to end, or stop it first with \`ade chat interrupt ${sessionId}\`.`,
        ), "user");
      }
      if (metadata) {
        const resetsCodexProfile = provider === "codex" && overrides.permissionMode !== undefined;
        const launchPatch = {
          ...(overrides.model !== undefined ? { model: overrides.model } : {}),
          ...(overrides.reasoningEffort !== undefined ? { reasoningEffort: overrides.reasoningEffort } : {}),
          ...(overrides.fastMode !== undefined ? { fastMode: overrides.fastMode } : {}),
          ...(overrides.permissionMode !== undefined ? { permissionMode: overrides.permissionMode } : {}),
          ...(overrides.codexApprovalPolicy !== undefined
            ? { codexApprovalPolicy: overrides.codexApprovalPolicy }
            : resetsCodexProfile ? { codexApprovalPolicy: null } : {}),
          ...(overrides.codexSandbox !== undefined
            ? { codexSandbox: overrides.codexSandbox }
            : resetsCodexProfile ? { codexSandbox: null } : {}),
          ...(overrides.codexConfigSource !== undefined
            ? { codexConfigSource: overrides.codexConfigSource }
            : resetsCodexProfile ? { codexConfigSource: null } : {}),
          ...(instanceId ? { instanceId } : {}),
        };
        if (Object.keys(launchPatch).length > 0) {
          sessionService.updateMeta({
            sessionId,
            resumeMetadata: {
              ...metadata,
              ...(instanceId ? { instanceId } : {}),
              launch: { ...metadata.launch, ...launchPatch },
            },
          });
        }
      }
      const live = liveEntryBySessionId(sessionId);
      if (live) {
        const [ptyId, entry] = live;
        const pid = entry.pty.pid ?? null;
        service.dispose({ ptyId, sessionId });
        // The old process must let go of the conversation before the resumed
        // one opens it; two writers on one provider session corrupt it.
        if (pid != null) await waitForProcessExit(pid, AGENT_CLI_RESTART_EXIT_WAIT_MS);
      }
      if (options.beforeResume) {
        try {
          await options.beforeResume();
        } catch (error) {
          // Back as it was: the saved settings and a CLI on them.
          if (metadata) sessionService.updateMeta({ sessionId, resumeMetadata: metadata });
          await service.resumeSession({
            sessionId,
            ...(args.cols != null ? { cols: args.cols } : {}),
            ...(args.rows != null ? { rows: args.rows } : {}),
          }).catch((resumeError: unknown) => {
            logger.warn("pty.agent_cli_restart_rollback_failed", {
              sessionId,
              error: resumeError instanceof Error ? resumeError.message : String(resumeError),
            });
          });
          throw error;
        }
      }
      const resumed = await service.resumeSession({
        sessionId,
        ...(args.cols != null ? { cols: args.cols } : {}),
        ...(args.rows != null ? { rows: args.rows } : {}),
        ...overrides,
      });
      logger.info("pty.agent_cli_restarted", {
        sessionId,
        provider,
        stoppedProcess: Boolean(live),
        accountChanged: Boolean(instanceId),
      });
      return { ...resumed, stoppedProcess: Boolean(live) };
    },

    /**
     * Ends a tracked agent CLI's wait on its sign-in (`signInNeeded` on its
     * row), on the machine that runs it. `signed-in`: a CLI held before it
     * started starts now; one that opened signed out starts again; the held
     * first message goes in once either way. `open-anyway`: the held CLI
     * starts as it is, or the open one keeps its own sign-in screen and the
     * first message goes in once its prompt opens. A second call finds no
     * wait and changes nothing.
     */
    async releaseSignInHold(args: PtyReleaseSignInHoldArgs): Promise<PtyReleaseSignInHoldResult> {
      const sessionId = typeof args?.sessionId === "string" ? args.sessionId.trim() : "";
      if (!sessionId) throw new Error("Session id is required.");
      const action: PtyReleaseSignInHoldArgs["action"] = args?.action === "open-anyway" ? "open-anyway" : "signed-in";
      const entry = liveEntryBySessionId(sessionId)?.[1] ?? null;
      const hold = entry?.signInHold ?? null;
      if (!entry || !hold) return { released: false };
      entry.signInHold = null;
      logger.info("pty.sign_in_hold_released", {
        sessionId,
        provider: hold.need.provider,
        reason: hold.need.reason,
        action,
      });
      announceSignInHold(entry);
      await hold.release(action);
      return { released: true };
    },

    /**
     * Name a tracked agent CLI from its first prompt and what it has done
     * since (`ade chat generate-names` on a CLI). Asked for by name, so it
     * replaces a user's rename and is kept as theirs, as for chats.
     */
    async regenerateAgentCliTitle(sessionId: string): Promise<{ title: string | null; modelId: string | null; error: string | null }> {
      const normalizedSessionId = sessionId.trim();
      const session = normalizedSessionId ? sessionService.get(normalizedSessionId) : null;
      assertAgentCliSessionAction(normalizedSessionId, session, "renamed");
      if (!session) return { title: null, modelId: null, error: "Session not found." };
      if (!aiIntegrationService || aiIntegrationService.getMode() === "guest") {
        return { title: null, modelId: null, error: "AI naming is not available on this machine." };
      }
      const liveEntry = liveEntryBySessionId(normalizedSessionId)?.[1] ?? null;
      const output = stripAnsi(
        liveEntry
          ? readRecentOutputTail(liveEntry)
          : await sessionService.readTranscriptTail(session.transcriptPath, 16_000, { raw: true }).catch(() => ""),
      ).replace(/\r/g, "\n").trim().slice(-4000);
      const seed = session.goal?.trim() ?? "";
      if (!seed && !output) return { title: null, modelId: null, error: "The session has no prompt or output to name it from yet." };
      const titleModelIds = resolveCliTitleModelIds(session);
      if (!titleModelIds.length) return { title: null, modelId: null, error: "No model is available to name this session." };
      const prompt = [
        "Write a concise title for this CLI coding session.",
        "Return only plain text, max 80 characters, no punctuation at the end.",
        "Base it on what the session is actually doing, not the literal opening words.",
        "",
        `Lane: ${session.laneName?.trim() || "Current lane"}`,
        `Session type: ${session.toolType ?? "terminal"}`,
        ...(seed ? ["Primary request (first submitted user input):", seed] : []),
        ...(output ? ["", "Session output so far:", output] : []),
      ].join("\n");
      let lastError: string | null = null;
      let usedModelId: string | null = null;
      const capturedAi = aiIntegrationService;
      const title = await tryCliAiModels(titleModelIds, async (modelId) => {
        const result = await capturedAi.summarizeTerminal({
          cwd: liveEntry?.boundCwd || liveEntry?.laneWorktreePath || resolveSessionRunCwd(session) || projectRoot,
          prompt,
          taskType: "session_title",
          timeoutMs: PTY_AI_TITLE_TIMEOUT_MS,
          model: modelId,
        });
        const sanitized = sanitizeGeneratedCliTitle(result.text);
        if (sanitized) usedModelId = modelId;
        return sanitized;
      }, (_modelId, error) => {
        lastError = error instanceof Error ? error.message : String(error);
      });
      if (!title) return { title: null, modelId: null, error: lastError ?? "No model produced a usable title." };
      sessionService.updateMeta({ sessionId: normalizedSessionId, title, manuallyNamed: true });
      return { title, modelId: usedModelId, error: null };
    },

    /**
     * Whether App Control may run its next launch in this ended shell. See
     * `agentShellCleanup.canRelaunchIn`; also false while a process still
     * holds the shell.
     */
    canRelaunchAgentShell(sessionId: string, scope: AgentShellRelaunchScope): boolean {
      if (!sessionId || liveEntryBySessionId(sessionId)) return false;
      try {
        return sessionService.agentShells.canRelaunchIn(sessionId, scope);
      } catch (error) {
        logger.warn("pty.agent_shell_relaunch_check_failed", { sessionId, error: String(error) });
        return false;
      }
    },

    /** Keeps the dead-shell sweep off a shell a relaunch is about to reuse. */
    holdAgentShell(sessionId: string): () => void {
      return sessionService.agentShells.hold(sessionId);
    },

    /** See `agentShellCleanup.markRetiredByAde`; App Control's handle on it. */
    retireAgentShell({ sessionId, reason }: { sessionId: string; reason: AgentShellRetireReason }): void {
      try {
        sessionService.agentShells.markRetiredByAde(sessionId, reason);
      } catch (error) {
        logger.warn("pty.agent_shell_retire_failed", { sessionId, error: String(error) });
      }
    },

    write({ ptyId, data, inputOrigin }: { ptyId: string; data: string; inputOrigin?: unknown }): boolean {
      const entry = ptys.get(ptyId);
      if (!entry) return false;
      // Enter in a CLI chat is a message sent: remember which desktop sent it
      // (or that nobody can tell, when it came without a stamp).
      if (/[\r\n]/.test(data)) noteSessionInputOrigin(entry.sessionId, inputOrigin);
      // A terminal's own reply (a CLI's startup query, a focus change) is
      // passed through but is not the user typing.
      const terminalReport = writeIsTerminalReport(data);
      try {
        if (terminalReport) {
          entry.pty.write(data);
        } else {
          markPtyUserInput(entry, data);
          claimAgentShellForUser(entry, data);
          entry.pty.write(data);
        }
      } catch (err) {
        logger.warn("pty.write_failed", { ptyId, err: String(err) });
        return false;
      }
      if (!terminalReport) {
        // The bytes are out. What follows is bookkeeping, and a database or
        // title failure here must not report the user's line as not sent.
        try {
          clearCommittedCliActivity(entry, data);
          tryCliUserTitleFromWrite(entry, data);
          setRuntimeState(entry.sessionId, "running");
          scheduleIdleTransition(entry.sessionId);
        } catch (err) {
          logger.warn("pty.write_bookkeeping_failed", { ptyId, err: String(err) });
        }
      }
      return true;
    },

    typeLineIntoAgentCli,

    /**
     * The newest reply text a live CLI's own events carried for its current
     * turn (OpenCode's `session.text.ended`), or null: no live terminal, no
     * such events for this CLI, or no reply since the last submitted line.
     */
    readCliReplyText(sessionId: string): string | null {
      const live = liveEntryBySessionId(sessionId);
      return live?.[1].cliReplyText ?? null;
    },

    /**
     * The line the person last sent to a live CLI (its current or last
     * turn's prompt), or null: no live terminal, or nothing sent yet. A CLI
     * child's report reads its screen only after this line's echo.
     */
    readCliTurnPrompt(sessionId: string): string | null {
      const live = liveEntryBySessionId(sessionId);
      return live?.[1].cliLastSentPrompt ?? null;
    },

    markSessionAttentionRequested(sessionId: string): void {
      const live = liveEntryBySessionId(sessionId);
      if (live) live[1].attentionRequested = true;
    },

    setSessionRuntimeState(sessionId: string, runtimeState: TerminalRuntimeState): boolean {
      const live = liveEntryBySessionId(sessionId);
      if (!live) return false;
      const [, entry] = live;
      setRuntimeState(sessionId, runtimeState);
      if (runtimeState === "running") {
        scheduleIdleTransition(sessionId);
      } else {
        clearIdleTimer(sessionId);
      }
      emitRuntimeSignalThrottled(entry, runtimeState);
      return true;
    },

    listTerminals(args: ChatTerminalListArgs = {}): ChatTerminalSession[] {
      const chatSessionId = cleanOptionalId(args.chatSessionId);
      const laneId = cleanOptionalId(args.laneId);
      const limit = typeof args.limit === "number" && Number.isFinite(args.limit)
        ? Math.max(1, Math.min(500, Math.floor(args.limit)))
        : 200;
      const includeArchived = args.includeArchived === true;
      // Archived rows (a lane's old shells, another machine's background work)
      // never take a live row's place in the window. A chat's own shells are
      // also read by their stored owner, so newer rows of other chats cannot
      // push them out of it.
      const windowArgs = {
        ...(laneId ? { laneId } : {}),
        ...(includeArchived ? {} : { includeArchived: false }),
        limit,
      };
      const windowRows = sessionService.list(windowArgs);
      const inWindow = new Set(windowRows.map((row) => row.id));
      const ownRows = chatSessionId
        ? sessionService.list({ ...windowArgs, chatSessionId }).filter((row) => !inWindow.has(row.id))
        : [];
      const summaries = service.enrichSessions([...windowRows, ...ownRows]);
      return summaries
        .filter((summary) => !isPersistedChatToolType(summary.toolType))
        .filter((summary) => includeArchived || !summary.archivedAt)
        .filter((summary) => {
          if (!chatSessionId) return true;
          const linkedChatSessionId = terminalChatSessions.get(summary.id)
            ?? liveEntryBySessionId(summary.id)?.[1].chatSessionId
            ?? summary.chatSessionId
            ?? null;
          return linkedChatSessionId === chatSessionId;
        })
        .map(terminalSessionFromSummary)
        .sort((a, b) => {
          if (a.active !== b.active) return a.active ? -1 : 1;
          const aRunning = a.status === "running";
          const bRunning = b.status === "running";
          if (aRunning !== bRunning) return aRunning ? -1 : 1;
          return Date.parse(b.startedAt) - Date.parse(a.startedAt);
        })
        .slice(0, limit);
    },

    activeForChat(args?: Partial<ChatTerminalActiveForChatArgs> | null): ChatTerminalSession | null {
      const chatSessionId = cleanOptionalId(args?.chatSessionId);
      if (!chatSessionId) return null;
      const chatCli = activeChatCliEntryFor(chatSessionId);
      if (chatCli) {
        const session = sessionService.get(chatCli.sessionId);
        if (session) {
          promoteActiveChatCliTerminal(chatSessionId, chatCli.sessionId, session.toolType);
          return terminalSessionFromSummary(session);
        }
      }
      const auxiliary = activeAuxiliaryEntryFor(chatSessionId);
      if (!auxiliary) return null;
      const session = sessionService.get(auxiliary.sessionId);
      return session ? terminalSessionFromSummary(session) : null;
    },

    async reattachChatCli(args: ChatTerminalReattachArgs): Promise<ChatTerminalReattachResult> {
      const chatSessionId = cleanOptionalId(args?.chatSessionId);
      if (!chatSessionId) throw new Error("terminal.reattachChatCli requires chatSessionId.");

      // Fast path: an existing live PTY is already bound. Skip the dedup map to
      // keep the no-op cost low.
      const liveChatCli = activeChatCliEntryFor(chatSessionId);
      if (liveChatCli) {
        const liveActive = liveEntryBySessionId(liveChatCli.sessionId);
        if (liveActive) {
          promoteActiveChatCliTerminal(chatSessionId, liveChatCli.sessionId, liveChatCli.toolTypeHint);
          return {
            terminalId: liveChatCli.sessionId,
            ptyId: liveActive[0],
            pid: liveActive[1].pty.pid ?? null,
            relaunched: false,
          };
        }
      }

      // Single-flight dedup: concurrent callers (chat composer + App Control,
      // rapid sends, etc.) must not each launch a fresh `claude --resume` PTY.
      // Whoever wins the create wins; everyone else awaits the same Promise.
      const existing = reattachChatCliFlights.get(chatSessionId);
      if (existing) return existing;

      const flight = (async (): Promise<ChatTerminalReattachResult> => {
        // For chat-CLI sessions the chat session id and terminal session id are the same.
        let session = sessionService.get(chatSessionId);
        if (!session) {
          throw new Error(`Chat CLI session '${chatSessionId}' was not found.`);
        }
        if (!session.tracked) {
          throw new Error(`Chat CLI session '${chatSessionId}' is not tracked and cannot be reattached.`);
        }
        if (!isPersistedChatToolType(session.toolType)) {
          throw new Error(`Session '${chatSessionId}' is not a chat CLI session.`);
        }
        // agy's `--continue` opens the newest conversation in the folder, which
        // may be another chat's: Antigravity reattaches only by its own id.
        if (providerFromTool(session.toolType) === "antigravity" && !resumeTargetIdForProvider(session, "antigravity")) {
          const backfilled = await tryBackfillResumeTarget(
            chatSessionId,
            session.toolType,
            "resume-launch",
            resolveSessionRunCwd(session),
          );
          session = (backfilled ? sessionService.get(chatSessionId) : null) ?? session;
          if (!resumeTargetIdForProvider(session, "antigravity")) {
            throw markExpected(new Error(
              `Antigravity exited before ${BRAND.NAME} could capture its conversation. Start a new Antigravity chat.`,
            ), "user");
          }
        }

        const parsedResumeCommand = parseTrackedCliResumeCommand(
          session.resumeCommand,
          session.toolType,
        );
        const provider = session.resumeMetadata?.provider
          ?? parsedResumeCommand?.provider
          ?? providerFromTool(session.toolType);
        const metadata = session.resumeMetadata
          ?? (parsedResumeCommand && provider
            ? {
                provider,
                targetKind: provider === "codex" ? "thread" : "session",
                targetId: parsedResumeCommand.targetId,
                launch: parseTrackedCliLaunchConfig(
                  session.resumeCommand ?? "",
                  session.toolType,
                ) ?? {},
              } satisfies TerminalResumeMetadata
            : null);
        // `chat:<provider>[:<id>]` marks a chat ADE drives through an SDK or
        // protocol: it has no CLI to relaunch, and run as a shell command it
        // only fails (exit 127) and stamps the live chat's row `failed`, which
        // then makes its scheduled work, update resume included, read as ended.
        if (!metadata && /^chat:/i.test(session.resumeCommand?.trim() ?? "")) {
          logger.info("pty.reattach_chat_cli_refused", { chatSessionId, toolType: session.toolType, reason: "sdk_chat" });
          throw markExpected(new Error(`Session '${chatSessionId}' is an agent chat, not a CLI session; it has no terminal to reattach.`), "user");
        }
        await awaitCliLogin(provider);
        const codexComputerUse = metadata?.provider === "codex"
          ? await resolveCodexComputerUseMcpConfig()
          : null;
        const reattachInstance = metadata
          ? resolveProviderInstanceForLaunch(metadata.provider, trackedCliResumeInstanceId(metadata))
          : null;
        if (metadata) await prepareResumePresetLaunch(metadata.provider, metadata);
        const reattachPreset = metadata
          ? resolveResumePresetLaunch(metadata.provider, metadata)
          : null;
        const reattachUserMcp = metadata
          ? await resolveTrackedCliUserMcp({
            provider: metadata.provider,
            cwd: resolveSessionRunCwd(session),
            projectRoot,
            instance: reattachInstance,
            presetEnv: reattachPreset?.env ?? null,
          })
          : null;
        const resumeOverrides = {
          ...(metadata?.provider === "codex" ? { codexComputerUse } : {}),
          ...(reattachInstance ? { instance: reattachInstance } : {}),
          ...(reattachPreset ? { preset: reattachPreset } : {}),
          ...(reattachUserMcp ? { userMcp: reattachUserMcp } : {}),
        };
        const resumeLaunch = withHarnessPresetEnv(withProviderInstanceEnv(
          metadata && process.platform === "win32"
            ? buildTrackedCliResumeLaunchCommand(
                metadata,
                resumeOverrides,
                { platform: "win32" },
              )
            : (() => {
                const command = metadata
                  ? buildTrackedCliResumeCommand(metadata, resumeOverrides)
                  : normalizeResumeCommand(session.resumeCommand, session.toolType);
                return command ? legacyResumeLaunch(command) : null;
              })(),
          reattachInstance,
        ), reattachPreset);
        if (!resumeLaunch) {
          throw new Error(`Chat CLI session '${chatSessionId}' has no resume command available.`);
        }

        const { cols, rows } = clampDims(
          typeof args.cols === "number" ? args.cols : PTY_SEND_DEFAULT_COLS,
          typeof args.rows === "number" ? args.rows : PTY_SEND_DEFAULT_ROWS,
        );

        const created = await service.create({
          sessionId: chatSessionId,
          laneId: session.laneId,
          chatSessionId,
          cols,
          rows,
          title: session.title || session.goal || "Chat CLI",
          tracked: true,
          toolType: session.toolType,
          startupCommand: resumeLaunch.startupCommand,
          ...(resumeLaunch.command ? { command: resumeLaunch.command } : {}),
          args: resumeLaunch.args,
          ...(resumeLaunch.env ? { env: resumeLaunch.env } : {}),
        });

        logger.info("pty.reattach_chat_cli", {
          chatSessionId,
          toolType: session.toolType,
        });

        return {
          terminalId: created.sessionId,
          ptyId: created.ptyId,
          pid: created.pid,
          relaunched: true,
        };
      })();

      reattachChatCliFlights.set(chatSessionId, flight);
      try {
        return await flight;
      } finally {
        if (reattachChatCliFlights.get(chatSessionId) === flight) {
          reattachChatCliFlights.delete(chatSessionId);
        }
      }
    },

    async readTerminal(args: ChatTerminalReadArgs = {}): Promise<ChatTerminalReadResult> {
      const terminalId = resolveTerminalId(args);
      if (!terminalId) throw new AdeExpectedError("terminal.read requires terminalId, ptyId, or an active chat terminal.", "user");
      const session = sessionService.get(terminalId);
      if (!session) throw new AdeExpectedError(`Terminal session '${terminalId}' was not found.`, "user");
      if (isPersistedChatToolType(session.toolType)) {
        throw new AdeExpectedError(`Session '${terminalId}' is an agent chat session, not a terminal.`, "user");
      }
      const maxBytes = typeof args.maxBytes === "number" && Number.isFinite(args.maxBytes)
        ? Math.max(1, Math.min(MAX_TRANSCRIPT_BYTES, Math.floor(args.maxBytes)))
        : DEFAULT_TERMINAL_READ_MAX_BYTES;
      const diskTail = await sessionService.readTranscriptTail(session.transcriptPath, maxBytes, { raw: true });
      const liveEntry = liveEntryBySessionId(terminalId)?.[1];
      const live = liveEntry ? readRecentOutputTail(liveEntry) : "";
      const full = mergeTranscriptTailWithLiveOutput(diskTail, live, maxBytes);
      const since = typeof args.since === "number" && Number.isFinite(args.since)
        ? Math.max(0, Math.floor(args.since))
        : 0;
      const data = since > 0 ? full.slice(Math.min(since, full.length)) : full;
      return {
        terminalId,
        data,
        nextSince: since + data.length,
        status: session.status,
        exitCode: session.exitCode ?? null,
      };
    },

    async previewTerminal(args: ChatTerminalPreviewArgs = {}): Promise<ChatTerminalPreviewResult> {
      const terminalId = resolveTerminalId(args);
      if (!terminalId) throw new Error("terminal.preview requires terminalId or an active chat terminal.");
      const session = sessionService.get(terminalId);
      if (!session) throw new AdeExpectedError(`Terminal session '${terminalId}' was not found.`, "user");
      if (isPersistedChatToolType(session.toolType)) {
        throw new Error(`Session '${terminalId}' is an agent chat session, not a terminal.`);
      }
      const live = liveEntryBySessionId(terminalId);
      if (live) {
        flushTerminalSnapshot(live[1]);
      }
      const maxBytes = typeof args.maxBytes === "number" && Number.isFinite(args.maxBytes)
        ? Math.max(1, Math.min(MAX_TRANSCRIPT_BYTES, Math.floor(args.maxBytes)))
        : TERMINAL_SNAPSHOT_TRANSCRIPT_FALLBACK_BYTES;
      const readTranscriptPreview = async (): Promise<string> =>
        sessionService.readTranscriptTail(session.transcriptPath, maxBytes, {
          raw: true,
          alignToLineBoundary: true,
        });
      const snapshot = readStoredTerminalSnapshot(terminalId);
      if (snapshot) {
        let transcript: string | null = null;
        if (session.status !== "running") {
          try {
            transcript = await readTranscriptPreview();
          } catch (err) {
            logger.warn("pty.terminal_preview_transcript_read_failed", {
              terminalId,
              err: String(err),
            });
          }
        }
        return {
          terminalId,
          session: terminalSessionFromSummary(session),
          source: "snapshot",
          snapshot,
          transcript: transcript || null,
          capturedAt: snapshot.capturedAt,
        };
      }

      const transcript = await readTranscriptPreview();
      return {
        terminalId,
        session: terminalSessionFromSummary(session),
        source: transcript ? "transcript" : "empty",
        snapshot: null,
        transcript: transcript || null,
        capturedAt: new Date().toISOString(),
      };
    },

    async writeTerminal(args: ChatTerminalWriteArgs): Promise<{ ok: true }> {
      if (!args || typeof args.data !== "string") {
        throw new Error("terminal.write requires string data.");
      }
      const ptyId = cleanOptionalId(args.ptyId);
      let entry: PtyEntry | null = null;
      if (ptyId) {
        // Explicit ptyId: never auto-reattach by ptyId; preserve the throw if the entry is missing.
        const candidate = ptys.get(ptyId);
        if (!candidate || candidate.disposed) throw new Error(`Terminal PTY '${ptyId}' is not running.`);
        entry = candidate;
      } else {
        const terminalId = resolveTerminalId(args);
        const chatSessionId = cleanOptionalId(args.chatSessionId);
        let live = terminalId ? liveEntryBySessionId(terminalId) : null;
        if (!live) {
          // The PTY is gone. If this is a chat-CLI session and we have a chatSessionId or a terminalId that
          // matches a chat-CLI tracked session record, auto-reattach via reattachChatCli.
          const reattachKey = chatSessionId ?? terminalId ?? null;
          if (reattachKey) {
            const session = sessionService.get(reattachKey);
            if (
              session
              && session.tracked
              && isPersistedChatToolType(session.toolType)
            ) {
              const created = await service.reattachChatCli({ chatSessionId: reattachKey });
              live = liveEntryBySessionId(created.terminalId);
            }
          }
        }
        if (!live) {
          if (!terminalId) {
            // No live terminal could be resolved from args and no chat-CLI auto-reattach applies.
            // Preserve the historical contract for callers that pass chatSessionId without a live target.
            throw new Error("terminal.write requires terminalId, ptyId, or an active chat terminal.");
          }
          throw new Error(`Terminal session '${terminalId}' is not running.`);
        }
        entry = live[1];
      }
      const target = entry;
      const writeOnce = (data: string): boolean => {
        try {
          if (writeIsTerminalReport(data)) {
            target.pty.write(data);
            return true;
          }
          markPtyUserInput(target, data);
          if (args.fromUser === true) claimAgentShellForUser(target, data);
          target.pty.write(data);
          clearCommittedCliActivity(target, data);
          tryCliUserTitleFromWrite(target, data);
          setRuntimeState(target.sessionId, "running");
          scheduleIdleTransition(target.sessionId);
          return true;
        } catch (err) {
          logger.warn("pty.terminal_write_failed", { sessionId: target.sessionId, err: String(err) });
          throw err;
        }
      };
      // `--submit` to an agent CLI: the text, then Enter as its own write after
      // the CLI's settle delay, as `typeLineIntoAgentCli` types a message. In
      // one write Devin took the Enter as a line break (live pass 20).
      const submitText = args.submit === true && args.data.endsWith("\r") ? args.data.slice(0, -1) : null;
      const toolType = sessionService.get(target.sessionId)?.toolType ?? target.toolTypeHint;
      const provider = toolType && toolType !== "shell"
        ? sessionService.get(target.sessionId)?.resumeMetadata?.provider ?? providerFromTool(toolType)
        : null;
      if (submitText == null || !submitText.length || !provider) {
        writeOnce(args.data);
        return { ok: true };
      }
      const line = submitText.replace(/\r\n?/g, "\n");
      const needsPaste = line.includes("\n") || line.includes("\t");
      const previous = submitInputFlights.get(target.sessionId) ?? Promise.resolve(true);
      const flight = previous
        .catch(() => true)
        .then(async () => {
          if (target.disposed) return false;
          const written = await writeAgentCliText(writeOnce, needsPaste ? line.replace(/\n/g, "\r") : line, provider, needsPaste);
          if (!written || target.disposed) return false;
          if (provider === "codex") {
            return await submitCodexPaste(target, line, () => !target.disposed && writeOnce(AGENT_CLI_LINE_SUBMIT_KEY));
          }
          await delay(agentCliSubmitDelayMs(provider, needsPaste));
          if (target.disposed) return false;
          return writeOnce(AGENT_CLI_LINE_SUBMIT_KEY);
        });
      submitInputFlights.set(target.sessionId, flight);
      try {
        if (!(await flight)) throw new Error(`Terminal session '${target.sessionId}' did not take the Enter.`);
      } finally {
        if (submitInputFlights.get(target.sessionId) === flight) submitInputFlights.delete(target.sessionId);
      }
      return { ok: true };
    },

    resizeTerminal(args: ChatTerminalResizeArgs): { ok: true; cols: number; rows: number } {
      if (!args) throw new Error("terminal.resize requires terminalId, ptyId, or an active chat terminal.");
      const ptyId = cleanOptionalId(args.ptyId);
      let live: [string, PtyEntry] | null = null;
      if (ptyId) {
        const candidate = ptys.get(ptyId);
        if (candidate && !candidate.disposed) live = [ptyId, candidate];
      } else {
        const terminalId = resolveTerminalId(args);
        if (terminalId) live = liveEntryBySessionId(terminalId);
      }
      if (!live) throw new Error("No running terminal matched the requested resize target.");
      const [liveId, entry] = live;
      const safe = clampDims(args.cols, args.rows);
      try {
        applyDesktopDrivenResize(entry, safe.cols, safe.rows);
        return { ok: true, cols: safe.cols, rows: safe.rows };
      } catch (err) {
        logger.warn("pty.terminal_resize_failed", { ptyId: liveId, err: String(err) });
        throw err;
      }
    },

    signalTerminal(args: ChatTerminalSignalArgs): { ok: true } {
      if (!args || (args.signal !== "SIGINT" && args.signal !== "SIGTERM" && args.signal !== "SIGKILL")) {
        throw new Error("terminal.signal requires SIGINT, SIGTERM, or SIGKILL.");
      }
      const ptyId = cleanOptionalId(args.ptyId);
      let live: [string, PtyEntry] | null = null;
      if (ptyId) {
        const candidate = ptys.get(ptyId);
        if (candidate && !candidate.disposed) live = [ptyId, candidate];
      } else {
        const terminalId = resolveTerminalId(args);
        if (terminalId) live = liveEntryBySessionId(terminalId);
      }
      if (!live) throw new Error("No running terminal matched the requested signal target.");
      const [liveId, entry] = live;
      try {
        if (args.signal === "SIGINT") {
          entry.pty.write("\x03");
        } else {
          terminatePtyProcessTree(entry, args.signal, logger);
        }
      } catch (err) {
        logger.warn("pty.signal_failed", { ptyId: liveId, signal: args.signal, err: String(err) });
        throw err;
      }
      return { ok: true };
    },

    resize({ ptyId, cols, rows }: { ptyId: string; cols: number; rows: number }): void {
      const entry = ptys.get(ptyId);
      if (!entry) return;
      const safe = clampDims(cols, rows);
      // The ptyId-based path is only driven by the desktop renderer: remember
      // its size (even when the resize itself dedupes) so a mobile-driven
      // resize can be undone when the phone detaches. While a phone is
      // subscribed, do not apply the live resize — last writer used to win
      // and a focused desktop pane kept ultrawide TUIs off the phone screen.
      try {
        applyDesktopDrivenResize(entry, safe.cols, safe.rows);
      } catch (err) {
        logger.warn("pty.resize_failed", { ptyId, err: String(err) });
      }
    },

    /**
     * Write to the active PTY for a given session id. Returns true when the
     * write was forwarded; false when no live PTY exists for the session
     * (e.g. iOS attached after the host process exited — the caller should
     * surface a "session inactive" hint and skip the write).
     */
    writeBySessionId(sessionId: string, data: string): boolean {
      if (!sessionId || typeof data !== "string") return false;
      const live = liveEntryBySessionId(sessionId);
      if (!live) return false;
      const [, entry] = live;
      try {
        // A terminal's own reply (a CLI's startup query, a focus change) is
        // passed through but is not the user typing.
        if (writeIsTerminalReport(data)) {
          entry.pty.write(data);
          return true;
        }
        markPtyUserInput(entry, data);
        claimAgentShellForUser(entry, data);
        entry.pty.write(data);
        clearCommittedCliActivity(entry, data);
        tryCliUserTitleFromWrite(entry, data);
        setRuntimeState(entry.sessionId, "running");
        scheduleIdleTransition(entry.sessionId);
        return true;
      } catch (err) {
        logger.warn("pty.write_by_session_failed", { sessionId, err: String(err) });
        return false;
      }
    },

    /**
     * What each live terminal is doing, for the cloud busy list
     * (`decideCloudBusy` in cloudKeepAwake.ts). Chat CLI rows are skipped: their
     * chat answers for them. Reads `/proc` once per live terminal per check.
     */
    listBusyFacts(): CloudBusyTerminalFacts[] {
      const facts: CloudBusyTerminalFacts[] = [];
      let children: ProcChildren | null = null;
      const procChildren = () => children ??= readProcChildren();
      for (const entry of ptys.values()) {
        if (entry.disposed || !entry.tracked || isChatToolType(entry.toolTypeHint)) continue;
        const runtime = runtimeStates.get(entry.sessionId);
        const foreground = readPtyForeground(entry.pty.pid, procChildren);
        facts.push({
          kind: isTrackedAgentCliToolType(entry.toolTypeHint) ? "agent_cli" : "shell",
          state: runtime?.state ?? "running",
          atPrompt: foreground?.atPrompt ?? (entry.shellPromptVisible ? true : null),
          foreground: foreground?.name ?? null,
          foregroundArgs: foreground?.args ?? null,
          lastOutputAt: runtime?.lastActivityAt ?? entry.createdAt,
          lastInputAt: entry.lastUserInputAt ?? 0,
        });
      }
      return facts;
    },

    /** Interrupts every agent CLI mid-work (Ctrl-C), for a computer about to stop at 0 hours. Returns how many. */
    interruptAgentClis(): number {
      let interrupted = 0;
      for (const entry of ptys.values()) {
        if (entry.disposed || !entry.tracked || !isTrackedAgentCliToolType(entry.toolTypeHint)) continue;
        if (runtimeStates.get(entry.sessionId)?.state !== "running") continue;
        try {
          entry.pty.write("\x03");
          interrupted += 1;
        } catch (error) {
          logger.warn("pty.prepare_stop_interrupt_failed", { sessionId: entry.sessionId, err: String(error) });
        }
      }
      return interrupted;
    },

    /** Whether a live (non-disposed) PTY currently backs `sessionId`. */
    hasLivePty(sessionId: string): boolean {
      if (!sessionId) return false;
      return liveEntryBySessionId(sessionId) != null;
    },

    /**
     * Resize the active PTY for a given session id. Mobile clients call this
     * when their visible terminal viewport changes (orientation flip, split
     * view, font-size change). Returns true on success.
     */
    resizeBySessionId(sessionId: string, cols: number, rows: number, opts?: { source?: "desktop" | "mobile" }): boolean {
      if (!sessionId) return false;
      const live = liveEntryBySessionId(sessionId);
      if (!live) return false;
      const [, entry] = live;
      const safe = clampDims(cols, rows);
      // A mobile viewport must never become the desktop-preferred size — it
      // is restored from lastDesktop* when the phone detaches.
      if (opts?.source === "mobile") {
        entry.mobileViewportActive = true;
        try {
          applyLivePtyResize(entry, safe.cols, safe.rows);
          return true;
        } catch (err) {
          logger.warn("pty.resize_by_session_failed", { sessionId, err: String(err) });
          return false;
        }
      }
      try {
        applyDesktopDrivenResize(entry, safe.cols, safe.rows);
        return true;
      } catch (err) {
        logger.warn("pty.resize_by_session_failed", { sessionId, err: String(err) });
        return false;
      }
    },

    /**
     * Resize the active PTY for a session back to the last desktop-preferred
     * size. Called when the last subscribed mobile peer detaches so a phone's
     * viewport does not linger on the desktop terminal. Returns true when a
     * restore was performed.
     */
    restoreDesktopSizeBySessionId(sessionId: string): boolean {
      if (!sessionId) return false;
      const live = liveEntryBySessionId(sessionId);
      if (!live) return false;
      const [, entry] = live;
      const cols = entry.lastDesktopCols;
      const rows = entry.lastDesktopRows;
      if (cols == null || rows == null) return false;
      entry.mobileViewportActive = false;
      if (entry.lastResizeCols === cols && entry.lastResizeRows === rows) return false;
      try {
        applyLivePtyResize(entry, cols, rows);
        return true;
      } catch (err) {
        logger.warn("pty.restore_desktop_size_failed", { sessionId, err: String(err) });
        return false;
      }
    },

    /**
     * What a tracked agent CLI waiting on the person waits on, when its own
     * signals said: a permission prompt or a question. Null otherwise.
     */
    getCliPromptKind(sessionId: string): "approval" | "question" | null {
      const entry = liveEntryBySessionId(sessionId)?.[1];
      const turn = entry?.cliTurn;
      if (turn?.phase === "needs-input" && turn.needsInputPrompt) return turn.needsInputPrompt;
      // Claude without its hooks (a Windows `.cmd` launch) never says. Its
      // permission menu asks "Do you want to …" with a "Yes"; anything else
      // (an AskUserQuestion list) is a question, so a key is never pressed blind.
      if (entry && isClaudeTrackedCliToolType(entry.toolTypeHint)) {
        const screen = entry.terminalSnapshot
          ? visibleRowsFromTerminal(entry.terminalSnapshot.terminal).map((row) => row.text).join("\n")
          : stripAnsi(readRecentOutputTail(entry));
        return /Do you want to\b/i.test(screen) && /\bYes\b/.test(screen) ? "approval" : "question";
      }
      return null;
    },

    getRuntimeState(sessionId: string, fallbackStatus: TerminalSessionStatus): TerminalRuntimeState {
      return computeRuntimeState(sessionId, fallbackStatus);
    },

    isSessionOwnedByLivePeerRuntime(session: {
      ownerPid?: number | null;
      ownerProcessStartedAt?: string | null;
    }): boolean {
      return isOwnedByLivePeerRuntime(session);
    },

    list(args: Parameters<typeof sessionService.list>[0] = {}): TerminalSessionSummary[] {
      return service.enrichSessions(sessionService.list(args));
    },

    /**
     * PTY ROOT pids of live tracked CLI terminals. The provider CLI that holds
     * the session file is usually a descendant (shell → node → CLI), so pass
     * these as `extraPids` to `inspectLiveProviderSessions` and decide
     * ownership with `handleIsOwnedByTrackedPty` (it matches any descendant via
     * `trackedRootPid`), never with `pids.has(handle.pid)`.
     */
    listLiveTrackedCliPids(): number[] {
      const pids: number[] = [];
      for (const entry of ptys.values()) {
        if (entry.disposed || !isTrackedAgentCliToolType(entry.toolTypeHint)) continue;
        const pid = entry.pty.pid;
        if (typeof pid === "number" && pid > 0) pids.push(pid);
      }
      return pids;
    },

    async readTranscriptTail(args: {
      sessionId: string;
      maxBytes: number;
      raw?: boolean;
      alignToLineBoundary?: boolean;
    }): Promise<string> {
      const sessionId = typeof args.sessionId === "string" ? args.sessionId.trim() : "";
      if (!sessionId) return "";
      const session = sessionService.get(sessionId);
      if (!session) return "";
      const maxBytes = Number.isFinite(args.maxBytes)
        ? Math.max(1024, Math.min(MAX_TRANSCRIPT_BYTES, Math.floor(args.maxBytes)))
        : DEFAULT_TERMINAL_READ_MAX_BYTES;
      const diskTail = await sessionService.readTranscriptTail(session.transcriptPath, maxBytes, {
        raw: true,
        alignToLineBoundary: args.alignToLineBoundary,
      });
      // A Work terminal can mount after the CLI has already drawn its first TUI
      // frame, while the transcript WriteStream is still buffered. Merge the
      // live tail so hydration can replay that initial screen state.
      const liveEntry = liveEntryBySessionId(sessionId)?.[1];
      const live = liveEntry ? readRecentOutputTail(liveEntry) : "";
      const merged = mergeTranscriptTailWithLiveOutput(diskTail, live, maxBytes);
      return args.raw ? merged : stripAnsi(merged);
    },

    /** The file that holds a session's last screen (its terminal snapshot); it may not exist. */
    terminalSnapshotPath(sessionId: string): string {
      return safeTerminalSnapshotPathFor(sessionId);
    },

    /**
     * Logical UTF-8 byte window currently represented by the retained file.
     * `startOffset` advances after rollover; `endOffset` never rewinds. The
     * end is based on flushed bytes, so it can briefly trail live pty_data
     * offsets while the WriteStream is draining.
     */
    getTranscriptWindow(sessionId: string): {
      startOffset: number;
      endOffset: number;
      retainedBytes: number;
    } | null {
      const normalizedSessionId = typeof sessionId === "string" ? sessionId.trim() : "";
      if (!normalizedSessionId) return null;
      const session = sessionService.get(normalizedSessionId);
      const transcriptPath = session?.transcriptPath?.trim();
      if (!transcriptPath) return null;
      try {
        const readablePath = fs.existsSync(transcriptPath)
          ? transcriptPath
          : fs.existsSync(`${transcriptPath}.gz`)
            ? `${transcriptPath}.gz`
            : transcriptPath;
        const retainedBytes = readablePath.endsWith(".gz")
          ? readHistoryFileSync(readablePath).length
          : Math.max(0, Number(fs.statSync(readablePath).size) || 0);
        const live = liveEntryBySessionId(normalizedSessionId)?.[1] ?? null;
        const baseOffset = live?.transcriptBaseOffset
          ?? loadTranscriptRolloverStateSync(transcriptPath, retainedBytes).baseOffset;
        return {
          startOffset: baseOffset,
          endOffset: baseOffset + retainedBytes,
          retainedBytes,
        };
      } catch {
        return null;
      }
    },

    /**
     * Return one exact contiguous transcript suffix with logical offsets.
     * For a live PTY, the recent-output buffer is authoritative through the
     * in-memory logical end even while WriteStream bytes are unflushed. For an
     * inactive/no-output PTY, this falls back to the flushed retained range.
     * The result may contain fewer than maxBytes; callers must use the
     * returned offsets rather than infer them from a file size.
     */
    async readTranscriptSnapshot(args: {
      sessionId: string;
      maxBytes: number;
      alignStartToSafeBoundary?: boolean;
    }): Promise<{ data: string; startOffset: number; endOffset: number } | null> {
      const sessionId = typeof args.sessionId === "string" ? args.sessionId.trim() : "";
      if (!sessionId) return null;
      const session = sessionService.get(sessionId);
      if (!session?.transcriptPath?.trim()) return null;
      const maxBytes = Number.isFinite(args.maxBytes)
        ? Math.max(1, Math.min(MAX_TRANSCRIPT_BYTES, Math.floor(args.maxBytes)))
        : DEFAULT_TERMINAL_READ_MAX_BYTES;
      const live = liveEntryBySessionId(sessionId)?.[1] ?? null;
      if (
        live
        && live.tracked
        && !live.transcriptWriteDisabled
        && live.recentOutputTail.length > 0
      ) {
        const encoded = Buffer.from(readRecentOutputTail(live), "utf8");
        const logicalEnd = live.transcriptBytesWritten;
        const recentStart = Math.max(0, logicalEnd - encoded.length);
        const window = service.getTranscriptWindow(sessionId);
        const requestedStart = Math.max(
          window?.startOffset ?? recentStart,
          logicalEnd - maxBytes,
        );

        let suffix: Buffer;
        let logicalStart: number;
        const flushedEnd = Math.min(window?.endOffset ?? recentStart, logicalEnd);
        if (requestedStart < recentStart && flushedEnd >= recentStart) {
          const disk = await service.readTranscriptRange({
            sessionId,
            startOffset: requestedStart,
            endOffset: flushedEnd,
          });
          if (disk && disk.endOffset >= recentStart) {
            const liveStart = Math.min(encoded.length, disk.endOffset - recentStart);
            suffix = Buffer.concat([
              Buffer.from(disk.data, "utf8"),
              encoded.subarray(liveStart),
            ]);
            logicalStart = disk.startOffset;
          } else {
            // The WriteStream is farther behind than the bounded live tail.
            // Returning only the exact contiguous tail is safer than claiming
            // a snapshot that silently contains a logical gap.
            suffix = utf8SafeTail(encoded, maxBytes);
            logicalStart = Math.max(recentStart, logicalEnd - suffix.length);
          }
        } else {
          suffix = utf8SafeTail(encoded, maxBytes);
          logicalStart = Math.max(recentStart, logicalEnd - suffix.length);
        }
        if (suffix.length > maxBytes) {
          suffix = utf8SafeTail(suffix, maxBytes);
          logicalStart = logicalEnd - suffix.length;
        }
        let boundary = logicalStart > 0 && args.alignStartToSafeBoundary
          ? scanToTranscriptPageBoundary(suffix)
          : 0;
        while (boundary < suffix.length && (suffix[boundary]! & 0b1100_0000) === 0b1000_0000) {
          boundary += 1;
        }
        return {
          data: suffix.subarray(boundary).toString("utf8"),
          startOffset: logicalStart + boundary,
          endOffset: logicalEnd,
        };
      }

      const window = service.getTranscriptWindow(sessionId);
      if (!window) return null;
      return service.readTranscriptRange({
        sessionId,
        startOffset: Math.max(window.startOffset, window.endOffset - maxBytes),
        endOffset: window.endOffset,
        alignStartToSafeBoundary: args.alignStartToSafeBoundary,
      });
    },

    /**
     * Current-screen CSI for mobile/web replacing hydrates. Prefers the live
     * headless xterm (already in alt-screen when the PTY is) and falls back to
     * the on-disk snapshot for ended sessions. Never includes visibleRows.
     */
    readScreenSnapshot(sessionId: string): TerminalScreenSnapshot | null {
      const trimmed = typeof sessionId === "string" ? sessionId.trim() : "";
      if (!trimmed) return null;
      const live = liveEntryBySessionId(trimmed)?.[1] ?? null;
      if (live) {
        const liveScreen = liveScreenSnapshot(live);
        if (liveScreen) return liveScreen;
      }
      return storedScreenSnapshot(trimmed);
    },

    /**
     * Read an exact logical byte range of a session transcript (mobile history
     * paging / delta resume). After rollover, logical byte zero is no longer
     * retained: requested offsets are clamped to the retained [base, end)
     * window and the achieved logical offsets are reported back. The
     * transcript WriteStream buffers, so the retained end can briefly lag live
     * pty_data offsets. When
     * `alignStartToSafeBoundary` is set, a non-zero start is scanned forward
     * to the byte after a `\n` or to an ESC byte so a page never begins
     * mid-escape-sequence. Both ends are adjusted to UTF-8 code-point
     * boundaries. Returns null when the session is unknown or has no
     * transcript.
     */
    async readTranscriptRange(args: {
      sessionId: string;
      startOffset: number;
      endOffset: number;
      alignStartToSafeBoundary?: boolean;
    }): Promise<{ data: string; startOffset: number; endOffset: number } | null> {
      const sessionId = typeof args.sessionId === "string" ? args.sessionId.trim() : "";
      if (!sessionId) return null;
      const session = sessionService.get(sessionId);
      const transcriptPath = session?.transcriptPath?.trim();
      if (!transcriptPath) return null;
      let fd: number | null = null;
      try {
        const readablePath = fs.existsSync(transcriptPath)
          ? transcriptPath
          : fs.existsSync(`${transcriptPath}.gz`)
            ? `${transcriptPath}.gz`
            : transcriptPath;
        if (readablePath.endsWith(".gz")) {
          const full = readHistoryFileSync(readablePath);
          const rolloverState = loadTranscriptRolloverStateSync(transcriptPath, full.length);
          const retainedStart = rolloverState.baseOffset;
          const retainedEnd = retainedStart + full.length;
          const end = Math.max(retainedStart, Math.min(Math.floor(args.endOffset), retainedEnd));
          const start = Math.min(Math.max(retainedStart, Math.floor(args.startOffset)), end);
          if (end <= start) return { data: "", startOffset: end, endOffset: end };
          const physicalStart = start - retainedStart;
          const physicalEnd = end - retainedStart;
          const page = full.subarray(physicalStart, physicalEnd);
          let boundary = start > 0 && args.alignStartToSafeBoundary
            ? scanToTranscriptPageBoundary(page)
            : 0;
          while (boundary < page.length && (page[boundary]! & 0b1100_0000) === 0b1000_0000) {
            boundary += 1;
          }
          return decodeTranscriptPage(page, start, boundary);
        }
        const fileSize = Math.max(0, Number(fs.statSync(transcriptPath).size) || 0);
        const live = liveEntryBySessionId(sessionId)?.[1] ?? null;
        const retainedStart = live?.transcriptBaseOffset
          ?? loadTranscriptRolloverStateSync(transcriptPath, fileSize).baseOffset;
        const retainedEnd = retainedStart + fileSize;
        const end = Math.max(retainedStart, Math.min(Math.floor(args.endOffset), retainedEnd));
        const start = Math.min(Math.max(retainedStart, Math.floor(args.startOffset)), end);
        if (end <= start) return { data: "", startOffset: end, endOffset: end };
        fd = fs.openSync(transcriptPath, "r");
        const buf = Buffer.alloc(end - start);
        const bytesRead = fs.readSync(fd, buf, 0, buf.length, start - retainedStart);
        const page = buf.subarray(0, Math.max(0, bytesRead));
        let boundary = 0;
        if (start > 0) {
          if (args.alignStartToSafeBoundary) {
            boundary = scanToTranscriptPageBoundary(page);
          }
          while (boundary < page.length && (page[boundary]! & 0b1100_0000) === 0b1000_0000) {
            boundary += 1;
          }
        }
        return decodeTranscriptPage(page, start, boundary);
      } catch {
        return null;
      } finally {
        if (fd !== null) {
          try {
            fs.closeSync(fd);
          } catch {
            // Ignore close errors on best-effort transcript reads.
          }
        }
      }
    },

    enrichSessions<T extends TerminalSessionSummary>(rows: T[]): T[] {
      const nowMs = Date.now();
      return rows.map((row) => {
        const live = liveEntryBySessionId(row.id);
        // A row written before its terminal is registered is starting, not ended.
        const launching = !live && row.status === "running" && launchingSessions.size > 0 && isLaunchingRow(row.id, nowMs);
        const ownedByLivePeer = !live && !launching && row.status === "running" && isOwnedByLivePeerRuntime(row);
        const runningWithoutReachablePty = !live
          && !launching
          && row.status === "running"
          && !isPersistedChatToolType(row.toolType ?? null);
        const idlePersistedChatRuntime = !live
          && row.status === "running"
          && isPersistedChatToolType(row.toolType ?? null)
          && computeRuntimeState(row.id, row.status) === "running";
        const isDetachedFromThisRuntime = ownedByLivePeer || runningWithoutReachablePty;
        if (isDetachedFromThisRuntime) noteSessionProjectedDetached(row, ownedByLivePeer);
        else if (live && detachedProjectionLogged.size > 0) detachedProjectionLogged.delete(row.id);
        const fallbackStatus = live ? "running" : row.status;
        const computedRuntimeState: TerminalRuntimeState = isDetachedFromThisRuntime
          ? "exited"
          : idlePersistedChatRuntime
            ? "idle"
            : computeRuntimeState(row.id, fallbackStatus);
        // The turn anchor and host-derived lifecycle are emitted HERE, the one
        // chokepoint desktop, lane snapshots, web and iOS all read, so every
        // surface tells the same story about a CLI session. PTY text is not
        // parsed into semantic card states: host lifecycle drives liveness,
        // while an explicit ADE request can mark the CLI as needing input.
        const liveEntry = live && !isDetachedFromThisRuntime ? live[1] : null;
        // An agent CLI whose terminal is still starting, or that is busy
        // before its first prompt (`isCliStartupChatter`), has run no turn:
        // it reads "Ready".
        const notYetPrompted = (launching && isTrackedAgentCliToolType(row.toolType ?? null))
          || (computedRuntimeState === "running" && liveEntry != null && isCliStartupChatter(liveEntry));
        // A CLI that has not started yet (its copy downloading, its sign-in
        // pending) is starting, not resting: its quiet shell is no "Done".
        const runtimeState: TerminalRuntimeState = notYetPrompted
          ? "idle"
          : computedRuntimeState === "idle"
            && !isDetachedFromThisRuntime
            && live?.[1].cliLaunchPending === true
            ? "running"
            : computedRuntimeState;
        const runningSince = liveEntry && runtimeState === "running"
          ? runtimeStates.get(row.id)?.runningSince ?? null
          : null;
        // Agents a tracked CLI reported still running (Claude hooks). Chat rows
        // get theirs from the chat projection; a CLI row's are ours to set.
        const liveSubagentStarts = [...(liveEntry?.cliSubagents?.live.values() ?? [])];
        const cliBackgroundWork = liveSubagentStarts.length
          ? {
              activeBackgroundTaskCount: liveSubagentStarts.length,
              backgroundWork: summarizeBackgroundWork(liveSubagentStarts.map(() => null)),
              backgroundWorkSince: new Date(Math.min(...liveSubagentStarts)).toISOString(),
            }
          : {};
        return {
          ...row,
          ...(live
            ? {
                ptyId: live[0],
                status: "running" as const,
                endedAt: null,
                exitCode: null,
              }
            : isDetachedFromThisRuntime
              ? {
                  ptyId: null,
                  status: "detached" as const,
                }
              : {}),
          // Chat rows get their anchor from the chat projection that runs after
          // this; only PTY-backed rows are ours to set (or clear).
          ...(isPersistedChatToolType(row.toolType ?? null)
            ? {}
            : { currentTurnStartedAt: runningSince ? new Date(runningSince).toISOString() : null }),
          runtimeState,
          ...cliBackgroundWork,
          // A Claude terminal's goal, from its hooks: this machine's live
          // state, so a Work row on another machine reads it from here too.
          ...(liveEntry?.cliGoal
            ? { activeGoal: { provider: liveEntry.cliGoal.provider ?? "claude", objective: liveEntry.cliGoal.condition, status: liveEntry.cliGoal.status } }
            : {}),
          // A CLI at its prompt that has run no turn has finished nothing.
          // A reopened CLI's startup redraw is no turn (idle above), but it did
          // finish turns before, so it reads "Done".
          ...((launching && isTrackedAgentCliToolType(row.toolType ?? null))
            || (liveEntry?.cliTurn && liveEntry.cliTurnRan !== true && runtimeState === "idle")
            ? { awaitingFirstPrompt: true }
            : {}),
          // A CLI resting after a turn the person stopped reads Stopped, not Done.
          ...(liveEntry?.cliLastTurnInterrupted && runtimeState === "idle" && !isPersistedChatToolType(row.toolType ?? null)
            ? { lastTurnInterrupted: true }
            : {}),
          // A CLI waiting on its sign-in raises the row's hand for as long as it
          // waits; output never lowers it, only `releaseSignInHold`. Never stored.
          ...(liveEntry?.signInHold
            ? {
                signInNeeded: liveEntry.signInHold.need,
                attentionRequestedAt: row.attentionRequestedAt ?? liveEntry.signInHold.need.since,
                attentionMessage: row.attentionMessage ?? "Sign in needed",
              }
            : {}),
          chatSessionId: live
            ? terminalChatSessions.get(row.id) ?? live[1].chatSessionId ?? row.chatSessionId ?? null
            : terminalChatSessions.get(row.id) ?? row.chatSessionId ?? null,
        };
      });
    },

    async disposeWithExitReceipt({ ptyId, sessionId }: { ptyId: string; sessionId?: string }): Promise<PtyDisposeResult> {
      const existing = stoppingPtys.get(ptyId);
      if (existing && sessionId && existing.sessionId !== sessionId) {
        return { disposed: false, reason: "session-mismatch", processTreeExited: false };
      }
      const result: PtyDisposeResult = existing
        ? { disposed: true, reason: "disposed" }
        : service.dispose({ ptyId, sessionId });
      const stopping = existing ?? stoppingPtys.get(ptyId);
      const processTreeExited = stopping
        ? (await retryPtyExitCheck(stopping, true)) || stopping.hasExited?.() === true
        : false;
      if (processTreeExited) stoppingPtys.delete(ptyId);
      return { ...result, processTreeExited };
    },

    dispose({ ptyId, sessionId }: { ptyId: string; sessionId?: string }): PtyDisposeResult {
      const entry = ptys.get(ptyId);
      if (!entry) {
        if (!sessionId) return { disposed: false, reason: "missing" };
        const session = sessionService.get(sessionId);
        if (!session) return { disposed: false, reason: "missing" };
        if (session.status && session.status !== "running") return { disposed: false, reason: "not-running" };
        if (session.ptyId && session.ptyId !== ptyId) return { disposed: false, reason: "session-mismatch" };
        if (
          ownerPid != null
          && session.ownerPid != null
          && session.ownerPid !== ownerPid
          && processRegistry?.isProcessIdentityLive(session.ownerPid, session.ownerProcessStartedAt)
        ) {
          logger.warn("pty.dispose_skipped_owned_by_peer", {
            ptyId,
            sessionId,
            ownerPid: session.ownerPid,
            currentPid: ownerPid,
          });
          return { disposed: false, reason: "owned-by-peer" };
        }
        // The renderer can outlive the pty map (for example after app restart). Allow closing by session id
        // so stale sessions do not get stuck in a "running" state forever.
        const endedAt = new Date().toISOString();
        sessionService.clearAttentionRequest(sessionId);
        sessionService.end({ sessionId, endedAt, exitCode: null, status: "disposed" });
        if (!session.chatSessionId && isTrackedAgentCliToolType(session.toolType)) {
          releaseChatBrowser?.(sessionId);
        }
        backfillResumeTargetFromTranscriptBestEffort(sessionId, session.toolType ?? null, "orphan-dispose");
        clearIdleTimer(sessionId);
        setRuntimeState(sessionId, "killed", { touch: false });
        runtimeStates.delete(sessionId);
        try {
          onSessionRuntimeSignal?.({
            laneId: session.laneId,
            sessionId,
            runtimeState: "killed",
            lastOutputPreview: session.lastOutputPreview ?? null,
            at: endedAt
          });
        } catch {
          // ignore callback failures
        }
        summarizeSessionBestEffort(sessionId);
        emitPtyExit({ laneId: session.laneId, sessionId }, { ptyId, sessionId, exitCode: null });
        if (session.tracked) {
          try {
            onSessionEnded?.({ laneId: session.laneId, sessionId, exitCode: null });
          } catch {
            // ignore
          }
        }
        logger.warn("pty.dispose_orphaned", { ptyId, sessionId });
        return { disposed: true, reason: "orphaned" };
      }
      if (sessionId && entry.sessionId !== sessionId) {
        return { disposed: false, reason: "session-mismatch" };
      }
      if (entry.disposed) return { disposed: false, reason: "already-disposed" };
      // A shell a chat on another machine runs here ends only when someone
      // stops it or this runtime stops; nobody watches it on this machine, so
      // the log names the code path that stopped it.
      if (parseForeignCallerSessionId(entry.chatSessionId)) {
        logger.info("pty.remote_work_shell_disposed", {
          ptyId,
          sessionId: entry.sessionId,
          chatSessionId: entry.chatSessionId,
          by: (new Error().stack ?? "").split("\n").slice(2, 7).map((frame) => frame.trim()).join(" < "),
        });
      }
      flushPendingPtyOutput(entry);
      // A Devin terminal closed while it runs prints no exit hint; its exit
      // attempt still gets its one try (`scheduleDevinSessionIdCaptureBestEffort`).
      devinFinalCaptures.get(entry.sessionId)?.(entry.recentOutputTail.slice(-DEVIN_EXIT_HINT_SCAN_CHARS));
      entry.processOutputData = null;
      if (entry.piSessionLeaseUpgradeTimer) {
        clearTimeout(entry.piSessionLeaseUpgradeTimer);
        entry.piSessionLeaseUpgradeTimer = null;
      }
      entry.piSessionLease?.release();
      entry.piSessionLease = null;
      entry.openCodeLease?.release();
      entry.openCodeLease = null;
      entry.disposed = true;
      recordCliTurnRunning(entry);
      entry.attentionRequested = false;
      // Same rule as closeEntry: the process serving those ports is going away.
      devServerRegistry.forgetSession(entry.sessionId);
      sessionService.clearAttentionRequest(entry.sessionId);
      if (!entry.chatSessionId && isTrackedAgentCliToolType(entry.toolTypeHint)) {
        releaseChatBrowser?.(entry.sessionId);
      }
      if (entry.aiTitleTimer) {
        clearTimeout(entry.aiTitleTimer);
        entry.aiTitleTimer = null;
      }
      if (entry.startupTimer) {
        clearTimeout(entry.startupTimer);
        entry.startupTimer = null;
      }
      flushResumeCommandScan(entry);
      if (entry.initialInputTimer) {
        clearTimeout(entry.initialInputTimer);
      entry.initialInputCancel?.();
      entry.initialInputCancel = null;
        entry.initialInputTimer = null;
      }
      flushQueuedPtyData(entry, { ptyId, sessionId: entry.sessionId });
      cleanupEntryPaths(entry);
      // Release the live-tail buffer; see closeEntry for rationale.
      entry.recentOutputTail = "";
      stopPtyAndTrackExit(ptyId, entry);
      const endedAt = new Date().toISOString();
      sessionService.end({ sessionId: entry.sessionId, endedAt, exitCode: null, status: "disposed" });
      flushFinalTerminalSnapshot(entry);
      scheduleTranscriptDependentWork(entry, "dispose");
      if (entry.cliTurnInterruptTimer) clearTimeout(entry.cliTurnInterruptTimer);
      entry.cliTurnInterruptTimer = null;
      if (entry.cliGoalCheckTimer) clearTimeout(entry.cliGoalCheckTimer);
      entry.cliGoalCheckTimer = null;
      if (entry.cliSubagentRecheckTimer) clearTimeout(entry.cliSubagentRecheckTimer);
      entry.cliSubagentRecheckTimer = null;
      if (entry.vendorPromptTrailingTimer) clearTimeout(entry.vendorPromptTrailingTimer);
      entry.vendorPromptTrailingTimer = null;
      clearIdleTimer(entry.sessionId);
      setRuntimeState(entry.sessionId, "killed", { touch: false });
      runtimeStates.delete(entry.sessionId);
      try {
        onSessionRuntimeSignal?.({
          laneId: entry.laneId,
          sessionId: entry.sessionId,
          runtimeState: "killed",
          lastOutputPreview: entry.latestPreviewLine ?? entry.lastPreviewWritten ?? null,
          at: endedAt
        });
      } catch {
        // ignore callback failures
      }
      emitPtyExit(entry, { ptyId, sessionId: entry.sessionId, exitCode: null });
      ptys.delete(ptyId);

      if (!entry.tracked) {
        return { disposed: true, reason: "disposed" };
      }

      try {
        onSessionEnded?.({ laneId: entry.laneId, sessionId: entry.sessionId, exitCode: null });
      } catch {
        // ignore
      }
      return { disposed: true, reason: "disposed" };
    },

    /**
     * Stop every terminal. With `reopenAfterRestart` (the runtime itself is
     * stopping, as for an update) the tracked agent CLIs still open here are
     * saved first, so the project's next runtime reopens them
     * (`cliReopenAfterRestart.ts`). A failed save never blocks the stop.
     */
    disposeAll(options?: { reopenAfterRestart?: boolean }): void {
      // An orderly stop: no turn of this runtime is cut off by a crash.
      cliTurnRecorder?.close();
      cliHookHttp.close();
      unregisterPlannedStopCliSource();
      // A planned brain stop already saved this list, first thing in the stop
      // (`recordPlannedBrainStop`), with the chats at work beside it.
      if (options?.reopenAfterRestart && !plannedStopRecordedFor(projectRoot)) {
        try {
          const entries = plannedCliReopenEntries();
          recordCliSessionsToReopen(projectRoot, entries);
          if (entries.length > 0) {
            logger.info("pty.cli_reopen_recorded", {
              sessions: entries.length,
              midTurn: entries.filter((entry) => entry.midTurn).length,
            });
          }
        } catch (error) {
          logger.warn("pty.cli_reopen_record_failed", { error: error instanceof Error ? error.message : String(error) });
        }
      }
      unsubscribeOutputHold();
      sessionService.agentShells.stop();
      for (const ptyId of [...ptys.keys()]) {
        try {
          service.dispose({ ptyId });
        } catch {
          // ignore
        }
      }
      try {
        disposePtyBackend?.();
      } catch {
        // Backend teardown is best-effort; service disposal must never crash callers.
      }
    },

    disposeForLane(laneId: string): number {
      let disposed = 0;
      for (const [ptyId, entry] of [...ptys.entries()]) {
        if (entry.laneId !== laneId) continue;
        try {
          service.dispose({ ptyId });
          disposed += 1;
        } catch {
          // ignore individual failures; teardown should never block
        }
      }
      return disposed;
    },

    countActiveForLane(laneId: string): number {
      let count = 0;
      for (const entry of ptys.values()) {
        if (entry.laneId !== laneId) continue;
        if (!entry.disposed) count += 1;
      }
      return count;
    },

    /** Live PTYs whose saved row no longer appears in the open-work read. */
    listAdditionalLiveSessionsForLane(laneId: string): TerminalSessionSummary[] {
      const rows: TerminalSessionSummary[] = [];
      for (const entry of ptys.values()) {
        if (entry.disposed || entry.laneId !== laneId) continue;
        const row = sessionService.get(entry.sessionId);
        if (row?.status === "detached" && row.endedAt && !row.archivedAt && row.laneId === laneId) rows.push(row);
      }
      const live = service.enrichSessions(rows);
      for (const [ptyId, stopping] of stoppingPtys) {
        if (stopping.laneId !== laneId) continue;
        if (stopping.hasExited?.()) {
          stoppingPtys.delete(ptyId);
          continue;
        }
        // Only an open-work read or an explicit Stop retries a failed scan.
        void retryPtyExitCheck(stopping);
        const row = stopping.row;
        if (row?.laneId !== laneId) continue;
        live.push({
          ...row,
          ptyId,
          status: "running",
          runtimeState: "running",
          endedAt: null,
          ptyExitPending: true,
        });
      }
      return live;
    },

    // Used by project-context rebalancing to decide whether a project still
    // has user work that would be destroyed by eviction. ANY live PTY (running
    // CLI, shell, agent process) protects the whole context.
    hasLiveSessions(): boolean {
      for (const entry of ptys.values()) {
        if (!entry.disposed) return true;
      }
      return false;
    },

    isTranscriptPathActive(filePath: string): boolean {
      const normalized = path.resolve(filePath);
      for (const entry of ptys.values()) {
        if (!entry.disposed && path.resolve(entry.transcriptPath) === normalized) return true;
      }
      return false;
    },

    /** Remove rollover bookkeeping after the owning transcript is deleted. */
    removeTranscriptRolloverArtifacts(transcriptPath: string): void {
      const normalized = typeof transcriptPath === "string" ? transcriptPath.trim() : "";
      if (!normalized) return;
      removeTranscriptRolloverArtifactsSync(normalized);
    },

    getResourceAttribution,

    /** This machine's shells and its default for new shells. Settings re-scans on open. */
    async getShellSettings(): Promise<TerminalShellSettings> {
      return await readShellSettings({ refresh: true });
    },

    /**
     * Save the default shell for new user shells: an id this machine reported,
     * or null for Automatic. Anything else is refused, so no free-text
     * command can be stored.
     */
    async setDefaultShell(args: { shellId?: unknown } = {}): Promise<TerminalShellSettings> {
      if (!terminalShellPreferences) throw new Error("Choosing a shell is not available on this machine.");
      const raw = args?.shellId;
      if (raw !== null && raw !== undefined && typeof raw !== "string") {
        throw new Error("shellId must be a string or null.");
      }
      const shellId = typeof raw === "string" && raw.trim() ? raw.trim() : null;
      if (shellId) {
        const shells = await terminalShellPreferences.listShells({ refresh: true });
        if (!shells.some((shell) => shell.id === shellId)) {
          throw new Error("That shell is not installed on this machine.");
        }
      }
      await terminalShellPreferences.writeDefaultShellId(shellId);
      return await readShellSettings();
    },

    onData(listener: PtyDataListener): () => void {
      dataListeners.add(listener);
      return () => {
        dataListeners.delete(listener);
      };
    },

    onExit(listener: PtyExitListener): () => void {
      exitListeners.add(listener);
      return () => {
        exitListeners.delete(listener);
      };
    },

    /**
     * A Claude hook's report, or the Codex Stop hook's, for one tracked session
     * (`ade __ade-cli-turn-hook` through `session.reportCliTurnSignal`). False when no live tracked CLI
     * has that id here; an unknown or uninteresting event is accepted and
     * ignored, so a newer Claude's extra events never error.
     */
    reportCliTurnHookEvent(args: {
      sessionId: string;
      provider: string;
      payload: Record<string, unknown>;
      token?: string | null;
    }): boolean {
      const live = liveEntryBySessionId(args.sessionId);
      const entry = live?.[1];
      if (!entry?.cliTurn) return false;
      // Only this launch's own hooks know its token.
      if (!entry.cliTurnHookToken || args.token !== entry.cliTurnHookToken) return false;
      // Codex's Stop hook: the reply's line only. Its turn is OSC 7501's.
      if (args.provider === "codex") {
        if (providerFromTool(entry.toolTypeHint) !== "codex") return true;
        const subtitle = claudeHookSubtitle(args.payload);
        // OSC 7501 announced Done before this hook ran.
        if (subtitle?.kind === "reply" && !codexHookReplyIsStale(args.payload, entry.cliTurn)) {
          showLateCliReplyLine(entry, subtitle.line);
        }
        return true;
      }
      if (args.provider !== "claude" || !isClaudeTrackedCliToolType(entry.toolTypeHint)) return true;
      // The row's line, before the turn moves, so the change the turn
      // announces carries it. A UserPromptSubmit that lands after its own Stop
      // (each hook is its own process) never covers that turn's reply.
      const subtitle = claudeHookSubtitle(args.payload);
      const promptId = typeof args.payload.prompt_id === "string" ? args.payload.prompt_id.trim() : "";
      if (
        subtitle
        && !(subtitle.kind === "prompt" && (isProviderSlashCommandInput(subtitle.line) || (promptId && entry.cliTurn.endedPromptIds.includes(promptId))))
      ) {
        // Claude's own prompt text outranks the typed line, which the turn
        // start below would otherwise show over it.
        // Only its first line comes (`prompt_line`), so the typed whole line
        // stays the one a report's screen read looks for.
        if (subtitle.kind === "prompt") adoptHookPrompt(entry, null);
        setAgentCliSubtitle(entry, subtitle.line);
      }
      const signal = claudeHookTurnSignal(args.payload);
      if (signal) applyCliTurnSignal(entry, signal, "claude-hooks");
      // After the turn signal, so the goal check sees the turn's new phase.
      applyClaudeGoalHook(entry, args.payload);
      const change = claudeHookSubagentChange(args.payload);
      if (change && !entry.disposed) {
        entry.cliSubagents ??= createCliSubagentTracker();
        if (applyCliSubagentChange(entry.cliSubagents, change, Date.now())) publishCliSubagentsChanged(entry);
      }
      return true;
    },

    /**
     * Stops a tracked CLI and resolves once its process has exited (or after
     * `timeoutMs`), so its conversation files are no longer being written. A
     * terminal is gone from the live map as soon as `dispose` starts, before
     * the process is; this waits on the process itself. True when it exited.
     */
    async stopAndWaitForExit(sessionId: string, timeoutMs: number): Promise<boolean> {
      const live = liveEntryBySessionId(sessionId);
      // A retry after a timed-out wait finds no terminal: the process it
      // stopped may still be exiting, so wait on that one again.
      let pid = pendingAgentCliExitPids.get(sessionId) ?? null;
      if (live) {
        const [ptyId, entry] = live;
        pid = entry.pty.pid ?? pid;
        if (pid != null) pendingAgentCliExitPids.set(sessionId, pid);
        service.dispose({ ptyId, sessionId });
      }
      if (pid == null) return true;
      await waitForProcessExit(pid, timeoutMs);
      let exited: boolean;
      try {
        process.kill(pid, 0);
        exited = false;
      } catch (error) {
        exited = (error as NodeJS.ErrnoException)?.code !== "EPERM";
      }
      if (exited) pendingAgentCliExitPids.delete(sessionId);
      return exited;
    },

    /** The live turn phase of a tracked agent CLI here, and where it came from; null when there is none. */
    getTrackedCliTurn(sessionId: string): {
      phase: CliTurnPhase;
      source: CliTurnSource;
      turnStartedAt: string | null;
      /** Agents the CLI reported still running beside its turn (Claude hooks). */
      backgroundAgentCount: number;
    } | null {
      const entry = liveEntryBySessionId(sessionId)?.[1];
      const turn = entry?.cliTurn;
      if (!entry || !turn) return null;
      return {
        phase: turn.phase,
        source: turn.source,
        turnStartedAt: turn.turnStartedAt != null ? new Date(turn.turnStartedAt).toISOString() : null,
        backgroundAgentCount: entry.cliSubagents?.live.size ?? 0,
      };
    },

    /** A tracked CLI's turn started (see TrackedCliTurnStartedEvent). */
    onTrackedCliTurnStarted(listener: (event: TrackedCliTurnStartedEvent) => void): () => void {
      cliTurnStartedListeners.add(listener);
      return () => {
        cliTurnStartedListeners.delete(listener);
      };
    },

    /** A tracked CLI's turn stopped: done, or waiting on the person (see TrackedCliTurnEndedEvent). */
    onTrackedCliTurnEnded(listener: (event: TrackedCliTurnEndedEvent) => void): () => void {
      cliTurnEndedListeners.add(listener);
      return () => {
        cliTurnEndedListeners.delete(listener);
      };
    },
  };
  return service;
}
