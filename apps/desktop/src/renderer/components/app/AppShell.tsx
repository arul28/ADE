import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { LANE_SHARE_GRANT_ID_PATTERN } from "../../../shared/laneShareDirectory";
import { openLaneShareTab } from "../laneShare/guest/laneShareGuestStore";
import { LANE_SHARE_GUEST_ROUTE } from "../laneShare/guest/laneShareGuestRoute";
import { AccountSignedOutBanner } from "../account/AccountSignedOutBanner";
import { IssueSheetHost } from "../issues/IssueSheetHost";
import { IssueCreateHost } from "../issues/IssueCreateHost";
import { IssueLaunchHost } from "./IssueLaunchHost";
import type { CommandPaletteIntent } from "./CommandPalette";
import { QuickSlotsHost } from "../../quickSlots/QuickSlotsHost";
import { machineIdForBinding } from "../../../shared/machineIdentity";
import { setBounded } from "../../../shared/boundedMap";
import { IntegrationBanners } from "./IntegrationBanners";
import { isCssZoomedBrowserSurface, isWebClientMode } from "../../lib/webClientMode";
import { TopBar } from "./TopBar";
import { memoWithLatestHandlers } from "../../lib/stableIdentity";
import { useProjectSidebarShortcuts } from "./projectSidebar/useProjectSidebarShortcuts";
import { isSettingsRoute } from "./projectSidebar/settingsReturnRoute";
import { isMachineScopedSettingsRoute, settingsRouteFor } from "../settings/settingsManifest";
import { useProjectTabShortcuts } from "./useProjectTabShortcuts";
import { ProjectTransitionErrorAlert } from "./ProjectTransitionErrorAlert";
import { TabBackground } from "../ui/TabBackground";
import { selectActiveProjectRoot, useAppStore } from "../../state/appStore";
import { accountScopedKey, onAccountScopeChange, useAccountScope } from "../../state/accountScopedStorage";
import { useActiveRepositoryReader, useTabCopyPin } from "../../state/repositoryScope";
import { useRemoteOpenFailureBanner } from "./useRemoteOpenFailureBanner";
import { APP_BANNER_PRIORITY, AppBannerHost, useAppBanner } from "../ui/notice";
import type {
  AiSettingsStatus,
  GitHubStatus,
  ProjectInfo,
  KeybindingsSnapshot,
  OpenProjectBinding,
  SyncRoleSnapshot,
  SyncRouteHealth,
} from "../../../shared/types";
import { isAccountDirectoryNoReply } from "../../../shared/types/sync";
import {
  eventMatchesBinding,
  getEffectiveBinding,
} from "../../lib/keybindings";
import {
  AI_STATUS_CACHE_INVALIDATED_EVENT,
  getAiStatusCached,
  peekAiStatusCached,
  type AiStatusCacheInvalidatedEventDetail,
} from "../../lib/aiDiscoveryCache";
import {
  hasConfiguredAiProvider,
  shouldRefreshAiStatusForChatEvent,
} from "../../lib/aiProviderStatus";
import { subscribeToolInstalled } from "../../lib/toolsCacheEvents";
import { hasDismissedGithubReminder } from "../../lib/bannerDismiss";
import {
  getStoredZoomLevel,
  displayZoomToLevel,
  applyShellHeaderInset,
} from "../../lib/zoom";
import { syncNativeTitleBar } from "../../lib/windowControlsOverlay";
import { captureError } from "../../../shared/sentry/capture";
import { logRendererDebugEvent } from "../../lib/debugLog";
import { readLocalSyncStatus } from "../../lib/localSyncStatusReader";
import { cn } from "../ui/cn";
import { disposeTerminalRuntimesForProjectChange } from "../terminals/terminalRuntimeLifecycle";
import { ToastViewport } from "./toast/ToastViewport";
import { useChatLaunchSlideOutVisible } from "./chatLaunchSlideOutVisibility";
import { useCloudLaneJobsSlideOutVisible } from "../cloudLane/cloudLaneJobsSlideOutState";
import { useChatLaunchSync } from "../../state/useChatLaunchSync";
import { PrivacyPolicyUpdateNotice } from "./PrivacyPolicyUpdateNotice";
import { CloudSignInEndNotice } from "../settings/providers/cloud/CloudSignInEndNotice";
import { AppFallbackBanner } from "./AppFallbackBanner";
import { FolderSimpleDashed, ShieldWarning } from "@phosphor-icons/react";
import { ELEVATED_DESKTOP_MESSAGE, ELEVATED_DESKTOP_TITLE } from "../../../shared/types/builtInBrowser";
import { usePrEventToasts } from "./toast/usePrEventToasts";
import { useStaleCliToast } from "./toast/useStaleCliToast";
import { ARCHIVE_SETTINGS_ROUTE, useArchiveReminderBanner } from "./useArchiveReminderBanner";
import { useDeletedChatsReminderBanner } from "./useDeletedChatsReminderBanner";
import { useLaneDependencyBanners } from "./useLaneDependencyBanners";
import { useOnboardingChatImport } from "../onboarding/useOnboardingChatImport";
import { useLaneEventToasts } from "./toast/useLaneEventToasts";
import { useLaneWorkSavedToast } from "./toast/useLaneWorkSavedToast";
import { useAutoDiagnosticsToast } from "./toast/useAutoDiagnosticsToast";
import { useProductAnalyticsLifecycle } from "../analytics/ProductAnalyticsLifecycle";
import { NotchDesk } from "../notch/NotchDesk";
import { useAppWideSessionAttention } from "../../hooks/useAppWideSessionAttention";
import { useCtoAttention } from "../../hooks/useCtoAttention";
import { useBotAttention } from "../../hooks/useBotAttention";
import { isBotsTabRoute } from "../../lib/botsRoute";
import { useActivitySync } from "../activity/useActivitySync";
import { useAgentMessageToasts } from "../activity/useAgentMessageToasts";
import { isActivityRoute } from "../../lib/legacyRoutes";
import { CloudPlanMomentWatcher } from "../settings/cloudDashboard/CloudPlanMomentNotice";

// Modals, slide-outs, and desktop-only hosts load on demand so the workspace
// shell stays small on initial mount.
const CommandPalette = React.lazy(() => import("./CommandPalette").then((m) => ({ default: m.CommandPalette })));
const ActivityPane = React.lazy(() => import("../activity/ActivityPane").then((m) => ({ default: m.ActivityPane })));
const ChatLaunchesSlideOut = React.lazy(() => import("./ChatLaunchesSlideOut").then((m) => ({ default: m.ChatLaunchesSlideOut })));
const CloudLaneJobsSlideOut = React.lazy(() => import("../cloudLane/CloudLaneJobsSlideOut").then((m) => ({ default: m.CloudLaneJobsSlideOut })));
const ProjectMoveHost = React.lazy(() => import("../projectMove/ProjectMoveHost").then((m) => ({ default: m.ProjectMoveHost })));
const ProjectNameDialogHost = React.lazy(() => import("../projects/ProjectNameDialog").then((m) => ({ default: m.ProjectNameDialogHost })));
const SituationalSuggestions = React.lazy(() => import("./suggestions/SituationalSuggestions").then((m) => ({ default: m.SituationalSuggestions })));
const SurveyHost = React.lazy(() => import("./surveys/SurveyHost").then((m) => ({ default: m.SurveyHost })));
const AutoUpdateBanner = React.lazy(() => import("./AutoUpdateBanner").then((m) => ({ default: m.AutoUpdateBanner })));
const AppBundleOwnershipBanner = React.lazy(() => import("./AppBundleOwnershipBanner").then((m) => ({ default: m.AppBundleOwnershipBanner })));
const BrainRecoveryNotice = React.lazy(() => import("./BrainRecoveryNotice").then((m) => ({ default: m.BrainRecoveryNotice })));
const BrainRestartNotice = React.lazy(() => import("./BrainRestartNotice").then((m) => ({ default: m.BrainRestartNotice })));
const GlobalCaptureGestureHost = React.lazy(() => import("../capture/GlobalCaptureGestureHost").then((m) => ({ default: m.GlobalCaptureGestureHost })));
const QuickPromptOpenListener = React.lazy(() => import("../quickPrompt/QuickPromptOpenListener").then((m) => ({ default: m.QuickPromptOpenListener })));
const QuickPromptKeyBanner = React.lazy(() => import("../quickPrompt/QuickPromptKeyBanner").then((m) => ({ default: m.QuickPromptKeyBanner })));
import {
  BROWSER_TAB_KEYBINDING,
  BROWSER_TAB_ROUTE,
  browserTabAvailable,
  isBrowserTabRoute,
} from "../browser/browserTab";
import {
  MUSIC_TAB_KEYBINDING,
  MUSIC_TAB_ROUTE,
  isMusicTabRoute,
  musicTabAvailable,
} from "../music/musicTab";
import { setMusicTabOpener } from "../music/musicStore";
import { isImeComposing } from "../../lib/imeComposition";

// The worktree prompt's code loads the first time a folder needs it.
const WorktreeOpenDialog = React.lazy(() =>
  import("../projects/WorktreeOpenDialog").then((m) => ({ default: m.WorktreeOpenDialog }))
);

/** Mounts the worktree prompt once one is first asked for, then keeps it, so its close still animates. */
function WorktreeOpenDialogHost() {
  const asked = useAppStore((s) => s.worktreeOpenPrompt != null);
  const [mounted, setMounted] = useState(asked);
  if (asked && !mounted) setMounted(true);
  if (!mounted && !asked) return null;
  return (
    <React.Suspense fallback={null}>
      <WorktreeOpenDialog />
    </React.Suspense>
  );
}

/**
 * A shortcut that opens a machine tab (Browser, Music) from anywhere, project
 * or not. Like the command palette it works while a field has focus; a handler
 * that already used the chord wins by calling preventDefault first.
 */
function useOpenMachineTabShortcut(
  keybindings: KeybindingsSnapshot | null,
  shortcut: { id: string; fallback: string },
  available: boolean,
  open: () => void,
): void {
  const binding = useMemo(
    () => getEffectiveBinding(keybindings, shortcut.id, shortcut.fallback),
    [keybindings, shortcut.fallback, shortcut.id],
  );
  useEffect(() => {
    if (!available) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isImeComposing(e)) return;
      if (!eventMatchesBinding(e, binding)) return;
      e.preventDefault();
      if (e.repeat) return;
      open();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [available, binding, open]);
}

function primaryTabPath(pathname: string): string {
  const roots = ["/hub", "/activity", "/attention", "/lanes", "/files", "/work", "/prs", "/history", "/automations", "/cto", "/settings"];
  return roots.find((root) => pathname === root || pathname.startsWith(`${root}/`)) ?? pathname;
}

const PRODUCT_ANALYTICS_ROUTE_ROOTS = [
  "/hub",
  "/activity",
  "/attention",
  "/lanes",
  "/files",
  "/work",
  "/prs",
  "/history",
  "/automations",
  "/cto",
  "/settings",
  "/chats",
  "/bots",
  "/browser",
  "/music",
] as const;

/**
 * What the deferred second-tier lane refresh asks for, per route.
 *
 * Boot runs two lane reads: an immediate `includeStatus: false` one so the lane
 * list paints without spawning git, then this one 1.2s later. Git STATUS is not
 * a Lanes-tab luxury — the Work tab's Git and Files cards read `lane.status`
 * and `lane.trackedFileCount`, and this is the ONLY refresh the restore path
 * ever schedules. Gating it on the route meant a session that booted straight
 * into Work never fetched status at all, so both cards sat on their no-data
 * fallbacks ("Unpublished", "Browse") for a clean, committed repository until
 * the user happened to visit the Lanes tab.
 *
 * Only the conflict DECORATIONS are genuinely Lanes-route
 * work, so those (and the decorated snapshot read that carries them) stay
 * gated.
 */
export function deferredLaneRefreshOptions(isLanesRoute: boolean): {
  includeStatus: boolean;
  includeSnapshots: boolean;
  includeConflictStatus: boolean;
} {
  return {
    includeStatus: true,
    includeSnapshots: isLanesRoute,
    includeConflictStatus: isLanesRoute,
  };
}

export function productAnalyticsScreenForPathname(pathname: string): string {
  if (pathname === "/project" || pathname.startsWith("/project/")) return "project";
  // Activity used to be the "/attention" route, and the screen name is derived
  // from the path root. Mapping it explicitly keeps one PostHog series across
  // the rename instead of forking it into "attention" and "activity".
  if (isActivityRoute(pathname)) return "attention";
  const root = PRODUCT_ANALYTICS_ROUTE_ROOTS.find(
    (candidate) => pathname === candidate || pathname.startsWith(`${candidate}/`),
  );
  return root?.slice(1) ?? "other";
}

/**
 * Routes App.tsx serves without a project (machine-level, account, the
 * standalone settings, an outside file). Every other route shows the welcome
 * page (Home) while no project is open.
 */
function routeServedWithoutProject(pathname: string, search: string): boolean {
  if (isBotsTabRoute(pathname)) return true;
  if (pathname === "/account" || pathname.startsWith("/account/")) return true;
  if (pathname === "/shared" || pathname === "/settings") return true;
  if (isBrowserTabRoute(pathname) || isMusicTabRoute(pathname)) return true;
  return pathname === "/files" && new URLSearchParams(search).has("externalPath");
}

/**
 * The screen the window shows, for `ade_screen_viewed`. With no project open
 * the welcome page (Home) sits on whatever project route the window was on,
 * so it is recorded as `hub` instead of that route. Until the project store
 * hydrates nothing is recorded (`other` is not a key screen), so a launch
 * does not log a Home view on its way to the restored project.
 */
function productAnalyticsScreenForShell(args: {
  pathname: string;
  search: string;
  projectHydrated: boolean;
  hasProject: boolean;
}): string {
  if (args.hasProject || routeServedWithoutProject(args.pathname, args.search)) {
    return productAnalyticsScreenForPathname(args.pathname);
  }
  return args.projectHydrated ? "hub" : "other";
}

function shouldLoadShellGithubStatus(pathname: string, isRemoteProject: boolean): boolean {
  if (!isRemoteProject) return true;
  return pathname === "/prs"
    || pathname.startsWith("/prs/")
    || pathname === "/settings"
    || pathname.startsWith("/settings/");
}

function shouldLoadShellAiStatus(pathname: string, isRemoteProject: boolean): boolean {
  if (!isRemoteProject) return true;
  return pathname === "/work"
    || pathname.startsWith("/work/")
    || pathname === "/lanes"
    || pathname.startsWith("/lanes/")
    || pathname === "/settings"
    || pathname.startsWith("/settings/");
}

const PROJECT_ROUTE_STORAGE_PREFIX = "ade:project-route:";
const AI_STATUS_STARTUP_DELAY_MS = 1_000;
const AI_STATUS_CHAT_EVENT_REFRESH_MIN_GAP_MS = 30_000;
/** Re-reads after a stand-in status (no machine answered yet), then the usual triggers take over. */
const AI_STATUS_PLACEHOLDER_RETRY_MS = [2_000, 5_000, 15_000] as const;
const GITHUB_STATUS_STARTUP_DELAY_MS = 12_000;
const GITHUB_STATUS_DISMISSED_BANNER_DELAY_MS = 30_000;
const GITHUB_STATUS_RECONNECT_DELAY_MS = 750;
/** A scope shown again with a status it already had revalidates after this, off the switch's path. */
const GITHUB_STATUS_REVALIDATE_DELAY_MS = 750;
/** Tab scopes whose last GitHub status the shell keeps for a switch back. */
const GITHUB_STATUS_KEPT_SCOPES = 16;

/**
 * What names the GitHub status on screen: its key, and whether it may be kept
 * for a switch back (false while the account is not known: shown, never kept).
 */
type GithubStatusIdentity = { key: string; keep: boolean };

/** The status kept for `identity`; none for one that is never kept. */
function readKeptGithubStatus(kept: ReadonlyMap<string, GitHubStatus>, identity: GithubStatusIdentity | null): GitHubStatus | null {
  return identity?.keep ? kept.get(identity.key) ?? null : null;
}

function projectRouteStorageKey(projectRoot: string): string {
  return `${PROJECT_ROUTE_STORAGE_PREFIX}${projectRoot}`;
}

function serializeLocationRoute(location: ReturnType<typeof useLocation>): string | null {
  const pathname = location.pathname || "/work";
  const route = `${pathname}${location.search ?? ""}${location.hash ?? ""}`;
  const allowedRoots = [
    "/lanes",
    "/files",
    "/work",
    "/prs",
    "/history",
    "/automations",
    "/cto",
    "/settings",
  ];
  if (!allowedRoots.some((root) => pathname === root || pathname.startsWith(`${root}/`))) {
    return null;
  }
  if (isMachineScopedSettingsRoute(route)) return null;
  return route;
}

function writeStoredProjectRoute(projectRoot: string, route: string): void {
  try {
    window.localStorage.setItem(projectRouteStorageKey(projectRoot), route);
  } catch {
    // localStorage can be unavailable in private/test environments.
  }
}


/**
 * The shell renders several times during one project or tab switch, and its
 * two handlers for the top bar are new closures each time. The top bar (every
 * project tab, tool button and tooltip) renders only when one of its own
 * values changes.
 */
const ShellTopBar = memoWithLatestHandlers<NonNullable<Parameters<typeof TopBar>[0]>>(TopBar);

/**
 * Headless sibling leaf for shell-wide attention, activity, and toast hooks.
 * Keeping these subscriptions out of AppShell prevents periodic activity polls
 * and attention updates from re-rendering AppShell and all of its host siblings.
 */
const AppShellBackgroundHooks = React.memo(function AppShellBackgroundHooks({
  navigate,
  activityPaneOpen,
}: {
  navigate: ReturnType<typeof useNavigate>;
  activityPaneOpen: boolean;
}) {
  useLaneEventToasts(navigate);
  useLaneWorkSavedToast();
  usePrEventToasts(navigate);
  useAutoDiagnosticsToast();
  useChatLaunchSync();
  useAppWideSessionAttention();
  useCtoAttention();
  useBotAttention();
  useActivitySync(activityPaneOpen);
  useAgentMessageToasts();
  return null;
});

/**
 * Headless sibling leaf for project/lane-scoped banners and toasts so `s.lanes`
 * changes never re-render AppShell itself.
 */
const AppShellProjectBannerHooks = React.memo(function AppShellProjectBannerHooks({
  projectRoot,
  activeProjectRoot,
  projectBinding,
  showWelcome,
  isRemoteProject,
  isWorkAdjacentRoute,
  navigate,
}: {
  projectRoot: string | null;
  activeProjectRoot: string | null;
  projectBinding: OpenProjectBinding | null;
  showWelcome: boolean;
  isRemoteProject: boolean;
  isWorkAdjacentRoute: boolean;
  navigate: ReturnType<typeof useNavigate>;
}) {
  const lanes = useAppStore((s) => s.lanes);
  useStaleCliToast({
    projectRoot,
    activeProjectRoot,
    showWelcome,
    isRemoteProject,
    isWorkAdjacentRoute,
    lanes,
    navigate,
  });
  const openArchiveSettings = useCallback(() => navigate(ARCHIVE_SETTINGS_ROUTE), [navigate]);
  useArchiveReminderBanner({
    projectRoot,
    enabled: !showWelcome,
    onReview: openArchiveSettings,
  });
  const openStorageSettings = useCallback(() => navigate(settingsRouteFor("storage.deleted-lane-chats")), [navigate]);
  useDeletedChatsReminderBanner({
    projectRoot,
    enabled: !showWelcome,
    onReview: openStorageSettings,
  });
  useLaneDependencyBanners({
    projectRoot,
    projectBinding,
    lanes,
    enabled: !showWelcome,
    navigate,
  });
  useOnboardingChatImport({
    projectRoot,
    projectBinding,
    lanes,
    enabled: !showWelcome,
  });
  return null;
});

const AppShellSituationalSuggestions = React.memo(function AppShellSituationalSuggestions({
  projectRoot,
  projectBinding,
  githubStatus,
  navigate,
}: {
  projectRoot: string;
  projectBinding: OpenProjectBinding | null;
  githubStatus: GitHubStatus | null;
  navigate: ReturnType<typeof useNavigate>;
}) {
  const lanes = useAppStore((s) => s.lanes);
  return (
    <React.Suspense fallback={null}>
      <SituationalSuggestions
        enabled
        projectRoot={projectRoot}
        projectBinding={projectBinding}
        lanes={lanes}
        githubStatus={githubStatus}
        navigate={navigate}
      />
    </React.Suspense>
  );
});

const AppShellToastViewport = React.memo(function AppShellToastViewport() {
  const chatLaunchesVisible = useChatLaunchSlideOutVisible();
  const cloudLaneJobsVisible = useCloudLaneJobsSlideOutVisible();
  const slots = useMemo(
    () => [
      {
        key: "cloud-lane-jobs",
        node: cloudLaneJobsVisible ? (
          <React.Suspense fallback={null}>
            <CloudLaneJobsSlideOut />
          </React.Suspense>
        ) : null,
      },
      {
        key: "chat-launches",
        node: chatLaunchesVisible ? (
          <React.Suspense fallback={null}>
            <ChatLaunchesSlideOut />
          </React.Suspense>
        ) : null,
      },
    ],
    [chatLaunchesVisible, cloudLaneJobsVisible],
  );
  return <ToastViewport slots={slots} />;
});

export function AppShell({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const setProject = useAppStore((s) => s.setProject);
  const setProjectHydrated = useAppStore((s) => s.setProjectHydrated);
  const setProjectBinding = useAppStore((s) => s.setProjectBinding);
  const refreshLanes = useAppStore((s) => s.refreshLanes);
  const refreshProviderMode = useAppStore((s) => s.refreshProviderMode);
  const refreshKeybindings = useAppStore((s) => s.refreshKeybindings);
  const keybindings = useAppStore((s) => s.keybindings);
  const project = useAppStore((s) => s.project);
  const projectHydrated = useAppStore((s) => s.projectHydrated);
  const projectBinding = useAppStore((s) => s.projectBinding);
  // The tab's copy: the shell's AI status reads its machine, so its chat
  // events say when to read again.
  const tabCopyPin = useTabCopyPin();
  const tabCopyPinRef = useRef(tabCopyPin);
  tabCopyPinRef.current = tabCopyPin;
  // The copy that reads this repository's GitHub state for the banner.
  const githubReaderPin = useActiveRepositoryReader();
  const githubReaderPinRef = useRef(githubReaderPin);
  githubReaderPinRef.current = githubReaderPin;
  const projectRevision = useAppStore((s) => s.projectRevision);
  const setShowWelcome = useAppStore((s) => s.setShowWelcome);
  const cancelNewTab = useAppStore((s) => s.cancelNewTab);
  const showWelcome = useAppStore((s) => s.showWelcome);
  const setBotsTabOpen = useAppStore((s) => s.setBotsTabOpen);
  const setBrowserTabOpen = useAppStore((s) => s.setBrowserTabOpen);
  const openRepo = useAppStore((s) => s.openRepo);
  const switchProjectToPath = useAppStore((s) => s.switchProjectToPath);
  const closeProject = useAppStore((s) => s.closeProject);
  const [commandOpen, setCommandOpen] = useState(false);
  /**
   * Which mode the palette opens in. `⌃Tab` with one project open asks for
   * `project-browse`, so the key that switches projects also starts the flow
   * to add one; every other opener resets it to `default`.
   */
  const [commandIntent, setCommandIntent] = useState<CommandPaletteIntent>("default");
  const visitedTabsRef = useRef(new Set<string>());
  const isFirstVisit = !visitedTabsRef.current.has(location.pathname);
  const [aiStatus, setAiStatus] = useState<AiSettingsStatus | null>(null);
  const [aiStatusLoaded, setAiStatusLoaded] = useState(false);
  const [githubStatus, setGithubStatus] = useState<GitHubStatus | null>(null);
  const [githubConnectionGeneration, setGithubConnectionGeneration] = useState(0);
  // Connection/health banner dismissals live in a durable localStorage store
  // (AppBannerHost records them in bannerDismiss.ts) so they survive restart.
  const currentProjectRoot = useAppStore(selectActiveProjectRoot);
  const isRemoteProject = projectBinding?.kind === "remote";
  const [projectMissing, setProjectMissing] = useState(false);
  const lastRouteSaveProjectRootRef = useRef<string | null | undefined>(undefined);
  const githubStatusScope = `${projectBinding?.key ?? "bound"}:${currentProjectRoot ?? ""}`;
  // The account signed in here, so a sign-out or another account renders the
  // shell again with a new status identity.
  const accountScopeNow = useAccountScope();
  // One identity for the GitHub status on screen: the account, the tab's copy
  // and folder, and the copy that reads GitHub for it. It names what is
  // rendered, what is kept and what a read's answer may replace, so a status
  // of one copy, reader or account is never shown for another. Null when no
  // status is read here. One key part joined by newlines: the scope and the
  // pin key contain ":", which `accountScopedKey` joins parts with.
  const githubStatusIdentity = useMemo((): GithubStatusIdentity | null => {
    if (!githubReaderPin || !currentProjectRoot || !shouldLoadShellGithubStatus(location.pathname, isRemoteProject)) return null;
    const scope = `${githubStatusScope}
${githubReaderPin.key}`;
    const accountKey = accountScopedKey(scope);
    // The account not known yet: the live status still shows, never kept.
    return accountKey ? { key: accountKey, keep: true } : { key: scope, keep: false };
  },
    // accountScopeNow: `accountScopedKey` reads the account.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [accountScopeNow, currentProjectRoot, githubReaderPin?.key, githubStatusScope, isRemoteProject, location.pathname],
  );
  /** The identity whose status `githubStatus` holds. */
  const githubStatusIdentityRef = useRef<GithubStatusIdentity | null>(null);
  const githubStatusByScopeRef = useRef(new Map<string, GitHubStatus>());
  const rememberGithubStatus = useCallback((identity: GithubStatusIdentity | null, status: GitHubStatus | null) => {
    // The account is not known yet: nothing is kept.
    if (!identity?.keep) return;
    const kept = githubStatusByScopeRef.current;
    if (!status) {
      kept.delete(identity.key);
      return;
    }
    setBounded(kept, identity.key, status, GITHUB_STATUS_KEPT_SCOPES);
  }, []);
  // A sign-out or another account: the last account's statuses are never read
  // again (their keys name it); they leave memory too.
  useEffect(() => onAccountScopeChange(() => githubStatusByScopeRef.current.clear()), []);
  const githubStatusRequestRef = useRef(0);
  const githubConnectionStateRef = useRef<string | null>(null);
  const githubReconnectContextRef = useRef({
    currentProjectRoot,
    isRemoteProject,
    bindingKey: githubReaderPin?.key,
    pathname: location.pathname,
  });
  githubReconnectContextRef.current = {
    currentProjectRoot,
    isRemoteProject,
    bindingKey: githubReaderPin?.key,
    pathname: location.pathname,
  };
  // The Scouts tab (`/bots…`), and the old Chats route that redirects to it.
  const isPersonalChatsRoute = isBotsTabRoute(location.pathname);
  // Machine-level like Chats. Desktop only: the hosted client has no browser view.
  const isBrowserRoute = isBrowserTabRoute(location.pathname) && browserTabAvailable();
  // Music is machine-level too, and desktop only (the player is a local process).
  const isMusicRoute = isMusicTabRoute(location.pathname) && musicTabAvailable();
  // A lane shared with me (`/shared?grant=…`): its own tab in the strip.
  const sharedLaneGrantId = React.useMemo(() => {
    if (location.pathname !== LANE_SHARE_GUEST_ROUTE) return null;
    const grant = new URLSearchParams(location.search).get("grant")?.trim() ?? "";
    return LANE_SHARE_GRANT_ID_PATTERN.test(grant) ? grant : "";
  }, [location.pathname, location.search]);
  const activityDeepLink = isActivityRoute(location.pathname);
  const isAccountRoute =
    location.pathname === "/account" || location.pathname.startsWith("/account/");
  const isLanesRoute = location.pathname.startsWith("/lanes");
  const isWorkRoute = location.pathname === "/work" || location.pathname.startsWith("/work/");
  const productAnalyticsScreen = productAnalyticsScreenForShell({
    pathname: location.pathname,
    search: location.search,
    projectHydrated,
    hasProject: Boolean(project) && !showWelcome,
  });
  useProductAnalyticsLifecycle({
    projectRoot: currentProjectRoot,
    screen: productAnalyticsScreen,
  });
  const isWorkAdjacentRoute = isWorkRoute || isLanesRoute;
  const isLanesRouteRef = useRef(isLanesRoute);

  // Activity is a modal over whatever tab is in front, not a tab of its own, so
  // the shell owns whether it is up. `/activity` (and its `/attention`
  // predecessor) stay valid deep links: they open the pane and immediately hand
  // the URL back, so the surface underneath is a real tab rather than a blank
  // route that exists only to host an overlay.
  const [activityPaneOpen, setActivityPaneOpen] = useState(false);
  const lastNonActivityRouteRef = useRef("/work");
  if (!activityDeepLink) {
    lastNonActivityRouteRef.current = `${location.pathname}${location.search}`;
  }
  useEffect(() => {
    if (!activityDeepLink) return;
    setActivityPaneOpen(true);
    navigate(lastNonActivityRouteRef.current, { replace: true });
  }, [activityDeepLink, navigate]);

  useEffect(() => {
    isLanesRouteRef.current = isLanesRoute;
  }, [isLanesRoute]);

  useEffect(() => {
    // Any /bots (or old /chats) visit opens the machine-level Scouts tab — from
    // the projectless shell AND from a project's sidebar link — so the top bar
    // always carries a selectable affordance for the surface being shown.
    if (isPersonalChatsRoute) setBotsTabOpen(true);
  }, [isPersonalChatsRoute, setBotsTabOpen]);

  useEffect(() => {
    // Same rule as Chats: being on /browser is what puts the Browser tab in the strip.
    if (isBrowserRoute) setBrowserTabOpen(true);
  }, [isBrowserRoute, setBrowserTabOpen]);

  const setMusicTabOpen = useAppStore((s) => s.setMusicTabOpen);
  useEffect(() => {
    if (isMusicRoute) setMusicTabOpen(true);
  }, [isMusicRoute, setMusicTabOpen]);

  // Same rule for a shared lane: being on its page puts its tab in the strip.
  useEffect(() => {
    if (sharedLaneGrantId) openLaneShareTab(sharedLaneGrantId);
  }, [sharedLaneGrantId]);

  // Opening Chats, Browser or Music from a pending New Tab fills it, the way
  // opening a project does. Without this the blank "New Tab" pill stayed
  // beside the tab it had just become.
  const isMachineTabRoute = isPersonalChatsRoute || isBrowserRoute || isMusicRoute || sharedLaneGrantId != null;
  useEffect(() => {
    if (isMachineTabRoute && useAppStore.getState().isNewTabOpen) cancelNewTab();
  }, [cancelNewTab, isMachineTabRoute]);

  useEffect(() => {
    logRendererDebugEvent("renderer.route_change", {
      pathname: location.pathname,
      projectRoot: currentProjectRoot,
      showWelcome,
    });
    console.info(
      `renderer.route_change ${JSON.stringify({
        pathname: location.pathname,
        projectRoot: currentProjectRoot,
        showWelcome,
      })}`,
    );
  }, [currentProjectRoot, location.pathname, showWelcome]);

  useEffect(() => {
    disposeTerminalRuntimesForProjectChange(project?.rootPath ?? null, projectRevision);
  }, [project?.rootPath, projectRevision]);

  useEffect(() => {
    const syncApi = window.ade.sync;
    if (!syncApi?.onEvent) return;
    let cancelled = false;
    const observeConnection = (snapshot: { client?: { state?: string | null } } | null | undefined) => {
      const nextState = snapshot?.client?.state ?? null;
      const previousState = githubConnectionStateRef.current;
      githubConnectionStateRef.current = nextState;
      if (!cancelled && nextState === "connected" && previousState !== "connected") {
        setGithubConnectionGeneration((generation) => generation + 1);
      }
    };
    if (typeof syncApi.getStatus === "function") {
      void syncApi.getStatus().then(observeConnection).catch(() => {});
    }
    const dispose = syncApi.onEvent((event) => {
      if (event.type === "sync-status") observeConnection(event.snapshot);
    });
    return () => {
      cancelled = true;
      dispose();
    };
  }, []);

  // Relay leg of THIS machine's sync route health, for the relay-offline banner.
  // Push-only: one seed read plus the existing `sync-status` broadcast, which the
  // sync host already emits whenever route health changes. No polling — the
  // banner host arms a single timer for the outage grace window instead.
  const [syncRelayHealth, setSyncRelayHealth] = useState<SyncRouteHealth["relay"] | null>(null);
  // The account-directory leg, reduced to the one fact the offline banner
  // needs, so a fresh snapshot object never re-renders the shell.
  const [accountDirectoryNoReply, setAccountDirectoryNoReply] = useState(false);
  useEffect(() => {
    const syncApi = window.ade.sync;
    if (!syncApi) return;
    let cancelled = false;
    const apply = (snapshot: SyncRoleSnapshot | null | undefined) => {
      if (cancelled) return;
      const next = snapshot?.routeHealth?.relay ?? null;
      setAccountDirectoryNoReply(isAccountDirectoryNoReply(snapshot?.routeHealth?.accountDirectory));
      // getStatus rebuilds routeHealth.relay as a fresh object every call, so
      // committing it unconditionally would re-render the whole shell on every
      // peer/status push. Only the fields the banner reads matter here.
      setSyncRelayHealth((prev) => (
        prev?.enabled === next?.enabled
        && prev?.relayControlConnected === next?.relayControlConnected
        && prev?.relayControlSuppressed === next?.relayControlSuppressed
        && prev?.relayControlFailingSinceMs === next?.relayControlFailingSinceMs
        && prev?.relayControlSuppressedReason === next?.relayControlSuppressedReason
        && prev?.skipReason === next?.skipReason
        && prev?.lastControlError === next?.lastControlError
          ? prev
          : next
      ));
    };
    // Always read the LOCAL snapshot: relay control belongs to the physical
    // machine this window runs on, not to whichever runtime a remote-bound
    // project routes to.
    // The shared reader coalesces this with Connections' read of the same
    // broadcast and backs off while the runtime is unhealthy; an unhealthy
    // read used to take seconds and the broadcast kept stacking new ones.
    // The `getLocalStatus` check is a capability probe for old preloads that
    // predate it; the call itself always goes through the shared reader.
    let readLocal: (() => Promise<SyncRoleSnapshot>) | null = null;
    if (typeof syncApi.getLocalStatus === "function") {
      readLocal = () => readLocalSyncStatus();
    } else if (typeof syncApi.getStatus === "function") {
      readLocal = () => syncApi.getStatus();
    }
    const refresh = () => {
      if (!readLocal) return;
      void readLocal().then(apply).catch(() => {});
    };
    refresh();
    // The event is an INVALIDATION, not the payload. On a remote-bound project
    // the preload subscription fans out the remote runtime's snapshot too, and
    // applying that directly would let a remote outage raise a warning about
    // this machine — or let remote health mask this machine's own outage.
    // Same pattern useSyncConnections already uses.
    const dispose = syncApi.onEvent?.((event) => {
      if (event.type === "sync-status") refresh();
    });
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, []);

  useEffect(() => {
    const syncApi = window.ade.sync;
    if (!syncApi?.onEvent || !project?.rootPath || !isLanesRoute) {
      return;
    }
    let cancelled = false;
    let refreshTimer: number | null = null;

    const scheduleLaneRefresh = () => {
      if (refreshTimer != null) return;
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        if (cancelled) return;
        void refreshLanes({ includeStatus: false }).catch(() => {});
      }, 200);
    };

    const dispose = syncApi.onEvent((event) => {
      if (event.type !== "sync-status") return;
      scheduleLaneRefresh();
    });

    return () => {
      cancelled = true;
      if (refreshTimer != null) {
        window.clearTimeout(refreshTimer);
      }
      dispose();
    };
  }, [isLanesRoute, project?.rootPath, refreshLanes]);

  useEffect(() => {
    let cancelled = false;
    let laneRefreshTimer: number | null = null;
    let providerRefreshTimer: number | null = null;

    const clearScheduledRefreshes = () => {
      if (laneRefreshTimer != null) {
        window.clearTimeout(laneRefreshTimer);
        laneRefreshTimer = null;
      }
      if (providerRefreshTimer != null) {
        window.clearTimeout(providerRefreshTimer);
        providerRefreshTimer = null;
      }
    };

    const applyProjectState = (nextProject: ProjectInfo | null, nextBinding?: OpenProjectBinding | null) => {
      const remoteBinding = nextBinding?.kind === "remote" ? nextBinding : null;
      const nextProjectRoot = remoteBinding?.rootPath ?? nextProject?.rootPath ?? null;
      const currentProjectRoot =
        useAppStore.getState().project?.rootPath ?? null;
      const currentShowWelcome = useAppStore.getState().showWelcome;
      const currentIsNewTabOpen = useAppStore.getState().isNewTabOpen;
      const hasStoredProject = Boolean(nextProject || remoteBinding);
      const projectChanged = nextProjectRoot !== currentProjectRoot;
      const welcomeChanged = currentShowWelcome === hasStoredProject;

      if (remoteBinding) {
        // A remote open that Home superseded (Home opened while it was on its
        // way) opens under Home: Home stays in front.
        const openedUnderHome = currentIsNewTabOpen
          && useAppStore.getState().takeRemoteOpenSupersededByHome(remoteBinding);
        setProjectBinding(remoteBinding);
        setProject({
          rootPath: remoteBinding.rootPath,
          displayName: remoteBinding.displayName,
          baseRef: "main",
        });
        // Binding a remote project fills the pending New Tab, exactly as
        // opening a local one does. Every local open path clears this in the
        // store; this branch bypasses them all, which left a blank "New Tab"
        // pill sitting next to the tab it had just become.
        if (currentIsNewTabOpen && !openedUnderHome) cancelNewTab();
        if (!openedUnderHome) setShowWelcome(false);
        clearScheduledRefreshes();
        void refreshLanes({ includeStatus: false });
        return;
      }

      if (currentIsNewTabOpen && nextProject && !projectChanged) {
        setProject(nextProject);
        setProjectBinding(nextBinding ?? null);
        // Leave showWelcome alone — the user explicitly opened the new-tab
        // UI; a stale project-changed event for the same root must not kick
        // them back to the project content.
        return;
      }

      if (nextProject) {
        setProject(nextProject);
        setProjectBinding(nextBinding ?? null);
        setShowWelcome(false);
      } else {
        setProject(null);
        setProjectBinding(null);
        setShowWelcome(true);
      }

      if (!projectChanged && !welcomeChanged) {
        return;
      }

      clearScheduledRefreshes();

      if (hasStoredProject) {
        void Promise.allSettled([
          refreshLanes({ includeStatus: false }),
          refreshKeybindings(),
        ]);
        laneRefreshTimer = window.setTimeout(() => {
          laneRefreshTimer = null;
          if (cancelled) return;
          void refreshLanes(deferredLaneRefreshOptions(isLanesRouteRef.current));
        }, 1_200);
        providerRefreshTimer = window.setTimeout(() => {
          providerRefreshTimer = null;
          if (cancelled) return;
          void refreshProviderMode();
        }, 1_800);
      }
    };

    // The launch's saved Work view is on screen and its open is on its way.
    // Until the open settles (`switchProjectToPath` hands over or goes Home on
    // failure), a "no project" push is the window from before that open, not
    // a move off the folder.
    const cachedViewOpening = (): boolean => {
      const state = useAppStore.getState();
      return state.cachedProjectViewRoot != null
        && state.project?.rootPath === state.cachedProjectViewRoot;
    };

    const initializeProjectState = async () => {
      setProjectHydrated(false);
      try {
        const session = await window.ade.app.getWindowSession();
        if (cancelled) return;
        // A session read before the launch's open names no project; applying
        // it would replace the saved Work view with Home.
        const showsCachedView = !session.project && !session.binding && cachedViewOpening();
        if (!showsCachedView) applyProjectState(session.project, session.binding);
      } catch {
        if (cancelled) return;
        if (cachedViewOpening()) return;
        setProject(null);
        setProjectMissing(false);
        setShowWelcome(true);
        clearScheduledRefreshes();
      } finally {
        if (!cancelled) setProjectHydrated(true);
      }
    };

    const disposeProjectChanged = window.ade.app.onProjectChanged((nextProject) => {
      const state = useAppStore.getState();
      if (!nextProject && cachedViewOpening()) return;
      const nextRoot = nextProject?.rootPath ?? null;
      const currentRoot = state.project?.rootPath ?? null;
      const expectedShowWelcome = !nextProject;
      const alreadyApplied =
        state.projectHydrated &&
        currentRoot === nextRoot &&
        state.showWelcome === expectedShowWelcome;

      // A report for a tab the user has since left never arrives: the preload
      // owns which tab is in front and drops it (`isSupersededProjectPush`).
      if (state.projectTransition) return;

      if (alreadyApplied) {
        setProject(nextProject);
        setShowWelcome(expectedShowWelcome);
        return;
      }

      setProjectHydrated(false);
      applyProjectState(nextProject);
      setProjectHydrated(true);
    });
    const disposeProjectBindingChanged = window.ade.app.onProjectBindingChanged((binding) => {
      const state = useAppStore.getState();
      if (!binding && cachedViewOpening()) return;
      // Pushes for a tab the user has since left never arrive: the preload
      // owns which tab is in front (`isSupersededBindingPush`).
      // The tab the store already shows in front (a warm tab's press, its
      // failed open): only its fields.
      if (binding && binding.key === state.projectBinding?.key) {
        setProjectBinding(binding);
        return;
      }
      if (state.projectTransition) {
        // A switch on its way owns the store: its own action sets the binding
        // with the project. A switch to a folder on this computer publishes
        // its local binding before the project arrives; applied now, it would
        // show the open project (perhaps one on another machine) as that folder.
        if (binding?.kind === "local" && binding.rootPath !== state.project?.rootPath) return;
        setProjectBinding(binding);
        return;
      }
      setProjectHydrated(false);
      applyProjectState(binding?.kind === "local" ? state.project : null, binding);
      setProjectHydrated(true);
    });

    void initializeProjectState();
    return () => {
      cancelled = true;
      clearScheduledRefreshes();
      disposeProjectChanged();
      disposeProjectBindingChanged();
    };
  }, [
    cancelNewTab,
    setProject,
    setProjectBinding,
    setProjectHydrated,
    refreshLanes,
    refreshProviderMode,
    refreshKeybindings,
    setShowWelcome,
  ]);

  // Track visited tabs — mark after a short delay so stagger animation can play on first visit
  useEffect(() => {
    const timer = setTimeout(() => {
      visitedTabsRef.current.add(location.pathname);
    }, 500);
    return () => clearTimeout(timer);
  }, [location.pathname]);

  // Listen for projectMissing broadcast from main process.
  useEffect(() => {
    const unsub = window.ade.project.onMissing((payload) => {
      const missingPath =
        typeof payload?.rootPath === "string" ? payload.rootPath.trim() : "";
      const movedTo = payload?.movedTo;
      if (movedTo) {
        // The person renamed the folder: its tab follows, and never sits beside a second one.
        useAppStore.getState().setOpenProjectTabRoots((roots) =>
          roots.includes(missingPath) ? [...new Set(roots.map((root) => (root === missingPath ? movedTo : root)))] : roots);
        return;
      }
      if (missingPath && missingPath === project?.rootPath) {
        setProjectMissing(true);
      }
    });
    return unsub;
  }, [project?.rootPath]);

  // Reset projectMissing when the project changes (e.g. after relocate).
  useEffect(() => {
    setProjectMissing(false);
  }, [project?.rootPath]);

  useEffect(() => {
    const projectRoot = currentProjectRoot;
    if (!projectRoot || showWelcome) return;

    if (lastRouteSaveProjectRootRef.current !== projectRoot) {
      lastRouteSaveProjectRootRef.current = projectRoot;
      return;
    }

    const route = serializeLocationRoute(location);
    if (route) writeStoredProjectRoute(projectRoot, route);
  }, [location, currentProjectRoot, showWelcome]);

  useEffect(() => {
    let cancelled = false;
    if (!shouldLoadShellAiStatus(location.pathname, isRemoteProject)) {
      setAiStatus(null);
      setAiStatusLoaded(false);
      return;
    }
    const aiStatusProjectRoot = currentProjectRoot ?? null;
    const cachedStatus = peekAiStatusCached(aiStatusProjectRoot);
    setAiStatus(cachedStatus);
    setAiStatusLoaded(Boolean(cachedStatus));

    let refreshSerial = 0;
    let placeholderRetries = 0;
    let placeholderRetryTimer: number | null = null;
    let lastChatEventRefreshAt = 0;
    let lastKnownHasProvider = hasConfiguredAiProvider(cachedStatus);
    let lastKnownOpenCodeInstalled = cachedStatus?.opencodeBinaryInstalled === true;
    const chatEventSubscriptionStartedAt = Date.now();
    const refreshAiStatus = (options: { force?: boolean } = {}) => {
      if (document.visibilityState !== "visible") return;
      const serial = ++refreshSerial;
      void getAiStatusCached({ projectRoot: aiStatusProjectRoot, force: options.force === true }).then((status) => {
        if (cancelled) return;
        if (serial !== refreshSerial) return;
        if (status.placeholder === true) {
          // No machine answered yet (the web before it reaches the project's
          // computer, a desktop AI service still starting): keep what we
          // knew, and ask again a few times.
          setAiStatus((previous) => (previous && previous.placeholder !== true ? previous : status));
          const delay = AI_STATUS_PLACEHOLDER_RETRY_MS[placeholderRetries];
          if (delay !== undefined && placeholderRetryTimer === null) {
            placeholderRetries += 1;
            placeholderRetryTimer = window.setTimeout(() => {
              placeholderRetryTimer = null;
              refreshAiStatus();
            }, delay);
          }
          return;
        }
        placeholderRetries = 0;
        lastKnownHasProvider = hasConfiguredAiProvider(status);
        lastKnownOpenCodeInstalled = status.opencodeBinaryInstalled === true;
        setAiStatus(status);
      }).catch(() => {
        if (cancelled) return;
        if (serial !== refreshSerial) return;
        lastKnownHasProvider = false;
        setAiStatus(null);
      }).finally(() => {
        if (cancelled) return;
        if (serial !== refreshSerial) return;
        setAiStatusLoaded(true);
      });
    };

    const aiTimer = window.setTimeout(
      refreshAiStatus,
      cachedStatus ? 0 : AI_STATUS_STARTUP_DELAY_MS,
    );
    const onFocus = () => refreshAiStatus();
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") refreshAiStatus();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);
    const chatEventPin = tabCopyPinRef.current;
    const unsubscribeChatEvents = chatEventPin ? window.ade.agentChat.onEvent((envelope) => {
      if (isRemoteProject) {
        const eventTimestamp = Date.parse(envelope.timestamp);
        if (Number.isFinite(eventTimestamp) && eventTimestamp < chatEventSubscriptionStartedAt - 10_000) {
          return;
        }
      }
      if (lastKnownHasProvider && !shouldRefreshAiStatusForChatEvent(envelope)) return;
      const now = Date.now();
      if (now - lastChatEventRefreshAt < AI_STATUS_CHAT_EVENT_REFRESH_MIN_GAP_MS) return;
      lastChatEventRefreshAt = now;
      refreshAiStatus({ force: true });
    }, chatEventPin) : () => {};
    const onAiStatusCacheInvalidated = (event: Event) => {
      const detail = (event as CustomEvent<AiStatusCacheInvalidatedEventDetail>).detail;
      if (detail && !detail.allProjects && detail.projectRoot !== aiStatusProjectRoot) return;
      refreshAiStatus({ force: detail?.force !== false });
    };
    window.addEventListener(AI_STATUS_CACHE_INVALIDATED_EVENT, onAiStatusCacheInvalidated);
    // OpenCode landing on this computer (downloaded at launch when no agent
    // is set up) makes its free models ready. A computer that already
    // has it ignores the tools cache's pushes: no forced re-probe for them.
    const unsubscribeOpenCodeInstalled = isRemoteProject
      ? () => undefined
      : subscribeToolInstalled("opencode", () => {
        if (!lastKnownOpenCodeInstalled) refreshAiStatus({ force: true });
      });
    return () => {
      cancelled = true;
      window.clearTimeout(aiTimer);
      if (placeholderRetryTimer !== null) window.clearTimeout(placeholderRetryTimer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener(AI_STATUS_CACHE_INVALIDATED_EVENT, onAiStatusCacheInvalidated);
      unsubscribeChatEvents();
      unsubscribeOpenCodeInstalled();
    };
  }, [currentProjectRoot, isRemoteProject, location.pathname, tabCopyPin?.key]);

  useEffect(() => {
    let cancelled = false;
    const readerPin = githubReaderPinRef.current;
    const identity = githubStatusIdentity;
    if (!identity || !readerPin) {
      githubStatusIdentityRef.current = null;
      setGithubStatus(null);
      return;
    }
    // The last status this identity had, shown at once on a switch back; the
    // read below then revalidates it. One never read waits out the start-up
    // delay as before.
    const known = readKeptGithubStatus(githubStatusByScopeRef.current, identity);
    if (githubStatusIdentityRef.current?.key !== identity.key) {
      githubStatusIdentityRef.current = identity;
      setGithubStatus(known);
    }
    const delayMs = known
      ? GITHUB_STATUS_REVALIDATE_DELAY_MS
      : currentProjectRoot && hasDismissedGithubReminder(currentProjectRoot)
        ? GITHUB_STATUS_DISMISSED_BANNER_DELAY_MS
        : GITHUB_STATUS_STARTUP_DELAY_MS;
    const githubTimer = window.setTimeout(() => {
      const request = ++githubStatusRequestRef.current;
      void window.ade.github.getStatus({
        forceRefresh: false,
      }, readerPin).then((status) => {
        if (cancelled || request !== githubStatusRequestRef.current || githubStatusIdentityRef.current?.key !== identity.key) return;
        rememberGithubStatus(identity, status);
        setGithubStatus(status);
      }).catch(() => {
        if (cancelled || request !== githubStatusRequestRef.current || githubStatusIdentityRef.current?.key !== identity.key) return;
        rememberGithubStatus(identity, null);
        setGithubStatus(null);
      });
    }, delayMs);
    return () => {
      cancelled = true;
      window.clearTimeout(githubTimer);
    };
    // A route change starts the delayed read over, as before (`location.pathname`).
  }, [currentProjectRoot, githubStatusIdentity, location.pathname, rememberGithubStatus]);

  useEffect(() => {
    if (githubConnectionGeneration <= 0) return;
    let cancelled = false;
    const context = githubReconnectContextRef.current;
    if (
      !context.currentProjectRoot
      || !shouldLoadShellGithubStatus(context.pathname, context.isRemoteProject)
    ) {
      return;
    }
    const isCurrentContext = () => {
      const current = githubReconnectContextRef.current;
      return (
        !cancelled
        && current.currentProjectRoot === context.currentProjectRoot
        && current.pathname === context.pathname
        && current.isRemoteProject === context.isRemoteProject
        && current.bindingKey === context.bindingKey
      );
    };
    const githubTimer = window.setTimeout(() => {
      const readerPin = githubReaderPinRef.current;
      const identity = githubStatusIdentityRef.current;
      if (!isCurrentContext() || !readerPin || !identity) return;
      const request = ++githubStatusRequestRef.current;
      void window.ade.github.getStatus({ forceRefresh: true }, readerPin).then((status) => {
        if (!isCurrentContext() || request !== githubStatusRequestRef.current || githubStatusIdentityRef.current?.key !== identity.key) return;
        rememberGithubStatus(identity, status);
        setGithubStatus(status);
      }).catch(() => {
        if (!isCurrentContext() || request !== githubStatusRequestRef.current || githubStatusIdentityRef.current?.key !== identity.key) return;
        rememberGithubStatus(identity, null);
        setGithubStatus(null);
      });
    }, GITHUB_STATUS_RECONNECT_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(githubTimer);
    };
  }, [githubConnectionGeneration, rememberGithubStatus]);

  // Local events may arrive while this tab owns a remote project. Treat those
  // as refresh signals and read through the reader copy instead of accepting
  // a status payload from a different machine.
  useEffect(() => {
    let cancelled = false;
    const readerPin = githubReaderPinRef.current;
    if (!readerPin) return;
    const off = window.ade.github?.onStatusChanged?.((status) => {
      // The identity on screen; none (no status read here) means nothing to replace.
      const identity = githubStatusIdentityRef.current;
      if (!identity || !currentProjectRoot || !shouldLoadShellGithubStatus(location.pathname, isRemoteProject)) return;
      const request = ++githubStatusRequestRef.current;
      if (!isRemoteProject) {
        rememberGithubStatus(identity, status);
        setGithubStatus(status);
        return;
      }
      void window.ade.github.getStatus(undefined, readerPin).then((boundStatus) => {
        if (cancelled || request !== githubStatusRequestRef.current || githubStatusIdentityRef.current?.key !== identity.key) return;
        rememberGithubStatus(identity, boundStatus);
        setGithubStatus(boundStatus);
      }).catch((error: unknown) => {
        if (!cancelled && request === githubStatusRequestRef.current) captureError(error, { fingerprint: ["github", "bound-status-refresh"] });
      });
    }, readerPin);
    return () => { cancelled = true; off?.(); };
  }, [currentProjectRoot, githubReaderPin?.key, isRemoteProject, location.pathname, rememberGithubStatus]);

  const relocateMissingProject = useCallback(() => {
    void openRepo()
      .then((nextProject) => {
        if (nextProject) setProjectMissing(false);
      })
      .catch(() => {});
  }, [openRepo]);

  const removeMissingProject = useCallback(() => {
    const rootPath = project?.rootPath;
    if (!rootPath) return;
    window.ade.project
      .forgetRecent(rootPath)
      .then(async (remaining) => {
        const next = remaining.find((rp) => rp.exists);
        if (next) {
          await switchProjectToPath(next.rootPath);
        } else {
          await closeProject();
        }
        setProjectMissing(false);
      })
      .catch(() => {});
  }, [closeProject, project?.rootPath, switchProjectToPath]);

  useAppBanner(
    projectMissing && project?.rootPath
      ? {
          id: "project-directory-missing",
          tone: "error",
          icon: <FolderSimpleDashed size={13} weight="bold" />,
          title: "Project directory not found — it may have been moved or deleted.",
          actions: [
            { label: "Relocate", variant: "primary", onClick: relocateMissingProject },
            { label: "Remove", variant: "secondary", onClick: removeMissingProject },
          ],
          dismiss: { onDismiss: () => setProjectMissing(false) },
        }
      : null,
    { placement: "docked", priority: APP_BANNER_PRIORITY.project },
  );

  // The "Can't reach" banner of a warm tab whose open failed, and its retry
  // when the link comes back (`useRemoteOpenFailureBanner`).
  useRemoteOpenFailureBanner({ machineTabInFront: isMachineTabRoute });

  // Windows: an ADE started as administrator cannot be reached by its own
  // background service. A lasting state, so a docked banner says so.
  const [elevatedDesktop, setElevatedDesktop] = useState(false);
  useEffect(() => {
    const appApi = window.ade?.app;
    if (typeof appApi?.getElevatedDesktop !== "function") return;
    let cancelled = false;
    void appApi.getElevatedDesktop().then((elevated) => {
      if (!cancelled && elevated) setElevatedDesktop(true);
    }).catch(() => {});
    const unsubscribe = appApi.onElevatedDesktopChanged?.((elevated) => setElevatedDesktop(elevated));
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);
  useAppBanner(
    elevatedDesktop
      ? {
          id: "elevated-desktop",
          tone: "warning",
          icon: <ShieldWarning size={13} weight="bold" />,
          title: ELEVATED_DESKTOP_TITLE,
          detail: ELEVATED_DESKTOP_MESSAGE,
        }
      : null,
    { placement: "docked", priority: APP_BANNER_PRIORITY.app },
  );

  // The GitHub status of the scope on screen. In the render that switches tabs
  // the effect above has not run yet: show the new scope's last status, never
  // the scope the window just left.
  const shownGithubStatus = githubStatusIdentity == null
    ? null
    : githubStatusIdentityRef.current?.key === githubStatusIdentity.key
      ? githubStatus
      : readKeptGithubStatus(githubStatusByScopeRef.current, githubStatusIdentity);

  const hasAnyAiProvider = useMemo(() => {
    return hasConfiguredAiProvider(aiStatus);
  }, [aiStatus]);
  const freeModelsReady = aiStatus?.freeModels?.nothingSignedIn === true && aiStatus.opencodeBinaryInstalled === true;

  const commandPaletteBinding = useMemo(
    () => getEffectiveBinding(keybindings, "commandPalette.open", "Mod+K"),
    [keybindings],
  );

  // Initialize zoom from localStorage on mount (uses Electron webFrame)
  useEffect(() => {
    try {
      const clamped = getStoredZoomLevel();
      const zoomLevel = displayZoomToLevel(clamped);
      window.ade.zoom.setLevel(zoomLevel);
      applyShellHeaderInset(clamped);
      syncNativeTitleBar({ displayZoom: clamped });
    } catch {
      // ignore
    }
  }, []);

  // Mod+1..5 and Mod+B act on the project surface, so they are off while the
  // welcome page, Chats, Browser, or the account page is in front.
  useProjectSidebarShortcuts({
    enabled: Boolean(project?.rootPath) && !showWelcome && !isPersonalChatsRoute && !isBrowserRoute && !isMusicRoute && !isAccountRoute,
    projectRoot: currentProjectRoot,
    keybindings,
    navigate,
    sidebarLocked: isSettingsRoute(location.pathname),
  });

  /** `⌃Tab` with nothing to cycle: open the palette on its project picker. */
  const openProjectPicker = useCallback(() => {
    setCommandIntent("project-browse");
    setCommandOpen(true);
  }, []);

  // ⇧⌃Tab / ⌃Tab switch project tabs from any page, the way tabs switch
  // everywhere else. The projects are the window's top level, so this one is
  // not scoped to a route.
  useProjectTabShortcuts({
    enabled: Boolean(project?.rootPath),
    keybindings,
    onOpenProjectPicker: openProjectPicker,
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!eventMatchesBinding(e, commandPaletteBinding)) return;
      e.preventDefault();
      // A plain open always starts in the palette's default mode; only the
      // project picker's own entry points ask for browse mode.
      setCommandIntent("default");
      setCommandOpen((prev) => !prev);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [commandPaletteBinding]);

  // Mod+Shift+B opens the Browser tab from anywhere.
  const isBrowserRouteRef = useRef(isBrowserRoute);
  isBrowserRouteRef.current = isBrowserRoute;
  const openBrowserTab = useCallback(() => {
    setBrowserTabOpen(true);
    if (!isBrowserRouteRef.current) navigate(BROWSER_TAB_ROUTE);
  }, [navigate, setBrowserTabOpen]);
  useOpenMachineTabShortcut(keybindings, BROWSER_TAB_KEYBINDING, browserTabAvailable(), openBrowserTab);

  // Mod+Shift+M opens the Music tab from anywhere, the same way. The top-bar
  // mini player and the home page's Now Playing widget open it through
  // `musicActions.open()`, which lands here.
  const isMusicRouteRef = useRef(isMusicRoute);
  isMusicRouteRef.current = isMusicRoute;
  const openMusicTab = useCallback(() => {
    setMusicTabOpen(true);
    if (!isMusicRouteRef.current) navigate(MUSIC_TAB_ROUTE);
  }, [navigate, setMusicTabOpen]);
  useEffect(() => {
    setMusicTabOpener(openMusicTab);
    return () => setMusicTabOpener(null);
  }, [openMusicTab]);
  useOpenMachineTabShortcut(keybindings, MUSIC_TAB_KEYBINDING, musicTabAvailable(), openMusicTab);

  const tintClass = useMemo(() => {
    const tintMap: Record<string, string> = {
      "/activity": "tab-tint-work",
      "/attention": "tab-tint-work",
      "/lanes": "tab-tint-lanes",
      "/files": "tab-tint-files",
      "/work": "tab-tint-work",
      "/prs": "tab-tint-prs",
      "/history": "tab-tint-history",
      "/automations": "tab-tint-automations",
      "/cto": "tab-tint-cto",
      "/settings": "tab-tint-settings",
      "/chats": "tab-tint-work",
      "/bots": "tab-tint-work",
      "/browser": "tab-tint-work",
      "/music": "tab-tint-work",
    };
    return tintMap[primaryTabPath(location.pathname)] ?? "";
  }, [location.pathname]);

  return (
    <div
      className={cn(
        "text-fg overflow-hidden flex flex-col bg-bg",
        // Hosted web and the Vite mock zoom <body> and inverse-size it.
        // `h-screen` is 100vh in unzoomed viewport pixels, so CSS zoom would
        // paint the shell larger than the window and clip the launch shelf
        // and chat column. Electron keeps h-screen: webFrame shrinks 100vh.
        isCssZoomedBrowserSurface() ? "h-full w-full" : "h-screen w-screen",
      )}
    >
      <div className="shrink-0 relative z-20">
        <ShellTopBar
          personalChatsRouteActive={isPersonalChatsRoute}
          browserRouteActive={isBrowserRoute}
          musicRouteActive={isMusicRoute}
          sharedLaneGrantId={sharedLaneGrantId}
          accountRouteActive={isAccountRoute}
          settingsRouteActive={location.pathname === "/settings"}
          projectSidebarLocked={isSettingsRoute(location.pathname)}
          onNavigate={(path, opts) => navigate(path, opts)}
          onOpenActivityPane={() => setActivityPaneOpen(true)}
        />
      </div>

      {/*
        The one banner host, outside every project condition so account and
        app-level banners reach the welcome screen too. The components below
        render nothing: each registers its banners with the host, which owns
        order (account, project, app, outage, integration), the two-banner cap
        and dismissal. With a project open it draws into that project's
        content column instead, to the right of the project sidebar.
      */}
      {import.meta.env.MODE !== "demo" ? <AppBannerHost /> : null}
      <React.Suspense fallback={null}>
        {!isWebClientMode() ? <ProjectMoveHost /> : null}
        <ProjectNameDialogHost />
      </React.Suspense>
      <ProjectTransitionErrorAlert />
      {import.meta.env.MODE !== "demo" ? (
        <>
          <AccountSignedOutBanner navigate={navigate} />
          <PrivacyPolicyUpdateNotice />
          <CloudSignInEndNotice navigate={navigate} />
        </>
      ) : null}
      {!isWebClientMode() && import.meta.env.MODE !== "demo" ? (
        <React.Suspense fallback={null}>
          <AutoUpdateBanner />
          <AppBundleOwnershipBanner />
          <BrainRecoveryNotice />
          <BrainRestartNotice />
        </React.Suspense>
      ) : null}
      {import.meta.env.MODE !== "demo" ? <AppFallbackBanner /> : null}
      {/* Not keyed by the tab: it keys its own App reads by folder and reader
          copy, so a tab switch re-registers nothing that did not change. */}
      {import.meta.env.MODE !== "demo" && !showWelcome && project?.rootPath ? (
        <IntegrationBanners
          machineId={machineIdForBinding(projectBinding)}
          currentProjectRoot={currentProjectRoot}
          githubStatus={shownGithubStatus}
          hasAnyAiProvider={hasAnyAiProvider}
          freeModelsReady={freeModelsReady}
          aiStatusLoaded={aiStatusLoaded && aiStatus !== null && aiStatus.placeholder !== true}
          relayHealth={syncRelayHealth}
          accountDirectoryNoReply={accountDirectoryNoReply}
          navigate={navigate}
        />
      ) : null}
      {import.meta.env.MODE !== "demo" && !showWelcome && project?.rootPath ? (
        <AppShellSituationalSuggestions
          projectRoot={project.rootPath}
          projectBinding={projectBinding}
          githubStatus={shownGithubStatus}
          navigate={navigate}
        />
      ) : null}
      <AppShellBackgroundHooks navigate={navigate} activityPaneOpen={activityPaneOpen} />
      <AppShellProjectBannerHooks
        projectRoot={project?.rootPath ?? null}
        activeProjectRoot={currentProjectRoot}
        projectBinding={projectBinding}
        showWelcome={showWelcome}
        isRemoteProject={isRemoteProject}
        isWorkAdjacentRoute={isWorkAdjacentRoute}
        navigate={navigate}
      />
      {/* One ask after ten minutes of use; desktop-only (web has no surveys bridge). */}
      {!isWebClientMode() && import.meta.env.MODE !== "demo" ? (
        <React.Suspense fallback={null}>
          <SurveyHost />
        </React.Suspense>
      ) : null}
      {/* "You're on Plus": once, when an ADE Cloud plan is bought or moved up. Renders nothing. */}
      {import.meta.env.MODE !== "demo" ? <CloudPlanMomentWatcher /> : null}

      <div className="flex-1 flex min-h-0">
        <main className={cn("relative flex flex-col min-h-0 min-w-0 flex-1", tintClass)}>
          <TabBackground />
          <div
            className="relative z-[1] min-h-0 flex-1 w-full"
            data-tab-revisit={!isFirstVisit || undefined}
          >
            {children}
          </div>
          <AppShellToastViewport />
        </main>
      </div>

      {activityPaneOpen ? (
        <React.Suspense fallback={null}>
          <ActivityPane open={activityPaneOpen} onClose={() => setActivityPaneOpen(false)} />
        </React.Suspense>
      ) : null}

      <QuickSlotsHost />
      {commandOpen ? (
        <React.Suspense fallback={null}>
          <CommandPalette
            open={commandOpen}
            intent={commandIntent}
            onOpenChange={(open) => {
              setCommandOpen(open);
              if (!open) setCommandIntent("default");
            }}
          />
        </React.Suspense>
      ) : null}
      <IssueSheetHost />
      <IssueCreateHost />
      <IssueLaunchHost />
      {!isWebClientMode() ? (
        <React.Suspense fallback={null}>
          {/* Shell level: the capture arrives from the main process while ADE is
              in the BACKGROUND, so nothing mounted by a tab could be listening
              when it lands. */}
          <GlobalCaptureGestureHost />
          {/* What the quick prompt pop-up hands this window (the chat it
              started, a Settings page); it comes from outside DAEX, so this
              listens at shell level too. */}
          <QuickPromptOpenListener />
          <QuickPromptKeyBanner />
          <NotchDesk />
        </React.Suspense>
      ) : null}
      <WorktreeOpenDialogHost />
    </div>
  );
}
