import { sameRepositoryNow } from "./accountProjectListStore";
import React, { useContext, type ReactNode } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import { shallow } from "zustand/shallow";
import { reconcileRowsById, reconcileRowsByKey, reuseStructurallyEqualArray } from "../lib/stableIdentity";
import { setTabBindingKey } from "../lib/tabBindingKey";
import { isFreshSince } from "../lib/parkedFreshness";
import { reuseTabBinding, reuseTabBindings, withTabEntry } from "./remoteTabFront";
import type { StateCreator } from "zustand";
import {
  DEFAULT_CODEX_VOICE_PREFERENCES,
  normalizeCodexVoicePreferences,
  type CodexVoicePreferences,
} from "../../shared/codexVoice";
import type { CtoAttentionState, KeybindingsSnapshot, LaneDeleteProgress, LaneListSnapshot, LaneSummary, OpenProjectBinding, PrSummary, ProjectInfo, ProjectPathInspection, ProviderMode, RecentProjectSummary, RemoteOpenProjectBinding, TerminalSessionSummary } from "../../shared/types";
import { recentProjectStateKey } from "../../shared/projectIdentity";
import { THIS_MACHINE_ID } from "../../shared/machineIdentity";
import { LANES_MACHINE_FILTER_ALL, normalizeLanesMachineFilter } from "./laneMachineFilterIds";
import { originUrlForBinding } from "../components/lanes/laneMachines";
import { normalizeGitRemoteIdentity } from "../../shared/crossMachineHandoff";
import { MODEL_REGISTRY, type ModelDescriptor } from "../../shared/modelRegistry";
import {
  normalizeHarnessPresetList,
  type HarnessPreset,
} from "../../shared/harnessPresets";
import { readHarnessPresetList, withUnreadableHarnessPresets } from "../lib/harnessPresetCarry";
import {
  DEFAULT_APPLE_DEVICE_PREFERENCES,
  normalizeAppleDevicePreferences,
  serializeAppleDevicePreferences,
  type AppleDevicePreferences,
} from "../../shared/appleDeviceSettings";
import {
  DEFAULT_ANDROID_DEVICE_PREFERENCES,
  normalizeAndroidDevicePreferences,
  type AndroidDevicePreferences,
} from "../../shared/androidDevicePresentation";
import { GIT_UNTRUSTED_FOLDER_CODE, parseCodedErrorMessage, PROJECT_FOLDER_TOO_SLOW_CODE } from "../lib/codedError";
import { RECOVERY_COPY, toAdeRecoveryErrorCode, type AdeRecoveryErrorCode, type ProjectDataProblem } from "../../shared/types/recovery";
import { defaultLaneId, pickRestoredLaneId } from "../lib/laneSelection";
import { isWebClientMode } from "../lib/webClientMode";
import {
  onPendingLaneCacheRestore,
  persistLaneCache,
  persistLaneCacheIfChanged,
  readPersistedLaneCache,
  removePersistedLaneCache,
  type WarmLaneCache,
} from "./persistedLaneCache";
import { isAccountOwnedCopyKey, isReadStillOwned, registerAccountOwnedCache } from "./accountOwnedCaches";
import { accountReadStamp, sameReadStamp, type AccountReadStamp } from "./accountScopedStorage";
import { sliceRestoredAt } from "./crossMachineLaneMemory";
import { getAiStatusCached, invalidateAiDiscoveryCache } from "../lib/aiDiscoveryCache";
import { hasConfiguredAiProvider } from "../lib/aiProviderStatus";
import { getKeybindingsCoalesced, listLaneSnapshotsCoalesced, listLanesCoalesced } from "../lib/laneReadCache";
import { migrateProjectKeybindingsOnce, readKeybindingsSnapshot, subscribeKeybindings } from "../lib/keybindingStore";
import { getProjectConfigCached, invalidateProjectConfigCache } from "../lib/projectConfigCache";
import type { DraftLaunchJob } from "../lib/draftLaunchJobs";
import type { HandoffLaunchJob } from "../lib/handoffLaunchJobs";
import { normalizeWorkLaneSortMode, type WorkLaneSortMode } from "../components/terminals/workLaneOrder";
import { MAX_WORK_GRID_TILES } from "../lib/workGrid";
import { DEFAULT_STAR_PILL_PREFS, normalizeStarPillPrefs, type StarPillPrefs } from "../lib/starPill";
import {
  normalizeWorkLiveCardPosition,
  normalizeWorkLiveCardWidth,
  type WorkLiveCardPosition,
} from "./workLiveCardState";
import {
  EMPTY_WORK_SESSION_FILTERS,
  normalizeWorkSessionFilters,
  type WorkSessionFilters,
} from "../components/terminals/workSessionFilters";
import {
  DEFAULT_THEME_ID,
  baseModeForThemeId,
  normalizeAdeThemeList,
  resolveTheme,
  resolveThemeById,
  type AdeTheme,
} from "../../shared/theme";
import { applyAdeTheme } from "../theme/applyTheme";
import {
  asScheduledLook,
  dueSlot,
  lookFromState,
  markSlotApplied,
  readAppearanceSchedule,
  type ActiveSlot,
  type ScheduledLook,
} from "../theme/appearanceSchedule";
import { captureError } from "../../shared/sentry/capture";
import { isCloudTierId, type CloudTierId } from "../../shared/cloudTiers";
import type { CloudComputerOs } from "../../../../account-directory/src/cloud/contract";
import {
  AppearanceStoreContext,
  USER_PREFERENCES_STORAGE_KEY,
  patchStoredLook,
  coerceTheme,
  coerceThemeId,
  effectiveThemeId,
  normalizeInterfacePreferences,
  parseStoredAppearance,
  readSystemColorScheme,
  registerRootAppearanceStore,
  systemColorSchemeChange,
  type InterfacePreferences,
  type ThemeId,
} from "./appearanceStore";

// The appearance values and their parsing live in `appearanceStore.ts`, so the
// components that paint the look do not have to import this file. Everything
// that was exported from here still is.
export {
  DEFAULT_INTERFACE_PREFERENCES,
  effectiveThemeId,
  normalizeInterfacePreferences,
  readSystemColorScheme,
  selectEffectiveThemeId,
} from "./appearanceStore";
export type { InterfaceMonoFont, InterfacePreferences, InterfaceSansFont, ThemeId } from "./appearanceStore";
import { captureHomeTabOpened } from "../components/home/homeAnalytics";
import { READABLE_TOAST_DURATION_MS, showToast } from "../components/app/toast/toastStore";
import { temporaryFolderWarning } from "../../shared/temporaryFolder";
import { adeCloudAccountProjectId, adeCloudBinding, isAdeCloudBinding, isAdeCloudTargetId, openAdeCloudTabFor, type AdeCloudBindingProject } from "../../shared/adeCloud/binding";
import { applyInterfacePreferences } from "../theme/applyInterface";
import { BRAND } from "../../shared/brand";

export const DEFAULT_TERMINAL_FONT_FAMILY = [
  "ui-monospace",
  "SFMono-Regular",
  "Menlo",
  "Monaco",
  "\"Cascadia Mono\"",
  "\"JetBrains Mono\"",
  "\"Geist Mono\"",
  "monospace",
].join(", ");

export { DEFAULT_SCENE_PREFERENCES, normalizeScenePreferences } from "../scene/scenePreferences";
export type { SceneMode, ScenePreferences, SceneTexture } from "../scene/scenePreferences";

export type TerminalPreferences = {
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  scrollback: number;
};
export const DEFAULT_TERMINAL_PREFERENCES: TerminalPreferences = {
  fontFamily: DEFAULT_TERMINAL_FONT_FAMILY,
  // Integer so device cell metrics stay whole — a fractional 12.5 gave the
  // xterm.js WebGL renderer fractional cell widths that crowd glyphs (spaces
  // collapse) and dash box-drawing borders for terminal clients.
  fontSize: 13,
  lineHeight: 1.25,
  scrollback: 10_000,
};

/** Where the copy control sits on fenced code blocks in chat.
 *  - "top" / "bottom": fixed absolute corner (touch-friendly when bottom).
 *  - "auto": sticks to the top of the viewport while a long block is being scrolled. */
export type CodeBlockCopyButtonPosition = "top" | "bottom" | "auto";
export const CODE_BLOCK_COPY_POSITION_IDS: CodeBlockCopyButtonPosition[] = ["top", "bottom", "auto"];

/** Web Audio chime when an agent chat turn finishes (idle session). */
export type AgentTurnCompletionSound = "off" | "chime" | "ping" | "bell";
export const AGENT_TURN_COMPLETION_SOUND_IDS: AgentTurnCompletionSound[] = ["off", "chime", "ping", "bell"];
export const DEFAULT_AGENT_TURN_COMPLETION_SOUND_VOLUME = 0.7;

function normalizeCodeBlockCopyButtonPosition(value: unknown): CodeBlockCopyButtonPosition {
  if (value === "bottom" || value === "auto") return value;
  return "top";
}

function normalizeAgentTurnCompletionSound(value: unknown): AgentTurnCompletionSound {
  if (value === "chime" || value === "ping" || value === "bell") return value;
  return "off";
}

function normalizeAgentTurnCompletionSoundVolume(value: unknown): number {
  const next = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(next)) return DEFAULT_AGENT_TURN_COMPLETION_SOUND_VOLUME;
  return Math.max(0, Math.min(1, next));
}

/** Base chat body font size in px (timeline + composer scale from this). Default matches prior ~14px body. */
export const DEFAULT_CHAT_FONT_SIZE_PX = 14;
export const CHAT_FONT_SIZE_MIN_PX = 12;
export const CHAT_FONT_SIZE_MAX_PX = 24;

function normalizeChatFontSizePx(value: unknown): number {
  const next = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(next)) return DEFAULT_CHAT_FONT_SIZE_PX;
  return Math.max(CHAT_FONT_SIZE_MIN_PX, Math.min(CHAT_FONT_SIZE_MAX_PX, Math.round(next)));
}

function normalizeChatUserMinimapEnabled(value: unknown): boolean {
  return value !== false;
}

/** Vertical rhythm in agent chat transcript only (row gaps + bubble padding scale). */
export type ChatTranscriptDensity = "compact" | "comfortable" | "spacious";
export const CHAT_TRANSCRIPT_DENSITY_IDS: ChatTranscriptDensity[] = ["compact", "comfortable", "spacious"];

/** Monochrome (gray) chat chrome vs provider-colored accents and tint — default is colored. */
export type ChatChromeTint = "neutral" | "colored";
export const CHAT_CHROME_TINT_IDS: ChatChromeTint[] = ["neutral", "colored"];

/**
 * The user message bubble's fill. A gradient lightens one corner toward
 * white, which on a light page put white text on a pale edge; solid is one
 * darker shade of the same colour.
 */
export type ChatUserBubbleFill = "gradient" | "solid";
export const CHAT_USER_BUBBLE_FILL_IDS: ChatUserBubbleFill[] = ["gradient", "solid"];

function normalizeChatUserBubbleFill(value: unknown): ChatUserBubbleFill {
  return value === "solid" ? "solid" : "gradient";
}

/** @deprecated Lane-accent presets were replaced by `CHAT_CHROME_TINT_IDS` / `ChatChromeTint`. Kept exported so stale importers (e.g. HMR) do not crash. */
export const CHAT_LANE_ACCENT_EMPHASIS_IDS = ["subtle", "standard", "strong"] as const;
/** @deprecated Use `ChatChromeTint`. */
export type ChatLaneAccentEmphasis = (typeof CHAT_LANE_ACCENT_EMPHASIS_IDS)[number];

/** Shell corner rounding presets for chat surfaces. */
export type ChatShellGeometry = "soft" | "default" | "sharp";
export const CHAT_SHELL_GEOMETRY_IDS: ChatShellGeometry[] = ["soft", "default", "sharp"];

function normalizeChatTranscriptDensity(value: unknown): ChatTranscriptDensity {
  if (value === "compact" || value === "spacious") return value;
  return "comfortable";
}

function normalizeChatChromeTint(value: unknown): ChatChromeTint {
  if (value === "neutral") return "neutral";
  return "colored";
}

/** Migrate persisted lane-accent presets (removed) and legacy keys to chrome tint. */
function coercePersistedChatChromeTint(parsed: Record<string, unknown>): ChatChromeTint {
  const direct = parsed.chatChromeTint ?? parsed.chatLaneAccentEmphasis;
  if (direct === "neutral") return "neutral";
  return "colored";
}

function normalizeChatShellGeometry(value: unknown): ChatShellGeometry {
  if (value === "soft" || value === "sharp") return value;
  return "default";
}
export type TerminalAttentionIndicator = "none" | "running-active" | "running-needs-attention";
/**
 * One tool in the Work tools pane. Still named "tab" for the persisted vocabulary
 * the pane grew up with; the pane itself is now a picker plus one active tool.
 */
export type WorkSidebarTab =
  | "terminal"
  | "git"
  | "files"
  | "ios"
  | "android"
  | "app-control"
  | "browser"
  | "mac-desktop"
  | "windows-desktop"
  | "pr"
  | "issues"
  | "side-chat";
export type WorkDraftKind = "chat" | "cli";
/** How sessions are grouped in the Work sidebar list. */
export type WorkSessionListOrganization =
  | "all-lanes-by-status"
  | "by-lane"
  | "by-time";
/**
 * Which shape the Work tab's session roster is drawn in.
 *
 * Deliberately orthogonal to `sessionListOrganization`: the grouping mode says
 * how the LIST is cut (lane / status / time), and it keeps meaning exactly that
 * while the board is on — flip back to "list" and you land in the grouping you
 * left, not in a reset one. Folding the board in as a fourth grouping value
 * would have destroyed that, and would also have forced every `by-lane` /
 * `by-time` branch in `SessionListPane` to grow a board case.
 */
export type WorkViewMode = "list" | "board";
/** Lanes sidebar grouping. "state" is the default; "list" is one flat list, newest first. */
export type LanesSidebarGroupBy = "state" | "list";
/**
 * A Cursor-style grid: a set of chat/CLI sessions that share the work area in a
 * resizable split layout. `sessionIds` is the membership (drives the sidebar
 * grid badge); the actual split geometry persists separately under `layoutId`
 * via `window.ade.tilingTree`. A session belongs to at most one grid set.
 */
export type WorkGridSet = {
  id: string;
  layoutId: string;
  sessionIds: string[];
};
/**
 * The Work draft's Run on pick when it is a cloud, not a computer: ADE Cloud
 * (with its lane, null for a new one, and the size picked for this draft, null
 * for the saved default), Cursor Cloud or Devin Cloud.
 */
export type WorkDraftCloudTarget =
  | { provider: "ade"; laneId: string | null; sizeId: CloudTierId | null }
  | { provider: "cursor" }
  | { provider: "devin" };

export type WorkProjectViewState = {
  openItemIds: string[];
  activeItemId: string | null;
  selectedItemId: string | null;
  /** Cursor-style grids. A session is in at most one set. */
  gridSets: WorkGridSet[];
  /** The grid set currently shown in the work area (derived-from/synced-with the focused session). */
  activeGridSetId: string | null;
  draftKind: WorkDraftKind;
  draftLaneId: string | null;
  /** Machine that owns `draftLaneId`; null means the project tab's bound machine. */
  draftMachineId: string | null;
  /** A cloud picked in the draft's Run on menu, kept like `draftMachineId`; null for a computer. */
  draftCloudTarget: WorkDraftCloudTarget | null;
  laneFilter: string;
  search: string;
  /** Session list grouping mode. */
  sessionListOrganization: WorkSessionListOrganization;
  /** List vs Kanban board for the Work roster. Orthogonal to the grouping above. */
  workViewMode: WorkViewMode;
  /** Lane ids collapsed in "by-lane" folder view (others expanded). */
  workCollapsedLaneIds: string[];
  /** Tab group ids collapsed in the Work tab strip. */
  workCollapsedTabGroupIds: string[];
  /** Section ids collapsed in status/time sidebar groupings (e.g. "status:running", "time:today"). */
  workCollapsedSectionIds: string[];
  /** Global Work right sidebar state; content follows the active lane/session. */
  workSidebarOpen: boolean;
  /**
   * The one tool open in the Work tools pane, or `null` for the picker page.
   *
   * Read/written per LANE (`laneWorkViewByScope`) so a lane keeps the tool you
   * left it on; the project-scoped copy of this field is the fallback for
   * projectless / lane-less Work surfaces. Openness and width stay project-wide
   * — the pane's geometry is a workspace preference, its contents are not.
   */
  workSidebarTool: WorkSidebarTab | null;
  /**
   * Every tool open as a tab in the pane's strip, in strip order, with
   * `workSidebarTool` among them (the strip's active tab). Lane-scoped for the
   * same reason the active tool is: the lane you are shipping a UI change in
   * keeps its Browser and Terminal tabs, the lane you are rebasing keeps Git.
   *
   * An empty strip means the picker page with nothing open. Persisted state
   * written before the strip existed has no such field and normalizes to
   * `[workSidebarTool]`, so the one tool that build had open becomes its one tab.
   */
  workSidebarOpenTools: WorkSidebarTab[];
  /**
   * Tools whose tab the person closed (×) while they keep running. They do not
   * float on their own until the tab is opened again or the tool ends.
   */
  workSidebarClosedTools?: WorkSidebarTab[];
  workSidebarWidthPct: number;
  /**
   * Where the Work tab's floating live-preview card sits, as fractions of the
   * chat column. Optional because it is only written once somebody drags the
   * card: an absent value means "bottom-right", which is where it starts.
   * Fractions rather than pixels so resizing the column keeps it in place
   * instead of stranding it off the edge.
   */
  workLiveCardPosition?: WorkLiveCardPosition | null;
  /**
   * The width the user chose for that card, in CSS pixels. Project-scoped like
   * the position: the layout preference belongs to the workspace, while the
   * closed/floated state belongs to the chat. Optional because it is only
   * written once somebody resizes the card; absent means the default width.
   */
  workLiveCardWidth?: number | null;
  /** Per-lane custom tab ordering for the grouped Work tab strip. */
  laneSessionOrder: Record<string, string[]>;
  /** Session ids pinned to the front of their lane's tab group. */
  pinnedSessionIds: string[];
  /**
   * Work-sidebar lane pins. Pinned lanes sort above everything and never take the compact
   * quiet styling.
   */
  workPinnedLaneIds: string[];
  /** Lane ordering mode for the Work sidebar's by-lane list. */
  workLaneSortMode: WorkLaneSortMode;
  /** Manual lane order. Sparse — lanes not listed sort after those that are. */
  workLaneOrder: string[];
  /** Funnel-panel chip selections. OR within an axis, AND across axes. */
  workSessionFilters: WorkSessionFilters;
  /**
   * By-lane "Fold busy lanes" (Focus): lanes whose live work is all running or
   * waiting on a PR collapse into a Working shelf until something needs the
   * user. On by default; v7 turned it on once for every blob saved before
   * then, and only an explicit `false` turns it off.
   */
  workFoldBusyLanes: boolean;
  /**
   * Focus grid: while Focus (`workFoldBusyLanes`) is on, the work area shows
   * every chat that needs the user as a live tile instead of one open
   * chat. Optional and off by default.
   */
  workFocusGrid?: boolean;
  /**
   * When the user last looked at each session, keyed by session id. A failed
   * row seen after it failed no longer keeps its lane out of the Working
   * shelf. Bounded by `stampWorkSeenAt`.
   */
  workSeenAtBySessionId?: Record<string, string>;
  /**
   * Lanes-tab view state. The Lanes route is unmounted whenever it isn't active
   * (unlike Work, which is kept warm), so component state there cannot survive a
   * tab switch by construction — it has to live here to be preserved at all.
   */
  lanesFilter: string;
  /**
   * Which computer's lanes the Lanes sidebar lists (`laneMachineFilterIds`):
   * `"all"`, a computer id (`machineIdOfSlot`, so two checkouts of one computer
   * share it), or `ADE_CLOUD_MACHINE_ID` for every ADE Cloud computer (and
   * the cloud lanes whose computer was deleted). A value whose entry is no longer listed reads as `"all"` where the
   * list is built; the stored value stays, so it returns with that computer.
   */
  lanesMachineFilter: string;
  /** How the Lanes sidebar list is grouped: by what each lane needs, or as the stack tree. */
  lanesGroupBy: LanesSidebarGroupBy;
  /** State groups collapsed in the Lanes sidebar (e.g. "lanes-state:done"). */
  lanesCollapsedGroupIds: string[];
  /** Collapsed sections of the lane overview (e.g. "chats"), shared by every lane. */
  lanesCollapsedSectionIds: string[];
  /**
   * `"<machineId>:<remotePort>"` pairs the human answered "Always for this
   * lane" to, when a chat pinned to another machine asks the built-in browser
   * to reach a loopback port over a tunnel. The machine-wide `portForward`
   * grant is not enough on its own: the agent picks the port, so approving a
   * dev server on 3000 is not approval for an admin console on 8080.
   */
  browserTunnelAlwaysKeys: string[];
};
export type TerminalAttentionSnapshot = {
  runningCount: number;
  activeCount: number;
  needsAttentionCount: number;
  indicator: TerminalAttentionIndicator;
};

const EMPTY_TERMINAL_ATTENTION: TerminalAttentionSnapshot = {
  runningCount: 0,
  activeCount: 0,
  needsAttentionCount: 0,
  indicator: "none",
};

/**
 * The CTO chat is hidden from every session roster, so it never contributes to
 * `terminalAttention`. This is its own signal so a hidden thread cannot ask a
 * question silently.
 */
const EMPTY_CTO_ATTENTION: CtoAttentionState = {
  status: "idle",
  awaitingInput: false,
  since: null
};

const WORK_VIEW_STORAGE_KEY = "ade.workViewState.v1";

/**
 * Before ADE Cloud was a machine, a repository tab with no copy online was a
 * separate "no-machine" tab, kept in session storage under this key. Such a
 * tab is now a normal tab bound to ADE Cloud. `takeLegacyNoMachineTabs` reads
 * the old key once, deletes it, and hands the tabs to the top bar, which
 * opens each one bound to ADE Cloud.
 */
const LEGACY_NO_MACHINE_TABS_STORAGE_KEY = "ade.repositoryTabs.noMachine.v1";

/** A tab from the old session-storage key: the account project id and its name. */
export type LegacyNoMachineTab = { id: string; displayName: string };

/**
 * The project of a tab bound to ADE Cloud, from the open tab with that
 * project. A caller that opens a new one passes its project itself.
 */
function adeCloudProjectForTab(tabs: readonly OpenProjectBinding[], projectId: string): AdeCloudBindingProject {
  const id = adeCloudAccountProjectId(projectId);
  const open = tabs.find((entry) => isAdeCloudBinding(entry) && entry.projectId === id);
  return open
    ? { accountProjectId: id, displayName: open.displayName, gitOriginUrl: open.gitOriginUrl ?? null, iconDataUrl: open.kind === "remote" ? open.iconDataUrl ?? null : null }
    : { accountProjectId: id, displayName: id };
}

let legacyNoMachineTabsTaken = false;

/** The old no-machine tabs of this window, once. Later calls return none. */
export function takeLegacyNoMachineTabs(): LegacyNoMachineTab[] {
  if (legacyNoMachineTabsTaken) return [];
  legacyNoMachineTabsTaken = true;
  try {
    const raw = window.sessionStorage.getItem(LEGACY_NO_MACHINE_TABS_STORAGE_KEY);
    if (raw == null) return [];
    window.sessionStorage.removeItem(LEGACY_NO_MACHINE_TABS_STORAGE_KEY);
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry): LegacyNoMachineTab[] => {
      if (!entry || typeof entry !== "object") return [];
      const row = entry as Record<string, unknown>;
      // A tab keyed by a copy's folder names its repository apart.
      const id = typeof row.repositoryId === "string" && row.repositoryId ? row.repositoryId : row.id;
      if (typeof id !== "string" || !id || typeof row.displayName !== "string") return [];
      return [{ id, displayName: row.displayName }];
    });
  } catch {
    return [];
  }
}
const TERMINAL_PREFERENCES_STORAGE_KEY = "ade.terminalPreferences.v1";
/** Lane status older than this is re-measured when a surface shows it. */
const LANE_STATUS_MAX_AGE_MS = 30_000;

/** Delay before a scheduled status read, so a burst of identity reads collapses into one. */
const LANE_STATUS_READ_DELAY_MS = 1_200;

export function createDefaultWorkProjectViewState(): WorkProjectViewState {
  return {
    openItemIds: [],
    activeItemId: null,
    selectedItemId: null,
    gridSets: [],
    activeGridSetId: null,
    draftKind: "chat",
    draftLaneId: null,
    draftMachineId: null,
    draftCloudTarget: null,
    laneFilter: "all",
    search: "",
    sessionListOrganization: "by-lane",
    // The list is the default and stays the default: the board is an opt-in
    // second reading of the same roster, never a migration everyone is handed.
    workViewMode: "list",
    workCollapsedLaneIds: [],
    workCollapsedTabGroupIds: [],
    // Settled starts collapsed: the tier is present but quiet by default.
    workCollapsedSectionIds: ["status:settled"],
    workSidebarOpen: false,
    workSidebarTool: null,
    workSidebarOpenTools: [],
    workSidebarWidthPct: 36,
    workLiveCardPosition: null,
    workLiveCardWidth: null,
    laneSessionOrder: {},
    pinnedSessionIds: [],
    workPinnedLaneIds: [],
    // Today's ordering (primary first, then newest-created) stays the default,
    // so upgrading never reshuffles a sidebar someone already knows.
    workLaneSortMode: "created",
    workLaneOrder: [],
    workSessionFilters: EMPTY_WORK_SESSION_FILTERS,
    // Focus is the default sidebar: busy lanes fold into the Working shelf
    // until something needs the user.
    workFoldBusyLanes: true,
    workFocusGrid: false,
    workSeenAtBySessionId: {},
    lanesFilter: "",
    lanesMachineFilter: LANES_MACHINE_FILTER_ALL,
    lanesGroupBy: "state",
    lanesCollapsedGroupIds: [],
    lanesCollapsedSectionIds: [],
    browserTunnelAlwaysKeys: [],
  };
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function normalizeUniqueStringArray(value: unknown): string[] {
  return Array.from(new Set(normalizeStringArray(value)));
}

function normalizeOptionalString(value: unknown): string | null {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized.length > 0 ? normalized : null;
}

function normalizeWorkSidebarTool(value: unknown): WorkSidebarTab | null {
  if (
    value === "terminal"
    || value === "git"
    || value === "files"
    || value === "ios"
    || value === "android"
    || value === "app-control"
    || value === "browser"
    || value === "mac-desktop"
    || value === "windows-desktop"
    || value === "pr"
    || value === "issues"
    || value === "side-chat"
  ) return value;
  return null;
}

/**
 * The persisted tab strip.
 *
 * Unknown ids are dropped (a blob written by a newer build, or hand-edited),
 * duplicates collapse — the strip is an ordered set — and the active tool is
 * appended when absent, because a tool on screen is open by definition. A blob
 * with no `workSidebarOpenTools` at all is pre-strip state: its one tool becomes
 * its one tab, which is exactly the pane that build had.
 */
function normalizeWorkSidebarOpenTools(
  value: unknown,
  activeTool: WorkSidebarTab | null,
): WorkSidebarTab[] {
  if (!Array.isArray(value)) return activeTool ? [activeTool] : [];
  const open: WorkSidebarTab[] = [];
  for (const entry of value) {
    const tool = normalizeWorkSidebarTool(entry);
    if (!tool || open.includes(tool)) continue;
    open.push(tool);
  }
  if (activeTool && !open.includes(activeTool)) open.push(activeTool);
  return open;
}

function normalizeWorkSidebarWidthPct(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 36;
  return Math.max(26, Math.min(55, n));
}

function normalizeWorkDraftCloudTarget(value: unknown): WorkDraftCloudTarget | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as { provider?: unknown; laneId?: unknown; sizeId?: unknown };
  if (candidate.provider === "cursor" || candidate.provider === "devin") return { provider: candidate.provider };
  if (candidate.provider !== "ade") return null;
  return {
    provider: "ade",
    laneId: normalizeOptionalString(candidate.laneId),
    // A size this build doesn't know reads as the saved default.
    sizeId: isCloudTierId(candidate.sizeId) ? candidate.sizeId : null,
  };
}

function normalizeWorkProjectViewState(value: unknown): WorkProjectViewState {
  const candidate = value && typeof value === "object"
    ? value as Partial<WorkProjectViewState>
    : {};
  // Resolved before the object literal because the strip is normalized against
  // it: the active tab has to be in the strip it is the active tab of.
  const activeWorkSidebarTool = normalizeWorkSidebarTool(candidate.workSidebarTool);
  return {
    openItemIds: normalizeStringArray(candidate.openItemIds),
    activeItemId: normalizeOptionalString(candidate.activeItemId),
    selectedItemId: normalizeOptionalString(candidate.selectedItemId),
    gridSets: normalizeWorkGridSets(candidate.gridSets),
    activeGridSetId: normalizeOptionalString(candidate.activeGridSetId),
    draftKind: candidate.draftKind === "cli" ? "cli" : "chat",
    draftLaneId: normalizeOptionalString(candidate.draftLaneId),
    draftMachineId: normalizeOptionalString(candidate.draftMachineId),
    // Additive like `workViewMode`: an older blob has none and reads as a computer.
    draftCloudTarget: normalizeWorkDraftCloudTarget(candidate.draftCloudTarget),
    laneFilter: normalizeOptionalString(candidate.laneFilter) ?? "all",
    search: typeof candidate.search === "string" ? candidate.search : "",
    sessionListOrganization:
      candidate.sessionListOrganization === "all-lanes-by-status"
      || candidate.sessionListOrganization === "by-time"
        ? candidate.sessionListOrganization
        : "by-lane",
    // Purely additive, hence NO `WORK_VIEW_STATE_VERSION` bump: a blob written
    // before the board existed has no `workViewMode` at all and normalizes to
    // "list", which is precisely the behaviour it already had.
    workViewMode: candidate.workViewMode === "board" ? "board" : "list",
    workCollapsedLaneIds: normalizeStringArray(candidate.workCollapsedLaneIds),
    workCollapsedTabGroupIds: normalizeStringArray(candidate.workCollapsedTabGroupIds),
    workCollapsedSectionIds: normalizeStringArray(candidate.workCollapsedSectionIds),
    workSidebarOpen: candidate.workSidebarOpen === true,
    workSidebarTool: activeWorkSidebarTool,
    workSidebarOpenTools: normalizeWorkSidebarOpenTools(
      candidate.workSidebarOpenTools,
      activeWorkSidebarTool,
    ),
    workSidebarClosedTools: normalizeWorkSidebarOpenTools(candidate.workSidebarClosedTools, null),
    workSidebarWidthPct: normalizeWorkSidebarWidthPct(candidate.workSidebarWidthPct),
    workLiveCardPosition: normalizeWorkLiveCardPosition(candidate.workLiveCardPosition),
    workLiveCardWidth: normalizeWorkLiveCardWidth(candidate.workLiveCardWidth),
    laneSessionOrder: normalizeLaneSessionOrder(candidate.laneSessionOrder),
    pinnedSessionIds: normalizeStringArray(candidate.pinnedSessionIds),
    // Deduped: a hand-edited or half-written blob must not be able to render the
    // same lane twice or hand the comparator two positions for one id.
    workPinnedLaneIds: normalizeUniqueStringArray(candidate.workPinnedLaneIds),
    workLaneSortMode: normalizeWorkLaneSortMode(candidate.workLaneSortMode),
    workLaneOrder: normalizeUniqueStringArray(candidate.workLaneOrder),
    workSessionFilters: normalizeWorkSessionFilters(candidate.workSessionFilters),
    // Only an explicit `false` turns Focus off; a blob without the key gets the
    // default (on). Blobs that stored `false` before v7 are flipped once in
    // `readPersistedWorkViewState`.
    workFoldBusyLanes: candidate.workFoldBusyLanes !== false,
    workFocusGrid: candidate.workFocusGrid === true,
    workSeenAtBySessionId: normalizeWorkSeenAt(candidate.workSeenAtBySessionId),
    lanesFilter: typeof candidate.lanesFilter === "string" ? candidate.lanesFilter : "",
    // Additive like the other lanes keys: an older blob has no computer filter
    // and lands on "all".
    lanesMachineFilter: normalizeLanesMachineFilter(candidate.lanesMachineFilter),
    // Additive like the other lanes keys: an older blob has no grouping and
    // lands on the State default.
    lanesGroupBy: candidate.lanesGroupBy === "list" ? "list" : "state",
    lanesCollapsedGroupIds: normalizeUniqueStringArray(candidate.lanesCollapsedGroupIds),
    lanesCollapsedSectionIds: normalizeUniqueStringArray(candidate.lanesCollapsedSectionIds),
    browserTunnelAlwaysKeys: normalizeUniqueStringArray(candidate.browserTunnelAlwaysKeys),
  };
}

/** Normalize persisted grid sets: drop empties, dedupe a session into one set. */
function normalizeWorkGridSets(value: unknown): WorkGridSet[] {
  if (!Array.isArray(value)) return [];
  const out: WorkGridSet[] = [];
  const seenSessionIds = new Set<string>();
  const seenSetIds = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const candidate = entry as Partial<WorkGridSet>;
    const id = typeof candidate.id === "string" ? candidate.id.trim() : "";
    const layoutId = typeof candidate.layoutId === "string" ? candidate.layoutId.trim() : "";
    if (!id || !layoutId || seenSetIds.has(id)) continue;
    // Membership is capped: each tile renders a full live session surface, so a
    // set persisted by an older uncapped build is trimmed here rather than
    // rebuilding that heap on load. Members past the cap are left unclaimed
    // (not marked seen) so they stay available as normal single sessions.
    const sessionIds: string[] = [];
    for (const sid of normalizeStringArray(candidate.sessionIds)) {
      if (sessionIds.length >= MAX_WORK_GRID_TILES) break;
      if (seenSessionIds.has(sid)) continue;
      seenSessionIds.add(sid);
      sessionIds.push(sid);
    }
    // A "grid" needs at least 2 members; a 0/1-member set collapses to single view.
    if (sessionIds.length < 2) continue;
    seenSetIds.add(id);
    out.push({ id, layoutId, sessionIds });
  }
  return out;
}

function normalizeWorkSeenAt(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [sessionId, at] of Object.entries(value as Record<string, unknown>)) {
    if (!sessionId.trim() || typeof at !== "string" || !Number.isFinite(Date.parse(at))) continue;
    out[sessionId] = at;
  }
  return out;
}

function normalizeLaneSessionOrder(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, string[]> = {};
  for (const [laneId, ids] of Object.entries(value as Record<string, unknown>)) {
    const trimmedLaneId = typeof laneId === "string" ? laneId.trim() : "";
    if (!trimmedLaneId) continue;
    const list = normalizeStringArray(ids);
    if (list.length > 0) out[trimmedLaneId] = list;
  }
  return out;
}

/**
 * 2: force-collapse the Settled tier once.
 * 3: adds Lanes-tab view state (`lanesFilter`, `lanesPinnedLaneIds`,
 *    `lanesExpandedLaneId`). Purely additive — `normalizeWorkProjectViewState`
 *    fills the defaults, so there is no migration step for it.
 * 4: adds Work-sidebar lane ordering + chip filters (`workPinnedLaneIds`,
 *    `workLaneSortMode`, `workLaneOrder`, `workSessionFilters`). Also purely
 *    additive: a v3 blob normalizes to "created" order with no pins and no
 *    chips, which is exactly the behaviour it had before the bump.
 * 5: replaces the fixed `workSidebarTab` with a nullable `workSidebarTool`, now
 *    resolved per lane. A v4 blob's `workSidebarTab` is deliberately NOT
 *    migrated: the pane opens on its picker once, so the tool grid is the first
 *    thing everyone meets, and the next choice is remembered per lane from then
 *    on. `workSidebarOpen` and `workSidebarWidthPct` are untouched, so a pane
 *    that was open stays open at the width it had.
 * 6: adds `workSidebarOpenTools`, the pane's tab strip. Purely additive:
 *    `normalizeWorkSidebarOpenTools` turns a v5 blob's single `workSidebarTool`
 *    into a one-tab strip, so upgrading lands on the pane the user left rather
 *    than on an empty picker.
 * 7: Focus (`workFoldBusyLanes`) becomes the default. Turned on once for every
 *    older blob, which had stored an explicit `false`.
 */
const WORK_VIEW_STATE_VERSION = 7;
/** The version whose one-time Settled collapse must not re-run on later bumps. */
const WORK_VIEW_SETTLED_COLLAPSE_VERSION = 2;
/** The version whose one-time Focus turn-on must not re-run on later bumps. */
const WORK_VIEW_FOCUS_DEFAULT_VERSION = 7;

/**
 * Runs the one-time migrations a blob saved at `persistedVersion` still owes.
 * Each is gated on its own version, not the current one: re-running it on a
 * later bump would undo a choice the user made after it ran.
 */
function migrateWorkProjectViewState(
  viewState: WorkProjectViewState,
  persistedVersion: number,
): WorkProjectViewState {
  let next = viewState;
  if (
    persistedVersion < WORK_VIEW_SETTLED_COLLAPSE_VERSION
    && !next.workCollapsedSectionIds.includes("status:settled")
  ) {
    next = { ...next, workCollapsedSectionIds: [...next.workCollapsedSectionIds, "status:settled"] };
  }
  // Every older blob stored an explicit `false`, so the new default alone would
  // never reach anyone who already had ADE. Turned off after this, it stays off.
  if (persistedVersion < WORK_VIEW_FOCUS_DEFAULT_VERSION && !next.workFoldBusyLanes) {
    next = { ...next, workFoldBusyLanes: true };
  }
  return next;
}

function readPersistedWorkViewState(): {
  workViewByProject: Record<string, WorkProjectViewState>;
  laneWorkViewByScope: Record<string, WorkProjectViewState>;
} {
  try {
    const raw = window.localStorage.getItem(WORK_VIEW_STORAGE_KEY);
    if (!raw) {
      return { workViewByProject: {}, laneWorkViewByScope: {} };
    }
    const parsed = JSON.parse(raw) as {
      version?: unknown;
      workViewByProject?: Record<string, unknown>;
      laneWorkViewByScope?: Record<string, unknown>;
    };
    const persistedVersion =
      typeof parsed.version === "number" && Number.isFinite(parsed.version)
        ? parsed.version
        : 1;
    const workViewByProject: Record<string, WorkProjectViewState> = {};
    const laneWorkViewByScope: Record<string, WorkProjectViewState> = {};
    for (const [projectRoot, viewState] of Object.entries(parsed.workViewByProject ?? {})) {
      const key = normalizeProjectKey(projectRoot);
      if (!key) continue;
      workViewByProject[key] = migrateWorkProjectViewState(
        normalizeWorkProjectViewState(viewState),
        persistedVersion,
      );
    }
    for (const [scopeKey, viewState] of Object.entries(parsed.laneWorkViewByScope ?? {})) {
      const dividerIndex = scopeKey.indexOf("::");
      if (dividerIndex <= 0 || dividerIndex >= scopeKey.length - 2) continue;
      const projectRoot = normalizeProjectKey(scopeKey.slice(0, dividerIndex));
      const laneId = scopeKey.slice(dividerIndex + 2).trim();
      if (!projectRoot || !laneId) continue;
      laneWorkViewByScope[`${projectRoot}::${laneId}`] = migrateWorkProjectViewState(
        normalizeWorkProjectViewState(viewState),
        persistedVersion,
      );
    }
    return { workViewByProject, laneWorkViewByScope };
  } catch {
    return { workViewByProject: {}, laneWorkViewByScope: {} };
  }
}

/**
 * A scoped edit to the persisted work-view blob.
 *
 * Writes are deltas, never whole-map snapshots. ADE mounts one app store per
 * project surface, and every surface holds a *copy* of the global
 * `workViewByProject` / `laneWorkViewByScope` maps taken when it was created.
 * A whole-map write therefore republishes one surface's stale view of every
 * *other* project — which is exactly how collapse/filter state used to revert
 * when you left a project tab and came back. Naming the touched keys keeps each
 * surface authoritative only for what it actually owns.
 */
export type WorkViewPersistUpdate = {
  upsertProjects?: Record<string, WorkProjectViewState>;
  upsertLaneScopes?: Record<string, WorkProjectViewState>;
  /** Also drops every `<projectKey>::<laneId>` scope for these projects. */
  deleteProjectKeys?: readonly string[];
  deleteLaneScopeKeys?: readonly string[];
};

type PendingWorkViewPersist = {
  upsertProjects: Record<string, WorkProjectViewState>;
  upsertLaneScopes: Record<string, WorkProjectViewState>;
  deleteProjectKeys: Set<string>;
  deleteLaneScopeKeys: Set<string>;
};

let _debouncePersistTimer: ReturnType<typeof setTimeout> | null = null;
let _pendingWorkViewPersist: PendingWorkViewPersist | null = null;

function laneScopeBelongsToProject(scopeKey: string, projectKey: string): boolean {
  return scopeKey.startsWith(`${projectKey}::`);
}

/**
 * Folds an update into the pending delta. Later intent wins per key: an upsert
 * cancels a queued delete of the same key and vice versa, so a
 * collapse-then-close sequence doesn't resurrect the closed project.
 */
function mergeIntoPendingWorkViewPersist(update: WorkViewPersistUpdate): PendingWorkViewPersist {
  const pending: PendingWorkViewPersist = _pendingWorkViewPersist ?? {
    upsertProjects: {},
    upsertLaneScopes: {},
    deleteProjectKeys: new Set<string>(),
    deleteLaneScopeKeys: new Set<string>(),
  };
  for (const [key, value] of Object.entries(update.upsertProjects ?? {})) {
    const projectKey = normalizeProjectKey(key);
    if (!projectKey) continue;
    pending.upsertProjects[projectKey] = value;
    pending.deleteProjectKeys.delete(projectKey);
  }
  for (const [key, value] of Object.entries(update.upsertLaneScopes ?? {})) {
    const scopeKey = typeof key === "string" ? key.trim() : "";
    if (!scopeKey) continue;
    pending.upsertLaneScopes[scopeKey] = value;
    pending.deleteLaneScopeKeys.delete(scopeKey);
  }
  for (const key of update.deleteProjectKeys ?? []) {
    const projectKey = normalizeProjectKey(key);
    if (!projectKey) continue;
    pending.deleteProjectKeys.add(projectKey);
    delete pending.upsertProjects[projectKey];
    for (const scopeKey of Object.keys(pending.upsertLaneScopes)) {
      if (laneScopeBelongsToProject(scopeKey, projectKey)) delete pending.upsertLaneScopes[scopeKey];
    }
  }
  for (const key of update.deleteLaneScopeKeys ?? []) {
    const scopeKey = typeof key === "string" ? key.trim() : "";
    if (!scopeKey) continue;
    pending.deleteLaneScopeKeys.add(scopeKey);
    delete pending.upsertLaneScopes[scopeKey];
  }
  _pendingWorkViewPersist = pending;
  return pending;
}

/**
 * Read-modify-write: re-reads the blob so concurrently-mounted surfaces merge
 * instead of overwriting, applies the pending delta, and writes back.
 */
function flushPendingWorkViewPersist(): void {
  const pending = _pendingWorkViewPersist;
  _pendingWorkViewPersist = null;
  if (!pending) return;
  try {
    const persisted = readPersistedWorkViewState();
    const workViewByProject = { ...persisted.workViewByProject };
    const laneWorkViewByScope = { ...persisted.laneWorkViewByScope };
    for (const projectKey of pending.deleteProjectKeys) {
      delete workViewByProject[projectKey];
      for (const scopeKey of Object.keys(laneWorkViewByScope)) {
        if (laneScopeBelongsToProject(scopeKey, projectKey)) delete laneWorkViewByScope[scopeKey];
      }
    }
    for (const scopeKey of pending.deleteLaneScopeKeys) delete laneWorkViewByScope[scopeKey];
    for (const [projectKey, value] of Object.entries(pending.upsertProjects)) {
      workViewByProject[projectKey] = value;
    }
    for (const [scopeKey, value] of Object.entries(pending.upsertLaneScopes)) {
      laneWorkViewByScope[scopeKey] = value;
    }
    window.localStorage.setItem(
      WORK_VIEW_STORAGE_KEY,
      JSON.stringify({
        version: WORK_VIEW_STATE_VERSION,
        workViewByProject,
        laneWorkViewByScope,
      }),
    );
  } catch {
    // ignore
  }
}

/** Applies a scoped update to the persisted blob immediately. */
function persistWorkViewState(update: WorkViewPersistUpdate): void {
  if (_debouncePersistTimer != null) {
    clearTimeout(_debouncePersistTimer);
    _debouncePersistTimer = null;
  }
  mergeIntoPendingWorkViewPersist(update);
  flushPendingWorkViewPersist();
}

/** Debounced persist: batches rapid setter calls into a single localStorage write. */
function debouncedPersistWorkViewState(update: WorkViewPersistUpdate): void {
  mergeIntoPendingWorkViewPersist(update);
  if (_debouncePersistTimer != null) clearTimeout(_debouncePersistTimer);
  _debouncePersistTimer = setTimeout(() => {
    _debouncePersistTimer = null;
    flushPendingWorkViewPersist();
  }, 300);
}

/** Test seam: forces any debounced work-view write to land now. */
export function flushWorkViewStatePersistForTests(): void {
  if (_debouncePersistTimer != null) {
    clearTimeout(_debouncePersistTimer);
    _debouncePersistTimer = null;
  }
  flushPendingWorkViewPersist();
}

/**
 * Reads one project's persisted view state straight from the blob. Surface
 * stores hydrate through this rather than trusting the root store's copy, which
 * only learns about a surface's edits when that surface is LRU-evicted.
 */
function readPersistedWorkViewForProject(projectKey: string): {
  view: WorkProjectViewState | null;
  laneScopes: Record<string, WorkProjectViewState>;
} {
  const key = normalizeProjectKey(projectKey);
  if (!key) return { view: null, laneScopes: {} };
  const persisted = readPersistedWorkViewState();
  const laneScopes: Record<string, WorkProjectViewState> = {};
  for (const [scopeKey, value] of Object.entries(persisted.laneWorkViewByScope)) {
    if (laneScopeBelongsToProject(scopeKey, key)) laneScopes[scopeKey] = value;
  }
  return { view: persisted.workViewByProject[key] ?? null, laneScopes };
}

function normalizeProjectKey(projectRoot: string | null | undefined): string {
  return typeof projectRoot === "string" ? projectRoot.trim() : "";
}

export function projectStateKeyForBinding(
  binding: OpenProjectBinding | null | undefined,
  fallbackRoot?: string | null,
): string {
  if (binding?.kind === "remote") return normalizeProjectKey(binding.key);
  return normalizeProjectKey(binding?.rootPath ?? fallbackRoot);
}

/** Why this project's lanes could not be read, or null. Another project's failure never shows here. */
export function selectLanesLoadError(state: AppState): string | null {
  const failure = state.lanesLoadError;
  return failure && failure.projectKey === normalizeProjectKey(selectActiveProjectStateKey(state)) ? failure.message : null;
}

export function selectActiveProjectStateKey(
  state: Pick<AppState, "project" | "projectBinding">,
): string | null {
  return projectStateKeyForBinding(state.projectBinding, state.project?.rootPath) || null;
}

function resolveProjectStateKey(
  state: Pick<AppState, "project" | "projectBinding">,
  projectRootOrKey: string | null | undefined,
): string {
  const requested = normalizeProjectKey(projectRootOrKey);
  if (!requested) return "";
  const binding = state.projectBinding;
  if (
    binding?.kind === "remote"
    && (requested === binding.rootPath || requested === binding.key)
  ) {
    return binding.key;
  }
  return requested;
}

/**
 * Drops keys from a session-dismiss map that aren't in the allow-list. Used on project
 * close/switch so banner-dismiss maps don't grow unbounded across a long session.
 */
function pickDismissMapForRoots(map: Record<string, true>, roots: readonly (string | null | undefined)[]): Record<string, true> {
  const allow = new Set(roots.map((r) => normalizeProjectKey(r)).filter((r) => r.length > 0));
  if (allow.size === 0) return {};
  const next: Record<string, true> = {};
  for (const key of Object.keys(map)) if (allow.has(key)) next[key] = true;
  return next;
}

/**
 * The one spelling of the `"<project>::<lane>"` key `laneWorkViewByScope` is
 * stored under.
 *
 * Exported because the shape is the store's private storage layout and it was
 * being rebuilt by hand in two components, with two different trim rules.
 * Returns "" when either half is missing, which callers read as "no lane scope,
 * fall back to the project scope".
 */
export function laneWorkViewScopeKey(
  projectRoot: string | null | undefined,
  laneId: string | null | undefined,
): string {
  const projectKey = normalizeProjectKey(projectRoot);
  const normalizedLaneId = typeof laneId === "string" ? laneId.trim() : "";
  if (!projectKey || !normalizedLaneId) return "";
  return `${projectKey}::${normalizedLaneId}`;
}

/** Back-compat alias for the store's internal call sites. */
const normalizeLaneWorkScopeKey = laneWorkViewScopeKey;

/**
 * Reactive twins of `getWorkViewState` / `getLaneWorkViewState`.
 *
 * The getters are imperative — a component that needs to RE-RENDER when the
 * pane's stored state changes has to subscribe, which is why two of them were
 * reaching into `state.workViewByProject[key]` directly and re-normalizing the
 * result by hand. These run the same key resolution and the same defaults, and
 * are safe to pass straight to `useAppStore`.
 */
export function selectWorkViewState(projectRoot: string | null | undefined) {
  return (state: AppState): WorkProjectViewState => {
    const key = resolveProjectStateKey(state, projectRoot);
    if (!key) return createDefaultWorkProjectViewState();
    return state.workViewByProject[key] ?? createDefaultWorkProjectViewState();
  };
}

export function selectLaneWorkViewState(
  projectRoot: string | null | undefined,
  laneId: string | null | undefined,
) {
  return (state: AppState): WorkProjectViewState => {
    const projectKey = resolveProjectStateKey(state, projectRoot);
    const key = laneWorkViewScopeKey(projectKey, laneId);
    if (!key) return createDefaultWorkProjectViewState();
    return state.laneWorkViewByScope[key] ?? createDefaultWorkProjectViewState();
  };
}

function removeWorkViewStateForProject(
  projectRoot: string | null | undefined,
  workViewByProject: Record<string, WorkProjectViewState>,
  laneWorkViewByScope: Record<string, WorkProjectViewState>,
): {
  workViewByProject: Record<string, WorkProjectViewState>;
  laneWorkViewByScope: Record<string, WorkProjectViewState>;
} {
  const projectKey = normalizeProjectKey(projectRoot);
  if (!projectKey) return { workViewByProject, laneWorkViewByScope };
  const nextWorkViewByProject = { ...workViewByProject };
  delete nextWorkViewByProject[projectKey];
  const nextLaneWorkViewByScope = { ...laneWorkViewByScope };
  const laneScopePrefix = `${projectKey}::`;
  for (const key of Object.keys(nextLaneWorkViewByScope)) {
    if (key.startsWith(laneScopePrefix)) delete nextLaneWorkViewByScope[key];
  }
  return {
    workViewByProject: nextWorkViewByProject,
    laneWorkViewByScope: nextLaneWorkViewByScope,
  };
}

/**
 * The deferred half of a launch restore (`persistedLaneCache.ts`): another
 * machine's saved list that waited for the account. A store is filled only
 * while it still shows that project, holds no lanes and is still waiting for
 * them (or its read failed): a live read that already answered, even with no
 * lanes, wins, and a list on screen is never replaced.
 */
function applyPendingLaneCacheRestore(projectKey: string, cache: WarmLaneCache): void {
  const stores = new Set<AppStoreApi>([rootAppStore, ..._projectSurfaceStores.values()]);
  for (const store of stores) {
    store.setState((prev) => {
      if (normalizeProjectKey(selectActiveProjectStateKey(prev)) !== projectKey) return prev;
      if (prev.lanes.length > 0) return prev;
      const waiting = prev.lanesLoading || prev.lanesLoadError?.projectKey === projectKey;
      if (!waiting) return prev;
      const savedLaneId = prev.laneSelectionByProject[projectKey]?.laneId ?? null;
      const selectedLaneId = prev.selectedLaneId && cache.lanes.some((lane) => lane.id === prev.selectedLaneId)
        ? prev.selectedLaneId
        : savedLaneId && cache.lanes.some((lane) => lane.id === savedLaneId)
          ? savedLaneId
          : defaultLaneId(cache.lanes);
      return {
        lanes: cache.lanes,
        laneSnapshots: [],
        lanesLoading: false,
        // A saved list's status is from any age: measured again before it counts.
        laneStatusStale: true,
        selectedLaneId,
        laneCacheByProject: prev.laneCacheByProject[projectKey]
          ? prev.laneCacheByProject
          : { ...prev.laneCacheByProject, [projectKey]: cache },
      };
    });
  }
}

onPendingLaneCacheRestore(applyPendingLaneCacheRestore);

/**
 * Another account signed in here, or the account signed out: the lane lists
 * and Work session rows of other machines' copies were the last account's
 * (`persistedLaneCache.ts` drops the saved lists), so none is shown or saved
 * again for the next one. Each store drops them from its caches, and a store
 * showing such a lane list clears it and reads its copy again under the new
 * account (the list shows loading until that read answers; Work's own rows
 * clear and read again in `useWorkSessions`). This computer's own folders stay.
 */
function dropAccountOwnedLaneCaches(): void {
  const stores = new Set<AppStoreApi>([rootAppStore, ..._projectSurfaceStores.values()]);
  const rereads: AppStoreApi[] = [];
  for (const store of stores) {
    store.setState((prev) => {
      const keys = Object.keys(prev.laneCacheByProject).filter(isAccountOwnedCopyKey);
      const sessionKeys = Object.keys(prev.sessionsCacheByProject).filter(isAccountOwnedCopyKey);
      // Showing another machine's copy: its list is read again under the new
      // account, also when it showed none yet (a read the change dropped must
      // not leave it loading for good).
      const onAccountCopy = Boolean(prev.project) && isAccountOwnedCopyKey(selectActiveProjectStateKey(prev));
      if (onAccountCopy) rereads.push(store);
      const showsAccountList = onAccountCopy && (prev.lanes.length > 0 || prev.laneSnapshots.length > 0);
      if (keys.length === 0 && sessionKeys.length === 0 && !showsAccountList) return prev;
      const laneCacheByProject = { ...prev.laneCacheByProject };
      for (const key of keys) delete laneCacheByProject[key];
      const sessionsCacheByProject = { ...prev.sessionsCacheByProject };
      for (const key of sessionKeys) delete sessionsCacheByProject[key];
      if (!showsAccountList) return { laneCacheByProject, sessionsCacheByProject };
      return {
        laneCacheByProject,
        sessionsCacheByProject,
        lanes: [],
        laneSnapshots: [],
        lanesLoading: true,
        lanesLoadError: null,
        laneStatusStale: true,
      };
    });
  }
  // After every registered cache has dropped (the shared lane-read cache's
  // reads on their way among them), so these reads start anew under the new
  // account instead of joining one started under the last.
  if (rereads.length === 0) return;
  queueMicrotask(() => {
    for (const store of rereads) void store.getState().refreshLanes().catch(() => {});
  });
}

registerAccountOwnedCache("project stores: lane lists and Work session rows", dropAccountOwnedLaneCaches);

const laneSnapshotKey = (snapshot: LaneListSnapshot): string => snapshot.lane.id;

/** A re-read list with each unchanged row's previous object kept (see `reconcileRowsById`). */
function reconcileIncomingRows<T extends { id: string }>(incoming: T[] | undefined, current: T[] | undefined): T[] | undefined {
  return incoming && current ? reconcileRowsById(current, incoming) : incoming;
}

function sameTerminalAttention(a: TerminalAttentionSnapshot, b: TerminalAttentionSnapshot): boolean {
  return a === b || (
    a.runningCount === b.runningCount
    && a.activeCount === b.activeCount
    && a.needsAttentionCount === b.needsAttentionCount
    && a.indicator === b.indicator
  );
}

function sameCtoAttention(a: CtoAttentionState, b: CtoAttentionState): boolean {
  return a === b || (a.status === b.status && a.awaitingInput === b.awaitingInput && a.since === b.since);
}

/*
 * The last project info this computer saw for each local folder: what a
 * launch needs to show the Work view of the tab that was in front before the
 * brain has opened its project (`switchProjectToPath` with `showCachedView`).
 * The project the open reports reads the same, so the hand-over renders
 * nothing new. Written only when a folder's info changes.
 */
const KNOWN_PROJECT_INFO_STORAGE_KEY = "ade.knownProjectInfo.v1";
const KNOWN_PROJECT_INFO_LIMIT = 32;
type KnownProjectInfoEntry = { displayName: string; baseRef: string };
let knownProjectInfoMemo: Map<string, KnownProjectInfoEntry> | null = null;

function knownProjectInfoMap(): Map<string, KnownProjectInfoEntry> {
  if (knownProjectInfoMemo) return knownProjectInfoMemo;
  const map = new Map<string, KnownProjectInfoEntry>();
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(KNOWN_PROJECT_INFO_STORAGE_KEY) ?? "null");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [rootPath, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (!rootPath.trim() || !value || typeof value !== "object") continue;
        const entry = value as Partial<KnownProjectInfoEntry>;
        if (typeof entry.displayName !== "string" || !entry.displayName.trim()) continue;
        if (typeof entry.baseRef !== "string" || !entry.baseRef.trim()) continue;
        map.set(rootPath, { displayName: entry.displayName, baseRef: entry.baseRef });
      }
    }
  } catch {
    // Unreadable or missing storage: no folder is known, and launches take the normal path.
  }
  knownProjectInfoMemo = map;
  return map;
}

/** The saved project info for a local folder, or null when this computer has none. */
export function readKnownProjectInfo(rootPath: string | null | undefined): ProjectInfo | null {
  const key = typeof rootPath === "string" ? rootPath.trim() : "";
  if (!key) return null;
  const entry = knownProjectInfoMap().get(key);
  return entry ? { rootPath: key, displayName: entry.displayName, baseRef: entry.baseRef } : null;
}

/** Whether any local folder's project info is saved: a launch may open on a Work view. */
export function hasKnownProjectInfo(): boolean {
  return knownProjectInfoMap().size > 0;
}

function rememberKnownProjectInfo(project: ProjectInfo): void {
  const key = project.rootPath.trim();
  if (!key || !project.displayName?.trim() || !project.baseRef?.trim()) return;
  const map = knownProjectInfoMap();
  const known = map.get(key);
  if (known && known.displayName === project.displayName && known.baseRef === project.baseRef) return;
  map.delete(key);
  map.set(key, { displayName: project.displayName, baseRef: project.baseRef });
  while (map.size > KNOWN_PROJECT_INFO_LIMIT) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  try {
    window.localStorage.setItem(KNOWN_PROJECT_INFO_STORAGE_KEY, JSON.stringify(Object.fromEntries(map)));
  } catch {
    // Storage full or unavailable: the next launch opens the normal way.
  }
}

type PersistedUserPreferences = {
  theme: ThemeId;
  /** The active theme's id — one of the shipped ids or a custom theme's id. */
  themeId: string;
  /** User-authored / imported themes. Shipped themes are not in this list. */
  customThemes: AdeTheme[];
  /** Paint the shipped theme's variant for the OS colour scheme. */
  themeFollowsSystem: boolean;
  interfacePreferences: InterfacePreferences;
  terminalPreferences: TerminalPreferences;
  smartTooltipsEnabled: boolean;
  /**
   * Copy each sent prompt to the clipboard. Off unless chosen. Stored under a
   * new name: under the old one it was on by default and saved as on for
   * nearly everyone, so a new key is what turns it off once for all.
   */
  promptClipboardCopyEnabled: boolean;
  launchPromptClipboardNoticeEnabled: boolean;
  draftsButtonEnabled: boolean;
  voiceInputEnabled: boolean;
  codexVoice: CodexVoicePreferences;
  codeBlockCopyButtonPosition: CodeBlockCopyButtonPosition;
  agentTurnCompletionSound: AgentTurnCompletionSound;
  agentTurnCompletionSoundVolume: number;
  agentTurnCompletionSoundQuietWhenFocused: boolean;
  chatFontSizePx: number;
  chatUserMinimapEnabled: boolean;
  chatTranscriptDensity: ChatTranscriptDensity;
  chatChromeTint: ChatChromeTint;
  chatUserBubbleFill: ChatUserBubbleFill;
  chatShellGeometry: ChatShellGeometry;
  /**
   * The size a new ADE Cloud lane starts with (the composer's size button).
   * Small until the person changes it. An account preference: it follows
   * the person to every computer they sign in on.
   */
  cloudDefaultTier: CloudTierId;
  /**
   * What a new DAEX Cloud lane a person starts runs on: `linux` or `mac`
   * (only while the catalog offers a Mac). Agents, automations and the CLI
   * without `--os` always start Linux, whatever this says.
   */
  cloudDefaultOs: CloudComputerOs;
  /** The line that says what a Mac's stop keeps was shown beside a Mac's first stop. Account-wide. */
  cloudMacStopSeen: boolean;
  /** Settings' "How a DAEX Cloud Mac works" box was read ("Got it"). Account-wide. */
  cloudMacExplainerRead: boolean;
  /**
   * Saved harness presets — a body (the harness) plus a brain (the model
   * source), named and given a logo. They live in the preferences blob rather
   * than in their own store because they are an account preference like any
   * other: `accountSettingsSync` registers `harnessPresets` and every machine
   * you sign in on converges on the same list.
   */
  harnessPresets: HarnessPreset[];
  /**
   * Apple simulator/preview presentation. Persisted under `apple` in the
   * blob so the keys match `docs/plans/apple-device-env-contracts.md`.
   */
  appleDevice: AppleDevicePreferences;
  /**
   * Android emulator presentation in the Android pane (this computer only).
   * Persisted under `android` in the blob, as `appleDevice` is under `apple`.
   */
  androidDevice: AndroidDevicePreferences;
  /** Set true the first time the user changes the chat font size; locks the
   *  large-screen auto-size so it never overrides their choice again. */
  userOverrodeChatFontSize: boolean;
};

// ── Voice dictation (ephemeral, app-global) ────────────────────────────────
//
// These fields back the app-global voice-capture lifecycle that lives in
// `services/globalVoiceRecorder.ts`. They are deliberately EPHEMERAL — never
// persisted and never copied into per-project stores — because they describe a
// single live recording session, not a saved preference. The recorder writes
// them on the ROOT store only, so the always-mounted header indicator and the
// (project-scoped) composer pill both read the same live state.

/** Number of waveform bars the recorder keeps in its rolling level buffer. */
export const DICTATION_WAVEFORM_BARS = 9;

export type DictationPhase = "idle" | "recording" | "transcribing";

/**
 * A composer that has registered itself as the insertion target for dictated
 * text. The recorder calls `insertText(cleaned)` on `finish()` if a target is
 * registered; otherwise the transcript is only copied to the clipboard.
 */
export type ActiveDictationTarget = {
  /** Stable id for the registering composer (used for safe deregistration). */
  id: string;
  /** Insert the cleaned transcript at the composer's caret. */
  insertText: (text: string) => void;
  /** Best-effort focus of the composer's input (called before insertion). */
  focus: () => void;
};

/** A new ADE Cloud lane starts Small until the person picks another default. */
const DEFAULT_CLOUD_TIER: CloudTierId = "small";

function normalizeCloudDefaultTier(value: unknown): CloudTierId {
  return isCloudTierId(value) ? value : DEFAULT_CLOUD_TIER;
}

function normalizeCloudDefaultOs(value: unknown): CloudComputerOs {
  return value === "mac" ? "mac" : "linux";
}

function readUnifiedUserPreferences(): PersistedUserPreferences | null {
  try {
    const raw = window.localStorage.getItem(USER_PREFERENCES_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedUserPreferences>;
    return {
      ...parseStoredAppearance(parsed as Record<string, unknown>),
      terminalPreferences: normalizeTerminalPreferences(parsed.terminalPreferences),
      promptClipboardCopyEnabled: parsed.promptClipboardCopyEnabled === true,
      launchPromptClipboardNoticeEnabled: parsed.launchPromptClipboardNoticeEnabled !== false,
      // The setting was `promptStashButtonEnabled` before drafts replaced
      // stashes; keep honoring a value persisted under the old key so an
      // upgrade does not silently flip a hidden button back on.
      draftsButtonEnabled: (parsed.draftsButtonEnabled ?? (parsed as { promptStashButtonEnabled?: boolean }).promptStashButtonEnabled) !== false,
      voiceInputEnabled: parsed.voiceInputEnabled !== false,
      codexVoice: normalizeCodexVoicePreferences(parsed.codexVoice),
      codeBlockCopyButtonPosition: normalizeCodeBlockCopyButtonPosition(parsed.codeBlockCopyButtonPosition),
      agentTurnCompletionSound: normalizeAgentTurnCompletionSound(parsed.agentTurnCompletionSound),
      agentTurnCompletionSoundVolume: normalizeAgentTurnCompletionSoundVolume(parsed.agentTurnCompletionSoundVolume),
      agentTurnCompletionSoundQuietWhenFocused: parsed.agentTurnCompletionSoundQuietWhenFocused !== false,
      chatFontSizePx: normalizeChatFontSizePx(parsed.chatFontSizePx),
      chatUserMinimapEnabled: normalizeChatUserMinimapEnabled(parsed.chatUserMinimapEnabled),
      chatTranscriptDensity: normalizeChatTranscriptDensity(parsed.chatTranscriptDensity),
      chatChromeTint: coercePersistedChatChromeTint(parsed as Record<string, unknown>),
      chatUserBubbleFill: normalizeChatUserBubbleFill(parsed.chatUserBubbleFill),
      chatShellGeometry: normalizeChatShellGeometry(parsed.chatShellGeometry),
      cloudDefaultTier: normalizeCloudDefaultTier(parsed.cloudDefaultTier),
      cloudDefaultOs: normalizeCloudDefaultOs(parsed.cloudDefaultOs),
      cloudMacStopSeen: parsed.cloudMacStopSeen === true,
      cloudMacExplainerRead: parsed.cloudMacExplainerRead === true,
      harnessPresets: readHarnessPresetList(parsed.harnessPresets),
      appleDevice: normalizeAppleDevicePreferences(
        (parsed as { apple?: unknown; appleDevice?: unknown }).apple
          ?? (parsed as { appleDevice?: unknown }).appleDevice,
      ),
      androidDevice: normalizeAndroidDevicePreferences((parsed as { android?: unknown }).android),
      userOverrodeChatFontSize: parsed.userOverrodeChatFontSize === true,
    };
  } catch {
    return null;
  }
}

function readLegacyUserPreferences(): PersistedUserPreferences {
  let theme: ThemeId = "dark";
  try {
    theme = coerceTheme(window.localStorage.getItem("ade.theme")) ?? "dark";
  } catch {
    // ignore
  }
  let terminalPreferences: TerminalPreferences = { ...DEFAULT_TERMINAL_PREFERENCES };
  try {
    const raw = window.localStorage.getItem(TERMINAL_PREFERENCES_STORAGE_KEY);
    if (raw) terminalPreferences = normalizeTerminalPreferences(JSON.parse(raw));
  } catch {
    // ignore
  }
  let smartTooltipsEnabled = !isWebClientMode();
  try {
    if (window.localStorage.getItem("ade.smartTooltips") === "false") smartTooltipsEnabled = false;
  } catch {
    // ignore
  }
  return {
    theme,
    themeId: theme,
    customThemes: [],
    themeFollowsSystem: false,
    // Normalised, not copied: the scene default depends on where this runs (the web client's own default).
    interfacePreferences: normalizeInterfacePreferences({}),
    terminalPreferences,
    smartTooltipsEnabled,
    promptClipboardCopyEnabled: false,
    launchPromptClipboardNoticeEnabled: true,
    draftsButtonEnabled: true,
    voiceInputEnabled: true,
    codexVoice: { ...DEFAULT_CODEX_VOICE_PREFERENCES },
    codeBlockCopyButtonPosition: "top",
    agentTurnCompletionSound: "off",
    agentTurnCompletionSoundVolume: DEFAULT_AGENT_TURN_COMPLETION_SOUND_VOLUME,
    agentTurnCompletionSoundQuietWhenFocused: true,
    chatFontSizePx: DEFAULT_CHAT_FONT_SIZE_PX,
    chatUserMinimapEnabled: true,
    chatTranscriptDensity: "comfortable",
    chatChromeTint: "colored",
    chatUserBubbleFill: "gradient",
    chatShellGeometry: "default",
    cloudDefaultTier: DEFAULT_CLOUD_TIER,
    cloudDefaultOs: "linux",
    cloudMacStopSeen: false,
    cloudMacExplainerRead: false,
    harnessPresets: [],
    appleDevice: { ...DEFAULT_APPLE_DEVICE_PREFERENCES },
    androidDevice: { ...DEFAULT_ANDROID_DEVICE_PREFERENCES },
    userOverrodeChatFontSize: false,
  };
}

function persistUserPreferences(prefs: PersistedUserPreferences) {
  try {
    const { appleDevice, androidDevice, ...rest } = prefs;
    window.localStorage.setItem(USER_PREFERENCES_STORAGE_KEY, JSON.stringify({
      ...rest,
      apple: serializeAppleDevicePreferences(appleDevice),
      android: { realisticBody: androidDevice.realisticBody },
    }));
  } catch {
    // ignore
  }
}

/** Assemble the persisted-prefs payload from current store state. Keeps setters DRY as we add prefs. */
function persistUserPreferencesFrom(state: {
  theme: ThemeId;
  themeId: string;
  customThemes: AdeTheme[];
  themeFollowsSystem: boolean;
  interfacePreferences: InterfacePreferences;
  terminalPreferences: TerminalPreferences;
  smartTooltipsEnabled: boolean;
  promptClipboardCopyEnabled: boolean;
  launchPromptClipboardNoticeEnabled: boolean;
  draftsButtonEnabled: boolean;
  voiceInputEnabled: boolean;
  codexVoice: CodexVoicePreferences;
  codeBlockCopyButtonPosition: CodeBlockCopyButtonPosition;
  agentTurnCompletionSound: AgentTurnCompletionSound;
  agentTurnCompletionSoundVolume: number;
  agentTurnCompletionSoundQuietWhenFocused: boolean;
  chatFontSizePx: number;
  chatUserMinimapEnabled: boolean;
  chatTranscriptDensity: ChatTranscriptDensity;
  chatChromeTint: ChatChromeTint;
  chatUserBubbleFill: ChatUserBubbleFill;
  chatShellGeometry: ChatShellGeometry;
  cloudDefaultTier: CloudTierId;
  cloudDefaultOs: CloudComputerOs;
  cloudMacStopSeen: boolean;
  cloudMacExplainerRead: boolean;
  harnessPresets: HarnessPreset[];
  appleDevice: AppleDevicePreferences;
  androidDevice: AndroidDevicePreferences;
  userOverrodeChatFontSize: boolean;
}) {
  persistUserPreferences({
    theme: state.theme,
    themeId: state.themeId,
    customThemes: state.customThemes,
    themeFollowsSystem: state.themeFollowsSystem,
    interfacePreferences: state.interfacePreferences,
    terminalPreferences: state.terminalPreferences,
    smartTooltipsEnabled: state.smartTooltipsEnabled,
    promptClipboardCopyEnabled: state.promptClipboardCopyEnabled,
    launchPromptClipboardNoticeEnabled: state.launchPromptClipboardNoticeEnabled,
    draftsButtonEnabled: state.draftsButtonEnabled,
    voiceInputEnabled: state.voiceInputEnabled,
    codexVoice: state.codexVoice,
    codeBlockCopyButtonPosition: state.codeBlockCopyButtonPosition,
    agentTurnCompletionSound: state.agentTurnCompletionSound,
    agentTurnCompletionSoundVolume: state.agentTurnCompletionSoundVolume,
    agentTurnCompletionSoundQuietWhenFocused: state.agentTurnCompletionSoundQuietWhenFocused,
    chatFontSizePx: state.chatFontSizePx,
    chatUserMinimapEnabled: state.chatUserMinimapEnabled,
    chatTranscriptDensity: state.chatTranscriptDensity,
    chatChromeTint: state.chatChromeTint,
    chatUserBubbleFill: state.chatUserBubbleFill,
    chatShellGeometry: state.chatShellGeometry,
    cloudDefaultTier: state.cloudDefaultTier,
    cloudDefaultOs: state.cloudDefaultOs,
    cloudMacStopSeen: state.cloudMacStopSeen,
    cloudMacExplainerRead: state.cloudMacExplainerRead,
    // Stored with the rows this build cannot read; the loader normalizes and
    // sets those aside again, so only storage ever holds them.
    // `PersistedUserPreferences` types the list as read back (normalized), so
    // the rows carried through unread are cast in for the write only.
    harnessPresets: withUnreadableHarnessPresets(state.harnessPresets) as HarnessPreset[],
    appleDevice: state.appleDevice,
    androidDevice: state.androidDevice,
    userOverrodeChatFontSize: state.userOverrodeChatFontSize,
  });
}

/** Take the account's list as it is, remembering the rows this build cannot read. */
export function applyAccountHarnessPresets(state: Pick<AppState, "setHarnessPresets">, value: unknown): void {
  state.setHarnessPresets(readHarnessPresetList(value));
}

/**
 * The star pill's prefs keep their own storage key rather than riding in the
 * preferences blob: project stores persist that blob from their own copy of
 * state, and a root-only value there would be overwritten with a stale one.
 */
const STAR_PILL_STORAGE_KEY = "ade.starPill.v1";

function readPersistedStarPillPrefs(): StarPillPrefs {
  try {
    const raw = window.localStorage.getItem(STAR_PILL_STORAGE_KEY);
    return raw ? normalizeStarPillPrefs(JSON.parse(raw)) : { ...DEFAULT_STAR_PILL_PREFS };
  } catch {
    return { ...DEFAULT_STAR_PILL_PREFS };
  }
}

function persistStarPillPrefs(prefs: StarPillPrefs): void {
  try {
    window.localStorage.setItem(STAR_PILL_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

function readInitialUserPreferences(): PersistedUserPreferences {
  const unified = readUnifiedUserPreferences();
  if (unified) return withDueScheduledLook(unified);
  const legacy = readLegacyUserPreferences();
  persistUserPreferences(legacy);
  return withDueScheduledLook(legacy);
}

/** The appearance values a scheduled look sets; everything else is left as it is. */
function withScheduledLook<T extends Pick<PersistedUserPreferences, "theme" | "themeId" | "customThemes" | "themeFollowsSystem" | "interfacePreferences">>(
  prefs: T,
  look: ScheduledLook,
  systemColorScheme: ThemeId,
): T {
  const themeId = coerceThemeId(look.themeId);
  const interfacePreferences = normalizeInterfacePreferences({
    ...prefs.interfacePreferences,
    sansFont: look.sansFont,
    monoFont: look.monoFont,
    scene: { ...look.scene, choiceMade: true },
  });
  const theme = baseModeForThemeId(
    effectiveThemeId(themeId, look.followsSystem, systemColorScheme),
    prefs.customThemes,
  );
  return { ...prefs, theme, themeId, themeFollowsSystem: look.followsSystem, interfacePreferences };
}

/**
 * A slot of the appearance schedule that began while ADE was closed is
 * applied before the first paint, so the app does not open on the old look
 * and then switch.
 */
function withDueScheduledLook(prefs: PersistedUserPreferences): PersistedUserPreferences {
  try {
    const due = dueSlot(readAppearanceSchedule(), Date.now());
    if (!due) return prefs;
    const next = withScheduledLook(prefs, due.slot.look, readSystemColorScheme());
    persistUserPreferencesFrom(next);
    markSlotApplied(due);
    return next;
  } catch (error) {
    captureError(error, { tags: { area: "appearance-schedule.launch" }, handled: true });
    return prefs;
  }
}

const initialPersistedWorkViews = readPersistedWorkViewState();
const initialUserPreferences = readInitialUserPreferences();
const initialSystemColorScheme = readSystemColorScheme();
const initialEffectiveThemeId = effectiveThemeId(
  initialUserPreferences.themeId,
  initialUserPreferences.themeFollowsSystem,
  initialSystemColorScheme,
);

/**
 * Paint the stored theme before React's first frame.
 *
 * Reading the preference at module scope is already how this store loads
 * (`readInitialUserPreferences` above), so applying it here — guarded, since
 * tests run without a DOM — costs nothing and removes the flash of the default
 * dark chrome on a light or custom theme. `App.tsx` re-applies the same theme
 * from an effect; `applyAdeTheme` clears and rewrites its own variables, so the
 * second call is a no-op in effect.
 */
if (typeof document !== "undefined" && document.documentElement) {
  try {
    applyAdeTheme(resolveTheme(resolveThemeById(initialEffectiveThemeId, initialUserPreferences.customThemes)));
    applyInterfacePreferences(initialUserPreferences.interfacePreferences);
  } catch {
    // A failed early paint must never block the app; the App effect retries.
  }
}

function clampTerminalFontSize(value: unknown): number {
  const next = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(next)) return DEFAULT_TERMINAL_PREFERENCES.fontSize;
  return Math.max(10, Math.min(18, Math.round(next * 2) / 2));
}

function clampTerminalLineHeight(value: unknown): number {
  const next = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(next)) return DEFAULT_TERMINAL_PREFERENCES.lineHeight;
  return Math.max(1, Math.min(1.6, Math.round(next * 100) / 100));
}

function clampTerminalScrollback(value: unknown): number {
  const next = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(next)) return DEFAULT_TERMINAL_PREFERENCES.scrollback;
  return Math.max(2000, Math.min(30_000, Math.round(next / 1000) * 1000));
}

function normalizeTerminalFontFamily(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_TERMINAL_PREFERENCES.fontFamily;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : DEFAULT_TERMINAL_PREFERENCES.fontFamily;
}

function normalizeTerminalPreferences(value: unknown): TerminalPreferences {
  const candidate = value && typeof value === "object"
    ? value as Partial<TerminalPreferences>
    : {};
  return {
    fontFamily: normalizeTerminalFontFamily(candidate.fontFamily),
    fontSize: clampTerminalFontSize(candidate.fontSize),
    lineHeight: clampTerminalLineHeight(candidate.lineHeight),
    scrollback: clampTerminalScrollback(candidate.scrollback),
  };
}

/** Session-scoped banner dismissals keyed by project root. Not persisted — "dismiss for this session" only. */
export type SessionDismissMap = Record<string, true>;

export type ProjectTransitionError = {
  message: string;
  code?: string;
  detail?: string;
  rootPath?: string;
  /**
   * The project the failed transition was heading to, for the banner's
   * "Try again". Separate from `rootPath`, which together with `code` selects
   * the full-screen recovery flow.
   */
  retryRootPath?: string;
  /**
   * The brain refused the project because opening it froze ADE twice
   * (`project_folder_too_slow`). Its Try again first asks that brain to
   * forget the refusal; otherwise it would only be refused again.
   */
  retryClearsOpenRefusal?: true;
  /**
   * Set when the refusal came from the project already open in this window
   * (its lane read failed), not from an open: the project's state key, so its
   * next successful read takes the banner down.
   */
  refusedProjectKey?: string;
};

/**
 * Whether a failed transition belongs to the full-screen recovery flow (a
 * typed code with the project it is about) rather than the app banner — the
 * same test `App` uses to raise the screen. The project banner and the update
 * notice read it so exactly one surface speaks for a failure.
 */
/**
 * Errors of remote opens that a press, Home or Cancel replaced before they
 * failed: the caller does nothing with them (no move to ADE Cloud, no banner).
 */
const supersededRemoteOpenErrors = new WeakSet<object>();

export function isSupersededRemoteOpenError(error: unknown): boolean {
  return typeof error === "object" && error !== null && supersededRemoteOpenErrors.has(error);
}

export function isRecoveryScreenError(error: ProjectTransitionError | null | undefined): boolean {
  return Boolean(error?.code && error.rootPath);
}

/**
 * One machine's slice of the cross-machine Work union.
 *
 * A lane owns its machine (`lanes.worktree_path` is an absolute path on exactly
 * one machine) and chats inherit their machine through `laneId`, so the union is
 * keyed by machine and holds lanes — never a per-chat machine field.
 *
 * `online: false` means the machine is unreachable, not gone: Work keeps its
 * lanes and chats on screen, dimmed and collapsed. The retained data also backs
 * the push-divergence guard, which needs a dropped machine's last-known branch
 * state. Slices are deleted only by `dropCrossMachineLanes`.
 */
export type CrossMachineMachineLanes = {
  /**
   * Usually a remote target id. `THIS_MACHINE_ID` is stored only while the
   * active tab is bound remotely, because then `lanes` belongs to that remote
   * binding and This computer is one of the union's other machines.
   */
  machineId: string;
  /** Absolute machine name ("MacBook Pro (97)"). Never the word "remote". */
  machineName: string;
  /** Remote-runtime target id used to address the machine. */
  targetId: string | null;
  /** The machine's own project id for the repo the active tab is showing. */
  projectId: string | null;
  /** Complete call-routing target for this checkout, even without a project tab. */
  binding?: OpenProjectBinding | null;
  online: boolean;
  /**
   * An ADE Cloud computer that was deleted, while its connection target is
   * still kept: the saved-chats read sets it. Its rows look deleted, not asleep.
   */
  computerGone?: boolean;
  lanes: LaneSummary[];
  sessions: TerminalSessionSummary[];
  /**
   * The machine's own mapped PR records. A PR row lives in the `.ade` database
   * of the machine that owns the lane, so — like lanes and sessions — it can
   * only be read from that machine. Carried here so a card or chat header can
   * show its lane's PR without the project tab being bound to that machine.
   */
  prs: PrSummary[];
  lastSyncedAtMs: number | null;
  /**
   * When this machine's LANE list was last read. Separate from
   * `lastSyncedAtMs` because a sessions-only or PR-only update must not be
   * mistaken for a lane read — an optimistic foreign launch writes a
   * sessions-only slice, and treating that as "lanes were read" makes an empty
   * lane list look authoritative.
   */
  lanesSyncedAtMs: number | null;
  /** Last read failure, kept alongside (not instead of) the retained lanes. */
  error: string | null;
  /**
   * Reads failed in a row since the last good read or reconnect. One failure
   * is usually a machine still waking after it reconnects, not worth a notice.
   */
  failedReads?: number;
};

export type BrowserDockState = {
  open: boolean;
  chat: { targetKey: string; sessionId: string } | null;
};

export type AppState = {
  project: ProjectInfo | null;
  projectBinding: OpenProjectBinding | null;
  projectHydrated: boolean;
  /**
   * The local folder whose Work view shows from saved state while its launch
   * open is still on its way (`switchProjectToPath` with `showCachedView`).
   * Null once the open settles.
   */
  cachedProjectViewRoot: string | null;
  openRemoteProjectTabs: Extract<OpenProjectBinding, { kind: "remote" }>[];
  openProjectTabRoots: string[];
  projectInfoByRoot: Record<string, ProjectInfo>;
  /** True when the user removed all projects — forces welcome screen even though backend still has a project loaded. */
  showWelcome: boolean;
  projectTransition:
    | {
        kind: "opening" | "switching" | "closing";
        rootPath: string | null;
        startedAtMs: number;
        /**
         * A first open of a tab on another machine: it waits on that machine,
         * which may be stalled, so a press on any tab, Home, Escape or the
         * cover's Cancel replaces it (`cancelRemoteOpen`).
         */
        remoteOpen?: { targetId: string; machineName: string | null };
      }
    | null;
  projectTransitionError: ProjectTransitionError | null;
  /**
   * A tab on another machine (or ADE Cloud) that came to the front from its
   * warm view while its open still runs in the background: its binding key.
   * Nothing is veiled; the view's calls carry the tab's pin.
   */
  remoteOpenPendingKey: string | null;
  /**
   * Set when an in-app open targets an EXTERNAL linked git worktree whose owning
   * repo is resolvable. Drives WorktreeOpenDialog; the open itself is deferred
   * until the user picks lane-vs-standalone. Null when no prompt is pending.
   */
  worktreeOpenPrompt: { inspection: ProjectPathInspection } | null;
  /**
   * Set when git refused a folder the user chose to open because it belongs to
   * another account (safe.directory). Drives GitFolderTrustPrompt; `message`
   * is main's "Git does not trust … because it belongs to …" sentence.
   */
  gitFolderTrustPrompt: GitFolderTrustPrompt | null;
  isNewTabOpen: boolean;
  /**
   * Settings is open with no project, from the new-project screen's Settings
   * button. Set only by that request: a project that closes while `/settings`
   * is on screen falls back to the welcome page, not to this.
   */
  standaloneSettingsOpen: boolean;
  /**
   * The machine-level Scouts tab (DAEX Scouts and the chats with no project)
   * is in the tab strip. Survives project transitions.
   */
  botsTabOpen: boolean;
  /** The old name of `botsTabOpen` (the Chats tab it replaced); always the same value. */
  personalChatsTabOpen: boolean;
  /** The machine-level Browser top tab is in the tab strip. Survives project transitions, like Chats. */
  browserTabOpen: boolean;
  /** The machine-level Music top tab is in the tab strip. Survives project transitions, like Browser. */
  musicTabOpen: boolean;
  /**
   * The Browser tab's docked chat. `chat` is the personal chat the dock shows,
   * kept until the user starts a new one; `targetKey` is the machine it lives
   * on, so a window that moves to another machine does not show a stale id.
   */
  browserDock: BrowserDockState;
  laneSnapshots: LaneListSnapshot[];
  lanes: LaneSummary[];
  lanesLoading: boolean;
  /** Why the last lane read of a project failed while it showed no lanes; read through `selectLanesLoadError`. */
  lanesLoadError: { projectKey: string | null; message: string } | null;
  /**
   * True when the git status in `lanes` (ahead/behind, dirty) was not
   * measured on this machine within the freshness window: a read for it is
   * pending, or the last one failed. Surfaces show those numbers quietly,
   * never as current, and never place anything by them.
   */
  laneStatusStale: boolean;
  laneDeleteProgressByLaneId: Record<string, LaneDeleteProgress>;
  selectedLaneId: string | null;
  focusedSessionId: string | null;
  projectRevision: number;
  theme: ThemeId;
  /** Chosen theme id: a shipped id ("dark", "ocean-light", …) or a custom theme id. */
  themeId: string;
  /** User-authored and imported themes available to select. */
  customThemes: AdeTheme[];
  /** Paint the chosen family's variant for the OS colour scheme. */
  themeFollowsSystem: boolean;
  /** The OS colour scheme. Machine-local: never persisted or synced. */
  systemColorScheme: ThemeId;
  interfacePreferences: InterfacePreferences;
  terminalPreferences: TerminalPreferences;
  codeBlockCopyButtonPosition: CodeBlockCopyButtonPosition;
  agentTurnCompletionSound: AgentTurnCompletionSound;
  agentTurnCompletionSoundVolume: number;
  agentTurnCompletionSoundQuietWhenFocused: boolean;
  chatFontSizePx: number;
  chatUserMinimapEnabled: boolean;
  chatTranscriptDensity: ChatTranscriptDensity;
  chatChromeTint: ChatChromeTint;
  chatUserBubbleFill: ChatUserBubbleFill;
  chatShellGeometry: ChatShellGeometry;
  /** Saved harness presets, newest edit last. See `shared/harnessPresets.ts`. */
  harnessPresets: HarnessPreset[];
  appleDevice: AppleDevicePreferences;
  androidDevice: AndroidDevicePreferences;
  /**
   * Root-store only (not copied into project stores): read it with
   * `useRootAppStore` and write it with `updateStarPill`.
   */
  starPill: StarPillPrefs;
  providerMode: ProviderMode;
  availableModels: ModelDescriptor[];
  laneInspectorTabs: Record<string, LaneInspectorTab>;
  keybindings: KeybindingsSnapshot | null;
  terminalAttention: TerminalAttentionSnapshot;
  ctoAttention: CtoAttentionState;
  smartTooltipsEnabled: boolean;
  promptClipboardCopyEnabled: boolean;
  launchPromptClipboardNoticeEnabled: boolean;
  draftsButtonEnabled: boolean;
  cloudDefaultTier: CloudTierId;
  cloudDefaultOs: CloudComputerOs;
  cloudMacStopSeen: boolean;
  cloudMacExplainerRead: boolean;
  voiceInputEnabled: boolean;
  codexVoice: CodexVoicePreferences;
  // ── Ephemeral voice-dictation session state (root store only; not persisted) ──
  dictationPhase: DictationPhase;
  dictationElapsed: number;
  dictationLevels: number[];
  activeDictationTarget: ActiveDictationTarget | null;
  workViewByProject: Record<string, WorkProjectViewState>;
  laneWorkViewByScope: Record<string, WorkProjectViewState>;
  draftLaunchJobsByScope: Record<string, DraftLaunchJob[]>;
  handoffLaunchJobsByScope: Record<string, HandoffLaunchJob[]>;
  /**
   * Per-project lane / chat selection. Switching projects stashes the current
   * selection here keyed by project root so switching BACK restores the same
   * lane and chat instead of resetting to "first lane". This is what makes
   * a project tab feel like a real workspace tab — you come back to exactly
   * what you left.
   */
  laneSelectionByProject: Record<string, { laneId: string | null; sessionId: string | null }>;
  /**
   * Per-project lane list cache. On project switch we apply the cached lanes
   * IMMEDIATELY (no loading flicker, no chat-pane unmount) and refresh in the
   * background. Without this, every switch wipes `lanes` to `[]`, which
   * unmounts the chat UI even though the agent runtime is still alive on the
   * backend — making it look like the chat closed.
   */
  laneCacheByProject: Record<string, WarmLaneCache>;
  /**
   * Per-project sessions list cache (chats, terminals, CLI runs). Same
   * stale-while-revalidate pattern as `laneCacheByProject`. Without this,
   * useWorkSessions wipes `sessions` to `[]` on every projectRoot change,
   * which blanks the work view's chat tabs and terminals for several
   * seconds until the IPC fetch returns. With this, the cached sessions
   * render instantly and the refresh runs silently in the background.
   */
  sessionsCacheByProject: Record<string, TerminalSessionSummary[]>;
  /** Session-scoped banner dismissals. Pruned when a project is closed/switched so the maps don't leak. */
  dismissedMissingAiBannerRoots: SessionDismissMap;
  dismissedGithubBannerRoots: SessionDismissMap;
  /**
   * Repo scope the cross-machine union currently describes. Union content is
   * per-repository (a foreign machine's checkout of *this* project), so
   * switching project tabs invalidates it wholesale — otherwise two unrelated
   * repos with a `main` lane would look like the same branch on two machines.
   */
  crossMachineLaneScopeKey: string | null;
  /**
   * Authoritative machine membership for the current cross-machine scope.
   * `null` means the scope is still resolving; `[]` means it resolved empty.
   * Kept separately from arriving slices so a partial refill can distinguish a
   * slow machine from one that was deliberately removed.
   */
  crossMachineLaneIntendedMachineIds: string[] | null;
  /**
   * Cross-machine Work union, keyed by machine id. Shared store state on
   * purpose: every surface that needs it (sidebar markers, the push-divergence
   * guard) reads it as derived state through a selector rather than opening its
   * own subscription or fetch.
   */
  crossMachineLanesByMachineId: Record<string, CrossMachineMachineLanes>;
  /**
   * Chats whose send is waking their sleeping cloud computer: session id →
   * when the wake started (ISO). Display only. The chat pane shows its working
   * indicator and the Work row reads "Waking" until the turn shows live or the
   * send settles. Only the
   * root store holds entries (`markCloudWakeForSend` in `cloudSavedChatsSync.ts`).
   */
  cloudWakingSinceBySessionId: Readonly<Record<string, string>>;

  /**
   * `replaceBinding`: the project is this computer's folder, opened on
   * purpose, so a remote binding with the same root path does not carry over
   * (the same path can exist on two machines).
   */
  setProject: (project: ProjectInfo | null, opts?: { replaceBinding?: boolean }) => void;
  setOpenRemoteProjectTabs: (
    next:
      | Extract<OpenProjectBinding, { kind: "remote" }>[]
      | ((
          prev: Extract<OpenProjectBinding, { kind: "remote" }>[],
        ) => Extract<OpenProjectBinding, { kind: "remote" }>[])
  ) => void;
  evictProjectState: (projectKey: string) => void;
  evictProjectDataCaches: (projectKey: string) => void;
  setOpenProjectTabRoots: (
    next: string[] | ((prev: string[]) => string[])
  ) => void;
  rememberProjectInfo: (project: ProjectInfo) => void;
  setProjectBinding: (binding: OpenProjectBinding | null) => void;
  setProjectHydrated: (hydrated: boolean) => void;
  setShowWelcome: (show: boolean) => void;
  clearProjectTransitionError: () => void;
  /**
   * The banner's Try again: reopen the project the failed transition was
   * heading to, first asking the brain to forget a too-slow refusal when that
   * is what failed.
   */
  retryProjectTransition: () => Promise<void>;
  /** Shows the full-screen recovery flow for a project whose ADE data went missing or was replaced. No-op while another transition error is up. */
  reportProjectDataProblem: (rootPath: string, status: ProjectDataProblem) => void;
  setLanes: (lanes: LaneSummary[]) => void;
  setLaneDeleteProgressByLaneId: (
    next:
      | Record<string, LaneDeleteProgress>
      | ((prev: Record<string, LaneDeleteProgress>) => Record<string, LaneDeleteProgress>)
  ) => void;
  selectLane: (laneId: string | null) => void;
  /**
   * Points the union at a repo scope. Changing scope drops the previous repo's
   * union; re-applying the same scope is a no-op (identity preserved), so this
   * is safe to call on every render pass of the sidebar.
   *
   * `seed`: last-known slices of the new scope's repository (kept from an
   * earlier visit, or saved for this account). A scope change starts from them
   * instead of an empty union; on the same scope only machines with no slice
   * yet take theirs. Every seeded slice starts offline: only the connection
   * snapshot says a machine is reachable (`applyReachability`).
   */
  applyCrossMachineLaneScope: (
    scopeKey: string | null,
    intendedMachineIds?: readonly string[] | null,
    seed?: readonly CrossMachineMachineLanes[],
  ) => void;
  /**
   * Merges one machine's slice. Omitted `lanes` / `sessions` are RETAINED, which
   * is what makes a failed read leave the machine's rows on screen instead of
   * blanking them.
   */
  mergeCrossMachineLanes: (entry: {
    machineId: string;
    machineName: string;
    targetId?: string | null;
    projectId?: string | null;
    binding?: OpenProjectBinding | null;
    online?: boolean;
    computerGone?: boolean;
    lanes?: LaneSummary[];
    sessions?: TerminalSessionSummary[];
    prs?: PrSummary[];
    error?: string | null;
  }) => void;
  /**
   * Marks exactly the listed machines online and every other known machine
   * offline. Never deletes an entry: an offline machine keeps its lanes, dimmed.
   */
  setCrossMachineMachinesOnline: (onlineMachineIds: readonly string[]) => void;
  /**
   * Forgets machines outright — the one operation that does delete rows. Used
   * only for a machine that has left the connection registry or has been
   * unreachable long enough that its last-known work is no longer worth showing.
   */
  dropCrossMachineLanes: (machineIds: readonly string[]) => void;
  /** `since` starts the chat's waking mark; null ends it. */
  setCloudSessionWaking: (sessionId: string, since: string | null) => void;
  setLaneInspectorTab: (laneId: string, tab: LaneInspectorTab) => void;
  clearLaneInspectorTab: (laneId: string) => void;
  focusSession: (sessionId: string | null) => void;
  /** Select a theme by id; `theme` (base mode) is recomputed from it. */
  setTheme: (themeId: string) => void;
  /** Replace the whole custom-theme list (import / delete / rename / save). */
  setCustomThemes: (themes: AdeTheme[]) => void;
  setThemeFollowsSystem: (followsSystem: boolean) => void;
  setInterfacePreferences: (next: Partial<InterfacePreferences>) => void;
  /** Record the OS colour scheme; repaints only when the theme follows it. */
  setSystemColorScheme: (scheme: ThemeId) => void;
  setCodeBlockCopyButtonPosition: (position: CodeBlockCopyButtonPosition) => void;
  setAgentTurnCompletionSound: (sound: AgentTurnCompletionSound) => void;
  setAgentTurnCompletionSoundVolume: (volume: number) => void;
  setAgentTurnCompletionSoundQuietWhenFocused: (quiet: boolean) => void;
  userOverrodeChatFontSize: boolean;
  setChatFontSizePx: (px: number) => void;
  applyAutoSizeChatFontOnLargeScreenIfNotOverridden: () => void;
  setChatUserMinimapEnabled: (enabled: boolean) => void;
  setChatTranscriptDensity: (density: ChatTranscriptDensity) => void;
  setChatChromeTint: (tint: ChatChromeTint) => void;
  setChatUserBubbleFill: (fill: ChatUserBubbleFill) => void;
  setChatShellGeometry: (geometry: ChatShellGeometry) => void;
  /**
   * Replace the whole preset list. Whole-list rather than per-preset because
   * the account store syncs one value under one key, and a per-row setter
   * would need its own merge rule on top of the registry's newer-wins one.
   */
  setHarnessPresets: (
    next: HarnessPreset[] | ((prev: HarnessPreset[]) => HarnessPreset[]),
  ) => void;
  setAppleDevicePreferences: (next: Partial<AppleDevicePreferences>) => void;
  setAndroidDevicePreferences: (next: Partial<AndroidDevicePreferences>) => void;
  /** Resets only theme + chat font size (narrow restore — per product spec). */
  resetThemeAndChatFontDefaults: () => void;
  setTerminalPreferences: (
    next:
      | Partial<TerminalPreferences>
      | ((prev: TerminalPreferences) => TerminalPreferences)
  ) => void;
  setTerminalAttention: (snapshot: TerminalAttentionSnapshot) => void;
  setCtoAttention: (snapshot: CtoAttentionState) => void;
  setSmartTooltipsEnabled: (enabled: boolean) => void;
  /** Sync calls this too; a person's pick is counted in `lib/cloudDefaultTier.ts`. */
  setCloudDefaultTier: (tier: CloudTierId) => void;
  /** The person's Linux or Mac pick for new lanes they start (sync calls this too). */
  setCloudDefaultOs: (os: CloudComputerOs) => void;
  /** Once true, it stays true: a Mac's first stop said what a stop keeps. */
  setCloudMacStopSeen: (seen: boolean) => void;
  /** Once true, it stays true: Settings' Mac box was read. */
  setCloudMacExplainerRead: (read: boolean) => void;
  setPromptClipboardCopyEnabled: (enabled: boolean) => void;
  setLaunchPromptClipboardNoticeEnabled: (enabled: boolean) => void;
  setDraftsButtonEnabled: (enabled: boolean) => void;
  setVoiceInputEnabled: (enabled: boolean) => void;
  updateStarPill: (next: (prev: StarPillPrefs) => StarPillPrefs) => void;
  setCodexVoicePreferences: (patch: Partial<CodexVoicePreferences>) => void;
  // ── Voice-dictation session setters (ephemeral; never persisted) ──
  setDictationPhase: (phase: DictationPhase) => void;
  setDictationElapsed: (seconds: number) => void;
  setDictationLevels: (levels: number[]) => void;
  resetDictationSession: () => void;
  registerDictationTarget: (target: ActiveDictationTarget) => void;
  /** Clear the active target only if `id` matches the currently-registered one. */
  unregisterDictationTarget: (id: string) => void;
  getWorkViewState: (projectRoot: string | null | undefined) => WorkProjectViewState;
  setWorkViewState: (
    projectRoot: string | null | undefined,
    next:
      | Partial<WorkProjectViewState>
      | ((prev: WorkProjectViewState) => WorkProjectViewState)
  ) => void;
  getLaneWorkViewState: (projectRoot: string | null | undefined, laneId: string | null | undefined) => WorkProjectViewState;
  setLaneWorkViewState: (
    projectRoot: string | null | undefined,
    laneId: string | null | undefined,
    next:
      | Partial<WorkProjectViewState>
      | ((prev: WorkProjectViewState) => WorkProjectViewState)
  ) => void;
  setDraftLaunchJobs: (
    scopeKey: string | null | undefined,
    next:
      | DraftLaunchJob[]
      | ((prev: DraftLaunchJob[]) => DraftLaunchJob[])
  ) => void;
  setHandoffLaunchJobs: (
    scopeKey: string | null | undefined,
    next:
      | HandoffLaunchJob[]
      | ((prev: HandoffLaunchJob[]) => HandoffLaunchJob[])
  ) => void;
  refreshProviderMode: () => Promise<void>;
  refreshKeybindings: () => Promise<void>;
  dismissMissingAiBanner: (projectRoot: string) => void;
  dismissGithubBanner: (projectRoot: string) => void;

  openNewTab: () => void;
  cancelNewTab: () => void;
  /**
   * Opens a repository tab bound to ADE Cloud: the tab for a project with no
   * own computer online. Unless `activate` is false, it comes to the front.
   * The open needs no network: ADE Cloud answers from the account.
   */
  openAdeCloudProject: (project: AdeCloudBindingProject, options?: { activate?: boolean }) => Promise<void>;
  setStandaloneSettingsOpen: (open: boolean) => void;
  setBotsTabOpen: (open: boolean) => void;
  closeBotsTab: () => void;
  /** Old names of `setBotsTabOpen` / `closeBotsTab`. */
  setPersonalChatsTabOpen: (open: boolean) => void;
  closePersonalChatsTab: () => void;
  setBrowserTabOpen: (open: boolean) => void;
  setMusicTabOpen: (open: boolean) => void;
  setBrowserDock: (patch: Partial<BrowserDockState>) => void;
  refreshProject: () => Promise<void>;
  refreshLanes: (options?: {
    includeStatus?: boolean;
    includeSnapshots?: boolean;
    includeConflictStatus?: boolean;
    /**
     * The lane set just changed (a lifecycle event, a chat in a lane this
     * store has never seen). A read already on its way may have started
     * before that change, so this queues a read of its own instead of
     * joining it.
     */
    fresh?: boolean;
  }) => Promise<void>;
  /**
   * Schedules one coalesced lane read WITH git status when this store's lane
   * status is older than `maxAgeMs` (default {@link LANE_STATUS_MAX_AGE_MS}).
   * A status-less refresh carries the last status forward, so a surface that
   * only ever did those would show a status no one measured: the `0/0`
   * placeholder, or a number cached days ago. Surfaces call this when they
   * show lane status and the branch may have moved.
   */
  requestLaneStatusRead: (options?: { maxAgeMs?: number }) => void;
  openRepo: () => Promise<ProjectInfo | null>;
  /**
   * Opens a folder of this computer in front. `carryWorkView`: the same tab
   * moves here from another copy of its repository (its computer went away or
   * its copy was removed), so the open chat, tabs and grid come along. A
   * switch to another tab never passes it: each tab keeps its own view.
   */
  switchProjectToPath: (
    rootPath: string,
    opts?: {
      skipWorktreeGate?: boolean;
      carryWorkView?: boolean;
      /**
       * A launch restoring the tab that was in front: with no project shown
       * yet and saved project info for the folder, the Work view shows at
       * once from that info and the lane cache while the brain opens the
       * project. Calls the view makes carry the folder's pin and wait in main
       * for the open.
       */
      showCachedView?: boolean;
    },
  ) => Promise<void>;
  dismissWorktreeOpenPrompt: () => void;
  /** The user said Trust: add this folder to git's safe.directory and open it. */
  trustGitFolderAndOpen: () => Promise<ProjectInfo | null>;
  /** The user said Cancel: nothing is trusted, the folder stays closed. */
  dismissGitFolderTrustPrompt: () => void;
  /**
   * Opens a remote copy in front. `carryWorkView`: as for `switchProjectToPath`.
   * `adeCloudProject`: the project of a tab bound to ADE Cloud
   * (`ADE_CLOUD_MACHINE_ID`); without it the store finds the project in the
   * open tabs or the account's project list.
   */
  switchRemoteProject: (
    targetId: string,
    projectId: string,
    options?: {
      carryWorkView?: boolean;
      adeCloudProject?: AdeCloudBindingProject;
    },
  ) => Promise<OpenProjectBinding>;
  /**
   * Gives up a first remote open still on its way (Escape, the cover's Cancel,
   * a press of the tab under the cover): what was in front before comes back
   * as a press of it would bring it, and the open's late answer changes
   * nothing. Does nothing when no such open is on its way.
   */
  cancelRemoteOpen: () => void;
  /**
   * True once for the binding of a remote open that Home superseded: the
   * open still reports its project, which then opens under Home instead of
   * replacing it.
   */
  takeRemoteOpenSupersededByHome: (binding: { targetId: string; projectId: string }) => boolean;
  /// `preserveRemoteViewState` keeps open remote tabs' `workViewByProject` /
  /// `laneWorkViewByScope` while still dropping their stale data caches. Pass it
  /// when closing because a remote *disconnected*, not because the user closed
  /// the tab — otherwise disconnecting the last tab loses the open chat.
  closeProject: (options?: { preserveRemoteViewState?: boolean }) => Promise<void>;
};

export function selectActiveProjectRoot(state: Pick<AppState, "project" | "projectBinding">): string | null {
  const root = state.projectBinding?.kind === "remote"
    ? state.projectBinding.rootPath
    : state.project?.rootPath;
  return root?.trim() || null;
}

/** The project this tab works in: the remote root on a remote tab. */
export function useActiveProjectRoot(): string | null {
  return useAppStore(selectActiveProjectRoot);
}

export type LaneInspectorTab = "terminals" | "context" | "merge";

type LaneRefreshRequest = {
  includeStatus: boolean;
  includeSnapshots: boolean;
  includeConflictStatus: boolean;
};

function normalizeLaneRefreshRequest(options?: {
  includeStatus?: boolean;
  includeSnapshots?: boolean;
  includeConflictStatus?: boolean;
}): LaneRefreshRequest {
  const includeStatus = options?.includeStatus ?? true;
  const includeSnapshots = options?.includeSnapshots ?? includeStatus;
  return {
    includeStatus,
    includeSnapshots,
    includeConflictStatus: includeSnapshots && (options?.includeConflictStatus ?? true),
  };
}

function mergeLaneRefreshRequests(current: LaneRefreshRequest, next: LaneRefreshRequest): LaneRefreshRequest {
  return {
    includeStatus: current.includeStatus || next.includeStatus,
    includeSnapshots: current.includeSnapshots || next.includeSnapshots,
    includeConflictStatus: current.includeConflictStatus || next.includeConflictStatus,
  };
}

/**
 * The fields a lane list read without status does not measure. The brain
 * builds every summary with `toLaneSummary` (`laneService.ts`); without status
 * it passes the placeholder status and no worktree check, so these are the
 * fields that come from that: `status`, `branchDrift` (from the status's head
 * branch), `lastCommitAt` and `trackedFileCount` (from the status), and
 * `worktreeAvailable` (left out). Every other field is read from the lane's
 * row, the same in both reads.
 */
const LANE_FIELDS_ONLY_A_STATUS_READ_CARRIES = new Set<string>([
  "status",
  "branchDrift",
  "lastCommitAt",
  "trackedFileCount",
  "worktreeAvailable",
] satisfies (keyof LaneSummary)[]);

/**
 * A lane from a read without status, with what the last fuller read measured
 * kept: the status-derived fields come from the previous lane, every other
 * field from this read (it always wins). The next status read replaces them
 * all, so nothing stale outlives it. Built in the previous lane's key order,
 * so an unchanged lane compares equal (`reconcileRowsById`) and keeps its object.
 */
function withPreservedLaneStatus(
  lane: LaneSummary,
  previousLanesById: Map<string, LaneSummary>,
  previousSnapshotsById: Map<string, LaneListSnapshot>,
): LaneSummary {
  const previousLane = previousLanesById.get(lane.id) ?? previousSnapshotsById.get(lane.id)?.lane;
  if (!previousLane) return lane;
  const read = lane as unknown as Record<string, unknown>;
  const previous = previousLane as unknown as Record<string, unknown>;
  const merged: Record<string, unknown> = {};
  for (const key of Object.keys(previous)) {
    if (LANE_FIELDS_ONLY_A_STATUS_READ_CARRIES.has(key)) merged[key] = previous[key];
    else if (key in read) merged[key] = read[key];
  }
  // Fields this read has that the previous lane did not.
  for (const key of Object.keys(read)) {
    if (!(key in merged) && !(LANE_FIELDS_ONLY_A_STATUS_READ_CARRIES.has(key) && key in previous)) merged[key] = read[key];
  }
  return merged as unknown as LaneSummary;
}

/**
 * What to say instead of the brain's own words, per coded failure.
 *
 * A code is listed here only when this screen can say something the brain's
 * message does not — a libuv errno, a socket path, a migration state. Anything
 * NOT listed keeps the brain's own sentence as the headline, because the brain
 * is the only party that knows the specifics: `storage_read_failed` is built by
 * `storageUnreadableMessage`, which names the file that could not be read and
 * tells the user to move it out of iCloud Drive/Dropbox/OneDrive, and a generic
 * paraphrase here would push that into the collapsed details fold.
 *
 * So the rule is exactly three cases:
 *  - listed code            → this file's line, brain's message kept as `detail`
 *  - unlisted code, message → the brain's message, verbatim, with no `detail`
 *  - unlisted code, NO message → `GENERIC_RECOVERY_MESSAGE`, the only case where
 *                                a bare code would otherwise leave a blank screen
 * No code at all falls through to the brain's message as well.
 */
const RECOVERY_MESSAGE_BY_CODE: Partial<Record<AdeRecoveryErrorCode, string>> = {
  disk_full: "Your computer is out of space. Free up some space, then try again.",
  insufficient_headroom: "Your computer is almost out of space. Free up a few GB, then try again.",
  brain_crash_looping: `${BRAND.NAME}'s background service keeps stopping. Open the project to fix it.`,
  migration_incomplete: "This project needs a quick fix before it can open.",
  migration_unknown_state: "This project needs a quick fix before it can open.",
  db_integrity: "This project needs a quick fix before it can open.",
  brain_not_installed: `${BRAND.NAME}'s background service is missing. Open the project to fix it.`,
  background_item_blocked: `macOS isn't letting ${BRAND.NAME}'s background service run.`,
  brain_not_running: `${BRAND.NAME}'s background service didn't start. Open the project to fix it.`,
  socket_stale_no_owner: `${BRAND.NAME} didn't close properly last time. Open the project to fix it.`,
  socket_owned_by_other: `Another copy of ${BRAND.NAME} is open. Quit it, then try again.`,
  project_data_missing: `${BRAND.NAME}'s data for this project is missing. Open the project to restore it or start fresh.`,
  db_path_changed: `${BRAND.NAME}'s data for this project was swapped out. Open the project to choose what to use.`,
  project_not_git_repository: "This project's folder is no longer a Git repository. Put its .git folder back, or clone the repository again.",
};

const GENERIC_RECOVERY_MESSAGE = `${BRAND.NAME} ran into a problem with this project.`;

function formatProjectTransitionError(
  kind: "opening" | "switching" | "closing",
  error: unknown,
): ProjectTransitionError {
  const parsed = parseCodedErrorMessage(error);
  const raw = parsed.message;
  if (/timed out after 30000ms/i.test(raw)) {
    // The main process is not cancelled when the renderer stops waiting (the
    // call is raced against a timer), so the work really is still running.
    // Saying so is the difference between "it failed" and "give it a moment".
    if (kind === "opening") {
      return {
        message:
          `Opening this project took longer than 30 seconds, so ${BRAND.NAME} stopped waiting. It's still working on it in the background — you can try again now.`,
      };
    }
    if (kind === "switching") {
      return {
        message:
          `Switching projects took longer than 30 seconds, so ${BRAND.NAME} kept the current project open. It's still working on it in the background — you can try again now.`,
      };
    }
    return {
      message:
        `Closing the current project took longer than 30 seconds. ${BRAND.NAME} is still finishing in the background.`,
    };
  }
  // Not a recovery-screen code: the brain's message says what to do, and the
  // banner's Try again clears the refusal first.
  const clearsOpenRefusal = parsed.code === PROJECT_FOLDER_TOO_SLOW_CODE;
  const code = toAdeRecoveryErrorCode(parsed.code);
  const recoveryMessage = code
    ? RECOVERY_MESSAGE_BY_CODE[code] ?? (raw ? null : GENERIC_RECOVERY_MESSAGE)
    : null;
  const fallback = raw.length > 0 ? raw : "Project action failed.";
  return {
    message: recoveryMessage ?? fallback,
    ...(code ? { code } : {}),
    ...(recoveryMessage && raw ? { detail: raw } : {}),
    // A rootPath encoded into the coded error (open-repo dialog failures pick
    // the path in the main process, so the renderer never saw it) lets the
    // recovery screen offer Repair instead of the generic banner.
    ...(parsed.rootPath ? { rootPath: parsed.rootPath } : {}),
    ...(clearsOpenRefusal ? { retryClearsOpenRefusal: true as const } : {}),
  };
}

function reuseStructurallyEqualValue<T>(incoming: T, current: T): T {
  if (incoming === current) return current;
  return JSON.stringify(incoming) === JSON.stringify(current) ? current : incoming;
}

export type GitFolderTrustPrompt = { rootPath: string; message: string };

/**
 * What a failed open or switch leaves behind: the banner, or — when git refused
 * the folder for belonging to another account — the "Trust this folder?"
 * prompt instead of a banner. Only a user-initiated open reaches here, which is
 * what makes asking appropriate.
 */
function transitionFailureState(
  kind: "opening" | "switching",
  error: unknown,
  rootPath: string | null,
): { projectTransitionError: ProjectTransitionError | null; gitFolderTrustPrompt?: GitFolderTrustPrompt } {
  const parsed = parseCodedErrorMessage(error);
  if (parsed.code === GIT_UNTRUSTED_FOLDER_CODE && rootPath) {
    return {
      projectTransitionError: null,
      gitFolderTrustPrompt: { rootPath, message: parsed.message },
    };
  }
  const projectTransitionError = formatProjectTransitionError(kind, error);
  // A refused project offers Try again wherever it was opened from.
  return {
    projectTransitionError: projectTransitionError.retryClearsOpenRefusal && rootPath
      ? { ...projectTransitionError, retryRootPath: rootPath }
      : projectTransitionError,
  };
}

/**
 * How stale a cross-machine slice's sync stamps may get before a read with no
 * other news republishes it. Above the 10 s read cadence (`FOREIGN_MACHINE_REFRESH_MS`):
 * at 10 s every read republished, re-rendering every kept Work page's rows.
 */
const CROSS_MACHINE_SYNC_STAMP_PUBLISH_MS = 60_000;

const createAppState: StateCreator<AppState> = (set, get) => {
  // The sync stamps of reads that published nothing (`CROSS_MACHINE_SYNC_STAMP_PUBLISH_MS`),
  // so the next publish of that machine's slice carries when it was really last read.
  const unpublishedSyncStamps = new Map<string, { lastSyncedAtMs: number | null; lanesSyncedAtMs: number | null }>();
  let warmupTimer: number | null = null;
  /** Monotonic counter incremented before each lane refresh request.
   *  Slower responses whose token doesn't match the latest value are discarded. */
  let laneRefreshVersion = 0;
  let remoteProjectSwitchGeneration = 0;
  /**
   * Bumped by every tab switch (a folder here or a copy elsewhere). A switch
   * whose answer lands after a later one started only records what it
   * learned; it never takes the front back.
   */
  let frontSwitchGeneration = 0;
  /**
   * When a tab switch last read a project's lanes, per project key. A switch
   * back to an open tab inside the fresh window (`isFreshSince`, a quick flip
   * between tabs) reads nothing again: it shows what that read returned
   * seconds ago, and the next switch after the window reads as before.
   */
  const warmSwitchReadAt = new Map<string, number>();
  const takeWarmSwitchRead = (projectKey: string): boolean => {
    const now = Date.now();
    if (isFreshSince(warmSwitchReadAt.get(projectKey), now)) return false;
    warmSwitchReadAt.set(projectKey, now);
    return true;
  };
  /** The remote project open still on its way, if any, with its transition. */
  let pendingRemoteSwitch: { transition: AppState["projectTransition"]; targetId: string; projectId: string } | null = null;
  /** The remote open that Home superseded, until its project report arrives or another open starts. */
  let remoteOpenSupersededByHome: { targetId: string; projectId: string } | null = null;
  /**
   * Home opened in front wins over a remote project open
   * still on its way: that open must not finish over it, and its "switching"
   * state ends here, since the open's own end skips a superseded switch. The
   * open still reports its project when it lands (`app.onProjectChanged`, the
   * web adapter's swap); for Home that report opens it under Home.
   */
  /** Null when no remote open was on its way; else what the store sets for its end. */
  const supersedeRemoteProjectSwitch = (prev: AppState, by: "home" | "switch"): Partial<AppState> | null => {
    if (!pendingRemoteSwitch) return null;
    ++remoteProjectSwitchGeneration;
    const ownsTransition = pendingRemoteSwitch.transition != null && prev.projectTransition === pendingRemoteSwitch.transition;
    if (by === "home") remoteOpenSupersededByHome = { targetId: pendingRemoteSwitch.targetId, projectId: pendingRemoteSwitch.projectId };
    pendingRemoteSwitch = null;
    return {
      ...(ownsTransition ? { projectTransition: null } : {}),
      // A warm remote tab's background open: the tab it was for is no longer in front.
      ...(prev.remoteOpenPendingKey != null ? { remoteOpenPendingKey: null } : {}),
    };
  };
  let laneRefreshInFlight: Promise<void> | null = null;
  let activeLaneRefreshProjectKey: string | null = null;
  /** The account the lane read in flight started under (`accountReadStamp`). */
  let activeLaneRefreshAccount: AccountReadStamp | null = null;
  let activeLaneRefreshToken = 0;
  let activeLaneRefreshRequest: LaneRefreshRequest | null = null;
  let pendingLaneRefreshRequest: LaneRefreshRequest | null = null;
  /**
   * When this store's lanes last carried a measured git status, per project.
   * Status-less reads carry the old status forward; this is what tells
   * "measured just now" from "inherited from a cache of any age". Per project,
   * so a switch back to a project measured seconds ago does not measure it
   * again: the root store follows every project switch.
   */
  const laneStatusReadAt = new Map<string | null, number>();
  let laneStatusReadTimer: number | null = null;
  /**
   * The strictest freshness the pending timer was asked for. A later, stricter
   * request (`maxAgeMs: 0` from a commit-list reload) lowers it, so a forced
   * re-read is never swallowed by a timer armed for the default window.
   */
  let laneStatusReadThresholdMs = LANE_STATUS_MAX_AGE_MS;

  const laneStatusAgeMs = (projectKey: string | null): number => {
    const atMs = laneStatusReadAt.get(projectKey);
    return atMs == null ? Number.POSITIVE_INFINITY : Date.now() - atMs;
  };

  const scheduleLaneStatusRead = (maxAgeMs: number) => {
    const projectKey = normalizeProjectKey(selectActiveProjectStateKey(get()));
    if (!projectKey || laneStatusAgeMs(projectKey) < maxAgeMs) return;
    // Numbers older than the window are not current while this read is out.
    // A read asked for sooner (History reload) leaves fresh numbers fresh.
    if (laneStatusAgeMs(projectKey) >= LANE_STATUS_MAX_AGE_MS && !get().laneStatusStale) {
      set({ laneStatusStale: true });
    }
    if (laneStatusReadTimer != null) {
      laneStatusReadThresholdMs = Math.min(laneStatusReadThresholdMs, maxAgeMs);
      return;
    }
    laneStatusReadThresholdMs = maxAgeMs;
    laneStatusReadTimer = window.setTimeout(() => {
      laneStatusReadTimer = null;
      const threshold = laneStatusReadThresholdMs;
      const currentKey = normalizeProjectKey(selectActiveProjectStateKey(get()));
      if (!currentKey || laneStatusAgeMs(currentKey) < threshold) return;
      void get().refreshLanes({ includeStatus: true, includeSnapshots: false }).catch((err) => {
        console.debug("Lane status read failed:", err);
      });
    }, LANE_STATUS_READ_DELAY_MS);
  };

  const scheduleProjectHydration = () => {
    if (warmupTimer != null) {
      window.clearTimeout(warmupTimer);
    }
    const delay = Math.max(1_200, 1_800);
    warmupTimer = window.setTimeout(() => {
      warmupTimer = null;
      // A git status read of every lane, only when this project's status is
      // older than the freshness window. The status-less read the switch
      // started has already asked for one when its numbers were stale.
      const projectKey = normalizeProjectKey(selectActiveProjectStateKey(get()));
      if (laneStatusAgeMs(projectKey) >= LANE_STATUS_MAX_AGE_MS) {
        void get().refreshLanes({
          includeStatus: true,
          includeConflictStatus: false,
        }).catch((err) => {
          console.debug("Scheduled lane refresh failed:", err);
        });
      }
      void get().refreshProviderMode();
    }, delay);
  };

  /**
   * The open itself, once a folder is known: bind it in main and apply the
   * result. Shared by the picker flow and by "Trust" on the git-ownership
   * prompt, which re-opens the same folder with `trustGitOwnership`.
   */
  const openPickedRepo = async (
    picked: string,
    extras: { trustGitOwnership?: boolean },
  ): Promise<ProjectInfo | null> => {
    const project = await window.ade.project.openRepo({ rootPath: picked, ...extras });
    if (!project) {
      set({ projectTransition: null, lanesLoading: false });
      return null;
    }
    get().setProject(project, { replaceBinding: true });
    warnIfTemporaryProjectFolder(project.rootPath);
    set((prev) => {
      const restoredSelection =
        prev.laneSelectionByProject[project.rootPath] ?? { laneId: null, sessionId: null };
      const cachedLanes = prev.laneCacheByProject[project.rootPath];
      // botsTabOpen (and its alias personalChatsTabOpen) and browserTabOpen are deliberately omitted so the machine-level Scouts and Browser tabs survive project transitions.
      return {
        projectHydrated: true,
        showWelcome: false,
        projectTransition: null,
        projectTransitionError: null,
        isNewTabOpen: false,
        standaloneSettingsOpen: false,
        laneSnapshots: cachedLanes?.laneSnapshots ?? [],
        lanes: cachedLanes?.lanes ?? [],
        laneStatusStale: true,
        lanesLoading: !cachedLanes,
        lanesLoadError: null,
        laneDeleteProgressByLaneId: {},
        selectedLaneId: restoredSelection.laneId,
        focusedSessionId: restoredSelection.sessionId,
        laneInspectorTabs: {},
        keybindings: readKeybindingsSnapshot(),
        terminalAttention: EMPTY_TERMINAL_ATTENTION,
        ctoAttention: EMPTY_CTO_ATTENTION,
        dismissedMissingAiBannerRoots: pickDismissMapForRoots(prev.dismissedMissingAiBannerRoots, [project.rootPath]),
        dismissedGithubBannerRoots: pickDismissMapForRoots(prev.dismissedGithubBannerRoots, [project.rootPath]),
      };
    });
    invalidateAiDiscoveryCache(project.rootPath, { force: false });
    invalidateProjectConfigCache(project.rootPath);
    void Promise.allSettled([
      get().refreshLanes({ includeStatus: false }),
      get().refreshKeybindings()
    ]);
    scheduleProjectHydration();
    return project;
  };

  const openRepoAtPath = async (
    rootPath: string,
    extras: { trustGitOwnership?: boolean },
  ): Promise<ProjectInfo | null> => {
    ++laneRefreshVersion;
    // The binding stays on the open project until the new one replaces it
    // (see openPickedRepo): a failed open leaves the window where it was, and
    // a project on another machine never reads as this computer's meanwhile.
    set({
      projectTransition: { kind: "opening", rootPath, startedAtMs: Date.now() },
      projectTransitionError: null,
    });
    try {
      return await openPickedRepo(rootPath, extras);
    } catch (error) {
      set({
        projectTransition: null,
        lanesLoading: false,
        ...transitionFailureState("opening", error, rootPath),
      });
      throw error;
    }
  };

  return ({
  project: null,
  projectBinding: null,
  projectHydrated: false,
  cachedProjectViewRoot: null,
  openProjectTabRoots: [],
  projectInfoByRoot: {},
  showWelcome: true,
  projectTransition: null,
  projectTransitionError: null,
  remoteOpenPendingKey: null,
  worktreeOpenPrompt: null,
  gitFolderTrustPrompt: null,
  isNewTabOpen: false,
  standaloneSettingsOpen: false,
  botsTabOpen: false,
  personalChatsTabOpen: false,
  browserTabOpen: false,
  musicTabOpen: false,
  browserDock: { open: false, chat: null },
  laneSnapshots: [],
  lanes: [],
  lanesLoading: false,
  lanesLoadError: null,
  // Nothing has been measured yet: whatever lanes arrive first (a cache, an
  // identity read) carry a status of unknown age.
  laneStatusStale: true,
  laneDeleteProgressByLaneId: {},
  selectedLaneId: null,
  focusedSessionId: null,
  projectRevision: 0,
  theme: baseModeForThemeId(initialEffectiveThemeId, initialUserPreferences.customThemes),
  themeId: initialUserPreferences.themeId,
  customThemes: initialUserPreferences.customThemes,
  themeFollowsSystem: initialUserPreferences.themeFollowsSystem,
  interfacePreferences: initialUserPreferences.interfacePreferences,
  systemColorScheme: initialSystemColorScheme,
  terminalPreferences: initialUserPreferences.terminalPreferences,
  codeBlockCopyButtonPosition: initialUserPreferences.codeBlockCopyButtonPosition,
  agentTurnCompletionSound: initialUserPreferences.agentTurnCompletionSound,
  agentTurnCompletionSoundVolume: initialUserPreferences.agentTurnCompletionSoundVolume,
  agentTurnCompletionSoundQuietWhenFocused: initialUserPreferences.agentTurnCompletionSoundQuietWhenFocused,
  chatFontSizePx: initialUserPreferences.chatFontSizePx,
  userOverrodeChatFontSize: initialUserPreferences.userOverrodeChatFontSize,
  chatUserMinimapEnabled: initialUserPreferences.chatUserMinimapEnabled,
  chatTranscriptDensity: initialUserPreferences.chatTranscriptDensity,
  chatChromeTint: initialUserPreferences.chatChromeTint,
  chatUserBubbleFill: initialUserPreferences.chatUserBubbleFill,
  chatShellGeometry: initialUserPreferences.chatShellGeometry,
  harnessPresets: initialUserPreferences.harnessPresets,
  appleDevice: initialUserPreferences.appleDevice,
  androidDevice: initialUserPreferences.androidDevice,
  starPill: readPersistedStarPillPrefs(),
  providerMode: "guest",
  availableModels: [...MODEL_REGISTRY].filter((m) => !m.deprecated),
  laneInspectorTabs: {},
  keybindings: readKeybindingsSnapshot(),
  terminalAttention: EMPTY_TERMINAL_ATTENTION,
  ctoAttention: EMPTY_CTO_ATTENTION,
  smartTooltipsEnabled: initialUserPreferences.smartTooltipsEnabled,
  promptClipboardCopyEnabled: initialUserPreferences.promptClipboardCopyEnabled,
  launchPromptClipboardNoticeEnabled: initialUserPreferences.launchPromptClipboardNoticeEnabled,
  draftsButtonEnabled: initialUserPreferences.draftsButtonEnabled,
  cloudDefaultTier: initialUserPreferences.cloudDefaultTier,
  cloudDefaultOs: initialUserPreferences.cloudDefaultOs,
  cloudMacStopSeen: initialUserPreferences.cloudMacStopSeen,
  cloudMacExplainerRead: initialUserPreferences.cloudMacExplainerRead,
  voiceInputEnabled: initialUserPreferences.voiceInputEnabled,
  codexVoice: initialUserPreferences.codexVoice,
  dictationPhase: "idle",
  dictationElapsed: 0,
  dictationLevels: new Array(DICTATION_WAVEFORM_BARS).fill(0.05),
  activeDictationTarget: null,
  workViewByProject: initialPersistedWorkViews.workViewByProject,
  laneWorkViewByScope: initialPersistedWorkViews.laneWorkViewByScope,
  draftLaunchJobsByScope: {},
  handoffLaunchJobsByScope: {},
  laneSelectionByProject: {},
  laneCacheByProject: {},
  sessionsCacheByProject: {},
  dismissedMissingAiBannerRoots: {},
  dismissedGithubBannerRoots: {},
  openRemoteProjectTabs: [],
  crossMachineLaneScopeKey: null,
  crossMachineLaneIntendedMachineIds: null,
  crossMachineLanesByMachineId: {},
  cloudWakingSinceBySessionId: {},

  setProject: (incomingProject, opts) =>
    set((prev) => {
      // A warm switch sets the cached project and then the one the host
      // reports, which is a new object that reads the same. The stored object
      // stays, so what reads `project` renders once for the switch, not twice.
      const knownProject = incomingProject ? prev.projectInfoByRoot[incomingProject.rootPath] : undefined;
      const project = incomingProject && knownProject && shallow(knownProject, incomingProject)
        ? knownProject
        : incomingProject;
      const previousProjectRoot = selectActiveProjectRoot(prev);
      const nextProjectRoot = project?.rootPath ?? null;
      const matchingRemoteBinding =
        project &&
        !opts?.replaceBinding &&
        prev.projectBinding?.kind === "remote" &&
        prev.projectBinding.rootPath === project.rootPath
          ? prev.projectBinding
          : null;
      // A local folder's info, for the next launch's Work view (desktop only:
      // the hosted client has no folders of its own to reopen).
      if (project && !matchingRemoteBinding && !isWebClientMode()) rememberKnownProjectInfo(project);
      const projectChanged = previousProjectRoot !== nextProjectRoot;
      // Lane caches and lane selection are keyed by the *binding* key
      // (`remote:<targetId>:<projectId>` for remote projects), which is what
      // `refreshLanes` writes via `selectActiveProjectStateKey`. Looking them up
      // by `rootPath` misses every remote project entirely.
      const previousStateKey = normalizeProjectKey(selectActiveProjectStateKey(prev));
      const nextStateKey = matchingRemoteBinding
        ? projectStateKeyForBinding(matchingRemoteBinding)
        : normalizeProjectKey(nextProjectRoot);
      // On a remote cold start `setProjectBinding` runs first and already claims
      // the root, so by the time we get here neither the root nor the state key
      // has "changed" and the warm-cache branch never fires — the lane list
      // renders empty even though the cache is sitting in localStorage. Treat an
      // unhydrated lane list for a known key as equally deserving of a warm
      // restore. `readPersistedLaneCache` returns null when there is nothing to
      // restore, so this stays a no-op for genuinely lane-less projects.
      const stateKeyChanged = previousStateKey !== nextStateKey;
      const shouldHydrateLanes = Boolean(nextStateKey)
        && (projectChanged || stateKeyChanged || (prev.lanes.length === 0 && !prev.lanesLoading));
      const warmLaneCache = shouldHydrateLanes
        ? prev.laneCacheByProject[nextStateKey] ?? readPersistedLaneCache(nextStateKey)
        : null;
      const nextLaneCacheByProject = warmLaneCache && !prev.laneCacheByProject[nextStateKey]
        ? {
            ...prev.laneCacheByProject,
            [nextStateKey]: warmLaneCache,
          }
        : prev.laneCacheByProject;
      const cachedSelection = shouldHydrateLanes
        ? prev.laneSelectionByProject[nextStateKey] ?? {
            laneId: warmLaneCache?.lanes[0]?.id ?? null,
            sessionId: null,
          }
        : null;
      const restoreLanes = warmLaneCache?.lanes ?? [];
      // One survival check serves both the lane and its session: the session
      // is kept only when the saved lane is still there.
      const savedLaneSurvived = cachedSelection !== null
        && restoreLanes.some((lane) => lane.id === cachedSelection.laneId);
      const restoredSelection = cachedSelection && {
        laneId: savedLaneSurvived ? cachedSelection.laneId : defaultLaneId(restoreLanes),
        sessionId: savedLaneSurvived ? cachedSelection.sessionId : null,
      };
      return {
        project,
        projectInfoByRoot: project && !matchingRemoteBinding && project !== knownProject
          ? {
              ...prev.projectInfoByRoot,
              [project.rootPath]: project,
            }
          : prev.projectInfoByRoot,
        openProjectTabRoots: project && !matchingRemoteBinding && !prev.openProjectTabRoots.includes(project.rootPath)
          ? [...prev.openProjectTabRoots, project.rootPath]
          : prev.openProjectTabRoots,
        projectBinding: project
          ? matchingRemoteBinding ?? reuseSameLocalBinding(prev.projectBinding, createLocalProjectBinding(project))
          : null,
        projectRevision:
          projectChanged ? prev.projectRevision + 1 : prev.projectRevision,
        // The window left a saved Work view whose open is still on its way.
        ...(prev.cachedProjectViewRoot != null && nextProjectRoot !== prev.cachedProjectViewRoot
          ? { cachedProjectViewRoot: null }
          : {}),
        laneDeleteProgressByLaneId:
          projectChanged ? {} : prev.laneDeleteProgressByLaneId,
        // Per-lane UI context only resets when the project itself changes.
        ...(projectChanged
          ? {
              laneInspectorTabs: {},
              terminalAttention: EMPTY_TERMINAL_ATTENTION,
              ctoAttention: EMPTY_CTO_ATTENTION,
            }
          : {}),
        // Lane data is replaced on a project change, and additionally restored
        // when a warm cache turns up for an as-yet-unhydrated project (the
        // remote cold-start path above). Without a warm cache and without a
        // project change this is a no-op, so an in-place `setProject` — a rename,
        // say — never clears the lanes already on screen.
        ...(projectChanged || warmLaneCache
          ? {
              laneSnapshots: warmLaneCache?.laneSnapshots ?? [],
              lanes: warmLaneCache?.lanes ?? [],
              laneStatusStale: true,
              lanesLoading: project ? !warmLaneCache : false,
              selectedLaneId: restoredSelection?.laneId ?? null,
              focusedSessionId: restoredSelection?.sessionId ?? null,
              laneCacheByProject: nextLaneCacheByProject,
            }
          : {}),
      };
    }),
  setOpenRemoteProjectTabs: (next) =>
    set((prev) => {
      const requested = typeof next === "function" ? next(prev.openRemoteProjectTabs) : next;
      const openRemoteProjectTabs = reuseTabBindings(prev.openRemoteProjectTabs, requested);
      return openRemoteProjectTabs === prev.openRemoteProjectTabs ? prev : { openRemoteProjectTabs };
    }),
  evictProjectState: (projectKey) => {
    const key = normalizeProjectKey(projectKey);
    if (!key) return;
    removePersistedLaneCache(key);
    set((prev) => {
      const {
        workViewByProject,
        laneWorkViewByScope,
      } = removeWorkViewStateForProject(
        key,
        prev.workViewByProject,
        prev.laneWorkViewByScope,
      );
      const laneSelectionByProject = { ...prev.laneSelectionByProject };
      const laneCacheByProject = { ...prev.laneCacheByProject };
      const sessionsCacheByProject = { ...prev.sessionsCacheByProject };
      delete laneSelectionByProject[key];
      delete laneCacheByProject[key];
      delete sessionsCacheByProject[key];
      persistWorkViewState({ deleteProjectKeys: [key] });
      return {
        workViewByProject,
        laneWorkViewByScope,
        laneSelectionByProject,
        laneCacheByProject,
        sessionsCacheByProject,
      };
    });
  },
  /// Disconnect-only sibling of `evictProjectState`: drops every data snapshot
  /// that can go stale while a remote is unreachable (lanes, sessions, lane
  /// selection) but keeps the pure view state (`workViewByProject`,
  /// `laneWorkViewByScope`) so reconnecting restores the chat/tile the user had
  /// open. Binding keys are deterministic (target + project), so the preserved
  /// view state re-attaches on reconnect. Explicit tab close still uses
  /// `evictProjectState` and wipes everything.
  evictProjectDataCaches: (projectKey) => {
    const key = normalizeProjectKey(projectKey);
    if (!key) return;
    removePersistedLaneCache(key);
    set((prev) => {
      const laneSelectionByProject = { ...prev.laneSelectionByProject };
      const laneCacheByProject = { ...prev.laneCacheByProject };
      const sessionsCacheByProject = { ...prev.sessionsCacheByProject };
      delete laneSelectionByProject[key];
      delete laneCacheByProject[key];
      delete sessionsCacheByProject[key];
      return {
        laneSelectionByProject,
        laneCacheByProject,
        sessionsCacheByProject,
      };
    });
  },
  setOpenProjectTabRoots: (next) =>
    set((prev) => ({
      openProjectTabRoots:
        typeof next === "function" ? next(prev.openProjectTabRoots) : next,
    })),
  rememberProjectInfo: (project) =>
    set((prev) => {
      // Every project switch reports the project again as a new object. One
      // that reads the same keeps the stored object, or each mounted surface
      // of that project takes a new `project` and renders for nothing.
      const known = prev.projectInfoByRoot[project.rootPath];
      if (known && shallow(known, project)) return prev;
      return {
        projectInfoByRoot: {
          ...prev.projectInfoByRoot,
          [project.rootPath]: project,
        },
      };
    }),
  setProjectBinding: (incomingBinding) =>
    set((prev) => {
      // Main and preload push the binding again on every open and reconnect.
      const projectBinding = incomingBinding
        ? reuseTabBinding([prev.projectBinding, ...prev.openRemoteProjectTabs], incomingBinding)
        : null;
      const shouldDropStaleRemoteRoot =
        projectBinding?.kind === "remote" &&
        !prev.projectInfoByRoot[projectBinding.rootPath];
      const openRemoteProjectTabs = projectBinding?.kind === "remote"
        ? withTabEntry(prev.openRemoteProjectTabs, projectBinding)
        : prev.openRemoteProjectTabs;
      const nextKey = projectBinding ? projectStateKeyForBinding(projectBinding) : "";
      const bindingChanged = Boolean(projectBinding)
        && nextKey !== selectActiveProjectStateKey(prev);
      const laneCache = bindingChanged
        ? prev.laneCacheByProject[nextKey] ?? readPersistedLaneCache(nextKey)
        : null;
      const savedLaneId = prev.laneSelectionByProject[nextKey]?.laneId;
      const restoredLaneId = pickRestoredLaneId(laneCache?.lanes ?? [], savedLaneId);
      return {
        projectBinding,
        ...(bindingChanged ? {
          lanes: laneCache?.lanes ?? [],
          laneSnapshots: laneCache?.laneSnapshots ?? [],
          lanesLoading: !laneCache,
          laneStatusStale: true,
          ...(laneCache ? { laneCacheByProject: { ...prev.laneCacheByProject, [nextKey]: laneCache } } : {}),
          selectedLaneId: restoredLaneId ?? null,
          focusedSessionId: null,
        } : {}),
        openRemoteProjectTabs,
        openProjectTabRoots: shouldDropStaleRemoteRoot
          ? prev.openProjectTabRoots.filter(
              (rootPath) => rootPath !== projectBinding.rootPath,
            )
          : prev.openProjectTabRoots,
      };
    }),
  setProjectHydrated: (projectHydrated) => set({ projectHydrated }),
  setShowWelcome: (showWelcome) => set({ showWelcome }),
  clearProjectTransitionError: () => set({ projectTransitionError: null }),

  retryProjectTransition: async () => {
    const failed = get().projectTransitionError;
    const rootPath = failed?.retryRootPath;
    if (!failed || !rootPath) return;
    if (failed.retryClearsOpenRefusal) {
      // Reopening a refusal the brain did not forget is refused again, so the
      // banner stays until the clear succeeds.
      const cleared = await window.ade.project.retryOpen(rootPath).catch(() => false);
      if (!cleared) return;
      // Every project transition clears this error when it starts, and so
      // does a dismiss: a different value means the person moved on while the
      // clear ran, and this reopen must not take the window back.
      if (get().projectTransitionError !== failed) return;
    }
    set({ projectTransitionError: null });
    // The project already open in this window is not opened again; reading
    // its lanes opens it in the brain, and a refusal brings the banner back.
    if (failed.refusedProjectKey) {
      await get().refreshLanes().catch(() => {});
      return;
    }
    await get().switchProjectToPath(rootPath).catch(() => {});
  },
  reportProjectDataProblem: (rootPath, status) => {
    // A recovery screen already up wins. A plain error with no recovery code
    // (a slow switch, say) gives way, so missing data always gets its screen.
    if (get().projectTransitionError?.code) return;
    set({
      projectTransitionError: {
        message: RECOVERY_COPY[status === "replaced" ? "data_replaced" : "data_missing"].headline,
        code: status === "replaced" ? "db_path_changed" : "project_data_missing",
        rootPath,
      },
    });
  },
  dismissWorktreeOpenPrompt: () => set({ worktreeOpenPrompt: null }),
  dismissGitFolderTrustPrompt: () => {
    const prompt = get().gitFolderTrustPrompt;
    if (!prompt) return;
    set({
      gitFolderTrustPrompt: null,
      projectTransitionError: {
        message: `${BRAND.NAME} did not open this folder. ${prompt.message} Nothing was changed; open it again to trust it.`,
        retryRootPath: prompt.rootPath,
      },
    });
  },
  trustGitFolderAndOpen: async () => {
    const prompt = get().gitFolderTrustPrompt;
    if (!prompt) return null;
    set({ gitFolderTrustPrompt: null });
    return await openRepoAtPath(prompt.rootPath, { trustGitOwnership: true });
  },
  setLanes: (lanes) => set({ lanes, lanesLoading: false }),
  setLaneDeleteProgressByLaneId: (next) =>
    set((prev) => {
      const laneDeleteProgressByLaneId = typeof next === "function" ? next(prev.laneDeleteProgressByLaneId) : next;
      return laneDeleteProgressByLaneId === prev.laneDeleteProgressByLaneId ? prev : { laneDeleteProgressByLaneId };
    }),
  selectLane: (laneId) =>
    set((prev) => {
      const projectKey = selectActiveProjectStateKey(prev);
      if (!projectKey) return { selectedLaneId: laneId };
      const previousSelection =
        prev.laneSelectionByProject[projectKey] ?? { laneId: null, sessionId: null };
      return {
        selectedLaneId: laneId,
        laneSelectionByProject: {
          ...prev.laneSelectionByProject,
          [projectKey]: { ...previousSelection, laneId },
        },
      };
    }),
  applyCrossMachineLaneScope: (scopeKey, intendedMachineIds, seed) =>
    set((prev) => {
      const scopeChanged = prev.crossMachineLaneScopeKey !== scopeKey;
      // Seeded slices: offline until the snapshot says otherwise, and never
      // over a slice this scope already read.
      const base = scopeChanged ? {} : prev.crossMachineLanesByMachineId;
      const seeded: Record<string, CrossMachineMachineLanes> = {};
      for (const entry of seed ?? []) {
        const machineId = entry.machineId.trim();
        if (!machineId || base[machineId] || seeded[machineId]) continue;
        seeded[machineId] = { ...entry, machineId, online: false, error: null, failedReads: 0 };
      }
      const seededIds = Object.keys(seeded);
      if (seededIds.length > 0) {
        const intendedWithSeeds = new Set([
          ...(intendedMachineIds ?? prev.crossMachineLaneIntendedMachineIds ?? []),
          ...(scopeChanged ? [] : Object.keys(prev.crossMachineLanesByMachineId)),
          ...seededIds,
        ]);
        const nextIntended = reuseStructurallyEqualArray(
          Array.from(intendedWithSeeds).sort(),
          prev.crossMachineLaneIntendedMachineIds ?? undefined,
        ) ?? null;
        return {
          crossMachineLaneScopeKey: scopeKey,
          crossMachineLaneIntendedMachineIds: nextIntended,
          crossMachineLanesByMachineId: { ...base, ...seeded },
        };
      }
      const normalizedIntendedMachineIds = intendedMachineIds === undefined
        ? undefined
        : intendedMachineIds === null
          ? null
          : Array.from(new Set(
              intendedMachineIds.map((machineId) => machineId.trim()).filter(Boolean),
            )).sort();
      // Preserve the membership needle across the wholesale clear. A later
      // sync pass replaces it once the new scope's machine set is known. A tab
      // moving to another copy passes through more than one scope in a row; the
      // second change finds the slices already cleared, and an empty needle
      // would read as "no machine belongs here" and drop every retained slice
      // (and with them every open chat of another machine).
      const unionMachineIds = Object.keys(prev.crossMachineLanesByMachineId);
      const nextIntendedMachineIds = normalizedIntendedMachineIds === undefined
        ? scopeChanged
          ? unionMachineIds.length > 0
            ? unionMachineIds.sort()
            : prev.crossMachineLaneIntendedMachineIds
          : prev.crossMachineLaneIntendedMachineIds
        : normalizedIntendedMachineIds;
      const stableIntendedMachineIds = reuseStructurallyEqualArray(
        nextIntendedMachineIds ?? undefined,
        prev.crossMachineLaneIntendedMachineIds ?? undefined,
      ) ?? null;
      const intendedChanged = stableIntendedMachineIds !== prev.crossMachineLaneIntendedMachineIds;

      if (!scopeChanged && !intendedChanged) return prev;
      // Identity matters: consumers select this record straight out of the
      // store, so a fresh `{}` on every call would re-render the whole sidebar.
      const alreadyEmpty = Object.keys(prev.crossMachineLanesByMachineId).length === 0;
      return {
        crossMachineLaneScopeKey: scopeKey,
        crossMachineLaneIntendedMachineIds: stableIntendedMachineIds,
        ...(scopeChanged && !alreadyEmpty ? { crossMachineLanesByMachineId: {} } : {}),
      };
    }),

  mergeCrossMachineLanes: (entry) =>
    set((prev) => {
      const machineId = entry.machineId.trim();
      if (!machineId) return prev;
      const nextIntendedMachineIds = prev.crossMachineLaneIntendedMachineIds?.includes(machineId)
        ? prev.crossMachineLaneIntendedMachineIds
        : [...(prev.crossMachineLaneIntendedMachineIds ?? []), machineId].sort();
      const intendedChanged = nextIntendedMachineIds !== prev.crossMachineLaneIntendedMachineIds;
      const previous = prev.crossMachineLanesByMachineId[machineId] ?? null;
      // Per row, not per list: a running chat on that machine changes its row
      // on every read, and the other rows keep their objects.
      const lanes = reconcileIncomingRows(entry.lanes, previous?.lanes);
      const sessions = reconcileIncomingRows(entry.sessions, previous?.sessions);
      const prs = reconcileIncomingRows(entry.prs, previous?.prs);
      const incomingBinding =
        entry.binding !== undefined ? entry.binding : previous?.binding ?? null;
      const binding = reuseStructurallyEqualValue(incomingBinding, previous?.binding ?? null);
      const online = entry.online !== undefined ? entry.online : previous?.online ?? false;
      // A machine coming back starts clean: the error it had before it dropped
      // says nothing about the connection it has now.
      const reconnected = previous?.online === false && online;
      const priorError = reconnected ? null : previous?.error ?? null;
      const priorFailedReads = reconnected ? 0 : previous?.failedReads ?? 0;
      const computerGone = entry.computerGone !== undefined ? entry.computerGone : previous?.computerGone === true;
      const heldStamps = previous ? unpublishedSyncStamps.get(machineId) : undefined;
      const next: CrossMachineMachineLanes = {
        machineId,
        machineName: entry.machineName.trim() || previous?.machineName || machineId,
        targetId: entry.targetId !== undefined ? entry.targetId : previous?.targetId ?? null,
        projectId: entry.projectId !== undefined ? entry.projectId : previous?.projectId ?? null,
        binding,
        online,
        ...(computerGone ? { computerGone: true } : {}),
        // Retention, stated explicitly rather than left to accident: a read that
        // returned nothing must not erase what the machine last reported.
        lanes: lanes ?? previous?.lanes ?? [],
        sessions: sessions ?? previous?.sessions ?? [],
        prs: prs ?? previous?.prs ?? [],
        lastSyncedAtMs:
          entry.lanes || entry.sessions || entry.prs
            ? Date.now()
            : heldStamps?.lastSyncedAtMs ?? previous?.lastSyncedAtMs ?? null,
        // Lane-specific on purpose: only an actual lane read advances this, so a
        // sessions-only or PR-only merge cannot pass itself off as a lane read.
        lanesSyncedAtMs: entry.lanes ? Date.now() : heldStamps?.lanesSyncedAtMs ?? previous?.lanesSyncedAtMs ?? null,
        error: entry.error !== undefined ? entry.error : priorError,
        failedReads: entry.error === undefined
          ? priorFailedReads
          : entry.error === null ? 0 : priorFailedReads + 1,
      };
      // A read that found nothing new still re-stamps the sync clocks. Their
      // readers judge staleness on a minute scale, so a stamp-only change waits
      // until it is worth a re-render of every surface that lists machines.
      const stampCurrent = (prevMs: number | null, nextMs: number | null): boolean =>
        prevMs === nextMs
        || (prevMs != null && nextMs != null && nextMs - prevMs < CROSS_MACHINE_SYNC_STAMP_PUBLISH_MS);
      const sliceUnchanged = (
        previous
        && previous.machineName === next.machineName
        && previous.targetId === next.targetId
        && previous.projectId === next.projectId
        && previous.binding === next.binding
        && previous.online === next.online
        && (previous.computerGone === true) === (next.computerGone === true)
        && previous.lanes === next.lanes
        && previous.sessions === next.sessions
        && previous.prs === next.prs
        && stampCurrent(previous.lastSyncedAtMs, next.lastSyncedAtMs)
        && stampCurrent(previous.lanesSyncedAtMs, next.lanesSyncedAtMs)
        && previous.error === next.error
        && (previous.failedReads ?? 0) === next.failedReads
      );
      // The first lane read after a slice was filled from a kept copy confirms
      // it (`sliceUnconfirmed`): that stamp publishes at once, whatever its age.
      const restoredAt = sliceRestoredAt(machineId);
      const confirmsRestored = restoredAt != null
        && (previous?.lanesSyncedAtMs ?? 0) < restoredAt
        && (next.lanesSyncedAtMs ?? 0) >= restoredAt;
      const sliceHeld = Boolean(sliceUnchanged) && !confirmsRestored;
      if (sliceHeld) {
        unpublishedSyncStamps.set(machineId, { lastSyncedAtMs: next.lastSyncedAtMs, lanesSyncedAtMs: next.lanesSyncedAtMs });
      } else {
        unpublishedSyncStamps.delete(machineId);
      }
      if (sliceHeld && !intendedChanged) return prev;
      return {
        ...(sliceHeld
          ? {}
          : {
              crossMachineLanesByMachineId: {
                ...prev.crossMachineLanesByMachineId,
                [machineId]: next,
              },
            }),
        ...(intendedChanged
          ? { crossMachineLaneIntendedMachineIds: nextIntendedMachineIds }
          : {}),
      };
    }),

  setCrossMachineMachinesOnline: (onlineMachineIds) =>
    set((prev) => {
      const online = new Set(onlineMachineIds);
      let changed = false;
      const nextRecord: Record<string, CrossMachineMachineLanes> = {};
      for (const [machineId, entry] of Object.entries(prev.crossMachineLanesByMachineId)) {
        const isOnline = machineId === THIS_MACHINE_ID || online.has(machineId);
        if (entry.online === isOnline) {
          nextRecord[machineId] = entry;
          continue;
        }
        // Flag, never drop. The lanes and sessions carry over verbatim; the
        // union hook decides how that flag renders. A reconnect clears the
        // read error from before the drop.
        nextRecord[machineId] = isOnline
          ? { ...entry, online: true, error: null, failedReads: 0 }
          : { ...entry, online: false };
        changed = true;
      }
      return changed ? { crossMachineLanesByMachineId: nextRecord } : prev;
    }),

  dropCrossMachineLanes: (machineIds) =>
    set((prev) => {
      const dropped = new Set(machineIds);
      const nextRecord: Record<string, CrossMachineMachineLanes> = {};
      let changed = false;
      for (const [machineId, entry] of Object.entries(prev.crossMachineLanesByMachineId)) {
        if (dropped.has(machineId)) {
          changed = true;
          continue;
        }
        nextRecord[machineId] = entry;
      }
      const nextIntendedMachineIds = prev.crossMachineLaneIntendedMachineIds?.filter(
        (machineId) => !dropped.has(machineId),
      ) ?? null;
      const intendedChanged = nextIntendedMachineIds !== null
        && nextIntendedMachineIds.length !== prev.crossMachineLaneIntendedMachineIds?.length;
      return changed || intendedChanged
        ? {
            ...(changed ? { crossMachineLanesByMachineId: nextRecord } : {}),
            ...(intendedChanged
              ? { crossMachineLaneIntendedMachineIds: nextIntendedMachineIds }
              : {}),
          }
        : prev;
    }),

  setCloudSessionWaking: (sessionId, since) =>
    set((prev) => {
      const current = prev.cloudWakingSinceBySessionId[sessionId];
      if (since ? current === since : current === undefined) return prev;
      const next = { ...prev.cloudWakingSinceBySessionId };
      if (since) next[sessionId] = since;
      else delete next[sessionId];
      return { cloudWakingSinceBySessionId: next };
    }),

  setLaneInspectorTab: (laneId, tab) =>
    set((prev) => ({
      laneInspectorTabs: {
        ...prev.laneInspectorTabs,
        [laneId]: tab
      }
    })),
  clearLaneInspectorTab: (laneId) =>
    set((prev) => {
      const { [laneId]: _, ...rest } = prev.laneInspectorTabs;
      return { laneInspectorTabs: rest };
    }),
  focusSession: (sessionId) =>
    set((prev) => {
      const projectKey = selectActiveProjectStateKey(prev);
      if (!projectKey) return { focusedSessionId: sessionId };
      const previousSelection =
        prev.laneSelectionByProject[projectKey] ?? { laneId: null, sessionId: null };
      return {
        focusedSessionId: sessionId,
        laneSelectionByProject: {
          ...prev.laneSelectionByProject,
          [projectKey]: { ...previousSelection, sessionId },
        },
      };
    }),
  setTheme: (themeId) =>
    set((prev) => {
      const nextThemeId = coerceThemeId(themeId);
      const theme = baseModeForThemeId(
        effectiveThemeId(nextThemeId, prev.themeFollowsSystem, prev.systemColorScheme),
        prev.customThemes,
      );
      const next = { ...prev, theme, themeId: nextThemeId };
      persistUserPreferencesFrom(next);
      return { theme, themeId: nextThemeId };
    }),
  setCustomThemes: (themes) =>
    set((prev) => {
      const customThemes = normalizeAdeThemeList(themes);
      const theme = baseModeForThemeId(
        effectiveThemeId(prev.themeId, prev.themeFollowsSystem, prev.systemColorScheme),
        customThemes,
      );
      const next = { ...prev, theme, customThemes };
      persistUserPreferencesFrom(next);
      return { theme, customThemes };
    }),
  setThemeFollowsSystem: (followsSystem) =>
    set((prev) => {
      const themeFollowsSystem = followsSystem === true;
      const theme = baseModeForThemeId(
        effectiveThemeId(prev.themeId, themeFollowsSystem, prev.systemColorScheme),
        prev.customThemes,
      );
      persistUserPreferencesFrom({ ...prev, theme, themeFollowsSystem });
      return { theme, themeFollowsSystem };
    }),
  setInterfacePreferences: (next) =>
    set((prev) => {
      const interfacePreferences = normalizeInterfacePreferences({ ...prev.interfacePreferences, ...next });
      persistUserPreferencesFrom({ ...prev, interfacePreferences });
      return { interfacePreferences };
    }),
  setSystemColorScheme: (scheme) =>
    set((prev) => {
      const change = systemColorSchemeChange(prev, scheme);
      if (!change) return {};
      // Persist the painted base mode so the next launch paints it before the
      // OS is asked; the choice itself (`themeId`) does not change.
      if (change.theme !== prev.theme) persistUserPreferencesFrom({ ...prev, theme: change.theme });
      return change;
    }),
  setCodeBlockCopyButtonPosition: (position) =>
    set((prev) => {
      const value = normalizeCodeBlockCopyButtonPosition(position);
      persistUserPreferencesFrom({ ...prev, codeBlockCopyButtonPosition: value });
      return { codeBlockCopyButtonPosition: value };
    }),
  setAgentTurnCompletionSound: (sound) =>
    set((prev) => {
      const value = normalizeAgentTurnCompletionSound(sound);
      persistUserPreferencesFrom({ ...prev, agentTurnCompletionSound: value });
      return { agentTurnCompletionSound: value };
    }),
  setAgentTurnCompletionSoundVolume: (volume) =>
    set((prev) => {
      const value = normalizeAgentTurnCompletionSoundVolume(volume);
      persistUserPreferencesFrom({ ...prev, agentTurnCompletionSoundVolume: value });
      return { agentTurnCompletionSoundVolume: value };
    }),
  setAgentTurnCompletionSoundQuietWhenFocused: (quiet) =>
    set((prev) => {
      persistUserPreferencesFrom({ ...prev, agentTurnCompletionSoundQuietWhenFocused: quiet });
      return { agentTurnCompletionSoundQuietWhenFocused: quiet };
    }),
  setChatFontSizePx: (px) =>
    set((prev) => {
      const value = normalizeChatFontSizePx(px);
      // Any manual change permanently locks the large-screen auto-size.
      persistUserPreferencesFrom({ ...prev, chatFontSizePx: value, userOverrodeChatFontSize: true });
      return { chatFontSizePx: value, userOverrodeChatFontSize: true };
    }),
  applyAutoSizeChatFontOnLargeScreenIfNotOverridden: () =>
    set((prev) => {
      if (prev.userOverrodeChatFontSize) return {};
      const isLargeScreen = typeof window !== "undefined"
        && typeof window.matchMedia === "function"
        && window.matchMedia("(min-width: 1600px)").matches;
      // Large screens read better at 16px; normal screens keep the 14px default.
      // This is an auto-size, so it never sets userOverrodeChatFontSize.
      const target = normalizeChatFontSizePx(isLargeScreen ? 16 : DEFAULT_CHAT_FONT_SIZE_PX);
      if (target === prev.chatFontSizePx) return {};
      persistUserPreferencesFrom({ ...prev, chatFontSizePx: target });
      return { chatFontSizePx: target };
    }),
  setChatUserMinimapEnabled: (enabled) =>
    set((prev) => {
      persistUserPreferencesFrom({ ...prev, chatUserMinimapEnabled: enabled });
      return { chatUserMinimapEnabled: enabled };
    }),
  setChatTranscriptDensity: (density) =>
    set((prev) => {
      const value = normalizeChatTranscriptDensity(density);
      persistUserPreferencesFrom({ ...prev, chatTranscriptDensity: value });
      return { chatTranscriptDensity: value };
    }),
  setChatUserBubbleFill: (fill) =>
    set((prev) => {
      const value = normalizeChatUserBubbleFill(fill);
      persistUserPreferencesFrom({ ...prev, chatUserBubbleFill: value });
      return { chatUserBubbleFill: value };
    }),
  setChatChromeTint: (tint) =>
    set((prev) => {
      const value = normalizeChatChromeTint(tint);
      persistUserPreferencesFrom({ ...prev, chatChromeTint: value });
      return { chatChromeTint: value };
    }),
  setChatShellGeometry: (geometry) =>
    set((prev) => {
      const value = normalizeChatShellGeometry(geometry);
      persistUserPreferencesFrom({ ...prev, chatShellGeometry: value });
      return { chatShellGeometry: value };
    }),
  setHarnessPresets: (next) =>
    set((prev) => {
      const resolved = typeof next === "function" ? next(prev.harnessPresets) : next;
      const value = normalizeHarnessPresetList(resolved);
      persistUserPreferencesFrom({ ...prev, harnessPresets: value });
      return { harnessPresets: value };
    }),
  setAppleDevicePreferences: (next) =>
    set((prev) => {
      const appleDevice = normalizeAppleDevicePreferences({ ...prev.appleDevice, ...next });
      persistUserPreferencesFrom({ ...prev, appleDevice });
      return { appleDevice };
    }),
  setAndroidDevicePreferences: (next) =>
    set((prev) => {
      const androidDevice = normalizeAndroidDevicePreferences({ ...prev.androidDevice, ...next });
      persistUserPreferencesFrom({ ...prev, androidDevice });
      return { androidDevice };
    }),
  resetThemeAndChatFontDefaults: () =>
    set((prev) => {
      const nextTheme: ThemeId = "dark";
      const nextFont = DEFAULT_CHAT_FONT_SIZE_PX;
      persistUserPreferencesFrom({
        ...prev,
        theme: nextTheme,
        themeId: DEFAULT_THEME_ID,
        themeFollowsSystem: false,
        chatFontSizePx: nextFont,
        userOverrodeChatFontSize: false,
      });
      return {
        theme: nextTheme,
        themeId: DEFAULT_THEME_ID,
        themeFollowsSystem: false,
        chatFontSizePx: nextFont,
        userOverrodeChatFontSize: false,
      };
    }),
  setTerminalPreferences: (next) =>
    set((prev) => {
      const updated = normalizeTerminalPreferences(
        typeof next === "function"
          ? next(prev.terminalPreferences)
          : { ...prev.terminalPreferences, ...next }
      );
      persistUserPreferencesFrom({ ...prev, terminalPreferences: updated });
      return { terminalPreferences: updated };
    }),
  // Both are re-read on session and chat events. An equal read keeps the
  // current object, so the badges that select it do not render again.
  setTerminalAttention: (terminalAttention) =>
    set((prev) => (sameTerminalAttention(prev.terminalAttention, terminalAttention) ? prev : { terminalAttention })),
  setCtoAttention: (ctoAttention) =>
    set((prev) => (sameCtoAttention(prev.ctoAttention, ctoAttention) ? prev : { ctoAttention })),
  setSmartTooltipsEnabled: (enabled) =>
    set((prev) => {
      persistUserPreferencesFrom({ ...prev, smartTooltipsEnabled: enabled });
      return { smartTooltipsEnabled: enabled };
    }),
  setPromptClipboardCopyEnabled: (enabled) =>
    set((prev) => {
      persistUserPreferencesFrom({ ...prev, promptClipboardCopyEnabled: enabled });
      return { promptClipboardCopyEnabled: enabled };
    }),
  setLaunchPromptClipboardNoticeEnabled: (enabled) =>
    set((prev) => {
      persistUserPreferencesFrom({ ...prev, launchPromptClipboardNoticeEnabled: enabled });
      return { launchPromptClipboardNoticeEnabled: enabled };
    }),
  setDraftsButtonEnabled: (enabled) =>
    set((prev) => {
      persistUserPreferencesFrom({ ...prev, draftsButtonEnabled: enabled });
      return { draftsButtonEnabled: enabled };
    }),
  // The person's pick is counted where it's made (`lib/cloudDefaultTier.ts`), not here: sync calls this too.
  setCloudDefaultTier: (tier) => {
    const next = normalizeCloudDefaultTier(tier);
    if (get().cloudDefaultTier === next) return;
    set((prev) => {
      persistUserPreferencesFrom({ ...prev, cloudDefaultTier: next });
      return { cloudDefaultTier: next };
    });
  },
  setCloudDefaultOs: (os) => {
    const next = normalizeCloudDefaultOs(os);
    if (get().cloudDefaultOs === next) return;
    set((prev) => {
      persistUserPreferencesFrom({ ...prev, cloudDefaultOs: next });
      return { cloudDefaultOs: next };
    });
  },
  setCloudMacStopSeen: (seen) => {
    if (!seen || get().cloudMacStopSeen) return;
    set((prev) => {
      persistUserPreferencesFrom({ ...prev, cloudMacStopSeen: true });
      return { cloudMacStopSeen: true };
    });
  },
  setCloudMacExplainerRead: (read) => {
    if (!read || get().cloudMacExplainerRead) return;
    set((prev) => {
      persistUserPreferencesFrom({ ...prev, cloudMacExplainerRead: true });
      return { cloudMacExplainerRead: true };
    });
  },
  setVoiceInputEnabled: (enabled) =>
    set((prev) => {
      persistUserPreferencesFrom({ ...prev, voiceInputEnabled: enabled });
      return { voiceInputEnabled: enabled };
    }),
  updateStarPill: (next) =>
    set((prev) => {
      const starPill = normalizeStarPillPrefs(next(prev.starPill));
      persistStarPillPrefs(starPill);
      return { starPill };
    }),
  setCodexVoicePreferences: (patch) =>
    set((prev) => {
      const codexVoice = normalizeCodexVoicePreferences({ ...prev.codexVoice, ...patch });
      persistUserPreferencesFrom({ ...prev, codexVoice });
      return { codexVoice };
    }),
  // Ephemeral dictation setters: NO persistUserPreferencesFrom — these describe
  // a live capture session, not a saved preference.
  setDictationPhase: (phase) => set({ dictationPhase: phase }),
  setDictationElapsed: (seconds) => set({ dictationElapsed: seconds }),
  setDictationLevels: (levels) => set({ dictationLevels: levels }),
  resetDictationSession: () =>
    set({
      dictationPhase: "idle",
      dictationElapsed: 0,
      dictationLevels: new Array(DICTATION_WAVEFORM_BARS).fill(0.05),
    }),
  registerDictationTarget: (target) => set({ activeDictationTarget: target }),
  unregisterDictationTarget: (id) =>
    set((prev) =>
      prev.activeDictationTarget?.id === id
        ? { activeDictationTarget: null }
        : prev,
    ),
  // A new tab is the new-project screen, so it also ends Settings-without-a-project.
  openNewTab: () => set((prev) => ({
    isNewTabOpen: true,
    showWelcome: true,
    standaloneSettingsOpen: false,
    ...(supersedeRemoteProjectSwitch(prev, "home") ?? {}),
  })),
  cancelNewTab: () => {
    const hasProject = get().project != null;
    set({ isNewTabOpen: false, showWelcome: !hasProject });
  },
  openAdeCloudProject: async (requested, options) => {
    // The repository's DAEX Cloud tab when one is open, under whichever id it has.
    const project = openAdeCloudTabFor(get().openRemoteProjectTabs, requested);
    const binding = adeCloudBinding(project);
    if (options?.activate === false) {
      set((prev) => (prev.openRemoteProjectTabs.some((entry) => entry.key === binding.key)
        ? {}
        : { openRemoteProjectTabs: [...prev.openRemoteProjectTabs, binding] }));
      return;
    }
    await get().switchRemoteProject(binding.targetId, binding.projectId, { adeCloudProject: project });
  },
  setStandaloneSettingsOpen: (standaloneSettingsOpen) => set({ standaloneSettingsOpen }),
  setBotsTabOpen: (open) => set({ botsTabOpen: open, personalChatsTabOpen: open }),
  closeBotsTab: () => set({ botsTabOpen: false, personalChatsTabOpen: false }),
  setPersonalChatsTabOpen: (open) => set({ botsTabOpen: open, personalChatsTabOpen: open }),
  closePersonalChatsTab: () => set({ botsTabOpen: false, personalChatsTabOpen: false }),
  setBrowserTabOpen: (browserTabOpen) => {
    if (browserTabOpen && !get().browserTabOpen) captureHomeTabOpened("browser");
    set({ browserTabOpen });
  },
  setMusicTabOpen: (musicTabOpen) => {
    if (musicTabOpen && !get().musicTabOpen) captureHomeTabOpened("music");
    set({ musicTabOpen });
  },
  setBrowserDock: (patch) => set((prev) => ({ browserDock: { ...prev.browserDock, ...patch } })),
  getWorkViewState: (projectRoot) => {
    const key = resolveProjectStateKey(get(), projectRoot);
    if (!key) return createDefaultWorkProjectViewState();
    return get().workViewByProject[key] ?? createDefaultWorkProjectViewState();
  },
  setWorkViewState: (projectRoot, next) => {
    const key = resolveProjectStateKey(get(), projectRoot);
    if (!key) return;
    set((prev) => {
      const current = prev.workViewByProject[key] ?? createDefaultWorkProjectViewState();
      const updated =
        typeof next === "function"
          ? next(current)
          : {
              ...current,
              ...next,
            };
      // Callers write on every sessions refresh whether or not anything moved;
      // a new object for the same values re-rendered every subscriber (the
      // whole chat pane) about once a second at idle.
      if (prev.workViewByProject[key] && shallow(current, updated)) return prev;
      const nextWorkViews = {
        ...prev.workViewByProject,
        [key]: updated,
      };
      debouncedPersistWorkViewState({ upsertProjects: { [key]: updated } });
      return {
        workViewByProject: nextWorkViews,
      };
    });
  },
  getLaneWorkViewState: (projectRoot, laneId) => {
    const projectKey = resolveProjectStateKey(get(), projectRoot);
    const key = normalizeLaneWorkScopeKey(projectKey, laneId);
    if (!key) return createDefaultWorkProjectViewState();
    return get().laneWorkViewByScope[key] ?? createDefaultWorkProjectViewState();
  },
  setLaneWorkViewState: (projectRoot, laneId, next) => {
    const projectKey = resolveProjectStateKey(get(), projectRoot);
    const key = normalizeLaneWorkScopeKey(projectKey, laneId);
    if (!key) return;
    set((prev) => {
      const current = prev.laneWorkViewByScope[key] ?? createDefaultWorkProjectViewState();
      const updated =
        typeof next === "function"
          ? next(current)
          : {
              ...current,
              ...next,
            };
      if (prev.laneWorkViewByScope[key] && shallow(current, updated)) return prev;
      const nextLaneWorkViews = {
        ...prev.laneWorkViewByScope,
        [key]: updated,
      };
      debouncedPersistWorkViewState({ upsertLaneScopes: { [key]: updated } });
      return {
        laneWorkViewByScope: nextLaneWorkViews,
      };
    });
  },
  setDraftLaunchJobs: (scopeKey, next) => {
    const key = typeof scopeKey === "string" ? scopeKey.trim() : "";
    if (!key) return;
    set((prev) => {
      const current = prev.draftLaunchJobsByScope[key] ?? [];
      const updated = typeof next === "function" ? next(current) : next;
      const nextJobs = Array.isArray(updated) ? updated : [];
      const nextByScope = { ...prev.draftLaunchJobsByScope };
      if (nextJobs.length > 0) {
        nextByScope[key] = nextJobs;
      } else {
        delete nextByScope[key];
      }
      return { draftLaunchJobsByScope: nextByScope };
    });
  },
  setHandoffLaunchJobs: (scopeKey, next) => {
    const key = typeof scopeKey === "string" ? scopeKey.trim() : "";
    if (!key) return;
    set((prev) => {
      const current = prev.handoffLaunchJobsByScope[key] ?? [];
      const updated = typeof next === "function" ? next(current) : next;
      const nextJobs = Array.isArray(updated) ? updated : [];
      const nextByScope = { ...prev.handoffLaunchJobsByScope };
      if (nextJobs.length > 0) {
        nextByScope[key] = nextJobs;
      } else {
        delete nextByScope[key];
      }
      return { handoffLaunchJobsByScope: nextByScope };
    });
  },

  refreshProject: async () => {
    const project = await window.ade.app.getProject();
    get().setProject(project);
    set({ projectHydrated: true });
  },

  refreshLanes: async (options) => {
    const request = normalizeLaneRefreshRequest(options);
    const runRefresh = async (currentRequest: LaneRefreshRequest) => {
      const requestedProjectKey = normalizeProjectKey(selectActiveProjectStateKey(get()));
      // The tab's lane list is the list of the copy the tab shows: the read
      // names that copy, the one the refresh was requested for.
      const requestedPin = get().projectBinding ?? null;
      // Another machine's lane list is account data: the account this read
      // started under is the only one its answer may be shown or saved for.
      const readAccount = accountReadStamp();
      activeLaneRefreshAccount = readAccount;
      activeLaneRefreshProjectKey = requestedProjectKey;
      const token = ++laneRefreshVersion;
      activeLaneRefreshToken = token;
      const previousLanesById = new Map(get().lanes.map((lane) => [lane.id, lane] as const));
      const previousSnapshotsById = new Map(get().laneSnapshots.map((snapshot) => [snapshot.lane.id, snapshot] as const));
      const snapshotArgs = {
        includeArchived: false,
        includeStatus: currentRequest.includeStatus,
        includeConflictStatus: currentRequest.includeConflictStatus,
      };
      const rawLaneSnapshots = currentRequest.includeSnapshots
        ? await listLaneSnapshotsCoalesced(snapshotArgs, { projectRoot: requestedProjectKey, pin: requestedPin })
        : null;
      const laneSnapshots = rawLaneSnapshots?.map((snapshot) => {
        if (currentRequest.includeStatus) return snapshot;
        const lane = withPreservedLaneStatus(snapshot.lane, previousLanesById, previousSnapshotsById);
        return lane === snapshot.lane ? snapshot : { ...snapshot, lane };
      }) ?? null;
      const rawLanes = laneSnapshots != null
        ? laneSnapshots.map((snapshot) => snapshot.lane)
        : await listLanesCoalesced({
            includeArchived: false,
            includeStatus: currentRequest.includeStatus,
          }, { projectRoot: requestedProjectKey, pin: requestedPin });
      const lanes = laneSnapshots != null || currentRequest.includeStatus
        ? rawLanes
        : rawLanes.map((lane) => withPreservedLaneStatus(lane, previousLanesById, previousSnapshotsById));
      // A status-less read of a lane this store has no status for returns the
      // brain's 0/0 placeholder, which is no measurement at all.
      const statusUnknownForSomeLane = !currentRequest.includeStatus
        && rawLanes.some((lane) => !previousLanesById.has(lane.id) && !previousSnapshotsById.has(lane.id));
      // Discard stale response: a newer refresh was issued while this one was in-flight
      if (token !== laneRefreshVersion) {
        return;
      }
      const projectKey = normalizeProjectKey(selectActiveProjectStateKey(get()));
      if (projectKey !== requestedProjectKey) {
        return;
      }
      // Another account (or none) signed in while it was on its way.
      if (!isReadStillOwned(requestedProjectKey, readAccount)) {
        return;
      }
      // The project opens again: its refusal banner, if it had one, goes.
      if (get().projectTransitionError?.refusedProjectKey === projectKey) {
        set({ projectTransitionError: null });
      }
      const selected = get().selectedLaneId;
      const nextSelected = selected && lanes.some((l) => l.id === selected) ? selected : lanes[0]?.id ?? null;
      set((prev) => {
        const allowed = new Set(lanes.map((lane) => lane.id));
        const nextTabs: Record<string, LaneInspectorTab> = {};
        // An empty lane list is the normal first tick after a project switch or
        // a remote reconnect, not proof that every lane was deleted. Pruning on
        // it wiped every per-lane view state for the project — permanently,
        // because the deletion was flushed to storage immediately. Only prune
        // against a list that actually enumerates lanes.
        const canPruneLaneScopes = Boolean(projectKey) && lanes.length > 0;
        const nextLaneWorkViews: Record<string, WorkProjectViewState> = canPruneLaneScopes
          ? {}
          : prev.laneWorkViewByScope;
        const removedLaneScopeKeys: string[] = [];
        for (const [laneId, tab] of Object.entries(prev.laneInspectorTabs)) {
          if (allowed.has(laneId)) nextTabs[laneId] = tab as LaneInspectorTab;
        }
        if (canPruneLaneScopes) {
          for (const [scopeKey, viewState] of Object.entries(prev.laneWorkViewByScope)) {
            // Never touch another project's scopes: this store's copy of them is
            // whatever it happened to inherit when the surface was created.
            if (!laneScopeBelongsToProject(scopeKey, projectKey)) {
              nextLaneWorkViews[scopeKey] = viewState;
              continue;
            }
            const laneId = scopeKey.slice(projectKey.length + 2);
            if (allowed.has(laneId)) {
              nextLaneWorkViews[scopeKey] = viewState;
            } else {
              removedLaneScopeKeys.push(scopeKey);
            }
          }
        }
        // Every read builds new objects. Keep the previous object of each lane
        // and snapshot whose contents did not change, and the previous list
        // when nothing changed, so readers of `lanes` (and per-lane selectors)
        // do not render again for an equal list.
        const nextLanes = reconcileRowsById(prev.lanes, lanes);
        const lanesById = new Map(nextLanes.map((lane) => [lane.id, lane] as const));
        const reconciledSnapshots = reconcileRowsByKey(
          prev.laneSnapshots,
          laneSnapshots ?? prev.laneSnapshots.filter((snapshot) => allowed.has(snapshot.lane.id)),
          laneSnapshotKey,
        );
        // Each snapshot carries the same lane object as `lanes`.
        let snapshotLaneMoved = false;
        const snapshotsWithLanes = reconciledSnapshots.map((snapshot) => {
          const nextLane = lanesById.get(snapshot.lane.id);
          if (!nextLane || nextLane === snapshot.lane) return snapshot;
          snapshotLaneMoved = true;
          return { ...snapshot, lane: nextLane };
        });
        const nextSnapshots: LaneListSnapshot[] = snapshotLaneMoved ? snapshotsWithLanes : reconciledSnapshots;
        if (removedLaneScopeKeys.length > 0) {
          persistWorkViewState({ deleteLaneScopeKeys: removedLaneScopeKeys });
        }
        // Both are subsets of the previous record: an equal size means equal.
        const keptTabs = Object.keys(nextTabs).length === Object.keys(prev.laneInspectorTabs).length
          ? prev.laneInspectorTabs
          : nextTabs;
        const keptLaneWorkViews = removedLaneScopeKeys.length === 0 ? prev.laneWorkViewByScope : nextLaneWorkViews;
        // Cache the lane list per project root so the next switch back to this
        // project can apply lanes immediately (no flicker, no chat unmount).
        const activeProjectKey = selectActiveProjectStateKey(get());
        const cachedEntry = activeProjectKey ? prev.laneCacheByProject[activeProjectKey] : undefined;
        // The entry carries the account this read was made under: a new stamp
        // (another account's first read) rewrites it even for the same list.
        const nextLaneCache = activeProjectKey
          && !(
            cachedEntry?.lanes === nextLanes
            && cachedEntry.laneSnapshots === nextSnapshots
            && sameReadStamp(cachedEntry.readFor, readAccount)
          )
          ? {
              ...prev.laneCacheByProject,
              [activeProjectKey]: { lanes: nextLanes, laneSnapshots: nextSnapshots, readFor: readAccount },
            }
          : prev.laneCacheByProject;
        persistLaneCacheIfChanged(activeProjectKey, nextLanes, readAccount);
        const nextLaneStatusStale = currentRequest.includeStatus
          ? false
          : prev.laneStatusStale || statusUnknownForSomeLane || laneStatusAgeMs(requestedProjectKey) >= LANE_STATUS_MAX_AGE_MS;
        // Nothing changed: skip the write, so no subscriber runs at all.
        if (
          nextLanes === prev.lanes
          && nextSnapshots === prev.laneSnapshots
          && !prev.lanesLoading
          && prev.lanesLoadError === null
          && nextLaneStatusStale === prev.laneStatusStale
          && nextSelected === prev.selectedLaneId
          && keptTabs === prev.laneInspectorTabs
          && keptLaneWorkViews === prev.laneWorkViewByScope
          && nextLaneCache === prev.laneCacheByProject
        ) {
          return prev;
        }
        return {
          laneSnapshots: nextSnapshots,
          lanes: nextLanes,
          lanesLoading: false,
          lanesLoadError: null,
          // A measured read replaces the numbers and their flag together. A
          // status-less one only carries numbers forward: they stay as fresh
          // as they were, unless they have aged out or a lane arrived with
          // only the brain's 0/0 placeholder.
          laneStatusStale: nextLaneStatusStale,
          selectedLaneId: nextSelected,
          laneInspectorTabs: keptTabs,
          laneWorkViewByScope: keptLaneWorkViews,
          laneCacheByProject: nextLaneCache,
        };
      });
      if (currentRequest.includeStatus) {
        laneStatusReadAt.set(requestedProjectKey, Date.now());
      } else {
        // This read carried the previous status forward (or the brain's 0/0
        // placeholder when there was none). Measure it unless that was recent.
        scheduleLaneStatusRead(statusUnknownForSomeLane ? 0 : LANE_STATUS_MAX_AGE_MS);
      }
    };

    // Only show a loading spinner when there's nothing to display. If we
    // already have cached lanes (stale-while-revalidate after a project
    // switch), keep `lanesLoading: false` so the chat pane + lane list stay
    // visually stable while we refresh silently in the background.
    // A retry after a failed first read keeps the reason on screen. A spinner
    // there would hide it for as long as each attempt takes, and a machine
    // that never answers would look like a load that never ends.
    if (get().lanes.length === 0) {
      const failed = get().lanesLoadError;
      const retryOfFailedRead = failed != null
        && failed.projectKey === normalizeProjectKey(selectActiveProjectStateKey(get()));
      // Also clears a flag that a reopen of the same project set.
      set({ lanesLoading: !retryOfFailedRead });
    }

    if (laneRefreshInFlight) {
      const activeRequest = activeLaneRefreshRequest;
      const activeProjectKey = activeLaneRefreshProjectKey;
      const requestProjectKey = normalizeProjectKey(selectActiveProjectStateKey(get()));
      // A read started under the last account answers nothing now (it is
      // dropped when it lands): a request after an account change queues a
      // read of its own instead of joining it.
      const activeAccount = activeLaneRefreshAccount;
      const activeSatisfies =
        options?.fresh !== true
        && activeRequest != null
        && activeProjectKey === requestProjectKey
        && activeAccount != null
        && isReadStillOwned(activeProjectKey, activeAccount)
        && (activeRequest.includeStatus || !request.includeStatus)
        && (activeRequest.includeSnapshots || !request.includeSnapshots)
        && (activeRequest.includeConflictStatus || !request.includeConflictStatus);
      if (!activeSatisfies) {
        pendingLaneRefreshRequest = pendingLaneRefreshRequest
          ? mergeLaneRefreshRequests(pendingLaneRefreshRequest, request)
          : request;
      }
      await laneRefreshInFlight;
      return;
    }

    laneRefreshInFlight = (async () => {
      let nextRequest: LaneRefreshRequest | null = request;
      // A failed read whose status or snapshots no later read in this run
      // supplied: the run still fails for its callers.
      let unansweredFailure: { error: unknown; request: LaneRefreshRequest } | null = null;
      while (nextRequest) {
        activeLaneRefreshRequest = nextRequest;
        pendingLaneRefreshRequest = null;
        try {
          await runRefresh(nextRequest);
          if (
            unansweredFailure
            && (nextRequest.includeStatus || !unansweredFailure.request.includeStatus)
            && (nextRequest.includeSnapshots || !unansweredFailure.request.includeSnapshots)
            && (nextRequest.includeConflictStatus || !unansweredFailure.request.includeConflictStatus)
          ) {
            unansweredFailure = null;
          }
        } catch (error) {
          // Shown where the empty list would read "No lanes yet". Only this
          // project's newest read may say so: the same rule as a success.
          const projectKey = normalizeProjectKey(selectActiveProjectStateKey(get()));
          const newestForThisProject = activeLaneRefreshToken === laneRefreshVersion && projectKey === activeLaneRefreshProjectKey;
          // The project open in this window was refused after it opened (the
          // brain froze on its folder and restarted): the lane read is the one
          // project call every reconnect makes, so it raises the same banner an
          // open would, once, without replacing another notice.
          if (newestForThisProject && projectKey && parseCodedErrorMessage(error).code === PROJECT_FOLDER_TOO_SLOW_CODE) {
            const state = get();
            if (!state.projectTransition && !state.projectTransitionError) {
              const localRoot = state.projectBinding?.kind === "remote" ? null : state.project?.rootPath ?? null;
              set({
                projectTransitionError: {
                  ...formatProjectTransitionError("opening", error),
                  refusedProjectKey: projectKey,
                  // Try again clears the refusal through this computer's
                  // brain, so it is offered only for a project on this
                  // computer; a project on another machine shows the message.
                  ...(localRoot ? { retryRootPath: localRoot } : {}),
                },
              });
            }
          }
          if (newestForThisProject && get().lanes.length === 0) {
            set({
              lanesLoadError: {
                projectKey,
                message: error instanceof Error && error.message.trim() ? error.message.trim() : "Couldn't read this project's lanes.",
              },
            });
          }
          // A read queued behind this one (a lane lifecycle event's fresh
          // read) still runs: its lanes may be what this one could not see.
          // The run ends with the last read's outcome.
          if (pendingLaneRefreshRequest) {
            unansweredFailure = { error, request: nextRequest };
            nextRequest = pendingLaneRefreshRequest;
            continue;
          }
          throw error;
        }
        nextRequest = pendingLaneRefreshRequest;
      }
      if (unansweredFailure) throw unansweredFailure.error;
    })().finally(() => {
      laneRefreshInFlight = null;
      activeLaneRefreshProjectKey = null;
      activeLaneRefreshRequest = null;
      pendingLaneRefreshRequest = null;
      // Only when it is on: an unconditional write notifies every subscriber
      // of a refresh that changed nothing.
      if (get().lanesLoading) set({ lanesLoading: false });
    });

    await laneRefreshInFlight;
  },

  requestLaneStatusRead: (options) => {
    scheduleLaneStatusRead(Math.max(0, options?.maxAgeMs ?? LANE_STATUS_MAX_AGE_MS));
  },

  refreshProviderMode: async () => {
    const projectRoot = selectActiveProjectRoot(get());
    // The provider mode of the copy the tab shows. A tab on ADE Cloud has no
    // computer to ask: its machine reads would only be refused.
    const pin = get().projectBinding ?? null;
    if (isAdeCloudBinding(pin)) return;
    const [snapshot, aiStatus] = await Promise.all([
      // With no project open there is no project config to read: the mode
      // then follows the configured providers alone. A copy that can't
      // answer reads as no config, like the AI status beside it.
      projectRoot && pin ? getProjectConfigCached({ projectRoot, pin }).catch(() => null) : Promise.resolve(null),
      getAiStatusCached({ projectRoot }).catch(() => null),
    ]);
    const configMode = snapshot?.effective.providerMode ?? "guest";
    // Auto-elevate to subscription if any AI provider is configured
    const hasProvider = hasConfiguredAiProvider(aiStatus);
    set({ providerMode: configMode === "subscription" || hasProvider ? "subscription" : "guest" });
  },

  refreshKeybindings: async () => {
    // Shortcuts are this computer's (`lib/keybindingStore.ts`), the same for
    // every project. The project read only runs once, to carry over overrides
    // saved in a project's database before shortcuts moved here.
    set({ keybindings: readKeybindingsSnapshot() });
    const projectRoot = selectActiveProjectRoot(get());
    // The old overrides live in the database of the copy the tab shows (none on ADE Cloud).
    const pin = get().projectBinding ?? null;
    if (pin && !isAdeCloudBinding(pin)) await migrateProjectKeybindingsOnce(() => getKeybindingsCoalesced({ projectRoot, pin }));
    set({ keybindings: readKeybindingsSnapshot() });
  },

  dismissMissingAiBanner: (projectRoot) => {
    const key = normalizeProjectKey(projectRoot);
    if (!key) return;
    set((prev) => ({
      dismissedMissingAiBannerRoots: { ...prev.dismissedMissingAiBannerRoots, [key]: true },
    }));
  },
  dismissGithubBanner: (projectRoot) => {
    const key = normalizeProjectKey(projectRoot);
    if (!key) return;
    set((prev) => ({
      dismissedGithubBannerRoots: { ...prev.dismissedGithubBannerRoots, [key]: true },
    }));
  },
  openRepo: async () => {
    // Invalidate in-flight lane refreshes before the async open so stale
    // responses from the previous project are discarded immediately. The
    // "opening" transition is shown up front (it covers the native picker, as
    // before) and cleared on any early exit below.
    ++laneRefreshVersion;
    set({
      projectTransition: {
        kind: "opening",
        rootPath: null,
        startedAtMs: Date.now(),
      },
      projectTransitionError: null,
      // The binding stays on the open project: a cancelled pick, the worktree
      // prompt or a failed open leave it as it was, and openPickedRepo
      // replaces it together with the project.
    });
    let picked: string | null = null;
    try {
      // Pick the target folder first (native picker, no bind yet) so the
      // worktree gate can run before we bind — the OS "Open repository" dialog
      // must behave like the in-app open flows. chooseDirectory uses the same
      // showOpenDialog(["openDirectory"]) as the fused openRepo picker; passing
      // the matching title keeps it visually identical.
      picked = await window.ade.project.chooseDirectory({ title: "Open repository" });
      if (!picked) {
        set({ projectTransition: null, lanesLoading: false });
        return null;
      }

      // Worktree gate (mirrors switchProjectToPath): if the picked folder is an
      // external linked worktree whose owning repo resolves, surface the
      // WorktreeOpenDialog instead of opening it as a standalone project, and
      // defer the open until the user chooses. inspectPath resolves the worktree
      // root even from a nested subfolder, and any failure falls through to a
      // normal open so the gate can never break project opening.
      if (!get().openProjectTabRoots.includes(picked)) {
        try {
          const inspection = await window.ade.project.inspectPath(picked);
          if (inspection.kind === "linked-worktree" && inspection.parent !== null) {
            set({
              projectTransition: null,
              lanesLoading: false,
              worktreeOpenPrompt: { inspection },
            });
            return null;
          }
        } catch {
          // Ignore — proceed with the normal open below.
        }
      }

      return await openPickedRepo(picked, {});
    } catch (error) {
      set({
        projectTransition: null,
        lanesLoading: false,
        ...transitionFailureState("opening", error, picked),
      });
      throw error;
    }
  },

  switchProjectToPath: async (
    rootPath: string,
    opts?: { skipWorktreeGate?: boolean; carryWorkView?: boolean; showCachedView?: boolean },
  ) => {
    // Worktree gate: when opening a path that is NOT already a warm tab, inspect
    // it first. If it's an external linked worktree whose owning repo resolves,
    // surface the WorktreeOpenDialog instead of silently creating a standalone
    // project — and defer the open until the user chooses. Runs before any state
    // mutation so an early return leaves no dangling "switching" transition.
    // Warm-tab switches (rootPath already in openProjectTabRoots) bypass the gate
    // entirely. inspectPath failures fall through to the normal open — the gate
    // must never break project opening.
    if (!opts?.skipWorktreeGate && !get().openProjectTabRoots.includes(rootPath)) {
      try {
        const inspection = await window.ade.project.inspectPath(rootPath);
        if (inspection.kind === "linked-worktree" && inspection.parent !== null) {
          set({ worktreeOpenPrompt: { inspection } });
          return;
        }
      } catch {
        // Ignore — proceed with the normal open below.
      }
    }
    // Invalidate in-flight lane refreshes before the async switch so stale
    // responses from the previous project are discarded immediately.
    ++laneRefreshVersion;
    const frontSwitch = ++frontSwitchGeneration;
    // A press here replaces a remote open still on its way (a warm remote tab
    // whose open runs behind its view): that open no longer owns the front.
    const supersededRemote = supersedeRemoteProjectSwitch(get(), "switch");
    if (supersededRemote) set(supersededRemote);
    // The copy the tab leaves: a move to this computer's copy of the same
    // repository (a Disconnect of the tab's computer) keeps the open chat,
    // tabs and grid, as a move to a remote copy does.
    const outgoingBinding = get().projectBinding;
    // Stash the OUTGOING project's lane/session selection so switching back
    // restores it instead of falling through to "first lane".
    const outgoingProjectKey = selectActiveProjectStateKey(get());
    const outgoingSelection = {
      laneId: get().selectedLaneId,
      sessionId: get().focusedSessionId,
    };
    const cachedProject = get().projectInfoByRoot[rootPath] ?? null;
    const isWarmTabSwitch =
      cachedProject != null && get().openProjectTabRoots.includes(rootPath);
    if (isWarmTabSwitch && cachedProject) {
      get().setProject(cachedProject, { replaceBinding: true });
      if (opts?.carryWorkView) carryWorkViewToCopy(outgoingBinding, localBindingForCarry(get().projectBinding, cachedProject));
    }
    // A launch restoring its front tab, with nothing on screen yet: the
    // folder's Work view shows now, from its saved info and lane cache, and
    // the open below replaces it with what the brain reports. The open is
    // started in this same task, before any effect of the view can run, so
    // main has the folder authorized for this window (as an open in flight)
    // before the view's first pinned call reaches it; those calls wait in the
    // runtime pool for the brain. With no saved info this is a normal cold
    // switch.
    const cachedViewProject =
      opts?.showCachedView && !isWarmTabSwitch && !get().project && !get().projectTransition
        ? readKnownProjectInfo(rootPath)
        : null;
    const showsCachedView = cachedViewProject != null;
    if (cachedViewProject) {
      get().setProject(cachedViewProject, { replaceBinding: true });
    }
    const cachedWarmLanes =
      cachedProject != null ? get().laneCacheByProject[cachedProject.rootPath] : undefined;
    const restoredWarmSelection =
      cachedProject != null
        ? get().laneSelectionByProject[cachedProject.rootPath] ?? { laneId: null, sessionId: null }
        : { laneId: null, sessionId: null };
    set({
      projectTransition: isWarmTabSwitch || showsCachedView
        ? null
        : {
            kind: "switching",
            rootPath,
            startedAtMs: Date.now(),
          },
      projectTransitionError: null,
      // `setProject` above already restored the lanes and their selection.
      ...(cachedViewProject
        ? {
            cachedProjectViewRoot: cachedViewProject.rootPath,
            projectHydrated: true,
            showWelcome: false,
            isNewTabOpen: false,
            standaloneSettingsOpen: false,
            keybindings: readKeybindingsSnapshot(),
          }
        : {}),
      // A cold switch keeps the open project's binding until the new project
      // replaces both together: nulling it here left the old project (perhaps
      // one on another machine) reading as local, and a failure kept it so.
      ...(isWarmTabSwitch
        ? {
            projectHydrated: true,
            showWelcome: false,
            isNewTabOpen: false,
            standaloneSettingsOpen: false,
            laneSnapshots: cachedWarmLanes?.laneSnapshots ?? [],
            lanes: cachedWarmLanes?.lanes ?? [],
            // Status measured under the freshness window is current: no read
            // follows to clear the flag, so it must not be set.
            laneStatusStale: cachedWarmLanes
              ? laneStatusAgeMs(normalizeProjectKey(cachedProject.rootPath)) >= LANE_STATUS_MAX_AGE_MS
              : true,
            lanesLoading: !cachedWarmLanes,
            laneDeleteProgressByLaneId: {},
            selectedLaneId: restoredWarmSelection.laneId,
            focusedSessionId: restoredWarmSelection.sessionId,
            laneInspectorTabs: {},
            keybindings: readKeybindingsSnapshot(),
            terminalAttention: EMPTY_TERMINAL_ATTENTION,
            ctoAttention: EMPTY_CTO_ATTENTION,
          }
        : {}),
      ...(outgoingProjectKey
        ? {
            laneSelectionByProject: {
              ...get().laneSelectionByProject,
              [outgoingProjectKey]: outgoingSelection,
            },
          }
        : {}),
    });
    try {
      const project = await window.ade.project.switchToPath(rootPath);
      if (showsCachedView && get().project?.rootPath !== rootPath) {
        // The user moved to another project (or a remote copy) while the saved
        // view's open ran. That move owns the window now; the open only
        // refreshes what this computer knows about the folder.
        get().rememberProjectInfo(project);
        return;
      }
      if (frontSwitch !== frontSwitchGeneration) {
        // A later press owns the front (rapid presses across tabs): this
        // answer only refreshes what this computer knows about the folder.
        get().rememberProjectInfo(project);
        return;
      }
      get().setProject(project, { replaceBinding: true });
      warnIfTemporaryProjectFolder(project.rootPath);
      if (opts?.carryWorkView) carryWorkViewToCopy(outgoingBinding, localBindingForCarry(get().projectBinding, project));
      const restoredSelection =
        get().laneSelectionByProject[project.rootPath] ?? { laneId: null, sessionId: null };
      // Stale-while-revalidate: if we have cached lanes for the destination
      // project, apply them IMMEDIATELY so the chat pane and terminal stay
      // mounted across the switch (their `lockSessionId` keeps the agent
      // runtime attached). Then refreshLanes runs in the background and
      // replaces the cache when fresh data arrives.
      const cachedLanes = get().laneCacheByProject[project.rootPath];
      // Banner-dismiss pruning happens in the second `set` call below, after recents are fetched,
      // so we can retain dismissals for the active project + all recent projects in one pass.
      // The cached view hands over in place: its lanes, selection and draft
      // stay, the lane read below replaces the lanes, and a Home or another
      // switch the user started during the open keeps its own state.
      set(showsCachedView
        ? {
            projectHydrated: true,
            ...(get().cachedProjectViewRoot === rootPath ? { cachedProjectViewRoot: null } : {}),
          }
        : isWarmTabSwitch
        ? {
            projectTransition: null,
            projectTransitionError: null,
            projectHydrated: true,
            showWelcome: false,
            isNewTabOpen: false,
            standaloneSettingsOpen: false,
          }
        : {
            projectHydrated: true,
            showWelcome: false,
            projectTransition: null,
            projectTransitionError: null,
            isNewTabOpen: false,
            standaloneSettingsOpen: false,
            laneSnapshots: cachedLanes?.laneSnapshots ?? [],
            lanes: cachedLanes?.lanes ?? [],
            laneStatusStale: true,
            lanesLoading: !cachedLanes,
            laneDeleteProgressByLaneId: {},
            selectedLaneId: restoredSelection.laneId,
            focusedSessionId: restoredSelection.sessionId,
            laneInspectorTabs: {},
            keybindings: readKeybindingsSnapshot(),
            terminalAttention: EMPTY_TERMINAL_ATTENTION,
            ctoAttention: EMPTY_CTO_ATTENTION,
          });
      // The AI and config caches are keyed per copy, so a tab already open
      // reads its own entries; only an open of a tab that was not open starts
      // them over.
      if (!isWarmTabSwitch) {
        invalidateAiDiscoveryCache(rootPath, { force: false });
        invalidateProjectConfigCache(rootPath);
      }
      // A switch back within seconds of the last one repeats no lane read.
      if (!isWarmTabSwitch || takeWarmSwitchRead(normalizeProjectKey(project.rootPath))) {
        void Promise.allSettled([
          get().refreshLanes({ includeStatus: false }),
          get().refreshKeybindings()
        ]);
      }
      scheduleProjectHydration();

      const hasProjectScopedStateToPrune =
        Object.keys(get().workViewByProject).length > 1 ||
        Object.keys(get().laneWorkViewByScope).length > 0 ||
        Object.keys(get().laneSelectionByProject).length > 1 ||
        Object.keys(get().laneCacheByProject).length > 1 ||
        Object.keys(get().sessionsCacheByProject).length > 1 ||
        Object.keys(get().dismissedMissingAiBannerRoots).length > 1 ||
        Object.keys(get().dismissedGithubBannerRoots).length > 1;
      if (!hasProjectScopedStateToPrune) return;

      window.setTimeout(() => {
        void window.ade.project.listRecent().then((recentRows: RecentProjectSummary[]) => {
          // Remote recents must contribute their *binding* key, not their root
          // path — retention below protects open remote tabs by binding key, so
          // keying recents by path let a closed-but-recent remote project lose
          // its warm lane cache on the next project switch.
          const recentRoots = new Set(recentRows.map(recentProjectStateKey));
          const activeProjectKey = selectActiveProjectStateKey(get());
          const openProjectRoots = new Set(get().openProjectTabRoots);
          const openRemoteProjectKeys = new Set(
            get().openRemoteProjectTabs.map((binding) => binding.key),
          );
          const retainedRootSet = new Set<string>();
          for (const root of [
            activeProjectKey,
            ...recentRoots,
            ...openProjectRoots,
            ...openRemoteProjectKeys,
          ]) {
            const key = normalizeProjectKey(root);
            if (key) retainedRootSet.add(key);
          }
          const retainedRoots = Array.from(retainedRootSet);
          // An empty recents list means the IPC hiccuped, not that the user has
          // no projects. GCing against it would drop every project's view state.
          if (recentRows.length === 0 && retainedRootSet.size <= 1) return;
          set((prev) => {
            const nextWorkViews: Record<string, WorkProjectViewState> = {};
            const nextLaneWorkViews: Record<string, WorkProjectViewState> = {};
            const nextLaneSelections: Record<string, { laneId: string | null; sessionId: string | null }> = {};
            const nextLaneCache: Record<string, WarmLaneCache> = {};
            const nextSessionsCache: Record<string, TerminalSessionSummary[]> = {};
            // Delete-only: this store's map is authoritative for what it *has*,
            // never for what another surface may have written since.
            const droppedProjectKeys: string[] = [];
            for (const [key, value] of Object.entries(prev.workViewByProject)) {
              if (retainedRootSet.has(key)) nextWorkViews[key] = value;
              else droppedProjectKeys.push(key);
            }
            for (const [scopeKey, value] of Object.entries(prev.laneWorkViewByScope)) {
              const projectKey = scopeKey.split("::")[0];
              if (retainedRootSet.has(projectKey)) nextLaneWorkViews[scopeKey] = value;
            }
            for (const [key, value] of Object.entries(prev.laneSelectionByProject)) {
              if (retainedRootSet.has(key)) nextLaneSelections[key] = value;
            }
            for (const [key, value] of Object.entries(prev.laneCacheByProject)) {
              if (retainedRootSet.has(key)) nextLaneCache[key] = value;
              else removePersistedLaneCache(key);
            }
            for (const [key, value] of Object.entries(prev.sessionsCacheByProject)) {
              if (retainedRootSet.has(key)) nextSessionsCache[key] = value;
            }
            if (droppedProjectKeys.length > 0) {
              persistWorkViewState({ deleteProjectKeys: droppedProjectKeys });
            }
            return {
              workViewByProject: nextWorkViews,
              laneWorkViewByScope: nextLaneWorkViews,
              laneSelectionByProject: nextLaneSelections,
              laneCacheByProject: nextLaneCache,
              sessionsCacheByProject: nextSessionsCache,
              dismissedMissingAiBannerRoots: pickDismissMapForRoots(prev.dismissedMissingAiBannerRoots, retainedRoots),
              dismissedGithubBannerRoots: pickDismissMapForRoots(prev.dismissedGithubBannerRoots, retainedRoots),
            };
          });
        }).catch(() => {});
      }, 750);
    } catch (error) {
      // A later press owns the front: this failure changes nothing on screen.
      // The marker of this open's own saved view still goes (nothing else
      // clears it); the caller still gets the rejection.
      if (frontSwitch !== frontSwitchGeneration) {
        if (get().cachedProjectViewRoot === rootPath) set({ cachedProjectViewRoot: null });
        throw error;
      }
      const failure = transitionFailureState("switching", error, rootPath);
      const projectTransitionError = failure.projectTransitionError;
      if (showsCachedView) {
        // The folder did not open, so its saved view goes: the window is where
        // a cold switch that failed leaves it, on Home with the error. A
        // project the user moved to during the open stays.
        if (get().cachedProjectViewRoot === rootPath) set({ cachedProjectViewRoot: null });
        if (get().project?.rootPath === rootPath) {
          get().setProject(null);
          set({ showWelcome: true });
        }
      }
      set({
        // A cached view started no transition; one in flight now is a later switch's.
        ...(showsCachedView ? {} : { projectTransition: null }),
        lanesLoading: false,
        ...failure,
        projectTransitionError: !projectTransitionError
          ? null
          : projectTransitionError.code
            ? { ...projectTransitionError, rootPath }
            : { ...projectTransitionError, retryRootPath: rootPath },
      });
      throw error;
    }
  },

  switchRemoteProject: async (targetId: string, projectId: string, options) => {
    const switchGeneration = ++remoteProjectSwitchGeneration;
    ++frontSwitchGeneration;
    const outgoingBinding = get().projectBinding;
    ++laneRefreshVersion;
    const outgoingProjectKey = selectActiveProjectStateKey(get());
    const outgoingSelection = {
      laneId: get().selectedLaneId,
      sessionId: get().focusedSessionId,
    };
    // A tab already open whose surface is still warm comes to the front at
    // once from what it last showed, as an open folder tab does; its open
    // runs behind it. Its view's calls carry the tab's pin, and calls without
    // one wait in preload for the open. A first open, or a tab whose surface
    // was let go (LRU), keeps the "Switching…" veil until its machine answers.
    // The hosted web client keeps the veil: it mounts the front surface anew,
    // and its unpinned subscriptions move to the tab's machine only when the
    // open lands (`setCurrentAdapter`).
    const openTab = isWebClientMode()
      ? null
      : get().openRemoteProjectTabs.find((entry) => entry.targetId === targetId && entry.projectId === projectId) ?? null;
    const warmBinding = openTab && _projectSurfaceStores.has(normalizeProjectKey(projectStateKeyForBinding(openTab)))
      ? openTab
      : null;
    // For the cover of a first open that waits on that machine.
    const machineName = get().openRemoteProjectTabs.find((entry) => entry.targetId === targetId)?.runtimeName?.trim()
      || (isAdeCloudTargetId(targetId) ? BRAND.CLOUD_NAME : null);
    const transition: AppState["projectTransition"] = warmBinding
      ? null
      : {
          kind: "switching",
          rootPath: null,
          startedAtMs: Date.now(),
          remoteOpen: { targetId, machineName },
        };
    pendingRemoteSwitch = { transition, targetId, projectId };
    remoteOpenSupersededByHome = null;
    set((prev) => ({
      projectTransition: transition,
      projectTransitionError: null,
      // A first open veils the window: no warm tab's open is pending any more.
      ...(warmBinding ? {} : { remoteOpenPendingKey: null }),
      ...(outgoingProjectKey
        ? {
            laneSelectionByProject: {
              ...prev.laneSelectionByProject,
              [outgoingProjectKey]: outgoingSelection,
            },
          }
        : {}),
    }));
    if (warmBinding) {
      if (options?.carryWorkView) carryWorkViewToCopy(outgoingBinding, warmBinding);
      set((prev) => ({
        ...remoteFrontState(prev, warmBinding, outgoingProjectKey),
        remoteOpenPendingKey: warmBinding.key,
      }));
    }
    try {
      // A tab bound to ADE Cloud opens with no computer: the runtime layer
      // takes its binding as it is (web adapter, preload).
      const adeCloud = isAdeCloudTargetId(targetId)
        ? adeCloudBinding(options?.adeCloudProject ?? adeCloudProjectForTab(get().openRemoteProjectTabs, projectId))
        : null;
      // A warm tab is in front already: if its open fails it stays in front,
      // and the preload keeps it as the window's binding (never the copy main
      // still has), so its view never reads another machine's data. The
      // preload owns that failed front and tells the shell
      // (`onFailedFrontChanged`); a first open that replaces a warm tab whose
      // own open had not landed reopens that tab there if it fails.
      const binding = await (warmBinding
        ? window.ade.remoteRuntime.openProject(targetId, projectId, adeCloud, { frontOnFailure: warmBinding })
        : adeCloud
          ? window.ade.remoteRuntime.openProject(targetId, projectId, adeCloud)
          : window.ade.remoteRuntime.openProject(targetId, projectId));
      if (switchGeneration !== remoteProjectSwitchGeneration) {
        return binding;
      }
      pendingRemoteSwitch = null;
      if (binding.kind !== "remote") {
        throw new Error("Remote project open returned a local project binding.");
      }
      if (warmBinding && binding.key === warmBinding.key) {
        // The tab has been in front since the press; the open only confirms
        // its binding (and may carry fresher fields of it). Its lanes,
        // selection and view stay as the user has them now.
        set((prev) => {
          const next = reuseTabBinding([prev.projectBinding, ...prev.openRemoteProjectTabs], binding);
          return {
            projectBinding: prev.projectBinding?.key === binding.key ? next : prev.projectBinding,
            // A tab closed while its open ran stays closed.
            openRemoteProjectTabs: withTabEntry(prev.openRemoteProjectTabs, next, { append: false }),
            remoteOpenPendingKey: null,
          };
        });
        if (takeWarmSwitchRead(normalizeProjectKey(binding.key))) {
          void Promise.allSettled([
            get().refreshLanes({ includeStatus: false }),
            get().refreshKeybindings()
          ]);
        }
        scheduleProjectHydration();
        return binding;
      }
      if (options?.carryWorkView) carryWorkViewToCopy(outgoingBinding, binding);
      set((prev) => ({
        ...remoteFrontState(prev, binding, outgoingProjectKey),
        remoteOpenPendingKey: null,
      }));
      invalidateAiDiscoveryCache(binding.rootPath, { force: false });
      invalidateProjectConfigCache(binding.rootPath);
      void Promise.allSettled([
        get().refreshLanes({ includeStatus: false }),
        get().refreshKeybindings()
      ]);
      scheduleProjectHydration();
      return binding;
    } catch (error) {
      if (switchGeneration === remoteProjectSwitchGeneration) {
        pendingRemoteSwitch = null;
        if (warmBinding) {
          // The tab stays in front, readable from what it last had; the
          // preload holds it as the failed front, and the shell's banner says
          // its machine cannot be reached. The caller may still move it to
          // ADE Cloud (`moveFailedOpenToAdeCloud`).
          set({ remoteOpenPendingKey: null });
        } else {
          set({
            projectTransition: null,
            lanesLoading: false,
            projectTransitionError: formatProjectTransitionError("switching", error),
          });
        }
      } else if (typeof error === "object" && error !== null) {
        supersededRemoteOpenErrors.add(error);
      }
      throw error;
    }
  },

  cancelRemoteOpen: () => {
    const state = get();
    const pending = pendingRemoteSwitch;
    if (!pending?.transition?.remoteOpen || state.projectTransition !== pending.transition) return;
    // The front under the cover is what was in front at the press: the store
    // moves its binding only when the open lands. A press of it replaces the
    // open on every path (the preload abandons the open for a folder or a
    // remote press), so its late answer is dropped.
    const front = state.projectBinding;
    if (state.isNewTabOpen || state.showWelcome || !front) {
      // Home or the new-project screen stays. Not a press of Home, whose open
      // keeps going and lands as a tab behind it: Cancel abandons the open in
      // the runtime layer, so a late success adds no tab and a late failure
      // shows nothing.
      window.ade.remoteRuntime.cancelOpen?.();
      const ended = supersedeRemoteProjectSwitch(state, "switch");
      if (ended) set(ended);
      return;
    }
    if (front.kind === "remote") {
      void state.switchRemoteProject(front.targetId, front.projectId).catch(() => {});
      return;
    }
    void state.switchProjectToPath(front.rootPath, { skipWorktreeGate: true }).catch(() => {});
  },

  takeRemoteOpenSupersededByHome: (binding) => {
    const superseded = remoteOpenSupersededByHome;
    if (!superseded || superseded.targetId !== binding.targetId || superseded.projectId !== binding.projectId) return false;
    remoteOpenSupersededByHome = null;
    return true;
  },

  closeProject: async (options) => {
    const preserveRemoteViewState = options?.preserveRemoteViewState === true;
    const closingProjectRoot = selectActiveProjectRoot(get());
    ++laneRefreshVersion;
    // A close owns the front like a press: a remote open still on its way no
    // longer may bring its tab forward, and a press during the close owns
    // the front after it (its answers then change nothing here).
    const frontSwitch = ++frontSwitchGeneration;
    const supersededRemote = supersedeRemoteProjectSwitch(get(), "switch");
    set({
      ...supersededRemote,
      projectTransition: {
        kind: "closing",
        rootPath: closingProjectRoot,
        startedAtMs: Date.now(),
      },
      projectTransitionError: null,
      projectBinding: null,
    });
    try {
      await window.ade.project.closeCurrent();
      if (frontSwitch !== frontSwitchGeneration) return;
      invalidateAiDiscoveryCache(closingProjectRoot);
      invalidateProjectConfigCache(closingProjectRoot);
      for (const binding of get().openRemoteProjectTabs) {
        // A disconnect is not a close: keep the view state so reconnecting to
        // the same deterministic binding key restores the chat/tile that was
        // open, and drop only the data snapshots that may have gone stale.
        if (preserveRemoteViewState) get().evictProjectDataCaches(binding.key);
        else get().evictProjectState(binding.key);
      }
      get().setProject(null);
      set({
        projectHydrated: true,
        showWelcome: true,
        projectTransition: null,
        projectTransitionError: null,
        isNewTabOpen: false,
        standaloneSettingsOpen: false,
        laneSnapshots: [],
        lanes: [],
        lanesLoading: false,
        laneDeleteProgressByLaneId: {},
        selectedLaneId: null,
        focusedSessionId: null,
        laneInspectorTabs: {},
        keybindings: readKeybindingsSnapshot(),
        terminalAttention: EMPTY_TERMINAL_ATTENTION,
        ctoAttention: EMPTY_CTO_ATTENTION,
        openProjectTabRoots: [],
        openRemoteProjectTabs: [],
        // No active project: drop every dismiss entry so reopening the same project later starts with a clean slate.
        dismissedMissingAiBannerRoots: {},
        dismissedGithubBannerRoots: {},
      });
    } catch (error) {
      if (frontSwitch !== frontSwitchGeneration) throw error;
      const projectTransitionError = formatProjectTransitionError("closing", error);
      set({
        projectTransition: null,
        lanesLoading: false,
        projectTransitionError: projectTransitionError.code && closingProjectRoot
          ? { ...projectTransitionError, rootPath: closingProjectRoot }
          : projectTransitionError,
      });
      throw error;
    }
  }
  });
};

export type AppStoreApi = StoreApi<AppState>;

const rootAppStore = createStore<AppState>()(createAppState);
// One context object for `useAppStore` and `useAppearanceStore`. A context is
// both written and read, so its two types cannot meet without a cast; every
// value put in it is a full app store.
const AppStoreContext = AppearanceStoreContext as unknown as React.Context<AppStoreApi | null>;
registerRootAppearanceStore(rootAppStore);

/**
 * Put a scheduled look on screen: theme, mode, background and fonts. Only the
 * look is saved, into the stored record, because another window may hold newer
 * values of every other preference. `persist: false` only paints this window,
 * for a slot another window already applied and saved.
 */
export function applyScheduledLook(look: ScheduledLook, options: { persist?: boolean } = {}): void {
  asScheduledLook(() => rootAppStore.setState((prev) => {
    const next = withScheduledLook(prev, look, prev.systemColorScheme);
    if (options.persist !== false && !patchStoredLook(next)) persistUserPreferencesFrom(next);
    return {
      theme: next.theme,
      themeId: next.themeId,
      themeFollowsSystem: next.themeFollowsSystem,
      interfacePreferences: next.interfacePreferences,
    };
  }));
}

/** Put the slot in charge on screen and record it, so a change by hand afterwards holds until the next slot. */
export function applyScheduleSlot(active: ActiveSlot): void {
  applyScheduledLook(active.slot.look);
  markSlotApplied(active);
}

/** The look on screen now, as a schedule slot stores it. */
export function captureCurrentLook(): ScheduledLook {
  return lookFromState(rootAppStore.getState());
}

/** `previous` when it is the same local binding as `next`, field for field. */
function reuseSameLocalBinding(previous: OpenProjectBinding | null, next: OpenProjectBinding): OpenProjectBinding {
  return previous?.kind === "local" && next.kind === "local" && shallow(previous, next) ? previous : next;
}

/** The binding for a project folder on this computer, open in a tab or not. */
export function localProjectBindingForRoot(rootPath: string, displayName: string): Extract<OpenProjectBinding, { kind: "local" }> {
  return { kind: "local", key: `local:${rootPath}`, rootPath, displayName };
}

function createLocalProjectBinding(project: ProjectInfo): OpenProjectBinding {
  const binding = localProjectBindingForRoot(project.rootPath, project.displayName);
  const gitOriginUrl = originUrlForBinding(binding);
  return gitOriginUrl ? { ...binding, gitOriginUrl } : binding;
}

export function createProjectAppStore(
  project: ProjectInfo,
  projectBinding: OpenProjectBinding = createLocalProjectBinding(project),
): AppStoreApi {
  const store = createStore<AppState>()(createAppState);
  const rootState = rootAppStore.getState();
  const projectKey = projectStateKeyForBinding(projectBinding, project.rootPath);
  const cachedLanes =
    rootState.laneCacheByProject[projectKey]
    ?? readPersistedLaneCache(projectKey);
  const restoredSelection =
    rootState.laneSelectionByProject[projectKey]
    ?? {
      laneId: cachedLanes?.lanes[0]?.id ?? null,
      sessionId: null,
    };
  // Storage, not the root store, is the freshest source for this project's view
  // state: the root store only learns a surface's edits when that surface is
  // LRU-evicted, so re-opening a project tab within the session would otherwise
  // resurrect whatever the root store last saw.
  const persistedOwnView = readPersistedWorkViewForProject(projectKey);
  const hydratedWorkViewByProject = persistedOwnView.view
    ? { ...rootState.workViewByProject, [projectKey]: persistedOwnView.view }
    : rootState.workViewByProject;
  const hydratedLaneWorkViewByScope = { ...rootState.laneWorkViewByScope };
  for (const key of Object.keys(hydratedLaneWorkViewByScope)) {
    if (laneScopeBelongsToProject(key, projectKey)) delete hydratedLaneWorkViewByScope[key];
  }
  Object.assign(hydratedLaneWorkViewByScope, persistedOwnView.laneScopes);
  store.setState({
    project,
    projectBinding,
    projectHydrated: true,
    showWelcome: false,
    isNewTabOpen: false,
    standaloneSettingsOpen: false,
    botsTabOpen: false,
    personalChatsTabOpen: false,
    browserTabOpen: false,
    musicTabOpen: false,
    theme: rootState.theme,
    themeId: rootState.themeId,
    customThemes: rootState.customThemes,
    themeFollowsSystem: rootState.themeFollowsSystem,
    interfacePreferences: rootState.interfacePreferences,
    systemColorScheme: rootState.systemColorScheme,
    terminalPreferences: rootState.terminalPreferences,
    codeBlockCopyButtonPosition: rootState.codeBlockCopyButtonPosition,
    agentTurnCompletionSound: rootState.agentTurnCompletionSound,
    agentTurnCompletionSoundVolume: rootState.agentTurnCompletionSoundVolume,
    agentTurnCompletionSoundQuietWhenFocused: rootState.agentTurnCompletionSoundQuietWhenFocused,
    chatFontSizePx: rootState.chatFontSizePx,
    chatUserMinimapEnabled: rootState.chatUserMinimapEnabled,
    chatTranscriptDensity: rootState.chatTranscriptDensity,
    chatChromeTint: rootState.chatChromeTint,
    chatUserBubbleFill: rootState.chatUserBubbleFill,
    chatShellGeometry: rootState.chatShellGeometry,
    harnessPresets: rootState.harnessPresets,
    appleDevice: rootState.appleDevice,
    androidDevice: rootState.androidDevice,
    smartTooltipsEnabled: rootState.smartTooltipsEnabled,
    promptClipboardCopyEnabled: rootState.promptClipboardCopyEnabled,
    launchPromptClipboardNoticeEnabled: rootState.launchPromptClipboardNoticeEnabled,
    draftsButtonEnabled: rootState.draftsButtonEnabled,
    voiceInputEnabled: rootState.voiceInputEnabled,
    codexVoice: rootState.codexVoice,
    setTheme: rootState.setTheme,
    setCustomThemes: rootState.setCustomThemes,
    setThemeFollowsSystem: rootState.setThemeFollowsSystem,
    setInterfacePreferences: rootState.setInterfacePreferences,
    setSystemColorScheme: rootState.setSystemColorScheme,
    setTerminalPreferences: rootState.setTerminalPreferences,
    setCodeBlockCopyButtonPosition: rootState.setCodeBlockCopyButtonPosition,
    setAgentTurnCompletionSound: rootState.setAgentTurnCompletionSound,
    setAgentTurnCompletionSoundVolume: rootState.setAgentTurnCompletionSoundVolume,
    setAgentTurnCompletionSoundQuietWhenFocused: rootState.setAgentTurnCompletionSoundQuietWhenFocused,
    setChatFontSizePx: rootState.setChatFontSizePx,
    setChatUserMinimapEnabled: rootState.setChatUserMinimapEnabled,
    setChatTranscriptDensity: rootState.setChatTranscriptDensity,
    setChatChromeTint: rootState.setChatChromeTint,
    setChatUserBubbleFill: rootState.setChatUserBubbleFill,
    setChatShellGeometry: rootState.setChatShellGeometry,
    setHarnessPresets: rootState.setHarnessPresets,
    setAppleDevicePreferences: rootState.setAppleDevicePreferences,
    setAndroidDevicePreferences: rootState.setAndroidDevicePreferences,
    resetThemeAndChatFontDefaults: rootState.resetThemeAndChatFontDefaults,
    setSmartTooltipsEnabled: rootState.setSmartTooltipsEnabled,
    setPromptClipboardCopyEnabled: rootState.setPromptClipboardCopyEnabled,
    setLaunchPromptClipboardNoticeEnabled: rootState.setLaunchPromptClipboardNoticeEnabled,
    setDraftsButtonEnabled: rootState.setDraftsButtonEnabled,
    setVoiceInputEnabled: rootState.setVoiceInputEnabled,
    setCodexVoicePreferences: rootState.setCodexVoicePreferences,
    workViewByProject: hydratedWorkViewByProject,
    laneWorkViewByScope: hydratedLaneWorkViewByScope,
    laneSelectionByProject: rootState.laneSelectionByProject,
    laneCacheByProject: cachedLanes && !rootState.laneCacheByProject[projectKey]
      ? {
          ...rootState.laneCacheByProject,
          [projectKey]: cachedLanes,
        }
      : rootState.laneCacheByProject,
    sessionsCacheByProject: rootState.sessionsCacheByProject,
    laneSnapshots: cachedLanes?.laneSnapshots ?? [],
    lanes: cachedLanes?.lanes ?? [],
    laneStatusStale: true,
    // The scoped surface owns its refresh lifecycle. Keep cached lanes visible,
    // but let ProjectSurface start a refresh when this surface becomes active.
    lanesLoading: false,
    selectedLaneId: restoredSelection.laneId,
    focusedSessionId: restoredSelection.sessionId,
  });
  registerProjectSurfaceStore(projectKey, store);
  return store;
}

/**
 * Live project surface stores, keyed by project state key.
 *
 * `AppShell` and `TopBar` render *above* `AppStoreProvider`, so `useAppStore`
 * resolves to the root store for them. Per-project view-state writes made there
 * used to land on the root store, which the mounted Work surface never reads —
 * the toggle appeared to do nothing, and the root store's later flush undid the
 * surface's newer state. This registry lets those call sites reach the store
 * that actually owns the project.
 */
const _projectSurfaceStores = new Map<string, AppStoreApi>();

// A save in Settings › Keyboard, or in another window, reaches the shell and
// every open project at once: shortcuts are the same everywhere.
subscribeKeybindings((keybindings) => {
  rootAppStore.setState({ keybindings });
  for (const store of _projectSurfaceStores.values()) store.setState({ keybindings });
});

export function registerProjectSurfaceStore(projectKey: string, store: AppStoreApi): void {
  const key = normalizeProjectKey(projectKey);
  if (!key) return;
  _projectSurfaceStores.set(key, store);
}

export function unregisterProjectSurfaceStore(projectKey: string, store: AppStoreApi): void {
  const key = normalizeProjectKey(projectKey);
  if (!key) return;
  if (_projectSurfaceStores.get(key) === store) _projectSurfaceStores.delete(key);
}

/**
 * The root store with a copy on another machine (or ADE Cloud) in front: its
 * project and binding, its tab, and its lanes and selection from the lane
 * cache. Used when the copy's open answers, and at the press for a tab whose
 * surface is still warm.
 */
function remoteFrontState(
  prev: AppState,
  incomingBinding: RemoteOpenProjectBinding,
  outgoingProjectKey: string | null,
): Partial<AppState> {
  const binding = reuseTabBinding([prev.projectBinding, ...prev.openRemoteProjectTabs], incomingBinding);
  const projectKey = normalizeProjectKey(binding.key);
  const cachedLanes =
    prev.laneCacheByProject[projectKey]
    ?? readPersistedLaneCache(projectKey);
  const restoredSelection =
    prev.laneSelectionByProject[projectKey]
    ?? {
      laneId: cachedLanes?.lanes[0]?.id ?? null,
      sessionId: null,
    };
  const laneCacheByProject =
    cachedLanes && !prev.laneCacheByProject[projectKey]
      ? {
          ...prev.laneCacheByProject,
          [projectKey]: cachedLanes,
        }
      : prev.laneCacheByProject;
  // The tab's own entry (a warm switch passes it): the list keeps its identity,
  // so nothing that reads the open tabs renders again for the switch.
  const openRemoteProjectTabs = withTabEntry(prev.openRemoteProjectTabs, binding);
  // The same copy in front already (a warm switch confirming itself): its project object stays.
  const project = prev.projectBinding?.key === binding.key
    && prev.project?.rootPath === binding.rootPath
    && prev.project.displayName === binding.displayName
    ? prev.project
    : { rootPath: binding.rootPath, displayName: binding.displayName, baseRef: "main" };
  return {
    project,
    projectBinding: binding,
    projectRevision:
      outgoingProjectKey === projectKey
        ? prev.projectRevision
        : prev.projectRevision + 1,
    projectHydrated: true,
    showWelcome: false,
    projectTransition: null,
    projectTransitionError: null,
    isNewTabOpen: false,
    standaloneSettingsOpen: false,
    openRemoteProjectTabs,
    laneSnapshots: cachedLanes?.laneSnapshots ?? [],
    lanes: cachedLanes?.lanes ?? [],
    laneStatusStale: true,
    lanesLoading: !cachedLanes,
    laneDeleteProgressByLaneId: {},
    selectedLaneId: restoredSelection.laneId,
    focusedSessionId: restoredSelection.sessionId,
    laneInspectorTabs: {},
    keybindings: readKeybindingsSnapshot(),
    terminalAttention: EMPTY_TERMINAL_ATTENTION,
    ctoAttention: EMPTY_CTO_ATTENTION,
    laneCacheByProject,
  };
}

/** This computer's binding for a project just opened by path, for `carryWorkViewToCopy`. */
function localBindingForCarry(current: OpenProjectBinding | null, project: ProjectInfo): OpenProjectBinding {
  if (current?.kind === "local" && current.rootPath === project.rootPath) return current;
  return { kind: "local", key: project.rootPath, rootPath: project.rootPath, displayName: project.displayName };
}

/**
 * A tab that moves to another copy of the same repository keeps what it had
 * open: the chat in front, its open tabs and grid. Only a caller that moves
 * the same tab asks for it (`carryWorkView`); two folders of one repository
 * on this computer are separate tabs with separate views. Each copy keeps its own
 * view under its own key, so without this the open chat closed whenever the
 * tab's computer went away and the tab moved to a copy on another computer.
 */
function carryWorkViewToCopy(
  from: OpenProjectBinding | null,
  to: OpenProjectBinding,
): void {
  if (!from) return;
  const fromKey = projectStateKeyForBinding(from);
  const toKey = projectStateKeyForBinding(to);
  if (!fromKey || !toKey || fromKey === toKey) return;
  const fromOrigin = normalizeGitRemoteIdentity(originUrlForBinding(from));
  if (!fromOrigin || !sameRepositoryNow(fromOrigin, normalizeGitRemoteIdentity(originUrlForBinding(to)))) return;
  const fromView = (_projectSurfaceStores.get(fromKey) ?? rootAppStore).getState().workViewByProject[fromKey]
    ?? readPersistedWorkViewForProject(fromKey).view;
  if (!fromView?.activeItemId) return;
  const toStore = _projectSurfaceStores.get(toKey) ?? null;
  const toView = toStore?.getState().workViewByProject[toKey]
    ?? readPersistedWorkViewForProject(toKey).view
    ?? rootAppStore.getState().workViewByProject[toKey]
    ?? null;
  const carried: WorkProjectViewState = {
    ...(toView ?? fromView),
    openItemIds: fromView.openItemIds,
    activeItemId: fromView.activeItemId,
    selectedItemId: fromView.selectedItemId,
    gridSets: fromView.gridSets,
    activeGridSetId: fromView.activeGridSetId,
  };
  persistWorkViewState({ upsertProjects: { [toKey]: carried } });
  rootAppStore.setState((prev) => ({ workViewByProject: { ...prev.workViewByProject, [toKey]: carried } }));
  toStore?.setState((prev) => ({ workViewByProject: { ...prev.workViewByProject, [toKey]: carried } }));
}

/** The store that owns per-project view state for `projectRootOrKey`. */
export function workViewStoreForProject(
  projectRootOrKey: string | null | undefined,
): AppStoreApi {
  const key = resolveProjectStateKey(rootAppStore.getState(), projectRootOrKey);
  if (!key) return rootAppStore;
  return _projectSurfaceStores.get(key) ?? rootAppStore;
}

export function releaseProjectAppStore(
  store: AppStoreApi,
  binding: OpenProjectBinding,
): void {
  unregisterProjectSurfaceStore(projectStateKeyForBinding(binding), store);
}

export function retainProjectAppStoreState(
  store: AppStoreApi,
  binding: OpenProjectBinding,
): void {
  const projectKey = projectStateKeyForBinding(binding);
  if (!projectKey) return;
  const surfaceState = store.getState();
  rootAppStore.setState((prev) => {
    const workViewByProject = { ...prev.workViewByProject };
    if (surfaceState.workViewByProject[projectKey]) {
      workViewByProject[projectKey] = surfaceState.workViewByProject[projectKey];
    }

    const laneWorkViewByScope = { ...prev.laneWorkViewByScope };
    const laneScopePrefix = `${projectKey}::`;
    for (const key of Object.keys(laneWorkViewByScope)) {
      if (key.startsWith(laneScopePrefix)) delete laneWorkViewByScope[key];
    }
    for (const [key, value] of Object.entries(surfaceState.laneWorkViewByScope)) {
      if (key.startsWith(laneScopePrefix)) laneWorkViewByScope[key] = value;
    }

    const laneSelectionByProject = {
      ...prev.laneSelectionByProject,
      [projectKey]: {
        laneId: surfaceState.selectedLaneId,
        sessionId: surfaceState.focusedSessionId,
      },
    };
    const laneCacheByProject = {
      ...prev.laneCacheByProject,
      [projectKey]:
        surfaceState.laneCacheByProject[projectKey]
        ?? {
          lanes: surfaceState.lanes,
          laneSnapshots: surfaceState.laneSnapshots,
          // No read is known to have produced it: another machine's list is not saved.
          readFor: null,
        },
    };
    const sessionsCacheByProject = { ...prev.sessionsCacheByProject };
    if (surfaceState.sessionsCacheByProject[projectKey]) {
      sessionsCacheByProject[projectKey] =
        surfaceState.sessionsCacheByProject[projectKey];
    }
    const retainedLaneScopes: Record<string, WorkProjectViewState> = {};
    for (const [key, value] of Object.entries(surfaceState.laneWorkViewByScope)) {
      if (laneScopeBelongsToProject(key, projectKey)) retainedLaneScopes[key] = value;
    }
    persistWorkViewState({
      upsertProjects: workViewByProject[projectKey]
        ? { [projectKey]: workViewByProject[projectKey] }
        : {},
      upsertLaneScopes: retainedLaneScopes,
    });
    // Saved for the account the entry's read was stamped with; a list without
    // one, or read before an account change, is not saved.
    const retained = laneCacheByProject[projectKey];
    persistLaneCache(projectKey, retained?.lanes ?? [], retained?.readFor ?? null);
    return {
      workViewByProject,
      laneWorkViewByScope,
      laneSelectionByProject,
      laneCacheByProject,
      sessionsCacheByProject,
    };
  });
}

export function hydrateProjectAppStore(store: AppStoreApi, state: Partial<AppState>): void {
  store.setState(state);
}

export function useAppStoreApi(): AppStoreApi {
  return useContext(AppStoreContext) ?? rootAppStore;
}

export function AppStoreProvider({
  store,
  children,
}: {
  store: AppStoreApi;
  children: ReactNode;
}): React.ReactElement {
  return React.createElement(AppStoreContext.Provider, { value: store }, children);
}

type UseAppStore = {
  <T>(selector: (state: AppState) => T): T;
  getState: AppStoreApi["getState"];
  setState: AppStoreApi["setState"];
  subscribe: AppStoreApi["subscribe"];
};

/** Folders this window already warned about, so a temporary project warns once per run, not on every switch. */
const warnedTemporaryProjectRoots = new Set<string>();

/**
 * A project opened from a temporary folder (macOS `/var/folders`, `/tmp`,
 * Windows `%TEMP%`) may be emptied by the system: say so once. Opening is
 * never refused.
 */
function warnIfTemporaryProjectFolder(rootPath: string): void {
  if (warnedTemporaryProjectRoots.has(rootPath)) return;
  const warning = temporaryFolderWarning(rootPath);
  if (!warning) return;
  warnedTemporaryProjectRoots.add(rootPath);
  showToast({ tone: "warning", title: "This project is in a temporary folder", message: warning, replayMask: { message: true }, durationMs: READABLE_TOAST_DURATION_MS });
}

export const useAppStore = Object.assign(
  (<T,>(selector: (state: AppState) => T): T =>
    useStore(useContext(AppStoreContext) ?? rootAppStore, selector)) as UseAppStore,
  {
    getState: rootAppStore.getState,
    setState: rootAppStore.setState,
    subscribe: rootAppStore.subscribe,
  },
);

/**
 * The single root app store. The app-global voice recorder writes the ephemeral
 * dictation slice here so the always-mounted header indicator and the
 * project-scoped composer pill share one live capture session, regardless of
 * which project-scoped store the composer's own `useAppStore` resolves to.
 */
export const rootAppStoreApi: AppStoreApi = rootAppStore;

/**
 * Every saved preference, read again into the root store: another DAEX window
 * may have changed some since this page loaded. Each setter saves the whole
 * record, so a page that changes one preference from a stale copy would put
 * back the old value of every other. The quick prompt pop-up, which lives
 * long and is not the window the person changes settings in, calls this at
 * each show. The star pill keeps its own storage key, outside the record, and
 * is account-synced too, so it is read again as well: a send here counts from
 * the saved count, not from this page's.
 */
export function reloadSavedUserPreferences(): void {
  const saved = readUnifiedUserPreferences();
  rootAppStore.setState({ ...(saved ?? {}), starPill: readPersistedStarPillPrefs() });
}

// Renderer caches key a pin that names the tab's own copy as no pin (see
// `lib/tabBindingKey`). Only the key is compared, so this costs a read per update.
setTabBindingKey(rootAppStore.getState().projectBinding?.key ?? null);
rootAppStore.subscribe((state) => setTabBindingKey(state.projectBinding?.key ?? null));

/**
 * Reactively read from the ROOT store, bypassing any `AppStoreProvider` context.
 * Components rendered inside a project-scoped store (e.g. the chat composer) use
 * this for dictation state so they observe the same session the recorder drives.
 */
export function useRootAppStore<T>(selector: (state: AppState) => T): T {
  return useStore(rootAppStore, selector);
}
