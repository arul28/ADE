import type { AgentChatUsageLimitResume, SessionSettleOverride, TerminalRuntimeState, TerminalSessionStatus, TerminalSessionSummary, TerminalToolType } from "../../shared/types";
import {
  backgroundWorkFromSummary,
  canonicalSessionState,
  canonicalStatusBucket,
  isSessionFiledAsSnoozed,
  type CanonicalSessionState,
  type SessionBackgroundWork,
  type SessionBadge,
} from "../../shared/sessionCanonicalState";
import {
  sessionStatusPresentation,
  sessionTurnStallMs,
  turnSilenceAnchorMs,
  SESSION_TONE_DOT_CLASS,
  type SessionStatusOverlay,
  type SessionStatusPresentation,
} from "../../shared/sessionStatusPresentation";
import type { CanonicalSessionPhase } from "../../shared/sessionCanonicalState";
import { isChatToolType } from "./sessions";

export type TerminalRunIndicatorState = "none" | "running-active" | "running-needs-attention";
export type SessionStatusFilter = "all" | "running" | "awaiting-input" | "ended" | "settled";
export type SessionStatusBucket = Exclude<SessionStatusFilter, "all">;
export type SessionFilingBucket = SessionStatusBucket | "snoozed";

/**
 * App-wide rollup for the Work tab indicator and the dock badge.
 *
 * Deliberately has NO per-lane breakdown. It used to carry a `byLaneId` map
 * that nothing ever read: the Lanes tab gets its per-lane rollup from
 * `laneListSnapshotService.summarizeLaneRuntime` in the main process, which is
 * also what the synced lane list and mobile use. Keeping a second, unread
 * derivation here meant two answers to "is this lane busy" that could disagree
 * the moment either moved — so the unread one is gone rather than wired up, and
 * the main-process rollup stays the single per-lane source.
 */
export type TerminalAttentionSummary = {
  runningCount: number;
  activeCount: number;
  needsAttentionCount: number;
  indicator: TerminalRunIndicatorState;
};

// The OSC body stops at ESC, so it ends at the first ST: a greedy body ran
// to the last one and ate the text between OSC 8 hyperlinks.
const OSC_REGEX = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\|(?=\u001b))/g;
const APC_REGEX = /\u001b_[\s\S]*?(?:\u0007|\u001b\\)/g;
const DCS_REGEX = /\u001bP[\s\S]*?(?:\u0007|\u001b\\)/g;
const PM_REGEX = /\u001b\^[\s\S]*?(?:\u0007|\u001b\\)/g;
const CSI_REGEX = /\u001b\[[0-?]*[ -/]*[@-~]/g;
const CHARSET_REGEX = /\u001b[\(\)][0-9A-Za-z]/g;
const TWO_CHAR_ESC_REGEX = /\u001b(?:[@-Z\\-_]|[0-9=>])/g;

const IDLE_ATTENTION_TOOL_TYPES = new Set<TerminalToolType>([
  "claude",
  "codex",
  "cursor-cli",
  "droid",
  "opencode",
  "pi",
  "muse",
  "claude-orchestrated",
  "codex-orchestrated",
  "opencode-orchestrated",
  "aider",
  "continue",
]);

function idleRuntimeNeedsAttention(toolType?: TerminalToolType | null): boolean {
  if (isChatToolType(toolType)) return true;
  return Boolean(toolType && IDLE_ATTENTION_TOOL_TYPES.has(toolType));
}

function normalizeInlineWhitespace(raw: string): string {
  if (!raw) return "";
  return raw.replace(/\t/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Rule characters repeated as a separator — `----`, `====`, `━━━━`, a markdown
 * `---`, a banner of `####`. Agents and CLIs emit these constantly.
 *
 * Verbatim, a run like this fills a sidebar row edge to edge and renders as a
 * horizontal line struck through the card, which reads as a broken layout
 * rather than as text. Collapsing each run to a single character keeps the
 * preview honest (the separator WAS there) without letting it draw furniture.
 *
 * Deliberately not a blanket "collapse any repeated character": real output
 * legitimately contains `...`, `!!!`, and `???`, and flattening those would
 * change the tone of a message rather than just its geometry.
 */
const RULE_RUN_REGEX = /([-=_~*#—–─-╿])\1{3,}/g;

function collapseRuleRuns(raw: string): string {
  return raw.replace(RULE_RUN_REGEX, "$1");
}

export function sanitizeTerminalInlineText(raw: string | null | undefined, maxChars = 220): string {
  if (!raw) return "";
  const stripped = raw
    .replace(OSC_REGEX, "")
    .replace(APC_REGEX, "")
    .replace(DCS_REGEX, "")
    .replace(PM_REGEX, "")
    .replace(CSI_REGEX, "")
    .replace(CHARSET_REGEX, "")
    .replace(TWO_CHAR_ESC_REGEX, "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  const normalized = normalizeInlineWhitespace(collapseRuleRuns(stripped));
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

function indicatorFromCounts(runningCount: number, needsAttentionCount: number): TerminalRunIndicatorState {
  if (runningCount <= 0) return "none";
  if (needsAttentionCount > 0) return "running-needs-attention";
  return "running-active";
}

export type SessionCanonicalUiInput = {
  status: TerminalSessionStatus;
  lastOutputPreview: string | null;
  runtimeState?: TerminalRuntimeState;
  toolType?: TerminalToolType | null;
  pendingInputItemId?: string | null;
  attentionSource?: TerminalSessionSummary["attentionSource"];
  lastActivityAt?: string | null;
  exitCode?: number | null;
  settledAt?: string | null;
  settleOverride?: SessionSettleOverride | null;
  attentionRequestedAt?: string | null;
  lastTurnFailedAt?: string | null;
  nextWakeAt?: string | null;
  /**
   * Host-computed usage-limit resume state, when the summary carries one. The
   * row forwards it verbatim to `sessionStatusPresentation`, which owns what it
   * means — a chat waiting out a published reset must not paint the red dot
   * that means "it broke".
   */
  usageLimitResume?: AgentChatUsageLimitResume | null;
  chatActivityMode?: TerminalSessionSummary["chatActivityMode"];
  activityStatus?: TerminalSessionSummary["activityStatus"];
  currentTurnStartedAt?: TerminalSessionSummary["currentTurnStartedAt"];
  activeBackgroundTaskCount?: number;
  backgroundWork?: SessionBackgroundWork | null;
  activePrWatch?: TerminalSessionSummary["activePrWatch"];
  /** Live-turn open work (host fold); see `sessionTurnStallMs`. */
  turnOpenWorkCount?: number;
  /** A tracked CLI waits on its sign-in (`TerminalSessionSummary.signInNeeded`). */
  signInNeeded?: TerminalSessionSummary["signInNeeded"];
  /** A resting chat whose last turn was stopped reads Stopped (`TerminalSessionSummary.lastTurnInterrupted`). */
  lastTurnInterrupted?: boolean;
  /** A tracked CLI that has run no turn yet (`TerminalSessionSummary.awaitingFirstPrompt`). */
  awaitingFirstPrompt?: boolean;
  nowMs?: number;
};

/**
 * Project a session summary onto the canonical-state input — the ONE place
 * that knows which summary fields feed the state machine, so call sites can't
 * drift as fields are added.
 */
export function canonicalInputFromSummary(session: TerminalSessionSummary): SessionCanonicalUiInput {
  return {
    status: session.status,
    lastOutputPreview: session.lastOutputPreview,
    runtimeState: session.runtimeState,
    toolType: session.toolType,
    pendingInputItemId: session.pendingInputItemId,
    attentionSource: session.attentionSource,
    lastActivityAt: session.lastActivityAt,
    exitCode: session.exitCode,
    settledAt: session.settledAt,
    settleOverride: session.settleOverride,
    attentionRequestedAt: session.attentionRequestedAt,
    lastTurnFailedAt: session.lastTurnFailedAt,
    nextWakeAt: session.nextWakeAt,
    usageLimitResume: session.usageLimitResume,
    chatActivityMode: session.chatActivityMode,
    activityStatus: session.activityStatus,
    currentTurnStartedAt: session.currentTurnStartedAt,
    activeBackgroundTaskCount: session.activeBackgroundTaskCount,
    backgroundWork: backgroundWorkFromSummary(session),
    activePrWatch: session.activePrWatch,
    turnOpenWorkCount: session.turnOpenWorkCount,
    signInNeeded: session.signInNeeded ?? null,
    awaitingFirstPrompt: session.awaitingFirstPrompt === true,
    ...(session.lastTurnInterrupted ? { lastTurnInterrupted: true } : {}),
  };
}

export function sessionCanonicalUiState(session: SessionCanonicalUiInput): CanonicalSessionState {
  return canonicalSessionState({
    status: session.status,
    runtimeState: session.runtimeState ?? null,
    toolType: session.toolType ?? null,
    pendingInputItemId: session.pendingInputItemId ?? null,
    attentionSource: session.attentionSource ?? null,
    lastOutputPreview: session.lastOutputPreview,
    lastActivityAt: session.lastActivityAt ?? null,
    exitCode: session.exitCode ?? null,
    settledAt: session.settledAt ?? null,
    settleOverride: session.settleOverride ?? null,
    attentionRequestedAt: session.attentionRequestedAt ?? null,
    lastTurnFailedAt: session.lastTurnFailedAt ?? null,
    backgroundWork: backgroundWorkFromSummary(session),
    prWatchActive: Boolean(session.activePrWatch),
    nowMs: session.nowMs,
    isChatTool: isChatToolType,
  });
}

/**
 * The one-word attention capsule for a session row (desktop SessionCard; iOS
 * mirrors the vocabulary). Null for every calm state — rows must not shift
 * layout when no capsule renders. Backed by the shared canonical state module
 * so the capsule, the Live Activity phase, and notifications always agree.
 */
/**
 * Is this session mid-flight — work the machine is actively doing, that will
 * change state on its own?
 *
 * The lifecycle actions (Settle in particular) hide behind this: a chat that is
 * working cannot be settled, and the host refuses it too (`settleTurnCheck.ts`).
 *
 * The subtlety it exists to hold in one place: `running` is NOT the same thing
 * as mid-turn. `restingPhaseWithBackgroundWork` promotes a session whose turn
 * has already ended back to `running` while it still owns background jobs, and
 * that row can be settled: settle is a classification, so its background jobs,
 * scheduled wakes and subagents keep running. Two surfaces read this (the row's
 * hover slot and its right-click menu) and iOS mirrors it; when they each
 * carried their own copy, hover offered Settle on a background-promoted row and
 * right-click on the same row did not.
 */
export function sessionIsMidFlight(session: SessionCanonicalUiInput): boolean {
  const state = sessionCanonicalUiState(session);
  // `starting` is currently unreachable — `canonicalSessionState` never returns
  // it — but it stays in the list because this is meant to be an exact
  // statement of "mid-flight", not of "what the derivation happens to emit
  // today". Both call sites carried it before this was hoisted, and iOS's
  // mirror still does; dropping it would make the predicate quietly wrong the
  // day something starts producing it.
  if (state.phase === "starting") return true;
  // Stale is two things: a live turn silent for hours (mid-flight), or a turn
  // that ended long ago with background work still claiming to run. The
  // second is at rest and can be settled; its work keeps running.
  if (state.phase === "stale") return session.runtimeState !== "idle";
  return state.phase === "running" && (state.liveness ?? "turn") === "turn";
}

export function sessionCapsuleBadge(session: SessionCanonicalUiInput): SessionBadge | null {
  return sessionCanonicalUiState(session).badge;
}

export function sessionInlineStatusLabel(session: SessionCanonicalUiInput): string | null {
  const state = sessionCanonicalUiState(session);
  if (state.phase === "stopped") return "Stopped";
  return null;
}

/**
 * The row's single status label — `{ label, tone, glyph }` from the shared
 * presentation module, with the snooze/woke overlays already applied.
 *
 * This is what the sidebar's status slot renders, and it replaces the old
 * scatter of capsule + inline label + dot + wake chip + woke chip, each of
 * which decided its own copy and color. Callers pass the overlay explicitly
 * because snooze lives outside the canonical phase by design — see
 * `sessionStatusPresentation`'s header for why the two stay orthogonal.
 */
export function sessionStatusDisplay(
  session: SessionCanonicalUiInput,
  overlay: SessionStatusOverlay = {},
  context: { subagentBusy?: boolean } = {},
): SessionStatusPresentation | null {
  const state = sessionCanonicalUiState(session);
  const presentation = sessionStatusPresentation(state.phase, overlay, {
    chatActivityMode: session.chatActivityMode,
    activityStatus: session.activityStatus,
    currentTurnStartedAt: session.currentTurnStartedAt,
    liveness: state.liveness,
    backgroundWork: backgroundWorkFromSummary(session),
    activePrWatch: session.activePrWatch,
    nextWakeAt: session.nextWakeAt,
    subagentBusy: context.subagentBusy,
    lastTurnInterrupted: session.lastTurnInterrupted,
    nowMs: session.nowMs,
    usageLimitResume: session.usageLimitResume ?? null,
  });
  // A plain shell has no agent turn, so "Working" with a spinner would lie.
  // It is simply open: a quiet neutral word, no elapsed clock.
  if (
    presentation
    && session.toolType === "shell"
    && presentation.glyph === "working"
    && !presentation.activityDetail
  ) {
    return { label: "Running", tone: "neutral", glyph: null, showsElapsed: false, prominent: false };
  }
  // The hand a CLI's sign-in raised names what it waits on.
  if (presentation?.glyph === "needs-you" && session.signInNeeded) {
    return { ...presentation, label: "Sign in needed" };
  }
  // A CLI that has run no turn has finished nothing: it is ready, calmly.
  if (presentation?.glyph === "done" && session.awaitingFirstPrompt) {
    return { label: "Ready", tone: "neutral", glyph: null, showsElapsed: false, prominent: false };
  }
  return presentation;
}

/**
 * The "No output" status for a live turn that went quiet with no open work,
 * or null when the turn is not stalled. Amber and prominent: the row stops
 * claiming "Working" and asks the user to look. The elapsed counts from when
 * the turn went silent: its last output, or its start when the last output
 * belongs to an earlier turn (the same anchor the stall rule uses).
 */
export function sessionStalledPresentation(
  session: SessionCanonicalUiInput,
  nowMs: number = Date.now(),
): SessionStatusPresentation | null {
  // The cheap timestamp check first: most rows have no live turn at all, and
  // this runs for every sidebar row on every render.
  if (session.toolType === "shell") return null;
  if (sessionTurnStallMs(session, nowMs) === null) return null;
  const state = sessionCanonicalUiState(session);
  if (state.phase !== "running" || (state.liveness && state.liveness !== "turn")) return null;
  const silentSinceMs = turnSilenceAnchorMs(session);
  return {
    label: "No output",
    tone: "amber",
    glyph: "stale",
    showsElapsed: true,
    prominent: true,
    activityDetail: true,
    ...(silentSinceMs != null ? { activityUpdatedAt: new Date(silentSinceMs).toISOString() } : {}),
  };
}

/** Yellow Work tab border — agent chats blocked on approval/question/`ade chat ask` only. */
export function sessionNeedsChatTabHighlight(args: {
  runtimeState?: TerminalRuntimeState;
  toolType?: TerminalToolType | null;
  pendingInputItemId?: string | null;
  attentionSource?: TerminalSessionSummary["attentionSource"];
  attentionRequestedAt?: string | null;
}): boolean {
  if (!isChatToolType(args.toolType)) return false;
  if (args.pendingInputItemId) return true;
  if (args.attentionSource === "provider_structured") return true;
  if (args.attentionRequestedAt) return true;
  return false;
}

export function sessionStatusBucket(args: SessionCanonicalUiInput): SessionStatusBucket {
  return canonicalStatusBucket(sessionCanonicalUiState(args).phase);
}

/** Sidebar filing rule: canonical lifecycle plus the snooze visibility overlay. */
export function sessionFilingBucket(
  session: TerminalSessionSummary,
  nowMs: number = Date.now(),
): SessionFilingBucket {
  const input = canonicalInputFromSummary(session);
  const phase = sessionCanonicalUiState(input).phase;
  return isSessionFiledAsSnoozed(session, phase, nowMs)
    ? "snoozed"
    : canonicalStatusBucket(phase);
}

/**
 * Resolve relationship-aware filing without changing a child session's real
 * runtime state. A non-chat helper attached to a settled chat files with its
 * parent unless it currently needs the user's attention.
 */
export function effectiveSessionFilingBuckets(
  sessions: readonly TerminalSessionSummary[],
  nowMs: number = Date.now(),
): Map<string, SessionFilingBucket> {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const buckets = new Map<string, SessionFilingBucket>();

  for (const session of sessions) {
    buckets.set(session.id, sessionFilingBucket(session, nowMs));
  }

  for (const session of sessions) {
    const parentId = session.chatSessionId;
    if (!parentId || parentId === session.id || isChatToolType(session.toolType)) continue;
    const parent = byId.get(parentId);
    if (
      !parent
      || parent.laneId !== session.laneId
      || !isChatToolType(parent.toolType)
      || buckets.get(session.id) === "snoozed"
      || buckets.get(parent.id) !== "settled"
      || sessionNeedsYou(canonicalInputFromSummary(session))
    ) continue;
    buckets.set(session.id, "settled");
  }

  return buckets;
}

export function sessionMatchesStatusFilter(
  args: SessionCanonicalUiInput,
  filter: SessionStatusFilter,
): boolean {
  if (filter === "all") return true;
  return sessionStatusBucket(args) === filter;
}

/** Loud tier only: rows that must interrupt (badge, notification, dock/tab count). */
export function sessionNeedsYou(args: SessionCanonicalUiInput): boolean {
  return sessionCanonicalUiState(args).phase === "needs_you";
}

export type SessionStatusDot = {
  cls: string;
  spinning: boolean;
  label: string;
};

/**
 * The compact status dot, for surfaces too dense for a word (the `compact` row
 * variant, lane rollups).
 *
 * Derived from `sessionStatusPresentation` rather than switching on the phase
 * itself, so the dot and the label physically cannot disagree. They used to:
 * a stale session rendered a GREEN dot labelled "Running" while a separate
 * capsule on the same row said "Stale" — the dot was asserting work was
 * happening at the exact moment the row was explaining that none was. Anything
 * that needs a color for a session state must come through here or through the
 * presentation module; no third mapping.
 *
 * Settled keeps its hollow ring, which reads as visually "less than" every
 * filled dot and matches its position as the quietest tier.
 */
export function sessionStatusDot(
  session: SessionCanonicalUiInput,
  overlay: SessionStatusOverlay = {},
): SessionStatusDot {
  const state = sessionCanonicalUiState(session);
  const phase = state.phase;
  if (phase === "settled") {
    return {
      cls: "rounded-full border border-white/35 bg-transparent",
      spinning: false,
      label: "Settled",
    };
  }
  // The dot's label is its tooltip, so it takes the same activity context as
  // the full status slot — otherwise a monitoring row's dot reads "Working".
  const presentation = sessionStatusPresentation(phase, overlay, {
    chatActivityMode: session.chatActivityMode,
    activityStatus: session.activityStatus,
    currentTurnStartedAt: session.currentTurnStartedAt,
    liveness: state.liveness,
    backgroundWork: backgroundWorkFromSummary(session),
    activePrWatch: session.activePrWatch,
    // Same forward as the full slot: without it a chat parked on a published
    // usage-limit reset paints the red dot that means "it broke". `nowMs`
    // travels with it — the resume state is resolved against a clock, so a dot
    // that fell back to `Date.now()` could call a limit live that the text slot
    // beside it has already read as expired.
    nowMs: session.nowMs,
    usageLimitResume: session.usageLimitResume ?? null,
    lastTurnInterrupted: session.lastTurnInterrupted,
  });
  if (presentation) {
    return {
      cls: `rounded-full ${SESSION_TONE_DOT_CLASS[presentation.tone]}`,
      spinning: false,
      label: presentation.label,
    };
  }
  return legacySessionStatusDot(phase);
}

/**
 * Fallback for a phase with no presentation entry.
 *
 * Currently unreachable — `PHASE_PRESENTATION` is a `Record` over the full
 * `CanonicalSessionPhase` union, so TypeScript already guarantees every phase
 * resolves (only `settled` returns null, handled above). It exists so a phase
 * added to the union later degrades to a visible dot instead of rendering
 * nothing.
 *
 * Deliberately NEUTRAL rather than reproducing the old per-phase colours: an
 * unknown state has, by definition, not earned a hue. The previous version of
 * this fallback still mapped `ready`/`idle` to amber, which would have quietly
 * reintroduced the exact second meaning for amber that this redesign removed.
 */
function legacySessionStatusDot(phase: CanonicalSessionPhase): SessionStatusDot {
  return {
    cls: `rounded-full ${SESSION_TONE_DOT_CLASS.neutral}`,
    spinning: false,
    label: phase,
  };
}

/**
 * Rollup that feeds the Work tab indicator and dock badge. needsAttention is
 * the LOUD tier only (canonical needs_you) — a merely resting chat no longer
 * lights the tab amber; only a deterministic ask does.
 *
 * A session whose turn ended but whose background work is still live projects
 * to `running` (see `canonicalSessionState`), so it counts here without any
 * special case — which is the whole point of promoting background work into
 * the phase rather than only into the row's label.
 */
export function summarizeTerminalAttention(sessions: TerminalSessionSummary[]): TerminalAttentionSummary {
  let runningCount = 0;
  let activeCount = 0;
  let needsAttentionCount = 0;

  for (const session of sessions) {
    const phase = sessionCanonicalUiState(canonicalInputFromSummary(session)).phase;
    const isLoud = phase === "needs_you";
    const isWorking = phase === "starting" || phase === "running" || phase === "stale";
    if (!isLoud && !isWorking) continue;
    runningCount += 1;
    if (isLoud) needsAttentionCount += 1;
    else activeCount += 1;
  }

  return {
    runningCount,
    activeCount,
    needsAttentionCount,
    indicator: indicatorFromCounts(runningCount, needsAttentionCount),
  };
}
