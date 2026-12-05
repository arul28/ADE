import { sameRepositoryNow } from "../../state/accountProjectListStore";
import React from "react";
import { useAccountSettingsSync } from "../../lib/useAccountSettingsSync";
import {
  BrowserRouter,
  HashRouter,
  type Location,
  Navigate,
  parsePath,
  Route,
  Routes,
  UNSAFE_LocationContext as RouterLocationContext,
  UNSAFE_RouteContext as RouterRouteContext,
  useLocation,
  useNavigate
} from "react-router-dom";
import { openLaneShareByGrantId } from "../laneShare/guest/laneShareOpen";
import { shallow } from "zustand/shallow";
import { useShallow } from "zustand/react/shallow";

import { AppShell } from "./AppShell";
import {
  ACCOUNT_SETTINGS_ROUTE,
  isMachineSelectableSettingsTab,
  resolveSettingsTab,
  settingsEntryById,
} from "../settings/settingsManifest";
import { openPlaceById } from "../../../shared/openPlaces";
import { THIS_MACHINE_ID } from "../../../shared/machineIdentity";
import { openConnectionsPanel } from "../../lib/connectionsPanel";
import type {
  InboundDeeplinkDispatchOptions,
  InboundDeeplinkTarget,
} from "./InboundDeeplinkModal";
import { DialogHost } from "../ui/dialog/confirm";
import { CrossRepoPrBanner } from "./CrossRepoPrBanner";
const ProjectRecoveryScreen = React.lazy(() => import("./ProjectRecoveryScreen").then((module) => ({ default: module.ProjectRecoveryScreen })));
const ProjectHostRecoveryScreen = React.lazy(() => import("./ProjectHostRecoveryScreen").then((module) => ({ default: module.ProjectHostRecoveryScreen })));
const ProjectHostStartingBanner = React.lazy(() => import("./ProjectHostRecoveryScreen").then((module) => ({ default: module.ProjectHostStartingBanner })));
import { PageErrorBoundary } from "./PageErrorBoundary";
import { ProjectSidebar } from "./projectSidebar/ProjectSidebar";
import { ProjectSidebarHold, ProjectSidebarSlotProvider } from "./projectSidebar/ProjectSidebarSlot";
import { useAppBannerAnchorRef } from "../ui/notice/appBannerAnchor";
// Home loads when a window has no project, not with every launch (its tool
// logos alone are a few hundred KB).
const ProjectHomePage = React.lazy(() => import("../projects/ProjectHomePage").then((module) => ({ default: module.ProjectHomePage })));
const ProjectWelcomePage = React.lazy(() => import("../projects/ProjectWelcomePage").then((module) => ({ default: module.ProjectWelcomePage })));
// Modals, overlays, and desktop-only hosts load on demand so the initial
// signed-in bundle stays lean.
const AppleRenderHost = React.lazy(() => import("../apple/AppleRenderHost").then((module) => ({ default: module.AppleRenderHost })));
const InboundDeeplinkModal = React.lazy(() => import("./InboundDeeplinkModal").then((module) => ({ default: module.InboundDeeplinkModal })));
const LaneShareSheetHost = React.lazy(() => import("../laneShare/LaneShareSheetHost").then((module) => ({ default: module.LaneShareSheetHost })));
const BrowserAgentAccessPromptHost = React.lazy(() => import("./BrowserAgentAccessPrompt").then((module) => ({ default: module.BrowserAgentAccessPromptHost })));
const QuitPromptHost = React.lazy(() => import("./QuitPromptHost").then((module) => ({ default: module.QuitPromptHost })));
const GitFolderTrustPromptHost = React.lazy(() => import("./GitFolderTrustPrompt").then((module) => ({ default: module.GitFolderTrustPromptHost })));
const LeftoverWorktreeDialogHost = React.lazy(() => import("../lanes/LeftoverWorktreeDialogHost").then((module) => ({ default: module.LeftoverWorktreeDialogHost })));
const ClipboardDeeplinkBanner = React.lazy(() => import("./ClipboardDeeplinkBanner").then((module) => ({ default: module.ClipboardDeeplinkBanner })));
const OnboardingBootstrap = React.lazy(() => import("../onboarding/OnboardingBootstrap").then((module) => ({ default: module.OnboardingBootstrap })));
const OnboardingTourHost = React.lazy(() => import("../onboarding/tour/OnboardingTourHost").then((module) => ({ default: module.OnboardingTourHost })));
const OnboardingHintHost = React.lazy(() => import("../onboarding/hints/OnboardingHintHost").then((module) => ({ default: module.OnboardingHintHost })));
import { AdeTipsDialogHost } from "../onboarding/tips/AdeTipsDialogHost";
import {
  isHintOpen,
  isTourOpen,
  ONBOARDING_HINT_IDS,
  readOnboardingProgress,
  subscribeOnboardingProgress,
} from "../../onboarding/onboardingProgress";
import { useOnboardingSync } from "../../onboarding/onboardingSync";
const SpotlightHost = React.lazy(() => import("../onboarding/spotlight/SpotlightHost").then((module) => ({ default: module.SpotlightHost })));
const FoundFeatureToastHost = React.lazy(() => import("../onboarding/tips/FoundFeatureToasts").then((module) => ({ default: module.FoundFeatureToastHost })));
import { LaunchGate } from "../onboarding/LaunchGate";
import { UpdateRequiredGate } from "./UpdateRequiredGate";
import { subscribeWhatsNewRequests, whatsNewRequested } from "../announcements/whatsNewEvents";
import { serializeProjectRoute, useProjectRouteOwnership } from "./useProjectRouteOwnership";
import { linearIssueRef } from "../../../shared/issueRefs";
import { openIssueRef } from "../../lib/issueNavigation";
import { openLaneInLanesTabPath, openLaneOnMachinePath } from "../../lib/laneNavigation";
import { isWebClientMode } from "../../lib/webClientMode";
import { whenBootPriorityOpen } from "../../webclient/adapter/infra/bootPriority";
import { preloadRoute, registerRoutePreload, scheduleQuietRoutePreload } from "../../lib/routePreload";
import { hydrateFastModeEnabled } from "../../lib/fastModePolicy";
import { cn } from "../ui/cn";
import { isInParkedSurface, parkedSurfaceProps, useParkedSurfaceFocus } from "../../lib/parkedSurface";
import { ProjectPageScope, usePageReadGateOwner } from "./pageReadGate";
import { useRemoteOpenStillConnecting } from "./useRemoteOpenWait";
import { AppearanceRoot } from "./AppearanceRoot";
import { AppearanceScheduleHost } from "./AppearanceScheduleHost";
import { fgTint } from "../lanes/laneDesignTokens";
import { WorkLoadingFallback } from "./EarlyWorkComposer";
import { whenEarlyComposerSettled } from "../../lib/earlyComposer";
import {
  originUrlForBinding,
  rememberedLocalOrigin,
  subscribeProjectOriginMemory,
} from "../lanes/laneMachines";

function createPreloadableRoute<TProps extends object>(
  loadModule: () => Promise<{ default: React.ComponentType<TProps> }>,
) {
  let resolved: React.ComponentType<TProps> | null = null;
  let loadPromise: Promise<{ default: React.ComponentType<TProps> }> | null = null;
  const load = () => {
    if (!loadPromise) {
      loadPromise = loadModule().then((module) => {
        resolved = module.default;
        return module;
      });
    }
    return loadPromise;
  };
  const LazyComponent = React.lazy(load);
  const Component = (props: TProps) => {
    const Resolved = resolved;
    const routeProps = props as object;
    return Resolved
      ? React.createElement(Resolved as React.ComponentType<object>, routeProps)
      : React.createElement(LazyComponent as unknown as React.ComponentType<object>, routeProps);
  };
  return { Component, preload: load };
}

// "What's new" (its pages and the bundled release notes) loads after the first
// paint settles, or at once when something asks for it (`whatsNewEvents`).
const AnnouncementsHost = React.lazy(() =>
  import("../announcements/AnnouncementsHost").then((m) => ({ default: m.AnnouncementsHost }))
);

function AnnouncementsHostLoader() {
  const [load, setLoad] = React.useState(() => whatsNewRequested());
  React.useEffect(() => {
    if (load) return undefined;
    const unsubscribe = subscribeWhatsNewRequests(() => setLoad(true));
    // A request made between the first render and this subscription.
    if (whatsNewRequested()) {
      setLoad(true);
      return unsubscribe;
    }
    const idleWindow = window as Window & {
      requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    let cancelScheduled: () => void;
    if (typeof idleWindow.requestIdleCallback === "function") {
      const handle = idleWindow.requestIdleCallback(() => setLoad(true), { timeout: 3_000 });
      cancelScheduled = () => idleWindow.cancelIdleCallback?.(handle);
    } else {
      const handle = window.setTimeout(() => setLoad(true), 1_500);
      cancelScheduled = () => window.clearTimeout(handle);
    }
    return () => {
      unsubscribe();
      cancelScheduled();
    };
  }, [load]);
  if (!load) return null;
  return (
    <React.Suspense fallback={null}>
      <AnnouncementsHost />
    </React.Suspense>
  );
}

const lanesRoute = createPreloadableRoute<{ active?: boolean }>(() =>
  import("../lanes/LanesPage").then((m) => ({ default: m.LanesPage }))
);
const LanesPage = lanesRoute.Component;
const preloadLanesPage = lanesRoute.preload;
const filesRoute = createPreloadableRoute<{ active?: boolean }>(() =>
  import("../files/FilesTab").then((m) => ({ default: m.FilesTab }))
);
const FilesTab = filesRoute.Component;
const preloadFilesTab = filesRoute.preload;
const workRoute = createPreloadableRoute<{ active?: boolean }>(() =>
  import("../terminals/TerminalsPage")
    // A word the early prompt box is composing (IME) finishes there before the
    // Work page replaces it (`whenEarlyComposerSettled`).
    .then((m) => whenEarlyComposerSettled().then(() => ({ default: m.TerminalsPage })))
);
const TerminalsPage = workRoute.Component;
const preloadTerminalsPage = workRoute.preload;
const prsRoute = createPreloadableRoute<{ active?: boolean }>(() =>
  import("../prs/PRsPage").then((m) => ({ default: m.PRsPage }))
);
const PRsPage = prsRoute.Component;
const preloadPrsPage = prsRoute.preload;
const HistoryPage = React.lazy(() =>
  import("../history/HistoryPage").then((m) => ({ default: m.HistoryPage }))
);
const AutomationsPage = React.lazy(() =>
  import("../automations/AutomationsPage").then((m) => ({ default: m.AutomationsPage }))
);
const SettingsPage = React.lazy(() =>
  import("./SettingsPage").then((m) => ({ default: m.SettingsPage }))
);
const LaneShareGuestPage = React.lazy(() =>
  import("../laneShare/guest/LaneShareGuestPage").then((m) => ({ default: m.LaneShareGuestPage }))
);
// The Scouts tab: DAEX Scouts and the chats with no project (it replaced the Chats tab).
const BotsPage = React.lazy(() =>
  import("../bots/BotsPage").then((m) => ({ default: m.BotsPage }))
);
const BrowserPage = React.lazy(() =>
  import("../browser/BrowserPage").then((m) => ({ default: m.BrowserPage }))
);
const MusicPage = React.lazy(() =>
  import("../music/MusicPage").then((m) => ({ default: m.MusicPage }))
);
const AccountPage = React.lazy(() =>
  import("../account/AccountPage").then((m) => ({ default: m.AccountPage }))
);
const ctoRoute = createPreloadableRoute<{ active?: boolean; warm?: boolean }>(() =>
  import("../cto/CtoPage").then((m) => ({ default: m.CtoPage }))
);
const CtoPage = ctoRoute.Component;
const preloadCtoPage = ctoRoute.preload;
// The tab buttons load these on hover or focus (`preloadRoute`).
registerRoutePreload("/work", preloadTerminalsPage);
registerRoutePreload("/lanes", preloadLanesPage);
registerRoutePreload("/files", preloadFilesTab);
registerRoutePreload("/prs", preloadPrsPage);
registerRoutePreload("/cto", preloadCtoPage);
/** The tabs whose code loads after launch, when the person stops for a moment. */
const OTHER_TAB_ROUTE_PATHS = ["/lanes", "/files", "/prs", "/cto"] as const;
/** Once per window: the quiet-time load of `OTHER_TAB_ROUTE_PATHS`. */
let otherTabRoutesPreload: "waiting" | "scheduled" | "done" = "waiting";
import { isBotsTabRoute, isLegacyChatsRoute } from "../../lib/botsRoute";
import {
  AppStoreProvider,
  createProjectAppStore,
  hasKnownProjectInfo,
  hydrateProjectAppStore,
  releaseProjectAppStore,
  retainProjectAppStoreState,
  selectActiveProjectRoot,
  selectActiveProjectStateKey,
  useAppStore,
  type AppStoreApi,
} from "../../state/appStore";
import { adeCloudProjectForTabId } from "../../state/adeCloudTabs";
import { adeCloudBinding, isAdeCloudBinding, openAdeCloudTabFor } from "../../../shared/adeCloud/binding";
import { normalizeGitRemoteIdentity } from "../../../shared/crossMachineHandoff";
import { getDirtyFileTextForWindow } from "../../lib/dirtyWorkspaceBuffers";
import { markFoundHere } from "../../onboarding/foundFeatures";
import { filesProjectCacheKey, releaseFilesProjectCaches } from "../files/v2/filesTreeCache";
import { getAiStatusCached } from "../../lib/aiDiscoveryCache";
import { dispatchWorkSurfaceRevealed } from "../terminals/workSurfaceVisibility";
import { requestWorkTool } from "../terminals/workToolRequests";
import { useWorkToolShowRequestListener } from "../../lib/workToolShowRequests";
import {
  ADE_NAVIGATE_TARGET_EVENT,
  ADE_OPEN_BUILT_IN_BROWSER_EVENT,
  ADE_OPEN_DEEPLINK_EVENT,
  setWindowRuntimeBinding,
  type NavigateTargetDetail,
  type OpenDeeplinkDetail,
} from "../../lib/openExternal";
import { isBrowserTabRoute } from "../browser/browserTab";
import { isMusicTabRoute } from "../music/musicTab";
import {
  githubRepoSlugsEqual,
  parseGithubRemoteUrl,
  type GithubRepoSlug,
} from "../../../shared/githubRemote";
import {
  accountProjectIdOfTarget,
  deeplinkToNavigationTarget,
  isValidRepoRelativePath,
  ownershipOfTarget,
  parseDeeplink,
} from "../../../shared/deeplinks";
import { dismissToast, READABLE_TOAST_DURATION_MS, showToast } from "./toast/toastStore";
import { cloudKeptLaneSettingsPath, isCloudLaneKeptWithoutComputer } from "../cloudLane/cloudLaneActions";
import { buildPrsRouteSearch } from "../prs/prsRouteState";
import { CloudViewsShownContext, requestCloudSavedChatsRead, useCrossMachineLaneSync } from "../../state/crossMachineLanes";
import { useTabCopyPin } from "../../state/repositoryScope";
import { useTabLaneListFollowsLifecycle } from "../../hooks/useLaneListInvalidation";
import { runFirstLoadWithRetry } from "../../lib/firstLoadRetry";
import { useHomeAppEffects } from "../home/useHomeAppEffects";
import { BootSplashReveal, useBootSplashHold } from "./BootSplashReveal";
import { findOnOtherMachines, readOtherMachines, waitForSavedCopyListing, type OtherMachines } from "../../lib/otherMachineNavigation";
import { SAVED_CHAT_OPEN_FAILED_MESSAGE } from "../../../shared/savedChatRoute";
import type {
  AppNavigationFailure,
  AppNavigationRequest,
  AppNavigationTarget,
  OpenProjectBinding,
  ProjectFindForRepoResult,
  ProjectInfo,
} from "../../../shared/types";
import { BRAND } from "../../../shared/brand";

// Use path-based routes on http(s) (Vite in Chrome, Cursor Simple Browser, etc.).
// Use hash routes for non-http(s) surfaces (e.g. packaged Electron `file://`) where
// the history API is not tied to a normal origin.
// Relying only on `__adeBrowserMock` breaks when the flag is not set at module-eval
// time, which can strand Cursor's embedded browser on a single path.
// A build served from a sub-path (the public demo at `/demo/`) also uses hash
// routes, so in-app paths never leave that sub-path.
const usesBrowserRouter =
  typeof window !== "undefined" &&
  (window.location.protocol === "http:" || window.location.protocol === "https:") &&
  import.meta.env.BASE_URL === "/";
const Router = usesBrowserRouter ? BrowserRouter : HashRouter;

const StartupSplashScreen = (
  <div className="flex h-full w-full flex-col items-center justify-center relative overflow-hidden" style={{ background: "var(--color-bg)" }}>
    <div className="relative z-10 flex flex-col items-center animate-fade-in-up">
      {/* The canvas paints the page colour itself, so no glow sits behind it. */}
      <BootSplashReveal tileSize={300} className="mb-2 h-[460px] w-[520px] max-h-[58vh] max-w-[80vw]" />
      <div className="flex flex-col items-center gap-2">
        <div className="text-xl font-bold tracking-tight text-fg">Starting {BRAND.NAME}</div>
        <div className="text-[12px] font-mono text-muted-fg/70 animate-pulse">Initializing local workspace...</div>
      </div>
    </div>
  </div>
);

const RouteLoadingFallback = (
  <div
    className="flex h-full min-h-0 w-full flex-col"
    style={{ background: "var(--color-bg)" }}
    role="status"
    aria-label="Loading tab"
  >
    <div
      className="flex h-14 shrink-0 items-center gap-3 px-5"
      style={{ borderBottom: "1px solid var(--color-border)", background: fgTint(3) }}
    >
      <div className="h-4 w-28 animate-pulse rounded bg-muted/40" />
      <div className="h-4 w-16 animate-pulse rounded bg-muted/30" />
      <div className="ml-auto h-7 w-24 animate-pulse rounded-md bg-muted/30" />
    </div>
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(180px,260px)_minmax(0,1fr)]">
      <div className="min-h-0 space-y-2 border-r border-border p-3">
        {[0, 1, 2, 3, 4].map((index) => (
          <div
            key={`route-fallback-list-${index}`}
            className="h-10 animate-pulse rounded-md"
            style={{ background: fgTint(5) }}
          />
        ))}
      </div>
      <div className="grid min-h-0 grid-cols-2 gap-3 p-4">
        {[0, 1, 2, 3].map((index) => (
          <div
            key={`route-fallback-panel-${index}`}
            className="animate-pulse rounded-lg border border-border"
            style={{ background: fgTint(4) }}
          />
        ))}
      </div>
    </div>
  </div>
);

/**
 * Used by React.lazy Suspense boundaries while route chunks load. The web
 * client has its own start screens, so the logo reveal (and its "local
 * workspace" line) never plays there.
 */
const GuardLoadingFallback = isWebClientMode() ? RouteLoadingFallback : StartupSplashScreen;

const LazyFallback = RouteLoadingFallback;

/**
 * The Work tab's own placeholder while its chunk loads (`WorkLoadingFallback`):
 * shaped like the chat it is about to show, or, for an empty new chat, the
 * new-chat screen with a prompt box that already takes typing.
 */

function isWorkRoutePath(pathname: string): boolean {
  return pathname === "/work" || pathname.startsWith("/work/");
}

function isLanesRoutePath(pathname: string): boolean {
  return pathname === "/lanes" || pathname.startsWith("/lanes/");
}

/**
 * Project Home, CTO and History open over the page you were on: they fill the main area,
 * and that page stays mounted behind them with its list still in the sidebar.
 */
function isOverlayRoutePath(pathname: string): boolean {
  return pathname === "/home" || pathname === "/cto" || pathname.startsWith("/cto/")
    || pathname === "/history" || pathname.startsWith("/history/");
}

/**
 * The page an overlay holds when the app opens straight onto it, so the
 * sidebar is never empty. History is driven by the lane list, so it holds
 * Lanes; CTO holds Work.
 */
function defaultHeldRouteForOverlay(pathname: string): string {
  return pathname === "/history" || pathname.startsWith("/history/") ? "/lanes" : "/work";
}

const WARM_PROJECT_SURFACE_LIMIT = 8;
const EMPTY_PROJECT_TAB_ROOTS: string[] = [];
const EMPTY_PROJECT_INFO_BY_ROOT: Record<string, ProjectInfo> = {};

/**
 * The binding of a project folder on this computer. `ProjectInfo` has no git
 * origin, so the binding takes the one the recents remember for the folder.
 * Without it, a local GitHub repository reads as "this computer only" and its
 * copies on other computers do not show.
 */
function localProjectBindingForProject(project: ProjectInfo): OpenProjectBinding {
  const binding: OpenProjectBinding = {
    kind: "local",
    key: `local:${project.rootPath}`,
    rootPath: project.rootPath,
    displayName: project.displayName,
  };
  const gitOriginUrl = originUrlForBinding(binding);
  return gitOriginUrl ? { ...binding, gitOriginUrl } : binding;
}


function serializeRouterLocation(location: Pick<Location, "pathname" | "search" | "hash">): string {
  return `${location.pathname || "/work"}${location.search ?? ""}${location.hash ?? ""}`;
}

/** The router's location context with a location built from `route` (no state, key "default", as `<Routes location="…">` builds one). */
function locationContextForRoute(
  base: React.ContextType<typeof RouterLocationContext>,
  route: string,
): React.ContextType<typeof RouterLocationContext> {
  const parsed = parsePath(route);
  const location: Location = {
    pathname: parsed.pathname || "/work",
    search: parsed.search ?? "",
    hash: parsed.hash ?? "",
    state: null,
    key: "default",
  };
  return { ...base, location };
}

type ProjectSurfaceEntry = {
  surfaceKey: string;
  project: ProjectInfo;
  binding: OpenProjectBinding;
};

function browserEventProjectRoot(value: unknown): string | null | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if ("collectionProjectRoot" in record) {
    const root = record.collectionProjectRoot;
    return typeof root === "string" && root.trim().length > 0 ? root : null;
  }
  return browserEventProjectRoot(record.status);
}

function browserEventMatchesProject(event: unknown, projectRoot: string | null): boolean {
  const root = browserEventProjectRoot(event);
  if (root === undefined) return projectRoot == null;
  if (!projectRoot) return root === null;
  return root === projectRoot;
}

function hideBuiltInBrowserView(projectRoot: string | null): void {
  const browser = window.ade?.builtInBrowser;
  if (!browser) return;
  const scope = projectRoot ? { projectRoot } : {};
  void browser.stopInspect(scope).catch(() => {});
  void browser.setBounds({
    ...scope,
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    visible: false,
  }).catch(() => {});
}

function projectNameFromRoot(rootPath: string | null | undefined): string | null {
  if (!rootPath) return null;
  const segments = rootPath.split(/[\\/]/).filter(Boolean);
  return segments[segments.length - 1] ?? rootPath;
}

/** `onCancel`: a first remote open that is taking long gives it up (`cancelRemoteOpen`). */
function ProjectTransitionVeil({ label, onCancel }: { label: string; onCancel?: () => void }) {
  return (
    <div
      data-testid="project-transition-veil"
      className="absolute inset-0 z-30 flex items-center justify-center bg-bg/95 text-fg backdrop-blur-sm"
      aria-live="polite"
      aria-busy="true"
    >
      <div className="flex items-center gap-2 rounded-md border border-border/70 bg-card/95 px-3 py-2 text-[12px] font-medium shadow-2xl">
        <span
          aria-hidden="true"
          className="h-3 w-3 shrink-0 animate-spin rounded-full border border-muted-fg/40 border-t-accent"
        />
        <span className="max-w-[320px] truncate">{label}</span>
        {onCancel ? (
          <button
            type="button"
            className="ade-shell-control ml-1 rounded px-2 py-0.5 text-[12px] font-medium"
            data-variant="ghost"
            onClick={onCancel}
          >
            Cancel
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The pages that stay mounted (parked) while their project is not in front, so
 * a switch back shows them as they were: same nodes, scroll and selection, and
 * a quiet revalidate instead of an empty list that refills.
 *
 * A page joins only once it is inert while parked: with `active` false (and
 * `ProjectPageShownContext` false) it makes no call, keeps no timer, poll,
 * subscription or global key handler, opens no portal, and every call it makes
 * when shown again carries its own project's pin. That is the bug the old
 * `active &&` gate was added for: a hidden surface calling the front tab's
 * machine. A kept page keys its reads on `pageReadGate.tsx` (a show inside
 * `PARKED_FRESH_MS` reads nothing) and its menus and dialogs on
 * `ProjectPageShownContext`. The pages not listed stay gated and repaint from
 * their caches:
 * - Files: the workbench disposes its Monaco models when it goes inactive, and
 *   an editor kept mounted over a disposed model is unproven. Its remount
 *   already paints from the tree and file caches in its first frame.
 * - Settings, Automations, CTO, History: sections and the CTO chat keep
 *   focus listeners and chat subscriptions that do not read `active`.
 */
const KEPT_PARKED_PAGE_PATHS: ReadonlySet<string> = new Set(["/prs", "/lanes"]);

function isKeptParkedPagePath(pagePath: string | null): boolean {
  if (pagePath == null) return false;
  // Lanes routes carry the lane (`/lanes/<id>`); the page is the same one.
  return KEPT_PARKED_PAGE_PATHS.has(pagePath) || isLanesRoutePath(pagePath);
}

/** The front project and the three shown most recently keep their page. */
const KEPT_PAGE_SURFACE_LIMIT = 4;

function ProjectRouteContent({ active, keepPage, route }: { active: boolean; keepPage: boolean; route: string }) {
  const bannerAnchorRef = useAppBannerAnchorRef(active);
  const navigate = useNavigate();
  const projectRoot = useAppStore(selectActiveProjectRoot);
  const setWorkViewState = useAppStore((s) => s.setWorkViewState);
  const workSurfaceRef = React.useRef<HTMLDivElement | null>(null);
  const lanesSurfaceRef = React.useRef<HTMLDivElement | null>(null);
  const pageSurfaceRef = React.useRef<HTMLDivElement | null>(null);
  const pathname = route.split(/[?#]/, 1)[0] || "/work";
  const isWorkRoute = isWorkRoutePath(pathname);
  const isLanesRoute = isLanesRoutePath(pathname);
  const overlayOpen = isOverlayRoutePath(pathname);
  // The last page route that was not CTO or History. While one of those is
  // open, this page stays mounted (hidden) and holds the sidebar. When the app
  // opens straight onto CTO or History, it holds that overlay's default page,
  // so the sidebar shows a list instead of an empty pane.
  const [heldRoute, setHeldRoute] = React.useState<string>(() => overlayOpen ? defaultHeldRouteForOverlay(pathname) : route);
  const pageRoute = overlayOpen ? heldRoute : route;
  const pagePath = pageRoute ? pageRoute.split(/[?#]/, 1)[0] || "/work" : null;
  // `<Routes location="…">` gives every page under it a location built from
  // that string: no `state`, and the key "default". A navigation's `state` (the
  // file a click wants open, a draft to show) only reaches the page when the
  // real location goes in, so it does whenever it is the route on screen.
  const liveLocation = useLocation();
  const pageLocation = pageRoute && serializeProjectRoute(liveLocation) === pageRoute ? liveLocation : pageRoute;
  const heldWork = overlayOpen && pagePath != null && isWorkRoutePath(pagePath);
  const heldLanes = overlayOpen && pagePath != null && isLanesRoutePath(pagePath);
  const [workRoute, setWorkRoute] = React.useState(() => isWorkRoute ? route : "/work");
  const [workMounted, setWorkMounted] = React.useState(isWorkRoute);
  const [lanesRoute, setLanesRoute] = React.useState(() => isLanesRoute ? route : "/lanes");
  const pageActive = active && !overlayOpen;
  // Parked with another project (or a machine page) in front: the page this
  // project shows stays mounted when it is one of the kept pages.
  const keepParkedPage = !active && keepPage && isKeptParkedPagePath(pagePath);
  const pageMounted = active || keepParkedPage;
  // CTO stays mounted (parked) once opened, like Work: leaving it for a chat
  // and pressing CTO again shows its thread where it was, with no reload.
  const isCtoRoute = pathname === "/cto" || pathname.startsWith("/cto/");
  const [ctoMounted, setCtoMounted] = React.useState(isCtoRoute);
  React.useEffect(() => {
    if (isCtoRoute) setCtoMounted(true);
  }, [isCtoRoute]);
  // The new-chat page's start switch opens the CTO, so the CTO's page is built
  // behind that page while it is idle: the switch then only shows it. It goes
  // when the project leaves the front, so switching projects never waits for it.
  const [ctoWarm, setCtoWarm] = React.useState(false);
  const onNewChatPage = useAppStore((s) => {
    const key = selectActiveProjectStateKey(s);
    return key != null && s.workViewByProject[key]?.activeItemId == null;
  }) && active && isWorkRoute;
  React.useEffect(() => {
    if (!onNewChatPage) setCtoWarm(false);
  }, [onNewChatPage]);
  React.useEffect(() => {
    if (!onNewChatPage) return undefined;
    const timer = window.setTimeout(() => {
      if (!ctoWarm) React.startTransition(() => setCtoWarm(true));
      else {
        const root = workSurfaceRef.current?.querySelector("[data-work-draft-surface]") ?? null;
        void import("../work/startModeCarry").then((m) => {
          if (root?.isConnected && !isInParkedSurface(root)) m.rehearseStartModeSwitch(root);
        });
      }
    }, ctoWarm ? 1_000 : 1_500);
    return () => window.clearTimeout(timer);
  }, [ctoWarm, onNewChatPage]);
  const ctoSurfaceRef = React.useRef<HTMLDivElement | null>(null);
  useParkedSurfaceFocus(ctoSurfaceRef, !isCtoRoute, ctoMounted || ctoWarm);
  // A control in a held list that opens something on its page (a new chat, the
  // new-lane dialog) brings that page back first, the way a chat row does.
  // Stable, so the parked Work surface below does not render again on a
  // switch between two other tabs.
  const heldPageNavRef = React.useRef({ pagePath, navigate });
  heldPageNavRef.current = { pagePath, navigate };
  const showHeldPage = React.useCallback(() => {
    const { pagePath: path, navigate: go } = heldPageNavRef.current;
    if (path) go(path);
  }, []);
  const shouldRenderWork = workMounted || isWorkRoute || heldWork;
  const shouldRenderLanes = pageMounted && (isLanesRoute || heldLanes);
  const visibleWorkRoute = isWorkRoute ? route : workRoute;
  const visibleLanesRoute = isLanesRoute ? route : lanesRoute;
  // `ade ui show` for this project's runtime. Answered here, whatever tab is
  // showing, so the agent hears "held" instead of "no desktop" while the user
  // is somewhere else; the pane showing the chat takes it when it mounts.
  // `ade ui show` requests come from the tab's copy, and the answer goes back there.
  const showRequestPin = useTabCopyPin();
  useWorkToolShowRequestListener(Boolean(active && projectRoot && showRequestPin), showRequestPin);
  // A lane made while this tab is in front (by the CTO, an agent, the CLI)
  // reaches the sidebar's list on Work, CTO and every other page. The Lanes
  // page reads it deeper itself.
  const refreshLanes = useAppStore((s) => s.refreshLanes);
  useTabLaneListFollowsLifecycle({ active: Boolean(active && projectRoot && !isLanesRoute), pin: showRequestPin, refreshLanes });

  // The account's Fast-mode permission, once per window and again whenever the
  // window regains focus (another machine may have turned it on or off). The
  // value starts locked, so a slow or missing brain never unlocks a paid tier.
  React.useEffect(() => {
    void hydrateFastModeEnabled();
    const onFocus = () => {
      void hydrateFastModeEnabled();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  React.useEffect(() => {
    if (!isWorkRoute) return;
    setWorkRoute(route);
    setWorkMounted(true);
  }, [isWorkRoute, route]);

  React.useEffect(() => {
    if (!isLanesRoute) return;
    setLanesRoute(route);
  }, [isLanesRoute, route]);

  React.useEffect(() => {
    if (!overlayOpen) setHeldRoute(route);
  }, [overlayOpen, route]);

  React.useEffect(() => {
    if (active && isWorkRoute) return;
    hideBuiltInBrowserView(projectRoot);
  }, [active, isWorkRoute, projectRoot]);

  React.useEffect(() => {
    if (!active || !projectRoot) return;
    const revealWorkBrowser = () => {
      // Openness is project-wide, so the shell can set it directly. WHICH tool
      // is open is per lane, and only the Work page knows the lane its tools
      // pane is following — so that half is a request the page drains, whether
      // it is already mounted or arrives after this navigate.
      setWorkViewState(projectRoot, { workSidebarOpen: true });
      requestWorkTool("browser");
      if (!isWorkRoute) navigate("/work");
    };
    const handleBrowserEvent = (event: unknown) => {
      if (
        event
        && typeof event === "object"
        && (event as { type?: unknown }).type === "open-request"
        && browserEventMatchesProject(event, projectRoot)
      ) {
        revealWorkBrowser();
      }
    };
    window.addEventListener(ADE_OPEN_BUILT_IN_BROWSER_EVENT, revealWorkBrowser);
    const unsubscribeBrowserEvents = window.ade?.builtInBrowser?.onEvent?.(handleBrowserEvent) ?? null;
    return () => {
      window.removeEventListener(ADE_OPEN_BUILT_IN_BROWSER_EVENT, revealWorkBrowser);
      unsubscribeBrowserEvents?.();
    };
  }, [active, isWorkRoute, navigate, projectRoot, setWorkViewState]);

  useParkedSurfaceFocus(workSurfaceRef, !isWorkRoute, shouldRenderWork);
  useParkedSurfaceFocus(lanesSurfaceRef, !isLanesRoute, shouldRenderLanes);
  useParkedSurfaceFocus(pageSurfaceRef, overlayOpen, pagePath);

  // The Work surface stays mounted behind every other tab. While it is parked
  // its element is the same object and the router values above it are held,
  // so a switch between two other tabs renders nothing in it (not the session
  // list, the open chat or its composer).
  const workShown = active && isWorkRoute;
  const workSurface = React.useMemo(() => (shouldRenderWork ? (
    <ProjectSurfaceRouterScope active={workShown}>
      <Routes location={visibleWorkRoute}>
        <Route path="/work/*" element={
          <div
            ref={workSurfaceRef}
            className="h-full min-h-0 w-full"
            data-ade-work-route=""
            {...parkedSurfaceProps(!isWorkRoute)}
          >
            <PageErrorBoundary>
              <React.Suspense fallback={<WorkLoadingFallback shown={workShown} />}>
                <ProjectSidebarHold held={heldWork} onShowPage={showHeldPage}>
                  <CloudViewsShownContext.Provider value={workShown}>
                    <TerminalsPage active={workShown} />
                  </CloudViewsShownContext.Provider>
                </ProjectSidebarHold>
              </React.Suspense>
            </PageErrorBoundary>
          </div>
        } />
      </Routes>
    </ProjectSurfaceRouterScope>
  ) : null), [heldWork, isWorkRoute, shouldRenderWork, showHeldPage, visibleWorkRoute, workShown]);

  const lanesSurface = shouldRenderLanes ? (
    <Routes location={visibleLanesRoute}>
      <Route path="/lanes/*" element={
        <div
          ref={lanesSurfaceRef}
          className="ade-project-page h-full min-h-0 w-full"
          {...parkedSurfaceProps(!isLanesRoute)}
        >
          <PageErrorBoundary>
            <React.Suspense fallback={LazyFallback}>
              <ProjectSidebarHold held={heldLanes} onShowPage={showHeldPage}>
                <CloudViewsShownContext.Provider value={active && isLanesRoute}>
                  <ProjectPageScope shown={active && isLanesRoute}>
                    <LanesPage active={active && isLanesRoute} />
                  </ProjectPageScope>
                </CloudViewsShownContext.Provider>
              </ProjectSidebarHold>
            </React.Suspense>
          </PageErrorBoundary>
        </div>
      } />
    </Routes>
  ) : null;

  return (
    <ProjectSidebarSlotProvider>
      <div className="relative flex h-full min-h-0 w-full">
        <ProjectSidebar route={route} heldRoute={overlayOpen ? heldRoute : null} />
        {/* App banners draw in the slot at the top of this column (see
            `appBannerAnchor.ts`), so they start to the right of the sidebar. */}
        <div className="ade-project-main relative flex h-full min-h-0 min-w-0 flex-1 flex-col">
          <div ref={bannerAnchorRef} className="relative shrink-0" data-testid="app-banner-slot" />
          <div className="relative min-h-0 w-full flex-1">
            {workSurface}
            {lanesSurface}
            {pageMounted && pageRoute && pagePath && !isWorkRoutePath(pagePath) && !isLanesRoutePath(pagePath) ? (
              <div
                ref={pageSurfaceRef}
                className="ade-project-page h-full min-h-0 w-full"
                {...parkedSurfaceProps(overlayOpen)}
              >
                <ProjectSidebarHold held={overlayOpen}>
                  <ProjectPageScope shown={pageActive}>
                  <Routes location={pageLocation ?? undefined}>
                    <Route path="/" element={<Navigate to="/work" replace />} />
                    <Route path="/onboarding" element={<Navigate to="/work" replace />} />
                    <Route path="/files" element={
                      <PageErrorBoundary>
                        <React.Suspense fallback={LazyFallback}><FilesTab active={pageActive} /></React.Suspense>
                      </PageErrorBoundary>
                    } />
                    <Route path="/prs" element={
                      <PageErrorBoundary>
                        <React.Suspense fallback={LazyFallback}><PRsPage active={pageActive} /></React.Suspense>
                      </PageErrorBoundary>
                    } />
                    <Route path="/automations/*" element={
                      <PageErrorBoundary>
                        <React.Suspense fallback={LazyFallback}><AutomationsPage active={pageActive} /></React.Suspense>
                      </PageErrorBoundary>
                    } />
                    <Route path="/settings" element={
                      <PageErrorBoundary>
                        <React.Suspense fallback={LazyFallback}><SettingsPage active={pageActive} /></React.Suspense>
                      </PageErrorBoundary>
                    } />
                    <Route path="*" element={<Navigate to="/work" replace />} />
                  </Routes>
                  </ProjectPageScope>
                </ProjectSidebarHold>
              </div>
            ) : null}
            {active && (ctoMounted || ctoWarm || isCtoRoute) ? (
              <div
                ref={ctoSurfaceRef}
                className="ade-project-page h-full min-h-0 w-full"
                {...parkedSurfaceProps(!isCtoRoute)}
              >
                <PageErrorBoundary>
                  <React.Suspense fallback={LazyFallback}><CtoPage active={isCtoRoute} warm={ctoWarm && onNewChatPage} /></React.Suspense>
                </PageErrorBoundary>
              </div>
            ) : null}
            {active && overlayOpen && !isCtoRoute ? (
              <div className="ade-project-page h-full min-h-0 w-full">
                <Routes location={route}>
                  <Route path="/home" element={
                    <PageErrorBoundary>
                      <React.Suspense fallback={LazyFallback}><ProjectHomePage active={active} /></React.Suspense>
                    </PageErrorBoundary>
                  } />
                  <Route path="/history" element={
                    <PageErrorBoundary>
                      <React.Suspense fallback={LazyFallback}><HistoryPage active={active} /></React.Suspense>
                    </PageErrorBoundary>
                  } />
                  <Route path="*" element={<Navigate to="/work" replace />} />
                </Routes>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </ProjectSidebarSlotProvider>
  );
}

/**
 * Holds the router's location and route match still for a parked project
 * surface. Every mounted project sits under the one router, and most of a Work
 * surface reads them (`useLocation`, `useNavigate`, each nested `<Routes>`),
 * so without this one switch between two projects renders the Work surface
 * of every mounted project several times. A parked surface keeps what it last
 * had while it was on screen (until then, what it mounted with), which is also its own
 * location and not the visible project's. It gets the live values again in
 * the render that shows it.
 */
type HeldRouterValues = {
  location: React.ContextType<typeof RouterLocationContext>;
  route: React.ContextType<typeof RouterRouteContext>;
  /** The values were the live ones in the last render. */
  live: boolean;
  /** The live location this scope read in its last render, shown or not. */
  seenLiveLocation: React.ContextType<typeof RouterLocationContext>;
};

/** Same path, query and hash, and neither carries navigation `state`. */
function sameRouterPlace(a: Location, b: Location): boolean {
  return a.pathname === b.pathname && a.search === b.search && a.hash === b.hash && a.state == null && b.state == null;
}

/**
 * The same route match for everything below a surface reads of it (params,
 * matched paths and route ids: `useParams`, `useResolvedPath`, nested `<Routes>`).
 * `outlet` is left out: nothing below a project surface renders an outlet.
 */
function sameRouteMatch(
  a: React.ContextType<typeof RouterRouteContext>,
  b: React.ContextType<typeof RouterRouteContext>,
): boolean {
  if (a === b) return true;
  if (a.isDataRoute !== b.isDataRoute || a.matches.length !== b.matches.length) return false;
  return a.matches.every((match, index) => {
    const other = b.matches[index];
    // `<Routes>` builds its route objects from its children on every render;
    // their ids (the position in that tree) are what stays the same.
    return match.route.id === other.route.id
      && match.pathname === other.pathname
      && match.pathnameBase === other.pathnameBase
      && shallow(match.params, other.params);
  });
}

function ProjectSurfaceRouterScope({ active, route, children }: {
  active: boolean;
  /**
   * The surface's own route. When given, `active` says the live location is
   * this surface's; otherwise (another project's URL, as in the render that
   * switches projects, or before this surface was ever shown) the surface
   * reads a location built from its own route, never the live one.
   */
  route?: string;
  children: React.ReactNode;
}) {
  const liveLocation = React.useContext(RouterLocationContext);
  const liveRoute = React.useContext(RouterRouteContext);
  const held = React.useRef<HeldRouterValues | null>(null);
  const prev = held.current;
  if (active) {
    // Keep the location it holds when the router has not moved since the last
    // render and the place is the same: while shown (no navigation), and in
    // the render that confirms the live URL as this surface's own after a
    // switch. A new object there re-rendered every row of the surface a second
    // time. Any navigation (a new live value, even to the same URL) and any
    // navigation `state` still reach the page.
    const keepLocation = prev != null
      && liveLocation === prev.seenLiveLocation
      && (prev.live || sameRouterPlace(prev.location.location, liveLocation.location));
    held.current = {
      location: keepLocation ? prev.location : liveLocation,
      route: prev != null && sameRouteMatch(prev.route, liveRoute) ? prev.route : liveRoute,
      live: true,
      seenLiveLocation: liveLocation,
    };
  } else if (route != null && (!prev || serializeRouterLocation(prev.location.location) !== route)) {
    held.current = { location: locationContextForRoute(liveLocation, route), route: prev?.route ?? liveRoute, live: false, seenLiveLocation: liveLocation };
  } else if (!prev) {
    held.current = { location: liveLocation, route: liveRoute, live: false, seenLiveLocation: liveLocation };
  } else {
    held.current = { ...prev, live: false, seenLiveLocation: liveLocation };
  }
  const shown = held.current;
  return (
    <RouterLocationContext.Provider value={shown.location}>
      <RouterRouteContext.Provider value={shown.route}>
        {children}
      </RouterRouteContext.Provider>
    </RouterLocationContext.Provider>
  );
}

const ProjectSurface = React.memo(function ProjectSurface({
  active,
  keepPage,
  project,
  projectBinding,
  route,
  routeIsLive,
  store,
}: {
  active: boolean;
  keepPage: boolean;
  project: ProjectInfo;
  projectBinding: OpenProjectBinding;
  route: string;
  /** `route` is the window's live URL, and that URL is this project's. */
  routeIsLive: boolean;
  store: AppStoreApi;
}) {
  const surfaceRef = React.useRef<HTMLDivElement | null>(null);
  const remoteTargetId = projectBinding.kind === "remote" ? projectBinding.targetId : null;

  React.useEffect(() => {
    hydrateProjectAppStore(store, {
      project,
      projectBinding,
      projectHydrated: true,
      showWelcome: false,
    });
  }, [project, projectBinding, store]);

  React.useEffect(() => {
    if (!active || !isWorkRoutePath(route.split(/[?#]/, 1)[0] || "/work")) return;
    const raf = window.requestAnimationFrame(() => {
      dispatchWorkSurfaceRevealed();
    });
    const settleTimer = window.setTimeout(() => {
      dispatchWorkSurfaceRevealed();
    }, 120);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(settleTimer);
    };
  }, [active, route]);

  // A surface whose lanes were never read reads them on every show, retrying
  // a first read that fails.
  React.useEffect(() => {
    if (!active || store.getState().lanes.length > 0) return undefined;
    return runFirstLoadWithRetry({
      surface: "lanes",
      targetId: remoteTargetId,
      load: () => store.getState().refreshLanes({ includeStatus: false }),
    });
  }, [active, remoteTargetId, store]);

  // The surface's own reads on a show follow the kept-page rules
  // (`usePageReadGateOwner`): its first show reads; a show back inside the
  // fresh window reads nothing; a later one revalidates behind the view. A
  // re-run while it stays in front (a new store, the tab's machine named
  // again) is no show, so the effect keys on the gate's epoch alone.
  const readGate = usePageReadGateOwner(active);
  const showReadsRef = React.useRef({ store, remote: projectBinding.kind === "remote" });
  showReadsRef.current = { store, remote: projectBinding.kind === "remote" };
  React.useEffect(() => {
    if (!readGate.shownRef.current) return;
    const { store: surfaceStore, remote } = showReadsRef.current;
    const state = surfaceStore.getState();
    if (state.lanes.length > 0 && remote) {
      void state.refreshLanes({ includeStatus: false }).catch(() => {});
    }
    // A surface seeded from the lane cache shows whatever status that cache
    // held, from any age. Measure it on this machine before anyone reads it.
    state.requestLaneStatusRead();
    // Cheap (a local read); keeps a surface created before a save in step.
    void state.refreshKeybindings().catch(() => {});
    void state.refreshProviderMode().catch(() => {});
  }, [readGate.epoch, readGate.shownRef]);

  useParkedSurfaceFocus(surfaceRef, !active);

  return (
    <AppStoreProvider store={store}>
      <div
        ref={surfaceRef}
        className="h-full min-h-0 w-full"
        {...parkedSurfaceProps(!active)}
        data-project-binding-key={projectBinding.key}
        data-project-root={project.rootPath}
      >
        <ProjectSurfaceRouterScope active={active && routeIsLive} route={route}>
          <ProjectRouteContent active={active} keepPage={keepPage} route={route} />
        </ProjectSurfaceRouterScope>
      </div>
      {/* `ade apple render` for this project's lanes when no Apple pane is
          open: idle until a request comes, then an off-screen 3D view. Desktop only. */}
      {!isWebClientMode() ? (
        <React.Suspense fallback={null}>
          <AppleRenderHost binding={projectBinding} />
        </React.Suspense>
      ) : null}
    </AppStoreProvider>
  );
});

function ProjectTabHost() {
  const location = useLocation();
  const navigate = useNavigate();
  const webMode = isWebClientMode();
  const activeProject = useAppStore((s) => s.project);
  const activeProjectBinding = useAppStore((s) => s.projectBinding);
  // A `localhost` link means the bound machine's port; link routing reads this.
  React.useEffect(() => {
    setWindowRuntimeBinding(activeProjectBinding ?? null);
  }, [activeProjectBinding]);
  const projectHydrated = useAppStore((s) => s.projectHydrated);
  // The splash stays while its logo reveal is still playing, never longer.
  const bootSplashHeld = useBootSplashHold(!projectHydrated && !activeProject);
  const showWelcome = useAppStore((s) => s.showWelcome);
  const standaloneSettingsOpen = useAppStore((s) => s.standaloneSettingsOpen);
  const setStandaloneSettingsOpen = useAppStore((s) => s.setStandaloneSettingsOpen);
  const projectTransition = useAppStore((s) => s.projectTransition);
  const projectTransitionError = useAppStore((s) => s.projectTransitionError);
  const remoteOpenStillConnecting = useRemoteOpenStillConnecting();
  const cancelRemoteOpen = useAppStore((s) => s.cancelRemoteOpen);
  // The project's .ade folder or database disappeared (or was swapped) while
  // it was open: show the recovery screen instead of letting every panel fail.
  // Asked once when the window loads (the project that could not reopen at
  // launch) and whenever its project changes, so a reload or a second window
  // learns what the main process already knows. A window that later goes
  // back to the welcome screen does not bring the launch problem back.
  const activeProjectRoot = useAppStore((s) => s.project?.rootPath ?? null);
  React.useEffect(() => {
    void window.ade?.recovery?.projectDataStatus?.().then((problem) => {
      if (!problem || useAppStore.getState().project) return;
      useAppStore.getState().reportProjectDataProblem(problem.projectRoot, problem.status);
    }).catch(() => undefined);
  }, []);
  React.useEffect(() => {
    if (!activeProjectRoot) return;
    void window.ade?.recovery?.projectDataStatus?.(activeProjectRoot).then((problem) => {
      // Dropped if the window moved to another project while this was asked.
      if (!problem || useAppStore.getState().project?.rootPath !== activeProjectRoot) return;
      useAppStore.getState().reportProjectDataProblem(problem.projectRoot, problem.status);
    }).catch(() => undefined);
  }, [activeProjectRoot]);
  React.useEffect(() => window.ade?.recovery?.onProjectDataMissing?.(({ projectRoot, status }) => {
    if (useAppStore.getState().project?.rootPath !== projectRoot) return;
    useAppStore.getState().reportProjectDataProblem(projectRoot, status);
  }), []);
  const openRemoteProjectTabs = useAppStore((s) => s.openRemoteProjectTabs);
  const openProjectTabRoots = useAppStore((s) => s.openProjectTabRoots ?? EMPTY_PROJECT_TAB_ROOTS);
  const projectInfoByRoot = useAppStore((s) => s.projectInfoByRoot ?? EMPTY_PROJECT_INFO_BY_ROOT);
  const rootPrefs = useAppStore(useShallow((s) => ({
    theme: s.theme,
    themeId: s.themeId,
    customThemes: s.customThemes,
    themeFollowsSystem: s.themeFollowsSystem,
    interfacePreferences: s.interfacePreferences,
    systemColorScheme: s.systemColorScheme,
    terminalPreferences: s.terminalPreferences,
    codeBlockCopyButtonPosition: s.codeBlockCopyButtonPosition,
    agentTurnCompletionSound: s.agentTurnCompletionSound,
    agentTurnCompletionSoundVolume: s.agentTurnCompletionSoundVolume,
    agentTurnCompletionSoundQuietWhenFocused: s.agentTurnCompletionSoundQuietWhenFocused,
    chatFontSizePx: s.chatFontSizePx,
    chatUserMinimapEnabled: s.chatUserMinimapEnabled,
    chatTranscriptDensity: s.chatTranscriptDensity,
    chatChromeTint: s.chatChromeTint,
    chatUserBubbleFill: s.chatUserBubbleFill,
    chatShellGeometry: s.chatShellGeometry,
    smartTooltipsEnabled: s.smartTooltipsEnabled,
    promptClipboardCopyEnabled: s.promptClipboardCopyEnabled,
    launchPromptClipboardNoticeEnabled: s.launchPromptClipboardNoticeEnabled,
    draftsButtonEnabled: s.draftsButtonEnabled,
    voiceInputEnabled: s.voiceInputEnabled,
    codexVoice: s.codexVoice,
    appleDevice: s.appleDevice,
    androidDevice: s.androidDevice,
  })));
  const storesRef = React.useRef(new Map<string, AppStoreApi>());
  const bindingsRef = React.useRef(new Map<string, OpenProjectBinding>());
  const filesCacheKeysRef = React.useRef(new Map<string, string>());
  const lruRef = React.useRef<string[]>([]);
  const isPersonalChatsRoute = isBotsTabRoute(location.pathname);
  // The Browser top tab is machine-level like Chats: no project surface under it.
  const isBrowserRoute = !webMode && isBrowserTabRoute(location.pathname);
  // Music is machine-level too: Apple Music has nothing to do with a project.
  const isMusicRoute = !webMode && isMusicTabRoute(location.pathname);
  // Lanes other accounts share with me: an account page, not a project's.
  const isSharedLanesRoute = location.pathname === "/shared";
  const isMachineRoute = isPersonalChatsRoute || isBrowserRoute || isMusicRoute || isSharedLanesRoute;
  const isAccountRoute = location.pathname === "/account" || location.pathname.startsWith("/account/");
  // Settings with no project open: the welcome screen's own Settings entry
  // sends you here, and the machine-scoped sections of the page are the only
  // ones that can render, so `SettingsPage` runs in its standalone mode.
  const isSettingsRoute = location.pathname === "/settings";
  // The Hub is retired: the hosted client's landing surface is the shared
  // project welcome page. Old links and restored tabs still arrive here.
  const isLegacyHubRoute = location.pathname === "/hub";
  const isExternalFilesRoute = location.pathname === "/files" && new URLSearchParams(location.search).has("externalPath");
  // The origin memory fills from the recents after a tab opens, so a local
  // binding is built again when its folder's origin changes (same key, origin
  // added). Other changes to the memory do not render the app again.
  const activeRootPath = activeProject?.rootPath ?? null;
  const readActiveLocalOrigin = React.useCallback(() => rememberedLocalOrigin(activeRootPath), [activeRootPath]);
  const activeLocalOrigin = React.useSyncExternalStore(
    subscribeProjectOriginMemory,
    readActiveLocalOrigin,
    readActiveLocalOrigin,
  );
  const localBindingsRef = React.useRef(new Map<string, OpenProjectBinding>());
  // Same fields, same object: a new binding object for a project that did not
  // change re-renders everything in it that reads the binding.
  const stableLocalBinding = React.useCallback((project: ProjectInfo): OpenProjectBinding => {
    const built = localProjectBindingForProject(project);
    const known = localBindingsRef.current.get(built.key);
    const binding = known && shallow(known, built) ? known : built;
    localBindingsRef.current.set(binding.key, binding);
    return binding;
  }, []);
  // A tab on another machine: the store keeps one binding object per unchanged
  // binding (`reuseTabBinding`), so its project info is built once per binding
  // object. A new one on every switch re-rendered that tab's whole surface.
  const remoteProjectByBindingRef = React.useRef(new WeakMap<OpenProjectBinding, ProjectInfo>());
  const stableRemoteEntry = React.useCallback((binding: OpenProjectBinding): { project: ProjectInfo; binding: OpenProjectBinding } => {
    let project = remoteProjectByBindingRef.current.get(binding);
    if (!project) {
      project = { rootPath: binding.rootPath, displayName: binding.displayName, baseRef: "main" };
      remoteProjectByBindingRef.current.set(binding, project);
    }
    return { project, binding };
  }, []);
  const activeBinding = React.useMemo(
    () => {
      if (showWelcome || !activeProject?.rootPath) return null;
      if (activeProjectBinding?.kind === "remote" && activeProjectBinding.rootPath === activeProject.rootPath) {
        return activeProjectBinding;
      }
      return stableLocalBinding(activeProject);
    },
    // activeLocalOrigin: the folder's origin changed, so build the binding again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeProject, activeProjectBinding, activeLocalOrigin, showWelcome, stableLocalBinding],
  );
  const activeSurfaceKey = activeBinding?.key ?? null;

  React.useEffect(() => {
    for (const store of storesRef.current.values()) {
      hydrateProjectAppStore(store, rootPrefs);
    }
  }, [rootPrefs]);

  React.useEffect(() => {
    if (!activeSurfaceKey) return;
    lruRef.current = [
      activeSurfaceKey,
      ...lruRef.current.filter((key) => key !== activeSurfaceKey),
    ];
  }, [activeSurfaceKey]);

  React.useEffect(() => {
    if (!activeSurfaceKey) return;
    // Work is the page a project opens on, so it loads at the first idle
    // frame. The other tabs (Lanes, Files, PRs, CTO) load when the person
    // stops for a moment after their first input (`scheduleQuietRoutePreload`),
    // or at once when the pointer moves onto their tab (`preloadRoute`). Their
    // parse work then stays out of launch and the first new chat.
    const preloadWork = () => {
      void preloadTerminalsPage().catch(() => undefined);
    };
    const idleWindow = window as Window & {
      requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    let cancelled = false;
    let cancelScheduled: (() => void) | null = null;
    let cancelQuietPreload: (() => void) | null = null;
    const schedule = () => {
      if (cancelled) return;
      if (otherTabRoutesPreload === "waiting") {
        otherTabRoutesPreload = "scheduled";
        cancelQuietPreload = scheduleQuietRoutePreload(() => {
          otherTabRoutesPreload = "done";
          for (const path of OTHER_TAB_ROUTE_PATHS) preloadRoute(path);
        });
      }
      if (typeof idleWindow.requestIdleCallback === "function") {
        const handle = idleWindow.requestIdleCallback(preloadWork, { timeout: 900 });
        cancelScheduled = () => idleWindow.cancelIdleCallback?.(handle);
        return;
      }
      const handle = window.setTimeout(preloadWork, 150);
      cancelScheduled = () => window.clearTimeout(handle);
    };
    // ADE Web downloads this code over the network: on a page that opens on a
    // chat, it waits until the chat has painted (bootPriority.ts).
    if (isWebClientMode()) void whenBootPriorityOpen().then(schedule);
    else schedule();
    return () => {
      cancelled = true;
      cancelScheduled?.();
      if (cancelQuietPreload && otherTabRoutesPreload === "scheduled") {
        // Not run yet: the next surface schedules it again.
        cancelQuietPreload();
        otherTabRoutesPreload = "waiting";
      }
    };
  }, [activeSurfaceKey]);

  React.useEffect(() => {
    if (!isLegacyHubRoute) return;
    navigate("/work", { replace: true });
  }, [isLegacyHubRoute, navigate]);

  // The origins of the open local tabs, as one string: a change to another
  // folder's origin in the memory does not render the app again.
  const readOpenLocalOrigins = React.useCallback(
    () => openProjectTabRoots.map((root) => rememberedLocalOrigin(root) ?? "").join("\n"),
    [openProjectTabRoots],
  );
  const openLocalOrigins = React.useSyncExternalStore(
    subscribeProjectOriginMemory,
    readOpenLocalOrigins,
    readOpenLocalOrigins,
  );
  const projectEntries = React.useMemo<ProjectSurfaceEntry[]>(() => {
    const entries: ProjectSurfaceEntry[] = [];
    const activeRemoteRoot =
      activeProjectBinding?.kind === "remote" ? activeProjectBinding.rootPath : null;
    const rootsFromTabs = openProjectTabRoots.length > 0
      ? openProjectTabRoots
      : activeProject?.rootPath && !activeRemoteRoot
        ? [activeProject.rootPath]
        : [];
    for (const root of rootsFromTabs) {
      const project = projectInfoByRoot[root] ?? (
        activeProject?.rootPath === root && !activeRemoteRoot ? activeProject : null
      );
      if (!project) continue;
      const binding = stableLocalBinding(project);
      entries.push({ surfaceKey: binding.key, project, binding });
    }
    for (const tab of openRemoteProjectTabs) {
      const { project, binding } = stableRemoteEntry(tab);
      entries.push({ surfaceKey: binding.key, project, binding });
    }
    if (activeProject && activeBinding && !entries.some((entry) => entry.surfaceKey === activeBinding.key)) {
      entries.unshift({
        surfaceKey: activeBinding.key,
        project: activeProject,
        binding: activeBinding,
      });
    }
    return entries;
    // openLocalOrigins: a folder's origin changed, so build the local bindings again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeBinding,
    activeProject,
    activeProjectBinding,
    openLocalOrigins,
    openProjectTabRoots,
    openRemoteProjectTabs,
    projectInfoByRoot,
    stableLocalBinding,
    stableRemoteEntry,
  ]);

  // Which project owns the window's URL, and the route each surface shows.
  const openSurfaceKeys = React.useMemo(() => projectEntries.map((entry) => entry.surfaceKey), [projectEntries]);
  const { routeFor } = useProjectRouteOwnership({
    location,
    navigate,
    activeSurfaceKey,
    openSurfaceKeys,
    // Machine-level routes (personal chats, browser, account) are no project's
    // route; restoring one over them would clobber them on load.
    restorePaused: isMachineRoute || isAccountRoute || isLegacyHubRoute,
  });

  const mountedProjects = React.useMemo(() => {
    const lru = lruRef.current;
    const openSet = new Set(projectEntries.map((entry) => entry.surfaceKey));
    const ordered = [...projectEntries].sort((left, right) => {
      const leftIndex = lru.indexOf(left.surfaceKey);
      const rightIndex = lru.indexOf(right.surfaceKey);
      return (leftIndex < 0 ? Number.MAX_SAFE_INTEGER : leftIndex)
        - (rightIndex < 0 ? Number.MAX_SAFE_INTEGER : rightIndex);
    });
    const warm = ordered.slice(0, WARM_PROJECT_SURFACE_LIMIT);
    if (activeSurfaceKey && openSet.has(activeSurfaceKey) && !warm.some((entry) => entry.surfaceKey === activeSurfaceKey)) {
      warm.pop();
      const activeEntry = projectEntries.find((entry) => entry.surfaceKey === activeSurfaceKey);
      if (activeEntry) warm.unshift(activeEntry);
    }
    // Recency picks WHICH surfaces stay warm; it must not set their DOM
    // order. Rendered in recency order, every switch moved the surfaces'
    // nodes, and a moved node is detached and re-attached: its whole tree
    // was restyled and laid out again, and every scroll container in it came
    // back at the top. Tab order is stable across switches.
    const tabOrder = new Map(projectEntries.map((entry, index) => [entry.surfaceKey, index]));
    return warm.sort((left, right) => (tabOrder.get(left.surfaceKey) ?? 0) - (tabOrder.get(right.surfaceKey) ?? 0));
  }, [activeSurfaceKey, projectEntries]);

  // Of the warm surfaces, the ones that also keep their current page mounted
  // while parked: the front project and the ones shown most recently. A surface
  // that drops out of this set keeps its Work surface and loses only the page.
  // `lruRef` names the previous front project first during the render that
  // switches, so the project being left is still in the set.
  const keptPageSurfaceKeys = React.useMemo(() => {
    const mounted = new Set(mountedProjects.map((entry) => entry.surfaceKey));
    const kept = new Set<string>();
    for (const key of [activeSurfaceKey, ...lruRef.current]) {
      if (kept.size >= KEPT_PAGE_SURFACE_LIMIT) break;
      if (key && mounted.has(key)) kept.add(key);
    }
    return kept;
  }, [activeSurfaceKey, mountedProjects]);

  // Inside a project, the account lives in Settings. `/account` (sign-in
  // banners, the Connections panel, old links) lands there. With no project
  // open there is no Settings to land in, so the standalone page stays.
  const projectSurfaceOnScreen = Boolean(activeProject) && !showWelcome && mountedProjects.length > 0;
  const accountOpensInSettings = location.pathname === "/account" && projectSurfaceOnScreen;
  React.useEffect(() => {
    if (accountOpensInSettings) {
      navigate(ACCOUNT_SETTINGS_ROUTE, { replace: true, state: location.state });
    }
  }, [accountOpensInSettings, location.state, navigate]);

  for (const entry of mountedProjects) {
    if (!storesRef.current.has(entry.surfaceKey)) {
      storesRef.current.set(entry.surfaceKey, createProjectAppStore(
        entry.project,
        entry.binding,
      ));
    }
    bindingsRef.current.set(entry.surfaceKey, entry.binding);
    filesCacheKeysRef.current.set(
      entry.surfaceKey,
      filesProjectCacheKey(entry.binding, entry.project.rootPath),
    );
  }

  React.useEffect(() => {
    const mountedKeys = new Set(mountedProjects.map((entry) => entry.surfaceKey));
    const openKeys = new Set(projectEntries.map((entry) => entry.surfaceKey));
    for (const key of storesRef.current.keys()) {
      if (!mountedKeys.has(key)) {
        const store = storesRef.current.get(key);
        const binding = bindingsRef.current.get(key);
        // Preserve warm state only when the project remains open and fell out
        // of the bounded LRU. Explicit close/disconnect has already evicted it.
        if (store && binding && openKeys.has(key)) {
          retainProjectAppStoreState(store, binding);
        }
        if (store && binding) releaseProjectAppStore(store, binding);
        storesRef.current.delete(key);
        bindingsRef.current.delete(key);
        // Release the evicted surface's Files roster/tree caches with it —
        // module-level caches must not outlive the warm project surface.
        const filesCacheKey = filesCacheKeysRef.current.get(key);
        filesCacheKeysRef.current.delete(key);
        if (filesCacheKey) releaseFilesProjectCaches(filesCacheKey);
      }
    }
  }, [mountedProjects, projectEntries]);

  // A project open/switch that failed with a typed code takes over the whole
  // surface with the recovery flow. Un-coded string errors still fall through
  // to the dismissible banner in AppShell. Unmounts once the error is cleared
  // or a new transition begins.
  if (!projectTransition && projectTransitionError?.code && projectTransitionError.rootPath) {
    return (
      <div className="relative h-full min-h-0 w-full">
        <React.Suspense fallback={GuardLoadingFallback}>
          <ProjectRecoveryScreen />
        </React.Suspense>
      </div>
    );
  }

  if (isExternalFilesRoute && (!activeProject || showWelcome || mountedProjects.length === 0)) {
    return (
      <PageErrorBoundary>
        <React.Suspense fallback={LazyFallback}>
          {React.createElement(FilesTab as React.ComponentType<{ active?: boolean }>, { active: true })}
        </React.Suspense>
      </PageErrorBoundary>
    );
  }

  if ((!projectHydrated && !activeProject) || bootSplashHeld) {
    return GuardLoadingFallback;
  }

  const standaloneSettingsRoute = isSettingsRoute && !activeProject?.rootPath && standaloneSettingsOpen;
  if (!isMachineRoute && !isAccountRoute && !standaloneSettingsRoute && (!activeProject || showWelcome || mountedProjects.length === 0)) {
    // A host conflict during first hydration lands here, not on a project
    // surface, so the starting banner and the recovery takeover have to ride
    // along with the welcome page — this is the one state where the machine
    // has no project mounted to hang them off. The account and personal-chats
    // routes are already excluded above: they need no project host.
    return (
      <div className="relative h-full min-h-0 w-full">
        {webMode ? <React.Suspense fallback={null}><ProjectHostStartingBanner /></React.Suspense> : null}
        <PageErrorBoundary>
          <React.Suspense fallback={GuardLoadingFallback}>
            <ProjectWelcomePage />
          </React.Suspense>
        </PageErrorBoundary>
        {webMode ? <React.Suspense fallback={null}><ProjectHostRecoveryScreen /></React.Suspense> : null}
      </div>
    );
  }

  const transitionTargetName = projectTransition?.rootPath
    ? projectInfoByRoot[projectTransition.rootPath]?.displayName
      ?? projectNameFromRoot(projectTransition.rootPath)
    : null;
  let transitionLabel: string | null = null;
  switch (projectTransition?.kind) {
    case "switching":
      transitionLabel = remoteOpenStillConnecting
        ?? `Switching${transitionTargetName ? ` to ${transitionTargetName}` : " projects"}...`;
      break;
    case "opening":
      transitionLabel = "Opening project...";
      break;
    case "closing":
      transitionLabel = "Closing project...";
      break;
  }

  return (
    <div className="relative h-full min-h-0 w-full">
      {webMode ? <React.Suspense fallback={null}><ProjectHostStartingBanner /></React.Suspense> : null}
      {mountedProjects.map((entry) => {
        const { binding: projectBinding, project, surfaceKey } = entry;
        if (webMode && surfaceKey !== activeSurfaceKey) {
          return null;
        }
        const store = storesRef.current.get(surfaceKey);
        if (!store) return null;
        // Never another project's URL (`useProjectRouteOwnership`).
        const { route, routeIsLive } = routeFor(surfaceKey);
        return (
          <ProjectSurface
            key={surfaceKey}
            active={!isMachineRoute && !isAccountRoute && surfaceKey === activeSurfaceKey}
            keepPage={keptPageSurfaceKeys.has(surfaceKey)}
            project={project}
            projectBinding={projectBinding}
            route={route}
            routeIsLive={routeIsLive}
            store={store}
          />
        );
      })}
      {isPersonalChatsRoute ? (
        isLegacyChatsRoute(location.pathname) ? (
          // The Chats tab is the Scouts tab now; old links keep their `?chat=`.
          <Navigate to={`/bots${location.search}`} replace />
        ) : (
          <PageErrorBoundary>
            <React.Suspense fallback={LazyFallback}>
              <BotsPage standalone={showWelcome || !activeProject} />
            </React.Suspense>
          </PageErrorBoundary>
        )
      ) : null}
      {isBrowserRoute ? (
        <PageErrorBoundary>
          <React.Suspense fallback={LazyFallback}>
            <BrowserPage />
          </React.Suspense>
        </PageErrorBoundary>
      ) : null}
      {isMusicRoute ? (
        <PageErrorBoundary>
          <React.Suspense fallback={LazyFallback}>
            <MusicPage />
          </React.Suspense>
        </PageErrorBoundary>
      ) : null}
      {isSharedLanesRoute ? (
        <PageErrorBoundary>
          <React.Suspense fallback={LazyFallback}>
            <LaneShareGuestPage />
          </React.Suspense>
        </PageErrorBoundary>
      ) : null}
      {isAccountRoute && !accountOpensInSettings ? (
        <PageErrorBoundary>
          <React.Suspense fallback={LazyFallback}>
            <AccountPage />
          </React.Suspense>
        </PageErrorBoundary>
      ) : null}
      {/* Standalone Settings: no project is open, so there is no project
          surface to host it. It shows the account and this-computer sections
          and offers a Back to the new-project screen. */}
      {standaloneSettingsRoute ? (
        <PageErrorBoundary>
          <React.Suspense fallback={LazyFallback}>
            <SettingsPage
              active
              standalone
              onClose={() => {
                setStandaloneSettingsOpen(false);
                navigate("/work", { replace: true });
              }}
            />
          </React.Suspense>
        </PageErrorBoundary>
      ) : null}
      {transitionLabel ? (
        <ProjectTransitionVeil label={transitionLabel} onCancel={remoteOpenStillConnecting ? cancelRemoteOpen : undefined} />
      ) : null}
      {webMode && !isAccountRoute && !isMachineRoute ? <React.Suspense fallback={null}><ProjectHostRecoveryScreen /></React.Suspense> : null}
    </div>
  );
}

function ShellLayout() {
  return (
    <AppShell>
      <ProjectTabHost />
    </AppShell>
  );
}

/**
 * Keeps the cross-machine lane sync running while a link waits for another
 * machine. Mounted only during that wait, so idle surfaces read nothing.
 */
function CrossMachineLookupSync(): null {
  useCrossMachineLaneSync(true);
  return null;
}

/**
 * How long a notification or link waits for this tab's chat lookup before it
 * moves on. A machine that just went offline answers late (its IPC budget can
 * be 30 s), and the click must not be held that long.
 */
const LOCAL_SESSION_LOOKUP_MS = 4_000;

function AppNavigationBridge() {
  const navigate = useNavigate();
  const project = useAppStore((s) => s.project);
  const lanes = useAppStore((s) => s.lanes);
  const refreshLanes = useAppStore((s) => s.refreshLanes);
  const [inboundTarget, setInboundTarget] = React.useState<InboundDeeplinkTarget | null>(null);
  // Refs keep async dispatch paths reading FRESH state: the switch-project
  // modal re-dispatches after `switchToPath`, and a callback captured before
  // the switch would otherwise close over the previous project's lanes/root.
  const lanesRef = React.useRef(lanes);
  lanesRef.current = lanes;
  const projectRootRef = React.useRef<string | null>(project?.rootPath ?? null);
  projectRootRef.current = project?.rootPath ?? null;
  const projectBinding = useAppStore((s) => s.projectBinding);
  const projectBindingRef = React.useRef(projectBinding ?? null);
  projectBindingRef.current = projectBinding ?? null;
  // The tab's copy: the store's lanes and the "local" chat lookup are its machine's.
  const tabCopyPin = useTabCopyPin();
  const tabCopyPinRef = React.useRef(tabCopyPin);
  tabCopyPinRef.current = tabCopyPin;
  // The binding key this render saw. A pin is null both while React catches up
  // with a main-driven project switch and while the tab's machine is offline;
  // comparing the store with this render's key tells the two apart.
  const tabBindingKeyRef = React.useRef(projectBinding?.key ?? null);
  tabBindingKeyRef.current = projectBinding?.key ?? null;
  const [otherMachineLookups, setOtherMachineLookups] = React.useState(0);

  const readOtherMachinesNow = React.useCallback(
    () => readOtherMachines(projectBindingRef.current, lanesRef.current),
    [],
  );
  const onOtherMachineWait = React.useCallback((waiting: boolean) => {
    setOtherMachineLookups((count) => Math.max(0, count + (waiting ? 1 : -1)));
  }, []);

  const resolveActiveProjectRepo = React.useCallback(async (): Promise<GithubRepoSlug | null> => {
    const lane = lanesRef.current[0];
    const pin = tabCopyPinRef.current;
    if (!lane || !pin) return null;
    try {
      const remote = await window.ade?.git?.getOriginRemote?.({ laneId: lane.id }, pin);
      return parseGithubRemoteUrl(remote?.remoteUrl ?? null);
    } catch {
      return null;
    }
  }, []);

  const resolvePortableFallback = React.useCallback(async (
    entity: "chat" | "lane" | "commit",
    original: AppNavigationTarget,
    options: InboundDeeplinkDispatchOptions,
  ): Promise<boolean> => {
    if (options.forceLocal || options.suppressUnresolved) return false;
    const envelope = original.kind === "work"
      || original.kind === "chat"
      || original.kind === "lane"
      || original.kind === "commit"
      || original.kind === "artifact"
      ? original.envelope ?? null
      : null;
    if (!envelope?.repoOwner || !envelope.repoName) {
      setInboundTarget({ kind: "foreign", entity, envelope, original });
      return true;
    }
    const targetRepo: GithubRepoSlug = { owner: envelope.repoOwner, repo: envelope.repoName };
    const activeRepo = await resolveActiveProjectRepo();
    if (githubRepoSlugsEqual(activeRepo, targetRepo)) {
      setInboundTarget({ kind: "foreign", entity, envelope, original });
      return true;
    }

    const projectApi = window.ade?.project as typeof window.ade.project & {
      findForRepo?: (args: { repoOwner: string; repoName: string }) => Promise<ProjectFindForRepoResult>;
    };
    const match = await projectApi?.findForRepo?.({
      repoOwner: envelope.repoOwner,
      repoName: envelope.repoName,
    }).catch(() => null);
    // The active project is another repository (checked above), so a copy on
    // another machine is always a switch, even at the same path string.
    if (match?.rootPath && (match.remote || match.rootPath !== projectRootRef.current)) {
      setInboundTarget({ kind: "switch-project", entity, project: match, original });
      return true;
    }
    setInboundTarget({ kind: "foreign", entity, envelope, original });
    return true;
  }, [resolveActiveProjectRepo]);

  // The newest navigation this window dispatched. A request still waiting
  // when a newer one arrives ends, instead of opening over what was asked for
  // after it.
  const navigationSeqRef = React.useRef(0);

  const dispatchTarget = React.useCallback(async (
    target: AppNavigationTarget,
    options: InboundDeeplinkDispatchOptions = {},
  ): Promise<boolean> => {
    const navigationSeq = (navigationSeqRef.current += 1);
    const superseded = () => navigationSeqRef.current !== navigationSeq;
    const laneById = (laneId: string | null | undefined) =>
      laneId ? lanesRef.current.find((lane) => lane.id === laneId) ?? null : null;
    // A lane that names another machine is that machine's lane, even when this
    // tab holds a lane with the same id: lane ids are unique per machine only.
    const localLane = (laneId: string | null | undefined, machineId: string | null | undefined) =>
      machineId && !readOtherMachinesNow().isActiveMachine(machineId) ? null : laneById(laneId);
    // Lanes may still be loading (cold start, a project that just opened):
    // refresh and wait briefly before calling a lane missing.
    const waitForLane = async (find: () => ReturnType<typeof laneById>) => {
      let lane = find();
      if (lane) return lane;
      void refreshLanes({ includeStatus: false }).catch(() => undefined);
      for (let attempt = 0; attempt < 6 && !lane; attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 500));
        lane = find();
      }
      return lane;
    };
    // Lanes and chats on the other connected machines open there, not in the
    // "cannot find" modal. A project-switch retry does not wait for them: it
    // already retries on its own.
    const mayWaitForOtherMachines = !options.forceLocal && !options.suppressUnresolved;
    const onOtherMachines = <T,>(find: (other: OtherMachines) => T | null) =>
      mayWaitForOtherMachines
        ? findOnOtherMachines(readOtherMachinesNow, find, onOtherMachineWait)
        : Promise.resolve(find(readOtherMachinesNow()));
    const otherMachineIdForLane = (laneId: string | null | undefined, machineId: string | null | undefined) =>
      laneId ? onOtherMachines((other) => other.machineIdForLane(laneId, machineId)) : Promise.resolve(null);
    // A saved chat that did not open: one sentence that stays until it is
    // closed, and a Retry that runs this same open again.
    const showSavedCopyFailure = (sessionId: string) => {
      showToast({
        id: `saved-chat-open-failed:${sessionId}`,
        tone: "error",
        title: SAVED_CHAT_OPEN_FAILED_MESSAGE,
        durationMs: 0,
        actions: [{ label: "Retry", onClick: () => { void dispatchTargetRef.current(target, options); } }],
      });
    };
    // From Activity: a chat whose computer can't answer (deleted, asleep or
    // unreachable) lists only from the account's saved copy, so Work opens it
    // once that copy lists, as its row there does. When it never lists, the
    // sentence and its Retry say so and the page stays as it was.
    const openFromSavedCopy = async (
      sessionId: string,
      laneId: string | null | undefined,
      openOptions: { toastOnFailure?: boolean } = {},
    ): Promise<boolean> => {
      if (!(await waitForSavedCopyListing(sessionId, requestCloudSavedChatsRead, onOtherMachineWait))) {
        if (openOptions.toastOnFailure === false) return false;
        showSavedCopyFailure(sessionId);
        return true;
      }
      dismissToast(`saved-chat-open-failed:${sessionId}`);
      const params = new URLSearchParams({ sessionId });
      if (laneId) params.set("laneId", laneId);
      navigate(`/work?${params.toString()}`);
      return true;
    };

    const currentSessionPin = (): OpenProjectBinding | null => {
      const live = useAppStore.getState().projectBinding ?? null;
      if (!live) return tabCopyPinRef.current;
      // After a main-driven project switch (`IPC.projectBindingChanged`),
      // Zustand updates before React re-renders `tabCopyPinRef.current`: a
      // binding key this render has not seen is the newer answer. Without such
      // a change a null pin is the tab's own answer — its machine is offline,
      // and the tab calls nothing then — so it is not filled in from the store.
      if (live.key !== tabBindingKeyRef.current) return live;
      return tabCopyPinRef.current;
    };
    // A tab switch, cold-start window, or background `ensureProject` can land a
    // beat after `IPC.appNavigate`. Retry briefly before calling the chat
    // missing — mirrors `waitForLane`, and stops as soon as either this tab or
    // another connected machine finds the session. The pin is the copy this
    // request was addressed to and stays the same for every attempt.
    const waitForLocalSession = async (
      sessionId: string,
      pin: OpenProjectBinding,
      isCancelled: () => boolean,
    ) => {
      for (let attempt = 0; attempt < 6 && !isCancelled(); attempt += 1) {
        await new Promise((resolve) => window.setTimeout(resolve, attempt === 0 ? 150 : 500));
        if (isCancelled()) return null;
        const session = await window.ade?.sessions?.get?.(sessionId, pin).catch(() => null);
        // A late answer is not this request's anymore.
        if (isCancelled()) return null;
        if (session) return session;
      }
      return null;
    };

    if (target.kind === "chat" || target.kind === "work") {
      if (target.sessionId && target.savedCopy && !options.forceLocal) {
        return await openFromSavedCopy(target.sessionId, target.laneId);
      }
      if (target.sessionId && !options.forceLocal) {
        const sessionId = target.sessionId;
        // One answer for this request: the copy it was addressed to. A project
        // switch while it waits is the person leaving it, so every retry keeps
        // asking that copy and the request ends rather than opening its chat
        // in the project they picked, or calling a machine that is offline.
        const requestPin = currentSessionPin();
        const requestProjectKey = requestPin?.key
          ?? useAppStore.getState().projectBinding?.key
          ?? null;
        const leftRequestProject = () =>
          requestProjectKey != null
          && (useAppStore.getState().projectBinding?.key ?? null) !== requestProjectKey;
        const abandoned = () => superseded() || leftRequestProject();
        // Work lists the chats of every connected machine, so a chat that one
        // of them holds opens there like a local one.
        let found = readOtherMachinesNow().hasSession(sessionId);
        if (!found && (requestPin || mayWaitForOtherMachines)) {
          let cancelled = false;
          found = await new Promise<boolean>((resolve) => {
            let pending = (requestPin ? 1 : 0) + (mayWaitForOtherMachines ? 1 : 0);
            let settled = false;
            const finish = (hit: boolean) => {
              if (settled) return;
              settled = true;
              cancelled = true;
              window.clearTimeout(deadline);
              resolve(hit);
            };
            const miss = () => {
              pending -= 1;
              if (pending === 0) finish(false);
            };
            // A lookup that never answers (a machine that went offline can
            // wait out its whole IPC budget) must not hold the click: the
            // project-switch modal's Retry, or another machine's answer, is
            // better than a navigation that never lands.
            const deadline = window.setTimeout(() => finish(false), LOCAL_SESSION_LOOKUP_MS);
            if (requestPin) {
              void waitForLocalSession(sessionId, requestPin, () => cancelled || abandoned())
                .then((session) => (session ? finish(true) : miss()));
            }
            if (mayWaitForOtherMachines) {
              void onOtherMachines((other) => (other.hasSession(sessionId) ? true : null))
                .then((hit) => (hit === true ? finish(true) : miss()));
            }
          });
        }
        // The person moved on (a newer navigation, or another project): this
        // window no longer owns the request, so nothing opens and nothing says
        // the chat is missing.
        if (abandoned()) return true;
        if (!found) {
          const handled = await resolvePortableFallback("chat", target, options);
          if (handled) return true;
        }
      }
      const params = new URLSearchParams();
      if (target.sessionId) params.set("sessionId", target.sessionId);
      if (target.laneId) params.set("laneId", target.laneId);
      if (target.event != null) params.set("event", String(target.event));
      if (target.offset != null) params.set("offset", String(target.offset));
      navigate(`/work${params.toString() ? `?${params.toString()}` : ""}`);
      return true;
    }

    if (target.kind === "file") {
      // Defense in depth: targets normally arrive parser-validated, but the
      // app/navigate RPC path bypasses URL parsing — never compose a path
      // that could escape the resolved root.
      if (!isValidRepoRelativePath(target.path)) return true;
      let lane = laneById(target.laneId);
      if (target.laneId && !lane) {
        // An explicit lane must never silently degrade to the project root —
        // the same relative path exists in every worktree.
        lane = await waitForLane(() => laneById(target.laneId));
        if (!lane) {
          if (options.suppressUnresolved) return false;
          navigate("/files");
          return true;
        }
      }
      const root = lane?.worktreePath || projectRootRef.current || "";
      const localPath = root
        ? `${root.replace(/\/+$/, "")}/${target.path.replace(/^\/+/, "")}`
        : target.path;
      const params = new URLSearchParams();
      params.set("externalPath", localPath);
      params.set("externalOpen", String(Date.now()));
      if (target.line != null) params.set("line", String(target.line));
      navigate(`/files?${params.toString()}`);
      return true;
    }

    if (target.kind === "commit") {
      const lane = localLane(target.laneId, target.machineId);
      if (lane) {
        const params = new URLSearchParams();
        params.set("laneId", lane.id);
        params.set("focus", "single");
        // LanesPage consumes commitSha and opens the Git detail for that commit.
        params.set("commitSha", target.sha);
        navigate(`/lanes?${params.toString()}`);
        return true;
      }
      const commitMachineId = await otherMachineIdForLane(target.laneId, target.machineId);
      if (commitMachineId && target.laneId) {
        // History reads a lane's commits from the machine that owns it.
        const params = new URLSearchParams();
        params.set("surface", "commits");
        params.set("laneId", target.laneId);
        params.set("machineId", commitMachineId);
        params.set("commitSha", target.sha);
        navigate(`/history?${params.toString()}`);
        return true;
      }
      if (!options.forceLocal) {
        const handled = await resolvePortableFallback("commit", target, options);
        if (handled) return true;
        // During switch-project retries the lane list may still be loading —
        // report unhandled so the caller retries instead of dropping the sha.
        if (options.suppressUnresolved) return false;
      }
      // Last resort: keep the lane hint + sha in the route so LanesPage can
      // apply them once lanes load, instead of landing on a bare list.
      const params = new URLSearchParams();
      if (target.laneId) {
        params.set("laneId", target.laneId);
        params.set("focus", "single");
        params.set("commitSha", target.sha);
      }
      navigate(params.toString() ? `/lanes?${params.toString()}` : "/lanes");
      return true;
    }

    if (target.kind === "artifact") {
      // History does not expose a stable focused-artifact URL yet; route to the
      // local proof/history surface optimistically.
      navigate("/history");
      return true;
    }

    if (target.kind === "settings") {
      // Lets surfaces outside the router tree (the Activity popover) open a
      // settings tab — and land on a specific card — without
      // taking a `useNavigate` dependency. Unknown tabs fall back to the
      // settings root rather than 404-ing to General.
      // A settings chip or `ade://settings/<id>` names a manifest entry, which
      // owns its tab and anchor. A Computer page also names its machine, so a
      // chip in a chat on another machine opens that machine's page; a machine
      // this window does not know lands on no machine's page (SettingsPage).
      const entry = target.entryId ? settingsEntryById(target.entryId) : null;
      const tab = entry?.tab ?? resolveSettingsTab(target.tab ?? null);
      const anchor = entry?.anchor ?? target.anchor?.trim();
      const params = new URLSearchParams();
      if (tab) params.set("tab", tab);
      const machineId = target.machineId?.trim();
      // Providers with no machine shows every computer, so a link to one
      // provider on This computer names it.
      const namesMachine = machineId !== THIS_MACHINE_ID || entry?.id.startsWith("agents.provider.") === true;
      if (tab && machineId && namesMachine && isMachineSelectableSettingsTab(tab)) params.set("machine", machineId);
      // `ade://invite/<CODE>`: Settings › Account reads `invite` and fills its code box.
      const inviteCode = target.inviteCode?.trim();
      if (inviteCode) params.set("invite", inviteCode);
      // A kept ADE Cloud lane: Settings › ADE Cloud opens its row.
      const cloudLaneId = target.cloudLaneId?.trim();
      if (cloudLaneId) params.set("lane", cloudLaneId);
      const search = params.toString();
      // As the Settings button does: leave the new-tab page (it holds Home in
      // front), and with no project open, show Settings on its own. Without
      // this, a link to Settings (the Usage menu's "Open ADE Cloud") changed
      // the URL and Home stayed on screen.
      const shell = useAppStore.getState();
      shell.cancelNewTab();
      if (!shell.project?.rootPath) shell.setStandaloneSettingsOpen(true);
      navigate({
        pathname: "/settings",
        search: search ? `?${search}` : "",
        hash: anchor ? `#${anchor}` : "",
      });
      return true;
    }

    if (target.kind === "account-project") {
      // Main resolved the link's account project id first (L33). No computer
      // that can be reached has a copy (or its ADE Cloud computer sleeps, and
      // opening never wakes one): the repository opens on ADE Cloud, as a
      // Home row does.
      if (target.reason === "no-copy") {
        // The route names the repository, so the tab lists its saved chats
        // before this window has read the account list.
        // The repository's DAEX Cloud tab when one is open, under whichever id it has.
        const tab = openAdeCloudTabFor(
          useAppStore.getState().openRemoteProjectTabs,
          adeCloudProjectForTabId(target.accountProjectId, target.name?.trim() || "Project", target.projectKey),
        );
        const sessionId = target.sessionId?.trim();
        if (!sessionId || !target.savedCopy) {
          void useAppStore.getState().openAdeCloudProject(tab).catch(() => undefined);
          return true;
        }
        // From Activity: the chat opens from its saved copy on its
        // repository's tab. A tab that already shows the repository opens it
        // in place; else the repository's ADE Cloud tab opens first.
        const previous = useAppStore.getState().projectBinding;
        const projectKey = normalizeGitRemoteIdentity(target.projectKey ?? null);
        const showsRepository = previous != null && (
          (isAdeCloudBinding(previous) && previous.projectId === tab.accountProjectId)
          || (projectKey != null && sameRepositoryNow(normalizeGitRemoteIdentity(previous.gitOriginUrl ?? null), projectKey))
        );
        if (showsRepository) return await openFromSavedCopy(sessionId, target.laneId);
        const cloudTabKey = adeCloudBinding(tab).key;
        const cloudTabWasOpen = useAppStore.getState().openRemoteProjectTabs.some((entry) => entry.key === cloudTabKey);
        const opened = await useAppStore.getState().openAdeCloudProject(tab).then(() => true, () => false)
          && await openFromSavedCopy(sessionId, target.laneId, { toastOnFailure: false });
        if (opened) return true;
        // A failed open says so, with a Retry. A window that had no project
        // (one opened for this chat, or an empty one) stays on the
        // repository's DAEX Cloud tab; one that showed a project shows it
        // again, without the DAEX Cloud tab this open added.
        showSavedCopyFailure(sessionId);
        const store = useAppStore.getState();
        const dropAddedTab = () => {
          if (cloudTabWasOpen) return;
          store.setOpenRemoteProjectTabs((tabs) => tabs.filter((entry) => entry.key !== cloudTabKey));
          store.evictProjectState(cloudTabKey);
        };
        if (previous?.kind === "local") {
          void store.switchProjectToPath(previous.rootPath).then(dropAddedTab, () => undefined);
        } else if (previous) {
          void store.switchRemoteProject(previous.targetId, previous.projectId).then(dropAddedTab, () => undefined);
        }
        return true;
      }
      showToast(target.reason === "removed"
        ? { tone: "info", title: `${target.name?.trim() || "This project"} was removed from ${BRAND.NAME}.` }
        : { tone: "info", title: `This project isn't in your ${BRAND.NAME} account.` });
      return true;
    }

    if (target.kind === "automation-run") {
      // The Automations page finds the rule on whichever machine lists it and
      // opens its History on the run.
      const params = new URLSearchParams({ rule: target.ruleId, run: target.runId });
      navigate(`/automations?${params.toString()}`);
      return true;
    }

    if (target.kind === "lane-share") {
      // An invite link. A share I already accepted opens where it belongs (my
      // project's Work tab when I have the repository); anything else opens
      // the share's own page (sign in, accept, or not this account's).
      void openLaneShareByGrantId(target.grantId, navigate);
      return true;
    }

    if (target.kind === "open-place") {
      // Only a chat chip sends this (the protocol handler refuses `open`).
      const place = openPlaceById(target.place);
      if (!place) return false;
      if (place.target.kind === "connections") openConnectionsPanel(place.target.tab);
      else navigate(place.target.route);
      return true;
    }

    if (target.kind === "lane") {
      // An owned link was routed to this window because it holds the lane's
      // project, which may have just opened.
      const lane = target.ownership && !options.forceLocal
        ? await waitForLane(() => localLane(target.laneId, target.machineId))
        : localLane(target.laneId, target.machineId);
      const laneMachineId = lane ? null : await otherMachineIdForLane(target.laneId, target.machineId);
      if (laneMachineId) {
        // Lanes selects a lane on another machine from `?laneId&machineId`.
        navigate(openLaneOnMachinePath(target.laneId, laneMachineId, target.sessionId));
        return true;
      }
      if (!lane && !options.forceLocal && !options.suppressUnresolved && await isCloudLaneKeptWithoutComputer(target.laneId)) {
        // An ADE Cloud lane whose computer is gone: the account keeps it,
        // with New computer and Delete, never "a lane from another computer".
        // As a settings link does: leave the new-tab page, and with no
        // project open, show Settings on its own.
        const shell = useAppStore.getState();
        shell.cancelNewTab();
        if (!shell.project?.rootPath) shell.setStandaloneSettingsOpen(true);
        navigate(cloudKeptLaneSettingsPath(target.laneId));
        return true;
      }
      if (!lane && !options.forceLocal) {
        const handled = await resolvePortableFallback("lane", target, options);
        if (handled) return true;
      }
      navigate(openLaneInLanesTabPath(target.laneId, target.sessionId));
      return true;
    }

    if (target.kind === "pr") {
      navigate(`/prs${buildPrsRouteSearch({
        activeTab: "normal",
        selectedPrId: target.prId ?? null,
        selectedPrNumber: target.prNumber ?? null,
        selectedLaneId: target.laneId ?? null,
        repoOwner: target.repoOwner ?? null,
        repoName: target.repoName ?? null,
        detailTab: target.detailTab ?? null,
      })}`);
      return true;
    }

    if (target.kind === "branch") {
      setInboundTarget({
        kind: "branch",
        repoOwner: target.repoOwner,
        repoName: target.repoName,
        branch: target.branch,
        prNumber: target.prNumber ?? null,
      });
      return true;
    }

    if (target.kind === "linear-issue") {
      // Where you are: in the Work tools pane when a chat is on screen (an
      // `ade://linear-issue` chip in a transcript lands here too), otherwise
      // the issue sheet over the current page.
      const ref = linearIssueRef(target.issueIdentifier);
      if (ref) openIssueRef({ ref, branch: target.branch ?? null, source: "deeplink" });
      return true;
    }

    if (target.kind === "files-external") {
      const params = new URLSearchParams();
      params.set("externalPath", target.path);
      params.set("externalOpen", String(Date.now()));
      navigate(`/files?${params.toString()}`);
      return true;
    }

    if (target.kind === "route") {
      navigate(target.route.startsWith("/") ? target.route : `/${target.route}`);
      return true;
    }

    return false;
  }, [navigate, onOtherMachineWait, readOtherMachinesNow, refreshLanes, resolvePortableFallback]);

  // The modal's post-switch retry loop must always call the LATEST dispatcher
  // (fresh lanes/project), not the instance captured when the card rendered.
  const dispatchTargetRef = React.useRef(dispatchTarget);
  dispatchTargetRef.current = dispatchTarget;
  const dispatchLatest = React.useCallback(
    (target: AppNavigationTarget, options?: InboundDeeplinkDispatchOptions) =>
      dispatchTargetRef.current(target, options),
    [],
  );

  React.useEffect(() => {
    const onNavigate = window.ade?.app?.onNavigate;
    if (!onNavigate) return;
    return onNavigate((request: AppNavigationRequest) => {
      // A DAEX link (from the OS, a chat or the phone; `protocolHandler.ts`
      // tags those `deeplink:*`) that landed on its target. A notification's
      // own jump is not a link someone opened.
      const isLink = request.source?.startsWith("deeplink:") === true;
      void dispatchLatest(request.target).then((landed) => {
        if (landed && isLink) markFoundHere("deep-links");
      });
    });
  }, [dispatchLatest]);

  // A link whose open waits on the account for more than a second says so.
  React.useEffect(() => {
    const onPending = window.ade?.app?.onNavigationPending;
    if (!onPending) return;
    return onPending(({ id, pending }) => {
      // Main takes it down when the read ends (each read is capped at 6 s); the
      // timeout only keeps a lost "done" from leaving it up.
      if (pending) showToast({ id, title: "Opening…", tone: "info", busy: true, durationMs: 20_000 });
      else dismissToast(id);
    });
  }, []);

  // A link from outside that could not open says why here, with the step
  // that fixes it (the raw cause goes in the error's report, unless the
  // person settled it, as with a computer they deleted).
  React.useEffect(() => {
    const onFailed = window.ade?.app?.onNavigationFailed;
    if (!onFailed) return;
    const showFailure = (copy: AppNavigationFailure): void => {
      const step = copy.detail.split("\n\n").pop()?.trim();
      const item = copy.retryAttentionItem;
      const id = item ? `attention-open-failed:${item.id}` : undefined;
      showToast({
        ...(id ? { id } : {}),
        tone: "error",
        title: copy.title,
        message: step && step !== copy.message ? `${copy.message} ${step}` : copy.message,
        // An Activity open that failed in this window: the sentence stays, with a Retry of the same open.
        durationMs: item ? 0 : READABLE_TOAST_DURATION_MS,
        ...(item && id ? {
          actions: [{
            label: "Retry",
            onClick: () => {
              dismissToast(id);
              // A retry that fails in this window sends its notice here again; one that couldn't start says so.
              void window.ade?.attention?.openItem?.(item).catch((error: unknown) => {
                showFailure({ ...copy, message: error instanceof Error && error.message ? error.message : copy.message, detail: "" });
              });
            },
          }],
        } : {}),
        ...(copy.expected ? { report: false as const } : {}),
      });
    };
    return onFailed(showFailure);
  }, []);

  // In-app `ade://` deeplinks (e.g. evidence artifact refs) dispatched from any
  // renderer surface route through the same internal navigation as inbound
  // OS/CLI deeplinks, instead of the external-URL IPC (which rejects non-http(s)
  // schemes and silently drops the click). External http(s)/file URLs never
  // reach here — their callers keep the built-in browser path.
  React.useEffect(() => {
    // A link someone clicked that landed is the deep-link feature at work.
    const openLink = (target: AppNavigationTarget) => dispatchLatest(target).then((landed) => {
      if (landed) markFoundHere("deep-links");
    });
    const onOpenDeeplink = (event: Event) => {
      const url = (event as CustomEvent<OpenDeeplinkDetail>).detail?.url;
      if (!url) return;
      const parsed = parseDeeplink(url);
      if (!parsed.ok) return;
      const target = deeplinkToNavigationTarget(parsed.target);
      // A link that names an account project goes through main too: main
      // reads the account list and picks the copy (L33).
      if (!ownershipOfTarget(parsed.target) && !accountProjectIdOfTarget(parsed.target)) {
        void openLink(target);
        return;
      }
      // A link that names its computer and project opens there, the way one
      // from outside does. Ownership on a target this window dispatches means
      // the owner already sent it here, so where the main process can't take
      // it (the web client) it opens here without that claim.
      const unowned = { ...target, ownership: null } as AppNavigationTarget;
      const handOff = window.ade?.app?.openOwnedDeeplink;
      if (!handOff) {
        void openLink(unowned);
        return;
      }
      void handOff(url)
        .then((accepted) => {
          if (!accepted) void openLink(unowned);
        })
        .catch(() => openLink(unowned));
    };
    window.addEventListener(ADE_OPEN_DEEPLINK_EVENT, onOpenDeeplink);
    return () => window.removeEventListener(ADE_OPEN_DEEPLINK_EVENT, onOpenDeeplink);
  }, [dispatchLatest]);

  // Structured in-app navigation (`ade_card.navTarget`). Same dispatcher as the
  // deeplink path above — it just skips the URL round-trip, because the emitter
  // already produced an `AppNavigationTarget`.
  React.useEffect(() => {
    const onNavigateTarget = (event: Event) => {
      const target = (event as CustomEvent<NavigateTargetDetail>).detail?.target;
      if (!target) return;
      void dispatchLatest(target);
    };
    window.addEventListener(ADE_NAVIGATE_TARGET_EVENT, onNavigateTarget);
    return () => window.removeEventListener(ADE_NAVIGATE_TARGET_EVENT, onNavigateTarget);
  }, [dispatchLatest]);

  const lookupSync = otherMachineLookups > 0 ? <CrossMachineLookupSync /> : null;
  if (!inboundTarget) return lookupSync;
  return (
    <>
      {lookupSync}
      <React.Suspense fallback={null}>
        <InboundDeeplinkModal
          target={inboundTarget}
          lanes={lanes}
          onClose={() => setInboundTarget(null)}
          onDispatchTarget={dispatchLatest}
          projectOpen={Boolean(project?.rootPath)}
          onLaneOpened={(laneId) => {
            const params = new URLSearchParams({ laneId });
            void refreshLanes({ includeStatus: false })
              .catch(() => undefined)
              .finally(() => navigate(`/lanes?${params.toString()}`));
          }}
        />
      </React.Suspense>
    </>
  );
}

function BrowserHashRouteBridge() {
  const navigate = useNavigate();

  React.useEffect(() => {
    const normalizeHashRoute = (hash: string): string | null => {
      if (!hash.startsWith("#/")) return null;
      try {
        const raw = hash.slice(1);
        if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\0")) return null;
        const queryIndex = raw.indexOf("?");
        const fragmentIndex = raw.indexOf("#");
        const suffixIndex = [queryIndex, fragmentIndex].filter((index) => index >= 0).sort((a, b) => a - b)[0] ?? raw.length;
        const pathname = raw.slice(0, suffixIndex);
        const suffix = raw.slice(suffixIndex);
        const segments = pathname.split("/").filter(Boolean);
        if (segments.some((segment) => {
          const decoded = decodeURIComponent(segment);
          return decoded === "." || decoded === "..";
        })) {
          return null;
        }
        return `/${segments.join("/")}${suffix}`;
      } catch {
        return null;
      }
    };

    const syncHashRoute = () => {
      const route = normalizeHashRoute(window.location.hash);
      if (!route) return;
      navigate(route, { replace: true });
    };
    syncHashRoute();
    window.addEventListener("hashchange", syncHashRoute);
    return () => window.removeEventListener("hashchange", syncHashRoute);
  }, [navigate]);

  return null;
}

function OnboardingGuidedHelpHosts() {
  // Keep account-wide onboarding/tips/budget sync mounted even while the lazy
  // tour and hint overlays are unloaded or after the tour finishes.
  useOnboardingSync();
  const progress = React.useSyncExternalStore(subscribeOnboardingProgress, readOnboardingProgress);
  const tourOpen = isTourOpen(progress);
  const hintOpen = ONBOARDING_HINT_IDS.some((id) => isHintOpen(id, progress));
  // Latch once activated in this session so a host never unmounts mid-animation
  // (e.g. when a hint's 3rd appearance marks it shown while its cursor is open).
  const [tourMounted, setTourMounted] = React.useState(tourOpen);
  const [hintMounted, setHintMounted] = React.useState(hintOpen);
  React.useEffect(() => {
    if (tourOpen) setTourMounted(true);
  }, [tourOpen]);
  React.useEffect(() => {
    if (hintOpen) setHintMounted(true);
  }, [hintOpen]);
  return (
    <React.Suspense fallback={null}>
      {tourMounted || tourOpen ? <OnboardingTourHost /> : null}
      {hintMounted || hintOpen ? <OnboardingHintHost /> : null}
    </React.Suspense>
  );
}

export function App() {
  const projectRoot = useAppStore(selectActiveProjectRoot);

  // Account-scoped preferences follow the signed-in account between machines.
  // Mounted here, once, because it binds the ROOT store: a project-scoped mount
  // would hydrate one window and leave the next stale.
  useAccountSettingsSync();
  // Home layouts across windows, and when main may watch the clipboard.
  useHomeAppEffects();

  React.useEffect(() => {
    const w = window as Window & { __ADE_GET_DIRTY_FILE_TEXT__?: (p: string) => string | undefined };
    w.__ADE_GET_DIRTY_FILE_TEXT__ = (absPath: string) => getDirtyFileTextForWindow(absPath);
    return () => {
      delete w.__ADE_GET_DIRTY_FILE_TEXT__;
    };
  }, []);

  React.useEffect(() => {
    void getAiStatusCached({ projectRoot: projectRoot ?? null }).catch(() => undefined);
  }, [projectRoot]);

  // A launch that can reopen a folder's Work view (saved project info) loads
  // the Work page while the launch gate and the window session are read,
  // rather than after them.
  React.useEffect(() => {
    if (isWebClientMode() || !hasKnownProjectInfo()) return;
    void preloadTerminalsPage().catch(() => undefined);
  }, []);

  return (
    // Interface, theme, reduce-motion and the OS colour scheme come from
    // AppearanceRoot, which the hosted sign-in screen mounts too.
    <AppearanceRoot>
    {/* A build below the owner's minimum: the whole window, signed in or not. */}
    <UpdateRequiredGate />
    <LaunchGate>
      <Router>
        <div
          className={cn(
            "h-full bg-bg text-fg font-sans antialiased",
            // See `.ade-app-selection` in index.css. Browsers that serve the
            // hosted web client may not inherit ::selection, so it keeps the
            // descendant rule.
            isWebClientMode() ? "selection:bg-accent/30" : "ade-app-selection",
          )}
        >
          {/* Switches the whole look at the times set in Appearance › Schedule. */}
          <AppearanceScheduleHost />
          <React.Suspense fallback={null}>
            <OnboardingBootstrap />
          </React.Suspense>
          <AppNavigationBridge />
          <CrossRepoPrBanner />
          {!isWebClientMode() ? (
            <React.Suspense fallback={null}>
              <ClipboardDeeplinkBanner />
            </React.Suspense>
          ) : null}
          {usesBrowserRouter ? <BrowserHashRouteBridge /> : null}
          <Routes>
            <Route path="/startup" element={<Navigate to="/work" replace />} />
            <Route path="*" element={<ShellLayout />} />
          </Routes>
          {/* The one host for confirmDialog / promptDialog (ui/dialog). */}
          <DialogHost />
          {/* "What's new" pages: once per computer, inside a project, after onboarding. */}
          <AnnouncementsHostLoader />
          {/* Secondary overlays and desktop-only hosts: lazy so initial workspace mount stays small. */}
          <React.Suspense fallback={null}>
            <AdeTipsDialogHost />
            <FoundFeatureToastHost />
            <SpotlightHost />
            <LaneShareSheetHost />
            <OnboardingGuidedHelpHosts />
            {!isWebClientMode() ? (
              <>
                <BrowserAgentAccessPromptHost />
                <QuitPromptHost />
                <GitFolderTrustPromptHost />
                <LeftoverWorktreeDialogHost />
              </>
            ) : null}
          </React.Suspense>
        </div>
      </Router>
    </LaunchGate>
    </AppearanceRoot>
  );
}
