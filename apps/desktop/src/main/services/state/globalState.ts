import fs from "node:fs";
import path from "node:path";
import type {
  AppWelcomeVideoState,
  AutoUpdatePreferences,
  KeepAwakePreferences,
  OpenProjectBinding,
  PendingInstallHandoffStep,
  RecentProjectRemoteRef,
  RecentlyInstalledUpdate,
  UpdateInterruptedChat,
} from "../../../shared/types";
import type {
  BuiltInBrowserAgentAccessMode,
  BuiltInBrowserAgentChatGrant,
  BuiltInBrowserAgentLaneGrant,
  BuiltInBrowserSettingsPersisted,
} from "../../../shared/types/builtInBrowser";
import type { NotchSettings } from "../../../shared/notch";
import { adeCloudAccountProjectId, adeCloudBindingRoot, isAdeCloudTargetId } from "../../../shared/adeCloud/binding";
import { projectRefStateKey } from "../../../shared/projectIdentity";
import type { SavedWindowRepositoryTabs } from "../../../shared/windowRepositoryTabs";
import { sanitizePortableGitRemote } from "../../../shared/crossMachineHandoff";
import type { MainWindowState } from "./mainWindowState";
import { writeFileAtomic } from "./durableFile";

export type RecentProjectRemote = RecentProjectRemoteRef;

export type RecentProject = {
  rootPath: string;
  displayName: string;
  lastOpenedAt: string;
  /** Present iff this recent points at a project on a remote machine. */
  remote?: RecentProjectRemote;
  /** Pinned projects are kept above the recency order and never auto-evicted. */
  pinned?: boolean;
};

/**
 * Stable identity for a recent project. Local projects are keyed by their
 * absolute root path (so a remote path string can never collide with a local
 * one); remote projects are keyed by their owning target + remote project id.
 *
 * Delegates to the shared definition so main, preload, and renderer cannot
 * drift — they previously each had their own copy of this format, which is how
 * the renderer ended up writing its lane cache under one key and reading it
 * back under another.
 */
export function recentProjectKey(
  proj: { rootPath: string; remote?: RecentProjectRemote },
): string {
  return projectRefStateKey(proj);
}

export type UpdateWorkspaceState = {
  localRoots: string[];
  activeLocalRoot?: string | null;
};

export type PendingInstallUpdate = {
  fromVersion: string;
  targetVersion: string;
  releaseNotesUrl: string | null;
  requestedAt: string;
  /** "Update & restart" was pressed on another machine (see `remoteUpdateInstall`). */
  requestedRemotely?: boolean;
  /**
   * The install ran because the person quit ADE with automatic install on. The
   * launch that lands it restarts the background service on the new build
   * with no window, then closes again (see `installOnQuit.ts`).
   */
  closeAfterInstall?: boolean;
  /**
   * Chats ADE armed a "continue" row for before this install, when the user
   * asked for it. Written by the quit that installs and read by the launch that
   * lands it, so the post-update notice can name what came back.
   *
   * Lives inside `pendingInstallUpdate` on purpose: an install that fails or is
   * declined clears the whole pending record, so a resume list can never drift
   * onto a later, unrelated update.
   */
  resumedChats?: UpdateInterruptedChat[];
  /**
   * How far the quit that installs got, so a launch that finds the install did
   * not land can say where it stopped: `quit_started` (the updater was asked to
   * quit), `native_staged` (macOS Squirrel staged the new bundle), or
   * `quit_escalated_<reason>` (ADE force-quit a quit that would not finish).
   * Fixed values only, never a path.
   */
  handoffStep?: PendingInstallHandoffStep;
};

// Consecutive installs of the same version that quit without landing. The
// archive was already checksum-verified before it went "ready", so the first
// failure keeps it and a retry skips re-downloading; a repeat says the archive
// itself is suspect and earns a clean slate.
export type FailedInstallAttempts = {
  targetVersion: string;
  count: number;
  lastFailedAt: string;
};

/**
 * Records that startup has already settled Terminal access to the `ade`
 * command on this machine, so it is never attempted a second time. Removing the
 * binary or the shell PATH line afterwards is a deliberate act, and this marker
 * is what stops the next launch from silently undoing it.
 */
export type AdeCliAutoInstall = {
  completedAt: string;
  /** `installed` = ADE placed it; `already-available` = another install owns it. */
  outcome: "installed" | "already-available";
  command: string;
  /** When the `daex` check, made from the install folder's files, found `daex` there or nothing of ours to add it beside. */
  daexAliasCheckedV2At?: string;
  /**
   * The app version whose launch last ran the installer (the first install, or
   * a run to add `daex`). The `daex` step runs it at most once per app
   * version, so an installer that fails, or writes no `daex`, is not re-run on
   * every launch; an update tries again.
   */
  daexAliasAttemptVersion?: string;
};

export type GlobalState = {
  lastProjectRoot?: string;
  /**
   * When this app last dropped every remote recent for a real sign-out; a
   * newer `machines-forgotten-at.json` means one happened while it was closed.
   */
  remoteRecentsForgottenAt?: number;
  lastRemoteProjectBinding?: Extract<OpenProjectBinding, { kind: "remote" }> & {
    updatedAt?: string;
  };
  recentProjects?: RecentProject[];
  pendingInstallUpdate?: PendingInstallUpdate;
  /**
   * An ADE account sign-in this app started and has not ended. Cleared when it
   * ends; one still here at launch was abandoned (the app quit while the
   * browser was open) and is reported once as such (`accountSignInAnalytics`).
   */
  pendingAccountSignIn?: { source: "browser" | "device_code"; startedAt: string };
  recentlyInstalledUpdate?: RecentlyInstalledUpdate;
  /**
   * Open local project tabs, written as they change. Read only on the launch
   * that just finished installing an update.
   */
  updateWorkspace?: UpdateWorkspaceState;
  /**
   * Set only by the update quit. The next launch reopens `updateWorkspace`
   * once, then clears this so a later ordinary launch stays on welcome.
   */
  restoreUpdateWorkspaceOnLaunch?: boolean;
  /**
   * The repository tabs of the window last in focus (S5, spec 5.1), by
   * repository and with the copy each showed. The next launch's first window
   * reopens them, also after an update. Older builds ignore it and keep
   * reading `lastProjectRoot`, `lastRemoteProjectBinding` and
   * `updateWorkspace`, which are still written.
   */
  lastRepositoryTabs?: SavedWindowRepositoryTabs;
  failedInstallAttempts?: FailedInstallAttempts;
  /**
   * The build "Go back" left because it could not start
   * (`startupRecovery.ts`). Ordinary update checks never offer that build
   * again; a newer one is offered as usual. Go back also turned automatic
   * install off (older builds read only that); `pausedAutomaticInstall` says
   * it was on, and the first build newer than `version` turns it back on and
   * drops this record.
   */
  wentBackFrom?: { version: string; toVersion: string; at: string; pausedAutomaticInstall?: boolean };
  autoUpdatePreferences?: AutoUpdatePreferences;
  /** Whether ADE may hold this machine awake while agents run. Default: never. */
  keepAwakePreferences?: KeepAwakePreferences;
  welcomeVideo?: AppWelcomeVideoState;
  /** Set once Terminal access to `ade` has been settled; see `AdeCliAutoInstall`. */
  adeCliAutoInstall?: AdeCliAutoInstall;
  /**
   * The user picked "Don't ask again" on Claude's resume-return dialog.
   *
   * Machine-wide and durable: the dialog asks whether to compact a session on
   * resume, and a person who has said no once should not be asked again by the
   * next chat. ADE stops declaring the `resume_return` dialog kind while this
   * is set, which is what makes the CLI stop emitting it.
   */
  claudeResumeReturnDismissed?: boolean;
  /**
   * False once the person ticked "Don't ask again" on the quit confirmation.
   * Absent means ask. Settings turns it back on. Never silences the warning
   * shown when quitting would stop running agents.
   */
  askBeforeQuit?: boolean;
  /**
   * "Agents can use the ADE browser" and the lanes and chats the user allowed.
   * Machine-wide because the browser's signed-in profile is one per install.
   * Absent: every agent may use it (the default).
   */
  builtInBrowserAgentAccess?: {
    enabled?: boolean;
    mode?: BuiltInBrowserAgentAccessMode;
    laneGrants?: BuiltInBrowserAgentLaneGrant[];
    chatGrants?: BuiltInBrowserAgentChatGrant[];
  };
  /** Machine-wide browser settings: tab limit, download folder, auto-grants. */
  builtInBrowserSettings?: BuiltInBrowserSettingsPersisted;
  /** Where the last ADE window sat; read through `parseMainWindowState`. */
  mainWindow?: MainWindowState;
  /**
   * The quick prompt's switch and key (`shared/quickPrompt.ts`). Per computer:
   * it is this machine's keyboard, and main registers the key at launch before
   * any window could tell it. Read through `sanitizeQuickPromptSettings`.
   */
  quickPrompt?: { enabled?: boolean; accelerator?: string | null };
  /** What the notch shows. Per computer: it is this Mac's screen. Read through `mergeNotchSettings`. */
  notch?: NotchSettings;
};

export function readGlobalState(filePath: string): GlobalState {
  try {
    return readGlobalStateForUpdate(filePath);
  } catch {
    return {};
  }
}

/**
 * `readGlobalState` for a read-modify-write: a missing file is `{}`, but an
 * unreadable or corrupt one throws, so the write cannot wipe what it held.
 */
export function readGlobalStateForUpdate(filePath: string): GlobalState {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const parsed = JSON.parse(raw) as GlobalState;
  return parsed && typeof parsed === "object" ? withHealedAdeCloudRecents(parsed) : {};
}

/**
 * An older build opened a DAEX Cloud tab under a doubled id, and its recent
 * kept the binding prefix in the project id (Home listed it as a broken
 * "remote:remote:__ade_cloud__:ap_…" row). It reads as the account project
 * it names; where that project is already listed, the first entry stays and
 * keeps a pin either had. The next write stores the healed list.
 */
function withHealedAdeCloudRecents(state: GlobalState): GlobalState {
  const recents = state.recentProjects;
  const prefixed = (entry: RecentProject) => entry.remote != null
    && isAdeCloudTargetId(entry.remote.targetId)
    && adeCloudAccountProjectId(entry.remote.projectId) !== entry.remote.projectId;
  if (!Array.isArray(recents) || !recents.some(prefixed)) return state;
  const healed: RecentProject[] = [];
  const indexByKey = new Map<string, number>();
  for (const entry of recents) {
    let next = entry;
    if (prefixed(entry) && entry.remote) {
      const projectId = adeCloudAccountProjectId(entry.remote.projectId);
      next = { ...entry, rootPath: adeCloudBindingRoot(projectId), remote: { ...entry.remote, projectId } };
    }
    const key = recentProjectKey(next);
    const at = indexByKey.get(key);
    if (at == null) {
      indexByKey.set(key, healed.length);
      healed.push(next);
    } else if (next.pinned && !healed[at]!.pinned) {
      healed[at] = { ...healed[at]!, pinned: true };
    }
  }
  return { ...state, recentProjects: healed };
}

export function writeGlobalState(filePath: string, state: GlobalState): void {
  try {
    const serialized = `${JSON.stringify(state, null, 2)}\n`;
    // The file already holds this state (the window restores the tabs it
    // saved): two fsyncs on the main process would change nothing on disk.
    try {
      if (fs.readFileSync(filePath, "utf8") === serialized) return;
    } catch {
      // Missing or unreadable: write it.
    }
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    // One atomic writer for the whole app: it keeps the replaced file's
    // permission bits (this hand-rolled save widened a 0o600 state file under
    // the process umask) and syncs the temp file and its directory.
    writeFileAtomic(filePath, serialized, { fsync: true });
  } catch {
    // Non-fatal; global state is a convenience.
  }
}

type UpsertRecentProjectOptions = {
  recordLastProject?: boolean;
  recordRecent?: boolean;
  preserveRecentOrder?: boolean;
};

// Recents are recency-ordered. We keep more than the visible window so a few
// pinned-but-stale projects don't crowd out fresh ones, and pinned entries are
// retained beyond the cap entirely (they are never auto-evicted).
const RECENT_PROJECT_CAP = 24;
const REMOTE_PROJECT_ICON_DATA_URL_MAX_BYTES = 128 * 1024;
const REMOTE_PROJECT_ICON_DATA_URL_RE = /^data:image\/[a-z0-9.+-]+;base64,/i;

// Global state should only store small, already-bounded project icon payloads.
// Callers with full-size remote icons should thumbnail before this boundary.
export function persistableRemoteProjectIconDataUrl(
  value: string | null | undefined,
): string | null {
  const dataUrl = typeof value === "string" ? value.trim() : "";
  if (!dataUrl || !REMOTE_PROJECT_ICON_DATA_URL_RE.test(dataUrl)) return null;
  return Buffer.byteLength(dataUrl, "utf8") <= REMOTE_PROJECT_ICON_DATA_URL_MAX_BYTES
    ? dataUrl
    : null;
}

export function withPersistableRemoteProjectIcon<T extends { iconDataUrl?: string | null }>(
  value: T,
): T {
  const next = { ...value };
  const iconDataUrl = persistableRemoteProjectIconDataUrl(value.iconDataUrl);
  if (iconDataUrl) {
    next.iconDataUrl = iconDataUrl;
  } else {
    delete next.iconDataUrl;
  }
  return next;
}

export function persistableRemoteProjectBinding<
  T extends Extract<OpenProjectBinding, { kind: "remote" }>,
>(value: T): T {
  const next = withPersistableRemoteProjectIcon(value);
  const gitOriginUrl = typeof value.gitOriginUrl === "string" && value.gitOriginUrl.trim()
    ? sanitizePortableGitRemote(value.gitOriginUrl)
    : null;
  if (gitOriginUrl) {
    next.gitOriginUrl = gitOriginUrl;
  } else {
    delete next.gitOriginUrl;
  }
  return next;
}

export function persistableRecentProjectRemote(
  remote: RecentProjectRemote,
): RecentProjectRemote {
  const iconDataUrl = persistableRemoteProjectIconDataUrl(remote.iconDataUrl);
  const gitOriginUrl = typeof remote.gitOriginUrl === "string" && remote.gitOriginUrl.trim()
    ? sanitizePortableGitRemote(remote.gitOriginUrl)
    : null;
  return {
    targetId: remote.targetId,
    projectId: remote.projectId,
    runtimeName: remote.runtimeName,
    hostname: remote.hostname,
    ...(remote.transport ? { transport: remote.transport } : {}),
    ...(gitOriginUrl ? { gitOriginUrl } : {}),
    ...(iconDataUrl ? { iconDataUrl } : {}),
  };
}

/** The recents entry for an open of `proj` at `now`, keeping its pin from `prev`. */
function recentProjectEntry(
  proj: { rootPath: string; displayName: string; remote?: RecentProjectRemote },
  prev: readonly RecentProject[],
  now: string,
): RecentProject {
  const key = recentProjectKey(proj);
  const existing = prev.find((p) => recentProjectKey(p) === key);
  const remote = proj.remote ? persistableRecentProjectRemote(proj.remote) : undefined;
  return {
    rootPath: proj.rootPath,
    displayName: proj.displayName,
    lastOpenedAt: now,
    ...(remote ? { remote } : {}),
    ...(existing?.pinned ? { pinned: true } : {}),
  };
}

export function upsertRecentProject(
  state: GlobalState,
  proj: { rootPath: string; displayName: string; remote?: RecentProjectRemote },
  options: UpsertRecentProjectOptions = {}
): GlobalState {
  const next: GlobalState = { ...state };
  const now = new Date().toISOString();
  if (options.recordLastProject ?? false) {
    next.lastProjectRoot = proj.rootPath;
  } else {
    delete next.lastProjectRoot;
  }
  if (options.recordRecent === false) {
    return next;
  }
  const prev = next.recentProjects ?? [];
  const key = recentProjectKey(proj);
  const nextEntry = recentProjectEntry(proj, prev, now);
  if (options.preserveRecentOrder === true) {
    const existingIndex = prev.findIndex((p) => recentProjectKey(p) === key);
    if (existingIndex >= 0 && existingIndex < RECENT_PROJECT_CAP) {
      const updated = prev.slice();
      updated[existingIndex] = nextEntry;
      next.recentProjects = updated;
      return next;
    }
  }
  const filtered = prev.filter((p) => recentProjectKey(p) !== key);
  const merged = [nextEntry, ...filtered];
  next.recentProjects = merged.filter((entry, index) => entry.pinned || index < RECENT_PROJECT_CAP);
  return next;
}

/**
 * Adds local projects to the recents in the given order, without evicting
 * anything, so first-run setup can never cause a project the user already had
 * listed (local or remote) to be dropped, now or later:
 * - When the list with the new projects still fits within the cap, the new
 *   projects go to the front.
 * - When it would not, they go after the projects already listed, so the
 *   positional trim of a later open (`upsertRecentProject`) drops the newest
 *   additions first and never the user's earlier projects. The list may exceed
 *   the cap until then.
 * A picked project that is already listed keeps its place in the overflow
 * case. Leaves `lastProjectRoot` alone.
 */
export function addRecentProjectsWithoutEviction(
  state: GlobalState,
  projects: ReadonlyArray<{ rootPath: string; displayName: string }>,
): GlobalState {
  if (projects.length === 0) return state;
  const prev = state.recentProjects ?? [];
  const now = new Date().toISOString();
  const added = new Map<string, RecentProject>();
  for (const proj of projects) {
    const key = recentProjectKey(proj);
    if (!added.has(key)) added.set(key, recentProjectEntry(proj, prev, now));
  }
  const kept = prev.filter((p) => !added.has(recentProjectKey(p)));
  if (kept.length + added.size <= RECENT_PROJECT_CAP) {
    return { ...state, recentProjects: [...added.values(), ...kept] };
  }
  const updatedInPlace = prev.map((p) => added.get(recentProjectKey(p)) ?? p);
  const prevKeys = new Set(prev.map(recentProjectKey));
  const appended = [...added].filter(([key]) => !prevKeys.has(key)).map(([, entry]) => entry);
  return { ...state, recentProjects: [...updatedInPlace, ...appended] };
}

export function setRecentProjectPinned(
  state: GlobalState,
  key: string,
  pinned: boolean,
): GlobalState {
  const prev = state.recentProjects ?? [];
  const nextProjects = prev.map((p) =>
    recentProjectKey(p) === key ? { ...p, pinned } : p,
  );
  return { ...state, recentProjects: nextProjects };
}

export function reorderRecentProjects(
  state: GlobalState,
  orderedKeys: string[]
): GlobalState {
  const prev = state.recentProjects ?? [];
  const byKey = new Map(prev.map((p) => [recentProjectKey(p), p]));
  const reordered: RecentProject[] = [];
  for (const key of orderedKeys) {
    const entry = byKey.get(key);
    if (entry) {
      reordered.push(entry);
      byKey.delete(key);
    }
  }
  // Append any entries not in the new order (shouldn't happen, but be safe).
  for (const entry of byKey.values()) {
    reordered.push(entry);
  }
  return { ...state, recentProjects: reordered };
}
