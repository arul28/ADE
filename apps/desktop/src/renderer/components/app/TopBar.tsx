import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { announceHostStall, announceHostStorageWait } from "../../lib/hostStallToast";
import { markBoot } from "../../lib/debugLog";
import {
  AppWindow,
  ArrowLineRight,
  ArrowSquareOut,
  ChatCircleDots,
  Globe,
  CircleNotch,
  Folder,
  FolderOpen,
  GearSix,
  Plus,
  Plugs,
  TextT,
  Trash,
  UploadSimple,
  WarningCircle,
  X,
  XSquare,
  type Icon as PhosphorIcon,
} from "@phosphor-icons/react";
import {
  ContextMenu,
  type ContextMenuEntry,
  type ContextMenuState,
} from "../ui/ContextMenu";
import type { CloneLocallyTarget } from "../projects/CloneLocallyDialog";
import { cloneTargetFor, projectMenuSections } from "../projects/projectMenuEntries";
import { ProjectCopiesMenu } from "../projects/ProjectCopiesMenu";
import { RemoveProjectDialog, type RemoveProjectResult } from "../projects/RemoveProjectDialog";
import { REQUEST_REMOVE_PROJECT_EVENT, notifyProjectCopiesChanged, type RemoveProjectRequest } from "../projects/removeProjectRequest";
import { remainingCopyOrigins, repoCopyMayRemain, repoKeyForUrl } from "../projects/projectCopies";
import { basenameCrossPlatform } from "../../../shared/pathDisplay";
import { subscribeCopyJobReady } from "../projects/projectCopyJobs";
import { useProjectCopiesMenu } from "../projects/useProjectCopiesMenu";
import { ProjectIconDialog, type ProjectIconDialogTarget } from "../projects/ProjectIconDialog";
import {
  forgetRemoteProjectIcon,
  getLastKnownRemoteIcon,
  getProjectIconFromCache,
  publishProjectIcon,
  rememberRemoteProjectIcon,
  resolveRemoteTabIconDataUrl,
  setProjectIconCache,
  subscribeProjectIcon,
} from "../../lib/projectIconCache";
import { useProjectRecords } from "../../lib/useProjectRecords";
import {
  PROJECT_RECORD_ICON_KEY,
  PROJECT_RECORD_NAME_KEY,
  projectRecordScope,
} from "../../../shared/projectRecord";

import { isSupersededRemoteOpenError, takeLegacyNoMachineTabs, useAppStore } from "../../state/appStore";
import { useEscapeCancelsRemoteOpen, useRemoteOpenStillConnecting } from "./useRemoteOpenWait";
import {
  adeCloudProjectForTabId,
  healedAdeCloudBinding,
  useOneAdeCloudTabPerRepository,
  useAdeCloudTabFollowsCopy,
  useAdeCloudTabsTakeTheirOrigin,
} from "../../state/adeCloudTabs";
import { isHostedRepositoryOrigin, normalizeGitRemoteIdentity } from "../../../shared/crossMachineHandoff";
import { useActiveRepositoryReader, useTabCopyPin } from "../../state/repositoryScope";
import { WorkToolPickerBackdrop } from "../terminals/WorkToolPickerBackdrop";
import { useGithubProjectRemote } from "../../lib/useGithubProjectRemote";
import { isWebClientMode } from "../../lib/webClientMode";
import { findMachineProject, remoteProjectBindingKey } from "../../../shared/projectIdentity";
import { captureError } from "../../../shared/sentry/capture";
import { rememberProjectOriginSummaries } from "../lanes/laneMachines";
import { resetAppZoom, zoomAppIn, zoomAppOut } from "../../lib/appZoom";
import { consumeAppMenuCommand, installFindKeyBridge } from "../../lib/appMenuCommands";
import { consumeAppZoomCommand } from "../../lib/appZoomCommands";
import { cn } from "../ui/cn";
import {
  readStoredProjectRoute,
  removeStoredProjectRoute,
} from "./projectRouteStorage";
import { ProjectSidebarToggle } from "./projectSidebar/ProjectSidebarToggle";
import {
  PROJECT_SIDEBAR_TOGGLE_KEYBINDING,
  projectSidebarShortcutLabel,
} from "./projectSidebar/projectSidebarTabs";
import { closeMusicTab, MusicTabContent } from "../music/MusicTabContent";
import {
  activeMachineForGroup,
  groupProjectTabs,
  ownTabKeysOf,
  recentProjectLocationKey,
  remoteBindingFromRecent,
  resolveProjectTabFallback,
  tabOrderKey,
  type ProjectTabGroup,
  type ProjectTabMachine,
} from "./projectTabGrouping";
import { deriveIconAccentColor } from "../../lib/iconAccent";
import { PROJECT_TAB_KEY_ATTR } from "./useProjectTabDrag";
import { pressActivation } from "../../lib/pressActivation";
import { useProjectTabLifecycle } from "./useProjectTabLifecycle";
import { useWebTabsFollowComputers } from "./useWebTabsFollowComputers";
import {
  carryRouteToCopy,
  readWindowStripMemory,
  renameInTabOrder,
  reportStripRestoreFailure,
  restoredStripFromSaved,
  useRepositoryIdentity,
  useRepositoryTabStrip,
} from "./useRepositoryTabs";
import { isAdeCloudTargetId, type AdeCloudBindingProject } from "../../../shared/adeCloud/binding";
import { useAccountProjectListClient } from "../../state/accountProjectListClient";
import { useConnectRepositoryCopies } from "../../state/connectRepositoryCopies";
import { SmartTooltip } from "../ui/SmartTooltip";
import { confirmDialog } from "../ui/dialog/confirm";
import { isMac } from "../../lib/platform";
import type {
  ProjectIcon,
  RemoteOpenProjectBinding,
  RecentProjectSummary,
  GitHubStatus,
  RemoteRuntimeConnectionSnapshot,
  RemoteRuntimeConnectionState,
  RemoteRuntimeTarget,
  SyncRoleSnapshot,
  AppResourceUsageSnapshot,
} from "../../../shared/types";
import { AutoUpdateControl } from "./AutoUpdateControl";
import { AccountBalanceIndicator } from "./AccountBalanceIndicator";
import { ChannelBadge } from "./ChannelBadge";
import { HeaderSheet } from "./HeaderSheet";
import { LinearQuickViewButton } from "./LinearQuickViewButton";
import { GitHubIssuesButton } from "../issues/GitHubIssuesButton";
import { JiraIssuesButton } from "../issues/JiraIssuesButton";
import { CloudAgentsQuickViewButton } from "./cloudAgents/CloudAgentsQuickViewButton";
import { PublishToGitHubDialog } from "../projects/PublishToGitHubDialog";
import { useHasOwnComputer } from "../../state/ownComputers";
import { ConnectionsPanel } from "./ConnectionsPanel";
import {
  subscribeOpenConnectionsPanel,
  type ConnectionsPanelTab,
} from "../../lib/connectionsPanel";
import { HeaderActivityControl } from "../activity/HeaderActivityControl";
import { HeaderUsageControl } from "../usage/HeaderUsageControl";
import { useUsageHeaderPreferences } from "../usage/usageHeaderPreferences";
import { GlobalVoiceCaptureIndicator } from "../voice/GlobalVoiceCaptureIndicator";
import { CloudIphoneTopBarButton } from "./CloudIphoneTopBarButton";
import { appResourcePressureLevel, getAppResourceUsageCoalesced, resourcePressureDescription, type ResourcePressureLevel } from "../../lib/resourcePressure";
import { ShellNavTab } from "./ShellNavTab";
import { StoragePressureIndicator } from "./StoragePressureIndicator";
import {
  ADE_BROWSER_VIEW_OCCLUSION_END_EVENT,
  ADE_BROWSER_VIEW_OCCLUSION_START_EVENT,
} from "../../lib/workSidebarBrowserResize";
import { settingsRouteFor } from "../settings/settingsManifest";
import { AccountAvatar } from "../account/AccountAvatar";
import { useAccountStatus, useAccountUserId } from "../../lib/account";
import { fixedFrameOf, fixedRect, fixedViewport } from "../../lib/webZoom";
import { isAdeAvailable } from "../../lib/adeAvailability";
import { useProjectTabStripOverflow } from "./useProjectTabStripOverflow";
import { AdeWordmark } from "../ui/AdeWordmark";
import { machineLabelForMachine } from "../../state/adeCloudLaneIndex";
import { BRAND } from "../../../shared/brand";

/** What the window shows in front: the binding, and whether Home covers it. */
/** Main refused the open because the ADE Cloud computer is asleep (`CloudComputerAsleepError`; Electron keeps the name in the text). */
function refusedAsAsleep(error: unknown): boolean {
  return error instanceof Error && error.message.includes("CloudComputerAsleepError");
}

type WindowFront = { bindingKey: string | null; newTab: boolean };

function frontOfWindow(): WindowFront {
  const state = useAppStore.getState();
  return { bindingKey: state.projectBinding?.key ?? null, newTab: state.isNewTabOpen === true };
}

/**
 * The ADE Cloud tab of a saved repository tab whose copy is `copy`. The tab
 * id names an account project (`ap_…`) or a repository (`repo:…`); a second
 * checkout's tab is keyed by its binding, so its repository comes from the
 * copy's own Git origin. Null for a folder with no repository.
 */
function adeCloudProjectForCopy(tabId: string, displayName: string, copy: RemoteOpenProjectBinding): AdeCloudBindingProject | null {
  const fromTab = adeCloudProjectForTabId(tabId, displayName);
  const named = fromTab.accountProjectId.startsWith("ap_") || fromTab.accountProjectId.startsWith("repo:");
  const gitOriginUrl = fromTab.gitOriginUrl ?? copy.gitOriginUrl?.trim() ?? null;
  const origin = normalizeGitRemoteIdentity(gitOriginUrl);
  if (!gitOriginUrl || !isHostedRepositoryOrigin(origin)) return null;
  return {
    ...fromTab,
    accountProjectId: named ? fromTab.accountProjectId : `repo:${origin}`,
    gitOriginUrl,
    iconDataUrl: fromTab.iconDataUrl ?? copy.iconDataUrl ?? null,
  };
}

const RECENT_PROJECTS_CACHE_TTL_MS = 2_500;
const PHONE_SYNC_STARTUP_DELAY_MS = 5_000;
const RESOURCE_PRESSURE_SAMPLE_MS = 2_000;
/** How long a connected computer's list must lack an open tab's copy before the tab moves off it. */
const COPY_REMOVED_SETTLE_MS = 3_000;
// While the indicator is hidden, a sample only decides whether to show it.
// Each one reads every Electron process's metrics and the running sessions in
// Electron main, and main reuses a calm `ps` of the brain and terminals for
// 30 s anyway, so a calm app checks at that same period and speeds up once
// there is load to track. Focus and showing the window still sample at once.
const RESOURCE_PRESSURE_CALM_SAMPLE_MS = 30_000;
let recentProjectsCache:
  | { rows: RecentProjectSummary[]; fetchedAtMs: number }
  | null = null;
let recentProjectsInFlight: Promise<RecentProjectSummary[]> | null = null;
let recentProjectsCacheSource:
  | (() => Promise<RecentProjectSummary[]>)
  | null = null;

function rememberRecentProjects(rows: RecentProjectSummary[]): void {
  recentProjectsCache = { rows, fetchedAtMs: Date.now() };
  rememberProjectOriginSummaries(rows, { replace: true });
}

function listRecentProjectsCached(options?: {
  force?: boolean;
}): Promise<RecentProjectSummary[]> {
  const source = window.ade.project.listRecent;
  if (recentProjectsCacheSource !== source) {
    recentProjectsCacheSource = source;
    recentProjectsCache = null;
    recentProjectsInFlight = null;
  }
  const now = Date.now();
  if (
    !options?.force &&
    recentProjectsCache &&
    now - recentProjectsCache.fetchedAtMs < RECENT_PROJECTS_CACHE_TTL_MS
  ) {
    return Promise.resolve(recentProjectsCache.rows);
  }
  if (!options?.force && recentProjectsInFlight) return recentProjectsInFlight;
  recentProjectsInFlight = window.ade.project
    .listRecent()
    .then((rows) => {
      rememberRecentProjects(rows);
      return rows;
    })
    .finally(() => {
      recentProjectsInFlight = null;
    });
  return recentProjectsInFlight;
}
function isSyncConnected(snapshot: SyncRoleSnapshot | null): boolean {
  if (!snapshot) return false;
  if (snapshot.client.state === "error") return false;
  if (snapshot.role === "brain") {
    return snapshot.connectedPeers.some((peer) => peer.deviceType === "phone");
  }
  return snapshot.client.state === "connected";
}

function connectedWebClients(snapshot: SyncRoleSnapshot | null) {
  if (!snapshot) return [];
  if (snapshot.client.state === "error") return [];
  return snapshot.connectedPeers.filter((peer) => peer.deviceType === "browser");
}

function HeaderAccountAvatar() {
  const { status } = useAccountStatus();
  const [githubStatus, setGithubStatus] = useState<GitHubStatus | null>(null);
  // The GitHub sign-in of the copy that reads this repository. Null when no
  // computer is online: the avatar then shows the account picture only.
  const readerPin = useActiveRepositoryReader();
  const readerPinRef = useRef(readerPin);
  readerPinRef.current = readerPin;
  const readerPinKey = readerPin?.key ?? null;

  useEffect(() => {
    const pin = readerPinRef.current;
    if (!status.signedIn || status.imageUrl || !pin) {
      setGithubStatus(null);
      return;
    }
    let cancelled = false;
    const apply = (next: GitHubStatus) => {
      if (cancelled) return;
      setGithubStatus(next);
    };
    void window.ade.github?.getStatus?.(undefined, pin).then(apply).catch(() => {});
    const unsubscribe = window.ade.github?.onStatusChanged?.(apply, pin);
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [readerPinKey, status.imageUrl, status.signedIn]);

  return (
    <AccountAvatar
      status={status}
      githubLogin={githubStatus?.userLogin ?? null}
      githubConnected={Boolean(githubStatus?.connected)}
      size={15}
    />
  );
}

function isWebSyncConnected(snapshot: SyncRoleSnapshot | null): boolean {
  return connectedWebClients(snapshot).length > 0;
}


const HEADER_STATUS_COMPACT_MAX_WIDTH_PX = 767;

function useHeaderStatusCompactLayout(): boolean {
  const [compact, setCompact] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return false;
    }
    return window.matchMedia(`(max-width: ${HEADER_STATUS_COMPACT_MAX_WIDTH_PX}px)`).matches;
  });

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(`(max-width: ${HEADER_STATUS_COMPACT_MAX_WIDTH_PX}px)`);
    const update = () => setCompact(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  return compact;
}

/**
 * Samples in a row below the shown level before the indicator steps down. A
 * load near a threshold crossed it on most samples, and each step repainted
 * the chip and the blurred top bar behind it. A rise still shows at once.
 */
const RESOURCE_PRESSURE_STEP_DOWN_SAMPLES = 3;

/** The sample the indicator draws, and the level it shows for it. */
type ResourcePressureSample = {
  usage: AppResourceUsageSnapshot | null;
  level: ResourcePressureLevel;
};

const NO_RESOURCE_PRESSURE_SAMPLE: ResourcePressureSample = { usage: null, level: 0 };

/** Everything `ResourcePressureIndicator` draws from a sample; null when it is hidden. */
function resourcePressureView({ usage, level }: ResourcePressureSample) {
  if (level === 0) return null;
  return {
    level,
    description: resourcePressureDescription(usage),
    attributes: {
      "data-ade-resource-pressure-level": level,
      "data-ade-resource-pressure-active-ptys": usage?.activePtyCount ?? 0,
      "data-ade-resource-pressure-pty-processes": usage?.ptyProcessCount ?? 0,
      "data-ade-resource-pressure-pty-cpu": usage?.ptyCpuPercent ?? "",
      "data-ade-resource-pressure-pty-memory-mb": usage?.ptyMemoryMB ?? "",
      "data-ade-resource-pressure-sample-status": usage?.processSample?.status ?? "",
    },
  };
}

/**
 * What a new sample must change before the chip draws it. While the person
 * reads the tooltip (`detailed`), that is every figure. Otherwise it is the
 * level, the counts and the sample status: the CPU and memory figures change
 * on every sample and are shown only in the tooltip, so they wait until the
 * pointer or the focus comes to the chip.
 */
function resourcePressureIndicatorKey(sample: ResourcePressureSample, detailed: boolean): string {
  if (detailed) return JSON.stringify(resourcePressureView(sample));
  if (sample.level === 0) return "hidden";
  return JSON.stringify([
    sample.level,
    sample.usage?.activePtyCount ?? 0,
    sample.usage?.ptyProcessCount ?? 0,
    sample.usage?.processSample?.status ?? "",
  ]);
}

function useResourcePressureSample(enabled: boolean, detailed: boolean): ResourcePressureSample {
  const [sample, setSample] = useState<ResourcePressureSample>(NO_RESOURCE_PRESSURE_SAMPLE);
  const latestRef = useRef<ResourcePressureSample>(NO_RESOURCE_PRESSURE_SAMPLE);
  const detailedRef = useRef(detailed);
  detailedRef.current = detailed;

  // The pointer or the focus came to the chip: show the newest figures.
  useEffect(() => {
    if (!detailed) return;
    const latest = latestRef.current;
    setSample((previous) => (
      resourcePressureIndicatorKey(previous, true) === resourcePressureIndicatorKey(latest, true) ? previous : latest
    ));
  }, [detailed]);

  useEffect(() => {
    if (!enabled) {
      latestRef.current = NO_RESOURCE_PRESSURE_SAMPLE;
      setSample(NO_RESOURCE_PRESSURE_SAMPLE);
      return;
    }

    let cancelled = false;
    let requestVersion = 0;
    let timer: number | undefined;
    let shownLevel: ResourcePressureLevel = 0;
    let samplesBelowShown = 0;
    // A hidden window schedules nothing; showing or focusing it samples again.
    const refresh = () => {
      window.clearTimeout(timer);
      if (cancelled || document.visibilityState !== "visible") return;
      const version = ++requestVersion;
      void getAppResourceUsageCoalesced()
        .then((snapshot) => {
          if (cancelled || version !== requestVersion) return;
          const sampledLevel = appResourcePressureLevel(snapshot);
          if (sampledLevel >= shownLevel) {
            shownLevel = sampledLevel;
            samplesBelowShown = 0;
          } else if (++samplesBelowShown >= RESOURCE_PRESSURE_STEP_DOWN_SAMPLES) {
            shownLevel = sampledLevel;
            samplesBelowShown = 0;
          }
          const next: ResourcePressureSample = { usage: snapshot, level: shownLevel };
          latestRef.current = next;
          // Every sample is a new object with fresh CPU numbers. Keep the old
          // one unless the indicator would draw something different.
          const detailedNow = detailedRef.current;
          setSample((previous) => (
            resourcePressureIndicatorKey(previous, detailedNow) === resourcePressureIndicatorKey(next, detailedNow)
              ? previous
              : next
          ));
          // A shown chip samples fast, also while a step down is pending.
          timer = window.setTimeout(
            refresh,
            shownLevel > 0 ? RESOURCE_PRESSURE_SAMPLE_MS : RESOURCE_PRESSURE_CALM_SAMPLE_MS,
          );
        });
    };

    refresh();
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [enabled]);

  return sample;
}

/**
 * Samples on its own: under load its numbers change every sample, and only
 * this chip needs to redraw for that, not the whole top bar. At rest it
 * writes to the page only when its level or its counts change.
 */
function ResourcePressureIndicator({ enabled }: { enabled: boolean }) {
  const [pointerOver, setPointerOver] = useState(false);
  const [focused, setFocused] = useState(false);
  const sample = useResourcePressureSample(enabled, pointerOver || focused);
  const view = resourcePressureView(sample);
  if (!view) return null;
  const { level, description } = view;
  const color =
    level >= 4 ? "#F87171" : level === 3 ? "#FB7185" : level === 2 ? "#FB923C" : "#FBBF24";
  return (
    <SmartTooltip
      forceEnabled
      side="bottom"
      content={{
        label: `${BRAND.NAME} is under load`,
        description,
      }}
      wrapperStyle={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
    >
      <button
        type="button"
        role="status"
        aria-label={`${BRAND.NAME} resource pressure level ${level}`}
        title={description}
        {...view.attributes}
        className={cn(
          "ade-shell-control inline-flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-md",
          "border transition-[background-color,color,border-color,box-shadow] duration-150",
        )}
        style={{
          color,
          borderColor: `${color}80`,
          background: `${color}1f`,
          boxShadow: `0 0 0 1px ${color}22, 0 0 16px -10px ${color}`,
          outline: "none",
        }}
        onPointerEnter={() => setPointerOver(true)}
        onPointerLeave={() => setPointerOver(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onClick={() => {
          window.location.hash = `#${settingsRouteFor("storage.diagnostics")}`;
        }}
      >
        <WarningCircle size={14} weight="fill" />
      </button>
    </SmartTooltip>
  );
}

const HEADER_STATUS_MENU_ROW_CLASS =
  "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] font-medium text-muted-fg/80 transition-colors duration-150 hover:bg-fg/[0.06] hover:text-fg/90";

function ShellConnectionChip({
  label,
  icon,
  connected,
  title,
  ariaExpanded,
  onClick,
  trailing,
  layout = "chip",
  onboardingAnchor,
  idle = false,
}: {
  label: string;
  icon: React.ReactNode;
  connected: boolean;
  /** Nothing to connect to (ADE Web with no computer of the person's own): no status dot. */
  idle?: boolean;
  title: string;
  ariaExpanded?: boolean;
  onClick: () => void;
  trailing?: React.ReactNode;
  layout?: "chip" | "menu-row";
  /** Marks the control for the onboarding tour (`data-onboarding-anchor`). */
  onboardingAnchor?: string;
}) {
  return (
    <button
      type="button"
      className={cn(
        layout === "menu-row"
          ? HEADER_STATUS_MENU_ROW_CLASS
          : "ade-shell-control shrink-0 inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium text-muted-fg/75 transition-colors duration-150 hover:text-fg/90",
      )}
      data-onboarding-anchor={onboardingAnchor}
      data-variant={layout === "chip" ? "ghost" : undefined}
      role={layout === "menu-row" ? "menuitem" : undefined}
      style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
      title={title}
      aria-label={idle ? label : `${label}, ${connected ? "connected" : "not connected"}`}
      aria-expanded={ariaExpanded}
      onClick={onClick}
    >
      {layout === "menu-row" ? icon : <span>{label}</span>}
      {layout === "menu-row" ? (
        <span className="min-w-0 flex-1 truncate">{label}</span>
      ) : (
        icon
      )}
      {idle ? null : (
        <span
          className={cn(
            "h-1.5 w-1.5 shrink-0 rounded-full",
            connected ? "bg-emerald-400" : "bg-red-400",
          )}
          aria-hidden
        />
      )}
      {trailing}
    </button>
  );
}


function HeaderStatusMenu({
  remoteConnected,
  syncConnected,
  showSyncControl,
  children,
}: {
  remoteConnected: boolean;
  syncConnected: boolean;
  showSyncControl: boolean;
  children: (close: () => void) => React.ReactNode;
}) {
  const compact = useHeaderStatusCompactLayout();
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; right: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const close = useCallback(() => {
    setOpen(false);
    setMenuPos(null);
  }, []);

  const openMenu = useCallback(() => {
    const el = buttonRef.current;
    if (!el) return;
    // Screen rect and window, converted into the viewport frame the sheet is written in.
    const frame = fixedFrameOf(null);
    const rect = fixedRect(frame, el.getBoundingClientRect());
    const viewport = fixedViewport(frame);
    setMenuPos({
      top: rect.bottom + 6,
      right: Math.max(8, viewport.width - rect.right),
    });
    setOpen(true);
  }, []);

  useEffect(() => {
    if (!compact) close();
  }, [close, compact]);

  const anyConnected = remoteConnected || (showSyncControl && syncConnected);

  if (!compact) return null;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={cn(
          "ade-shell-control relative inline-flex h-[24px] w-[24px] shrink-0 items-center justify-center",
          "transition-[background-color,color,border-color,box-shadow] duration-150",
        )}
        data-variant="ghost"
        aria-label="Connections and usage"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Connections and usage"
        onClick={() => (open ? close() : openMenu())}
        style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
      >
        <Plugs size={14} weight="regular" />
        <span
          className={cn(
            "absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full border border-black/40",
            anyConnected ? "bg-emerald-400" : "bg-red-400",
          )}
          aria-hidden
        />
      </button>
      <HeaderSheet
        open={open && menuPos !== null}
        panelRef={menuRef}
        title="Connections and usage"
        bare
        width="w-max min-w-[220px] max-w-[calc(100vw_/_var(--ade-web-zoom-factor,1)_-_16px)]"
        panelStyle={menuPos ? {
          top: menuPos.top,
          right: menuPos.right,
          left: "auto",
          maxHeight: "calc(100vh - 80px)",
          overflowY: "auto",
        } : undefined}
        surfaceClassName="min-w-[220px] overflow-hidden rounded-xl border border-fg/10 bg-[color:var(--ade-shell-surface,#121019)] p-1.5 shadow-2xl shadow-black/45"
        onClose={close}
      >
        <div role="menu" aria-label="Connections and usage">
          {children(close)}
        </div>
      </HeaderSheet>
    </>
  );
}

function fallbackProjectName(rootPath: string): string {
  return rootPath.split(/[\\/]/).filter(Boolean).pop() ?? rootPath;
}



/** An accent call-to-action in the header, such as Publish. */
function HeaderActionPill({
  icon: Icon,
  label,
  ariaLabel,
  tooltip,
  disabled = false,
  onClick,
}: {
  icon: PhosphorIcon;
  label: string;
  ariaLabel?: string;
  tooltip: { label: string; description: string };
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <SmartTooltip
      content={tooltip}
      wrapperStyle={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
    >
      <button
        type="button"
        aria-label={ariaLabel ?? label}
        onClick={onClick}
        disabled={disabled}
        className="shrink-0 inline-flex items-center gap-1.5 rounded-md px-2 py-1 transition-colors duration-150"
        style={{
          fontFamily: "var(--font-mono)",
          fontSize: 10,
          fontWeight: 600,
          letterSpacing: "0.08em",
          textTransform: "uppercase",
          color: "var(--color-accent)",
          background:
            "color-mix(in srgb, var(--color-accent) 18%, transparent)",
          border:
            "1px solid color-mix(in srgb, var(--color-accent) 36%, transparent)",
          borderRadius: 6,
          cursor: disabled ? "not-allowed" : "pointer",
          opacity: disabled ? 0.55 : 1,
        }}
      >
        <Icon size={11} weight="bold" />
        {label}
      </button>
    </SmartTooltip>
  );
}

function ProjectTabIcon({
  rootPath,
  isCurrent,
  animate,
  disabled,
  iconDataUrlOverride,
  onAccentColorChange,
}: {
  rootPath: string;
  isCurrent: boolean;
  animate: boolean;
  disabled: boolean;
  /**
   * When defined, the caller owns this tab's icon (a project on another
   * machine, whose icon the host resolves). A non-empty data URL is rendered
   * directly; null falls back to the folder glyph. Either way the local
   * resolveIcon path is skipped, since it can only read the local filesystem.
   */
  iconDataUrlOverride?: string | null;
  onAccentColorChange?: (rootPath: string, color: string | null) => void;
}) {
  const [icon, setIcon] = useState<ProjectIcon | null>(() =>
    disabled ? null : (getProjectIconFromCache(rootPath) ?? null),
  );
  const [failed, setFailed] = useState(false);

  const managedIcon = iconDataUrlOverride !== undefined;
  const overrideIcon: ProjectIcon | null = iconDataUrlOverride
    ? { dataUrl: iconDataUrlOverride, sourcePath: null, mimeType: null }
    : null;
  const displayIcon: ProjectIcon | null = managedIcon ? overrideIcon : icon;

  useEffect(() => {
    if (managedIcon || disabled) return;
    return subscribeProjectIcon(rootPath, () => {
      setFailed(false);
      setIcon(getProjectIconFromCache(rootPath) ?? null);
    });
  }, [disabled, managedIcon, rootPath]);

  useEffect(() => {
    setFailed(false);
    if (managedIcon) {
      setIcon(null);
      return;
    }
    // Honor `disabled` (e.g. project marked missing) BEFORE consulting the
    // cache. Otherwise a project that was successfully resolved earlier in
    // the session keeps showing its stale icon after it goes missing.
    if (disabled) {
      setIcon(null);
      return;
    }
    const cached = getProjectIconFromCache(rootPath);
    if (cached) {
      setIcon(cached);
      return;
    }
    if (!isCurrent) {
      setIcon(null);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      window.ade.project
        .resolveIcon(rootPath)
        .then((nextIcon) => {
          if (cancelled) return;
          setProjectIconCache(rootPath, nextIcon);
          setIcon(nextIcon);
        })
        .catch(() => {
          if (!cancelled) setIcon(null);
        });
    }, 100);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [disabled, isCurrent, rootPath, managedIcon, iconDataUrlOverride]);

  useEffect(() => {
    let cancelled = false;
    const dataUrl = displayIcon?.dataUrl;
    if (!dataUrl || failed) {
      onAccentColorChange?.(rootPath, null);
      return () => {
        cancelled = true;
      };
    }
    deriveIconAccentColor(dataUrl)
      .then((color) => {
        if (!cancelled) onAccentColorChange?.(rootPath, color);
      })
      .catch(() => {
        if (!cancelled) onAccentColorChange?.(rootPath, null);
      });
    return () => {
      cancelled = true;
    };
  }, [failed, displayIcon?.dataUrl, onAccentColorChange, rootPath]);

  return (
    <span
      aria-hidden
      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] text-current"
    >
      {!displayIcon?.dataUrl || failed ? (
        <Folder
          size={14}
          weight="regular"
          className={cn(
            "shrink-0 transition-opacity duration-150",
            isCurrent ? "opacity-90" : "opacity-70",
            animate && "animate-pulse",
          )}
        />
      ) : (
        <img
          src={displayIcon.dataUrl}
          alt=""
          className={cn(
            "h-[14px] w-[14px] shrink-0 rounded-[3px] object-contain transition-opacity duration-150",
            isCurrent ? "opacity-95" : "opacity-75",
            animate && "animate-pulse",
          )}
          draggable={false}
          onError={() => setFailed(true)}
        />
      )}
    </span>
  );
}

export function TopBar({
  personalChatsRouteActive = false,
  browserRouteActive = false,
  musicRouteActive = false,
  accountRouteActive = false,
  hubRouteActive = false,
  settingsRouteActive = false,
  projectSidebarLocked = false,
  onOpenActivityPane,
  onNavigate,
}: {
  personalChatsRouteActive?: boolean;
  /** The machine-level Browser tab (`/browser`) is in front. */
  browserRouteActive?: boolean;
  /** The machine-level Music tab (`/music`) is in front. */
  musicRouteActive?: boolean;
  accountRouteActive?: boolean;
  hubRouteActive?: boolean;
  /** The `#/settings` route is in front. Drives the standalone Settings tab. */
  settingsRouteActive?: boolean;
  /** Settings is in front and holds the project sidebar open, so its toggle is disabled. */
  projectSidebarLocked?: boolean;
  onNavigate?: (path: string, opts?: { replace?: boolean }) => void;
  /** Raises the shell's Activity pane over whatever tab is in front. */
  onOpenActivityPane?: () => void;
} = {}) {
  const project = useAppStore((s) => s.project);
  // A machine-level tab (Chats, Browser) is in front, not a project surface.
  const machineRouteActive = personalChatsRouteActive || browserRouteActive || musicRouteActive;
  const theme = useAppStore((s) => s.theme);
  const usageHeaderPreferences = useUsageHeaderPreferences();
  const hasProject = Boolean(project?.rootPath);
  const projectBinding = useAppStore((s) => s.projectBinding);
  const tabCopyPin = useTabCopyPin();
  const projectHydrated = useAppStore((s) => s.projectHydrated);
  const showWelcome = useAppStore((s) => s.showWelcome);
  const terminalAttention = useAppStore((s) => s.terminalAttention);
  const openRepo = useAppStore((s) => s.openRepo);
  const isNewTabOpen = useAppStore((s) => s.isNewTabOpen);
  const openNewTab = useAppStore((s) => s.openNewTab);
  const cancelNewTab = useAppStore((s) => s.cancelNewTab);
  // Settings with no project open — the new-project screen's own Settings
  // entry. It gets a tab of its own, the way a new tab does, so the header
  // always says which surface is in front.
  const standaloneSettingsOpen = useAppStore((s) => s.standaloneSettingsOpen);
  const setStandaloneSettingsOpen = useAppStore((s) => s.setStandaloneSettingsOpen);
  const isSettingsTabOpen = settingsRouteActive && !hasProject && standaloneSettingsOpen;
  const personalChatsTabOpen = useAppStore((s) => s.personalChatsTabOpen);
  const closePersonalChatsTab = useAppStore((s) => s.closePersonalChatsTab);
  const browserTabOpen = useAppStore((s) => s.browserTabOpen);
  const setBrowserTabOpen = useAppStore((s) => s.setBrowserTabOpen);
  const musicTabOpen = useAppStore((s) => s.musicTabOpen);
  const setMusicTabOpen = useAppStore((s) => s.setMusicTabOpen);
  const projectTransition = useAppStore((s) => s.projectTransition);
  const switchProjectToPath = useAppStore((s) => s.switchProjectToPath);
  // Which open tabs have a loaded project: only those switch at once.
  const projectInfoByRoot = useAppStore((s) => s.projectInfoByRoot);
  const switchRemoteProject = useAppStore((s) => s.switchRemoteProject);
  const [recentProjects, setRecentProjects] = useState<RecentProjectSummary[]>(
    [],
  );
  const localRecentProjects = useMemo(
    () => recentProjects.filter((entry) => entry.kind !== "remote"),
    [recentProjects],
  );
  const [projectAccentColors, setProjectAccentColors] = useState<
    Record<string, string | null>
  >({});
  const [relocatingPath, setRelocatingPath] = useState<string | null>(null);
  // In the browser web client there are no OS windows to open/close and no
  // desktop auto-updater; hide those controls so web shows no dead buttons.
  const webMode = isWebClientMode();
  const [syncSnapshot, setSyncSnapshot] = useState<SyncRoleSnapshot | null>(
    null,
  );
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [connectionsTab, setConnectionsTab] = useState<ConnectionsPanelTab>("machines");
  const [connectionsMachineId, setConnectionsMachineId] = useState<string | null>(null);
  const [remoteSnapshot, setRemoteSnapshot] =
    useState<RemoteRuntimeConnectionSnapshot | null>(null);
  const applyRemoteSnapshot = useCallback(
    (snapshot: RemoteRuntimeConnectionSnapshot) => {
      setRemoteSnapshot((current) =>
        current && current.updatedAt > snapshot.updatedAt ? current : snapshot,
      );
      // A machine that froze says so when it is reached again; once per freeze.
      for (const connection of snapshot.connections) {
        if (!connection.hostStorageWait && !connection.hostStall) continue;
        const machineName = machineLabelForMachine({ hostname: connection.target.hostname, name: connection.target.name?.trim() || connection.target.hostname });
        if (connection.hostStorageWait) {
          announceHostStorageWait({ wait: connection.hostStorageWait, machineKey: connection.target.id, machineName });
        }
        if (connection.hostStall) {
          announceHostStall({ stall: connection.hostStall, machineKey: connection.target.id, machineName });
        }
      }
    },
    [],
  );
  const [publishOpen, setPublishOpen] = useState(false);
  const openProjectTabRoots = useAppStore((s) => s.openProjectTabRoots);
  const setOpenProjectTabRoots = useAppStore((s) => s.setOpenProjectTabRoots);
  const openRemoteProjectTabs = useAppStore((s) => s.openRemoteProjectTabs);
  const setOpenRemoteProjectTabs = useAppStore(
    (s) => s.setOpenRemoteProjectTabs,
  );
  const openProjectTabRootsRef = useRef(openProjectTabRoots);
  const openRemoteProjectTabsRef = useRef(openRemoteProjectTabs);
  // Tab groups and the connection snapshot are both derived later in the
  // component; the removal handler reads them through refs so it can stay a
  // stable callback with empty deps.
  const tabGroupsRef = useRef<ProjectTabGroup[]>([]);
  const remoteSnapshotRef = useRef<RemoteRuntimeConnectionSnapshot | null>(
    null,
  );
  // A logical repo tab remembers its chosen checkout even while another repo
  // is active. This is deliberately per TopBar/window instance: opening a
  // local counterpart must not make an inactive remote tab fall back to the
  // first (local) machine in its group.
  const [preferredBindingKeyByGroup, setPreferredBindingKeyByGroup] = useState<
    Record<string, string>
  >({});
  /** The user's tab order, as binding keys, across every kind of tab. */
  const [tabOrder, setTabOrder] = useState<string[]>([]);
  const [windowId, setWindowId] = useState<number | null>(null);
  const [windowSessionRestored, setWindowSessionRestored] = useState(false);
  const connectionsPanelRef = useRef<HTMLDivElement | null>(null);
  const closeConnections = useCallback(() => setConnectionsOpen(false), []);
  const openConnections = useCallback((tab: ConnectionsPanelTab = "machines", machineId?: string) => {
    setConnectionsTab(tab);
    setConnectionsMachineId(machineId ?? null);
    setConnectionsOpen(true);
  }, []);
  const isProjectBusy = projectTransition != null || relocatingPath != null;
  // A first open of another machine's tab waits on that machine, which may
  // be stalled: a press on any tab or Home replaces it at once (the preload
  // drops its late answer). Closing, dragging and moving tabs still wait.
  const remoteOpenPending = projectTransition?.remoteOpen != null;
  const pressReplacesOpen = remoteOpenPending && relocatingPath == null;
  const isPressBlocked = isProjectBusy && !pressReplacesOpen;
  const cancelRemoteOpen = useAppStore((s) => s.cancelRemoteOpen);
  const remoteOpenStillConnecting = useRemoteOpenStillConnecting();
  useEscapeCancelsRemoteOpen();
  const remoteBinding =
    projectBinding?.kind === "remote" ? projectBinding : null;
  const chromePanelOccludesNativeBrowser = !webMode && connectionsOpen;
  const workspaceProjectOpen =
    projectHydrated === true &&
    showWelcome !== true &&
    isNewTabOpen !== true &&
    Boolean(project?.rootPath) &&
    !remoteBinding;
  // The sidebar toggle only shows while a project surface is on screen: not on
  // the welcome page, a new tab, Chats, or the account page.
  const projectSurfaceVisible =
    projectHydrated === true &&
    showWelcome !== true &&
    isNewTabOpen !== true &&
    Boolean(project?.rootPath) &&
    !machineRouteActive &&
    !accountRouteActive &&
    !hubRouteActive;
  const keybindings = useAppStore((s) => s.keybindings);
  const sidebarToggleShortcut = projectSidebarShortcutLabel(keybindings, PROJECT_SIDEBAR_TOGGLE_KEYBINDING);

  const projectRootForRemote = workspaceProjectOpen
    ? (project?.rootPath ?? null)
    : null;
  const {
    hasGitHubRemote,
    hasOrigin,
    refresh: refreshRemote,
  } = useGithubProjectRemote(projectRootForRemote);
  const publishDefaultName = useMemo(() => {
    const root = project?.rootPath;
    if (!root) return "";
    const segments = root.split(/[\\/]/).filter(Boolean);
    return segments[segments.length - 1] ?? "";
  }, [project?.rootPath]);
  // Hide the Publish CTA when ANY origin remote is configured — including
  // non-GitHub origins, which would cause publishCurrentProject to throw
  // remote_already_exists.
  const showPublishPill =
    workspaceProjectOpen &&
    Boolean(project?.rootPath) &&
    hasGitHubRemote === false &&
    hasOrigin === false;
  const connectedRemoteCount = remoteSnapshot?.connectedCount ?? 0;
  const remoteStatusCount = Math.max(connectedRemoteCount, openRemoteProjectTabs.length);
  const remoteConnected = connectedRemoteCount > 0;
  const syncConnected = isSyncConnected(syncSnapshot);
  const webConnected = isWebSyncConnected(syncSnapshot);
  const hasOwnComputer = useHasOwnComputer();
  const showSyncControl = projectHydrated === true;
  const syncStatusTargetKey =
    remoteBinding?.key ?? project?.rootPath ?? "machine";
  const syncStatusTargetRef = useRef(syncStatusTargetKey);

  useEffect(() => {
    openProjectTabRootsRef.current = openProjectTabRoots;
  }, [openProjectTabRoots]);

  useEffect(() => {
    // The first paint has an empty tab list. Sending it before the window
    // session is read would replace the tabs the main process restored.
    if (!windowSessionRestored) return;
    window.ade.app.setWindowProjectTabs(openProjectTabRoots).catch(() => {});
  }, [openProjectTabRoots, windowSessionRestored]);

  useEffect(() => {
    if (!windowSessionRestored) return;
    const persistBindings = window.ade.app.setWindowProjectBindings;
    if (!isAdeAvailable(persistBindings)) return;
    void persistBindings(openRemoteProjectTabs).catch(() => {});
  }, [openRemoteProjectTabs, windowSessionRestored]);

  useEffect(() => {
    openRemoteProjectTabsRef.current = openRemoteProjectTabs;
  }, [openRemoteProjectTabs]);

  // Route native View-menu (and keyboard) zoom through the shared zoom store,
  // the same path the settings sidebar's zoom buttons use, so the display %,
  // persistence, and the traffic-light inset stay in sync. The bar has no zoom
  // buttons of its own; it listens here because it is always mounted.
  useEffect(() => {
    const onCommand = window.ade?.zoom?.onCommand;
    if (typeof onCommand !== "function") return;
    return onCommand((command) => {
      // Electron consumes CmdOrCtrl+=/−/0 as menu accelerators before any
      // renderer keydown, so a surface that wants those chords for its own
      // content — the built-in browser's page zoom — has to be offered the
      // command here. It declines unless it actually has focus.
      if (consumeAppZoomCommand(command)) return;
      if (command === "in") zoomAppIn();
      else if (command === "out") zoomAppOut();
      else resetAppZoom();
    });
  }, []);

  /**
   * ⌘F and ⌘W, offered to the pane that has the keyboard before the app
   * answers them.
   *
   * Both are native menu accelerators, so a renderer keydown binding never sees
   * them on the packaged app — and the built-in browser's page is a different
   * WebContents, so when you are clicked into a page this renderer gets no key
   * event at all. Whatever claims the command handles it; ⌘W otherwise means
   * what it always meant, which is the ordinary window close WITH its prompt.
   */
  useEffect(() => {
    const onMenuCommand = window.ade?.app?.onMenuCommand;
    if (typeof onMenuCommand !== "function") {
      // No native menu (the web client): ⌘F arrives as a keydown.
      return installFindKeyBridge();
    }
    return onMenuCommand((command) => {
      if (consumeAppMenuCommand(command)) return;
      if (command === "close-tab") {
        void window.ade?.app?.requestWindowClose?.().catch(() => {});
        return;
      }
      /*
        Unclaimed ⌘F. There is no app-wide find, so the last thing worth trying
        is the surface that actually has the keyboard: replay the chord as a
        keydown on the focused element, which is the path any panel with a
        local `onKeyDown` find binding already listens on. The event is
        untrusted, so it can trigger no browser default — if nothing handles
        it, this is a no-op, which is the correct outcome for a screen with
        nothing to find in.
      */
      const target = document.activeElement;
      if (!(target instanceof HTMLElement) || !target.isConnected) return;
      target.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "f",
          code: "KeyF",
          metaKey: isMac,
          ctrlKey: !isMac,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  }, []);

  const fetchRecent = useCallback((options?: { force?: boolean }) => {
    listRecentProjectsCached(options)
      .then((rows) => setRecentProjects(rows))
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetchRecent({ force: true });
  }, [project?.rootPath, fetchRecent]);

  // A new copy on this computer joins its tab once the recent list has it.
  // A copy on another machine comes in through the connection snapshot.
  useEffect(
    () =>
      subscribeCopyJobReady((job) => {
        if (job.machine.targetId == null) fetchRecent({ force: true });
      }),
    [fetchRecent],
  );

  useEffect(() => {
    const rootPath = project?.rootPath ?? null;
    if (!rootPath) {
      // Do NOT wipe the tab list here. `project` goes briefly null on every
      // remote bind/unbind: `bindWindowToRemoteProject` emits
      // projectChanged(null) and projectBindingChanged(remote) as two separate
      // IPC messages, so the renderer momentarily sees
      // project==null && !remoteBinding && showWelcome==true even though the
      // window is just switching to a remote project — and wiping here would
      // delete every local tab (any path). A genuine close already clears the
      // list authoritatively in closeProject() (appStore), so this effect only
      // needs to ADD the current local root, never remove.
      return;
    }
    if (remoteBinding) {
      return;
    }
    // A local binding for another folder means `project` is stale: the
    // binding of a new local project can arrive before the project, and the
    // old `project` may be a remote copy's folder. Adding it would make a
    // local tab for a folder that exists only on the other machine.
    if (projectBinding?.kind === "local" && projectBinding.rootPath !== rootPath) {
      return;
    }
    // Skip while a transition targeting a *different* root is in flight.
    // During switch/close, `project` briefly points at the OLD root before
    // the await resolves; re-adding it here would resurrect a tab the user
    // just removed via handleRemoveTab.
    if (projectTransition != null && projectTransition.rootPath !== rootPath) {
      return;
    }
    setOpenProjectTabRoots((prev) =>
      prev.includes(rootPath) ? prev : [...prev, rootPath],
    );
  }, [project?.rootPath, projectBinding, remoteBinding, projectTransition]);

  useEffect(() => {
    if (!remoteBinding) return;
    setOpenProjectTabRoots((prev) =>
      useAppStore.getState().projectInfoByRoot[remoteBinding.rootPath]
        ? prev
        : prev.filter((rootPath) => rootPath !== remoteBinding.rootPath),
    );
    setOpenRemoteProjectTabs((prev) => {
      const existingIndex = prev.findIndex(
        (entry) => entry.key === remoteBinding.key,
      );
      if (existingIndex === -1) return [...prev, remoteBinding];
      const next = [...prev];
      next[existingIndex] = remoteBinding;
      return next;
    });
  }, [remoteBinding]);

  // No effect empties the remote tabs when the window has no project: main can
  // close the front project for a moment ("Start fresh", "Use this copy"), and
  // tabs of other computers must stay. A real close empties both tab lists in
  // the store's `closeProject`.

  const projectTabs = useMemo<RecentProjectSummary[]>(
    () =>
      openProjectTabRoots.map((rootPath) => {
        const recent = localRecentProjects.find(
          (entry) => entry.rootPath === rootPath,
        );
        if (recent) return recent;
        return {
          rootPath,
          displayName:
            project?.rootPath === rootPath
              ? (project.displayName ?? fallbackProjectName(rootPath))
              : fallbackProjectName(rootPath),
          exists: true,
          lastOpenedAt: "",
        };
      }),
    [localRecentProjects, openProjectTabRoots, project],
  );

  const remoteConnectionState = useCallback(
    (targetId: string): RemoteRuntimeConnectionState =>
      // ADE Cloud answers from the account: never a disconnected tab.
      isAdeCloudTargetId(targetId)
        ? "connected"
        : remoteSnapshot?.connections.find((entry) => entry.target.id === targetId)
          ?.state ?? "idle",
    [remoteSnapshot],
  );

  // The join key for the remote side of a repo group. It comes straight from
  // the connection snapshot the renderer already holds — no extra IPC, no poll.
  const remoteOriginByKey = useMemo(() => {
    const byKey: Record<string, string | null> = {};
    for (const tab of openRemoteProjectTabs) {
      const connection =
        remoteSnapshot?.connections.find(
          (entry) => entry.target.id === tab.targetId,
        ) ?? null;
      byKey[tab.key] =
        connection?.projects.find((entry) => entry.projectId === tab.projectId)
          ?.gitOriginUrl ?? tab.gitOriginUrl ?? null;
    }
    return byKey;
  }, [openRemoteProjectTabs, remoteSnapshot]);

  const activeTabBindingKey = remoteBinding?.key ?? project?.rootPath ?? null;
  const activeTabBindingKeyRef = useRef(activeTabBindingKey);
  activeTabBindingKeyRef.current = activeTabBindingKey;
  const knownRemoteProjectTabs = useMemo<RemoteOpenProjectBinding[]>(() => {
    const byKey = new Map<string, RemoteOpenProjectBinding>();
    const add = (binding: RemoteOpenProjectBinding) => {
      byKey.set(binding.key, binding);
    };
    for (const recent of recentProjects) {
      const binding = remoteBindingFromRecent(recent);
      if (binding) add(binding);
    }
    for (const connection of remoteSnapshot?.connections ?? []) {
      for (const remoteProject of connection.projects ?? []) {
        add({
          kind: "remote",
          key: remoteProjectBindingKey(connection.target.id, remoteProject.projectId),
          targetId: connection.target.id,
          runtimeName: connection.target.name,
          hostname: connection.target.hostname,
          projectId: remoteProject.projectId,
          rootPath: remoteProject.rootPath,
          displayName: remoteProject.displayName,
          gitOriginUrl: remoteProject.gitOriginUrl,
          iconDataUrl: remoteProject.icon?.dataUrl ?? null,
        });
      }
    }
    return [...byKey.values()];
  }, [recentProjects, remoteSnapshot]);

  // One tab per repository (S4). Local and remote copies of the same repo are
  // one tab, keyed by the account project. The tab is the repo: its machines
  // are not picked here, every tab shows all of them.
  useAccountProjectListClient();
  // Every online computer with a copy of the tab's repository joins the tab.
  useConnectRepositoryCopies();
  const repositoryIdentity = useRepositoryIdentity();
  // A move: a tab's copy is replaced by another copy of its repository (the
  // copy in front changed to one on another computer that no tab had open, or
  // a fallback, a clone or a removal put one in its place). The new copy stays
  // in the tab the move was made in (`joinTabOf`) while the old copy is open;
  // once it closes, a copy that replaced a tab of its own keeps a tab of its
  // own. A second checkout on the same computer is not a move: it opens in a
  // tab of its own.
  const lastTabsRef = useRef<{
    activeKey: string | null;
    activeMachine: string | null;
    openKeys: ReadonlySet<string>;
    tabPage: boolean;
  }>({
    activeKey: null,
    activeMachine: null,
    openKeys: new Set(),
    tabPage: false,
  });
  const joinTabOfRef = useRef(new Map<string, string>());
  const inheritedOwnTabsRef = useRef(new Set<string>());
  /** Records that `to` takes the place of `from` in its tab; call before the open lists change. */
  const noteTabMove = useCallback((from: string, to: string) => {
    if (from === to) return;
    const moves = joinTabOfRef.current;
    moves.set(to, moves.get(from) ?? from);
    // A tab that moved while another tab is in front opens the new copy on
    // its next click, not the copy it left.
    setPreferredBindingKeyByGroup((current) => {
      let next: Record<string, string> | null = null;
      for (const [groupId, key] of Object.entries(current)) {
        if (key !== from) continue;
        next ??= { ...current };
        next[groupId] = to;
      }
      return next ?? current;
    });
  }, []);
  const projectTabPageInFront = !isNewTabOpen;
  const tabMoves = useMemo(() => {
    const openKeys = new Set([...openProjectTabRoots, ...openRemoteProjectTabs.map((entry) => entry.key)]);
    const last = lastTabsRef.current;
    const moves = joinTabOfRef.current;
    const inheritedOwn = inheritedOwnTabsRef.current;
    const activeMachine = activeTabBindingKey ? remoteBinding?.targetId ?? "local" : null;
    if (
      activeTabBindingKey
      && last.tabPage
      && last.activeKey
      && last.activeKey !== activeTabBindingKey
      && last.activeMachine !== activeMachine
      && last.openKeys.has(last.activeKey)
      && !last.openKeys.has(activeTabBindingKey)
    ) {
      moves.set(activeTabBindingKey, moves.get(last.activeKey) ?? last.activeKey);
    }
    const ownBefore = ownTabKeysOf(tabGroupsRef.current);
    // The copy in front may join the open list a render later.
    const gone = (key: string) => key !== activeTabBindingKey && !openKeys.has(key);
    // Until the window session is back, the open lists are the empty first
    // paint: the own tabs restored from it must not be dropped as gone.
    if (!windowSessionRestored) {
      lastTabsRef.current = { activeKey: activeTabBindingKey, activeMachine, openKeys, tabPage: projectTabPageInFront };
      return { joinTabOf: new Map(moves), inheritedOwn: new Set(inheritedOwn) };
    }
    for (const [key, from] of moves) {
      if (gone(key)) {
        moves.delete(key);
      } else if (!openKeys.has(from)) {
        if (ownBefore.has(from) || inheritedOwn.has(from)) inheritedOwn.add(key);
        moves.delete(key);
      }
    }
    for (const key of inheritedOwn) if (gone(key)) inheritedOwn.delete(key);
    lastTabsRef.current = { activeKey: activeTabBindingKey, activeMachine, openKeys, tabPage: projectTabPageInFront };
    return { joinTabOf: new Map(moves), inheritedOwn: new Set(inheritedOwn) };
  }, [activeTabBindingKey, openProjectTabRoots, openRemoteProjectTabs, projectTabPageInFront, remoteBinding?.targetId, windowSessionRestored]);
  const tabGroups = useMemo(
    () =>
      groupProjectTabs({
        localTabs: projectTabs,
        remoteTabs: openRemoteProjectTabs,
        knownLocalTabs: localRecentProjects,
        knownRemoteTabs: knownRemoteProjectTabs,
        remoteOriginByKey,
        activeBindingKey: activeTabBindingKey,
        preferredBindingKeyByGroup,
        order: tabOrder,
        canonicalOrigin: repositoryIdentity.canonicalOrigin,
        repositoryIdForOrigin: repositoryIdentity.repositoryIdForOrigin,
        // The last grouping: a second clone that has its own tab keeps it.
        ownTabKeys: new Set([...ownTabKeysOf(tabGroupsRef.current), ...tabMoves.inheritedOwn]),
        joinTabOf: tabMoves.joinTabOf,
      }),
    [
      activeTabBindingKey,
      tabMoves,
      knownRemoteProjectTabs,
      localRecentProjects,
      openRemoteProjectTabs,
      preferredBindingKeyByGroup,
      projectTabs,
      remoteOriginByKey,
      repositoryIdentity,
      tabOrder,
    ],
  );

  useEffect(() => {
    tabGroupsRef.current = tabGroups;
  }, [tabGroups]);

  // The shared project record: one name and one icon per repository on every
  // machine of the account. Names show here; when another machine changes a
  // repository's icon, its tabs ask for the icon again.
  const recordScopes = useMemo(
    () => tabGroups.flatMap((group) => {
      const scope = projectRecordScope(group.origin ?? null);
      return scope ? [scope] : [];
    }),
    [tabGroups],
  );
  const refreshRecordIcon = useCallback((scope: string) => {
    const targets = new Set<string>();
    for (const group of tabGroupsRef.current) {
      if (projectRecordScope(group.origin ?? null) !== scope) continue;
      for (const machine of group.machines) {
        if (machine.isLocal) {
          void window.ade.project
            .resolveIcon(machine.rootPath)
            .then((icon) => publishProjectIcon(machine.rootPath, icon))
            .catch(() => {});
        } else if (machine.binding?.kind === "remote") {
          targets.add(machine.binding.targetId);
        }
      }
    }
    // Only a machine already connected is asked: this must never wake one.
    for (const targetId of targets) {
      const state = remoteSnapshotRef.current?.connections.find((entry) => entry.target.id === targetId)?.state;
      if (state === "connected") void window.ade.remoteRuntime.listProjects(targetId).catch(() => {});
    }
  }, []);
  // This computer's own names: a folder with no repository keeps its name
  // here, and so does one whose name the account couldn't take.
  const localNameRoots = useMemo(
    () => tabGroups.flatMap((group) => group.machines.filter((machine) => machine.isLocal).map((machine) => machine.rootPath)),
    [tabGroups],
  );
  const recordNames = useProjectRecords(recordScopes, refreshRecordIcon, localNameRoots);
  const recordNameFor = useCallback(
    (group: ProjectTabGroup): string | null => {
      // The account's name wins; a cleared one is final (the folder's name);
      // this computer's own shows only while the account holds no value.
      const scope = projectRecordScope(group.origin ?? null);
      const shared = scope ? recordNames.byScope.get(scope) : undefined;
      if (shared) return shared;
      if (scope && recordNames.cleared.has(scope)) {
        const machine = group.machines.find((entry) => entry.isLocal) ?? group.machines[0];
        return machine?.rootPath ? basenameCrossPlatform(machine.rootPath) || null : null;
      }
      const local = group.machines.find((machine) => machine.isLocal && recordNames.byRoot.has(machine.rootPath));
      return local ? recordNames.byRoot.get(local.rootPath) ?? null : null;
    },
    [recordNames],
  );
  const recordNameForRef = useRef(recordNameFor);
  recordNameForRef.current = recordNameFor;
  /** The account's shared custom icon for the group's repository, if any. */
  const recordIconFor = useCallback(
    (group: ProjectTabGroup): string | null => {
      const scope = projectRecordScope(group.origin ?? null);
      return scope ? recordNames.iconsByScope.get(scope) ?? null : null;
    },
    [recordNames],
  );
  const recordIconForRef = useRef(recordIconFor);
  recordIconForRef.current = recordIconFor;

  // The window title names the project in front by the name its tab shows
  // (the main process titles it by the folder when the project opens).
  const frontTabName = useMemo(() => {
    if (!activeTabBindingKey || showWelcome === true) return null;
    const group = tabGroups.find((entry) => entry.machines.some((machine) => machine.bindingKey === activeTabBindingKey));
    if (!group) return null;
    return recordNameFor(group) ?? group.machines.find((machine) => machine.bindingKey === activeTabBindingKey)?.displayName ?? null;
  }, [activeTabBindingKey, recordNameFor, showWelcome, tabGroups]);
  // Home and a window with no project are titled by the app alone. The main
  // process leaves a title it didn't set alone (`setWindowTitle`), so a late
  // project event can't put the folder's name back over this one.
  useEffect(() => {
    document.title = frontTabName ? `${frontTabName} - ${BRAND.NAME}` : BRAND.NAME;
  }, [activeTabBindingKey, frontTabName]);

  useEffect(() => {
    remoteSnapshotRef.current = remoteSnapshot;
  }, [remoteSnapshot]);

  useEffect(() => {
    if (!activeTabBindingKey) return;
    const activeGroup = tabGroups.find((group) =>
      group.machines.some((machine) => machine.bindingKey === activeTabBindingKey));
    if (!activeGroup) return;
    setPreferredBindingKeyByGroup((current) =>
      current[activeGroup.id] === activeTabBindingKey
        ? current
        : { ...current, [activeGroup.id]: activeTabBindingKey });
  }, [activeTabBindingKey, tabGroups]);

  // The open copies in a tab of their own, for the window's memory: a reload
  // or a launch brings each back as its own tab.
  const ownTabKeysNow = useMemo(() => {
    const open = new Set([...openProjectTabRoots, ...openRemoteProjectTabs.map((entry) => entry.key)]);
    return [...ownTabKeysOf(tabGroups)].filter((key) => open.has(key)).sort();
  }, [openProjectTabRoots, openRemoteProjectTabs, tabGroups]);
  // One tab and one open copy per repository, kept across a reload and a launch.
  useRepositoryTabStrip({
    windowSessionRestored,
    projectBusy: isProjectBusy,
    webMode,
    tabGroups,
    activeBindingKey: activeTabBindingKey,
    openProjectTabRoots,
    openRemoteProjectTabs,
    setOpenProjectTabRoots,
    setOpenRemoteProjectTabs,
    setTabOrder,
    preferredBindingKeyByGroup,
    tabOrder,
    noTabInFront: showWelcome === true || isNewTabOpen === true,
    recordNameFor,
    ownTabKeys: ownTabKeysNow,
  });

  /**
   * An open of a remote copy failed while its computer is not connected: it
   * did not answer, or it is an ADE Cloud computer that sleeps (an open never
   * wakes one). The tab still comes to the front, bound to ADE Cloud, and
   * opens its copy when the computer is back. False when the tab stays: a
   * connected computer that refused the open keeps the error banner, a folder
   * with no repository has no ADE Cloud tab, and a later choice (another
   * open, or Home) owns the front. Signed out, or for an origin that is a
   * folder rather than a hosted repository, a warm tab keeps its cached view
   * and the "Can't reach" banner (the preload's failed front) instead.
   * `frontBefore` is `frontOfWindow()` taken
   * just before the open started. An open refused because the computer is
   * asleep falls back even while its link still reads connected (a sleeping
   * computer's relay can look open).
   */
  // ADE Cloud is the account's machine: signed out there is no ADE Cloud tab
  // to move to. The shared status is kept current by the account surfaces;
  // this reads nothing itself.
  const accountUserId = useAccountUserId();
  const signedInRef = useRef(accountUserId != null);
  signedInRef.current = accountUserId != null;
  const moveFailedOpenToAdeCloud = useCallback((
    binding: RemoteOpenProjectBinding,
    adeCloud: AdeCloudBindingProject | null,
    frontBefore: WindowFront,
    error: unknown,
  ): boolean => {
    const connected = !refusedAsAsleep(error) && (remoteSnapshotRef.current?.connections ?? []).some((connection) => (
      connection.target.id === binding.targetId && connection.state === "connected"
    ));
    const store = useAppStore.getState();
    const front = frontOfWindow();
    const chosenSince = front.bindingKey !== frontBefore.bindingKey || front.newTab !== frontBefore.newTab;
    if (connected || !adeCloud || !signedInRef.current || store.projectTransition || chosenSince) return false;
    const nextRemoteTabs = openRemoteProjectTabsRef.current.filter((entry) => entry.key !== binding.key);
    openRemoteProjectTabsRef.current = nextRemoteTabs;
    setOpenRemoteProjectTabs(nextRemoteTabs);
    // Keep the tab's view (its chat and draft) for when the computer is back.
    store.evictProjectDataCaches(binding.key);
    useAppStore.setState({ projectTransitionError: null });
    void store.openAdeCloudProject(adeCloud).catch(reportStripRestoreFailure);
    return true;
  }, [setOpenRemoteProjectTabs]);

  useEffect(() => {
    let cancelled = false;
    markBoot("session-asked");
    window.ade.app
      .getWindowSession()
      .then((session) => {
        markBoot("session-answered");
        if (cancelled) return;
        setWindowId(session.windowId);
        // The main process keeps only the binding in front; this window's
        // own memory brings back its other remote tabs after a reload (S4).
        const strip = readWindowStripMemory();
        if (strip) {
          setPreferredBindingKeyByGroup((current) => ({ ...strip.preferredBindingKeyByGroup, ...current }));
          setTabOrder((current) => (current.length > 0 ? current : strip.tabOrder));
        }
        // A launch: main hands back the strip it saved, by repository (S5).
        // A reload reads the window's own memory above instead.
        const launchStrip = !strip && session.repositoryTabs && session.repositoryTabs.tabs.length > 0
          ? restoredStripFromSaved(session.repositoryTabs)
          : null;
        // Each copy that had a tab of its own gets it back, before the
        // grouping first sees both copies of its repository open.
        for (const key of strip?.ownTabKeys ?? launchStrip?.ownTabKeys ?? []) inheritedOwnTabsRef.current.add(key);
        if (launchStrip) {
          setTabOrder((current) => (current.length > 0 ? current : launchStrip.tabOrder));
          for (const tab of launchStrip.adeCloudTabs) {
            void useAppStore.getState().openAdeCloudProject(tab, { activate: false });
          }
        }
        // Tabs an older version kept with no computer: bound to ADE Cloud now.
        for (const tab of takeLegacyNoMachineTabs()) {
          void useAppStore.getState().openAdeCloudProject(adeCloudProjectForTabId(tab.id, tab.displayName), { activate: false });
        }
        const sessionBindings = [
          ...(session.openProjectBindings ?? []),
          ...(strip?.remoteTabs ?? []),
          ...(launchStrip?.remoteBindings ?? []),
        ];
        if (sessionBindings.length) {
          // A DAEX Cloud tab an older build saved with a doubled id or no
          // origin heals here, so it lists its saved chats again.
          const restoredRemoteBindings = sessionBindings.filter(
            (entry): entry is RemoteOpenProjectBinding => entry.kind === "remote",
          ).map((entry) => healedAdeCloudBinding(entry));
          if (restoredRemoteBindings.length > 0) {
            setOpenRemoteProjectTabs((current) => {
              const byKey = new Map(current.map((entry) => [entry.key, entry]));
              for (const entry of restoredRemoteBindings) if (!byKey.has(entry.key)) byKey.set(entry.key, entry);
              return [...byKey.values()];
            });
          }
        }
        // Restore every local tab root, loaded or not: an idle project's
        // context may be released while its tab stays open. Hosted web sends
        // only the loaded list.
        const restored = [...(session.openProjectTabRoots
          ?? session.openProjectTabs.map((entry) => entry.rootPath))];
        for (const root of launchStrip?.localRoots ?? []) {
          if (!restored.includes(root)) restored.push(root);
        }
        if (restored.length > 0) {
          for (const tabProject of session.openProjectTabs) {
            useAppStore.getState().rememberProjectInfo(tabProject);
          }
          // Merge, don't replace: keep any extra local roots the renderer
          // already knows about after the restored ones.
          setOpenProjectTabRoots((prev) => {
            const merged = [...restored];
            for (const root of prev) {
              if (!merged.includes(root)) merged.push(root);
            }
            return merged;
          });
        } else if (!session.binding && !session.project) {
          // Only wipe on a genuinely empty session. A remote-bound window with
          // an empty snapshot must NOT clear local tabs — that's the reload
          // variant of the disappearing-tab bug.
          setOpenProjectTabRoots([]);
        }
        setWindowSessionRestored(true);
        // The tab that was in front comes back in front, unless the launch
        // already opened a project (a startup project, an update restore).
        const active = launchStrip?.active ?? null;
        if (active && !session.binding && !session.project) {
          const store = useAppStore.getState();
          if (!active.copy) {
            void store.openAdeCloudProject(adeCloudProjectForTabId(active.id, active.displayName)).catch(reportStripRestoreFailure);
          } else if (active.copy.kind === "local") {
            // The folder's Work view shows at once from saved state while the
            // brain opens it, so the composer takes input before the open ends.
            void store.switchProjectToPath(active.copy.rootPath, { skipWorktreeGate: true, showCachedView: true }).catch(reportStripRestoreFailure);
          } else {
            const copy = active.copy.binding;
            // A repository's tab comes back in front even when its computer
            // sleeps or does not answer, bound to ADE Cloud, as a tab click does.
            const repository = adeCloudProjectForCopy(active.id, active.displayName, copy);
            const frontBefore = frontOfWindow();
            void store.switchRemoteProject(copy.targetId, copy.projectId).catch((error: unknown) => {
              if (!moveFailedOpenToAdeCloud(copy, repository, frontBefore, error)) reportStripRestoreFailure(error);
            });
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          setWindowId(null);
          setWindowSessionRestored(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [moveFailedOpenToAdeCloud, setOpenProjectTabRoots]);

  useEffect(() => {
    const remoteRuntime = window.ade.remoteRuntime;
    if (!remoteRuntime?.getConnectionSnapshot) return;
    let cancelled = false;
    void remoteRuntime
      .getConnectionSnapshot()
      .then((snapshot) => {
        if (!cancelled) applyRemoteSnapshot(snapshot);
      })
      .catch(() => {});
    const unsubscribe =
      remoteRuntime.onConnectionSnapshotChanged?.((snapshot) => {
        if (!cancelled) applyRemoteSnapshot(snapshot);
      }) ?? (() => {});
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [applyRemoteSnapshot]);

  useEffect(() => {
    if (!chromePanelOccludesNativeBrowser || typeof window === "undefined") return undefined;
    window.dispatchEvent(new Event(ADE_BROWSER_VIEW_OCCLUSION_START_EVENT));
    return () => {
      window.dispatchEvent(new Event(ADE_BROWSER_VIEW_OCCLUSION_END_EVENT));
    };
  }, [chromePanelOccludesNativeBrowser]);

  // Re-fetch when app regains focus (catches external deletions).
  useEffect(() => {
    const onFocus = () => fetchRecent();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [fetchRecent]);

  // Re-fetch when the main process reports a missing project.
  useEffect(() => {
    const unsub = window.ade.project.onMissing(() => fetchRecent({ force: true }));
    return unsub;
  }, [fetchRecent]);

  useEffect(() => {
    let cancelled = false;
    let statusRequestVersion = 0;
    let started = false;
    let startupTimer: number | null = null;
    let disposeSyncEvents: (() => void) | null = null;
    if (!showSyncControl) {
      setSyncSnapshot(null);
      setConnectionsOpen(false);
      return () => {
        cancelled = true;
      };
    }
    const refreshSyncStatus = () => {
      const requestVersion = ++statusRequestVersion;
      void window.ade.sync
        .getStatus({ includeTransferReadiness: false })
        .then((snapshot) => {
          if (!cancelled && requestVersion === statusRequestVersion)
            setSyncSnapshot(snapshot);
        })
        .catch(() => {
          if (!cancelled && requestVersion === statusRequestVersion)
            setSyncSnapshot(null);
        });
    };
    if (syncStatusTargetRef.current !== syncStatusTargetKey) {
      syncStatusTargetRef.current = syncStatusTargetKey;
      setSyncSnapshot(null);
    }
    const startSyncStatus = () => {
      if (cancelled || started) return;
      started = true;
      refreshSyncStatus();
      disposeSyncEvents = window.ade.sync.onEvent((event) => {
        if (!cancelled && event.type === "sync-status") {
          statusRequestVersion += 1;
          setSyncSnapshot(event.snapshot);
        }
      });
    };
    const onFocus = () => {
      if (started) {
        refreshSyncStatus();
      } else {
        startSyncStatus();
      }
    };
    startupTimer = window.setTimeout(
      startSyncStatus,
      connectionsOpen ? 0 : PHONE_SYNC_STARTUP_DELAY_MS,
    );
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      if (startupTimer != null) window.clearTimeout(startupTimer);
      window.removeEventListener("focus", onFocus);
      disposeSyncEvents?.();
    };
    // Background projects don't broadcast sync-status events (main.ts filters
    // them to the active project), so we re-run this effect when the routed
    // runtime target changes and let the delayed startup check pick up the
    // current state. With no project open, sync calls fall back to the
    // machine-level brain service. Focus and explicit drawer opens still
    // refresh immediately.
  }, [connectionsOpen, showSyncControl, syncStatusTargetKey]);

  // Let other surfaces (e.g. the Account page) open the Connections panel to a
  // specific tab.
  useEffect(() => {
    const unsubscribe = subscribeOpenConnectionsPanel((tab, machineId) => {
      openConnections(tab, machineId);
    });
    if (!webMode) return unsubscribe;
    // ADE Web callers that still send the old chip's open event.
    const onWebOpenRequest = (event: Event) => {
      const detail = (event as CustomEvent<{ tab?: ConnectionsPanelTab; machineId?: string } | null>).detail;
      openConnections(detail?.tab ?? "machines", detail?.machineId);
    };
    window.addEventListener("ade-web:open-connections", onWebOpenRequest);
    return () => {
      unsubscribe();
      window.removeEventListener("ade-web:open-connections", onWebOpenRequest);
    };
  }, [openConnections, webMode]);

  const checkForActiveWorkloads = useCallback(
    async (projectRootPath: string): Promise<boolean> => {
      if (project?.rootPath !== projectRootPath) return true;
      // The work that stops is the work on the copy this tab closes.
      const closingPin = tabCopyPin;
      if (!closingPin) return true;

      try {
        const [runningSessions, agentChats] =
          await Promise.all([
            window.ade.sessions.list({ status: "running" }, closingPin),
            window.ade.agentChat.list(undefined, closingPin),
          ]);

        const activeSessionCount = runningSessions.filter(
          (session) => session.status === "running",
        ).length;
        const activeChatCount = agentChats.filter(
          (chat) => chat.status === "active",
        ).length;

        const warnings: string[] = [];
        if (activeSessionCount > 0) {
          warnings.push(
            `${activeSessionCount} running terminal session${activeSessionCount === 1 ? "" : "s"}`,
          );
        }
        if (activeChatCount > 0) {
          warnings.push(
            `${activeChatCount} active chat${activeChatCount === 1 ? "" : "s"}`,
          );
        }
        if (warnings.length === 0) return true;

        const message = [
          "The following active work items will be terminated:",
          ...warnings.map((line) => `- ${line}`),
          "",
          "Do you want to continue?",
        ].join("\n");

        return await confirmDialog({
          title: "You are about to close this project.",
          message,
          confirmLabel: "Continue",
          destructive: true,
        });
      } catch {
        return true;
      }
    },
    [project?.rootPath, tabCopyPin],
  );

  const handleOpenNew = useCallback(() => {
    if (isPressBlocked) return;
    openNewTab();
    if (machineRouteActive || accountRouteActive || hubRouteActive) onNavigate?.("/work");
  }, [accountRouteActive, hubRouteActive, isPressBlocked, onNavigate, openNewTab, machineRouteActive]);
  // The batch launcher's model picker needs a way out of its empty Harnesses
  // tab. It routes through the same `onNavigate` the shell supplies, so a top
  // bar rendered without a router (tests) simply has no CTA.
  const openHarnessSettings = useMemo(
    () => (onNavigate ? () => onNavigate(settingsRouteFor("agents.harnesses")) : undefined),
    [onNavigate],
  );

  const handleOpenNewWindow = useCallback(() => {
    if (isProjectBusy) return;
    window.ade.app.newWindow().catch(() => {});
  }, [isProjectBusy]);

  // Activity is account-wide, so it never depends on a project being open — and
  // it is a modal, not a tab, so opening it flips shell state instead of
  // navigating. The `/activity` pathname still works as a deep link; the shell
  // turns it back into this same flip.
  const handleOpenActivityPane = useCallback(() => {
    if (onOpenActivityPane) onOpenActivityPane();
    else onNavigate?.("/activity");
  }, [onNavigate, onOpenActivityPane]);

  // Clicking a project tab while either the personal-chats or account machine
  // route is foreground must leave it, or ProjectTabHost's route replay never
  // surfaces the project. Navigate to the CURRENT binding's stored route so the
  // route-cache effect writes that same value back instead of stamping /work
  // over the project's remembered position.
  const leaveMachineRoute = useCallback(() => {
    if (!machineRouteActive && !accountRouteActive && !hubRouteActive) return;
    const currentBindingKey = remoteBinding
      ? remoteBinding.key
      : project?.rootPath
        ? `local:${project.rootPath}`
        : null;
    const route = (currentBindingKey ? readStoredProjectRoute(currentBindingKey) : null) ?? "/work";
    onNavigate?.(route, { replace: true });
  }, [accountRouteActive, hubRouteActive, onNavigate, machineRouteActive, project?.rootPath, remoteBinding]);

  // Resolves when the switch has settled, so a caller that has to reconcile tab
  // state afterwards runs against the new binding rather than racing the
  // in-flight transition.
  const handleSwitchProject = useCallback(
    (rootPath: string, opts?: { skipWorktreeGate?: boolean }): Promise<void> => {
      if (isPressBlocked) return Promise.resolve();
      leaveMachineRoute();
      if (!remoteBinding && project?.rootPath === rootPath) {
        cancelNewTab();
        // The tab under a first remote open's cover: it comes back.
        if (remoteOpenPending) cancelRemoteOpen();
        return Promise.resolve();
      }
      carryRouteToCopy(remoteBinding?.key ?? project?.rootPath ?? null, rootPath, tabGroupsRef.current);
      // Called without the options argument at all when there is nothing to
      // pass, so the store action keeps its single-argument call shape.
      const switching = opts
        ? switchProjectToPath(rootPath, opts)
        : switchProjectToPath(rootPath);
      return switching.then(() => {}).catch(() => {});
    },
    [
      cancelNewTab,
      cancelRemoteOpen,
      isPressBlocked,
      leaveMachineRoute,
      project?.rootPath,
      remoteBinding,
      remoteOpenPending,
      switchProjectToPath,
    ],
  );

  // The ADE Cloud tab a repository tab turns into when its computer is gone:
  // ADE Cloud is the repository's machine while no own computer is online.
  // Null for a folder with no repository: it has no other copy and no cloud.
  const adeCloudTabFor = useCallback((tab: RemoteOpenProjectBinding): AdeCloudBindingProject | null => {
    if (isAdeCloudTargetId(tab.targetId)) return null;
    const group = tabGroupsRef.current.find((entry) =>
      entry.machines.some((machine) => machine.bindingKey === tab.key));
    // A folder origin ("repo:c/\users…") names no repository ADE Cloud can open.
    if (!isHostedRepositoryOrigin(group?.origin)) return null;
    const stampedOrigin = tab.gitOriginUrl?.trim() || null;
    if (stampedOrigin && !isHostedRepositoryOrigin(normalizeGitRemoteIdentity(stampedOrigin))) return null;
    // A group keyed by a folder (a second clone's tab) names its
    // repository apart.
    const keyedByFolder = group.machines.some((machine) => machine.bindingKey === group.id);
    const repositoryId = keyedByFolder
      ? tabGroupsRef.current.find((entry) => (
          entry.origin === group.origin && !entry.machines.some((machine) => machine.bindingKey === entry.id)
        ))?.id ?? `repo:${group.origin}`
      : group.id;
    return {
      accountProjectId: repositoryId,
      displayName: recordNameForRef.current(group) ?? tab.displayName,
      // A copy with no stamped origin still names its repository: the group has it.
      gitOriginUrl: stampedOrigin ?? `https://${group.origin}`,
      // The fallback tab keeps the logo the tab showed while its machine is offline.
      iconDataUrl: tab.iconDataUrl
        ?? recordIconForRef.current(group)
        ?? getLastKnownRemoteIcon([projectRecordScope(group.origin ?? null), tab.key]),
    };
  }, []);

  const handleSwitchRemoteProject = useCallback(
    (binding: RemoteOpenProjectBinding): Promise<void> => {
      if (isPressBlocked) return Promise.resolve();
      leaveMachineRoute();
      if (remoteBinding?.key === binding.key && !hubRouteActive) {
        cancelNewTab();
        // The tab under a first remote open's cover: it comes back.
        if (remoteOpenPending) cancelRemoteOpen();
        return Promise.resolve();
      }
      carryRouteToCopy(remoteBinding?.key ?? project?.rootPath ?? null, binding.key, tabGroupsRef.current);
      const switching = switchRemoteProject(binding.targetId, binding.projectId);
      // Read after the switch's synchronous part: a warm tab is already in
      // front by now (its open runs behind it), a first open is not. Either
      // way this is the front the open's own outcome may still change.
      const frontBefore = frontOfWindow();
      return switching.then(() => {}).catch((error: unknown) => {
        // A press, Home or Cancel replaced this open: its failure is nobody's.
        if (isSupersededRemoteOpenError(error)) return;
        moveFailedOpenToAdeCloud(binding, adeCloudTabFor(binding), frontBefore, error);
      });
    },
    [
      adeCloudTabFor,
      cancelNewTab,
      cancelRemoteOpen,
      hubRouteActive,
      isPressBlocked,
      leaveMachineRoute,
      moveFailedOpenToAdeCloud,
      project?.rootPath,
      remoteBinding?.key,
      remoteOpenPending,
      switchRemoteProject,
    ],
  );

  // The switch that the last press or click of a project tab started. A drag
  // that takes the tab out of this window waits for it before it closes the
  // tab here.
  const tabSwitchRef = useRef<Promise<void> | null>(null);
  const {
    closeTabGroups,
    handleRemoveTab,
    handleCloseRemoteTab,
    handleClonedLocally,
    handleMoveTabToNewWindow,
    tabStripRef,
    projectTabDrag,
  } = useProjectTabLifecycle({
    tabGroupsRef,
    openProjectTabRootsRef,
    openRemoteProjectTabsRef,
    setTabOrder,
    checkForActiveWorkloads,
    isProjectBusy,
    tabSwitchRef,
    noteTabMove,
  });

  // A project tab comes to the front on the press, as a browser tab does, so a
  // drag of a background tab also shows its project. Only from the plain
  // state, a project in front and nothing in transition: from a machine,
  // account or hub page, a new tab or the Settings tab a switch does more than
  // change the project, and those keep the click. So does a tab whose switch
  // is not immediate (another machine's project, or a project that is not
  // loaded): that switch is a transition, and a transition stops a tear-off.
  const tabSwitchesOnPress =
    !isProjectBusy
    && !machineRouteActive
    && !accountRouteActive
    && !hubRouteActive
    && !isNewTabOpen
    && !isSettingsTabOpen
    && (remoteBinding != null || project?.rootPath != null);

  // Which tab is in front, and how many there are: when either changes the
  // strip re-checks its clipped edges and scrolls the active tab into view.
  const tabStripLayoutKey = [
    tabGroups.length,
    remoteBinding?.key ?? project?.rootPath ?? "",
    personalChatsRouteActive,
    browserRouteActive,
    musicRouteActive,
    hubRouteActive,
    personalChatsTabOpen,
    browserTabOpen,
    musicTabOpen,
    isSettingsTabOpen,
    isNewTabOpen,
  ].join("|");
  useProjectTabStripOverflow(tabStripRef, tabStripLayoutKey);

  const confirmAndCloseRemoteTargetTabs = useCallback(
    async (
      target: RemoteRuntimeTarget,
      action: "disconnect" | "remove",
    ): Promise<boolean> => {
      const latestRemoteTabs = openRemoteProjectTabsRef.current;
      const affectedTabs = latestRemoteTabs.filter(
        (entry) => entry.targetId === target.id,
      );
      const targetName = target.name || target.hostname;
      const affectedCount = affectedTabs.length;
      // A project is not closed by removing one machine: it moves to another
      // checkout of the same repo when one exists (see
      // resolveProjectTabFallback). Only a repo that lives nowhere else closes.
      const connectedTargetIds = new Set(
        (remoteSnapshotRef.current?.connections ?? [])
          .filter((connection) => connection.state === "connected")
          .map((connection) => connection.target.id),
      );
      const openRemoteBindingKeys = openRemoteProjectTabsRef.current.map(
        (entry) => entry.key,
      );
      const plans = affectedTabs.map((tab) => ({
        tab,
        fallback: resolveProjectTabFallback({
          bindingKey: tab.key,
          groups: tabGroupsRef.current,
          openLocalRoots: openProjectTabRootsRef.current,
          openRemoteBindingKeys,
          connectedTargetIds,
          excludeTargetId: target.id,
        }),
      }));
      const stayingTabs = plans.filter((plan) => plan.fallback);
      // A repository tab with no other copy stays open, bound to ADE Cloud:
      // a machine going away never closes a repository. A folder with no
      // repository (no origin) has no other copy to wait for, and closes.
      const waitingTabs = plans.flatMap((plan) => {
        if (plan.fallback) return [];
        const adeCloud = adeCloudTabFor(plan.tab);
        return adeCloud ? [{ ...plan, adeCloud }] : [];
      });
      const closingTabs = plans.filter((plan) => !plan.fallback && !waitingTabs.some((entry) => entry.tab.key === plan.tab.key));
      const reconnectCopy = action === "remove"
        ? "Add the machine again to reconnect."
        : `${BRAND.NAME} will not reconnect to this machine until you connect again.`;
      const message = (() => {
        if (affectedCount === 0) {
          return action === "remove"
            ? target.transport === "paired"
              ? "This computer will forget the machine and stop connecting to it."
              : "Removing this machine will delete its saved SSH details."
            : `Disconnecting will stop this remote connection. ${BRAND.NAME} will not reconnect to this machine until you connect again.`;
        }
        const lines: string[] = [];
        if (stayingTabs.length > 0) {
          const one = stayingTabs.length === 1;
          lines.push(
            `${stayingTabs.length} open project tab${one ? " has a copy" : "s have copies"} on another computer:`,
            stayingTabs.map((plan) => `- ${plan.tab.displayName}`).join("\n"),
            "",
            `${one ? "It stays open and switches to that copy" : "They stay open and switch to those copies"}.`,
          );
        }
        if (waitingTabs.length > 0) {
          if (lines.length > 0) lines.push("");
          const plural = waitingTabs.length === 1 ? "" : "s";
          lines.push(
            `${waitingTabs.length} open project tab${plural} ${waitingTabs.length === 1 ? "is" : "are"} on no other computer that is online:`,
            waitingTabs.map((plan) => `- ${plan.tab.displayName}`).join("\n"),
            "",
            `${waitingTabs.length === 1 ? "It stays" : "They stay"} open on ${BRAND.CLOUD_NAME} until a computer with the project is online.`,
          );
        }
        if (closingTabs.length > 0) {
          if (lines.length > 0) lines.push("");
          lines.push(
            `${closingTabs.length} open project tab${closingTabs.length === 1 ? "" : "s"} exist only on ${targetName} and will close:`,
            closingTabs.map((plan) => `- ${plan.tab.displayName}`).join("\n"),
          );
        }
        lines.push("", reconnectCopy);
        return lines.join("\n");
      })();

      const confirmed = await confirmDialog({
        title: action === "remove"
          ? `Remove ${targetName}?`
          : `Disconnect ${targetName}?`,
        message,
        confirmLabel: action === "remove" ? "REMOVE" : "DISCONNECT",
        destructive: true,
      });
      if (!confirmed) return false;
      if (affectedTabs.length === 0) return true;

      const affectedKeys = new Set(affectedTabs.map((entry) => entry.key));
      const fallbackRemoteBindings = stayingTabs
        .map((plan) =>
          plan.fallback?.kind === "remote" ? plan.fallback.binding : null,
        )
        .filter(
          (binding): binding is RemoteOpenProjectBinding =>
            binding !== null && !affectedKeys.has(binding.key),
        );
      const fallbackLocalRoots = stayingTabs
        .map((plan) =>
          plan.fallback?.kind === "local" ? plan.fallback.rootPath : null,
        )
        .filter((rootPath): rootPath is string => rootPath !== null);
      const nextRemoteTabs = (() => {
        const byKey = new Map<string, RemoteOpenProjectBinding>();
        for (const entry of latestRemoteTabs) {
          if (!affectedKeys.has(entry.key)) byKey.set(entry.key, entry);
        }
        // Keep a surviving repo tab alive by opening the checkout it falls back
        // to. A fallback that is already open is a no-op here.
        for (const binding of fallbackRemoteBindings) {
          byKey.set(binding.key, binding);
        }
        return [...byKey.values()];
      })();
      // A disconnect is temporary: the machine can come back, so keep the view
      // state (which chat/tile was open) and the remembered route, and only drop
      // the data snapshots that could be stale against a remote that changed
      // while it was unreachable. Removing a machine deletes its saved details,
      // so that stays a full eviction — as does an explicit tab close.
      const evictForAction = (bindingKey: string) => {
        if (action === "remove") {
          useAppStore.getState().evictProjectState(bindingKey);
          removeStoredProjectRoute(bindingKey);
          return;
        }
        useAppStore.getState().evictProjectDataCaches(bindingKey);
      };
      // A tab that moves to another copy keeps its place in the strip.
      const renamed = new Map<string, string>();
      for (const plan of stayingTabs) {
        const target = plan.fallback?.kind === "remote" ? plan.fallback.binding.key : plan.fallback?.kind === "local" ? plan.fallback.rootPath : null;
        if (target) renamed.set(plan.tab.key, target);
      }
      // Each fallback copy takes the place of the copy that left, in its own tab.
      for (const [from, to] of renamed) noteTabMove(from, to);
      const shownBeforeClose = {
        groups: tabGroupsRef.current,
        openLocal: new Set(openProjectTabRootsRef.current),
        openRemote: new Set(openRemoteProjectTabsRef.current.map((entry) => entry.key)),
      };
      const finishAffectedTabClose = () => {
        if (renamed.size > 0) setTabOrder((prev) => renameInTabOrder(prev, renamed, shownBeforeClose));
        openRemoteProjectTabsRef.current = nextRemoteTabs;
        setOpenRemoteProjectTabs(nextRemoteTabs);
        if (fallbackLocalRoots.length > 0) {
          setOpenProjectTabRoots((prev) => {
            const next = [...prev];
            for (const rootPath of fallbackLocalRoots) {
              if (!next.includes(rootPath)) next.push(rootPath);
            }
            return next;
          });
        }
        for (const binding of affectedTabs) {
          evictForAction(binding.key);
        }
        for (const plan of waitingTabs) {
          void useAppStore.getState().openAdeCloudProject(plan.adeCloud, { activate: false });
        }
      };

      const latestState = useAppStore.getState();
      const latestRemoteBinding =
        latestState.projectBinding?.kind === "remote"
          ? latestState.projectBinding
          : null;
      if (!latestRemoteBinding || !affectedKeys.has(latestRemoteBinding.key)) {
        finishAffectedTabClose();
        return true;
      }

      // The active project is one of the tabs losing its machine. Move it to
      // another checkout of the same repo before the binding goes away; only
      // when the repo lives nowhere else do we fall back to another tab, and
      // finally close.
      const activePlan =
        plans.find((plan) => plan.tab.key === latestRemoteBinding.key) ?? null;
      const activeWaiting =
        waitingTabs.find((plan) => plan.tab.key === latestRemoteBinding.key) ?? null;
      try {
        if (activeWaiting) {
          // The repository in front lost its last online copy: it stays in
          // front, bound to ADE Cloud.
          await latestState.openAdeCloudProject(activeWaiting.adeCloud);
        } else if (activePlan?.fallback?.kind === "local") {
          await latestState.switchProjectToPath(activePlan.fallback.rootPath, { carryWorkView: true });
        } else if (activePlan?.fallback?.kind === "remote") {
          await latestState.switchRemoteProject(
            activePlan.fallback.binding.targetId,
            activePlan.fallback.binding.projectId,
            { carryWorkView: true },
          );
        } else {
          const nextRemoteTab = nextRemoteTabs[0] ?? null;
          if (nextRemoteTab) {
            await latestState.switchRemoteProject(
              nextRemoteTab.targetId,
              nextRemoteTab.projectId,
            );
          } else {
            const nextLocalRoot =
              openProjectTabRootsRef.current[
                openProjectTabRootsRef.current.length - 1
              ] ?? null;
            if (nextLocalRoot) {
              await latestState.switchProjectToPath(nextLocalRoot);
            } else {
              // No project tab left to fall back to. A disconnect must still
              // keep the view state (which chat/tile was open) and the route
              // memory so reconnecting lands where the user left off; a remove
              // drops both.
              await latestState.closeProject({
                preserveRemoteViewState: action === "disconnect",
              });
              if (action === "remove") {
                for (const binding of affectedTabs) {
                  removeStoredProjectRoute(binding.key);
                }
              }
              return true;
            }
          }
        }
      } catch {
        return false;
      }
      finishAffectedTabClose();
      return true;
    },
    [
      adeCloudTabFor,
      noteTabMove,
      setOpenProjectTabRoots,
      setOpenRemoteProjectTabs,
      setTabOrder,
    ],
  );

  // A tab bound to ADE Cloud moves to an own computer's copy once one is online.
  useAdeCloudTabFollowsCopy();
  useAdeCloudTabsTakeTheirOrigin();
  useOneAdeCloudTabPerRepository();
  // ADE Web: a computer that leaves this tab (forgotten, removed or stopped) never closes a tab.
  useWebTabsFollowComputers({
    webMode,
    remoteBinding,
    remoteSnapshot,
    refs: { openRemoteProjectTabsRef, openProjectTabRootsRef, remoteSnapshotRef, tabGroupsRef, recordNameForRef },
    setOpenRemoteProjectTabs,
    setTabOrder,
    setPreferredBindingKeyByGroup,
    noteTabMove,
  });

  const handleRemoteTargetDisconnectRequested = useCallback(
    (target: RemoteRuntimeTarget): Promise<boolean> =>
      confirmAndCloseRemoteTargetTabs(target, "disconnect"),
    [confirmAndCloseRemoteTargetTabs],
  );

  const handleRemoteTargetRemoveRequested = useCallback(
    (target: RemoteRuntimeTarget): Promise<boolean> =>
      confirmAndCloseRemoteTargetTabs(target, "remove"),
    [confirmAndCloseRemoteTargetTabs],
  );

  const handleRelocate = useCallback(
    (oldPath: string) => {
      setRelocatingPath(oldPath);
      void (async () => {
        const newProject = await openRepo().catch(() => null);
        if (!newProject) return;
        const nextRows = await window.ade.project
          .forgetRecent(oldPath)
          .catch(() => null);
        if (nextRows) {
          rememberRecentProjects(nextRows);
          setRecentProjects(nextRows);
        }
      })()
        .catch(() => {})
        .finally(() => setRelocatingPath(null));
    },
    [openRepo],
  );

  const [tabMenu, setTabMenu] = useState<(NonNullable<ContextMenuState> & { groupId: string }) | null>(null);
  const closeTabMenu = useCallback(() => setTabMenu(null), []);
  const [iconDialogTarget, setIconDialogTarget] = useState<ProjectIconDialogTarget | null>(null);
  const closeIconDialog = useCallback(() => setIconDialogTarget(null), []);
  /** The host's latest icon per project, so a changed icon shows at once. */
  const hostIconByKey = useMemo(() => {
    const byKey = new Map<string, string | null>();
    for (const binding of knownRemoteProjectTabs) byKey.set(binding.key, binding.iconDataUrl ?? null);
    return byKey;
  }, [knownRemoteProjectTabs]);
  /** Copies a connected host listed just now: what it says about the icon is live. */
  const liveRemoteBindingKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const connection of remoteSnapshot?.connections ?? []) {
      if (connection.state !== "connected") continue;
      for (const remoteProject of connection.projects ?? []) {
        keys.add(remoteProjectBindingKey(connection.target.id, remoteProject.projectId));
      }
    }
    return keys;
  }, [remoteSnapshot]);
  // Keep the last icon each connected host showed, so the tab keeps its logo
  // while that machine is offline (also after a restart). A host that now
  // shows no icon, with no custom icon on the account, clears it.
  useEffect(() => {
    const live = knownRemoteProjectTabs.filter((binding) => liveRemoteBindingKeys.has(binding.key));
    const scopeOf = (binding: RemoteOpenProjectBinding) => projectRecordScope(binding.gitOriginUrl ?? null);
    // A repository another live copy still shows an icon for keeps it.
    const scopesWithIcon = new Set(live.flatMap((binding) => {
      const scope = scopeOf(binding);
      return binding.iconDataUrl && scope ? [scope] : [];
    }));
    for (const binding of live) {
      const scope = scopeOf(binding);
      if (binding.iconDataUrl) {
        rememberRemoteProjectIcon([scope, binding.key], binding.iconDataUrl);
      } else {
        const keepScope = !scope || scopesWithIcon.has(scope) || recordNames.iconsByScope.has(scope);
        forgetRemoteProjectIcon(keepScope ? [binding.key] : [scope, binding.key]);
      }
    }
  }, [knownRemoteProjectTabs, liveRemoteBindingKeys, recordNames]);

  const cloneTargetForGroup = useCallback(
    (group: ProjectTabGroup): CloneLocallyTarget | null => {
      const binding = group.machines[0]?.binding;
      return cloneTargetFor({
        binding,
        hasLocalCheckout: group.machines.some((machine) => machine.isLocal),
        gitOriginUrl: binding?.kind === "remote"
          ? (remoteOriginByKey[binding.key] ?? binding.gitOriginUrl)
          : null,
      });
    },
    [remoteOriginByKey],
  );

  const {
    copiesMenu,
    closeCopiesMenu,
    copiesMenuModel,
    startCopyForRepo,
    addLocalCopyFromTab,
    removeTarget,
    openRemoveDialog,
    openRemoveNoMachineDialog,
    openRemoveDialogWithTarget,
    closeRemoveDialog,
    copiesMenuView,
    copiesMenuRows,
    copiesMenuComputers,
  } = useProjectCopiesMenu({
    tabGroups,
    remoteSnapshot,
    webMode,
    recordNameFor,
    workspaceProjectOpen,
    projectRootPath: project?.rootPath ?? null,
    hasOrigin,
    recentProjects,
    activeTabBindingKey,
    handleClonedLocally,
  });

  // The Location page and a no-machine tab's page ask for the dialog here.
  useEffect(() => {
    const onRequest = (event: Event) => {
      const request = (event as CustomEvent<RemoveProjectRequest>).detail;
      if (!request) return;
      if (request.kind === "no-machine") {
        openRemoveNoMachineDialog({ id: request.id, displayName: request.displayName });
        return;
      }
      if (request.kind === "target") {
        openRemoveDialogWithTarget({ ...request.target, groupId: request.groupId, recordScope: request.recordScope });
        return;
      }
      const group = tabGroupsRef.current.find((entry) =>
        entry.machines.some((machine) => machine.bindingKey === request.bindingKey))
        // A folder no tab lists: the group of the project in front, with that folder added.
        ?? (request.copy && activeTabBindingKeyRef.current
          ? tabGroupsRef.current.find((entry) => entry.machines.some((machine) => machine.bindingKey === activeTabBindingKeyRef.current))
          : undefined);
      if (group) openRemoveDialog(group.id, { currentBindingKey: request.bindingKey, extraCopy: request.copy });
    };
    window.addEventListener(REQUEST_REMOVE_PROJECT_EVENT, onRequest);
    return () => window.removeEventListener(REQUEST_REMOVE_PROJECT_EVENT, onRequest);
  }, [openRemoveDialog, openRemoveDialogWithTarget, openRemoveNoMachineDialog]);

  /**
   * After a removal: the tab moves to another copy of the repository when
   * one remains (resolveProjectTabFallback), else it closes. A copy whose
   * result is not known keeps its tab. "Remove from all my machines" also
   * clears the repository's shared name and icon, but only when no copy of
   * it may remain on any machine.
   */
  const handleProjectCopiesRemoved = useCallback(
    async (groupId: string, recordScope: string | null, repoKey: string | null, result: RemoveProjectResult) => {
      if (result.accountRemoved) {
        // The account no longer lists it: its tab closes on every copy,
        // including its ADE Cloud copy (one of the group's copies).
        // The account list drops the project as soon as the route answers, so
        // the group can have a new id (`repo:` instead of `ap_`) by now: find
        // it by its removed copies too.
        const removedKeys = new Set(result.removedBindingKeys);
        const closing = tabGroupsRef.current
          .filter((entry) => entry.id === groupId || entry.machines.some((machine) => removedKeys.has(machine.bindingKey)))
          .map((entry) => entry.id);
        if (closing.length > 0) {
          await closeTabGroups(closing, { confirm: false, checkWorkloads: false, forgetState: true });
        }
      }
      const removed = new Set(result.removedBindingKeys);
      if (removed.size === 0) return;
      // This computer's recents: the main process already forgot its own
      // copy; another machine's copy is forgotten here.
      for (const key of removed) {
        if (key.startsWith("remote:")) await window.ade.project.forgetRecent(key).catch(() => null);
      }
      const freshRecents = await listRecentProjectsCached({ force: true }).catch(() => null);
      if (freshRecents) setRecentProjects(freshRecents);
      notifyProjectCopiesChanged();
      const copySources = { recents: freshRecents ?? [], snapshot: remoteSnapshotRef.current };
      const clearRecord = result.scope !== "this"
        && recordScope !== null
        && repoKey !== null
        && freshRecents !== null
        && result.unknownBindingKeys.length === 0
        && !result.cloneRunning
        && !repoCopyMayRemain(repoKey, copySources, removed);
      if (clearRecord) {
        const removeSetting = window.ade.accountSettings?.remove;
        void removeSetting?.({ scope: recordScope, key: PROJECT_RECORD_ICON_KEY }).catch(() => undefined);
        // The name is read from every address this computer proved for the
        // repository, so it is deleted under each of them, except an address a
        // copy left on another computer still names (a renamed repository
        // whose copies name its old and new address).
        // The hosted web client has no such call: there only the folder's own address.
        const forgetName = window.ade.project?.setDisplayName;
        if (isAdeAvailable(forgetName)) {
          const keepScopes = [...new Set(remainingCopyOrigins(copySources, removed).origins
            .flatMap((origin) => {
              // Both spellings of the address: keeping one too many is safe.
              const key = repoKeyForUrl(origin);
              return [projectRecordScope(origin), key ? `repo:${key}` : null].filter((scope): scope is string => scope !== null);
            }))];
          void forgetName({ name: "", scope: recordScope, forget: true, keepScopes }).catch(() => undefined);
        } else {
          void removeSetting?.({ scope: recordScope, key: PROJECT_RECORD_NAME_KEY }).catch(() => undefined);
        }
      }

      const group = tabGroupsRef.current.find((entry) => entry.id === groupId);
      if (!group) return;
      const openLocal = openProjectTabRootsRef.current;
      const openRemote = openRemoteProjectTabsRef.current;
      const removedOpen = group.machines.filter((machine) =>
        removed.has(machine.bindingKey)
        && (openLocal.includes(machine.bindingKey) || openRemote.some((entry) => entry.key === machine.bindingKey)));
      if (removedOpen.length === 0) return;
      const remaining = group.machines.filter((machine) => !removed.has(machine.bindingKey));
      const connectedTargetIds = new Set(
        (remoteSnapshotRef.current?.connections ?? [])
          .filter((connection) => connection.state === "connected")
          .map((connection) => connection.target.id),
      );
      const fallback = resolveProjectTabFallback({
        bindingKey: removedOpen[0]!.bindingKey,
        groups: [{ ...group, machines: [removedOpen[0]!, ...remaining] }],
        openLocalRoots: openLocal,
        openRemoteBindingKeys: openRemote.map((entry) => entry.key),
        connectedTargetIds,
        excludeTargetId: "",
      });
      // A second folder's own tab whose folder is gone: it joins the
      // repository's tab, which comes to the front in its place.
      const repositoryGroup = !fallback && remaining.length === 0 && group.origin
        ? tabGroupsRef.current.find((entry) => entry.id !== group.id && entry.origin === group.origin) ?? null
        : null;
      const repositoryOpen = repositoryGroup?.machines.find((machine) => (
        machine.isLocal ? openLocal.includes(machine.rootPath) : openRemote.some((entry) => entry.key === machine.bindingKey)
      )) ?? null;
      if (repositoryOpen) {
        const store = useAppStore.getState();
        const frontKey = store.projectBinding?.kind === "remote" ? store.projectBinding.key : store.project?.rootPath ?? null;
        try {
          // That tab is already open: it comes back with its own chats and
          // grid, not the removed checkout's view.
          if (frontKey && removed.has(frontKey)) {
            if (repositoryOpen.isLocal) await store.switchProjectToPath(repositoryOpen.rootPath);
            else if (repositoryOpen.binding?.kind === "remote") {
              await store.switchRemoteProject(repositoryOpen.binding.targetId, repositoryOpen.binding.projectId);
            }
          }
        } catch (error) {
          captureError(error, { fingerprint: ["repository-tabs", "remove-join-open"], level: "warning", handled: true });
        }
        const nextRemote = openRemoteProjectTabsRef.current.filter((entry) => !removed.has(entry.key));
        openRemoteProjectTabsRef.current = nextRemote;
        setOpenRemoteProjectTabs(nextRemote);
        setOpenProjectTabRoots((prev) => prev.filter((root) => !removed.has(root)));
        for (const key of removed) {
          if (!key.startsWith("remote:")) continue;
          useAppStore.getState().evictProjectState(key);
          removeStoredProjectRoute(key);
        }
        return;
      }
      if (!fallback) {
        // Other copies of the repository exist, on no computer that is online:
        // the tab stays, bound to ADE Cloud, until one is (S4). Only a
        // project with no copy left closes.
        const removedRemote = openRemote.find((entry) => removedOpen.some((machine) => machine.bindingKey === entry.key)) ?? null;
        const adeCloud = remaining.length > 0 && removedRemote ? adeCloudTabFor(removedRemote) : null;
        if (!adeCloud) {
          await closeTabGroups([groupId], { confirm: false, checkWorkloads: false, forgetState: true });
          return;
        }
        const store = useAppStore.getState();
        const wasInFront = store.projectBinding?.kind === "remote" && removed.has(store.projectBinding.key);
        const nextRemote = openRemoteProjectTabsRef.current.filter((entry) => !removed.has(entry.key));
        openRemoteProjectTabsRef.current = nextRemote;
        setOpenRemoteProjectTabs(nextRemote);
        for (const key of removed) {
          if (!key.startsWith("remote:")) continue;
          store.evictProjectState(key);
          removeStoredProjectRoute(key);
        }
        await store.openAdeCloudProject(adeCloud, { activate: wasInFront }).catch(reportStripRestoreFailure);
        return;
      }
      // The fallback copy takes the removed copy's place, in its own tab.
      noteTabMove(removedOpen[0]!.bindingKey, fallback.kind === "local" ? fallback.rootPath : fallback.binding.key);
      const state = useAppStore.getState();
      const activeKey = state.projectBinding?.kind === "remote" ? state.projectBinding.key : state.project?.rootPath ?? null;
      try {
        if (activeKey && removed.has(activeKey)) {
          if (fallback.kind === "local") await state.switchProjectToPath(fallback.rootPath, { carryWorkView: true });
          else await state.switchRemoteProject(fallback.binding.targetId, fallback.binding.projectId, { carryWorkView: true });
        }
      } catch (error) {
        // The switch failed: the tab closes rather than pointing at a removed copy.
        captureError(error, { fingerprint: ["repository-tabs", "remove-fallback-open"], level: "warning", handled: true });
        await closeTabGroups([groupId], { confirm: false, checkWorkloads: false, forgetState: true });
        return;
      }
      const nextRemote = [
        ...openRemoteProjectTabsRef.current.filter((entry) => !removed.has(entry.key)),
        ...(fallback.kind === "remote" && !openRemoteProjectTabsRef.current.some((entry) => entry.key === fallback.binding.key)
          ? [fallback.binding]
          : []),
      ];
      openRemoteProjectTabsRef.current = nextRemote;
      setOpenRemoteProjectTabs(nextRemote);
      setOpenProjectTabRoots((prev) => {
        const next = prev.filter((root) => !removed.has(root));
        if (fallback.kind === "local" && !next.includes(fallback.rootPath)) next.push(fallback.rootPath);
        return next;
      });
      const removedRemoteKeys = new Set([...removed].filter((key) => key.startsWith("remote:")));
      for (const key of removedRemoteKeys) {
        useAppStore.getState().evictProjectState(key);
        removeStoredProjectRoute(key);
      }
    },
    [adeCloudTabFor, closeTabGroups, noteTabMove, setOpenProjectTabRoots, setOpenRemoteProjectTabs],
  );

  // A copy removed outside this window (on its computer, or from another
  // window or the phone): its computer stays connected and its project list
  // no longer has it. The tab moves as it does after a removal made here.
  // An empty list right after a connect proves nothing (the list has not
  // arrived), so an empty list counts only after this connection listed
  // projects once. The list must say so for a few seconds first.
  const missingCopySinceRef = useRef(new Map<string, number>());
  const followedCopyRemovalsRef = useRef(new Set<string>());
  /** Each connection that listed a project: target id, with the time it connected. */
  const listedProjectsConnectionRef = useRef(new Map<string, number | string | null>());
  const [missingCopyTick, setMissingCopyTick] = useState(0);
  useEffect(() => {
    const nowMs = Date.now();
    const missingSince = missingCopySinceRef.current;
    const stillMissing = new Set<string>();
    for (const tab of openRemoteProjectTabsRef.current) {
      const connection = remoteSnapshot?.connections.find((entry) => entry.target.id === tab.targetId) ?? null;
      const projects = connection?.projects ?? [];
      if (connection?.state !== "connected" || typeof connection.reconnectingSinceMs === "number") continue;
      const connectedAt = connection.connectedAt ?? null;
      const listed = listedProjectsConnectionRef.current;
      if (projects.length > 0) listed.set(tab.targetId, connectedAt);
      else if (!listed.has(tab.targetId) || listed.get(tab.targetId) !== connectedAt) continue;
      const present = projects.filter((entry) => entry.exists !== false);
      if (findMachineProject(present, { projectId: tab.projectId, rootPath: tab.rootPath })) continue;
      stillMissing.add(tab.key);
    }
    for (const key of [...missingSince.keys()]) if (!stillMissing.has(key)) missingSince.delete(key);
    for (const key of [...followedCopyRemovalsRef.current]) if (!stillMissing.has(key)) followedCopyRemovalsRef.current.delete(key);
    let nextCheckMs: number | null = null;
    for (const key of stillMissing) {
      if (followedCopyRemovalsRef.current.has(key)) continue;
      const since = missingSince.get(key) ?? nowMs;
      missingSince.set(key, since);
      const dueMs = since + COPY_REMOVED_SETTLE_MS;
      if (nowMs < dueMs) {
        nextCheckMs = Math.min(nextCheckMs ?? dueMs, dueMs);
        continue;
      }
      const group = tabGroupsRef.current.find((entry) => entry.machines.some((machine) => machine.bindingKey === key));
      if (!group) continue;
      followedCopyRemovalsRef.current.add(key);
      void handleProjectCopiesRemoved(group.id, null, null, {
        scope: "this",
        accountRemoved: false,
        removedBindingKeys: [key],
        unknownBindingKeys: [],
        cloneRunning: false,
      });
    }
    if (nextCheckMs == null) return undefined;
    const timer = window.setTimeout(() => setMissingCopyTick((tick) => tick + 1), Math.max(0, nextCheckMs - nowMs));
    return () => window.clearTimeout(timer);
  }, [handleProjectCopiesRemoved, missingCopyTick, remoteSnapshot]);

  const recentForMachine = useCallback(
    (machine: ProjectTabMachine): RecentProjectSummary | null => {
      const binding = machine.binding;
      if (binding?.kind === "remote") {
        return recentProjects.find(
          (entry) =>
            entry.kind === "remote"
            && entry.remote?.targetId === binding.targetId
            && entry.remote?.projectId === binding.projectId,
        ) ?? null;
      }
      return recentProjects.find(
        (entry) => entry.kind !== "remote" && entry.rootPath === machine.rootPath,
      ) ?? null;
    },
    [recentProjects],
  );

  const tabMenuEntries = useMemo((): ContextMenuEntry[] => {
    if (!tabMenu) return [];
    const index = tabGroups.findIndex((group) => group.id === tabMenu.groupId);
    const group = index === -1 ? null : tabGroups[index]!;
    const machine = group ? activeMachineForGroup(group) : null;
    if (!group || !machine) return [];
    const binding = machine.binding ?? null;
    const recent = recentForMachine(machine);
    const shownName = recordNameFor(group) ?? machine.displayName;
    const sections = projectMenuSections(
      {
        rootPath: machine.rootPath,
        displayName: machine.displayName,
        binding,
        available: !(machine.isLocal && !machine.exists),
        pinned: recent ? Boolean(recent.pinned) : null,
        hostIconDataUrl: binding?.kind === "remote" ? (hostIconByKey.get(binding.key) ?? null) : null,
        cloneTarget: cloneTargetForGroup(group),
        shownName,
        gitOriginUrl: binding?.gitOriginUrl ?? recent?.gitOriginUrl ?? recent?.remote?.gitOriginUrl ?? null,
      },
      { webMode },
      {
        onChangeIcon: setIconDialogTarget,
        onClone: (target) => addLocalCopyFromTab(target, { x: tabMenu.x, y: tabMenu.y }, group.id),
        onTogglePin: () => {
          if (!recent) return;
          void window.ade.project
            .setRecentPinned(recentProjectLocationKey(recent), !recent.pinned)
            .then((rows) => {
              rememberRecentProjects(rows);
              setRecentProjects(rows);
            })
            .catch(() => {});
        },
      },
    );
    const otherIds = tabGroups.filter((entry) => entry.id !== group.id).map((entry) => entry.id);
    const rightIds = tabGroups.slice(index + 1).map((entry) => entry.id);
    // Closing a tab on this machine asks first and checks for running work;
    // a project on another machine keeps running there, so it closes at once.
    const closeOptions = machine.isLocal
      ? { confirm: true, checkWorkloads: true, forgetState: true }
      : { confirm: false, checkWorkloads: false, forgetState: true };
    const closeMany = (ids: string[]) =>
      void closeTabGroups(ids, { confirm: true, checkWorkloads: true, forgetState: true });
    const entries: Array<ContextMenuEntry | null> = [
      !webMode && tabGroups.length > 1
        ? {
            kind: "item",
            key: "new-window",
            label: "Move to new window",
            icon: AppWindow,
            disabled: isProjectBusy,
            onSelect: () => handleMoveTabToNewWindow(group),
          }
        : null,
      ...sections.open,
      { kind: "separator", key: "sep-project" },
      ...sections.project,
      { kind: "separator", key: "sep-copy" },
      ...sections.copy,
      {
        kind: "item",
        key: "copy-name",
        label: "Copy name",
        icon: TextT,
        onSelect: () => void window.ade.app.writeClipboardText(shownName).catch(() => {}),
      },
      { kind: "separator", key: "sep-close" },
      ...(!webMode
        ? [{
            kind: "item" as const,
            key: "remove-project",
            label: "Remove project…",
            icon: Trash,
            disabled: isProjectBusy,
            onSelect: () => openRemoveDialog(group.id),
          }]
        : []),
      {
        kind: "item",
        key: "close",
        label: "Close tab",
        icon: X,
        disabled: isProjectBusy,
        onSelect: () => void closeTabGroups([group.id], closeOptions),
      },
      otherIds.length > 0
        ? {
            kind: "item",
            key: "close-others",
            label: "Close other tabs",
            icon: XSquare,
            disabled: isProjectBusy,
            onSelect: () => closeMany(otherIds),
          }
        : null,
      rightIds.length > 0
        ? {
            kind: "item",
            key: "close-right",
            label: "Close tabs to the right",
            icon: ArrowLineRight,
            disabled: isProjectBusy,
            onSelect: () => closeMany(rightIds),
          }
        : null,
    ];
    return entries.filter((entry): entry is ContextMenuEntry => entry != null);
  }, [
    addLocalCopyFromTab,
    closeTabGroups,
    cloneTargetForGroup,
    openRemoveDialog,
    handleMoveTabToNewWindow,
    hostIconByKey,
    isProjectBusy,
    recentForMachine,
    recordNameFor,
    tabGroups,
    tabMenu,
    webMode,
  ]);

  const openTabMenu = useCallback((event: React.MouseEvent, groupId: string) => {
    event.preventDefault();
    event.stopPropagation();
    setTabMenu({ x: event.clientX, y: event.clientY, groupId });
  }, []);

  const handleProjectAccentColorChange = useCallback(
    (rootPath: string, color: string | null) => {
      setProjectAccentColors((prev) => {
        if ((prev[rootPath] ?? null) === color) return prev;
        return { ...prev, [rootPath]: color };
      });
    },
    [],
  );

  const anyConnectionActive = remoteConnected || syncConnected || webConnected;
  // A person on ADE Web with no computer of their own has nothing to connect: no red dot.
  const connectionsIdle = !hasOwnComputer && !anyConnectionActive;

  const renderDesktopIntegrationControls = () => (
    <>
      <CloudAgentsQuickViewButton provider="devin" showTrigger={projectSurfaceVisible} />
      <CloudAgentsQuickViewButton provider="cursor" showTrigger={projectSurfaceVisible} />
      <LinearQuickViewButton
        onOpenHarnessSettings={openHarnessSettings}
        showTrigger={projectSurfaceVisible}
      />
      <GitHubIssuesButton showTrigger={projectSurfaceVisible} />
      <JiraIssuesButton showTrigger={projectSurfaceVisible} />
    </>
  );

  const renderDesktopUsageControl = () => usageHeaderPreferences.showInHeader
    ? <HeaderUsageControl deferInitialRead={Boolean(remoteBinding)} />
    : null;

  // ADE Web shows the same Connections menu as the desktop app.
  const renderDesktopConnectionsControl = () => (
      <ShellConnectionChip
        label="Connections"
        onboardingAnchor="connections"
        connected={anyConnectionActive}
        idle={connectionsIdle}
        title="Machines, mobile, and web clients"
        ariaExpanded={connectionsOpen}
        onClick={() => (connectionsOpen ? closeConnections() : openConnections("machines"))}
        icon={<Plugs size={12} weight="regular" className="shrink-0 opacity-85" />}
        trailing={<HeaderAccountAvatar />}
      />
    );

  const renderCompactStatusMenu = (onActivate: () => void) => (
    <div className="flex flex-col gap-0.5">
      <CloudAgentsQuickViewButton
        provider="devin"
        variant="menu-row"
        onMenuActivate={onActivate}
        showTrigger={projectSurfaceVisible}
      />
      <CloudAgentsQuickViewButton
        provider="cursor"
        variant="menu-row"
        onMenuActivate={onActivate}
        showTrigger={projectSurfaceVisible}
      />
      <LinearQuickViewButton
        variant="menu-row"
        onMenuActivate={onActivate}
        onOpenHarnessSettings={openHarnessSettings}
        showTrigger={projectSurfaceVisible}
      />
      <GitHubIssuesButton variant="menu-row" onMenuActivate={onActivate} showTrigger={projectSurfaceVisible} />
      <JiraIssuesButton variant="menu-row" onMenuActivate={onActivate} showTrigger={projectSurfaceVisible} />
      {usageHeaderPreferences.showInHeader ? (
        <HeaderUsageControl
          variant="menu-row"
          onMenuActivate={onActivate}
          deferInitialRead={Boolean(remoteBinding)}
        />
      ) : null}
      <ShellConnectionChip
        layout="menu-row"
        label="Connections"
        connected={anyConnectionActive}
        idle={connectionsIdle}
        title="Machines, mobile, and web clients"
        ariaExpanded={connectionsOpen}
        onClick={() => {
          openConnections("machines");
          onActivate();
        }}
        icon={<Plugs size={12} weight="regular" className="shrink-0 opacity-85" />}
        trailing={<HeaderAccountAvatar />}
      />
    </div>
  );

  const transitionTargetName = projectTransition?.rootPath
    ? (projectTabs.find(
        (entry) => entry.rootPath === projectTransition.rootPath,
      )?.displayName ??
      localRecentProjects.find(
        (entry) => entry.rootPath === projectTransition.rootPath,
      )?.displayName ??
      fallbackProjectName(projectTransition.rootPath) ??
      "project")
    : "project";
  let projectTransitionLabel: string | null = null;
  if (projectTransition != null) {
    switch (projectTransition.kind) {
      case "opening":
        projectTransitionLabel = "Opening project…";
        break;
      case "switching":
        projectTransitionLabel = remoteOpenStillConnecting ?? `Switching to ${transitionTargetName}…`;
        break;
      case "closing":
        projectTransitionLabel = "Closing project…";
        break;
    }
  }

  return (
    <header className="ade-shell-header relative isolate flex items-center gap-3">
      {/* The window's drag handle: an empty strip the size of the bar, first
          in the bar so the controls' `no-drag` cuts holes in it. The header
          itself is not a drag region: `app-region` inherits, and Chromium
          (Electron 44) counts each descendant's full box, unclipped, so the
          window-sized picture below made the whole window a title bar and
          ate every click (v1.2.124). An explicit `app-region: none` reads as
          `no-drag`, so the picture cannot opt out; it must not inherit. */}
      <div
        aria-hidden
        data-app-region="drag"
        className="pointer-events-none absolute inset-0 -z-10"
        style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
      />
      {/* The top bar's part of the window gradient. It is one field with the
          welcome screen and the new chat pane, so where they meet there is
          no seam. */}
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
        <WorkToolPickerBackdrop theme={theme} field="window" />
      </div>
      {projectSurfaceVisible ? (
        <ProjectSidebarToggle shortcut={sidebarToggleShortcut} locked={projectSidebarLocked} />
      ) : null}

      {/* Branding */}
      <AdeWordmark
        alt={BRAND.NAME}
        className="shrink-0 select-none"
        style={{ height: 20 }}
        draggable={false}
      />

      {/* Channel chip — nothing on stable. Sits with the app identity, before
          the project tabs, and opts out of the drag region like every other
          interactive header child. */}
      <ChannelBadge />

      {/* Divider */}
      <div className="ade-shell-header-divider h-3 w-px shrink-0" />

      {/* Project tabs, then the new-tab buttons pinned after them: the tabs
          shrink to their minimum width and then scroll sideways behind the
          buttons, so the buttons never leave the bar. Both containers stay
          draggable; only interactive elements opt out. */}
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <div
          ref={tabStripRef}
          className={cn(
            "ade-shell-project-tab-strip relative flex min-w-0 items-center gap-1",
            "overflow-x-auto scrollbar-none",
          )}
        >
          {tabGroups.length > 0 ||
          isNewTabOpen ||
          isSettingsTabOpen ||
          personalChatsTabOpen ||
          browserTabOpen ||
          musicTabOpen ? (
            <>
              {tabGroups.map((group) => {
                const machine = activeMachineForGroup(group);
                if (!machine) return null;
                if (!machine.isLocal) {
                  const remoteTab =
                    openRemoteProjectTabs.find(
                      (entry) => entry.key === machine.bindingKey,
                    )
                    ?? (machine.binding?.kind === "remote" ? machine.binding : null);
                  if (!remoteTab) return null;
                  const isCurrentRemote = remoteBinding?.key === remoteTab.key;
                  const remoteTabState = remoteConnectionState(remoteTab.targetId);
                  const remoteTabConnecting = remoteTabState === "connecting";
                  const remoteTabDisconnected =
                    remoteTabState === "error" || remoteTabState === "idle";
                  const remoteTabKey = tabOrderKey(group);
                  return (
                    <div
                      key={group.id}
                      role="button"
                      tabIndex={0}
                      {...{ [PROJECT_TAB_KEY_ATTR]: remoteTabKey }}
                      onPointerDown={(event) => {
                        if (!isProjectBusy) projectTabDrag.onTabPointerDown(event, remoteTabKey);
                      }}
                      onContextMenu={(event) => openTabMenu(event, group.id)}
                      data-state={isCurrentRemote && !machineRouteActive && !hubRouteActive && !isNewTabOpen ? "active" : undefined}
                      data-remote-state={remoteTabState}
                      aria-current={isCurrentRemote && !isNewTabOpen ? "true" : undefined}
                      // A project tab looks the same wherever its checkout
                      // lives. Only a connection problem, which stops the tab
                      // from loading, is marked.
                      className={cn(
                        "ade-shell-project-tab group inline-flex w-auto min-w-[104px] max-w-[260px] items-center gap-1.5 px-2.5",
                        "transition-[background-color,color,border-color,box-shadow,opacity] duration-150",
                        "cursor-pointer",
                        isCurrentRemote && "font-semibold",
                      )}
                      style={
                        {
                          WebkitAppRegion: "no-drag",
                          ...projectTabDrag.tabDragStyle(remoteTabKey),
                        } as React.CSSProperties
                      }
                      // The tab is the project: its tooltip is its name, never
                      // one computer or the folder of one copy.
                      title={recordNameFor(group) ?? remoteTab.displayName}
                      onClick={() => {
                        if (projectTabDrag.isDragClick()) return;
                        handleSwitchRemoteProject(remoteTab);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          handleSwitchRemoteProject(remoteTab);
                        }
                      }}
                    >
                      <ProjectTabIcon
                        rootPath={remoteTab.rootPath}
                        isCurrent={isCurrentRemote}
                        animate={false}
                        disabled={false}
                        iconDataUrlOverride={resolveRemoteTabIconDataUrl({
                          liveHostIcon: hostIconByKey.get(remoteTab.key),
                          hostConnected: liveRemoteBindingKeys.has(remoteTab.key),
                          tabIcon: remoteTab.iconDataUrl,
                          recordIcon: recordIconFor(group),
                          recordCleared: recordNames.clearedIcons.has(projectRecordScope(group.origin ?? null) ?? ""),
                          cacheKeys: [projectRecordScope(group.origin ?? null), remoteTab.key],
                        })}
                      />
                      <span className="min-w-0 flex-1 truncate text-center text-[12px]">
                        {recordNameFor(group) ?? remoteTab.displayName}
                      </span>
                      {remoteTabConnecting ? (
                        <CircleNotch
                          size={11}
                          weight="bold"
                          className="shrink-0 animate-spin text-amber-300"
                          aria-label="Reconnecting"
                        />
                      ) : remoteTabDisconnected ? (
                        <WarningCircle
                          size={11}
                          weight="fill"
                          className="shrink-0 text-red-300"
                          aria-label="Not connected"
                        />
                      ) : null}
                      <button
                        type="button"
                        className={cn(
                          "ade-shell-control inline-flex h-4 w-4 shrink-0 items-center justify-center text-current",
                          "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150",
                        )}
                        data-variant="ghost"
                        disabled={isProjectBusy}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleCloseRemoteTab(remoteTab);
                        }}
                        title="Close project"
                      >
                        <X size={13} weight="regular" />
                      </button>
                    </div>
                  );
                }

                const idx = projectTabs.findIndex(
                  (entry) => entry.rootPath === machine.rootPath,
                );
                const rp = idx === -1 ? null : projectTabs[idx];
                if (!rp) return null;
                const isCurrent =
                  !remoteBinding && project?.rootPath === rp.rootPath;
                const isMissing = !rp.exists;
                const isRelocating = relocatingPath === rp.rootPath;
                const isSwitchTarget =
                  projectTransition?.kind === "switching" &&
                  projectTransition.rootPath === rp.rootPath;
                const isClosingTarget =
                  projectTransition?.kind === "closing" && isCurrent;
                const localTabKey = tabOrderKey(group);
                const canDragTab = !isMissing && !isRelocating && !isProjectBusy;
                const projectAccentColor =
                  projectAccentColors[rp.rootPath] ?? null;
                const projectTabStyle = {
                  WebkitAppRegion: "no-drag",
                  ...(projectAccentColor
                    ? { "--project-tab-accent": projectAccentColor }
                    : {}),
                } as React.CSSProperties;
                let projectTabState: string | undefined;
                if (isRelocating) projectTabState = "open";
                else if (isMissing) projectTabState = "missing";
                // While the Chats machine tab or a New Tab is in front, the
                // bound project tab stays rendered but must not also read active.
                else if (isCurrent && !machineRouteActive && !hubRouteActive && !isNewTabOpen) projectTabState = "active";
                const indicator = terminalAttention?.indicator;
                const localTabPress = pressActivation(() => {
                  if (projectTabDrag.isDragClick()) return;
                  if (!isMissing) tabSwitchRef.current = handleSwitchProject(rp.rootPath);
                }, tabSwitchesOnPress && canDragTab && !isCurrent && projectInfoByRoot[rp.rootPath] != null);
                return (
                  <div
                    key={group.id}
                    role={isMissing ? undefined : "button"}
                    tabIndex={isMissing ? -1 : 0}
                    data-state={projectTabState}
                    data-tour={
                      isCurrent && workspaceProjectOpen
                        ? "project.activeTab"
                        : undefined
                    }
                    aria-current={isCurrent && !isNewTabOpen ? "true" : undefined}
                    aria-disabled={
                      isRelocating || isPressBlocked ? true : undefined
                    }
                    {...{ [PROJECT_TAB_KEY_ATTR]: localTabKey }}
                    onPointerDown={(event) => {
                      if (canDragTab) projectTabDrag.onTabPointerDown(event, localTabKey);
                      localTabPress.onPointerDown(event);
                    }}
                    onContextMenu={(event) => openTabMenu(event, group.id)}
                    className={cn(
                      "ade-shell-project-tab group inline-flex w-auto min-w-[104px] max-w-[180px] items-center gap-1.5 px-2.5",
                      "transition-[background-color,color,border-color,box-shadow,opacity] duration-150",
                      !isMissing && "cursor-pointer",
                      isCurrent && "font-semibold",
                      isRelocating && "pointer-events-none opacity-80",
                      (isSwitchTarget || isClosingTarget) &&
                        "pointer-events-none opacity-80",
                    )}
                    style={{ ...projectTabStyle, ...projectTabDrag.tabDragStyle(localTabKey) }}
                    onClick={localTabPress.onClick}
                    onKeyDown={(event) => {
                      if (isMissing) return;
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        handleSwitchProject(rp.rootPath);
                      }
                    }}
                    title={isMissing ? `Missing: ${rp.rootPath}` : recordNameFor(group) ?? rp.displayName}
                  >
                    <ProjectTabIcon
                      rootPath={rp.rootPath}
                      isCurrent={isCurrent}
                      animate={isSwitchTarget || isClosingTarget}
                      disabled={isMissing}
                      onAccentColorChange={handleProjectAccentColorChange}
                    />
                    {isSwitchTarget || isClosingTarget ? (
                      <CircleNotch
                        size={12}
                        weight="bold"
                        className="shrink-0 animate-spin opacity-80"
                      />
                    ) : null}
                    {isCurrent && indicator != null && indicator !== "none" ? (
                      <span
                        title={
                          indicator === "running-needs-attention"
                            ? `${terminalAttention.needsAttentionCount} running terminal${terminalAttention.needsAttentionCount === 1 ? " needs" : "s need"} input`
                            : `${terminalAttention.runningCount} running terminal${terminalAttention.runningCount === 1 ? "" : "s"}`
                        }
                        className={cn(
                          "ade-status-dot h-1.5 w-1.5 shrink-0",
                          indicator === "running-needs-attention"
                            ? "ade-status-dot-warning"
                            : "ade-status-dot-active",
                        )}
                      />
                    ) : null}
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate text-center",
                        isMissing && "line-through",
                      )}
                    >
                      {recordNameFor(group) ?? rp.displayName}
                    </span>
                    {isMissing ? (
                      <span className="inline-flex shrink-0 items-center gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150">
                        <button
                          type="button"
                          className="ade-shell-control inline-flex h-4 w-4 items-center justify-center text-current transition-[background-color,color,border-color,box-shadow] duration-100"
                          data-variant="ghost"
                          data-state={isRelocating ? "open" : undefined}
                          disabled={isRelocating || isProjectBusy}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (isRelocating || isProjectBusy) return;
                            handleRelocate(rp.rootPath);
                          }}
                          title="Relocate project"
                        >
                          <FolderOpen
                            size={13}
                            weight="regular"
                            className={cn(isRelocating && "animate-pulse")}
                          />
                        </button>
                        <button
                          type="button"
                          className="ade-shell-control inline-flex h-4 w-4 items-center justify-center text-current transition-[background-color,color,border-color,box-shadow] duration-100"
                          data-variant="ghost"
                          disabled={isProjectBusy}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (isProjectBusy) return;
                            handleRemoveTab(rp.rootPath);
                          }}
                          title="Remove from list"
                        >
                          <Trash size={13} weight="regular" />
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className={cn(
                          "ade-shell-control inline-flex h-4 w-4 shrink-0 items-center justify-center text-current",
                          "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150",
                        )}
                        data-variant="ghost"
                        disabled={isProjectBusy}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isProjectBusy) return;
                          handleRemoveTab(rp.rootPath);
                        }}
                        // Closes the tab; "Remove project…" in the copies menu removes it.
                        title="Close project"
                      >
                        <X size={13} weight="regular" />
                      </button>
                    )}
                  </div>
                );
              })}
              {personalChatsTabOpen ? (
                <ShellNavTab
                  active={personalChatsRouteActive}
                  label="Chats"
                  onActivate={() => {
                    if (remoteOpenPending) cancelRemoteOpen();
                    if (!personalChatsRouteActive) onNavigate?.("/chats");
                  }}
                  onClose={() => {
                    closePersonalChatsTab();
                    if (personalChatsRouteActive) {
                      onNavigate?.("/work", { replace: true });
                    }
                  }}
                  closeTitle="Close chats"
                >
                  <ChatCircleDots size={15} weight="duotone" className="shrink-0 text-accent" />
                  <span className="min-w-0 flex-1 truncate text-center text-[12px]">Chats</span>
                </ShellNavTab>
              ) : null}
              {browserTabOpen ? (
                <ShellNavTab
                  active={browserRouteActive}
                  label="Browser"
                  onActivate={() => {
                    if (remoteOpenPending) cancelRemoteOpen();
                    if (!browserRouteActive) onNavigate?.("/browser");
                  }}
                  onClose={() => {
                    setBrowserTabOpen(false);
                    if (browserRouteActive) {
                      onNavigate?.("/work", { replace: true });
                    }
                  }}
                  closeTitle="Close browser"
                >
                  <Globe size={15} weight="duotone" className="shrink-0 text-accent" />
                  <span className="min-w-0 flex-1 truncate text-center text-[12px]">Browser</span>
                </ShellNavTab>
              ) : null}
              {musicTabOpen ? (
                <ShellNavTab
                  active={musicRouteActive}
                  label="Music"
                  className="relative max-w-[220px]"
                  onActivate={() => {
                    if (remoteOpenPending) cancelRemoteOpen();
                    if (!musicRouteActive) onNavigate?.("/music");
                  }}
                  onClose={() => {
                    // The tab is the player: closing it turns the music off.
                    closeMusicTab();
                    setMusicTabOpen(false);
                    if (musicRouteActive) {
                      onNavigate?.("/work", { replace: true });
                    }
                  }}
                  closeTitle="Close Music"
                >
                  <MusicTabContent active={musicRouteActive} />
                </ShellNavTab>
              ) : null}
              {isSettingsTabOpen && (
                <ShellNavTab
                  active
                  label="Settings"
                  // Its own content is already in front; activating closes nothing.
                  onActivate={() => {}}
                  onClose={() => {
                    setStandaloneSettingsOpen(false);
                    onNavigate?.("/work", { replace: true });
                  }}
                  closeTitle="Close settings"
                >
                  <GearSix size={15} weight="duotone" className="shrink-0 text-accent" />
                  <span className="min-w-0 flex-1 truncate text-center text-[12px]">Settings</span>
                </ShellNavTab>
              )}
              {isNewTabOpen && (
                <ShellNavTab
                  active={!machineRouteActive && !isSettingsTabOpen}
                  label="New Tab"
                  onActivate={() => {
                    if (machineRouteActive) onNavigate?.("/work");
                  }}
                  onClose={() => {
                    if (isProjectBusy) return;
                    cancelNewTab();
                    // With no project, fall back to the first machine tab still open.
                    const machineTabRoute = hasProject
                      ? null
                      : ([
                        [personalChatsTabOpen, "/chats"],
                        [browserTabOpen, "/browser"],
                        [musicTabOpen, "/music"],
                      ] as const).find(([open]) => open)?.[1];
                    if (machineTabRoute) onNavigate?.(machineTabRoute);
                  }}
                  closeTitle="Close new tab"
                  closeDisabled={isProjectBusy}
                >
                  {projectTransition?.kind === "opening" ? (
                    <CircleNotch
                      size={13}
                      weight="bold"
                      className="animate-spin"
                    />
                  ) : (
                    <AdeWordmark
                      alt=""
                      style={{ height: 16, width: 34, objectFit: "contain" }}
                      draggable={false}
                    />
                  )}
                  <span className="min-w-0 flex-1 truncate text-[12px]">
                    {projectTransition?.kind === "opening"
                      ? "Opening…"
                      : "New Tab"}
                  </span>
                </ShellNavTab>
              )}
            </>
          ) : null}
        </div>

        {/* Add project button */}
        <button
          type="button"
          data-tour="project.addProject"
          data-onboarding-anchor="new-tab"
          className={cn(
            "ade-shell-control inline-flex h-5.5 w-5.5 shrink-0 items-center justify-center",
            "transition-[background-color,color,border-color,box-shadow] duration-150",
          )}
          data-variant="ghost"
          onClick={handleOpenNew}
          disabled={isPressBlocked}
          // The tooltip names the action; the glow and the count say other computers are online.
          title={
            !webMode && remoteStatusCount > 0
              ? `Open another project (${remoteStatusCount} other computer${remoteStatusCount === 1 ? "" : "s"} online)`
              : "Open another project"
          }
          style={
            {
              WebkitAppRegion: "no-drag",
              ...(remoteStatusCount > 0
                ? {
                    color: "#FBBF24",
                    borderColor: "rgba(245,158,11,0.58)",
                    boxShadow:
                      "0 0 0 1px rgba(245,158,11,0.20), 0 0 16px -8px rgba(245,158,11,0.9)",
                  }
                : {}),
            } as React.CSSProperties
          }
        >
          <Plus size={12} weight="regular" />
        </button>
        {!webMode ? (
        <button
          type="button"
          className={cn(
            "ade-shell-control inline-flex h-5.5 w-5.5 shrink-0 items-center justify-center",
            "transition-[background-color,color,border-color,box-shadow] duration-150",
          )}
          data-variant="ghost"
          onClick={handleOpenNewWindow}
          disabled={isProjectBusy}
          title="New window"
          style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
        >
          <ArrowSquareOut size={12} weight="regular" />
        </button>
        ) : null}
      </div>

      {projectTransitionLabel ? (
        <div
          aria-live="polite"
          className={cn(
            "ade-shell-control shrink-0 inline-flex items-center gap-1.5 rounded-md px-2.5 py-1",
            "text-[11px] font-medium",
          )}
          style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
          title={projectTransitionLabel}
        >
          <CircleNotch size={12} weight="bold" className="animate-spin" />
          <span className="max-w-[240px] truncate">{projectTransitionLabel}</span>
          {/* The cover over the project has its own Cancel; Home and the
              new-project screen have no cover, so this is theirs. */}
          {remoteOpenStillConnecting && (isNewTabOpen || showWelcome || !hasProject) ? (
            <button
              type="button"
              className="ade-shell-control ml-0.5 rounded px-1.5 text-[11px] font-medium"
              data-variant="ghost"
              onClick={cancelRemoteOpen}
            >
              Cancel
            </button>
          ) : null}
        </div>
      ) : null}

      {showPublishPill ? (
        <HeaderActionPill
          icon={UploadSimple}
          label="Publish"
          ariaLabel="Publish to GitHub"
          tooltip={{
            label: "Publish to GitHub",
            description:
              "Create a GitHub repository for this project and push the current branch.",
          }}
          disabled={isProjectBusy}
          onClick={() => setPublishOpen(true)}
        />
      ) : null}

      {/* Trailing controls follow the user's visual priority: update and
          diagnostics first, then provider controls, activity, and connections.
          The group must be able to shrink: the header reserves room for the
          native window controls (macOS traffic lights at the start, Windows
          caption buttons at the end) with padding, and a shrink-0 group would
          simply overflow that padding at narrow widths and slide back under
          them, so it clips instead. Feedback, help, and zoom live in the
          settings sidebar. */}
      <div className="flex min-w-0 items-center gap-2 overflow-hidden">
        {!webMode ? <AutoUpdateControl /> : null}
        {!webMode ? <AccountBalanceIndicator /> : null}
        <ResourcePressureIndicator enabled={workspaceProjectOpen} />
        <StoragePressureIndicator enabled={workspaceProjectOpen} />

        {/* App-global voice capture — visible from any tab while recording. */}
        <GlobalVoiceCaptureIndicator />

        {/* The ADE Cloud iPhone, only while one runs: minutes, idle stop, Stop. */}
        {/* Any open project, a remote one too: the phone is the account's. */}
        <CloudIphoneTopBarButton enabled={projectHydrated === true && showWelcome !== true && isNewTabOpen !== true && Boolean(project?.rootPath || remoteBinding)} />


        <div className="hidden md:flex items-center gap-1.5">
          {renderDesktopIntegrationControls()}
          {renderDesktopUsageControl()}
        </div>

        {/* Account-wide Activity — the one place every machine's work surfaces,
            reachable from every tab and project without a nav detour. */}
        <HeaderActivityControl onOpenPane={handleOpenActivityPane} />

        {/* App settings with no project surface in front (welcome page, new
            tab, Chats). A project's own sidebar carries Settings otherwise.
            The web app too: its account pages (ADE Cloud among them) need no
            machine, and the machine sections say to connect one. */}
        {!projectSurfaceVisible && !isSettingsTabOpen ? (
          <SmartTooltip
            forceEnabled
            side="bottom"
            content={{ label: "Settings", description: "App preferences" }}
            wrapperStyle={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
          >
            <button
              type="button"
              className="ade-shell-control inline-flex h-[24px] w-[24px] shrink-0 items-center justify-center rounded-md"
              data-variant="ghost"
              data-tour="project.settings"
              aria-label="Settings"
              style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
              onClick={() => {
                // Leave the new-tab state first: it is what holds the welcome
                // page in front, so a bare navigate would leave Settings behind it.
                cancelNewTab();
                setStandaloneSettingsOpen(true);
                onNavigate?.("/settings");
              }}
            >
              <GearSix size={14} weight="regular" />
            </button>
          </SmartTooltip>
        ) : null}

        <div className="hidden md:flex items-center gap-1.5">
          {renderDesktopConnectionsControl()}
        </div>

        <HeaderStatusMenu
          remoteConnected={remoteConnected}
          syncConnected={syncConnected || (!webMode && webConnected)}
          showSyncControl={showSyncControl}
        >
          {renderCompactStatusMenu}
        </HeaderStatusMenu>
      </div>

      {/* Overlay panels & modals — kept outside the gap-6 wrapper so they
          never participate in flex gap accounting when toggled open. */}
      <HeaderSheet
        open={connectionsOpen}
        bare
        panelRef={connectionsPanelRef}
        title="Connections"
        width="w-[min(560px,calc(100vw_/_var(--ade-web-zoom-factor,1)_-_24px))]"
        onClose={closeConnections}
      >
        <ConnectionsPanel
          variant={webMode ? "web" : "desktop"}
          initialTab={connectionsTab}
          machineId={connectionsMachineId}
          onClose={closeConnections}
          onDisconnectRequested={handleRemoteTargetDisconnectRequested}
          onRemoveRequested={handleRemoteTargetRemoveRequested}
        />
      </HeaderSheet>

      <ContextMenu
        menu={tabMenu}
        entries={tabMenuEntries}
        onClose={closeTabMenu}
        label="Project tab"
      />
      <ProjectIconDialog target={iconDialogTarget} onClose={closeIconDialog} />
      {removeTarget ? (
        <RemoveProjectDialog
          key={removeTarget.groupId}
          target={removeTarget}
          onClose={closeRemoveDialog}
          onRemoved={(result) => void handleProjectCopiesRemoved(
            removeTarget.groupId,
            removeTarget.recordScope,
            removeTarget.repoKey,
            result,
          )}
        />
      ) : null}
      <ProjectCopiesMenu
        menu={copiesMenuView && copiesMenu ? { x: copiesMenu.x, y: copiesMenu.y } : null}
        projectName={copiesMenuView?.projectName ?? ""}
        repoKey={copiesMenuView?.repoKey ?? null}
        rows={copiesMenuRows}
        computers={copiesMenuComputers}
        onlyOneMachine={copiesMenuView?.onlyOneMachine ?? null}
        // The clone call takes only GitHub repositories, on every machine.
        canAddCopies={!webMode && Boolean(copiesMenuView?.repoKey?.startsWith("github.com/"))}
        onAddCopy={(machine) => {
          if (!copiesMenuView?.repoKey) return;
          startCopyForRepo(copiesMenuView.repoKey, copiesMenuView.projectName, machine);
        }}
        onPublish={copiesMenuModel?.canPublish && !isProjectBusy ? () => setPublishOpen(true) : null}
        onRemove={!webMode && copiesMenuModel && !isProjectBusy
          ? () => openRemoveDialog(copiesMenuModel.group.id)
          : null}
        onClose={closeCopiesMenu}
      />
      <PublishToGitHubDialog
        open={publishOpen}
        onOpenChange={setPublishOpen}
        defaultRepoName={publishDefaultName}
        onPublished={() => {
          refreshRemote();
        }}
      />
    </header>
  );
}
