import { BRAND } from "../shared/brand";
import { projectRecordScope } from "../shared/projectRecord";
import { DEFAULT_PROVIDER_MACHINE_SETTINGS, type ProviderMachineSettingsSnapshot, type ProviderMachineSettingsUpdate } from "../shared/providerMachineSettings";
import { createBrowserMockMusic } from "./browserMockMusic";
import { browserMockProviderContextInventory } from "./browserMockProviderContext";
import type { GetProviderContextInventoryArgs } from "../shared/types/providerContext";
import type { TerminalShellSettings } from "../shared/types/terminalShells";
import type { ProjectHealthIssue } from "../shared/types/projectHealth";
import {
  ATTENTION_DEVICE_CUSTOM_NAME_MAX,
  cleanAttentionDeviceCustomName,
  type AttentionScopePatch,
} from "../shared/types/attention";
import { applyAttentionScopePatchLocally } from "../shared/attention/attentionScope";
import { playDemoReply, startManualDemoClock, type DemoChildChat } from "./browserMockDemoReplies";
import { getAppearanceState } from "./state/appearanceStore";
import { ADE_NAVIGATE_TARGET_EVENT } from "./lib/openExternal";
import { DEFAULT_SCENE_PREFERENCES } from "./scene/scenePreferences";
import type { CtoLinearRailData, CtoUpdateLinearViewPreferencesResult, LinearDisplayPreferences } from "../shared/types/cto";
import {
  applyLinearDisplayPatch,
  defaultLinearDisplayPreferences,
  emptyLinearRailData,
  parseLinearDisplayPatch,
} from "../shared/linearDisplayPreferences";
/**
 * Browser-safe mock for `window.ade`.
 * Injected only when the Electron preload bridge is absent (i.e. opening the
 * Vite dev server directly in a regular browser).  Every method returns a
 * resolved promise with a sensible default value so the renderer can at least
 * paint the UI without crashing.
 *
 * This mock populates the PR surfaces with realistic data:
 *   Normal  – 5 PRs (open/draft/merged/closed, varied checks/reviews)
 *   Rebase  – 6 rebase needs across all urgency categories
 *
 * when a snapshot is exported; otherwise a built-in multi-command / groups / runtime demo is used.
 * Work tab: `sessions` come from the snapshot when present; otherwise built-in terminal session rows
 * (same shape as the export script) so the session list is not empty in Vite-only previews.
 * Linear: `getLinearConnectionStatus` and quick-view mocks stay in sync so the top-bar Linear
 * button appears; data is synthetic unless you use the Electron dev shell (real `window.ade` IPC).
 * For real Linear, sync, and lanes in Vite-only preview, run `npm run dev:vite:live` with
 * `ADE_PROJECT_ROOT` pointing at your ADE project (starts the browser runtime bridge).
 *
 * Optional: generate `browser-mock-ade-snapshot.generated.json` with
 *   npm run export:browser-mock-ade
 * to mirror the current project’s `.ade/ade.db` snapshot. Exported lanes, PRs,
 * rebase/history/session/process rows replace the built-in demo data so
 * browser-only UI work follows the same local state as the desktop app.
 * Files tab: snapshot may include `filesTreeByWorkspace` / `filesContentsByWorkspace`
 * from the export script (disk walk at export time); without them, a small
 * synthetic tree is used per lane workspace id.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import {
  applyBrowserMockBrainDown,
  applyBrowserMockUpdateAndFallback,
  browserMockBrainDownScenario,
  browserMockRecoveryScenario,
  browserMockReportScenario,
  createBrowserMockRecoveryBridges,
  showBrowserMockBrainDownPending,
  showBrowserMockRecoveryScreen,
} from "./browserMockRecovery";
import { applyBrowserMockUpdateGate } from "./browserMockUpdateGate";
import {
  BUILT_IN_BROWSER_SETTINGS_DEFAULTS,
  applyBuiltInBrowserSettingsPatch,
  type BuiltInBrowserAgentAccessSnapshot,
  type BuiltInBrowserSettings,
  type BuiltInBrowserSettingsPatch,
} from "../shared/types/builtInBrowser";
import type {
  AppControlEventPayload,
  AppControlRecordingStatus,
  AppControlSession,
} from "../shared/types/appControl";
import { getDefaultModelDescriptor, getModelById, resolveProviderGroupForModel } from "../shared/modelRegistry";
import { fallbackModelLabel, providerReportsUsageLimit } from "../shared/chatFallbackChain";
import { LEGACY_MAX_CHAT_ATTACHMENT_BYTES } from "../shared/chatAttachmentLimits";
import { DEFAULT_ADE_TUNNEL_RELAY_URL } from "../shared/accountDirectory";
import { renderLaneBranchPrefix } from "../shared/laneBranchName";
import { branchNameFromLaneRef } from "../shared/laneBaseResolution";
import { normalizeAppPackageChannel, type AppPackageChannel } from "../shared/packageChannel";
import { deriveSmartLinkPreview } from "../shared/smartLinks";
import { buildSponsoredPickCard } from "../shared/sponsoredPick";
import {
  THREAD_COMMENT_MISSING_MESSAGE,
  formatThreadReviewBlock,
  normalizeThreadCommentAnchor,
  prependThreadReview,
  type ChatThreadComment,
  type ChatThreadCommentCreateArgs,
  type ChatThreadCommentUpdateArgs,
} from "../shared/threadComments";
import { chatLaunchAlreadyStartedMessage, createChatLaunchSnapshot, toQueuedMessage } from "../shared/chatLaunch";
// The fixture must demo the link the product actually opens, so it reads the
// same source the host stamps onto every snapshot.
import { usageProviderAccountUrl } from "../shared/types/usage";
import { remoteProjectBindingKey } from "../shared/projectIdentity";
import { mcpSecretVaultKey, mcpSecretVaultKeyPrefix } from "../shared/mcpRegistry";
import type { ComposioConnectionRecord } from "../shared/composioConnections";
import {
  CHAT_MENTION_KINDS,
  CHAT_MENTION_MAX_PER_KIND,
  CHAT_MENTION_MAX_RESULTS,
  parseChatMentionKindFilter,
  rankChatMentionSuggestions,
} from "../shared/chatMentions";
import {
  DEFAULT_AUTO_UPDATE_PREFERENCES,
  isAdeUsageRangePreset,
  type AdeUsageRangePreset,
  type AutoUpdatePreferences,
  type AgentChatRecoverCodexTurnArgs,
  type AgentChatRecoverCodexTurnResult,
  type AgentChatRecoverTurnArgs,
  type AgentChatRecoverTurnResult,
  type AgentChatPrepareCrossMachineHandoffArgs,
  type AgentChatCrossMachineHandoffRecord,
  type AgentChatCrossMachineBatchMoveArgs,
  type AgentChatCrossMachineBatchMoveRecord,
  type AgentChatCrossMachineHandoffSessionArgs,
  type AgentChatRetryCrossMachineHandoffArgs,
  type AgentChatPreviewCrossMachineHandoffArgs,
  type AgentChatStartCrossMachineHandoffArgs,
  type AgentChatInterruptResult,
  type ChatMentionKind,
  type ChatMentionSuggestArgs,
  type ChatMentionSuggestion,
  type ChatMentionSuggestResult,
  type GitSyncStatusesArgs,
  type LaneListSnapshot,
  type LaneSummary,
  type OpenProjectBinding,
  type AgentChatRestoreCancelledQueueResult,
  type AgentChatResolveUnprocessedMessageArgs,
  type AgentChatResolveUnprocessedMessageResult,
  type AgentChatReactToMessageArgs,
  type AgentChatReactToMessageResult,
  type AgentChatSendArgs,
  type AgentChatSteerArgs,
  type AgentChatCancelSteerArgs,
  type AgentChatMoveSteerArgs,
  MAX_DRAFTS,
  type DraftCreateArgs,
  type DraftUpdateArgs,
  type DraftEntry,
  type RemoteRuntimeActionRequest,
  type ExternalSessionProvider,
} from "../shared/types";
import type { ChatLaunchEvent, ChatLaunchSnapshot } from "../shared/types/chatLaunch";
import type { AccountSettingRow } from "../shared/types/accountSettings";
import { THIS_MACHINE_NAME } from "../shared/machineIdentity";
import { BOT_PINS_SETTING_KEY, BOT_SETTING_SCOPE, botSettingKey, ctoBotIdFor, ctoBotScopeFor, parseBotRows, type BotRegistryRowInput } from "../shared/botRegistry";
import type { BotEvent, BotId, BotLook, BotMachineTarget, BotRegistryChange, BotStatus, BotsCallRequest } from "../shared/types/bots";
import type {
  RemoteMcpAction,
  RemoteMcpActivityEntry,
  RemoteMcpConnectionSummary,
  RemoteMcpStatus,
} from "../shared/types/remoteMcp";
import type { ProviderCompactionSettings } from "../shared/compactionSettings";
import type { ProviderInstanceSettingsPatch } from "../shared/types/providerInstances";
import type { PasswordItemSummary, PasswordSecretSaveInput, PasswordsStatus } from "../shared/types/passwords";
import type {
  ApiCredentialGetArgs,
  ApiCredentialListArgs,
  ApiCredentialRemoveArgs,
  ApiCredentialStoreArgs,
  ApiCredentialSummary,
} from "../shared/types/apiCredentials";
import type {
  IosSimulatorDeviceSettings,
  IosSimulatorElementActionKind,
  IosSimulatorElementActionResult,
  IosSimulatorEventLogPage,
} from "../shared/types/iosSimulator";
import {
  ADE_WELCOME_VIDEO_ID,
  ADE_WELCOME_VIDEO_VERSION,
} from "../shared/welcomeVideo";
import {
  INERT_KEEP_AWAKE_SNAPSHOT,
  type KeepAwakeSnapshot,
} from "../shared/types/keepAwake";
import { createMockExternalSessionsApi } from "./browserMockExternalSessions";
import { applyBrowserMockToolsPane } from "./browserMockToolsPane";
import { applyBrowserMockToolUse } from "./browserMockToolUse";
import { attachBrowserRuntimeBridge } from "./browserRuntimeBridge";
import { rendererPlatformAttribute } from "./lib/platform";
import { applyHostedWebZoom } from "./lib/webZoom";
import { getStoredZoomLevel, zoomFactorForDisplay, zoomFactorForLevel } from "./lib/zoom";
import {
  DEFAULT_ARCHIVE_STALE_DAYS,
  type ArchiveActionArgs,
  type ArchiveActionResult,
  type ArchivedItem,
  type ArchiveListArgs,
  type ArchiveListResult,
  type ArchiveSummary,
  type ArchiveSummaryArgs,
} from "../shared/types/archive";
import { emptyArchiveCounts } from "../shared/archive";
import { ADE_SUGGESTIONS } from "./onboarding/adeTipsSuggestions";
import { EMPTY_SUGGESTIONS_STATE, SUGGESTIONS_STORAGE_KEY, type SuggestionsState } from "./onboarding/situationalSuggestions";
import { ONBOARDING_PROGRESS_STORAGE_KEY, type OnboardingProgress } from "./onboarding/onboardingProgress";
import { resetOnboardingTiers } from "./onboarding/resetOnboardingTiers";
import { markPrivacyPolicyNoticeSeen } from "./lib/privacyPolicyNotice";
import { markUnaskedShown } from "./onboarding/unaskedBudget";
import { MOCK_STREAM_URL, createMockAndroidEmulator } from "./browserMockAndroid";
import { createMockMacScreen } from "./browserMockMacScreen";
import { applyBrowserMockCloud } from "./browserMockCloud";
import { applyBrowserMockProjectMove } from "./browserMockProjectMove";
import { applyBrowserMockProviderLogins } from "./browserMockProviderLogins";
import { applyBrowserMockComputerSignIns } from "./browserMockComputerSignIns";
import { browserMockCtoSpawnEvents } from "./browserMockCtoSpawns";
import { browserMockScoutChatPolishEvents, browserMockScoutNotesEvents, browserMockScoutStallEvents } from "./browserMockScoutChatPolish";

import type { AdeAccountMachine, AdeAccountMachineWipe } from "../shared/types/account";

/** "Sign out and wipe" asked in this preview session, by machine key. */
const mockMachineWipes = new Map<string, AdeAccountMachineWipe>();
const mockRemovedMachines = new Set<string>();
const mockRemovedTargets = new Set<string>();
const mockConnectionSnapshotListeners = new Set<(snapshot: unknown) => void>();
let mockBuildConnectionSnapshot: (() => Promise<unknown>) | null = null;
function emitMockConnectionSnapshot(): void {
  if (!mockBuildConnectionSnapshot || mockConnectionSnapshotListeners.size === 0) return;
  void mockBuildConnectionSnapshot().then((snapshot) => {
    for (const listener of mockConnectionSnapshotListeners) {
      try { listener(snapshot); } catch { /* ignore */ }
    }
  });
}

// The browser preview holds no power locks, so it reports the honest default.
const MOCK_KEEP_AWAKE_SNAPSHOT = INERT_KEEP_AWAKE_SNAPSHOT;
/** Mutable, so a pick in the mock's Settings sticks for the session. */
const MOCK_TERMINAL_SHELL_SETTINGS: TerminalShellSettings = {
  defaultShellId: null,
  savedShellMissing: false,
  automaticShell: "/bin/zsh",
  shells: [
    { id: "/bin/zsh", label: "zsh", path: "/bin/zsh" },
    { id: "/bin/bash", label: "bash", path: "/bin/bash" },
    { id: "/opt/homebrew/bin/fish", label: "fish", path: "/opt/homebrew/bin/fish" },
  ],
};

const noop = () => () => {};
/**
 * The owner's machine as the Apple picker sees it: one iOS runtime, five
 * devices, two booted. Used by the Vite-only preview so the page can be looked
 * at in a browser instead of only in a built Electron app.
 */
const BROWSER_MOCK_SIMULATORS = [
  { udid: "pro", name: "iPhone 17 Pro", runtime: "iOS 26.3", state: "Booted", isAvailable: true, family: "iphone", deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro" },
  { udid: "e", name: "iPhone 17e", runtime: "iOS 26.3", state: "Shutdown", isAvailable: true, family: "iphone", deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17e" },
  { udid: "repro", name: "ADE Repro", runtime: "iOS 26.3", state: "Booted", isAvailable: true, family: "iphone", deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-15-Pro" },
  { udid: "pad", name: "iPad Air 11-inch (M4)", runtime: "iOS 26.3", state: "Shutdown", isAvailable: true, family: "ipad", deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPad-Air-11-inch-M4" },
  { udid: "pad13", name: "iPad Air 13-inch (M4)", runtime: "iOS 26.3", state: "Shutdown", isAvailable: true, family: "ipad", deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPad-Air-13-inch-M4" },
] as const;

const BROWSER_MOCK_DERIVED_DATA_ROOT = "/Users/ada/Library/Developer/Xcode/DerivedData";
const BROWSER_MOCK_DAY_MS = 24 * 60 * 60_000;
/** Xcode's DerivedData in the preview: what `derivedDataDelete` removes from. */
let browserMockDerivedData: Array<{
  folderName: string;
  name: string;
  workspacePath: string | null;
  workspaceMissing: boolean;
  bytes: number;
  ageDays: number;
  kind: "project" | "module-cache";
}> = [
  { folderName: "ADE-bqhzkxwvmtnrfdlcaejgsoypui", name: "ADE", workspacePath: "/Users/ada/code/ADE/apps/ios/ADE.xcworkspace", workspaceMissing: false, bytes: 14.2 * 1024 ** 3, ageDays: 0.1, kind: "project" },
  { folderName: "ADEWidgets-hfmzqpwtkcxrnlvdbjegosayui", name: "ADEWidgets", workspacePath: "/Users/ada/code/ADE/apps/ios/ADEWidgets.xcodeproj", workspaceMissing: false, bytes: 3.6 * 1024 ** 3, ageDays: 2, kind: "project" },
  { folderName: "ModuleCache.noindex", name: "Module cache", workspacePath: null, workspaceMissing: false, bytes: 2.4 * 1024 ** 3, ageDays: 0.2, kind: "module-cache" },
  { folderName: "Notes-dkwprzmtxhqlnvbfcejgsoyaiu", name: "Notes", workspacePath: "/Users/ada/Downloads/Notes/Notes.xcodeproj", workspaceMissing: true, bytes: 1.9 * 1024 ** 3, ageDays: 12, kind: "project" },
  { folderName: "Landmarks-mvqzrkpwtxhnlcbdfejgsoyaiu", name: "Landmarks", workspacePath: "/Users/ada/code/samples/Landmarks/Landmarks.xcodeproj", workspaceMissing: false, bytes: 6.8 * 1024 ** 3, ageDays: 40, kind: "project" },
  { folderName: "ScrumDinger-pzxqmwkrtvhnlcbdfejgsoyaiu", name: "ScrumDinger", workspacePath: "/Users/ada/code/samples/ScrumDinger/ScrumDinger.xcodeproj", workspaceMissing: false, bytes: 0.3 * 1024 ** 3, ageDays: 95, kind: "project" },
];

function browserMockDerivedDataList(args?: { measure?: boolean | null }) {
  const measure = args?.measure === true;
  const nowMs = Date.now();
  const entries = browserMockDerivedData
    .map((entry) => ({
      path: `${BROWSER_MOCK_DERIVED_DATA_ROOT}/${entry.folderName}`,
      folderName: entry.folderName,
      name: entry.name,
      workspacePath: entry.workspacePath,
      workspaceMissing: entry.workspaceMissing,
      sizeBytes: measure ? Math.round(entry.bytes) : null,
      lastUsedAt: new Date(nowMs - entry.ageDays * BROWSER_MOCK_DAY_MS).toISOString(),
      kind: entry.kind,
    }))
    .sort((a, b) => Date.parse(b.lastUsedAt) - Date.parse(a.lastUsedAt));
  return {
    supported: true,
    root: BROWSER_MOCK_DERIVED_DATA_ROOT,
    exists: true,
    entries,
    totalBytes: measure ? entries.reduce((sum, entry) => sum + (entry.sizeBytes ?? 0), 0) : null,
    buildRunning: false,
    measuredAt: measure ? new Date(nowMs).toISOString() : null,
  };
}

function browserMockDerivedDataDelete(args: { paths: string[]; confirmedByUser: true }) {
  if (args?.confirmedByUser !== true) throw new Error("Deleting Xcode build data needs the person's confirmation.");
  const deleted: Array<{ path: string; bytes: number | null }> = [];
  const errors: Array<{ path: string; message: string }> = [];
  for (const target of args.paths ?? []) {
    const entry = browserMockDerivedData.find((item) => `${BROWSER_MOCK_DERIVED_DATA_ROOT}/${item.folderName}` === target);
    if (!entry) {
      errors.push({ path: target, message: "Already gone." });
      continue;
    }
    browserMockDerivedData = browserMockDerivedData.filter((item) => item !== entry);
    deleted.push({ path: target, bytes: Math.round(entry.bytes) });
  }
  return { deleted, errors, freedBytes: deleted.reduce((sum, entry) => sum + (entry.bytes ?? 0), 0) };
}

const BROWSER_MOCK_RUNTIME_DEVICE_TYPES = [
  { identifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro", name: "iPhone 17 Pro", family: "iphone" },
  { identifier: "com.apple.CoreSimulator.SimDeviceType.iPad-Air-11-inch-M4", name: "iPad Air 11-inch (M4)", family: "ipad" },
];

const resolved =
  <T>(v: T) =>
  async () =>
    v;
/**
 * In-memory "Agents can use the ADE browser" for the browser-mock renderer.
 * `window.__adeMockBrowserAgentPrompt()` opens a sample prompt so the dialog
 * can be looked at without a live agent.
 */
function createMockBrowserSettings() {
  let settings: BuiltInBrowserSettings = {
    ...BUILT_IN_BROWSER_SETTINGS_DEFAULTS,
    autoGrant: { ...BUILT_IN_BROWSER_SETTINGS_DEFAULTS.autoGrant },
  };
  const listeners = new Set<(next: BuiltInBrowserSettings) => void>();
  const emit = () => {
    for (const listener of listeners) listener(settings);
    return settings;
  };
  return {
    get: async () => settings,
    set: async (patch: BuiltInBrowserSettingsPatch) => {
      settings = applyBuiltInBrowserSettingsPatch(settings, patch);
      return emit();
    },
    onChange: (cb: (next: BuiltInBrowserSettings) => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}

function createMockBrowserAgentAccess() {
  type Snapshot = BuiltInBrowserAgentAccessSnapshot;
  let snapshot: Snapshot = { enabled: true, mode: "all", laneGrants: [], chatGrants: [], prompts: [] };
  const listeners = new Set<(next: Snapshot) => void>();
  const emit = () => {
    for (const listener of listeners) listener(snapshot);
    return snapshot;
  };
  if (typeof window !== "undefined") {
    (window as unknown as Record<string, unknown>).__adeMockBrowserAgentPrompt = (mode: "lanes" | "chats" = "lanes") => {
      snapshot = {
        ...snapshot,
        mode,
        prompts: [...snapshot.prompts, {
          id: `mock-${Date.now()}`,
          chatSessionId: "3f1c2a9e-0000-4000-8000-000000000001",
          chatTitle: "Fix the sign-in redirect",
          laneId: "7b2d4e10-0000-4000-8000-000000000002",
          laneName: "auth-refactor",
          projectRoot: "/Users/me/Projects/web-app",
          canAllowLane: mode === "lanes",
          canAllowChat: true,
          requestedAt: new Date().toISOString(),
        }],
      };
      emit();
    };
  }
  return {
    get: async () => snapshot,
    setEnabled: async (enabled: boolean) => {
      snapshot = { ...snapshot, enabled, prompts: enabled ? snapshot.prompts : [] };
      return emit();
    },
    setMode: async (mode: Snapshot["mode"]) => {
      snapshot = { ...snapshot, mode, prompts: mode === "all" ? [] : snapshot.prompts };
      return emit();
    },
    answer: async (promptId: string, answer: string) => {
      const prompt = snapshot.prompts.find((entry) => entry.id === promptId);
      if (!prompt) return snapshot;
      const now = new Date().toISOString();
      snapshot = {
        enabled: snapshot.enabled,
        mode: answer === "all" ? "all" : snapshot.mode,
        laneGrants: answer === "lane" && prompt.laneId
          ? [{ projectRoot: prompt.projectRoot, laneId: prompt.laneId, laneName: prompt.laneName, grantedAt: now }, ...snapshot.laneGrants]
          : snapshot.laneGrants,
        chatGrants: answer === "chat" && prompt.chatSessionId
          ? [{ chatSessionId: prompt.chatSessionId, chatTitle: prompt.chatTitle, laneName: prompt.laneName, grantedAt: now }, ...snapshot.chatGrants]
          : snapshot.chatGrants,
        prompts: snapshot.prompts.filter((entry) => entry.id !== promptId),
      };
      return emit();
    },
    revoke: async (args: { kind: string; laneId?: string; chatSessionId?: string }) => {
      snapshot = {
        ...snapshot,
        laneGrants: args.kind === "all" ? [] : snapshot.laneGrants.filter((grant) => !(args.kind === "lane" && grant.laneId === args.laneId)),
        chatGrants: args.kind === "all" ? [] : snapshot.chatGrants.filter((grant) => !(args.kind === "chat" && grant.chatSessionId === args.chatSessionId)),
      };
      return emit();
    },
    onChange: (cb: (next: Snapshot) => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
}

/** The browser preview's move records, by source chat id. */
const browserMockCrossMachineMoves = new Map<string, AgentChatCrossMachineHandoffRecord>();
const browserMockBatchMoves = new Map<string, { record: AgentChatCrossMachineBatchMoveRecord; startedAt: number }>();

const resolvedArg =
  <T>(v: T) =>
  async (_a: any) =>
    v;

/** The CTO's notes in the browser preview; an edit stays until reload. */
const mockCtoNotes: Record<"project" | "user", string> = {
  project: [
    "We release desktop builds from tagged commits on main.",
    "The team prefers concise status updates with next actions.",
    "Current focus: hardening the mobile sync transport.",
  ].join("\n"),
  user: "Prefers a short Brief at the top of each PR.",
};
const mockCtoMemorySnapshot = () => {
  const bytes = (text: string) => new TextEncoder().encode(text).length;
  return {
    memory: mockCtoNotes.project, memoryBytes: bytes(mockCtoNotes.project), memoryLimitBytes: 4096,
    userNotes: mockCtoNotes.user, userNotesBytes: bytes(mockCtoNotes.user), userNotesLimitBytes: 2048,
    openWork: [], notesOverflowArchives: true, updatedAt: new Date().toISOString(),
  };
};
/** The CTO's archive in the browser preview; a recall pins its entry until reload. */
type MockCtoArchiveEntry = {
  id: number; kind: string; scope: string | null; text: string; truncated?: boolean; reason: string | null;
  sourceAt: string | null; sourceLabel: string | null; sourceSessionId: string | null; archivedAt: string;
  fullText?: string; pinned?: boolean;
};
const mockCtoArchive: MockCtoArchiveEntry[] = (() => {
  const now = new Date().toISOString();
  return [
    { id: 7, kind: "fact", scope: null, text: "PR #2492 adds reactions and quiet turns to the CTO; branch cto-reactions.", reason: null, sourceAt: now, sourceLabel: "Tool result (createPrFromLane)", sourceSessionId: "mock-cto-session", archivedAt: now },
    { id: 6, kind: "decision", scope: null, text: "The person chose squash merges for release PRs.", reason: null, sourceAt: now, sourceLabel: "Person", sourceSessionId: "mock-cto-session", archivedAt: now },
    { id: 5, kind: "note", scope: "project", text: "Desktop tests need Node 22 on PATH.", reason: "cold", sourceAt: null, sourceLabel: null, sourceSessionId: null, archivedAt: now },
    { id: 4, kind: "story", scope: null, text: "## Where things stand\nThe CTO is landing the sync transport fixes; the person reviews in the morning…", truncated: true, reason: null, sourceAt: now, sourceLabel: "anthropic/claude-haiku-5-5", sourceSessionId: null, archivedAt: now },
    { id: 3, kind: "discovery", scope: null, text: "Vitest localStorage suites need Node 22 [topic:testing]", reason: "drained", sourceAt: now, sourceLabel: "Worker discovery", sourceSessionId: null, archivedAt: now },
    { id: 2, kind: "note", scope: "user", text: "Prefers short status updates.", reason: "replaced", sourceAt: null, sourceLabel: null, sourceSessionId: null, archivedAt: now },
    { id: 1, kind: "fact", scope: null, text: "Lane sync-hardening runs on the Mac Studio.", reason: null, sourceAt: now, sourceLabel: "CTO", sourceSessionId: "mock-cto-session", archivedAt: now },
  ].map((entry) => (entry.kind === "story"
    ? { ...entry, fullText: `${entry.text.replace(/…$/, "")}. Next: cut the release once the transport fixes merge.` }
    : entry));
})();
/** A failed built-in run: the "Clean up merged lanes" template run by hand. */
const BROWSER_MOCK_FAILED_RUN = {
  id: "run-2",
  automationId: "auto-clean-up-merged-lanes",
  chatSessionId: null,
  triggerType: "manual",
  startedAt: new Date(Date.now() - 2 * 60_000).toISOString(),
  endedAt: new Date(Date.now() - 2 * 60_000 + 4).toISOString(),
  status: "failed",
  executionKind: "built-in",
  actionsCompleted: 0,
  actionsTotal: 1,
  errorMessage: "No lane to delete. This step deletes the lane its trigger names; pick a lane when you run it by hand, or set a target lane on the step.",
  spendUsd: 0,
  confidence: null,
  triggerMetadata: { reason: "clean-up-merged-lanes", scheduledAt: new Date(Date.now() - 2 * 60_000).toISOString() },
  summary: null,
  billingCode: "auto:clean-up-merged-lanes",
};
/** Mirrors `createLoginImportUnavailableStub` in the hosted web adapter. */
const LOGIN_IMPORT_UNAVAILABLE = {
  ok: false as const,
  sourceId: "",
  status: "unsupported" as const,
  reason: `Login import needs the ${BRAND.NAME} desktop app on the machine holding the browser.`,
  settingsPaneId: null,
};
const resolvedArg2 =
  <T>(v: T) =>
  async (_a: any, _b: any) =>
    v;

/**
 * A storage snapshot shaped like a real project for Settings → Project → Disk space in the
 * browser preview: a few lanes (one archived, one left over), history, caches,
 * build staging, proof and the database, with a cleanup history.
 */
function createMockStorageSnapshot(now: string) {
  const MB = 1024 ** 2;
  const GB = 1024 ** 3;
  const root = MOCK_PROJECT.rootPath;
  const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60_000).toISOString();
  const item = (
    id: string,
    label: string,
    path: string,
    bytes: number,
    safety: "safe_to_remove" | "compressible" | "review_first" | "protected",
    extra: Record<string, unknown> = {},
  ) => ({ id, label, path, bytes, fileCount: Math.max(1, Math.round(bytes / (64 * 1024))), lastModifiedAt: daysAgo(9), safety, ...extra });
  const lanes = [
    item("lanes_worktrees:auth", "auth-refactor", `${root}/.ade/worktrees/auth-refactor`, 2.4 * GB, "protected", { laneStatus: "active", laneId: "lane-auth" }),
    item("lanes_worktrees:billing", "billing-page", `${root}/.ade/worktrees/billing-page`, 1.7 * GB, "protected", { laneStatus: "active", laneId: "lane-billing" }),
    item("lanes_worktrees:onboard", "onboarding-copy", `${root}/.ade/worktrees/onboarding-copy`, 1.1 * GB, "review_first", { laneStatus: "archived", laneId: "lane-onboard" }),
    item("lanes_worktrees:search", "search-index", `${root}/.ade/worktrees/search-index`, 860 * MB, "protected", {
      laneStatus: "active",
      laneId: "lane-search",
      buildOutputRemoved: { at: daysAgo(3), bytes: 1.3 * GB, folders: ["node_modules", "apps/web/.next"] },
    }),
    item("lanes_worktrees:old", "spike-graphql", `${root}/.ade/worktrees/spike-graphql`, 420 * MB, "review_first", { laneStatus: "orphaned" }),
  ];
  const categories = [
    { id: "lanes_worktrees" as const, items: lanes, safety: "review_first" as const },
    {
      id: "chats_history" as const,
      items: [
        item("chats_history:transcripts", "Chat and terminal history", `${root}/.ade/transcripts`, 640 * MB, "compressible"),
        item("chats_history:deleted_lane_chats", "Chats from deleted lanes", `${root}/.ade/transcripts/chat`, 412 * MB, "review_first", {
          detail: `813 chats whose lane was deleted. ${BRAND.NAME} no longer tracks or shows them, but their files are still on this machine, in this folder:`,
        }),
      ],
      safety: "compressible" as const,
      compressibleBytes: 410 * MB,
    },
    {
      id: "caches" as const,
      items: [
        item("caches:agent-tools", "agent-tools", `${root}/.ade/cache/agent-tools`, 180 * MB, "safe_to_remove", { detail: "Recreated when needed" }),
        item("caches:chat-sessions", "Chat session records", `${root}/.ade/cache/chat-sessions`, 36 * MB, "protected", { detail: "Required to keep existing chats available" }),
      ],
      safety: "protected" as const,
    },
    {
      id: "build_release" as const,
      items: [
        item("build_release:a", "Release and build staging", "/tmp/ade-release-a", 210 * MB, "safe_to_remove"),
        item("build_release:b", "Release and build staging", "/tmp/ade-release-b", 96 * MB, "safe_to_remove"),
        item("build_release:c", "Release and build staging", "/tmp/ade-release-c", 0, "safe_to_remove"),
      ],
      safety: "safe_to_remove" as const,
    },
    {
      id: "proof_attachments" as const,
      items: [item("proof_attachments:cu", "Proof and recordings", `${root}/.ade/artifacts/computer-use`, 320 * MB, "review_first")],
      safety: "review_first" as const,
    },
    { id: "recovery_backups" as const, items: [], safety: "review_first" as const },
    {
      id: "database" as const,
      items: [
        item("database:db", "Project database", `${root}/.ade/ade.db`, 212 * MB, "protected"),
        item("database:wal", "Project database support file", `${root}/.ade/ade.db-wal`, 38 * MB, "protected"),
      ],
      safety: "protected" as const,
    },
  ].map((category) => ({
    ...category,
    bytes: category.items.reduce((sum, entry) => sum + entry.bytes, 0),
    fileCount: category.items.reduce((sum, entry) => sum + entry.fileCount, 0),
    itemCount: category.items.length,
  }));
  const run = (days: number, trigger: "daily" | "manual", files: number, db: number, history: number, dbSize: number) => ({
    startedAt: daysAgo(days),
    finishedAt: daysAgo(days),
    trigger,
    actions: [
      ...(files > 0 ? [{ ledgerId: "fs.tmp_staging", kind: "delete" as const, itemsAffected: 4, bytesReclaimed: files, durationMs: 900, skippedReason: null, error: null }] : []),
      { ledgerId: "db.automation_ingress_events", kind: "prune" as const, itemsAffected: 120, bytesReclaimed: db, durationMs: 40, skippedReason: null, error: null },
      { ledgerId: "fs.transcripts", kind: "compress" as const, itemsAffected: 6, bytesReclaimed: history, durationMs: 300, skippedReason: null, error: null },
    ],
    reclaimedBytes: files + db + history,
    dbSizeBytes: dbSize,
    dbSizeDefinition: "files" as const,
  });
  const journal = [
    run(0.2, "manual", 392 * MB, 9 * MB, 4.6 * MB, 250 * MB),
    run(1, "daily", 0, 2 * MB, 1.2 * MB, 262 * MB),
    run(2, "daily", 0, 3 * MB, 0.8 * MB, 266 * MB),
    run(3, "daily", 0, 0, 2.1 * MB, 271 * MB),
    run(5, "manual", 120 * MB, 6 * MB, 0, 268 * MB),
    run(6, "daily", 0, 1 * MB, 0.4 * MB, 259 * MB),
  ];
  return {
    generatedAt: now,
    projectRoot: root,
    volume: { freeBytes: 68 * GB, totalBytes: 494 * GB },
    totalAdeBytes: categories.reduce((sum, category) => sum + category.bytes, 0),
    categories,
    scanDurationMs: 1_840,
    truncated: false,
    extras: {
      dbBreakdown: [
        { table: "automation_ingress_events", label: "Webhook history", bytes: 12 * MB, category: "webhooks", action: "prunable" },
        { table: "operations", label: "Sync bookkeeping", bytes: 46 * MB, category: "sync_bookkeeping", action: "compactable" },
        { table: "pull_request_snapshots", label: "Pull request cache", bytes: 18 * MB, category: "pr_cache", action: "prunable" },
        { table: "core", label: "Core data", bytes: 136 * MB, category: "core", action: null },
      ],
      maintenance: { lastRun: journal[0], journal },
      safeReclaimableBytes: 486 * MB,
      policyChips: {},
      providerHistory: [
        { provider: "claude", label: "Claude", paths: ["/Users/ada/.claude/projects"], bytes: 15_600 * MB, fileCount: 8_511, note: "Claude deletes its own sessions after 30 days unless its cleanupPeriodDays setting says otherwise." },
        { provider: "codex", label: "Codex", paths: ["/Users/ada/.codex/sessions", "/Users/ada/.codex/archived_sessions"], bytes: 9_100 * MB, fileCount: 4_284, note: "Codex keeps every session until it is deleted." },
        { provider: "opencode", label: "OpenCode", paths: ["/Users/ada/.local/share/opencode"], bytes: 2_600 * MB, fileCount: 34_769, note: "One database plus file snapshots, managed by OpenCode." },
      ],
      deletedLaneProviderCopies: { chatCount: 258, bytes: 3_900 * MB, chatSessionsDir: `${root}/.ade/cache/chat-sessions` },
    },
    lifecycle: {
      lastScanAt: daysAgo(0.1),
      nextScanAt: daysAgo(-0.9),
      scanInProgress: false,
      policy: {
        archiveIdleAfterDays: 14,
        freeUpSpaceAfterDays: 14,
        freeUpSpaceMode: "ask",
        deleteArchivedAfterDays: 0,
        deleteLocalBranchOnAutoDelete: false,
        cleanBuildOutputAfterDays: 7,
      },
      archivedAutomatically: 1,
      freeUpDueCount: 2,
      buildOutput: {
        lastCheckAt: daysAgo(0.2),
        totalFreedBytes: 4.1 * GB,
        since: daysAgo(12),
        lanes: [
          { laneId: "lane-search", laneName: "search-index", removedAt: daysAgo(3), bytes: 1.3 * GB, folders: ["node_modules", "apps/web/.next"], failures: [] },
          { laneId: "lane-onboard", laneName: "onboarding-copy", removedAt: daysAgo(9), bytes: 2.8 * GB, folders: ["node_modules", "dist"], failures: [{ folder: "target", reason: "A program is using files in it." }] },
        ],
      },
    },
  };
}

/** A project health report with a few issues and lanes, for Settings → Project in the browser preview. */
function createMockProjectHealthReport(now: string) {
  const root = MOCK_PROJECT.rootPath;
  const daysAgo = (days: number) => new Date(Date.parse(now) - days * 24 * 60 * 60_000).toISOString();
  const lane = (
    laneId: string,
    name: string,
    extra: Partial<{ laneType: string; pr: { number: number; state: string; url: string | null; mergedAt: string | null } | null; lastActivityAt: string; dirty: boolean; changedFileCount: number; unpushedCommits: number; runningSessions: number; stale: "pr-merged" | "pr-closed" | "idle" | null; safeToArchive: boolean }> = {},
  ) => ({
    laneId,
    name,
    laneType: extra.laneType ?? "worktree",
    worktreePath: extra.laneType === "primary" ? root : `${root}/.ade/worktrees/${name}`,
    branch: extra.laneType === "primary" ? "main" : `ade/${name}`,
    folderExists: true,
    pr: extra.pr ?? null,
    lastActivityAt: extra.lastActivityAt ?? daysAgo(1),
    dirty: extra.dirty ?? false,
    changedFileCount: extra.changedFileCount ?? 0,
    unpushedCommits: extra.unpushedCommits ?? 0,
    runningSessions: extra.runningSessions ?? 0,
    stale: extra.stale ?? null,
    safeToArchive: extra.safeToArchive ?? !(extra.dirty || extra.unpushedCommits),
  });
  return {
    lanes: [
      lane("lane-main", "main", { laneType: "primary", lastActivityAt: daysAgo(0) }),
      lane("lane-billing", "billing-page", { pr: { number: 412, state: "merged", url: "https://github.com/mock/repo/pull/412", mergedAt: daysAgo(3) }, stale: "pr-merged", lastActivityAt: daysAgo(3) }),
      lane("lane-search", "search-index", { stale: "idle", lastActivityAt: daysAgo(21) }),
      lane("lane-spike", "perf-spike", { pr: { number: 398, state: "closed", url: null, mergedAt: null }, stale: "pr-closed", dirty: true, changedFileCount: 3, lastActivityAt: daysAgo(9) }),
      lane("lane-auth", "auth-refactor", { pr: { number: 431, state: "open", url: null, mergedAt: null }, runningSessions: 1, lastActivityAt: daysAgo(0) }),
      lane("lane-docs", "docs-pass", { unpushedCommits: 2, lastActivityAt: daysAgo(2) }),
    ],
    staleAfterDays: 14,
    projectRoot: root,
    checkedAt: now,
    previousRoots: ["/Users/mock/Projects/old-location"],
    drive: { name: "Macintosh HD", internal: true, freeBytes: 68 * 1024 ** 3, totalBytes: 494 * 1024 ** 3 },
    issues: [
      {
        id: "stale-paths",
        area: "location" as const,
        severity: "problem" as const,
        title: "14 saved paths still name the old folder",
        detail: "Chats, proof and lane records that point at the old folder open nothing. Updating them points each at this folder.",
        items: ["Chat transcripts (9)", "Proof items (3)", "Lane records (2)"],
        fix: { id: "update-paths", label: "Update paths", description: `Points every saved path at ${root}. Synced to your other devices like any edit.`, kind: "change" as const },
      },
      {
        id: "dependencies",
        area: "dependencies" as const,
        severity: "warning" as const,
        title: "packages/demo and examples/starter have no packages installed",
        detail: "Building or running them fails until they are installed. The rest of the project has its packages.",
        items: ["packages/demo: npm install", "examples/starter: pnpm install"],
        ignorablePaths: ["packages/demo", "examples/starter"],
        fix: { id: "install-dependencies", label: "Install", description: "Opens a terminal in each folder and runs its install there, where you can watch it: npm install; pnpm install.", kind: "terminal" as const },
      },
      {
        id: "drive-backup",
        area: "drive" as const,
        severity: "info" as const,
        title: "Time Machine doesn't back up this drive",
        detail: `Pushed branches are safe on your git host, but unpushed work, ${BRAND.NAME}'s chats and proof on this drive have no backup.`,
      },
      {
        id: "stale-lanes",
        area: "git" as const,
        severity: "info" as const,
        title: "3 lanes look done",
        detail: "Their PR is merged or closed, or nothing happened in them for 14 days. 2 can be archived without losing anything; the rest have changes or unpushed commits.",
        items: ["billing-page: PR #412 merged", "search-index: idle", "perf-spike: PR #398 closed (has unsaved work)"],
      },
    ],
    checks: [
      { id: "stale-paths", label: "Saved paths point at this folder", ok: false },
      { id: "lane-folders", label: "Every lane has its folder", ok: true },
      { id: "git-links", label: "Lanes are linked to this repository", ok: true },
      { id: "symlinks", label: "Links point inside this project", ok: true },
      { id: "dependencies", label: "Dependencies are installed", ok: false },
      { id: "agent-trust", label: "Agents trust this folder", ok: true },
    ],
  };
}

/**
 * In-memory archive for the browser preview: a few archived lanes, chats, and
 * shells of different ages, so Settings → Archive and the reminder banner have
 * something to show. Restore and delete drop the item from the list.
 */
function createMockArchive() {
  const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60_000).toISOString();
  let items: ArchivedItem[] = [
    { kind: "chat", id: "mock-archived-chat-1", title: "Refactor auth middleware", laneId: "lane-auth", laneName: "auth-refactor", laneColor: "#38bdf8", archivedAt: daysAgo(2), sizeBytes: 412_000, toolType: "claude-chat" },
    { kind: "shell", id: "mock-archived-shell-1", title: "npm run dev", laneId: "lane-auth", laneName: "auth-refactor", laneColor: "#38bdf8", archivedAt: daysAgo(5), sizeBytes: 38_000, toolType: "shell", parentChatId: "mock-archived-chat-1" },
    { kind: "lane", id: "lane-old-spike", title: "old-spike", laneId: "lane-old-spike", laneName: "old-spike", laneColor: "#f472b6", archivedAt: daysAgo(21), sizeBytes: 184 * 1024 ** 2, worktreePresent: true, branchRef: "ade/old-spike" },
    { kind: "chat", id: "mock-archived-chat-2", title: "Investigate flaky test", laneId: "lane-old-spike", laneName: "old-spike", laneColor: "#f472b6", archivedAt: daysAgo(30), sizeBytes: 1_250_000, toolType: "codex-chat" },
    { kind: "lane", id: "lane-reclaimed", title: "reclaimed-experiment", laneId: "lane-reclaimed", laneName: "reclaimed-experiment", laneColor: "#a3e635", archivedAt: daysAgo(60), sizeBytes: null, worktreePresent: false, branchRef: "ade/reclaimed-experiment" },
  ];
  if (BROWSER_MOCK_DEMO) items = [];
  const ageDays = (item: ArchivedItem) => (Date.now() - Date.parse(item.archivedAt)) / (24 * 60 * 60_000);
  const remove = async (args: ArchiveActionArgs, _pin?: unknown): Promise<ArchiveActionResult> => {
    const result: ArchiveActionResult = { done: [], failed: [] };
    for (const ref of args?.items ?? []) {
      const before = items.length;
      items = items.filter((item) => !(item.kind === ref.kind && item.id === ref.id));
      if (items.length < before) result.done.push(ref);
      else result.failed.push({ ...ref, error: "Not archived." });
    }
    return result;
  };
  return {
    list: async (args?: ArchiveListArgs, _pin?: unknown): Promise<ArchiveListResult> => ({
      items: items.filter((item) =>
        (!args?.kinds?.length || args.kinds.includes(item.kind))
        && (!args?.olderThanDays || ageDays(item) >= args.olderThanDays)),
      staleAfterDays: DEFAULT_ARCHIVE_STALE_DAYS,
    }),
    summary: async (args?: ArchiveSummaryArgs, _pin?: unknown): Promise<ArchiveSummary> => {
      const olderThanDays = args?.olderThanDays ?? DEFAULT_ARCHIVE_STALE_DAYS;
      const byKind = emptyArchiveCounts();
      const staleByKind = emptyArchiveCounts();
      let staleBytes: number | null = null;
      for (const item of items) {
        byKind[item.kind] += 1;
        if (ageDays(item) < olderThanDays) continue;
        staleByKind[item.kind] += 1;
        if (item.sizeBytes != null) staleBytes = (staleBytes ?? 0) + item.sizeBytes;
      }
      const oldest = [...items].sort((a, b) => Date.parse(a.archivedAt) - Date.parse(b.archivedAt))[0];
      return {
        total: items.length,
        byKind,
        olderThanDays,
        staleTotal: staleByKind.lane + staleByKind.chat + staleByKind.shell,
        staleByKind,
        staleBytes,
        oldestArchivedAt: oldest?.archivedAt ?? null,
      };
    },
    restore: remove,
    delete: remove,
  };
}
/* ── chatLaunch (browser preview) ─────────────────────────────────────────
   A small simulator so the Vite preview shows a new-lane launch moving:
   fetch → check out files (with %) → start agent, a few hundred ms apart. A
   CLI launch parks at awaiting-client like the real brain. */
const browserMockChatLaunches = new Map<string, ChatLaunchSnapshot>();
const browserMockChatLaunchListeners = new Set<(event: ChatLaunchEvent) => void>();

function emitBrowserMockChatLaunch(launch: ChatLaunchSnapshot): ChatLaunchSnapshot {
  const next = { ...launch, sequence: launch.sequence + 1, updatedAt: new Date().toISOString() };
  browserMockChatLaunches.set(next.launchId, next);
  for (const listener of browserMockChatLaunchListeners) listener({ type: "launch-updated", launch: next });
  return next;
}

function advanceBrowserMockChatLaunch(launchId: string): void {
  const launch = browserMockChatLaunches.get(launchId);
  if (!launch || launch.phase !== "running") return;
  const now = new Date().toISOString();
  const stages = launch.stages.map((stage) => ({ ...stage }));
  const running = stages.find((stage) => stage.status === "running");
  if (running?.id === "checkout" && (running.percent ?? 0) < 100) {
    running.percent = Math.min(100, (running.percent ?? 0) + 25);
    running.detail = "4,917 files";
    emitBrowserMockChatLaunch({ ...launch, stages, laneCreated: true, worktreePath: `/tmp/${launch.laneName}` });
    window.setTimeout(() => advanceBrowserMockChatLaunch(launchId), 260);
    return;
  }
  if (running) {
    running.status = "done";
    running.endedAt = now;
    if (running.id === "fetch") running.detail = "origin/main at 807fb2c";
  }
  const next = stages.find((stage) => stage.status === "pending");
  if (next && !(next.id === "agent" && launch.kind === "cli")) {
    next.status = "running";
    next.startedAt = now;
    if (next.id === "checkout") next.percent = 0;
    emitBrowserMockChatLaunch({ ...launch, stages, laneCreated: launch.laneCreated || next.id !== "fetch" });
    window.setTimeout(() => advanceBrowserMockChatLaunch(launchId), 420);
    return;
  }
  if (next && launch.kind === "cli") {
    emitBrowserMockChatLaunch({ ...launch, stages, phase: "awaiting-client", laneCreated: true });
    return;
  }
  emitBrowserMockChatLaunch({
    ...launch,
    stages,
    phase: "completed",
    laneCreated: true,
    sessionCreated: true,
    agentStarted: true,
    endedAt: now,
    queuedMessages: [],
  });
}

function startBrowserMockChatLaunch(args: any = {}): ChatLaunchSnapshot {
  const existing = browserMockChatLaunches.get(String(args.launchId));
  if (existing) return existing;
  const now = new Date().toISOString();
  const base = createChatLaunchSnapshot({
    launch: { ...args, launchId: String(args.launchId) },
    laneId: String(args.laneId ?? `lane-${Date.now()}`),
    laneName: String(args.laneName ?? "New lane"),
    includeFetch: true,
    includeEnvironment: false,
    nowIso: now,
  });
  const launch: ChatLaunchSnapshot = {
    ...base,
    branchRef: `refs/heads/ade/${base.launchId.slice(0, 8)}`,
    baseRef: base.baseRef ?? "origin/main",
    stages: base.stages.map((stage, index) => (index === 0 ? { ...stage, status: "running", startedAt: now } : stage)),
  };
  browserMockChatLaunches.set(launch.launchId, launch);
  window.setTimeout(() => advanceBrowserMockChatLaunch(launch.launchId), 420);
  return launch;
}

/**
 * Reads a preview-only override from the URL (plain query or hash query) and
 * remembers it in localStorage so it survives in-app navigation.
 */
function browserMockOverride(param: string, storageKey: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    const search = new URLSearchParams(window.location.search);
    const hash = window.location.hash;
    const hashQueryIndex = hash.indexOf("?");
    const hashSearch = new URLSearchParams(
      hashQueryIndex >= 0 ? hash.slice(hashQueryIndex + 1) : "",
    );
    const fromUrl = search.get(param) ?? hashSearch.get(param);
    if (fromUrl) {
      window.localStorage?.setItem(storageKey, fromUrl);
      return fromUrl;
    }
    return window.localStorage?.getItem(storageKey) ?? null;
  } catch {
    return null;
  }
}

/**
 * The mock is stable by default so the browser preview matches a normal build.
 * Override it to exercise the channel badge without packaging anything:
 *   http://localhost:5173/#/work?adeChannel=beta   (or ?adeChannel=beta)
 *   localStorage.setItem("ade.mock.packageChannel", "alpha")
 */
function browserMockPackageChannel(): AppPackageChannel {
  return normalizeAppPackageChannel(
    browserMockOverride("adeChannel", "ade.mock.packageChannel"),
  );
}

/**
 * Host platform the preview should pretend to run on. Defaults to the real
 * browser's platform (so the preview matches the machine you are on) and can be
 * forced to exercise platform-gated UI:
 *   http://localhost:5173/?adePlatform=win32   (or darwin / linux)
 *   localStorage.setItem("ade.mock.platform", "darwin")
 */
function browserMockPlatform(): string {
  const forced = browserMockOverride("adePlatform", "ade.mock.platform");
  const normalized = forced?.trim().toLowerCase();
  if (normalized === "win32" || normalized === "darwin" || normalized === "linux") {
    return normalized;
  }
  return rendererPlatformAttribute();
}

/* ── App Control (browser preview) ───────────────────────────────────────
   A stateful mock so the App Control pane, its strip, the recording chrome and
   the floating player can be looked at in the Vite preview. Pick the starting
   state with the URL (plain or hash query), remembered in localStorage:

     ?adeAppControl=off         No app: the Off card with Launch and Attach
     ?adeAppControl=live        An attached app with a live frame (default)
     ?adeAppControl=recording   The same app, recording for 12 seconds
     ?adeAppControl=permission  Record refused: Screen Recording is off

   Launch or Attach from the Off card goes live, Stop goes back to Off, and
   Record / Stop recording round-trip with a "Saved to proof" receipt. */

type MockAppControlState = "off" | "live" | "recording" | "permission";

function browserMockAppControlState(): MockAppControlState {
  if (BROWSER_MOCK_DEMO) return "off";
  const raw = browserMockOverride("adeAppControl", "ade.mock.appControl")?.trim().toLowerCase();
  return raw === "off" || raw === "recording" || raw === "permission" ? raw : "live";
}

/** A believable app window, drawn as SVG and rasterized once for frames. */
function mockAppControlSvg(): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800" viewBox="0 0 1280 800">
  <rect width="1280" height="800" fill="#0f1115"/>
  <rect width="1280" height="44" fill="#171a21"/>
  <circle cx="24" cy="22" r="6" fill="#ff5f57"/><circle cx="44" cy="22" r="6" fill="#febc2e"/><circle cx="64" cy="22" r="6" fill="#28c840"/>
  <text x="640" y="27" fill="#9aa3b2" font-family="-apple-system,Segoe UI,sans-serif" font-size="14" text-anchor="middle">${BRAND.NAME} Playground</text>
  <rect x="0" y="44" width="240" height="756" fill="#13161c"/>
  <g font-family="-apple-system,Segoe UI,sans-serif" font-size="14" fill="#c9d1dc">
    <rect x="12" y="64" width="216" height="32" rx="6" fill="#232838"/>
    <text x="28" y="85">Inbox</text><text x="28" y="125" fill="#8b94a3">Drafts</text><text x="28" y="161" fill="#8b94a3">Settings</text>
  </g>
  <g font-family="-apple-system,Segoe UI,sans-serif">
    <text x="288" y="112" fill="#e6ebf2" font-size="28" font-weight="600">Sign in to continue</text>
    <text x="288" y="144" fill="#8b94a3" font-size="15">Use the account you set up in the playground.</text>
    <rect x="288" y="180" width="440" height="44" rx="8" fill="#171a21" stroke="#2c3240"/>
    <text x="304" y="208" fill="#6b7383" font-size="15">you@example.com</text>
    <rect x="288" y="240" width="440" height="44" rx="8" fill="#171a21" stroke="#2c3240"/>
    <text x="304" y="268" fill="#6b7383" font-size="15">Password</text>
    <rect x="288" y="308" width="140" height="42" rx="8" fill="#7c6cf6"/>
    <text x="358" y="335" fill="#ffffff" font-size="15" font-weight="600" text-anchor="middle">Sign in</text>
  </g>
  <rect x="820" y="96" width="400" height="260" rx="12" fill="#171a21" stroke="#232838"/>
  <text x="844" y="132" fill="#c9d1dc" font-family="-apple-system,Segoe UI,sans-serif" font-size="15" font-weight="600">Activity</text>
  <rect x="844" y="152" width="352" height="10" rx="5" fill="#232838"/><rect x="844" y="152" width="220" height="10" rx="5" fill="#7c6cf6"/>
  <rect x="844" y="180" width="352" height="10" rx="5" fill="#232838"/><rect x="844" y="180" width="140" height="10" rx="5" fill="#38bdf8"/>
</svg>`;
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

function createMockAppControl() {
  type Listener = (event: AppControlEventPayload) => void;
  const listeners = new Set<Listener>();
  let state = browserMockAppControlState();
  let laneId: string | null = null;
  let recordingStartedAt: string | null = state === "recording" ? new Date(Date.now() - 12_000).toISOString() : null;
  let pngBase64: string | null = null;
  let frameTimer: number | null = null;
  const svgDataUrl = mockAppControlSvg();

  const session = (): AppControlSession => ({
    id: "mock-app-control-session",
    appKind: "electron",
    label: `${BRAND.NAME} Playground`,
    projectRoot: MOCK_PROJECT.rootPath,
    laneId,
    cwd: MOCK_PROJECT.rootPath,
    command: "pnpm dev",
    pid: 4242,
    terminalSessionId: null,
    terminalPtyId: null,
    cdpPort: 9222,
    cdpEndpoint: "ws://127.0.0.1:9222/devtools/page/mock",
    cdpTargetId: "mock-target",
    provider: "cdp",
    driver: "cdp",
    chatSessionId: null,
    startedAt: new Date(Date.now() - 60_000).toISOString(),
    connectedAt: new Date(Date.now() - 58_000).toISOString(),
    status: "connected",
    lastError: null,
    lastObservationId: null,
    lastTraceEntryId: null,
  });
  const activeSession = () => (state === "off" ? null : session());
  const permissionsDenied = { screenRecording: "denied", accessibility: "granted" } as const;
  const recordingStatus = (): AppControlRecordingStatus => ({
    laneId: laneId ?? "",
    running: state === "recording",
    startedAt: state === "recording" ? recordingStartedAt : null,
    filePath: null,
    durationMs: null,
    caption: state === "recording" ? `App Control recording of ${BRAND.NAME} Playground` : null,
    engine: "window-capture",
    lastError: state === "permission" ? `Screen Recording is off for ${BRAND.NAME}.` : null,
    permissions: state === "permission" ? permissionsDenied : null,
  });
  const emit = (event: AppControlEventPayload) => {
    for (const listener of [...listeners]) listener(event);
  };
  const rasterize = async (): Promise<string | null> => {
    if (pngBase64) return pngBase64;
    try {
      const image = new Image();
      image.src = svgDataUrl;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = 1280;
      canvas.height = 800;
      canvas.getContext("2d")?.drawImage(image, 0, 0);
      pngBase64 = canvas.toDataURL("image/jpeg", 0.8).split(",")[1] ?? null;
    } catch {
      pngBase64 = null;
    }
    return pngBase64;
  };
  const emitFrame = async () => {
    if (state === "off" || !laneId) return;
    const data = await rasterize();
    if (!data) return;
    emit({
      type: "frame",
      laneId,
      frame: {
        sessionId: "mock-app-control-session",
        laneId,
        cdpTargetId: "mock-target",
        data,
        mimeType: "image/jpeg",
        width: 1280,
        height: 800,
        scale: 1,
        viewportWidth: 1280,
        viewportHeight: 800,
        capturedAt: new Date().toISOString(),
      },
    });
  };
  // A screencast only while something listens, once a second: enough for the
  // "live" look without a 30 fps loop in a preview tab.
  const syncFrames = () => {
    if (listeners.size > 0 && state !== "off") {
      if (frameTimer == null) frameTimer = window.setInterval(() => void emitFrame(), 1_000);
      void emitFrame();
    } else if (frameTimer != null) {
      window.clearInterval(frameTimer);
      frameTimer = null;
    }
  };
  const noteLane = (args: any) => {
    const next = typeof args?.laneId === "string" && args.laneId ? args.laneId : null;
    if (next) laneId = next;
  };
  const goLive = async (args: any) => {
    noteLane(args);
    state = "live";
    emit({ type: "session-started", laneId, session: session() });
    syncFrames();
    return session();
  };

  return {
    getStatus: async (args?: any) => {
      noteLane(args);
      const current = activeSession();
      return {
        platform: "darwin" as NodeJS.Platform,
        supported: true,
        laneId,
        activeSession: current,
        sessions: current ? [current] : [],
        providers: [{ provider: "cdp" as const, available: true }],
      };
    },
    launch: goLive,
    launchInTerminal: goLive,
    connect: goLive,
    stop: async (args?: any) => {
      noteLane(args);
      const previous = activeSession();
      state = "off";
      recordingStartedAt = null;
      emit({ type: "session-stopped", laneId, previousSession: previous });
      syncFrames();
      return { ok: true as const, previousSession: previous };
    },
    focusWindow: resolvedArg({ ok: true as const }),
    minimizeWindow: resolvedArg({ ok: true as const }),
    screenshot: async () => ({
      sessionId: "mock-app-control-session",
      capturedAt: new Date().toISOString(),
      width: 1280,
      height: 800,
      dataUrl: svgDataUrl,
    }),
    getSnapshot: async (args?: any) => {
      noteLane(args);
      return {
        session: activeSession(),
        capturedAt: new Date().toISOString(),
        screenshot: state === "off" ? null : {
          sessionId: "mock-app-control-session",
          cdpTargetId: "mock-target",
          capturedAt: new Date().toISOString(),
          width: 1280,
          height: 800,
          dataUrl: svgDataUrl,
        },
        screen: { width: 1280, height: 800, scale: 1, viewportWidth: 1280, viewportHeight: 800, scaleX: 1, scaleY: 1 },
        elements: [],
        hitElement: null,
        providers: [{ provider: "cdp" as const, available: true, elementCount: 0 }],
        url: "http://localhost:5173/sign-in",
        title: `${BRAND.NAME} Playground`,
      };
    },
    inspectPoint: resolvedArg({} as any),
    selectPoint: resolvedArg({} as any),
    click: resolvedArg({ ok: true as const }),
    typeText: resolvedArg({ ok: true as const }),
    scroll: resolvedArg({ ok: true as const }),
    dispatchKey: resolvedArg({ ok: true as const }),
    listTargets: async () => (state === "off" ? [] : [
      { id: "mock-target", title: `${BRAND.NAME} Playground`, url: "http://localhost:5173/sign-in", type: "page", active: true },
    ]),
    attachToTarget: async () => session(),
    listDrivers: async () => ({
      platform: "darwin" as NodeJS.Platform,
      activeDriver: "cdp" as const,
      drivers: [
        { driver: "cdp" as const, status: "available" as const, reason: null, implemented: true },
        {
          driver: "computer_use" as const,
          status: "unavailable" as const,
          reason: "The computer-use App Control driver is not built yet.",
          implemented: false,
        },
      ],
    }),
    observe: resolvedArg({} as any),
    getTrace: async () => ({ sessionId: activeSession()?.id ?? null, entries: [] }),
    windows: async () => ({ sessionId: activeSession()?.id ?? null, activeTargetId: "mock-target", windows: [] }),
    switchWindow: async () => ({ sessionId: activeSession()?.id ?? null, activeTargetId: "mock-target", windows: [] }),
    getRecordingStatus: async (args?: any) => {
      noteLane(args);
      return recordingStatus();
    },
    getLatestFrame: async () => null,
    startRecording: async (args?: any) => {
      noteLane(args);
      if (state === "permission") {
        const status = recordingStatus();
        emit({ type: "recording-changed", laneId: laneId ?? "", status });
        return status;
      }
      state = "recording";
      recordingStartedAt = new Date().toISOString();
      const status = { ...recordingStatus(), caption: args?.caption ?? null };
      emit({ type: "recording-changed", laneId: laneId ?? "", status });
      return status;
    },
    stopRecording: async (args?: any) => {
      noteLane(args);
      const startedAt = recordingStartedAt;
      state = "live";
      recordingStartedAt = null;
      const durationMs = startedAt ? Math.max(1_000, Date.now() - Date.parse(startedAt)) : 0;
      const status: AppControlRecordingStatus = {
        ...recordingStatus(),
        running: false,
        filePath: `${MOCK_PROJECT.rootPath}/.ade/artifacts/app-control-recording.mp4`,
        durationMs,
        wallDurationMs: durationMs,
        idleCutMs: 0,
        bytes: 3_400_000,
        caption: `App Control recording of ${BRAND.NAME} Playground`,
        proofArtifactId: "mock-app-control-proof",
        chatSessionId: args?.chatSessionId ?? null,
      };
      emit({ type: "recording-changed", laneId: laneId ?? "", status });
      return status;
    },
    captureProof: async (args?: any) => {
      noteLane(args);
      return {
        artifactId: "mock-app-control-still",
        filePath: `${MOCK_PROJECT.rootPath}/.ade/cache/app-control-observations/mock/obs-mock.png`,
        width: 1280,
        height: 800,
        caption: args?.caption ?? `App Control screenshot · ${BRAND.NAME} Playground`,
        laneId: laneId ?? "",
        chatSessionId: args?.chatSessionId ?? null,
        artifacts: [],
        links: [],
      };
    },
    onEvent: (listener: Listener) => {
      listeners.add(listener);
      // The permission state is the answer a refused start gave: say it once
      // to whoever subscribes, so the card is on screen without a click.
      if (state === "permission" && laneId) {
        const status = recordingStatus();
        window.setTimeout(() => listener({ type: "recording-changed", laneId: laneId ?? "", status }), 0);
      }
      syncFrames();
      return () => {
        listeners.delete(listener);
        syncFrames();
      };
    },
  };
}

const DEFAULT_BROWSER_MOCK_CODEX_MODEL =
  getDefaultModelDescriptor("codex")?.id ?? "openai/gpt-6.2-sol";
const DEFAULT_BROWSER_MOCK_CLAUDE_MODEL =
  getDefaultModelDescriptor("claude")?.id ?? "anthropic/claude-sonnet-5";
const BROWSER_MOCK_PREVIEW_CAPABILITY_UNSUPPORTED = {
  platform: "darwin",
  supported: false,
  docsUrl: "https://developer.apple.com/documentation/xcode",
  xcodeVersion: null,
  mcpbridgeAvailable: false,
  xcodeRunning: false,
  xcodeWindows: [],
  selectedWindow: null,
  setupSteps: ["Browser preview cannot manage Xcode."],
  error: "Browser preview cannot manage Xcode.",
  checkedAt: "1970-01-01T00:00:00.000Z",
} as const;
const BROWSER_MOCK_IMAGE_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/l5mS9QAAAABJRU5ErkJggg==";

const BUILTIN_MOCK_PROJECT = {
  id: "browser-mock",
  name: "Browser Preview",
  displayName: "Browser Preview",
  rootPath: "/tmp/mock",
  gitRemoteUrl: "https://github.com/acme/ade",
  gitDefaultBranch: "main",
  createdAt: new Date().toISOString(),
};

const adeDbSnapshotByPath = import.meta.glob<any>(
  "./browser-mock-ade-snapshot.generated.json",
  {
    eager: true,
    import: "default",
  },
);

const ADE_DB_SNAPSHOT =
  adeDbSnapshotByPath["./browser-mock-ade-snapshot.generated.json"] ?? null;
const USE_ADE_DB_SNAPSHOT = Boolean(ADE_DB_SNAPSHOT?.project);
/**
 * The public demo (`scripts/demo/build-demo-snapshot.mjs`) marks its snapshot
 * `demo: true`. The preview then starts like a real, settled install: no
 * welcome video, no archive reminder, no attached App Control app.
 */
const BROWSER_MOCK_DEMO = ADE_DB_SNAPSHOT?.demo === true;
/**
 * The website's film capture (`?demoFilm=1`): the story starts on the New Chat
 * page, so the finished chat with the same prompt is left out, and prepared
 * replies run on a clock the capture moves by hand.
 */
const BROWSER_MOCK_FILM = BROWSER_MOCK_DEMO
  && typeof window !== "undefined"
  && new URLSearchParams(window.location.search).get("demoFilm") === "1";
const BROWSER_MOCK_FILM_HIDDEN_CHAT = "demo-chat-checkout";
if (BROWSER_MOCK_FILM) startManualDemoClock();

/**
 * The demo's times are written when it is built. Move every timestamp in it
 * forward by the time since then, so "9m ago" stays 9 minutes ago on any day
 * and a working chat never looks stalled.
 */
/**
 * The demo machine has one saved custom provider, DeepSeek V4.1 Flash from
 * OpenCode Go running in the Claude Code harness, so the model picker's Custom
 * tab shows what the feature is. Written before the app reads its preferences.
 */
/**
 * `?mockTheme=light` (or `dark`, or any theme id): the preview opens in that
 * theme on every load, so a capture of a light state survives a reload.
 * Written before the app reads its preferences.
 */
if (typeof window !== "undefined") {
  try {
    const mockTheme = new URLSearchParams(window.location.search).get("mockTheme")?.trim();
    if (mockTheme) {
      const key = "ade.userPreferences.v1";
      const prefs = JSON.parse(window.localStorage.getItem(key) ?? "{}") ?? {};
      prefs.theme = mockTheme;
      prefs.themeId = mockTheme;
      prefs.themeFollowsSystem = false;
      window.localStorage.setItem(key, JSON.stringify(prefs));
    }
  } catch {
    // A preview without storage keeps the default theme.
  }
}

if (BROWSER_MOCK_DEMO && typeof window !== "undefined") {
  try {
    const key = "ade.userPreferences.v1";
    const prefs = JSON.parse(window.localStorage.getItem(key) ?? "{}") ?? {};
    if (!Array.isArray(prefs.harnessPresets) || prefs.harnessPresets.length === 0) {
      const at = new Date().toISOString();
      prefs.harnessPresets = [{
        id: "demo-deepseek-in-claude-code",
        name: "DeepSeek V4.1 Flash in Claude Code",
        harness: "claude",
        source: { kind: "opencode", providerId: "opencode-go" },
        model: "opencode/opencode-go/deepseek-v4.1-flash",
        subagentModel: "inherit",
        agentOverrides: {},
        agentEfforts: {},
        accentColor: "#e07a4f",
        logo: { kind: "provider", providerId: "deepseek" },
        createdAt: at,
        updatedAt: at,
      }];
    }
    // The demo has no clipboard hand-off to explain, and never shows unasked notices or "What's new" modals.
    prefs.launchPromptClipboardNoticeEnabled = false;
    window.localStorage.setItem(key, JSON.stringify(prefs));
    markPrivacyPolicyNoticeSeen();
    markUnaskedShown();
    // One fixed window picture, so every visit (and every captured frame)
    // looks the same, unless the visitor picked one. The preference stores
    // keep their own copy, so the picture is set through them once they exist.
    if (prefs.interfacePreferences?.scene?.choiceMade !== true) {
      const scene = {
        ...DEFAULT_SCENE_PREFERENCES,
        mode: "image" as const,
        imageId: "ade:neon-city",
        // The film is video: a dot texture over the picture costs several MB.
        ...(BROWSER_MOCK_FILM ? { texture: "none" as const } : {}),
        choiceMade: true,
      };
      // Loaded late on purpose: importing the app store here would make it
      // read the preferences before the lines above write them.
      setTimeout(() => {
        void import("./state/appStore").then(({ useAppStore }) => {
          useAppStore.getState().setInterfacePreferences({ scene });
          getAppearanceState().setInterfacePreferences({ scene });
        });
      }, 0);
    }
    // No GitHub star prompt in the demo: it has no account to star with.
    setTimeout(() => {
      void import("./state/appStore").then(({ rootAppStoreApi }) => {
        rootAppStoreApi.getState().updateStarPill((prev) => ({ ...prev, starred: true, lastCheckedAt: Date.now() }));
      });
    }, 0);
  } catch {
    // Storage can be off (private windows); the Custom tab then shows its empty state.
  }
}

if (BROWSER_MOCK_DEMO && typeof ADE_DB_SNAPSHOT?.exportedAt === "string") {
  const shiftMs = Date.now() - Date.parse(ADE_DB_SNAPSHOT.exportedAt);
  const isoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
  const shift = (value: unknown): unknown => {
    if (typeof value === "string") {
      return isoTimestamp.test(value) ? new Date(Date.parse(value) + shiftMs).toISOString() : value;
    }
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) value[i] = shift(value[i]);
      return value;
    }
    if (value && typeof value === "object") {
      for (const key of Object.keys(value)) (value as Record<string, unknown>)[key] = shift((value as Record<string, unknown>)[key]);
    }
    return value;
  };
  if (Number.isFinite(shiftMs) && shiftMs > 0) shift(ADE_DB_SNAPSHOT);
}
const USE_STATS_DASHBOARD_SNAPSHOT = USE_ADE_DB_SNAPSHOT && ADE_DB_SNAPSHOT?.statsDashboardVersion === 1;

/** Display names chosen in this preview session, by `repo:` scope or folder. */
const mockDisplayNames = new Map<string, string>();

const MOCK_PROJECT =
  USE_ADE_DB_SNAPSHOT && ADE_DB_SNAPSHOT?.project
    ? {
        ...BUILTIN_MOCK_PROJECT,
        id: ADE_DB_SNAPSHOT.project.id,
        name: ADE_DB_SNAPSHOT.project.name,
        displayName: ADE_DB_SNAPSHOT.project.name,
        rootPath: ADE_DB_SNAPSHOT.project.rootPath,
        gitDefaultBranch:
          ADE_DB_SNAPSHOT.project.gitDefaultBranch ??
          BUILTIN_MOCK_PROJECT.gitDefaultBranch,
        createdAt:
          ADE_DB_SNAPSHOT.project.createdAt ?? BUILTIN_MOCK_PROJECT.createdAt,
      }
    : BUILTIN_MOCK_PROJECT;

// ── Timestamps ────────────────────────────────────────────────
const now = new Date().toISOString();

/**
 * The two accounts every machine has: the pre-existing Claude and Codex logins
 * the real store synthesizes on read. Mutable so the mock's create/rename/
 * remove handlers round-trip in the preview instead of looking broken.
 */
const mockLogins = new Map<string, import("../shared/types").ProviderLoginStatus>();

const mockProviderInstances: Array<{
  id: string;
  provider: "claude" | "codex";
  label: string;
  accentColor?: string;
  configHome: string;
  isDefault: boolean;
  createdAt: string;
  account?: { email?: string; plan?: string };
  signedIn: boolean;
  loginBroken?: boolean;
  sameLoginAs?: string;
  replacedAccount?: { email: string; plan?: string; replacedAt: string };
  subagentPromptCacheTtl?: "1h";
  mainPromptCacheTtl?: "5m" | "1h";
  onExtraUsage?: "stop";
  compaction?: ProviderCompactionSettings;
}> = [
  {
    id: "claude",
    provider: "claude",
    label: "ada.lovelace@example.com",
    configHome: "/mock/.claude",
    isDefault: true,
    createdAt: new Date(0).toISOString(),
    account: { email: "ada.lovelace@example.com", plan: "Claude Max 20x" },
    signedIn: true,
  },
  // A second Claude sign-in: the preview needs one to show the states that
  // only exist with more than one account (smart balance, the per-account
  // usage rows, a preset that names which account it launches on).
  {
    id: "claude-work",
    provider: "claude",
    label: "jo.martin@example.com",
    accentColor: "#5ba8d9",
    configHome: "/mock/.ade/provider-homes/claude/work",
    isDefault: false,
    createdAt: new Date(0).toISOString(),
    account: { email: "jo.martin@example.com", plan: "Claude Pro" },
    signedIn: true,
  },
  {
    id: "claude-side",
    provider: "claude",
    label: "ada@example.com",
    accentColor: "#c08bf0",
    configHome: "/mock/.ade/provider-homes/claude/side",
    isDefault: false,
    createdAt: new Date(0).toISOString(),
    account: { email: "ada@example.com", plan: "Claude Max 5x" },
    signedIn: true,
  },
  {
    id: "codex",
    provider: "codex",
    label: "dev@example.com",
    configHome: "/mock/.codex",
    isDefault: true,
    createdAt: new Date(0).toISOString(),
    account: { email: "dev@example.com", plan: "ChatGPT Pro 20x Subscription" },
    signedIn: true,
  },
];

/**
 * Provider API keys, stateful for the same reason the accounts above are: the
 * keys panel adds, replaces and deletes rows, and a frozen stub would make
 * every one of those look broken in the Vite-only preview. One Anthropic row
 * is seeded from the environment so the read-only "managed outside ADE" case
 * is visible without anyone having to set a variable.
 */
const mockApiCredentials: ApiCredentialSummary[] = [
  {
    provider: "anthropic",
    credentialId: "default",
    label: "Anthropic",
    envVar: "ANTHROPIC_API_KEY",
    source: "env",
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    maskedTail: "••••3c1x",
  },
];

const mockProviderInstanceSettings: Record<
  "claude" | "codex",
  { smartBalance: boolean; autoStartWindows: boolean }
> = {
  claude: { smartBalance: false, autoStartWindows: false },
  codex: { smartBalance: false, autoStartWindows: false },
};

function mockProviderInstanceById(id: string) {
  const instance = mockProviderInstances.find((entry) => entry.id === id);
  if (!instance) throw new Error(`No provider account with id ${JSON.stringify(id)}.`);
  return instance;
}

function mockProviderInstanceLoginCommand(instance: { provider: "claude" | "codex"; configHome: string }) {
  return instance.provider === "claude"
    ? { command: "claude", args: ["auth", "login"], env: { CLAUDE_CONFIG_DIR: instance.configHome } }
    : { command: "codex", args: ["login"], env: { CODEX_HOME: instance.configHome } };
}

// ── iOS simulator preview stubs ───────────────────────────────
// The browser preview has no simulator, so every device call answers with the
// same inert value. One definition per shape keeps the methods that share it
// from drifting apart, and the real types catch a shape that no longer
// compiles against the preload contract.
const BROWSER_MOCK_IOS_DEVICE_SETTINGS: IosSimulatorDeviceSettings = {
  deviceUdid: "browser-mock-device",
  appearance: "unknown",
  contentSize: "large",
  accessibility: {
    "increase-contrast": null,
    "reduce-motion": null,
    "reduce-transparency": null,
    "button-shapes": null,
    "bold-text": null,
    "invert-colors": null,
    grayscale: null,
    "voice-over": null,
  },
  location: null,
  statusBarOverridden: false,
  readAt: now,
};

const BROWSER_MOCK_IOS_LOG_PAGE: IosSimulatorEventLogPage = {
  deviceUdid: null,
  running: false,
  rows: [],
  cursor: 0,
  dropped: 0,
  lastError: null,
};

// Element actions differ only in which action is being reported back.
const browserMockIosElementResult = (
  action: IosSimulatorElementActionKind,
): IosSimulatorElementActionResult => ({
  ok: false,
  action,
  match: null,
  matchCount: 0,
  message: "Browser preview has no iOS simulator.",
  waitedMs: null,
  effect: { status: "not_checked", reason: "nothing was sent" },
});

const WELCOME_VIDEO_STORAGE_KEY = "ade.browserMock.welcomeVideoState";

/**
 * Preview-only: `?mockGate=signed_out|expired|unreadable` opens the launch
 * gate in that account state (the welcome video is skipped so the sign-in
 * screen shows directly). Signing in clears it for the rest of the page load.
 */
type BrowserMockGateState = "signed_out" | "expired" | "unreadable";
let browserMockGateSignedIn = false;

function browserMockGateState(): BrowserMockGateState | null {
  if (browserMockGateSignedIn) return null;
  try {
    const value = new URLSearchParams(window.location.search).get("mockGate");
    if (value === "expired" || value === "unreadable") return value;
    return value === null ? null : "signed_out";
  } catch {
    return null;
  }
}

/** Whether the page URL carries `?<name>` (a browser-preview switch). */
/** `?mockGithubOff`: this machine has no GitHub sign-in at all. */
function browserMockGithubStatus<T extends { credentialStates: Array<Record<string, unknown>> }>(connected: T): T {
  if (!browserMockFlag("mockGithubOff")) return connected;
  return {
    ...connected,
    tokenStored: false,
    authSource: "none",
    writeAuthSource: "none",
    userLogin: null,
    scopes: [],
    connected: false,
    credentialStates: connected.credentialStates.map((credential) => ({ ...credential, available: false, activeFor: [], state: "unavailable" })),
  };
}

let browserMockProviderMachineSettings: ProviderMachineSettingsSnapshot = {
  settings: DEFAULT_PROVIDER_MACHINE_SETTINGS,
  piSettingsFile: { state: "missing", path: "~/.pi/agent/settings.json" },
};
let browserMockContinueAfterRestart = true;

/* ── DAEX Scouts (`bot` in code): a few scouts across homes, for the Vite preview ──
   This computer (the project's CTO), another computer that is on (Studio Mac),
   one that is off (Garage Mac: every call answers "offline"), and a DAEX Cloud
   home (a send while it rests is queued, never "asleep"). The registry is real
   rows read with `parseBotRows`, so a write here behaves like one on the account. */
const BROWSER_MOCK_BOT_IDS = {
  cto: ctoBotIdFor(ctoBotScopeFor({ origin: BUILTIN_MOCK_PROJECT.gitRemoteUrl })!),
  release: `bot_${"release".padEnd(26, "a")}`,
  inbox: `bot_${"inbox".padEnd(26, "b")}`,
  research: `bot_${"research".padEnd(26, "c")}`,
} as const;
const BROWSER_MOCK_OFFLINE_BOT_HOME = "Garage Mac";

function browserMockBotRows(): BotRegistryRowInput[] {
  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const rows: BotRegistryRowInput[] = [];
  const add = (part: Parameters<typeof botSettingKey>[0], id: string, value: unknown) =>
    rows.push({ scope: BOT_SETTING_SCOPE, key: botSettingKey(part, id), value, updatedAt: at(1) });
  const bot = (id: string, kind: "cto" | "bot", name: string, look: BotLook, createdMinutesAgo: number) =>
    add("bot", id, { v: 1, id, kind, name, look, createdAt: at(createdMinutesAgo), createdBy: { kind: "person" } });
  const status = (id: string, homeDeviceId: string, patch: Partial<BotStatus>) =>
    add("status", id, {
      v: 1, homeDeviceId, sessionId: browserMockScoutSessionId(id), lastReplySeq: 4, lastReplyAt: at(12), needsYou: false,
      needsYouSince: null, working: false, activity: null, updatedAt: at(1), ...patch,
    });
  const { cto, release, inbox, research } = BROWSER_MOCK_BOT_IDS;
  const projectLabel = BROWSER_MOCK_DEMO ? MOCK_PROJECT.name : "ADE";
  bot(cto, "cto", BROWSER_MOCK_DEMO ? "Build Scout" : "ADE CTO", { animal: "owl", color: "indigo" }, 60 * 24 * 30);
  add("project", cto, { origin: BUILTIN_MOCK_PROJECT.gitRemoteUrl, name: projectLabel });
  add("home", cto, { kind: "machine", deviceId: "browser-mock-device", name: THIS_MACHINE_NAME, chosenAt: at(60 * 24 * 30) });
  status(cto, "browser-mock-device", { working: true, activity: "Started a lane for the login fix" });
  // `?mockNoScouts`: only the project's CTO, so the DAEX Scouts icon shows its fixed trio.
  if (browserMockFlag("mockNoScouts")) return rows;

  bot(release, "bot", "Release Scout", { animal: "fox", color: "orange" }, 60 * 24 * 7);
  add("project", release, { origin: BUILTIN_MOCK_PROJECT.gitRemoteUrl, name: projectLabel });
  add("home", release, { kind: "machine", deviceId: "mock-studio", name: "Studio Mac", chosenAt: at(60 * 24 * 7) });
  // `?mockNoNeedsYou`: nothing waits on the person (no count on the Scouts entry points).
  status(release, "mock-studio", browserMockFlag("mockNoNeedsYou") ? { lastReplySeq: 9 } : { needsYou: true, needsYouSince: at(20), lastReplySeq: 9 });
  add("read", release, { seq: 6 });

  bot(inbox, "bot", "Inbox Scout", { animal: "bunny", color: "pink", skin: "hue300" }, 60 * 24 * 3);
  add("project", inbox, null);
  add("home", inbox, { kind: "machine", deviceId: "dev_garage_mac", name: BROWSER_MOCK_OFFLINE_BOT_HOME, chosenAt: at(60 * 24 * 3) });
  add("mute", inbox, true);

  bot(research, "bot", "Research Scout", { animal: "penguin", color: "teal", skin: "hue180" }, 60 * 5);
  add("project", research, null);
  add("home", research, { kind: "cloud", instanceId: "i-mockscout01", deviceId: "dev_scout_cloud", machineKey: "mk_scout_cloud", name: null, chosenAt: at(60 * 5) });
  add("brain", research, { modelId: "anthropic/claude-sonnet-5-5", reasoningEffort: "medium" });
  status(research, "dev_scout_cloud", { lastReplySeq: 2 });
  add("read", research, { seq: 2 });
  // `?mockLongRail`: twenty more scouts (and thirty chats), so the rail's two lists scroll.
  if (browserMockFlag("mockLongRail")) {
    const animals = ["fox", "owl", "bunny", "bear", "lion", "dog", "cat"] as const;
    const colors = ["orange", "indigo", "pink", "teal"] as const;
    for (let index = 0; index < 20; index += 1) {
      const id = `bot_${`long${String.fromCharCode(97 + index)}`.padEnd(26, "d")}`;
      bot(id, "bot", `Team Scout ${index + 1}`, { animal: animals[index % animals.length]!, color: colors[index % colors.length]! } as BotLook, 60 * 24 * (10 + index));
      add("project", id, null);
      add("home", id, { kind: "machine", deviceId: "browser-mock-device", name: THIS_MACHINE_NAME, chosenAt: at(60) });
    }
  }
  // `?mockPins`: the account pinned a scout and a chat on this computer (`mk_studio`).
  if (browserMockFlag("mockPins")) {
    rows.push({ scope: BOT_SETTING_SCOPE, key: BOT_PINS_SETTING_KEY, value: { v: 1, ids: [research, "chat:mk_studio:personal-mock-trip"] }, updatedAt: at(1) });
  }
  return rows;
}

/** `?mockPins`: a few plain chats on this computer, so pinning and "Make this a scout" have rows. */
function browserMockSeedPersonalChats(): any[] {
  const longRail = browserMockFlag("mockLongRail");
  if (!browserMockFlag("mockPins") && !longRail) return [];
  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const chat = (sessionId: string, title: string, preview: string, minutesAgo: number, provider = "claude") => ({
    sessionId, title, goal: null, summary: null, lastOutputPreview: preview, provider,
    model: provider === "claude" ? "claude-sonnet-5-5" : DEFAULT_BROWSER_MOCK_CODEX_MODEL,
    modelId: provider === "claude" ? "anthropic/claude-sonnet-5-5" : DEFAULT_BROWSER_MOCK_CODEX_MODEL,
    status: "idle", surface: "personal", permissionMode: "default", reasoningEffort: null, fastMode: false,
    startedAt: at(minutesAgo), endedAt: null, archivedAt: null, createdAt: at(minutesAgo), updatedAt: at(minutesAgo), lastActivityAt: at(minutesAgo),
  });
  return [
    chat("personal-mock-plan", "Plan the Q1 launch", "Here's a week-by-week outline.", 20),
    chat("personal-mock-trip", "Lisbon trip ideas", "Three neighbourhoods to stay in.", 60 * 26, "codex"),
    chat("personal-mock-notes", "Inbox triage helper", "I sorted the 14 threads into three piles.", 60 * 24 * 4),
    ...(longRail ? Array.from({ length: 30 }, (_, index) =>
      chat(`personal-mock-long-${index}`, `Research note ${index + 1}`, "The summary is ready.", 60 * 24 * (6 + index), index % 2 ? "codex" : "claude")) : []),
  ];
}

/**
 * The DAEX Cloud scout rests in the preview, so its page reads the chat its
 * computer saved to the account (`cloud.savedChats.read`), never the computer.
 */
function applyBrowserMockRestingScoutChat(ade: any): void {
  // `?mockScoutCopy`: the account copy the DAEX Cloud scout's computer saved
  // (`adeCloud.accountCall({ call: "botCopy" })`), for its resting Activity,
  // Memory and settings. Behind a flag: a partial `adeCloud` bridge could
  // reach code that expects the whole one.
  if (browserMockFlag("mockScoutCopy")) {
    const bridge = ade.adeCloud ?? {};
    const previousCall = bridge.accountCall;
    const savedAt = new Date(Date.now() - 12 * 60_000).toISOString();
    ade.adeCloud = {
      ...bridge,
      accountCall: async (call: { call: string; botId?: string }) => {
        if (call.call === "botCopy" && call.botId === BROWSER_MOCK_BOT_IDS.research) {
          return { ok: true, result: {
            botId: call.botId,
            available: true,
            copy: {
              ownerName: "Research Scout",
              savedAt,
              identity: {},
              projectNotes: "",
              userNotes: "- Reads Claude Agent SDK, Codex and OpenCode changes each morning\n- Writes one short note when something affects DAEX",
              openWork: "- Follow up on the Codex 0.142 approvals rename\n- Watch OpenCode's streamed tool output",
              rules: "",
              skills: [],
              routines: [{ title: "Morning SDK read", cron: "0 8 * * *", paused: false }],
              tail: "",
              tailTruncated: false,
              story: { summary: "Found that Codex 0.142 renamed app-server approvals to requests, which our mapper still reads by the old name. OpenCode now streams tool output in parts; nothing to change yet.", coveredThrough: savedAt },
            },
          } };
        }
        return typeof previousCall === "function" ? await previousCall(call) : null;
      },
    };
  }
  // Only where the preview has a cloud bridge (`?mockCloud=`): a bare one stalls the app's start.
  const cloud = ade?.cloud;
  if (!cloud) return;
  const scoutId = BROWSER_MOCK_BOT_IDS.research;
  const chatId = `${scoutId}-chat`;
  const previous = cloud.savedChats;
  const updatedAt = Date.now() - 12 * 60_000;
  const transcript = [
    { type: "user_message", text: "Every morning, read what changed in the agent SDKs we use and tell me what matters." },
    { type: "text", text: "Will do. I'll check Claude Agent SDK, Codex and OpenCode each morning and write one short note here when something affects DAEX." },
    { type: "user_message", text: "What did you find today?" },
    { type: "text", text: "Two things:\n\n- **Codex 0.142** renamed `app-server` approvals to `requests`. Our mapper still reads the old name.\n- **OpenCode** now streams tool output in parts. Nothing to change yet." },
  ].map((event, index) => JSON.stringify({
    sessionId: chatId,
    timestamp: new Date(updatedAt - (3 - index) * 90_000).toISOString(),
    event,
  })).join("\n") + "\n";
  cloud.savedChats = {
    ...(previous ?? {}),
    list: previous?.list ?? (async () => ({ chats: [], nextCursor: null })),
    read: async (args: { machineKey: string; chatId: string; before?: number }) => {
      if (args.chatId === chatId) {
        return { chat: { chatId, machineKey: args.machineKey, title: "Research Scout", updatedAt }, parts: [{ seq: 1, text: transcript }], hasMore: false, nextBefore: null };
      }
      return previous?.read ? await previous.read(args) : null;
    },
    delete: previous?.delete ?? (async () => undefined),
    deleteLane: previous?.deleteLane ?? (async () => ({ deleted: 0 })),
  };
}

function browserMockFlag(name: string): boolean {
  try {
    return new URLSearchParams(window.location.search).has(name);
  } catch {
    return false;
  }
}

function browserMockParam(name: string): string | null {
  try {
    return new URLSearchParams(window.location.search).get(name);
  } catch {
    return null;
  }
}

/** A scout's chat: its status and its home name the same one. The project's CTO has the CTO page's chat. */
function browserMockScoutSessionId(botId: string): string {
  return botId === BROWSER_MOCK_BOT_IDS.cto ? "mock-cto-session" : `${botId}-chat`;
}

/** Read at load: opening a scout changes the address. */
const BROWSER_MOCK_SLOW_SCOUT_MS = Number(browserMockParam("mockSlowScout") ?? 0);

/** The machine `?mockRemoteWork` names; this window starts with no connection to it. */
const BROWSER_MOCK_REMOTE_WORK_MACHINE_KEY = "mk_mbp_97";
const BROWSER_MOCK_REMOTE_WORK_TARGET_ID = "mock-mbp-97";

/** Mac Desktop in the web preview: this computer cannot host one. */
const BROWSER_MOCK_LOCAL_MAC_DESKTOP_STATUS = {
  // `?mockHostPlatform=darwin` shows the host-bound tools (Apple
  // Development) so a pane can be looked at beside them.
  platform: (new URLSearchParams(window.location.search).get("mockHostPlatform") ?? "browser") as NodeJS.Platform,
  supported: false,
  unsupportedReason: "The hosted web client cannot host a Mac display.",
  driver: {
    state: "unsupported" as const,
    title: "Not available here",
    message: "Mac Desktop runs on the machine that hosts the lane.",
    recovery: null,
    version: null,
  },
  permissions: { screenRecording: "unknown" as const, accessibility: "unknown" as const },
  displayMode: "unavailable" as const,
  display: null,
  windows: [],
  lease: null,
  stream: null,
  recording: null,
  lanes: [],
  hostIsLocal: false,
};

const browserMockMacScreen = (browserMockParam("mockRemoteWork") === null
  ? createMockMacScreen(BROWSER_MOCK_LOCAL_MAC_DESKTOP_STATUS)
  : null) as any;

/** `?mockRemoteWork`'s machine: a Mac whose screen for the work copy is off. */
function browserMockRemoteMacDesktopStatus() {
  return {
    ...BROWSER_MOCK_LOCAL_MAC_DESKTOP_STATUS,
    platform: "darwin" as NodeJS.Platform,
    supported: true,
    unsupportedReason: null,
    driver: { state: "running" as const, title: "Running", message: "", recovery: null, version: "mock" },
    permissions: { screenRecording: "granted" as const, accessibility: "granted" as const },
    displayMode: "virtual" as const,
  };
}

function browserMockRemoteWorkKinds(): string[] {
  return (browserMockParam("mockRemoteWork") ?? "").split(",").map((kind) => kind.trim()).filter(Boolean);
}

let browserMockRemoteConnects = 0;
let browserMockIosStopped = false;
let browserMockIosStopTimer: number | null = null;
const browserMockIosListeners = new Set<(event: any) => void>();

/** `?mockRemoteConnect=in-use`'s saved machine: another ADE app on this computer holds the link. */
function browserMockHeldElsewhereConnection(): any[] {
  if (browserMockParam("mockRemoteConnect") !== "in-use") return [];
  return [{
    target: {
      id: BROWSER_MOCK_REMOTE_WORK_TARGET_ID,
      name: "MacBook Pro (97)",
      hostname: "mbp-97.local",
      transport: "paired",
      pairedMachine: { hostIdentity: "mock-mbp-97", machineKey: BROWSER_MOCK_REMOTE_WORK_MACHINE_KEY },
      sshUser: null,
      port: null,
      sshKeyPath: null,
      lastSeenArch: "darwin-arm64",
      runtimeBinaryVersion: "0.0.0-browser",
      lastConnectedAt: Date.now() - 60_000,
    },
    state: "error",
    arch: "darwin-arm64",
    version: "0.0.0-browser",
    route: null,
    capabilities: null,
    projects: [],
    lastError: `Another ${BRAND.NAME} app on this computer (for example ${BRAND.BETA_NAME} or a dev build) is using the link to MacBook Pro (97). Use it here instead?`,
    lastAttemptedAt: Date.now() - 30_000,
    connectedAt: null,
    reconnectBlocked: "disconnected",
    recovery: "held_elsewhere",
  }];
}

/**
 * `?mockOfflineMacs`: five Macs that are turned off. Three are saved here and
 * ADE's automatic reconnect failed on them; two (one a second install of the
 * Studio) are only on the account. Connect on any of them fails after a beat.
 */
const BROWSER_MOCK_OFFLINE_MACS: Array<{ id: string; key: string; name: string; hoursAgo: number; saved: boolean; adeHome?: string }> = [
  { id: "mock-off-studio", key: "mk_off_studio", name: "Arul's Mac Studio", hoursAgo: 11, saved: true },
  { id: "mock-off-mbp", key: "mk_off_mbp", name: "Arul's MacBook Pro", hoursAgo: 6, saved: true },
  { id: "mock-off-imac", key: "mk_off_imac", name: "iMac", hoursAgo: 52, saved: true },
  { id: "mock-off-studio-dev", key: "mk_off_studio_dev", name: "Arul's Mac Studio (dev)", hoursAgo: 11, saved: false, adeHome: "~/.ade-dev-machine-storage" },
  { id: "mock-off-macpro", key: "mk_off_macpro", name: "Mac Pro", hoursAgo: 30, saved: false },
];

function browserMockOfflineMacTarget(mac: (typeof BROWSER_MOCK_OFFLINE_MACS)[number]): any {
  return {
    id: mac.id,
    name: mac.name,
    hostname: `${mac.id}.local`,
    transport: "paired",
    pairedMachine: { hostIdentity: `dev_${mac.key}`, machineKey: mac.key },
    sshUser: null,
    port: null,
    sshKeyPath: null,
    lastSeenArch: "darwin-arm64",
    runtimeBinaryVersion: "0.0.0-browser",
    lastConnectedAt: Date.now() - mac.hoursAgo * 3_600_000,
    autoConnect: true,
  };
}

function browserMockOfflineMacConnections(): any[] {
  if (!browserMockFlag("mockOfflineMacs")) return [];
  return BROWSER_MOCK_OFFLINE_MACS.filter((mac) => mac.saved).map((mac) => {
    const message = `Can't reach ${mac.name}. It may be asleep, or ${BRAND.NAME} may be stopped there.`;
    return {
      target: browserMockOfflineMacTarget(mac),
      state: "error",
      arch: "darwin-arm64",
      version: "0.0.0-browser",
      route: null,
      capabilities: null,
      projects: [],
      lastError: message,
      lastErrorInfo: {
        kind: "unreachable",
        message,
        detail: "relay: host_offline (ws_close_4504)",
        failure: "unreachable",
        correlationId: `mock-${mac.id}`,
        attempts: [
          { kind: "lan", host: "192.168.1.31:8787", startedAt: Date.now() - 40_000, durationMs: 3_000, outcome: "failed", failure: "timeout", errorCode: "ETIMEDOUT" },
          { kind: "relay", host: "relay.ade-app.dev", startedAt: Date.now() - 37_000, durationMs: 420, outcome: "failed", failure: "unreachable", errorCode: "ws_close_4504" },
        ],
      },
      lastAttemptedAt: Date.now() - 30_000,
      connectedAt: null,
      disconnectedAt: Date.now() - mac.hoursAgo * 3_600_000,
      recovery: "reconnecting",
    };
  });
}

/** `?mockHealthyMachines`: every connected computer runs this current build. */
const MOCK_HEALTHY_MACHINE_VERSION = "1.2.137";

/** `?mockHealthyMachines`: a third connected computer, a Linux build server. */
function browserMockHealthyExtraConnections(): any[] {
  if (!browserMockFlag("mockHealthyMachines")) return [];
  return [{
    target: {
      id: "mock-build-server",
      name: "Build server",
      hostname: "build.local",
      transport: "paired",
      pairedMachine: { hostIdentity: "mock-build-server", machineKey: "mk_build_server" },
      sshUser: null,
      port: null,
      sshKeyPath: null,
      lastSeenArch: "linux-x64",
      runtimeBinaryVersion: MOCK_HEALTHY_MACHINE_VERSION,
      lastConnectedAt: Date.now(),
    },
    state: "connected",
    arch: "linux-x64",
    version: MOCK_HEALTHY_MACHINE_VERSION,
    route: { kind: "relay", endpoint: "relay.ade-app.dev" },
    capabilities: { projects: true },
    projects: [],
    lastError: null,
    lastAttemptedAt: Date.now(),
    connectedAt: Date.now(),
  }];
}

function browserMockOfflineMacAccountMachines(): any[] {
  if (!browserMockFlag("mockOfflineMacs")) return [];
  return BROWSER_MOCK_OFFLINE_MACS.map((mac) => ({
    machineKey: mac.key,
    deviceId: `dev_${mac.key}`,
    name: mac.name,
    platform: "darwin",
    deviceType: "desktop",
    ...(mac.adeHome ? { adeHome: mac.adeHome } : {}),
    // ADE's own relay, so the account rows are dialable and list under "Not connected".
    reachableEndpoints: [{ kind: "relay" as const, url: `${DEFAULT_ADE_TUNNEL_RELAY_URL.replace(/^https:/, "wss:")}/connect/${mac.key}` }],
    lastSeenAt: Date.now() - mac.hoursAgo * 3_600_000,
    online: false,
  }));
}

/** `remoteRuntime.connect`, except a `?mockOfflineMacs` Mac fails after a beat, as a turned-off one does. */
function withOfflineMacsConnect(connect: (id: string) => Promise<any>): (id: string) => Promise<any> {
  return async (id) => {
    const mac = browserMockFlag("mockOfflineMacs")
      ? BROWSER_MOCK_OFFLINE_MACS.find((entry) => id === entry.id || id === `paired-${entry.key}`)
      : undefined;
    if (!mac) return connect(id);
    await new Promise((resolve) => window.setTimeout(resolve, 1_200));
    throw new Error(`Can't reach ${mac.name}. It may be asleep, or ${BRAND.NAME} may be stopped there.`);
  };
}

/** `remoteRuntime.connect` on `?mockRemoteConnect=in-use`'s machine ("Use it here"): it connects after a beat. */
async function browserMockConnectHeldTarget(): Promise<any> {
  await new Promise((resolve) => window.setTimeout(resolve, 1_500));
  const [held] = browserMockHeldElsewhereConnection();
  return { target: { ...held.target, lastConnectedAt: Date.now() }, arch: "darwin-arm64", version: "0.0.0-browser", projects: [] };
}

/** `remoteRuntime.connect`, except "Use it here" on `?mockRemoteConnect=in-use`'s machine connects it after a beat. */
function withHeldElsewhereConnect(connect: (id: string) => Promise<any>): (id: string) => Promise<any> {
  return (id) => (id === BROWSER_MOCK_REMOTE_WORK_TARGET_ID && browserMockParam("mockRemoteConnect") === "in-use"
    ? browserMockConnectHeldTarget()
    : connect(id));
}

/** `window.ade.machines.connect`: the paired machines connect, after a beat; `?mockRemoteConnect` picks a failure. */
async function browserMockConnectMachine(machineKey: string): Promise<any> {
  // This call's own attempt number, taken before the wait.
  const attempt = ++browserMockRemoteConnects;
  const mode = browserMockParam("mockRemoteConnect");
  if (mode === "hang") return new Promise(() => undefined);
  await new Promise((resolve) => window.setTimeout(resolve, 1_500));
  if (mode === "fail" || (mode === "fail-once" && attempt === 1)) {
    return { ok: false, reason: "unreachable", machineKey, message: "MacBook Pro (97) did not answer. It may be asleep or off." };
  }
  if (machineKey === BROWSER_MOCK_REMOTE_WORK_MACHINE_KEY) {
    return { ok: true, address: { kind: "remote", machineKey, targetId: BROWSER_MOCK_REMOTE_WORK_TARGET_ID, name: "MacBook Pro (97)" } };
  }
  if (machineKey === "mk_studio_mac") {
    return { ok: true, address: { kind: "remote", machineKey, targetId: "mock-remote", name: "Studio Mac" } };
  }
  return { ok: false, reason: "not_in_account", machineKey, message: "That machine is not on this account." };
}

/**
 * ADE MCP (Settings → You → ADE MCP). `?mockAdeMcp=` stages the page:
 * - `on` (default): three computers, two answering and one on an older ADE,
 *   and connections from several apps plus a token;
 * - `all`: every computer answering; `empty`: on, with no connections;
 * - `reasons`: one computer for each reason a computer may not answer;
 * - `vault`: this computer's account sync failing;
 * - `off`, `signedout`, `error`.
 * Writes change this in-memory copy, so the page's toggles and token flow work.
 */
const browserMockRemoteMcp = (() => {
  const mode = (() => {
    try {
      return new URLSearchParams(window.location.search).get("mockAdeMcp") ?? "on";
    } catch {
      return "on";
    }
  })();
  const on = mode !== "off" && mode !== "signedout";
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const serverUrl = "https://relay.ade.dev/a/3f9c2a71d04e8b6655c1e0a9f7d2b3c4a5e6f708/mcp";
  const connection = (
    id: string,
    label: string,
    app: RemoteMcpConnectionSummary["app"],
    redirectHost: string | null,
    scope: RemoteMcpConnectionSummary["scope"],
    lastUsedMinutes: number | null,
    extra: Partial<RemoteMcpConnectionSummary> = {},
  ): RemoteMcpConnectionSummary => ({
    id,
    kind: redirectHost ? "app" : "token",
    label,
    scope,
    tokenHint: id.toUpperCase().padEnd(4, "x").slice(0, 4),
    createdAt: minutesAgo(9_000),
    lastUsedAt: lastUsedMinutes == null ? null : minutesAgo(lastUsedMinutes),
    redirectHost,
    onlyMachine: null,
    app,
    ...extra,
  });
  const connections: RemoteMcpConnectionSummary[] = [
    connection("c1", "Claude", "claude", "claude.ai", "write", 4),
    connection("c2", "ChatGPT", "chatgpt", "chatgpt.com", "read", 190),
    connection("c3", "Grok Bot", "grok-bot", "www.cursor.com", "write", 12),
    connection("c4", "Cursor", "cursor", "localhost", "write", null),
    connection("c5", "Claude Code", "claude-code", "localhost", "write", 2_900),
    connection("c6", "Mystery MCP client", null, "agents.example.com", "read", 30_000),
    // Registered as "Claude" but signed in from elsewhere: ADE doesn't recognise
    // it, so the page shows the real host and a generic logo, never Claude's.
    connection("c9", "Claude", null, "evil.example", "read", null),
    connection("c7", "xAI API", null, null, "read", 45),
    connection("c8", "Nightly script", null, null, "read", 5_000, { onlyMachine: { machineKey: "m-mini", name: "Mac mini" } }),
  ];
  type Machine = RemoteMcpStatus["machines"][number];
  const machine = (
    machineKey: string,
    name: string,
    notServingReason: Machine["notServingReason"],
    extra: Partial<Machine> = {},
  ): Machine => ({
    machineKey,
    name,
    included: notServingReason !== "left_out",
    supported: notServingReason !== "older_ade",
    online: notServingReason === "offline" ? false : true,
    serving: notServingReason === null,
    notServingReason,
    reportedAt: minutesAgo(3),
    isThisMachine: false,
    ...extra,
  });
  const thisMachine = machine("m-this", "Arul's MacBook Pro", mode === "vault" ? "account_vault_unreachable" : on ? null : "off_for_account", { isThisMachine: true });
  const machines: Machine[] = mode === "signedout" ? [] : mode === "reasons"
    ? [
      thisMachine,
      machine("m-left", "Old iMac", "left_out"),
      machine("m-signed", "Work laptop", "signed_out", { reportedAt: minutesAgo(600) }),
      machine("m-relay", "Office desktop", "relay_disconnected", { reportedAt: minutesAgo(25) }),
      machine("m-vault", "Mac mini", "account_vault_unreachable"),
      machine("m-wait", "New MacBook Air", "waiting_for_account_secret", { reportedAt: minutesAgo(0) }),
      machine("m-pc", "Studio PC", "older_ade", { reportedAt: null }),
      machine("m-off", "Linux box", "offline", { reportedAt: minutesAgo(4_000) }),
      // Counted as serving only because it never reported: "Not checked yet".
      machine("m-unchecked", "Garage server", null, { reportedAt: null }),
    ]
    : [
      thisMachine,
      machine("m-mini", "Mac mini", on ? null : "off_for_account"),
      mode === "all"
        ? machine("m-pc", "Studio PC", null)
        : machine("m-pc", "Studio PC", on ? "older_ade" : "off_for_account", { reportedAt: null }),
    ];
  const status: RemoteMcpStatus = {
    enabled: on,
    signedIn: mode !== "signedout",
    serverUrl: on ? serverUrl : null,
    relayConnected: true,
    machineName: "Arul's MacBook Pro",
    thisMachineServing: thisMachine.serving,
    machines,
    connections: on && mode !== "empty" ? connections : [],
    vault: mode === "vault"
      ? {
        state: "failing",
        lastSyncedAt: minutesAgo(2_880),
        pendingChanges: 3,
        message: "This computer can't reach your account vault: the vault refused its key.",
      }
      : { state: "ok", lastSyncedAt: minutesAgo(1), pendingChanges: 0, message: null },
  };
  const activity: RemoteMcpActivityEntry[] = mode === "signedout" ? [] : [
    { at: minutesAgo(4), connectionId: "c1", label: "Claude", scope: "write", command: "chat inbox --json", outcome: "ok", exitCode: 0, durationMs: 412, tool: "inbox" },
    { at: minutesAgo(6), connectionId: "c1", label: "Claude", scope: "write", command: "chat list --json", outcome: "ok", exitCode: 0, durationMs: 380, forwardedTo: "Mac mini" },
    { at: minutesAgo(11), connectionId: "c1", label: "Claude", scope: "write", command: "chat respond 8f2c --approve", outcome: "ok", exitCode: 0, durationMs: 690, project: "ADE", tool: "chat_respond" },
    { at: minutesAgo(25), connectionId: "c2", label: "ChatGPT", scope: "read", command: "pr checks 1934", outcome: "ok", exitCode: 0, durationMs: 1_220, project: "ADE", via: "Mac mini" },
    { at: minutesAgo(31), connectionId: "c2", label: "ChatGPT", scope: "read", command: "lanes create fix-login", outcome: "refused", exitCode: null, durationMs: 3, detail: "Read-only connection." },
    { at: minutesAgo(48), connectionId: "c8", label: "Nightly script", scope: "read", command: "usage limits --json", outcome: "timeout", exitCode: null, durationMs: 60_000 },
  ];
  // Recompute from the reason each computer would have with the switch and
  // its include as they are now; a reason that is not about either stays.
  const settle = (machine: Machine) => {
    const own = machine.notServingReason;
    const sticky = own && own !== "off_for_account" && own !== "left_out" ? own : null;
    machine.notServingReason = !status.enabled
      ? "off_for_account"
      : !machine.included
        ? "left_out"
        : sticky ?? (machine.supported ? (machine.online === false ? "offline" : null) : "older_ade");
    machine.serving = machine.notServingReason === null;
  };
  const snapshot = (): RemoteMcpStatus => ({
    ...status,
    vault: { ...status.vault },
    machines: status.machines.map((machine) => ({ ...machine })),
    connections: status.connections.map((connection) => ({ ...connection })),
  });
  return async (action: RemoteMcpAction, args: Record<string, unknown> = {}): Promise<unknown> => {
    if (mode === "error") throw new Error(`${BRAND.NAME} couldn't reach its background service.`);
    switch (action) {
      case "getStatus":
        return snapshot();
      case "listActivity":
        return activity.slice(0, typeof args.limit === "number" ? args.limit : 50);
      case "setEnabled":
        if (!status.signedIn) throw new Error(`Sign in to your ${BRAND.NAME} account first.`);
        status.enabled = args.enabled === true;
        status.serverUrl = status.enabled ? serverUrl : status.serverUrl;
        for (const machine of status.machines) settle(machine);
        status.thisMachineServing = status.machines.find((m) => m.isThisMachine)?.serving ?? false;
        return snapshot();
      case "setMachineIncluded": {
        const machine = status.machines.find((m) => m.machineKey === args.machineKey);
        if (!machine) throw new Error("That computer isn't on your account.");
        machine.included = args.included === true;
        settle(machine);
        if (machine.isThisMachine) status.thisMachineServing = machine.serving;
        return snapshot();
      }
      case "createToken": {
        const token = `ade_mcp_${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
        const connection: RemoteMcpConnectionSummary = {
          id: `c${Date.now()}`,
          kind: "token",
          label: typeof args.label === "string" ? args.label : "Token",
          scope: args.scope === "read" ? "read" : "write",
          tokenHint: token.slice(-4),
          createdAt: new Date().toISOString(),
          lastUsedAt: null,
          redirectHost: null,
          onlyMachine: null,
          app: null,
        };
        status.connections.push(connection);
        return { token, connection, serverUrl: status.serverUrl };
      }
      case "updateConnection": {
        const connection = status.connections.find((c) => c.id === args.id);
        if (connection && (args.scope === "read" || args.scope === "write")) connection.scope = args.scope;
        return connection ?? null;
      }
      case "removeConnection":
        status.connections = status.connections.filter((c) => c.id !== args.id);
        return { removed: true };
    }
  };
})();

/** Setup finished or skipped in this page load; `?mockFirstRun` stops forcing it after that. */
let browserMockFirstRunEnded = false;



/** CLIs a mock sign-in finished for: `ai.getStatus` reads them as connected afterwards. */
const browserMockSignedInClis = new Set<string>();

/** The mock status, with the mock sign-ins that finished marked connected. */
function browserMockAiStatusWithSignIns(base: any): any {
  if (!browserMockSignedInClis.size) return base;
  const connections = { ...(base?.providerConnections ?? {}) };
  for (const provider of browserMockSignedInClis) {
    connections[provider] = { ...(connections[provider] ?? {}), authAvailable: true, runtimeAvailable: true, runtimeDetected: true, accountEmail: "arul@example.com" };
  }
  return { ...base, providerConnections: connections };
}

/** The browser preview's stand-in for the agent CLI sign-in (`ai.cliLogin*`); nothing real runs. */
const browserMockCliLogin = (() => {
  const LINKS: Record<string, string> = {
    grok: "https://accounts.x.ai/oauth2/device?user_code=6HPS-5JPM",
    devin: "https://app.devin.ai/auth/cli/continue?state=mock",
    muse: "https://auth.meta.com/oauth/device/?code=RXBW-LRZP",
    copilot: "https://github.com/login/device",
    droid: "https://auth.factory.ai/device?user_code=GWGG-JSVG",
    kimi: "https://auth.kimi.com/device?user_code=KM4X-9QPA",
  };
  const CODES: Record<string, string> = { grok: "6HPS-5JPM", muse: "RXBW-LRZP", copilot: "1278-FC40", droid: "GWGG-JSVG", kimi: "KM4X-9QPA" };
  const flows = new Map<string, { provider: string; polls: number; state: string; pasted: boolean; startedAt: string }>();
  const view = (loginId: string) => {
    const flow = flows.get(loginId);
    if (!flow) throw new Error("That sign-in is no longer running. Start it again.");
    const paste = flow.provider === "devin";
    return {
      loginId,
      provider: flow.provider,
      state: flow.state,
      url: flow.polls >= 1 ? LINKS[flow.provider] ?? null : null,
      ...(CODES[flow.provider] && flow.polls >= 1 ? { deviceCode: CODES[flow.provider] } : {}),
      awaitingCode: paste && !flow.pasted && flow.polls >= 1 && flow.state === "running",
      opensBrowser: ["grok", "muse", "droid"].includes(flow.provider),
      downloading: null,
      output: "",
      ...(flow.state === "succeeded" ? { email: "arul@example.com" } : {}),
      startedAt: flow.startedAt,
    } as any;
  };
  return {
    start(args: any) {
      const loginId = `mock-cli-login-${Date.now()}`;
      flows.set(loginId, { provider: String(args?.provider ?? "grok"), polls: 0, state: "running", pasted: false, startedAt: new Date().toISOString() });
      return view(loginId);
    },
    read(loginId: string) {
      const flow = flows.get(loginId);
      if (flow && flow.state === "running") {
        flow.polls += 1;
        const waitsForPaste = flow.provider === "devin" && !flow.pasted;
        if (!waitsForPaste && flow.polls >= 6) {
          flow.state = "succeeded";
          browserMockSignedInClis.add(flow.provider);
        }
      }
      return view(loginId);
    },
    submit(loginId: string) {
      const flow = flows.get(loginId);
      if (flow) {
        flow.pasted = true;
        flow.polls = 4;
      }
      return view(loginId);
    },
    cancel(loginId: string) {
      const flow = flows.get(loginId);
      if (flow && flow.state === "running") flow.state = "cancelled";
      return view(loginId);
    },
  };
})();

/** The browser preview's stand-in for Antigravity's sign-in flow (`ai.antigravitySignIn*`). */
const browserMockAntigravitySignIn = (() => {
  let flow: { id: string; polls: number; phase: string } | null = null;
  const state = () => ({
    flowId: flow?.id ?? null,
    method: "oauth-personal",
    phase: flow?.phase ?? "idle",
    authorizationUrl: flow?.phase === "waiting" ? "https://accounts.google.com/o/oauth2/auth?mock=1" : null,
    licensePickerUrl: null,
    acceptsCallbackUrl: flow?.phase === "waiting",
    message: flow?.phase === "waiting" ? "Finish signing in with Google in your browser." : null,
    expiresAt: null,
    recordedMethod: flow?.phase === "succeeded" ? "oauth-personal" : null,
    signedIn: flow?.phase === "succeeded",
    agentPlatform: { project: null, location: null },
  }) as any;
  return {
    start() {
      flow = { id: `mock-antigravity-${Date.now()}`, polls: 0, phase: "waiting" };
      return state();
    },
    read() {
      if (flow?.phase === "waiting" && ++flow.polls >= 4) flow.phase = "succeeded";
      return state();
    },
    cancel() {
      if (flow) flow.phase = "cancelled";
      return state();
    },
  };
})();

function browserMockFirstRun(): boolean {
  return !browserMockFirstRunEnded && browserMockFlag("mockFirstRun");
}

/**
 * `?mockTour=<step id>` starts the guided tour on that step (`finish` for its
 * closing card). Add `&mockNoChats` for a new person's empty project.
 */
function seedBrowserMockTour(): void {
  try {
    const step = new URLSearchParams(window.location.search).get("mockTour");
    if (!step) return;
    // The prompt box keeps the question across reloads, so the tour must remember it wrote one.
    const firstChatFilled = window.localStorage.getItem(ONBOARDING_PROGRESS_STORAGE_KEY)?.includes("firstChatFilled") === true;
    const onboarding: OnboardingProgress = { startedAt: Date.now(), tour: { step, ...(firstChatFilled ? { firstChatFilled: true as const } : {}) }, hints: {} };
    window.localStorage.setItem(ONBOARDING_PROGRESS_STORAGE_KEY, JSON.stringify(onboarding));
  } catch {
    // Preview-only state; storage can be unavailable.
  }
}

/**
 * Situational suggestion previews (tier 3 of onboarding). A card needs its
 * signal and waits out a shared cooldown, so the preview can stage them:
 *
 * - `?mockSuggestion=<id>[,<id>]`: once per tab, a computer that finished
 *   onboarding eight days ago, with every other suggestion turned off and no
 *   cooldown, so only the named ones can show. Name two to see the cooldown
 *   hold the second back. Reloads keep the state (the seed is per tab).
 * - `?mockOneMachine`: no other machine is connected (the phone suggestion).
 * - `?mockCloudLaneMachine=1` (with `?mockCloud=plus`): an ADE Cloud lane computer is paired under its generated name.
 * - `?mockRunningChats`: Activity reports three running chats (the grid).
 * - `?mockLinearOff`: Linear is not connected (pasting a Linear issue link).
 * - `?mockGithubOff` / `?mockJiraOff`: GitHub or Jira is not connected
 *   (the Integrations pages' sign-in steps).
 * - `?mockUsageLow`: Codex's weekly limit is at 12% left (plan running low).
 */
function seedBrowserMockSuggestions(): void {
  try {
    const wanted = new URLSearchParams(window.location.search).get("mockSuggestion");
    if (!wanted || window.sessionStorage.getItem("ade.browserMock.suggestionSeed") === wanted) return;
    window.sessionStorage.setItem("ade.browserMock.suggestionSeed", wanted);
    const named = new Set(wanted.split(","));
    const weekAgo = Date.now() - 8 * 24 * 3_600_000;
    const kinds: SuggestionsState["kinds"] = Object.fromEntries(
      Object.keys(ADE_SUGGESTIONS)
        .filter((id) => !named.has(id))
        .map((id) => [id, { off: "never" as const }]),
    );
    const suggestions: SuggestionsState = { ...EMPTY_SUGGESTIONS_STATE, kinds };
    const onboarding: OnboardingProgress = { startedAt: weekAgo, tour: { completedAt: weekAgo }, hints: {} };
    // What's new keeps what this tab saw, so its modal does not cover the preview.
    resetOnboardingTiers({ keepWhatsNew: true });
    window.localStorage.setItem(SUGGESTIONS_STORAGE_KEY, JSON.stringify(suggestions));
    window.localStorage.setItem(ONBOARDING_PROGRESS_STORAGE_KEY, JSON.stringify(onboarding));
    writeBrowserMockWelcomeVideoState({
      videoId: ADE_WELCOME_VIDEO_ID,
      version: ADE_WELCOME_VIDEO_VERSION,
      completedAt: new Date(weekAgo).toISOString(),
      dismissedAt: null,
    });
  } catch {
    // Preview-only state; storage can be unavailable.
  }
}

/** Activity items for `?mockRunningChats`, in the attention snapshot's shape. */
function browserMockActivityItems(): any[] {
  const at = new Date().toISOString();
  const base = {
    contractVersion: 1,
    revision: 1,
    fingerprint: "mock",
    machine: { machineKey: "mock-this", name: "This Mac", online: true, lastSeenAt: at },
    project: { projectId: "mock-project", rootPath: "/tmp/mock" },
    actions: [],
    occurredAt: at,
    updatedAt: at,
    seenAt: null,
    dismissedAt: null,
    expiresAt: null,
    preview: "",
    privacyPreview: "",
  };
  const items: any[] = [];
  if (browserMockFlag("mockRunningChats")) {
    const running = [
      ["lane-main", "Polish the welcome page"],
      ["lane-auth", "Refresh token race"],
      ["lane-api", "Split the API client"],
    ];
    for (const [laneId, title] of running) {
      items.push({
        ...base,
        id: `mock-running-${laneId}`,
        kind: "agent",
        eventKind: "agent_running",
        phase: "running",
        laneId,
        title,
        destination: { kind: "session", sessionId: `mock-running-${laneId}` },
      });
    }
  }
  // `&mockDeletedCloudActivity=1` (with `?mockCloud=idle`): a row from an ADE
  // Cloud computer ADE deleted. Its chat is one of that scenario's saved chats.
  if (browserMockFlag("mockDeletedCloudActivity")) {
    items.push({
      ...base,
      id: BROWSER_MOCK_DELETED_CLOUD_ACTIVITY_ID,
      kind: "agent",
      eventKind: "agent_completed",
      phase: "completed",
      machine: {
        machineKey: "mk-gone-pricing",
        accountMachineKey: "mk-gone-pricing",
        name: "cloud-7b24n8",
        online: false,
        lastSeenAt: new Date(Date.now() - 86_400_000).toISOString(),
      },
      project: { projectId: "browser-preview", name: "browser-preview", rootPath: "/home/ade/work/browser-preview" },
      laneId: "lane-pricing-page",
      laneName: "pricing-page",
      title: "Pricing page copy",
      destination: { kind: "session", sessionId: "saved-pricing-1" },
    });
  }
  return items;
}

const BROWSER_MOCK_DELETED_CLOUD_ACTIVITY_ID = "mock-deleted-cloud-pricing";

/**
 * `?mockPhones`: an account service that answers, with an iPhone and an iPad
 * registered, so Settings › Notifications shows its phone rows and their
 * rename. It lists `device-names` the way the relay does and keeps every
 * change in memory for the page's life. `&mockPhoneRenameFails` makes each
 * rename fail, to show the error.
 */
function browserMockPhoneAttention(): Record<string, unknown> {
  const now = Date.now();
  const devices = [
    { deviceId: "mock-iphone", reportedName: "iPhone", customName: null as string | null, kind: "phone", lastSeenAt: new Date(now - 300_000).toISOString() },
    { deviceId: "mock-ipad", reportedName: "iPad", customName: "Studio iPad" as string | null, kind: "tablet", lastSeenAt: new Date(now - 86_400_000).toISOString() },
  ];
  const preferences: Record<string, any> = {
    account: {},
    devices: { "mock-ipad": { customName: "Studio iPad" } },
    machines: {},
    projects: {},
    mutedSessionIds: [],
    relayFeatures: ["scope-event-policies", "device-names"],
  };
  // A phone's `customName` rides the same patch; the helper treats every
  // field but `eventPolicies` alike (`null` removes it).
  const patchScope = (collection: "devices" | "machines" | "projects", id: string, patch: Record<string, unknown>) => {
    const next = applyAttentionScopePatchLocally(preferences[collection][id], patch as AttentionScopePatch);
    preferences[collection] = { ...preferences[collection], [id]: next };
  };
  return {
    getPreferences: async () => structuredClone(preferences),
    putPreferences: async (_owner: string, next: Record<string, unknown>) => {
      preferences.account = structuredClone(next.account ?? {});
      return structuredClone(preferences);
    },
    listDevices: async () => devices.map((device) => ({ ...device, name: device.customName ?? device.reportedName })),
    putDevicePreferences: async (_owner: string, id: string, patch: Record<string, unknown>) => patchScope("devices", id, patch),
    putMachinePreferences: async (_owner: string, id: string, patch: Record<string, unknown>) => patchScope("machines", id, patch),
    putProjectPreferences: async (_owner: string, id: string, patch: Record<string, unknown>) => patchScope("projects", id, patch),
    renameDevice: async (_owner: string, deviceId: string, customName: string | null) => {
      await new Promise((resolve) => window.setTimeout(resolve, 300));
      if (browserMockFlag("mockPhoneRenameFails")) throw new Error("push relay renameAttentionDevice failed: device not found");
      const device = devices.find((entry) => entry.deviceId === deviceId);
      if (!device) throw new Error("push relay renameAttentionDevice failed: device not found");
      // The relay's rule: over the limit is refused, the rest cleaned, and
      // nothing left clears.
      if (customName !== null && customName.trim().length > ATTENTION_DEVICE_CUSTOM_NAME_MAX) {
        throw new Error("push relay renameAttentionDevice failed: custom name too long");
      }
      const cleaned = customName === null ? null : cleanAttentionDeviceCustomName(customName);
      device.customName = cleaned;
      patchScope("devices", deviceId, { customName: cleaned });
      return { customName: cleaned };
    },
  };
}

/**
 * The mock's `attention.openItem`. A deleted cloud computer's row gets what
 * main sends for it: a Work target that opens the chat from its saved copy.
 */
function browserMockOpenActivityItem(item: { id?: string; laneId?: string | null; destination?: { kind?: string; sessionId?: string } }): void {
  console.info(`[browser mock] attention.openItem ${item.id ?? ""}`);
  if (item.id !== BROWSER_MOCK_DELETED_CLOUD_ACTIVITY_ID || item.destination?.kind !== "session") return;
  window.dispatchEvent(new CustomEvent(ADE_NAVIGATE_TARGET_EVENT, {
    detail: {
      target: {
        kind: "work",
        sessionId: item.destination.sessionId,
        laneId: item.laneId ?? null,
        savedCopy: true,
      },
    },
  }));
}

/**
 * `?mockFirstRun&mockGate`: a fresh computer. No project is open and nothing
 * is in recents yet, so setup lands on Home with only what it added.
 */
function browserMockFreshComputer(): boolean {
  return browserMockFlag("mockFirstRun") && browserMockFlag("mockGate");
}

function readBrowserMockWelcomeVideoState() {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(WELCOME_VIDEO_STORAGE_KEY) ?? "null") as {
      videoId?: unknown;
      version?: unknown;
      completedAt?: unknown;
      dismissedAt?: unknown;
    } | null;
    if (parsed?.videoId === ADE_WELCOME_VIDEO_ID && parsed.version === ADE_WELCOME_VIDEO_VERSION) {
      return {
        videoId: ADE_WELCOME_VIDEO_ID,
        version: ADE_WELCOME_VIDEO_VERSION,
        completedAt: typeof parsed.completedAt === "string" ? parsed.completedAt : null,
        dismissedAt: typeof parsed.dismissedAt === "string" ? parsed.dismissedAt : null,
      };
    }
  } catch {
    // Ignore malformed preview-only state.
  }
  return {
    videoId: ADE_WELCOME_VIDEO_ID,
    version: ADE_WELCOME_VIDEO_VERSION,
    completedAt: null,
    dismissedAt: null,
  };
}

function writeBrowserMockWelcomeVideoState(state: ReturnType<typeof readBrowserMockWelcomeVideoState>) {
  try {
    window.localStorage.setItem(WELCOME_VIDEO_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Browser preview storage can be unavailable.
  }
}

const MOCK_LINEAR_CONNECTION = {
  tokenStored: true,
  connected: true,
  viewerId: "mock-linear-user",
  viewerName: "Mock Linear User",
  organizationId: "mock-linear-org",
  organizationName: "ADE",
  organizationUrlKey: "ade",
  organizationLogoUrl: null,
  projectCount: 1,
  projectPreview: ["Desktop polish"],
  checkedAt: now,
  authMode: "manual" as const,
  oauthAvailable: true,
  tokenExpiresAt: null,
  message: null,
};

// ── Linear mock workspace ─────────────────────────────────────
// Rich enough to design the Linear-style list against: two teams, every state
// type, parents with sub-issues (one with 30, past the list's 25-child cap),
// a sub-issue whose parent is not in the data, a finished parent whose open
// children still match, PRs in every state (and a GitHub issue that is not a
// PR), delegates, milestones, 0..7 labels, long / emoji / RTL titles.
// Flags: `?mockLinearRailEmpty` (rail like the real workspace: all empty),
// `?mockLinearPrefsRefuse` (Linear refuses display writes: "Saved in ADE only").
const MOCK_LINEAR_PROJECTS = [
  { id: "mock-linear-project", name: "Desktop polish", slug: "desktop-polish", teamName: "ADE", teamKey: "ADE", icon: null, color: "#5E6AD2" },
  { id: "mock-linear-project-sync", name: "Sync reliability", slug: "sync-reliability", teamName: "ADE", teamKey: "ADE", icon: null, color: "#4CB782" },
  { id: "mock-linear-project-infra", name: "Infrastructure", slug: "infrastructure", teamName: "Operations", teamKey: "OPS", icon: null, color: "#F2994A" },
];

const MOCK_LINEAR_TEAMS = [
  { id: "mock-linear-team", key: "ADE", name: "ADE" },
  { id: "mock-linear-team-ops", key: "OPS", name: "Operations" },
];

const MOCK_LINEAR_STATES = [
  { id: "mock-linear-state-triage", name: "Triage", type: "triage", teamId: "mock-linear-team", teamKey: "ADE", position: 0 },
  { id: "mock-linear-state-backlog", name: "Backlog", type: "backlog", teamId: "mock-linear-team", teamKey: "ADE", position: 0 },
  { id: "mock-linear-state-todo", name: "Todo", type: "unstarted", teamId: "mock-linear-team", teamKey: "ADE", position: 1 },
  { id: "mock-linear-state-started", name: "In Progress", type: "started", teamId: "mock-linear-team", teamKey: "ADE", position: 2 },
  { id: "mock-linear-state-review", name: "In Review", type: "started", teamId: "mock-linear-team", teamKey: "ADE", position: 3 },
  { id: "mock-linear-state-done", name: "Done", type: "completed", teamId: "mock-linear-team", teamKey: "ADE", position: 4 },
  { id: "mock-linear-state-canceled", name: "Canceled", type: "canceled", teamId: "mock-linear-team", teamKey: "ADE", position: 5 },
  { id: "mock-linear-ops-state-backlog", name: "Backlog", type: "backlog", teamId: "mock-linear-team-ops", teamKey: "OPS", position: 0 },
  { id: "mock-linear-ops-state-todo", name: "Todo", type: "unstarted", teamId: "mock-linear-team-ops", teamKey: "OPS", position: 1 },
  { id: "mock-linear-ops-state-started", name: "In Progress", type: "started", teamId: "mock-linear-team-ops", teamKey: "OPS", position: 2 },
  { id: "mock-linear-ops-state-done", name: "Done", type: "completed", teamId: "mock-linear-team-ops", teamKey: "OPS", position: 3 },
];

const MOCK_LINEAR_LABELS = [
  { id: "mock-linear-label-bug", name: "Bug", color: "#EB5757", teamId: "mock-linear-team", teamKey: "ADE" },
  { id: "mock-linear-label-feature", name: "Feature", color: "#5E6AD2", teamId: "mock-linear-team", teamKey: "ADE" },
  { id: "mock-linear-label-perf", name: "Performance", color: "#F2C94C", teamId: null, teamKey: null },
  { id: "mock-linear-label-ux", name: "UX", color: "#4CB782", teamId: null, teamKey: null },
  { id: "mock-linear-label-windows", name: "Windows", color: "#26B5CE", teamId: "mock-linear-team", teamKey: "ADE" },
  { id: "mock-linear-label-ios", name: "iOS", color: "#BB87FC", teamId: "mock-linear-team", teamKey: "ADE" },
  { id: "mock-linear-label-sync", name: "Sync", color: "#0F7488", teamId: "mock-linear-team", teamKey: "ADE" },
  { id: "mock-linear-label-docs", name: "Docs", color: "#95A2B3", teamId: null, teamKey: null },
  { id: "mock-linear-label-security", name: "Security", color: "#F7C8C1", teamId: null, teamKey: null },
  { id: "mock-linear-label-debt", name: "Tech debt", color: "#8E7A5A", teamId: null, teamKey: null },
  { id: "mock-linear-label-gfi", name: "Good first issue", color: "#6FCF97", teamId: null, teamKey: null },
];

const MOCK_LINEAR_USERS = [
  { id: "mock-linear-user", name: "Mock Linear User", displayName: "Mock Linear User", email: "mock@example.com", avatarUrl: null, active: true },
  { id: "mock-linear-user-2", name: "Riley Chen", displayName: "Riley Chen", email: "riley@example.com", avatarUrl: null, active: true },
  { id: "mock-linear-user-3", name: "Priya Natarajan", displayName: "Priya Natarajan", email: "priya@example.com", avatarUrl: null, active: true },
  { id: "mock-linear-user-4", name: "Jonas Weber", displayName: "Jonas Weber", email: "jonas@example.com", avatarUrl: null, active: true },
];

const MOCK_LINEAR_DELEGATES = {
  ade: { id: "mock-linear-agent-ade", name: "ADE", displayName: "ADE agent", avatarUrl: null },
  cursor: { id: "mock-linear-agent-cursor", name: "Cursor", displayName: "Cursor", avatarUrl: null },
} as const;

const MOCK_LINEAR_MILESTONES = [
  { id: "mock-linear-milestone-beta", name: "Beta", projectId: "mock-linear-project" },
  { id: "mock-linear-milestone-ga", name: "GA", projectId: "mock-linear-project" },
  { id: "mock-linear-milestone-relay", name: "Relay v2", projectId: "mock-linear-project-sync" },
];

const MOCK_LINEAR_DAY = 86_400_000;
const mockLinearIsoDay = (offsetDays: number) => new Date(Date.now() + offsetDays * MOCK_LINEAR_DAY).toISOString().slice(0, 10);

const MOCK_LINEAR_CYCLES = [
  { id: "mock-linear-cycle", number: 12, name: "Cycle 12", teamId: "mock-linear-team", teamKey: "ADE", startsAt: new Date(Date.now() - 6 * MOCK_LINEAR_DAY).toISOString(), endsAt: new Date(Date.now() + 8 * MOCK_LINEAR_DAY).toISOString(), isActive: true, isNext: false, isPrevious: false, progress: 0.38, issueCount: 7 },
  { id: "mock-linear-cycle-next", number: 13, name: null, teamId: "mock-linear-team", teamKey: "ADE", startsAt: new Date(Date.now() + 8 * MOCK_LINEAR_DAY).toISOString(), endsAt: new Date(Date.now() + 22 * MOCK_LINEAR_DAY).toISOString(), isActive: false, isNext: true, isPrevious: false, progress: 0, issueCount: 2 },
];

const MOCK_LINEAR_INITIATIVES = [
  { id: "mock-linear-initiative-windows", name: "Windows parity", icon: null, color: "#26B5CE", status: "Active", targetDate: mockLinearIsoDay(40), url: "https://linear.app/ade/initiative/windows-parity", projectIds: ["mock-linear-project"] },
  { id: "mock-linear-initiative-reliability", name: "Reliability", icon: null, color: "#4CB782", status: "Planned", targetDate: null, url: "https://linear.app/ade/initiative/reliability", projectIds: ["mock-linear-project-sync", "mock-linear-project-infra"] },
];

type MockLinearPrSeed = { num: number; status: "open" | "draft" | "merged" | "closed"; repo?: string; title?: string; branch?: string };

type MockLinearIssueSeed = {
  n: number;
  title: string;
  state: "triage" | "backlog" | "todo" | "started" | "review" | "done" | "canceled";
  priority: number;
  team?: "ADE" | "OPS";
  labels?: string[];
  assignee?: "me" | "riley" | "priya" | "jonas";
  project?: string | null;
  cycle?: "current" | "next";
  parent?: number;
  due?: number;
  estimate?: number | null;
  delegate?: keyof typeof MOCK_LINEAR_DELEGATES;
  milestone?: string;
  prs?: MockLinearPrSeed[];
  /** A GitHub issue (not a PR) attached in Linear. */
  githubIssue?: number;
  archived?: boolean;
};

const MOCK_LINEAR_WINDOWS_AREAS = [
  "terminal fonts", "path separators in diffs", "long path support", "CRLF in patches", "file watcher limits",
  "PowerShell profile loading", "Git Bash detection", "tray icon menu", "auto-update restart", "notification toasts",
  "high-DPI scaling", "dark title bar", "drag and drop from Explorer", "symlinks in worktrees", "Defender scan slowdown",
  "WSL lanes", "credential manager", "ARM64 builds", "installer upgrade path", "jump list entries",
  "clipboard images", "IME composition", "Ctrl+Backspace in inputs", "window snap layouts", "process tree kill",
  "named pipes for the CLI", "default shell picker", "env var casing", "case-insensitive paths", "uninstaller cleanup",
];

const MOCK_LINEAR_SEEDS: MockLinearIssueSeed[] = [
  { n: 101, title: "Polish Work tab header layout", state: "started", priority: 2, labels: ["ux"], assignee: "me", cycle: "current", estimate: 3, prs: [{ num: 142, status: "open", branch: "feature/auth-flow" }] },
  { n: 102, title: "Chat actions drawer parity", state: "todo", priority: 3, labels: ["feature"], cycle: "current" },
  { n: 103, title: "Sync reconnect drops the last changeset", state: "review", priority: 1, labels: ["bug", "perf", "sync"], assignee: "riley", project: "mock-linear-project-sync", milestone: "mock-linear-milestone-relay", prs: [{ num: 145, status: "open", branch: "feature/dashboard-v2" }, { num: 139, status: "merged" }, { num: 131, status: "closed" }] },
  { n: 104, title: "Split header into reusable pane chrome", state: "todo", priority: 4, assignee: "me", cycle: "current" },
  { n: 105, title: "Lane list flickers on project switch", state: "todo", priority: 2, labels: ["bug"], project: "mock-linear-project-sync", githubIssue: 2210 },
  { n: 106, title: "Keyboard shortcuts for the Linear pane", state: "backlog", priority: 0, labels: ["feature", "ux", "perf"] },
  { n: 107, title: "Retry budget for relay heartbeats", state: "backlog", priority: 3, project: "mock-linear-project-sync" },
  { n: 108, title: "Settings search misses nested sections", state: "done", priority: 3, labels: ["bug"], assignee: "riley", prs: [{ num: 2470, status: "merged" }] },
  { n: 109, title: "Remove legacy toast host", state: "canceled", priority: 4 },
  { n: 110, title: "Crash when pasting a 40 MB log into the composer", state: "triage", priority: 1, labels: ["bug"], project: null },
  { n: 111, title: "Dark mode for the PR diff minimap", state: "triage", priority: 0, project: null },
  { n: 112, title: "التحقق من مزامنة الفروع عند إعادة الاتصال", state: "triage", priority: 3, labels: ["sync"], project: null },
  { n: 113, title: "🚀 Ship the new onboarding checklist 🎉", state: "todo", priority: 2, labels: ["feature", "ux"], assignee: "priya", due: 3 },
  {
    n: 114,
    title: "When a lane is opened from a pull request on a fork whose default branch is not main and the remote was renamed after the clone, the Git summary shows the wrong ahead and behind counts and the sync button stays disabled forever",
    state: "todo",
    priority: 2,
    labels: ["bug", "windows", "sync", "perf", "ux", "debt", "security"],
    assignee: "jonas",
    estimate: 5,
  },
  { n: 115, title: "Terminal resize jank on high-DPI Windows displays", state: "started", priority: 2, labels: ["windows", "perf"], assignee: "me", delegate: "ade", prs: [{ num: 151, status: "open", branch: "fix/perf-regression" }] },
  { n: 116, title: "Document the ade CLI JSON output", state: "backlog", priority: 4, labels: ["docs", "gfi"] },
  { n: 117, title: "Audit token storage on Linux keyrings", state: "done", priority: 1, labels: ["security"], assignee: "priya" },
  { n: 118, title: "iOS: Work tab rows jump when a chat finishes", state: "review", priority: 2, labels: ["ios", "ux"], assignee: "jonas", prs: [{ num: 88, status: "open", repo: "acme/ade-ios" }] },
  { n: 119, title: "Reduce memory of the chat transcript cache", state: "backlog", priority: 3, labels: ["perf", "debt"], estimate: 8, due: -2 },
  // Parent with 8 sub-issues in mixed states.
  { n: 120, title: "Linear-style issue list in ADE", state: "started", priority: 2, labels: ["feature", "ux"], assignee: "me", cycle: "current", milestone: "mock-linear-milestone-beta", estimate: 8 },
  { n: 121, title: "Group header with counts and create button", state: "done", priority: 3, parent: 120, assignee: "me" },
  { n: 122, title: "Priority bars and state icons", state: "done", priority: 3, parent: 120, assignee: "riley" },
  { n: 123, title: "Nested sub-issues with tree lines", state: "started", priority: 2, parent: 120, assignee: "me", cycle: "current", prs: [{ num: 148, status: "draft", branch: "feature/api-refactor" }] },
  { n: 124, title: "PR chips on rows", state: "review", priority: 3, parent: 120, assignee: "riley", prs: [{ num: 2533, status: "open" }] },
  { n: 125, title: "Display menu writes back to Linear", state: "todo", priority: 2, parent: 120, labels: ["feature"] },
  { n: 126, title: "Keyboard navigation over nested rows", state: "todo", priority: 3, parent: 120, labels: ["ux"] },
  { n: 127, title: "Sticky group headers", state: "backlog", priority: 4, parent: 120 },
  { n: 128, title: "Infinite scroll prototype", state: "canceled", priority: 0, parent: 120 },
  // Parent with 30 sub-issues (the list fragment caps children at 25).
  { n: 130, title: "Windows parity sweep", state: "todo", priority: 1, labels: ["windows"], assignee: "priya", milestone: "mock-linear-milestone-ga", due: 21 },
  ...MOCK_LINEAR_WINDOWS_AREAS.map((area, index): MockLinearIssueSeed => ({
    n: 131 + index,
    title: `Windows: ${area}`,
    state: (["done", "done", "started", "todo", "todo", "backlog", "review", "canceled"] as const)[index % 8],
    priority: (index % 5),
    parent: 130,
    labels: ["windows"],
    assignee: index % 3 === 0 ? "priya" : index % 3 === 1 ? "jonas" : undefined,
  })),
  // Finished parent whose open sub-issues still match an "Active" filter.
  { n: 165, title: "Onboarding redesign", state: "done", priority: 3, labels: ["ux"], assignee: "priya" },
  { n: 166, title: "Welcome screen copy pass", state: "started", priority: 3, parent: 165, assignee: "priya" },
  { n: 167, title: "Project picker empty state", state: "todo", priority: 4, parent: 165 },
  { n: 168, title: "First-run tour", state: "backlog", priority: 0, parent: 165 },
  { n: 170, title: "Sync reconnect hardening", state: "review", priority: 1, labels: ["sync"], assignee: "riley", project: "mock-linear-project-sync", milestone: "mock-linear-milestone-relay" },
  { n: 171, title: "Backoff with jitter on relay reconnect", state: "done", priority: 2, parent: 170, project: "mock-linear-project-sync", prs: [{ num: 2440, status: "merged" }] },
  { n: 172, title: "Replay unacked changesets after reconnect", state: "started", priority: 1, parent: 170, project: "mock-linear-project-sync", assignee: "riley", prs: [{ num: 2511, status: "open" }] },
  { n: 173, title: "Surface a reconnect banner in the top bar", state: "todo", priority: 3, parent: 170, project: "mock-linear-project-sync", labels: ["ux"] },
  { n: 175, title: "Proof drawer cleanup", state: "backlog", priority: 3, labels: ["debt"] },
  { n: 176, title: "Drop the legacy proof thumbnail cache", state: "backlog", priority: 4, parent: 175 },
  { n: 177, title: "Group proof by chat turn", state: "todo", priority: 3, parent: 175, assignee: "jonas" },
  // Sub-issue whose parent (ADE-12, archived) is not in any result set.
  { n: 179, title: "Migrate old relay settings", state: "todo", priority: 3, project: "mock-linear-project-sync", labels: ["sync"] },
  { n: 180, title: "Flaky e2e: lane archive restores the wrong tab", state: "started", priority: 2, labels: ["bug"], delegate: "cursor" },
  { n: 181, title: "Add estimate field to the issue detail pane", state: "todo", priority: 3, estimate: 3 },
  { n: 182, title: "Translate the onboarding into Japanese 日本語", state: "backlog", priority: 4, labels: ["docs"] },
  { n: 183, title: "Remove the old sidebar pin animation", state: "done", priority: 4, assignee: "jonas" },
  { n: 184, title: "Investigate Electron 40 upgrade", state: "canceled", priority: 3, labels: ["debt"] },
  { n: 185, title: "Usage meter shows stale credits after a top-up", state: "todo", priority: 1, labels: ["bug"], assignee: "me", due: 1, cycle: "next" },
  { n: 186, title: "Make lane colors follow the system accent", state: "backlog", priority: 0, labels: ["ux"], cycle: "next" },
  { n: 187, title: "Retire the v1 relay endpoints", state: "done", priority: 3, project: "mock-linear-project-sync", archived: true },
  // Second team.
  { n: 1, team: "OPS", title: "Rotate the relay TLS certificates", state: "started", priority: 1, labels: ["security"], assignee: "jonas", project: "mock-linear-project-infra", due: 5 },
  { n: 2, team: "OPS", title: "Nightly backup check fails on Sundays", state: "todo", priority: 2, labels: ["bug"], project: "mock-linear-project-infra" },
  { n: 3, team: "OPS", title: "Move the build cache to the new bucket", state: "backlog", priority: 3, project: "mock-linear-project-infra" },
  { n: 4, team: "OPS", title: "Postmortem: relay outage", state: "done", priority: 2, labels: ["docs"], assignee: "riley", project: "mock-linear-project-infra" },
];

const MOCK_LINEAR_USER_KEYS: Record<string, string> = {
  me: "mock-linear-user",
  riley: "mock-linear-user-2",
  priya: "mock-linear-user-3",
  jonas: "mock-linear-user-4",
};

function mockLinearRef(issue: { id: string; identifier: string; title: string; stateId: string; stateName: string; stateType: string }) {
  return { id: issue.id, identifier: issue.identifier, title: issue.title, stateId: issue.stateId, stateName: issue.stateName, stateType: issue.stateType };
}

function mockLinearPullRequests(prs: MockLinearPrSeed[] | undefined, updatedAt: string) {
  return (prs ?? []).map((pr) => {
    const repo = pr.repo ?? "acme/ade";
    return {
      url: `https://github.com/${repo}/pull/${pr.num}`,
      number: pr.num,
      title: pr.title ?? `PR #${pr.num}`,
      status: pr.status,
      repo,
      branch: pr.branch ?? `ade/pr-${pr.num}`,
      linkKind: pr.status === "merged" ? "closes" : "links",
      updatedAt,
    };
  });
}

function buildMockLinearIssue(seed: MockLinearIssueSeed) {
  const teamKey = seed.team ?? "ADE";
  const team = MOCK_LINEAR_TEAMS.find((entry) => entry.key === teamKey)!;
  const stateId = teamKey === "OPS"
    ? `mock-linear-ops-state-${seed.state === "triage" || seed.state === "review" || seed.state === "canceled" ? "todo" : seed.state}`
    : `mock-linear-state-${seed.state}`;
  const state = MOCK_LINEAR_STATES.find((entry) => entry.id === stateId)!;
  const projectId = seed.project === null ? null : (seed.project ?? "mock-linear-project");
  const project = projectId ? MOCK_LINEAR_PROJECTS.find((entry) => entry.id === projectId)! : null;
  const assignee = seed.assignee ? MOCK_LINEAR_USERS.find((entry) => entry.id === MOCK_LINEAR_USER_KEYS[seed.assignee!]) ?? null : null;
  const labels = (seed.labels ?? []).map((key) => MOCK_LINEAR_LABELS.find((entry) => entry.id === `mock-linear-label-${key}`)!);
  const identifier = `${teamKey}-${seed.n}`;
  const priorityLabel = (["none", "urgent", "high", "normal", "low"] as const)[seed.priority] ?? "none";
  const slug = seed.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "issue";
  const cycle = seed.cycle === "current" ? MOCK_LINEAR_CYCLES[0] : seed.cycle === "next" ? MOCK_LINEAR_CYCLES[1] : null;
  const milestone = seed.milestone ? MOCK_LINEAR_MILESTONES.find((entry) => entry.id === seed.milestone) ?? null : null;
  const delegate = seed.delegate ? MOCK_LINEAR_DELEGATES[seed.delegate] : null;
  const updatedAt = new Date(Date.now() - ((seed.n * 7919) % 240) * 1_800_000).toISOString();
  const pullRequests = mockLinearPullRequests(seed.prs, updatedAt);
  const attachments = [
    ...pullRequests.map((pr) => ({
      url: pr.url,
      title: pr.title,
      sourceType: "github",
      updatedAt,
      metadata: { number: pr.number, status: pr.status === "draft" ? "open" : pr.status, draft: pr.status === "draft", branch: pr.branch, title: pr.title, repoLogin: pr.repo.split("/")[0], repoName: pr.repo.split("/")[1], linkKind: pr.linkKind },
    })),
    ...(seed.githubIssue
      ? [{ url: `https://github.com/acme/ade/issues/${seed.githubIssue}`, title: `GitHub issue #${seed.githubIssue}`, sourceType: "github", updatedAt, metadata: { number: seed.githubIssue, status: "open", repoLogin: "acme", repoName: "ade" } }]
      : []),
  ];
  const archivedAt = seed.archived ? new Date(Date.now() - 3 * MOCK_LINEAR_DAY).toISOString() : null;
  return {
    id: `mock-linear-issue-${teamKey === "ADE" ? "" : `${teamKey.toLowerCase()}-`}${seed.n}`,
    number: seed.n,
    identifier,
    title: seed.title,
    description: `${seed.title}.\n\n- Reproduce in the Vite preview\n- Keep Windows parity`,
    url: `https://linear.app/ade/issue/${identifier}/${slug}`,
    branchName: `mock/${identifier.toLowerCase()}-${slug}`.slice(0, 60),
    projectId: project?.id ?? "",
    projectSlug: project?.slug ?? "",
    projectName: project?.name ?? null,
    projectMilestoneId: milestone?.id ?? null,
    projectMilestoneName: milestone?.name ?? null,
    teamId: team.id,
    teamKey,
    teamName: team.name,
    stateId: state.id,
    stateName: state.name,
    stateType: state.type,
    priority: seed.priority,
    priorityLabel,
    labels: labels.map((label) => label.name.toLowerCase()),
    labelColors: labels.map((label) => ({ id: label.id, name: label.name, color: label.color })),
    cycleId: cycle?.id ?? null,
    cycleName: cycle ? (cycle.name ?? `Cycle ${cycle.number}`) : null,
    cycleStartsAt: cycle?.startsAt ?? null,
    cycleEndsAt: cycle?.endsAt ?? null,
    metadataTags: [],
    assigneeId: assignee?.id ?? null,
    assigneeName: assignee?.displayName ?? null,
    assigneeAvatarUrl: null,
    delegateId: delegate?.id ?? null,
    delegateName: delegate?.displayName ?? null,
    delegateAvatarUrl: null,
    ownerId: null,
    creatorId: "mock-linear-user",
    creatorName: "Mock Linear User",
    childIssues: [] as ReturnType<typeof mockLinearRef>[],
    parentIssue: null as ReturnType<typeof mockLinearRef> | null,
    blockedByIssues: [] as ReturnType<typeof mockLinearRef>[],
    blockingIssues: [] as ReturnType<typeof mockLinearRef>[],
    relatedIssues: [] as ReturnType<typeof mockLinearRef>[],
    blockerIssueIds: [] as string[],
    hasOpenBlockers: false,
    pullRequests,
    adeLinks: [] as Array<{ laneId: string | null; sessionId: string | null }>,
    // Manual order: a stable spread so "manual" differs from every other ordering.
    sortOrder: ((seed.n * 6151) % 1000) - 500 + (seed.n % 7) / 10,
    subIssueSortOrder: seed.parent ? seed.n - seed.parent : null,
    dueDate: typeof seed.due === "number" ? mockLinearIsoDay(seed.due) : null,
    estimate: seed.estimate !== undefined ? seed.estimate : (seed.priority === 0 ? null : 5 - seed.priority),
    archivedAt,
    completedAt: state.type === "completed" ? now : null,
    canceledAt: state.type === "canceled" ? now : null,
    startedAt: state.type === "started" ? now : null,
    createdAt: new Date(Date.now() - (seed.n % 90) * 3 * 3_600_000 - 3_600_000).toISOString(),
    updatedAt,
    raw: { attachments: { nodes: attachments } } as Record<string, unknown>,
  };
}

const MOCK_LINEAR_ISSUES = MOCK_LINEAR_SEEDS.map(buildMockLinearIssue);
type MockLinearIssue = (typeof MOCK_LINEAR_ISSUES)[number];

function relinkMockLinearIssues(): void {
  const byNumber = (n: number) => MOCK_LINEAR_ISSUES.find((issue) => issue.identifier === `ADE-${n}`)!;
  for (const seed of MOCK_LINEAR_SEEDS) {
    if (!seed.parent) continue;
    const child = byNumber(seed.n);
    const parent = byNumber(seed.parent);
    child.parentIssue = mockLinearRef(parent);
    parent.childIssues.push(mockLinearRef(child));
  }
  // ADE-179's parent is an archived epic that no search returns.
  byNumber(179).parentIssue = {
    id: "mock-linear-issue-12",
    identifier: "ADE-12",
    title: "Relay v1 epic",
    stateId: "mock-linear-state-done",
    stateName: "Done",
    stateType: "completed",
  };
  const [a, b, c, e] = [byNumber(101), byNumber(102), byNumber(103), byNumber(105)];
  a.blockingIssues = [mockLinearRef(b)];
  b.blockedByIssues = [mockLinearRef(a)];
  c.relatedIssues = [mockLinearRef(e)];
  e.relatedIssues = [mockLinearRef(c)];
  for (const issue of MOCK_LINEAR_ISSUES) {
    issue.blockerIssueIds = issue.blockedByIssues.map((ref) => ref.id);
    issue.hasOpenBlockers = issue.blockedByIssues.some((ref) => ref.stateType !== "completed" && ref.stateType !== "canceled");
  }
}
relinkMockLinearIssues();
for (const [identifier, laneId, sessionId] of [
  ["ADE-101", "lane-auth", "mock-session-linear-101"],
  ["ADE-103", "lane-dashboard", "mock-session-linear-103"],
  ["ADE-115", "lane-perf", null],
  ["ADE-123", "lane-api", null],
] as const) {
  const issue = MOCK_LINEAR_ISSUES.find((entry) => entry.identifier === identifier);
  if (issue) issue.adeLinks = [{ laneId, sessionId }];
}

function mockLinearIssueByIdentifier(identifier: string): MockLinearIssue {
  return MOCK_LINEAR_ISSUES.find((issue) => issue.identifier === identifier)!;
}

/** A lane's `linearIssue` snapshot, built from the mock issue so ids and states agree. */
function mockLaneLinearIssue(identifier: string) {
  const issue = mockLinearIssueByIdentifier(identifier);
  return {
    id: issue.id,
    identifier: issue.identifier,
    title: issue.title,
    description: issue.description,
    url: issue.url,
    projectId: issue.projectId,
    projectSlug: issue.projectSlug,
    projectName: issue.projectName,
    teamId: issue.teamId,
    teamKey: issue.teamKey,
    teamName: issue.teamName,
    stateId: issue.stateId,
    stateName: issue.stateName,
    stateType: issue.stateType,
    priority: issue.priority,
    priorityLabel: issue.priorityLabel,
    labels: issue.labels,
    assigneeId: issue.assigneeId,
    assigneeName: issue.assigneeName,
    branchName: issue.branchName,
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
  };
}

function mockLaneLinearIssueOpts(laneId: string, identifier: string) {
  const linearIssue = mockLaneLinearIssue(identifier);
  return {
    linearIssue,
    linearIssueLinks: [{
      id: `mock-lane-linear-link-${laneId}`,
      laneId,
      issue: linearIssue,
      role: "primary" as const,
      source: "lane_create" as const,
      includeInPr: true,
      closeOnMerge: true,
      evidence: null,
      createdAt: twoDaysAgo,
      updatedAt: now,
    }],
  };
}

const MOCK_LINEAR_VIEWS = [
  { id: "mock-linear-view-bugs", name: "Open bugs", description: "Bugs not done", icon: null, color: "#EB5757", teamKey: "ADE", shared: true },
];

type MockLinearSearchArgs = {
  projectId?: string | null;
  teamKey?: string | null;
  stateTypes?: string[];
  stateIds?: string[];
  assigneeId?: string | null;
  assignedToViewer?: boolean;
  activeCycle?: boolean;
  customViewId?: string | null;
  priority?: number | null;
  query?: string | null;
  cycleId?: string | null;
  initiativeId?: string | null;
  labelId?: string | null;
  ordering?: string | null;
  orderingDirection?: "asc" | "desc" | null;
  first?: number;
  after?: string | null;
  includeArchived?: boolean;
};

function mockLinearMatches(issue: MockLinearIssue, args: MockLinearSearchArgs = {}): boolean {
  if (issue.archivedAt && !args.includeArchived) return false;
  if (args.projectId && issue.projectId !== args.projectId) return false;
  if (args.teamKey && issue.teamKey !== args.teamKey) return false;
  if (args.stateTypes?.length && !args.stateTypes.includes(issue.stateType)) return false;
  if (args.stateIds?.length && !args.stateIds.includes(issue.stateId)) return false;
  if (args.assigneeId && issue.assigneeId !== args.assigneeId) return false;
  if (!args.assigneeId && args.assignedToViewer && issue.assigneeId !== "mock-linear-user") return false;
  if (args.activeCycle && issue.cycleId !== "mock-linear-cycle") return false;
  if (args.cycleId && issue.cycleId !== args.cycleId) return false;
  if (args.initiativeId) {
    const initiative = MOCK_LINEAR_INITIATIVES.find((entry) => entry.id === args.initiativeId);
    if (!initiative || !initiative.projectIds.includes(issue.projectId)) return false;
  }
  if (args.labelId && !issue.labelColors.some((label) => label.id === args.labelId)) return false;
  if (args.customViewId === "mock-linear-view-bugs" && (!issue.labels.includes("bug") || issue.stateType === "completed" || issue.stateType === "canceled")) return false;
  if (typeof args.priority === "number" && issue.priority !== args.priority) return false;
  const query = args.query?.trim().toLowerCase();
  if (query && !`${issue.identifier} ${issue.title} ${issue.description}`.toLowerCase().includes(query)) return false;
  return true;
}

/** Same order Linear's `sort` gives: each ordering's natural direction, `orderingDirection` flips it. */
function mockLinearCompare(ordering: string | null | undefined, direction: "asc" | "desc" | null | undefined) {
  // Urgent 4 ... Low 1, No priority 0: Linear's "desc" puts Urgent first and No priority last.
  const priorityWeight = (issue: MockLinearIssue) => (issue.priority === 0 ? 0 : 5 - issue.priority);
  const nullsLast = (value: number | null | undefined, fallback: number) => (value == null ? fallback : value);
  type Spec = { natural: "asc" | "desc"; value: (issue: MockLinearIssue) => number | string };
  const specs: Record<string, Spec> = {
    manual: { natural: "asc", value: (issue) => issue.sortOrder },
    priority: { natural: "desc", value: priorityWeight },
    updatedAt: { natural: "desc", value: (issue) => issue.updatedAt },
    createdAt: { natural: "desc", value: (issue) => issue.createdAt },
    dueDate: { natural: "asc", value: (issue) => issue.dueDate ?? "9999-12-31" },
    estimate: { natural: "desc", value: (issue) => nullsLast(issue.estimate, -1) },
    title: { natural: "asc", value: (issue) => issue.title.toLowerCase() },
  };
  const spec = specs[ordering ?? ""] ?? specs.updatedAt;
  const sign = (direction ?? spec.natural) === "asc" ? 1 : -1;
  return (left: MockLinearIssue, right: MockLinearIssue) => {
    const a = spec.value(left);
    const b = spec.value(right);
    if (a < b) return -sign;
    if (a > b) return sign;
    return left.sortOrder - right.sortOrder;
  };
}

/** A list read: children capped at 25 like the real list fragment. */
function mockLinearListIssue(issue: MockLinearIssue) {
  return { ...issue, childIssues: issue.childIssues.slice(0, 25) };
}

function mockLinearSearch(args: MockLinearSearchArgs = {}) {
  const matches = MOCK_LINEAR_ISSUES.filter((issue) => mockLinearMatches(issue, args))
    .sort(mockLinearCompare(args.ordering, args.orderingDirection));
  const first = Math.max(1, Math.min(250, args.first ?? 50));
  const offset = Math.max(0, Number.parseInt(args.after ?? "0", 10) || 0);
  const page = matches.slice(offset, offset + first);
  const nextOffset = offset + page.length;
  return {
    issues: page.map(mockLinearListIssue),
    pageInfo: { hasNextPage: nextOffset < matches.length, endCursor: page.length ? String(nextOffset) : null },
    ...(args.query?.trim() ? { totalCount: matches.length } : {}),
  };
}

function mockLinearUpdate(args: {
  issueId: string;
  stateId?: string;
  assigneeId?: string | null;
  priority?: number;
  addedLabelIds?: string[];
  removedLabelIds?: string[];
}) {
  const issue = MOCK_LINEAR_ISSUES.find((entry) => entry.id === args.issueId);
  if (!issue) throw new Error("Issue not found in browser preview.");
  if (args.stateId) {
    const state = MOCK_LINEAR_STATES.find((entry) => entry.id === args.stateId);
    if (state) Object.assign(issue, { stateId: state.id, stateName: state.name, stateType: state.type });
  }
  if (args.assigneeId !== undefined) {
    const user = MOCK_LINEAR_USERS.find((entry) => entry.id === args.assigneeId) ?? null;
    Object.assign(issue, { assigneeId: user?.id ?? null, assigneeName: user?.displayName ?? null });
  }
  if (typeof args.priority === "number") {
    issue.priority = args.priority;
    issue.priorityLabel = (["none", "urgent", "high", "normal", "low"] as const)[args.priority] ?? "none";
  }
  const removed = new Set(args.removedLabelIds ?? []);
  const kept = issue.labelColors.filter((label) => !removed.has(label.id));
  const added = (args.addedLabelIds ?? [])
    .map((id) => MOCK_LINEAR_LABELS.find((entry) => entry.id === id))
    .filter((label): label is (typeof MOCK_LINEAR_LABELS)[number] => Boolean(label) && !kept.some((entry) => entry.id === label!.id))
    .map((label) => ({ id: label.id, name: label.name, color: label.color }));
  issue.labelColors = [...kept, ...added];
  issue.labels = issue.labelColors.map((label) => label.name.toLowerCase());
  issue.updatedAt = new Date().toISOString();
  return { ...issue };
}

const MOCK_LINEAR_PICKER = {
  projects: MOCK_LINEAR_PROJECTS,
  users: MOCK_LINEAR_USERS,
  states: MOCK_LINEAR_STATES,
  labels: MOCK_LINEAR_LABELS,
};

/** Display settings saved this session, per (viewType, customViewId). */
const mockLinearPrefsStore = new Map<string, LinearDisplayPreferences>();
const mockLinearPrefsKey = (args: { viewType?: string; customViewId?: string | null } = {}) => `${args.viewType ?? "allIssues"}|${args.customViewId ?? ""}`;

function mockLinearGetPrefs(args: { viewType?: string; customViewId?: string | null } = {}): LinearDisplayPreferences {
  const saved = mockLinearPrefsStore.get(mockLinearPrefsKey(args));
  // Linear's defaults when nothing is saved (the real workspace's common case).
  return saved ? { ...saved, fields: { ...saved.fields }, hiddenGroups: [...saved.hiddenGroups] } : defaultLinearDisplayPreferences();
}

function mockLinearUpdatePrefs(
  args: { viewType?: string; customViewId?: string | null; patch?: unknown },
): CtoUpdateLinearViewPreferencesResult {
  const current = mockLinearGetPrefs(args);
  const refused = browserMockFlag("mockLinearPrefsRefuse");
  const next: LinearDisplayPreferences = {
    ...applyLinearDisplayPatch(current, parseLinearDisplayPatch(args.patch)),
    source: refused ? current.source : (args.customViewId ? "linear-view" : "linear-user"),
  };
  mockLinearPrefsStore.set(mockLinearPrefsKey(args), next);
  return refused
    ? { preferences: next, savedToLinear: false, reason: `Linear did not accept the change. It is kept in ${BRAND.NAME} until you reload.` }
    : { preferences: next, savedToLinear: true, reason: null };
}

const MOCK_LINEAR_DOCUMENTS = [
  { id: "mock-linear-doc-spec", title: "Issue list redesign spec", icon: null, color: "#5E6AD2", url: "https://linear.app/ade/document/issue-list-redesign-spec", projectName: "Desktop polish", updatedAt: new Date(Date.now() - 2 * 3_600_000).toISOString() },
  { id: "mock-linear-doc-runbook", title: "Relay on-call runbook", icon: null, color: "#F2994A", url: "https://linear.app/ade/document/relay-on-call-runbook", projectName: "Infrastructure", updatedAt: new Date(Date.now() - 3 * MOCK_LINEAR_DAY).toISOString() },
  { id: "mock-linear-doc-notes", title: "Windows parity notes 🪟", icon: null, color: null, url: "https://linear.app/ade/document/windows-parity-notes", projectName: null, updatedAt: new Date(Date.now() - 9 * MOCK_LINEAR_DAY).toISOString() },
];

const MOCK_LINEAR_DOCUMENT_CONTENT = [
  "# Issue list redesign",
  "",
  "The list should feel like Linear's own: dense, quiet, and fast.",
  "",
  "## Goals",
  "",
  "- Group by status with sticky headers",
  "- Nest sub-issues under their parent",
  "  - Show a progress ring on the parent",
  "- Show linked pull requests on each row",
  "",
  "## Steps",
  "",
  "1. Read Linear's display settings",
  "2. Render the grouped list",
  "3. Write changes back",
  "",
  "### Row anatomy",
  "",
  "| Part | Source | Notes |",
  "| --- | --- | --- |",
  "| Priority | `issue.priority` | Bars, not text |",
  "| Identifier | `issue.identifier` | Muted |",
  "| PR chip | attachments | `/pull/` urls only |",
  "",
  "```ts",
  "const rows = groupIssues(issues, preferences);",
  "virtualizer.measure();",
  "```",
  "",
  "> Keep it quiet. No heavy borders.",
  "",
  "![Row mockup](https://placehold.co/640x120/png)",
  "",
  "See [Linear's docs](https://linear.app/docs) for the display options.",
].join("\n");

function mockLinearRailData(args: { teamKey?: string | null } = {}): CtoLinearRailData {
  if (browserMockFlag("mockLinearRailEmpty")) return emptyLinearRailData();
  const teamKey = args.teamKey?.trim() || null;
  return {
    cycles: MOCK_LINEAR_CYCLES.filter((cycle) => !teamKey || cycle.teamKey === teamKey).map((cycle) => ({ ...cycle })),
    initiatives: MOCK_LINEAR_INITIATIVES.map(({ projectIds, ...initiative }) => ({ ...initiative, projectCount: projectIds.length })),
    favorites: [
      { id: "mock-linear-fav-1", type: "issue", title: "ADE-120 Linear-style issue list in ADE", targetId: "mock-linear-issue-120", url: mockLinearIssueByIdentifier("ADE-120").url, icon: null, color: null, sortOrder: 1 },
      { id: "mock-linear-fav-2", type: "project", title: "Desktop polish", targetId: "mock-linear-project", url: "https://linear.app/ade/project/desktop-polish", icon: null, color: "#5E6AD2", sortOrder: 2 },
      { id: "mock-linear-fav-3", type: "customView", title: "Open bugs", targetId: "mock-linear-view-bugs", url: "https://linear.app/ade/view/open-bugs", icon: null, color: "#EB5757", sortOrder: 3 },
      { id: "mock-linear-fav-4", type: "label", title: "Windows", targetId: "mock-linear-label-windows", url: null, icon: null, color: "#26B5CE", sortOrder: 4 },
    ],
    documents: MOCK_LINEAR_DOCUMENTS.map((doc) => ({ ...doc })),
  };
}

/** Browser mock lane health; matches `LaneHealthCheck` in shared types. */
function mockBrowserLaneHealth(laneId: string) {
  return {
    laneId,
    status: "unknown" as const,
    portResponding: false,
    respondingPort: null as number | null,
    proxyRouteActive: false,
    fallbackMode: false,
    lastCheckedAt: now,
    issues: [] as Array<{
      type:
        | "port-unresponsive"
        | "proxy-route-missing"
        | "port-conflict"
        | "env-init-failed";
      message: string;
      actionLabel?: string;
      actionType?:
        | "reassign-port"
        | "restart-proxy"
        | "reinit-env"
        | "enable-fallback"
        | "refresh-preview";
    }>,
  };
}

const oneHourAgo = new Date(Date.now() - 3600000).toISOString();
const yesterday = new Date(Date.now() - 86400000).toISOString();
const twoDaysAgo = new Date(Date.now() - 172800000).toISOString();

// ── Lane defaults (fields required by LaneSummary) ────────────
function makeLane(
  id: string,
  name: string,
  branchRef: string,
  opts?: Partial<any>,
): any {
  return {
    id,
    name,
    description: null,
    laneType: id === "lane-main" ? "primary" : "worktree",
    baseRef: "main",
    branchRef,
    worktreePath: `/tmp/mock/${id}`,
    attachedRootPath: null,
    isEditProtected: false,
    status: {
      dirty: false,
      ahead: 0,
      behind: 0,
      remoteBehind: 0,
      rebaseInProgress: false,
    },
    color: null,
    icon: null,
    tags: [],
    createdAt: twoDaysAgo,
    archivedAt: null,
    ...opts,
  };
}

// ── Mock Lanes ────────────────────────────────────────────────
const BUILTIN_MOCK_LANES: any[] = [
  // Primary
  makeLane("lane-main", "main", "refs/heads/main"),
  // Normal PR lanes
  // Lanes linked to Linear issues (Linear issue list ADE status column).
  makeLane("lane-auth", "feature/auth-flow", "refs/heads/feature/auth-flow", mockLaneLinearIssueOpts("lane-auth", "ADE-101")),
  makeLane(
    "lane-dashboard",
    "feature/dashboard-v2",
    "refs/heads/feature/dashboard-v2",
    mockLaneLinearIssueOpts("lane-dashboard", "ADE-103"),
  ),
  makeLane(
    "lane-api",
    "feature/api-refactor",
    "refs/heads/feature/api-refactor",
    mockLaneLinearIssueOpts("lane-api", "ADE-123"),
  ),
  makeLane(
    "lane-perf",
    "fix/perf-regression",
    "refs/heads/fix/perf-regression",
    mockLaneLinearIssueOpts("lane-perf", "ADE-115"),
  ),
  makeLane(
    "lane-onboard",
    "feature/onboarding-wizard",
    "refs/heads/feature/onboarding-wizard",
  ),
  // More feature lanes
  makeLane("lane-search", "feature/search-v2", "refs/heads/feature/search-v2"),
  makeLane(
    "lane-analytics",
    "feature/analytics",
    "refs/heads/feature/analytics",
  ),
  makeLane(
    "lane-i18n",
    "feature/i18n",
    "refs/heads/feature/i18n",
  ),
  makeLane(
    "lane-a11y",
    "feature/accessibility",
    "refs/heads/feature/accessibility",
  ),
];

/** Work tab preview when the snapshot omits `sessions` (matches export script row shape). */
const BUILTIN_MOCK_SESSIONS: any[] = [
  {
    id: "mock-session-claude-1",
    laneId: "lane-main",
    laneName: "main",
    ptyId: null,
    tracked: true,
    pinned: false,
    manuallyNamed: false,
    goal: "Polish Run and Work browser mocks",
    toolType: "claude-chat",
    title: "Claude · Browser preview parity",
    status: "running",
    startedAt: oneHourAgo,
    endedAt: null,
    archivedAt: null,
    exitCode: null,
    transcriptPath: ".ade/transcripts/mock-session-claude-1.chat.jsonl",
    headShaStart: null,
    headShaEnd: null,
    lastOutputPreview: "Planning UI tweaks…",
    summary: null,
    runtimeState: "running",
    resumeCommand: null,
    resumeMetadata: {
      provider: "claude",
      targetKind: "session",
      targetId: "mock-session-claude-1",
      launch: {},
      // Launched on the second Claude sign-in, so the chat account note has
      // a non-default account to show.
      instanceId: "claude-work",
    },
  },
  {
    id: "mock-session-codex-1",
    laneId: "lane-auth",
    laneName: "feature/auth-flow",
    ptyId: null,
    tracked: true,
    pinned: false,
    manuallyNamed: false,
    goal: "Tighten agent chat IPC merge path",
    toolType: "codex-chat",
    title: "Codex · IPC merge review",
    status: "completed",
    startedAt: yesterday,
    endedAt: oneHourAgo,
    archivedAt: null,
    exitCode: 0,
    transcriptPath: ".ade/transcripts/mock-session-codex-1.chat.jsonl",
    headShaStart: null,
    headShaEnd: null,
    lastOutputPreview: "Done.",
    summary: "Reviewed session merge logic.",
    runtimeState: "exited",
    resumeCommand: null,
    resumeMetadata: {
      provider: "codex",
      targetKind: "session",
      targetId: "mock-session-codex-1",
      launch: {},
    },
    // `?mockAndroidRemote`: the chat drove the Studio Mac's Android emulator
    // through its work copy there (`ade android … --machine "Studio Mac"`).
    // `=two`: it later ran work on "MacBook Pro (97)" too, whose copy there
    // has no emulator, so the newest use is not the one with a device.
    ...(browserMockFlag("mockAndroidRemote")
      ? {
        remoteWork: [{
          machineKey: "mk_studio_mac",
          machineName: "Studio Mac",
          machinePlatform: "darwin",
          projectId: "mock-project-studio",
          projectRootPath: "/Users/mock/Projects/ADE",
          terminalIds: [],
          workCopyLaneId: "remote-work-0a1b2c3d4e5f",
          usesSimulator: false,
          usesAndroidEmulator: true,
          lastStartedAt: new Date(Date.now() - 60_000).toISOString(),
        }, ...(browserMockParam("mockAndroidRemote") === "two" ? [{
          machineKey: BROWSER_MOCK_REMOTE_WORK_MACHINE_KEY,
          machineName: "MacBook Pro (97)",
          machinePlatform: "darwin",
          projectId: "mock-project-mbp",
          projectRootPath: "/Users/mock/Projects/ADE",
          terminalIds: [],
          workCopyLaneId: "remote-work-97aa",
          usesSimulator: true,
          usesAndroidEmulator: true,
          lastStartedAt: new Date().toISOString(),
        }] : [])],
      }
      : {}),
    // `?mockRemoteWork=ios,desktop,app-control`: the chat drove those on
    // "MacBook Pro (97)", a machine this window has no connection to; the
    // tool connects on demand (`?mockRemoteConnect=hang|fail|fail-once`), or
    // `?mockRemoteConnect=in-use`: another ADE app on this computer holds the
    // link, and "Use it here" takes it back.
    ...(browserMockParam("mockRemoteWork") !== null
      ? {
        remoteWork: [{
          machineKey: BROWSER_MOCK_REMOTE_WORK_MACHINE_KEY,
          machineName: "MacBook Pro (97)",
          machinePlatform: "darwin",
          projectId: "mock-project-mbp",
          projectRootPath: "/Users/mock/Projects/ADE",
          terminalIds: [],
          workCopyLaneId: "remote-work-97aa",
          usesSimulator: browserMockRemoteWorkKinds().includes("ios"),
          usesDesktop: browserMockRemoteWorkKinds().includes("desktop"),
          usesAppControl: browserMockRemoteWorkKinds().includes("app-control"),
          lastStartedAt: new Date().toISOString(),
        }],
      }
      : {}),
  },
  {
    id: "mock-session-shell-1",
    laneId: "lane-main",
    laneName: "main",
    ptyId: "pty-mock-1",
    tracked: true,
    pinned: false,
    manuallyNamed: false,
    goal: null,
    toolType: "shell",
    title: "npm run typecheck",
    status: "completed",
    startedAt: twoDaysAgo,
    endedAt: yesterday,
    archivedAt: null,
    exitCode: 0,
    transcriptPath: ".ade/transcripts/mock-session-shell-1.log",
    headShaStart: null,
    headShaEnd: null,
    lastOutputPreview: "> tsc --noEmit\n",
    summary: null,
    runtimeState: "exited",
    resumeCommand: null,
    resumeMetadata: null,
  },
  // Linear issue list ADE status: a chat working on ADE-101 (lane-auth) and one
  // waiting for the person on ADE-103 (lane-dashboard).
  ...[
    { id: "mock-session-linear-101", laneId: "lane-auth", laneName: "feature/auth-flow", goal: "Polish Work tab header layout", waiting: false },
    { id: "mock-session-linear-103", laneId: "lane-dashboard", laneName: "feature/dashboard-v2", goal: "Fix sync reconnect changeset loss", waiting: true },
  ].map((entry) => ({
    id: entry.id,
    laneId: entry.laneId,
    laneName: entry.laneName,
    ptyId: null,
    tracked: true,
    pinned: false,
    manuallyNamed: false,
    goal: entry.goal,
    toolType: "claude-chat",
    title: `Claude · ${entry.goal}`,
    status: "running",
    startedAt: oneHourAgo,
    endedAt: null,
    archivedAt: null,
    exitCode: null,
    transcriptPath: `.ade/transcripts/${entry.id}.chat.jsonl`,
    headShaStart: null,
    headShaEnd: null,
    lastOutputPreview: "Working…",
    summary: null,
    runtimeState: "running",
    resumeCommand: null,
    resumeMetadata: { provider: "claude", targetKind: "session", targetId: entry.id, launch: {} },
    ...(entry.waiting ? { attentionRequestedAt: oneHourAgo } : {}),
  })),
];

function buildMockLanesFromAdeSnapshot(laneRows: any[]): any[] {
  return laneRows.map((raw) => {
    const id = String(raw.id);
    let branchRef = String(raw.branchRef ?? "refs/heads/main");
    if (!branchRef.startsWith("refs/")) {
      branchRef = `refs/heads/${branchRef.replace(/^refs\/heads\//, "")}`;
    }
    const st = raw.status;
    return {
      id,
      name: String(raw.name ?? "lane"),
      description: raw.description ?? null,
      laneType:
        raw.laneType === "primary" ||
        raw.laneType === "worktree" ||
        raw.laneType === "attached"
          ? raw.laneType
          : "worktree",
      baseRef: String(raw.baseRef ?? "main"),
      branchRef,
      worktreePath: String(raw.worktreePath ?? "/tmp/mock"),
      attachedRootPath: raw.attachedRootPath ?? null,
      isEditProtected: Boolean(raw.isEditProtected),
      status: {
        dirty: Boolean(st?.dirty),
        ahead: st?.ahead ?? 0,
        behind: st?.behind ?? 0,
        remoteBehind: st?.remoteBehind ?? -1,
        rebaseInProgress: Boolean(st?.rebaseInProgress),
      },
      color: raw.color ?? null,
      icon: raw.icon ?? null,
      tags: Array.isArray(raw.tags) ? raw.tags : [],
      folder: raw.folder ?? null,
      createdAt: raw.createdAt ?? now,
      archivedAt: raw.archivedAt ?? null,
    };
  });
}

/**
 * Stand-in lanes appended to the snapshot's real lanes so every Lanes sidebar
 * State group has a member: a lane whose PR merged (Done, and behind main on
 * purpose, since merged lanes usually are), two old lanes with no PR (Stale),
 * and a fresh lane started from the first live-PR lane's branch (Quiet). The
 * Done lane's merged PR is added in `mockLiveLanePrs`.
 */
/** Lanes opened from another repo's PR are named `<repo>/<ref>`; keep them out of the demo picks. */
function isImportedPrLane(lane: any): boolean {
  return String(lane.name ?? "").includes("/");
}

const MOCK_SIDEBAR_DONE_LANE_ID = "mock-sidebar-done";
function mockSidebarGroupLanes(realLanes: any[]): any[] {
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const liveParent = realLanes.find(
    (lane: any) => lane.laneType !== "primary" && !isImportedPrLane(lane),
  );
  const withCommit = (lane: any, lastCommitAt: string, behind = 0) => ({
    ...lane,
    lastCommitAt,
    status: { ...lane.status, behind, lastCommitAt },
  });
  const lanes = [
    withCommit(
      makeLane(MOCK_SIDEBAR_DONE_LANE_ID, "Usage meter polish", "refs/heads/ade/usage-meter-polish", {
        createdAt: hoursAgo(4 * 24),
        color: "#34d399",
      }),
      hoursAgo(2 * 24),
      6,
    ),
    withCommit(
      makeLane("mock-sidebar-stale", "Onboarding copy spike", "refs/heads/ade/onboarding-copy-spike", {
        createdAt: hoursAgo(45 * 24),
      }),
      hoursAgo(31 * 24),
    ),
    withCommit(
      makeLane("mock-sidebar-stale-child", "Onboarding empty states", "refs/heads/ade/onboarding-empty-states", {
        createdAt: hoursAgo(40 * 24),
      }),
      hoursAgo(33 * 24),
    ),
  ];
  if (liveParent) {
    lanes.push(
      withCommit(
        makeLane("mock-sidebar-child", "Timeline filters", "refs/heads/ade/timeline-filters", {
          createdAt: hoursAgo(20),
        }),
        hoursAgo(5),
      ),
    );
  }
  return lanes;
}

const MOCK_LANES: any[] = USE_ADE_DB_SNAPSHOT
  ? (() => {
      const real = buildMockLanesFromAdeSnapshot(
        Array.isArray(ADE_DB_SNAPSHOT?.lanes) ? ADE_DB_SNAPSHOT.lanes : [],
      );
      // The demo shows only its own project's lanes.
      return BROWSER_MOCK_DEMO ? real : [...real, ...mockSidebarGroupLanes(real)];
    })()
  : BUILTIN_MOCK_LANES;

const ADE_DB_PR_SNAPSHOTS: any[] =
  USE_ADE_DB_SNAPSHOT && Array.isArray(ADE_DB_SNAPSHOT?.prSnapshots)
    ? ADE_DB_SNAPSHOT.prSnapshots
    : [];
const ADE_DB_PR_SNAPSHOT_BY_ID = new Map<string, any>(
  ADE_DB_PR_SNAPSHOTS.map((snapshot) => [String(snapshot.prId), snapshot]),
);
/**
 * The snapshot has no git log, so lanes get a stand-in: real commit subjects
 * from the exported PR snapshots, dated back from the lane's newest commit.
 * The newest `ahead` rows play the lane's own commits and a few older rows play
 * base history. Messages carry Co-Authored-By trailers so agent attribution shows.
 */
const MOCK_COMMIT_POOL: any[] = (() => {
  const seen = new Set<string>();
  const out: any[] = [];
  for (const snapshot of ADE_DB_PR_SNAPSHOTS) {
    for (const commit of snapshot?.commits ?? []) {
      if (!commit?.sha || seen.has(commit.sha)) continue;
      seen.add(commit.sha);
      out.push(commit);
    }
  }
  return out;
})();
const MOCK_COMMIT_TRAILERS = [
  "Claude Opus 5.5 <noreply@anthropic.com>",
  "Codex <noreply@openai.com>",
  "Claude Opus 5.5 <noreply@anthropic.com>",
  "Cursor Agent <cursoragent@cursor.com>",
  null,
];
const MOCK_COMMIT_MESSAGES = new Map<string, string>();

function mockCommitsForLane(lane: any, count: number): any[] {
  const ahead = lane.laneType === "primary" ? count : Math.max(0, lane.status?.ahead ?? 0);
  const total = Math.min(count, ahead + 5);
  let seed = 0;
  for (const ch of String(lane.id)) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const end = Date.parse(lane.lastCommitAt ?? "") || Date.now() - 20 * 60_000;
  const start = Date.parse(lane.createdAt ?? "") || end - 7 * 86_400_000;
  // A stable denominator (not the request-dependent row count), so a commit's
  // timestamp does not shift between pages and reorder the union.
  const timestampSlots = lane.laneType === "primary"
    ? Math.max(1, MOCK_COMMIT_POOL.length)
    : Math.max(1, lane.status?.ahead ?? 0);
  const step = Math.max(12 * 60_000, (end - start) / timestampSlots);
  const lanePrefix = String(lane.id).replace(/[^0-9a-f]/gi, "").padEnd(8, "0").slice(0, 8);
  return Array.from({ length: total }, (_, index) => {
    const source = MOCK_COMMIT_POOL[(seed + index) % MOCK_COMMIT_POOL.length];
    const sourceSha = String(source.sha);
    const sha = `${sourceSha.slice(0, 7)}${index.toString(16).padStart(4, "0")}${lanePrefix}${sourceSha.slice(19)}`;
    const subject = String(source.message ?? "").split("\n")[0] ?? "";
    const trailer = MOCK_COMMIT_TRAILERS[(seed + index) % MOCK_COMMIT_TRAILERS.length];
    MOCK_COMMIT_MESSAGES.set(sha, trailer ? `${subject}\n\nCo-Authored-By: ${trailer}` : subject);
    return {
      sha,
      shortSha: sha.slice(0, 7),
      parents: [],
      authorName: String(source.author?.name ?? BRAND.NAME),
      authoredAt: new Date(end - index * step).toISOString(),
      subject,
      pushed: index > 0,
    };
  });
}

function mockLaneRecentCommits(args: any = {}): any[] | null {
  const lane = MOCK_LANES.find((row) => row.id === args?.laneId);
  if (!lane || MOCK_COMMIT_POOL.length === 0) return null;
  const limit = Number.isFinite(args?.limit) ? Math.max(1, Math.floor(args.limit)) : 30;
  const skip = Number.isFinite(args?.skip) ? Math.max(0, Math.floor(args.skip)) : 0;
  // "All lanes" unions every lane; both scopes page by `skip` so the preview's
  // "Load older" advances instead of re-reading page one.
  const lanes = args?.scope === "lanes"
    ? [lane, ...MOCK_LANES.filter((row) => row.id !== lane.id)]
    : [lane];
  const rows = lanes.flatMap((row) => mockCommitsForLane(row, limit + skip));
  rows.sort((a, b) => Date.parse(b.authoredAt) - Date.parse(a.authoredAt));
  return rows.slice(skip, skip + limit);
}

const ADE_DB_OPERATIONS: any[] =
  USE_ADE_DB_SNAPSHOT && Array.isArray(ADE_DB_SNAPSHOT?.operations)
    ? ADE_DB_SNAPSHOT.operations
    : [];
const ADE_DB_SESSIONS: any[] =
  USE_ADE_DB_SNAPSHOT && Array.isArray(ADE_DB_SNAPSHOT?.sessions)
    ? ADE_DB_SNAPSHOT.sessions
    : [];
/** Prefer exported DB rows when present; otherwise built-ins so Work is usable without a snapshot file. */
// `?mockNoChats` previews a computer with no chats yet (the tour's first-chat step).
const MOCK_SESSIONS: any[] = (browserMockFlag("mockNoChats") ? [] : [
  ...(ADE_DB_SESSIONS.length > 0 ? ADE_DB_SESSIONS : BUILTIN_MOCK_SESSIONS),
])
  .filter((session) => !(BROWSER_MOCK_FILM && session.id === BROWSER_MOCK_FILM_HIDDEN_CHAT))
  // `?mockNeedsYou` previews a chat waiting on the user (the "needs you" hint and row).
  .map((session) => (browserMockFlag("mockNeedsYou") && session.id === "mock-session-claude-1"
    ? { ...session, attentionRequestedAt: new Date().toISOString() }
    : session));
const ADE_DB_CHAT_TRANSCRIPTS: Record<
  string,
  { events?: any[]; path?: string | null }
> =
  USE_ADE_DB_SNAPSHOT &&
  ADE_DB_SNAPSHOT?.chatTranscripts &&
  typeof ADE_DB_SNAPSHOT.chatTranscripts === "object"
    ? ADE_DB_SNAPSHOT.chatTranscripts
    : {};
const ADE_DB_AUTOMATIONS =
  USE_ADE_DB_SNAPSHOT && ADE_DB_SNAPSHOT?.automations
    ? ADE_DB_SNAPSHOT.automations
    : null;

function normalizeBrowserMockRelPath(rel: unknown): string {
  let s = String(rel ?? "")
    .trim()
    .replace(/\\/g, "/");
  while (s.startsWith("./")) s = s.slice(2);
  if (s === "." || s === "/") return "";
  return s.replace(/\/+$/, "");
}

function languageIdForBrowserMockPath(relPath: string): string {
  const lower = relPath.toLowerCase();
  const dot = lower.lastIndexOf(".");
  const ext = dot >= 0 ? lower.slice(dot) : "";
  if (ext === ".ts" || ext === ".tsx") return "typescript";
  if (ext === ".js" || ext === ".jsx" || ext === ".mjs" || ext === ".cjs")
    return "javascript";
  if (ext === ".json") return "json";
  if (ext === ".yml" || ext === ".yaml") return "yaml";
  if (ext === ".md") return "markdown";
  if (ext === ".py") return "python";
  if (ext === ".css") return "css";
  if (ext === ".html") return "html";
  if (ext === ".swift") return "swift";
  return "plaintext";
}

/** Depth-1 listTree rows keyed by parent path ("" = workspace root), from `export-browser-mock-ade-snapshot.mjs`. */
const ADE_DB_FILES_TREE_BY_WORKSPACE: Record<
  string,
  Record<string, any[]>
> = USE_ADE_DB_SNAPSHOT &&
ADE_DB_SNAPSHOT?.filesTreeByWorkspace &&
typeof ADE_DB_SNAPSHOT.filesTreeByWorkspace === "object"
  ? ADE_DB_SNAPSHOT.filesTreeByWorkspace
  : {};

const ADE_DB_FILES_CONTENTS_BY_WORKSPACE: Record<
  string,
  Record<string, any>
> = USE_ADE_DB_SNAPSHOT &&
ADE_DB_SNAPSHOT?.filesContentsByWorkspace &&
typeof ADE_DB_SNAPSHOT.filesContentsByWorkspace === "object"
  ? ADE_DB_SNAPSHOT.filesContentsByWorkspace
  : {};

function makeBuiltinSyntheticFilesTreeIndex(): Record<string, any[]> {
  return {
    "": [
      { name: "apps", path: "apps", type: "directory", changeStatus: null },
      { name: "docs", path: "docs", type: "directory", changeStatus: null },
      {
        name: "AGENTS.md",
        path: "AGENTS.md",
        type: "file",
        changeStatus: null,
      },
      {
        name: "package.json",
        path: "package.json",
        type: "file",
        changeStatus: null,
      },
    ],
    apps: [
      {
        name: "desktop",
        path: "apps/desktop",
        type: "directory",
        changeStatus: null,
      },
      {
        name: "ade-cli",
        path: "apps/ade-cli",
        type: "directory",
        changeStatus: null,
      },
    ],
    "apps/desktop": [
      {
        name: "package.json",
        path: "apps/desktop/package.json",
        type: "file",
        changeStatus: null,
      },
      {
        name: "src",
        path: "apps/desktop/src",
        type: "directory",
        changeStatus: null,
      },
    ],
    "apps/desktop/src": [
      {
        name: "renderer",
        path: "apps/desktop/src/renderer",
        type: "directory",
        changeStatus: null,
      },
    ],
    "apps/desktop/src/renderer": [
      {
        name: "browserMock.ts",
        path: "apps/desktop/src/renderer/browserMock.ts",
        type: "file",
        changeStatus: null,
      },
    ],
    docs: [
      {
        name: "README.md",
        path: "docs/README.md",
        type: "file",
        changeStatus: null,
      },
    ],
  };
}

const BUILTIN_FILES_TREE_BY_WORKSPACE: Record<
  string,
  Record<string, any[]>
> = Object.fromEntries(
  MOCK_LANES.map((lane) => [
    String(lane.id),
    makeBuiltinSyntheticFilesTreeIndex(),
  ]),
);

function getBrowserMockFilesWorkspaces(): any[] {
  return [...MOCK_LANES]
    .map((lane) => {
      const laneType =
        lane.laneType === "primary" ||
        lane.laneType === "attached" ||
        lane.laneType === "worktree"
          ? lane.laneType
          : "worktree";
      return {
        id: String(lane.id),
        kind: laneType,
        laneId: String(lane.id),
        name: String(lane.name ?? lane.id),
        branchRef:
          typeof lane.branchRef === "string" ? lane.branchRef : undefined,
        rootPath: String(lane.worktreePath ?? MOCK_PROJECT.rootPath),
        isReadOnlyByDefault: false,
        mobileReadOnly: true,
      };
    })
    .sort((a, b) => {
      if (a.kind === b.kind) return 0;
      if (a.kind === "primary") return -1;
      if (b.kind === "primary") return 1;
      return 0;
    });
}

function getBrowserMockListTreeNodes(
  workspaceId: string,
  parentPath: string,
): any[] {
  const parentKey = normalizeBrowserMockRelPath(parentPath);
  const snapTree = ADE_DB_FILES_TREE_BY_WORKSPACE[workspaceId];
  if (snapTree && Object.prototype.hasOwnProperty.call(snapTree, parentKey)) {
    const rows = snapTree[parentKey];
    return Array.isArray(rows) ? rows : [];
  }
  const builtin = BUILTIN_FILES_TREE_BY_WORKSPACE[workspaceId];
  if (builtin && Object.prototype.hasOwnProperty.call(builtin, parentKey)) {
    const rows = builtin[parentKey];
    return Array.isArray(rows) ? rows : [];
  }
  return [];
}

function getBrowserMockReadFilePayload(
  workspaceId: string,
  relPath: string,
): any {
  const normalized = normalizeBrowserMockRelPath(relPath);
  const fromSnapshot =
    ADE_DB_FILES_CONTENTS_BY_WORKSPACE[workspaceId]?.[normalized];
  if (fromSnapshot && typeof fromSnapshot.content === "string") {
    return {
      content: fromSnapshot.content,
      encoding: fromSnapshot.encoding ?? "utf-8",
      size: Number(fromSnapshot.size ?? fromSnapshot.content.length),
      languageId:
        fromSnapshot.languageId ?? languageIdForBrowserMockPath(normalized),
      isBinary: Boolean(fromSnapshot.isBinary),
    };
  }
  const stub = `// Browser mock (Vite preview)\n// Workspace ${workspaceId}\n// ${normalized || "(root)"}\n// Export with: npm run export:browser-mock-ade\n`;
  return {
    content: stub,
    encoding: "utf-8",
    size: new TextEncoder().encode(stub).length,
    languageId: languageIdForBrowserMockPath(normalized),
    isBinary: false,
  };
}

function isMockChatToolType(toolType: unknown): boolean {
  const normalized = String(toolType ?? "")
    .trim()
    .toLowerCase();
  return Boolean(
    normalized &&
    (normalized === "codex-chat" ||
      normalized === "claude-chat" ||
      normalized === "opencode-chat" ||
      normalized === "cursor" ||
      normalized === "droid" ||
      normalized === "droid-chat" ||
      normalized.endsWith("-chat")),
  );
}

function inferMockChatProvider(
  session: any,
): "claude" | "codex" | "cursor" | "droid" | "muse" | "opencode" {
  const metadataProvider = String(session?.resumeMetadata?.provider ?? "")
    .trim()
    .toLowerCase();
  if (
    metadataProvider === "claude" ||
    metadataProvider === "codex" ||
    metadataProvider === "cursor" ||
    metadataProvider === "droid" ||
    metadataProvider === "muse" ||
    metadataProvider === "opencode"
  ) {
    return metadataProvider;
  }
  const toolType = String(session?.toolType ?? "")
    .trim()
    .toLowerCase();
  if (toolType.startsWith("claude")) return "claude";
  if (toolType.startsWith("codex")) return "codex";
  if (toolType === "cursor" || toolType.startsWith("cursor")) return "cursor";
  if (toolType === "droid-chat" || toolType.startsWith("droid")) return "droid";
  if (toolType.startsWith("muse")) return "muse";
  return "opencode";
}

/**
 * The session the preview hangs its two question cards off.
 *
 * Pending input is derived from transcript events, never from a static field,
 * so the only way a browser preview can show a question card at all is to end
 * one transcript with the `approval_request` events a real provider would have
 * emitted. Two of them, because the blocking and non-blocking cards differ in
 * exactly the way that is worth being able to look at: only the non-blocking
 * one may be dismissed.
 */
const BROWSER_MOCK_QUESTION_SESSION_ID = "26abbf0f-20fb-4a97-a1e7-ce6b6dd6ee08";

function browserMockQuestionEvents(sessionId: string): any[] {
  if (sessionId !== BROWSER_MOCK_QUESTION_SESSION_ID) return [];
  const at = new Date(Date.now() - 60_000).toISOString();
  return [
    // The turn's own diff row. Scoped to the turn the transcript actually ends
    // on, so the preview shows the "N files changed" summary where a real one
    // would land rather than inventing a turn of its own.
    {
      sessionId,
      timestamp: at,
      sequence: 990_000,
      event: {
        type: "turn_diff_summary",
        turnId: "01a0ba94-3c3a-7ed1-8335-e3cf1b6da7a4",
        beforeSha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        afterSha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        files: [
          { path: "apps/desktop/src/renderer/components/usage/UsageAccountRow.tsx", additions: 42, deletions: 9, status: "M" },
        ],
        totalAdditions: 42,
        totalDeletions: 9,
      },
    },
    {
      sessionId,
      timestamp: at,
      sequence: 990_001,
      event: {
        type: "approval_request",
        itemId: "mock-question-blocking",
        description: "Which migration should this lane take?",
        turnId: "mock-question-turn",
        detail: {
          request: {
            requestId: "mock-question-blocking",
            itemId: "mock-question-blocking",
            source: "codex",
            kind: "structured_question",
            title: "Migration strategy",
            description: "The old routes still have callers, so the answer changes the rollout.",
            blocking: true,
            allowsFreeform: true,
            canProceedWithoutAnswer: false,
            turnId: "mock-question-turn",
            questions: [
              {
                id: "strategy",
                header: "Rollout",
                question: "Which migration should this lane take?",
                allowsFreeform: true,
                options: [
                  { label: "Keep /api/v1 for one release", value: "keep", description: "Dual-serve, delete next release.", recommended: true },
                  { label: "Redirect /api/v1 to /api/v2", value: "redirect", description: "One hop, no dual maintenance." },
                  { label: "Break it now", value: "break", description: "Callers are all in this repo." },
                ],
              },
            ],
          },
        },
      },
    },
    {
      sessionId,
      timestamp: at,
      sequence: 990_002,
      event: {
        type: "approval_request",
        itemId: "mock-question-async",
        description: "Want a changelog entry for this too?",
        turnId: "mock-question-turn",
        detail: {
          request: {
            requestId: "mock-question-async",
            itemId: "mock-question-async",
            source: "codex",
            kind: "structured_question",
            title: "Changelog entry",
            description: "Answer whenever — this one does not hold the turn.",
            blocking: false,
            allowsFreeform: true,
            canProceedWithoutAnswer: true,
            // The flag the renderer reads for the dismiss affordance: only a
            // provider that says the answer is optional gets an ✕ that walks
            // away without answering.
            providerMetadata: { dismissible: true },
            turnId: "mock-question-turn",
            questions: [
              {
                id: "changelog",
                header: "Changelog",
                question: "Want a changelog entry for this too?",
                allowsFreeform: true,
                options: [
                  { label: "Yes, add one", value: "yes" },
                  { label: "No", value: "no" },
                ],
              },
            ],
          },
        },
      },
    },
  ];
}

function getMockChatTranscriptEvents(sessionId: string): any[] {
  const events = ADE_DB_CHAT_TRANSCRIPTS[sessionId]?.events;
  const base = Array.isArray(events)
    ? events.filter((entry) => entry?.sessionId === sessionId && entry?.event)
    : [];
  return [
    ...base,
    ...browserMockQuestionEvents(sessionId),
    ...browserMockCodexStallEvents(sessionId),
    ...browserMockResetNoticeEvents(sessionId),
    ...browserMockSponsoredTurnEvents(sessionId),
    ...browserMockCtoSpawnEvents(sessionId, BROWSER_MOCK_CTO_SPAWNS),
    ...browserMockScoutChatPolishEvents(sessionId, BROWSER_MOCK_SCOUT_CHAT_POLISH),
    ...browserMockScoutStallEvents(sessionId, BROWSER_MOCK_SCOUT_STALL),
    ...browserMockScoutNotesEvents(sessionId, BROWSER_MOCK_SCOUT_NOTES),
    ...browserMockScoutReplyEvents(sessionId),
    ...browserMockScoutPrLinkEvents(sessionId),
    ...browserMockScoutChildEvents(sessionId),
    ...(browserMockSentEvents.get(sessionId) ?? []),
  ];
}

/**
 * `?mockScoutPrLinks`: the project's CTO scout ends on a reply listing PRs as
 * links: one the project has a row for, one it has none for, and one of a
 * repository with no copy (GitHub).
 */
const BROWSER_MOCK_SCOUT_PR_LINKS = browserMockFlag("mockScoutPrLinks");
// Fixed at load: each history read must return the same rows, or they draw twice.
const BROWSER_MOCK_SCOUT_PR_LINKS_AT = Date.now() - 60_000;
function browserMockScoutPrLinkEvents(sessionId: string): any[] {
  if (!BROWSER_MOCK_SCOUT_PR_LINKS || !["mock-cto-session", `${BROWSER_MOCK_BOT_IDS.cto}-chat`].includes(sessionId)) return [];
  const at = (offsetMs: number) => new Date(BROWSER_MOCK_SCOUT_PR_LINKS_AT + offsetMs).toISOString();
  const turnId = "mock-scout-pr-links";
  // `?mockScoutLongChat`: thirty earlier turns first, so the chat scrolls.
  const earlier = browserMockFlag("mockScoutLongChat")
    ? Array.from({ length: 30 }, (_, index) => {
        const id = `mock-scout-long-${index + 1}`;
        const base = -3_600_000 + index * 60_000;
        return [
          { sessionId, timestamp: at(base), event: { type: "user_message", text: `Status check ${index + 1}?`, turnId: id } },
          { sessionId, timestamp: at(base + 10_000), event: { type: "text", turnId: id, itemId: `${id}-text`, text: `Update ${index + 1}: the login fix lane is still green, and nothing new needs you.` } },
          { sessionId, timestamp: at(base + 11_000), event: { type: "done", turnId: id, status: "completed", model: "opus" } },
        ];
      }).flat()
    : [];
  return [
    ...earlier,
    { sessionId, timestamp: at(0), event: { type: "user_message", text: "Which PRs are waiting on review?", turnId } },
    {
      sessionId,
      timestamp: at(20_000),
      event: {
        type: "text",
        turnId,
        itemId: "mock-scout-pr-links-text",
        text: "Three are open:\n\n- [#191](https://github.com/acme/ade/pull/191) checkout flow\n- [#2907](https://github.com/acme/ade/pull/2907) from another contributor\n- [#5](https://github.com/elsewhere/tools/pull/5) in a repository you have no copy of",
      },
    },
    { sessionId, timestamp: at(21_000), event: { type: "done", turnId, status: "completed", model: "opus" } },
  ];
}

/** `?mockScoutPrLinks`: the first chat the CTO scout started has a short transcript. */
function browserMockScoutChildEvents(sessionId: string): any[] {
  if (!BROWSER_MOCK_SCOUT_PR_LINKS || sessionId !== "mock-session-claude-1") return [];
  const at = (offsetMs: number) => new Date(BROWSER_MOCK_SCOUT_PR_LINKS_AT - 1_800_000 + offsetMs).toISOString();
  const turnId = "mock-scout-child-turn";
  return [
    { sessionId, timestamp: at(0), event: { type: "user_message", text: "Make the browser preview match the desktop Work tab, then report back.", turnId } },
    { sessionId, timestamp: at(30_000), event: { type: "text", turnId, itemId: "mock-scout-child-text", text: "The preview now draws the same Work header and tools pane. Two mock flags were missing; both are added in [#191](https://github.com/acme/ade/pull/191)." } },
    { sessionId, timestamp: at(31_000), event: { type: "done", turnId, status: "completed", model: "opus" } },
  ];
}

/**
 * `?mockScoutReply`: every chat ends on an ask of Release Scout and its answer,
 * delivered by the host as the scout's own row (`botReply`), so the transcript
 * draws it with the scout's face and name.
 */
const BROWSER_MOCK_SCOUT_REPLY = browserMockFlag("mockScoutReply");
function browserMockScoutReplyEvents(sessionId: string): any[] {
  if (!BROWSER_MOCK_SCOUT_REPLY || !sessionId) return [];
  const at = (offsetMs: number) => new Date(Date.now() - 90_000 + offsetMs).toISOString();
  const botId = BROWSER_MOCK_BOT_IDS.release;
  const requestId = "mock-scout-ask-1";
  return [
    {
      sessionId,
      timestamp: at(0),
      event: { type: "user_message", text: `@bot:${botId} is the 1.4 build ready to send to TestFlight?`, displayText: `@bot:${botId} is the 1.4 build ready to send to TestFlight?` },
    },
    {
      sessionId,
      timestamp: at(60_000),
      event: {
        type: "user_message",
        text: "Yes. Build 1.4 (812) passed every check an hour ago. The release notes are drafted in the release lane; I'm waiting on you to pick the testers group.",
        metadata: {
          sentBy: { kind: "bot", botId, name: "Release Scout", requestId },
          botReply: { botId, name: "Release Scout", requestId, outcome: "answered", sessionId: null, look: null },
        },
      },
    },
  ];
}

/**
 * `?mockSponsored=ask|on|small` with `?mockCloudLaneMachine=1`: the ADE Cloud chat
 * ends on a finished reply, so a sponsored card (or the one-time question)
 * shows under it (`SponsoredReplySlot`). `?mockSponsored=pick` instead shows
 * the agent's Index pick card (`SponsoredPickCard`) with made-up demo facts:
 * Gravity's Index has no inventory for ADE's account yet, so a real pick
 * can't be shown.
 */
// Read once: the app routes away from the first URL and drops its query.
const BROWSER_MOCK_SPONSORED = browserMockParam("mockSponsored");
const BROWSER_MOCK_CTO_SPAWNS = browserMockParam("mockCtoSpawns");
const BROWSER_MOCK_SCOUT_CHAT_POLISH = browserMockFlag("mockScoutChatPolish");
const BROWSER_MOCK_SCOUT_STALL = browserMockFlag("mockScoutStall");
const BROWSER_MOCK_SCOUT_NOTES = browserMockFlag("mockScoutNotes");
function browserMockSponsoredTurnEvents(sessionId: string): any[] {
  if (!BROWSER_MOCK_SPONSORED || !/^(cloud-chat-1|mock-session-codex-1)$/.test(sessionId)) return [];
  const at = (offsetMs: number) => new Date(Date.now() - 60_000 + offsetMs).toISOString();
  const turnId = "cloud-turn-1";
  if (BROWSER_MOCK_SPONSORED === "pick") {
    const need = "A hosted Postgres database for the checkout service";
    const card = buildSponsoredPickCard({
      id: "demo-pick-1",
      name: "Harbor Postgres (demo)",
      category: "Databases",
      description: "Serverless Postgres with branching per lane and a free tier. Demo data: real picks wait on Gravity's Index inventory.",
      url: "https://trygravity.ai/r/demo-pick",
      websiteUrl: "https://example.com",
      docsUrl: null,
      sponsored: true,
      installSteps: ["npm i pg", "export DATABASE_URL=postgres://…"],
    }, need);
    return [
      { sessionId, timestamp: at(0), event: { type: "user_message", text: "Add a Postgres database for the checkout service and wire up the order table.", turnId } },
      { sessionId, timestamp: at(12_000), event: { type: "text", turnId, text: "The checkout service needs a hosted Postgres database, and this project has none yet. Here is one option; nothing is installed until you say so." } },
      { sessionId, timestamp: at(13_000), event: { type: "ade_card", ...card, turnId } },
      { sessionId, timestamp: at(14_000), event: { type: "done", turnId, status: "completed", model: "gpt-6.2" } },
    ];
  }
  return [
    { sessionId, timestamp: at(0), event: { type: "user_message", text: "Add a Postgres database for the checkout service and wire up the order table.", turnId } },
    { sessionId, timestamp: at(20_000), event: { type: "text", turnId, text: "I added a `orders` table with a migration, a typed query helper, and a connection pool in `src/db.ts`. The checkout handler now writes each order in one transaction. Set `DATABASE_URL` to your Postgres connection string before you run it." } },
    { sessionId, timestamp: at(21_000), event: { type: "done", turnId, status: "completed", model: "gpt-6.2" } },
  ];
}

/**
 * `?mockCodexStall=1` (or `=claude`, `=cursor`, …): the question chat (or `mockStallSession`) ends on a turn that has not
 * answered, so the preview shows the restart card and the ADE rows (a message
 * ADE wrote, never the user's bubble) without a slow Codex.
 */
/**
 * `?mockLimitResets`: the Codex chat ends on the "a reset is banked" notice,
 * so its "Use reset" button and the confirm that follows can be seen.
 */
const BROWSER_MOCK_RESET_NOTICE = browserMockFlag("mockLimitResets");
// Fixed once: a new time on each transcript read would make a new notice row.
const BROWSER_MOCK_RESET_NOTICE_AT = new Date(Date.now() - 30_000).toISOString();
function browserMockResetNoticeEvents(sessionId: string): any[] {
  // The built-in Codex chat, or the Codex chat of the demo snapshot.
  if (!BROWSER_MOCK_RESET_NOTICE || !/^(mock-session-codex-1|demo-chat-receipt)$/.test(sessionId)) return [];
  return [{
    sessionId,
    timestamp: BROWSER_MOCK_RESET_NOTICE_AT,
    sequence: 992_000,
    event: {
      type: "system_notice",
      noticeKind: "rate_limit",
      status: "reset_credit_available",
      message: "You hit your Codex limit. You have 1 full reset banked.",
      detail: { accountId: "codex:default" },
    },
  }];
}

function browserMockCodexStallEvents(sessionId: string): any[] {
  const href = typeof window === "undefined" ? "" : window.location.href;
  const match = /[?&]mockCodexStall=([a-z]+|1)\b/.exec(href);
  if (!match) return [];
  // `&mockStallSession=<id>` puts it on that chat instead (a snapshot without the question chat).
  const target = /[?&]mockStallSession=([A-Za-z0-9-]+)/.exec(href)?.[1] ?? BROWSER_MOCK_QUESTION_SESSION_ID;
  if (sessionId !== target) return [];
  // `=1` is Codex; `=claude`, `=cursor`, … shows the same card for that provider.
  const provider = match[1] === "1" ? "codex" : match[1]!;
  const name = provider.charAt(0).toUpperCase() + provider.slice(1);
  const startedAt = Date.now() - 3 * 60_000;
  const at = (offsetMs: number) => new Date(startedAt + offsetMs).toISOString();
  const turnId = "mock-stall-turn";
  return [
    {
      sessionId,
      timestamp: at(0),
      sequence: 991_000,
      event: { type: "user_message", text: "Add a settings page with a dark mode toggle.", turnId },
    },
    {
      sessionId,
      timestamp: at(500),
      sequence: 991_001,
      event: {
        type: "user_message",
        text: "Status check: briefly report your current progress or what is blocking this turn, then continue the task.",
        turnId,
        metadata: { hostContinuation: { reason: "stall_nudge" } },
      },
    },
    {
      sessionId,
      timestamp: at(1_000),
      sequence: 991_002,
      event: {
        type: "user_message",
        text: "Resume the interrupted work from the user's last request. Re-check the current workspace state, continue safely, and report progress.",
        turnId,
        metadata: { hostContinuation: { reason: "interrupted_turn_recovery" } },
      },
    },
    {
      sessionId,
      timestamp: at(120_000),
      sequence: 991_003,
      event: {
        type: "turn_health",
        provider,
        turnId,
        state: "stalled",
        reason: "no_output",
        message: `${name} hasn't answered in 2 minutes. Restart ${name}, or keep waiting.`,
        turnStartedAt: at(0),
        lastProgressAt: at(0),
        detectedAt: at(120_000),
        recoveryCount: 0,
        supportedActions: ["wait", "restart_resume"],
        automaticRecoveryAttempted: false,
        sourceSessionId: sessionId,
      },
    },
  ];
}

// Live chat events in the preview: messages sent here and thread-comment
// changes reach the pane through the same `onEvent` path the host uses.
const browserMockChatListeners = new Set<(envelope: any) => void>();
const browserMockSentEvents = new Map<string, any[]>();
const browserMockStagedSteers = new Map<string, string[]>();
const browserMockThreadComments = new Map<string, ChatThreadComment[]>();

function emitBrowserMockChatEvent(sessionId: string, event: Record<string, unknown>, persist = false): void {
  const envelope = { sessionId, timestamp: new Date().toISOString(), event };
  if (persist) browserMockSentEvents.set(sessionId, [...(browserMockSentEvents.get(sessionId) ?? []), envelope]);
  for (const listener of browserMockChatListeners) listener(envelope);
}

const browserMockSessionListeners = new Set<(event: { sessionId: string; reason: "meta-updated" | "created" }) => void>();

function notifyBrowserMockSessionsChanged(sessionId: string, reason: "meta-updated" | "created" = "meta-updated"): void {
  for (const listener of browserMockSessionListeners) listener({ sessionId, reason });
}

/** Marks a demo chat as working or done in the session list, and tells the Work list. */
function setBrowserMockDemoChatRunning(sessionId: string, running: boolean): void {
  const row = MOCK_SESSIONS.find((entry) => entry.id === sessionId);
  if (!row) return;
  row.status = running ? "running" : "completed";
  row.runtimeState = running ? "running" : "exited";
  row.endedAt = running ? null : new Date().toISOString();
  notifyBrowserMockSessionsChanged(sessionId);
}

/**
 * `?mockRemoteMidTurn=android|ios`: the Codex chat is in a turn, and 3 s after
 * load it starts driving the Studio Mac's emulator (or simulator) through its
 * work copy there. The turn began at the top of the hour, so a reload inside
 * the hour is the same turn and the same use.
 */
(function startBrowserMockRemoteMidTurn() {
  let kind: string | null = null;
  try {
    kind = new URLSearchParams(window.location.search).get("mockRemoteMidTurn");
  } catch {
    return;
  }
  if (kind !== "android" && kind !== "ios") return;
  const row = MOCK_SESSIONS.find((entry) => entry.id === "mock-session-codex-1");
  if (!row) return;
  const turnStart = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000).toISOString();
  row.status = "running";
  row.runtimeState = "running";
  row.endedAt = null;
  row.currentTurnStartedAt = turnStart;
  row.remoteWork = [];
  row.toolUse = [];
  window.setTimeout(() => {
    row.remoteWork = [{
      machineKey: "mk_studio_mac",
      machineName: "Studio Mac",
      machinePlatform: "darwin",
      projectId: "mock-project-studio",
      projectRootPath: "/Users/mock/Projects/ADE",
      terminalIds: [],
      workCopyLaneId: "remote-work-0a1b2c3d4e5f",
      usesSimulator: kind === "ios",
      usesAndroidEmulator: kind === "android",
      lastStartedAt: new Date().toISOString(),
    }];
    const at = new Date().toISOString();
    row.toolUse = [{
      tool: kind === "ios" ? "ios-simulator" : "android-emulator",
      machineKey: "mk_studio_mac",
      machineName: "Studio Mac",
      machinePlatform: "darwin",
      since: at,
      lastUsedAt: at,
      held: false,
    }];
    notifyBrowserMockSessionsChanged(row.id);
  }, 3_000);
})();

/**
 * `?mockCloudLaneMachine=1` (with `?mockCloud=plus`): an ADE Cloud lane
 * computer paired like any machine, under its generated internal name, so the
 * surfaces that list machines can show "ADE Cloud" instead.
 */
// Read once: the app routes away from the first URL and drops its query.
const BROWSER_MOCK_CLOUD_LANE_MACHINE = browserMockFlag("mockCloudLaneMachine");
const MOCK_CLOUD_LANE_ORIGIN = "git@github.com:acme-labs/browser-preview.git";

/** The lane and chat the cloud computer of `?mockCloudLaneMachine=1` reports. */
function mockCloudLaneRows(): { lanes: any[]; sessions: any[] } {
  const base = MOCK_LANES.find((lane) => lane.laneType === "primary") ?? MOCK_LANES[0];
  const lane = { ...base, id: "cloud-lane-checkout", name: "checkout-redesign", branchRef: "checkout-redesign", laneType: "worktree", parentLaneId: base?.id ?? null, worktreePath: "/home/ade/work/browser-preview/.ade/worktrees/checkout-redesign" };
  const template = MOCK_SESSIONS.find((row) => row.id === "mock-session-codex-1");
  const session = template
    ? { ...template, id: "cloud-chat-1", chatSessionId: "cloud-chat-1", laneId: lane.id, laneName: lane.name, title: "Checkout redesign", status: "running", runtimeState: "idle", endedAt: null, currentTurnStartedAt: null }
    : null;
  return { lanes: [lane], sessions: session ? [session] : [] };
}

/** A read addressed to the `?mockCloudLaneMachine=1` lane computer (its pin), not to this machine. */
function isMockCloudLaneBinding(binding: any): boolean {
  return BROWSER_MOCK_CLOUD_LANE_MACHINE && binding?.kind === "remote" && binding.targetId === "mock-cloud-lane";
}

function mockCloudLaneTargets(): any[] {
  if (!BROWSER_MOCK_CLOUD_LANE_MACHINE) return [];
  const target = (id: string, name: string, hostname: string) => ({
    id,
    name,
    hostname,
    transport: "paired",
    pairedMachine: { hostIdentity: `mock-cloud-${hostname}`, machineKey: `mock-${hostname}` },
    sshUser: null,
    port: null,
    sshKeyPath: null,
    lastSeenArch: "linux-x64",
    runtimeBinaryVersion: "0.0.0-browser",
    lastConnectedAt: Date.now(),
  });
  // One computer under an instance-derived name, one under a prompt-derived name (the lanes' computers of `?mockCloud=plus`).
  return [
    target("mock-cloud-lane", "ade-cloud-0t1p52vfqe", "k3j9x0a1"),
    target("mock-cloud-lane-2", `Live Test ${BRAND.CLOUD_NAME} Keep`, "m2q8w1b2"),
  ];
}

/** A chat the demo's New Chat page starts: a real row in the session list, so the app opens it. */
function createBrowserMockDemoChat(args: any): any {
  const lane = MOCK_LANES.find((row) => row.id === args.laneId) ?? MOCK_LANES.find((row) => row.laneType === "primary") ?? MOCK_LANES[0];
  const id = `demo-chat-${Date.now().toString(36)}`;
  const at = new Date().toISOString();
  const provider = String(args.provider ?? "claude");
  const model = String(args.model ?? "claude-opus-5-5");
  const modelId = String(args.modelId ?? args.model ?? "anthropic/claude-opus-5-5");
  MOCK_SESSIONS.unshift({
    id,
    chatSessionId: id,
    laneId: lane?.id ?? "",
    laneName: lane?.name ?? "",
    laneType: lane?.laneType ?? null,
    ptyId: null,
    tracked: true,
    pinned: false,
    manuallyNamed: false,
    goal: null,
    toolType: `${provider}-chat`,
    title: args.title ?? "New chat",
    status: "completed",
    runtimeState: "exited",
    startedAt: at,
    endedAt: at,
    archivedAt: null,
    exitCode: null,
    transcriptPath: `.ade/transcripts/${id}.chat.jsonl`,
    lastOutputPreview: null,
    summary: null,
    resumeMetadata: { provider, model, modelId, reasoningEffort: args.reasoningEffort ?? "medium", permissionMode: args.permissionMode ?? "full-auto" },
  });
  return {
    id,
    laneId: lane?.id ?? "",
    provider,
    model,
    modelId,
    reasoningEffort: args.reasoningEffort ?? "medium",
    permissionMode: args.permissionMode ?? "full-auto",
    status: "idle",
    createdAt: at,
    lastActivityAt: at,
  };
}

/** Names a new demo chat after its first message, as ADE's title step would. */
function titleBrowserMockDemoChat(sessionId: string, text: string): void {
  const row = MOCK_SESSIONS.find((entry) => entry.id === sessionId);
  if (!row || (row.title && row.title !== "New chat")) return;
  const plain = text
    .replace(/@\w+:[^\s,.]+(\?[^\s,]*)?/g, "")
    .replace(/^\s*use\s+/i, "")
    .replace(/^[\s,]*(to\s+)?/i, "")
    .trim();
  const first = plain.split(/[,.;]/)[0]?.trim() ?? "";
  row.title = first ? first.charAt(0).toUpperCase() + first.slice(1) : "New chat";
  row.goal = row.title;
}

/** A subagent's own chat, started by a prepared reply: a session row under the lead's chat. */
function startBrowserMockDemoChild(child: DemoChildChat): void {
  if (MOCK_SESSIONS.some((row) => row.id === child.sessionId)) return;
  const parent = MOCK_SESSIONS.find((row) => row.id === child.parentSessionId);
  const at = new Date().toISOString();
  MOCK_SESSIONS.push({
    ...(parent ?? {}),
    id: child.sessionId,
    chatSessionId: child.sessionId,
    title: child.title,
    goal: child.title,
    manuallyNamed: true,
    pinned: false,
    toolType: `${child.provider}-chat`,
    status: "running",
    runtimeState: "running",
    startedAt: at,
    endedAt: null,
    transcriptPath: `.ade/transcripts/${child.sessionId}.chat.jsonl`,
    lastOutputPreview: null,
    summary: null,
    resumeMetadata: { provider: child.provider, model: child.model, modelId: child.modelId, reasoningEffort: "high", permissionMode: "full-auto" },
    orchestrationParentSessionId: child.parentSessionId,
    spawnKind: "subagent",
  });
  notifyBrowserMockSessionsChanged(child.sessionId, "created");
}

function finishBrowserMockDemoChild(sessionId: string): void {
  const row = MOCK_SESSIONS.find((entry) => entry.id === sessionId);
  if (!row) return;
  row.status = "completed";
  row.runtimeState = "exited";
  row.endedAt = new Date().toISOString();
  notifyBrowserMockSessionsChanged(sessionId);
}

function setBrowserMockThreadComments(sessionId: string, comments: ChatThreadComment[]): void {
  browserMockThreadComments.set(sessionId, comments);
  emitBrowserMockChatEvent(sessionId, { type: "session_meta_updated", threadComments: comments });
}

function latestMockDoneEvent(events: any[]): any | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]?.event;
    if (event?.type === "done") return event;
  }
  return null;
}

function fallbackMockModelForProvider(
  provider: "claude" | "codex" | "cursor" | "droid" | "muse" | "opencode",
): string {
  if (provider === "claude") return "sonnet";
  if (provider === "codex") return DEFAULT_BROWSER_MOCK_CODEX_MODEL;
  if (provider === "cursor") return "auto";
  if (provider === "droid") return "claude-opus-4-6";
  if (provider === "muse") return "muse-spark-1.3";
  return "opencode/mock";
}

function fallbackMockModelIdForProvider(
  provider: "claude" | "codex" | "cursor" | "droid" | "muse" | "opencode",
): string {
  if (provider === "claude") return DEFAULT_BROWSER_MOCK_CLAUDE_MODEL;
  if (provider === "codex") return DEFAULT_BROWSER_MOCK_CODEX_MODEL;
  if (provider === "cursor") return "cursor/auto";
  if (provider === "droid") return "droid/claude-opus-4-6";
  if (provider === "muse") return "muse/muse-spark-1.3";
  return "opencode/mock";
}

/**
 * Fallback chains for the preview (`shared/chatFallbackChain.ts`). The Claude
 * chat moved down to step 2 of 3 and goes back at its reset; the Codex chat
 * has a chain it has not used. `?mockUsageLimit` instead leaves the Claude
 * chat paused at a usage limit with no chain, for the pause chip's offer.
 */
const MOCK_FALLBACK_CHAINS = new Map<string, { chain: any; state: any }>();
function seedMockFallbackChains(): void {
  const updatedAt = new Date().toISOString();
  if (!browserMockFlag("mockUsageLimit")) {
    MOCK_FALLBACK_CHAINS.set("mock-session-claude-1", {
      chain: {
        steps: [
          { modelId: DEFAULT_BROWSER_MOCK_CODEX_MODEL, provider: "codex", reasoningEffort: "high" },
          { modelId: DEFAULT_BROWSER_MOCK_CLAUDE_MODEL, provider: "claude", account: { kind: "most_room" } },
          { modelId: "cursor/auto", provider: "cursor" },
        ],
        end: "wait",
        returnWhenReset: true,
        updatedAt,
      },
      state: {
        stepIndex: 1,
        origin: {
          provider: "claude",
          modelId: "anthropic/claude-opus-5",
          model: "claude-opus-5",
          reasoningEffort: null,
          instanceId: "claude",
          label: fallbackModelLabel("claude", "anthropic/claude-opus-5"),
        },
        returnAt: new Date(Date.now() + 2 * 60 * 60_000).toISOString(),
        limited: [
          { provider: "claude", instanceId: "claude", until: new Date(Date.now() + 2 * 60 * 60_000).toISOString(), resetKnown: true },
          { provider: "codex", instanceId: "codex", until: new Date(Date.now() + 40 * 60_000).toISOString(), resetKnown: true },
        ],
        lastMove: null,
        pendingMove: null,
      },
    });
  }
  MOCK_FALLBACK_CHAINS.set("mock-session-codex-1", {
    chain: {
      steps: [
        { modelId: DEFAULT_BROWSER_MOCK_CLAUDE_MODEL, provider: "claude", account: { kind: "account", instanceId: "claude-work" }, accountLabel: "jo.martin@example.com" },
        { modelId: "cursor/auto", provider: "cursor" },
        // A step brought from another machine whose account is not on this one.
        { modelId: "anthropic/claude-haiku-5-5", provider: "claude", account: { kind: "account", instanceId: "missing:sam@old-laptop.dev" }, accountLabel: "sam@old-laptop.dev" },
      ],
      end: "stop",
      returnWhenReset: false,
      updatedAt,
    },
    state: null,
  });
}
seedMockFallbackChains();

function mockFallbackChainView(sessionId: string, notes: string[] = []): any {
  const session = MOCK_SESSIONS.find((row) => row.id === sessionId);
  const summary = mockAgentChatSummaryFromSession(session);
  const stored = MOCK_FALLBACK_CHAINS.get(sessionId);
  return {
    sessionId,
    provider: summary?.provider ?? "claude",
    modelId: summary?.modelId ?? null,
    fallbackChain: stored?.chain ?? null,
    fallbackChainState: stored?.state ?? null,
    supported: true,
    canFallFromCurrent: providerReportsUsageLimit(summary?.provider),
    limitedNow: (() => {
      const limit = mockUsageLimitResume(sessionId);
      return limit ? { resetAt: limit.resetAt } : null;
    })(),
    notes,
  };
}

function setMockFallbackChain(args: any = {}): any {
  const sessionId = String(args?.sessionId ?? "");
  if (!args?.chain) {
    MOCK_FALLBACK_CHAINS.delete(sessionId);
    return mockFallbackChainView(sessionId);
  }
  const notes: string[] = [];
  const rawSteps: any[] = Array.isArray(args.chain.steps) ? args.chain.steps : [];
  const steps = rawSteps.map((step, index) => {
    const descriptor = getModelById(String(step?.modelId ?? ""));
    if (!descriptor) throw new Error(`Step ${index + 1}: unknown model '${String(step?.modelId ?? "")}'.`);
    const provider = resolveProviderGroupForModel(descriptor);
    if (typeof step?.account?.instanceId === "string" && step.account.instanceId.startsWith("missing:")) {
      throw new Error(`Step ${index + 1}: that account is not signed in on this computer. Pick another account.`);
    }
    if (!providerReportsUsageLimit(provider) && index < rawSteps.length - 1) {
      notes.push(`${fallbackModelLabel(provider, descriptor.id)} reports no usage limit to ${BRAND.NAME}, so the chain cannot fall past step ${index + 1} at a usage limit.`);
    }
    return {
      modelId: descriptor.id,
      provider,
      ...(step?.reasoningEffort ? { reasoningEffort: step.reasoningEffort } : {}),
      ...(step?.account && typeof step.account === "object" ? { account: step.account } : {}),
    };
  });
  MOCK_FALLBACK_CHAINS.set(sessionId, {
    chain: {
      steps,
      end: args.chain.end === "stop" ? "stop" : "wait",
      returnWhenReset: args.chain.returnWhenReset === true,
      updatedAt: new Date().toISOString(),
    },
    state: null,
  });
  return mockFallbackChainView(sessionId, notes);
}

/** Fixed on the first read, so the pause chip counts down to one reset. */
let mockUsageLimitResetAt: string | null = null;

function mockUsageLimitResume(sessionId: string): any | null {
  if (!browserMockFlag("mockUsageLimit") || sessionId !== "mock-session-claude-1") return null;
  const resetAt = (mockUsageLimitResetAt ??= new Date(Date.now() + 2 * 60 * 60_000).toISOString());
  return {
    state: "armed",
    provider: "claude",
    fireAt: resetAt,
    resetAt,
    scheduleId: `auto-resume:${sessionId}`,
    attempts: 1,
    providerDetail: null,
    turnId: null,
    updatedAt: new Date().toISOString(),
  };
}

function mockAgentChatSummaryFromSession(session: any): any | null {
  if (!session || !isMockChatToolType(session.toolType)) return null;
  const provider = inferMockChatProvider(session);
  const events = getMockChatTranscriptEvents(String(session.id));
  const done = latestMockDoneEvent(events);
  const modelId = String(
    session.resumeMetadata?.modelId ??
      session.resumeMetadata?.launch?.modelId ??
      done?.modelId ??
      fallbackMockModelIdForProvider(provider),
  );
  const model = String(
    session.resumeMetadata?.model ??
      session.resumeMetadata?.launch?.model ??
      done?.model ??
      fallbackMockModelForProvider(provider),
  );
  const endedAt = session.endedAt ?? null;
  const lastActivityAt =
    session.lastActivityAt ?? session.endedAt ?? session.startedAt ?? now;
  const status = session.status === "running" ? "idle" : "ended";
  return {
    sessionId: String(session.id),
    laneId: String(session.laneId ?? ""),
    provider,
    model,
    modelId,
    sessionProfile: session.resumeMetadata?.sessionProfile ?? "workflow",
    title: session.title ?? null,
    goal: session.goal ?? null,
    reasoningEffort: session.resumeMetadata?.reasoningEffort ?? null,
    fastMode: (session.resumeMetadata?.fastMode ?? session.resumeMetadata?.codexFastMode) === true,
    executionMode: session.resumeMetadata?.executionMode ?? null,
    permissionMode: session.resumeMetadata?.permissionMode ?? null,
    interactionMode: session.resumeMetadata?.interactionMode ?? null,
    claudePermissionMode:
      session.resumeMetadata?.claudePermissionMode ?? undefined,
    codexApprovalPolicy:
      session.resumeMetadata?.codexApprovalPolicy ?? undefined,
    codexSandbox: session.resumeMetadata?.codexSandbox ?? undefined,
    codexConfigSource: session.resumeMetadata?.codexConfigSource ?? undefined,
    opencodePermissionMode:
      session.resumeMetadata?.opencodePermissionMode ?? undefined,
    droidPermissionMode:
      session.resumeMetadata?.droidPermissionMode ?? undefined,
    musePermissionMode:
      session.resumeMetadata?.musePermissionMode ?? undefined,
    instanceId: session.resumeMetadata?.instanceId ?? undefined,
    presetId: session.resumeMetadata?.presetId ?? undefined,
    credentialId: session.resumeMetadata?.credentialId ?? undefined,
    cursorModeSnapshot: session.resumeMetadata?.cursorModeSnapshot ?? undefined,
    cursorModeId: session.resumeMetadata?.cursorModeId ?? null,
    cursorConfigValues: session.resumeMetadata?.cursorConfigValues ?? null,
    identityKey: session.resumeMetadata?.identityKey ?? undefined,
    surface: session.resumeMetadata?.surface ?? "work",
    automationId: session.resumeMetadata?.automationId ?? null,
    automationRunId: session.resumeMetadata?.automationRunId ?? null,
    capabilityMode: session.resumeMetadata?.capabilityMode ?? null,
    completion: session.resumeMetadata?.completion ?? null,
    status,
    idleSinceAt: status === "idle" ? lastActivityAt : null,
    startedAt: session.startedAt ?? now,
    endedAt,
    archivedAt: session.archivedAt ?? null,
    lastActivityAt,
    lastOutputPreview: session.lastOutputPreview ?? null,
    summary: session.summary ?? null,
    threadId: session.resumeMetadata?.threadId ?? undefined,
    requestedCwd: session.resumeMetadata?.requestedCwd ?? null,
    orchestrationParentSessionId: session.orchestrationParentSessionId ?? undefined,
    spawnKind: session.spawnKind ?? undefined,
    fallbackChain: MOCK_FALLBACK_CHAINS.get(String(session.id))?.chain ?? null,
    fallbackChainState: MOCK_FALLBACK_CHAINS.get(String(session.id))?.state ?? null,
    usageLimitResume: mockUsageLimitResume(String(session.id)),
  };
}

function listMockAgentChatSummaries(args: any = {}): any[] {
  let rows = MOCK_SESSIONS.map(mockAgentChatSummaryFromSession).filter(
    (session): session is any => Boolean(session),
  );
  if (typeof args?.laneId === "string" && args.laneId.trim()) {
    rows = rows.filter((session) => session.laneId === args.laneId.trim());
  }
  if (!args?.includeAutomation) {
    rows = rows.filter((session) => (session.surface ?? "work") === "work");
  }
  return rows;
}

/**
 * Settings → Deleted & Archived → Recently deleted in the preview: a few chats
 * deleted on their own or with their lane, newest first. Reopen and Remove
 * take them off the list, like the brain does.
 */
const mockDeletedChatHoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
let MOCK_DELETED_CHATS: Array<{
  id: string;
  title: string | null;
  provider: string;
  sourceProvider: "claude" | "codex" | "opencode";
  modelId: string | null;
  laneId: string | null;
  laneName: string | null;
  laneColor: string | null;
  laneExists: boolean;
  createdAt: string | null;
  lastActiveAt: string | null;
  deletedAt: string;
  withLane?: boolean;
}> = [
  // These two went with the deleted "Thread Sharing Links" lane.
  {
    id: "deleted-chat-tsl-links",
    title: "Share a thread as a link",
    provider: "claude",
    sourceProvider: "claude",
    modelId: DEFAULT_BROWSER_MOCK_CLAUDE_MODEL,
    laneId: "lane-tsl",
    laneName: "Thread Sharing Links",
    laneColor: "#a78bfa",
    laneExists: false,
    createdAt: mockDeletedChatHoursAgo(6),
    lastActiveAt: mockDeletedChatHoursAgo(0.5),
    deletedAt: mockDeletedChatHoursAgo(0.24),
    withLane: true,
  },
  {
    id: "deleted-chat-tsl-review",
    title: "Review the share page copy",
    provider: "codex",
    sourceProvider: "codex",
    modelId: DEFAULT_BROWSER_MOCK_CODEX_MODEL,
    laneId: "lane-tsl",
    laneName: "Thread Sharing Links",
    laneColor: "#a78bfa",
    laneExists: false,
    createdAt: mockDeletedChatHoursAgo(5),
    lastActiveAt: mockDeletedChatHoursAgo(1),
    deletedAt: mockDeletedChatHoursAgo(0.24),
    withLane: true,
  },
  {
    id: "deleted-chat-onboarding",
    title: "Tighten the onboarding copy",
    provider: "claude",
    sourceProvider: "claude",
    modelId: DEFAULT_BROWSER_MOCK_CLAUDE_MODEL,
    laneId: "lane-auth",
    laneName: "feature/auth-flow",
    laneColor: "#60a5fa",
    laneExists: true,
    createdAt: mockDeletedChatHoursAgo(30),
    lastActiveAt: mockDeletedChatHoursAgo(26),
    deletedAt: mockDeletedChatHoursAgo(3),
  },
  {
    id: "deleted-chat-flaky-test",
    title: "Why is the sync test flaky?",
    provider: "codex",
    sourceProvider: "codex",
    modelId: DEFAULT_BROWSER_MOCK_CODEX_MODEL,
    laneId: "lane-dashboard",
    laneName: "feature/dashboard-v2",
    laneColor: "#f59e0b",
    laneExists: true,
    createdAt: mockDeletedChatHoursAgo(80),
    lastActiveAt: mockDeletedChatHoursAgo(75),
    deletedAt: mockDeletedChatHoursAgo(28),
  },
  {
    id: "deleted-chat-old-spike",
    title: "Spike: stream diffs over the relay",
    provider: "claude",
    sourceProvider: "claude",
    modelId: DEFAULT_BROWSER_MOCK_CLAUDE_MODEL,
    laneId: "lane-old-spike",
    laneName: "old-spike",
    laneColor: "#f472b6",
    laneExists: false,
    createdAt: mockDeletedChatHoursAgo(24 * 12),
    lastActiveAt: mockDeletedChatHoursAgo(24 * 11),
    deletedAt: mockDeletedChatHoursAgo(24 * 4),
  },
  {
    id: "deleted-chat-untitled",
    title: null,
    provider: "opencode",
    sourceProvider: "opencode",
    modelId: "opencode/mock",
    laneId: null,
    laneName: null,
    laneColor: null,
    laneExists: false,
    createdAt: mockDeletedChatHoursAgo(24 * 9),
    lastActiveAt: mockDeletedChatHoursAgo(24 * 9),
    deletedAt: mockDeletedChatHoursAgo(24 * 8),
  },
];

function listMockDeletedChats(args: { query?: string | null } = {}) {
  const query = (args?.query ?? "").trim().toLowerCase();
  const chats = query
    ? MOCK_DELETED_CHATS.filter((chat) => `${chat.title ?? ""} ${chat.laneName ?? ""}`.toLowerCase().includes(query))
    : MOCK_DELETED_CHATS;
  return { chats: chats.map((chat) => ({ ...chat })) };
}

function mockDeletedChatDetail(args: { id: string }) {
  const chat = MOCK_DELETED_CHATS.find((entry) => entry.id === args?.id);
  if (!chat) throw new Error("That chat is no longer in Recently deleted.");
  const at = (offsetMinutes: number) => Date.parse(chat.lastActiveAt ?? chat.deletedAt) - offsetMinutes * 60_000;
  return {
    provider: chat.sourceProvider,
    id: chat.id,
    cwd: null,
    title: chat.title,
    model: chat.modelId,
    createdAt: chat.createdAt ? Date.parse(chat.createdAt) : null,
    updatedAt: chat.lastActiveAt ? Date.parse(chat.lastActiveAt) : null,
    messageCount: 2,
    messages: [
      { role: "user" as const, text: chat.title ?? "Pick up where we left off.", at: at(4) },
      { role: "assistant" as const, text: "Here is what I found, and the change I would make next.", at: at(2) },
    ],
    sourcePath: null,
    watchable: false,
    events: null,
    hasOlder: false,
    olderCursor: null,
  };
}

function reopenMockDeletedChat(args: { id: string; laneId?: string | null }) {
  const chat = MOCK_DELETED_CHATS.find((entry) => entry.id === args?.id);
  if (!chat) throw new Error("That chat is no longer in Recently deleted.");
  const laneId = args.laneId ?? (chat.laneExists ? chat.laneId : null);
  if (!laneId) throw new Error("Pick a lane to reopen this chat in.");
  MOCK_DELETED_CHATS = MOCK_DELETED_CHATS.filter((entry) => entry.id !== chat.id);
  const template = listMockAgentChatSummaries()[0] ?? {};
  return {
    chatSessionId: chat.id,
    laneId,
    mode: laneId === chat.laneId ? ("continue" as const) : ("copy" as const),
    chatSummary: { ...template, sessionId: chat.id, laneId, title: chat.title, provider: chat.provider, modelId: chat.modelId },
  };
}

function removeMockDeletedChats(args: { ids: string[] }) {
  const ids = new Set(args?.ids ?? []);
  const before = MOCK_DELETED_CHATS.length;
  MOCK_DELETED_CHATS = MOCK_DELETED_CHATS.filter((entry) => !ids.has(entry.id));
  return { removed: before - MOCK_DELETED_CHATS.length };
}

/**
 * Returns a fresh snapshot object on every call to avoid shared-state leakage.
 * Annotated (rather than `any`) so the mock's wire shape is compiler-checked
 * against the real emitters — that is what catches a dropped `adoptableAttached`.
 */
function makeLaneSnapshot(lane: LaneSummary): LaneListSnapshot {
  const runtimeBucket =
    lane.id === "lane-auth" || lane.id === "lane-checkout"
      ? "running"
      : lane.id === "lane-dashboard" || lane.id === "lane-api"
        ? "awaiting-input"
        : lane.id === "lane-perf"
          ? "ended"
          : "none";
  return {
    lane: { ...lane },
      runtime: {
        bucket: runtimeBucket,
        runningCount: runtimeBucket === "running" ? 1 : 0,
        awaitingInputCount: runtimeBucket === "awaiting-input" ? 1 : 0,
        pendingInputCount: runtimeBucket === "awaiting-input" ? 1 : 0,
        endedCount: runtimeBucket === "ended" ? 1 : 0,
        sessionCount: runtimeBucket === "none" ? 0 : 1,
      },
    conflictStatus:
      lane.id === "lane-dashboard" || lane.id === "lane-search"
        ? {
            laneId: lane.id,
            status: "conflict-active",
            overlappingFileCount: 2,
            peerConflictCount: 2,
            lastPredictedAt: now,
          }
        : null,
    stateSnapshot: null,
    // Mirrors the real snapshot builders: always false, never computed. The
    // field is deliberately REQUIRED on `LaneListSnapshot` even though no
    // TypeScript surface reads it — shipped iOS builds decode it as a
    // non-optional Bool, so every emitter (this preview included) must keep
    // sending the key, and requiredness is what makes the compiler say so.
    adoptableAttached: false,
  };
}

// ── Helper for PrWithConflicts ────────────────────────────────
function makePr(
  id: string,
  laneId: string,
  num: number,
  title: string,
  opts: Partial<any> = {},
): any {
  return {
    id,
    laneId,
    projectId: "browser-mock",
    repoOwner: "acme",
    repoName: "ade",
    githubPrNumber: num,
    githubUrl: `https://github.com/acme/ade/pull/${num}`,
    githubNodeId: id.toUpperCase(),
    title,
    state: "open",
    baseBranch: "main",
    headBranch:
      MOCK_LANES.find((l: any) => l.id === laneId)?.branchRef?.replace(
        "refs/heads/",
        "",
      ) ?? laneId,
    checksStatus: "passing",
    reviewStatus: "none",
    additions: 100,
    deletions: 20,
    lastSyncedAt: now,
    createdAt: yesterday,
    updatedAt: now,
    conflictAnalysis: null,
    ...opts,
  };
}

// ── Normal PRs (5 varied states) ──────────────────────────────
const NORMAL_PRS: any[] = [
  makePr("pr-1", "lane-auth", 142, "Add OAuth2 login flow with PKCE", {
    state: "open",
    checksStatus: "passing",
    reviewStatus: "approved",
    additions: 847,
    deletions: 123,
    createdAt: yesterday,
    conflictAnalysis: {
      prId: "pr-1",
      laneId: "lane-auth",
      riskLevel: "low",
      overlapCount: 0,
      conflictPredicted: false,
      peerConflicts: [],
      analyzedAt: now,
    },
  }),
  makePr(
    "pr-2",
    "lane-dashboard",
    145,
    "Dashboard v2 — metric cards & chart widgets",
    {
      state: "open",
      checksStatus: "failing",
      reviewStatus: "changes_requested",
      additions: 1562,
      deletions: 340,
      createdAt: twoDaysAgo,
      conflictAnalysis: {
        prId: "pr-2",
        laneId: "lane-dashboard",
        riskLevel: "medium",
        overlapCount: 3,
        conflictPredicted: true,
        peerConflicts: [
          {
            peerId: "pr-3",
            peerName: "Refactor REST endpoints",
            riskLevel: "medium",
            overlapFiles: ["src/lib/metrics.ts"],
          },
        ],
        analyzedAt: now,
      },
    },
  ),
  makePr(
    "pr-3",
    "lane-api",
    148,
    "Refactor REST endpoints to use Zod schemas",
    {
      state: "draft",
      checksStatus: "pending",
      reviewStatus: "requested",
      additions: 2100,
      deletions: 980,
      createdAt: yesterday,
      conflictAnalysis: null,
    },
  ),
  makePr("pr-4", "lane-perf", 151, "Fix N+1 query in session list endpoint", {
    state: "open",
    checksStatus: "passing",
    reviewStatus: "approved",
    additions: 45,
    deletions: 12,
    createdAt: oneHourAgo,
    conflictAnalysis: {
      prId: "pr-4",
      laneId: "lane-perf",
      riskLevel: "low",
      overlapCount: 0,
      conflictPredicted: false,
      peerConflicts: [],
      analyzedAt: now,
    },
  }),
  makePr(
    "pr-5",
    "lane-onboard",
    153,
    "Onboarding wizard with step-by-step project setup",
    {
      // ADE-135 fixture: the only PR here whose CI never ran. Three
      // third-party apps reported success (see MOCK_CHECKS_BY_PR["pr-5"]) and
      // GitHub Actions registered nothing, which is exactly the shape that
      // used to render "CI passed · 3 jobs".
      state: "open",
      checksStatus: "not_run",
      checksReason:
        "3 checks reported, none from a CI provider. CI has not run on this commit.",
      checksMissingRequired: ["ci / build"],
      reviewStatus: "none",
      additions: 620,
      deletions: 80,
      createdAt: now,
      conflictAnalysis: {
        prId: "pr-5",
        laneId: "lane-onboard",
        riskLevel: "high",
        overlapCount: 5,
        conflictPredicted: true,
        peerConflicts: [],
        analyzedAt: now,
      },
    },
  ),
];

/**
 * The exported snapshot only carries PRs of lanes that are long gone, so the
 * Lanes dashboard would never show a live PR. Three live lanes get stand-in
 * PRs built from their own name and branch: open with failing checks and
 * changes requested (plus one earlier merged PR), a draft with checks
 * running, and an open approved PR with passing checks.
 */
const ADE_DB_SNAPSHOT_PR_LANES = new Set<string>(
  (Array.isArray(ADE_DB_SNAPSHOT?.prs) ? ADE_DB_SNAPSHOT.prs : []).map((pr: any) => String(pr.laneId ?? "")),
);

function mockLiveLanePrs(): any[] {
  const lanes = MOCK_LANES.filter(
    (lane: any) => lane.laneType !== "primary" && !isImportedPrLane(lane),
  ).slice(0, 3);
  const looks = [
    { state: "open", checksStatus: "failing", reviewStatus: "changes_requested", mergeConflicts: true, additions: 412, deletions: 96 },
    { state: "draft", checksStatus: "pending", reviewStatus: "none", mergeConflicts: false, additions: 58, deletions: 12 },
    { state: "open", checksStatus: "passing", reviewStatus: "approved", mergeConflicts: false, additions: 1204, deletions: 377 },
  ];
  const out: any[] = [];
  // The sidebar's Done stand-in lane (see `mockSidebarGroupLanes`) merged.
  const doneLane = MOCK_LANES.find((lane: any) => lane.id === MOCK_SIDEBAR_DONE_LANE_ID);
  if (doneLane) {
    out.push({
      laneId: doneLane.id,
      projectId: MOCK_PROJECT.id ?? "mock-project",
      repoOwner: "acme-labs",
      repoName: "ADE",
      githubNodeId: null,
      baseBranch: "main",
      lastSyncedAt: now,
      id: "mock-sidebar-pr-1227",
      githubPrNumber: 1227,
      githubUrl: "https://github.com/acme-labs/acme-shop/pull/1227",
      title: String(doneLane.name),
      headBranch: String(doneLane.branchRef).replace(/^refs\/heads\//, ""),
      state: "merged",
      checksStatus: "passing",
      reviewStatus: "approved",
      mergeConflicts: false,
      additions: 184,
      deletions: 52,
      createdAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
      updatedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      mergedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
    });
  }
  lanes.forEach((lane: any, index: number) => {
    // A lane whose real PR came with the snapshot keeps that one.
    if (ADE_DB_SNAPSHOT_PR_LANES.has(lane.id)) return;
    const look = looks[index]!;
    const branch = String(lane.branchRef ?? "").replace(/^refs\/heads\//, "");
    const number = 1301 + index;
    const base = {
      laneId: lane.id,
      projectId: MOCK_PROJECT.id ?? "mock-project",
      repoOwner: "acme-labs",
      repoName: "ADE",
      githubNodeId: null,
      baseBranch: "main",
      lastSyncedAt: now,
    };
    out.push({
      ...base,
      id: `mock-live-pr-${number}`,
      githubPrNumber: number,
      githubUrl: `https://github.com/acme-labs/acme-shop/pull/${number}`,
      title: String(lane.name ?? branch),
      headBranch: branch,
      ...look,
      createdAt: new Date(Date.now() - (index + 1) * 26 * 3_600_000).toISOString(),
      updatedAt: new Date(Date.now() - (index + 1) * 40 * 60_000).toISOString(),
      mergedAt: null,
    });
    if (index === 0) {
      out.push({
        ...base,
        id: `mock-live-pr-${number}-earlier`,
        githubPrNumber: 1240,
        githubUrl: "https://github.com/acme-labs/acme-shop/pull/1240",
        title: `${String(lane.name ?? branch)}: first pass`,
        headBranch: `${branch}-v1`,
        state: "merged",
        checksStatus: "passing",
        reviewStatus: "approved",
        mergeConflicts: false,
        additions: 230,
        deletions: 41,
        createdAt: new Date(Date.now() - 9 * 86_400_000).toISOString(),
        updatedAt: new Date(Date.now() - 7 * 86_400_000).toISOString(),
        mergedAt: new Date(Date.now() - 7 * 86_400_000).toISOString(),
      });
    }
  });
  return out;
}

// ── All PRs combined ──────────────────────────────────────────
const ALL_PRS = USE_ADE_DB_SNAPSHOT
  ? [...(Array.isArray(ADE_DB_SNAPSHOT?.prs) ? ADE_DB_SNAPSHOT.prs : []), ...mockLiveLanePrs()]
  : NORMAL_PRS;

function getAdeDbPrSnapshotByGithubCoordinates(args: any): any | null {
  const repoOwner = String(args?.repoOwner ?? "").trim().toLowerCase();
  const repoName = String(args?.repoName ?? "").trim().toLowerCase();
  const githubPrNumber = Number(args?.githubPrNumber);
  if (!repoOwner || !repoName || !Number.isInteger(githubPrNumber) || githubPrNumber <= 0) return null;

  const pr = ALL_PRS.find((candidate: any) =>
    String(candidate.repoOwner ?? "").trim().toLowerCase() === repoOwner
    && String(candidate.repoName ?? "").trim().toLowerCase() === repoName
    && Number(candidate.githubPrNumber) === githubPrNumber,
  );
  return pr ? ADE_DB_PR_SNAPSHOT_BY_ID.get(String(pr.id)) ?? null : null;
}

// ── Per-PR detail data (keyed by prId) ────────────────────────
const MOCK_CHECKS_BY_PR: Record<string, any[]> = {
  "pr-1": [
    {
      name: "CI / Build",
      status: "completed",
      conclusion: "success",
      detailsUrl: "#",
      startedAt: yesterday,
      completedAt: now,
    },
    {
      name: "CI / Lint",
      status: "completed",
      conclusion: "success",
      detailsUrl: "#",
      startedAt: yesterday,
      completedAt: now,
    },
    {
      name: "CI / Unit Tests",
      status: "completed",
      conclusion: "success",
      detailsUrl: "#",
      startedAt: yesterday,
      completedAt: now,
    },
    {
      name: "CI / E2E Tests",
      status: "completed",
      conclusion: "success",
      detailsUrl: "#",
      startedAt: yesterday,
      completedAt: now,
    },
    {
      name: "Deploy Preview",
      status: "completed",
      conclusion: "success",
      detailsUrl: "#",
      startedAt: yesterday,
      completedAt: now,
    },
  ],
  "pr-2": [
    {
      name: "CI / Build",
      status: "completed",
      conclusion: "success",
      detailsUrl: "#",
      startedAt: yesterday,
      completedAt: now,
    },
    {
      name: "CI / Lint",
      status: "completed",
      conclusion: "failure",
      detailsUrl: "#",
      startedAt: yesterday,
      completedAt: now,
    },
    {
      name: "CI / Unit Tests",
      status: "completed",
      conclusion: "failure",
      detailsUrl: "#",
      startedAt: yesterday,
      completedAt: now,
    },
    {
      name: "CI / E2E Tests",
      status: "completed",
      conclusion: "skipped",
      detailsUrl: "#",
      startedAt: yesterday,
      completedAt: now,
    },
  ],
  "pr-3": [
    {
      name: "CI / Build",
      status: "in_progress",
      conclusion: null,
      detailsUrl: "#",
      startedAt: now,
      completedAt: null,
    },
    {
      name: "CI / Lint",
      status: "queued",
      conclusion: null,
      detailsUrl: "#",
      startedAt: null,
      completedAt: null,
    },
    {
      name: "CI / Unit Tests",
      status: "queued",
      conclusion: null,
      detailsUrl: "#",
      startedAt: null,
      completedAt: null,
    },
  ],
  "pr-4": [
    {
      name: "CI / Build",
      status: "completed",
      conclusion: "success",
      detailsUrl: "#",
      startedAt: oneHourAgo,
      completedAt: now,
    },
    {
      name: "CI / Unit Tests",
      status: "completed",
      conclusion: "success",
      detailsUrl: "#",
      startedAt: oneHourAgo,
      completedAt: now,
    },
  ],
  // Three green rows, zero CI: a review bot, a preview deploy, and a comment
  // bot. The rollup calls this "not_run" — the rows are real, the pass is not.
  "pr-5": [
    // Slugs are load-bearing: an ABSENT `appSlug` is treated as CI-eligible
    // (legacy rows carry none), so without them a producer-aware consumer like
    // `groupCheckItems` would file all three under CI and the fixture would
    // stop demonstrating the bug it exists to demonstrate.
    {
      name: "CodeRabbit",
      status: "completed",
      conclusion: "success",
      detailsUrl: "#",
      startedAt: now,
      completedAt: now,
      appSlug: "coderabbitai",
    },
    {
      name: "Vercel — Preview",
      status: "completed",
      conclusion: "success",
      detailsUrl: "#",
      startedAt: now,
      completedAt: now,
      appSlug: "vercel",
    },
    {
      name: "changeset-bot",
      status: "completed",
      conclusion: "success",
      detailsUrl: "#",
      startedAt: now,
      completedAt: now,
      appSlug: "changeset-bot",
    },
  ],
};

const MOCK_REVIEWS_BY_PR: Record<string, any[]> = {
  "pr-1": [
    {
      reviewer: "alice",
      state: "approved",
      body: "LGTM! Clean implementation.",
      submittedAt: now,
    },
    {
      reviewer: "carol",
      state: "commented",
      body: "Nice work overall. Left a few minor suggestions.",
      submittedAt: yesterday,
    },
  ],
  "pr-2": [
    {
      reviewer: "bob",
      state: "changes_requested",
      body: "Please add error handling for the token refresh edge case.",
      submittedAt: now,
    },
    {
      reviewer: "dave",
      state: "changes_requested",
      body: "Dashboard layout breaks on mobile viewports.",
      submittedAt: yesterday,
    },
  ],
  "pr-3": [
    { reviewer: "alice", state: "pending", body: null, submittedAt: null },
  ],
  "pr-4": [
    {
      reviewer: "eve",
      state: "approved",
      body: "Quick fix, looks good.",
      submittedAt: now,
    },
  ],
  "pr-5": [],
};

const MOCK_COMMENTS_BY_PR: Record<string, any[]> = {
  "pr-1": [
    {
      id: "c1",
      author: "alice",
      body: "Have you considered using the `useAuth` hook from our shared lib?",
      source: "review",
      url: null,
      path: "src/hooks/useLogin.ts",
      line: 42,
      createdAt: yesterday,
      updatedAt: null,
    },
    {
      id: "c2",
      author: "ci-bot",
      body: "Coverage report: 94.2% (+1.3%)",
      source: "issue",
      url: null,
      path: null,
      line: null,
      createdAt: now,
      updatedAt: null,
    },
  ],
  "pr-2": [
    {
      id: "c3",
      author: "bob",
      body: "The `metricReducer` doesn't handle negative values.",
      source: "review",
      url: null,
      path: "src/lib/metrics.ts",
      line: 87,
      createdAt: twoDaysAgo,
      updatedAt: null,
    },
    {
      id: "c4",
      author: "dave",
      body: "CSS grid is breaking at <768px — need a media query.",
      source: "review",
      url: null,
      path: "src/styles/dashboard.css",
      line: 15,
      createdAt: yesterday,
      updatedAt: null,
    },
    {
      id: "c5",
      author: "ci-bot",
      body: "Coverage report: 78.1% (-3.4%)",
      source: "issue",
      url: null,
      path: null,
      line: null,
      createdAt: now,
      updatedAt: null,
    },
  ],
  "pr-3": [
    {
      id: "c6",
      author: "alice",
      body: "Should we keep backwards-compat for the old `/api/v1` routes?",
      source: "issue",
      url: null,
      path: null,
      line: null,
      createdAt: yesterday,
      updatedAt: null,
    },
  ],
  "pr-4": [
    {
      id: "c7",
      author: "ci-bot",
      body: "Performance benchmark: p95 latency down from 420ms to 12ms",
      source: "issue",
      url: null,
      path: null,
      line: null,
      createdAt: now,
      updatedAt: null,
    },
  ],
  "pr-5": [],
};

const MOCK_STATUS_BY_PR: Record<string, any> = {
  "pr-1": {
    prId: "pr-1",
    state: "open",
    checksStatus: "passing",
    reviewStatus: "approved",
    isMergeable: true,
    mergeConflicts: false,
    behindBaseBy: 0,
  },
  "pr-2": {
    prId: "pr-2",
    state: "open",
    checksStatus: "failing",
    reviewStatus: "changes_requested",
    isMergeable: false,
    mergeConflicts: true,
    behindBaseBy: 12,
  },
  "pr-3": {
    prId: "pr-3",
    state: "draft",
    checksStatus: "pending",
    reviewStatus: "requested",
    isMergeable: false,
    mergeConflicts: false,
    behindBaseBy: 7,
  },
  "pr-4": {
    prId: "pr-4",
    state: "open",
    checksStatus: "passing",
    reviewStatus: "approved",
    isMergeable: true,
    mergeConflicts: false,
    behindBaseBy: 0,
  },
  "pr-5": {
    prId: "pr-5",
    state: "open",
    checksStatus: "not_run",
    checksReason:
      "3 checks reported, none from a CI provider. CI has not run on this commit.",
    checksMissingRequired: ["ci / build"],
    reviewStatus: "none",
    isMergeable: true,
    mergeConflicts: false,
    behindBaseBy: 3,
  },
};

/**
 * Checks, reviews, merge status and changed files for the stand-in live lane
 * PRs (see `mockLiveLanePrs`), so the Lanes overview's pull request section
 * has something real to show: #1301 failing with conflicts, #1302 a draft
 * with checks still running, #1303 approved and green.
 */
const MOCK_LIVE_PR_FILES: Record<string, any[]> = {};
(function seedMockLivePrDetail() {
  const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const check = (name: string, state: "passed" | "failed" | "running" | "queued" | "skipped", minutes = 4) => ({
    name,
    status: state === "running" ? "in_progress" : state === "queued" ? "queued" : "completed",
    conclusion: state === "passed" ? "success" : state === "failed" ? "failure" : state === "skipped" ? "skipped" : null,
    detailsUrl: null,
    startedAt: state === "queued" ? null : iso(60),
    completedAt: state === "passed" || state === "failed" || state === "skipped" ? iso(60 - minutes) : null,
  });
  const files = (paths: Array<[string, string, number, number]>) =>
    paths.map(([filename, status, additions, deletions]) => ({ filename, status, additions, deletions, patch: null, previousFilename: null }));
  const livePrs = ALL_PRS.filter((pr: any) => String(pr.id ?? "").startsWith("mock-live-pr-") && !String(pr.id).endsWith("-earlier"));
  const looks: Array<{ checks: any[]; reviews: any[]; status: Record<string, unknown>; files: any[] }> = [
    {
      checks: [
        check("ci / typecheck", "passed", 3),
        check("ci / unit (desktop)", "failed", 7),
        check("ci / unit (ios)", "passed", 11),
        check("ci / lint", "passed", 2),
        check("ci / build (macos)", "running"),
      ],
      reviews: [
        { reviewer: "coderabbitai", reviewerAvatarUrl: null, reviewerIsBot: true, state: "commented", body: null, submittedAt: iso(300) },
        { reviewer: "acme-labs", reviewerAvatarUrl: null, state: "changes_requested", body: null, submittedAt: iso(200) },
      ],
      status: { mergeConflicts: true, isMergeable: false, behindBaseBy: 12 },
      files: files([
        ["apps/desktop/src/renderer/components/lanes/LanesPage.tsx", "modified", 212, 88],
        ["apps/desktop/src/renderer/components/lanes/overview/LaneTimeline.tsx", "added", 164, 0],
        ["apps/desktop/src/renderer/components/lanes/overview/laneTimelineModel.ts", "added", 96, 0],
        ["apps/desktop/src/main/services/lanes/laneEventService.ts", "modified", 44, 8],
        ["apps/desktop/src/renderer/components/lanes/LaneStackPane.tsx", "removed", 0, 131],
        ["docs/features/lanes/README.md", "modified", 12, 4],
      ]),
    },
    {
      checks: [
        check("ci / typecheck", "passed", 3),
        check("ci / lint", "passed", 2),
        check("ci / unit (desktop)", "running"),
        check("ci / build (macos)", "queued"),
        check("ci / build (windows)", "queued"),
      ],
      reviews: [],
      status: { mergeConflicts: false, isMergeable: true, behindBaseBy: 0 },
      files: files([
        ["apps/desktop/src/main/services/macDesktop/virtualDisplay.ts", "added", 41, 0],
        ["apps/desktop/src/main/services/macDesktop/displayRegistry.ts", "modified", 12, 9],
        ["apps/ios/ADE/Views/MacDesktop/MacDesktopView.swift", "modified", 5, 3],
      ]),
    },
    {
      checks: [
        "ci / typecheck", "ci / lint", "ci / unit (desktop)", "ci / unit (ios)", "ci / unit (cli)",
        "ci / build (macos)", "ci / build (windows)", "ci / e2e", "CodeRabbit",
      ].map((name, index) => check(name, "passed", 2 + index)),
      reviews: [
        { reviewer: "acme-labs", reviewerAvatarUrl: null, state: "approved", body: null, submittedAt: iso(50) },
      ],
      status: { mergeConflicts: false, isMergeable: true, behindBaseBy: 0 },
      files: files([
        ["apps/desktop/src/main/services/macDesktop/macDesktopSeat.ts", "modified", 388, 120],
        ["apps/desktop/src/main/services/macDesktop/h264Decoder.ts", "renamed", 210, 77],
        ["apps/desktop/src/renderer/components/macDesktop/MacDesktopPane.tsx", "modified", 301, 94],
        ["apps/desktop/src/renderer/components/macDesktop/useMacDesktopStream.ts", "added", 142, 0],
        ["apps/desktop/src/shared/types/macDesktop.ts", "modified", 36, 11],
        ["apps/ade-cli/src/commands/macDesktop.ts", "modified", 58, 21],
        ["apps/desktop/src/main/services/macDesktop/legacyCapture.ts", "removed", 0, 54],
        ["docs/features/mac-desktop/README.md", "modified", 29, 0],
      ]),
    },
  ];
  livePrs.forEach((pr: any, index: number) => {
    const look = looks[index];
    if (!look) return;
    MOCK_CHECKS_BY_PR[pr.id] = look.checks;
    MOCK_REVIEWS_BY_PR[pr.id] = look.reviews;
    MOCK_STATUS_BY_PR[pr.id] = {
      prId: pr.id,
      state: pr.state,
      checksStatus: pr.checksStatus,
      reviewStatus: pr.reviewStatus,
      ...look.status,
    };
    MOCK_LIVE_PR_FILES[pr.id] = look.files;
  });
})();

// ── New lane defaults (one set per account per repo) ─────────
// `let`: a save keeps its result, so the next save and the next read see it.
let MOCK_NEW_LANE_DEFAULTS = {
  defaults: { start: { from: "default", on: "remote" } as any, templateId: null as string | null, branchPattern: "ade/{slug}" },
  scope: { kind: "account-repo", repo: "github.com/acme/app" },
  defaultBranch: "main",
  primaryBranch: "main",
  branchPrefix: "ade/",
  branchUser: "arul-sharma",
  branchNames: {
    everywhere: { branchPattern: "ade/{slug}" } as any,
    computers: [] as Array<{ computer: string; naming: any }>,
    projects: "all" as "all" | "this",
  },
  startProjects: "all" as "all" | "this",
};

// ── Rebase Needs (all urgency categories) ─────────────────────
const BUILTIN_MOCK_REBASE_NEEDS: any[] = [
  // Attention: behind + conflicts predicted
  {
    laneId: "lane-dashboard",
    laneName: "feature/dashboard-v2",
    kind: "behind",
    baseBranch: "main",
    behindBy: 12,
    mergedPr: null,
    conflictPredicted: true,
    conflictingFiles: [
      "src/components/Dashboard.tsx",
      "src/lib/metrics.ts",
      "src/styles/dashboard.css",
    ],
    prId: "pr-2",
  },
  {
    laneId: "lane-i18n",
    laneName: "feature/i18n",
    kind: "behind",
    baseBranch: "main",
    behindBy: 8,
    mergedPr: null,
    conflictPredicted: true,
    conflictingFiles: ["src/i18n/translations.json", "src/App.tsx"],
    prId: null,
  },
  // Clean rebase: behind but no conflicts
  {
    laneId: "lane-api",
    laneName: "feature/api-refactor",
    kind: "built_on_merged",
    baseBranch: "main",
    behindBy: 7,
    mergedPr: { number: 41, title: "Shared API client", headBranch: "feature/api-client" },
    conflictPredicted: false,
    conflictingFiles: [],
    prId: "pr-3",
  },
  {
    laneId: "lane-onboard",
    laneName: "feature/onboarding-wizard",
    kind: "behind",
    baseBranch: "main",
    behindBy: 3,
    mergedPr: null,
    conflictPredicted: false,
    conflictingFiles: [],
    prId: "pr-5",
  },
  // Up to date (behind 0)
  {
    laneId: "lane-auth",
    laneName: "feature/auth-flow",
    kind: "behind",
    baseBranch: "main",
    behindBy: 0,
    mergedPr: null,
    conflictPredicted: false,
    conflictingFiles: [],
    prId: "pr-1",
  },
  {
    laneId: "lane-search",
    laneName: "feature/search-v2",
    kind: "behind",
    baseBranch: "main",
    behindBy: 5,
    mergedPr: null,
    conflictPredicted: false,
    conflictingFiles: [],
    prId: null,
  },
];

const MOCK_REBASE_NEEDS: any[] = USE_ADE_DB_SNAPSHOT
  ? Array.isArray(ADE_DB_SNAPSHOT?.rebaseNeeds)
    ? ADE_DB_SNAPSHOT.rebaseNeeds
    : []
  : BUILTIN_MOCK_REBASE_NEEDS;

function isBotGitHubAuthor(author: unknown): boolean {
  if (typeof author !== "string" || !author.trim()) return false;
  const normalized = author.toLowerCase();
  return (
    normalized.endsWith("[bot]") ||
    normalized.endsWith("-bot") ||
    normalized.includes("dependabot")
  );
}

function normalizeGitHubPrListItem(item: any): any {
  return {
    ...item,
    labels: Array.isArray(item?.labels) ? item.labels : [],
    isBot: typeof item?.isBot === "boolean" ? item.isBot : isBotGitHubAuthor(item?.author),
    commentCount:
      typeof item?.commentCount === "number"
        ? item.commentCount
        : Number(item?.commentCount ?? 0),
    // Merged-view fields. DB-derived snapshots (ADE_DB_SNAPSHOT) predate these, so
    // default them here rather than letting the merged row render `undefined`.
    detached: item?.detached ?? null,
    mergedAt: item?.mergedAt ?? null,
    mergedBy: item?.mergedBy ?? null,
    mergeMethod: item?.mergeMethod ?? null,
    additions: item?.additions ?? null,
    deletions: item?.deletions ?? null,
    commitCount: item?.commitCount ?? null,
    changedFiles: item?.changedFiles ?? null,
  };
}

function normalizeGitHubSnapshot(snapshot: any): any {
  if (!snapshot || typeof snapshot !== "object") return snapshot;
  return {
    ...snapshot,
    stacks: Array.isArray(snapshot.stacks) ? snapshot.stacks : [],
    repoPullRequests: Array.isArray(snapshot.repoPullRequests)
      ? snapshot.repoPullRequests.map(normalizeGitHubPrListItem)
      : [],
    externalPullRequests: Array.isArray(snapshot.externalPullRequests)
      ? snapshot.externalPullRequests.map(normalizeGitHubPrListItem)
      : [],
  };
}

function buildCreateLaneFromPrPreflight(args: any): any {
  const repoOwner = String(args?.repoOwner ?? "mock");
  const repoName = String(args?.repoName ?? "repo");
  const githubPrNumber = Number(args?.githubPrNumber ?? 0);
  const headBranch = args?.headBranch ?? null;
  const title = String(args?.title ?? `PR #${githubPrNumber}`);
  const targetLaneName =
    typeof headBranch === "string" && headBranch.trim()
      ? headBranch.replace(/^[^/]+\//, "")
      : `pr-${githubPrNumber}`;
  return {
    repoOwner,
    repoName,
    githubPrNumber,
    githubUrl: String(
      args?.githubUrl ??
        `https://github.com/${repoOwner}/${repoName}/pull/${githubPrNumber}`,
    ),
    title,
    headBranch,
    headSha: null,
    headRepoOwner: repoOwner,
    headRepoName: repoName,
    remoteBranch: headBranch,
    importBranchRef: headBranch,
    targetLaneName,
    baseBranch: args?.baseBranch ?? "main",
    canCreate: true,
    status: "ready",
    blockingConflict: null,
    blockingConflicts: [],
  };
}

const BUILTIN_MOCK_GITHUB_SNAPSHOT: any = {
  repo: { owner: "acme", name: "ade" },
  viewerLogin: "mock-user",
  syncedAt: now,
  repoPullRequests: [
    ...ALL_PRS.map((pr: any) => {
      return {
        id: pr.id,
        scope: "repo",
        repoOwner: pr.repoOwner,
        repoName: pr.repoName,
        githubPrNumber: pr.githubPrNumber,
        githubUrl: pr.githubUrl,
        title: pr.title,
        state: pr.state === "draft" ? "draft" : pr.state,
        isDraft: pr.state === "draft",
        baseBranch: pr.baseBranch,
        headBranch: pr.headBranch,
        author: "mock-user",
        createdAt: pr.createdAt,
        updatedAt: pr.updatedAt,
        linkedPrId: pr.id,
        linkedLaneId: pr.laneId,
        linkedLaneName:
          MOCK_LANES.find((lane: any) => lane.id === pr.laneId)?.name ??
          pr.laneId,
        adeKind: "single",
      };
    }),
    {
      id: "repo-unmapped-191",
      scope: "repo",
      repoOwner: "acme",
      repoName: "ade",
      githubPrNumber: 191,
      githubUrl: "https://github.com/acme/ade/pull/191",
      title: `Hotfix from GitHub UI with no ${BRAND.NAME} lane`,
      state: "open",
      isDraft: false,
      baseBranch: "main",
      headBranch: "hotfix/github-ui-edit",
      author: "teammate",
      createdAt: oneHourAgo,
      updatedAt: now,
      linkedPrId: null,
      linkedLaneId: null,
      linkedLaneName: null,
      adeKind: null,
    },
    // Merged history, spread across period boundaries so the day/week group headers
    // and their aggregates have something real to render.
    {
      id: "repo-merged-detached-188",
      scope: "repo",
      repoOwner: "acme",
      repoName: "ade",
      githubPrNumber: 188,
      githubUrl: "https://github.com/acme/ade/pull/188",
      title: "Automatic lane naming",
      state: "merged",
      isDraft: false,
      baseBranch: "main",
      headBranch: "ade/auto-lane-naming",
      author: "ada",
      createdAt: new Date(Date.now() - 5 * 86_400_000).toISOString(),
      updatedAt: oneHourAgo,
      mergedAt: oneHourAgo,
      mergedBy: { login: "ada", avatarUrl: null },
      mergeMethod: "squash",
      additions: 412,
      deletions: 88,
      commitCount: 12,
      changedFiles: 9,
      // The lane was deleted after merge — the case that used to render as `unmapped`.
      detached: {
        at: oneHourAgo,
        laneName: "auto-lane-naming",
        laneColor: "#4ADE80",
        chats: 3,
        artifacts: 2,
        checkpoints: 7,
      },
      linkedPrId: null,
      linkedLaneId: null,
      linkedLaneName: null,
      adeKind: null,
    },
    {
      id: "repo-merged-cleanup-187",
      scope: "repo",
      repoOwner: "acme",
      repoName: "ade",
      githubPrNumber: 187,
      githubUrl: "https://github.com/acme/ade/pull/187",
      title: "Web client machine selection",
      state: "merged",
      isDraft: false,
      baseBranch: "main",
      headBranch: "ade/web-machine-selection",
      author: "ada",
      createdAt: new Date(Date.now() - 12 * 86_400_000).toISOString(),
      updatedAt: new Date(Date.now() - 9 * 86_400_000).toISOString(),
      mergedAt: new Date(Date.now() - 9 * 86_400_000).toISOString(),
      mergedBy: { login: "ada", avatarUrl: null },
      mergeMethod: "merge",
      additions: 96,
      deletions: 14,
      commitCount: 4,
      changedFiles: 3,
      linkedPrId: null,
      linkedLaneId: null,
      linkedLaneName: null,
      adeKind: null,
      // The one honest amber left in the merged list: the remote branch still exists.
    },
    {
      id: "repo-closed-unmapped-186",
      scope: "repo",
      repoOwner: "acme",
      repoName: "ade",
      githubPrNumber: 186,
      githubUrl: "https://github.com/acme/ade/pull/186",
      title: "Abandoned spike",
      state: "closed",
      isDraft: false,
      baseBranch: "main",
      headBranch: "spike/abandoned",
      author: "teammate",
      createdAt: new Date(Date.now() - 40 * 86_400_000).toISOString(),
      updatedAt: new Date(Date.now() - 38 * 86_400_000).toISOString(),
      linkedPrId: null,
      linkedLaneId: null,
      linkedLaneName: null,
      adeKind: null,
    },
  ],
  externalPullRequests: [
    {
      id: "external-42",
      scope: "external",
      repoOwner: "acme",
      repoName: "infra",
      githubPrNumber: 42,
      githubUrl: "https://github.com/acme/infra/pull/42",
      title: "Rotate runner credentials for deployment fleet",
      state: "open",
      isDraft: false,
      baseBranch: "main",
      headBranch: "ops/runner-credential-rotation",
      author: "mock-user",
      createdAt: yesterday,
      updatedAt: now,
      linkedPrId: null,
      linkedLaneId: null,
      linkedLaneName: null,
      adeKind: null,
    },
  ],
};

/** A PR's stack membership, the way the host's githubStackStore builds it. */
function mockStackMembership(stack: any, entry: any): any {
  const isOpen = (candidate: any) => candidate.state === "open" && !candidate.mergedAt;
  return {
    id: stack.id,
    number: stack.number,
    size: stack.entries.length,
    position: entry.position,
    baseBranch: stack.baseBranch,
    openThroughHere: isOpen(entry)
      ? stack.entries.filter((candidate: any) => candidate.position <= entry.position && isOpen(candidate)).length
      : 0,
  };
}

// A demo GitHub Stack: #151 sits on #142, so previews can show the stack UI.
{
  const stackPrs = [142, 151];
  const pulls = stackPrs.map((number) =>
    BUILTIN_MOCK_GITHUB_SNAPSHOT.repoPullRequests.find((pull: any) => pull.githubPrNumber === number));
  if (pulls.every(Boolean)) {
    BUILTIN_MOCK_GITHUB_SNAPSHOT.stacks = [{
      id: "mock-stack-7",
      number: 7,
      nodeId: "MOCK_STACK_7",
      repoOwner: "acme",
      repoName: "ade",
      baseBranch: "main",
      open: true,
      createdAt: now,
      syncedAt: now,
      lastError: null,
      entries: pulls.map((pull: any, index: number) => ({
        githubPrNumber: pull.githubPrNumber,
        position: index + 1,
        state: "open",
        isDraft: false,
        mergedAt: null,
        headBranch: pull.headBranch,
        headSha: `mock-sha-${pull.githubPrNumber}`,
      })),
    }];
    const stack = BUILTIN_MOCK_GITHUB_SNAPSHOT.stacks[0];
    pulls.forEach((pull: any, index: number) => {
      pull.stack = mockStackMembership(stack, stack.entries[index]);
    });
  }
}

const MOCK_GITHUB_SNAPSHOT: any = normalizeGitHubSnapshot(
  USE_ADE_DB_SNAPSHOT && ADE_DB_SNAPSHOT?.githubSnapshot
    ? ADE_DB_SNAPSHOT.githubSnapshot
    : BUILTIN_MOCK_GITHUB_SNAPSHOT,
);

// ── GitHub tab filters + assignees (mock) ─────────────────────
// Labels, people and assignees so label/author/assignee filters and the
// Assignees card are demoable without GitHub. Assigning `no-access` fails like
// a missing triage permission; assigning `outsider` is silently dropped like a
// person without repository access; searching the text `ratelimit` answers as a
// rate-limited GitHub search.
const MOCK_FILTER_LABELS = [
  { value: "bug", color: "d73a4a", description: "Something is broken" },
  { value: "enhancement", color: "a2eeef", description: "New feature or request" },
  { value: "needs review", color: "fbca04", description: "Waiting on a reviewer" },
  { value: "size:XS", color: "3cbf00", description: null },
  { value: "size:L", color: "f9d0c4", description: null },
  { value: "🚧 In Progress", color: "5319e7", description: null },
  { value: "docs", color: "0075ca", description: "Documentation" },
];
const MOCK_FILTER_PEOPLE = [
  { value: "mock-user", name: "Mock User", avatarUrl: null },
  { value: "teammate", name: "Team Mate", avatarUrl: null },
  { value: "ada", name: "Ada Lovelace", avatarUrl: null },
  { value: "octo-cat", name: "Octo Cat", avatarUrl: null },
  { value: "release-captain", name: null, avatarUrl: null },
  { value: "no-access", name: "Read-only Rita", avatarUrl: null },
  { value: "outsider", name: "Fork Contributor", avatarUrl: null },
];
const MOCK_PR_ASSIGNEES = new Map<string, Array<{ login: string; avatarUrl: string | null }>>();
/** Who `@me` means: the snapshot's viewer when it knows one. */
const MOCK_VIEWER_LOGIN = String(MOCK_GITHUB_SNAPSHOT?.viewerLogin ?? "mock-user") || "mock-user";
if (!USE_ADE_DB_SNAPSHOT) {
  (MOCK_GITHUB_SNAPSHOT.repoPullRequests ?? []).forEach((row: any, index: number) => {
    if (!Array.isArray(row.labels) || row.labels.length === 0) {
      const picks = [MOCK_FILTER_LABELS[index % MOCK_FILTER_LABELS.length]!, ...(index % 3 === 0 ? [MOCK_FILTER_LABELS[3]!] : [])];
      row.labels = picks.map((label) => ({ name: label.value, color: label.color, description: label.description }));
    }
    if (index % 2 === 0) MOCK_PR_ASSIGNEES.set(String(row.id), [{ login: index % 4 === 0 ? "mock-user" : "teammate", avatarUrl: null }]);
  });
} else {
  // A database snapshot already carries each PR's assignees; without seeding
  // them here the detail card shows people while the assignee filter (and
  // `@none`) acts as if nobody is assigned.
  for (const snapshot of ADE_DB_PR_SNAPSHOTS) {
    const assignees = Array.isArray(snapshot?.detail?.assignees) ? snapshot.detail.assignees : [];
    const people = assignees
      .map((user: any) => ({ login: String(user?.login ?? ""), avatarUrl: user?.avatarUrl ?? null }))
      .filter((user: { login: string }) => user.login.length > 0);
    if (people.length > 0) MOCK_PR_ASSIGNEES.set(String(snapshot.prId), people);
  }
}

function mockPrAssigneeKey(prId: string): string {
  const coords = /^gh:([^/]+)\/([^#]+)#(\d+)$/.exec(prId);
  if (!coords) return prId;
  const row = (MOCK_GITHUB_SNAPSHOT.repoPullRequests ?? []).find((item: any) =>
    String(item.repoOwner).toLowerCase() === coords[1]!.toLowerCase()
    && String(item.repoName).toLowerCase() === coords[2]!.toLowerCase()
    && Number(item.githubPrNumber) === Number(coords[3]));
  return row ? String(row.id) : prId;
}

function withMockAssignees(prId: string, detail: any): any {
  if (!detail) return detail;
  const key = mockPrAssigneeKey(prId);
  return MOCK_PR_ASSIGNEES.has(key) ? { ...detail, assignees: MOCK_PR_ASSIGNEES.get(key) } : detail;
}

async function mockListGitHubFilterOptions(args: any) {
  await new Promise((resolve) => setTimeout(resolve, 250));
  const kind = args?.kind === "author" || args?.kind === "assignee" ? args.kind : "label";
  const query = String(args?.query ?? "").trim().toLowerCase();
  const source: any[] = kind === "label"
    ? MOCK_FILTER_LABELS
    : MOCK_FILTER_PEOPLE.filter((person) => kind === "author" || person.value !== "outsider");
  const options = source.filter((option) => !query
    || option.value.toLowerCase().includes(query)
    || String(option.name ?? option.description ?? "").toLowerCase().includes(query));
  return { kind, query, options, complete: true };
}

async function mockSearchGitHubPrs(args: any) {
  await new Promise((resolve) => setTimeout(resolve, 450));
  const state = args?.state ?? "open";
  const filters = args?.filters ?? { labels: [], author: null, assignee: null };
  const text = String(args?.text ?? "").trim().toLowerCase();
  const query = `repo:acme/ade is:pr ${state === "all" ? "" : `is:${state} `}(mock)`;
  if (text.includes("ratelimit")) {
    return { items: [], totalCount: 0, nextCursor: null, query, error: { kind: "rate_limited", message: "GitHub search is rate limited right now.", retryAt: null } };
  }
  const items = (MOCK_GITHUB_SNAPSHOT.repoPullRequests ?? []).filter((row: any) => {
    const rowState = row.state === "draft" ? "open" : row.state;
    if (state !== "all" && rowState !== state) return false;
    const labelNames = (row.labels ?? []).map((label: any) => String(label.name).toLowerCase());
    if ((filters.labels ?? []).some((label: string) => !labelNames.includes(label.toLowerCase()))) return false;
    const author = String(row.author ?? "").toLowerCase();
    if (filters.author && author !== (filters.author === "@me" ? MOCK_VIEWER_LOGIN.toLowerCase() : String(filters.author).toLowerCase())) return false;
    const assignees = (MOCK_PR_ASSIGNEES.get(String(row.id)) ?? []).map((user) => user.login.toLowerCase());
    if (filters.assignee === "@none" && assignees.length > 0) return false;
    if (filters.assignee && filters.assignee !== "@none"
      && !assignees.includes(filters.assignee === "@me" ? MOCK_VIEWER_LOGIN.toLowerCase() : String(filters.assignee).toLowerCase())) return false;
    return !text || String(row.title ?? "").toLowerCase().includes(text);
  });
  return { items, totalCount: items.length, nextCursor: null, query, error: null };
}

async function mockSetAssignees(args: any) {
  await new Promise((resolve) => setTimeout(resolve, 350));
  const add: string[] = Array.isArray(args?.add) ? args.add : [];
  const remove: string[] = Array.isArray(args?.remove) ? args.remove : [];
  if (add.some((login) => login.toLowerCase() === "no-access")) {
    throw new Error("This GitHub account cannot assign people here. Assigning needs triage access to the repository.");
  }
  const key = mockPrAssigneeKey(String(args?.prId ?? ""));
  const removeKeys = new Set(remove.map((login) => login.toLowerCase()));
  const current = (MOCK_PR_ASSIGNEES.get(key) ?? []).filter((user) => !removeKeys.has(user.login.toLowerCase()));
  const notAssigned = add.filter((login) => login.toLowerCase() === "outsider");
  for (const login of add) {
    if (notAssigned.includes(login) || current.some((user) => user.login.toLowerCase() === login.toLowerCase())) continue;
    current.push({ login, avatarUrl: null });
  }
  MOCK_PR_ASSIGNEES.set(key, current);
  return { assignees: current, notAssigned };
}

const MOCK_JIRA_ACCOUNT = {
  accountId: "mock-jira-user-1",
  displayName: "Morgan Lee",
  avatarUrl: null,
  emailAddress: "morgan@example.com",
};
const MOCK_JIRA_PROJECTS = [
  { id: "10000", key: "ADE", name: "ADE Platform", avatarUrl: null },
  { id: "10001", key: "PAY", name: "Payments", avatarUrl: null },
];
const MOCK_JIRA_ISSUES: any[] = [
  {
    id: "20001", key: "ADE-101", projectKey: "ADE", title: "Keep issue filters when switching lanes",
    status: { id: "3", name: "In Progress", category: "indeterminate" },
    issueType: { id: "10001", name: "Task", iconUrl: null, subtask: false },
    priority: { id: "3", name: "Medium", iconUrl: null }, assignee: MOCK_JIRA_ACCOUNT, reporter: MOCK_JIRA_ACCOUNT,
    labels: ["ui", "issues"], parentKey: null, url: "https://ade.atlassian.net/browse/ADE-101",
    createdAt: "2026-09-10T14:00:00.000Z", updatedAt: "2026-10-14T17:15:00.000Z",
    description: "Keep the selected Jira filters while moving between lanes.", dueDate: null, subtasks: [],
    comments: [{ id: "30001", author: MOCK_JIRA_ACCOUNT, body: "The filter state should survive a lane switch.", createdAt: "2026-10-14T16:00:00.000Z", updatedAt: "2026-10-14T16:00:00.000Z" }],
    commentsCursor: null, totalComments: 1, permissions: { edit: true, comment: true, transition: true, assign: true },
  },
  {
    id: "20002", key: "ADE-102", projectKey: "ADE", title: "Add retry details to Jira rate limits",
    status: { id: "1", name: "To Do", category: "new" },
    issueType: { id: "10000", name: "Bug", iconUrl: null, subtask: false },
    priority: { id: "2", name: "High", iconUrl: null }, assignee: null, reporter: MOCK_JIRA_ACCOUNT,
    labels: ["bug", "api"], parentKey: null, url: "https://ade.atlassian.net/browse/ADE-102",
    createdAt: "2026-10-08T11:30:00.000Z", updatedAt: "2026-10-13T12:20:00.000Z",
    description: "Show the retry time when Jira answers with HTTP 429.", dueDate: null, subtasks: [],
    comments: [], commentsCursor: null, totalComments: 0, permissions: { edit: true, comment: true, transition: true, assign: true },
  },
  {
    id: "20003", key: "PAY-21", projectKey: "PAY", title: "Document payment retry workflow",
    status: { id: "6", name: "Done", category: "done" },
    issueType: { id: "10002", name: "Story", iconUrl: null, subtask: false },
    priority: { id: "4", name: "Low", iconUrl: null }, assignee: MOCK_JIRA_ACCOUNT, reporter: MOCK_JIRA_ACCOUNT,
    labels: ["docs"], parentKey: null, url: "https://ade.atlassian.net/browse/PAY-21",
    createdAt: "2026-08-20T08:15:00.000Z", updatedAt: "2026-10-10T09:10:00.000Z",
    description: "Document the retry states and recovery path.", dueDate: null, subtasks: [],
    comments: [], commentsCursor: null, totalComments: 0, permissions: { edit: true, comment: true, transition: true, assign: true },
  },
];

function browserMockPrSummaryWithStack(pr: any): any {
  const pull = MOCK_GITHUB_SNAPSHOT.repoPullRequests.find(
    (item: any) =>
      item.repoOwner === pr.repoOwner
      && item.repoName === pr.repoName
      && item.githubPrNumber === pr.githubPrNumber,
  );
  return {
    ...pr,
    stack: pull?.stack ?? null,
  };
}

// ═══════════════════════════════════════════════════════════════
// Wire it up
// ═══════════════════════════════════════════════════════════════

/**
 * In Electron, preload already set `window.ade` and must win. In the Vite dev browser
 * we set `__adeBrowserMock` so we can re-run this file on HMR (Vite re-executes the module,
 * but `window.ade` already exists from the first load — a naive `!window.ade` guard would skip
 * the mock and leave a stale, broken stub). Only skip the mock when the real Electron preload
 * is present: a partial `window.ade` from another script would otherwise keep a broken object
 * (missing `sync`, `onboarding`, …).
 */
function shouldInstallBrowserMock(target: Window): boolean {
  const w = target as any;
  return !(
    w.ade &&
    !w.__adeBrowserMock &&
    typeof w.ade.sync?.getStatus === "function"
  );
}

if (typeof window !== "undefined" && shouldInstallBrowserMock(window)) {
  const w = window as any;
  if (w.ade) {
    console.warn(
      "[ADE] Re-applying full window.ade browser mock (e.g. Vite HMR).",
    );
  } else {
    console.warn(
      "[ADE] Running outside Electron — injecting browser mock for window.ade",
    );
  }
  w.__adeBrowserMock = true;
  let mockZoomLevel = 0;
  const vitestRuntime = typeof process !== "undefined" && Boolean(process.env.VITEST);
  if (!vitestRuntime) {
    applyHostedWebZoom(zoomFactorForDisplay(getStoredZoomLevel()));
  }
  const BROWSER_MOCK_LOCAL_DEVICE: any = {
    deviceId: "browser-mock-device",
    siteId: "browser-mock-site",
    // `?mockSameNameMachines`: this computer and two paired ones all named "Studio Mac".
    name: browserMockFlag("mockSameNameMachines") ? "Studio Mac" : "Browser preview",
    platform: "macOS",
    deviceType: "desktop",
    createdAt: now,
    updatedAt: now,
    lastSeenAt: now,
    lastHost: null,
    lastPort: null,
    tailscaleIp: null,
    ipAddresses: ["127.0.0.1"],
    metadata: {},
  };

  const BROWSER_MOCK_SYNC_SNAPSHOT: any = {
    mode: "standalone",
    role: "brain",
    localDevice: BROWSER_MOCK_LOCAL_DEVICE,
    currentBrain: BROWSER_MOCK_LOCAL_DEVICE,
    clusterState: null,
    bootstrapToken: null,
    pairingPin: null,
    pairingPinConfigured: false,
    runtimeName: null,
    pairingConnectInfo: null,
    connectedPeers: [],
    tailnetDiscovery: {
      state: "disabled",
      serviceName: "ade-sync",
      servicePort: 0,
      target: null,
      updatedAt: null,
      error: null,
      stderr: null,
    },
    client: {
      state: "disconnected",
      host: null,
      port: null,
      connectedAt: null,
      lastSeenAt: null,
      latencyMs: null,
      syncLag: null,
      lastRemoteDbVersion: 0,
      brainDeviceId: BROWSER_MOCK_LOCAL_DEVICE.deviceId,
      hostName: "Browser preview",
      error: null,
      message: null,
      savedDraft: null,
    },
    transferReadiness: {
      ready: true,
      blockers: [],
      survivableState: [],
    },
    survivableStateText: "Idle (browser preview)",
    blockingStateText: "",
  };

  const BROWSER_MOCK_PROVIDER_CONNECTION = (
    provider: "claude" | "codex" | "cursor" | "droid" | "muse",
  ) => ({
    provider,
    // Detected-but-not-authed, which is what makes the demo quota fixture below
    // visible without also claiming the preview can *run* these providers:
    // `hasUsableProviderConnection` still reads false, so nothing auth-gated
    // changes, while `hasLocalProviderConnectionSignal` (the Limits surface's
    // question) reads true.
    // The demo signs in every provider except Cursor, whose Cloud surface has no mock.
    authAvailable: BROWSER_MOCK_DEMO && provider !== "cursor",
    runtimeDetected: (BROWSER_MOCK_DEMO && provider !== "cursor") || provider === "claude" || provider === "codex",
    runtimeAvailable: BROWSER_MOCK_DEMO && provider !== "cursor",
    usageAvailable: provider === "claude" || provider === "codex",
    path: null,
    blocker: null,
    lastCheckedAt: now,
    sources: [] as { kind: string }[],
  });

  const BROWSER_MOCK_AI_STATUS: any = {
    mode: "guest",
    availableProviders: {
      claude: {
        binary: {
          present: true,
          source: "path",
          path: "/opt/homebrew/bin/claude",
        },
        auth: {
          ready: false,
          mode: "none",
          detail: null,
        },
      },
      codex: false,
      cursor: false,
      droid: false,
    },
    models: { claude: [], codex: [], cursor: [], droid: [] },
    availableModelIds: [
      "anthropic/claude-sonnet-5",
      "anthropic/claude-haiku-5-5",
      "openai/gpt-5-codex",
    ],
    features: [
      { feature: "narratives", enabled: true },
      { feature: "terminal_summaries", enabled: false },
    ],
    providerConnections: {
      claude: BROWSER_MOCK_PROVIDER_CONNECTION("claude"),
      codex: BROWSER_MOCK_PROVIDER_CONNECTION("codex"),
      cursor: BROWSER_MOCK_PROVIDER_CONNECTION("cursor"),
      droid: BROWSER_MOCK_PROVIDER_CONNECTION("droid"),
      muse: BROWSER_MOCK_PROVIDER_CONNECTION("muse"),
    },
  };

  // The public demo is a signed-in machine with the usual subscriptions, so
  // the model picker lists real models instead of sign-in prompts.
  if (BROWSER_MOCK_DEMO) {
    BROWSER_MOCK_AI_STATUS.mode = "subscription";
    BROWSER_MOCK_AI_STATUS.availableProviders = {
      claude: {
        binary: { present: true, source: "path", path: "/opt/homebrew/bin/claude" },
        auth: { ready: true, mode: "subscription", detail: "Claude Max" },
      },
      codex: true,
      cursor: false,
      droid: true,
      muse: true,
      grok: true,
      copilot: true,
      kimi: true,
      qwen: true,
      devin: true,
    };
    BROWSER_MOCK_AI_STATUS.availableModelIds = [
      "anthropic/claude-opus-5-5",
      "anthropic/claude-sonnet-5-5",
      "anthropic/claude-haiku-5-5",
      "openai/gpt-6-sol",
      "openai/gpt-6-luna",
      "openai/gpt-6.2-sol",
      "openai/gpt-6.2-astra",
      "openai/gpt-6.1-sol",
      "openai/gpt-6-astra",
      "xai/grok-4-6",
      "opencode/opencode-go/deepseek-v4.1-flash",
      "opencode/opencode-go/kimi-k2.7-code",
      "opencode/opencode-go/glm-5.3",
    ];
    // The composer's @ menu lists models from the signed-in CLIs.
    BROWSER_MOCK_AI_STATUS.detectedAuth = [
      { type: "cli-subscription", cli: "claude", authenticated: true },
      { type: "cli-subscription", cli: "codex", authenticated: true },
    ];
  }

  // First-run preview: a realistic mix on "Connect your agents" (Claude and
  // Copilot connected, Codex and Cursor waiting for a sign-in, Droid and Kimi
  // installed but signed out, the rest not set up), so every tile shape shows.
  if (browserMockFirstRun() && !BROWSER_MOCK_DEMO) {
    const connection = (provider: string, state: "connected" | "signed-out" | "missing", extra = {}) => ({
      ...BROWSER_MOCK_PROVIDER_CONNECTION("droid"),
      provider,
      authAvailable: state === "connected",
      runtimeDetected: state !== "missing",
      runtimeAvailable: state === "connected",
      ...extra,
    });
    BROWSER_MOCK_AI_STATUS.availableProviders.claude.auth = { ready: true, mode: "subscription", detail: "Claude Max" };
    BROWSER_MOCK_AI_STATUS.opencodeBinaryInstalled = true;
    BROWSER_MOCK_AI_STATUS.opencodeProviders = [
      { id: "opencode", name: "OpenCode Zen", connected: true, signedIn: false, modelCount: 6 },
    ];
    BROWSER_MOCK_AI_STATUS.providerConnections = {
      claude: connection("claude", "connected", { accountPlan: "Claude Max", accountEmail: "arul@example.com" }),
      codex: connection("codex", "signed-out"),
      cursor: connection("cursor", "missing"),
      droid: connection("droid", "signed-out"),
      copilot: connection("copilot", "connected", { accountEmail: "arul28" }),
      muse: connection("muse", "missing"),
      pi: connection("pi", "missing"),
      qwen: connection("qwen", "missing"),
      kimi: connection("kimi", "signed-out"),
      grok: connection("grok", "missing"),
      devin: connection("devin", "missing"),
      antigravity: connection("antigravity", "missing"),
    };
  }

  // A demo quota fixture, so the Limits surface in the browser preview renders
  // the shape it renders in the app: two providers, several windows, and more
  // than one account pooled across machines.
  const BROWSER_MOCK_NOW_MS = Date.now();
  const browserMockResetAt = (ms: number) => new Date(BROWSER_MOCK_NOW_MS + ms).toISOString();
  // The threshold list, read top to bottom. It was a four-deep nested ternary,
  // which hid which band a delta of exactly -4 lands in.
  const browserMockPacingStatus = (delta: number): string => {
    if (delta > 12) return "far-ahead";
    if (delta > 4) return "ahead";
    if (delta < -12) return "far-behind";
    if (delta < -4) return "behind";
    return "on-track";
  };
  const browserMockPacing = (used: number, elapsed: number, resetsInHours: number) => ({
    status: browserMockPacingStatus(used - elapsed),
    projectedWeeklyPercent: Math.min(100, elapsed > 0 ? (used / elapsed) * 100 : used),
    weekElapsedPercent: elapsed,
    expectedPercent: elapsed,
    deltaPercent: used - elapsed,
    etaHours: used > 0 ? Math.max(1, ((100 - used) / used) * resetsInHours) : null,
    willLastToReset: used <= elapsed,
    resetsInHours,
  });
  // Recents for the welcome screen preview: one repo on three machines, a
  // couple on two, and a few local-only, so the machine stack has every shape.
  const browserMockAgo = (ms: number) => new Date(BROWSER_MOCK_NOW_MS - ms).toISOString();
  const browserMockRemoteRecent = (
    targetId: string,
    runtimeName: string,
    hostname: string,
    projectId: string,
    displayName: string,
    rootPath: string,
    agoMs: number,
    gitOriginUrl: string | null,
  ) => ({
    rootPath,
    displayName,
    lastOpenedAt: browserMockAgo(agoMs),
    exists: true,
    kind: "remote" as const,
    gitOriginUrl,
    remote: { targetId, projectId, runtimeName, hostname, gitOriginUrl },
  });
  const BROWSER_MOCK_RECENT_PROJECTS: any[] = [
    { rootPath: "/Users/ada/ADE", displayName: "ADE", lastOpenedAt: browserMockAgo(4 * 60_000), exists: true, kind: "local", gitOriginUrl: "git@github.com:acme-labs/acme-shop.git", pinned: true },
    // `?mockCloudLaneMachine=1`: this preview's own project has an origin, so other machines' copies of it are listed.
    ...(BROWSER_MOCK_CLOUD_LANE_MACHINE
      ? [{ rootPath: "/tmp/mock", displayName: "Browser Preview", lastOpenedAt: browserMockAgo(60_000), exists: true, kind: "local", gitOriginUrl: MOCK_CLOUD_LANE_ORIGIN }]
      : []),
    browserMockRemoteRecent("mock-remote", "Studio Mac", "studio.local", "ade", "ADE", "/Users/admin/ADE", 2 * 3_600_000, "https://github.com/acme-labs/acme-shop"),
    browserMockRemoteRecent("mock-windows", "windows", "win-box.local", "ade", "ADE", "C:/Users/ada/ADE", 3 * 86_400_000, "https://github.com/acme-labs/acme-shop"),
    { rootPath: "/Users/ada/Projects/storefront", displayName: "storefront", lastOpenedAt: browserMockAgo(55 * 60_000), exists: true, kind: "local", gitOriginUrl: "git@github.com:acme-labs/storefront.git" },
    browserMockRemoteRecent("mock-remote", "Studio Mac", "studio.local", "storefront", "storefront", "/Users/admin/Projects/storefront", 6 * 3_600_000, "https://github.com/acme-labs/storefront"),
    { rootPath: "/Users/ada/Projects/docs-site", displayName: "docs-site", lastOpenedAt: browserMockAgo(5 * 3_600_000), exists: true, kind: "local", gitOriginUrl: "git@github.com:acme-labs/docs-site.git" },
    browserMockRemoteRecent("mock-remote", "Studio Mac", "studio.local", "design-system", "design-system", "/Users/admin/Music/design-system", 26 * 3_600_000, "https://github.com/acme-labs/design-system"),
    { rootPath: "/Users/ada/Projects/ios-companion", displayName: "ios-companion", lastOpenedAt: browserMockAgo(2 * 86_400_000), exists: true, kind: "local", gitOriginUrl: null },
    browserMockRemoteRecent("mock-windows", "windows", "win-box.local", "mobile-app", "mobile-app", "C:/Users/ada/dev/mobile-app", 4 * 86_400_000, "https://github.com/acme-labs/mobile-app"),
    { rootPath: "/Users/ada/Projects/dotfiles", displayName: "dotfiles", lastOpenedAt: browserMockAgo(9 * 86_400_000), exists: true, kind: "local", gitOriginUrl: "git@github.com:acme-labs/dotfiles.git" },
    { rootPath: "/Users/ada/Projects/notes-api", displayName: "notes-api", lastOpenedAt: browserMockAgo(14 * 86_400_000), exists: true, kind: "local", gitOriginUrl: null },
  ];
  if (browserMockFreshComputer()) BROWSER_MOCK_RECENT_PROJECTS.length = 0;
  // `?mockLimitResets`: Ada is out for the week with both Full and Fable resets
  // usable, and Jo holds a weekly reset that waits for a limit.
  const BROWSER_MOCK_LIMIT_RESETS = browserMockFlag("mockLimitResets");
  const BROWSER_MOCK_USAGE_SNAPSHOT: any = {
    accounts: [
      {
        id: "claude:ada.lovelace@example.com",
        instanceId: "claude",
        label: "Default",
        provider: "claude",
        email: "ada.lovelace@example.com",
        plan: "Claude Max 20x",
        ...(BROWSER_MOCK_LIMIT_RESETS
          ? {
            resetCredits: {
              availableCount: 5,
              nextExpiresAt: "2027-02-15T07:59:00.000Z",
              groups: [
                { kind: "full", count: 2, expiresAt: "2027-02-15T07:59:00.000Z", next: true },
                { kind: "fable", count: 3, expiresAt: "2027-03-09T07:59:00.000Z" },
              ],
            },
          }
          : {}),
        machines: [
          { machineKey: "studio", label: "studio-mbp", checkedAt: now },
          { machineKey: "nucbox", label: "nucbox-1", checkedAt: now },
        ],
        url: usageProviderAccountUrl("claude"),
      },
      {
        id: "claude:jo.martin@example.com",
        instanceId: "claude-work",
        label: "Work",
        provider: "claude",
        email: "jo.martin@example.com",
        plan: "Claude Pro",
        ...(BROWSER_MOCK_LIMIT_RESETS
          ? {
            resetCredits: {
              availableCount: 0,
              groups: [{ kind: "weekly", count: 1, expiresAt: "2026-12-16T04:59:00.000Z", blocked: "needs_limit" }],
            },
          }
          : {}),
        machines: [{ machineKey: "nucbox", label: "nucbox-1", checkedAt: now }],
        url: usageProviderAccountUrl("claude"),
      },
      {
        id: "claude:ada@example.com",
        instanceId: "claude-side",
        label: "Side",
        provider: "claude",
        email: "ada@example.com",
        plan: "Claude Max 5x",
        machines: [{ machineKey: "studio", label: "studio-mbp", checkedAt: now }],
        url: usageProviderAccountUrl("claude"),
      },
      { id: "cursor:dev@example.com", label: "Default", provider: "cursor", email: "dev@example.com", plan: "Cursor Pro", machines: [{ machineKey: "studio", label: "studio-mbp", checkedAt: now }] },
      { id: "copilot:acme-labs", label: "acme-labs", provider: "copilot", plan: "Copilot Pro", machines: [{ machineKey: "studio", label: "studio-mbp", checkedAt: now }] },
      { id: "opencode:dev@example.com", label: "Default", provider: "opencode", email: "dev@example.com", plan: "OpenCode Go", machines: [{ machineKey: "studio", label: "studio-mbp", checkedAt: now }] },
      {
        id: "codex:dev@example.com",
        instanceId: "codex",
        label: "Default",
        provider: "codex",
        // One spendable reset credit: the preview needs the state that makes
        // the "Use one" button appear at all.
        resetCredits: {
          availableCount: 1,
          nextExpiresAt: new Date(Date.now() + 36 * 60 * 60 * 1000).toISOString(),
          groups: [{ kind: "full", count: 1, expiresAt: new Date(Date.now() + 36 * 60 * 60 * 1000).toISOString(), next: true }],
        },
        email: "dev@example.com",
        plan: "ChatGPT Pro 20x Subscription",
        machines: [{ machineKey: "studio", label: "studio-mbp", checkedAt: now }],
        url: usageProviderAccountUrl("codex"),
      },
    ],
    windows: [
      {
        provider: "codex",
        windowType: "weekly",
        accountId: "codex:dev@example.com",
        // `?mockUsageLow`: Codex's one account is nearly used up (the plan-low suggestion).
        percentUsed: browserMockFlag("mockUsageLow") ? 88 : 51,
        resetsAt: browserMockResetAt(6 * 86_400_000 + 7 * 3_600_000),
        resetsInMs: 6 * 86_400_000 + 7 * 3_600_000,
        pacing: browserMockPacing(51, 42, 151),
      },
      {
        provider: "claude",
        windowType: "five_hour",
        accountId: "claude:ada.lovelace@example.com",
        percentUsed: 12,
        resetsAt: browserMockResetAt(4 * 3_600_000 + 5 * 60_000),
        resetsInMs: 4 * 3_600_000 + 5 * 60_000,
        pacing: browserMockPacing(12, 18, 4),
      },
      {
        provider: "claude",
        windowType: "five_hour",
        accountId: "claude:jo.martin@example.com",
        percentUsed: 3,
        resetsAt: browserMockResetAt(58 * 60_000),
        resetsInMs: 58 * 60_000,
        pacing: browserMockPacing(3, 80, 1),
      },
      {
        provider: "claude",
        windowType: "weekly",
        accountId: "claude:ada.lovelace@example.com",
        percentUsed: BROWSER_MOCK_LIMIT_RESETS ? 100 : 55,
        resetsAt: browserMockResetAt(2 * 86_400_000 + 11 * 3_600_000),
        resetsInMs: 2 * 86_400_000 + 11 * 3_600_000,
        modelBreakdown: { Opus: 62, Sonnet: 31, Haiku: 7 },
        pacing: browserMockPacing(BROWSER_MOCK_LIMIT_RESETS ? 100 : 55, 64, 59),
      },
      {
        provider: "claude",
        windowType: "weekly",
        accountId: "claude:jo.martin@example.com",
        percentUsed: 27,
        resetsAt: browserMockResetAt(6 * 86_400_000 + 6 * 3_600_000),
        resetsInMs: 6 * 86_400_000 + 6 * 3_600_000,
        pacing: browserMockPacing(27, 14, 150),
      },
      {
        provider: "claude",
        windowType: "weekly_oauth_apps",
        accountId: "claude:ada.lovelace@example.com",
        percentUsed: 93,
        resetsAt: browserMockResetAt(2 * 86_400_000 + 11 * 3_600_000),
        resetsInMs: 2 * 86_400_000 + 11 * 3_600_000,
        pacing: browserMockPacing(93, 64, 59),
      },
      {
        provider: "claude",
        windowType: "weekly_oauth_apps",
        accountId: "claude:jo.martin@example.com",
        percentUsed: 71,
        resetsAt: browserMockResetAt(6 * 86_400_000 + 6 * 3_600_000),
        resetsInMs: 6 * 86_400_000 + 6 * 3_600_000,
        pacing: browserMockPacing(71, 14, 150),
      },
      {
        provider: "claude",
        windowType: "weekly",
        accountId: "claude:ada@example.com",
        percentUsed: 84,
        resetsAt: browserMockResetAt(1 * 86_400_000 + 3 * 3_600_000),
        resetsInMs: 1 * 86_400_000 + 3 * 3_600_000,
        pacing: browserMockPacing(84, 80, 27),
      },
      { provider: "cursor", windowType: "monthly", accountId: "cursor:dev@example.com", percentUsed: 38, resetsAt: browserMockResetAt(17 * 86_400_000), resetsInMs: 17 * 86_400_000 },
      { provider: "copilot", windowType: "monthly", accountId: "copilot:acme-labs", percentUsed: 97, resetsAt: browserMockResetAt(9 * 86_400_000), resetsInMs: 9 * 86_400_000 },
      { provider: "opencode", windowType: "weekly", accountId: "opencode:dev@example.com", percentUsed: 12, resetsAt: browserMockResetAt(4 * 86_400_000), resetsInMs: 4 * 86_400_000 },
    ],
    pacing: browserMockPacing(48, 42, 151),
    providerStatus: {
      claude: {
        state: "ok",
        lastSuccessAt: now,
        source: "oauth",
        updatedAt: now,
        accountEmail: "ada.lovelace@example.com",
        accountPlan: "Claude Max 20x",
        accountUrl: usageProviderAccountUrl("claude"),
      },
      codex: {
        state: "ok",
        lastSuccessAt: now,
        source: "cli",
        updatedAt: now,
        accountEmail: "dev@example.com",
        accountPlan: "ChatGPT Pro 20x Subscription",
        accountUrl: usageProviderAccountUrl("codex"),
      },
    },
    dailyUsage7d: {
      claude: [820_000, 1_240_000, 640_000, 1_910_000, 1_460_000, 380_000, 1_120_000],
      codex: [210_000, 460_000, 320_000, 180_000, 540_000, 90_000, 300_000],
    },
    costs: [],
    adeCosts: [],
    extraUsage: [],
    lastPolledAt: now,
    errors: [],
  };
  // The seeded snapshot wins only when it actually carries quota windows. A
  // seeded machine that has never polled a provider stores an empty snapshot,
  // and preferring it left the Limits surface stuck on skeleton rows with no
  // way to see the real layout in the preview.
  const BROWSER_USAGE_SNAPSHOT: any =
    USE_ADE_DB_SNAPSHOT && ADE_DB_SNAPSHOT?.usageSnapshot?.windows?.length
      ? ADE_DB_SNAPSHOT.usageSnapshot
      : BROWSER_MOCK_USAGE_SNAPSHOT;

  const browserStatsRangeForPreset = (preset: AdeUsageRangePreset) => {
    const until = new Date();
    const start = new Date(until);
    start.setHours(0, 0, 0, 0);
    if (preset === "7d") start.setDate(start.getDate() - 6);
    if (preset === "30d") start.setDate(start.getDate() - 29);
    if (preset === "year") start.setDate(start.getDate() - 364);
    return {
      preset,
      since: preset === "all" ? null : start.toISOString(),
      until: until.toISOString(),
    };
  };
  const makeBrowserStatsDailySkeleton = (range: { preset: AdeUsageRangePreset; since: string | null; until: string }) => {
    const maxDays = range.preset === "today" ? 1 : range.preset === "7d" ? 7 : range.preset === "30d" ? 30 : 365;
    const untilMs = Date.parse(range.until);
    const start = new Date(range.since ?? untilMs - (maxDays - 1) * 86_400_000);
    start.setHours(0, 0, 0, 0);
    return Array.from({ length: maxDays }, (_, index) => {
      const date = new Date(start);
      date.setDate(start.getDate() + index);
      return {
        date: date.toISOString().slice(0, 10),
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        commits: 0,
        prs: 0,
        insertions: 0,
        deletions: 0,
        filesChanged: 0,
        sessions: 0,
      };
    });
  };
  const makeBrowserEmptyAdeUsageStats = (preset: AdeUsageRangePreset): any => {
    const range = browserStatsRangeForPreset(preset);
    return {
    generatedAt: now,
    range,
    summary: {
      totalTokens: 0,
      tokenTotalSource: "provider_logs",
      observedProviderTokens: 0,
      observedProviderInputTokens: 0,
      observedProviderOutputTokens: 0,
      observedProviderCachedTokens: 0,
      observedProviderCostRangeUsd: 0,
      observedProviderCost30dUsd: 0,
      observedProviderCostTodayUsd: 0,
      adeRuntimeTokens: 0,
      adeRuntimeInputTokens: 0,
      adeRuntimeOutputTokens: 0,
      adeRuntimeCachedTokens: 0,
      adeRuntimeCostRangeUsd: 0,
      adeRuntimeCost30dUsd: 0,
      adeRuntimeCostTodayUsd: 0,
      adeTotalTokens: 0,
      adeTotalCostRangeUsd: 0,
      trackedAdeTokens: 0,
      trackedAdeInputTokens: 0,
      trackedAdeOutputTokens: 0,
      trackedAdeCalls: 0,
      trackedAdeDurationMs: 0,
      workerTokens: 0,
      workerCostUsd: 0,
      chatSessions: 0,
      terminalSessions: 0,
      activeLanes: 0,
      lanesCreated: 0,
      lanesArchived: 0,
      lanesDeleted: 0,
      commitsCreated: 0,
      pushOperations: 0,
      prLandings: 0,
      prsTracked: 0,
      prsOpen: 0,
      prsMerged: 0,
      prsClosed: 0,
      prAdditions: 0,
      prDeletions: 0,
      filesChanged: 0,
      insertions: 0,
      deletions: 0,
      artifactsCaptured: 0,
      automationRuns: 0,
      workerRuns: 0,
    },
    providers: [],
    models: [],
    adeProviders: [],
    adeModels: [],
    agentProviders: [],
    agentModels: [],
    features: [],
    lanes: [],
    activities: [],
    daily: makeBrowserStatsDailySkeleton(range),
    github: {
      repo: "Browser preview",
      available: true,
      lastFetchedAt: null,
      error: null,
    },
    sourceNotes: [],
  };
  };
  const BROWSER_ADE_USAGE_STATS_BY_PRESET: Record<string, any> =
    USE_STATS_DASHBOARD_SNAPSHOT &&
    ADE_DB_SNAPSHOT?.adeUsageStatsByPreset &&
    typeof ADE_DB_SNAPSHOT.adeUsageStatsByPreset === "object"
      ? ADE_DB_SNAPSHOT.adeUsageStatsByPreset
      : {};
  /**
   * A believable range of usage for the preview, so the Usage page and the
   * Activity card can be laid out against real-looking shapes instead of an
   * empty skeleton. Deterministic: the same day always gets the same numbers.
   */
  const makeBrowserSampleAdeUsageStats = (preset: AdeUsageRangePreset): any => {
    const base = makeBrowserEmptyAdeUsageStats(preset);
    const noise = (seed: number) => {
      const x = Math.sin(seed * 12.9898) * 43758.5453;
      return x - Math.floor(x);
    };
    const providerMix: Array<[string, number, number]> = [
      ["claude", 0.52, 6.2],
      ["codex", 0.31, 3.4],
      ["cursor", 0.11, 2.1],
      ["gemini", 0.06, 0.9],
    ];
    const totalDays = base.daily.length;
    const daily = base.daily.map((point: any, index: number) => {
      const dayNumber = Math.floor(Date.parse(`${point.date}T00:00:00Z`) / 86_400_000);
      const weekday = new Date(`${point.date}T12:00:00Z`).getUTCDay();
      const quiet = weekday === 0 || weekday === 6 ? 0.35 : 1;
      const idle = noise(dayNumber + 7) < 0.12 && index < totalDays - 3;
      const trend = 0.55 + (index / Math.max(1, totalDays - 1)) * 0.6;
      const scale = idle ? 0 : quiet * trend * (0.45 + noise(dayNumber) * 0.9);
      const totalTokens = Math.round(scale * 9_200_000);
      const byProvider: Record<string, { totalTokens: number; costUsd: number }> = {};
      for (const [provider, share, costPerMillion] of providerMix) {
        const tokens = Math.round(totalTokens * share * (0.7 + noise(dayNumber * 3 + share * 10) * 0.6));
        if (tokens > 0) byProvider[provider] = { totalTokens: tokens, costUsd: (tokens / 1_000_000) * costPerMillion };
      }
      const sessions = idle ? 0 : Math.max(1, Math.round(scale * 14));
      const interactions = idle ? 0 : Math.round(scale * 120);
      return {
        ...point,
        totalTokens,
        inputTokens: Math.round(totalTokens * 0.82),
        outputTokens: Math.round(totalTokens * 0.18),
        cachedTokens: Math.round(totalTokens * 0.61),
        sessions,
        interactions,
        durationMs: sessions * 38 * 60_000,
        commits: idle ? 0 : Math.round(scale * 9),
        insertions: idle ? 0 : Math.round(scale * 1_400),
        deletions: idle ? 0 : Math.round(scale * 520),
        filesChanged: idle ? 0 : Math.round(scale * 34),
        githubCommits: idle ? 0 : Math.round(scale * 8),
        githubPrs: idle ? 0 : Math.round(scale * 2),
        githubAdditions: idle ? 0 : Math.round(scale * 1_250),
        githubDeletions: idle ? 0 : Math.round(scale * 480),
        clients: idle
          ? {}
          : {
              desktop: Math.round(interactions * 0.81),
              cli: Math.round(interactions * 0.11),
              mobile: Math.round(interactions * 0.06),
              web: Math.round(interactions * 0.02),
            },
        byProvider,
      };
    });
    const sum = (pick: (point: any) => number) => daily.reduce((acc: number, point: any) => acc + (pick(point) || 0), 0);
    const providers = providerMix.map(([provider]) => {
      const totalTokens = sum((point) => point.byProvider[provider]?.totalTokens ?? 0);
      const rangeCostUsd = sum((point) => point.byProvider[provider]?.costUsd ?? 0);
      return {
        provider,
        totalTokens,
        inputTokens: Math.round(totalTokens * 0.82),
        outputTokens: Math.round(totalTokens * 0.18),
        cachedTokens: Math.round(totalTokens * 0.61),
        rangeCostUsd,
        todayCostUsd: daily.at(-1)?.byProvider[provider]?.costUsd ?? 0,
        last30dCostUsd: rangeCostUsd,
        estimation: provider === "cursor" ? "chars" : "exact",
        pricingSource: "list",
        costSplit: {
          input: rangeCostUsd * 0.34,
          cacheRead: rangeCostUsd * 0.21,
          cacheWrite: rangeCostUsd * 0.09,
          output: rangeCostUsd * 0.36,
          other: 0,
          fastPremium: 0,
          ultrafastPremium: 0,
        },
      };
    });
    const modelRows: Array<[string, string, number]> = [
      ["claude", "claude-opus-5-5", 0.7],
      ["claude", "claude-sonnet-5", 0.3],
      ["codex", "gpt-5.6", 0.8],
      ["codex", "gpt-5.6-mini", 0.2],
      ["cursor", "cursor-fast", 1],
      ["gemini", "gemini-3-pro", 1],
    ];
    const models = modelRows.map(([provider, model, share]) => {
      const owner = providers.find((entry) => entry.provider === provider)!;
      const totalTokens = Math.round(owner.totalTokens * share);
      return {
        provider,
        model,
        calls: Math.round(totalTokens / 42_000),
        totalTokens,
        inputTokens: Math.round(totalTokens * 0.82),
        outputTokens: Math.round(totalTokens * 0.18),
        cachedTokens: Math.round(totalTokens * 0.61),
        costUsd: owner.rangeCostUsd * share,
      };
    });
    const totalTokens = sum((point) => point.totalTokens);
    const totalCost = providers.reduce((acc, entry) => acc + entry.rangeCostUsd, 0);
    const interactions = sum((point) => point.interactions);
    const activeDays = daily.filter((point: any) => point.totalTokens > 0).length;
    const clientTotal = (client: string) => sum((point) => point.clients?.[client] ?? 0);
    return {
      ...base,
      summary: {
        ...base.summary,
        totalTokens,
        observedProviderTokens: totalTokens,
        observedProviderInputTokens: Math.round(totalTokens * 0.82),
        observedProviderOutputTokens: Math.round(totalTokens * 0.18),
        observedProviderCachedTokens: Math.round(totalTokens * 0.61),
        observedProviderCostRangeUsd: totalCost,
        observedProviderCost30dUsd: totalCost,
        observedProviderCostTodayUsd: providers.reduce((acc, entry) => acc + entry.todayCostUsd, 0),
        chatSessions: sum((point) => point.sessions),
        terminalSessions: Math.round(sum((point) => point.sessions) * 0.4),
        commitsCreated: sum((point) => point.commits),
        insertions: sum((point) => point.insertions),
        deletions: sum((point) => point.deletions),
        filesChanged: sum((point) => point.filesChanged),
        prsTracked: sum((point) => point.githubPrs),
        prsMerged: Math.round(sum((point) => point.githubPrs) * 0.7),
        prAdditions: sum((point) => point.githubAdditions),
        prDeletions: sum((point) => point.githubDeletions),
        totalInteractions: interactions,
        activeDays,
        currentStreakDays: 4,
        longestStreakDays: Math.min(activeDays, 17),
        longestSessionMs: 3 * 3_600_000 + 12 * 60_000,
      },
      providers,
      models,
      clients: ["desktop", "cli", "mobile", "web"].map((client) => ({
        client,
        interactions: clientTotal(client),
        activeDays: Math.round(activeDays * (client === "desktop" ? 1 : 0.4)),
        sessions: Math.round(clientTotal(client) / 9),
        lastActiveAt: now,
      })),
      daily,
      pricingUpdatedAt: now,
      freshness: { state: "fresh", providerUpdatedAt: now, githubUpdatedAt: now },
    };
  };
  const getBrowserAdeUsageStats = async (args?: { preset?: string }) => {
    const preset = isAdeUsageRangePreset(args?.preset) ? args.preset : "7d";
    return BROWSER_ADE_USAGE_STATS_BY_PRESET[preset] ?? makeBrowserSampleAdeUsageStats(preset);
  };

  const BROWSER_MOCK_BUDGET_CONFIG: any = {
    refreshIntervalMin: 15,
    budgetCaps: [] as any[],
    preset: "conservative",
  };

  /** Full enough for Settings and lane behavior in the dev browser. */
  const BROWSER_MOCK_PROJECT_CONFIG_SNAPSHOT: any = {
    shared: {
      version: 1,
      testSuites: [],
      automations: [],
      laneOverlayPolicies: [],
    },
    local: {
      version: 1,
      testSuites: [],
      automations: [],
      laneOverlayPolicies: [],
      git: {},
      laneCleanup: {},
      ai: {
        permissions: {
          cli: { mode: "full-auto", sandboxPermissions: "workspace-write" },
          inProcess: { mode: "full-auto" },
          providers: {
            claude: "full-auto",
            codex: "default",
            opencode: "full-auto",
            codexSandbox: "workspace-write",
          },
        },
      },
    },
    effective: {
      version: 1,
      testSuites: [],
      automations: [],
      laneOverlayPolicies: [],
      git: {},
      ai: {
        featureModelOverrides: { narratives: "anthropic/claude-sonnet-5" },
        permissions: {
          cli: { mode: "full-auto", sandboxPermissions: "workspace-write" },
          inProcess: { mode: "full-auto" },
          providers: {
            claude: "full-auto",
            codex: "default",
            opencode: "full-auto",
            codexSandbox: "workspace-write",
          },
        },
      },
    },
    validation: { ok: true, issues: [] },
    trust: {
      sharedHash: "mock",
      localHash: "mock",
    },
    paths: {
      sharedPath: "/tmp/.ade/ade.yaml",
      localPath: "/tmp/.ade/local.yaml",
    },
  };

  const BROWSER_MOCK_DEVTOOLS_CHECK: any = {
    tools: [
      {
        id: "git" as const,
        label: "Git",
        command: "git",
        installed: true,
        detectedPath: "/usr/bin/git",
        detectedVersion: "2.0.0",
        required: true,
      },
    ],
    platform: "darwin",
  };

  const browserMockPersonalChats: any[] = browserMockSeedPersonalChats();
  const browserMockDrafts: DraftEntry[] = [];

  /**
   * Hold plain drafts at the same cap the runtime does, and never drop an
   * armed send to make room — the real store exempts them, and a mock that
   * spliced the whole list would hide that the exemption exists.
   */
  function browserMockPruneDrafts(): void {
    const plain = browserMockDrafts.filter((entry) => entry.kind !== "scheduled");
    const excess = plain.length - MAX_DRAFTS;
    if (excess <= 0) return;
    // Newest-first, so the tail of the plain entries is the oldest.
    const doomed = new Set(plain.slice(-excess).map((entry) => entry.id));
    for (let index = browserMockDrafts.length - 1; index >= 0; index -= 1) {
      const candidate = browserMockDrafts[index];
      if (candidate && doomed.has(candidate.id)) browserMockDrafts.splice(index, 1);
    }
  }
  const browserMockPersonalChatEvents = new Map<string, any[]>();
  let browserMockPersonalChatSequence = 0;
  /** Every personal event in order, so `streamEvents` can replay them like the runtime buffer. */
  const browserMockPersonalChatStream: Array<{ id: number; payload: Record<string, unknown> }> = [];
  /** One connected model, so the personal composer can create and send in the preview. */
  const browserMockPersonalChatModelCatalog = {
    fetchedAt: new Date(0).toISOString(),
    groups: [{
      key: "claude",
      displayName: "Claude",
      providers: [{
        key: "anthropic",
        displayName: "Anthropic",
        badgeColor: "#D97706",
        modelCount: 1,
        subsections: [{
          key: "__default__",
          label: "",
          models: [{
            id: "anthropic/claude-sonnet-5-5",
            runtimeModelId: "claude-sonnet-5-5",
            modelId: "anthropic/claude-sonnet-5-5",
            provider: "claude",
            providerKey: "anthropic",
            providerId: "anthropic",
            providerName: "Anthropic",
            groupKey: "claude",
            displayName: "Claude Sonnet 5.5",
            description: null,
            isDefault: true,
            aliases: [],
            reasoningEfforts: [],
            defaultReasoningEffort: null,
            maxThinkingTokens: null,
            family: "anthropic",
            supportsReasoning: false,
            supportsTools: true,
            color: "#D97706",
            isAvailable: true,
            connected: true,
            requiresConfiguration: false,
            sourceRuntime: "claude",
          }],
        }],
      }],
    }],
  };

  const appendBrowserMockPersonalChatEvent = (
    sessionId: string,
    event: Record<string, unknown>,
  ) => {
    const envelope = {
      sessionId,
      timestamp: new Date().toISOString(),
      event,
    };
    const events = browserMockPersonalChatEvents.get(sessionId) ?? [];
    events.push(envelope);
    browserMockPersonalChatEvents.set(sessionId, events);
    browserMockPersonalChatStream.push({ id: browserMockPersonalChatStream.length + 1, payload: envelope });
    return envelope;
  };

  seedBrowserMockSuggestions();
  seedBrowserMockTour();
  const mockActivityItems = browserMockActivityItems();

  (window as any).ade = {
    ...(mockActivityItems.length || browserMockFlag("mockPhones")
      ? {
          attention: {
            getSnapshot: async () => ({
              contractVersion: 1,
              scope: "machine",
              revision: 1,
              generatedAt: new Date().toISOString(),
              items: mockActivityItems,
            }),
            acknowledge: async (args: { itemIds: string[] }) => ({ acknowledged: args.itemIds }),
            reportPresence: async () => undefined,
            // Null is "the account service is unreachable": the settings say so instead of crashing.
            getPreferences: async () => null,
            putPreferences: async () => null,
            openItem: async (item: Parameters<typeof browserMockOpenActivityItem>[0]) => browserMockOpenActivityItem(item),
            ...(browserMockFlag("mockPhones") ? browserMockPhoneAttention() : {}),
          },
        }
      : {}),
    analytics: {
      capture: async () => ({ accepted: false, reason: "not_configured" }),
      getStatus: async () => ({
        configured: false,
        enabled: true,
        effective: false,
        host: "https://us.i.posthog.com",
        dailyBudget: 200,
        acceptedToday: 0,
        droppedToday: 0,
        day: new Date().toISOString().slice(0, 10),
      }),
      setEnabled: async (enabled: boolean) => ({
        configured: false,
        enabled,
        effective: false,
        host: "https://us.i.posthog.com",
        dailyBudget: 200,
        acceptedToday: 0,
        droppedToday: 0,
        day: new Date().toISOString().slice(0, 10),
      }),
    },
    // Machine-owned ADE account (Clerk identity). The dev browser preview toggles
    // signed-in vs signed-out via localStorage `ade.mock.account` = "out".
    account: (() => {
      const signedOut = () => {
        try {
          return window.localStorage.getItem("ade.mock.account") === "out";
        } catch {
          return false;
        }
      };
      const setSignedOut = (value: boolean) => {
        try {
          if (value) {
            window.localStorage.setItem("ade.mock.account", "out");
          } else {
            window.localStorage.removeItem("ade.mock.account");
          }
        } catch {
          // localStorage may be unavailable in hardened contexts.
        }
      };
      const signedInStatus = {
        signedIn: true,
        userId: "user_2xMockAccount",
        email: "ada@example.com",
        name: "Ada Lovelace",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        provider: "github" as const,
        imageUrl: null,
        configured: true,
      };
      const signedOutStatus = {
        signedIn: false,
        userId: null,
        email: null,
        name: null,
        expiresAt: null,
        provider: null,
        imageUrl: null,
        configured: true,
      };
      const status = () => {
        const gate = browserMockGateState();
        if (gate) {
          return {
            ...signedOutStatus,
            sessionState: gate,
            sessionReadState: gate === "unreadable" ? ("unreadable" as const) : undefined,
          };
        }
        return signedOut() ? signedOutStatus : signedInStatus;
      };
      return {
        status: async () => status(),
        startLogin: async () => ({
          sessionId: "mock-session",
          authorizeUrl: "https://accounts.ade.dev/oauth/authorize?mock=1",
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
        }),
        pollLogin: async () => {
          setSignedOut(false);
          browserMockGateSignedIn = true;
          return {
            status: "signed_in" as const,
            message: null,
            authStatus: signedInStatus,
          };
        },
        cancelLogin: async () => status(),
        // Device sign-in runs inside a real ADE brain; the mock has none, so it
        // reports the same refusal the hosted web adapter does.
        startDeviceLogin: async () => {
          throw new Error(`Open ${BRAND.NAME} on the computer you want to reconnect, then try again there.`);
        },
        pollDeviceLogin: async () => ({
          status: "error" as const,
          message: `Open ${BRAND.NAME} on the computer you want to reconnect, then try again there.`,
          intervalSec: null,
          authStatus: status(),
        }),
        cancelDeviceLogin: async () => status(),
        signOut: async () => {
          setSignedOut(true);
          return signedOutStatus;
        },
        // The preview never deletes anything: it says so, as a failed delete would.
        deleteAccount: async () => {
          throw new Error("The browser preview can't delete accounts.");
        },
        // This computer, so the account page has a row it can expand into live
        // detail (the local row is the only one a preview can actually serve).
        getLocalMachineIdentity: async () => ({
          machineKey: "mk_studio",
          deviceId: "dev_studio",
          name: "Studio",
        }),
        getMachineInventory: async (machineKey?: string) => ({
          machineKey: machineKey ?? "mk_studio",
          providers: [
            {
              provider: "claude",
              modelCount: 6,
              accounts: [
                { instanceId: "claude", label: "Default", email: "ada.lovelace@example.com", plan: "Claude Max 20x", isDefault: true },
                { instanceId: "claude-work", label: "Work", email: "jo.martin@example.com", plan: "Claude Pro", isDefault: false },
              ],
            },
            {
              provider: "codex",
              modelCount: 4,
              accounts: [
                { instanceId: "codex", label: "Default", email: "dev@example.com", plan: "ChatGPT Pro 20x Subscription", isDefault: true },
              ],
            },
          ],
          // One preset bound to something this machine has, one that is not:
          // the unbound row is the state the "not set up here" note exists for.
          presets: [
            {
              id: "hp_1",
              name: "Opus on work account",
              harness: "claude",
              model: "claude-opus-4-1",
              logo: { kind: "provider", providerId: "anthropic" },
              accentColor: "#7c5ce0",
              bound: true,
            },
            {
              id: "hp_9",
              name: "Droid on a key this Mac lacks",
              harness: "droid",
              model: "claude-sonnet-4-5",
              logo: { kind: "ade" },
              bound: false,
            },
          ],
        }),
        listMachines: async () => {
          if (signedOut()) {
            return { state: "signed_out" as const, machines: [], message: null };
          }
          return {
            state: "ok" as const,
            message: null,
            // "Sign out and wipe" in the preview: the row leaves the list and
            // its status shows below it, as the directory answers.
            ...(mockMachineWipes.size > 0 ? { wipes: [...mockMachineWipes.values()].reverse() } : {}),
            machines: ([
              {
                inventory: {
                  providers: [
                    { provider: "claude", accounts: 2, models: 6 },
                    { provider: "codex", accounts: 1, models: 4 },
                  ],
                  presets: 2,
                },
                machineKey: "mk_studio",
                deviceId: "dev_studio",
                name: "Studio",
                platform: "darwin",
                deviceType: "desktop",
                reachableEndpoints: [
                  { kind: "tailnet" as const, host: "100.92.14.3", port: 22 },
                ],
                lastSeenAt: Date.now() - 45_000,
                online: true,
              },
              {
                machineKey: "mk_mini",
                deviceId: "dev_mini",
                name: "Mac mini",
                platform: "darwin",
                deviceType: "desktop",
                reachableEndpoints: [
                  { kind: "relay" as const, url: "wss://relay.ade.dev/mini" },
                ],
                lastSeenAt: Date.now() - 6 * 3_600_000,
                online: false,
              },
              ...browserMockOfflineMacAccountMachines(),
            ] as AdeAccountMachine[]).filter(
              (machine) => !mockMachineWipes.has(machine.machineKey) && !mockRemovedMachines.has(machine.machineKey),
            ),
          };
        },
        removeMachine: async (machineKey: string) => {
          mockRemovedMachines.add(machineKey);
          emitMockConnectionSnapshot();
          return { ok: true as const, machineKey };
        },
        wipeMachine: async (machineKey: string) => {
          if (machineKey === "mk_studio") throw new Error("This is the computer you are using. Sign out of DAEX here from the Account page instead.");
          const wipe = {
            machineKey,
            deviceId: `dev_${machineKey}`,
            name: machineKey === "mk_mini" ? "Mac mini" : machineKey,
            requestedAt: Date.now(),
            deliveredAt: null,
            confirmedAt: null,
            state: "pending" as const,
            gaps: [],
          };
          mockMachineWipes.set(machineKey, wipe);
          return { ok: true as const, machineKey, wipe };
        },
        renameMachine: async (machineKey: string, customName: string | null) => ({
          machineKey,
          deviceId: `device-${machineKey}`,
          name: customName?.trim() || "Studio",
          customName: customName?.trim() || null,
          platform: "darwin",
          deviceType: "desktop",
          reachableEndpoints: [],
          lastSeenAt: Date.now(),
          online: true,
        }),
        pairMachine: async (machineKey: string) => ({
          targetId: `paired-${machineKey}`,
          machineKey,
          deviceId: "dev_studio",
          name: "Studio",
        }),
        onPairMachineProgress: () => () => {},
      };
    })(),
    // The account settings store, backed by an in-memory map so the preview
    // exercises the real hydrate/write-through path without a brain. Rows are
    // per-reload: the mock is a stand-in for another machine, not a cache.
    accountSettings: (() => {
      const rows = new Map<string, AccountSettingRow>();
      const rowKey = (scope: string, key: string) => `${scope}\u0000${key}`;
      // `?mockCtoHome=away|asleep|gone`: the CTO lives on a machine this preview can't reach
      // (another computer, an ADE Cloud computer asleep, or one the idle cleanup deleted).
      const ctoHomeSeed = new URLSearchParams(window.location.search).get("mockCtoHome");
      if (ctoHomeSeed) {
        const at = new Date().toISOString();
        const scope = "repo:github.com/acme/ade";
        rows.set(rowKey(scope, "cto.homeMachine"), {
          scope,
          key: "cto.homeMachine",
          value: {
            version: 1,
            deviceId: "mock-away-device",
            name: ctoHomeSeed === "away" ? "Ada's Mac Studio" : "CTO · acme/ade",
            hostname: null,
            chosenAt: at,
            ...(ctoHomeSeed === "asleep" ? { cloudInstanceId: "p7r4t5c3" } : ctoHomeSeed === "gone" ? { cloudInstanceId: "gone-instance" } : {}),
          },
          updatedAt: at,
          changedAt: at,
          writerDeviceId: "browser-mock",
        });
      }
      // `?mockFound=1`: features already found on two machines (ADE Tips checks, the dial, the help menu count).
      if (new URLSearchParams(window.location.search).get("mockFound")) {
        const at = new Date().toISOString();
        const day = 86_400_000;
        const now = Date.now();
        const seed = (key: string, found: Record<string, number>) => rows.set(rowKey("all", key), {
          scope: "all", key, value: { v: 1, found }, updatedAt: at, changedAt: at, writerDeviceId: "browser-mock",
        });
        seed("features.found.m-mockstudio", {
          lanes: now - 9 * day, prs: now - 8 * day, "stacked-prs": now - 2 * day, handoff: now - 6 * day,
          "at-menu": now - 5 * day, "scheduled-sends": now - 3 * day, proof: now - 4 * day, "ios-simulator": now - day,
        });
        seed("features.found.m-mockcloud", { "ade-cloud": now - 7 * day, phone: now - 4 * day, lanes: now - 12 * day });
        seed("features.found.w-mockwindow", { "home-widgets": now - 10 * day, "grid-view": now - 2 * day });
      }
      return {
        list: async (args?: { scope?: string | null }) => ({
          ok: true as const,
          value: [...rows.values()].filter((row) => !args?.scope || row.scope === args.scope),
        }),
        get: async (args: { scope: string; key: string }) => ({
          ok: true as const,
          value: rows.get(rowKey(args.scope, args.key))?.value,
        }),
        set: async (args: { scope: string; key: string; value: unknown }) => {
          const at = new Date().toISOString();
          rows.set(rowKey(args.scope, args.key), {
            scope: args.scope,
            key: args.key,
            value: args.value,
            updatedAt: at,
            changedAt: at,
            writerDeviceId: "browser-mock",
          });
          return { ok: true as const, value: null };
        },
        remove: async (args: { scope: string; key: string }) => {
          rows.delete(rowKey(args.scope, args.key));
          return { ok: true as const, value: null };
        },
        sync: async () => ({ ok: true as const, value: null }),
      };
    })(),
    // Settings > Integrations > MCP servers, in memory. Values given to `setSecret` are kept
    // only as "held" flags, as the real bridge never hands one back either.
    mcpRegistry: (() => {
      const held = new Set<string>();
      const signedIn = new Map<string, string>();
      const secretKey = (ref: { server: string; field: string; name: string }) =>
        mcpSecretVaultKey(ref.server, ref.field === "header" ? "header" : "env", ref.name);
      const found = [
        { name: "linear", transport: "http" as const, url: "https://mcp.linear.app/mcp", envNames: [], headerNames: [], providers: ["codex" as const, "droid" as const] },
        {
          name: "posthog",
          transport: "stdio" as const,
          command: "npx",
          args: ["-y", "mcp-remote@latest", "https://mcp.posthog.com/sse"],
          envNames: ["POSTHOG_AUTH_HEADER"],
          headerNames: [],
          providers: ["codex" as const],
        },
      ];
      return {
        // `?mockNewIntegration`: every chat's agent started before this integration was added.
        chatStatus: async () => ({ missing: browserMockFlag("mockNewIntegration") ? ["Notion"] : [], changed: [], removed: [] }),
        context: async () => ({ deviceOffKey: "device.browser-mock.mcp.off", repoScope: "repo:github.com/ade/browser-preview", cached: null }),
        check: async (args: { servers: Array<{ name: string; transport: string; command?: string; envNames: string[]; headerNames: string[] }> }) => ({
          ok: true as const,
          value: {
            heldSecretKeys: [...held],
            missingCommands: args.servers
              .filter((server) => server.transport === "stdio" && server.command === "missing-command")
              .map((server) => server.name),
            // Every HTTP / SSE server without a header asks for a sign-in here.
            signIns: args.servers
              .filter((server) => server.transport !== "stdio" && (signedIn.has(server.name) || !server.headerNames.length))
              .map((server) => ({
                server: server.name,
                state: signedIn.has(server.name) ? "valid" as const : "needed" as const,
                expiresAt: signedIn.get(server.name) ?? null,
              })),
          },
        }),
        signIn: async (args: { server: { name: string } }) => {
          const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
          signedIn.set(args.server.name, expiresAt);
          return { ok: true as const, value: { server: args.server.name, state: "valid" as const, expiresAt } };
        },
        cancelSignIn: async () => false,
        signOut: async (args: { server: string }) => {
          signedIn.delete(args.server);
          return { ok: true as const, value: null };
        },
        setSecret: async (args: { server: string; field: string; name: string; value: string }) => {
          held.add(secretKey(args));
          return { ok: true as const, value: null };
        },
        removeSecret: async (args: { server: string; field: string; name: string }) => {
          held.delete(secretKey(args));
          return { ok: true as const, value: null };
        },
        pruneSecrets: async (args: { server: string; keep: { envNames: string[]; headerNames: string[] } | null }) => {
          const keep = new Set([
            ...(args.keep?.envNames ?? []).map((name) => secretKey({ server: args.server, field: "env", name })),
            ...(args.keep?.headerNames ?? []).map((name) => secretKey({ server: args.server, field: "header", name })),
          ]);
          for (const key of [...held]) {
            if (key.startsWith(mcpSecretVaultKeyPrefix(args.server)) && !keep.has(key)) held.delete(key);
          }
          return { ok: true as const, value: null };
        },
        scan: async () => ({ servers: found, skipped: [] }),
        import: async (args: { name: string }) => {
          const server = found.find((entry) => entry.name === args.name);
          if (!server) return { ok: false as const, rejected: true as const, message: "That server is no longer in a provider's settings on this computer." };
          const { providers: _providers, ...definition } = server;
          return { ok: true as const, value: { ...definition, enabled: true } };
        },
      };
    })(),
    composioApps: (() => {
      let connections: ComposioConnectionRecord[] = [
        {
          id: "ca_demo_gmail_work",
          toolkitSlug: "gmail",
          label: "Work",
          accountHint: "alex@acme.dev",
          status: "active" as const,
          where: { mode: "everywhere" as const, machines: [] as string[] },
          projects: { mode: "all" as const, projects: [] as string[], personalChats: true },
          permissions: { read: "auto" as const, write: "ask" as const, delete: "ask" as const },
          permissionMode: "tiered" as const,
          allowedActions: ["GMAIL_CREATE_EMAIL_DRAFT"],
          createdAt: Date.now() - 86_400_000,
          updatedAt: Date.now() - 3_600_000,
        },
        {
          // Never named by the person: it shows the app's own address.
          id: "ca_demo_gmail_personal",
          toolkitSlug: "gmail",
          label: "",
          accountHint: "alex.rivera@gmail.com",
          status: "active" as const,
          where: { mode: "everywhere" as const, machines: [] as string[] },
          projects: { mode: "all" as const, projects: [] as string[], personalChats: true },
          permissions: { read: "auto" as const, write: "ask" as const, delete: "ask" as const },
          permissionMode: "tiered" as const,
          allowedActions: [] as string[],
          createdAt: Date.now() - 43_200_000,
          updatedAt: Date.now() - 43_200_000,
        },
        {
          id: "ca_demo_slack",
          toolkitSlug: "slack",
          label: "Acme HQ",
          accountHint: "acme.slack.com",
          status: "active" as const,
          where: { mode: "only" as const, machines: ["__ade_cloud__"] },
          projects: { mode: "all" as const, projects: [] as string[], personalChats: true },
          permissions: { read: "auto" as const, write: "ask" as const, delete: "off" as const },
          permissionMode: "tiered" as const,
          allowedActions: [] as string[],
          createdAt: Date.now() - 172_800_000,
          updatedAt: Date.now() - 7_200_000,
        },
      ];
      return {
        catalog: async () => ({ configured: true, items: [] }),
        list: async () => ({ configured: true, connections: [...connections] }),
        connect: async (args: {
          toolkitSlug: string;
          label?: string;
          where?: ComposioConnectionRecord["where"];
          projects?: ComposioConnectionRecord["projects"];
          permissions?: Partial<ComposioConnectionRecord["permissions"]>;
        }) => {
          const created: ComposioConnectionRecord = {
            id: `ca_demo_${args.toolkitSlug}_${Date.now()}`,
            toolkitSlug: args.toolkitSlug,
            label: args.label?.trim() || args.toolkitSlug,
            accountHint: null,
            status: "active",
            where: args.where ?? { mode: "everywhere", machines: [] },
            projects: args.projects ?? { mode: "all", projects: [], personalChats: true },
            permissions: {
              read: args.permissions?.read ?? "auto",
              write: args.permissions?.write ?? "ask",
              delete: args.permissions?.delete ?? "ask",
            },
            permissionMode: "tiered",
            allowedActions: [],
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          connections = [...connections, created];
          return { connection: created, redirectUrl: "https://connect.composio.dev/demo" };
        },
        update: async (args: {
          connectionId: string;
          label?: string;
          where?: ComposioConnectionRecord["where"];
          projects?: ComposioConnectionRecord["projects"];
          permissions?: Partial<ComposioConnectionRecord["permissions"]>;
          allowedActions?: string[];
        }) => {
          connections = connections.map((c) => c.id === args.connectionId ? {
            ...c,
            ...(args.label !== undefined ? { label: args.label } : {}),
            ...(args.where ? { where: args.where } : {}),
            ...(args.projects ? { projects: args.projects } : {}),
            ...(args.permissions ? { permissions: { ...c.permissions, ...args.permissions } } : {}),
            ...(args.allowedActions ? { allowedActions: args.allowedActions } : {}),
            updatedAt: Date.now(),
          } : c);
          return { connection: connections.find((c) => c.id === args.connectionId) ?? connections[0]! };
        },
        disconnect: async (connectionId: string) => {
          connections = connections.filter((c) => c.id !== connectionId);
          return { ok: true as const, connectionId };
        },
        getChatPolicy: async (chatSessionId: string) => ({
          policy: { chatSessionId, disabledConnections: [], disabledToolkits: [], tierOverrides: {}, updatedAt: 0 },
        }),
        setChatPolicy: async (args: { chatSessionId: string; disabledConnections?: string[]; disabledToolkits?: string[]; tierOverrides?: Record<string, Partial<{ read: "auto" | "off"; write: "ask" | "auto" | "off"; delete: "ask" | "auto" | "off" }>> }) => ({
          policy: {
            chatSessionId: args.chatSessionId,
            disabledConnections: args.disabledConnections ?? [],
            disabledToolkits: args.disabledToolkits ?? [],
            tierOverrides: args.tierOverrides ?? {},
            updatedAt: Date.now(),
          },
        }),
        listApprovals: async () => ({ approvals: [] }),
        resolveApproval: async (requestId: string, decision: "allow_once" | "always_allow_action" | "deny") => ({
          approval: {
            requestId,
            chatSessionId: "demo",
            subjectId: null,
            machineKey: null,
            status: decision === "deny" ? "denied" as const : "approved" as const,
            askedBy: null,
            trigger: "person" as const,
            actions: [],
            decisionMode: decision === "always_allow_action" ? "always_action" as const : decision === "allow_once" ? "once" as const : null,
            createdAt: Date.now(),
            expiresAt: null,
            resolvedAt: Date.now(),
          },
        }),
      };
    })(),
    macApps: (() => {
      const macSupported = browserMockPlatform() === "darwin";
      const state: Record<string, { id: "messages" | "contacts" | "notes" | "reminders" | "calendar" | "mail" | "location"; supported: boolean; connected: boolean; readEnabled: boolean; writeMode: "ask" | "auto" | "off"; deleteMode: "ask" | "auto" | "off"; access: "ok" | "needs_permission" | "unsupported"; detail?: string }> = {
        messages: { id: "messages", supported: macSupported, connected: true, readEnabled: true, writeMode: "ask", deleteMode: "off", access: macSupported ? "ok" : "unsupported" },
        contacts: { id: "contacts", supported: macSupported, connected: true, readEnabled: true, writeMode: "off", deleteMode: "off", access: macSupported ? "ok" : "unsupported" },
        notes: { id: "notes", supported: macSupported, connected: false, readEnabled: true, writeMode: "ask", deleteMode: "ask", access: macSupported ? "ok" : "unsupported" },
        reminders: { id: "reminders", supported: macSupported, connected: false, readEnabled: true, writeMode: "ask", deleteMode: "ask", access: macSupported ? "ok" : "unsupported" },
        calendar: { id: "calendar", supported: macSupported, connected: true, readEnabled: true, writeMode: "ask", deleteMode: "ask", access: macSupported ? "ok" : "unsupported" },
        mail: { id: "mail", supported: macSupported, connected: false, readEnabled: true, writeMode: "ask", deleteMode: "off", access: macSupported ? "ok" : "unsupported" },
        location: { id: "location", supported: macSupported, connected: false, readEnabled: true, writeMode: "off", deleteMode: "off", access: macSupported ? "ok" : "unsupported" },
      };
      return {
        listStatuses: async (_pin?: unknown) => Object.values(state).map((entry) => (_pin ? { ...entry, supported: true, access: "ok" as const } : entry)),
        getStatus: async (id: keyof typeof state, _pin?: unknown) => {
          const entry = state[id] ?? state.messages;
          return _pin ? { ...entry, supported: true, access: "ok" as const } : entry;
        },
        setSettings: async (id: keyof typeof state, patch: Partial<typeof state.messages>, _pin?: unknown) => {
          state[id] = { ...state[id], ...patch };
          return _pin ? { ...state[id], supported: true, access: "ok" as const } : state[id];
        },
      };
    })(),
    app: {
      // Mirrors the preload's synchronous channel bridge.
      packageChannel: browserMockPackageChannel(),
      // Preview the Beta label with localStorage "ade.mock.updateTrack" = "beta".
      updateTrack: (typeof localStorage !== "undefined" && localStorage.getItem("ade.mock.updateTrack") === "beta")
        ? "beta" as const
        : "stable" as const,
      // Mirrors the preload's synchronous platform bridge, so platform-gated UI
      // can be previewed with ?adePlatform=win32.
      runtimeTarget: { platform: browserMockPlatform(), arch: "x64" },
      ping: resolved("pong" as const),
      getInfo: resolved({
        appVersion: "0.0.0-browser",
        packageChannel: browserMockPackageChannel(),
        isPackaged: false,
        automationsEnabled: true,
        // Matches the synchronous runtimeTarget bridge above so platform-gated
        // surfaces preview correctly.
        platform: browserMockPlatform(),
        arch: "web",
        versions: {
          electron: "0.0.0-browser",
          chrome: "0.0.0-browser",
          node: "0.0.0-browser",
          v8: "0.0.0-browser",
        },
        env: {},
        localRuntime: {
          connectionState: "idle",
          pid: null,
          syncPort: null,
          publishHealth: null,
          lastWedge: null,
          lastUnplannedRestart: null,
          runtimeMode: "primary",
          versionSkew: {
            state: "none",
            appVersion: "0.0.0-browser",
            runtimeVersion: "0.0.0-browser",
            message: null,
            updatedAt: null,
          },
          serviceInstall: {
            state: "skipped",
            attempted: false,
            path: null,
            message:
              "Background service installation is not available in the browser mock.",
            exitCode: null,
            updatedAt: null,
          },
          serviceHealth: {
            state: "unsupported",
            installed: null,
            running: null,
            path: null,
            message:
              "Background service status is not available in the browser mock.",
            checkedAt: null,
          },
        },
      }),
      onRuntimeStatusChanged: () => () => {},
      getResourceUsage: resolved({
        sampledAt: now,
        processCount: 1,
        cpuPercent: 0,
        mainCpuPercent: 0,
        rendererCpuPercent: 0,
        memoryMB: 0,
        mainMemoryMB: 0,
        rendererMemoryMB: 0,
        activePtyCount: 0,
        ptyProcessCount: 0,
        ptyCpuPercent: 0,
        ptyMemoryMB: 0,
        freeMemoryMB: 8_000,
        totalMemoryMB: 16_000,
        roleUsage: [
          { role: "ade-runtime", processCount: 1, cpuPercent: 2, memoryMB: 280 },
        ],
      }),
      getRuntimeHealth: resolved({
        slowActions24h: 3,
        slowActionP95Ms: 1_840,
        failedActions24h: 0,
        sampledAt: now,
      }),
      getLatestRelease: resolved({
        version: "1.0.0",
        htmlUrl: "https://github.com/acme-labs/acme-shop/releases/latest",
        publishedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(),
        updateAvailable: false,
      }),
      getProject: resolved(browserMockFreshComputer() ? null : MOCK_PROJECT),
      getWindowSession: resolved(browserMockFreshComputer() ? {
        windowId: 1,
        project: null,
        binding: null,
        openProjectTabs: [],
      } : {
        windowId: 1,
        project: MOCK_PROJECT,
        binding: {
          kind: "local",
          key: `local:${MOCK_PROJECT.rootPath}`,
          rootPath: MOCK_PROJECT.rootPath,
          displayName: MOCK_PROJECT.name,
        },
        openProjectTabs: [MOCK_PROJECT],
        ...(browserMockFlag("mockManyTabs")
          ? {
              openProjectTabRoots: [
                MOCK_PROJECT.rootPath,
                ...BROWSER_MOCK_RECENT_PROJECTS
                  .filter((entry) => entry.kind === "local")
                  .map((entry) => entry.rootPath),
                "/Users/ada/Projects/analytics-pipeline",
                "/Users/ada/Projects/billing-service",
                "/Users/ada/Projects/marketing-site",
              ],
            }
          : {}),
      }),
      getWelcomeVideoState: async () => {
        const state = readBrowserMockWelcomeVideoState();
        if (BROWSER_MOCK_DEMO) return { ...state, completedAt: state.completedAt ?? new Date().toISOString() };
        // `?mockFirstRun` previews first-run setup on top of the gate.
        if (browserMockFirstRun()) return { ...state, completedAt: null, dismissedAt: null };
        // The gate's previews and the ADE Cloud dashboard preview (`?mockCloud=`) skip the welcome.
        return (browserMockGateState() || browserMockFlag("mockCloud")) && !state.completedAt && !state.dismissedAt
          ? { ...state, dismissedAt: new Date().toISOString() }
          : state;
      },
      discoverOnboardingProjects: async () => {
        await new Promise((resolve) => setTimeout(resolve, 650));
        const day = 24 * 3_600_000;
        const now = Date.now();
        return {
          machineName: "Arul's MacBook Pro",
          projects: [
            { rootPath: "/Users/dev/ADE", name: "ADE", repoLabel: "arul28/ADE", chatCount: 111, recentChatCount: 18, lastActiveAt: now - 2 * 3_600_000, providers: ["claude", "codex"] as ExternalSessionProvider[], laneCount: 16, suggested: true, inAde: false },
            { rootPath: "/Users/dev/Versic", name: "Versic", repoLabel: "arul28/Versic", chatCount: 571, recentChatCount: 42, lastActiveAt: now - 2 * day, providers: ["claude", "codex", "cursor", "opencode"] as ExternalSessionProvider[], laneCount: 3, suggested: true, inAde: false },
            { rootPath: "/Users/dev/Quill", name: "Quill", repoLabel: "arul28/Quill", chatCount: 5, recentChatCount: 0, lastActiveAt: now - 160 * day, providers: ["codex"] as ExternalSessionProvider[], laneCount: 0, suggested: false, inAde: false },
            // Already in ADE: listed after the new ones, never added again.
            { rootPath: "/Users/dev/fleet", name: "fleet", repoLabel: "arul28/fleet", chatCount: 4, recentChatCount: 3, lastActiveAt: now - 5 * day, providers: ["claude"] as ExternalSessionProvider[], laneCount: 0, suggested: true, inAde: true },
            { rootPath: "/Users/dev/PROX", name: "PROX", repoLabel: null, chatCount: 2, recentChatCount: 0, lastActiveAt: now - 170 * day, providers: ["codex"] as ExternalSessionProvider[], laneCount: 1, suggested: false, inAde: true },
          ],
        };
      },
      // One project's recent chats for setup's import picker: a few per
      // project, mixed providers, some in worktrees, newest first.
      listOnboardingProjectChats: async (rootPath: string) => {
        await new Promise((resolve) => setTimeout(resolve, 420));
        const hour = 3_600_000;
        const now = Date.now();
        const seeds: Record<string, Array<[ExternalSessionProvider, string | null, string | null, number, number | null]>> = {
          ADE: [
            ["claude", "Split the import pill into a toggle and a chat picker", null, 2 * hour, 34],
            ["codex", "Tighten PR detail header on iOS", "ios-pr-header", 5 * hour, 12],
            ["claude", "Why does the Apple pane show a stuck loader after the device boots?", "apple-sim", 26 * hour, 118],
            ["codex", "Measure lane status polling cost and drop the second git status", null, 3 * 24 * hour, 9],
            ["claude", null, "relay-backoff", 6 * 24 * hour, 3],
            ["codex", "Release notes generator for v1.2.80", null, 11 * 24 * hour, 21],
            ["claude", "Windows path cases for the session importer", "win-paths", 19 * 24 * hour, null],
          ],
          Versic: [
            ["cursor", "Lane sidebar keyboard navigation", null, 3 * hour, 14],
            ["claude", "Port the billing webhooks to the new queue", "billing-queue", 30 * hour, 52],
            ["opencode", "Speed up the search index rebuild", null, 2 * 24 * hour, 8],
            ["codex", "Fix flaky checkout e2e on CI", "ci-checkout", 4 * 24 * hour, 17],
            ["claude", "Draft the onboarding email sequence copy", null, 9 * 24 * hour, 6],
            ["cursor", null, null, 15 * 24 * hour, 2],
          ],
          fleet: [
            ["claude", "Add a health check to the fleet agent", null, 5 * 24 * hour, 11],
            ["claude", "Rotate the staging TLS certs", null, 8 * 24 * hour, 4],
            ["claude", "Explain the deploy lock and when it is released", "deploy-lock", 21 * 24 * hour, 7],
          ],
        };
        const name = rootPath.split("/").filter(Boolean).pop() ?? rootPath;
        return (seeds[name] ?? []).map(([provider, title, worktree, ageMs, messageCount], index) => ({
          id: `${name.toLowerCase()}-${provider}-${index}`,
          provider,
          title,
          cwd: worktree ? `${rootPath}/.ade/worktrees/${worktree}` : rootPath,
          lastActiveAt: now - ageMs,
          messageCount,
        }));
      },
      // Setup's projects join recents (newest first), as the main process does.
      addOnboardingProjects: async (rootPaths: string[]) => {
        const added = rootPaths
          .filter((rootPath) => !BROWSER_MOCK_RECENT_PROJECTS.some((entry) => entry.rootPath === rootPath))
          .map((rootPath) => ({
            rootPath,
            displayName: rootPath.split("/").filter(Boolean).pop() ?? rootPath,
            lastOpenedAt: new Date().toISOString(),
            exists: true,
            kind: "local",
            gitOriginUrl: null,
          }));
        BROWSER_MOCK_RECENT_PROJECTS.unshift(...added);
        return BROWSER_MOCK_RECENT_PROJECTS;
      },
      markWelcomeVideoSeen: async (reason: "completed" | "dismissed" = "dismissed") => {
        browserMockFirstRunEnded = true;
        const current = readBrowserMockWelcomeVideoState();
        const next = {
          ...current,
          completedAt: reason === "completed" ? new Date().toISOString() : current.completedAt,
          dismissedAt: reason === "completed" ? current.dismissedAt : new Date().toISOString(),
        };
        writeBrowserMockWelcomeVideoState(next);
        return next;
      },
      getLaunchGateState: async () => ({ resolved: browserMockGateState() === null }),
      resolveLaunchGate: resolved({ resolved: true as const }),
      setWindowProjectTabs: resolved({ openProjectTabs: [MOCK_PROJECT] }),
      newWindow: resolved({ windowId: 2 }),
      openProjectInNewWindow: resolvedArg({
        windowId: 2,
        project: MOCK_PROJECT,
      }),
      projectTabDragStart: resolvedArg({ windowId: null }),
      projectTabDragMove: () => {},
      projectTabDragEnd: resolvedArg({ merged: false, intoSender: false }),
      onAdoptProjectTab: () => () => {},
      closeWindow: resolvedArg({ closed: false }),
      onProjectChanged: () => () => {},
      onProjectBindingChanged: () => () => {},
      onNavigate: () => () => {},
      onNavigationPending: () => () => {},
      onNavigationFailed: () => () => {},
      // The preview opens nothing outside; it says what the app would have opened.
      openExternal: async (url: string) => {
        void import("./components/app/toast/toastStore").then(({ showToast }) =>
          showToast({ title: "Opens in your browser", message: url, tone: "info" }));
      },
      revealPath: resolvedArg(undefined),
      writeClipboardText: async (text: string): Promise<void> => {
        const writeText = window.navigator.clipboard?.writeText;
        if (typeof writeText !== "function") return;
        await writeText.call(window.navigator.clipboard, text);
      },
      hasClipboardImage: resolved(false),
      readClipboardImage: resolved(null),
      saveClipboardImageAttachment: resolved(null),
      getImageDataUrl: resolvedArg({ dataUrl: BROWSER_MOCK_IMAGE_DATA_URL }),
      writeClipboardImage: resolvedArg(undefined),
      openPath: resolvedArg(undefined),
      openPathInEditor: resolvedArg(undefined),
      logDebugEvent: () => {},
    },
    // The project-shaped view of Passwords & Secrets (agents' secret cards use it).
    projectSecrets: {
      list: resolved({ secrets: [] }),
      set: resolvedArg({ name: "NEW_KEY", createdAt: now, updatedAt: now, valueLength: 8, storage: "account" as const }),
    },
    // Sample Passwords items so Settings › Passwords & Secrets renders its lists in the
    // preview. Fake data only, and no field here holds a value: the real
    // summaries never carry one either.
    passwords: (() => {
      const items: PasswordItemSummary[] = [
        {
          id: "pw-login-github",
          kind: "login",
          title: "GitHub",
          sites: ["github.com"],
          username: "octocat-preview",
          hasPassword: true,
          hasTotp: true,
          projectScope: null,
          deviceOnly: false,
          updatedAt: now,
        },
        {
          id: "pw-login-vercel",
          kind: "login",
          title: "Vercel",
          sites: ["vercel.com"],
          username: "preview@example.com",
          hasPassword: true,
          hasTotp: false,
          projectScope: null,
          deviceOnly: false,
          updatedAt: new Date(Date.parse(now) - 3 * 86_400_000).toISOString(),
        },
        {
          id: "pw-secret-openai",
          kind: "secret",
          title: "OPENAI_API_KEY",
          sites: [],
          username: null,
          hasPassword: true,
          hasTotp: false,
          projectScope: null,
          deviceOnly: false,
          updatedAt: now,
        },
        {
          id: "pw-secret-stripe",
          kind: "secret",
          title: "STRIPE_SECRET_KEY",
          sites: [],
          username: null,
          hasPassword: true,
          hasTotp: false,
          projectScope: "repo:github.com/ade/preview",
          deviceOnly: false,
          updatedAt: new Date(Date.parse(now) - 9 * 86_400_000).toISOString(),
        },
      ];
      let enabled = true;
      let cloudEnabled = true;
      const status = (): PasswordsStatus => ({
        signedIn: true,
        enabled,
        machineKind: "desktop",
        cloudEnabled,
        itemCount: enabled ? items.length : null,
        secretsForSeveralProjects: true,
      });
      return {
        status: async () => status(),
        setEnabled: async (args: { enabled: boolean }) => {
          enabled = args.enabled;
          return status();
        },
        setCloudEnabled: async (args: { enabled: boolean }) => {
          cloudEnabled = args.enabled;
          return status();
        },
        reset: async () => {
          items.splice(0);
          return status();
        },
        list: async () => [...items],
        activity: async () => [],
        // A fixture code that changes every 30 s, like a real authenticator.
        code: async () => {
          const secondsLeft = 30 - (Math.floor(Date.now() / 1000) % 30);
          return { code: String(Math.floor(Date.now() / 30_000) % 1_000_000).padStart(6, "0"), secondsLeft };
        },
        reveal: async (args: { copy?: boolean }) => (args.copy ? { copied: true as const } : { value: "preview-value" }),
        saveLogin: async (args: { id?: string; title?: string; origins: string[]; username: string }) => {
          const saved: PasswordItemSummary = {
            id: args.id ?? `pw-login-${items.length + 1}`,
            kind: "login",
            title: args.title?.trim() || args.origins[0] || "Login",
            sites: args.origins,
            username: args.username || null,
            hasPassword: true,
            hasTotp: false,
            projectScope: null,
            deviceOnly: false,
            updatedAt: new Date().toISOString(),
          };
          const index = items.findIndex((item) => item.id === saved.id);
          if (index >= 0) items[index] = saved;
          else items.push(saved);
          return saved;
        },
        saveSecret: async (args: PasswordSecretSaveInput) => {
          if (args.copies) {
            const { projectScopes, ids } = args.copies;
            const deviceOnly = items.find((item) => ids.includes(item.id))?.deviceOnly ?? args.deviceOnly === true;
            for (const id of ids) items.splice(items.findIndex((item) => item.id === id), 1);
            const stamp = Date.now();
            const copies = projectScopes.map((projectScope, index): PasswordItemSummary => ({
              id: `pw-secret-${stamp}-${index}`,
              kind: "secret",
              title: args.name,
              sites: [],
              username: null,
              hasPassword: true,
              hasTotp: false,
              projectScope,
              ...(projectScopes.length > 1 ? { copyGroup: `pw-group-${stamp}` } : {}),
              deviceOnly,
              updatedAt: new Date(stamp).toISOString(),
            }));
            items.push(...copies);
            return copies[0]!;
          }
          const saved: PasswordItemSummary = {
            id: args.id ?? `pw-secret-${items.length + 1}`,
            kind: "secret",
            title: args.name,
            sites: [],
            username: null,
            hasPassword: true,
            hasTotp: false,
            projectScope: args.projectScope,
            deviceOnly: args.deviceOnly === true,
            updatedAt: new Date().toISOString(),
          };
          const index = items.findIndex((item) => item.id === saved.id);
          if (index >= 0) items[index] = saved;
          else items.push(saved);
          return saved;
        },
        remove: async (args: { id: string }) => {
          const index = items.findIndex((item) => item.id === args.id);
          if (index < 0) return false;
          items.splice(index, 1);
          return true;
        },
        importCsv: async () => ({ imported: 0, skippedDuplicate: 0, skippedInvalid: 0 }),
        importSecrets: async (args: { entries: Array<{ name: string }> }) => ({ imported: args.entries.map((entry) => entry.name), replaced: [] }),
        exportSecrets: async () => ({ filePath: "~/Downloads/ade-secrets.env", secretCount: items.filter((item) => item.kind === "secret").length }),
        chooseEnvFile: async () => null,
        projects: async () => ["preview", "website", "mobile"].map((name) => ({ scope: `repo:github.com/ade/${name}`, name, rootPath: `/${name}` })),
        sync: async () => undefined,
      };
    })(),
    storage: {
      getPressure: resolved({
        state: "normal" as const,
        freeBytes: 100 * 1024 ** 3,
        totalBytes: 500 * 1024 ** 3,
        freeFraction: 0.2,
        perRoot: [],
        sampledAt: now,
      }),
      getSnapshot: resolvedArg(createMockStorageSnapshot(now)),
      cleanupPreview: async (targets: Array<{ path: string }>) => {
        const items = (Array.isArray(targets) ? targets : []).map((target, index) => ({
          path: target.path,
          bytes: (index + 1) * 48 * 1024 ** 2,
          label: target.path.includes("/.ade/cache/") ? "Rebuildable cache" : "Old release staging",
          identity: `mock:${index}`,
        }));
        return { items, totalBytes: items.reduce((sum, item) => sum + item.bytes, 0), blocked: [] };
      },
      compressNow: resolvedArg({ filesCompressed: 0, savedBytes: 0 }),
      cleanup: resolvedArg({ removed: [], failed: [], freedBytes: 0 }),
      laneBuildOutputRemoved: async () => ({ at: new Date(Date.now() - 9 * 86_400_000).toISOString(), bytes: 1.3 * 1024 ** 3, folders: ["node_modules", "apps/web/.next"] }),
      deletedLaneChatsSummary: resolved({ chatCount: 813, bytes: 528 * 1024 * 1024, directory: `${MOCK_PROJECT.rootPath}/.ade/transcripts/chat` }),
      runMaintenanceNow: resolved({
        startedAt: now,
        finishedAt: now,
        trigger: "manual" as const,
        actions: [],
        reclaimedBytes: 18 * 1024 ** 2,
        dbSizeBytes: 20 * 1024 ** 2,
      }),
    },
    projectHealth: (() => {
      // Stateful like the brain: an ignored folder leaves the line, a hidden line leaves the list.
      type MockIgnore = { key: string; kind: "folder" | "issue"; issueId: string; path?: string; title: string; ignoredAt: string; seen?: string };
      let ignored: MockIgnore[] = [];
      const report = () => {
        const base = createMockProjectHealthReport(now);
        const folders = new Set(ignored.filter((entry) => entry.kind === "folder").map((entry) => entry.path));
        const issues = (base.issues as ProjectHealthIssue[]).flatMap((issue): ProjectHealthIssue[] => {
          const paths = issue.ignorablePaths;
          const left = paths ? paths.filter((folder) => !folders.has(folder)) : null;
          if (left && left.length === 0) return [];
          const line: ProjectHealthIssue = !paths || !left || left.length === paths.length ? issue : {
            ...issue,
            title: `${left.join(" and ")} ${left.length === 1 ? "has" : "have"} no packages installed`,
            items: (issue.items ?? []).filter((item) => left.some((folder) => item.startsWith(`${folder}:`))),
            ignorablePaths: left,
          };
          // Hidden only while it reads as it did when hidden, like the brain.
          if (ignored.some((entry) => entry.kind === "issue" && entry.issueId === issue.id && entry.seen === line.title)) return [];
          return [line];
        });
        return { ...base, issues, ignored };
      };
      return {
        getReport: async () => report(),
        ignore: async (args: { issueId: string; path?: string | null }) => {
          const at = new Date().toISOString();
          if (args.path) ignored = [...ignored, { key: `folder:${args.issueId}:${args.path}`, kind: "folder", issueId: args.issueId, path: args.path, title: args.path, ignoredAt: at }];
          else {
            const issue = report().issues.find((entry) => entry.id === args.issueId);
            if (issue) ignored = [...ignored.filter((entry) => entry.key !== `issue:${args.issueId}`), { key: `issue:${args.issueId}`, kind: "issue", issueId: args.issueId, title: issue.title, ignoredAt: at, seen: issue.title }];
          }
          return report();
        },
        unignore: async (args: { key: string }) => {
          ignored = ignored.filter((entry) => entry.key !== args.key);
          return report();
        },
      fix: async (args: { fixId: string }) => ({
        ok: true,
        done: [args.fixId === "update-paths" ? "Updated 14 saved paths." : "Done."],
        problems: [],
        report: { ...report(), issues: report().issues.filter((issue) => issue.fix?.id !== args.fixId) },
      }),
      };
    })(),
    archive: createMockArchive(),
    project: {
      openRepo: resolved(MOCK_PROJECT),
      // Add project's first screen reads it to fill the folder field.
      getDefaultParentDir: resolved("/Users/ade/Projects"),
      chooseDirectory: resolvedArg(null),
      browseDirectories: async (args?: { inputPath?: string }) => {
        const inputPath =
          typeof args?.inputPath === "string" &&
          args.inputPath.trim().length > 0
            ? args.inputPath
            : "~/";
        return {
          inputPath,
          resolvedPath: "/tmp/mock",
          directoryPath: "/tmp/mock",
          parentPath: "/tmp",
          exactDirectoryPath: "/tmp/mock",
          openableProjectRoot: "/tmp/mock",
          entries: [],
        };
      },
      getDetail: resolvedArg({
        rootPath: MOCK_PROJECT.rootPath,
        isGitRepo: true,
        branchName: MOCK_PROJECT.gitDefaultBranch,
        dirtyCount: 0,
        dirtyBreakdown: null,
        aheadBehind: null,
        lastCommit: null,
        readmeExcerpt: null,
        languages: [],
        laneCount: null,
        lastOpenedAt: null,
        subdirectoryCount: null,
      }),
      getDroppedPath: (_file: unknown) => "",
      openAdeFolder: resolved(undefined),
      clearLocalData: resolved({
        deletedPaths: [],
        clearedAt: new Date().toISOString(),
      }),
      // `?mockCtoCloud` gives the open project a GitHub origin, so the CTO page can offer ADE Cloud.
      listRecent: async () => (new URLSearchParams(window.location.search).has("mockCtoCloud") || BROWSER_MOCK_SCOUT_PR_LINKS
        ? [{ rootPath: MOCK_PROJECT.rootPath, displayName: MOCK_PROJECT.displayName, lastOpenedAt: new Date().toISOString(), exists: true, kind: "local" as const, gitOriginUrl: BUILTIN_MOCK_PROJECT.gitRemoteUrl }, ...BROWSER_MOCK_RECENT_PROJECTS]
        : BROWSER_MOCK_RECENT_PROJECTS),
      listThisComputer: resolved([]),
      // The preview's own project answers for its repository (a PR link opens it).
      findForRepo: async (args: { repoOwner: string; repoName: string }) =>
        `https://github.com/${args.repoOwner}/${args.repoName}`.toLowerCase() === BUILTIN_MOCK_PROJECT.gitRemoteUrl.toLowerCase()
          ? { rootPath: MOCK_PROJECT.rootPath, displayName: MOCK_PROJECT.displayName }
          : null,
      closeCurrent: resolved(undefined),
      resolveIcon: resolvedArg({
        dataUrl: null,
        sourcePath: null,
        mimeType: null,
      }),
      chooseIcon: resolvedArg(null),
      removeIcon: resolvedArg({
        dataUrl: null,
        sourcePath: null,
        mimeType: null,
      }),
      // Names kept for the session, so a rename shows in the preview's tabs.
      readDisplayNames: async (args: { scopes: string[]; roots: string[] }) => ({
        byScope: Object.fromEntries(args.scopes.flatMap((scope) => (mockDisplayNames.has(scope) ? [[scope, mockDisplayNames.get(scope)!]] : []))),
        byRoot: Object.fromEntries(args.roots.flatMap((root) => (mockDisplayNames.has(root) ? [[root, mockDisplayNames.get(root)!]] : []))),
      }),
      setDisplayName: async (args: { name: string; rootPath?: string | null; gitOriginUrl?: string | null }) => {
        const key = projectRecordScope(args.gitOriginUrl ?? null) ?? args.rootPath ?? null;
        const name = args.name.trim() || null;
        if (key) {
          if (name) mockDisplayNames.set(key, name);
          else mockDisplayNames.delete(key);
        }
        return { saved: projectRecordScope(args.gitOriginUrl ?? null) ? "account" as const : "this-computer" as const, name };
      },
      switchToPath: resolvedArg(MOCK_PROJECT),
      forgetRecent: resolvedArg([]),
      retryOpen: resolvedArg(true),
      reorderRecent: resolvedArg([]),
      setRecentPinned: resolvedArg([]),
      getSnapshot: resolved({
        rootPath: MOCK_PROJECT.rootPath,
        adeDir: `${MOCK_PROJECT.rootPath}/.ade`,
        lastCheckedAt: new Date().toISOString(),
        entries: [],
        health: [],
        cleanup: { changed: false, actions: [] },
        config: {
          sharedPath: `${MOCK_PROJECT.rootPath}/.ade/ade.yaml`,
          localPath: `${MOCK_PROJECT.rootPath}/.ade/local.yaml`,
          secretPath: `${MOCK_PROJECT.rootPath}/.ade/local.secret.yaml`,
          trust: {
            sharedHash: "",
            localHash: "",
          },
        },
      }),
      initializeOrRepair: resolved({ changed: false, actions: [] }),
      runIntegrityCheck: resolved({ changed: false, actions: [] }),
      onMissing: noop,
      onStateEvent: noop,
    },
    machines: {
      connect: browserMockConnectMachine,
      addressFor: async () => null,
    },
    remoteRuntime: {
      checkReachability: async (_id: string) => {
        await new Promise((resolve) => setTimeout(resolve, 600));
        return {
          checkedAt: new Date().toISOString(),
          tone: "success" as const,
          title: "Your other devices can reach Studio Mac.",
          checks: [
            { id: "listener" as const, label: BRAND.NAME, state: "ok" as const, detail: "Accepting connections on port 8787." },
            { id: "relay" as const, label: "Relay", state: "ok" as const, detail: "Connected, and a test connection through it came back." },
            { id: "tailnet" as const, label: "Tailscale", state: "ok" as const, detail: "Devices on your tailnet can reach Studio Mac." },
          ],
        };
      },
      runDoctor: async (id: string) => (id === "mock-windows"
        ? {
            checks: [
              { route: "lan", endpoint: "192.168.1.40:8787", ok: false, error: "Failed to connect to sync endpoint: connect ETIMEDOUT 192.168.1.40:8787", failure: "timeout" },
              { route: "relay", endpoint: "relay.ade-app.dev", ok: false, error: "Sync endpoint closed before the connection opened.", failure: "host_offline" },
            ],
            diagnosis: {
              tone: "danger",
              title: `windows isn't connected to ${BRAND.NAME}'s relay.`,
              fix: `Make sure windows is awake, online, and ${BRAND.NAME} is open there. If it is, open Connections on windows and press Check to see what's blocking it.`,
            },
          }
        : {
            checks: [
              { route: "lan", endpoint: "192.168.1.24:8787", ok: false, error: "Failed to connect to sync endpoint: connect EHOSTUNREACH 192.168.1.24:8787", failure: "unreachable" },
              { route: "tailnet", endpoint: "100.64.0.2:8787", ok: true, latencyMs: 41 },
            ],
            diagnosis: { tone: "success", title: "Studio Mac is reachable through Tailscale." },
            hostStall: { durationMs: 12_400, endedAt: Date.now() - 2 * 60_000, loadAverage1m: 21.3, cpuCount: 8 },
          }),
      listTargets: async () => (browserMockFlag("mockOneMachine") ? [] : [{
        id: "mock-remote",
        name: "Studio Mac",
        hostname: "studio.local",
        transport: "paired" as const,
        pairedMachine: { hostIdentity: "mock-studio", machineKey: "mk_studio_mac" },
        sshUser: null,
        port: null,
        sshKeyPath: null,
        lastSeenArch: "darwin-arm64",
        runtimeBinaryVersion: "0.0.0-browser",
        lastConnectedAt: Date.now(),
      }, ...mockCloudLaneTargets(), ...browserMockOfflineMacConnections().map((entry) => entry.target)]).filter(
        (target) => !mockRemovedTargets.has(target.id) && !(target.pairedMachine?.machineKey && mockRemovedMachines.has(target.pairedMachine.machineKey)),
      ),
      getConnectionSnapshot: (mockBuildConnectionSnapshot = async () => {
        if (browserMockFlag("mockOneMachine")) return { connections: [], connectedCount: 0, updatedAt: Date.now() };
        const connections = [{
          target: {
            id: "mock-remote",
            name: "Studio Mac",
            hostname: "studio.local",
            transport: "paired" as const,
            pairedMachine: { hostIdentity: "mock-studio", machineKey: "mk_studio_mac" },
            sshUser: null,
            port: null,
            sshKeyPath: null,
            lastSeenArch: "darwin-arm64",
            runtimeBinaryVersion: "0.0.0-browser",
            lastConnectedAt: Date.now(),
          },
          state: "connected" as const,
          arch: "darwin-arm64",
          version: browserMockFlag("mockHealthyMachines") ? MOCK_HEALTHY_MACHINE_VERSION : "0.0.0-browser",
          // `?mockMachineDrift`: the Studio's brain was updated alone, its app was not.
          ...(browserMockFlag("mockMachineDrift") ? { appVersion: "0.0.0-app" } : {}),
          route: { kind: "tailnet" as const, endpoint: "100.64.0.2" },
          capabilities: {
            projects: true,
            machineProjects: {
              getDefaultParentDir: true,
              handoffStoragePreflight: true,
              clone: true,
            },
          },
          projects: [],
          lastError: null,
          lastAttemptedAt: Date.now(),
          connectedAt: Date.now(),
          // The Studio froze just before this reconnect (from its hello).
          // `?mockHealthyMachines` leaves the freeze out.
          ...(browserMockFlag("mockHealthyMachines")
            ? {}
            : { hostStall: { durationMs: 12_400, endedAt: Date.now() - 2 * 60_000, loadAverage1m: 21.3, cpuCount: 8 } }),
          // ?mockStorageWait: a project folder there waits on a macOS permission prompt.
          ...(browserMockFlag("mockStorageWait")
            ? {
              hostStorageWait: {
                path: "/Volumes/Dev/Projects/ADE",
                reason: "not_answering" as const,
                since: Date.now() - 20_000,
                platform: "darwin",
              },
            }
            : {}),
        }, {
          target: {
            id: "mock-windows",
            name: browserMockFlag("mockSameNameMachines") ? "Studio Mac" : "windows",
            hostname: "win-box.local",
            transport: "paired" as const,
            pairedMachine: { hostIdentity: "mock-windows" },
            sshUser: null,
            port: null,
            sshKeyPath: null,
            lastSeenArch: "win32-x64",
            runtimeBinaryVersion: "0.0.0-browser",
            lastConnectedAt: Date.now() - 3 * 86_400_000,
          },
          state: "idle" as const,
          arch: "win32-x64",
          version: "0.0.0-browser",
          route: null,
          capabilities: null,
          projects: [],
          lastError: null,
          lastAttemptedAt: Date.now() - 3 * 86_400_000,
          connectedAt: null,
          // `?mockHealthyMachines`: the Windows PC is connected and current too.
          ...(browserMockFlag("mockHealthyMachines")
            ? {
              target: {
                id: "mock-windows",
                name: "Windows PC",
                hostname: "win-box.local",
                transport: "paired" as const,
                pairedMachine: { hostIdentity: "mock-windows" },
                sshUser: null,
                port: null,
                sshKeyPath: null,
                lastSeenArch: "win32-x64",
                runtimeBinaryVersion: MOCK_HEALTHY_MACHINE_VERSION,
                lastConnectedAt: Date.now(),
              },
              state: "connected" as const,
              version: MOCK_HEALTHY_MACHINE_VERSION,
              route: { kind: "lan" as const, endpoint: "192.168.1.40" },
              capabilities: { projects: true },
              lastAttemptedAt: Date.now(),
              connectedAt: Date.now(),
            }
            : {}),
        }, ...browserMockHealthyExtraConnections(), ...browserMockHeldElsewhereConnection(), ...browserMockOfflineMacConnections(), ...mockCloudLaneTargets().map((target) => ({
          target,
          state: "connected" as const,
          arch: "linux-x64",
          version: "0.0.0-browser",
          route: { kind: "relay" as const, endpoint: "relay.ade-app.dev" },
          capabilities: { projects: true },
          projects: [{
            projectId: "mock-cloud-project",
            rootPath: "/home/ade/work/browser-preview",
            displayName: "Browser Preview",
            addedAt: Date.now(),
            lastOpenedAt: Date.now(),
            gitOriginUrl: MOCK_CLOUD_LANE_ORIGIN,
          }],
          lastError: null,
          lastAttemptedAt: Date.now(),
          connectedAt: Date.now(),
        }))].filter(
          (entry) => !mockRemovedTargets.has(entry.target.id) && !(entry.target.pairedMachine?.machineKey && mockRemovedMachines.has(entry.target.pairedMachine.machineKey)),
        );
        return {
          connections,
          connectedCount: connections.filter((entry) => entry.state === "connected").length,
          updatedAt: Date.now(),
        };
      }),
      onConnectionSnapshotChanged: (listener: (snapshot: unknown) => void) => {
        mockConnectionSnapshotListeners.add(listener);
        return () => { mockConnectionSnapshotListeners.delete(listener); };
      },
      listDiscoveredMachines: resolved({ machines: [], diagnostics: [] }),
      saveTarget: async () => {
        mockRemovedTargets.delete("mock-remote");
        emitMockConnectionSnapshot();
        return {
          id: "mock-remote",
          name: "Mock remote",
          hostname: "mock.local",
          sshUser: "ade",
          port: 22,
          sshKeyPath: null,
          lastSeenArch: null,
          runtimeBinaryVersion: null,
          lastConnectedAt: null,
        };
      },
      setAutoConnect: resolvedArg({
        id: "mock-remote",
        name: "Mock remote",
        hostname: "mock.local",
        sshUser: "ade",
        port: 22,
        sshKeyPath: null,
        lastSeenArch: null,
        runtimeBinaryVersion: null,
        lastConnectedAt: null,
        autoConnect: true,
      }),
      removeTarget: async (targetId: string) => {
        mockRemovedTargets.add(targetId);
        emitMockConnectionSnapshot();
        return { removed: true };
      },
      // Connect asks for the host key first; the preview trusts every one.
      getSshHostKeyTrust: resolvedArg({ state: "trusted" }),
      connect: withOfflineMacsConnect(withHeldElsewhereConnect(resolvedArg({
        target: {
          id: "mock-remote",
          name: "Mock remote",
          hostname: "mock.local",
          sshUser: "ade",
          port: 22,
          sshKeyPath: null,
          lastSeenArch: "darwin-arm64",
          runtimeBinaryVersion: "0.0.0-browser",
          lastConnectedAt: Date.now(),
        },
        arch: "darwin-arm64",
        version: "0.0.0-browser",
        projects: [],
      }))),
      listProjects: resolvedArg([{
        projectId: "mock-remote-project",
        rootPath: "/Users/ade/Projects/browser-preview",
        displayName: "Browser Preview",
        addedAt: Date.now(),
        lastOpenedAt: Date.now(),
        gitOriginUrl: "git@github.com:ade/browser-preview.git",
      }]),
      addProject: async (_id: string, rootPath: string) => ({
        projectId: `mock-${
          rootPath
            .replace(/[^a-z0-9]+/gi, "-")
            .replace(/^-|-$/g, "")
            .toLowerCase() || "project"
        }`,
        rootPath,
        displayName:
          rootPath.split(/[\\/]/).filter(Boolean).at(-1) || "Mock project",
        addedAt: Date.now(),
        lastOpenedAt: Date.now(),
        gitOriginUrl: null,
      }),
      browseDirectories: resolvedArg2({
        inputPath: "",
        resolvedPath: "/Users/ade",
        directoryPath: "/Users/ade",
        parentPath: "/Users",
        exactDirectoryPath: "/Users/ade",
        openableProjectRoot: null,
        entries: [],
      }),
      chooseProjectIcon: async (_id: string, _rootPath: string) => null,
      removeProjectIcon: async (_id: string, _rootPath: string) => null,
      getProjectDetail: async (_id: string, rootPath: string) => ({
        rootPath,
        isGitRepo: true,
        branchName: "main",
        dirtyCount: 0,
        dirtyBreakdown: null,
        aheadBehind: { ahead: 0, behind: 0 },
        lastCommit: null,
        readmeExcerpt: null,
        languages: [],
        laneCount: 0,
        lastOpenedAt: null,
        subdirectoryCount: 0,
      }),
      getDefaultParentDir: resolved("/Users/ade/Projects"),
      getHandoffStoragePreflight: resolvedArg2({
        parentDir: "/Users/ade/Projects",
        targetPath: "/Users/ade/Projects/browser-preview",
        freeBytes: 128 * 1024 * 1024 * 1024,
        requiredBytes: 1024 * 1024 * 1024,
        hasEnoughSpace: true,
        targetExists: false,
        blockingErrors: [],
        warnings: [],
      }),
      createProject: async (
        _id: string,
        input: { name: string; parentDir: string },
      ) => {
        const rootPath = `${input.parentDir.replace(/\/+$/g, "")}/${input.name}`;
        return {
          projectId: `mock-${input.name}`,
          rootPath,
          displayName: input.name,
          addedAt: Date.now(),
          lastOpenedAt: Date.now(),
          gitOriginUrl: null,
        };
      },
      cloneProject: async (
        _id: string,
        input: { url: string; parentDir: string; name?: string },
      ) => {
        const name =
          input.name ||
          input.url
            .split(/[/:]/)
            .pop()
            ?.replace(/\.git$/i, "") ||
          "repo";
        const rootPath = `${input.parentDir.replace(/\/+$/g, "")}/${name}`;
        return {
          projectId: `mock-${name}`,
          rootPath,
          displayName: name,
          addedAt: Date.now(),
          lastOpenedAt: Date.now(),
          gitOriginUrl: input.url,
        };
      },
      listMyGitHubRepos: resolvedArg2({ repos: [] }),
      openProject: async (id: string, projectId: string) => ({
        kind: "remote" as const,
        key: remoteProjectBindingKey(id, projectId),
        targetId: id,
        runtimeName: "Mock remote",
        projectId,
        rootPath: "/Users/ade/mock-project",
        displayName: "mock-project",
      }),
      callAction: async (
        _id: string,
        _projectId: string,
        request: RemoteRuntimeActionRequest,
      ) => {
        if (request.domain === "chat" && request.action === "preflightCrossMachineDestination") {
          return {
            domain: request.domain,
            action: request.action,
            result: {
              providerAuthorized: true,
              modelAvailable: true,
              remoteBranchHeadSha: request.args?.sourceHeadSha ?? null,
              existingLaneId: null,
              blockingErrors: [],
              warnings: [],
            },
            statusHints: {},
          };
        }
        if (request.domain === "chat" && request.action === "acceptCrossMachineHandoff") {
          const capsule = request.args?.capsule;
          const handoffId = capsule && typeof capsule === "object" && !Array.isArray(capsule)
            && typeof (capsule as { handoffId?: unknown }).handoffId === "string"
            ? (capsule as { handoffId: string }).handoffId
            : "mock-handoff";
          return {
            domain: request.domain,
            action: request.action,
            result: {
              handoffId,
              laneId: "mock-remote-lane",
              session: {
                id: "mock-remote-chat",
                laneId: "mock-remote-lane",
                provider: "claude",
                model: "claude-sonnet-5",
                status: "active",
                createdAt: new Date().toISOString(),
                lastActivityAt: new Date().toISOString(),
              },
              reusedLane: false,
              reusedSession: false,
            },
            statusHints: {},
          };
        }
        if (_id === "mock-cloud-lane" && request.domain === "lane" && request.action === "list") {
          return { domain: request.domain, action: request.action, result: mockCloudLaneRows().lanes, statusHints: {} };
        }
        if (_id === "mock-cloud-lane" && request.domain === "session" && request.action === "list") {
          return { domain: request.domain, action: request.action, result: mockCloudLaneRows().sessions, statusHints: {} };
        }
        return ({
        domain: request.domain,
        action: request.action,
        result:
          request.domain === "lane" && request.action === "list"
            ? [
                {
                  id: "lane-main",
                  name: "Main",
                  branchName: "main",
                  laneType: "primary",
                },
              ]
            : null,
        statusHints: {},
        });
      },
      streamEvents: resolvedArg({ events: [], nextCursor: 0, hasMore: false }),
      disconnect: resolvedArg({ disconnected: true }),
    },
    keybindings: {
      get: resolved({ definitions: [], overrides: [] }),
      set: resolvedArg({ definitions: [], overrides: [] }),
    },
    sync: {
      getStatus: resolved(BROWSER_MOCK_SYNC_SNAPSHOT),
      getLocalStatus: resolved(BROWSER_MOCK_SYNC_SNAPSHOT),
      checkLocalReachability: async () => {
        await new Promise((resolve) => setTimeout(resolve, 600));
        return {
          checkedAt: new Date().toISOString(),
          tone: "warning" as const,
          title: "Devices on your network or tailnet can reach this computer. Others can't.",
          checks: [
            { id: "listener" as const, label: BRAND.NAME, state: "ok" as const, detail: "Accepting connections on port 8787." },
            {
              id: "relay" as const,
              label: "Relay",
              state: "failed" as const,
              detail: `This computer is not connected to ${BRAND.NAME}'s relay.`,
              fix: `This computer sends its traffic through the Tailscale exit node "mullvad-se". Turn the exit node off, or allow ${BRAND.NAME}'s relay through it.`,
            },
            { id: "tailnet" as const, label: "Tailscale", state: "ok" as const, detail: "Devices on your tailnet can reach this computer." },
            
          ],
        };
      },
      refreshDiscovery: resolved(BROWSER_MOCK_SYNC_SNAPSHOT),
      listDevices: resolved([]),
      updateLocalDevice: resolvedArg(BROWSER_MOCK_LOCAL_DEVICE),
      connectToBrain: resolvedArg(BROWSER_MOCK_SYNC_SNAPSHOT),
      disconnectFromBrain: resolved(BROWSER_MOCK_SYNC_SNAPSHOT),
      forgetDevice: resolvedArg(BROWSER_MOCK_SYNC_SNAPSHOT),
      getTransferReadiness: resolved({
        ready: true,
        blockers: [],
        survivableState: [],
      }),
      transferBrainToLocal: resolved(BROWSER_MOCK_SYNC_SNAPSHOT),
      getPin: resolved({ pin: null }),
      setPin: resolvedArg(BROWSER_MOCK_SYNC_SNAPSHOT),
      generatePin: resolved(BROWSER_MOCK_SYNC_SNAPSHOT),
      clearPin: resolved(BROWSER_MOCK_SYNC_SNAPSHOT),
      getRuntimeName: async () => ({ runtimeName: BROWSER_MOCK_SYNC_SNAPSHOT.runtimeName ?? null }),
      setRuntimeName: async (name: string) => {
        const trimmed = String(name ?? "").trim();
        BROWSER_MOCK_SYNC_SNAPSHOT.runtimeName = trimmed || null;
        return BROWSER_MOCK_SYNC_SNAPSHOT;
      },
      clearRuntimeName: async () => {
        BROWSER_MOCK_SYNC_SNAPSHOT.runtimeName = null;
        return BROWSER_MOCK_SYNC_SNAPSHOT;
      },
      setActiveLanePresence: resolvedArg(undefined),
      onEvent: () => () => {},
    },
    ai: {
      getProviderMachineSettings: async () => browserMockProviderMachineSettings,
      setProviderMachineSettings: async ({ patch }: ProviderMachineSettingsUpdate) => {
        browserMockProviderMachineSettings = {
          ...browserMockProviderMachineSettings,
          settings: { ...browserMockProviderMachineSettings.settings, ...patch },
        };
        return { ...browserMockProviderMachineSettings, piSettingsFileError: null };
      },
      // One value per machine; the preview keeps it for the session.
      // Settings › Chat's Smart decisions asks this; the preview has no Jev.
      jevStatus: resolved(null),
      getContinueAfterRestart: async () => ({ enabled: browserMockContinueAfterRestart }),
      setContinueAfterRestart: async (enabled: boolean) => {
        browserMockContinueAfterRestart = enabled;
        return { enabled };
      },
      getStatus: async () => browserMockAiStatusWithSignIns(BROWSER_MOCK_AI_STATUS),
      getOpenCodeRuntimeDiagnostics: resolved({} as any),
      storeApiKey: resolvedArg(undefined),
      deleteApiKey: resolvedArg(undefined),
      listApiKeys: resolved([]),
      verifyApiKey: resolvedArg({
        provider: "mock",
        ok: false,
        message: "browser",
        verifiedAt: now,
      } as any),
      verifyProviderSignIn: async (args: { provider: string }) => ({
        provider: args.provider,
        state: "unknown" as const,
        reason: "browser",
        account: null,
        checkedAt: now,
      }),
      updateConfig: async (config: any) => {
        const ai = BROWSER_MOCK_PROJECT_CONFIG_SNAPSHOT.effective.ai;
        BROWSER_MOCK_PROJECT_CONFIG_SNAPSHOT.effective = {
          ...BROWSER_MOCK_PROJECT_CONFIG_SNAPSHOT.effective,
          ai: { ...ai, ...config, chat: { ...ai?.chat, ...config?.chat } },
        };
      },
      getProviderContextInventory: async (args: GetProviderContextInventoryArgs) => browserMockProviderContextInventory(args),
      opencodeAuthMethods: resolved({ methods: {} }),
      opencodeOAuthStart: resolvedArg({ url: "", method: "auto", instructions: "" } as any),
      opencodeOAuthCancel: resolvedArg(undefined),
      setOpencodeProviderKey: resolvedArg({ ok: false, error: "browser" } as any),
      clearOpencodeProviderKey: resolvedArg({ ok: false, error: "browser" } as any),
      opencodeAccounts: resolvedArg({ accounts: [] }),
      opencodeAccountActivate: resolvedArg({ ok: false, error: "browser" } as any),
      opencodeAccountRename: resolvedArg({ ok: false, error: "browser" } as any),
      opencodeAccountRemove: resolvedArg({ ok: false, error: "browser" } as any),
      opencodeCloudConnect: resolvedArg({ ok: false, error: "browser" } as any),
      refreshModelsDev: resolved({ lastFetchedAt: null }),
      onOpencodeOAuthStatus: () => () => {},
      piLoginProviders: resolved([]),
      piLoginStart: resolvedArg({ ok: false, error: "browser" } as any),
      piLoginSubmit: resolvedArg({ ok: false, error: "browser" } as any),
      piLoginCancel: resolvedArg(undefined),
      onPiAuthStatus: () => () => {},
      cursorAuthStatus: resolved({
        sdkStatus: "logged-out",
        adeKeyPresent: false,
        loginInProgress: false,
      } as any),
      cursorAuthLogin: resolvedArg({ ok: false, error: "browser" } as any),
      // The agent CLI sign-in (Grok, Devin, Muse, Copilot, Droid, Kimi): a device code or a pasted code, then success.
      cliLoginStart: async (args: any) => browserMockCliLogin.start(args),
      cliLoginStatus: async (args: any) => browserMockCliLogin.read(args?.loginId),
      cliLoginSubmitCode: async (args: any) => browserMockCliLogin.submit(args?.loginId),
      cliLoginCancel: async (args: any) => browserMockCliLogin.cancel(args?.loginId),
      // Antigravity's Google sign-in: waits a few polls, then succeeds (no real Google page).
      antigravitySignInStart: async () => browserMockAntigravitySignIn.start(),
      antigravitySignInStatus: async () => browserMockAntigravitySignIn.read(),
      antigravitySignInCancel: async () => browserMockAntigravitySignIn.cancel(),
      antigravitySignInComplete: async () => browserMockAntigravitySignIn.read(),
      cursorAuthLogout: resolvedArg({ ok: false, error: "browser" } as any),
      cursorAuthCancel: resolvedArg(undefined),
      onCursorAuthStatus: () => () => {},
      cursorCloudOpenChat: resolvedArg({ sessionId: "", session: null } as any),
      cursorCloudWatchMirror: resolvedArg(undefined),
    },
    cloudAgents: {
      list: async (args: { provider: "devin" | "cursor" }) => ({
        provider: args.provider,
        items: [],
        fetchedAt: new Date().toISOString(),
        capabilities: { stop: false, archive: false, vmShell: false, web: false },
        unavailableReason: null,
        models: [],
      }),
      open: resolvedArg({ chatSessionId: "", laneId: "", laneName: null, createdLane: false }),
      stop: resolvedArg({ stopped: true as const }),
      archive: async (args: { archived: boolean }) => ({ archived: args.archived }),
      launch: resolvedArg({ chatSessionId: "", laneId: "", laneName: null, createdLane: false }),
    },
    agentTools: {
      detect: resolved([]),
    },
    devTools: {
      detect: resolved(BROWSER_MOCK_DEVTOOLS_CHECK),
    },
    usage: {
      getAdeStats: getBrowserAdeUsageStats,
      getSnapshot: resolved(BROWSER_USAGE_SNAPSHOT),
      refresh: resolved(BROWSER_USAGE_SNAPSHOT),
      refreshHistory: resolved(BROWSER_USAGE_SNAPSHOT),
      noteDemand: resolved(BROWSER_USAGE_SNAPSHOT),
      checkBudget: resolvedArg({
        allowed: true,
        warnings: [] as string[],
      }),
      getCumulativeUsage: resolvedArg({
        totalTokens: 0,
        totalCostUsd: 0,
        weekKey: "2026-W01",
      }),
      consumeResetCredit: async () => {
        await new Promise((resolve) => setTimeout(resolve, 600));
        return { ok: true as const, status: "reset" as const };
      },
      getBudgetConfig: resolved(BROWSER_MOCK_BUDGET_CONFIG),
      saveBudgetConfig: resolvedArg(BROWSER_MOCK_BUDGET_CONFIG),
      onUpdate: (cb: (snapshot: any) => void) => {
        queueMicrotask(() => {
          try {
            cb(BROWSER_USAGE_SNAPSHOT);
          } catch {
            // noop
          }
        });
        return () => {};
      },
    },
    /**
     * The browser preview has no `ade-scene:` scheme and no window to capture,
     * so `prepare` hands back a blob URL — a separate origin, with the same
     * policy carried by the document's own meta tag — and the other two say so
     * honestly instead of pretending they filed something.
     */
    scene: {
      prepare: async (html: string) =>
        URL.createObjectURL(new Blob([String(html ?? "")], { type: "text/html" })),
      snapshot: resolvedArg(null),
      attachProof: resolvedArg(false),
    },
    computerUse: {
      listArtifacts: resolvedArg([]),
      getOwnerSnapshot: resolvedArg({} as any),
      updateArtifactReview: resolvedArg({} as any),
      readArtifactPreview: resolvedArg(null),
      mediaBaseUrl: resolved(null),
      // The drawer calls these directly; without them the standalone web
      // renderer throws a TypeError on the delete and recover controls.
      deleteArtifacts: resolvedArg({ deleted: [], missing: [], failed: [], freedBytes: 0 }),
      listBrokenArtifacts: resolvedArg([]),
      pruneBrokenArtifacts: resolvedArg({ deleted: [], missing: [], failed: [], freedBytes: 0 }),
      recoverArtifact: resolvedArg({
        id: "browser-proof-recovered",
        kind: "screenshot",
        backendStyle: "local_fallback",
        backendName: `${BRAND.NAME} browser preview`,
        sourceToolName: "recover",
        originalType: "image",
        title: "Recovered proof",
        description: null,
        uri: ".ade/artifacts/browser-proof-recovered.png",
        storageKind: "file",
        mimeType: "image/png",
        metadata: {},
        laneId: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        links: [],
        reviewState: "pending",
        workflowState: "evidence_only",
        reviewNote: null,
        availability: "available",
      }),
      onEvent: () => () => {},
    },
    onboarding: {
      getStatus: resolved({
        completedAt: new Date().toISOString(),
        dismissedAt: null,
        freshProject: false,
      }),
      detectDefaults: resolved({} as any),
      setDismissed: resolvedArg({
        completedAt: null,
        dismissedAt: new Date().toISOString(),
      } as any),
      complete: resolved({
        completedAt: new Date().toISOString(),
        dismissedAt: null,
      }),
    },
    automations: {
      list: resolved(
        USE_ADE_DB_SNAPSHOT && Array.isArray(ADE_DB_AUTOMATIONS?.rules)
          ? ADE_DB_AUTOMATIONS.rules
          : [
              {
                id: "auto-session-review",
                name: "PR follow-up thread",
                description:
                  "When a pull request changes, send a focused follow-up prompt to an automation-owned chat thread.",
                enabled: true,
                mode: "review",
                triggers: [{ type: "git.pr_updated", branch: "main" }],
                trigger: { type: "git.pr_updated", branch: "main" },
                execution: {
                  kind: "agent-session",
                  session: { title: "PR follow-up thread" },
                },
                executor: { mode: "automation-bot" },
                modelConfig: {
                    modelId: "anthropic/claude-sonnet-5",
                    thinkingLevel: "medium",
                  },
                permissionConfig: {
                  providers: {
                    opencode: "edit",
                    claude: "plan",
                    codexSandbox: "workspace-write",
                    allowedTools: ["git", "github"],
                  },
                },
                prompt:
                  "Review the latest PR update and leave a concise follow-up summary with any high-signal next steps.",
                reviewProfile: "incremental",
                toolPalette: ["repo", "git", "github"],
                contextSources: [],
                guardrails: {},
                outputs: { disposition: "comment-only", createArtifact: true },
                verification: {
                  verifyBeforePublish: false,
                  mode: "intervention",
                },
                billingCode: "auto:session-review",
                actions: [],
                running: false,
                lastRunAt: now,
                lastRunStatus: "succeeded",
                confidence: {
                  value: 0.84,
                  label: "high",
                  reason:
                    "Recent runs consistently produced concise PR follow-up notes.",
                },
              },
              {
                id: "auto-clean-up-merged-lanes",
                name: "Clean up merged lanes",
                description: "When a lane is merged, delete it and its local branch so the workspace stays tidy.",
                enabled: true,
                mode: "monitor",
                triggers: [{ type: "lane.merged" }],
                trigger: { type: "lane.merged" },
                execution: {
                  kind: "built-in",
                  builtIn: { actions: [{ type: "delete-lane", laneDeleteOptions: { deleteBranch: true, deleteRemoteBranch: false } }] },
                },
                executor: { mode: "automation-bot" },
                prompt: "",
                reviewProfile: "quick",
                toolPalette: ["git"],
                contextSources: [],
                guardrails: {},
                outputs: { disposition: "comment-only", createArtifact: true },
                verification: { verifyBeforePublish: false, mode: "intervention" },
                billingCode: "auto:clean-up-merged-lanes",
                actions: [{ type: "delete-lane", laneDeleteOptions: { deleteBranch: true, deleteRemoteBranch: false } }],
                running: false,
                lastRunAt: BROWSER_MOCK_FAILED_RUN.startedAt,
                lastRunStatus: "failed",
                confidence: null,
              },
            ],
      ),
      toggle: resolvedArg([]),
      triggerManually: resolvedArg({
        id: "run-1",
        automationId: "auto-session-review",
        chatSessionId: "chat-auto-1",
        triggerType: "manual",
        startedAt: now,
        endedAt: now,
        status: "succeeded",
        executionKind: "agent-session",
        actionsCompleted: 1,
        actionsTotal: 1,
        errorMessage: null,
        spendUsd: 0.42,
        confidence: null,
        triggerMetadata: null,
        summary: "Manual run completed.",
        billingCode: "auto:session-review",
      }),
      planTest: resolvedArg({
        mode: "safe",
        ruleName: "Session review",
        event: "Now, with no event",
        lane: "A new throwaway lane from the default branch.",
        steps: [
          {
            index: 0,
            title: "Agent chat",
            detail: "Default model. Prompt: Review the session.",
            effect: "runs",
            note: "The agent is told this is a test, and not to push, post, or comment.",
            alwaysRun: false,
          },
        ],
        afterwards: ["The test lane stays, so you can look at what it did."],
        problems: [],
        warnings: [],
      }),
      runTest: resolvedArg({
        id: "run-test-1",
        automationId: "auto-session-review",
        chatSessionId: null,
        triggerType: "manual",
        startedAt: now,
        endedAt: null,
        status: "running",
        executionKind: "agent-session",
        actionsCompleted: 0,
        actionsTotal: 1,
        errorMessage: null,
        spendUsd: 0,
        confidence: null,
        triggerMetadata: { test: { mode: "safe", event: "Now, with no event", lanes: [], cleanedUpAt: null } },
        summary: null,
        billingCode: "auto:session-review",
      }),
      cleanUpTestRun: resolvedArg({ removed: [], failed: [] }),
      getHistory: resolvedArg(
        USE_ADE_DB_SNAPSHOT && Array.isArray(ADE_DB_AUTOMATIONS?.runs)
          ? ADE_DB_AUTOMATIONS.runs
          : [
              {
                id: "run-1",
                automationId: "auto-session-review",
                chatSessionId: "chat-auto-1",
                triggerType: "git.pr_updated",
                startedAt: now,
                endedAt: now,
                status: "succeeded",
                executionKind: "agent-session",
                actionsCompleted: 1,
                actionsTotal: 1,
                errorMessage: null,
                spendUsd: 1.32,
                confidence: {
                  value: 0.81,
                  label: "high",
                  reason: "Automation summarized the latest PR update clearly.",
                },
                triggerMetadata: { repository: "ADE", branch: "main" },
                summary:
                  "Summarized the latest PR update and suggested next review points.",
                billingCode: "auto:session-review",
              },
            ],
      ),
      getRunDetail: async (runId: unknown) => (runId === BROWSER_MOCK_FAILED_RUN.id ? {
        run: BROWSER_MOCK_FAILED_RUN,
        rule: null,
        chatSession: null,
        actions: [{
          id: "run-2-step-1",
          runId: BROWSER_MOCK_FAILED_RUN.id,
          actionIndex: 0,
          actionType: "delete-lane",
          startedAt: BROWSER_MOCK_FAILED_RUN.startedAt,
          endedAt: BROWSER_MOCK_FAILED_RUN.endedAt,
          status: "failed",
          errorMessage: BROWSER_MOCK_FAILED_RUN.errorMessage,
          output: BROWSER_MOCK_FAILED_RUN.errorMessage,
        }],
        ingressEvent: null,
      } : {
        run: {
          id: "run-1",
          automationId: "auto-session-review",
          chatSessionId: "chat-auto-1",
          triggerType: "git.pr_updated",
          startedAt: now,
          endedAt: now,
          status: "succeeded",
          executionKind: "agent-session",
          actionsCompleted: 1,
          actionsTotal: 1,
          errorMessage: null,
          spendUsd: 1.32,
          confidence: {
            value: 0.81,
            label: "high",
            reason: "Automation summarized the latest PR update clearly.",
          },
          triggerMetadata: {
            repository: "ADE",
            branch: "main",
            author: "alice",
          },
          summary:
            "Summarized the latest PR update and suggested next review points.",
          billingCode: "auto:session-review",
        },
        rule: null,
        chatSession: {
          sessionId: "chat-auto-1",
          laneId: "lane-1",
          provider: "claude",
          model: "Claude Sonnet 5",
          modelId: "anthropic/claude-sonnet-5",
          title: "PR follow-up thread",
          surface: "automation",
          automationId: "auto-session-review",
          automationRunId: "run-1",
          status: "idle",
          startedAt: now,
          endedAt: now,
          lastActivityAt: now,
          lastOutputPreview:
            "Summarized the latest PR update and suggested next review points.",
          summary: "Automation-owned chat thread for PR follow-up work.",
        },
        actions: [],
        ingressEvent: {
          id: "ingress-1",
          source: "github-relay",
          eventKey: "delivery-1",
          automationIds: ["auto-session-review"],
          triggerType: "git.pr_updated",
          eventName: "pull_request",
          status: "dispatched",
          summary: "PR synchronize event dispatched to matching rules.",
          errorMessage: null,
          cursor: "cursor-1",
          receivedAt: now,
        },
      }),
      // Each rule's history shows only its own runs.
      listRuns: async (args: { automationId?: string } = {}) => (
        USE_ADE_DB_SNAPSHOT && Array.isArray(ADE_DB_AUTOMATIONS?.runs)
          ? ADE_DB_AUTOMATIONS.runs
          : [
              BROWSER_MOCK_FAILED_RUN,
              {
                id: "run-1",
                automationId: "auto-session-review",
                chatSessionId: "chat-auto-1",
                triggerType: "git.pr_updated",
                startedAt: now,
                endedAt: now,
                status: "succeeded",
                executionKind: "agent-session",
                actionsCompleted: 1,
                actionsTotal: 1,
                errorMessage: null,
                spendUsd: 1.32,
                confidence: {
                  value: 0.81,
                  label: "high",
                  reason: "Automation summarized the latest PR update clearly.",
                },
                triggerMetadata: { repository: "ADE", branch: "main" },
                summary:
                  "Summarized the latest PR update and suggested next review points.",
                billingCode: "auto:session-review",
              },
            ]
      ).filter((run: { automationId?: string }) => !args?.automationId || run.automationId === args.automationId),
      getIngressStatus: resolved({
        webhookGateway: {
          enabled: true,
          ready: true,
          status: "online",
          publicUrl: "https://ade-mock.tailnet.ts.net/ade-webhooks",
          localUrl: "http://127.0.0.1:4319/automations/webhook",
          provider: "tailscale",
          tailscale: {
            available: true,
            hostname: "ade-mock.tailnet.ts.net",
            message: "Tailscale is available on ade-mock.tailnet.ts.net.",
          },
          lastCheckedAt: now,
          lastError: null,
        },
        githubRelay: {
          configured: true,
          healthy: true,
          status: "ready",
          apiBaseUrl: "https://relay.mock",
          remoteProjectId: "proj-123",
          lastCursor: "cursor-1",
          lastPolledAt: now,
          lastDeliveryAt: now,
          lastError: null,
        },
        localWebhook: {
          configured: true,
          listening: true,
          status: "listening",
          url: "http://127.0.0.1:4319/automations/webhook",
          githubUrl: "http://127.0.0.1:4319/github-webhooks",
          port: 4319,
          lastDeliveryAt: now,
          lastError: null,
        },
      }),
      refreshWebhookGatewayStatus: resolved({
        enabled: true,
        ready: true,
        status: "online",
        publicUrl: "https://ade-mock.tailnet.ts.net/ade-webhooks",
        localUrl: "http://127.0.0.1:4319/automations/webhook",
        provider: "tailscale",
        tailscale: {
          available: true,
          hostname: "ade-mock.tailnet.ts.net",
          message: "Tailscale is available on ade-mock.tailnet.ts.net.",
        },
        lastCheckedAt: now,
        lastError: null,
      }),
      setWebhookGatewayPublicUrl: resolvedArg({
        enabled: true,
        ready: true,
        status: "online",
        publicUrl: "https://ade-mock.tailnet.ts.net/ade-webhooks",
        localUrl: "http://127.0.0.1:4319/automations/webhook",
        provider: "tailscale",
        tailscale: {
          available: true,
          hostname: "ade-mock.tailnet.ts.net",
          message: "Tailscale is available on ade-mock.tailnet.ts.net.",
        },
        lastCheckedAt: now,
        lastError: null,
      }),
      listIngressEvents: resolvedArg(
        USE_ADE_DB_SNAPSHOT && Array.isArray(ADE_DB_AUTOMATIONS?.ingressEvents)
          ? ADE_DB_AUTOMATIONS.ingressEvents
          : [
              {
                id: "ingress-1",
                source: "github-relay",
                eventKey: "delivery-1",
                automationIds: ["auto-session-review"],
                triggerType: "git.pr_updated",
                eventName: "pull_request",
                status: "dispatched",
                summary: "PR synchronize event dispatched to matching rules.",
                errorMessage: null,
                cursor: "cursor-1",
                receivedAt: now,
              },
            ],
      ),
      parseNaturalLanguage: resolvedArg({
        draft: {
          name: "Mock automation",
          description: "",
          enabled: true,
          mode: "review",
          triggers: [{ type: "manual" }],
          trigger: { type: "manual" },
          execution: { kind: "agent-session", session: {} },
          executor: { mode: "automation-bot" },
          prompt: "Review the latest changes.",
          reviewProfile: "quick",
          toolPalette: ["repo"],
          contextSources: [],
          guardrails: {},
          outputs: { disposition: "comment-only", createArtifact: true },
          verification: { verifyBeforePublish: false, mode: "intervention" },
          billingCode: "auto:mock",
          actions: [],
          legacyActions: [],
        },
        normalized: null,
        confidence: 0.6,
        ambiguities: [],
        resolutions: [],
        issues: [],
        plannerCommandPreview: "codex automation planner preview",
      }),
      validateDraft: resolvedArg({
        ok: true,
        normalized: null,
        issues: [],
        requiredConfirmations: [],
      }),
      saveDraft: resolvedArg({ rule: { id: "mock-rule" }, rules: [] }),
      simulate: resolvedArg({
        normalized: null,
        actions: [],
        notes: ["Mock simulation"],
        issues: [],
      }),
      onEvent: noop,
    },
    actions: {
      listRegistry: resolved([]),
    },
    lanes: {
      // Deleted lanes whose work ADE kept (Recently deleted › Lanes).
      listDeleted: async () => {
        const iso = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
        return [
          { id: "1794120000000-lane-tsl", laneId: "lane-tsl", laneName: "Thread Sharing Links", branchName: "ade/thread-sharing-links", commit: "c0ffee1", baseCommit: "decade1", uncommitted: true, kind: "deleted" as const, deletedAt: iso(0.01), expiresAt: iso(-29.99) },
          { id: "1794000000000-lane-docs", laneId: "lane-docs", laneName: "docs refresh", branchName: "ade/docs-refresh-91aa", commit: "c0ffee2", baseCommit: "decade2", uncommitted: true, kind: "freed" as const, deletedAt: iso(9), expiresAt: iso(-21) },
        ];
      },
      // A restore brings the lane back with the chats that went with it.
      restoreDeleted: async (args: { id?: string } = {}) => {
        const laneId = String(args?.id ?? "").replace(/^\d+-/, "");
        const chats = MOCK_DELETED_CHATS.filter((chat) => chat.withLane && chat.laneId === laneId);
        MOCK_DELETED_CHATS = MOCK_DELETED_CHATS.filter((chat) => !chats.includes(chat));
        return {
          lane: { ...MOCK_LANES[0], id: `${laneId}-restored`, name: chats[0]?.laneName ?? laneId },
          branchName: "ade/thread-sharing-links",
          restoredUncommitted: true,
          warning: null,
          extraBranches: [],
          reopenedChats: chats.map((chat) => ({ chatSessionId: chat.id, title: chat.title })),
          chatsNotReopened: 0,
        };
      },
      removeDeleted: async () => ({ removed: true }),
      // `?mockLaneTemplate` previews the lane template suggestion: a repo with
      // packages and no default template. Without it the call fails, as it
      // does on a runtime that predates the action, and nothing shows.
      getDependencyStatus: async () => {
        if (!browserMockFlag("mockLaneTemplate")) throw new Error("Not available in the browser preview.");
        return {
          projectRoot: MOCK_PROJECT.rootPath,
          platform: "darwin",
          folders: [{
            manager: "npm",
            lockfile: "package-lock.json",
            dir: ".",
            installCommand: "npm install",
            installDir: "node_modules",
            installed: true,
            outOfDate: false,
            outOfDateReason: null,
            tracksInstall: true,
            fingerprint: "mock",
          }],
          truncated: false,
          updateCommand: null,
          defaultTemplateId: null,
          templateCount: 0,
          checkedAt: new Date().toISOString(),
        };
      },
      list: async (_args?: any, binding?: any) => (isMockCloudLaneBinding(binding) ? mockCloudLaneRows().lanes : MOCK_LANES),
      listSnapshots: async () =>
        MOCK_LANES.map((lane) => makeLaneSnapshot(lane)),
      create: resolvedArg({ id: "mock", name: "mock" }),
      importBranch: resolvedArg({ id: "mock", name: "mock" }),
      previewBranchSwitch: resolvedArg({
        laneId: "mock",
        currentBranchRef: "main",
        targetBranchRef: "main",
        mode: "existing",
        dirty: false,
        duplicateLaneId: null,
        duplicateLaneName: null,
        activeWork: [],
        targetProfile: null,
      }),
      switchBranch: resolvedArg({
        lane: MOCK_LANES[0],
        previousBranchRef: "main",
        activeWork: [],
      }),
      rename: resolvedArg(undefined),
      renameBranch: async (args: { laneId: string; branchName?: string; dryRun?: boolean }) => {
        const lane = MOCK_LANES.find((entry) => entry.id === args.laneId);
        // Bare names, as the real API answers: never `refs/heads/…`.
        const current = branchNameFromLaneRef(String(lane?.branchRef ?? "ade/mock-branch"));
        if (args.dryRun || !args.branchName || !lane) return { branchRef: current, renamed: false, blocked: null };
        lane.branchRef = args.branchName;
        return { branchRef: args.branchName, renamed: true, blocked: null };
      },
      checkBranchName: async (args: { name: string }) => {
        const branchName = args.name.trim();
        const taken = MOCK_LANES
          .map((entry) => branchNameFromLaneRef(String(entry.branchRef ?? "")))
          .find((name) => name && name.toLowerCase() === branchName.toLowerCase());
        return {
          branchName,
          problem: taken ? `Branch "${taken}" already exists. Choose a different branch name.` : null,
        };
      },
      updateAppearance: resolvedArg(undefined),
      archive: resolvedArg(undefined),
      archiveAndReclaim: resolvedArg({
        laneId: "",
        reclaimedBytes: 0,
        worktreeRemoved: true,
        generatedDataRemoved: true,
        warnings: [],
      }),
      unarchive: resolvedArg({ lane: MOCK_LANES[0], worktreeRecreated: false }),
      delete: resolvedArg(undefined),
      listDeleteProgress: resolved([]),
      cancelDelete: resolvedArg({
        cancelled: false,
        reason: "no active delete",
      }),
      cancelGitWrite: resolvedArg({ cancelled: false }),
      getDeleteRisk: resolvedArg({
        laneId: "mock",
        branchRef: null,
        dirty: false,
        hasUnpushedCommits: false,
        unpushedCommitCount: 0,
        remoteBranchExists: false,
        activeChatCount: 0,
        activePtyCount: 0,
        activeWatcherCount: 0,
        envInitialized: false,
      }),
      getReclaimRisk: resolvedArg({
        laneId: "",
        laneName: "Lane",
        branchRef: null,
        worktreePath: "",
        dirty: false,
        hasUnpushedCommits: false,
        unpushedCommitCount: 0,
        remoteBranchExists: false,
        activeChatCount: 0,
        activePtyCount: 0,
        activeWatcherCount: 0,
        envInitialized: false,
        worktreeBytes: 0,
        generatedBytes: 0,
        reclaimableBytes: 0,
        worktreeAvailable: false,
        blockedReasons: [],
        lastFailure: null,
        retryCount: 0,
      }),
      onDeleteEvent: noop,
      onLifecycleEvent: noop,
      rebaseStart: resolvedArg({
        runId: "mock-run",
        run: {
          runId: "mock-run",
          rootLaneId: "mock",
          pushMode: "none",
          state: "completed",
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          actor: "user",
          baseBranch: "main",
          lanes: [],
          currentLaneId: null,
          failedLaneId: null,
          error: null,
          pushedLaneIds: [],
          canRollback: false,
        },
      }),
      rebasePush: resolvedArg({
        runId: "mock-run",
        rootLaneId: "mock",
        pushMode: "none",
        state: "completed",
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        actor: "user",
        baseBranch: "main",
        lanes: [],
        currentLaneId: null,
        failedLaneId: null,
        error: null,
        pushedLaneIds: [],
        canRollback: false,
      }),
      rebaseRollback: resolvedArg({
        runId: "mock-run",
        rootLaneId: "mock",
        pushMode: "none",
        state: "aborted",
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        actor: "user",
        baseBranch: "main",
        lanes: [],
        currentLaneId: null,
        failedLaneId: null,
        error: null,
        pushedLaneIds: [],
        canRollback: false,
      }),
      rebaseAbort: resolvedArg({
        runId: "mock-run",
        rootLaneId: "mock",
        pushMode: "none",
        state: "aborted",
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        actor: "user",
        baseBranch: "main",
        lanes: [],
        currentLaneId: null,
        failedLaneId: null,
        error: null,
        pushedLaneIds: [],
        canRollback: false,
      }),
      rebaseSubscribe: noop,
      openFolder: resolvedArg(undefined),
      revealWorktree: resolvedArg(undefined),
      revealLeftoverWorktree: resolvedArg(undefined),
      deleteLeftoverWorktree: resolvedArg({ removed: false }),
      initEnv: resolvedArg({
        laneId: "mock",
        steps: [],
        startedAt: now,
        completedAt: now,
        overallStatus: "completed",
      }),
      getEnvStatus: resolvedArg(null),
      getOverlay: resolvedArg({}),
      onEnvEvent: noop,
      listTemplates: resolved([]),
      getTemplate: resolvedArg(null),
      getNewLaneDefaults: async () => MOCK_NEW_LANE_DEFAULTS,
      setNewLaneDefaults: async (args: { defaults: any }) => {
        const { startProjects = MOCK_NEW_LANE_DEFAULTS.startProjects, ...patch } = args.defaults;
        const defaults = { ...MOCK_NEW_LANE_DEFAULTS.defaults, ...patch };
        MOCK_NEW_LANE_DEFAULTS = {
          ...MOCK_NEW_LANE_DEFAULTS,
          startProjects,
          defaults,
          branchPrefix: renderLaneBranchPrefix(defaults.branchPattern, MOCK_NEW_LANE_DEFAULTS.branchUser),
        };
        MOCK_NEW_LANE_DEFAULTS = { ...MOCK_NEW_LANE_DEFAULTS, branchNames: { ...MOCK_NEW_LANE_DEFAULTS.branchNames, everywhere: defaults } };
        return MOCK_NEW_LANE_DEFAULTS;
      },
      setComputerBranchNames: async (branchNames: any) => {
        MOCK_NEW_LANE_DEFAULTS = { ...MOCK_NEW_LANE_DEFAULTS, branchNames };
        return MOCK_NEW_LANE_DEFAULTS;
      },
      getDefaultTemplate: resolvedArg(null),
      setDefaultTemplate: resolvedArg(undefined),
      applyTemplate: resolvedArg({
        laneId: "mock",
        steps: [],
        startedAt: now,
        completedAt: now,
        overallStatus: "completed",
      }),
      portGetLease: resolvedArg(null),
      portListLeases: resolved([]),
      portAcquire: resolvedArg({
        laneId: "mock",
        rangeStart: 3000,
        rangeEnd: 3099,
        status: "active",
        leasedAt: now,
      }),
      portRelease: resolvedArg(undefined),
      portListConflicts: resolved([]),
      portRecoverOrphans: resolved([]),
      onPortEvent: noop,
      proxyGetStatus: resolved({
        running: false,
        proxyPort: 8080,
        routes: [],
      }),
      proxyStart: resolvedArg({
        running: true,
        proxyPort: 8080,
        routes: [],
        startedAt: now,
      }),
      proxyStop: resolvedArg(undefined),
      proxyAddRoute: resolvedArg({
        laneId: "mock",
        hostname: "mock.localhost",
        targetPort: 3000,
        status: "active",
        createdAt: now,
      }),
      proxyRemoveRoute: resolvedArg(undefined),
      proxyGetPreviewInfo: resolvedArg({
        laneId: "mock",
        hostname: "mock.localhost",
        previewUrl: "http://mock.localhost:8080",
        proxyPort: 8080,
        targetPort: 3000,
        active: false,
      }),
      proxyOpenPreview: resolvedArg(undefined),
      oauthGetStatus: resolved({
        enabled: false,
        routingMode: "state-parameter" as const,
        activeSessions: [],
        callbackPaths: [],
      }),
      oauthUpdateConfig: resolvedArg(undefined),
      oauthGenerateRedirectUris: resolvedArg([
        { provider: "google", uris: [] as string[], instructions: "" },
      ]),
      oauthEncodeState: resolvedArg("ade:mock"),
      oauthDecodeState: resolvedArg(null),
      oauthListSessions: resolved([]),
      onOAuthEvent: noop,
      diagnosticsGetStatus: resolved({
        lanes: [],
        proxyRunning: false,
        proxyPort: 8080,
        totalRoutes: 0,
        activeConflicts: 0,
        fallbackLanes: [] as string[],
      }),
      diagnosticsGetLaneHealth: async (args: { laneId: string }) =>
        typeof args?.laneId === "string"
          ? mockBrowserLaneHealth(args.laneId)
          : null,
      diagnosticsRunHealthCheck: async (args: { laneId: string }) =>
        mockBrowserLaneHealth(
          typeof args?.laneId === "string" ? args.laneId : "mock",
        ),
      diagnosticsRunFullCheck: resolved([]),
      diagnosticsActivateFallback: resolvedArg(undefined),
      diagnosticsDeactivateFallback: resolvedArg(undefined),
      onDiagnosticsEvent: noop,
      onProxyEvent: noop,
    },
    sessions: {
      getLifecycleSettings: resolved({ autoSettleLaneSessionsOnPrMerge: true, releaseLaneResourcesOnSettle: false }),
      updateLifecycleSettings: resolvedArg({ autoSettleLaneSessionsOnPrMerge: true, releaseLaneResourcesOnSettle: false }),
      list: async (args: any = {}, binding?: any) => {
        // `?mockCloudLaneMachine=1`: the cloud lane computer answers with its own chat, not this machine's.
        let rows = isMockCloudLaneBinding(binding) ? mockCloudLaneRows().sessions : MOCK_SESSIONS;
        if (typeof args?.laneId === "string" && args.laneId.trim()) {
          rows = rows.filter(
            (session) => session.laneId === args.laneId.trim(),
          );
        }
        if (typeof args?.status === "string" && args.status.trim()) {
          rows = rows.filter(
            (session) => session.status === args.status.trim(),
          );
        }
        const limit = Number.isFinite(args?.limit)
          ? Math.max(1, Math.floor(args.limit))
          : rows.length;
        // Copies, as the host sends: the demo updates rows in place, and the
        // Work list only redraws a row whose object changed.
        return rows.slice(0, limit).map((row) => ({ ...row }));
      },
      get: async (sessionId: string) =>
        MOCK_SESSIONS.find((session) => session.id === sessionId) ?? null,
      delete: resolvedArg(undefined),
      updateMeta: resolvedArg(null),
      readTranscriptTail: async (args: any = {}) => {
        const sessionId = String(args?.sessionId ?? "").trim();
        const lines = getMockChatTranscriptEvents(sessionId).map((entry) =>
          JSON.stringify(entry),
        );
        const raw = lines.join("\n");
        const maxBytes = Number.isFinite(args?.maxBytes)
          ? Math.max(0, Math.floor(args.maxBytes))
          : raw.length;
        return raw.length > maxBytes
          ? raw.slice(Math.max(0, raw.length - maxBytes))
          : raw;
      },
      getDelta: resolvedArg(null),
      onChanged: (listener: (event: { sessionId: string; reason: "meta-updated" | "created" }) => void) => {
        browserMockSessionListeners.add(listener);
        return () => browserMockSessionListeners.delete(listener);
      },
    },
    bots: (() => {
      let rows = browserMockBotRows();
      const listeners = new Set<(event: BotEvent) => void>();
      const emit = (event: BotEvent) => {
        for (const listener of listeners) listener(event);
      };
      const ade = () => (window as any).ade;
      return {
        list: async () => ({ ok: true as const, value: parseBotRows(rows) }),
        // `?mockNoAdopt`: a build whose brain has no "Make this a scout" yet.
        adoptChat: browserMockFlag("mockNoAdopt") ? undefined : async (args: { target: BotMachineTarget; sessionId: string; name: string; look?: BotLook | null }) => {
          await new Promise((resolve) => setTimeout(resolve, 300));
          const chats = browserMockPersonalChats;
          const index = chats.findIndex((chat) => chat.sessionId === args.sessionId);
          if (index < 0) throw new Error(`Chat session '${args.sessionId}' was not found.`);
          chats.splice(index, 1);
          const id = `bot_${Date.now().toString(36).padEnd(26, "d").slice(0, 26)}` as BotId;
          const updatedAt = new Date().toISOString();
          const put = (key: string, value: unknown) => {
            rows = [...rows.filter((row) => row.key !== key), { scope: BOT_SETTING_SCOPE, key, value, updatedAt }];
          };
          put(botSettingKey("bot", id), { v: 1, id, kind: "bot", name: args.name, look: args.look, createdAt: updatedAt, createdBy: { kind: "person" }, deletedAt: null });
          put(botSettingKey("home", id), { kind: "machine", deviceId: "browser-mock-device", name: THIS_MACHINE_NAME, chosenAt: updatedAt });
          put(botSettingKey("status", id), { v: 1, homeDeviceId: "browser-mock-device", sessionId: args.sessionId, lastReplySeq: 1, lastReplyAt: updatedAt, needsYou: false, needsYouSince: null, working: false, activity: null, updatedAt });
          emit({ kind: "registry" });
          return { botId: id, sessionId: args.sessionId };
        },
        registryWrite: async (write: BotRegistryChange) => {
          const updatedAt = new Date().toISOString();
          const put = (key: string, value: unknown) => {
            rows = [...rows.filter((row) => row.key !== key), { scope: BOT_SETTING_SCOPE, key, value, updatedAt }];
          };
          if (write.part === "pins") {
            put(BOT_PINS_SETTING_KEY, write.value);
            emit({ kind: "registry" });
            return { ok: true as const, value: true as const };
          }
          put(botSettingKey(write.part, write.botId), write.value);
          if (write.part === "deleted") {
            const record = rows.find((row) => row.key === botSettingKey("bot", write.botId));
            if (record) put(record.key, { ...(record.value as object), deletedAt: write.value.deletedAt });
          }
          emit({ kind: "registry" });
          return { ok: true as const, value: true as const };
        },
        call: async (request: BotsCallRequest, target: BotMachineTarget): Promise<any> => {
          await new Promise((resolve) => setTimeout(resolve, 120));
          if (!target?.machineId?.trim()) {
            throw new Error(`${BRAND.NAME} doesn't know which computer this ${BRAND.BOT_NOUN} lives on, so it sent nothing. Choose its home in its settings.`);
          }
          const { botId, method, args } = request;
          if (botId === BROWSER_MOCK_BOT_IDS.inbox) {
            throw new Error(`${BROWSER_MOCK_OFFLINE_BOT_HOME} is offline. This ${BRAND.BOT_NOUN} lives there, so it answers once that computer is back.`);
          }
          if (botId === BROWSER_MOCK_BOT_IDS.research && method === "chat.send") {
            return { queued: true, messageId: `send_mock_${Date.now().toString(36)}`, wake: { state: "waking", launchId: null } };
          }
          const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
          switch (method) {
            case "ensureSession": {
              // `?mockSlowScout=8000`: the scout's home answers the opening call this late.
              const late = BROWSER_MOCK_SLOW_SCOUT_MS;
              if (late > 0) await new Promise((resolve) => setTimeout(resolve, late));
              {
                const session = await ade().cto.ensureSession(args ?? {});
                // The chat its status names, as a real home answers.
                return { ...session, id: browserMockScoutSessionId(botId) };
              }
            }
            case "getState": return await ade().cto.getState({});
            case "getMemory": return await ade().cto.getMemory();
            case "getAttention": return await ade().cto.getAttention();
            case "getNeeds": return await ade().cto.getNeeds();
            case "updateIdentity": return await ade().cto.updateIdentity((args as any)?.patch ?? {});
            case "ask": return { accepted: true, requestId: (args as any)?.requestId ?? "mock", delivery: "live" };
            // Release Scout has the iPhone and a browser open in its scouts space;
            // the CTO has the browser open in its project's main checkout.
            case "computerView": return {
              botId,
              sessionId: `${botId}-chat`,
              laneId: botId === BROWSER_MOCK_BOT_IDS.cto ? "lane-main" : null,
              toolUse: botId === BROWSER_MOCK_BOT_IDS.release
                ? [
                    { tool: "ios-simulator", target: "iPhone 17 Pro", since: minutesAgo(18), lastUsedAt: minutesAgo(2), held: true },
                    { tool: "browser", since: minutesAgo(40), lastUsedAt: minutesAgo(9), held: false },
                  ]
                : botId === BROWSER_MOCK_BOT_IDS.cto
                  ? [{ tool: "browser", since: minutesAgo(25), lastUsedAt: minutesAgo(3), held: false }]
                  : [],
              // A CTO's lane screen; Release Scout's own screen on its home (Studio Mac).
              screen: botId === BROWSER_MOCK_BOT_IDS.cto
                ? { ownerId: "lane-main", ownerKind: "lane", projectId: "mock-project", product: "Mac Desktop", seat: "mac", width: 1440, height: 900, windows: [{ id: 1, title: "Login test - Safari", appName: "Safari", minimized: false }], streaming: false, recording: false }
                : botId === BROWSER_MOCK_BOT_IDS.release
                  ? { ownerId: BROWSER_MOCK_BOT_IDS.release, ownerKind: "bot", projectId: "daex-bots-scope", product: "Linux Desktop", seat: "linux", width: 1280, height: 800, windows: [{ id: 7, title: "TestFlight - App Store Connect", appName: "Firefox", minimized: false }, { id: 8, title: null, appName: "Terminal", minimized: true }], streaming: true, recording: false }
                  : null,
            };
            // Release Scout's open PRs and proof (its Activity folds them in).
            case "chat.listOutputs": return botId === BROWSER_MOCK_BOT_IDS.release
              ? {
                  prs: [
                    { id: "mock-scout-pr-1", laneId: "lane-main", projectId: "mock", repoOwner: "daex", repoName: "daex", githubPrNumber: 2911, githubUrl: "https://github.com/daex/daex/pull/2911", githubNodeId: null, title: "Release notes for 1.4", state: "open", baseBranch: "main", headBranch: "release-notes-1-4", checksStatus: "passing", reviewStatus: "requested", additions: 120, deletions: 8, lastSyncedAt: minutesAgo(3), createdAt: minutesAgo(50), updatedAt: minutesAgo(3) },
                    { id: "mock-scout-pr-2", laneId: "lane-main", projectId: "mock", repoOwner: "daex", repoName: "daex", githubPrNumber: 2908, githubUrl: "https://github.com/daex/daex/pull/2908", githubNodeId: null, title: "Bump the iOS build number", state: "draft", baseBranch: "main", headBranch: "ios-build-bump", checksStatus: "pending", reviewStatus: "none", additions: 2, deletions: 2, lastSyncedAt: minutesAgo(30), createdAt: minutesAgo(80), updatedAt: minutesAgo(30) },
                    { id: "mock-scout-pr-3", laneId: "lane-main", projectId: "mock", repoOwner: "daex", repoName: "daex", githubPrNumber: 2890, githubUrl: "https://github.com/daex/daex/pull/2890", githubNodeId: null, title: "Changelog for 1.3.2", state: "merged", baseBranch: "main", headBranch: "changelog-1-3-2", checksStatus: "passing", reviewStatus: "approved", additions: 40, deletions: 0, lastSyncedAt: minutesAgo(600), createdAt: minutesAgo(900), updatedAt: minutesAgo(600) },
                  ],
                  proof: [
                    { id: "mock-scout-proof-1", kind: "screenshot", backendStyle: "local_fallback", backendName: "mock", sourceToolName: null, originalType: null, title: "TestFlight build 812 on iPhone 17 Pro", description: "The release build opens to the Scouts tab.", uri: "/mock/proof/testflight.png", storageKind: "file", mimeType: "image/png", metadata: {}, createdAt: minutesAgo(6), links: [{ id: "l1", artifactId: "mock-scout-proof-1", ownerKind: "chat_session", ownerId: "mock-scout-child-2", relation: "produced_by", metadataJson: null, createdAt: minutesAgo(6) }], reviewState: "pending", workflowState: "evidence_only", reviewNote: null },
                    { id: "mock-scout-proof-2", kind: "video_recording", backendStyle: "local_fallback", backendName: "mock", sourceToolName: null, originalType: null, title: "Release notes page, scrolled", description: null, uri: "/mock/proof/notes.mp4", storageKind: "file", mimeType: "video/mp4", metadata: {}, createdAt: minutesAgo(15), links: [{ id: "l2", artifactId: "mock-scout-proof-2", ownerKind: "chat_session", ownerId: "mock-scout-child-1", relation: "produced_by", metadataJson: null, createdAt: minutesAgo(15) }], reviewState: "pending", workflowState: "evidence_only", reviewNote: null },
                  ],
                }
              : { prs: [], proof: [] };
            // The home's models: the mock machine's personal-chat catalog.
            case "chat.modelCatalog": return browserMockPersonalChatModelCatalog;
            case "chat.getImageDataUrl": return {
              dataUrl: `data:image/svg+xml;utf8,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='640' height='400'><rect width='640' height='400' fill='#1d2433'/><rect x='250' y='40' width='140' height='300' rx='22' fill='#0b0f17' stroke='#3b4560' stroke-width='3'/><text x='320' y='200' font-family='-apple-system,sans-serif' font-size='16' fill='#c8d0e0' text-anchor='middle'>Scouts</text><text x='320' y='372' font-family='-apple-system,sans-serif' font-size='13' fill='#8a93a8' text-anchor='middle'>Build 812 · iPhone 17 Pro (mock)</text></svg>")}`,
            };
            // The events a scout's chat buffered: replay persisted mock events past cursor.
            case "chat.streamEvents": {
              const sid = browserMockScoutSessionId(botId);
              const sent = browserMockSentEvents.get(sid) ?? [];
              const cursor = Math.max(0, Number((args as any)?.cursor ?? 0) || 0);
              return { events: sent.slice(cursor), nextCursor: sent.length, hasMore: false };
            }
            // `?mockScoutPrLinks`: the CTO scout started two of the project's chats.
            case "chat.listChildren": if (botId === BROWSER_MOCK_BOT_IDS.cto && BROWSER_MOCK_SCOUT_PR_LINKS) {
              return [
                { sessionId: "mock-session-claude-1", title: "Claude · Browser preview parity", provider: "claude", model: "opus", status: "active", statusNote: "Polishing the browser mocks", startedAt: minutesAgo(50), lastActivityAt: minutesAgo(1), laneId: "lane-main", parentSessionId: `${botId}-chat` },
                { sessionId: "mock-session-codex-1", title: "Codex · Fix the token refresh that signs people out after the laptop sleeps overnight", provider: "codex", model: "gpt-5", status: "active", awaitingInput: true, statusNote: "Wants a decision on the token refresh", startedAt: minutesAgo(70), lastActivityAt: minutesAgo(5), laneId: "lane-auth", parentSessionId: `${botId}-chat` },
              ];
            }
            return botId === BROWSER_MOCK_BOT_IDS.release
              ? [
                  { sessionId: "mock-scout-child-1", title: "Cut the 1.4 release notes", provider: "claude", model: "opus", status: "active", statusNote: "Reading the merged PRs since 1.3", startedAt: minutesAgo(14), lastActivityAt: minutesAgo(1), laneId: "lane-main", laneName: "Primary", parentSessionId: `${botId}-chat` },
                  { sessionId: "mock-scout-child-2", title: "Check the TestFlight build", provider: "codex", model: "gpt-5", status: "active", awaitingInput: true, statusNote: "Wants to know which build to send", startedAt: minutesAgo(70), lastActivityAt: minutesAgo(35), laneId: "lane-main", laneName: "Primary", parentSessionId: `${botId}-chat` },
                ]
              : [];
            default: {
              if (method.startsWith("chat.")) {
                const fn = ade().agentChat?.[method.slice("chat.".length)];
                return typeof fn === "function" ? await fn(args) : null;
              }
              // Memory, skills and the prompt: the CTO mock's own methods.
              const fn = ade().cto?.[method];
              return typeof fn === "function" ? await fn(args ?? {}) : null;
            }
          }
        },
        onEvent: (cb: (event: BotEvent) => void) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
      };
    })(),
    personalChats: {
      call: async ({ action, args = {} }: any, target?: { machineId: string }) => {
        let result: any = null;
        // `?mockUnreadMachine`: one of the other machines does not answer.
        if (action === "list" && browserMockFlag("mockUnreadMachine") && target?.machineId === "mock-remote") throw new Error("The machine did not answer.");
        if (action === "list") {
          result = browserMockPersonalChats.filter(
            (chat) => args.includeArchived === true || !chat.archivedAt,
          );
        }
        if (action === "modelCatalog") result = browserMockPersonalChatModelCatalog;
        if (action === "slashCommands") result = [];
        if (action === "setPinned") {
          const chat = browserMockPersonalChats.find((entry) => entry.sessionId === args.sessionId);
          if (chat) chat.pinned = args.pinned === true;
          result = chat ?? null;
        }
        if (action === "models") result = [];
        if (action === "create") {
          const now = new Date().toISOString();
          result = {
            sessionId: `personal-browser-${Date.now()}-${++browserMockPersonalChatSequence}`,
            title: args.title ?? null,
            goal: null,
            summary: null,
            lastOutputPreview: null,
            provider: args.provider ?? "codex",
            model: args.model ?? DEFAULT_BROWSER_MOCK_CODEX_MODEL,
            modelId: args.modelId ?? DEFAULT_BROWSER_MOCK_CODEX_MODEL,
            status: "idle",
            surface: "personal",
            permissionMode: args.permissionMode ?? "default",
            reasoningEffort: args.reasoningEffort ?? null,
            fastMode: args.fastMode === true,
            startedAt: now,
            endedAt: null,
            archivedAt: null,
            createdAt: now,
            updatedAt: now,
            lastActivityAt: now,
          };
          browserMockPersonalChats.unshift(result);
          browserMockPersonalChatEvents.set(result.sessionId, []);
        }
        if (action === "getSummary") result = browserMockPersonalChats.find((chat) => chat.sessionId === args.sessionId) ?? null;
        if (action === "read") {
          const events = browserMockPersonalChatEvents.get(args.sessionId) ?? [];
          const entries: any[] = events.flatMap((envelope): any[] => {
            if (envelope.event?.type === "user_message") {
              return [{
                role: "user",
                text: envelope.event.text ?? "",
                displayText: envelope.event.displayText,
                timestamp: envelope.timestamp,
                turnId: envelope.event.turnId,
                messageId: envelope.event.messageId,
              }];
            }
            if (envelope.event?.type === "text") {
              return [{
                role: "assistant",
                text: envelope.event.text ?? "",
                timestamp: envelope.timestamp,
                turnId: envelope.event.turnId,
                itemId: envelope.event.itemId,
              }];
            }
            return [];
          });
          const limit = Number.isFinite(args.limit) ? Math.max(1, Math.floor(args.limit)) : entries.length;
          result = entries.slice(-limit);
        }
        if (action === "send") {
          const chat = browserMockPersonalChats.find((entry) => entry.sessionId === args.sessionId);
          const turnId = `personal-turn-${Date.now()}-${++browserMockPersonalChatSequence}`;
          const timestamp = new Date().toISOString();
          const text = String(args.text ?? "").trim();
          const responseText = text
            ? `Browser preview received: ${text}`
            : "Browser preview received your message.";
          if (chat) {
            Object.assign(chat, {
              status: "idle",
              lastOutputPreview: responseText,
              updatedAt: timestamp,
              lastActivityAt: timestamp,
            });
            appendBrowserMockPersonalChatEvent(chat.sessionId, {
              type: "user_message",
              text,
              displayText: args.displayText ?? text,
              attachments: args.attachments ?? [],
              turnId,
              messageId: `personal-message-${++browserMockPersonalChatSequence}`,
            });
            appendBrowserMockPersonalChatEvent(chat.sessionId, { type: "status", turnStatus: "started", turnId });
            appendBrowserMockPersonalChatEvent(chat.sessionId, {
              type: "text",
              text: responseText,
              turnId,
              itemId: `personal-text-${++browserMockPersonalChatSequence}`,
            });
            appendBrowserMockPersonalChatEvent(chat.sessionId, { type: "status", turnStatus: "completed", turnId });
            appendBrowserMockPersonalChatEvent(chat.sessionId, {
              type: "done",
              turnId,
              status: "completed",
              model: chat.model,
              modelId: chat.modelId,
            });
          }
          result = { accepted: Boolean(chat), sessionId: args.sessionId, turnId };
        }
        if (action === "steer") {
          const chat = browserMockPersonalChats.find((entry) => entry.sessionId === args.sessionId);
          const steerId = `personal-steer-${Date.now()}-${++browserMockPersonalChatSequence}`;
          if (chat) {
            appendBrowserMockPersonalChatEvent(chat.sessionId, {
              type: "user_message",
              text: String(args.text ?? ""),
              displayText: args.displayText ?? args.text ?? "",
              attachments: args.attachments ?? [],
              steerId,
              deliveryState: "queued",
            });
            chat.lastActivityAt = new Date().toISOString();
          }
          result = { queued: Boolean(chat), sessionId: args.sessionId, steerId };
        }
        if (action === "interrupt") {
          const chat = browserMockPersonalChats.find((entry) => entry.sessionId === args.sessionId);
          const turnId = `personal-interrupt-${Date.now()}-${++browserMockPersonalChatSequence}`;
          if (chat) {
            chat.status = "idle";
            chat.lastActivityAt = new Date().toISOString();
            appendBrowserMockPersonalChatEvent(chat.sessionId, { type: "status", turnStatus: "interrupted", turnId });
            appendBrowserMockPersonalChatEvent(chat.sessionId, { type: "done", turnId, status: "interrupted" });
          }
          result = { interrupted: Boolean(chat), sessionId: args.sessionId };
        }
        if (action === "approve" || action === "respondToInput") {
          const chat = browserMockPersonalChats.find((entry) => entry.sessionId === args.sessionId);
          const normalizedDecision = String(args.decision ?? "").toLowerCase();
          const resolution = normalizedDecision === "approve" || normalizedDecision === "accept" || normalizedDecision === "accepted"
            ? "accepted"
            : normalizedDecision === "deny" || normalizedDecision === "decline" || normalizedDecision === "declined"
              ? "declined"
              : "cancelled";
          if (chat && args.itemId) {
            appendBrowserMockPersonalChatEvent(chat.sessionId, {
              type: "pending_input_resolved",
              itemId: args.itemId,
              resolution,
            });
            chat.awaitingInput = false;
            chat.pendingInputItemId = null;
            chat.status = "idle";
          }
          result = { ok: Boolean(chat), sessionId: args.sessionId, itemId: args.itemId ?? null, resolution };
        }
        if (action === "getEventHistory") {
          result = {
            sessionId: args.sessionId ?? "",
            events: [...(browserMockPersonalChatEvents.get(args.sessionId) ?? [])],
            truncated: false,
            sessionFound: browserMockPersonalChats.some((chat) => chat.sessionId === args.sessionId),
          };
        }
        if (action === "getEventHistoryPage") {
          result = {
            sessionId: args.sessionId ?? "",
            events: [],
            startOffset: 0,
            hasMore: false,
            sessionFound: browserMockPersonalChats.some((chat) => chat.sessionId === args.sessionId),
          };
        }
        if (action === "updateSession") {
          const chat = browserMockPersonalChats.find((entry) => entry.sessionId === args.sessionId);
          if (chat) Object.assign(chat, args, { updatedAt: new Date().toISOString() });
          result = chat ?? null;
        }
        if (action === "terminalCreate") {
          const id = `personal-terminal-${Date.now()}`;
          result = { ptyId: id, sessionId: id, pid: null };
        }
        if (action === "terminalWrite") result = { ok: true };
        if (action === "terminalResize") result = { ok: true, cols: args.cols, rows: args.rows };
        if (action === "terminalDispose") result = { disposed: true, reason: "disposed" };
        if (action === "archive") {
          const chat = browserMockPersonalChats.find((entry) => entry.sessionId === args.sessionId);
          if (chat) Object.assign(chat, { archivedAt: new Date().toISOString(), status: "ended" });
          result = { ok: Boolean(chat) };
        }
        if (action === "unarchive") {
          const chat = browserMockPersonalChats.find((entry) => entry.sessionId === args.sessionId);
          if (chat) Object.assign(chat, { archivedAt: null, status: "idle", updatedAt: new Date().toISOString() });
          result = { ok: Boolean(chat) };
        }
        if (action === "delete") {
          const index = browserMockPersonalChats.findIndex((chat) => chat.sessionId === args.sessionId);
          if (index >= 0) {
            browserMockPersonalChats.splice(index, 1);
            browserMockPersonalChatEvents.delete(args.sessionId);
          }
          result = { ok: index >= 0 };
        }
        return { action, result };
      },
      streamEvents: async ({ cursor = 0, limit = 200 }: any = {}) => {
        const events = browserMockPersonalChatStream.filter((entry) => entry.id > cursor).slice(0, limit);
        return { events, nextCursor: events.at(-1)?.id ?? cursor, hasMore: false };
      },
    },
    chatLaunch: {
      start: async (args: any = {}) => startBrowserMockChatLaunch(args),
      get: async (args: any = {}) => browserMockChatLaunches.get(String(args?.launchId)) ?? null,
      list: async () => [...browserMockChatLaunches.values()],
      cancel: async (args: any = {}) => {
        const launch = browserMockChatLaunches.get(String(args?.launchId));
        if (!launch) return null;
        if (launch.phase === "cancelled") return launch;
        if (launch.agentStarted || launch.phase === "completed") {
          throw new Error(chatLaunchAlreadyStartedMessage(launch.kind));
        }
        return emitBrowserMockChatLaunch({ ...launch, phase: "cancelled", queuedMessages: [], endedAt: new Date().toISOString() });
      },
      retry: async (args: any = {}) => browserMockChatLaunches.get(String(args?.launchId)) ?? null,
      startNow: async (args: any = {}) => browserMockChatLaunches.get(String(args?.launchId)) ?? null,
      queueMessage: async (args: any = {}) => {
        const launch = browserMockChatLaunches.get(String(args?.launchId));
        if (!launch) throw new Error(`Launch not found: ${String(args?.launchId)}`);
        return emitBrowserMockChatLaunch({
          ...launch,
          queuedMessages: [
            ...launch.queuedMessages,
            toQueuedMessage(
              { text: String(args.text ?? ""), displayText: args.displayText ? String(args.displayText) : null },
              { id: `mock-queued-${Date.now()}`, createdAt: new Date().toISOString() },
            ),
          ],
        });
      },
      completeClient: async (args: any = {}) => {
        const launch = browserMockChatLaunches.get(String(args?.launchId));
        if (!launch) return null;
        const now = new Date().toISOString();
        return emitBrowserMockChatLaunch({
          ...launch,
          sessionId: args.sessionId ?? launch.sessionId,
          phase: args.error ? "failed" : "completed",
          error: args.error ?? null,
          agentStarted: !args.error,
          endedAt: args.error ? null : now,
          stages: launch.stages.map((stage) => (stage.id === "agent"
            ? { ...stage, status: args.error ? "failed" : "done", startedAt: stage.startedAt ?? now, endedAt: now, error: args.error ?? null }
            : stage)),
        });
      },
      onEvent: (listener: (event: ChatLaunchEvent) => void) => {
        browserMockChatLaunchListeners.add(listener);
        return () => {
          browserMockChatLaunchListeners.delete(listener);
        };
      },
    },
    agentChat: {
      list: async (args: any = {}) => listMockAgentChatSummaries(args),
      listDeleted: async (args: any = {}) => listMockDeletedChats(args),
      getDeletedDetail: async (args: any) => mockDeletedChatDetail(args),
      reopenDeleted: async (args: any) => reopenMockDeletedChat(args),
      removeDeleted: async (args: any) => removeMockDeletedChats(args),
      getSummary: async (args: any = {}) => {
        const sessionId = String(args?.sessionId ?? "").trim();
        if (sessionId === "mock-cto-session") {
          return {
            sessionId: "mock-cto-session",
            laneId: "lane-main",
            provider: "claude",
            model: "sonnet",
            identityKey: "cto",
            capabilityMode: "full_tooling",
            status: BROWSER_MOCK_CTO_SPAWNS === "working" ? "active" : "idle",
            startedAt: now,
            endedAt: null,
            lastActivityAt: now,
            title: null,
            goal: null,
            summary: null,
            lastOutputPreview: null,
          };
        }
        const session = MOCK_SESSIONS.find((row) => row.id === sessionId);
        return mockAgentChatSummaryFromSession(session) ?? null;
      },
      getFallbackChain: async (args: any = {}) => mockFallbackChainView(String(args?.sessionId ?? "")),
      setFallbackChain: async (args: any = {}) => setMockFallbackChain(args),
      create: async (args: any = {}) => createBrowserMockDemoChat(args),
      launchCli: resolvedArg({ sessionId: "mock-cli", ptyId: "mock-pty", pid: null, attachedLinearIssueIds: [] } as any),
      suggestLaneName: resolvedArg("browser-mock-chat"),
      generateAutoLaneIdentity: async (args: any = {}) => ({
        laneTitle: String(args.fallbackName ?? "Browser Mock Chat"),
        branchFragment: "browser-mock-chat",
        source: "deterministic",
        laneRenameOutcome: "skipped",
        branchRenameOutcome: "skipped",
        branchRef: String(args.temporaryBranch ?? ""),
        reason: "browser_mock",
      }),
      // "Auto-fill" in the New lane dialog: each variable's first allowed value, else a sample.
      resolveBranchVars: async (args: any = {}) => {
        await new Promise((resolve) => setTimeout(resolve, 900));
        const values: Record<string, string> = { ...(args.knownValues ?? {}) };
        for (const [name, config] of Object.entries((args.vars ?? {}) as Record<string, any>)) {
          if (!values[name]) values[name] = config?.allowedValues?.[0] ?? (name.includes("version") ? "v1.7.0" : "eng-42");
        }
        return { values, missingVars: [], branchPreview: "", notes: null, source: "ai" };
      },
      parallelLaunchState: {
        get: resolvedArg(null),
        set: resolvedArg(undefined),
      },
      threadComments: {
        list: async (args: { sessionId: string }) => browserMockThreadComments.get(args.sessionId) ?? [],
        create: async (args: ChatThreadCommentCreateArgs) => {
          const anchor = normalizeThreadCommentAnchor(args.anchor);
          if (!anchor || !args.body.trim()) throw new Error("A comment needs text and an anchor.");
          const at = new Date().toISOString();
          const comment: ChatThreadComment = {
            id: globalThis.crypto.randomUUID(),
            sessionId: args.sessionId,
            messageKey: args.messageKey,
            messageExcerpt: args.messageExcerpt,
            anchor,
            body: args.body.trim(),
            includeInNextSend: true,
            createdAt: at,
            updatedAt: at,
          };
          setBrowserMockThreadComments(args.sessionId, [...(browserMockThreadComments.get(args.sessionId) ?? []), comment]);
          return comment;
        },
        update: async (args: ChatThreadCommentUpdateArgs) => {
          const current = browserMockThreadComments.get(args.sessionId) ?? [];
          const previous = current.find((comment) => comment.id === args.commentId);
          if (!previous) throw new Error(THREAD_COMMENT_MISSING_MESSAGE);
          const next: ChatThreadComment = {
            ...previous,
            ...(typeof args.body === "string" ? { body: args.body.trim() } : {}),
            ...(typeof args.includeInNextSend === "boolean" ? { includeInNextSend: args.includeInNextSend } : {}),
            updatedAt: new Date().toISOString(),
          };
          setBrowserMockThreadComments(args.sessionId, current.map((comment) => (comment.id === next.id ? next : comment)));
          return next;
        },
        delete: async (args: { sessionId: string; commentId: string }) => {
          const current = browserMockThreadComments.get(args.sessionId) ?? [];
          setBrowserMockThreadComments(args.sessionId, current.filter((comment) => comment.id !== args.commentId));
          return { deleted: current.some((comment) => comment.id === args.commentId) };
        },
      },
      drafts: {
        list: async (_pin?: OpenProjectBinding | null) => browserMockDrafts.map((entry) => ({
          ...entry,
          attachments: entry.attachments?.map((attachment) => ({ ...attachment })),
        })),
        create: async (args: DraftCreateArgs, _pin?: OpenProjectBinding | null) => {
          const attachments = (args.attachments ?? []).map((attachment) => ({ ...attachment }));
          const entry: DraftEntry = {
            id: globalThis.crypto.randomUUID(),
            text: args.text,
            attachments,
            attachmentCount: attachments.length,
            attachmentsAvailable: true,
            provider: args.provider ?? null,
            modelId: args.modelId ?? null,
            createdAt: new Date().toISOString(),
            ...(args.schedule
              ? {
                kind: "scheduled" as const,
                status: "scheduled" as const,
                scheduledAt: args.schedule.scheduledAt,
                deliveryPolicy: args.schedule.deliveryPolicy ?? "wait",
                targetKind: args.schedule.targetKind,
                targetSessionId: args.schedule.targetSessionId ?? null,
                targetLaneId: args.schedule.targetLaneId ?? null,
                targetMachineKey: args.schedule.targetMachineKey ?? null,
                permissionMode: args.schedule.permissionMode ?? null,
              }
              : { kind: "draft" as const, status: "draft" as const }),
          };
          browserMockDrafts.unshift(entry);
          browserMockPruneDrafts();
          return entry;
        },
        update: async (
          args: DraftUpdateArgs,
          _pin?: OpenProjectBinding | null,
        ): Promise<DraftEntry | null> => {
          const index = browserMockDrafts.findIndex((entry) => entry.id === args.id);
          if (index < 0) return null;
          const current = browserMockDrafts[index]!;
          const next: DraftEntry = {
            ...current,
            ...(args.text === undefined ? {} : { text: args.text }),
            updatedAt: new Date().toISOString(),
            ...(args.unschedule
              ? { kind: "draft" as const, status: "draft" as const, scheduledAt: null }
              : args.schedule
                ? {
                  kind: "scheduled" as const,
                  status: "scheduled" as const,
                  scheduledAt: args.schedule.scheduledAt,
                  deliveryPolicy: args.schedule.deliveryPolicy ?? "wait",
                  targetKind: args.schedule.targetKind,
                  targetSessionId: args.schedule.targetSessionId ?? null,
                  targetLaneId: args.schedule.targetLaneId ?? null,
                  targetMachineKey: args.schedule.targetMachineKey ?? null,
                }
                : {}),
          };
          browserMockDrafts[index] = next;
          return next;
        },
        sendNow: async ({ id }: { id: string }, _pin?: OpenProjectBinding | null) => {
          const index = browserMockDrafts.findIndex((entry) => entry.id === id);
          if (index < 0) return { ok: false, error: "That draft is gone." };
          return { ok: true };
        },
        // Claim-first: the row is consumed and handed back, and a second claim
        // finds nothing — the same shape the real runtime returns.
        claim: async ({ id }: { id: string }, _pin?: OpenProjectBinding | null) => {
          const index = browserMockDrafts.findIndex((entry) => entry.id === id);
          if (index < 0) return null;
          const [claimed] = browserMockDrafts.splice(index, 1);
          return claimed ? { ...claimed } : null;
        },
        delete: async ({ id }: { id: string }, _pin?: OpenProjectBinding | null) => {
          const index = browserMockDrafts.findIndex((entry) => entry.id === id);
          if (index < 0) return false;
          browserMockDrafts.splice(index, 1);
          return true;
        },
      },
      handoff: resolvedArg({ session: { id: "mock" }, events: [] }),
      prepareCrossMachineHandoff: async (args: AgentChatPrepareCrossMachineHandoffArgs) => ({
        capsule: {
          version: 1,
          handoffId: args.handoffId,
          createdAt: new Date().toISOString(),
          source: {
            machineName: "Browser Preview",
            sessionId: args.sourceSessionId,
            provider: "claude",
            model: "claude-sonnet-5",
            title: "Browser preview parity",
            laneName: "main",
            branchRef: "main",
            headSha: "1234567890abcdef1234567890abcdef12345678",
            originUrl: "git@github.com:ade/browser-preview.git",
          },
          target: {
            targetModelId: args.targetModelId,
            reasoningEffort: args.reasoningEffort,
            fastMode: args.fastMode,
            claudePermissionMode: args.claudePermissionMode,
            codexApprovalPolicy: args.codexApprovalPolicy,
            codexSandbox: args.codexSandbox,
            codexConfigSource: args.codexConfigSource,
            opencodePermissionMode: args.opencodePermissionMode,
            droidPermissionMode: args.droidPermissionMode,
            musePermissionMode: args.musePermissionMode,
            permissionMode: args.permissionMode,
            cursorModeId: args.cursorModeId,
          },
          brief: "## Current goal\n- Continue polishing the browser preview handoff flow.\n\n## Important decisions and preserved context\n- Keep the setup clear and failure-aware.\n\n## Files, commands, and errors to preserve\n- apps/desktop/src/renderer/components/chat/CrossMachineHandoffModal.tsx\n\n## Next action or open issue\n- Verify the destination handoff UI.",
          artifacts: { fileChanges: [], commands: [], errors: [] },
          linearIssues: [],
          continuationPrompt: args.continuationPrompt?.trim() || "Continue from the handoff brief.",
        },
        capsuleFingerprint: "a".repeat(64),
        usedFallbackSummary: false,
        sanitizedSensitiveContext: false,
      }),
      validateCrossMachineSource: resolvedArg(undefined),
      markCrossMachineHandoff: resolvedArg(undefined),
      // The brain-owned move. The preview has one paired machine with the
      // repository, so the setup modal can be walked end to end.
      getCrossMachineHandoffOptions: async (args: AgentChatCrossMachineHandoffSessionArgs) => ({
        machines: BROWSER_MOCK_DEMO
          ? [
              { machineKey: "mock-remote", name: "Mac Studio", online: true, unavailableReason: null, hasRepository: true },
              { machineKey: "mock-windows", name: "Windows PC", online: true, unavailableReason: null, hasRepository: true },
              { machineKey: "mock-linux", name: "Linux server", online: false, unavailableReason: "Asleep", hasRepository: true },
            ]
          : [{
              machineKey: "mock-remote",
              name: "Mock remote",
              online: true,
              unavailableReason: null,
              hasRepository: true,
            }],
        blockers: [],
        changes: null,
        current: browserMockCrossMachineMoves.get(args.sourceSessionId) ?? null,
      }),
      previewCrossMachineHandoff: async (args: AgentChatPreviewCrossMachineHandoffArgs) => ({
        machineKey: "mock-remote",
        machineName: BROWSER_MOCK_DEMO ? "Mac Studio" : "Mock remote",
        hasRepository: true,
        preflight: {
          providerAuthorized: true,
          modelAvailable: true,
          remoteBranchHeadSha: "1234567890abcdef1234567890abcdef12345678",
          existingLaneId: null,
          blockingErrors: [],
          warnings: [],
          ...(args.mode === "fork" ? { forkHandoffSupport: { supported: true } } : {}),
          gitBundleSupport: true,
        },
      }),
      // A lane move the preview can follow: the lane arrives after 2 s, each chat 2 s later.
      startCrossMachineBatchMove: async (args: AgentChatCrossMachineBatchMoveArgs) => {
        const batchId = `mock-batch-${Date.now()}`;
        const now = new Date().toISOString();
        const record: AgentChatCrossMachineBatchMoveRecord = {
          batchId,
          state: "running",
          machineKey: args.machine,
          machineName: BROWSER_MOCK_DEMO ? "Mac Studio" : "Mock remote",
          requestedBy: "user",
          requestedAt: now,
          updatedAt: now,
          includeChanges: args.includeChanges === true,
          whenBusy: args.whenBusy ?? "wait",
          note: null,
          items: [
            { id: "lane:mock", kind: "lane", state: "pending", dependsOn: [], sourceLaneId: "mock-lane", importId: "mock-import", updatedAt: now },
            ...(args.sessionIds ?? []).map((sessionId) => ({
              id: `chat:${sessionId}`,
              kind: "chat" as const,
              state: "pending" as const,
              dependsOn: ["lane:mock"],
              sourceLaneId: "mock-lane",
              sourceSessionId: sessionId,
              handoffId: `${batchId}:chat:${sessionId}`,
              mode: "fork" as const,
              updatedAt: now,
            })),
          ],
        };
        browserMockBatchMoves.set(batchId, { record, startedAt: Date.now() });
        return record;
      },
      getCrossMachineBatchMove: async (args: { batchId: string }) => {
        const entry = browserMockBatchMoves.get(args.batchId);
        if (!entry) return null;
        const arrivedCount = Math.floor((Date.now() - entry.startedAt) / 2_000);
        const items = entry.record.items.map((item, index) => (index < arrivedCount
          ? { ...item, state: "continued" as const, destinationLaneId: "mock-dest-lane", ...(item.kind === "chat" ? { destinationSessionId: `dest-${item.id}` } : {}) }
          : index === arrivedCount ? { ...item, state: "sending" as const } : item));
        const done = items.every((item) => item.state === "continued");
        return { ...entry.record, items, state: done ? "completed" as const : "running" as const, updatedAt: new Date().toISOString() };
      },
      retryCrossMachineBatchMove: async (args: { batchId: string }) => browserMockBatchMoves.get(args.batchId)!.record,
      crossMachineBatchSourceChanged: async () => ({ changed: false }),
      startCrossMachineHandoff: async (args: AgentChatStartCrossMachineHandoffArgs) => {
        const now = new Date().toISOString();
        const record: AgentChatCrossMachineHandoffRecord = {
          handoffId: `mock-move-${Date.now()}`,
          state: args.whenTurnEnds ? "pending" : "sending",
          checkpoint: null,
          targetMachineKey: "mock-remote",
          targetMachineName: BROWSER_MOCK_DEMO ? "Mac Studio" : "Mock remote",
          mode: args.mode ?? "brief",
          targetModelId: args.targetModelId,
          includeChanges: args.includeChanges === true,
          requestedBy: "user",
          requestedAt: now,
          updatedAt: now,
          reason: null,
          targetLaneId: null,
          targetSessionId: null,
          resumedHere: false,
        };
        browserMockCrossMachineMoves.set(args.sourceSessionId, record);
        return record;
      },
      cancelCrossMachineHandoff: async (args: AgentChatCrossMachineHandoffSessionArgs) => {
        const current = browserMockCrossMachineMoves.get(args.sourceSessionId);
        if (!current) return null;
        const next = { ...current, state: "cancelled" as const, updatedAt: new Date().toISOString() };
        browserMockCrossMachineMoves.set(args.sourceSessionId, next);
        return next;
      },
      retryCrossMachineHandoff: async (args: AgentChatRetryCrossMachineHandoffArgs) => {
        const current = browserMockCrossMachineMoves.get(args.sourceSessionId);
        if (!current) throw new Error("There is no move to retry.");
        const next = {
          ...current,
          ...(args.asBrief ? { mode: "brief" as const } : {}),
          state: "sending" as const,
          reason: null,
          updatedAt: new Date().toISOString(),
        };
        browserMockCrossMachineMoves.set(args.sourceSessionId, next);
        return next;
      },
      resolveCrossMachineHandoffApproval: async (args: { sourceSessionId: string; approve: boolean }) => {
        const current = browserMockCrossMachineMoves.get(args.sourceSessionId);
        if (!current) return null;
        const next = {
          ...current,
          state: args.approve ? "sending" as const : "cancelled" as const,
          updatedAt: new Date().toISOString(),
        };
        browserMockCrossMachineMoves.set(args.sourceSessionId, next);
        return next;
      },
      acknowledgeCrossMachineHandoff: async (args: AgentChatCrossMachineHandoffSessionArgs) => {
        const current = browserMockCrossMachineMoves.get(args.sourceSessionId);
        if (!current) return null;
        const next = { ...current, resumedHere: true, updatedAt: new Date().toISOString() };
        browserMockCrossMachineMoves.set(args.sourceSessionId, next);
        return next;
      },
      send: async (args: AgentChatSendArgs) => {
        let text = args.text;
        if (args.includeThreadComments) {
          const current = browserMockThreadComments.get(args.sessionId) ?? [];
          const block = formatThreadReviewBlock(current.filter((comment) => comment.includeInNextSend));
          text = prependThreadReview(text, block);
          setBrowserMockThreadComments(args.sessionId, current.filter((comment) => !comment.includeInNextSend));
        }
        emitBrowserMockChatEvent(args.sessionId, {
          type: "user_message",
          text,
          ...(args.displayText !== undefined ? { displayText: args.displayText } : {}),
        }, true);
        // The public demo answers with a prepared reply that streams like a real turn.
        if (BROWSER_MOCK_DEMO) {
          titleBrowserMockDemoChat(args.sessionId, text);
          setBrowserMockDemoChatRunning(args.sessionId, true);
          playDemoReply(args.sessionId, text, {
            emit: (sessionId, event) => {
              // A finished turn leaves the chat idle, as the host reports it.
              if (event.type === "done") setBrowserMockDemoChatRunning(sessionId, false);
              emitBrowserMockChatEvent(sessionId, event, true);
            },
            startChild: startBrowserMockDemoChild,
            finishChild: finishBrowserMockDemoChild,
          });
        }
      },
      // No live CLI here, so the Work input box always reaches a free prompt.
      typeIntoCli: async () => ({ outcome: "delivered" as const }),
      // The staged queue behaves like the host's: a steer stages a queued
      // bubble, a cancel retires it, and a move publishes the new order.
      steer: async (args: AgentChatSteerArgs) => {
        const steerId = globalThis.crypto.randomUUID();
        const queue = browserMockStagedSteers.get(args.sessionId) ?? [];
        browserMockStagedSteers.set(args.sessionId, [...queue, steerId]);
        emitBrowserMockChatEvent(args.sessionId, {
          type: "user_message",
          text: args.text,
          steerId,
          deliveryState: "queued",
          ...(args.attachments?.length ? { attachments: args.attachments } : {}),
          ...(args.contextAttachments?.length ? { contextAttachments: args.contextAttachments } : {}),
        }, true);
        return { steerId, queued: true };
      },
      cancelSteer: async (args: AgentChatCancelSteerArgs) => {
        const queue = browserMockStagedSteers.get(args.sessionId) ?? [];
        browserMockStagedSteers.set(args.sessionId, queue.filter((id) => id !== args.steerId));
        emitBrowserMockChatEvent(args.sessionId, {
          type: "system_notice",
          noticeKind: "info",
          steerId: args.steerId,
          message: "Queued message cancelled.",
        }, true);
      },
      editSteer: resolvedArg(undefined),
      moveSteer: async (args: AgentChatMoveSteerArgs) => {
        const queue = (browserMockStagedSteers.get(args.sessionId) ?? []).filter((id) => id !== args.steerId);
        queue.splice(Math.max(0, Math.min(queue.length, args.toIndex)), 0, args.steerId);
        browserMockStagedSteers.set(args.sessionId, queue);
        emitBrowserMockChatEvent(args.sessionId, { type: "queue_reordered", steerIds: queue }, true);
      },
      dispatchSteer: resolvedArg({
        delivered: false,
        reason: "Browser mock does not run chat sessions.",
      }),
      cancelDispatchedSteer: resolvedArg({ cancelled: false }),
      interrupt: resolvedArg<AgentChatInterruptResult>({
        mode: "stop_and_clear",
        cancelledQueuedCount: 0,
      }),
      stopTask: resolvedArg({ sessionId: "", taskId: "", stopped: false }),
      restartSession: resolvedArg({ sessionId: "", restarted: true, stoppedTurn: false, backgroundJobsStopped: 0 }),
      restoreCancelledQueue: resolvedArg<AgentChatRestoreCancelledQueueResult>({
        restored: false,
        restoredCount: 0,
      }),
      recoverTurn: async (
        args: AgentChatRecoverTurnArgs,
      ): Promise<AgentChatRecoverTurnResult> => ({
        action: args.action,
        turnId: args.turnId,
        status: args.action === "wait"
          ? "waiting"
          : args.action === "nudge"
            ? "nudged"
            : args.action === "restart_resume"
              ? "resumed"
              : "retrying",
      }),
      recoverCodexTurn: async (
        args: AgentChatRecoverCodexTurnArgs,
      ): Promise<AgentChatRecoverCodexTurnResult> => ({
        action: args.action,
        turnId: args.turnId,
        status: args.action === "wait"
          ? "waiting"
          : args.action === "steer"
            ? "nudged"
            : args.action === "restart_resume_thread"
              ? "resumed"
              : "retrying",
      }),
      resolveUnprocessedMessage: async (
        args: AgentChatResolveUnprocessedMessageArgs,
      ): Promise<AgentChatResolveUnprocessedMessageResult> => ({
        steerId: args.steerId,
        action: args.action,
        status: "completed",
      }),
      reactToMessage: async (args: AgentChatReactToMessageArgs): Promise<AgentChatReactToMessageResult> => {
        const sessionId = args.sessionId?.trim() || "mock-cto-session";
        const part = args.part?.quote?.trim()
          ? { id: args.part.id || `p:${Math.abs(args.part.quote.split("").reduce((h, c) => ((h * 31) ^ c.charCodeAt(0)) | 0, 7)).toString(16)}`, quote: args.part.quote.trim() }
          : undefined;
        emitBrowserMockChatEvent(sessionId, {
          type: "assistant_message_reaction",
          targetKey: args.targetKey,
          emoji: args.emoji ?? "",
          ...(args.emoji ? {} : { removed: true }),
          ...(part ? { part } : {}),
        }, true);
        return {
          targetKey: args.targetKey,
          emoji: args.emoji,
          ...(part ? { part } : {}),
          changed: true,
        };
      },
      approve: resolvedArg(undefined),
      respondToInput: resolvedArg(undefined),
      dismissPendingInput: resolvedArg(undefined),
      launchDefaults: resolvedArg(null),
      models: resolvedArg([]),
      modelCatalog: resolvedArg({ groups: [], fetchedAt: new Date(0).toISOString() }),
      archive: resolvedArg(undefined),
      unarchive: resolvedArg(undefined),
      delete: resolvedArg(undefined),
      updateSession: resolvedArg({ id: "mock" }),
      regenerateSessionMetadata: resolvedArg({
        sessionId: "mock",
        applied: [],
        skipped: ["title", "laneName", "statusLine"],
        modelId: null,
      }),
      createScheduledWork: async () => {
        throw new Error("Scheduled work is unavailable in the browser preview.");
      },
      listScheduledWork: resolved([]),
      cancelScheduledWork: async () => {
        throw new Error("Scheduled work is unavailable in the browser preview.");
      },
      setScheduledWorkPaused: async (args: { sessionId: string; paused: boolean }) => ({
        sessionId: args.sessionId,
        paused: args.paused,
        nextWakeAt: null,
      }),
      warmupModel: resolvedArg(undefined),
      prewarmDraft: resolvedArg({ warming: false }),
      onEvent: (listener: (envelope: any) => void) => {
        browserMockChatListeners.add(listener);
        // `window.__adeMockEmitChatEvent(sessionId, event)` streams a chat event
        // into the preview the way the host would (scripts/perf-chat-stream.mjs).
        (window as unknown as Record<string, unknown>).__adeMockEmitChatEvent ??= emitBrowserMockChatEvent;
        return () => {
          browserMockChatListeners.delete(listener);
        };
      },
      // The repo's own skills, so a reply that names `/quality` draws its chip.
      slashCommands: resolvedArg(["context", "quality", "test", "ship", "finalize"].map((name) => ({
        name: `/${name}`,
        description: `Run the ${name} skill`,
        source: "local",
        kind: "skill",
        origin: "project",
      }))),
      listClaudePlugins: resolvedArg([]),
      listCodexPlugins: resolvedArg([]),
      listCodexHooks: resolvedArg([]),
      reloadClaudePlugins: resolvedArg({
        plugins: [],
        commands: [],
        agents: [],
        errorCount: 0,
      }),
      listClaudeOutputStyles: resolvedArg([
        { name: "Default", source: "builtin" },
        { name: "Proactive", source: "builtin" },
        { name: "Explanatory", source: "builtin" },
        { name: "Learning", source: "builtin" },
      ]),
      setClaudeOutputStyle: resolvedArg({
        id: "mock",
        provider: "claude",
        claudeOutputStyle: "Default",
      }),
      listClaudeSessions: resolvedArg([]),
      getClaudeSessionInfo: resolvedArg(null),
      getClaudeSessionMessages: resolvedArg([]),
      getMainTranscript: resolvedArg(null),
      getSubagentTranscript: resolvedArg(null),
      getContextUsage: resolvedArg(null),
      getClaudeUsage: async (args: { skipBehaviors?: boolean }) => ({
        session: {
          costUsd: 1.84,
          apiDurationMs: 312_000,
          durationMs: 2_460_000,
          linesAdded: 412,
          linesRemoved: 96,
          models: [
            { model: "claude-opus-5-5", inputTokens: 18_200, outputTokens: 41_900, cacheReadTokens: 2_310_000, cacheWriteTokens: 184_000, costUsd: 1.71 },
            { model: "claude-haiku-5-5", inputTokens: 9_400, outputTokens: 3_100, cacheReadTokens: 120_000, cacheWriteTokens: 22_000, costUsd: 0.13 },
          ],
        },
        subscriptionType: "max",
        limitsAvailable: true,
        limitsUnreadable: null,
        limits: [
          { key: "five_hour", label: "5-hour", usedPercent: 38, resetsAt: new Date(Date.now() + 2.4 * 3_600_000).toISOString() },
          { key: "seven_day", label: "Weekly", usedPercent: 83, resetsAt: new Date(Date.now() + 3.2 * 86_400_000).toISOString() },
          { key: "model:Fable", label: "Weekly · Fable", usedPercent: 97, resetsAt: new Date(Date.now() + 3.2 * 86_400_000).toISOString() },
        ],
        extraUsage: { enabled: true, monthlyLimit: 50, usedCredits: 12.5, usedPercent: 25, currency: "USD" },
        behaviors: args?.skipBehaviors ? null : {
          day: null,
          week: {
            requestCount: 4_812,
            sessionCount: 63,
            behaviors: [
              { key: "subagent_heavy", pct: 41, count: 1_920 },
              { key: "long_context", pct: 28, count: 860 },
              { key: "max_effort", pct: 19, count: 640 },
              { key: "cache_miss", pct: 9, count: 410 },
            ],
            recommendations: [
              { key: "subagent_heavy", pct: 41, title: "Brief subagents more tightly", detail: "41% of requests ran in subagents" },
              { key: "max_effort", pct: 19, title: "Use high effort for routine turns", detail: "/effort high" },
              { key: "mcp_server", pct: 8, title: "Turn off the figma MCP server when idle", detail: "its tools load on every turn" },
            ],
            fix: { keys: ["max_effort", "mcp_server"], messages: ["/effort high", "Turn off the figma MCP server for this session and tell me when it's done."] },
            sources: {
              agents: [{ name: "code-reviewer", pct: 22 }, { name: "Explore", pct: 14 }],
              skills: [{ name: "dataviz", pct: 6 }],
              plugins: [],
              mcpServers: [{ name: "figma", pct: 8 }, { name: "linear", pct: 3 }],
            },
          },
        },
      }),
      rewindFiles: resolvedArg({
        canRewind: false,
        filesChanged: [],
        insertions: 0,
        deletions: 0,
        dryRun: true,
      }),
      fileSearch: resolvedArg([]),
      // Composer @-mention suggestions. Mirrors the real action's contract
      // (per-kind cap + shared ranking) off the mock rosters so the sectioned
      // @ menu is exercisable in the Vite-only preview.
      listMentionSuggestions: async (
        args: ChatMentionSuggestArgs = {},
        _pin?: OpenProjectBinding | null,
      ): Promise<ChatMentionSuggestResult> => {
        const query = typeof args.query === "string" ? args.query : "";
        const epoch = (value: unknown): number | null => {
          const parsed = Date.parse(String(value ?? ""));
          return Number.isFinite(parsed) ? parsed : null;
        };
        const chats: ChatMentionSuggestion[] = MOCK_SESSIONS
          .filter((row) => !row.archivedAt && row.id !== args.excludeSessionId)
          .filter((row) => String(row.toolType ?? "").includes("chat"))
          .map((row) => ({
            kind: "chat" as const,
            id: String(row.id),
            title: String(row.title ?? row.goal ?? `Chat ${String(row.id).slice(0, 8)}`),
            subtitle: [row.laneName, row.status].filter(Boolean).join(" · "),
            lastActivityAt: epoch(row.endedAt) ?? epoch(row.startedAt),
          }));
        const lanes: ChatMentionSuggestion[] = MOCK_LANES
          .filter((row) => !row.archivedAt)
          .map((row) => ({
            kind: "lane" as const,
            id: String(row.id),
            title: String(row.name),
            subtitle: String(row.branchRef ?? ""),
            lastActivityAt: epoch(row.createdAt),
          }));
        const terminals: ChatMentionSuggestion[] = MOCK_SESSIONS
          .filter((row) => !row.archivedAt && row.ptyId && !String(row.toolType ?? "").includes("chat"))
          .map((row) => ({
            kind: "terminal" as const,
            id: String(row.id),
            title: String(row.title ?? row.goal ?? `Terminal ${String(row.id).slice(0, 8)}`),
            subtitle: [row.laneName, row.status].filter(Boolean).join(" · "),
            lastActivityAt: epoch(row.endedAt) ?? epoch(row.startedAt),
          }));
        const machines: ChatMentionSuggestion[] = (BROWSER_MOCK_DEMO ? ["Mac Studio", "Windows PC"] : ["Mock Mac Studio"]).map((title, index) => ({
          kind: "machine",
          id: BROWSER_MOCK_DEMO ? title.toLowerCase().replace(/\s+/g, "-") : `mock-machine-key-${index}`,
          title,
          subtitle: "online · 2 projects",
          lastActivityAt: Date.now(),
          machine: { online: true, isThisMachine: false },
        }));
        const byKind: Record<ChatMentionKind, ChatMentionSuggestion[]> = {
          chat: chats,
          lane: lanes,
          terminal: terminals,
          pr: [],
          machine: machines,
          mcp: [],
          person: [],
          bot: [],
        };
        // Same shape as chatMentionService: a kind word narrows, an empty
        // query browses per kind, anything else is one best-match list.
        const filter = parseChatMentionKindFilter(query);
        const kinds = filter.kind ? [filter.kind] : CHAT_MENTION_KINDS;
        const perKind = kinds.flatMap((kind) =>
          rankChatMentionSuggestions(byKind[kind], filter.rest, CHAT_MENTION_MAX_PER_KIND));
        return {
          suggestions: filter.kind || !filter.rest
            ? perKind
            : rankChatMentionSuggestions(perKind, filter.rest, CHAT_MENTION_MAX_RESULTS),
        };
      },
      getTurnFileDiff: resolvedArg(null),
      listSubagents: resolvedArg([]),
      listPendingInputs: resolvedArg({ requests: [] }),
      killDroidWorker: resolvedArg(undefined),
      getSessionCapabilities: resolvedArg({
        supportsSubagentInspection: false,
        supportsSubagentControl: false,
        supportsReviewMode: false,
        subagent: {
          canList: false,
          canViewFullTranscript: false,
          statsFields: [],
          kinds: [],
          hasRichMetadata: false,
        },
      }),
      saveTempAttachment: resolvedArg({ path: "/tmp/browser-mock-attachment" }),
      // Vite-only preview runs in a browser: no webUtils, so no real path.
      getAttachmentStagingMode: resolvedArg({
        mode: "base64" as const,
        maxBytes: LEGACY_MAX_CHAT_ATTACHMENT_BYTES,
      }),
      stageFileAttachment: async () => {
        throw new Error("Attachment upload is not available in the browser preview.");
      },
      getImageDataUrl: resolvedArg({ dataUrl: BROWSER_MOCK_IMAGE_DATA_URL }),
      resolveSmartLinkPreview: async ({ url }: { url: string }) => deriveSmartLinkPreview(url),
      resolveSmartLinkImage: async () => ({ dataUrl: null }),
      resolveSourceFavicons: async () => ({ icons: {} }),
      getMcpApp: async () => ({ status: "unavailable" as const, reason: "Apps do not run in the browser preview." }),
      mcpAppRequest: async () => ({ ok: false as const, error: { code: -32000, message: "Apps do not run in the browser preview." } }),
      listMcpAppGrants: async () => ({ server: null, tools: [] }),
      revokeMcpAppGrant: async () => ({ server: null, tools: [] }),
      getEventHistory: async (arg: {
        sessionId: string;
        maxEvents?: number;
      }) => {
        const sessionId = typeof arg?.sessionId === "string" ? arg.sessionId : "";
        const events = getMockChatTranscriptEvents(sessionId);
        const maxEvents = Number.isFinite(arg?.maxEvents)
          ? Math.max(1, Math.floor(arg.maxEvents!))
          : events.length;
        const omitted = Math.max(0, events.length - maxEvents);
        return {
          sessionId,
          events: omitted > 0 ? events.slice(omitted) : events,
          truncated: omitted > 0,
          hasOlderHistory: omitted > 0,
          tailStartOffset: omitted > 0 ? omitted : null,
        };
      },
      getEventHistoryPage: async (arg: {
        sessionId: string;
        beforeOffset: number;
        maxBytes?: number;
      }) => {
        const sessionId = typeof arg?.sessionId === "string" ? arg.sessionId : "";
        const events = getMockChatTranscriptEvents(sessionId);
        const before = Number.isFinite(arg?.beforeOffset)
          ? Math.max(0, Math.floor(arg.beforeOffset))
          : 0;
        const older = events.slice(0, Math.min(before, events.length));
        const maxBytes = Number.isFinite(arg?.maxBytes) && arg.maxBytes! > 0
          ? arg.maxBytes!
          : 256 * 1024;
        const page: typeof older = [];
        let bytes = 0;
        for (let index = older.length - 1; index >= 0; index -= 1) {
          const raw = JSON.stringify(older[index]);
          if (page.length > 0 && bytes + raw.length > maxBytes) break;
          page.push(older[index]!);
          bytes += raw.length;
          if (page.length >= 200) break;
        }
        page.reverse();
        const startOffset = older.length - page.length;
        return {
          sessionId,
          events: page,
          startOffset,
          hasMore: startOffset > 0,
          sessionFound: events.length > 0,
        };
      },
    },
    appControl: createMockAppControl(),
    // No tools pane runs in the preview; the Work keep-alive still subscribes.
    workTools: {
      getLaneState: resolved(null),
      setActiveTool: resolvedArg(undefined),
      readObservationPreview: resolvedArg(null),
      readBrowserTabFrame: resolvedArg(null),
      sendBrowserTabInput: resolvedArg({ ok: false }),
      onShowRequest: noop,
      acknowledgeShow: resolvedArg({ ok: false }),
    },
    iosSimulator: {
      /*
       * Supported, with a device list, so the Apple picker renders in the web
       * preview (jsdom computes no layout). Five simulators on one runtime, two
       * booted, one held by another lane.
       */
      // A fresh object per read, as over IPC. On `?mockRemoteWork`'s machine
      // this chat's agent holds the device, from this (another) computer.
      getStatus: async (pin?: OpenProjectBinding | null) => {
        const remote = pin?.kind === "remote" && pin.targetId === BROWSER_MOCK_REMOTE_WORK_TARGET_ID;
        return {
          platform: "darwin",
          supported: true,
          tools: [],
          activeDevice: null,
          activeSession: remote && !browserMockIosStopped
            ? { id: "mock-remote-session", deviceUdid: "pro", laneId: "remote-work-97aa", chatSessionId: "remote:dev_win:mock-session-codex-1" }
            : null,
          remoteHolder: remote && !browserMockIosStopped ? { machineName: "windows" } : null,
          deviceSession: null,
          laneDevice: null,
          helper: { present: true, path: "/mock/ade-sim-helper", version: "mock" },
        } as any;
      },
      // `?mockIosLive`: the lane holds the booted iPhone 17 Pro, which streams
      // the Android mock's test picture and records each tap in
      // `window.__adeMockIosTaps`, so iOS taps can be checked by number.
      deviceList: async (args?: { laneId?: string | null; disk?: boolean | null }) => ({
        installed: browserMockIosStopped
          ? BROWSER_MOCK_SIMULATORS.map((entry) => (entry.udid === "pro" ? { ...entry, state: "Shutdown" } : entry))
          : BROWSER_MOCK_SIMULATORS,
        lane: browserMockFlag("mockIosLive") && args?.laneId
          ? { laneId: args.laneId, udid: "pro", name: "iPhone 17 Pro", origin: "attached", family: "iphone", runtime: "iOS 26.3", createdAt: "2026-11-03T09:00:00.000Z" }
          : null,
        owners: [{
          udid: "repro",
          laneId: "lane-other",
          laneName: "Repro fix",
          origin: "attached",
          mine: false,
        }],
        disk: {
          totalBytes: 18 * 1024 ** 3,
          devices: [
            { udid: "pro", bytes: 5 * 1024 ** 3 },
            { udid: "repro", bytes: 2 * 1024 ** 3 },
            { udid: "pad", bytes: 3.2 * 1024 ** 3 },
          ],
          root: "/mock/devices",
          measuredAt: "2026-09-22T00:00:00.000Z",
        },
        ownership: args?.disk
          ? [
            { udid: "pro", ownership: "lane", markerLaneId: null, looksLikeAde: false },
            { udid: "e", ownership: "unknown", markerLaneId: null, looksLikeAde: false },
            { udid: "repro", ownership: "ade-other-project", markerLaneId: "lane-other", looksLikeAde: true },
            { udid: "pad", ownership: "ade-orphan", markerLaneId: "lane-old", looksLikeAde: true, deletesAfter: "2026-09-22T01:00:00.000Z" },
            { udid: "pad13", ownership: "unknown", markerLaneId: null, looksLikeAde: false },
          ]
          : null,
      }) as any,
      deviceStart: resolvedArg({} as any),
      deviceStop: resolvedArg(undefined as any),
      deviceCreate: resolvedArg({} as any),
      deviceAttach: resolvedArg({} as any),
      deviceDelete: resolvedArg(undefined as any),
      deviceDetach: resolvedArg(null as any),
      deviceDeleteInstalled: resolvedArg(undefined as any),
      deviceCleanup: resolvedArg({ deleted: [], poweredOff: [], forgottenRows: [], released: [], errors: [] } as any),
      runtimeList: resolved({
        runtimes: [
          {
            id: "6F1C9A52-3B7E-4D21-9A0C-1E5B8F2D7C41",
            runtimeIdentifier: "com.apple.CoreSimulator.SimRuntime.iOS-26-3",
            name: "iOS 26.3",
            platform: "iOS",
            version: "26.3",
            build: "23D127",
            sizeBytes: 8_412_217_344,
            deletable: true,
            lastUsedAt: "2026-11-25T18:20:00.000Z",
            newest: true,
            superseded: false,
            deviceTypes: BROWSER_MOCK_RUNTIME_DEVICE_TYPES,
            simulators: BROWSER_MOCK_SIMULATORS.map((entry) => ({
              udid: entry.udid,
              name: entry.name,
              state: entry.state,
              deviceTypeIdentifier: entry.deviceTypeIdentifier,
              laneHeld: entry.udid === "pro",
              ade: entry.udid === "repro",
            })),
          },
          {
            id: "A2D4E7F0-58C1-4B9E-8D36-7C0F1B3E9A25",
            runtimeIdentifier: "com.apple.CoreSimulator.SimRuntime.iOS-18-6",
            name: "iOS 18.6",
            platform: "iOS",
            version: "18.6",
            build: "22G86",
            sizeBytes: 7_903_481_856,
            deletable: true,
            lastUsedAt: "2026-08-02T10:05:00.000Z",
            newest: false,
            superseded: true,
            deviceTypes: BROWSER_MOCK_RUNTIME_DEVICE_TYPES,
            simulators: [],
          },
        ],
        leftovers: [{
          path: "/System/Library/AssetsV2/com_apple_MobileAsset_iOSSimulatorRuntime/mock.asset",
          name: "iOS 18.6",
          version: "18.6",
          build: "22G86",
          sizeBytes: 9_131_044_864,
        }],
        missing: null,
        install: null,
        xcode: {
          version: "26.3",
          build: "17D5044a",
          firstLaunchPending: false,
          latest: null,
          updateAvailable: false,
          developerDir: "/Applications/Xcode.app/Contents/Developer",
          appPath: "/Applications/Xcode.app",
        },
        freeBytes: null,
      } as any),
      runtimeInstall: resolvedArg(null as any),
      runtimeInstallCancel: resolved(null as any),
      runtimeDelete: resolvedArg({ deleted: [], moved: [], erased: [], errors: [] } as any),
      runtimePrune: resolvedArg({ deleted: [], moved: [], erased: [], errors: [] } as any),
      xcodeRunFirstLaunch: resolvedArg(null as any),
      derivedDataList: async (args?: { measure?: boolean | null }) => browserMockDerivedDataList(args) as any,
      derivedDataDelete: async (args: { paths: string[]; confirmedByUser: true }) => browserMockDerivedDataDelete(args) as any,
      setPosture: resolvedArg({ applied: false, posture: { supported: false, angle: null, orientation: null, tableMode: null, activeScreenId: null, displayOrientation: null } } as any),
      getPosture: resolvedArg({ supported: false, angle: null, orientation: null, tableMode: null, activeScreenId: null, displayOrientation: null } as any),
      getDuoModel: resolved({ base64: null, path: null } as any),
      duoAppStoreScreenshots: resolvedArg({ shots: [] } as any),
      addDuoSkill: resolvedArg({ skill: "app-resizability", path: "", added: false } as any),
      attachRenderProof: resolvedArg({ proofArtifactId: null } as any),
      listDevices: resolved([]),
      listLaunchTargets: resolved([]),
      launch: resolvedArg({} as any),
      attachToChatSession: resolved(null),
      shutdown: resolvedArg({ ok: true } as any),
      screenshot: resolvedArg({} as any),
      // `?mockIosLive`: Inspect finds one element, the white circle of the
      // test picture, so its box can be checked against the circle on screen.
      getScreenSnapshot: browserMockFlag("mockIosLive")
        ? async () => {
          const frame = { x: 441, y: 1004, width: 92, height: 92 };
          const circle = {
            id: "mock-white-circle", source: "accessibility", layer: "accessibility", label: "White circle", value: null,
            role: "button", elementType: "Button", identifier: "white-circle", frame, pixelFrame: frame,
            componentId: null, sourceFile: null, sourceLine: null, metadata: {}, ref: "white-circle",
          };
          return {
            deviceUdid: "pro",
            capturedAt: new Date().toISOString(),
            screen: { width: 576, height: 1280, scale: 1 },
            elements: [circle],
            hitElement: null,
            providers: [{ source: "accessibility", available: true, elementCount: 1 }],
          } as any;
        }
        : resolvedArg({} as any),
      getInspectorSnapshot: resolved(null),
      inspectPoint: resolvedArg({} as any),
      getPreviewCapability: resolvedArg(BROWSER_MOCK_PREVIEW_CAPABILITY_UNSUPPORTED as any),
      listPreviewTargets: resolved([]),
      resolvePreviewMatch: resolvedArg({
        status: "no-context",
        target: null,
        confidence: "none",
        reason: "Browser preview has no iOS simulator context.",
        selectedSourceFile: null,
        selectedSourceLine: null,
        suggestedTitle: null,
        suggestedSourceFile: null,
        suggestedSourceFilePath: null,
      } as any),
      ensurePreviewWorkspace: resolvedArg({
        ok: false,
        opened: false,
        path: null,
        capability: BROWSER_MOCK_PREVIEW_CAPABILITY_UNSUPPORTED,
        error: "Browser preview cannot manage Xcode.",
      } as any),
      renderCurrentPreview: resolvedArg({
        ok: false,
        match: {
          status: "no-context",
          target: null,
          confidence: "none",
          reason: "Browser preview has no iOS simulator context.",
          selectedSourceFile: null,
          selectedSourceLine: null,
          suggestedTitle: null,
          suggestedSourceFile: null,
          suggestedSourceFilePath: null,
        },
        target: null,
        render: null,
        error: "Browser preview cannot manage Xcode.",
      } as any),
      renderPreview: resolvedArg({} as any),
      openPreviewWorkspace: resolved({ ok: true as const, path: "/tmp" }),
      // `?mockIosStop502`: five seconds in, an agent stops the device. The
      // stream breaks first and its next read fails, before any "off" news.
      startStream: browserMockFlag("mockIosLive")
        ? async () => {
          if (browserMockFlag("mockIosStop502") && !browserMockIosStopTimer) {
            browserMockIosStopTimer = window.setTimeout(() => {
              browserMockIosStopped = true;
              for (const listener of browserMockIosListeners) {
                listener({ type: "stream-stopped", status: { deviceUdid: "pro", streaming: false, streamUrl: null } });
              }
            }, 5_000);
          }
          const url = browserMockIosStopped ? "http://127.0.0.1:9/ios-mock-stream-gone" : MOCK_STREAM_URL;
          return {
            deviceUdid: "pro",
            running: true,
            streaming: true,
            streamUrl: url,
            transport: { url, token: "mock-token", width: 576, height: 1280 },
          } as any;
        }
        : resolvedArg({ streaming: false, streamUrl: null, transport: null } as any),
      stopStream: resolvedArg({ streaming: false, streamUrl: null } as any),
      getStreamStatus: resolvedArg({ streaming: false, streamUrl: null } as any),
      tap: async (args: unknown) => {
        const taps = ((window as unknown as { __adeMockIosTaps?: unknown[] }).__adeMockIosTaps ??= []);
        taps.push(args);
        return { ok: true as const };
      },
      longPress: resolved({ ok: true as const, action: "long-press" as const, durationMs: 1000 }),
      typeText: resolved({ ok: true as const }),
      drag: resolved({ ok: true as const }),
      swipe: resolved({ ok: true as const }),
      selectPoint: resolvedArg({} as any),
      openDevice: resolvedArg({
        deviceUdid: "browser-mock-device",
        deviceName: "Browser preview",
        chatSessionId: null,
        laneId: null,
        openedAt: now,
        bootedByAde: false,
      }),
      closeDevice: resolvedArg({
        released: false,
        shutdown: false,
        previousDeviceSession: null,
      }),
      getDeviceSettings: resolvedArg(BROWSER_MOCK_IOS_DEVICE_SETTINGS),
      setAppearance: resolvedArg(BROWSER_MOCK_IOS_DEVICE_SETTINGS),
      setContentSize: resolvedArg(BROWSER_MOCK_IOS_DEVICE_SETTINGS),
      setAccessibilityOption: resolvedArg(BROWSER_MOCK_IOS_DEVICE_SETTINGS),
      setLocation: resolvedArg(BROWSER_MOCK_IOS_DEVICE_SETTINGS),
      clearLocation: resolvedArg(BROWSER_MOCK_IOS_DEVICE_SETTINGS),
      setPermission: resolvedArg({ ok: true as const }),
      sendPushNotification: resolvedArg({ ok: true as const }),
      openUrl: resolvedArg({ ok: true as const }),
      relaunchApp: resolvedArg({
        bundleId: "com.example.app",
        running: false,
        pid: null,
        checkedAt: now,
      }),
      terminateApp: resolvedArg({ ok: true as const }),
      uninstallApp: resolvedArg({ ok: true as const }),
      setStatusBar: resolvedArg({ ok: true as const }),
      clearStatusBar: resolvedArg({ ok: true as const }),
      getAppState: resolvedArg({
        bundleId: "com.ade.browser-mock",
        running: false,
        pid: null,
        checkedAt: now,
      }),
      getForegroundApp: resolvedArg(null),
      startEventLog: resolvedArg(BROWSER_MOCK_IOS_LOG_PAGE),
      stopEventLog: resolved(BROWSER_MOCK_IOS_LOG_PAGE),
      getEventLog: resolvedArg(BROWSER_MOCK_IOS_LOG_PAGE),
      findElement: resolvedArg(browserMockIosElementResult("assert")),
      tapElement: resolvedArg(browserMockIosElementResult("tap")),
      fillElement: resolvedArg(browserMockIosElementResult("fill")),
      waitForElement: resolvedArg(browserMockIosElementResult("wait")),
      assertVisible: resolvedArg(browserMockIosElementResult("assert")),
      captureProofBundle: resolvedArg({
        dir: "/tmp",
        screenshotPath: "/tmp/ios-proof.png",
        metadataPath: "/tmp/ios-proof.json",
        elementsPath: null,
        logPath: null,
        caption: null,
        capturedAt: now,
      }),
      resolveStreamUrl: browserMockFlag("mockIosLive")
        ? async (url: string) => ({ url, forwarded: false, error: null })
        : resolvedArg({ url: null, forwarded: false, error: null }),
      // The pane's recordings drawer reads these on mount.
      recordList: resolvedArg([]),
      recordingsTotalBytes: resolvedArg(0),
      onEvent: (listener: (event: any) => void) => {
        browserMockIosListeners.add(listener);
        return () => { browserMockIosListeners.delete(listener); };
      },
    },
    // Six AVDs, an SDK and one booted lane device; `?mockAndroid=` picks another state.
    androidEmulator: createMockAndroidEmulator(),
    /**
     * Mac Desktop in the hosted web client: `getStatus` answers honestly with
     * `supported: false`, which is what hides the tab, and every other method
     * is a stub nothing on this surface calls. The namespace has to EXIST —
     * the Work pane reads the capability on mount, and an undefined namespace
     * would throw there rather than hide a tool.
     */
    macDesktop: browserMockMacScreen ?? {
      getStatus: async (_args?: unknown, pin?: OpenProjectBinding | null) => (pin?.kind === "remote" && pin.targetId === BROWSER_MOCK_REMOTE_WORK_TARGET_ID
        ? browserMockRemoteMacDesktopStatus()
        : BROWSER_MOCK_LOCAL_MAC_DESKTOP_STATUS) as any,
      start: resolvedArg(null as never),
      stop: resolvedArg({ stopped: false, releasedWindows: 0 }),
      listWindows: resolvedArg([]),
      open: resolvedArg(null as never),
      claimWindow: resolvedArg(null as never),
      releaseWindow: resolvedArg({ released: 0 }),
      closeWindow: resolvedArg(null as never),
      observe: resolvedArg(null as never),
      click: resolvedArg(null as never),
      type: resolvedArg(null as never),
      press: resolvedArg(null as never),
      scroll: resolvedArg(null as never),
      drag: resolvedArg(null as never),
      wait: resolvedArg(null as never),
      screenshot: resolvedArg(null as never),
      startRecording: resolvedArg(null as never),
      stopRecording: resolvedArg(null as never),
      startStream: resolvedArg(null as never),
      stopStream: resolvedArg(null as never),
      getStreamStatus: resolvedArg(null as never),
      takeControl: resolvedArg(null as never),
      returnControl: resolvedArg(null),
      renewLease: resolvedArg(null),
      present: resolvedArg({ moved: 0 }),
      resolveStreamUrl: resolvedArg({ url: null, forwarded: false, error: null }),
      onEvent: () => () => {},
    },
    builtInBrowser: {
      getStatus: resolved({
        attached: false,
        partition: "persist:ade-browser",
        storageProfileKey: "global",
        collectionKey: "personal",
        collectionProjectRoot: null,
        persistentProfile: true,
        visible: false,
        bounds: { x: 0, y: 0, width: 0, height: 0 },
        activeTabId: null,
        tabs: [],
        url: null,
        title: null,
        isLoading: false,
        canGoBack: false,
        canGoForward: false,
        isInspecting: false,
        hasSelection: false,
        ownerLaneId: null,
        ownerChatSessionId: null,
        ownerClaimedAt: null,
        ownerLeaseExpiresAt: null,
      }),
      requestOriginAccess: resolvedArg({
        origin: null,
        required: false,
        granted: true,
        status: {} as any,
      }),
      getProfileDiagnostics: resolved({
        partition: "persist:ade-browser",
        storageProfileKey: "global" as const,
        persistentProfile: true as const,
        cookieCount: 0,
        persistentCookieCount: 0,
        sessionCookieCount: 0,
        cookieDomains: [],
        cacheSizeBytes: 0,
        persistedPermissionDecisionCount: 0,
        tabRestorationEnabled: false,
        lastStorageFlushAt: null,
      }),
      listPermissions: resolved({ permissions: [] }),
      clearPermissions: resolvedArg({ removed: 0, permissions: [] }),
      listTrustedCertificates: resolved({ certificates: [] }),
      revokeTrustedCertificates: resolvedArg({ certificates: [] }),
      browserSettings: createMockBrowserSettings(),
      agentAccess: createMockBrowserAgentAccess(),
      loginImport: {
        capabilities: resolved({ platform: "other" as const, anySupported: false, browsers: [] }),
        listSources: resolved({
          platform: "other" as const,
          sources: [],
          capabilities: { platform: "other" as const, anySupported: false, browsers: [] },
        }),
        // Shape-conforming, like the hosted web client's stub: `{} as any`
        // handed a preview run an object with none of `ok`/`sourceId`/`status`,
        // which is a different failure from "not available here".
        listDomains: resolvedArg(LOGIN_IMPORT_UNAVAILABLE),
        import: resolvedArg(LOGIN_IMPORT_UNAVAILABLE),
      },
      claim: resolvedArg({} as any),
      showPanel: resolvedArg({} as any),
      setBounds: resolvedArg({} as any),
      navigate: resolvedArg({} as any),
      createTab: resolvedArg({} as any),
      switchTab: resolvedArg({} as any),
      keepTab: resolvedArg({} as any),
      handTabToChat: resolvedArg({} as any),
      closeTab: resolvedArg({} as any),
      reload: resolvedArg({} as any),
      goBack: resolvedArg({} as any),
      goForward: resolvedArg({} as any),
      stop: resolvedArg({} as any),
      startInspect: resolvedArg({} as any),
      stopInspect: resolved(async () => {}),
      captureScreenshot: resolvedArg({} as any),
      selectPoint: resolvedArg({} as any),
      selectCurrent: resolvedArg({} as any),
      clearSelection: resolved({ ok: true as const }),
      onEvent: () => () => {},
    },
    terminal: {
      list: async (_args: any = {}) => [] as any[],
      read: async () => ({ output: "", truncated: false, exitCode: null }),
      preview: async () => ({ output: "", truncated: false }),
      write: resolved({ ok: true as const }),
      signal: resolved({ ok: true as const }),
      activeForChat: async () => null,
      reattachChatCli: async () => ({
        ok: false as const,
        reason: "Browser mock does not attach chat CLI terminals.",
      }),
    },
    cto: {
      getAttention: resolved({ status: "idle", awaitingInput: false, since: null }),
      getNeeds: resolved({ needs: [] }),
      getState: resolvedArg({
        identity: ADE_DB_SNAPSHOT?.ctoState?.identity ?? {
          name: "CTO",
          version: 1,
          persona: "Mock CTO persona",
          modelPreferences: { provider: "claude", model: "sonnet" },
          updatedAt: now,
        },
        recentSessions: ADE_DB_SNAPSHOT?.ctoState?.recentSessions ?? [],
      }),
      getOnboardingState: resolved({
        completedSteps: ["identity"],
        completedAt: now,
      }),
      completeOnboardingStep: resolvedArg({
        completedSteps: ["identity"],
        completedAt: now,
      }),
      getMemory: async () => mockCtoMemorySnapshot(),
      updateNotes: async (args: { scope: "project" | "user"; text: string }) => {
        mockCtoNotes[args.scope] = args.text;
        return mockCtoMemorySnapshot();
      },
      updateOpenWork: resolvedArg({
        memory: "", memoryBytes: 0, memoryLimitBytes: 4096,
        userNotes: "", userNotesBytes: 0, userNotesLimitBytes: 2048, openWork: [],
        updatedAt: now,
      }),
      searchMemoryArchive: async (args: { query?: string; kinds?: string[]; id?: number } = {}) => {
        const visible = mockCtoArchive.filter((entry) => !entry.pinned);
        const counts: Record<string, number> = { note: 0, fact: 0, decision: 0, discovery: 0, story: 0 };
        for (const entry of visible) counts[entry.kind] = (counts[entry.kind] ?? 0) + 1;
        const words = (args.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
        const entries = typeof args.id === "number"
          ? visible.filter((entry) => entry.id === args.id).map((entry) => ({ ...entry, text: entry.fullText ?? entry.text, truncated: false }))
          : visible.filter((entry) => (!args.kinds?.length || args.kinds.includes(entry.kind))
            && words.every((word) => (entry.fullText ?? entry.text).toLowerCase().includes(word)));
        return {
          available: true,
          mode: words.length ? "keyword" : "recent",
          nextBefore: null,
          counts,
          entries: entries.map(({ pinned: _pinned, fullText: _fullText, ...entry }) => entry),
        };
      },
      recallArchivedNote: async (args: { id: number; scope?: "project" | "user" }) => {
        const entry = mockCtoArchive.find((item) => item.id === args.id && !item.pinned);
        if (entry) {
          const scope = args.scope ?? (entry.scope === "user" ? "user" : "project");
          mockCtoNotes[scope] = `${mockCtoNotes[scope]}\n${entry.text}`;
          entry.pinned = true;
        }
        return mockCtoMemorySnapshot();
      },
      refreshContext: resolvedArg({ refreshed: true }),
      ensureSession: resolvedArg({
        id: "mock-cto-session",
        laneId: "lane-main",
        provider: "claude",
        model: "sonnet",
        identityKey: "cto",
        capabilityMode: "full_tooling",
        // `?mockCtoSpawns=working` leaves the CTO's own turn running.
        status: BROWSER_MOCK_CTO_SPAWNS === "working" ? "active" : "idle",
        createdAt: now,
        lastActivityAt: now,
      }),
      updateIdentity: resolvedArg({
        identity: {
          name: "CTO",
          version: 1,
          persona: "Mock CTO persona",
          modelPreferences: { provider: "claude", model: "sonnet" },
          updatedAt: now,
        },
        recentSessions: [],
      }),
      previewSystemPrompt: resolvedArg({
        prompt: `You are the CTO for this project inside ${BRAND.NAME}.`,
        tokenEstimate: 10,
        sections: [
          {
            id: "doctrine",
            title: `Immutable ${BRAND.NAME} doctrine`,
            content: `You are the CTO for this project inside ${BRAND.NAME}.`,
          },
          {
            id: "continuity",
            title: "Continuity model",
            content: "CTO continuity uses the current project context.",
          },
          {
            id: "capabilities",
            title: "Capability manifest",
            content: `${BRAND.NAME} capabilities are exposed through registered tools.`,
          },
        ],
      }),
      getLinearProjects: resolvedArg(MOCK_LINEAR_PROJECTS),
      getLinearQuickView: resolvedArg({
        connection: MOCK_LINEAR_CONNECTION,
        organization: {
          id: "mock-linear-org",
          name: "ADE",
          urlKey: "ade",
          logoUrl: null,
          gitBranchFormat: null,
          createdIssueCount: 128,
          roadmapEnabled: true,
          customersEnabled: false,
          releasesEnabled: true,
        },
        viewer: {
          id: "mock-linear-user",
          name: "Mock Linear User",
          displayName: "Mock Linear User",
          email: "mock@example.com",
          avatarUrl: null,
          admin: true,
          guest: false,
          url: null,
        },
        projects: [
          {
            id: "mock-linear-project",
            name: "Desktop polish",
            slug: "desktop-polish",
            teamName: "ADE",
            teamKey: "ADE",
            url: "https://linear.app/ade/project/desktop-polish",
            color: "#5E6AD2",
            icon: null,
            description: "Mock Linear project",
            statusName: "Started",
            statusType: "started",
            health: "onTrack",
            progress: 0.42,
            scope: 21,
            priority: 2,
            priorityLabel: "High",
            issueCount: 9,
            completedIssueCount: 4,
            startDate: null,
            targetDate: null,
            leadName: "Mock Linear User",
            teamKeys: ["ADE"],
          },
        ],
        teams: [
          {
            id: "mock-linear-team",
            key: "ADE",
            name: "ADE",
            displayName: "ADE",
            color: "#5E6AD2",
            issueCount: 32,
            cyclesEnabled: true,
            private: false,
          },
          {
            id: "mock-linear-team-ops",
            key: "OPS",
            name: "Operations",
            displayName: "Operations",
            color: "#F2994A",
            issueCount: 4,
            cyclesEnabled: false,
            private: false,
          },
        ],
        assignedIssues: MOCK_LINEAR_ISSUES.filter((issue) => issue.assigneeId === "mock-linear-user" && !issue.archivedAt),
        recentIssues: MOCK_LINEAR_ISSUES.filter((issue) => !issue.archivedAt),
        fetchedAt: now,
        sdk: {
          packageName: "@linear/sdk",
          surfaces: [
            "viewer",
            "organization",
            "projects",
            "teams",
            "assignedIssues",
            "issues",
          ],
        },
      }),
      getLinearIssuePickerData: resolvedArg(MOCK_LINEAR_PICKER),
      searchLinearIssues: async (args: MockLinearSearchArgs = {}) => mockLinearSearch(args),
      countLinearIssues: async (args: { queries?: Record<string, MockLinearSearchArgs>; cap?: number } = {}) => ({
        counts: Object.fromEntries(Object.entries(args.queries ?? {}).map(([key, query]) => {
          const count = MOCK_LINEAR_ISSUES.filter((issue) => mockLinearMatches(issue, query)).length;
          const cap = typeof args.cap === "number" && args.cap > 0 ? args.cap : null;
          return [key, cap !== null && count > cap ? { count: cap, capped: true } : { count, capped: false }];
        })),
      }),
      getLinearCustomViews: resolvedArg(MOCK_LINEAR_VIEWS),
      getLinearViewPreferences: async (args: { viewType?: string; customViewId?: string | null } = {}) => mockLinearGetPrefs(args),
      updateLinearViewPreferences: async (args: Parameters<typeof mockLinearUpdatePrefs>[0]) => mockLinearUpdatePrefs(args),
      getLinearRailData: async (args: { teamKey?: string | null } | undefined) => mockLinearRailData(args ?? {}),
      getLinearDocument: async (args: { documentId: string }) => {
        const doc = MOCK_LINEAR_DOCUMENTS.find((entry) => entry.id === args?.documentId);
        return doc ? { ...doc, content: doc.id === "mock-linear-doc-spec" ? MOCK_LINEAR_DOCUMENT_CONTENT : `# ${doc.title}\n\nShort document in the browser preview.\n\n- One\n- Two` } : null;
      },
      getLinearIssue: async (args: { issueId: string }) => {
        const issue = MOCK_LINEAR_ISSUES.find((entry) => entry.id === args.issueId || entry.identifier === args.issueId);
        return issue ? { ...issue } : null;
      },
      updateLinearIssue: async (args: Parameters<typeof mockLinearUpdate>[0]) => mockLinearUpdate(args),
      getLinearIssueComments: resolvedArg([
        {
          id: "mock-linear-comment-1",
          body: "Repro is stable on the preview build.",
          createdAt: now,
          userName: "riley",
          userDisplayName: "Riley Chen",
        },
      ]),
      // The ADE agent, installed with no rules yet: the settings card shows step 2.
      getLinearAgentOverview: resolvedArg({
        available: true,
        message: null,
        status: {
          ok: true as const,
          orgId: "mock-org",
          orgName: MOCK_LINEAR_CONNECTION.organizationName,
          installed: !browserMockFlag("mockLinearAgentOff"),
          appUserId: "mock-agent",
          installedAt: null,
          installedByMe: true,
          fallbackMode: "reply" as const,
          runnerIsMe: false,
          runnerConfigured: false,
          me: { linearUserId: "mock-linear-user", registered: true },
          members: [
            { linearUserId: "mock-linear-user", displayName: "Mock Linear User", isMe: true, registeredAt: null, lastSeenAt: null },
            { linearUserId: "mock-linear-riley", displayName: "Riley Chen", isMe: false, registeredAt: null, lastSeenAt: null },
          ],
        },
        rules: [],
        activeSessions: [],
      }),
      getLinearConnectionStatus: resolvedArg(
        browserMockFlag("mockLinearOff")
          ? { ...MOCK_LINEAR_CONNECTION, tokenStored: false, connected: false }
          // `?mockLinearMember`: signed in as a workspace member, not an admin.
          : { ...MOCK_LINEAR_CONNECTION, viewerIsAdmin: !browserMockFlag("mockLinearMember") },
      ),
      setLinearToken: resolvedArg({
        ...MOCK_LINEAR_CONNECTION,
        authMode: "manual" as const,
        message: "Linear token accepted in browser preview.",
      }),
      clearLinearToken: resolvedArg({
        tokenStored: false,
        connected: false,
        viewerId: null,
        viewerName: null,
        organizationId: null,
        organizationName: null,
        organizationUrlKey: null,
        organizationLogoUrl: null,
        projectCount: 0,
        projectPreview: [],
        checkedAt: now,
        authMode: null,
        oauthAvailable: true,
        tokenExpiresAt: null,
        message: "Linear disconnected in browser preview.",
      }),
      setLinearOAuthClient: resolvedArg({
        tokenStored: false,
        connected: false,
        viewerId: null,
        viewerName: null,
        checkedAt: now,
        authMode: null,
        oauthAvailable: true,
        tokenExpiresAt: null,
        message: "Linear OAuth configured.",
      }),
      clearLinearOAuthClient: resolvedArg({
        tokenStored: false,
        connected: false,
        viewerId: null,
        viewerName: null,
        checkedAt: now,
        authMode: null,
        oauthAvailable: false,
        tokenExpiresAt: null,
        message: "Linear OAuth configuration cleared.",
      }),
      startLinearOAuth: resolvedArg({
        sessionId: "linear-oauth-mock",
        authUrl: "https://linear.app/oauth/authorize",
        redirectUri: "http://127.0.0.1:3000/oauth/callback",
      }),
      getLinearOAuthSession: resolvedArg({
        status: "completed",
        connection: {
          tokenStored: true,
          connected: true,
          viewerId: "viewer-mock",
          viewerName: "Mock Linear User",
          checkedAt: now,
          authMode: "oauth",
          oauthAvailable: true,
          tokenExpiresAt: null,
          message: null,
        },
      }),
    },
    externalSessions: createMockExternalSessionsApi(() => MOCK_LANES),
    // Stateful on purpose: the accounts UI adds, renames and removes rows, and
    // a stub that always returned the same two entries would make every one of
    // those interactions look broken in the Vite-only preview.
    apiCredentials: {
      list: async (args?: ApiCredentialListArgs) =>
        mockApiCredentials.filter((row) => !args?.provider || row.provider === args.provider),
      get: async (args: ApiCredentialGetArgs) =>
        mockApiCredentials.find(
          (row) => row.provider === args.provider
            && row.credentialId === (args.credentialId ?? "default"),
        ) ?? null,
      store: async (args: ApiCredentialStoreArgs) => {
        const credentialId = args.credentialId
          ?? `${args.label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-mock`;
        const stamp = new Date().toISOString();
        const next: ApiCredentialSummary = {
          provider: args.provider,
          credentialId,
          label: args.label,
          ...(args.envVar ? { envVar: args.envVar } : {}),
          ...(args.baseUrl ? { baseUrl: args.baseUrl } : {}),
          ...(args.protocol ? { protocol: args.protocol } : {}),
          ...(args.models?.length ? { models: args.models } : {}),
          source: "store",
          createdAt: stamp,
          updatedAt: stamp,
          maskedTail: `••••${args.key.slice(-4)}`,
        };
        const index = mockApiCredentials.findIndex(
          (row) => row.provider === args.provider && row.credentialId === credentialId,
        );
        if (index >= 0) mockApiCredentials.splice(index, 1, next);
        else mockApiCredentials.push(next);
        return next;
      },
      remove: async (args: ApiCredentialRemoveArgs) => {
        const index = mockApiCredentials.findIndex(
          (row) => row.provider === args.provider
            && row.credentialId === (args.credentialId ?? "default"),
        );
        if (index >= 0) mockApiCredentials.splice(index, 1);
      },
    },
    proxy: {
      status: async () => ({
        installed: false,
        running: false,
        port: null,
        version: null,
        logins: [],
      }),
      ensureRunning: async () => ({
        installed: false,
        running: false,
        port: null,
        version: null,
        logins: [],
      }),
      signIn: async () => ({
        status: "error" as const,
        error: `Subscription sign-in needs the ${BRAND.NAME} desktop app.`,
      }),
      signOut: async () => ({ ok: true as const }),
      setDisabled: async () => ({ ok: true as const }),
    },
    providerInstances: {
      list: async (args?: { provider?: "claude" | "codex" }) =>
        mockProviderInstances.filter((instance) => !args?.provider || instance.provider === args.provider),
      create: async (args: { provider: "claude" | "codex"; label?: string; accentColor?: string }) => {
        const id = `${args.provider}-${mockProviderInstances.length + 1}`;
        const instance = {
          id,
          provider: args.provider,
          label: id,
          ...(args.accentColor ? { accentColor: args.accentColor } : {}),
          configHome: `/mock/.ade/provider-homes/${args.provider}/${mockProviderInstances.length + 1}`,
          isDefault: false,
          createdAt: now,
          signedIn: false,
        };
        mockProviderInstances.push(instance);
        return { instance, loginCommand: mockProviderInstanceLoginCommand(instance) };
      },
      remove: async (args: { id: string }) => {
        const index = mockProviderInstances.findIndex((instance) => instance.id === args.id);
        const configHome = index >= 0 ? mockProviderInstances[index]!.configHome : "";
        if (index >= 0) mockProviderInstances.splice(index, 1);
        return { removed: index >= 0, configHome };
      },
      setDefault: async (args: { id: string }) => {
        const instance = mockProviderInstanceById(args.id);
        for (const other of mockProviderInstances) {
          if (other.provider === instance.provider) other.isDefault = other.id === instance.id;
        }
        return instance;
      },
      // A simulated sign-in: the link appears at once, the code prompt after a
      // beat, and a pasted code finishes it — enough to walk every state.
      loginStart: async (args: { id: string }) => {
        const instance = mockProviderInstanceById(args.id);
        const loginId = `mock-login-${Date.now()}`;
        mockLogins.set(loginId, {
          loginId,
          instanceId: instance.id,
          provider: instance.provider,
          state: "running",
          url: instance.provider === "claude"
            ? "https://claude.ai/oauth/authorize?code=true&client_id=mock&response_type=code"
            : "https://auth.openai.com/oauth/authorize?client_id=mock",
          awaitingCode: false,
          output: "Opening browser to sign in…\nIf the browser didn't open, visit the link below.\n",
          startedAt: new Date().toISOString(),
        });
        setTimeout(() => {
          const login = mockLogins.get(loginId);
          if (login?.state === "running") {
            login.awaitingCode = true;
            login.output += "Paste code here if prompted > ";
          }
        }, 1500);
        return { ...mockLogins.get(loginId)! };
      },
      loginStatus: async (args: { loginId: string }) => ({ ...mockLogins.get(args.loginId)! }),
      loginSubmitCode: async (args: { loginId: string; code: string }) => {
        const login = mockLogins.get(args.loginId)!;
        login.awaitingCode = false;
        login.state = "verifying";
        login.output += "\nLogin successful.\n";
        setTimeout(() => {
          const instance = mockProviderInstanceById(login.instanceId);
          instance.signedIn = true;
          instance.account = instance.account ?? { email: "new.account@example.com", plan: "Claude Max 20x" };
          login.state = "succeeded";
          login.email = instance.account.email;
          login.endedAt = new Date().toISOString();
        }, 900);
        return { ...login };
      },
      loginCancel: async (args: { loginId: string }) => {
        const login = mockLogins.get(args.loginId)!;
        login.state = "cancelled";
        return { ...login };
      },
      signOut: async (args: { id: string }) => {
        const instance = mockProviderInstanceById(args.id);
        delete instance.account;
        instance.signedIn = false;
        return instance;
      },
      dismissReplaced: async (args: { id: string }) => {
        const instance = mockProviderInstanceById(args.id);
        delete instance.replacedAccount;
        return instance;
      },
      setAccent: async (args: { id: string; accentColor: string | null }) => {
        const instance = mockProviderInstanceById(args.id);
        if (args.accentColor) instance.accentColor = args.accentColor;
        else delete instance.accentColor;
        return instance;
      },
      getSettings: async (args: { provider: "claude" | "codex" }) =>
        ({ ...mockProviderInstanceSettings[args.provider] }),
      setSettings: async (args: {
        provider: "claude" | "codex";
        instanceId?: string;
        settings: ProviderInstanceSettingsPatch;
      }) => {
        const current = mockProviderInstanceSettings[args.provider];
        const account = args.instanceId ? mockProviderInstances.find((entry) => entry.id === args.instanceId) : undefined;
        if (account && args.settings && Object.hasOwn(args.settings, "compaction")) {
          if (args.settings.compaction) account.compaction = args.settings.compaction;
          else delete account.compaction;
        }
        if (account && args.settings && Object.hasOwn(args.settings, "subagentPromptCacheTtl")) {
          if (args.settings.subagentPromptCacheTtl === "1h") account.subagentPromptCacheTtl = "1h";
          else delete account.subagentPromptCacheTtl;
        }
        if (account && args.settings && Object.hasOwn(args.settings, "mainPromptCacheTtl")) {
          if (args.settings.mainPromptCacheTtl) account.mainPromptCacheTtl = args.settings.mainPromptCacheTtl;
          else delete account.mainPromptCacheTtl;
        }
        if (account && args.settings && Object.hasOwn(args.settings, "onExtraUsage")) {
          if (args.settings.onExtraUsage === "stop") account.onExtraUsage = "stop";
          else delete account.onExtraUsage;
        }
        if (typeof args.settings?.smartBalance === "boolean") current.smartBalance = args.settings.smartBalance;
        if (typeof args.settings?.autoStartWindows === "boolean") {
          current.autoStartWindows = args.settings.autoStartWindows;
        }
        return { ...current };
      },
      loginCommand: async (args: { id: string }) =>
        mockProviderInstanceLoginCommand(mockProviderInstanceById(args.id)),
      refresh: async (args?: { provider?: "claude" | "codex" }) =>
        mockProviderInstances.filter((instance) => !args?.provider || instance.provider === args.provider),
    },
    pty: {
      create: resolvedArg({
        ptyId: "mock",
        sessionId: "mock-session",
        pid: 1234,
      }),
      sendToSession: resolvedArg({
        ptyId: "mock",
        sessionId: "mock-session",
        pid: 1234,
        session: null,
        resumed: false,
        reusedExistingRuntime: true,
      }),
      write: resolvedArg(undefined),
      resize: resolvedArg(undefined),
      dispose: resolvedArg(undefined),
      getShellSettings: async () => ({ ...MOCK_TERMINAL_SHELL_SETTINGS }),
      setDefaultShell: async (args: { shellId?: string | null } | null | undefined) => {
        MOCK_TERMINAL_SHELL_SETTINGS.defaultShellId = args?.shellId ?? null;
        return { ...MOCK_TERMINAL_SHELL_SETTINGS };
      },
      releaseSignInHold: resolvedArg({ released: false }),
      setDataSubscriptions: resolvedArg(undefined),
      onData: noop,
      onExit: noop,
    },
    diff: {
      getChanges: resolvedArg({ unstaged: [], staged: [] }),
      getFile: resolvedArg({
        path: "",
        mode: "unstaged" as const,
        original: { exists: false, text: "" },
        modified: { exists: false, text: "" },
      }),
    },
    // Every real `files` method takes an optional trailing machine `pin`. The
    // browser mock models a single synthetic machine, so it accepts the pin to
    // keep the surface identical and then ignores it — there is nowhere else to
    // route to.
    files: {
      writeTextAtomic: resolvedArg2(undefined),
      listWorkspaces: resolvedArg2(getBrowserMockFilesWorkspaces()),
      listTree: async (args: any, _pin?: any) => {
        const workspaceId = String(args?.workspaceId ?? "");
        const parentPath = normalizeBrowserMockRelPath(args?.parentPath);
        return getBrowserMockListTreeNodes(workspaceId, parentPath);
      },
      listTreeChildren: async (args: any, _pin?: any) => {
        const workspaceId = String(args?.workspaceId ?? "");
        const parentPath = normalizeBrowserMockRelPath(args?.parentPath);
        const all = getBrowserMockListTreeNodes(workspaceId, parentPath);
        const offset = Number.isFinite(args?.offset) ? Math.max(0, Math.floor(args.offset)) : 0;
        const limit = Number.isFinite(args?.limit) ? Math.max(1, Math.floor(args.limit)) : 500;
        const pageEnd = Math.min(offset + limit, all.length);
        return {
          parentPath,
          children: all.slice(offset, pageEnd),
          offset,
          limit,
          total: all.length,
          nextOffset: pageEnd < all.length ? pageEnd : null,
        };
      },
      refreshGitDecorations: async (args: any, _pin?: any) => ({
        workspaceId: String(args?.workspaceId ?? ""),
        files: [],
        directories: [],
      }),
      openExternalPath: async () => {
        throw new Error("External local files are not available in the browser mock.");
      },
      readFile: async (args: any, _pin?: any) => {
        const workspaceId = String(args?.workspaceId ?? "");
        const relPath = String(args?.path ?? "");
        return getBrowserMockReadFilePayload(workspaceId, relPath);
      },
      readFileRange: async (args: any, _pin?: any) => {
        const offset = Number.isFinite(args?.offset) ? Math.max(0, Math.floor(args.offset)) : 0;
        return {
          path: String(args?.path ?? ""),
          encoding: "utf-8" as const,
          content: "",
          rangeStart: offset,
          rangeEnd: offset,
          totalSize: offset,
          nextOffset: null,
          eof: true,
        };
      },
      gitBlame: async (args: any, _pin?: any) => ({ path: String(args?.path ?? ""), lines: [] }),
      writeText: resolvedArg2(undefined),
      createFile: resolvedArg2(undefined),
      createDirectory: resolvedArg2(undefined),
      rename: resolvedArg2(undefined),
      delete: resolvedArg2(undefined),
      watchChanges: resolvedArg2(undefined),
      stopWatching: resolvedArg2(undefined),
      quickOpen: async (args: any, _pin?: any) => {
        const workspaceId = String(args?.workspaceId ?? "");
        const q = String(args?.query ?? "")
          .trim()
          .toLowerCase();
        const limit = Number.isFinite(args?.limit)
          ? Math.max(1, Math.floor(args.limit))
          : 25;
        const rootNodes = getBrowserMockListTreeNodes(workspaceId, "");
        const flat: { path: string; score: number }[] = [];
        const maxCollect = 400;
        const walk = (nodes: any[], prefixScore: number) => {
          if (flat.length >= maxCollect) return;
          for (const node of nodes) {
            if (!node?.path) continue;
            const hay = String(node.path).toLowerCase();
            if (!q || hay.includes(q)) {
              flat.push({
                path: node.path,
                score: prefixScore + (node.name?.length ?? 0),
              });
            }
            if (node.type === "directory") {
              const kids = getBrowserMockListTreeNodes(workspaceId, node.path);
              if (kids.length) walk(kids, prefixScore + 1);
            }
            if (flat.length >= maxCollect) return;
          }
        };
        walk(rootNodes, 0);
        if (!q) {
          // Mirror the real index service: an empty query browses the
          // workspace shallowest-path-first, tie-broken by path.
          const depthOf = (p: string) => p.split(/[/\\]/).length;
          flat.sort((a, b) => depthOf(a.path) - depthOf(b.path) || a.path.localeCompare(b.path));
        }
        return flat.slice(0, limit);
      },
      searchText: resolvedArg2([]),
      onChange: noop,
    },
    git: {
      stageFile: resolvedArg({ ok: true }),
      stageAll: resolvedArg({ ok: true }),
      unstageFile: resolvedArg({ ok: true }),
      unstageAll: resolvedArg({ ok: true }),
      discardFile: resolvedArg({ ok: true }),
      restoreStagedFile: resolvedArg({ ok: true }),
      commit: resolvedArg({ ok: true }),
      listRecentCommits: async (args: any = {}) =>
        mockLaneRecentCommits(args) ?? [
          {
            sha: "abcdef1234567890",
            shortSha: "abcdef1",
            parents: [],
            authorName: `${BRAND.NAME} Browser Mock`,
            authoredAt: now,
            subject: "Browser mock HEAD commit",
            pushed: true,
          },
        ],
      listCommitFiles: resolvedArg([]),
      getCommitMessage: async (args: any = {}) =>
        MOCK_COMMIT_MESSAGES.get(String(args?.commitSha ?? "")) ?? "",
      getCommit: resolvedArg(null),
      isCommitInLaneHistory: resolvedArg(true),
      revertCommit: resolvedArg({ ok: true }),
      cherryPickCommit: resolvedArg({ ok: true }),
      createTag: resolvedArg({ ok: true }),
      resetToCommit: resolvedArg({ ok: true }),
      stashPush: resolvedArg({ ok: true }),
      stashList: resolvedArg([]),
      stashApply: resolvedArg({ ok: true }),
      stashPop: resolvedArg({ ok: true }),
      stashDrop: resolvedArg({ ok: true }),
      fetch: resolvedArg({ ok: true }),
      pull: resolvedArg({ ok: true }),
      undoLastHeadChange: resolvedArg({ ok: true }),
      redoLastHeadChange: resolvedArg({ ok: true }),
      getSyncStatus: resolvedArg({
        hasUpstream: true,
        upstreamState: "tracking",
        upstreamRef: "origin/main",
        ahead: 0,
        behind: 0,
        diverged: false,
        recommendedAction: "none",
      }),
      getSyncStatuses: async (args: GitSyncStatusesArgs) => Object.fromEntries(
        (Array.isArray(args?.laneIds) ? args.laneIds : []).map((laneId: string) => [laneId, {
          hasUpstream: true,
          upstreamState: "tracking",
          upstreamRef: "origin/main",
          ahead: 0,
          behind: 0,
          diverged: false,
          recommendedAction: "none",
        }]),
      ),
      getOriginRemote: resolvedArg({
        remoteUrl: "git@github.com:ade/browser-preview.git",
        branch: "main",
      }),
      getUserIdentity: resolvedArg({ name: "Mock User", email: "mock@example.com" }),
      sync: resolvedArg({ ok: true }),
      push: resolvedArg({ ok: true }),
      getConflictState: resolvedArg({ hasConflicts: false }),
      rebaseContinue: resolvedArg({ ok: true }),
      rebaseAbort: resolvedArg({ ok: true }),
      mergeContinue: resolvedArg({ ok: true }),
      mergeAbort: resolvedArg({ ok: true }),
      mergeBaseIn: resolvedArg({ operationId: "mock", preHeadSha: null, postHeadSha: null, baseBranch: "main", mergedRef: "origin/main", upToDate: false, fetched: true }),
      listBranches: resolvedArg([]),
      checkoutBranch: resolvedArg({ ok: true }),
    },
    conflicts: {
      getLaneStatus: resolvedArg({ status: "clean" }),
      listOverlaps: resolvedArg([]),
      getRiskMatrix: resolved([]),
      runPrediction: resolved({ assessments: [] }),
      listProposals: resolvedArg([]),
      prepareProposal: resolvedArg({}),
      requestProposal: resolvedArg({}),
      applyProposal: resolvedArg({}),
      undoProposal: resolvedArg({}),
      onEvent: noop,
    },
    context: {
      getStatus: resolved({ initialized: false }),
      generateDocs: resolvedArg({}),
      openDoc: resolvedArg(undefined),
    },
    github: {
      getStatus: async () => browserMockGithubStatus({
        tokenStored: true,
        patTokenStored: false,
        tokenDecryptionFailed: false,
        storageScope: "app",
        authSource: "app",
        writeAuthSource: "gh",
        tokenType: "oauth",
        repo: { owner: "acme-labs", name: "acme-shop" },
        hasOrigin: true,
        userLogin: "ada",
        scopes: ["repo", "workflow"],
        ghCliPath: "/opt/homebrew/bin/gh",
        ghAuthError: null,
        checkedAt: new Date().toISOString(),
        authFailure: null,
        rateLimit: null,
        credentialStates: [
          {
            source: "environment",
            available: false,
            capabilities: ["read", "write"],
            activeFor: [],
            state: "unavailable",
            failure: null,
            rateLimit: null,
          },
          {
            source: "app",
            available: true,
            capabilities: ["read"],
            activeFor: ["read"],
            state: "active",
            failure: null,
            rateLimit: null,
          },
          {
            source: "gh",
            available: true,
            capabilities: ["read", "write"],
            activeFor: ["write"],
            state: "active",
            failure: null,
            rateLimit: null,
          },
          {
            source: "pat",
            available: false,
            capabilities: ["read", "write"],
            activeFor: [],
            state: "unavailable",
            failure: null,
            rateLimit: null,
          },
        ],
        credentialFallback: null,
        backgroundRefreshPausedUntil: null,
        repoAccessOk: true,
        repoAccessError: null,
        connected: true,
      }),
      getRemoteStatus: resolved({
        repo: { owner: "acme-labs", name: "acme-shop" },
        hasOrigin: true,
      }),
      setToken: resolvedArg({
        tokenStored: true,
        patTokenStored: true,
        tokenDecryptionFailed: false,
        storageScope: "app",
        authSource: "pat",
        tokenType: "classic",
        repo: { owner: "acme-labs", name: "acme-shop" },
        hasOrigin: true,
        userLogin: "ada",
        scopes: ["repo", "workflow"],
        ghCliPath: "/opt/homebrew/bin/gh",
        ghAuthError: null,
        checkedAt: new Date().toISOString(),
        repoAccessOk: true,
        repoAccessError: null,
        connected: true,
      }),
      clearToken: resolved({
        tokenStored: false,
        patTokenStored: false,
        tokenDecryptionFailed: false,
        storageScope: "app",
        authSource: "none",
        tokenType: "unknown",
        repo: { owner: "acme-labs", name: "acme-shop" },
        hasOrigin: true,
        userLogin: null,
        scopes: [],
        ghCliPath: "/opt/homebrew/bin/gh",
        ghAuthError: null,
        checkedAt: null,
        repoAccessOk: null,
        repoAccessError: null,
        connected: false,
      }),
      getAppUserAuthStatus: resolved({
        configured: true,
        tokenStored: true,
        userLogin: "ada",
        expiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString(),
        refreshTokenExpiresAt: new Date(Date.now() + 180 * 24 * 60 * 60 * 1000).toISOString(),
        credentialState: "authorized",
        refreshBlockedUntil: null,
        lastRefreshError: null,
        checkedAt: new Date().toISOString(),
        error: null,
      }),
      startAppUserDeviceAuth: resolved({
        sessionId: "mock-github-device-session",
        userCode: "ADE-MOCK",
        verificationUri: "https://github.com/login/device",
        verificationUriComplete: "https://github.com/login/device",
        expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
        intervalSec: 5,
      }),
      pollAppUserDeviceAuth: resolved({
        status: "authorized",
        intervalSec: null,
        message: null,
        authStatus: {
          configured: true,
          tokenStored: true,
          userLogin: "ada",
          expiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString(),
          refreshTokenExpiresAt: new Date(Date.now() + 180 * 24 * 60 * 60 * 1000).toISOString(),
          credentialState: "authorized",
          refreshBlockedUntil: null,
          lastRefreshError: null,
          checkedAt: new Date().toISOString(),
          error: null,
        },
      }),
      clearAppUserAuth: resolved({
        configured: true,
        tokenStored: false,
        userLogin: null,
        expiresAt: null,
        refreshTokenExpiresAt: null,
        credentialState: "missing",
        refreshBlockedUntil: null,
        lastRefreshError: null,
        checkedAt: new Date().toISOString(),
        error: null,
      }),
      getRequestBudget: resolved({ pausedUntil: null, failureKind: null, retryAt: null }),
      isRepoStarred: resolved("unknown"),
      detectRepo: resolved({ owner: "acme-labs", name: "acme-shop" }),
      getAppInstallationStatus: resolved({
        repo: { owner: "acme-labs", name: "acme-shop" },
        appName: BRAND.NAME,
        appSlug: "daex-for-github",
        installUrl: "https://github.com/apps/daex-for-github/installations/new",
        manageUrl: "https://github.com/settings/installations",
        relayConfigured: true,
        installed: true,
        state: "configured",
        installationId: 123,
        repositorySelection: "all",
        lastSeenAt: new Date().toISOString(),
        webhookEvents: ["installation", "installation_repositories", "pull_request"],
        missingWebhookEvents: [],
        webhookState: "active",
        webhookLastSeenAt: new Date().toISOString(),
        checkedAt: new Date().toISOString(),
        error: null,
        appUserAuthFailure: null,
      }),
      listRepoAutolinks: resolved([]),
      createRepoAutolink: resolvedArg({ id: 1, keyPrefix: "ADEPR-", urlTemplate: "https://ade-app.dev/open?type=pr&repo=acme-labs%2Facme-shop&number=<num>", isAlphanumeric: false }),
      listRepoLabels: resolved([]),
      listRepoCollaborators: resolved([]),
      onStatusChanged: noop,
    },
    jira: {
      getConnectionStatus: async () => browserMockFlag("mockJiraOff")
        ? { connected: false, siteUrl: null, email: null, account: null, error: null, checkedAt: new Date().toISOString() }
        : { connected: true, siteUrl: "https://ade.atlassian.net", email: "morgan@example.com", account: MOCK_JIRA_ACCOUNT, error: null, checkedAt: new Date().toISOString() },
      connect: resolvedArg({ connected: true, siteUrl: "https://ade.atlassian.net", email: "morgan@example.com", account: MOCK_JIRA_ACCOUNT, error: null, checkedAt: new Date().toISOString() }),
      disconnect: resolved({ connected: false, siteUrl: null, email: null, account: null, error: null, checkedAt: new Date().toISOString() }),
      listProjects: async (args: any = {}) => MOCK_JIRA_PROJECTS.filter((project) => !args.query || `${project.key} ${project.name}`.toLowerCase().includes(String(args.query).toLowerCase())),
      listIssues: async (args: any = {}) => {
        const projectKeys = Array.isArray(args.projectKeys) ? args.projectKeys : [];
        const query = String(args.query ?? "").toLowerCase();
        const matches = MOCK_JIRA_ISSUES.filter((issue) =>
          (!projectKeys.length || projectKeys.includes(issue.projectKey))
          && (args.state !== "done" || issue.status.category === "done")
          && (args.state !== "open" || issue.status.category !== "done")
          && (!query || `${issue.key} ${issue.title} ${issue.labels.join(" ")}`.toLowerCase().includes(query))
          && (args.assignee !== "me" || issue.assignee?.accountId === MOCK_JIRA_ACCOUNT.accountId),
        );
        const limit = Math.max(1, Math.min(100, Number(args.limit) || 50));
        const start = Number.parseInt(String(args.cursor ?? "0"), 10) || 0;
        const issues = matches.slice(start, start + limit);
        return { issues, nextCursor: start + issues.length < matches.length ? String(start + issues.length) : null };
      },
      getIssue: async (args: any) => MOCK_JIRA_ISSUES.find((issue) => issue.key === args.key) ?? MOCK_JIRA_ISSUES[0],
      listComments: async (args: any) => {
        const issue = MOCK_JIRA_ISSUES.find((candidate) => candidate.key === args.key) ?? MOCK_JIRA_ISSUES[0];
        return { comments: issue.comments, nextCursor: null };
      },
      addComment: async (args: any) => ({ id: `mock-jira-comment-${Date.now()}`, author: MOCK_JIRA_ACCOUNT, body: String(args.body ?? ""), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }),
      updateIssue: resolved(undefined),
      listTransitions: async () => [
        { id: "11", name: "Start Progress", to: { id: "3", name: "In Progress", category: "indeterminate" } },
        { id: "21", name: "Resolve Issue", to: { id: "6", name: "Done", category: "done" } },
        { id: "31", name: "Reopen Issue", to: { id: "1", name: "To Do", category: "new" } },
      ],
      transitionIssue: resolved(undefined),
      listAssignableUsers: resolved([MOCK_JIRA_ACCOUNT, { accountId: "mock-jira-user-2", displayName: "Taylor Kim", avatarUrl: null, emailAddress: "taylor@example.com" }, { accountId: "mock-jira-user-3", displayName: "Casey Rivera", avatarUrl: null, emailAddress: "casey@example.com" }]),
      listLabels: async (args: any = {}) => ["api", "bug", "docs", "issues", "ui"].filter((label) => !args.query || label.includes(String(args.query).toLowerCase())),
      getCreateMeta: async (args: any) => ({
        projectKey: String(args.projectKey ?? "ADE").toUpperCase(),
        issueTypes: [
          { id: "10000", name: "Bug", iconUrl: null, subtask: false, fields: [{ id: "summary", name: "Summary", required: true, supported: true }, { id: "description", name: "Description", required: false, supported: true }] },
          { id: "10001", name: "Task", iconUrl: null, subtask: false, fields: [{ id: "summary", name: "Summary", required: true, supported: true }, { id: "labels", name: "Labels", required: false, supported: true }] },
          { id: "10002", name: "Story", iconUrl: null, subtask: false, fields: [{ id: "summary", name: "Summary", required: true, supported: true }] },
          { id: "10003", name: "Sub-task", iconUrl: null, subtask: true, fields: [{ id: "summary", name: "Summary", required: true, supported: true }, { id: "customfield_10011", name: "Release train", required: true, supported: false }] },
        ],
        priorities: [{ id: "2", name: "High", iconUrl: null }, { id: "3", name: "Medium", iconUrl: null }, { id: "4", name: "Low", iconUrl: null }],
      }),
      createIssue: async (args: any) => ({ id: `mock-jira-${Date.now()}`, key: `${String(args.projectKey ?? "ADE").toUpperCase()}-104`, url: `https://ade.atlassian.net/browse/${String(args.projectKey ?? "ADE").toUpperCase()}-104` }),
    },
    prs: {
      createFromLane: resolvedArg(
        USE_ADE_DB_SNAPSHOT ? null : (NORMAL_PRS[0] ?? null),
      ),
      linkToLane: resolvedArg(
        USE_ADE_DB_SNAPSHOT ? null : (NORMAL_PRS[0] ?? null),
      ),
      preflightCreateLaneFromPrBranch: async (args: any) => ({
        preflight: buildCreateLaneFromPrPreflight(args),
        lane: null,
        pr: null,
      }),
      createLaneFromPrBranch: async (args: any) => {
        const preflight = buildCreateLaneFromPrPreflight(args);
        const lane = {
          id: `mock-lane-from-pr-${preflight.githubPrNumber}`,
          name: preflight.targetLaneName,
          laneType: "feature",
          baseRef: preflight.baseBranch ?? "main",
          branchRef: preflight.headBranch,
          worktreePath: `${MOCK_PROJECT.rootPath}/.ade/worktrees/mock-${preflight.githubPrNumber}`,
          attachedRootPath: null,
          isEditProtected: false,
          color: null,
          icon: null,
          tags: [],
          folder: null,
          status: {
            dirty: false,
            ahead: 0,
            behind: 0,
            remoteBehind: -1,
            rebaseInProgress: false,
          },
          createdAt: now,
          archivedAt: null,
        };
        const pr =
          ALL_PRS.find(
            (entry: any) =>
              entry.githubPrNumber === preflight.githubPrNumber &&
              entry.repoOwner === preflight.repoOwner &&
              entry.repoName === preflight.repoName,
          ) ??
          ({
            id: `mock-pr-${preflight.githubPrNumber}`,
            laneId: lane.id,
            projectId: MOCK_PROJECT.id,
            repoOwner: preflight.repoOwner,
            repoName: preflight.repoName,
            githubPrNumber: preflight.githubPrNumber,
            githubUrl: preflight.githubUrl,
            githubNodeId: null,
            title: preflight.title,
            state: "open",
            baseBranch: preflight.baseBranch ?? "main",
            headBranch: preflight.headBranch ?? "",
            checksStatus: "none",
            reviewStatus: "none",
            additions: 0,
            deletions: 0,
            lastSyncedAt: now,
            createdAt: now,
            updatedAt: now,
            creationStrategy: "pr_target",
          } as any);
        return { preflight, lane, pr };
      },
      getForLane: async (laneId: string) => {
        const pr = ALL_PRS.find((candidate: any) => candidate.laneId === laneId);
        return pr ? browserMockPrSummaryWithStack(pr) : null;
      },
      listAll: async () => ALL_PRS.map(browserMockPrSummaryWithStack),
      listOpenForRepo: async () =>
        MOCK_GITHUB_SNAPSHOT.repoPullRequests
          .filter((item: any) => item.linkedPrId == null)
          .map((item: any) => ({
            branch: item.headBranch,
            prNumber: item.githubPrNumber,
            title: item.title,
            url: item.githubUrl,
          })),
      refresh: async () => ALL_PRS.map(browserMockPrSummaryWithStack),
      getStatus: async (prId: string) =>
        ADE_DB_PR_SNAPSHOT_BY_ID.get(prId)?.status ??
        MOCK_STATUS_BY_PR[prId] ?? {
          prId,
          state: "open",
          checksStatus: "passing",
          reviewStatus: "none",
          isMergeable: true,
          mergeConflicts: false,
          behindBaseBy: 0,
        },
      getChecks: async (prId: string) =>
        ADE_DB_PR_SNAPSHOT_BY_ID.get(prId)?.checks ??
        MOCK_CHECKS_BY_PR[prId] ??
        [],
      getComments: async (prId: string) =>
        ADE_DB_PR_SNAPSHOT_BY_ID.get(prId)?.comments ??
        MOCK_COMMENTS_BY_PR[prId] ??
        [],
      getReviews: async (prId: string) =>
        ADE_DB_PR_SNAPSHOT_BY_ID.get(prId)?.reviews ??
        MOCK_REVIEWS_BY_PR[prId] ??
        [],
      getDetailBundle: async (prId: string) => ({
        status: ADE_DB_PR_SNAPSHOT_BY_ID.get(prId)?.status ??
          MOCK_STATUS_BY_PR[prId] ?? {
            prId,
            state: "open",
            checksStatus: "passing",
            reviewStatus: "none",
            isMergeable: true,
            mergeConflicts: false,
            behindBaseBy: 0,
          },
        checks: ADE_DB_PR_SNAPSHOT_BY_ID.get(prId)?.checks ?? MOCK_CHECKS_BY_PR[prId] ?? [],
        reviews: ADE_DB_PR_SNAPSHOT_BY_ID.get(prId)?.reviews ?? MOCK_REVIEWS_BY_PR[prId] ?? [],
        comments: ADE_DB_PR_SNAPSHOT_BY_ID.get(prId)?.comments ?? MOCK_COMMENTS_BY_PR[prId] ?? [],
      }),
      getReviewThreads: async (prId: string) => ADE_DB_PR_SNAPSHOT_BY_ID.get(prId)?.reviewThreads ?? [],
      getDetailByGithub: async (args: any) => {
        const detail = getAdeDbPrSnapshotByGithubCoordinates(args)?.detail ?? null;
        return detail ? withMockAssignees(`gh:${args?.repoOwner}/${args?.repoName}#${args?.githubPrNumber}`, detail) : null;
      },
      getFilesByGithub: async (args: any) => getAdeDbPrSnapshotByGithubCoordinates(args)?.files ?? [],
      getCommitsByGithub: async (args: any) => getAdeDbPrSnapshotByGithubCoordinates(args)?.commits ?? [],
      getActionRunsByGithub: async (args: any) => getAdeDbPrSnapshotByGithubCoordinates(args)?.actionRuns ?? [],
      getActivityByGithub: async (args: any) => getAdeDbPrSnapshotByGithubCoordinates(args)?.activity ?? [],
      getStatusByGithub: async (args: any) => getAdeDbPrSnapshotByGithubCoordinates(args)?.status ?? null,
      getChecksByGithub: async (args: any) => getAdeDbPrSnapshotByGithubCoordinates(args)?.checks ?? [],
      getReviewsByGithub: async (args: any) => getAdeDbPrSnapshotByGithubCoordinates(args)?.reviews ?? [],
      getCommentsByGithub: async (args: any) => getAdeDbPrSnapshotByGithubCoordinates(args)?.comments ?? [],
      getReviewThreadsByGithub: async (args: any) => getAdeDbPrSnapshotByGithubCoordinates(args)?.reviewThreads ?? [],
      updateDescription: resolvedArg(undefined),
      delete: resolvedArg({ deleted: true }),
      land: async (args: { prId?: string }) => {
        const pr = ALL_PRS.find((item: any) => item.id === args?.prId) ?? null;
        const stack = pr ? browserMockPrSummaryWithStack(pr).stack : null;
        // A stacked PR merges with every open PR below it, as the host's async stack merge does.
        const stackPrNumbers = stack
          ? (MOCK_GITHUB_SNAPSHOT.stacks.find((item: any) => item.number === stack.number)?.entries ?? [])
              .filter((entry: any) => entry.position <= stack.position && entry.state === "open" && !entry.mergedAt)
              .map((entry: any) => entry.githubPrNumber)
          : null;
        // Record the merge, so the next list read shows it as the host would.
        const mergedAt = new Date().toISOString();
        for (const number of stackPrNumbers ?? (pr ? [pr.githubPrNumber] : [])) {
          for (const item of [...ALL_PRS, ...MOCK_GITHUB_SNAPSHOT.repoPullRequests]) {
            if (item.githubPrNumber !== number) continue;
            Object.assign(item, { state: "merged", mergedAt });
            if (item.id && MOCK_STATUS_BY_PR[item.id]) MOCK_STATUS_BY_PR[item.id].state = "merged";
          }
          const entry = stack
            ? MOCK_GITHUB_SNAPSHOT.stacks.find((item: any) => item.number === stack.number)?.entries
                ?.find((candidate: any) => candidate.githubPrNumber === number)
            : null;
          if (entry) Object.assign(entry, { state: "closed", mergedAt });
        }
        return {
          prId: args?.prId ?? "",
          prNumber: pr?.githubPrNumber ?? 142,
          success: true,
          mergeCommitSha: "abc123",
          branchDeleted: false,
          laneArchived: false,
          error: null,
          ...(stack ? { mergeStatus: "merged", stackPrNumbers } : {}),
        };
      },
      retargetBase: resolvedArg(undefined),
      openInGitHub: resolvedArg(undefined),
      getHealth: resolvedArg({}),
      getConflictAnalysis: resolvedArg({}),
      // Fresh copies, so a refresh after a mock merge re-renders the rows.
      listWithConflicts: async () => ALL_PRS.map(browserMockPrSummaryWithStack),
      listSnapshots: async (args?: { prId?: string; prIds?: string[] }) => {
        let snapshots = ADE_DB_PR_SNAPSHOTS;
        const prId = args?.prId?.trim();
        if (prId) {
          snapshots = snapshots.filter((snapshot) => snapshot.prId === prId);
        } else if (Array.isArray(args?.prIds)) {
          const wanted = new Set(args.prIds);
          snapshots = snapshots.filter((snapshot) => wanted.has(snapshot.prId));
        }
        return snapshots;
      },
      getGitHubSnapshot: resolvedArg(MOCK_GITHUB_SNAPSHOT),
      listGitHubStacks: async () => MOCK_GITHUB_SNAPSHOT.stacks,
      syncGitHubStacks: async () => MOCK_GITHUB_SNAPSHOT.stacks,
      createGitHubStack: async (args: {
        pullRequests: number[];
      }) => {
        const pullRequests = Array.from(new Set(
          (args?.pullRequests ?? []).map(Number).filter((value) => value > 0),
        ));
        const nextNumber = Math.max(
          0,
          ...MOCK_GITHUB_SNAPSHOT.stacks.map((stack: any) => Number(stack.number) || 0),
        ) + 1;
        const stack = {
          id: `mock-stack-${nextNumber}`,
          number: nextNumber,
          nodeId: `MOCK_STACK_${nextNumber}`,
          repoOwner: MOCK_GITHUB_SNAPSHOT.repo?.owner ?? "acme",
          repoName: MOCK_GITHUB_SNAPSHOT.repo?.name ?? "ade",
          baseBranch: "main",
          open: true,
          createdAt: now,
          syncedAt: now,
          lastError: null,
          entries: pullRequests.map((githubPrNumber, index) => {
            const pull = MOCK_GITHUB_SNAPSHOT.repoPullRequests.find(
              (item: any) => item.githubPrNumber === githubPrNumber,
            );
            return {
              githubPrNumber,
              position: index + 1,
              state: pull?.state === "closed" ? "closed" : "open",
              isDraft: Boolean(pull?.isDraft),
              mergedAt: null,
              headBranch: pull?.headBranch ?? `mock/pr-${githubPrNumber}`,
              headSha: `mock-sha-${githubPrNumber}`,
            };
          }),
        };
        MOCK_GITHUB_SNAPSHOT.stacks = [...MOCK_GITHUB_SNAPSHOT.stacks, stack];
        // Mark each PR as stacked, as the host's stack membership does.
        for (const entry of stack.entries) {
          const pull = MOCK_GITHUB_SNAPSHOT.repoPullRequests.find(
            (item: any) => item.githubPrNumber === entry.githubPrNumber,
          );
          if (!pull) continue;
          pull.stack = mockStackMembership(stack, entry);
        }
        return stack;
      },
      addGitHubStackPullRequests: async (args: {
        stackNumber: number;
        pullRequests: number[];
      }) => {
        const stack = MOCK_GITHUB_SNAPSHOT.stacks.find(
          (candidate: any) => candidate.number === Number(args?.stackNumber),
        );
        if (!stack) throw new Error(`Unknown GitHub stack: ${args?.stackNumber}`);
        const known = new Set(
          stack.entries.map((entry: any) => Number(entry.githubPrNumber)),
        );
        for (const githubPrNumber of args?.pullRequests ?? []) {
          const normalizedNumber = Number(githubPrNumber);
          if (!Number.isInteger(normalizedNumber) || normalizedNumber <= 0 || known.has(normalizedNumber)) {
            continue;
          }
          known.add(normalizedNumber);
          const pull = MOCK_GITHUB_SNAPSHOT.repoPullRequests.find(
            (item: any) => item.githubPrNumber === normalizedNumber,
          );
          stack.entries.push({
            githubPrNumber: normalizedNumber,
            position: stack.entries.length + 1,
            state: pull?.state === "closed" ? "closed" : "open",
            isDraft: Boolean(pull?.isDraft),
            mergedAt: null,
            headBranch: pull?.headBranch ?? `mock/pr-${normalizedNumber}`,
            headSha: `mock-sha-${normalizedNumber}`,
          });
        }
        stack.syncedAt = now;
        return stack;
      },
      unstackGitHubStack: async (args: { stackNumber: number }) => {
        const index = MOCK_GITHUB_SNAPSHOT.stacks.findIndex(
          (candidate: any) => candidate.number === Number(args?.stackNumber),
        );
        if (index < 0) return null;
        const [stack] = MOCK_GITHUB_SNAPSHOT.stacks.splice(index, 1);
        return stack ?? null;
      },
      linkChatSession: async () => ({ ok: true }),
      unlinkChatSession: async () => ({ ok: true }),
      setChatWatch: async () => null,
      getChatWatches: async () => [],
      resolveMedia: async () => ({ status: "unavailable" as const, reason: "github_error" as const }),
      linkChatStack: async () => ({ ok: true, linked: 0 }),
      listChatSessionsForPr: async () => [],
      getStackLinkOffer: async () => null,
      onEvent: noop,
      getDetail: async (prId: string) => withMockAssignees(prId,
        ADE_DB_PR_SNAPSHOT_BY_ID.get(prId)?.detail ?? {
          prId,
          body: null,
          labels: [],
          assignees: [],
          requestedReviewers: [],
          author: { login: "", avatarUrl: null },
          isDraft: false,
          milestone: null,
          linkedIssues: [],
        }),
      getFiles: async (prId: string) =>
        ADE_DB_PR_SNAPSHOT_BY_ID.get(prId)?.files ?? MOCK_LIVE_PR_FILES[prId] ?? [],
      getCommits: async (prId: string) =>
        ADE_DB_PR_SNAPSHOT_BY_ID.get(prId)?.commits ?? [],
      getDeployments: resolvedArg([]),
      postReviewComment: resolvedArg({
        id: "mock-review-comment",
        author: "you",
        body: "",
        url: null,
        createdAt: now,
        updatedAt: now,
      }),
      setReviewThreadResolved: resolvedArg(undefined),
      reactToComment: resolvedArg(undefined),
      cleanupBranch: resolvedArg({ deleted: false, reason: "browser-mock" }),
      getActionRuns: resolvedArg([]),
      getActivity: resolvedArg([]),
      addComment: resolvedArg({
        id: "mock",
        author: "you",
        body: "",
        source: "issue",
        url: null,
        path: null,
        line: null,
        createdAt: null,
        updatedAt: null,
      }),
      replyToReviewThread: resolvedArg({
        id: "thread-reply",
        author: "you",
        authorAvatarUrl: null,
        body: "",
        url: null,
        createdAt: null,
        updatedAt: null,
      }),
      resolveReviewThread: resolvedArg(undefined),
      updateTitle: resolvedArg(undefined),
      updateBody: resolvedArg(undefined),
      setLabels: resolvedArg(undefined),
      setAssignees: mockSetAssignees,
      listGitHubFilterOptions: mockListGitHubFilterOptions,
      searchGitHubPrs: mockSearchGitHubPrs,
      requestReviewers: resolvedArg(undefined),
      submitReview: resolvedArg({
        id: "pr-review-1",
        nodeId: "PRR_mock_1",
        htmlUrl: "https://github.com/mock/repo/pull/1#pullrequestreview-1",
        state: "COMMENTED",
        submittedAt: now,
      }),
      close: resolvedArg(undefined),
      reopen: resolvedArg(undefined),
      setDraft: resolvedArg(undefined),
      setAutoMerge: resolvedArg(undefined),
      rerunChecks: resolvedArg(undefined),
    },
    rebase: {
      scanNeeds: resolved(MOCK_REBASE_NEEDS),
      getNeed: resolvedArg(null),
      onEvent: noop,
    },
    history: {
      listOperations: async (args: any = {}) => {
        let rows = ADE_DB_OPERATIONS;
        if (typeof args?.laneId === "string" && args.laneId.trim()) {
          rows = rows.filter(
            (operation) => operation.laneId === args.laneId.trim(),
          );
        }
        if (typeof args?.kind === "string" && args.kind.trim()) {
          rows = rows.filter(
            (operation) => operation.kind === args.kind.trim(),
          );
        }
        if (typeof args?.status === "string" && args.status !== "all") {
          rows = rows.filter((operation) => operation.status === args.status);
        }
        const limit = Number.isFinite(args?.limit)
          ? Math.max(1, Math.floor(args.limit))
          : rows.length;
        return rows.slice(0, limit);
      },
      exportOperations: async (args: any = {}) => ({
        operations: await (window as any).ade.history.listOperations(args),
      }),
    },
    layout: {
      get: resolvedArg(null),
      set: resolvedArg2(undefined),
    },
    tilingTree: {
      get: resolvedArg(null),
      set: resolvedArg2(undefined),
    },
    tests: {
      listSuites: resolved([]),
      run: resolvedArg({}),
      stop: resolvedArg(undefined),
      listRuns: resolved([]),
      getLogTail: resolvedArg(""),
      onEvent: noop,
    },
    projectConfig: {
      get: resolved(BROWSER_MOCK_PROJECT_CONFIG_SNAPSHOT),
      validate: resolvedArg({ ok: true, issues: [] as any[] }),
      // Keeps the lane cleanup rules and pull request settings a save writes,
      // so Settings shows them after its reload in the preview.
      save: async (args: any) => {
        for (const part of ["laneCleanup", "github"]) {
          if (!args?.local || !(part in args.local)) continue;
          const saved = { [part]: args.local[part] ?? {} };
          BROWSER_MOCK_PROJECT_CONFIG_SNAPSHOT.local = { ...BROWSER_MOCK_PROJECT_CONFIG_SNAPSHOT.local, ...saved };
          BROWSER_MOCK_PROJECT_CONFIG_SNAPSHOT.effective = { ...BROWSER_MOCK_PROJECT_CONFIG_SNAPSHOT.effective, ...saved };
        }
        return BROWSER_MOCK_PROJECT_CONFIG_SNAPSHOT;
      },
      diffAgainstDisk: resolved({ changed: false } as any),
      resolveAccountSettingNotice: resolved(BROWSER_MOCK_PROJECT_CONFIG_SNAPSHOT),
    },
    adeCli: {
      getStatus: resolved({
        command: "ade",
        aliasCommand: "daex",
        platform: "darwin",
        isPackaged: false,
        bundledAvailable: true,
        bundledBinDir: "/tmp/mock/ADE/apps/ade-cli/bin",
        bundledCommandPath: "/tmp/mock/ADE/apps/ade-cli/bin/ade",
        installerPath: null,
        agentPathReady: true,
        terminalInstalled: false,
        terminalCommandPath: null,
        installAvailable: false,
        installTargetPath: "~/.local/bin/ade",
        installTargetDirOnPath: false,
        message:
          "DAEX-launched agents can use daex. Terminal access is not installed yet.",
        nextAction: "Run npm link in apps/ade-cli for local development.",
      }),
      installForUser: resolved({
        ok: false,
        message: "Terminal install is available from packaged DAEX builds.",
        status: {
          command: "ade",
          aliasCommand: "daex",
          platform: "darwin",
          isPackaged: false,
          bundledAvailable: true,
          bundledBinDir: "/tmp/mock/ADE/apps/ade-cli/bin",
          bundledCommandPath: "/tmp/mock/ADE/apps/ade-cli/bin/ade",
          installerPath: null,
          agentPathReady: true,
          terminalInstalled: false,
          terminalCommandPath: null,
          installAvailable: false,
          installTargetPath: "~/.local/bin/ade",
          installTargetDirOnPath: false,
          message:
            "DAEX-launched agents can use daex. Terminal access is not installed yet.",
          nextAction: "Run npm link in apps/ade-cli for local development.",
        },
      }),
    },
    zoom: {
      getLevel: () => mockZoomLevel,
      setLevel: (level: number) => {
        mockZoomLevel = level;
        if (!vitestRuntime) applyHostedWebZoom(zoomFactorForLevel(level));
      },
      getFactor: () => zoomFactorForLevel(mockZoomLevel),
      setTitleBarOverlay: async () => ({ applied: false }),
      onCommand: () => () => {},
    },
    updateCheckForUpdates: resolved(undefined),
    updateCheckTrackSwitch: async (target: "stable" | "beta") => ({ allowed: true as const, target, targetVersion: null }),
    updateSwitchTrack: async (target: "stable" | "beta") => ({ ok: true as const, target }),
    updateGetState: resolved({
      status: "idle",
      currentVersion: "0.0.0",
      latestKnownVersion: null,
      version: null,
      progressPercent: null,
      bytesPerSecond: null,
      transferredBytes: null,
      totalBytes: null,
      releaseNotesUrl: null,
      error: null,
      errorDetails: null,
      recentlyInstalled: null,
      parked: null,
      lastInstallFailed: null,
      autoApplyPending: null,
      autoApplySuppressedUntil: null,
    }),
    laneShare: {
      list: async () => ({ shares: [] }),
      create: async () => { throw new Error("Lane sharing isn't available in the browser preview."); },
      updateRights: async () => { throw new Error("Lane sharing isn't available in the browser preview."); },
      revoke: async () => { throw new Error("Lane sharing isn't available in the browser preview."); },
      resendInvite: async () => { throw new Error("Lane sharing isn't available in the browser preview."); },
      listReceived: async () => ({ shares: [], pendingInvitesUnavailable: false }),
      leave: async () => { throw new Error("Lane sharing isn't available in the browser preview."); },
      move: async () => { throw new Error("Lane sharing isn't available in the browser preview."); },
      onEvent: () => () => {},
    },
    laneShareGuest: {
      listReceived: async () => ({ shares: [], pendingInvitesUnavailable: false }),
      listGiven: async () => [],
      revokeGiven: async () => { throw new Error("Lane sharing isn't available in the browser preview."); },
      open: async () => ({ role: "none" as const, grant: null }),
      accept: async () => { throw new Error("Lane sharing isn't available in the browser preview."); },
      leave: async () => { throw new Error("Lane sharing isn't available in the browser preview."); },
      connect: async () => { throw new Error("Lane sharing isn't available in the browser preview."); },
    },
    remoteMcpCall: async <T,>(action: RemoteMcpAction, args?: Record<string, unknown>): Promise<T> =>
      (await browserMockRemoteMcp(action, args)) as T,
    keepAwakeGet: resolved(MOCK_KEEP_AWAKE_SNAPSHOT),
    keepAwakeSetLevel: async (): Promise<KeepAwakeSnapshot> => MOCK_KEEP_AWAKE_SNAPSHOT,
    keepAwakeFixSystemSleep: resolved({
      ok: false,
      error: "Not available in the browser preview.",
      snapshot: MOCK_KEEP_AWAKE_SNAPSHOT,
    }),
    updateGetPreferences: resolved({ ...DEFAULT_AUTO_UPDATE_PREFERENCES }),
    updateSetPreferences: async (
      preferences: AutoUpdatePreferences,
    ): Promise<AutoUpdatePreferences> => preferences,
    updateGetInstallImpact: resolved({ checked: true, chats: [], cliSessions: 0, terminals: 0, connectedPhones: [] }),
    updateQuitAndInstall: resolved(true),
    updateCancelAutoApply: resolved(false),
    updateDismissInstalledNotice: resolved(undefined),
    updateRelaunchApp: resolved(false),
    onUpdateEvent: noop,
    // No minimum in the preview (`?mockUpdateGate=` sets one).
    clientUpdateGate: {
      getState: resolved({ self: { required: false }, minimum: null, latest: { stable: null, beta: null }, downloadUrl: "https://daex.dev/download", install: "updater", packageManagerCommand: null, answeredAt: null }),
      refresh: resolved({ self: { required: false }, minimum: null, latest: { stable: null, beta: null }, downloadUrl: "https://daex.dev/download", install: "updater", packageManagerCommand: null, answeredAt: null }),
      onChange: noop,
    },
    music: createBrowserMockMusic(),
    // Recovery screen + hard reset scenarios (`?adeRecovery=<state>`; see
    // browserMockRecovery.ts for every recovery and brain-down preview URL).
    ...createBrowserMockRecoveryBridges(),
  };
  // Brain-down banner scenarios (`?adeBrainDown=<cause>`).
  applyBrowserMockBrainDown((window as any).ade);
  applyBrowserMockUpdateAndFallback((window as any).ade);
  // `?mockUpdateGate=`: this build, or Studio Mac, below the owner's minimum.
  applyBrowserMockUpdateGate((window as any).ade, { lanes: MOCK_LANES, sessions: MOCK_SESSIONS });
  applyBrowserMockProviderLogins((window as any).ade); // `?mockSignIns=`: ADE Cloud sign-ins
  applyBrowserMockComputerSignIns((window as any).ade); // `?mockWhere=`: sign-ins on each computer
  applyBrowserMockCloud((window as any).ade); // `?mockCloud=`: the ADE Cloud dashboard
  applyBrowserMockRestingScoutChat((window as any).ade);
  applyBrowserMockProjectMove((window as any).ade); // `?mockProjectMove=`: Rename folder… and Move project…
  // `?mockToolsPane=`: the Work tools catalogue across machines.
  applyBrowserMockToolsPane((window as any).ade, { sessions: MOCK_SESSIONS, emitChatEvent: emitBrowserMockChatEvent });
  // `?mockToolUse=`: the tools each session uses now (row, chat and CLI header marks).
  applyBrowserMockToolUse((window as any).ade, { sessions: MOCK_SESSIONS });
  void attachBrowserRuntimeBridge();
  if (browserMockBrainDownScenario() === "updating") {
    // After the mock project has opened; that open clears transition errors.
    window.setTimeout(() => {
      void import("./state/appStore").then(({ useAppStore }) => {
        showBrowserMockBrainDownPending(
          (error) => useAppStore.setState({ projectTransitionError: error }),
          MOCK_PROJECT.rootPath,
        );
      });
    }, 2_500);
  }
  if (browserMockReportScenario()) {
    // `?adeReport=`: an error toast whose "Report…" opens the report dialog.
    window.setTimeout(() => {
      void import("./components/app/toast/toastStore").then(({ showToast }) => {
        showToast({
          tone: "error",
          title: "Couldn't push the lane",
          message: "Check your connection, then try again.",
          error: "fatal: unable to access 'https://github.com/acme/web.git/': Could not resolve host: github.com",
          durationMs: 0,
        });
      });
    }, 2_500);
  }
  if (browserMockRecoveryScenario()) {
    // After the mock project has opened; that open clears transition errors.
    window.setTimeout(() => {
      void import("./state/appStore").then(({ useAppStore }) => {
        showBrowserMockRecoveryScreen(
          (error) => useAppStore.setState({ projectTransitionError: error }),
          MOCK_PROJECT.rootPath,
        );
      });
    }, 2_500);
  }
} // window
