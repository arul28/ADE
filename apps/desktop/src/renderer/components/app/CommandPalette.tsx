import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { openAdeTips } from "../onboarding/tips/AdeTipsDialog";
import { openWhatsNew } from "../announcements/whatsNewEvents";
import { showMeAroundAgain } from "../../onboarding/onboardingProgress";
import { resetOnboardingTiers } from "../../onboarding/resetOnboardingTiers";
import { setSuggestionsTestMode, suggestionsTestMode } from "../../onboarding/situationalSuggestions";
import { showToast } from "./toast/toastStore";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowLeft,
  ArrowRight,
  CircleNotch,
  Clock,
  Folder,
  FolderOpen,
  MagnifyingGlass,
  Stack,
  TreeStructure,
  X,
} from "@phosphor-icons/react";
import { BranchIcon, LaneIcon } from "../ui/vcsIcons";
import { motion, AnimatePresence } from "motion/react";
import { usePaletteSuggestions } from "./usePaletteSuggestions";
import { useLocation, useNavigate } from "react-router-dom";
import type {
  ProjectBrowseInput,
  ProjectBrowseResult,
  ProjectDetail,
  ProjectIcon,
  RemoteRuntimeConnectionSnapshot,
  RemoteRuntimeConnectionStatus,
  TerminalSessionSummary,
  WorktreeParentRef,
} from "../../../shared/types";
import type { SearchResultItem } from "../../../shared/types/search";
import { parseDeeplink } from "../../../shared/deeplinks";
import { THIS_MACHINE_ID } from "../../../shared/machineIdentity";
import { extractError } from "../../lib/format";
import { linearIssueRef } from "../../../shared/issueRefs";
import { openIssueInSheet } from "../../lib/issueNavigation";
import { isChatToolType } from "../../lib/sessions";
import { goalOpAllowed } from "../../../shared/chatGoals";
import { chatProfileFor } from "../../../shared/providerCapabilities";
import { chatToolProvider } from "../../../shared/sessionSpawnNesting";
import { restartAgentSession, setChatGoal as setChatGoalFromPalette } from "../terminals/sessionLifecycleActions";
import {
  appendWorkSearchFilter,
  parseWorkSearchQuery,
  removeWorkSearchFilterToken,
  WORK_SEARCH_FILTER_KEYS,
  type WorkSearchFilterKey,
} from "../../../shared/workSearch";
import {
  effectiveSessionFilingBuckets,
  type SessionFilingBucket,
} from "../../lib/terminalAttention";
import { nextSnoozeDeadlineMs } from "../../lib/sessionSnooze";
import {
  ENTITY_SECTION_PREVIEW,
  SearchResultRow,
  ShowMoreRow,
  relativeFilePathForResult,
  useUniversalSearch,
} from "./commandPaletteSearch";
import {
  LANGUAGE_SWATCHES,
  buildPaletteSections,
  cachedProjectIcon,
  defaultBrowseInput,
  dirtyBreakdownTooltip,
  loadLastBrowsePath,
  locationKeyFor,
  paletteSectionAt,
  paletteSectionsTotal,
  pathLabel,
  relativeFromNow,
  rememberProjectIcon,
  saveLastBrowsePath,
  stripTrailingSeparator,
  walkPaletteSections,
  withTrailingSeparator,
} from "./commandPaletteSections";
import {
  THREAD_RESULT_LIMIT,
  ThreadOverflowNote,
  ThreadResultRow,
  rankThreads,
  useThreadIndex,
  type ThreadIndexEntry,
} from "./commandPaletteThreads";
import {
  CommandPaletteGlyph,
  paletteCaption,
  settingsPaletteCaption,
} from "./commandPaletteMarks";
import {
  buildWorkResults,
  buildWorkToolCommands,
  commandsLeadPaletteResults,
  WorkFilterBar,
  useWorkSessionActions,
  type WorkFilterMenuKey,
} from "./commandPaletteWork";
import { requestWorkTool } from "../terminals/workToolRequests";
import type { WorkToolContext } from "../terminals/workTools";
import { desktopToolContext, useMacDesktopSupport } from "../terminals/useMacDesktopSupport";
import { androidToolContext, useAndroidEmulatorSupport } from "../android/useAndroidEmulatorSupport";
import { fadeScale } from "../../lib/motion";
import {
  captureGestureChord,
  isMacPlatform,
  modifierKeyLabel,
  supportsCaptureGesturePlatform,
} from "../../lib/platform";
import { PROJECT_BROWSER_CLOSE_EVENT } from "../../lib/projectBrowserEvents";
import { isWebClientMode } from "../../lib/webClientMode";
import {
  selectActiveProjectStateKey,
  projectStateKeyForBinding,
  useAppStore,
  useRootAppStore,
  workViewStoreForProject,
} from "../../state/appStore";
import { useStore } from "zustand";
import { openStartChatDraft } from "../../lib/workDraft";
import { cn } from "../ui/cn";
import { Z_LAYERS } from "../ui/zLayers";
import { DIALOG_SCRIM_STYLE } from "../ui/dialog/Dialog";
import { setPendingSessionAnchor } from "../terminals/pendingSessionAnchors";
import {
  CHAT_FIND_PALETTE_GROUP,
  useChatFindPaletteCommand,
} from "../chat/chatFindPalette";
import { readStoredPrsRoute } from "../prs/prsRouteState";
import { lanePrTagRoutePath, type LaneTabPrTag } from "../lanes/lanePageModel";
import { focusShownLanesFilter } from "../../lib/lanesFilterFocus";
import { useCommandPaletteLanePr } from "./commandPaletteLanePr";
import { writeStoredProjectRoute } from "./projectRouteStorage";
import { AddProjectMoreActions } from "../projects/AddProjectMoreActions";
import { AddProjectForm, openProjectCopy } from "../projects/AddProjectForm";
import type { CopyOpenTarget } from "../projects/projectCopies";
import { CreateProjectForm } from "../projects/CreateProjectForm";
import { ProjectActionSuccess } from "../projects/ProjectActionSuccess";
import { WorktreeBadge } from "../projects/WorktreeBadge";
// Markdown loads with the first project detail that has a readme.
const ReadmeMarkdown = React.lazy(() => import("./ReadmeMarkdown").then((module) => ({ default: module.ReadmeMarkdown })));
import { RemoteTargetList } from "../remoteTargets/RemoteTargetList";
import {
  availableSettingsEntries,
  availableSettingsTabs,
  clearWebMachineBindingResolver,
  setWebMachineBindingResolver,
  settingsEntryPath,
  settingsTabLabel,
} from "../settings/settingsManifest";
import { useAdeCloudEnabled } from "../../state/cloudAccess";
import { useTabCopyPin } from "../../state/repositoryScope";
import { isImeComposing } from "../../lib/imeComposition";
import { InlineErrorNotice } from "../ui/notice";
import { BRAND } from "../../../shared/brand";
import { laneDisplayName } from "../../../shared/laneDisplayName";
import { brandSearchQueries } from "../../../shared/brandSearch";

export type CommandPaletteIntent =
  | "default"
  | "project-browse"
  | "project-add"
  | "project-create"
  | "project-clone"
  | "project-remote";

type CommandPaletteMode = CommandPaletteIntent | "project-success";

type ProjectActionOutcome = {
  verb: "Created" | "Cloned";
  displayName: string;
  rootPath: string;
  location: ProjectLocation;
  projectId?: string;
  error?: string;
};

/** The focused lane's PR row: open its pull request, or start one when it has none. */
function lanePrCommand(
  lane: { id: string; name: string; laneType?: string | null },
  tag: LaneTabPrTag | null,
  navigate: (path: string) => void,
): Command {
  const name = laneDisplayName(lane);
  if (tag) {
    return {
      id: `lane-open-pr-${lane.id}`,
      title: `Open PR #${tag.githubPrNumber}: ${tag.title}`,
      hint: `Open the pull request for ${name} in ${BRAND.NAME}'s PRs tab`,
      keywords: ["open pr", "open pull request", "this lane", "for this lane", name, lane.name],
      group: "Lanes",
      run: () => {
        const route = lanePrTagRoutePath(tag);
        if (route) navigate(route);
      },
    };
  }
  return {
    id: `lane-create-pr-${lane.id}`,
    title: `Create a PR for ${name}`,
    hint: `Open the pull request creator for ${name}`,
    keywords: ["create pr", "create pull request", "open pr", "this lane", "for this lane", name, lane.name],
    group: "Lanes",
    // The active project binding is the selected lane's runtime. PRsPage
    // reads the source lane from that same bound project after navigation.
    run: () => navigate(`/prs?${new URLSearchParams({ create: "1", sourceLaneId: lane.id }).toString()}`),
  };
}

/** Hand-written hints for settings whose "tab · group" caption says too little. */
const SETTING_ENTRY_HINTS: Record<string, string> = {
  "appearance.chat-font-size": "Change how large chat messages appear",
  "archive.items": "Browse or restore older lanes, chats, and shells",
  "lanes-git.lanes": "Manage active, stale, merged, and archived lanes",
};

type Command = {
  id: string;
  title: string;
  hint?: string;
  /** Extra search terms that widen matching without being rendered. */
  keywords?: string[];
  shortcut?: string;
  group?: string;
  closeOnRun?: boolean;
  run: () => void | Promise<void>;
};

type BrowseRow = {
  id: string;
  title: string;
  hint: string;
  path: string;
  kind: "parent" | "directory";
  isGitRepo: boolean;
  worktreeOf?: WorktreeParentRef;
};

type ProjectLocation =
  | { kind: "local"; id: "local"; name: string }
  | { kind: "remote"; targetId: string; name: string };

const LOCAL_PLACE_KEY = "local";

const LOCAL_PROJECT_LOCATION: ProjectLocation = {
  kind: "local",
  id: "local",
  name: "This computer",
};

const PROJECT_BROWSER_BROWSE_DEBOUNCE_MS = 120;
const PALETTE_SNOOZE_TICK_MAX_DELAY_MS = 10 * 60 * 1000;

/** Stable empty array so the "no sessions yet" case never re-memoizes the index. */
const EMPTY_SESSIONS: TerminalSessionSummary[] = [];

/**
 * Anchor a session's content at the hit a search result's deep link names: the
 * message (chat, event seq) or scrollback byte (terminal, offset). The surface
 * consumes the anchor when it next mounts.
 */
function anchorSessionHit(sessionId: string, deepLink: string | null | undefined): void {
  const linkTarget = deepLink ? parseDeeplink(deepLink) : null;
  if (linkTarget?.ok && linkTarget.target.kind === "session") {
    setPendingSessionAnchor(sessionId, {
      event: linkTarget.target.event,
      offset: linkTarget.target.offset,
    });
  }
}

const NO_COMMANDS: Command[] = [];

export function CommandPalette({
  open,
  onOpenChange,
  intent = "default",
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  intent?: CommandPaletteIntent;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const lanes = useAppStore((s) => s.lanes);
  const selectedLaneId = useAppStore((s) => s.selectedLaneId);
  const selectedLane = lanes.find((lane) => lane.id === selectedLaneId) ?? null;
  const project = useAppStore((s) => s.project);
  const projectBinding = useAppStore((s) => s.projectBinding);
  // The tab's copy: the active Work session and the lane tools' support are read there.
  const tabCopyPin = useTabCopyPin();
  const selectedLanePr = useCommandPaletteLanePr({ active: open, lane: selectedLane, pin: projectBinding });
  const runtimePinRef = useRef(tabCopyPin);
  runtimePinRef.current = tabCopyPin;
  const runtimePinKey = tabCopyPin?.key ?? null;
  const selectLane = useAppStore((s) => s.selectLane);
  const setWorkViewState = useAppStore((s) => s.setWorkViewState);
  const switchProjectToPath = useAppStore((s) => s.switchProjectToPath);
  const switchRemoteProject = useAppStore((s) => s.switchRemoteProject);
  // The palette lists settings, so it has to agree with the settings page about
  // which ones exist. On web that depends on whether a project tab is bound —
  // the manifest reads it back through this resolver.
  // Installed during render because `isSettingAvailable` is consulted mid-render
  // (nav, search, the palette) and an effect would install it a render too late.
  // The effect exists only to take it back down on unmount, and only if it is
  // still ours — the module global outlives this component otherwise.
  const machineBoundRef = useRef(false);
  machineBoundRef.current = projectBinding != null;
  // One stable function identity for this component's whole life, so the
  // unmount cleanup can tell its own resolver from the other surface's.
  const resolverRef = useRef<() => boolean>();
  if (!resolverRef.current) resolverRef.current = () => machineBoundRef.current;
  setWebMachineBindingResolver(resolverRef.current);
  useEffect(() => {
    const installed = resolverRef.current!;
    return () => clearWebMachineBindingResolver(installed);
  }, []);
  const hasActiveProject = Boolean(project?.rootPath);

  // Thread results are read straight out of the Work tab's per-project session
  // cache — no new IPC. The Work tab is keep-alive mounted and mirrors its
  // fetched list into `sessionsCacheByProject`, so by the time the palette can
  // be opened this is the same list the sidebar is rendering. Selecting the
  // array (not the whole map) keeps the palette from re-rendering when an
  // unrelated project's cache is refreshed.
  //
  // The Work tab writes that cache in its project's own store, not the shell's,
  // so the palette reads the same store. Read from the shell's store, the tab's
  // own computer had no threads here: not under Recent threads, not in search.
  const activeProjectStateKey = useAppStore(selectActiveProjectStateKey);
  const threadStore = useMemo(
    () => workViewStoreForProject(activeProjectStateKey),
    // `open`: the project's store registers when its surface mounts, which can
    // be after this key is first read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeProjectStateKey, open],
  );
  const threadSessions =
    useStore(threadStore, (s) =>
      activeProjectStateKey ? (s.sessionsCacheByProject[activeProjectStateKey] ?? null) : null)
    ?? EMPTY_SESSIONS;
  const activeSessionId = useStore(threadStore, (s) =>
    activeProjectStateKey ? (s.workViewByProject[activeProjectStateKey]?.activeItemId ?? null) : null);
  // The session in front of the user, for the commands that act on it. The
  // Work tab's mirrored list answers at once when it has the row; otherwise it
  // is read when the palette opens.
  const [fetchedActiveSession, setFetchedActiveSession] = useState<Pick<TerminalSessionSummary, "id" | "toolType"> | null>(null);
  const cachedActiveSession = activeSessionId
    ? threadSessions.find((session) => session.id === activeSessionId) ?? null
    : null;
  useEffect(() => {
    if (!open || !activeSessionId || cachedActiveSession || !tabCopyPin) return;
    let cancelled = false;
    void window.ade.sessions.get(activeSessionId, tabCopyPin)
      .then((detail) => {
        if (!cancelled) setFetchedActiveSession(detail ? { id: detail.id, toolType: detail.toolType } : null);
      })
      .catch(() => {
        if (!cancelled) setFetchedActiveSession(null);
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSessionId, cachedActiveSession, open, tabCopyPin?.key]);
  const activeSessionTarget: Pick<TerminalSessionSummary, "id" | "toolType"> | null = cachedActiveSession
    ?? (fetchedActiveSession?.id === activeSessionId ? fetchedActiveSession : null);
  // The Work sidebar is a union across every connected machine, always. The
  // palette is that sidebar's search, so it reads the same union — otherwise it
  // would report "no matches" for a thread visible one pane over. Read straight
  // off the root store rather than through `useCrossMachineLaneUnion`: that hook
  // also *starts* the cross-machine sync and fires a `project.listRecent` on
  // mount, and the palette is mounted for the whole session. Whatever the Work
  // tab's sync has populated is what we search.
  const foreignMachines = useRootAppStore(
    (s) => s.crossMachineLanesByMachineId,
  );
  /**
   * Which machine owns the tab's own sessions and lanes. Remote-bound tabs make
   * that another Mac, and without saying so those threads look local: unmarked
   * in the results, and unfindable by their machine's name.
   *
   * The binding is carried into active rows as well: remote row actions must
   * address the owning machine, not the renderer's local default.
   */
  const boundTargetId =
    projectBinding?.kind === "remote" ? projectBinding.targetId : null;
  const boundRuntimeName =
    projectBinding?.kind === "remote" ? projectBinding.runtimeName : null;

  const [mode, setMode] = useState<CommandPaletteMode>("default");
  const [actionOutcome, setActionOutcome] =
    useState<ProjectActionOutcome | null>(null);
  const [q, setQ] = useState("");
  const [filterMenuKey, setFilterMenuKey] = useState<WorkFilterMenuKey | null>(
    null,
  );
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [browseInput, setBrowseInput] = useState(
    defaultBrowseInput(project?.rootPath),
  );
  const [browseResult, setBrowseResult] = useState<ProjectBrowseResult | null>(
    null,
  );
  const [browseSelectedIdx, setBrowseSelectedIdx] = useState(0);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [browseError, setBrowseError] = useState<string | null>(null);
  const [openProjectPending, setOpenProjectPending] = useState(false);
  const [systemPickerPending, setSystemPickerPending] = useState(false);
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailPath, setDetailPath] = useState<string | null>(null);
  const [detailIcon, setDetailIcon] = useState<ProjectIcon | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [selectedProjectLocation, setSelectedProjectLocation] =
    useState<ProjectLocation | null>(null);
  const [remoteSnapshot, setRemoteSnapshot] =
    useState<RemoteRuntimeConnectionSnapshot | null>(null);
  const applyRemoteSnapshot = useCallback(
    (snapshot: RemoteRuntimeConnectionSnapshot) => {
      setRemoteSnapshot((current) =>
        current && current.updatedAt > snapshot.updatedAt ? current : snapshot,
      );
    },
    [],
  );
  const activeMachine = useMemo(() => {
    if (!boundTargetId || !boundRuntimeName) return null;
    const connection = remoteSnapshot?.connections.find(
      (candidate) => candidate.target.id === boundTargetId,
    );
    return {
      machineId: boundTargetId,
      machineName: boundRuntimeName,
      // A remote-bound tab has no local fallback: before its Work slice
      // arrives, the target connection is the only honest liveness source.
      online: connection?.state === "connected",
      binding: projectBinding?.kind === "remote" ? projectBinding : null,
    };
  }, [boundRuntimeName, boundTargetId, projectBinding, remoteSnapshot]);
  const listRef = useRef<HTMLUListElement>(null);
  const normalFlatCountRef = useRef(0);
  const browseRequestRef = useRef(0);
  const detailRequestRef = useRef(0);
  // Tracks the location whose path is currently loaded into `browseInput`, so
  // the location-change effect can restore the right per-location path without
  // re-running on every browseInput keystroke.
  const browseLocationKeyRef = useRef<string | null>(null);
  const dragCounterRef = useRef(0);

  const remoteLocations = useMemo(
    () =>
      (remoteSnapshot?.connections ?? [])
        .filter((connection) => connection.state === "connected")
        .map(
          (
            connection,
          ): ProjectLocation & { status: RemoteRuntimeConnectionStatus } => ({
            kind: "remote",
            targetId: connection.target.id,
            name: connection.target.name,
            status: connection,
          }),
        ),
    [remoteSnapshot],
  );

  // Where "Open a folder" and "New empty project" act: this computer or a connected one.
  const addProjectPlaces = useMemo(
    () => [
      { key: LOCAL_PLACE_KEY, name: LOCAL_PROJECT_LOCATION.name },
      ...remoteLocations.map((location) => ({
        key: location.kind === "remote" ? location.targetId : LOCAL_PLACE_KEY,
        name: location.name,
      })),
    ],
    [remoteLocations],
  );

  const selectedPlaceDisconnected =
    selectedProjectLocation?.kind === "remote" &&
    !remoteLocations.some(
      (location) =>
        location.kind === "remote" &&
        location.targetId === selectedProjectLocation.targetId,
    );
  // Browsing and creating work on the picked computer's own folders, so they
  // keep that computer and wait while it is disconnected: a path from it must
  // never be opened or created on this computer. The add screen and the clone
  // form only pick a place, so a computer that disconnected falls back to this
  // computer there, for the actions and the shown place together.
  const keepsPickedPlace = mode === "project-browse" || mode === "project-create";
  const placeDisconnected = selectedPlaceDisconnected && keepsPickedPlace;
  const activeProjectLocation =
    selectedPlaceDisconnected && !keepsPickedPlace
      ? LOCAL_PROJECT_LOCATION
      : (selectedProjectLocation ?? LOCAL_PROJECT_LOCATION);
  const activeRemoteTargetId =
    activeProjectLocation.kind === "remote"
      ? activeProjectLocation.targetId
      : null;
  const activeBrowseRoot = activeRemoteTargetId
    ? projectBinding?.kind === "remote" &&
      projectBinding.targetId === activeRemoteTargetId
      ? projectBinding.rootPath
      : null
    : (project?.rootPath ?? null);
  const browseMachineName = activeProjectLocation.name;

  // Derive the browse root for a location DIRECTLY from the location, not from
  // the memoized `activeBrowseRoot` above — that value is stale within the same
  // render right after a `setSelectedProjectLocation` call, which would seed the
  // wrong default path for the location we're switching to.
  const browseRootForLocation = useCallback(
    (location: ProjectLocation): string | null => {
      if (location.kind === "remote") {
        return projectBinding?.kind === "remote" &&
          projectBinding.targetId === location.targetId
          ? projectBinding.rootPath
          : null;
      }
      return project?.rootPath ?? null;
    },
    [project?.rootPath, projectBinding],
  );

  const browseDirectoriesForActiveLocation = useCallback(
    (input: ProjectBrowseInput) =>
      activeRemoteTargetId
        ? window.ade.remoteRuntime.browseDirectories(
            activeRemoteTargetId,
            input,
          )
        : window.ade.project.browseDirectories(input),
    [activeRemoteTargetId],
  );

  const getProjectDetailForActiveLocation = useCallback(
    (rootPath: string) =>
      activeRemoteTargetId
        ? window.ade.remoteRuntime.getProjectDetail(
            activeRemoteTargetId,
            rootPath,
          )
        : window.ade.project.getDetail(rootPath),
    [activeRemoteTargetId],
  );

  useEffect(() => {
    if (!open) return;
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
  }, [applyRemoteSnapshot, open]);

  // The add screen shows this computer once a picked computer disconnects;
  // moving on to browse or create keeps that shown place, not the old pick.
  const commitShownPlace = useCallback(() => {
    if (selectedPlaceDisconnected) setSelectedProjectLocation(null);
  }, [selectedPlaceDisconnected]);

  const startProjectBrowse = useCallback(() => {
    commitShownPlace();
    setMode("project-browse");
    setQ("");
    setSelectedIdx(0);
    const location = activeProjectLocation;
    const locationKey = locationKeyFor(
      location.kind === "remote" ? location.targetId : null,
    );
    const root = browseRootForLocation(location);
    setBrowseInput(loadLastBrowsePath(locationKey) ?? defaultBrowseInput(root));
    setBrowseResult(null);
    setBrowseError(null);
    setBrowseSelectedIdx(0);
  }, [activeProjectLocation, browseRootForLocation, commitShownPlace]);

  const startProjectAdd = useCallback(() => {
    setMode("project-add");
    setQ("");
    setActionOutcome(null);
    setSelectedProjectLocation(null);
  }, []);

  const startProjectCreate = useCallback(() => {
    commitShownPlace();
    setMode("project-create");
    setActionOutcome(null);
  }, [commitShownPlace]);

  const startProjectClone = useCallback(() => {
    setMode("project-clone");
    setActionOutcome(null);
  }, []);

  const startProjectRemote = useCallback(() => {
    setMode("project-remote");
    setActionOutcome(null);
  }, []);

  // The mode follows a new open or intent in the same render, not in an
  // effect. An effect lets the window commit once in the default mode, which
  // builds the whole command list (about 290 rows) only for the next commit
  // to remove it, and the open's forced style passes then cover those rows.
  const [seenOpenIntent, setSeenOpenIntent] = useState<{
    open: boolean;
    intent: CommandPaletteIntent;
  } | null>(null);
  if (
    seenOpenIntent == null
    || seenOpenIntent.open !== open
    || seenOpenIntent.intent !== intent
  ) {
    setSeenOpenIntent({ open, intent });
    applyOpenIntent();
  }
  function applyOpenIntent() {
    if (!open) {
      setMode("default");
      setQ("");
      setFilterMenuKey(null);
      setSelectedIdx(0);
      setBrowseError(null);
      setBrowseLoading(false);
      setOpenProjectPending(false);
      setSystemPickerPending(false);
      setActionOutcome(null);
      setSelectedProjectLocation(null);
      return;
    }

    if (intent === "project-browse") {
      startProjectBrowse();
      return;
    }

    if (intent === "project-add") {
      startProjectAdd();
      return;
    }

    if (intent === "project-create") {
      startProjectCreate();
      return;
    }

    if (intent === "project-clone") {
      startProjectClone();
      return;
    }

    if (intent === "project-remote") {
      startProjectRemote();
      return;
    }

    setMode("default");
    setQ("");
    setFilterMenuKey(null);
    setSelectedIdx(0);
    setBrowseError(null);
  }

  useEffect(() => {
    if (!open || mode !== "project-browse") return;
    const closeBrowser = () => {
      onOpenChange(false);
    };
    window.addEventListener(PROJECT_BROWSER_CLOSE_EVENT, closeBrowser);
    return () =>
      window.removeEventListener(PROJECT_BROWSER_CLOSE_EVENT, closeBrowser);
  }, [mode, onOpenChange, open]);

  // Capability flags, never a platform sniff — the same three the Work tools
  // pane gates its picker on. The palette must agree with the pane about which
  // tools exist here, so both read `workToolAvailability` from this one shape.
  // Apple follows the bound runtime's `getStatus().supported`, not this
  // window's OS: a Windows desktop pinned to a Mac still offers the tool.
  const [supportsIosSimulator, setSupportsIosSimulator] = useState(true);
  useEffect(() => {
    // The Apple tool works on a project's lanes; with no project open there is
    // no runtime to ask (and no tool to offer). Read on open, like the Mac
    // desktop and Android reads below: a closed palette shows no tools, and
    // keying on the tab alone read the simulator status on every switch.
    if (!open || !tabCopyPin) return undefined;
    let cancelled = false;
    void window.ade?.iosSimulator?.getStatus(tabCopyPin)?.then((status) => {
      if (!cancelled && typeof status.supported === "boolean") {
        setSupportsIosSimulator(status.supported);
      }
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tabCopyPin?.key]);
  // The lane-screen tool follows the HOST platform, from the same cached
  // support read the Work tools use: a Windows host offers Windows Desktop
  // only, a Mac host Mac Desktop only.
  // Lane tools need an online copy of the project; with none there is no
  // runtime to ask. The tab's copy, as for the iOS read above.
  const macDesktopSupport = useMacDesktopSupport({ runtimePin: tabCopyPin, enabled: open && tabCopyPin != null });
  // Unpinned: the bound machine, the same cache entry the Work pane reads.
  const androidSupport = useAndroidEmulatorSupport({
    runtimePin: null,
    enabled: open && projectBinding != null && !isWebClientMode(),
  });
  const workToolContext = useMemo<WorkToolContext>(
    () => ({
      supportsIosSimulator,
      isWebClient: isWebClientMode(),
      ...desktopToolContext(macDesktopSupport),
      ...androidToolContext(androidSupport),
    }),
    [androidSupport, macDesktopSupport, supportsIosSimulator],
  );

  const cloudEnabled = useAdeCloudEnabled();
  const commands: Command[] = useMemo(() => {
    // The palette is mounted for the life of the window; while it is closed
    // nothing reads the list, so a lane or selection change does not rebuild it.
    if (!open) return NO_COMMANDS;
    const next: Command[] = [
      {
        id: "project-browse",
        title: hasActiveProject ? "Open another project" : "Open project",
        hint: "Browse folders, then open",
        group: "Projects",
        closeOnRun: false,
        run: startProjectBrowse,
      },
      {
        id: "project-create",
        title: "Create new project",
        hint: "New folder, git init, ready to go",
        group: "Projects",
        closeOnRun: false,
        run: startProjectCreate,
      },
      // Clones onto this machine, and the web client has no clone surface for it.
      ...(isWebClientMode() ? [] : [{
        id: "project-clone",
        title: "Add from GitHub",
        hint: "Pick a repository, then the computers for a copy",
        group: "Projects",
        closeOnRun: false,
        run: startProjectClone,
      }]),
      {
        id: "project-remote",
        title: "Connect to another machine",
        hint: "Connect a computer over SSH",
        group: "Projects",
        closeOnRun: false,
        run: startProjectRemote,
      },
      {
        id: "go-lanes",
        title: "Go to Lanes",
        hint: "Create and stack worktrees",
        shortcut: "G L",
        group: "Navigation",
        run: () => navigate("/lanes"),
      },
      {
        id: "go-files",
        title: "Go to Files",
        hint: "Browse the lane's files",
        shortcut: "G F",
        group: "Navigation",
        run: () => navigate("/files"),
      },
      {
        id: "go-work",
        title: "Go to Work",
        hint: "Chats, shells, and tools",
        shortcut: "G T",
        group: "Navigation",
        run: () => navigate("/work"),
      },
      // Present only where a native helper exists. The palette must not offer
      // a command that resolves to "not available here" - the settings card is
      // where that sentence belongs.
      ...(supportsCaptureGesturePlatform() && !isWebClientMode()
        ? [
            {
              id: "capture-screen-for-cto",
              title: "Ask the CTO about this screen",
              hint: "Attach the front window",
              shortcut: captureGestureChord(),
              keywords: ["screenshot", "capture", "screen", "cto", "window", "image", "attach"],
              group: "Navigation",
              run: () => {
                void window.ade?.captureGesture?.captureNow();
              },
            },
          ]
        : []),
      {
        id: "go-cto",
        title: "Go to CTO",
        hint: "Project CTO and Linear",
        keywords: ["cto", "agent", "org", "team", "linear"],
        group: "Navigation",
        run: () => navigate("/cto"),
      },
      {
        id: "go-prs",
        title: "Go to PRs",
        hint: "Review pull requests",
        shortcut: "G R",
        keywords: ["open pull request", "lane pull request", "current lane", "review"],
        group: "Navigation",
        run: () => navigate(readStoredPrsRoute(project?.rootPath) ?? "/prs"),
      },
      {
        id: "go-history",
        title: "Go to History",
        hint: "Commits and lane history",
        shortcut: "G H",
        group: "Navigation",
        run: () => navigate("/history"),
      },
      // Automations is the one tab the web client hides outright: the host
      // registers no `automations.*` action, so its page is a coming-soon
      // screen there. Offering a command that leads to it would be the palette
      // disagreeing with the nav.
      ...(isWebClientMode()
        ? []
        : [
            {
              id: "go-automations",
              title: "Go to Automations",
              hint: "Automation rules and agent workflows",
              group: "Navigation",
              run: () => navigate("/automations"),
            },
          ]),
      {
        id: "go-settings",
        title: "Go to Settings",
        hint: "Providers, GitHub, and keys",
        shortcut: "G S",
        group: "Navigation",
        run: () => navigate("/settings"),
      },
      // One command per settings *tab*, generated from the manifest. The
      // manifest reports only the tabs this renderer can serve, so the web
      // client stops offering Secrets, Providers, Storage and the rest —
      // whose pages it hides. The desktop gets the full list, as before.
      ...availableSettingsTabs().map((tab) => ({
        id: `go-settings-${tab.id}`,
        title: `Go to ${tab.label}`,
        hint: settingsPaletteCaption(tab.id) ?? tab.description,
        group: "Settings",
        run: () => navigate(`/settings?tab=${tab.id}`),
      })),
      // ...and one per individual setting, so Cmd-K "rebase" finds the
      // auto-rebase toggle rather than only commits that mention rebasing.
      // Each lands on its own card via the manifest's anchor.
      ...availableSettingsEntries().map((entry) => ({
        id: `setting-${entry.id}`,
        title: entry.label,
        hint:
          SETTING_ENTRY_HINTS[entry.id] ??
          `${settingsTabLabel(entry.tab)} · ${entry.group}`,
        group: "Settings",
        // Keywords never render; they widen what the palette's own filter
        // matches on, so "crash" reaches "Send a report to ADE".
        keywords: entry.keywords,
        run: () => navigate(settingsEntryPath(entry)),
      })),
      // One entry per Work tool, plus the picker. Generated from the tools
      // registry so a new tool never needs a second edit here.
      ...buildWorkToolCommands({
        navigate,
        openTool: requestWorkTool,
        context: workToolContext,
      }),
      {
        id: "action-create-lane",
        title: "Create Lane",
        hint: "Create a new development lane",
        group: "Actions",
        // The Lanes page opens its new-lane dialog for this and drops the param.
        run: () => navigate("/lanes?action=create"),
      },
      {
        id: "action-open-terminal",
        title: "Open Terminal",
        hint: "Switch to work / terminals view",
        group: "Actions",
        run: () => navigate("/work"),
      },
      {
        id: "action-new-chat",
        title: selectedLane
          ? `Start a new chat in ${selectedLane.name}`
          : "Start a new chat",
        hint: selectedLane
          ? "Create a chat in the selected lane"
          : "Open a blank chat in Work",
        keywords: ["new conversation", "start chat", "this lane", "selected lane"],
        group: "Actions",
        run: () => {
          const projectKey = projectStateKeyForBinding(
            projectBinding,
            project?.rootPath,
          );
          if (!projectKey) return;
          openStartChatDraft(
            setWorkViewState,
            projectKey,
            selectedLane?.id ?? "",
            null,
          );
          navigate("/work");
        },
      },
      {
        id: "action-refresh-packs",
        title: "Refresh Packs",
        hint: "Refresh AI context packs",
        group: "Actions",
        run: () => navigate("/lanes"),
      },
      {
        id: "lane-next",
        title: "Select Next Lane",
        hint: "Move to the next lane",
        shortcut: "]",
        group: "Lanes",
        run: () => {
          if (!lanes.length) return;
          const currentIdx = lanes.findIndex(
            (lane) => lane.id === selectedLaneId,
          );
          const nextLane =
            lanes[(currentIdx + 1 + lanes.length) % lanes.length];
          if (!nextLane) return;
          selectLane(nextLane.id);
          navigate(`/lanes?laneId=${encodeURIComponent(nextLane.id)}`);
        },
      },
      {
        id: "lane-prev",
        title: "Select Previous Lane",
        hint: "Move to the previous lane",
        shortcut: "[",
        group: "Lanes",
        run: () => {
          if (!lanes.length) return;
          const currentIdx = lanes.findIndex(
            (lane) => lane.id === selectedLaneId,
          );
          const nextLane =
            lanes[(currentIdx - 1 + lanes.length) % lanes.length];
          if (!nextLane) return;
          selectLane(nextLane.id);
          navigate(`/lanes?laneId=${encodeURIComponent(nextLane.id)}`);
        },
      },
      ...(selectedLane && selectedLanePr?.status === "ready"
        ? [lanePrCommand(selectedLane, selectedLanePr.tag, navigate)]
        : []),
      {
        id: "lane-filter",
        title: "Focus Lane Filter",
        hint: "Filter the lane list",
        shortcut: "/",
        group: "Lanes",
        run: () => {
          navigate("/lanes");
          setTimeout(() => {
            focusShownLanesFilter();
          }, 30);
        },
      },
      {
        id: "help-whats-new",
        title: "What's new",
        hint: "Recent features, one page each",
        group: "Help",
        keywords: ["help", "new", "release", "features", "changelog", "announcements"],
        run: () => openWhatsNew(),
      },
      {
        id: "help-ade-tips",
        title: `${BRAND.NAME} Tips`,
        hint: `What ${BRAND.NAME} can do, one line each`,
        group: "Help",
        keywords: ["help", "tips", "features", "learn"],
        run: () => openAdeTips(),
      },
      {
        id: "help-show-around",
        title: "Show me around again",
        hint: "Welcome, projects and first-chat hints",
        group: "Help",
        keywords: ["onboarding", "welcome", "tour", "setup"],
        run: showMeAroundAgain,
      },
      {
        id: "ping",
        title: "Ping preload bridge",
        hint: 'Expect "pong"',
        group: "Debug",
        run: async () => {
          await window.ade.app.ping();
        },
      },
    ];

    // Dev builds: test onboarding's later tiers without waiting days.
    if (import.meta.env.DEV) {
      next.push(
        {
          id: "dev-suggestions-test-mode",
          title: "Dev: Suggestions test mode",
          hint: "Show each situational suggestion as soon as its signal is there",
          group: "Debug",
          keywords: ["suggestion", "tier", "onboarding", "test"],
          run: () => {
            const on = !suggestionsTestMode();
            setSuggestionsTestMode(on);
            showToast({
              tone: "info",
              title: on ? "Suggestions test mode is on" : "Suggestions test mode is off",
              message: on
                ? "No cooldown, no once-per-launch, no snooze. Answer a card and the next signal can show."
                : "Suggestions follow their normal rules again.",
            });
          },
        },
        {
          id: "dev-reset-tips",
          title: "Dev: Reset Tips, suggestions and What's new",
          hint: "Forget what this computer has seen, then reload",
          group: "Debug",
          keywords: ["suggestion", "whats new", "announcement", "tips", "onboarding", "reset"],
          run: () => {
            resetOnboardingTiers();
            window.location.reload();
          },
        },
      );
    }

    // The chat in front of the user can be restarted from here: a fresh
    // provider process with the same conversation.
    const activeChat = activeSessionTarget && isChatToolType(activeSessionTarget.toolType)
      ? activeSessionTarget
      : null;
    if (activeChat) {
      next.push({
        id: "action-restart-agent-session",
        title: "Restart agent session",
        hint: "Fresh process, same conversation — picks up new skills, plugins, and MCP servers",
        group: "Actions",
        run: () => { void restartAgentSession(activeChat, runtimePinRef.current); },
      });
      // Every provider whose goal row allows a set (`shared/providerCapabilities.ts`),
      // the same row the chat's goal card reads.
      if (goalOpAllowed(chatProfileFor(chatToolProvider(activeChat.toolType)).goals, "set")) {
        next.push({
          id: "action-set-goal",
          title: "Set goal…",
          hint: "The agent keeps working across turns until the goal is met",
          group: "Actions",
          run: () => { void setChatGoalFromPalette(activeChat, runtimePinRef.current); },
        });
      }
    }

    if (!hasActiveProject) {
      return next.filter(
        (command) =>
          command.id === "project-browse" ||
          command.id === "project-create" ||
          command.id === "project-clone" ||
          command.id === "project-remote" ||
          command.id === "go-project" ||
          command.id === "help-whats-new" ||
          command.id === "help-ade-tips" ||
          command.id === "help-show-around" ||
          command.id === "ping" ||
          command.id.startsWith("dev-"),
      );
    }

    return next;
  }, [
    cloudEnabled,
    open,
    activeSessionTarget,
    hasActiveProject,
    lanes,
    navigate,
    projectBinding,
    project?.rootPath,
    selectLane,
    selectedLaneId,
    selectedLane,
    selectedLanePr,
    setWorkViewState,
    startProjectBrowse,
    startProjectClone,
    startProjectCreate,
    startProjectRemote,
    workToolContext,
  ]);

  const parsedWorkQuery = useMemo(() => parseWorkSearchQuery(q), [q]);

  const filtered = useMemo(() => {
    if (parsedWorkQuery.terms.length === 0) return commands;
    return commands.filter((command) => {
      const searchable = [
        command.title,
        command.hint ?? "",
        ...(command.keywords ?? []),
      ]
        .join(" ")
        .toLowerCase();
      // The word "ade" also matches as "daex": people still type the old name.
      return parsedWorkQuery.terms.every((term) => brandSearchQueries(term).some((variant) => searchable.includes(variant)));
    });
  }, [commands, parsedWorkQuery.terms]);

  const isFocusedChat = Boolean(
    activeSessionTarget && isChatToolType(activeSessionTarget.toolType),
  );
  const suggestedCommands = usePaletteSuggestions({
    open,
    defaultMode: mode === "default",
    q,
    commands,
    filtered,
    terms: parsedWorkQuery.terms,
    hasWorkFilters: parsedWorkQuery.filterTokens.length > 0 || parsedWorkQuery.tracked !== null,
    pathname: location.pathname,
    selectedLaneId: selectedLane?.id ?? null,
    selectedLaneName: selectedLane?.name,
    isFocusedChat,
    focusedChatId: activeSessionTarget?.id,
    runtimePinKey,
    runtimePinRef,
    normalFlatCountRef,
    setSelectedIdx,
  });

  const grouped = useMemo(() => {
    const groups: { label: string; items: Command[] }[] = [];
    const seen = new Map<string, number>();
    for (const command of filtered) {
      const label = command.group ?? "Other";
      if (seen.has(label)) {
        groups[seen.get(label)!]!.items.push(command);
      } else {
        seen.set(label, groups.length);
        groups.push({ label, items: [command] });
      }
    }
    return groups;
  }, [filtered]);
  // The order the command rows render in. `grouped` can differ from `filtered`:
  // a command pushed after the others but filed under an earlier group (e.g.
  // "Restart agent session" under Actions) renders with that group. The keyboard
  // index must resolve against this order, not `filtered`.
  const renderedCommands = useMemo(
    () => grouped.flatMap((group) => group.items),
    [grouped],
  );

  const trimmedQuery = q.trim();
  const entityQuery = parsedWorkQuery.backendQuery.trim();

  // "Find "…" in this chat" and the hand-off of the typed words to a chat opened
  // from a palette hit both come from chatFindPalette.ts.
  const chatFindWords = useMemo(
    () => parsedWorkQuery.terms.join(" "),
    [parsedWorkQuery.terms],
  );
  const {
    command: chatFindCommand,
    keepFocusOnCloseRef,
    handOffChatFind,
  } = useChatFindPaletteCommand({ open, inDefaultMode: mode === "default", words: chatFindWords });
  const canEntitySearch =
    open &&
    mode === "default" &&
    hasActiveProject &&
    parsedWorkQuery.backendQueries.some((candidate) => candidate.length > 0);

  // Built once per session/lane list, not per keystroke — the palette can be
  // opened against hundreds of sessions and the lowercasing is the expensive
  // half of the match.
  const threadIndex = useThreadIndex(
    threadSessions,
    lanes,
    foreignMachines,
    activeMachine,
  );
  const threadSessionsForFiling = useMemo(
    () => threadIndex.map((entry) => entry.session),
    [threadIndex],
  );
  const [filingEpoch, setFilingEpoch] = useState(0);
  const filingNowMs = useMemo(() => {
    // The epoch is a deadline tick; reading it makes this clock refresh when a
    // snooze expires even if the indexed session objects retain their identity.
    void filingEpoch;
    return Date.now();
  }, [filingEpoch]);
  useEffect(() => {
    if (!open || mode !== "default") return undefined;
    const deadlineMs = nextSnoozeDeadlineMs(threadSessionsForFiling);
    if (deadlineMs == null) return undefined;
    const delay = Math.min(
      Math.max(deadlineMs - Date.now(), 250),
      PALETTE_SNOOZE_TICK_MAX_DELAY_MS,
    );
    const timer = window.setTimeout(() => setFilingEpoch((value) => value + 1), delay);
    return () => window.clearTimeout(timer);
  }, [filingEpoch, mode, open, threadSessionsForFiling]);
  const effectiveFilingBuckets = useMemo<ReadonlyMap<string, SessionFilingBucket>>(
    () => effectiveSessionFilingBuckets(threadSessionsForFiling, filingNowMs),
    [filingNowMs, threadSessionsForFiling],
  );
  const threadMatches = useMemo(
    () =>
      open && mode === "default"
        ? rankThreads(threadIndex, trimmedQuery, effectiveFilingBuckets)
        : [],
    [effectiveFilingBuckets, mode, open, threadIndex, trimmedQuery],
  );

  const workFacetOptions = useMemo<
    Record<WorkSearchFilterKey, string[]>
  >(() => {
    const values: Record<WorkSearchFilterKey, Set<string>> = {
      lane: new Set(),
      provider: new Set(),
      status: new Set(),
      type: new Set(),
      machine: new Set(),
    };
    for (const entry of threadIndex) {
      if (entry.laneName) values.lane.add(entry.laneName);
      if (entry.provider) values.provider.add(entry.provider);
      const filingBucket = effectiveFilingBuckets.get(entry.session.id);
      if (filingBucket) values.status.add(filingBucket);
      values.type.add(
        isChatToolType(entry.session.toolType) ? "chat" : "terminal",
      );
      if (entry.machineName) values.machine.add(entry.machineName);
    }
    const options: Record<WorkSearchFilterKey, string[]> = {
      lane: [],
      provider: [],
      status: [],
      type: [],
      machine: [],
    };
    for (const key of WORK_SEARCH_FILTER_KEYS) {
      options[key] = [...values[key]].sort((a, b) => a.localeCompare(b));
    }
    return options;
  }, [effectiveFilingBuckets, threadIndex]);

  const {
    loading: searchLoading,
    sessionResults,
    sections: entitySections,
    flatEntities,
    expandedKinds,
    toggleExpandKind,
  } = useUniversalSearch(q, canEntitySearch, open && hasActiveProject);

  const workResults = useMemo(
    () =>
      buildWorkResults({
        parsedWorkQuery,
        sessionResults,
        threadIndex,
        threadMatches,
        effectiveFilingBuckets,
      }),
    [effectiveFilingBuckets, parsedWorkQuery, sessionResults, threadIndex, threadMatches],
  );

  const visibleWorkResults = useMemo(
    () => workResults.slice(0, THREAD_RESULT_LIMIT),
    [workResults],
  );

  // `buildPaletteSections` is the ONE statement of palette order: the rendered
  // nodes and the flat keyboard index are both produced by walking the array it
  // returns, so ↓↓↵ always runs the row you are looking at.
  const commandsLead = commandsLeadPaletteResults(
    q,
    filtered.map((command) => command.title),
  );
  const chatFindOffered = chatFindCommand != null;
  const paletteSections = useMemo(
    () =>
      buildPaletteSections({
        suggestedCount: suggestedCommands.length,
        commandsLead,
        threadCount: visibleWorkResults.length,
        commandCount: filtered.length,
        entityCount: flatEntities.length,
        chatFindOffered,
      }),
    [
      chatFindOffered,
      commandsLead,
      filtered.length,
      flatEntities.length,
      suggestedCommands.length,
      visibleWorkResults.length,
    ],
  );
  const totalFlat = paletteSectionsTotal(paletteSections);
  normalFlatCountRef.current = totalFlat - suggestedCommands.length;

  const browseRows = useMemo<BrowseRow[]>(() => {
    if (!browseResult) return [];
    const rows: BrowseRow[] = [];
    if (browseResult.parentPath) {
      rows.push({
        id: `parent:${browseResult.parentPath}`,
        title: "Go up",
        hint: browseResult.parentPath,
        path: withTrailingSeparator(browseResult.parentPath),
        kind: "parent",
        isGitRepo: false,
      });
    }
    for (const entry of browseResult.entries) {
      rows.push({
        id: `dir:${entry.fullPath}`,
        title: entry.name,
        hint: entry.fullPath,
        path: withTrailingSeparator(entry.fullPath),
        kind: "directory",
        isGitRepo: entry.isGitRepo,
        worktreeOf: entry.worktreeOf,
      });
    }
    return rows;
  }, [browseResult]);

  const openableProjectRoot = browseResult?.openableProjectRoot ?? null;
  const isCurrentProjectTarget = Boolean(
    openableProjectRoot && activeBrowseRoot === openableProjectRoot,
  );
  const canOpenProject =
    Boolean(openableProjectRoot) && !isCurrentProjectTarget;
  const openProjectLabel = isCurrentProjectTarget ? "Already open" : "Open";

  const highlightedRow =
    browseSelectedIdx >= 0 ? (browseRows[browseSelectedIdx] ?? null) : null;
  const highlightedPath = useMemo(() => {
    if (highlightedRow && highlightedRow.kind === "directory") {
      return stripTrailingSeparator(highlightedRow.path);
    }
    if (openableProjectRoot) return openableProjectRoot;
    if (browseResult?.exactDirectoryPath)
      return browseResult.exactDirectoryPath;
    return null;
  }, [browseResult?.exactDirectoryPath, highlightedRow, openableProjectRoot]);

  const highlightedIsRepo =
    highlightedRow?.kind === "directory"
      ? highlightedRow.isGitRepo
      : Boolean(
          openableProjectRoot &&
          highlightedPath &&
          highlightedPath === openableProjectRoot,
        );

  const detailTarget = highlightedPath;
  const openTarget =
    highlightedIsRepo && highlightedRow?.kind === "directory" && highlightedPath
      ? highlightedPath
      : openableProjectRoot;
  const openTargetLabel = openTarget ? pathLabel(openTarget) : null;
  const canOpenHighlighted =
    Boolean(openTarget) && openTarget !== activeBrowseRoot;
  const openShortcutLabel = `${isMacPlatform() ? "⌘" : `${modifierKeyLabel}+`}↵`;

  // Restore the per-location last path whenever browsing begins or the active
  // location changes. `startProjectBrowse` already seeds the path for the
  // initial location; this guards against later switches (e.g., via the
  // location chooser) leaking the previous machine's path into the new one.
  const browseLocationKey = locationKeyFor(activeRemoteTargetId);
  useEffect(() => {
    if (!open || mode !== "project-browse") {
      browseLocationKeyRef.current = null;
      return;
    }
    if (browseLocationKeyRef.current === browseLocationKey) return;
    browseLocationKeyRef.current = browseLocationKey;
    const root = browseRootForLocation(activeProjectLocation);
    setBrowseInput(
      loadLastBrowsePath(browseLocationKey) ?? defaultBrowseInput(root),
    );
  }, [
    activeProjectLocation,
    browseLocationKey,
    browseRootForLocation,
    mode,
    open,
  ]);

  // Persist the typed/navigated path per location (debounced) so each machine
  // restores its own last path across restarts.
  useEffect(() => {
    if (!open || mode !== "project-browse") return;
    const locationKey = browseLocationKey;
    const value = browseInput;
    const timeout = globalThis.setTimeout(() => {
      if (value.trim().length === 0) return;
      saveLastBrowsePath(locationKey, value);
    }, 400);
    return () => {
      globalThis.clearTimeout(timeout);
    };
  }, [browseInput, browseLocationKey, mode, open]);

  useEffect(() => {
    if (!open || mode !== "project-browse") return;
    // A picked computer that disconnected keeps its last listing; the read
    // runs again for the same path once it connects again. A read still
    // waiting for its delay was cancelled, so nothing is scanning.
    if (placeDisconnected) {
      setBrowseLoading(false);
      return;
    }
    const requestId = ++browseRequestRef.current;
    setBrowseLoading(true);
    setBrowseError(null);
    const timeout = globalThis.setTimeout(() => {
      void Promise.resolve()
        .then(() =>
          browseDirectoriesForActiveLocation({
            partialPath: browseInput,
            cwd: activeBrowseRoot,
            limit: 200,
          }),
        )
        .then((result) => {
          if (browseRequestRef.current !== requestId) return;
          if (!result)
            throw new Error("Project browser did not return a result.");
          setBrowseResult(result);
          setBrowseSelectedIdx(
            result.openableProjectRoot
              ? -1
              : result.parentPath || result.entries.length > 0
                ? 0
                : -1,
          );
        })
        .catch((error) => {
          if (browseRequestRef.current !== requestId) return;
          setBrowseResult(null);
          setBrowseSelectedIdx(-1);
          setBrowseError(extractError(error));
        })
        .finally(() => {
          if (browseRequestRef.current !== requestId) return;
          setBrowseLoading(false);
        });
    }, PROJECT_BROWSER_BROWSE_DEBOUNCE_MS);
    return () => {
      globalThis.clearTimeout(timeout);
    };
  }, [
    activeBrowseRoot,
    browseDirectoriesForActiveLocation,
    browseInput,
    mode,
    open,
    placeDisconnected,
  ]);

  useEffect(() => {
    if (mode !== "default") return;
    if (totalFlat === 0) {
      if (selectedIdx !== 0) setSelectedIdx(0);
      return;
    }
    if (selectedIdx >= totalFlat) {
      setSelectedIdx(Math.max(0, totalFlat - 1));
    }
  }, [mode, selectedIdx, totalFlat]);

  useEffect(() => {
    if (!open || mode !== "project-browse") {
      return;
    }
    if (!detailTarget || !highlightedIsRepo) {
      setDetail(null);
      setDetailPath(detailTarget);
      setDetailLoading(false);
      return;
    }
    if (detail && detail.rootPath === detailTarget) {
      return;
    }
    const requestId = ++detailRequestRef.current;
    setDetailLoading(true);
    setDetailPath(detailTarget);
    const timeout = globalThis.setTimeout(() => {
      void Promise.resolve()
        .then(() => getProjectDetailForActiveLocation(detailTarget))
        .then((result) => {
          if (detailRequestRef.current !== requestId) return;
          setDetail(result);
        })
        .catch(() => {
          if (detailRequestRef.current !== requestId) return;
          setDetail(null);
        })
        .finally(() => {
          if (detailRequestRef.current !== requestId) return;
          setDetailLoading(false);
        });
    }, 140);
    return () => {
      globalThis.clearTimeout(timeout);
    };
  }, [
    detail,
    detailTarget,
    getProjectDetailForActiveLocation,
    highlightedIsRepo,
    mode,
    open,
  ]);

  // Resolve the project logo for the highlighted repo (local locations only —
  // there is no remote icon resolver, so remote previews keep the glyph). Cached
  // module-wide to avoid rescanning when the user re-highlights the same repo.
  const isLocalLocation = activeRemoteTargetId == null;
  useEffect(() => {
    if (!open || mode !== "project-browse") return;
    if (!isLocalLocation || !detailTarget || !highlightedIsRepo) {
      setDetailIcon(null);
      return;
    }
    const cached = cachedProjectIcon(detailTarget);
    if (cached) {
      setDetailIcon(cached);
      return;
    }
    let cancelled = false;
    setDetailIcon(null);
    void Promise.resolve()
      .then(() => window.ade.project.resolveIcon(detailTarget))
      .then((icon) => {
        if (cancelled) return;
        rememberProjectIcon(detailTarget, icon);
        setDetailIcon(icon);
      })
      .catch(() => {
        if (cancelled) return;
        setDetailIcon(null);
      });
    return () => {
      cancelled = true;
    };
  }, [detailTarget, highlightedIsRepo, isLocalLocation, mode, open]);

  useEffect(() => {
    if (mode !== "project-browse") return;
    if (browseRows.length === 0 && !openableProjectRoot) {
      if (browseSelectedIdx !== -1) setBrowseSelectedIdx(-1);
      return;
    }
    if (openableProjectRoot && browseSelectedIdx < -1) {
      setBrowseSelectedIdx(-1);
      return;
    }
    if (
      !openableProjectRoot &&
      browseSelectedIdx < 0 &&
      browseRows.length > 0
    ) {
      setBrowseSelectedIdx(0);
      return;
    }
    if (browseSelectedIdx >= browseRows.length) {
      setBrowseSelectedIdx(
        openableProjectRoot ? -1 : Math.max(0, browseRows.length - 1),
      );
    }
  }, [browseRows.length, browseSelectedIdx, mode, openableProjectRoot]);

  const scrollToSelected = useCallback((idx: number) => {
    if (!listRef.current || idx < 0) return;
    const items = listRef.current.querySelectorAll("[data-cmd-item]");
    const target = items[idx];
    if (
      target instanceof HTMLElement &&
      typeof target.scrollIntoView === "function"
    ) {
      target.scrollIntoView({ block: "nearest" });
    }
  }, []);

  useEffect(() => {
    if (mode === "default") {
      scrollToSelected(selectedIdx);
      return;
    }
    scrollToSelected(browseSelectedIdx);
  }, [browseSelectedIdx, mode, scrollToSelected, selectedIdx]);

  const runCommand = useCallback(
    (command: Command) => {
      void Promise.resolve(command.run())
        .then(() => {
          if (command.closeOnRun === false) return;
          onOpenChange(false);
        })
        .catch((error) => {
          console.error("Command palette command failed", error);
        });
    },
    [onOpenChange],
  );

  const handleThreadAction = useWorkSessionActions({
    navigate,
    onOpenChange,
    projectRoot: project?.rootPath ?? null,
    projectBinding,
    setWorkViewState,
  });

  const removeWorkFilter = useCallback(
    (
      token: ReturnType<typeof parseWorkSearchQuery>["filterTokens"][number],
    ) => {
      setQ((current) => removeWorkSearchFilterToken(current, token));
      setSelectedIdx(0);
    },
    [],
  );

  const addWorkFilter = useCallback(
    (key: WorkSearchFilterKey, value: string) => {
      setQ((current) => appendWorkSearchFilter(current, key, value));
      setFilterMenuKey(null);
      setSelectedIdx(0);
    },
    [],
  );

  const clearWorkFilters = useCallback(() => {
    setQ((current) => {
      let next = current;
      while (true) {
        const token = parseWorkSearchQuery(next).filterTokens[0];
        if (!token) return next;
        const updated = removeWorkSearchFilterToken(next, token);
        if (updated === next) return next;
        next = updated;
      }
    });
    setSelectedIdx(0);
  }, []);

  /**
   * Open a thread. Same two-step as the `chat`/`terminal` search results below:
   * the Work tab is keep-alive mounted, so the event focuses the session and
   * the navigate is only what switches the visible tab.
   */
  const activateThread = useCallback(
    (entry: ThreadIndexEntry) => {
      const { session, binding } = entry;
      // A foreign thread lives on another machine's project, so focusing it by
      // id alone would land on whatever session happens to share that id here —
      // or nothing. The binding rides along so Work can pin the call in place.
      // Session focus never rebinds the tab: Lanes/PRs/Files stay on this
      // dropdown. Local threads pass `undefined` and take the same focus path.
      window.dispatchEvent(
        new CustomEvent("ade:work:select-session", {
          detail: {
            sessionId: session.id,
            laneId: session.laneId || undefined,
            binding: binding ?? undefined,
          },
        }),
      );
      // Switch the visible tab either way — the Work tab is where a thread is
      // read, and the palette can be opened from anywhere. What differs is the
      // query string: a foreign thread's `sessionId`/`laneId` name rows in the
      // OTHER project, and `useWorkSessions`' URL-param effect resolves those
      // against the still-current project one tick from now, finds nothing, and
      // strips them — so the deeplink would be consumed and discarded. The
      // event's binding is the durable route; the listener pins and focuses
      // without switching the tab.
      navigate(
        binding
          ? "/work"
          : `/work?sessionId=${encodeURIComponent(session.id)}${
              session.laneId
                ? `&laneId=${encodeURIComponent(session.laneId)}`
                : ""
            }`,
      );
      onOpenChange(false);
    },
    [navigate, onOpenChange],
  );

  /** A thread row; one that matched on a message opens at that message, with find ready. */
  const activateThreadResult = useCallback(
    (entry: ThreadIndexEntry, contentHit: SearchResultItem | null) => {
      if (contentHit?.kind === "chat" && contentHit.sessionId === entry.session.id && !entry.binding) {
        anchorSessionHit(entry.session.id, contentHit.deepLink);
        handOffChatFind(entry.session.id);
      }
      activateThread(entry);
    },
    [activateThread, handOffChatFind],
  );

  const activateResult = useCallback(
    (item: SearchResultItem) => {
      switch (item.kind) {
        case "chat":
        case "terminal": {
          const sessionId = item.sessionId;
          if (!sessionId) break;
          // Message/chunk hits carry an anchor in their deep link (event seq
          // for chat, byte offset for terminal scrollback) — hand it off so
          // the session's content surface positions to the hit.
          anchorSessionHit(sessionId, item.deepLink);
          // The jump above lands on the hit; the find bar then walks the rest.
          if (item.kind === "chat") handOffChatFind(sessionId);
          // The Work tab stays mounted (keep-alive), so its select-session
          // listener focuses the target; the navigate switches the visible tab.
          window.dispatchEvent(
            new CustomEvent("ade:work:select-session", {
              detail: { sessionId, laneId: item.laneId ?? undefined },
            }),
          );
          navigate(
            `/work?sessionId=${encodeURIComponent(sessionId)}${
              item.laneId ? `&laneId=${encodeURIComponent(item.laneId)}` : ""
            }`,
          );
          break;
        }
        case "lane": {
          if (item.laneId) {
            navigate(
              `/lanes?laneId=${encodeURIComponent(item.laneId)}&focus=single`,
            );
          } else {
            navigate("/lanes");
          }
          break;
        }
        case "pr": {
          const prId = item.id.startsWith("pr:") ? item.id.slice(3) : item.id;
          navigate(`/prs?prId=${encodeURIComponent(prId)}`);
          break;
        }
        case "commit": {
          const parsed = item.deepLink ? parseDeeplink(item.deepLink) : null;
          const target =
            parsed?.ok && parsed.target.kind === "commit"
              ? parsed.target
              : null;
          const laneId = target?.laneId ?? item.laneId ?? null;
          if (laneId && target?.sha) {
            navigate(
              `/lanes?laneId=${encodeURIComponent(laneId)}&focus=single&commitSha=${encodeURIComponent(target.sha)}`,
            );
          } else if (item.laneId) {
            navigate(
              `/lanes?laneId=${encodeURIComponent(item.laneId)}&focus=single`,
            );
          } else {
            navigate("/lanes");
          }
          break;
        }
        case "branch": {
          if (item.laneId) {
            navigate(
              `/lanes?laneId=${encodeURIComponent(item.laneId)}&focus=single`,
            );
          } else {
            navigate("/lanes");
          }
          break;
        }
        case "file": {
          // The Files tab only opens absolute paths via its external-open param,
          // and result paths are repo-relative — resolve against the matched
          // lane's worktree when the search was lane-scoped, else the project
          // root. Content hits carry a line anchor the editor reveals on open.
          const relative = relativeFilePathForResult(item);
          const laneWorktree = item.laneId
            ? (lanes.find((lane) => lane.id === item.laneId)?.worktreePath ??
              null)
            : null;
          const root = laneWorktree ?? project?.rootPath ?? null;
          if (relative && root) {
            const separator = root.includes("\\") ? "\\" : "/";
            const absolute = `${root}${
              root.endsWith(separator) ? "" : separator
            }${relative.path}`;
            const line =
              relative.line && relative.line > 0
                ? `&line=${relative.line}`
                : "";
            navigate(
              `/files?externalPath=${encodeURIComponent(
                absolute,
              )}&externalOpen=${Date.now()}${line}`,
            );
          } else {
            navigate("/files");
          }
          break;
        }
        case "linear": {
          const identifier = item.id.startsWith("linear:")
            ? item.id.slice(7)
            : item.id;
          const ref = identifier ? linearIssueRef(identifier) : null;
          if (ref) {
            openIssueInSheet({ ref, source: "palette" });
          } else {
            navigate("/lanes");
          }
          break;
        }
        case "artifact": {
          navigate("/history");
          break;
        }
        default:
          break;
      }
      onOpenChange(false);
    },
    [handOffChatFind, lanes, navigate, onOpenChange, project?.rootPath],
  );

  const activateFlat = useCallback(
    (index: number) => {
      // Same walk the renderer does, so the offset resolved here is the offset
      // that produced the row on screen.
      const hit = paletteSectionAt(paletteSections, index);
      if (!hit) return;
      if (hit.section.key === "suggested") {
        const command = suggestedCommands[hit.offset];
        if (command) runCommand(command);
        return;
      }
      if (hit.section.key === "chatFind") {
        if (chatFindCommand) runCommand(chatFindCommand);
        return;
      }
      if (hit.section.key === "threads") {
        const result = visibleWorkResults[hit.offset];
        if (!result) return;
        if (result.type === "thread") activateThreadResult(result.match.entry, result.contentHit);
        else activateResult(result.item);
        return;
      }
      if (hit.section.key === "commands") {
        const command = renderedCommands[hit.offset];
        if (command) runCommand(command);
        return;
      }
      const entity = flatEntities[hit.offset];
      if (!entity) return;
      if (entity.type === "result") activateResult(entity.item);
      else toggleExpandKind(entity.kind);
    },
    [
      activateResult,
      activateThreadResult,
      chatFindCommand,
      flatEntities,
      paletteSections,
      renderedCommands,
      runCommand,
      suggestedCommands,
      toggleExpandKind,
      visibleWorkResults,
    ],
  );

  const activateBrowseRow = useCallback((row: BrowseRow) => {
    setBrowseError(null);
    setBrowseInput(row.path);
  }, []);

  const handleOpenProject = useCallback(
    async (targetPath: string | null | undefined) => {
      const nextTarget =
        typeof targetPath === "string" ? targetPath.trim() : "";
      if (!nextTarget) return;
      if (placeDisconnected) {
        setBrowseError(`${browseMachineName} is not connected. Open this folder once it connects again.`);
        return;
      }
      setBrowseError(null);
      setOpenProjectPending(true);
      try {
        // One tab per repo: the machine is a dimension of the tab, not a second
        // tab, so opening a project on another machine just rebinds this one.
        if (activeRemoteTargetId) {
          const remoteProject = await window.ade.remoteRuntime.addProject(
            activeRemoteTargetId,
            nextTarget,
          );
          await switchRemoteProject(
            activeRemoteTargetId,
            remoteProject.projectId,
          );
        } else {
          await switchProjectToPath(nextTarget);
        }
        onOpenChange(false);
      } catch (error) {
        setBrowseError(extractError(error));
      } finally {
        setOpenProjectPending(false);
      }
    },
    [
      activeRemoteTargetId,
      browseMachineName,
      onOpenChange,
      placeDisconnected,
      switchProjectToPath,
      switchRemoteProject,
    ],
  );

  const handleChooseInSystemPicker = useCallback(async () => {
    setBrowseError(null);
    setSystemPickerPending(true);
    try {
      const selected = await window.ade.project.chooseDirectory({
        title: "Open project",
        defaultPath:
          browseResult?.exactDirectoryPath ??
          browseResult?.directoryPath ??
          undefined,
      });
      if (!selected) return;
      await handleOpenProject(selected);
    } catch (error) {
      setBrowseError(extractError(error));
    } finally {
      setSystemPickerPending(false);
    }
  }, [
    browseResult?.directoryPath,
    browseResult?.exactDirectoryPath,
    handleOpenProject,
  ]);

  const handleDefaultKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if (event.key === "ArrowDown") {
        if (totalFlat === 0) return;
        event.preventDefault();
        setSelectedIdx((prev) => (prev + 1) % totalFlat);
        return;
      }
      if (event.key === "ArrowUp") {
        if (totalFlat === 0) return;
        event.preventDefault();
        setSelectedIdx((prev) => (prev - 1 + totalFlat) % totalFlat);
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        activateFlat(selectedIdx);
      }
    },
    [activateFlat, selectedIdx, totalFlat],
  );

  const handleBrowseKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if (event.key === "ArrowDown") {
        if (browseRows.length === 0) return;
        event.preventDefault();
        setBrowseSelectedIdx((prev) => {
          if (prev < 0) return 0;
          return (prev + 1) % browseRows.length;
        });
        return;
      }
      if (event.key === "ArrowUp") {
        if (browseRows.length === 0) return;
        event.preventDefault();
        setBrowseSelectedIdx((prev) => {
          if (prev < 0) return browseRows.length - 1;
          return (prev - 1 + browseRows.length) % browseRows.length;
        });
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        const isOpenShortcut = event.metaKey || event.ctrlKey;
        if (isOpenShortcut && openTarget) {
          void handleOpenProject(openTarget);
          return;
        }
        if (browseSelectedIdx >= 0) {
          const row = browseRows[browseSelectedIdx];
          if (row) activateBrowseRow(row);
          return;
        }
        if (canOpenProject) {
          void handleOpenProject(openableProjectRoot);
        }
      }
    },
    [
      activateBrowseRow,
      browseRows,
      browseSelectedIdx,
      canOpenProject,
      handleOpenProject,
      openTarget,
      openableProjectRoot,
    ],
  );

  const handleDragEnter = useCallback((event: React.DragEvent) => {
    if (!event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    dragCounterRef.current += 1;
    setIsDragging(true);
  }, []);

  const handleDragOver = useCallback((event: React.DragEvent) => {
    if (!event.dataTransfer?.types?.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }, []);

  const handleDragLeave = useCallback((event: React.DragEvent) => {
    if (!event.dataTransfer?.types?.includes("Files")) return;
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) setIsDragging(false);
  }, []);

  const handleDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault();
      dragCounterRef.current = 0;
      setIsDragging(false);
      const file = event.dataTransfer?.files?.[0];
      if (!file) return;
      const droppedPath = window.ade.project.getDroppedPath(file);
      if (!droppedPath) {
        setBrowseError("Could not read the dropped folder path.");
        return;
      }
      const nextBrowseInput = withTrailingSeparator(droppedPath);
      const requestId = ++browseRequestRef.current;
      setBrowseLoading(true);
      setBrowseError(null);
      void Promise.resolve()
        .then(() =>
          browseDirectoriesForActiveLocation({
            partialPath: nextBrowseInput,
            cwd: activeBrowseRoot,
            limit: 200,
          }),
        )
        .then((result) => {
          if (browseRequestRef.current !== requestId) return;
          if (!result)
            throw new Error("Project browser did not return a result.");
          const nextTarget =
            result.openableProjectRoot ??
            result.exactDirectoryPath ??
            result.directoryPath ??
            droppedPath;
          if (nextTarget) {
            void handleOpenProject(nextTarget);
            return;
          }
          setBrowseInput(nextBrowseInput);
        })
        .catch((error) => {
          if (browseRequestRef.current !== requestId) return;
          setBrowseError(extractError(error));
        })
        .finally(() => {
          if (browseRequestRef.current !== requestId) return;
          setBrowseLoading(false);
        });
    },
    [activeBrowseRoot, browseDirectoriesForActiveLocation, handleOpenProject],
  );

  const isBrowsing = mode === "project-browse";
  const isAddFlow =
    mode === "project-add" ||
    mode === "project-create" ||
    mode === "project-clone" ||
    mode === "project-remote" ||
    mode === "project-success";
  const isWideAddFlow = mode === "project-add" || mode === "project-clone" || mode === "project-remote";
  // Percentages, not vh/vw: the hosted client scales the UI with `body { zoom }`
  // (`webclient/adapter/misc.ts`), and viewport units ignore that zoom while
  // everything they size gets painted `zoom`x larger. At 110% a `86vh` cap is
  // really 95% of the screen, at 173% it is 148% — so the dialog outgrew the
  // viewport, `m-auto` centred the overflow off both edges, and `overflow-hidden`
  // left it unreachable. A percentage resolves against this fixed element's
  // containing block (the viewport, already in zoomed units) and caps correctly
  // at every zoom level. Desktop, which zooms natively, is unaffected either way.
  const resultHeightClass = isBrowsing
    ? "h-[620px] max-h-[86%]"
    : isAddFlow
      ? "max-h-[86%]"
      : "max-h-[400px]";
  const widthClass = isBrowsing
    ? "w-[1080px]"
    : isWideAddFlow
      ? "w-[820px]"
      : isAddFlow
        ? "w-[640px]"
        : "w-[680px]";
  const positionClass = isBrowsing
    ? "fixed inset-0 z-[130] m-auto"
    : isAddFlow
      ? "fixed inset-0 z-[130] m-auto h-fit"
      : "fixed left-1/2 top-[12%] z-[130] -translate-x-1/2";
  const inputPlaceholder = isBrowsing
    ? activeRemoteTargetId
      ? `Browse ${browseMachineName} by path…`
      : "Paste a path, type to filter, or drop a folder anywhere…"
    : "Search commands, projects, and threads…";

  const openCreatedOrClonedProject = useCallback(
    async (
      result: { rootPath: string; displayName: string; projectId?: string },
      location: ProjectLocation,
    ) => {
      writeStoredProjectRoute(
        location.kind === "remote" && result.projectId
          ? `remote:${location.targetId}:${result.projectId}`
          : `local:${result.rootPath}`,
        "/work",
      );
      try {
        if (location.kind === "remote" && result.projectId) {
          await switchRemoteProject(location.targetId, result.projectId);
        } else {
          await switchProjectToPath(result.rootPath);
        }
        navigate("/work");
        onOpenChange(false);
      } catch (error) {
        throw new Error(
          extractError(error) || "Failed to open the new project",
        );
      }
    },
    [navigate, onOpenChange, switchProjectToPath, switchRemoteProject],
  );

  // Opens the copy the Add project form names, bound to its machine. The form
  // closes the palette itself once no other copy still clones.
  const openProjectCopyHere = useCallback(
    async (target: CopyOpenTarget) => {
      writeStoredProjectRoute(
        target.kind === "remote"
          ? `remote:${target.targetId}:${target.projectId}`
          : `local:${target.rootPath}`,
        "/work",
      );
      await openProjectCopy(target);
      navigate("/work");
    },
    [navigate],
  );

  const handleProjectActionSuccess = useCallback(
    async (
      verb: "Created" | "Cloned",
      result: { rootPath: string; displayName: string; projectId?: string },
    ) => {
      if (verb === "Created") {
        await openCreatedOrClonedProject(result, activeProjectLocation);
        return;
      }
      setActionOutcome({
        verb,
        displayName: result.displayName,
        rootPath: result.rootPath,
        projectId: result.projectId,
        location: activeProjectLocation,
      });
      setMode("project-success");
    },
    [activeProjectLocation, openCreatedOrClonedProject],
  );

  const handleSuccessOpen = useCallback(async () => {
    if (!actionOutcome) {
      onOpenChange(false);
      return;
    }
    try {
      await openCreatedOrClonedProject(actionOutcome, actionOutcome.location);
    } catch (error) {
      setActionOutcome({
        ...actionOutcome,
        error: extractError(error) || "Failed to open the new project",
      });
    }
  }, [actionOutcome, onOpenChange, openCreatedOrClonedProject]);

  const handleSuccessStay = useCallback(() => {
    onOpenChange(false);
  }, [onOpenChange]);

  let addFlowTitle = "";
  switch (mode) {
    case "project-add":
      addFlowTitle = "Add a project";
      break;
    case "project-create":
      addFlowTitle = `Create a new project${activeRemoteTargetId ? ` on ${browseMachineName}` : ""}`;
      break;
    case "project-clone":
      addFlowTitle = "Add project";
      break;
    case "project-remote":
      addFlowTitle = "Connect to a machine";
      break;
    default:
      if (actionOutcome) addFlowTitle = `${actionOutcome.verb}!`;
  }

  const showAddFlowBack =
    mode === "project-create" ||
    mode === "project-clone" ||
    mode === "project-remote" ||
    mode === "project-success";

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild>
              <motion.div
                // The app's one dialog scrim (its tint and light blur; the fade
                // is this motion's). `blur-2xl` over the whole window read as a
                // different app taking over — and it is a full-window backdrop
                // filter per frame of the fade.
                style={{ ...DIALOG_SCRIM_STYLE, zIndex: Z_LAYERS.commandPalette }}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
              />
            </Dialog.Overlay>
            <Dialog.Content
              asChild
              onOpenAutoFocus={(event) => event.preventDefault()}
              onCloseAutoFocus={(event) => {
                if (!keepFocusOnCloseRef.current) return;
                keepFocusOnCloseRef.current = false;
                event.preventDefault();
              }}
            >
              <motion.div
                data-tour={isBrowsing ? "project.browser" : undefined}
                className={cn(
                  positionClass,
                  widthClass,
                  "max-w-[96%]",
                  resultHeightClass,
                  "overflow-hidden rounded-2xl",
                  "flex flex-col focus:outline-none",
                )}
                style={{
                  background:
                    "radial-gradient(120% 120% at 0% 0%, rgba(167,139,250,0.10), transparent 55%), " +
                    "radial-gradient(100% 100% at 100% 100%, rgba(82,56,175,0.10), transparent 60%), " +
                    "var(--color-popup-bg)",
                  border: "1px solid transparent",
                  backgroundClip: "padding-box",
                  boxShadow: isDragging
                    ? "0 48px 120px -36px rgba(0,0,0,0.88), 0 0 0 1px rgba(167,139,250,0.85), 0 24px 72px -28px rgba(167,139,250,0.55)"
                    : "0 36px 100px -28px rgba(0,0,0,0.88), 0 0 0 1px rgba(167,139,250,0.22), 0 18px 48px -24px rgba(167,139,250,0.28)",
                  transition: "box-shadow 160ms ease",
                }}
                variants={fadeScale}
                initial="initial"
                animate="animate"
                exit="exit"
                onDragEnter={
                  isBrowsing && !activeRemoteTargetId
                    ? handleDragEnter
                    : undefined
                }
                onDragOver={
                  isBrowsing && !activeRemoteTargetId
                    ? handleDragOver
                    : undefined
                }
                onDragLeave={
                  isBrowsing && !activeRemoteTargetId
                    ? handleDragLeave
                    : undefined
                }
                onDrop={
                  isBrowsing && !activeRemoteTargetId ? handleDrop : undefined
                }
              >
                {isBrowsing && (
                  <div
                    aria-hidden
                    className="pointer-events-none absolute inset-0 rounded-2xl"
                    style={{
                      padding: 1,
                      background:
                        "linear-gradient(135deg, rgba(167,139,250,0.55), rgba(167,139,250,0.08) 55%, rgba(167,139,250,0.45))",
                      mask: "linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0)",
                      WebkitMask:
                        "linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0)",
                      maskComposite: "exclude",
                      WebkitMaskComposite: "xor",
                    }}
                  />
                )}
                <Dialog.Title className="sr-only">
                  {mode === "project-browse"
                    ? "Project browser"
                    : isAddFlow
                      ? addFlowTitle
                      : "Command palette"}
                </Dialog.Title>
                <Dialog.Description className="sr-only">
                  {mode === "project-browse"
                    ? `Browse folders in ${BRAND.NAME} and open a Git repository without leaving the app.`
                    : isAddFlow
                      ? "Open, create, clone, or connect to a project."
                      : `Search ${BRAND.NAME} commands and jump to actions quickly.`}
                </Dialog.Description>

                {isAddFlow ? (
                  <div
                    className="relative flex items-center gap-3 border-b px-4 py-3"
                    style={{
                      background:
                        "color-mix(in srgb, var(--color-surface-recessed) 92%, rgba(167,139,250,0.08))",
                      borderColor:
                        "color-mix(in srgb, var(--color-accent) 14%, var(--color-border))",
                    }}
                  >
                    {showAddFlowBack ? (
                      <button
                        type="button"
                        onClick={() => {
                          setActionOutcome(null);
                          setMode("project-add");
                        }}
                        className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-transparent px-2 text-xs font-medium text-[var(--color-muted-fg)] transition-colors hover:border-[var(--color-border)] hover:bg-[var(--color-muted)] hover:text-[var(--color-fg)]"
                        aria-label="Back to chooser"
                      >
                        <ArrowLeft size={14} weight="regular" />
                        Back
                      </button>
                    ) : (
                      <span className="inline-flex h-8 w-8" aria-hidden />
                    )}
                    <h2 className="flex-1 truncate text-center text-sm font-semibold tracking-wide text-[var(--color-fg)]">
                      {addFlowTitle}
                    </h2>
                    <Dialog.Close asChild>
                      <button
                        type="button"
                        className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-transparent text-[var(--color-muted-fg)] transition-colors hover:border-[var(--color-border)] hover:bg-[var(--color-muted)] hover:text-[var(--color-fg)]"
                        aria-label="Close"
                      >
                        <X size={14} weight="bold" />
                      </button>
                    </Dialog.Close>
                  </div>
                ) : (
                  <div className="relative flex items-center gap-3 border-b border-[var(--color-border)] px-4">
                    <MagnifyingGlass
                      size={16}
                      weight="regular"
                      className="shrink-0 text-[var(--color-muted-fg)]"
                    />
                    <input
                      data-tour={
                        isBrowsing ? "project.browserInput" : undefined
                      }
                      value={isBrowsing ? browseInput : q}
                      onChange={(event) => {
                        if (isBrowsing) {
                          setBrowseInput(event.target.value);
                          setBrowseSelectedIdx(0);
                          return;
                        }
                        setQ(event.target.value);
                        setSelectedIdx(0);
                      }}
                      onKeyDown={
                        isBrowsing ? handleBrowseKeyDown : handleDefaultKeyDown
                      }
                      placeholder={inputPlaceholder}
                      className="ade-palette-search h-[52px] w-full border-0 bg-transparent text-[15px] text-[var(--color-fg)] shadow-none outline-none placeholder:text-[var(--color-muted-fg)] focus:border-transparent focus:shadow-none"
                      autoFocus
                    />
                    {!isBrowsing && searchLoading ? (
                      <CircleNotch
                        size={14}
                        weight="bold"
                        className="shrink-0 animate-spin text-[var(--color-muted-fg)]"
                      />
                    ) : null}
                    {!isBrowsing ? (
                      <WorkFilterBar
                        query={q}
                        parsed={parsedWorkQuery}
                        options={workFacetOptions}
                        filterMenuKey={filterMenuKey}
                        onMenuKeyChange={setFilterMenuKey}
                        onAdd={addWorkFilter}
                        onRemove={removeWorkFilter}
                        onClear={clearWorkFilters}
                      />
                    ) : null}
                  </div>
                )}

                {isAddFlow ? (
                  <div className="flex-1 overflow-auto p-6">
                    {mode === "project-add" ? (
                      // The first screen is the form: a repository and the
                      // computers to put a copy on. Opening a folder and a new
                      // empty project are the other ways, under it.
                      <AddProjectForm
                        onCancel={() => onOpenChange(false)}
                        onClose={() => onOpenChange(false)}
                        onOpenProject={openProjectCopyHere}
                        moreActions={isWebClientMode() ? null : (
                          <AddProjectMoreActions
                            places={addProjectPlaces}
                            placeKey={activeRemoteTargetId ?? LOCAL_PLACE_KEY}
                            onPlaceChange={(key) => {
                              const remote = remoteLocations.find((location) => location.kind === "remote" && location.targetId === key);
                              setSelectedProjectLocation(remote ?? null);
                            }}
                            onOpenFolder={startProjectBrowse}
                            onCreate={startProjectCreate}
                          />
                        )}
                      />
                    ) : mode === "project-create" ? (
                      <CreateProjectForm
                        machineName={
                          activeRemoteTargetId ? browseMachineName : undefined
                        }
                        unavailableReason={
                          placeDisconnected
                            ? `${browseMachineName} is not connected. Create waits until it connects again.`
                            : null
                        }
                        getDefaultParentDir={
                          activeRemoteTargetId
                            ? () =>
                                window.ade.remoteRuntime.getDefaultParentDir(
                                  activeRemoteTargetId,
                                )
                            : undefined
                        }
                        browseDirectories={
                          activeRemoteTargetId
                            ? (input) =>
                                window.ade.remoteRuntime.browseDirectories(
                                  activeRemoteTargetId,
                                  input,
                                )
                            : undefined
                        }
                        chooseDirectory={
                          activeRemoteTargetId ? null : undefined
                        }
                        createProject={
                          activeRemoteTargetId
                            ? (input) =>
                                window.ade.remoteRuntime.createProject(
                                  activeRemoteTargetId,
                                  input,
                                )
                            : undefined
                        }
                        onCancel={() => setMode("project-add")}
                        onCreated={(result) =>
                          handleProjectActionSuccess("Created", result)
                        }
                      />
                    ) : mode === "project-clone" ? (
                      <AddProjectForm
                        initialMachineIds={
                          selectedProjectLocation
                            ? [
                                activeProjectLocation.kind === "remote"
                                  ? activeProjectLocation.targetId
                                  : THIS_MACHINE_ID,
                              ]
                            : undefined
                        }
                        onCancel={() => setMode("project-add")}
                        onClose={() => onOpenChange(false)}
                        onOpenProject={openProjectCopyHere}
                      />
                    ) : mode === "project-remote" ? (
                      <RemoteTargetList />
                    ) : mode === "project-success" && actionOutcome ? (
                      <ProjectActionSuccess
                        verb={actionOutcome.verb}
                        displayName={actionOutcome.displayName}
                        rootPath={actionOutcome.rootPath}
                        error={actionOutcome.error}
                        onStay={handleSuccessStay}
                        onOpen={() => {
                          void handleSuccessOpen();
                        }}
                      />
                    ) : null}
                  </div>
                ) : isBrowsing ? (
                  <>
                    <div className="grid min-h-0 flex-1 grid-cols-[420px_minmax(0,1fr)]">
                      <div
                        className="min-h-0 overflow-auto"
                        style={{ borderRight: "1px solid var(--color-border)" }}
                      >
                        {browseLoading && !browseResult ? (
                          <div className="flex items-center gap-2 px-4 py-6 text-sm text-[var(--color-muted-fg)]">
                            <CircleNotch
                              size={14}
                              weight="bold"
                              className="animate-spin"
                            />
                            Scanning folders…
                          </div>
                        ) : browseRows.length === 0 ? (
                          <div className="px-4 py-6 text-sm text-[var(--color-muted-fg)]">
                            No folders here yet.
                          </div>
                        ) : (
                          <ul ref={listRef} className="py-2">
                            {browseRows.map((row, index) => {
                              const isSelected = index === browseSelectedIdx;
                              return (
                                <li key={row.id}>
                                  <div
                                    data-cmd-item
                                    className={cn(
                                      "mx-2 flex w-[calc(100%-1rem)] items-center gap-1.5 rounded-lg border px-1 py-0.5 text-left transition-all duration-150",
                                      isSelected
                                        ? "border-[var(--color-accent)] bg-[color-mix(in_srgb,var(--color-accent)_14%,transparent)] -translate-y-[0.5px]"
                                        : "border-transparent hover:border-[color-mix(in_srgb,var(--color-accent)_20%,var(--color-border))] hover:bg-[color-mix(in_srgb,var(--color-accent)_5%,transparent)]",
                                    )}
                                    style={
                                      isSelected
                                        ? {
                                            boxShadow:
                                              "0 8px 24px -14px rgba(167,139,250,0.55), 0 0 0 1px rgba(167,139,250,0.35) inset",
                                          }
                                        : undefined
                                    }
                                    onMouseEnter={() =>
                                      setBrowseSelectedIdx(index)
                                    }
                                  >
                                    <button
                                      type="button"
                                      className="flex min-w-0 flex-1 items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left"
                                      onClick={() => activateBrowseRow(row)}
                                    >
                                      <div className="flex min-w-0 items-center gap-2.5">
                                        {row.kind === "parent" ? (
                                          <ArrowRight
                                            size={14}
                                            weight="regular"
                                            className="shrink-0 rotate-180 text-[var(--color-muted-fg)]"
                                          />
                                        ) : row.isGitRepo ? (
                                          <span
                                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md"
                                            style={{
                                              background:
                                                "linear-gradient(135deg, rgba(167,139,250,0.30), rgba(167,139,250,0.08))",
                                              boxShadow:
                                                "0 0 0 1px rgba(167,139,250,0.30) inset",
                                            }}
                                          >
                                            <LaneIcon
                                              size={12}
                                              weight="bold"
                                              className="text-[var(--color-accent)]"
                                            />
                                          </span>
                                        ) : (
                                          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--color-border)]">
                                            <Folder
                                              size={12}
                                              weight="regular"
                                              className="text-[var(--color-muted-fg)]"
                                            />
                                          </span>
                                        )}
                                        <div className="min-w-0">
                                          <div className="flex min-w-0 items-center gap-1.5">
                                            <span className="truncate text-sm font-medium text-[var(--color-fg)]">
                                              {row.title}
                                            </span>
                                            {row.worktreeOf ? (
                                              <WorktreeBadge
                                                worktreeOf={row.worktreeOf}
                                                compact
                                              />
                                            ) : null}
                                          </div>
                                          <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--color-muted-fg)]">
                                            {row.hint}
                                          </div>
                                        </div>
                                      </div>
                                      {!(
                                        row.kind === "directory" &&
                                        row.isGitRepo
                                      ) && (
                                        <ArrowRight
                                          size={13}
                                          weight="regular"
                                          className={cn(
                                            "shrink-0 transition-opacity",
                                            isSelected
                                              ? "opacity-100 text-[var(--color-accent)]"
                                              : "opacity-40 text-[var(--color-muted-fg)]",
                                          )}
                                        />
                                      )}
                                    </button>
                                    {row.kind === "directory" &&
                                    row.isGitRepo ? (
                                      <button
                                        type="button"
                                        aria-label={`Open ${row.title}`}
                                        className={cn(
                                          "inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2.5 text-xs font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-50",
                                          isSelected
                                            ? "border-transparent bg-[var(--color-accent)] text-[var(--color-accent-fg)] hover:brightness-110"
                                            : "border-[color-mix(in_srgb,var(--color-accent)_40%,var(--color-border))] bg-transparent text-[var(--color-accent)] hover:bg-[color-mix(in_srgb,var(--color-accent)_12%,transparent)]",
                                        )}
                                        disabled={openProjectPending || placeDisconnected}
                                        onClick={(event) => {
                                          event.stopPropagation();
                                          void handleOpenProject(
                                            stripTrailingSeparator(row.path),
                                          );
                                        }}
                                      >
                                        Open
                                      </button>
                                    ) : null}
                                  </div>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </div>

                      <BrowsePreview
                        detail={detail}
                        detailLoading={detailLoading}
                        detailPath={detailPath}
                        detailIcon={detailIcon}
                        highlightedPath={highlightedPath}
                        highlightedIsRepo={highlightedIsRepo}
                        browseResult={browseResult}
                        activeProjectPath={activeBrowseRoot}
                      />
                    </div>

                    {isDragging && (
                      <div
                        className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl"
                        style={{
                          background:
                            "radial-gradient(80% 60% at 50% 50%, rgba(167,139,250,0.22), rgba(13,11,24,0.75))",
                        }}
                      >
                        <div className="flex items-center gap-3 rounded-full border border-[var(--color-accent)] bg-[var(--color-popup-bg)]/90 px-5 py-2.5 text-sm font-medium text-[var(--color-fg)] shadow-lg">
                          <FolderOpen
                            size={18}
                            weight="fill"
                            className="text-[var(--color-accent)]"
                          />
                          Drop to open
                        </div>
                      </div>
                    )}

                    <div
                      className="flex items-center gap-3 border-t px-4 py-3"
                      style={{
                        background:
                          "linear-gradient(180deg, color-mix(in srgb, var(--color-surface-recessed) 92%, rgba(167,139,250,0.06)), var(--color-surface-recessed))",
                        borderColor:
                          "color-mix(in srgb, var(--color-accent) 12%, var(--color-border))",
                      }}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2 text-[11px] text-[var(--color-muted-fg)]">
                        {browseError ? (
                          <InlineErrorNotice
                            id="command-palette-browse"
                            message={browseError}
                            report={{ surface: "command_palette_browse", headline: "Couldn't open that folder" }}
                            onDismiss={() => setBrowseError(null)}
                          />
                        ) : placeDisconnected ? (
                          <span>{browseMachineName} is not connected. Open waits until it connects again.</span>
                        ) : isCurrentProjectTarget ? (
                          <span>Already open.</span>
                        ) : (
                          <>
                            <kbd className="rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-0.5 font-mono text-[10px]">
                              ↑↓
                            </kbd>
                            <span>navigate</span>
                            <kbd className="ml-2 rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-0.5 font-mono text-[10px]">
                              ↵
                            </kbd>
                            <span>step in</span>
                            <kbd className="ml-2 rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-0.5 font-mono text-[10px]">
                              {openShortcutLabel}
                            </kbd>
                            <span>open project</span>
                          </>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        {!activeRemoteTargetId ? (
                          <button
                            type="button"
                            data-tour="project.browserSystemPicker"
                            className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-[var(--color-border)] bg-transparent px-3 text-xs font-medium text-[var(--color-muted-fg)] transition-colors hover:bg-[var(--color-muted)] hover:text-[var(--color-fg)] disabled:cursor-not-allowed disabled:opacity-50"
                            disabled={systemPickerPending || openProjectPending}
                            onClick={() => {
                              void handleChooseInSystemPicker();
                            }}
                          >
                            {systemPickerPending ? (
                              <CircleNotch
                                size={14}
                                weight="bold"
                                className="animate-spin"
                              />
                            ) : (
                              <FolderOpen size={14} weight="regular" />
                            )}
                            Choose folder…
                          </button>
                        ) : null}
                        <button
                          type="button"
                          data-tour="project.browserOpenButton"
                          className="inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-transparent bg-[var(--color-accent)] px-4 text-xs font-semibold text-[var(--color-accent-fg)] transition-all hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
                          style={{
                            boxShadow:
                              canOpenHighlighted && !openProjectPending
                                ? "0 10px 24px -12px rgba(167,139,250,0.8), 0 0 0 1px rgba(167,139,250,0.35)"
                                : undefined,
                          }}
                          disabled={
                            !canOpenHighlighted ||
                            openProjectPending ||
                            systemPickerPending ||
                            placeDisconnected
                          }
                          onClick={() => {
                            void handleOpenProject(openTarget);
                          }}
                        >
                          {openProjectPending ? (
                            <CircleNotch
                              size={14}
                              weight="bold"
                              className="animate-spin"
                            />
                          ) : (
                            <ArrowRight size={14} weight="bold" />
                          )}
                          {openTargetLabel
                            ? `${openProjectLabel} ${openTargetLabel}`
                            : openProjectLabel}
                        </button>
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex-1 overflow-auto">
                      {totalFlat === 0 ? (
                        trimmedQuery.length > 0 && searchLoading ? (
                          <div className="flex items-center gap-2 px-4 py-6 text-sm text-[var(--color-muted-fg)]">
                            <CircleNotch
                              size={14}
                              weight="bold"
                              className="animate-spin"
                            />
                            Searching…
                          </div>
                        ) : trimmedQuery.length > 0 ? (
                          <div className="px-4 py-6 text-sm text-[var(--color-muted-fg)]">
                            No matches — try kind:chat, lane:&lt;name&gt;,
                            since:7d, or &quot;exact phrase&quot;
                          </div>
                        ) : (
                          <div className="px-4 py-6 text-sm text-[var(--color-muted-fg)]">
                            No matches.
                          </div>
                        )
                      ) : (
                        <ul ref={listRef} className="py-2">
                          {(() => {
                            // Each builder is handed the flat index of its own
                            // first row and derives every row index from it, so
                            // nothing here depends on the order the builders
                            // happen to be declared in.
                            const buildThreadNodes = (startIndex: number) =>
                              visibleWorkResults.length > 0
                                ? [
                                    <li key="threads">
                                      <div className="px-4 py-1.5 text-[10px] font-mono font-semibold uppercase tracking-[0.16em] text-[var(--color-muted-fg)]">
                                        {trimmedQuery
                                          ? "Work results"
                                          : "Recent threads"}
                                      </div>
                                      <ul>
                                        {visibleWorkResults.map((result, rowIndex) => {
                                          const index = startIndex + rowIndex;
                                          if (result.type === "content") {
                                            return (
                                              <SearchResultRow
                                                key={result.item.id}
                                                item={result.item}
                                                query={entityQuery}
                                                index={index}
                                                isSelected={
                                                  index === selectedIdx
                                                }
                                                onHover={setSelectedIdx}
                                                onActivate={activateResult}
                                              />
                                            );
                                          }
                                          return (
                                            <ThreadResultRow
                                              key={
                                                result.match.entry.session.id
                                              }
                                              entry={result.match.entry}
                                              query={trimmedQuery}
                                              contentHit={result.contentHit}
                                              index={index}
                                              isSelected={index === selectedIdx}
                                              isCurrent={
                                                result.match.entry.session
                                                  .id === activeSessionId
                                              }
                                              projectName={
                                                project?.displayName ?? null
                                              }
                                              matchFields={
                                                result.match.matchFields
                                              }
                                              onHover={setSelectedIdx}
                                              onActivate={(entry) => activateThreadResult(entry, result.contentHit)}
                                              onAction={handleThreadAction}
                                            />
                                          );
                                        })}
                                        <ThreadOverflowNote
                                          shown={visibleWorkResults.length}
                                          total={workResults.length}
                                        />
                                      </ul>
                                    </li>,
                                  ]
                                : [];

                            const renderCommandGroups = (
                              groups: { label: string; items: Command[] }[],
                              startIndex: number,
                            ) => {
                              // A group's first flat index is the running sum
                              // of the command rows before it in this section.
                              let cursor = startIndex;
                              const groupStarts = groups.map((group) => {
                                const start = cursor;
                                cursor += group.items.length;
                                return start;
                              });
                              return groups.map((group, groupIndex) => (
                                <li key={group.label}>
                                  <div className="px-4 py-1.5 text-[10px] font-mono font-semibold uppercase tracking-[0.16em] text-[var(--color-muted-fg)]">
                                    {group.label}
                                  </div>
                                  <ul>
                                    {group.items.map((command, itemIndex) => {
                                      const index =
                                        (groupStarts[groupIndex] ?? startIndex) +
                                        itemIndex;
                                      const isSelected = index === selectedIdx;
                                      return (
                                        <li key={command.id}>
                                          <button
                                            type="button"
                                            data-cmd-item
                                            className={cn(
                                              "mx-2 flex w-[calc(100%-1rem)] items-center gap-3 rounded-lg border border-transparent px-2.5 py-2 text-left transition-colors",
                                              isSelected
                                                ? "bg-fg/[0.06]"
                                                : "hover:bg-fg/[0.04]",
                                            )}
                                            onMouseEnter={() =>
                                              setSelectedIdx(index)
                                            }
                                            onClick={() => runCommand(command)}
                                          >
                                            <CommandPaletteGlyph id={command.id} />
                                            <div className="min-w-0 flex-1">
                                              <div className="truncate text-sm font-medium text-[var(--color-fg)]">
                                                {command.title}
                                              </div>
                                              {command.hint ? (
                                                <div className="mt-0.5 truncate text-xs text-[var(--color-muted-fg)]">
                                                  {paletteCaption(command.hint)}
                                                </div>
                                              ) : null}
                                            </div>
                                            <div className="flex items-center gap-2">
                                              {command.shortcut ? (
                                                <span className="hidden rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-[10px] font-mono text-[var(--color-muted-fg)] sm:inline-flex">
                                                  {command.shortcut}
                                                </span>
                                              ) : null}
                                              <ArrowRight
                                                size={14}
                                                weight="regular"
                                                className="text-[var(--color-muted-fg)]"
                                              />
                                            </div>
                                          </button>
                                        </li>
                                      );
                                    })}
                                  </ul>
                                </li>
                              ));
                            };

                            const buildCommandNodes = (startIndex: number) =>
                              renderCommandGroups(grouped, startIndex);

                            const buildEntityNodes = (startIndex: number) => {
                              // A section claims one index per visible row plus
                              // one for its "show more" row — the same shape
                              // `flatEntities` is flattened into.
                              let cursor = startIndex;
                              const layout = entitySections.map((section) => {
                                const expanded = expandedKinds.has(
                                  section.kind,
                                );
                                const visible = expanded
                                  ? section.rows
                                  : section.rows.slice(
                                      0,
                                      ENTITY_SECTION_PREVIEW,
                                    );
                                const showMore =
                                  !expanded &&
                                  section.rows.length > ENTITY_SECTION_PREVIEW;
                                const start = cursor;
                                cursor += visible.length + (showMore ? 1 : 0);
                                return { section, visible, showMore, start };
                              });
                              return layout.map(
                                ({ section, visible, showMore, start }) => {
                                  const hiddenCount =
                                    section.total - ENTITY_SECTION_PREVIEW;
                                  return (
                                    <li key={`entity:${section.kind}`}>
                                      <div className="px-4 py-1.5 text-[10px] font-mono font-semibold uppercase tracking-[0.16em] text-[var(--color-muted-fg)]">
                                        {section.label}
                                      </div>
                                      <ul>
                                        {visible.map((item, rowIndex) => {
                                          const index = start + rowIndex;
                                          return (
                                            <SearchResultRow
                                              key={item.id}
                                              item={item}
                                              query={entityQuery}
                                              index={index}
                                              isSelected={index === selectedIdx}
                                              onHover={setSelectedIdx}
                                              onActivate={activateResult}
                                            />
                                          );
                                        })}
                                        {showMore ? (
                                          <ShowMoreRow
                                            key={`more:${section.kind}`}
                                            kind={section.kind}
                                            hiddenCount={hiddenCount}
                                            index={start + visible.length}
                                            isSelected={
                                              start + visible.length ===
                                              selectedIdx
                                            }
                                            onHover={setSelectedIdx}
                                            onToggle={toggleExpandKind}
                                          />
                                        ) : null}
                                      </ul>
                                    </li>
                                  );
                                },
                              );
                            };

                            // ONE ordering, walked once: `paletteSections` is
                            // the same array `activateFlat` resolves against.
                            return walkPaletteSections(
                              paletteSections,
                              (section, startIndex) => {
                                if (section.key === "suggested") {
                                  return renderCommandGroups(
                                    [{ label: "Suggested", items: suggestedCommands }],
                                    startIndex,
                                  );
                                }
                                if (section.key === "chatFind") {
                                  return chatFindCommand
                                    ? renderCommandGroups(
                                        [{ label: CHAT_FIND_PALETTE_GROUP, items: [chatFindCommand] }],
                                        startIndex,
                                      )
                                    : [];
                                }
                                if (section.key === "threads") {
                                  return buildThreadNodes(startIndex);
                                }
                                if (section.key === "commands") {
                                  return buildCommandNodes(startIndex);
                                }
                                return buildEntityNodes(startIndex);
                              },
                            ).flat();
                          })()}
                        </ul>
                      )}
                    </div>
                    <PaletteFooterHints />
                  </>
                )}
              </motion.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  );
}

/**
 * Persistent keyboard legend under the results. Deliberately quiet — hairline
 * separator, muted text, same `<kbd>` chip the project browser's footer and the
 * per-row shortcut chips already use, so the palette has exactly one key-cap
 * treatment.
 */
function PaletteFooterHints() {
  return (
    <div
      className="flex shrink-0 items-center gap-2 border-t px-4 py-2 text-[11px] text-[var(--color-muted-fg)]"
      style={{ borderColor: "var(--color-border)" }}
    >
      <kbd className="rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-0.5 font-mono text-[10px]">
        ↑↓
      </kbd>
      <span>Navigate</span>
      <kbd className="ml-2 rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-0.5 font-mono text-[10px]">
        ↵
      </kbd>
      <span>Select</span>
      <kbd className="ml-2 rounded border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-0.5 font-mono text-[10px]">
        Esc
      </kbd>
      <span>Close</span>
    </div>
  );
}

type BrowsePreviewProps = {
  detail: ProjectDetail | null;
  detailLoading: boolean;
  detailPath: string | null;
  detailIcon: ProjectIcon | null;
  highlightedPath: string | null;
  highlightedIsRepo: boolean;
  browseResult: ProjectBrowseResult | null;
  activeProjectPath: string | null;
};

function BrowsePreview({
  detail,
  detailLoading,
  detailPath,
  detailIcon,
  highlightedPath,
  highlightedIsRepo,
  browseResult,
  activeProjectPath,
}: BrowsePreviewProps) {
  const showingDetailForPath = detailPath === highlightedPath ? detail : null;
  const isLoading =
    detailLoading && detailPath === highlightedPath && !showingDetailForPath;

  if (!highlightedPath) {
    return (
      <div className="relative flex min-h-0 flex-1 items-center justify-center p-8">
        <div className="max-w-[300px] text-center text-sm text-[var(--color-muted-fg)]">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--color-border)] bg-[var(--color-surface)]/60">
            <Folder
              size={24}
              weight="regular"
              className="text-[var(--color-muted-fg)]"
            />
          </div>
          <p>Pick a folder to see its repo details, or drop one here.</p>
        </div>
      </div>
    );
  }

  const displayName = pathLabel(highlightedPath) || highlightedPath;
  const isActiveProject = activeProjectPath === highlightedPath;
  // Only trust the resolved icon when it's for the row we're showing — the
  // parent resets it to null when the highlight changes, so a stale icon can't
  // bleed across repos.
  const logoForPath =
    detailPath === highlightedPath ? (detailIcon?.dataUrl ?? null) : null;

  return (
    <div className="relative min-h-0 overflow-auto">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-48"
        style={{
          background:
            "radial-gradient(70% 100% at 20% 0%, rgba(167,139,250,0.16), transparent 70%)",
        }}
      />

      <div className="relative space-y-5 p-6">
        <div className="space-y-2">
          <div className="flex items-center gap-2.5">
            {highlightedIsRepo && logoForPath ? (
              <img
                src={logoForPath}
                alt=""
                className="h-8 w-8 shrink-0 rounded-lg object-cover"
                style={{ boxShadow: "0 0 0 1px rgba(167,139,250,0.25) inset" }}
              />
            ) : highlightedIsRepo ? (
              <span
                className="flex h-8 w-8 items-center justify-center rounded-lg"
                style={{
                  background:
                    "linear-gradient(135deg, rgba(167,139,250,0.35), rgba(167,139,250,0.10))",
                  boxShadow: "0 0 0 1px rgba(167,139,250,0.35) inset",
                }}
              >
                <LaneIcon
                  size={16}
                  weight="bold"
                  className="text-[var(--color-accent)]"
                />
              </span>
            ) : (
              <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--color-border)]">
                <Folder
                  size={16}
                  weight="regular"
                  className="text-[var(--color-muted-fg)]"
                />
              </span>
            )}
            <h2 className="truncate text-xl font-semibold text-[var(--color-fg)]">
              {displayName}
            </h2>
            {isActiveProject && (
              <span className="ml-auto rounded-full border border-[var(--color-accent)]/40 bg-[var(--color-accent)]/10 px-2 py-0.5 text-[10px] font-medium text-[var(--color-accent)]">
                Open now
              </span>
            )}
          </div>
          <div className="truncate font-mono text-[11px] text-[var(--color-muted-fg)]">
            {highlightedPath}
          </div>
          {showingDetailForPath?.worktreeOf ? (
            <div className="text-[11px] leading-relaxed text-[var(--color-muted-fg)]">
              Opening will offer to add it as a lane in{" "}
              {showingDetailForPath.worktreeOf.displayName}.
            </div>
          ) : null}
        </div>

        {isLoading ? (
          <PreviewSkeleton />
        ) : highlightedIsRepo && showingDetailForPath ? (
          <RepoDetailBlocks detail={showingDetailForPath} />
        ) : !highlightedIsRepo ? (
          <PlainDirectoryBlock
            browseResult={browseResult}
            highlightedPath={highlightedPath}
            detail={showingDetailForPath}
          />
        ) : null}
      </div>
    </div>
  );
}

function RepoDetailBlocks({ detail }: { detail: ProjectDetail }) {
  const lastCommitRelative = detail.lastCommit
    ? relativeFromNow(detail.lastCommit.isoDate)
    : null;
  const lastOpenedRelative = relativeFromNow(detail.lastOpenedAt);
  const dirtyTooltip = dirtyBreakdownTooltip(detail.dirtyBreakdown);

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {detail.worktreeOf && (
          <StatusChip
            icon={<TreeStructure size={11} weight="bold" />}
            tone="accent"
          >
            worktree of {detail.worktreeOf.displayName}
          </StatusChip>
        )}
        {detail.branchName && (
          <StatusChip
            icon={<BranchIcon size={11} weight="bold" />}
            tone="accent"
          >
            {detail.branchName}
          </StatusChip>
        )}
        {detail.aheadBehind &&
          (detail.aheadBehind.ahead > 0 || detail.aheadBehind.behind > 0) && (
            <StatusChip tone="muted">
              {detail.aheadBehind.ahead > 0
                ? `↑${detail.aheadBehind.ahead} `
                : ""}
              {detail.aheadBehind.behind > 0
                ? `↓${detail.aheadBehind.behind}`
                : ""}
            </StatusChip>
          )}
        {typeof detail.dirtyCount === "number" && detail.dirtyCount > 0 && (
          <StatusChip tone="warn" title={dirtyTooltip}>
            {detail.dirtyCount} changed
          </StatusChip>
        )}
        {typeof detail.dirtyCount === "number" &&
          detail.dirtyCount === 0 &&
          detail.branchName && <StatusChip tone="muted">clean</StatusChip>}
        {typeof detail.laneCount === "number" && detail.laneCount > 0 && (
          <StatusChip icon={<Stack size={11} weight="bold" />} tone="muted">
            {detail.laneCount} lane{detail.laneCount === 1 ? "" : "s"}
          </StatusChip>
        )}
        {lastOpenedRelative && (
          <StatusChip icon={<Clock size={11} weight="bold" />} tone="muted">
            opened {lastOpenedRelative}
          </StatusChip>
        )}
      </div>

      {detail.lastCommit && (
        <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)]/50 p-3">
          <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--color-muted-fg)]">
            Last commit
          </div>
          <div className="truncate text-sm text-[var(--color-fg)]">
            {detail.lastCommit.subject}
          </div>
          <div className="mt-1 flex items-center gap-2 text-[11px] text-[var(--color-muted-fg)]">
            <span className="font-mono">{detail.lastCommit.shortSha}</span>
            {lastCommitRelative && <span>· {lastCommitRelative}</span>}
          </div>
        </div>
      )}

      {detail.readmeExcerpt && (
        <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)]/50 p-4">
          <div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--color-muted-fg)]">
            Readme
          </div>
          <React.Suspense fallback={null}><ReadmeMarkdown content={detail.readmeExcerpt} /></React.Suspense>
        </div>
      )}

      {detail.languages.length > 0 && (
        <div className="space-y-2">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--color-muted-fg)]">
            Languages
          </div>
          <div className="flex items-center gap-2">
            {detail.languages.map((lang) => {
              const color =
                LANGUAGE_SWATCHES[lang.name] ?? "var(--color-accent)";
              return (
                <span
                  key={lang.name}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--color-border)] bg-[var(--color-surface)]/50 px-2.5 py-1 text-[11px] text-[var(--color-fg)]"
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: color }}
                  />
                  {lang.name}
                  <span className="text-[var(--color-muted-fg)]">
                    {Math.round(lang.fraction * 100)}%
                  </span>
                </span>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}

function PlainDirectoryBlock({
  browseResult,
  highlightedPath,
  detail,
}: {
  browseResult: ProjectBrowseResult | null;
  highlightedPath: string;
  detail: ProjectDetail | null;
}) {
  const subCount =
    detail?.subdirectoryCount ??
    (browseResult?.exactDirectoryPath === highlightedPath
      ? browseResult.entries.length
      : null);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <StatusChip tone="muted">Plain folder</StatusChip>
        {typeof subCount === "number" && (
          <StatusChip tone="muted">
            {subCount} subfolder{subCount === 1 ? "" : "s"}
          </StatusChip>
        )}
      </div>
      <p className="text-[13px] leading-relaxed text-[var(--color-muted-fg)]">
        No git repository here. Step into a subfolder, paste a path, or drop a
        folder to force-open.
      </p>
    </div>
  );
}

function PreviewSkeleton() {
  return (
    <div className="space-y-4" aria-hidden>
      <div className="flex gap-2">
        <div className="h-5 w-20 animate-pulse rounded-full bg-[var(--color-muted)]/60" />
        <div className="h-5 w-16 animate-pulse rounded-full bg-[var(--color-muted)]/50" />
        <div className="h-5 w-24 animate-pulse rounded-full bg-[var(--color-muted)]/40" />
      </div>
      <div className="h-24 animate-pulse rounded-xl bg-[var(--color-muted)]/40" />
      <div className="space-y-1.5">
        <div className="h-3 w-full animate-pulse rounded bg-[var(--color-muted)]/40" />
        <div className="h-3 w-5/6 animate-pulse rounded bg-[var(--color-muted)]/30" />
        <div className="h-3 w-4/6 animate-pulse rounded bg-[var(--color-muted)]/25" />
      </div>
    </div>
  );
}

function StatusChip({
  children,
  icon,
  tone,
  title,
}: {
  children: React.ReactNode;
  icon?: React.ReactNode;
  tone: "accent" | "muted" | "warn";
  title?: string;
}) {
  const toneStyle =
    tone === "accent"
      ? {
          background:
            "color-mix(in srgb, var(--color-accent) 14%, transparent)",
          borderColor:
            "color-mix(in srgb, var(--color-accent) 40%, var(--color-border))",
          color: "var(--color-accent)",
        }
      : tone === "warn"
        ? {
            background: "rgba(248, 113, 113, 0.12)",
            borderColor: "rgba(248, 113, 113, 0.45)",
            color: "#FCA5A5",
          }
        : {
            background: "var(--color-surface)",
            borderColor: "var(--color-border)",
            color: "var(--color-muted-fg)",
          };
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium"
      style={toneStyle}
      title={title}
    >
      {icon}
      {children}
    </span>
  );
}
