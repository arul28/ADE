import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Logger } from "../../../../desktop/src/main/services/logging/logger";
import { createRepeatedFailureGate } from "../../../../desktop/src/main/services/logging/repeatedFailure";
import { GOAL_BLOCKED_NOTICE_STATUS, GOAL_REACHED_NOTICE_STATUS } from "../../../../desktop/src/shared/chatGoals";
import type { AgentChatEventEnvelope, AgentChatSessionSummary } from "../../../../desktop/src/shared/types/chat";
import { approvalRequestKind, isQuestionKind } from "../../../../desktop/src/shared/pendingInputAnswers";
import { readPendingInputSubagent } from "../../../../desktop/src/shared/pendingInputRequest";
import {
  ATTENTION_CONTRACT_VERSION,
  DEFAULT_ATTENTION_PREFERENCES,
  sortAttentionItems,
  type AttentionItem,
  type AttentionPreferenceScope,
  type AttentionPreferences,
  type AttentionPresence,
  type AttentionSnapshot,
  type AttentionTombstone,
} from "../../../../desktop/src/shared/types/attention";
import { isTrackedAgentCliToolType, type PtyExitEvent, type TerminalSessionStatus, type TerminalToolType } from "../../../../desktop/src/shared/types/sessions";
import { canonicalSessionState } from "../../../../desktop/src/shared/sessionCanonicalState";
import type { PrNotificationKind } from "../../../../desktop/src/shared/types/prs";
import type {
  PushDeviceRegistration,
  PushDeliveryStatus,
  PushLiveActivityTokenReport,
  PushNotificationPrefs,
  PushQuietHours,
} from "../../../../desktop/src/shared/types/push";
import type { PushRegistrationStore, StoredUserMessage } from "./pushRegistrationStore";
import type {
  AccountNotificationResult,
  ActivityPublishResult,
  PushRelayAlertItem,
  PushRelayClient,
} from "./pushRelayClient";
import { stampCustomNotificationLinkOwner } from "../../../../desktop/src/shared/customNotificationLink";
import { PushRelayMachineRevokedError, PushRelayRequestError } from "./pushRelayClient";
import {
  activityPublishFingerprint,
  activityRosterFingerprint,
  withActivityFingerprints,
} from "./activityFingerprint";
import {
  ATTENTION_RECENT_TTL_MS,
  RUNNING_TTL_MS,
  attentionMachineRef,
  buildAttentionItems as projectAttentionItems,
  laneTitleLine,
  prNotificationCopy,
  providerDisplayName,
  runHasBackgroundWork,
  runSubject,
  userMessageItemId,
} from "./attentionItemBuilder";
import type {
  AccountMachineIdentity,
  ActivityRosterProject,
  AgentRunPhase,
  AgentRunState,
  PrLiveActivityState,
  PushPrNotification,
  RosterPhaseAnchor,
} from "./attentionItemBuilder";
import { deriveProjectId } from "../projects/projectRegistry";
import { BRAND } from "../../../../desktop/src/shared/brand";
import { createProjectSettingsKeyReader } from "./projectSettingsKey";

/** The subagent that raised a card, from the card's own request record. */
function approvalRequestSubagentName(event: { detail?: unknown }): string | null {
  const detail = event.detail && typeof event.detail === "object" ? event.detail as Record<string, unknown> : null;
  const request = detail?.request && typeof detail.request === "object" ? detail.request as Record<string, unknown> : null;
  return readPendingInputSubagent(request?.subagent)?.name ?? null;
}

/** The newest card a subagent still waits on: it keeps the run waiting past its parent's turn. */
function openSubagentCard(run: AgentRunState): { phase: "waiting_for_approval" | "waiting_for_input" } | undefined {
  return run.openCards ? [...run.openCards.values()].filter((card) => card.subagent).at(-1) : undefined;
}

/** One alert per open card; a card with no item id falls back to one per chat. */
function approvalAlertDedupeKey(sessionId: string, itemId: string | null | undefined): string {
  return itemId ? `alert:${sessionId}:approval:${itemId}` : `alert:${sessionId}:approval`;
}

/**
 * The Activity projection and its vocabulary live in `attentionItemBuilder.ts`.
 * Only `PushPrNotification` is re-exported here: `bootstrap.ts` names it off
 * this module because this is the package's public push surface. Everything
 * else in that vocabulary has no importer outside the builder, so it stays
 * where it is defined — import it from `./attentionItemBuilder` directly.
 */
export type { PushPrNotification } from "./attentionItemBuilder";

/**
 * Machine-level push identity/registration file. Also the key of the shared
 * publisher singleton — bootstrap (create) and the daemon shutdown path (peek)
 * must resolve the identical path or shutdown silently misses the instance.
 */
export function resolvePushRelayStateFile(secretsDir: string): string {
  return path.join(secretsDir, "push-relay.json");
}
/** UNNotificationCategory id iOS binds Approve/Deny actions to. */
export const APPROVAL_NOTIFICATION_CATEGORY = "ADE_APPROVAL";

/**
 * Does a tracked CLI exit code describe a user-chosen stop rather than a
 * failure? Derived, not re-invented: `ptyService.statusFromExit` maps 130
 * (SIGINT / Ctrl-C) and 143 (SIGTERM / the Stop button) to the `disposed`
 * terminal status, and `canonicalSessionState()` projects `disposed` to the
 * `stopped` phase — which `sessionStatusPresentation.ts` renders neutral,
 * explicitly not an alarm. This function asks the canonical module the same
 * question rather than pattern-matching exit codes at the notification layer.
 *
 * The exit-code → status step is the one bit that must be mirrored: it lives in
 * `apps/desktop/src/main/services/pty/ptyService.ts` (`statusFromExit`), which
 * is Electron-main code this package cannot import. Keep the two in lockstep.
 */
function isUserStoppedExit(exitCode: number | null | undefined): boolean {
  if (exitCode == null) return false;
  const status: TerminalSessionStatus = exitCode === 0
    ? "completed"
    : exitCode === 130 || exitCode === 143
      ? "disposed"
      : "failed";
  return canonicalSessionState({ status, exitCode }).phase === "stopped";
}

const WAITING_TTL_MS = 24 * 60 * 60 * 1000; // 24h for waiting_for_*
const PR_LIVE_ACTIVITY_TTL_MS = 45 * 60 * 1000; // keep recent PR status visible, then age it out
export const ACTIVITY_ROSTER_MAX_ITEMS_PER_MACHINE = 300;
export const ACTIVITY_ROSTER_MIN_ITEMS_PER_MACHINE = 100;

export const ACTIVITY_PUBLISH_PAGE_ITEMS = 48;
/**
 * Full-roster republish interval. Freshness is NOT its job any more — the 30 s
 * heartbeat carries the roster now (see `publishActivity`), so a machine's feed
 * no longer waits half an hour to stop lying. What is left is drift repair:
 * deltas are computed against in-process maps, so a write the relay dropped, a
 * cap it shrank, or a restart that lost the comparison baseline can leave the
 * relay holding rows this machine no longer publishes. Only a reconcile
 * tombstones those. Keep it long — a reconcile writes the whole roster, and
 * that write amplification is what the per-30 s content hash exists to avoid.
 */
export const ACTIVITY_RECONCILE_INTERVAL_MS = 30 * 60_000;
const ACTIVITY_ROSTER_CACHE_MS = 10_000;
const LEGACY_ATTENTION_PUBLISH_MAX_ITEMS = 64;
const DEFAULT_FLUSH_DEBOUNCE_MS = 2_000;
const DEFAULT_PROMPT_FLUSH_MS = 150;
const PUBLISH_RETRY_MS = 30_000;
/**
 * Sends of one alert before it is dropped. A phone the relay keeps failing
 * (a dead APNs token, a device APNs refuses) failed every 30 s retry for days,
 * and a notification ten minutes late is no longer news.
 */
const MAX_ALERT_DELIVERY_ATTEMPTS = 20;
/**
 * How long a run must have been terminal before trailing transcript activity is
 * allowed to move it back to `running`. Providers emit a little output after
 * their `done` bookend; without the window the row would flap done→working→done
 * on every completion, and each flip is a new phase entry for the alert
 * fingerprint (i.e. a notification).
 */
const TERMINAL_RESUME_GRACE_MS = 10_000;

/**
 * Chat events that describe the session rather than an agent at work: a
 * rename, a context reading, a suggestion. They never start a run and never
 * lift a finished one back to running, or a new chat with no turn (and a Done
 * chat that gets renamed) reads as working on every Activity surface.
 */
const SESSION_DESCRIPTION_EVENT_TYPES: ReadonlySet<string> = new Set([
  "session_meta_updated",
  "context_usage",
  "prompt_suggestion",
  "turn_diagnostics",
]);
/**
 * Chat events that report on a chat without its agent working: a notice
 * ("Session ready", a sign-in problem, a take-over note), a child's report
 * landing, an error outside a turn, a resolved message, a goal edit. They never
 * start a run and never lift a finished one back to running. A new chat whose
 * runtime warmed up, or a Done chat that gets a notice, is not working; a real
 * turn always sends `user_message` or `status: started` first.
 */
const CHAT_REPORT_EVENT_TYPES: ReadonlySet<string> = new Set([
  "system_notice",
  "error",
  "subagent_result",
  "subagent.completed",
  "completion_report",
  "user_message_resolution",
  "user_message_reaction",
  "assistant_message_reaction",
  "transcript_retraction",
  "conversation_reset",
  "interrupt_receipt",
  "queue_reordered",
  "queue_recovery",
  "cloud_status",
  "cloud_artifact",
  "model_handoff",
  "turn_diff_summary",
  "claude_goal_updated",
  "claude_goal_cleared",
  "codex_goal_updated",
  "codex_goal_cleared",
  "goal_updated",
  "goal_cleared",
  "codex_thread_deleted",
  "codex_moderation_metadata",
  "linear_issue",
  "github_issue",
  "jira_issue",
]);
/**
 * How often a live run re-reads its own session summary — its title and its
 * planning mode. Neither is announced on the chat event stream (a chat is
 * renamed out from under the publisher seconds after it is created, and the
 * desktop derives the interaction mode by reading summaries too), so the
 * publisher polls the same source, bounded so a busy machine cannot turn every
 * flush into a summary read per run.
 */
const CHAT_META_REFRESH_MS = 10_000;
const ATTENTION_HEARTBEAT_MS = 30_000;
/**
 * Heartbeat roster-rebuild backoff. The rebuild is a disk read across every
 * project, so a machine nobody is touching must not pay it every 30 s for the
 * rest of its uptime — "ADE is slow in the background" is a worse bug than the
 * feed rot this heartbeat fixes.
 *
 * The first `..._SETTLE_REBUILDS` unchanged rebuilds still happen at full
 * cadence: a machine that JUST went quiet is exactly when the feed has to land
 * on the truth. Past that the rebuild interval ramps one heartbeat at a time up
 * to `..._MAX_SKIPPED` skipped heartbeats, i.e. a rebuild every 4th heartbeat —
 * two minutes, the cap. Presence posts continue every 30 s regardless.
 *
 * Worst case for the case this whole fix targets (disk state changes with no
 * local activity event to schedule a flush): ~122 s — a 120 s rebuild interval
 * plus the 2 s flush debounce. That is ~59× inside the 2 h RUNNING_TTL_MS whose
 * expiry caused the original rot, and it only applies after a machine has been
 * unchanged for at least four consecutive heartbeats.
 */
const HEARTBEAT_ROSTER_SETTLE_REBUILDS = 4;
const HEARTBEAT_ROSTER_MAX_SKIPPED = 3;
const APNS_HEALTH_CACHE_MS = 24 * 60 * 60 * 1000;
/** How long an agent message stays in Activity when nobody opens it. */
const USER_MESSAGE_TTL_MS = 24 * 60 * 60 * 1000;
/**
 * Per-chat ceiling on agent messages in any rolling hour. The user asked to be
 * told about something, so a few is plenty; a looping agent stops here.
 */
export const USER_MESSAGES_PER_CHAT_PER_HOUR = 6;
/** Machine-wide ceiling, across every chat, in any rolling hour. */
export const USER_MESSAGES_PER_MACHINE_PER_HOUR = 30;
/**
 * Messages one machine keeps (newest first). The oldest leaves for good when a
 * newer one arrives past this, so it never comes back from behind a tombstone.
 */
const USER_MESSAGES_KEPT = 50;
/** The same words again inside this window are a repeat, not news. */
const USER_MESSAGE_REPEAT_WINDOW_MS = 10 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** What `sendChatMessage` did. `null` from it means the chat is not on this machine. */
export type ChatMessageSendResult =
  | {
    status: "sent";
    messageId: string;
    itemId: string;
    sessionId: string;
    chatTitle: string | null;
    /** False when this machine is signed out: the chat and this computer still show it, phones do not. */
    accountSignedIn: boolean;
  }
  | {
    status: "repeat";
    messageId: string;
    sessionId: string;
  }
  | {
    status: "rate_limited";
    sessionId: string;
    limit: number;
    scope: "chat" | "machine";
    retryAfterSeconds: number;
  };

/** The OSC 133-derived terminal state pushed by ptyService.onSessionRuntimeSignal. */
export type PushCliRuntimeSignal = {
  laneId: string;
  sessionId: string;
  runtimeState: string;
  /**
   * The CLI reported this state itself (Claude hooks, Codex OSC 7501), so
   * `idle` is a finished turn, not a guess from quiet output.
   */
  exactTurnState?: boolean;
  /**
   * The agents this CLI reported still running beside its turn (Claude's
   * SubagentStart / SubagentStop hooks), by agent id. Present only for a CLI
   * that reports them; an empty list means none are left.
   */
  backgroundAgentIds?: string[];
};

export type PushSessionAttentionRequest = {
  sessionId: string;
  kind: "chat" | "cli";
  title: string;
  message: string;
  laneId?: string | null;
  /**
   * Overrides the "<session> needs you" alert headline for asks whose subject
   * is the ask itself rather than the session — a browser login handoff pushes
   * "Sign in for me" with the reason as the body. The Work row still shows the
   * full `message`; this only changes the notification's two lines.
   */
  alertTitle?: string | null;
  alertBody?: string | null;
};

type PendingAlert = {
  sessionId: string | null;
  dedupeKey: string;
  /** Restricts a retry to phones whose prior delivery did not land. */
  targetDeviceIds?: string[];
  /** Rendered at flush time so run title/lane/agent reflect resolved metadata. */
  render: () => { title: string; body: string | null };
  deepLink?: string | null;
  threadId?: string | null;
  phase: "running" | "waiting" | "terminal";
  interruptionLevel?: "passive" | "active" | "time-sensitive" | null;
  /** Keeps same-copy lifecycle events publishable without disabling queue coalescing. */
  fingerprintSalt?: string | number | null;
  /** Approval item id — rides the payload so iOS can act without opening the app. */
  itemId?: string | null;
  /** UNNotificationCategory identifier binding actionable buttons on iOS. */
  category?: string | null;
  /**
   * No account Activity item carries this alert (it changes no run state), so
   * it is delivered even when the same flush published Activity.
   */
  standalone?: boolean;
  /** Already announced to this machine's desktop; copied onto phone retries. */
  desktopAnnounced?: boolean;
  /** Sends that did not land so far; see `MAX_ALERT_DELIVERY_ATTEMPTS`. */
  failedDeliveries?: number;
};

type PushAgentChatService = {
  subscribeToEvents: (cb: (event: AgentChatEventEnvelope) => void) => () => void;
  getSessionSummary: (sessionId: string) => Promise<AgentChatSessionSummary | null>;
  /** The chat's "Notified you" line; see `sendChatMessage`. */
  recordUserNotification?: (args: { sessionId: string; title: string; body?: string | null }) => void;
};

type PushPtyService = {
  onExit: (listener: (event: PtyExitEvent & { laneId: string }) => void) => () => void;
};

export type PushPublisherDeps = {
  logger: Logger;
  store: PushRegistrationStore;
  relayClient: PushRelayClient;
  /**
   * The name the user sees next to this machine in Activity. Accepts a getter
   * because the canonical source (`resolveDeviceDisplayName`) answers with the
   * `os.hostname()` fallback synchronously and swaps in the real macOS
   * ComputerName once an async `scutil` probe returns. A string captured at
   * construction would latch "Mac.lan" for the life of the brain.
   */
  machineName: string | (() => string);
  getAccountMachineIdentity?: () => AccountMachineIdentity | null;
  getAccountOwnerId?: () => string | null;
  activityRosterProvider?: {
    buildSnapshot(): Promise<ActivityRosterProject[]>;
  } | null;
  /** Test seams. */
  now?: () => number;
  flushDebounceMs?: number;
  promptFlushMs?: number;
};

/**
 * Per-project signal sources. In the multi-project daemon every opened project
 * attaches its own chat/pty/PR streams to the single machine-level publisher, so
 * the aggregate "agent-runs" Live Activity merges runs across all projects
 * instead of each project clobbering the phone's one shared activity.
 */
/**
 * What this machine's desktop app should pop a notification for, the moment it
 * happens. Read by `readDesktopAlertEvent` in the desktop's
 * `desktopAlertPresenter.ts`, which decides whether to show it.
 */
export type PushDesktopAlert = {
  itemId: string;
  kind: "needs_you" | "failed" | "goal" | "message";
  sessionId: string;
  title: string;
  body: string | null;
  at: string;
  accountMachineKey: string | null;
  /** This machine's push identity, which keys "mute this machine". */
  machineKey: string;
  /** The project (scope) the chat belongs to, which keys project settings. */
  projectId: string | null;
  /** The project's machine-independent id (`deriveProjectId(rootPath)`). */
  canonicalProjectId?: string | null;
  /** The key project notification settings use (`AttentionProjectRef.settingsKey`). */
  projectSettingsKey?: string | null;
  /**
   * The chat's project folder on this machine: a click on the notification
   * opens the chat in that project, whatever project the window shows.
   * Optional: an older desktop ignores it.
   */
  projectRoot?: string | null;
  /** The Activity alert this is, when published; fences the click's "seen". */
  alertFingerprint?: string | null;
};

export type PushPublisherSources = {
  agentChatService?: PushAgentChatService | null;
  /**
   * Announce a desktop alert on this scope's runtime event stream. Every
   * attached scope gets it; the desktop listens to one.
   */
  onDesktopAlert?: ((alert: PushDesktopAlert) => void) | null;
  ptyService?: PushPtyService | null;
  /** Injected bridge over prPollingService's `pr-notification` events. */
  subscribePrNotifications?: (cb: (event: PushPrNotification) => void) => () => void;
  /**
   * Session deletions for this scope. Deletion is the only way a chat leaves
   * the sidebar, so it must also be the moment Activity drops it: without this
   * the row lingers until an unrelated flush or the 30-minute reconcile — and
   * forever if the machine goes offline first, since only the owning machine
   * can tombstone its own rows.
   */
  subscribeSessionRemovals?: (cb: (sessionId: string) => void) => () => void;
  resolveLaneName?: (laneId: string) => string | null | undefined;
  projectName?: string;
  projectRoot?: string;
  /**
   * Resolves a tracked terminal session for CLI-run metadata. Returning a
   * record with a `chatSessionId` (a chat-attached shell) or null (unknown /
   * infra row) drops the run — the chat run already represents that work.
   */
  resolveCliSession?: (sessionId: string) => {
    title: string | null;
    toolType?: string | null;
    chatSessionId?: string | null;
    status?: string | null;
    runtimeState?: string | null;
    settledAt?: string | null;
    settleOverride?: "settled" | "active" | null;
  } | null;
};

const ACTIVE_PHASES: ReadonlySet<AgentRunPhase> = new Set<AgentRunPhase>([
  "starting",
  "running",
  "waiting_for_approval",
  "waiting_for_input",
]);

function isActivePhase(phase: AgentRunPhase): boolean {
  return ACTIVE_PHASES.has(phase);
}

function isTerminalPhase(phase: AgentRunPhase): boolean {
  return !isActivePhase(phase);
}

/** Parse "HH:MM" (24h) into minutes-since-midnight, or null when malformed. */
export function parseHhMm(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

function minutesInTimezone(nowMs: number, timezone: string): number | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(new Date(nowMs));
    const hourRaw = parts.find((part) => part.type === "hour")?.value;
    const minuteRaw = parts.find((part) => part.type === "minute")?.value;
    if (hourRaw == null || minuteRaw == null) return null;
    // Some ICU builds render midnight as "24"; normalize to 0.
    const hour = Number(hourRaw) % 24;
    const minute = Number(minuteRaw);
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
    return hour * 60 + minute;
  } catch {
    return null;
  }
}

/**
 * Whether `nowMs` falls inside the quiet-hours window, evaluated in the
 * window's own IANA timezone. Windows may span midnight (start > end).
 */
export function isWithinQuietHours(quietHours: PushQuietHours | null | undefined, nowMs: number): boolean {
  if (!quietHours) return false;
  const start = parseHhMm(quietHours.start ?? "");
  const end = parseHhMm(quietHours.end ?? "");
  if (start == null || end == null || start === end) return false;
  const nowMinutes = minutesInTimezone(nowMs, quietHours.timezone);
  if (nowMinutes == null) return false; // unknown timezone → don't suppress
  if (start < end) return nowMinutes >= start && nowMinutes < end;
  // Window spans midnight, e.g. 22:00 → 07:00.
  return nowMinutes >= start || nowMinutes < end;
}

/**
 * Server-side alert gate for a device: honors the master switch, per-session
 * mutes, and quiet hours. Live Activity delivery uses a separate, quiet-hours-
 * exempt gate (see `shouldDeliverLiveActivityForPrefs`).
 */
export function shouldDeliverAlertForPrefs(
  prefs: PushNotificationPrefs,
  sessionId: string | null,
  nowMs: number,
): boolean {
  if (!prefs.enabled) return false;
  if (sessionId && (prefs.mutedSessionIds ?? []).includes(sessionId)) return false;
  if (isWithinQuietHours(prefs.quietHours, nowMs)) return false;
  return true;
}

/**
 * Waiting runs are what the app icon badge counts — agents blocked on the
 * user, CLI sessions included. A CLI at its prompt does not count: its PTY
 * signal publishes that as `stale` (onCliRuntimeSignal). A CLI run is waiting
 * only when its hand is raised (handleSessionAttentionRequested): its own
 * report (a Claude permission hook, Codex's blocked state), an agent's `ade
 * chat ask`, or the screen check — the same asks a chat badges for.
 */
export function countAwaitingAttentionRuns(runs: AgentRunState[]): number {
  return runs.filter(
    (run) => run.phase === "waiting_for_approval" || run.phase === "waiting_for_input",
  ).length;
}

function readOutcomeCount(result: Record<string, unknown> | null | undefined, key: string): number {
  const value = Number(result?.[key]);
  return Number.isFinite(value) ? value : 0;
}

type RelayAlertOutcome = { deviceId: string; delivered: boolean; suppressed: boolean };

type AlertDeliveryAttempt = {
  alert: PendingAlert | null;
  deviceId: string;
  fingerprint: string | null;
};

/**
 * The relay's per-target `outcomes[]` entries filtered to alert items, keyed
 * by device. Null when the relay response has no outcomes array (legacy/mock
 * shape) — callers treat that as "no per-device verdicts", not "nothing landed".
 */
function readAlertOutcomes(result: Record<string, unknown> | null | undefined): RelayAlertOutcome[] | null {
  const raw = result?.outcomes;
  if (!Array.isArray(raw)) return null;
  return raw
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === "object"))
    .filter((entry) => entry.kind === "alert" && typeof entry.deviceId === "string")
    .map((entry) => ({
      deviceId: entry.deviceId as string,
      delivered: entry.delivered === true,
      suppressed: entry.suppressed === true,
    }));
}

function deviceScopedAlertDedupeKey(dedupeKey: string, deviceId: string): string {
  return `alert-device:${deviceId.length}:${deviceId}:${dedupeKey}`;
}

export function createPushPublisherService(deps: PushPublisherDeps) {
  const now = deps.now ?? (() => Date.now());
  const flushDebounceMs = deps.flushDebounceMs ?? DEFAULT_FLUSH_DEBOUNCE_MS;
  const promptFlushMs = deps.promptFlushMs ?? DEFAULT_PROMPT_FLUSH_MS;
  /**
   * Read per publish, never cached: see `PushPublisherDeps.machineName`. The
   * display name can change under a running brain (the async ComputerName
   * probe lands, or the user renames the Mac), and Activity is the surface
   * where a wrong machine name reads as a different machine entirely.
   */
  const machineName = (): string =>
    typeof deps.machineName === "function" ? deps.machineName() : deps.machineName;

  const runs = new Map<string, AgentRunState>();
  const recentRuns = new Map<string, AgentRunState>();
  const prActivities = new Map<string, PrLiveActivityState>();
  const rosterPhaseAnchors = new Map<string, RosterPhaseAnchor>();
  const lastMachineSnapshotItems = new Map<string, AttentionItem>();
  let lastMachineSnapshotAccountOwnerId: string | null | undefined;
  let pendingAlerts: PendingAlert[] = [];
  const lastAlertFingerprintByKey = new Map<string, Map<string, string>>();
  const lastPublishedFingerprintById = new Map<string, string>();
  const initialAccountOwnerId = deps.getAccountOwnerId?.()?.trim() || null;
  const persistedPublishedRevisions =
    deps.store.getLastPublishedActivityRevisions?.() ?? null;
  const lastPublishedRevisionById = new Map<string, number>(
    Object.entries(persistedPublishedRevisions?.revisions ?? {}),
  );
  /**
   * The Activity ids of messages the relay already holds. A restart's first
   * publish is a reconcile, and the relay treats a reconcile as authoritative:
   * it tombstones every row the roster omits, and a tombstone blocks that id's
   * revision for good (`message:` revisions are the send time, so they never
   * clear it). `relayAcceptsMessages` only becomes true after the relay
   * advertises the feature, so without this a restart would delete the
   * messages it had already delivered. A message that was never published is
   * absent here: it waits for the feature list instead.
   */
  const persistedMessageItemIds = new Set(
    Object.keys(persistedPublishedRevisions?.revisions ?? {})
      .filter((id) => id.startsWith("message:")),
  );
  const lastOverflowRevisionById = new Map<string, number>();
  /**
   * The alert identity each item last went out with, so a desktop alert can
   * name the exact alert it shows and a click on an old one cannot mark a
   * newer question seen. Overwritten per item, so bounded by the roster.
   */
  const lastAlertFingerprintById = new Map<string, string>();
  /** Agent messages still inside their lifetime, oldest first (durable). */
  const startupUserMessages = deps.store.listUserMessages?.();
  let userMessages: StoredUserMessage[] = startupUserMessages ?? [];
  /**
   * The store could not read its file at startup (it answers null), so
   * `userMessages` holds only what this process sent since. Until a read
   * works it is never persisted (that would replace the stored messages with
   * a smaller set) and Activity is not published (a reconcile from it would
   * tombstone delivered messages).
   */
  let userMessagesPending = startupUserMessages === null;
  /** Read the stored messages again if the startup read failed; true once they are known. */
  const hydrateUserMessages = (): boolean => {
    if (!userMessagesPending) return true;
    const persisted = deps.store.listUserMessages?.() ?? null;
    if (!persisted) return false;
    userMessagesPending = false;
    const persistedIds = new Set(persisted.map((message) => message.id));
    const sentMeanwhile = userMessages.filter((message) => !persistedIds.has(message.id));
    userMessages = [...persisted, ...sentMeanwhile].slice(-USER_MESSAGES_KEPT);
    if (sentMeanwhile.length > 0) deps.store.setUserMessages?.(userMessages);
    return true;
  };
  /**
   * Whether the relay said it accepts `message` items. Until it does they stay
   * out of publishes: an older relay rejects a whole publish carrying a kind it
   * does not know, which would freeze this machine's Activity for a day.
   */
  let relayAcceptsMessages = false;
  let activityProtocol = deps.store.getActivityProtocol?.() ?? null;
  let activityRosterProvider = deps.activityRosterProvider ?? null;
  let rosterCache: { at: number; projects: ActivityRosterProject[] } | null = null;
  let rosterEpoch = 0;
  let reconcilePending = true;
  let lastReconcileAt = 0;
  let lastActivityAccountOwnerId: string | null | undefined =
    persistedPublishedRevisions?.accountOwnerId ?? initialAccountOwnerId;
  /**
   * The store could not read its file at startup (it answers null), so the
   * maps above started empty. Read again before each publish until it can:
   * publishing from the empty start would persist a smaller revision map over
   * the larger one on disk, and let a reconcile tombstone delivered messages.
   */
  let persistedRevisionsPending =
    typeof deps.store.getLastPublishedActivityRevisions === "function" && persistedPublishedRevisions === null;
  const hydratePersistedRevisions = (): void => {
    if (!persistedRevisionsPending) return;
    const persisted = deps.store.getLastPublishedActivityRevisions?.() ?? null;
    if (!persisted) return;
    persistedRevisionsPending = false;
    // As if the startup read had worked: its account (a different current one
    // then resets below, as a switch does), then its revisions, never lowering
    // one this process already published.
    lastActivityAccountOwnerId = persisted.accountOwnerId ?? lastActivityAccountOwnerId;
    for (const [id, revision] of Object.entries(persisted.revisions)) {
      lastPublishedRevisionById.set(id, Math.max(revision, lastPublishedRevisionById.get(id) ?? 0));
      if (id.startsWith("message:")) persistedMessageItemIds.add(id);
    }
  };
  /**
   * Content hash of the last roster the relay accepted, or null when there
   * isn't one to compare against (nothing published yet, a failed publish, a
   * new account owner). Only the heartbeat reads it: it is what lets a
   * roster-carrying heartbeat cost a presence post when nothing moved. Item
   * deltas keep using the per-item map — this is a whole-roster shortcut, not a
   * replacement for it.
   */
  let lastRosterFingerprint: string | null = null;
  /**
   * Backoff state for the heartbeat's roster rebuild (see
   * `HEARTBEAT_ROSTER_SETTLE_REBUILDS`). `unchangedRosterRebuilds` is how
   * settled the machine looks; `heartbeatsSinceRosterRebuild` is how many
   * heartbeats have been served from presence alone since the last rebuild.
   * Both are reset by `resetRosterRebuildBackoff`, which must be called
   * everywhere `lastRosterFingerprint` is nulled — a backoff that outlived a
   * reset would keep skipping rebuilds against a baseline it no longer has,
   * which is the feed silently going blind again.
   */
  let unchangedRosterRebuilds = 0;
  let heartbeatsSinceRosterRebuild = 0;
  let activityRosterCap = ACTIVITY_ROSTER_MAX_ITEMS_PER_MACHINE;
  let lastLegacyAttentionFingerprint: string | null = null;
  let lastAttentionPublishedAt = 0;
  /**
   * Last app-icon badge count delivered per device (absent = never sent).
   * Per-device because a flush can legitimately exclude some devices (quiet
   * hours, alert-covered subsets) — a global scalar would mark their stale
   * badge as already-synced and skip them until the next count change.
   */
  const lastSentBadgeByDevice = new Map<string, number>();

  let flushTimer: NodeJS.Timeout | null = null;
  let prExpiryTimer: NodeJS.Timeout | null = null;
  let attentionHeartbeatTimer: NodeJS.Timeout | null = null;
  let flushFireAt = 0;
  let flushing = false;
  let scheduledFlushIncludesActivity = false;
  let finalAttentionSnapshotPending = false;
  let finalAttentionSnapshotQueued = false;
  let disposed = false;
  let warmed = false;
  /**
   * Terminal: the account owner removed this machine and the relay answers 403
   * `machine_revoked`. Seeded from the durable store so a brain restart does
   * not resume publishing at a machine the account has already let go.
   */
  const startupMachineRevoked = deps.store.isMachineRevoked?.();
  let machineRevoked = startupMachineRevoked === true;
  /** The startup read could not tell (null): read again before relying on it. */
  let machineRevokedPending = startupMachineRevoked === null;
  /**
   * The revocation gate. Reads the store again while the startup read is
   * unanswered, so a machine removed before an unreadable start is not
   * treated as still on the account once the file reads.
   */
  const isMachineRevoked = (): boolean => {
    if (machineRevokedPending) {
      const persisted = deps.store.isMachineRevoked?.() ?? null;
      if (persisted !== null) {
        machineRevokedPending = false;
        if (persisted) machineRevoked = true;
      }
    }
    return machineRevoked;
  };

  type AttachedScope = {
    agentChatService?: PushAgentChatService | null;
    onDesktopAlert?: ((alert: PushDesktopAlert) => void) | null;
    resolveLaneName?: (laneId: string) => string | null | undefined;
    resolveCliSession?: PushPublisherSources["resolveCliSession"];
    projectName: string;
    projectRoot: string | null;
    unsubscribes: Array<() => void>;
  };
  const scopes = new Map<string, AttachedScope>();

  let apnsConfiguredCache: { value: boolean | null; at: number } | null = null;

  const logWarn = (message: string, error: unknown): void => {
    deps.logger.warn(message, { error: error instanceof Error ? error.message : String(error) });
  };

  /** Counts one more failed send on each alert, and drops those out of attempts. */
  const retainRetriableAlerts = (alerts: PendingAlert[]): { kept: PendingAlert[]; dropped: number } => {
    const kept: PendingAlert[] = [];
    for (const alert of alerts) {
      const failedDeliveries = (alert.failedDeliveries ?? 0) + 1;
      if (failedDeliveries < MAX_ALERT_DELIVERY_ATTEMPTS) kept.push({ ...alert, failedDeliveries });
    }
    return { kept, dropped: alerts.length - kept.length };
  };

  /**
   * `push.publish_undelivered`: a warn when the failure is new or alerts were
   * given up, info for the same failure on its next retry.
   */
  const undeliveredFailures = createRepeatedFailureGate();
  const logUndelivered = (error: string, dropped: number): void => {
    const repeated = undeliveredFailures.repeated(error) && dropped === 0;
    deps.logger[repeated ? "info" : "warn"]("push.publish_undelivered", {
      error,
      ...(dropped > 0 ? { droppedAlerts: dropped } : {}),
    });
  };

  const persistLastPublishedRevisions = (): void => {
    deps.store.setLastPublishedActivityRevisions?.({
      accountOwnerId: lastActivityAccountOwnerId ?? null,
      revisions: Object.fromEntries(lastPublishedRevisionById),
    });
  };

  const isGated = (): boolean => {
    // A revoked machine may not deliver anything: not Activity, not alerts, not
    // badge updates. The account no longer includes it.
    if (isMachineRevoked()) return true;
    if (!deps.store.hasRegisteredDevices()) return true;
    if (!deps.store.getStatusSnapshot().enabled) return true;
    return false;
  };

  /**
   * Stop everything, permanently. The relay will answer 403 to every subsequent
   * call, so retrying is pure noise — and a scheduled retry would keep the
   * process warm around an identity the user has already removed. This is not
   * `dispose()`: the instance stays alive so status reads still report the
   * terminal state, and a deliberate re-pair can revive it.
   */
  const enterMachineRevoked = (error: PushRelayMachineRevokedError): void => {
    if (machineRevoked) return;
    machineRevoked = true;
    deps.store.recordMachineRevoked?.(error.revokedAt);
    deps.store.recordPublishResult({
      at: new Date().toISOString(),
      error: `This machine was removed from your ${BRAND.NAME} account.`,
    });
    pendingAlerts = [];
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = null;
    flushFireAt = 0;
    if (prExpiryTimer) clearTimeout(prExpiryTimer);
    prExpiryTimer = null;
    if (attentionHeartbeatTimer) clearInterval(attentionHeartbeatTimer);
    attentionHeartbeatTimer = null;
    deps.logger.error("attention.machine_revoked", {
      revokedAt: error.revokedAt,
    });
  };

  /**
   * Latch a removal observed on a machine-signed route other than the publish
   * loop (device registration, live-activity token upsert). The relay gates
   * those server-side too, and learning about the removal there is just as
   * authoritative — the error still reaches the caller, but the loop stops.
   */
  const latchRevocation = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      if (error instanceof PushRelayMachineRevokedError) enterMachineRevoked(error);
      throw error;
    }
  };

  const ensureRun = (sessionId: string, scopeKey: string, kind: "chat" | "cli" = "chat"): AgentRunState => {
    let run = runs.get(sessionId);
    if (!run) {
      const ts = now();
      run = {
        sessionId,
        scopeKey,
        kind,
        title: null,
        lane: null,
        model: null,
        agent: null,
        phase: "starting",
        detail: null,
        itemId: null,
        startedAt: ts,
        lastActiveAt: ts,
        statusSinceAt: ts,
        metaResolved: false,
        backgroundTaskIds: new Set<string>(),
        deferredTerminalPhase: null,
        chatActivityMode: null,
        chatMetaCheckedAt: 0,
      };
      runs.set(sessionId, run);
    }
    recentRuns.delete(sessionId);
    return run;
  };

  /**
   * Detached copy for `recentRuns`. The background-task set must be copied, not
   * aliased: the live run keeps mutating it, and a shared reference would let a
   * later drain silently rewrite the archived snapshot's phase.
   */
  const snapshotRun = (run: AgentRunState): AgentRunState => ({
    ...run,
    backgroundTaskIds: new Set(run.backgroundTaskIds),
  });

  const markRunUpdated = (run: AgentRunState): void => {
    run.lastActiveAt = Math.max(now(), run.lastActiveAt + 1);
  };

  const setRunPhase = (run: AgentRunState, phase: AgentRunPhase): void => {
    if (run.phase === phase) return;
    run.phase = phase;
    run.statusSinceAt = run.lastActiveAt;
  };

  /**
   * Settle a foreground turn. A clean completion defers while background
   * subagents are still running: the run stays `running` and the terminal phase
   * is replayed by `applyBackgroundTaskUpdate` once the last task drains.
   * Failures never defer — a failed turn needs the user regardless of what its
   * background work is doing.
   */
  const settleRun = (run: AgentRunState, phase: AgentRunPhase): void => {
    // A background subagent's card outlives the parent's turn: the chat still
    // needs the person until it is answered.
    const openCard = phase === "completed" ? openSubagentCard(run) : undefined;
    if (openCard) {
      run.deferredTerminalPhase = phase;
      setRunPhase(run, openCard.phase);
      return;
    }
    if (phase === "completed" && runHasBackgroundWork(run)) {
      run.deferredTerminalPhase = phase;
      setRunPhase(run, "running");
      return;
    }
    run.deferredTerminalPhase = null;
    setRunPhase(run, phase);
  };

  /** Live background-task statuses. Everything else is a terminal outcome. */
  const isLiveBackgroundTaskStatus = (status: string): boolean =>
    status === "scheduled" || status === "running";

  const applyBackgroundTaskUpdate = (
    run: AgentRunState,
    taskId: string,
    status: string,
  ): void => {
    if (!taskId) return;
    const had = runHasBackgroundWork(run);
    if (isLiveBackgroundTaskStatus(status)) run.backgroundTaskIds.add(taskId);
    else run.backgroundTaskIds.delete(taskId);
    const has = runHasBackgroundWork(run);
    if (has === had) return;
    if (has && isTerminalPhase(run.phase)) {
      // Background work started (or was first observed) after the turn already
      // ended. Remember where the turn landed so the run can settle there.
      run.deferredTerminalPhase = run.deferredTerminalPhase ?? run.phase;
      setRunPhase(run, "running");
      return;
    }
    if (!has && run.deferredTerminalPhase) {
      // Only settle the phase we ourselves parked the run at. If something more
      // important happened meanwhile — an approval prompt, a failure — that
      // state owns the run and a drained background task must not erase it.
      if (run.phase === "running") setRunPhase(run, run.deferredTerminalPhase);
      // A subagent's open card still holds the turn's landing until it is
      // answered (see `pending_input_resolved`).
      else if (openSubagentCard(run)) return;
      run.deferredTerminalPhase = null;
    }
  };

  /**
   * Makes the run's background set match `liveIds` (a CLI reports its whole
   * set each time). True when the run's phase changed.
   */
  const reconcileBackgroundTasks = (run: AgentRunState, liveIds: readonly string[]): boolean => {
    const live = new Set(liveIds);
    const before = run.phase;
    for (const taskId of [...run.backgroundTaskIds]) {
      if (!live.has(taskId)) applyBackgroundTaskUpdate(run, taskId, "completed");
    }
    for (const taskId of live) applyBackgroundTaskUpdate(run, taskId, "running");
    return run.phase !== before;
  };

  /**
   * A run that keeps emitting transcript events is working, even if a provider
   * bookend already declared it done — a frozen `completed` row is precisely
   * how a live session reads as "is done" everywhere in Activity. The grace
   * window keeps the trailing events that legitimately arrive just after a
   * `done` from flapping the row straight back to Working, and `failed` is left
   * alone so a failure is never quietly erased by late output.
   */
  const resumeRunOnActivity = (run: AgentRunState): void => {
    if (run.phase === "starting") {
      setRunPhase(run, "running");
      return;
    }
    if (!isTerminalPhase(run.phase) || run.phase === "failed") return;
    if (run.lastActiveAt - run.statusSinceAt < TERMINAL_RESUME_GRACE_MS) return;
    run.deferredTerminalPhase = null;
    setRunPhase(run, "running");
  };

  /**
   * Cross-machine identity for a published item's project.
   *
   * `project.projectId` is this machine's own `projects.id` — a `randomUUID()`
   * that exists only in this machine's ade.db. A client opening a cross-machine
   * item asks the OWNING runtime for that project, and its registry answers in
   * `project_<sha256(rootPath)>` form, so the uuid could never match and every
   * cross-machine open failed. `deriveProjectId` is that exact function applied
   * to the same normalized root, so this value is byte-identical to what the
   * owning runtime computes for itself.
   *
   * Returns null — never a fabricated id — when no root path is known. Readers
   * fall back to `rootPath` and then `projectId`; an invented id would resolve
   * confidently to the WRONG project, which is worse than resolving to none.
   *
   * Memoized: `deriveProjectId` normalizes through the filesystem (realpath plus
   * ADE-managed-worktree detection), and the roster republishes every project on
   * every flush.
   */
  const canonicalProjectIdByRoot = new Map<string, string>();
  const canonicalProjectId = (rootPath: string | null | undefined): string | null => {
    const trimmed = rootPath?.trim();
    if (!trimmed) return null;
    const cached = canonicalProjectIdByRoot.get(trimmed);
    if (cached) return cached;
    try {
      const derived = deriveProjectId(trimmed);
      canonicalProjectIdByRoot.set(trimmed, derived);
      return derived;
    } catch (error) {
      // An unreadable root is a missing identity, not a reason to fail the
      // publish — the item still carries rootPath for the fallback path.
      logWarn("attention.canonical_project_id_failed", error);
      return null;
    }
  };

  const readProjectSettingsKey = createProjectSettingsKeyReader();
  const projectSettingsKey = (rootPath: string | null | undefined): string | null => {
    const trimmed = rootPath?.trim();
    if (!trimmed) return null;
    const folderId = canonicalProjectId(trimmed);
    try {
      return readProjectSettingsKey(trimmed, folderId);
    } catch (error) {
      logWarn("attention.project_settings_key_failed", error);
      return folderId;
    }
  };

  const loadActivityRoster = async (nowMs: number): Promise<ActivityRosterProject[]> => {
    if (!activityRosterProvider) return [];
    if (rosterCache && nowMs - rosterCache.at < ACTIVITY_ROSTER_CACHE_MS) {
      return rosterCache.projects;
    }
    try {
      const projects = await activityRosterProvider.buildSnapshot();
      rosterCache = { at: nowMs, projects };
      return projects;
    } catch (error) {
      logWarn("attention.activity_roster_build_failed", error);
      const projects = rosterCache?.projects ?? [];
      rosterCache = { at: nowMs, projects };
      return projects;
    }
  };

  /**
   * Project the publisher's live state into wire items. The projection itself
   * lives in `attentionItemBuilder.ts` — this seam only hands it the state it
   * reads, so the rules are testable without booting a publisher. `messages`
   * is what may go on the wire at all: the legacy feed and older readers get
   * none, and a publish made before the relay negotiates `message` gets only
   * the messages it already holds (see `messagesForPublish`).
   */
  const buildAttentionItems = async (
    nowMs: number,
    includeRoster: boolean,
    messages: readonly StoredUserMessage[] = messagesForPublish(nowMs),
  ): Promise<AttentionItem[]> => {
    const accountOwnerId = deps.getAccountOwnerId?.()?.trim() || null;
    return await projectAttentionItems({
      nowMs,
      includeRoster,
      machineKey: deps.store.getOrCreateIdentity().machineKey,
      accountMachineIdentity: deps.getAccountMachineIdentity?.() ?? null,
      machineName: machineName(),
      runs,
      recentRuns,
      prActivities,
      scopes,
      rosterPhaseAnchors,
      loadRoster: () => loadActivityRoster(nowMs),
      canonicalProjectId,
      projectSettingsKey,
      lastPublishedRevisionById,
      userMessages: messages,
      remoteAcknowledgedRevisionById: new Map(
        (deps.store.listRemoteAttentionAcknowledgments?.(accountOwnerId) ?? [])
          .map((acknowledgment) => [acknowledgment.itemId, acknowledgment.sourceRevision]),
      ),
    });
  };

  const emitDesktopAlert = (
    alert: Omit<PushDesktopAlert, "accountMachineKey" | "machineKey">,
  ): void => {
    const full: PushDesktopAlert = {
      ...alert,
      accountMachineKey: deps.getAccountMachineIdentity?.()?.machineKey?.trim() || null,
      machineKey: deps.store.getOrCreateIdentity().machineKey,
    };
    for (const scope of scopes.values()) {
      try {
        scope.onDesktopAlert?.(full);
      } catch (error) {
        logWarn("attention.desktop_alert_emit_failed", error);
      }
    }
  };

  /**
   * The desktop's half of each new Needs you, failure and goal alert, announced once
   * whether or not a phone is registered or the account is signed in.
   */
  const announceDesktopAlerts = (alerts: readonly PendingAlert[], nowMs: number): void => {
    const machineKey = deps.store.getOrCreateIdentity().machineKey;
    for (const alert of alerts) {
      if (alert.desktopAnnounced || !alert.sessionId) continue;
      // `alert:<session>:approval:<card>` is one card's alert (one per card);
      // a card id may itself contain `:`.
      const kind = /:(approval|question)$/.test(alert.dedupeKey)
        || alert.dedupeKey.startsWith(`alert:${alert.sessionId}:approval:`)
        ? "needs_you" as const
        : /:failed$/.test(alert.dedupeKey)
          ? "failed" as const
          : /:goal$/.test(alert.dedupeKey)
            ? "goal" as const
            : null;
      if (!kind) continue;
      alert.desktopAnnounced = true;
      const copy = alert.render();
      const itemId = `agent:${machineKey}:${alert.sessionId}`;
      const scopeKey = (runs.get(alert.sessionId) ?? recentRuns.get(alert.sessionId))?.scopeKey ?? null;
      emitDesktopAlert({
        itemId,
        alertFingerprint: kind === "goal" ? null : lastAlertFingerprintById.get(itemId) ?? null,
        kind,
        sessionId: alert.sessionId,
        projectId: scopeKey,
        canonicalProjectId: scopeKey ? canonicalProjectId(scopes.get(scopeKey)?.projectRoot) : null,
        projectSettingsKey: scopeKey ? projectSettingsKey(scopes.get(scopeKey)?.projectRoot) : null,
        projectRoot: scopeKey ? scopes.get(scopeKey)?.projectRoot ?? null : null,
        title: copy.title,
        body: copy.body,
        at: new Date(nowMs).toISOString(),
      });
    }
  };

  /** Drop expired messages, persisting only when something left. */
  const liveUserMessages = (nowMs: number): StoredUserMessage[] => {
    const known = hydrateUserMessages();
    const live = userMessages.filter((message) => Date.parse(message.expiresAt) > nowMs);
    if (live.length !== userMessages.length) {
      userMessages = live;
      if (known) deps.store.setUserMessages?.(live);
    }
    return live;
  };

  /**
   * The messages a publish may carry. Once the relay advertises `message` every
   * live message goes out. Before that — a fresh process, whose first publish
   * is the authoritative reconcile — only the messages the relay already holds
   * are included, so that reconcile cannot tombstone them; a message it has
   * never seen waits for the feature list instead of risking a rejected publish
   * on a relay that does not know the kind.
   */
  const messagesForPublish = (nowMs: number): StoredUserMessage[] => {
    const live = liveUserMessages(nowMs);
    if (relayAcceptsMessages) return live;
    const machineKey = deps.store.getOrCreateIdentity().machineKey;
    return live.filter((message) =>
      persistedMessageItemIds.has(userMessageItemId(machineKey, message.id)));
  };

  /** Seconds until the oldest of `sentAts` leaves the rolling hour. */
  const retryAfterSeconds = (sentAts: number[], nowMs: number): number => {
    const oldest = Math.min(...sentAts);
    return Math.max(1, Math.ceil((oldest + HOUR_MS - nowMs) / 1_000));
  };

  const mergeMachineAcknowledgments = (items: AttentionItem[]): AttentionItem[] => {
    const accountOwnerId = deps.getAccountOwnerId?.()?.trim() || null;
    const remoteById = new Map(
      (deps.store.listRemoteAttentionAcknowledgments?.(accountOwnerId) ?? [])
        .map((acknowledgment) => [acknowledgment.itemId, acknowledgment]),
    );
    return items.map((item) => {
      const local = deps.store.getAttentionAcknowledgment?.(item.id, accountOwnerId);
      const remote = remoteById.get(item.id);
      let seenAt = item.seenAt;
      let dismissedAt = item.dismissedAt;
      if (
        local
        && local.accountOwnerId === accountOwnerId
        && local.sourceRevision >= item.revision
      ) {
        seenAt = local.seenAt;
        dismissedAt = local.dismissedAt;
      }
      // The relay is canonical for account acknowledgments. A revision-current
      // remote value replaces the local projection, including explicit nulls.
      if (
        remote
        && remote.accountOwnerId === accountOwnerId
        && remote.sourceRevision >= item.revision
      ) {
        seenAt = remote.seenAt;
        dismissedAt = remote.dismissedAt;
      }
      return withActivityFingerprints({
        ...item,
        seenAt,
        dismissedAt,
        ...(dismissedAt ? { activityTier: "ambient" as const } : {}),
      });
    });
  };

  const reconcileMachineAcknowledgments = async (
    currentItems: readonly AttentionItem[],
  ): Promise<void> => {
    if (typeof deps.relayClient.acknowledgeAttention !== "function") return;
    const currentById = new Map(currentItems.map((item) => [item.id, item]));
    const accountOwnerId = deps.getAccountOwnerId?.()?.trim() || null;
    const pending = (deps.store.listPendingAttentionAcknowledgments?.() ?? [])
      .filter((acknowledgment) => {
        const current = currentById.get(acknowledgment.itemId);
        return Boolean(
          current
          && acknowledgment.accountOwnerId === accountOwnerId,
        );
      });
    for (let offset = 0; offset < pending.length; offset += 64) {
      const batch = pending.slice(offset, offset + 64);
      // Preserve each timestamp pair exactly. Acknowledgments made at different
      // times cannot be collapsed into one relay mutation without lying about
      // when the user reviewed or dismissed the item.
      const groups = new Map<string, typeof batch>();
      for (const acknowledgment of batch) {
        const key = `${acknowledgment.seenAt}\u0000${acknowledgment.dismissedAt ?? ""}`;
        const group = groups.get(key) ?? [];
        group.push(acknowledgment);
        groups.set(key, group);
      }
      for (const group of groups.values()) {
        if ((deps.getAccountOwnerId?.()?.trim() || null) !== accountOwnerId) {
          return;
        }
        try {
          const result = await deps.relayClient.acknowledgeAttention({
            itemIds: group.map((acknowledgment) => acknowledgment.itemId),
            sourceRevisions: Object.fromEntries(
              group.map((acknowledgment) => [
                acknowledgment.itemId,
                currentById.get(acknowledgment.itemId)!.revision,
              ]),
            ),
            seenAt: group[0]!.seenAt,
            ...(group[0]!.dismissedAt
              ? { dismissedAt: group[0]!.dismissedAt }
              : {}),
            expectedAccountOwnerId: accountOwnerId,
          });
          if (result) {
            const applied = new Set(result.applied);
            deps.store.markAttentionAcknowledgmentsSynced?.(
              group
                .filter((acknowledgment) => applied.has(acknowledgment.itemId))
                .map((acknowledgment) => ({
                  itemId: acknowledgment.itemId,
                  accountOwnerId: acknowledgment.accountOwnerId,
                  updatedAt: acknowledgment.updatedAt,
                })),
            );
          }
        } catch (error) {
          logWarn("attention.machine_ack_reconcile_failed", error);
        }
      }
    }
  };

  const enqueueAlert = (alert: PendingAlert): void => {
    pendingAlerts = pendingAlerts.filter((existing) => existing.dedupeKey !== alert.dedupeKey);
    pendingAlerts.push(alert);
  };

  const clearAlertDedupe = (dedupeKey: string): void => {
    lastAlertFingerprintByKey.delete(dedupeKey);
  };

  /**
   * Drop every approval alert a session has queued (one per open card) and
   * forget their dedupe, so a later card alerts again. Its open cards go too:
   * whoever calls this has ended or superseded what they were waiting for.
   */
  const dropApprovalAlerts = (sessionId: string): void => {
    const base = approvalAlertDedupeKey(sessionId, null);
    const isApprovalKey = (key: string): boolean => key === base || key.startsWith(`${base}:`);
    pendingAlerts = pendingAlerts.filter((alert) => !isApprovalKey(alert.dedupeKey));
    for (const key of [...lastAlertFingerprintByKey.keys()]) {
      if (isApprovalKey(key)) lastAlertFingerprintByKey.delete(key);
    }
    runs.get(sessionId)?.openCards?.clear();
  };

  const scheduleFlush = (immediate: boolean, activityChanged = true): void => {
    if (disposed || isMachineRevoked()) return;
    if (activityChanged) scheduledFlushIncludesActivity = true;
    const delay = immediate ? promptFlushMs : flushDebounceMs;
    const fireAt = now() + delay;
    // Keep the earliest scheduled flush — a prompt (immediate) is never pushed
    // out by a later debounced event, and a burst still fires within `delay`.
    if (flushTimer && flushFireAt > 0 && flushFireAt <= fireAt) return;
    if (flushTimer) clearTimeout(flushTimer);
    flushFireAt = fireAt;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushFireAt = 0;
      const presenceOnly = !scheduledFlushIncludesActivity;
      scheduledFlushIncludesActivity = false;
      void runFlush(presenceOnly);
    }, delay);
  };

  const pruneRuns = (nowMs: number): void => {
    for (const [sessionId, run] of runs) {
      const age = nowMs - run.lastActiveAt;
      if (
        (run.phase === "running" || run.phase === "starting" || run.phase === "stale")
        && age > RUNNING_TTL_MS
      ) {
        runs.delete(sessionId);
      } else if (
        (run.phase === "waiting_for_approval" || run.phase === "waiting_for_input")
        && age > WAITING_TTL_MS
      ) {
        runs.delete(sessionId);
      } else if (isTerminalPhase(run.phase) && age > ATTENTION_RECENT_TTL_MS) {
        runs.delete(sessionId);
      }
    }
    for (const [sessionId, run] of recentRuns) {
      if (nowMs - run.lastActiveAt > ATTENTION_RECENT_TTL_MS) {
        recentRuns.delete(sessionId);
      }
    }
  };

  const prunePrActivities = (nowMs: number): void => {
    for (const [id, pr] of prActivities) {
      if (nowMs - pr.updatedAt > ATTENTION_RECENT_TTL_MS) {
        prActivities.delete(id);
      }
    }
  };

  const schedulePrActivityExpiry = (nowMs: number): void => {
    if (prExpiryTimer) {
      clearTimeout(prExpiryTimer);
      prExpiryTimer = null;
    }
    let nextExpiryMs = Number.POSITIVE_INFINITY;
    for (const pr of prActivities.values()) {
      const expiryMs = pr.updatedAt + PR_LIVE_ACTIVITY_TTL_MS;
      if (expiryMs > nowMs) nextExpiryMs = Math.min(nextExpiryMs, expiryMs);
    }
    if (!Number.isFinite(nextExpiryMs)) return;
    const delayMs = Math.max(250, nextExpiryMs - nowMs + 250);
    prExpiryTimer = setTimeout(() => {
      prExpiryTimer = null;
      scheduleFlush(true);
    }, delayMs);
  };

  const resolveMissingMeta = async (): Promise<void> => {
    for (const run of runs.values()) {
      if (run.metaResolved) continue;
      // Resolve against the scope that produced the run — each project has its
      // own chat service and lane-name resolver.
      const scope = scopes.get(run.scopeKey);
      if (run.kind === "cli") {
        const record = scope?.resolveCliSession?.(run.sessionId) ?? null;
        // Unknown session or a chat-attached shell: the chat run (or nothing)
        // represents this work — a duplicate CLI row would double-count it.
        // A plain shell is no agent at all: it never counts as a chat working.
        if (!record || record.chatSessionId || (record.toolType != null && !isTrackedAgentCliToolType(record.toolType as TerminalToolType))) {
          runs.delete(run.sessionId);
          continue;
        }
        const atRest = record.status !== "running" || record.runtimeState === "idle";
        if (
          atRest
          && (
            record.settleOverride === "settled"
            || (record.settleOverride !== "active" && record.settledAt)
          )
        ) {
          setRunPhase(run, "completed");
          recentRuns.set(run.sessionId, snapshotRun(run));
          runs.delete(run.sessionId);
          continue;
        }
        run.title = record.title?.trim() || run.title || null;
        run.agent = providerDisplayName(record.toolType) ?? run.agent ?? "CLI";
        run.metaResolved = true;
        continue;
      }
      const chat = scope?.agentChatService;
      if (!chat) continue;
      try {
        const summary = await chat.getSessionSummary(run.sessionId);
        if (summary) {
          // Identity/CTO sessions are not user-facing agent runs — drop them.
          if (summary.identityKey) {
            runs.delete(run.sessionId);
            continue;
          }
          applyChatSummary(run, summary, scope);
        }
        run.metaResolved = true;
      } catch {
        // Leave unresolved; retried on the next flush.
      }
    }
  };

  /**
   * A chat session summary, applied to the run it describes.
   *
   * One function because the first read and every refresh have to agree about
   * what a summary means — they used to be written out separately, and the
   * refresh only re-read the interaction mode, which is how a renamed chat kept
   * its birth title forever.
   */
  const applyChatSummary = (
    run: AgentRunState,
    summary: AgentChatSessionSummary,
    scope: AttachedScope | undefined,
  ): void => {
    run.title = summary.title?.trim() || run.title || null;
    run.model = summary.model ?? run.model ?? null;
    run.agent = providerDisplayName(summary.provider) ?? run.agent;
    const laneName = scope?.resolveLaneName?.(summary.laneId);
    run.lane = laneName ?? run.lane ?? (summary.laneId || null);
    applyChatActivityMode(run, summary.interactionMode);
  };

  const applyChatActivityMode = (
    run: AgentRunState,
    interactionMode: string | null | undefined,
  ): void => {
    run.chatActivityMode = interactionMode === "plan" ? "planning" : null;
    run.chatMetaCheckedAt = now();
  };

  /**
   * Keep a live run's metadata current: its title above all, and the planning
   * hint alongside it.
   *
   * Both change after the run is first seen and neither is announced on the
   * chat event stream — a chat is born with a placeholder title and renamed
   * once the runtime has read the prompt — so a first resolution that latched
   * would be wrong for the life of the session. One bounded re-read on one
   * cadence serves both, rather than inferring either from the phase.
   */
  const refreshChatRunMeta = async (nowMs: number): Promise<void> => {
    for (const run of runs.values()) {
      if (run.kind !== "chat" || !run.metaResolved) continue;
      // A finished run cannot be renamed into something else the user is
      // waiting on, and a terminal row does not render the planning glyph.
      if (isTerminalPhase(run.phase)) continue;
      if (nowMs - run.chatMetaCheckedAt < CHAT_META_REFRESH_MS) continue;
      const scope = scopes.get(run.scopeKey);
      const chat = scope?.agentChatService;
      if (!chat) continue;
      // Stamp the attempt before awaiting so a slow/failing read cannot make
      // every flush retry the same session.
      run.chatMetaCheckedAt = nowMs;
      try {
        const summary = await chat.getSessionSummary(run.sessionId);
        if (summary) applyChatSummary(run, summary, scope);
      } catch {
        // Keep the last known metadata: a failed read must not blank the title
        // or flip the glyph.
      }
    }
  };

  type ActivityPublishResponse = {
    protocol: number;
    result: ActivityPublishResult;
    capShrunk: boolean;
  };

  const recordActivityPublishResponse = (
    result: ActivityPublishResult,
    nowMs: number,
    allowCapShrink = true,
  ): ActivityPublishResponse => {
    const protocol = Number.isSafeInteger(result.protocol) && Number(result.protocol) >= 2
      ? Number(result.protocol)
      : 1;
    if (activityProtocol !== protocol) {
      activityProtocol = protocol;
      deps.store.setActivityProtocol?.(protocol);
    }
    const acceptsMessages = result.features?.includes("message") === true;
    if (acceptsMessages !== relayAcceptsMessages) {
      relayAcceptsMessages = acceptsMessages;
      // Messages already waiting go out on the next flush.
      if (acceptsMessages && userMessages.length > 0) scheduleFlush(true);
    }
    const accountOwnerId = deps.getAccountOwnerId?.()?.trim() || null;
    const acknowledgments = result.acks ?? [];
    if (acknowledgments.length > 0) {
      deps.store.recordRemoteAttentionAcknowledgments?.({
        accountOwnerId,
        acknowledgments,
        updatedAt: new Date(nowMs).toISOString(),
      });
    }
    const previousCap = activityRosterCap;
    if (allowCapShrink && protocol >= 2 && result.itemsTruncated === true) {
      activityRosterCap = Math.max(
        ACTIVITY_ROSTER_MIN_ITEMS_PER_MACHINE,
        Math.floor(activityRosterCap * 0.9),
      );
      reconcilePending = true;
    }
    lastAttentionPublishedAt = nowMs;
    return {
      protocol,
      result,
      capShrunk: activityRosterCap < previousCap,
    };
  };

  const selectActivityRoster = (items: AttentionItem[]): {
    selected: AttentionItem[];
    overflow: AttentionItem[];
  } => {
    // A message is done once seen or dismissed: it leaves the Inbox, so it
    // leaves the roster too.
    const ordered = sortAttentionItems(items).filter((item) =>
      item.kind !== "message" || (!item.seenAt && !item.dismissedAt));
    const foreground = ordered.filter((item) => item.activityTier !== "idle");
    const idle = ordered
      .filter((item) => item.activityTier === "idle")
      .sort((left, right) => {
        const time = Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
        return Number.isFinite(time) && time !== 0 ? time : left.id.localeCompare(right.id);
      });
    const all = [...foreground, ...idle];
    return {
      selected: all.slice(0, activityRosterCap),
      overflow: all.slice(activityRosterCap),
    };
  };

  const activityTombstone = (
    id: string,
    sourceRevision: number,
    nowMs: number,
  ): AttentionTombstone => ({
    id,
    revision: Math.max(nowMs, sourceRevision + 1),
    deletedAt: new Date(nowMs).toISOString(),
  });

  const publishLegacyAttention = async (
    nowMs: number,
    force: boolean,
  ): Promise<"published" | "unchanged" | "unavailable" | "protocol2"> => {
    const items = mergeMachineAcknowledgments(
      sortAttentionItems(await buildAttentionItems(nowMs, false, []))
        .slice(0, LEGACY_ATTENTION_PUBLISH_MAX_ITEMS),
    );
    const fingerprint = JSON.stringify(
      items.map((item) => [item.id, activityPublishFingerprint(item)]),
    );
    if (
      !force
      && fingerprint === lastLegacyAttentionFingerprint
      && nowMs - lastAttentionPublishedAt < ATTENTION_HEARTBEAT_MS
    ) {
      await reconcileMachineAcknowledgments(items);
      return "unchanged";
    }
    const result = await deps.relayClient.publishAttention?.({
      machineName: machineName(),
      fullSnapshot: true,
      items,
    });
    if (!result) return "unavailable";
    const response = recordActivityPublishResponse(result, nowMs, false);
    for (const item of items) {
      lastPublishedRevisionById.set(item.id, item.revision);
    }
    persistLastPublishedRevisions();
    lastLegacyAttentionFingerprint = fingerprint;
    await reconcileMachineAcknowledgments(items);
    if (response.protocol >= 2) {
      reconcilePending = true;
      return "protocol2";
    }
    reconcilePending = false;
    return result.unchanged === true || result.suppressed === true
      ? "unchanged"
      : "published";
  };

  const publishProtocol2Reconcile = async (
    nowMs: number,
    items: AttentionItem[],
    overflow: AttentionItem[],
  ): Promise<"published" | "unchanged" | "unavailable" | "legacy"> => {
    rosterEpoch = deps.store.nextActivityRosterEpoch?.() ?? rosterEpoch + 1;
    const tombstones = overflow.map((item) =>
      activityTombstone(item.id, item.revision, nowMs));
    const itemPages: AttentionItem[][] = [];
    const tombstonePages: AttentionTombstone[][] = [];
    for (let offset = 0; offset < items.length; offset += ACTIVITY_PUBLISH_PAGE_ITEMS) {
      itemPages.push(items.slice(offset, offset + ACTIVITY_PUBLISH_PAGE_ITEMS));
    }
    for (let offset = 0; offset < tombstones.length; offset += ACTIVITY_PUBLISH_PAGE_ITEMS) {
      tombstonePages.push(tombstones.slice(offset, offset + ACTIVITY_PUBLISH_PAGE_ITEMS));
    }
    const pageCount = Math.max(1, itemPages.length, tombstonePages.length);
    let capShrunk = false;
    let unchanged = true;
    for (let page = 0; page < pageCount; page += 1) {
      const result = await deps.relayClient.publishAttention!({
        machineName: machineName(),
        mode: "reconcile",
        rosterEpoch,
        page,
        final: page === pageCount - 1,
        items: itemPages[page] ?? [],
        tombstones: tombstonePages[page] ?? [],
      });
      if (!result) return "unavailable";
      const response = recordActivityPublishResponse(result, nowMs, page === 0);
      if (response.protocol < 2) return "legacy";
      for (const item of itemPages[page] ?? []) {
        lastPublishedRevisionById.set(item.id, item.revision);
      }
      persistLastPublishedRevisions();
      capShrunk = capShrunk || response.capShrunk;
      unchanged = unchanged && (result.unchanged === true || result.suppressed === true);
    }
    lastPublishedFingerprintById.clear();
    lastPublishedRevisionById.clear();
    lastOverflowRevisionById.clear();
    lastAlertFingerprintById.clear();
    for (const item of items) {
      lastPublishedFingerprintById.set(item.id, activityPublishFingerprint(item));
      lastPublishedRevisionById.set(item.id, item.revision);
      if (item.alertFingerprint) lastAlertFingerprintById.set(item.id, item.alertFingerprint);
    }
    for (const item of overflow) {
      lastOverflowRevisionById.set(item.id, item.revision);
    }
    persistLastPublishedRevisions();
    lastReconcileAt = nowMs;
    reconcilePending = capShrunk;
    await reconcileMachineAcknowledgments(items);
    return unchanged ? "unchanged" : "published";
  };

  const publishProtocol2Delta = async (
    nowMs: number,
    items: AttentionItem[],
    overflow: AttentionItem[],
    presenceOnly: boolean,
  ): Promise<"published" | "unchanged" | "unavailable" | "legacy"> => {
    const selectedIds = new Set(items.map((item) => item.id));
    const overflowById = new Map(overflow.map((item) => [item.id, item]));
    const changed = items.filter((item) =>
      lastPublishedFingerprintById.get(item.id) !== activityPublishFingerprint(item));
    const droppedTombstones = [...lastPublishedFingerprintById.keys()]
      .filter((id) => !selectedIds.has(id))
      .map((id) => activityTombstone(
        id,
        lastPublishedRevisionById.get(id) ?? 0,
        nowMs,
      ));
    const overflowTombstones = overflow
      .filter((item) => lastOverflowRevisionById.get(item.id) !== item.revision)
      .map((item) => activityTombstone(
        item.id,
        Math.max(item.revision, lastPublishedRevisionById.get(item.id) ?? 0),
        nowMs,
      ));
    const tombstones = [...new Map(
      [...droppedTombstones, ...overflowTombstones]
        .map((tombstone) => [tombstone.id, tombstone]),
    ).values()];
    if (changed.length === 0 && tombstones.length === 0) {
      if (!presenceOnly && nowMs - lastAttentionPublishedAt < ATTENTION_HEARTBEAT_MS) {
        await reconcileMachineAcknowledgments(items);
        return "unchanged";
      }
      const result = await deps.relayClient.publishAttention!({
        machineName: machineName(),
        mode: "presence",
        rosterEpoch,
        items: [],
        tombstones: [],
      });
      if (!result) return "unavailable";
      const response = recordActivityPublishResponse(result, nowMs);
      return response.protocol >= 2 ? "unchanged" : "legacy";
    }

    // A normal delta is bounded by the machine cap, but a burst can still
    // exceed one wire page. Page explicit deltas too; unlike reconcile, no
    // page/final fields are needed because every page is independently safe.
    const pageCount = Math.max(
      Math.ceil(changed.length / ACTIVITY_PUBLISH_PAGE_ITEMS),
      Math.ceil(tombstones.length / ACTIVITY_PUBLISH_PAGE_ITEMS),
    );
    let unchanged = true;
    for (let page = 0; page < pageCount; page += 1) {
      const pageItems = changed.slice(
        page * ACTIVITY_PUBLISH_PAGE_ITEMS,
        (page + 1) * ACTIVITY_PUBLISH_PAGE_ITEMS,
      );
      const pageTombstones = tombstones.slice(
        page * ACTIVITY_PUBLISH_PAGE_ITEMS,
        (page + 1) * ACTIVITY_PUBLISH_PAGE_ITEMS,
      );
      const result = await deps.relayClient.publishAttention!({
        machineName: machineName(),
        mode: "delta",
        rosterEpoch,
        items: pageItems,
        tombstones: pageTombstones,
      });
      if (!result) return "unavailable";
      const response = recordActivityPublishResponse(result, nowMs, page === 0);
      if (response.protocol < 2) return "legacy";
      unchanged = unchanged && (result.unchanged === true || result.suppressed === true);
      for (const item of pageItems) {
        lastPublishedFingerprintById.set(item.id, activityPublishFingerprint(item));
        lastPublishedRevisionById.set(item.id, item.revision);
        lastOverflowRevisionById.delete(item.id);
        if (item.alertFingerprint) lastAlertFingerprintById.set(item.id, item.alertFingerprint);
      }
      for (const tombstone of pageTombstones) {
        lastPublishedFingerprintById.delete(tombstone.id);
        lastAlertFingerprintById.delete(tombstone.id);
        lastPublishedRevisionById.delete(tombstone.id);
        const overflowItem = overflowById.get(tombstone.id);
        if (overflowItem) lastOverflowRevisionById.set(tombstone.id, overflowItem.revision);
        else lastOverflowRevisionById.delete(tombstone.id);
      }
      persistLastPublishedRevisions();
    }
    await reconcileMachineAcknowledgments(items);
    return unchanged ? "unchanged" : "published";
  };

  const resetRosterRebuildBackoff = (): void => {
    unchangedRosterRebuilds = 0;
    heartbeatsSinceRosterRebuild = 0;
  };

  /**
   * How many heartbeats may be served from presence alone before the roster is
   * rebuilt again. Ramps one heartbeat at a time so a machine that only just
   * settled still gets frequent rebuilds, and stops at the two-minute cap.
   */
  const rosterRebuildSkipBudget = (): number => Math.min(
    Math.max(0, unchangedRosterRebuilds - HEARTBEAT_ROSTER_SETTLE_REBUILDS),
    HEARTBEAT_ROSTER_MAX_SKIPPED,
  );

  /**
   * The cheap half of the heartbeat: tells the relay this machine is alive
   * without asking it to recompute anything. The relay rejects items on a
   * presence post, so this can never write the feed by accident.
   */
  const publishPresenceHeartbeat = async (
    nowMs: number,
  ): Promise<"published" | "unchanged" | "unavailable"> => {
    const result = await deps.relayClient.publishAttention!({
      machineName: machineName(),
      mode: "presence",
      rosterEpoch,
      items: [],
      tombstones: [],
    });
    if (!result) return "unavailable";
    const response = recordActivityPublishResponse(result, nowMs);
    if (response.protocol >= 2) return "unchanged";
    return await publishLegacyAttention(nowMs, true) === "published"
      ? "published"
      : "unchanged";
  };

  const publishActivity = async (
    nowMs: number,
    presenceOnly: boolean,
  ): Promise<"published" | "unchanged" | "unavailable"> => {
    if (typeof deps.relayClient.publishAttention !== "function") return "unavailable";
    const accountOwnerId = deps.getAccountOwnerId?.()?.trim() || null;
    if (!accountOwnerId) return "unavailable";
    hydratePersistedRevisions();
    // Not from the fallback start: a reconcile omitting the stored messages
    // would tombstone them on the relay for good.
    if (persistedRevisionsPending || !hydrateUserMessages()) return "unavailable";
    if (lastActivityAccountOwnerId !== accountOwnerId) {
      lastPublishedFingerprintById.clear();
      lastPublishedRevisionById.clear();
      lastOverflowRevisionById.clear();
      lastRosterFingerprint = null;
      resetRosterRebuildBackoff();
      lastActivityAccountOwnerId = accountOwnerId;
      persistLastPublishedRevisions();
      reconcilePending = true;
    }
    if (lastReconcileAt > 0 && nowMs - lastReconcileAt >= ACTIVITY_RECONCILE_INTERVAL_MS) {
      reconcilePending = true;
    }

    try {
      if (activityProtocol == null || activityProtocol < 2) {
        const legacy = await publishLegacyAttention(nowMs, activityProtocol == null || reconcilePending);
        if (legacy !== "protocol2") return legacy;
      }

      // The 30 s heartbeat used to stop here with `mode: "presence"` and an
      // empty item list. The relay only touches `last_seen_at` for that — it
      // never recomputes the feed — and the two roster TTLs are asymmetric
      // (RUNNING_TTL_MS retires a live row after 2 h, IDLE_ROSTER_TTL_MS keeps
      // a resting one for 7 days). So any gap in *content* publishes decayed a
      // machine into idle-only rows that nothing ever came back to correct.
      // The heartbeat therefore builds the roster like any other flush.
      //
      // Two costs to respect, and they are different costs:
      //
      // 1. Relay writes. This feed runs to a ~$0.50/account/month write budget
      //    and reconcile amplification has already spent it once.
      //    `activityRosterFingerprint` is that guard — hash the built roster
      //    against the last content the relay accepted and, when it is
      //    identical, take the cheap presence post instead. Only a changed
      //    roster writes.
      // 2. Local disk. Building the roster reads every project's state, and a
      //    machine nobody is using would otherwise pay that every 30 s
      //    forever. `rosterRebuildSkipBudget` backs the REBUILD off once a
      //    machine has demonstrably settled; presence keeps posting on the
      //    normal 30 s cadence throughout, so `last_seen_at` never lags.
      if (presenceOnly && !reconcilePending && lastRosterFingerprint !== null) {
        if (heartbeatsSinceRosterRebuild < rosterRebuildSkipBudget()) {
          heartbeatsSinceRosterRebuild += 1;
          return await publishPresenceHeartbeat(nowMs);
        }
      }

      const built = mergeMachineAcknowledgments(await buildAttentionItems(nowMs, true));
      const { selected, overflow } = selectActivityRoster(built);
      const rosterFingerprint = activityRosterFingerprint(selected, overflow);
      heartbeatsSinceRosterRebuild = 0;
      // `lastRosterFingerprint == null` means nothing has been accepted yet (or
      // the last attempt failed), which is never a safe skip.
      if (
        presenceOnly
        && !reconcilePending
        && lastRosterFingerprint !== null
        && rosterFingerprint === lastRosterFingerprint
      ) {
        unchangedRosterRebuilds += 1;
        return await publishPresenceHeartbeat(nowMs);
      }
      // Anything the hash did not recognize is real movement: the machine is
      // not settled, so the backoff starts over from full 30 s attention.
      if (rosterFingerprint !== lastRosterFingerprint) resetRosterRebuildBackoff();

      const protocolResult = reconcilePending
        ? await publishProtocol2Reconcile(nowMs, selected, overflow)
        : await publishProtocol2Delta(nowMs, selected, overflow, presenceOnly);
      if (protocolResult === "unavailable") {
        reconcilePending = true;
        lastRosterFingerprint = null;
        resetRosterRebuildBackoff();
        return "unavailable";
      }
      if (protocolResult !== "legacy") {
        lastRosterFingerprint = rosterFingerprint;
        return protocolResult;
      }
      lastPublishedFingerprintById.clear();
      lastPublishedRevisionById.clear();
      lastOverflowRevisionById.clear();
      lastRosterFingerprint = null;
      resetRosterRebuildBackoff();
      persistLastPublishedRevisions();
      reconcilePending = true;
      return await publishLegacyAttention(nowMs, true) === "published"
        ? "published"
        : "unchanged";
    } catch (error) {
      if (error instanceof PushRelayMachineRevokedError) {
        enterMachineRevoked(error);
        return "unavailable";
      }
      reconcilePending = true;
      lastRosterFingerprint = null;
      resetRosterRebuildBackoff();
      if (
        error instanceof PushRelayRequestError
        && error.status >= 400
        && error.status < 500
      ) {
        activityProtocol = null;
        deps.store.setActivityProtocol?.(null);
      }
      logWarn("attention.publish_failed", error);
      scheduleRetry();
      return "unavailable";
    }
  };

  const flush = async (presenceOnly = false): Promise<void> => {
    const nowMs = now();
    pruneRuns(nowMs);
    prunePrActivities(nowMs);
    await resolveMissingMeta();
    await refreshChatRunMeta(nowMs);
    const attentionPublishResult = await publishActivity(nowMs, presenceOnly);
    const accountAttentionPublished = attentionPublishResult === "published";
    // Before the phone gate: the desktop is told even when no phone is paired.
    // Best effort, and never allowed to stop the phone delivery below.
    if (!isMachineRevoked()) {
      try {
        announceDesktopAlerts(pendingAlerts, nowMs);
      } catch (error) {
        logWarn("attention.desktop_alert_announce_failed", error);
      }
    }
    if (isGated()) {
      pendingAlerts = [];
      return;
    }

    const devices = deps.store.listDevices();
    const consumedAlerts = pendingAlerts;
    pendingAlerts = [];

    const badgeCount = countAwaitingAttentionRuns([...runs.values()]);

    const alertItems: PushRelayAlertItem[] = [];
    const alertAttempts: AlertDeliveryAttempt[] = [];
    for (const alert of accountAttentionPublished ? consumedAlerts.filter((pending) => pending.standalone) : consumedAlerts) {
      const retryTargets = alert.targetDeviceIds ? new Set(alert.targetDeviceIds) : null;
      const eligibleDevices = devices.filter(
        (device) =>
          Boolean(device.apnsToken)
          && (!retryTargets || retryTargets.has(device.deviceId))
          && shouldDeliverAlertForPrefs(device.prefs, alert.sessionId, nowMs),
      );
      if (eligibleDevices.length === 0) continue;
      const copy = alert.render();
      // itemId is part of the fingerprint: a new approval with identical
      // rendered copy must still publish, or the phone's Approve/Deny action
      // keeps targeting the previous (already-resolved) item.
      const fingerprint = JSON.stringify({
        title: copy.title,
        body: copy.body,
        deepLink: alert.deepLink ?? null,
        phase: alert.phase,
        itemId: alert.itemId ?? null,
        category: alert.category ?? null,
        salt: alert.fingerprintSalt ?? null,
      });
      for (const device of eligibleDevices) {
        if (lastAlertFingerprintByKey.get(alert.dedupeKey)?.get(device.deviceId) === fingerprint) {
          continue;
        }
        alertItems.push({
          deviceIds: [device.deviceId],
          title: copy.title,
          body: copy.body,
          deepLink: alert.deepLink ?? null,
          threadId: alert.threadId ?? null,
          dedupeKey: deviceScopedAlertDedupeKey(alert.dedupeKey, device.deviceId),
          phase: alert.phase,
          interruptionLevel: alert.interruptionLevel ?? null,
          sessionId: alert.sessionId ?? null,
          itemId: alert.itemId ?? null,
          category: alert.category ?? null,
          badge: badgeCount,
        });
        alertAttempts.push({
          alert,
          deviceId: device.deviceId,
          fingerprint,
        });
      }
    }

    // The badge must also track *drops* (an approval answered on the Mac), which
    // produce no alert — and devices whose alert was muted still need the new
    // count. A silent badge-only item targets every alert-enabled device NOT
    // already covered by an alert in this flush; the relay's content-hash
    // suppression absorbs unchanged resends. Quiet hours block it too — the
    // setting promises "no pushes on a schedule", and a stale badge self-heals
    // on the next foreground (which clears it) or the first post-window flush.
    // A failed publish requeues only what it carried. Alerts the account
    // Activity already published, or that had no phone to reach, were not
    // sent here; requeueing them would publish them again next flush.
    const requeueAttemptedAlerts = (): number => {
      const attemptedAlerts = new Set<PendingAlert>();
      for (const attempt of alertAttempts) if (attempt.alert) attemptedAlerts.add(attempt.alert);
      const retries = retainRetriableAlerts([...attemptedAlerts]);
      pendingAlerts = [...retries.kept, ...pendingAlerts];
      return retries.dropped;
    };

    const alertCoveredDeviceIds = new Set(alertItems.flatMap((item) => item.deviceIds ?? []));
    const badgeSyncDeviceIds = devices
      .filter((device) =>
        Boolean(device.apnsToken)
        && device.prefs.enabled
        && !isWithinQuietHours(device.prefs.quietHours, nowMs)
        && !alertCoveredDeviceIds.has(device.deviceId)
        && lastSentBadgeByDevice.get(device.deviceId) !== badgeCount)
      .map((device) => device.deviceId);
    if (badgeSyncDeviceIds.length > 0) {
      // No relay dedupeKey here: the relay's suppression hash ignores
      // deviceIds, so a shared key would suppress the same count for a device
      // that never received it (fresh registration, quiet hours just ended).
      // The per-device map above is the only dedupe this item needs.
      for (const deviceId of badgeSyncDeviceIds) {
        alertItems.push({
          deviceIds: [deviceId],
          title: "",
          sound: null,
          phase: "terminal",
          badge: badgeCount,
        });
        alertAttempts.push({ alert: null, deviceId, fingerprint: null });
      }
    }

    // The Live Activity is account-wide and the relay owns it. This machine
    // never starts one of its own: a second, per-machine activity is how a
    // phone came to show two.
    if (alertItems.length === 0) return;

    const payload: { notifications?: PushRelayAlertItem[] } = { notifications: alertItems };

    try {
      const result = await deps.relayClient.publish(payload);
      // The relay answers HTTP 200 even when every APNs send failed — it reports
      // per-target `delivered`/`failed` counts in the body. An all-failed publish
      // (nothing delivered, at least one hard failure) is transient, so re-queue
      // and retry instead of committing dedupe/Live-Activity state, which would
      // drop the content and locally suppress the identical resend.
      const delivered = readOutcomeCount(result, "delivered");
      const suppressed = readOutcomeCount(result, "suppressed");
      const failed = readOutcomeCount(result, "failed");
      const alertOutcomes = readAlertOutcomes(result);
      if (alertOutcomes == null && delivered === 0 && suppressed === 0 && failed > 0) {
        const dropped = requeueAttemptedAlerts();
        deps.store.recordPublishResult({ at: new Date().toISOString(), error: `relay delivered 0 of ${failed} targets` });
        logUndelivered(`0 of ${failed} targets delivered`, dropped);
        scheduleRetry();
        return;
      }
      const alertVerdicts = alertOutcomes == null
        ? null
        : alertAttempts.map((attempt, index) => {
          const outcome = alertOutcomes[index];
          return outcome?.deviceId === attempt.deviceId ? outcome : null;
        });
      const failedAlertCount = alertVerdicts?.filter(
        (outcome) => !outcome?.delivered && !outcome?.suppressed,
      ).length ?? 0;
      if (failedAlertCount > 0) {
        // Retain only failed phone targets. Each successful/suppressed
        // alert-device pair commits independently below, and its phone-scoped
        // relay key cannot suppress the failed phone's retry.
        const retryByKey = new Map<string, { alert: PendingAlert; deviceIds: string[] }>();
        for (const [index, outcome] of alertVerdicts?.entries() ?? []) {
          const attempt = alertAttempts[index];
          if (outcome?.delivered || outcome?.suppressed || !attempt.alert) continue;
          const existing = retryByKey.get(attempt.alert.dedupeKey);
          if (existing) existing.deviceIds.push(attempt.deviceId);
          else retryByKey.set(attempt.alert.dedupeKey, {
            alert: attempt.alert,
            deviceIds: [attempt.deviceId],
          });
        }
        const newerPendingKeys = new Set(pendingAlerts.map((alert) => alert.dedupeKey));
        const retries = retainRetriableAlerts([...retryByKey.values()]
          .filter(({ alert }) => !newerPendingKeys.has(alert.dedupeKey))
          .map(({ alert, deviceIds }) => ({ ...alert, targetDeviceIds: deviceIds })));
        pendingAlerts = [...retries.kept, ...pendingAlerts];
        logUndelivered(`${failedAlertCount} alert target${failedAlertCount === 1 ? "" : "s"} failed`, retries.dropped);
        if (retries.kept.length > 0) scheduleRetry();
      } else {
        undeliveredFailures.clear();
      }
      for (const [index, attempt] of alertAttempts.entries()) {
        const outcome = alertVerdicts?.[index];
        if (
          attempt.alert
          && attempt.fingerprint
          && (alertVerdicts == null || outcome?.delivered || outcome?.suppressed)
        ) {
          const byDevice = lastAlertFingerprintByKey.get(attempt.alert.dedupeKey) ?? new Map<string, string>();
          byDevice.set(attempt.deviceId, attempt.fingerprint);
          lastAlertFingerprintByKey.set(attempt.alert.dedupeKey, byDevice);
        }
      }
      // Every alert item (including the badge-only sync) carries this flush's
      // badge count. Commit it per device from the relay's outcomes: a device
      // whose send failed transiently must stay unsynced so the next flush
      // retries its badge. Suppressed counts as synced (identical content was
      // already delivered); a legacy/mock response without outcomes commits
      // all targeted devices, mirroring the Live Activity commit rule.
      for (const [index, attempt] of alertAttempts.entries()) {
        const outcome = alertVerdicts?.[index];
        if (alertVerdicts == null || outcome?.delivered || outcome?.suppressed) {
          lastSentBadgeByDevice.set(attempt.deviceId, badgeCount);
        }
      }
      const failureMessages = [
        ...(failedAlertCount > 0
          ? [`relay failed ${failedAlertCount} alert target${failedAlertCount === 1 ? "" : "s"}`]
          : []),
      ];
      if (failureMessages.length === 0) {
        deps.store.recordPublishResult({ at: new Date().toISOString() });
      } else {
        deps.store.recordPublishResult({
          at: new Date().toISOString(),
          error: failureMessages.join("; "),
        });
      }
    } catch (error) {
      // A removal is terminal, not transient: re-queueing the alerts and
      // retrying would spin against a relay that will answer 403 forever. The
      // legacy publish route gates server-side too, so this path has to
      // recognise it exactly like the account Activity path does.
      if (error instanceof PushRelayMachineRevokedError) {
        enterMachineRevoked(error);
        return;
      }
      // Re-queue the alerts we attempted so a transient relay failure retries;
      // the relay's dedupeKey suppression makes a resend idempotent.
      requeueAttemptedAlerts();
      deps.store.recordPublishResult({ at: new Date().toISOString(), error: error instanceof Error ? error.message : String(error) });
      logWarn("push.publish_failed", error);
      scheduleRetry();
    }
  };

  const scheduleRetry = (): void => {
    // With no attached scope there is no active work loop to retry. The final
    // detach snapshot is deliberately one-shot/nonblocking; a later attach or
    // heartbeat will naturally reconcile if that best-effort publish failed.
    // A revoked machine has nothing to retry toward at all.
    if (disposed || isMachineRevoked() || scopes.size === 0) return;
    const fireAt = now() + PUBLISH_RETRY_MS;
    if (flushTimer && flushFireAt > 0 && flushFireAt <= fireAt) return;
    if (flushTimer) clearTimeout(flushTimer);
    flushFireAt = fireAt;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushFireAt = 0;
      void runFlush(false);
    }, PUBLISH_RETRY_MS);
  };

  const runFlush = async (presenceOnly = false): Promise<void> => {
    if (disposed || isMachineRevoked()) return;
    if (flushing) {
      if (scopes.size > 0) scheduleFlush(false, !presenceOnly);
      return;
    }
    flushing = true;
    try {
      await flush(presenceOnly);
    } catch (error) {
      logWarn("push.flush_failed", error);
    } finally {
      flushing = false;
      if (finalAttentionSnapshotPending) scheduleFinalAttentionSnapshot();
    }
  };

  const scheduleFinalAttentionSnapshot = (): void => {
    if (disposed || !finalAttentionSnapshotPending || finalAttentionSnapshotQueued) return;
    finalAttentionSnapshotQueued = true;
    queueMicrotask(() => {
      finalAttentionSnapshotQueued = false;
      if (disposed || !finalAttentionSnapshotPending) return;
      // An in-flight flush observes the already-pruned aggregate. Let it
      // complete, then the finally block above schedules this final pass only
      // if another authoritative snapshot is still needed.
      if (flushing) return;
      finalAttentionSnapshotPending = false;
      void runFlush(false);
    });
  };

  const onChatEvent = (scopeKey: string, envelope: AgentChatEventEnvelope): void => {
    const sessionId = envelope.sessionId;
    if (!sessionId) return;
    const event = envelope.event;
    let immediate = false;

    if (event.type === "done" && event.status !== "failed") {
      // Completion of a session that we may never have tracked (no prior event).
      const run = runs.get(sessionId);
      if (!run) return;
    }
    if (SESSION_DESCRIPTION_EVENT_TYPES.has(event.type)) {
      // A tracked run may have a new title to publish; nothing else changes.
      if (runs.has(sessionId)) scheduleFlush(false);
      return;
    }
    const goalNotice = event.type === "system_notice"
      && (event.status === GOAL_REACHED_NOTICE_STATUS || event.status === GOAL_BLOCKED_NOTICE_STATUS);
    if (!goalNotice && CHAT_REPORT_EVENT_TYPES.has(event.type)) {
      // Reported, not worked on: the run (if any) keeps its phase.
      if (runs.has(sessionId)) scheduleFlush(false);
      return;
    }
    if (goalNotice && !runs.has(sessionId)) {
      // A goal verdict lands after the turn that reached it. With no run left
      // to attach it to, the chat is at rest: alert from a settled run.
      setRunPhase(ensureRun(sessionId, scopeKey), "completed");
    }

    const run = ensureRun(sessionId, scopeKey);
    markRunUpdated(run);

    switch (event.type) {
      case "approval_request": {
        // An approval and a question both arrive on this event, and only the
        // request kind tells them apart. Without it every AskUserQuestion was
        // published as `waiting_for_approval`, so the desktop and the phone
        // offered Approve/Deny for something that wants prose — and the answer
        // branch in the item builder was dead code.
        //
        // Resolved through the shared reader, not `event.requestKind` alone:
        // the CLI talks to whatever host is installed, and one that predates
        // the top-level field still carries the kind in `detail.request`. The
        // the transcript reads it the same way. Neither present is an approval,
        // which is what a host with no question support meant.
        const isQuestion = isQuestionKind(approvalRequestKind(event));
        const phase = isQuestion ? "waiting_for_input" : "waiting_for_approval";
        setRunPhase(run, phase);
        run.detail = event.description ?? run.detail;
        run.itemId = event.itemId || null;
        // A subagent's card names it: two subagents asking at once are two
        // alerts, each answering its own card.
        const asker = approvalRequestSubagentName(event);
        if (event.itemId) {
          (run.openCards ??= new Map()).delete(event.itemId);
          run.openCards.set(event.itemId, { phase, detail: event.description ?? null, subagent: asker !== null });
        }
        enqueueAlert({
          sessionId,
          // One alert per card. A re-sent card (same item id) keeps its key, so
          // it does not alert twice; a second card alerts on its own.
          dedupeKey: approvalAlertDedupeKey(sessionId, event.itemId),
          render: () => ({
            title: asker ? `${asker} needs you` : `${runSubject(run)} needs you`,
            body: asker ? `${runSubject(run)} · ${laneTitleLine(run)}` : laneTitleLine(run),
          }),
          deepLink: `${BRAND.LINK_SCHEME_FOR_NEW_LINKS}://session/${sessionId}`,
          threadId: sessionId,
          phase: "waiting",
          interruptionLevel: "time-sensitive",
          itemId: event.itemId || null,
          // The Approve/Deny category is the notification's inline buttons.
          // A question has nothing for them to do, so it ships without them —
          // the same shape `structured_question` below already publishes.
          ...(isQuestion ? {} : { category: APPROVAL_NOTIFICATION_CATEGORY }),
        });
        immediate = true;
        break;
      }
      case "structured_question": {
        setRunPhase(run, "waiting_for_input");
        run.detail = event.question ?? run.detail;
        enqueueAlert({
          sessionId,
          dedupeKey: `alert:${sessionId}:question`,
          render: () => ({ title: `${runSubject(run)} needs you`, body: laneTitleLine(run) }),
          deepLink: `${BRAND.LINK_SCHEME_FOR_NEW_LINKS}://session/${sessionId}`,
          threadId: sessionId,
          phase: "waiting",
          interruptionLevel: "time-sensitive",
        });
        immediate = true;
        break;
      }
      case "pending_input_resolved": {
        run.openCards?.delete(event.itemId);
        // Another card is still open (a second subagent asked): the run keeps
        // waiting, now on the newest card left.
        const remaining = run.openCards ? [...run.openCards.entries()].at(-1) : undefined;
        if (remaining) {
          setRunPhase(run, remaining[1].phase);
          run.itemId = remaining[0];
          run.detail = remaining[1].detail ?? run.detail;
        } else {
          if (run.phase === "waiting_for_approval" || run.phase === "waiting_for_input") {
            // The turn ended while this card waited: land where it ended.
            const ended = run.deferredTerminalPhase;
            run.deferredTerminalPhase = null;
            if (ended) settleRun(run, ended);
            else setRunPhase(run, "running");
          }
          run.itemId = null;
        }
        // An alert still queued for this card would ask about an answered one.
        const cardAlertKey = approvalAlertDedupeKey(sessionId, event.itemId);
        pendingAlerts = pendingAlerts.filter((alert) => alert.dedupeKey !== cardAlertKey);
        // Allow a later prompt for the same card id to alert again.
        clearAlertDedupe(cardAlertKey);
        clearAlertDedupe(`alert:${sessionId}:question`);
        break;
      }
      case "status": {
        if (event.turnStatus !== "started" && !openSubagentCard(run)) run.itemId = null;
        if (event.turnStatus === "started") {
          run.deferredTerminalPhase = null;
          if (isTerminalPhase(run.phase)) setRunPhase(run, "running");
        } else if (event.turnStatus === "failed") {
          settleRun(run, "failed");
          enqueueFailedAlert(run);
        } else if (event.turnStatus === "completed" || event.turnStatus === "interrupted") {
          settleRun(run, "completed");
        }
        break;
      }
      case "done": {
        if (event.status === "failed") {
          settleRun(run, "failed");
          if (!run.model && event.model) run.model = event.model;
          enqueueFailedAlert(run);
        } else {
          settleRun(run, "completed");
        }
        break;
      }
      case "scheduled_work_update": {
        // `background_task` is the only scheduled-work flavour that represents
        // work happening RIGHT NOW; wakeups/crons/loops are future intentions
        // and must not hold a finished run open.
        if (event.kind === "background_task") {
          applyBackgroundTaskUpdate(
            run,
            event.sourceTaskId?.trim() || event.id.trim(),
            event.status,
          );
          break;
        }
        resumeRunOnActivity(run);
        break;
      }
      case "system_notice": {
        if (goalNotice) {
          const reached = event.status === GOAL_REACHED_NOTICE_STATUS;
          // The objective stays off the lock screen, like an error's text.
          enqueueAlert({
            sessionId: run.sessionId,
            dedupeKey: `alert:${run.sessionId}:goal`,
            render: () => ({ title: `${runSubject(run)} ${reached ? "reached its goal" : "is blocked on its goal"}`, body: laneTitleLine(run) }),
            deepLink: `${BRAND.LINK_SCHEME_FOR_NEW_LINKS}://session/${run.sessionId}`,
            threadId: run.sessionId,
            phase: "terminal",
            interruptionLevel: "active",
            fingerprintSalt: event.message,
          });
          immediate = true;
        }
        break;
      }
      default: {
        resumeRunOnActivity(run);
        break;
      }
    }
    if (isTerminalPhase(run.phase)) {
      recentRuns.set(sessionId, snapshotRun(run));
    }

    scheduleFlush(immediate);
  };

  const enqueueFailedAlert = (run: AgentRunState): void => {
    enqueueAlert({
      sessionId: run.sessionId,
      dedupeKey: `alert:${run.sessionId}:failed`,
      // Body deliberately omits error text (redacted like the lock screen).
      render: () => ({ title: `${runSubject(run)} run failed`, body: laneTitleLine(run) }),
      deepLink: `${BRAND.LINK_SCHEME_FOR_NEW_LINKS}://session/${run.sessionId}`,
      threadId: run.sessionId,
      phase: "terminal",
      interruptionLevel: "active",
    });
  };

  /**
   * Terminal runtime state for tracked CLI sessions. Prompt/marker inference
   * must never raise attention: only an explicit `ade chat ask` or a
   * provider-structured pending input may publish `waiting_for_input`.
   */
  const onCliRuntimeSignal = (scopeKey: string, signal: PushCliRuntimeSignal): void => {
    if (disposed || !signal.sessionId) return;
    const existing = runs.get(signal.sessionId);
    const session = scopes.get(scopeKey)?.resolveCliSession?.(signal.sessionId) ?? null;
    // A plain shell is no agent: its output never makes a chat "working".
    if (session?.toolType != null && !isTrackedAgentCliToolType(session.toolType as TerminalToolType)) return;
    const atRest = session?.status !== "running" || signal.runtimeState === "idle";
    if (
      atRest
      && (
        session?.settleOverride === "settled"
        || (session?.settleOverride !== "active" && Boolean(session?.settledAt))
      )
    ) {
      if (existing) {
        existing.itemId = null;
        markRunUpdated(existing);
        setRunPhase(existing, "completed");
        recentRuns.set(signal.sessionId, snapshotRun(existing));
        runs.delete(signal.sessionId);
        dropApprovalAlerts(signal.sessionId);
        pendingAlerts = pendingAlerts.filter((alert) => alert.dedupeKey !== `alert:${signal.sessionId}:question`);
        clearAlertDedupe(`alert:${signal.sessionId}:question`);
        scheduleFlush(true);
      }
      return;
    }
    // Exit/kill phases are owned by onPtyExit (which knows the exit code).
    if (signal.runtimeState === "exited" || signal.runtimeState === "killed") return;
    // A new turn is working: the last turn's parked "completed" no longer
    // applies, so agents that drain mid-turn must not end this one.
    if (
      existing?.kind === "cli"
      && signal.exactTurnState
      && signal.runtimeState === "running"
      && existing.phase === "running"
    ) {
      existing.deferredTerminalPhase = null;
    }
    // The CLI's live agents are this run's background work, as a chat's are:
    // a clean turn end then waits for them before the run reads completed.
    if (existing?.kind === "cli" && signal.backgroundAgentIds && reconcileBackgroundTasks(existing, signal.backgroundAgentIds)) {
      markRunUpdated(existing);
      if (isTerminalPhase(existing.phase)) recentRuns.set(signal.sessionId, snapshotRun(existing));
      scheduleFlush(false);
      // The agents drained and the parked turn end settled: nothing below applies.
      if (existing.phase === "completed") return;
    }
    // Explicit/provider-structured attention owns this phase until the
    // lifecycle event that resolves it. PTY heartbeats are observational and
    // must not erase a real request.
    if (existing?.phase === "waiting_for_input" || existing?.phase === "waiting_for_approval") return;
    // A CLI that reports its own turn ended it: Done, as a chat's turn end is.
    if (signal.exactTurnState && signal.runtimeState === "idle") {
      if (existing?.kind === "chat") return;
      if (existing?.phase === "completed") return;
      if (!existing) return; // a turn nobody saw start leaves nothing to finish
      // The turn already ended and waits on its background agents: an idle
      // heartbeat changes nothing, so it must not rewrite the Live Activity.
      if (existing.phase === "running" && existing.deferredTerminalPhase === "completed") return;
      markRunUpdated(existing);
      settleRun(existing, "completed");
      if (isTerminalPhase(existing.phase)) recentRuns.set(signal.sessionId, snapshotRun(existing));
      scheduleFlush(false);
      return;
    }
    // `idle` = no output for 12s with no OSC prompt marker — we can't prove
    // the CLI is working OR at a prompt, so publish it as `stale` (dimmed,
    // not counted active) instead of overstating it as a live running row.
    const phase: AgentRunPhase = signal.runtimeState === "waiting-input" || signal.runtimeState === "idle"
        ? "stale"
        : "running";
    // Signals re-fire on a ~10s heartbeat; only a phase change is worth a
    // Live Activity update (the run row shows phase, not output).
    if (existing && existing.kind === "cli" && existing.phase === phase) {
      // A `stale` row must keep its `lastActiveAt` frozen at the moment it went
      // stale so `pruneRuns` can retire it RUNNING_TTL_MS later. Refreshing it
      // on every idle heartbeat (idle = no output, not real activity) would
      // reset that 2h clock and hold the stale Live Activity open forever.
      if (phase !== "stale") markRunUpdated(existing);
      return;
    }
    // A chat run with the same session id would mean a chat-owned shell that
    // resolveCliSession failed to filter — never downgrade a chat run.
    if (existing && existing.kind === "chat") return;
    const run = ensureRun(signal.sessionId, scopeKey, "cli");
    markRunUpdated(run);
    setRunPhase(run, phase);
    if (!run.lane) {
      run.lane = scopes.get(scopeKey)?.resolveLaneName?.(signal.laneId) ?? signal.laneId ?? null;
    }
    scheduleFlush(false);
  };

  const onPtyExit = (scopeKey: string, event: PtyExitEvent & { laneId: string }): void => {
    // A user-chosen stop is neither a successful completion nor a failure.
    // The Live Activity wire format has no stopped phase, so retire the row
    // instead of lying with either terminal state.
    if (isUserStoppedExit(event.exitCode)) {
      runs.delete(event.sessionId);
      recentRuns.delete(event.sessionId);
      scheduleFlush(false);
      return;
    }
    // A tracked CLI run in the aggregate reaches its terminal phase here — the
    // runtime signal stream never reports exit codes.
    const run = runs.get(event.sessionId);
    if (run && run.kind === "cli") {
      markRunUpdated(run);
      setRunPhase(run, event.exitCode == null || event.exitCode === 0 ? "completed" : "failed");
      recentRuns.set(run.sessionId, snapshotRun(run));
      scheduleFlush(false);
    }
    // Only surface non-clean exits of tracked CLI sessions — and only ones the
    // user did not cause. A SIGINT/SIGTERM exit is `stopped`, not `failed`: the
    // user pressed Ctrl-C or Stop, so they already know, and pushing an alert
    // about an outcome they chose is exactly what teaches people to ignore
    // alerts. Genuine non-zero failures still notify.
    if (event.exitCode == null || event.exitCode === 0) return;
    const resolveLaneName = scopes.get(scopeKey)?.resolveLaneName;
    const lane = resolveLaneName?.(event.laneId) ?? event.laneId ?? null;
    const body = lane ? `${lane} · exited with code ${event.exitCode}` : `Exited with code ${event.exitCode}`;
    enqueueAlert({
      sessionId: event.sessionId,
      dedupeKey: `alert:${event.sessionId}:cli_ended`,
      render: () => ({ title: "CLI session ended", body }),
      deepLink: `${BRAND.LINK_SCHEME_FOR_NEW_LINKS}://session/${event.sessionId}`,
      threadId: event.sessionId,
      phase: "terminal",
      interruptionLevel: "active",
    });
    scheduleFlush(false);
  };

  /**
   * A deleted session must vanish from Activity now, not at the next reconcile.
   * Dropping the live run and invalidating the roster cache is what makes the
   * following delta emit a tombstone for the row (the protocol-2 delta
   * tombstones every previously published id that is no longer selected).
   */
  const onSessionRemoved = (scopeKey: string, sessionId: string): void => {
    if (disposed || !sessionId) return;
    const live = runs.get(sessionId) ?? recentRuns.get(sessionId) ?? null;
    // A foreign scope's id collision must not delete another project's run.
    if (live && live.scopeKey !== scopeKey) return;
    runs.delete(sessionId);
    recentRuns.delete(sessionId);
    pendingAlerts = pendingAlerts.filter((alert) => alert.sessionId !== sessionId);
    // Its messages link to a chat that no longer exists.
    const messagesKnown = hydrateUserMessages();
    const keptMessages = userMessages.filter(
      (message) => !(message.sessionId === sessionId && message.scopeKey === scopeKey),
    );
    if (keptMessages.length !== userMessages.length) {
      userMessages = keptMessages;
      if (messagesKnown) deps.store.setUserMessages?.(keptMessages);
    }
    // The roster is read from disk behind a 10s cache; without dropping it the
    // deleted row would be republished from the stale snapshot.
    rosterCache = null;
    scheduleFlush(false);
  };

  /**
   * Stable Activity id for a pull request. Repo coordinates ARE the identity —
   * two repos inside one project scope can both have a PR #5 — so an event that
   * arrives without them has no id of its own. It used to degrade to the
   * literal scope `"number"`, which minted a SECOND live item for a PR that
   * already had one under its repo-scoped id. Instead: adopt the existing row
   * when the notification unambiguously refers to it, and otherwise publish
   * nothing rather than a duplicate — the next event carrying repo metadata
   * (prPollingService resolves it) reconciles the PR anyway.
   */
  const prActivityId = (scopeKey: string, notification: PushPrNotification): string | null => {
    const owner = notification.repoOwner?.trim().toLowerCase();
    const repo = notification.repoName?.trim().toLowerCase();
    if (owner && repo) {
      return `pr:${scopeKey}:repo:${encodeURIComponent(owner)}:${encodeURIComponent(repo)}:${notification.prNumber}`;
    }
    const prefix = `pr:${scopeKey}:`;
    const prId = notification.prId?.trim() || null;
    const scoped = [...prActivities.values()].filter((activity) => activity.id.startsWith(prefix));
    const byPrId = prId ? scoped.filter((activity) => activity.prId === prId) : [];
    if (byPrId.length === 1) return byPrId[0]!.id;
    const byNumber = scoped.filter((activity) => activity.prNumber === notification.prNumber);
    return byNumber.length === 1 ? byNumber[0]!.id : null;
  };
  const prDeepLink = (notification: PushPrNotification): string => {
    const owner = notification.repoOwner?.trim();
    const repo = notification.repoName?.trim();
    if (owner && repo) {
      return `${BRAND.LINK_SCHEME_FOR_NEW_LINKS}://pr/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${notification.prNumber}`;
    }
    return `${BRAND.LINK_SCHEME_FOR_NEW_LINKS}://pr/${notification.prNumber}`;
  };
  const removePrActivitiesForScope = (scopeKey: string): boolean => {
    const prefix = `pr:${scopeKey}:`;
    let removed = false;
    for (const id of prActivities.keys()) {
      if (id.startsWith(prefix)) {
        prActivities.delete(id);
        removed = true;
      }
    }
    return removed;
  };

  const onPrNotification = (
    scopeKey: string,
    notification: PushPrNotification,
    resolveLaneName?: (laneId: string) => string | null | undefined,
  ): void => {
    const lane = notification.laneId
      ? (resolveLaneName?.(notification.laneId) ?? notification.laneId)
      : null;
    const activityId = prActivityId(scopeKey, notification);
    if (!activityId) {
      logWarn(
        "attention.pr_activity_id_unresolved",
        new Error(`PR #${notification.prNumber} arrived without repo metadata and no unambiguous existing item`),
      );
      return;
    }
    const existingActivity = prActivities.get(activityId);
    const eventStamp = Math.max(
      now(),
      (existingActivity?.updatedAt ?? -1) + 1,
    );
    prActivities.set(activityId, {
      id: activityId,
      scopeKey,
      prId: notification.prId?.trim() || existingActivity?.prId || null,
      prNumber: notification.prNumber,
      title: notification.prTitle?.trim() || `Pull request #${notification.prNumber}`,
      phase: notification.kind,
      lane,
      // Never let a metadata-less follow-up erase coordinates the row already
      // has — the destination needs owner/repo to open the PR.
      repoOwner: notification.repoOwner?.trim() || existingActivity?.repoOwner || null,
      repoName: notification.repoName?.trim() || existingActivity?.repoName || null,
      updatedAt: eventStamp,
      statusSinceAt: existingActivity?.phase === notification.kind
        ? existingActivity.statusSinceAt
        : eventStamp,
    });
    schedulePrActivityExpiry(eventStamp);

    const copy = prNotificationCopy(notification);
    enqueueAlert({
      sessionId: null,
      dedupeKey: `alert:${activityId}:${notification.kind}`,
      render: () => ({ title: copy.title, body: copy.body }),
      // Deep-link off the merged row so a metadata-less follow-up still routes
      // to the exact repo the row already resolved.
      deepLink: prDeepLink({
        ...notification,
        repoOwner: prActivities.get(activityId)?.repoOwner ?? notification.repoOwner,
        repoName: prActivities.get(activityId)?.repoName ?? notification.repoName,
      }),
      threadId: activityId,
      phase: copy.interruptionLevel === "passive" ? "terminal" : "waiting",
      interruptionLevel: copy.interruptionLevel,
      fingerprintSalt: eventStamp,
    });
    scheduleFlush(false);
  };

  const relayApnsConfigured = async (): Promise<boolean | null> => {
    const nowMs = now();
    if (apnsConfiguredCache && nowMs - apnsConfiguredCache.at < APNS_HEALTH_CACHE_MS) {
      return apnsConfiguredCache.value;
    }
    try {
      const health = await deps.relayClient.health();
      // Shut down while the answer was on its way (the brain exiting, its machine home removed): it writes
      // nothing more, so no relay state is written after `dispose()`.
      if (disposed) return health.apnsConfigured;
      apnsConfiguredCache = { value: health.apnsConfigured, at: nowMs };
      deps.store.recordRelayContact(new Date().toISOString());
      return health.apnsConfigured;
    } catch (error) {
      logWarn("push.health_failed", error);
      // Don't poison the cache for the full 24h TTL on a transient failure —
      // clear it so the next status read re-checks instead of reporting a stale
      // `null` for a day after the relay recovers.
      apnsConfiguredCache = null;
      return null;
    }
  };

  const buildDeliveryStatus = async (deviceId: string | null): Promise<PushDeliveryStatus> => {
    const snapshot = deps.store.getStatusSnapshot();
    const device = deviceId ? deps.store.getDevice(deviceId) : null;
    return {
      publisherEnabled: snapshot.enabled,
      relayUrl: deps.relayClient.baseUrl,
      relayApnsConfigured: await relayApnsConfigured(),
      deviceRegistered: Boolean(device && (device.apnsToken || device.pushToStartToken)),
      registeredDeviceCount: snapshot.registeredDeviceCount,
      lastPublishAt: snapshot.lastPublishAt,
      lastPublishError: snapshot.lastPublishError,
      lastRelayContactAt: snapshot.lastRelayContactAt,
    };
  };

  const detachScope = (scopeKey: string): void => {
    const scope = scopes.get(scopeKey);
    if (!scope) return;
    for (const unsubscribe of scope.unsubscribes.splice(0)) {
      try {
        unsubscribe();
      } catch {
        // ignore listener teardown failures
      }
    }
    scopes.delete(scopeKey);
    // A closed project stops contributing to the aggregate Live Activity.
    let removedContribution = false;
    for (const [sessionId, run] of runs) {
      if (run.scopeKey === scopeKey) {
        runs.delete(sessionId);
        removedContribution = true;
      }
    }
    for (const [sessionId, run] of recentRuns) {
      if (run.scopeKey === scopeKey) {
        recentRuns.delete(sessionId);
        removedContribution = true;
      }
    }
    const removedPrActivities = removePrActivitiesForScope(scopeKey);
    removedContribution = removedContribution || removedPrActivities;
    if (scopes.size === 0) {
      if (removedContribution && !disposed) {
        finalAttentionSnapshotPending = true;
      }
      // Nothing attached — stop the flush loop so no timer lingers. The shared
      // instance stays memoized and resumes when a project re-attaches.
      if (flushTimer) clearTimeout(flushTimer);
      flushTimer = null;
      flushFireAt = 0;
      if (prExpiryTimer) clearTimeout(prExpiryTimer);
      prExpiryTimer = null;
      if (attentionHeartbeatTimer) clearInterval(attentionHeartbeatTimer);
      attentionHeartbeatTimer = null;
      prActivities.clear();
      pendingAlerts = [];
      scheduleFinalAttentionSnapshot();
    } else if (removedContribution) {
      scheduleFlush(false);
    }
  };

  const dispose = (): void => {
    disposed = true;
    for (const scopeKey of [...scopes.keys()]) detachScope(scopeKey);
    if (flushTimer) clearTimeout(flushTimer);
    if (prExpiryTimer) clearTimeout(prExpiryTimer);
    if (attentionHeartbeatTimer) clearInterval(attentionHeartbeatTimer);
    flushTimer = null;
    prExpiryTimer = null;
    attentionHeartbeatTimer = null;
  };

  return {
    /** Warm the APNs-configured cache. Idempotent; safe to call per scope. */
    async start(): Promise<void> {
      if (disposed || warmed) return;
      warmed = true;
      // On the next turn: the relay health request builds a TLS context
      // synchronously (about 30 ms on Windows), and start() runs inside a
      // project's open, which already holds the event loop.
      setImmediate(() => {
        if (!disposed) void relayApnsConfigured().catch(() => {});
      });
      reconcilePending = true;
      scheduleFlush(true);
    },

    /**
     * Terminal removal state for this machine. Callers should present it as
     * "this machine was removed from your ADE account", never as a retryable
     * network failure.
     */
    getMachineRevocation(): { revoked: boolean; revokedAt: string | null } {
      return {
        revoked: isMachineRevoked(),
        revokedAt: deps.store.getStatusSnapshot().machineRevokedAt ?? null,
      };
    },

    /**
     * Lift the removal after the account directory accepted a deliberate
     * re-pair. Clears BOTH halves — the durable `machineRevokedAt` a restart
     * would re-read, and this process's in-memory latch — so delivery resumes
     * in the running brain. Clearing only the durable half would leave the
     * machine on the account roster but mute until the next restart, which is
     * worse than an honest removal; only a caller that has just seen a
     * successful pairing publish may call it.
     */
    clearMachineRevocation(): void {
      deps.store.clearMachineRevoked?.();
      // The store just answered, and the answer is "not revoked".
      machineRevokedPending = false;
      if (!machineRevoked) return;
      machineRevoked = false;
      // Everything published before the removal was dropped, so the next flush
      // must be a full reconcile rather than a delta against a stale baseline.
      reconcilePending = true;
      // `enterMachineRevoked` tore down all three timers. `flushTimer` comes
      // back with the immediate flush below and `prExpiryTimer` re-arms itself
      // on the flush path, but the heartbeat is otherwise only ever created by
      // `attachSources` — without this the periodic liveness republish would
      // stay dead until a new scope attached or the brain restarted.
      if (!disposed && !attentionHeartbeatTimer && scopes.size > 0) {
        attentionHeartbeatTimer = setInterval(
          () => scheduleFlush(false, false),
          ATTENTION_HEARTBEAT_MS,
        );
        attentionHeartbeatTimer.unref?.();
      }
      deps.logger.info?.("attention.machine_revocation_cleared", {});
      if (!disposed && warmed) scheduleFlush(true);
    },

    setActivityRosterProvider(
      provider: PushPublisherDeps["activityRosterProvider"],
    ): void {
      if (activityRosterProvider === provider) return;
      activityRosterProvider = provider ?? null;
      rosterCache = null;
      reconcilePending = true;
      if (warmed && scopes.size > 0) scheduleFlush(true);
    },

    /**
     * Wire one project scope's signal sources into the shared publisher. Returns
     * a detach function; the aggregate merges runs across all attached scopes.
     */
    attachSources(scopeKey: string, sources: PushPublisherSources): () => void {
      if (disposed) return () => {};
      // Replace any prior attachment for this scope (idempotent re-attach).
      detachScope(scopeKey);
      const scopeUnsubscribes: Array<() => void> = [];
      if (sources.agentChatService) {
        scopeUnsubscribes.push(sources.agentChatService.subscribeToEvents((env) => onChatEvent(scopeKey, env)));
      }
      if (sources.ptyService) {
        scopeUnsubscribes.push(sources.ptyService.onExit((event) => onPtyExit(scopeKey, event)));
      }
      if (sources.subscribePrNotifications) {
        scopeUnsubscribes.push(sources.subscribePrNotifications((notification) => {
          onPrNotification(scopeKey, notification, sources.resolveLaneName);
        }));
      }
      if (sources.subscribeSessionRemovals) {
        scopeUnsubscribes.push(sources.subscribeSessionRemovals((sessionId) => {
          onSessionRemoved(scopeKey, sessionId);
        }));
      }
      scopes.set(scopeKey, {
        agentChatService: sources.agentChatService ?? null,
        onDesktopAlert: sources.onDesktopAlert ?? null,
        resolveLaneName: sources.resolveLaneName,
        resolveCliSession: sources.resolveCliSession,
        projectName: sources.projectName?.trim() || `${BRAND.NAME} project`,
        projectRoot: sources.projectRoot?.trim() || null,
        unsubscribes: scopeUnsubscribes,
      });
      if (!attentionHeartbeatTimer) {
        attentionHeartbeatTimer = setInterval(
          () => scheduleFlush(false, false),
          ATTENTION_HEARTBEAT_MS,
        );
        attentionHeartbeatTimer.unref?.();
      }
      return () => detachScope(scopeKey);
    },

    /**
     * Entry point for ptyService's onSessionRuntimeSignal callback (a
     * create-time hook, not a subscription — bootstrap forwards it here).
     */
    handleCliRuntimeSignal(scopeKey: string, signal: PushCliRuntimeSignal): void {
      onCliRuntimeSignal(scopeKey, signal);
    },

    handleSessionAttentionRequested(
      scopeKey: string,
      request: PushSessionAttentionRequest,
    ): void {
      if (disposed || !request.sessionId) return;
      const run = ensureRun(request.sessionId, scopeKey, request.kind);
      run.title = request.title.trim() || `${BRAND.NAME} session`;
      run.lane = request.laneId
        ? scopes.get(scopeKey)?.resolveLaneName?.(request.laneId) ?? request.laneId
        : run.lane;
      run.detail = request.message;
      markRunUpdated(run);
      setRunPhase(run, "waiting_for_input");
      run.metaResolved = true;
      // An explicit ask supersedes any pending approval on the same session:
      // clear the stale approval item + its queued alert/dedupe so the next
      // flush can't pair obsolete approval state with the new question.
      run.itemId = null;
      dropApprovalAlerts(request.sessionId);
      clearAlertDedupe(`alert:${request.sessionId}:question`);
      enqueueAlert({
        sessionId: request.sessionId,
        dedupeKey: `alert:${request.sessionId}:question`,
        render: () => ({
          title: request.alertTitle?.trim() || `${runSubject(run)} needs you`,
          body: request.alertBody?.trim() || request.message,
        }),
        deepLink: `${BRAND.LINK_SCHEME_FOR_NEW_LINKS}://session/${request.sessionId}`,
        threadId: request.sessionId,
        phase: "waiting",
        interruptionLevel: "time-sensitive",
      });
      scheduleFlush(true);
    },

    /**
     * A one-off alert that is not a chat's "needs you": a move to another
     * machine landed or failed while the person wasn't watching, or a new
     * cloud computer waits for the person to approve it joining. Plain
     * title/body/deep link through the same alert queue; no run state changes.
     * With no chat (`sessionId` null) the alert needs its own deep link, and
     * only the device-wide rules apply.
     */
    handleSessionNotice(notice: {
      sessionId: string | null;
      dedupeKey: string;
      title: string;
      body: string | null;
      deepLink?: string | null;
    }): void {
      const sessionId = notice.sessionId?.trim() || null;
      if (disposed || (!sessionId && !notice.deepLink)) return;
      enqueueAlert({
        sessionId,
        dedupeKey: sessionId ? `alert:${sessionId}:${notice.dedupeKey}` : `alert:machine:${notice.dedupeKey}`,
        render: () => ({ title: notice.title, body: notice.body }),
        deepLink: notice.deepLink ?? `${BRAND.LINK_SCHEME_FOR_NEW_LINKS}://session/${sessionId}`,
        threadId: sessionId,
        phase: "terminal",
        interruptionLevel: "active",
        standalone: true,
      });
      scheduleFlush(true, false);
    },

    handleSessionAttentionResolved(scopeKey: string | null, sessionId: string): void {
      if (disposed || !sessionId) return;
      const run = runs.get(sessionId);
      if (!run || (scopeKey != null && run.scopeKey !== scopeKey)) return;
      if (run.phase !== "waiting_for_input" && run.phase !== "waiting_for_approval") return;
      run.itemId = null;
      markRunUpdated(run);
      setRunPhase(run, "running");
      dropApprovalAlerts(sessionId);
      pendingAlerts = pendingAlerts.filter((alert) => alert.dedupeKey !== `alert:${sessionId}:question`);
      clearAlertDedupe(`alert:${sessionId}:question`);
      scheduleFlush(true);
    },

    handleSessionSettled(scopeKey: string | null, sessionId: string): void {
      if (disposed || !sessionId) return;
      const run = runs.get(sessionId);
      if (!run || (scopeKey != null && run.scopeKey !== scopeKey)) return;
      run.itemId = null;
      markRunUpdated(run);
      setRunPhase(run, "completed");
      recentRuns.set(sessionId, snapshotRun(run));
      runs.delete(sessionId);
      dropApprovalAlerts(sessionId);
      pendingAlerts = pendingAlerts.filter((alert) => alert.dedupeKey !== `alert:${sessionId}:question`);
      clearAlertDedupe(`alert:${sessionId}:question`);
      scheduleFlush(true);
    },

    /** Force a flush soon (e.g. right after a device registers). */
    poke(): void {
      scheduleFlush(true);
    },

    async handleDeviceRegistered(registration: PushDeviceRegistration): Promise<PushDeliveryStatus> {
      await latchRevocation(() => deps.relayClient.claim());
      await latchRevocation(() => deps.relayClient.registerDevice(registration));
      deps.store.upsertDevice(registration);
      deps.store.recordRelayContact(new Date().toISOString());
      // A freshly registered device should pick up any live run immediately.
      this.poke();
      return buildDeliveryStatus(registration.deviceId);
    },

    async handleLiveActivityToken(report: PushLiveActivityTokenReport): Promise<void> {
      await latchRevocation(() => deps.relayClient.claim());
      await latchRevocation(() => deps.relayClient.reportLiveActivityToken({
        deviceId: report.deviceId,
        activityId: report.activityId,
        token: report.token ?? "",
      }));
      deps.store.recordRelayContact(new Date().toISOString());
      // An update/end published before this token arrived had no APNs target
      // and was left uncommitted — resend now so the activity catches up.
      if (report.token) this.poke();
    },

    async handleUnregister(deviceId: string): Promise<void> {
      try {
        await deps.relayClient.unregisterDevice(deviceId);
      } catch (error) {
        logWarn("push.unregister_failed", error);
      }
      deps.store.removeDevice(deviceId);
      lastSentBadgeByDevice.delete(deviceId);
    },

    setPrefs(deviceId: string, prefs: PushNotificationPrefs): boolean {
      return deps.store.setPrefs(deviceId, prefs) != null;
    },

    setEnabled(enabled: boolean): void {
      deps.store.setEnabled(enabled);
    },

    getDeliveryStatus(deviceId: string | null): Promise<PushDeliveryStatus> {
      return buildDeliveryStatus(deviceId);
    },

    async getAttentionSnapshot(
      since = 0,
      streamId?: string | null,
    ): Promise<AttentionSnapshot> {
      const snapshot = await deps.relayClient.getAttentionSnapshot?.(since, streamId);
      return snapshot ?? {
        contractVersion: ATTENTION_CONTRACT_VERSION,
        streamId: null,
        revision: 0,
        generatedAt: new Date(now()).toISOString(),
        items: [],
        tombstones: [],
      };
    },

    /**
     * This machine's own Activity. `includeMessages` is for readers that know
     * the `message` kind; every older reader rejects a snapshot carrying it.
     */
    async getMachineAttentionSnapshot(options: { includeMessages?: boolean } = {}): Promise<AttentionSnapshot> {
      const nowMs = now();
      const { machineKey } = deps.store.getOrCreateIdentity();
      const built = mergeMachineAcknowledgments(
        await buildAttentionItems(
          nowMs,
          activityProtocol != null && activityProtocol >= 2,
          options.includeMessages === true ? liveUserMessages(nowMs) : [],
        ),
      );
      const items = selectActivityRoster(built).selected;
      const accountMachineIdentity = deps.getAccountMachineIdentity?.() ?? null;
      const accountOwnerId = deps.getAccountOwnerId?.()?.trim() || null;
      // An item-less snapshot still has to describe this machine, and it has to
      // describe it identically to the items — same two-key identity, so a
      // reader grouping on `accountMachineKey` does not see an empty machine
      // split away from its own rows.
      const machine = items[0]?.machine ?? attentionMachineRef({
        machineKey,
        accountMachineIdentity,
        machineName: machineName(),
        lastSeenAtMs: nowMs,
      });
      lastMachineSnapshotItems.clear();
      for (const item of items) lastMachineSnapshotItems.set(item.id, item);
      lastMachineSnapshotAccountOwnerId = accountOwnerId;
      return {
        contractVersion: ATTENTION_CONTRACT_VERSION,
        scope: "machine",
        accountOwnerId,
        streamId: `machine:${machineKey}`,
        revision: items.reduce(
          (revision, item) => Math.max(revision, item.revision),
          0,
        ),
        generatedAt: new Date(nowMs).toISOString(),
        machines: [machine],
        items,
        tombstones: [],
      };
    },

    async acknowledgeAttention(args: {
      itemIds: string[];
      seenAt?: string;
      dismissedAt?: string | null;
    }): Promise<void> {
      await deps.relayClient.acknowledgeAttention?.(args);
    },

    /**
     * Acknowledge machine-scope Activity items by id.
     *
     * There is deliberately no revision fence here any more. `seen` and
     * `dismissed` are monotonic and idempotent, so the lost-update the fence
     * guarded against cannot happen — while the item `revision` is the run's
     * `lastActiveAt`, which advances on every publish. Any actively-running
     * item was therefore stale inside the renderer's 15 s poll window, and
     * "Clear all" failed before the request ever left the machine.
     *
     * `sourceRevisions` stays on the signature (callers still send it) but is
     * advisory: it only raises the durable record's revision floor. Unknown ids
     * are reported back as `skipped` rather than throwing, so one bad id in a
     * bulk clear cannot reject the whole batch. The never-revive-a-tombstoned-
     * item guarantee is unaffected: `reconcileMachineAcknowledgments` only ever
     * transmits acks for items present in the freshly built item set, so an ack
     * for a swept row is never sent.
     */
    async acknowledgeMachineAttention(args: {
      itemIds: string[];
      sourceRevisions: Record<string, number>;
      expectedAccountOwnerId: string | null;
      seenAt?: string;
      dismissedAt?: string | null;
    }): Promise<{ acknowledged: string[]; skipped: string[] }> {
      const currentAccountOwnerId = deps.getAccountOwnerId?.()?.trim() || null;
      const expectedAccountOwnerId = args.expectedAccountOwnerId?.trim() || null;
      // Account-owner fences stay: they prevent acking one account's items with
      // another's identity, which is a real correctness boundary, not staleness.
      if (expectedAccountOwnerId !== currentAccountOwnerId) {
        throw new Error(
          `The ${BRAND.NAME} account changed after this machine Activity snapshot loaded. Refresh and try again.`,
        );
      }
      if (lastMachineSnapshotAccountOwnerId !== currentAccountOwnerId) {
        throw new Error(
          `Refresh machine Activity after changing ${BRAND.NAME} accounts, then try again.`,
        );
      }
      const updatedAt = new Date(now()).toISOString();
      const seenAt = args.seenAt?.trim() || updatedAt;
      if (Number.isNaN(Date.parse(seenAt))) {
        throw new Error("Activity seenAt must be an ISO timestamp.");
      }
      if (
        typeof args.dismissedAt === "string"
        && Number.isNaN(Date.parse(args.dismissedAt))
      ) {
        throw new Error("Activity dismissedAt must be an ISO timestamp.");
      }
      const acknowledged: Array<{ id: string; revision: number }> = [];
      const skipped: string[] = [];
      for (const itemId of args.itemIds) {
        const item = lastMachineSnapshotItems.get(itemId);
        if (!item) {
          // Not in this machine's latest snapshot — nothing to ack against, but
          // the rest of the batch still commits.
          skipped.push(itemId);
          continue;
        }
        acknowledged.push({
          id: item.id,
          // Take the highest revision either side has seen so the durable
          // record is never written behind what the relay already stored.
          revision: Math.max(item.revision, args.sourceRevisions[item.id] ?? 0),
        });
      }
      if (acknowledged.length > 0) {
        // One batch, one durable write: a bulk clear must not decay into N
        // independent races over the pending-acknowledgment map.
        deps.store.recordAttentionAcknowledgments?.({
          items: acknowledged,
          accountOwnerId: currentAccountOwnerId,
          seenAt,
          ...(args.dismissedAt === null || typeof args.dismissedAt === "string"
            ? { dismissedAt: args.dismissedAt }
            : {}),
          updatedAt,
        });
        // Reconcile only after the normal Attention publish path has made the
        // source revision available to the account relay. An immediate ack can
        // succeed against zero rows and falsely clear the durable pending state.
        scheduleFlush(true);
      }
      return { acknowledged: acknowledged.map((item) => item.id), skipped };
    },

    async reportAttentionPresence(presence: AttentionPresence): Promise<void> {
      await deps.relayClient.reportAttentionPresence?.(presence);
    },

    /**
     * A push the caller wrote (`ade notify`, an agent, an automation step),
     * sent as this machine so a phone that muted this machine stays quiet.
     */
    async sendCustomNotification(notification: {
      title: string;
      body?: string | null;
      deepLink?: string | null;
      /** The canonical project a chat or PR link belongs to. */
      projectId?: string | null;
      /** A DAEX scout's push (`botPush.ts`): the setting the relay filters it by. */
      kind?: "needs_you" | "message" | null;
    }): Promise<AccountNotificationResult> {
      const { projectId, ...rest } = notification;
      const project = projectId ? [...scopes.entries()].find(([key, scope]) =>
        key === projectId || canonicalProjectId(scope.projectRoot) === projectId)?.[1] : undefined;
      return await deps.relayClient.sendAccountNotification({
        ...rest,
        deepLink: rest.deepLink
          ? stampCustomNotificationLinkOwner(rest.deepLink, {
            accountMachineKey: deps.getAccountMachineIdentity?.()?.machineKey,
            projectId,
          })
          : null,
        machineKey: deps.store.getOrCreateIdentity().machineKey,
        projectSettingsKey: projectSettingsKey(project?.projectRoot) ?? projectId,
      });
    },

    /**
     * A message an agent sends the user from its chat (`ade notify` run inside
     * a chat). The chat shows "Notified you", and the message becomes an
     * Activity Inbox row on every signed-in device and a
     * push the relay delivers like any other alert — muted chats, quiet hours,
     * notifications off and "at the computer" all apply — and it never changes
     * the chat's own state.
     *
     * Returns null when no chat with that id is attached to this brain, so the
     * caller can fall back to a plain push.
     */
    async sendChatMessage(args: {
      sessionId: string;
      title: string;
      body?: string | null;
      /** The scope to look in first (the caller's project), when known. */
      scopeKey?: string | null;
    }): Promise<ChatMessageSendResult | null> {
      const sessionId = args.sessionId.trim();
      const title = args.title.trim();
      const body = args.body?.trim() || null;
      if (!sessionId || !title) return null;
      const scopeKeys = [...scopes.keys()].sort((left, right) =>
        (left === args.scopeKey ? 0 : 1) - (right === args.scopeKey ? 0 : 1));
      let found: { scopeKey: string; scope: AttachedScope; summary: AgentChatSessionSummary } | null = null;
      let lookupError: unknown = null;
      for (const scopeKey of scopeKeys) {
        const scope = scopes.get(scopeKey);
        if (!scope?.agentChatService) continue;
        try {
          const summary = await scope.agentChatService.getSessionSummary(sessionId);
          if (summary) {
            found = { scopeKey, scope, summary };
            break;
          }
        } catch (error) {
          logWarn("attention.chat_message_lookup_failed", error);
          lookupError = error;
        }
      }
      // A failed read is not "this chat is elsewhere": falling back to a plain
      // push would skip the chat's line, its Inbox row and its mute.
      if (!found && lookupError) {
        throw new Error(`${BRAND.NAME} could not read this chat to send its notification. Try again in a moment.`);
      }
      if (!found) return null;

      const nowMs = now();
      const live = liveUserMessages(nowMs);
      const lastHour = live.filter((message) => nowMs - Date.parse(message.sentAt) < HOUR_MS);
      const chatLastHour = lastHour.filter((message) => message.sessionId === sessionId);
      const repeat = chatLastHour.find((message) =>
        nowMs - Date.parse(message.sentAt) < USER_MESSAGE_REPEAT_WINDOW_MS
        && message.title === title
        && message.body === body);
      if (repeat) return { status: "repeat", messageId: repeat.id, sessionId };
      if (chatLastHour.length >= USER_MESSAGES_PER_CHAT_PER_HOUR) {
        return {
          status: "rate_limited",
          sessionId,
          limit: USER_MESSAGES_PER_CHAT_PER_HOUR,
          scope: "chat",
          retryAfterSeconds: retryAfterSeconds(chatLastHour.map((message) => Date.parse(message.sentAt)), nowMs),
        };
      }
      if (lastHour.length >= USER_MESSAGES_PER_MACHINE_PER_HOUR) {
        return {
          status: "rate_limited",
          sessionId,
          limit: USER_MESSAGES_PER_MACHINE_PER_HOUR,
          scope: "machine",
          retryAfterSeconds: retryAfterSeconds(lastHour.map((message) => Date.parse(message.sentAt)), nowMs),
        };
      }

      const { summary, scope, scopeKey } = found;
      const chatTitle = summary.title?.trim() || null;
      const message: StoredUserMessage = {
        id: randomUUID(),
        sessionId,
        scopeKey,
        title,
        body,
        chatTitle,
        laneId: summary.laneId || null,
        laneName: scope.resolveLaneName?.(summary.laneId) ?? null,
        provider: providerDisplayName(summary.provider),
        model: summary.model ?? null,
        sentAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + USER_MESSAGE_TTL_MS).toISOString(),
      };
      userMessages = [...live, message].slice(-USER_MESSAGES_KEPT);
      // While the stored set is unknown it stays in memory; the first read
      // that works merges it in (`hydrateUserMessages`).
      if (!userMessagesPending) deps.store.setUserMessages?.(userMessages);
      scheduleFlush(true);
      try {
        scope.agentChatService?.recordUserNotification?.({ sessionId, title, body });
      } catch (error) {
        // The message is already out; a missing transcript line is not worth failing it.
        logWarn("attention.user_notification_notice_failed", error);
      }
      const itemId = userMessageItemId(deps.store.getOrCreateIdentity().machineKey, message.id);
      emitDesktopAlert({
        itemId,
        kind: "message",
        sessionId,
        projectId: scopeKey,
        canonicalProjectId: canonicalProjectId(scope.projectRoot),
        projectSettingsKey: projectSettingsKey(scope.projectRoot),
        projectRoot: scope.projectRoot,
        title,
        body,
        at: message.sentAt,
      });
      return {
        status: "sent",
        messageId: message.id,
        itemId,
        sessionId,
        chatTitle,
        accountSignedIn: Boolean(deps.getAccountOwnerId?.()?.trim()),
      };
    },

    async getAttentionPreferences(accountOwnerId: string): Promise<AttentionPreferences> {
      return await deps.relayClient.getAttentionPreferences?.(accountOwnerId)
        ?? DEFAULT_ATTENTION_PREFERENCES;
    },

    async putAttentionPreferences(
      accountOwnerId: string,
      preferences: AttentionPreferences,
    ): Promise<void> {
      await deps.relayClient.putAttentionPreferences?.(accountOwnerId, preferences);
    },

    async putAttentionMachinePreferences(
      accountOwnerId: string,
      machineKey: string,
      preferences: Partial<AttentionPreferenceScope>,
    ): Promise<void> {
      await deps.relayClient.putActivityMachinePreferences?.(
        accountOwnerId,
        machineKey,
        preferences,
      );
    },

    dispose,

    /**
     * Daemon-exit path: stop scheduled flushes, then dispose. The account-wide
     * Live Activity belongs to the relay, which ends it when no agent is
     * active, so this machine has nothing to end.
     */
    async shutdown(): Promise<void> {
      if (flushTimer) clearTimeout(flushTimer);
      flushTimer = null;
      flushFireAt = 0;
      dispose();
    },

    // Exposed for tests / diagnostics.
    _debug: {
      runs,
      getPendingAlerts: () => pendingAlerts,
      onChatEvent,
      onPtyExit,
      onPrNotification,
      onSessionRemoved,
      flushNow: () => flush(),
    },
  };
}

export type PushPublisherService = ReturnType<typeof createPushPublisherService>;

const sharedPublishers = new Map<string, PushPublisherService>();

/**
 * Machine-level singleton keyed by the push-identity file path. Every project
 * scope in the multi-project daemon shares one publisher — and thus one relay
 * identity and one aggregate "agent-runs" Live Activity — so a run in project B
 * can't clobber or end the phone's activity for project A. Per-project signals
 * are wired in per scope via `attachSources`.
 */
export function getSharedPushPublisherService(
  key: string,
  makeDeps: () => PushPublisherDeps,
): PushPublisherService {
  let existing = sharedPublishers.get(key);
  if (!existing) {
    existing = createPushPublisherService(makeDeps());
    sharedPublishers.set(key, existing);
  }
  return existing;
}

/**
 * Read-only lookup for shutdown paths: returns the shared publisher only if a
 * project scope already created it — never mints one just to dispose it.
 */
export function peekSharedPushPublisherService(key: string): PushPublisherService | undefined {
  return sharedPublishers.get(key);
}
