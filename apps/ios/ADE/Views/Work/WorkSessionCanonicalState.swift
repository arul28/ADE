import SwiftUI

/// The ONE vocabulary for "what state is this session in", mirrored from the
/// desktop `apps/desktop/src/shared/sessionCanonicalState.ts` so a session's
/// Work-row capsule, its Live Activity phase, and any push notification always
/// tell the same story. This is a VIEW-layer vocabulary: the existing awaiting
/// derivation in `SyncService`/`normalizedWorkChatSessionStatus` is untouched.
///
/// Mapping to the Live Activity wire phases (names unchanged on the push side):
///   needs_you  ⇔ waiting_for_approval | waiting_for_input
///   failed     ⇔ failed
///   stale      ⇔ stale
///   starting/running ⇔ starting/running
///   ready/idle/stopped/ended/settled have no LA row (terminal or chat-resting
///   states).
enum CanonicalSessionPhase: Equatable {
  case starting
  case running
  case needsYou
  case failed
  case stale
  case ready
  case idle
  case stopped
  case ended
  case settled
}

/// The states that earn a capsule on a Work row.
///
/// The first three are the attention states — the ones something downstream may
/// reasonably treat as "act on this". The rest are the descriptive half of the
/// vocabulary. All six are reached through `workSessionRowPresentation`, which
/// is what the row actually renders; the canonical state itself carries only a
/// phase, so nothing can render a badge without going through that table.
///
/// Only `stopped` and `ended` earn no capsule: their story is the neutral dot
/// and the timestamp, and a row must not shift layout to say "nothing is
/// happening". `ready`/`idle` DO earn one — emerald "Done" — because a session
/// resting after a turn is a finished outcome the reader has not looked at yet,
/// which is a different thing from a process that simply stopped existing.
enum SessionBadgeKind: Equatable {
  case needsYou
  case failed
  case stale
  case working
  case planning
  case done
}

extension SessionBadgeKind {
  /// The canonical counting bucket this capsule identity IS. One-to-one in both
  /// directions — the two enums are the same six states, reached from different
  /// ends (a session's lifecycle here, an account item's phase there).
  ///
  /// `stale` ⇔ `idle` is the only pair spelled differently, and the case name
  /// stays because `stale` is what the PHASE is called everywhere it is derived:
  /// `CanonicalSessionPhase.stale`, `AccountAttentionPhase.stale`,
  /// `sessionStaleAfterSeconds`. The WORD a reader sees is a separate question
  /// and it is answered by `label` on the group below, which says "Idle" — the
  /// same word the publisher and the Activity sheet use. Renaming the
  /// case would put a third spelling into the derivation chain; mapping it puts
  /// none.
  ///
  /// This is what lets the row stop carrying its own label/tone/glyph table:
  /// everything a badge renders comes from here (see `workCanonicalVocabulary`).
  var stateGroup: ActivityStateGroup {
    switch self {
    case .needsYou: return .needsYou
    case .failed: return .failed
    case .stale: return .idle
    case .working: return .working
    case .planning: return .planning
    case .done: return .done
    }
  }
}

struct SessionBadge: Equatable {
  let kind: SessionBadgeKind
  /// Short capsule copy; resting states get no badge at all.
  let label: String
  /// Hue token from `kind.stateGroup`, so a Work row and an Activity row
  /// describing the same session cannot pick different colours — or, since the
  /// word and the glyph come from the same place, different vocabularies.
  let tone: ActivityTone
  let glyph: ActivityGlyph?

  init(kind: SessionBadgeKind, label: String, tone: ActivityTone, glyph: ActivityGlyph? = nil) {
    self.kind = kind
    self.label = label
    self.tone = tone
    self.glyph = glyph
  }
}

/// Deliberately a phase and nothing else. Presentation — the capsule, the dot
/// hue, the status slot — is derived from the phase by the row layer, so there
/// is exactly one table turning a phase into words and colours and no second
/// copy riding along on the state value where it could drift.
struct CanonicalSessionState: Equatable {
  let phase: CanonicalSessionPhase
  /// `running` only because a PR watch is live between turns (desktop's
  /// `liveness == "pr_watch"`). The turn is over, so such a row can be settled.
  var restingOnPrWatch: Bool = false
}

/// A session still marked running that has produced no output for this long is
/// "stale" — running but silent. Distinct from the push relay's APNs TTLs and
/// the Live Activity 10-minute lock-screen dimming: this is the human-facing
/// "is anything actually happening" bar. Exactly mirrors the desktop
/// `SESSION_STALE_AFTER_MS` (3 hours); do not reuse other stale semantics
/// (e.g. the 7-day chat reclassification in `normalizedWorkChatSessionStatus`).
let sessionStaleAfterSeconds: TimeInterval = 3 * 60 * 60

private func isSilentPast(_ lastActivityAt: String?, now: Date, thresholdSeconds: TimeInterval) -> Bool {
  guard let at = workParsedDate(lastActivityAt) else { return false }
  return now.timeIntervalSince(at) >= thresholdSeconds
}

/// Whether a tool type is a chat provider (vs a raw terminal/CLI session).
/// Mirrors desktop `isChatToolType` — explicit chat tools plus `*-chat`
/// providers. `isChatSession(_:)` delegates here so both agree.
func isWorkChatToolType(_ toolType: String?) -> Bool {
  let raw = toolType?
    .trimmingCharacters(in: .whitespacesAndNewlines)
    .lowercased() ?? ""
  guard !raw.isEmpty else { return false }
  if raw == "codex-chat" || raw == "claude-chat" || raw == "opencode-chat" || raw == "cursor" {
    return true
  }
  return raw.hasSuffix("-chat")
}

/// Agent chats and tracked agent CLIs; plain shells are not agents. Mirrors
/// desktop `isChatToolType || isTrackedAgentCliToolType`.
func isWorkAgentToolType(_ toolType: String?) -> Bool {
  if isWorkChatToolType(toolType) { return true }
  let raw = toolType?
    .trimmingCharacters(in: .whitespacesAndNewlines)
    .lowercased() ?? ""
  return workTrackedAgentCliToolTypes.contains(raw)
}

/// Mirrors desktop `isTrackedAgentCliToolType`.
private let workTrackedAgentCliToolTypes: Set<String> = [
  "claude", "codex", "cursor-cli", "droid", "opencode", "pi", "muse", "qwen", "kimi", "grok",
  "copilot", "devin", "antigravity", "claude-orchestrated", "codex-orchestrated", "opencode-orchestrated",
]

/// The tri-state settle override persisted on `terminal_sessions.settle_override`.
/// Mirrors the desktop `SessionSettleOverride`. Consulted at the declared-settle
/// tier.
enum SessionSettleOverride: String, Equatable {
  /// Behaves exactly like a declared settle, without a `settled_at` stamp.
  case settled
  /// Explicit keep-active pin: suppresses a declared settle.
  case active

  /// Tolerant parse of the persisted column — unknown/blank values mean "no
  /// override" rather than crashing or inventing a state.
  init?(persisted: String?) {
    let raw = persisted?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
    guard !raw.isEmpty, let parsed = SessionSettleOverride(rawValue: raw) else { return nil }
    self = parsed
  }
}

/// Canonical precedence (highest first), identical to the desktop module:
///   1. explicit/structured needs-input — pending item or an explicit
///      attention request (never outvoted by anything below),
///   2. settled — explicitly declared, or forced by a "settled" override; an
///      "active" override suppresses this tier entirely,
///   3. ended branch — stopped, failed, chat ready/ended (a live chat turn is
///      never "ended"),
///   4. running-chat turn failure at rest — a live chat turn is running, not
///      failed, because the marker describes the turn that ended,
///   5. idle — ready(chat)/idle; a resting session is stale only when it
///      claims live background work and is silent ≥ `sessionStaleAfterSeconds`,
///   6. stale — a live run silent ≥ `sessionStaleAfterSeconds`,
///   7. running.
///
/// Snooze is deliberately absent: it is a visibility overlay and never changes
/// the phase. See `isSessionSnoozed(_:now:)`.
func workCanonicalSessionState(
  status: String,
  runtimeState: String? = nil,
  toolType: String? = nil,
  pendingInputItemId: String? = nil,
  providerStructuredInput: Bool = false,
  lastOutputPreview: String? = nil,
  lastActivityAt: String? = nil,
  exitCode: Int? = nil,
  settledAt: String? = nil,
  settleOverride: String? = nil,
  attentionRequestedAt: String? = nil,
  lastTurnFailedAt: String? = nil,
  backgroundTaskCount: Int = 0,
  backgroundWorkingCount: Int? = nil,
  prWatchActive: Bool = false,
  now: Date = Date(),
  isChatTool: (String?) -> Bool = isWorkChatToolType
) -> CanonicalSessionState {
  let chat = isChatTool(toolType)
  let statusLower = status.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  let runtimeLower = runtimeState?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  let pending = pendingInputItemId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  let attentionRequested = attentionRequestedAt?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  let settled = settledAt?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  let lastTurnFailed = lastTurnFailedAt?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  let override = SessionSettleOverride(persisted: settleOverride)
  // A chat whose runtime reports a live turn is WORKING, whatever verdict a
  // previous turn left on the row. Chats persist `status: "running"` between
  // turns, which is why the failure marker exists; but the marker outlives the
  // failure whenever the chat keeps going (restart recovery, an auto-resume, a
  // peer message, a resumed runtime continuing the interrupted turn), and the
  // row then wore a red "Failed" capsule for as long as the work lasted.
  // `runtimeState` is the live projection, so it outranks both the marker and a
  // stale `detached` status (mirrors desktop `canonicalSessionState`'s
  // `chatTurnLive`).
  let chatTurnLive = chat && runtimeLower == "running"

  // 1. Deterministic attention beats everything — including the failure and
  // stale checks below (an agent explicitly asking is actionable regardless).
  // An escalated ask outranks BOTH override values.
  if !pending.isEmpty || providerStructuredInput || !attentionRequested.isEmpty {
    return CanonicalSessionState(phase: .needsYou)
  }

  // 2. Declared settle (or a "settled" override) — honored only AT REST,
  // mirroring desktop: a settled chat woken by scheduled work shows green while
  // the turn streams, then re-settles at idle (settledAt survives background
  // wakes; only user activity clears it).
  //
  // An "active" override suppresses a stale declared settle.
  let pinnedActive = override == .active
  let atRest = statusLower != "running" || runtimeLower == "idle"
  if !pinnedActive && atRest && (override == .settled || !settled.isEmpty) {
    return CanonicalSessionState(phase: .settled)
  }

  // A live chat turn is not "ended", even when the row still carries a status
  // a restart wrote (`detached`) while the runtime kept working.
  let ended = statusLower != "running" && !chatTurnLive
  if ended {
    // 3. Stopped: an explicitly disposed PTY is resumable/closed, not a task
    // failure. Check before exit/runtime failures because disposed sessions are
    // currently persisted with runtimeState "killed" and often exitCode 130.
    if statusLower == "disposed" {
      return CanonicalSessionState(phase: .stopped)
    }

    // Failure: a non-clean exit, an explicit "failed" persisted status
    // (spawn/setup failures that die before an exit code), or a killed runtime
    // — all deterministic "failed" signals a terminal-backed session reports.
    if let exitCode, exitCode != 0 {
      return CanonicalSessionState(phase: .failed)
    }
    if statusLower == "failed" {
      return CanonicalSessionState(phase: .failed)
    }
    if runtimeLower == "killed" {
      return CanonicalSessionState(phase: .failed)
    }
    // Chats rest between turns unless their last turn failed or their backing
    // runtime detached, which is genuinely ended.
    if chat {
      if !lastTurnFailed.isEmpty && !chatTurnLive {
        return CanonicalSessionState(phase: .failed)
      }
      // A brain restart detaches a resting chat, but its PR watch survives
      // and its next wake brings the chat back. Mirrors desktop.
      if statusLower == "detached" && !prWatchActive {
        return CanonicalSessionState(phase: .ended)
      }
      return prWatchActive
        ? CanonicalSessionState(phase: .running, restingOnPrWatch: true)
        : CanonicalSessionState(phase: .ready)
    }

    // Process completion is not a lifecycle declaration.
    return CanonicalSessionState(phase: .ended)
  }

  // Running chats keep status "running" when a turn dies, so carry the
  // persisted failure marker ahead of calm running/ready states. A live turn is
  // exempt: the marker describes the turn that ENDED, and this one has not.
  if chat && !lastTurnFailed.isEmpty && !chatTurnLive {
    return CanonicalSessionState(phase: .failed)
  }
  // A live agent CLI whose own turn signal said the turn ended on an error
  // (Pi's or agy's OSC 7501 `error`, OpenCode's `session.execution.failed`,
  // Claude's StopFailure): failed at its prompt, not done. The brain sets the
  // marker at that end and clears it when the next turn starts. Mirrors desktop.
  if !chat && !lastTurnFailed.isEmpty && runtimeLower == "idle" {
    return CanonicalSessionState(phase: .failed)
  }

  let silentPastStale = isSilentPast(lastActivityAt, now: now, thresholdSeconds: sessionStaleAfterSeconds)

  // Idle chats between turns are ready (calm); idle agent CLIs stay calm here —
  // there is no deterministic ask. A resting session is stale only when it
  // claims live background work and that claim has gone quiet: chat rows keep
  // status "running" between turns, so checking silence first filed every
  // reply older than three hours as busy.
  // Mirrors desktop `canonicalSessionState`. A PR watch is never stale (the host
  // polls the PR every minute) and covers quiet monitors, but real jobs still
  // go stale. An older host sends no split, so its count is read as real jobs.
  if runtimeLower == "idle" {
    let onlyMonitorsBesideWatch = prWatchActive && backgroundWorkingCount == 0
    if backgroundTaskCount > 0 && silentPastStale && !onlyMonitorsBesideWatch {
      return CanonicalSessionState(phase: .stale)
    }
    if chat && prWatchActive {
      return CanonicalSessionState(phase: .running, restingOnPrWatch: true)
    }
    return chat
      ? CanonicalSessionState(phase: .ready)
      : CanonicalSessionState(phase: .idle)
  }

  // 6. Stale: a live run silent past the threshold.
  if silentPastStale {
    return CanonicalSessionState(phase: .stale)
  }

  return CanonicalSessionState(phase: .running)
}

// MARK: - The full status vocabulary

/// Canonical phase → the shared Activity phase, so a Work row reads its label
/// and its hue out of the same table the drawer, the hub strip, and the widget
/// use. `stopped` and `ended` have no Activity phase of their own and are
/// carried as additive raw values, which `ActivityPhaseVocabulary` answers with
/// the quiet neutral presentation they want.
func workActivityPhase(for phase: CanonicalSessionPhase) -> AccountAttentionPhase {
  switch phase {
  case .starting: return .starting
  case .running: return .running
  case .needsYou: return .needsYou
  case .failed: return .failed
  case .stale: return .stale
  // Settled is a declared "this is finished and filed", which is exactly what
  // the emerald `completed` presentation says. Note that the STATUS SLOT shows
  // nothing at all for settled — see `workSessionStatusSlot` — but the phase
  // still needs a hue for the dot and for out-of-context capsules.
  case .settled: return .completed
  // Ready and idle are emerald "Done", not the neutral "Ready"/"Idle" this file
  // used to ask for. Desktop's `PHASE_PRESENTATION` maps both to
  // `{label: "Done", tone: "emerald", prominent: true}` and explains why: they
  // previously shared amber with `needs_you`, which made "finished, go look" and
  // "blocked, go act" indistinguishable at a glance — the single worst confusion
  // in the old row. Emerald says the work landed; amber stays reserved for the
  // one thing that wants a human. A resting session IS an outcome you have not
  // looked at yet, so it is prominent, not receded.
  //
  // The fix lives here rather than in `ActivityPhaseVocabulary`, which is shared
  // with the widget extension and answers raw wire phases; its neutral
  // "Ready"/"Idle" entries stay correct for a publisher that sends those words.
  case .ready, .idle: return .completed
  case .stopped: return .unrecognized("stopped")
  case .ended: return .unrecognized("ended")
  }
}

/// Which capsule identity a phase wears, once planning has already been folded
/// in by the caller. `stopped`/`ended` have none: their story is the neutral dot
/// and the timestamp, and a row must not shift layout to say "nothing is
/// happening".
private func workSessionBadgeKind(for phase: CanonicalSessionPhase) -> SessionBadgeKind? {
  switch phase {
  case .needsYou: return .needsYou
  case .failed: return .failed
  case .stale: return .stale
  case .starting, .running: return .working
  case .ready, .idle, .settled: return .done
  case .stopped, .ended: return nil
  }
}

/// The phase half of the status vocabulary: planning folded in, everything else
/// read out of the shared `ActivityPhaseVocabulary`. Deliberately overlay-blind
/// — snooze and woke are resolved one level up, in `workSessionStatusSlot`, so
/// the capsule and the status slot can differ on whether an overlay is allowed
/// to speak.
private func workSessionPhasePresentation(
  phase: CanonicalSessionPhase,
  isPlanning: Bool
) -> (kind: SessionBadgeKind?, presentation: ActivityPhasePresentation) {
  if phase == .running && isPlanning {
    return (
      .planning,
      workCanonicalVocabulary(
        ActivityPhaseVocabulary.presentation(for: .unrecognized("planning")),
        kind: .planning,
        phase: phase
      )
    )
  }
  let presentation = ActivityPhaseVocabulary.presentation(for: workActivityPhase(for: phase))
  // `stopped`/`ended` have no badge identity, so there is no state group to read
  // a word out of and the phase table's own quiet neutral entry stands.
  guard let kind = workSessionBadgeKind(for: phase) else { return (nil, presentation) }
  return (kind, workCanonicalVocabulary(presentation, kind: kind, phase: phase))
}

/// Re-states a phase presentation in the canonical six-state vocabulary.
///
/// The phase table (`ActivityPhaseVocabulary`) answers RAW WIRE PHASES and is
/// shared with the widget extension, so it still calls the gone-quiet phase
/// "Stale" — correct for a publisher that literally sends that word. A Work row
/// is not answering a wire phase: it is one of the six states the Activity
/// sheet and the widget header have counted by, where that state is
/// `idle` and reads "Idle". Rendering the phase word here is what left a row
/// saying "Stale" beside a sheet counting the same session under "Idle".
///
/// Only the three canonical fields move. `showsElapsed` and `prominent` are
/// phase facts, not state-group facts — whether the word carries a ticking
/// duration and whether the row pulls the eye differ between two phases in one
/// group (a `starting` turn does not tick, a `running` one does).
private func workCanonicalVocabulary(
  _ presentation: ActivityPhasePresentation,
  kind: SessionBadgeKind,
  phase: CanonicalSessionPhase
) -> ActivityPhasePresentation {
  // `starting` is the one phase MORE specific than its group: it counts as work
  // in flight, but "Starting" tells a reader something "Working" does not —
  // nothing has been produced yet. Widening it to the group word would lose that
  // and gain nothing, since the hue and glyph already match.
  if phase == .starting { return presentation }
  let group = kind.stateGroup
  return ActivityPhasePresentation(
    label: group.label,
    tone: group.tone,
    glyph: group.glyph,
    showsElapsed: presentation.showsElapsed,
    prominent: presentation.prominent,
    active: presentation.active
  )
}

/// Everything the row's ONE status slot needs, including the two fields
/// `SessionBadge` drops: `showsElapsed` (does the label carry a ticking
/// duration) and `prominent` (does this state pull the eye). Prominence drives
/// the recede rule — non-prominent rows render at 70% opacity so the few rows
/// that want a human stand out without a banner.
///
/// `kind` is nil where the state has no `SessionBadgeKind` counterpart: the
/// snoozed and woke overlays are not badge identities, they are what the slot
/// says instead of the phase.
struct WorkSessionStatusPresentation: Equatable {
  let label: String
  let tone: ActivityTone
  let glyph: ActivityGlyph?
  let showsElapsed: Bool
  let prominent: Bool
  let kind: SessionBadgeKind?
  var activityReportUpdatedAt: String? = nil
}

/// Everything one Work row renders about its state, derived ONCE.
///
/// A row needs four answers — the phase, the capsule, the dot hue, the status
/// slot — and all four fall out of a single `workCanonicalSessionState`. Deriving
/// them separately meant four passes AND four `Date()` calls per row per rebuild,
/// so a row rebuilt across a stale or snooze boundary could paint a capsule from
/// one instant and a status slot from another. One value, one clock.
struct WorkSessionRowPresentation: Equatable {
  let phase: CanonicalSessionPhase
  /// The whole badge, not just its kind: the compact row renders the label and
  /// tone directly and must not re-derive them from a second table.
  ///
  /// Overlay-blind on purpose. This is the out-of-context capsule — a settled
  /// row still reads "Done" here even though its `status` slot is nil, and a
  /// snoozed row still reports the state it is actually in. Nil for
  /// `stopped`/`ended`, which say what they need to say with the neutral dot
  /// alone.
  let badge: SessionBadge?
  /// The hue of the row's status dot. Same derivation as the capsule, so a row
  /// whose capsule says "Working" can never wear a green dot.
  let tone: ActivityTone
  /// The row's ONE status slot. See `workSessionStatusSlot` for the overlay
  /// precedence this answers, and why settled resolves to nil.
  let status: WorkSessionStatusPresentation?
}

/// The one derivation behind every Work row — the phase, the capsule, the dot
/// hue, and the status slot all come out of this single call, so nothing can
/// read one of them from a second table or a second clock.
func workSessionRowPresentation(
  session: TerminalSessionSummary,
  summary: AgentChatSessionSummary?,
  waitingOnSubagent: Bool = false,
  now: Date = Date()
) -> WorkSessionRowPresentation {
  let state = workCanonicalSessionState(session: session, summary: summary, now: now)
  let phase = state.phase
  let resolved = workSessionPhasePresentation(
    phase: phase,
    isPlanning: workSessionIsPlanning(summary: summary)
  )

  let badge = resolved.kind.map { kind in
    SessionBadge(
      kind: kind,
      label: resolved.presentation.label,
      tone: resolved.presentation.tone,
      glyph: resolved.presentation.glyph
    )
  }

  // A chat waiting on a provider usage limit is not broken — it has an
  // appointment. When the host says a resume is armed, the row must not wear the
  // red failed dot or the Failed capsule it would otherwise inherit from the
  // turn that hit the limit.
  let usageLimit = workUsageLimitResumeModel(for: summary, now: now)
  let usageLimitStatus = workUsageLimitRowStatus(usageLimit, now: now)
  let restingWord = workSessionRestingWord(
    phase: phase,
    resolvedKind: resolved.kind,
    lastTurnInterrupted: session.lastTurnInterrupted == true || summary?.lastTurnInterrupted == true,
    awaitingFirstPrompt: session.awaitingFirstPrompt == true || workChatAwaitingFirstPrompt(session: session, summary: summary)
  )
  let slot = workSessionStatusSlot(
    session: session,
    phase: phase,
    resolved: resolved,
    now: now,
    scheduledWakePending: workScheduledWakeIsPending(summary?.nextWakeAt, now: now),
    waitingOnSubagent: waitingOnSubagent,
    usageLimitStatus: usageLimitStatus,
    currentTurnStartedAt: summary?.currentTurnStartedAt,
    restingPrWatch: state.restingOnPrWatch ? summary?.activePrWatch : nil,
    restingWord: restingWord
  )
  // Whether the usage-limit overlay actually took the slot is the slot
  // function's own answer, not something to re-derive from the rendered glyph:
  // the parked glyph is a presentation choice the overlay is free to change,
  // and inferring ownership from it would silently hand the row back its red
  // "Failed" capsule the day it does.
  let usageLimitOwnsSlot = slot.ownedByUsageLimit
  // "Stopped" and "Ready" are quiet words, not the emerald Done: the row
  // drops the capsule and the dot goes neutral with them.
  let restingWordOwnsSlot = restingWord != nil && slot.presentation == restingWord

  return WorkSessionRowPresentation(
    phase: phase,
    badge: usageLimitOwnsSlot || restingWordOwnsSlot ? nil : badge,
    tone: usageLimitOwnsSlot
      ? (usageLimitStatus?.tone ?? .neutral)
      : (restingWordOwnsSlot ? .neutral : resolved.presentation.tone),
    status: slot.presentation
  )
}

/// The quiet word a resting row says instead of "Done" (desktop
/// `sessionStatusPresentation` and `terminalAttention`):
/// - "Stopped": the person stopped its last turn (`lastTurnInterrupted`), at
///   rest or after a restart ended the chat;
/// - "Ready": a chat or CLI that has run no turn yet (`awaitingFirstPrompt`):
///   it has finished nothing.
func workSessionRestingWord(
  phase: CanonicalSessionPhase,
  resolvedKind: SessionBadgeKind?,
  lastTurnInterrupted: Bool,
  awaitingFirstPrompt: Bool
) -> WorkSessionStatusPresentation? {
  if lastTurnInterrupted && (phase == .ready || phase == .idle || phase == .ended) {
    return WorkSessionStatusPresentation(label: "Stopped", tone: .neutral, glyph: nil, showsElapsed: false, prominent: false, kind: nil)
  }
  if awaitingFirstPrompt && resolvedKind == .done && phase != .settled {
    return WorkSessionStatusPresentation(label: "Ready", tone: .neutral, glyph: nil, showsElapsed: false, prominent: false, kind: nil)
  }
  return nil
}

/// Desktop `chatAwaitingFirstPrompt`: an open chat that has run no turn yet:
/// no turn ever ended cleanly, failed, or left a reply, report or preview.
/// Read off the chat summary for rows the database hands back without the
/// brain's live `awaitingFirstPrompt`.
func workChatAwaitingFirstPrompt(session: TerminalSessionSummary, summary: AgentChatSessionSummary?) -> Bool {
  guard let summary, summary.rosterDerived != true else { return false }
  return summary.status == "idle"
    && summary.currentTurnStartedAt == nil
    && (summary.idleSinceAt ?? "").isEmpty
    && summary.completion == nil
    && (session.lastTurnFailedAt ?? "").isEmpty
    && (session.lastOutputPreview ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    && (summary.lastOutputPreview ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
}

/// The phases whose status slot the usage-limit overlay may take.
///
/// One list, mirroring desktop's `phase === "ready" || phase === "idle" ||
/// phase === "failed"` gate, so the two clients cannot drift on which rows a
/// live limit is allowed to quiet.
private func workUsageLimitStatusMayOwnSlot(_ phase: CanonicalSessionPhase) -> Bool {
  switch phase {
  case .ready, .idle, .failed: return true
  case .starting, .running, .needsYou, .stale, .stopped, .ended, .settled: return false
  }
}

/// The status slot for one Work row, mirroring the desktop
/// `sessionStatusPresentation()` precedence exactly:
///
///   1. `needsYou` outright, ABOVE both overlays — same precedence as the filing
///      rule in `isSessionFiledAsSnoozed`, so where a row is filed and what it
///      says can never disagree. Without this an "until I'm asked" snooze
///      (~100 years) buries the very row whose hand is raised.
///   2. snoozed — the return ticket IS the status, so the wake label takes the
///      slot; neutral and not prominent, because a row you deferred is not
///      asking for anything.
///   3. woke — it came back early, which is worth the eye: amber and prominent.
///   4. settled — no status slot; the collapsed section and timestamp carry the
///      resting row's context.
///   5. usage limit — only for ready/idle/failed, where it can quiet an old
///      failure while a resume is scheduled.
///   6. fresh agent activity detail — only for a running turn; native Planning
///      is a separate presentation fact folded into `resolved` by the caller.
///   7. the phase table, including that pre-resolved Planning presentation.
///
/// `ownedByUsageLimit` is true only when the usage-limit overlay below actually
/// took the slot. The caller needs that fact to drop the badge and borrow the
/// overlay's tone, and it is a fact only this function knows — reading it back
/// off the rendered glyph would couple row chrome to a presentation detail.
///
/// Returns nil for `settled`, matching desktop's `null`: a settled row lives in
/// the collapsed tail where the section itself is the status, and the free slot
/// belongs to the timestamp — the only thing worth reading down there. This is
/// deliberate, not a missing case; the row's `badge` still answers "Done" for
/// callers that need a capsule out of that context.
private func workSessionStatusSlot(
  session: TerminalSessionSummary,
  phase: CanonicalSessionPhase,
  resolved: (kind: SessionBadgeKind?, presentation: ActivityPhasePresentation),
  now: Date,
  scheduledWakePending: Bool,
  waitingOnSubagent: Bool,
  usageLimitStatus: WorkUsageLimitRowStatus?,
  currentTurnStartedAt: String?,
  restingPrWatch: SessionActivePrWatch?,
  restingWord: WorkSessionStatusPresentation? = nil
) -> (presentation: WorkSessionStatusPresentation?, ownedByUsageLimit: Bool) {
  // needsYou skips the overlay gate entirely and falls straight through to the
  // phase table below, which already says "Needs you" in amber.
  if phase != .needsYou {
    if session.isSnoozed(now: now) {
      return (WorkSessionStatusPresentation(
        // Falling back to the bare word keeps the slot meaningful when the
        // deadline is missing or unparseable.
        label: workSnoozeWakeLabel(session.snoozedUntil, now: now) ?? "Snoozed",
        tone: .neutral,
        // `ActivityGlyph` carries no snoozed/woke marks — the shared table is
        // the phase vocabulary and these are overlays. The word is unambiguous.
        glyph: nil,
        showsElapsed: false,
        prominent: false,
        kind: nil
      ), false)
    }

    if session.wokeMarker(now: now) != nil {
      return (WorkSessionStatusPresentation(
        label: "Woke",
        tone: .amber,
        glyph: nil,
        showsElapsed: false,
        prominent: true,
        kind: nil
      ), false)
    }

    if phase == .settled { return (nil, false) }

    if (phase == .ready || phase == .idle)
      && (scheduledWakePending || waitingOnSubagent)
    {
      return (WorkSessionStatusPresentation(
        label: "Waiting",
        tone: .neutral,
        glyph: .waiting,
        showsElapsed: false,
        prominent: false,
        kind: nil
      ), false)
    }
  }

  // Above the phase table on purpose: the turn that hit the limit usually
  // settles as `failed`, and "Failed" is exactly the wrong word for a chat that
  // is going to pick itself back up at 7:31 PM.
  //
  // Gated on exactly the three phases desktop gates its own branch on
  // (`sessionStatusPresentation.ts`: `ready`, `idle`, `failed`) — the resting
  // states where the limit IS the whole story:
  //   • `needsYou` outranks it. Desktop returns `PHASE_PRESENTATION.needs_you`
  //     before it ever reaches the branch, and a chat can be parked on a limit
  //     AND holding a question; burying the question would also cost the row
  //     its actionable badge.
  //   • `running` outranks it too: a live turn is happening NOW, and a row that
  //     is visibly working must not claim it is waiting on a reset.
  //   • `starting` / `stale` / `stopped` / `ended` keep their own word for the
  //     same reason — the resume row is stale news next to what the row is
  //     actually doing.
  //   • A chat resting on a PR watch is `running` in name only. Its wake cannot
  //     run until the limit lifts, so the limit keeps the slot, as on desktop.
  if workUsageLimitStatusMayOwnSlot(phase) || restingPrWatch != nil, let usageLimitStatus {
    return (WorkSessionStatusPresentation(
      label: usageLimitStatus.label,
      tone: usageLimitStatus.tone,
      glyph: usageLimitStatus.glyph,
      showsElapsed: false,
      prominent: false,
      kind: nil
    ), true)
  }

  let detectedExplorationDuringPlanning = resolved.kind == .planning
    && session.activityStatus?.source == "detected"
    && session.activityStatus?.value == "exploring"
  if !detectedExplorationDuringPlanning, let activityPresentation = workSessionActivityDetailPresentation(
    session: session,
    phase: phase,
    currentTurnStartedAt: currentTurnStartedAt
  ) {
    return (activityPresentation, false)
  }

  // The turn is over but ADE is still watching the chat's PR and will wake it.
  // Mirrors desktop's `pr_watch` branch; the elapsed counts from the watch.
  if let restingPrWatch {
    return (WorkSessionStatusPresentation(
      label: restingPrWatch.count > 1 ? "Shipping ×\(restingPrWatch.count)" : "Shipping",
      tone: .blue,
      glyph: .shipping,
      showsElapsed: true,
      prominent: false,
      kind: nil,
      activityReportUpdatedAt: restingPrWatch.startedAt
    ), false)
  }

  // A resting row the person stopped, or one that has run no turn yet.
  if let restingWord { return (restingWord, false) }

  // The hand a CLI's sign-in raised names what it waits on (desktop
  // `terminalAttention`).
  if phase == .needsYou, session.signInNeeded != nil {
    return (WorkSessionStatusPresentation(
      label: "Sign in needed",
      tone: resolved.presentation.tone,
      glyph: resolved.presentation.glyph,
      showsElapsed: resolved.presentation.showsElapsed,
      prominent: resolved.presentation.prominent,
      kind: resolved.kind
    ), false)
  }

  return (WorkSessionStatusPresentation(
    label: resolved.presentation.label,
    tone: resolved.presentation.tone,
    glyph: resolved.presentation.glyph,
    showsElapsed: resolved.presentation.showsElapsed,
    prominent: resolved.presentation.prominent,
    kind: resolved.kind
  ), false)
}

/// The italic line-3 preview, with the provenance the renderer needs.
///
/// Only `ask` and `note` linkify: those two are prose an agent wrote AT the
/// reader, where a `#123` or `ABC-123` is a real reference worth tapping. Raw
/// terminal output, a rolled-up summary, and a goal are all machine-shaped text
/// where the same token is far more often a coincidence than a link. Mirrors
/// the desktop `SessionCard.tsx:174-179` split.
struct WorkSessionPreviewLine: Equatable {
  enum Source: String, Equatable {
    case ask
    case note
    case output
    case summary
    case goal
  }

  let text: String
  let linkify: Bool
  let source: Source
}

/// Canonical state for a concrete Work row. This is the one bridge from the
/// mobile summary/awaiting projection into the scalar canonical state machine.
func workCanonicalSessionState(
  session: TerminalSessionSummary,
  summary: AgentChatSessionSummary?,
  now: Date = Date()
) -> CanonicalSessionState {
  return workCanonicalSessionState(
    status: session.status,
    runtimeState: session.runtimeState,
    toolType: session.toolType,
    pendingInputItemId: summary?.pendingInputItemId ?? session.pendingInputItemId,
    providerStructuredInput: summary?.awaitingInput == true || session.attentionSource == "provider_structured",
    lastOutputPreview: session.lastOutputPreview,
    lastActivityAt: workSessionStaleActivityTimestamp(session: session, summary: summary),
    exitCode: session.exitCode,
    settledAt: session.settledAt,
    settleOverride: session.settleOverride,
    attentionRequestedAt: session.attentionRequestedAt,
    lastTurnFailedAt: session.lastTurnFailedAt,
    backgroundTaskCount: summary?.activeBackgroundTaskCount ?? 0,
    backgroundWorkingCount: summary?.backgroundWork?.workingCount,
    prWatchActive: summary?.activePrWatch != nil,
    now: now
  )
}

/// The genuine last-activity timestamp used ONLY to drive the stale check.
/// Unlike `workSessionActivityTimestamp` (which falls back to the session's
/// start time for display), this returns nil when no real activity signal
/// exists. Falling back to `startedAt` would flag a terminal open >3h as stale
/// even if it never produced output; nil disables the check, matching desktop.
private func workSessionStaleActivityTimestamp(
  session: TerminalSessionSummary,
  summary: AgentChatSessionSummary?
) -> String? {
  summary?.lastActivityAt ?? session.lastActivityAt ?? session.chatIdleSinceAt
}

// MARK: - Snooze — a synced VISIBILITY OVERLAY, deliberately NOT a lifecycle state

/// Why a snoozed session woke. Persisted on `terminal_sessions.woke_reason`;
/// raw values mirror the desktop `SessionWakeReason` exactly.
enum SessionWakeReason: String, Equatable {
  /// The snooze window elapsed (DERIVED from `snoozed_until`, no scheduler).
  case timer
  /// A pending approval / input request raised a hand.
  case needsYou = "needs_you"
  /// A session error strictly newer than `snoozed_at`.
  case error
  /// A running turn finished while the row was asleep.
  case turnComplete = "turn_complete"
  /// The user woke it by hand.
  case manual

  /// Tolerant parse of the persisted column; unknown values read as no marker.
  init?(persisted: String?) {
    let raw = persisted?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
    guard !raw.isEmpty, let parsed = SessionWakeReason(rawValue: raw) else { return nil }
    self = parsed
  }

  /// Specific, operational copy for why a snoozed row came back. Deliberately
  /// not "woke up" — the user needs to know what changed. Matches the desktop
  /// `wakeReasonLabel` word for word so both surfaces say the same thing.
  var wokeLabel: String {
    switch self {
    case .needsYou: return "needs approval"
    case .error: return "errored"
    case .turnComplete: return "turn finished"
    case .timer: return "snooze ended"
    case .manual: return "woken by you"
    }
  }
}

/// The two columns snooze is derived from. Snooze never alters a session's
/// canonical phase: `workCanonicalSessionState` does not read these at all — a
/// snoozed row is still running/failed/needs_you exactly as before, snooze only
/// decides where the UI files it. Keeping the two orthogonal is what lets
/// desktop and iOS agree without re-deriving the lifecycle.
struct SessionSnoozeState: Equatable {
  /// ISO deadline; expiry is DERIVED by comparing to now — there is no timer.
  var snoozedUntil: String?
  /// ISO instant the snooze was taken; the early-wake comparison baseline.
  var snoozedAt: String?

  init(snoozedUntil: String? = nil, snoozedAt: String? = nil) {
    self.snoozedUntil = snoozedUntil
    self.snoozedAt = snoozedAt
  }
}

/// Hand-raise signals that can wake a snoozed row before its deadline.
struct SessionWakeSignals: Equatable {
  /// A pending approval / input request is showing on the row.
  var hasPendingInput: Bool?
  /// ISO timestamp of the session's most recent error, if any.
  var errorAt: String?
  /// A running turn just completed.
  var turnCompleted: Bool?

  init(hasPendingInput: Bool? = nil, errorAt: String? = nil, turnCompleted: Bool? = nil) {
    self.hasPendingInput = hasPendingInput
    self.errorAt = errorAt
    self.turnCompleted = turnCompleted
  }
}

/// Strict ISO parse mirroring the desktop `parseIsoMs`: blank and unparseable
/// values are indistinguishable from absent, so every comparison fails closed.
private func sessionSnoozeParsedDate(_ value: String?) -> Date? {
  guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
    return nil
  }
  return workParsedDate(trimmed)
}

/// The one derivation of "this row is currently snoozed", shared with desktop
/// and the CLI. Timer expiry is derived here (`snoozedUntil <= now`), which is
/// why no scheduler or background watchdog exists for snooze on any surface.
func isSessionSnoozed(_ session: SessionSnoozeState, now: Date = Date()) -> Bool {
  guard let until = sessionSnoozeParsedDate(session.snoozedUntil) else { return false }
  return until > now
}

/// The FILING rule: "should the list hide this row in its Snoozed tail?".
///
/// Mirrors the desktop `isSessionFiledAsSnoozed`. Snooze is a visibility overlay
/// and an overlay must YIELD to a session actually blocked on the user, or the
/// "Until I'm asked" window (~100 years) buries the very row whose hand is
/// raised. Explicit and structured requests project to `needsYou`, so deriving
/// the filing rule from the phase covers chat and CLI identically.
///
/// Deliberately separate from `isSessionSnoozed`, which stays the raw
/// two-column read that chips, menus, and wake labels want, and the canonical
/// state machine still never reads the snooze columns.
func isSessionFiledAsSnoozed(
  _ session: SessionSnoozeState,
  phase: CanonicalSessionPhase?,
  now: Date = Date()
) -> Bool {
  guard isSessionSnoozed(session, now: now) else { return false }
  return phase != .needsYou
}

/// A snooze that was taken but whose window has already elapsed.
func isSessionSnoozeExpired(_ session: SessionSnoozeState, now: Date = Date()) -> Bool {
  guard let until = sessionSnoozeParsedDate(session.snoozedUntil) else { return false }
  return until <= now
}

/// Upper bound on the single snooze-expiry refresh. Mirrors the desktop
/// `SNOOZE_TICK_MAX_DELAY_MS`. Expiry stays DERIVED — there is still no
/// scheduler and no persisted wake event — but a list that CACHES its groups
/// has to be told to re-derive, and the "Until I'm asked" preset parks its
/// deadline ~100 years out. Waiting that literally is not a wait, so the delay
/// is clamped and simply re-armed each time it lapses.
let workSnoozeTickMaxDelay: TimeInterval = 10 * 60

/// Floor so a deadline sitting exactly on `now` still makes forward progress
/// instead of spinning the rebuild.
private let workSnoozeTickMinDelay: TimeInterval = 0.25

/// Soonest still-future snooze deadline across `sessions`, or nil when nothing
/// is snoozed. Mirrors the desktop `nextSnoozeDeadlineMs`: rows with a missing,
/// unparseable, or already-lapsed deadline never arm anything.
func nextSessionSnoozeDeadline(
  _ sessions: [TerminalSessionSummary],
  now: Date = Date()
) -> Date? {
  var soonest: Date?
  for session in sessions {
    guard let until = sessionSnoozeParsedDate(session.snoozedUntil), until > now else { continue }
    if let current = soonest, current <= until { continue }
    soonest = until
  }
  return soonest
}

/// How long the Work list should wait before re-deriving snooze filing or
/// scheduled-wake filing. It targets the nearest future snooze deadline or
/// wake-grace deadline, clamped at both ends.
func workSnoozeRegroupDelay(
  sessions: [TerminalSessionSummary],
  chatSummaries: [String: AgentChatSessionSummary] = [:],
  now: Date = Date()
) -> TimeInterval? {
  var deadline = nextSessionSnoozeDeadline(sessions, now: now)
  for session in sessions {
    guard let wakeAt = workParsedDate(chatSummaries[session.id]?.nextWakeAt) else { continue }
    let graceDeadline = wakeAt.addingTimeInterval(120)
    guard graceDeadline > now else { continue }
    if let currentDeadline = deadline {
      if graceDeadline < currentDeadline { deadline = graceDeadline }
    } else {
      deadline = graceDeadline
    }
  }
  guard let deadline else { return nil }
  let remaining = deadline.timeIntervalSince(now)
  return min(max(remaining, workSnoozeTickMinDelay), workSnoozeTickMaxDelay)
}

/// The load-bearing early-wake comparison.
///
/// An error only raises a hand when it is STRICTLY NEWER than `snoozedAt`.
/// Without this, the very error the user snoozed on top of re-wakes the row
/// immediately and snooze does nothing at all. An error stamped at exactly
/// `snoozedAt` is the one being snoozed, so it does not wake either.
///
/// If the row carries no parseable `snoozedAt` we fail CLOSED (no wake): an
/// unknown baseline must not resurrect every historical error.
func isWakingSessionError(_ session: SessionSnoozeState, errorAt: String?) -> Bool {
  guard let errorDate = sessionSnoozeParsedDate(errorAt) else { return false }
  guard let snoozedAtDate = sessionSnoozeParsedDate(session.snoozedAt) else { return false }
  return errorDate > snoozedAtDate
}

/// Resolve why a snoozed row should wake right now, or nil to stay asleep.
/// Hand-raises are reported ahead of plain timer expiry because they carry the
/// more useful "woke" marker copy. A row that is not snoozed at all never wakes.
func resolveSessionWakeReason(
  _ session: SessionSnoozeState,
  signals: SessionWakeSignals = SessionWakeSignals(),
  now: Date = Date()
) -> SessionWakeReason? {
  guard sessionSnoozeParsedDate(session.snoozedUntil) != nil else { return nil }
  if signals.hasPendingInput == true { return .needsYou }
  if isWakingSessionError(session, errorAt: signals.errorAt) { return .error }
  if signals.turnCompleted == true { return .turnComplete }
  if isSessionSnoozeExpired(session, now: now) { return .timer }
  return nil
}

/// The snooze windows offered on iOS. Keys, copy, and deadline math mirror the
/// desktop `SNOOZE_DURATION_OPTIONS` / `snoozeDeadlineIso` exactly, so the same
/// choice means the same instant on both surfaces. Menu order is fixed:
/// shortest window first, open-ended last. `thisEvening` is omitted from the
/// resolved menu once 18:00 is within an hour or already past, matching
/// desktop's `resolveSnoozePresets`.
enum WorkSnoozeDuration: String, CaseIterable, Identifiable {
  case oneHour
  case thisEvening
  case tomorrowMorning
  case nextWeek
  case untilAsked

  var id: String { rawValue }

  var label: String {
    switch self {
    case .oneHour: return "In 1 hour"
    case .thisEvening: return "This evening"
    case .tomorrowMorning: return "Tomorrow"
    case .nextWeek: return "Next week"
    case .untilAsked: return "Until I'm asked"
    }
  }

  var symbol: String {
    switch self {
    case .oneHour: return "clock"
    case .thisEvening: return "sunset"
    case .tomorrowMorning: return "sunrise"
    case .nextWeek: return "calendar"
    case .untilAsked: return "hand.raised"
    }
  }

  /// Evening starts at 18:00 local; morning at 09:00 local.
  private static let eveningHour = 18
  private static let morningHour = 9

  /// Concrete deadline for a menu choice, computed on the client — there is no
  /// scheduler anywhere, every surface derives expiry by comparing to now.
  func deadline(from now: Date = Date(), calendar: Calendar = .current) -> Date? {
    func atLocalHour(_ hour: Int, dayOffset: Int = 0) -> Date? {
      guard let day = calendar.date(byAdding: .day, value: dayOffset, to: now) else { return nil }
      return calendar.date(bySettingHour: hour, minute: 0, second: 0, of: day)
    }

    switch self {
    case .oneHour:
      return now.addingTimeInterval(60 * 60)
    case .thisEvening:
      guard let evening = atLocalHour(Self.eveningHour) else { return nil }
      // Past 6pm already: this evening has gone, so roll to the next one.
      return evening > now ? evening : atLocalHour(Self.eveningHour, dayOffset: 1)
    case .tomorrowMorning:
      return atLocalHour(Self.morningHour, dayOffset: 1)
    case .nextWeek:
      // Calendar weekday values are Sunday = 1, Monday = 2. A choice made on
      // Monday means the following Monday, never a few hours later today.
      let monday = 2
      let today = calendar.component(.weekday, from: now)
      let daysUntilMonday = (monday - today + 7) % 7
      return atLocalHour(Self.morningHour, dayOffset: daysUntilMonday == 0 ? 7 : daysUntilMonday)
    case .untilAsked:
      return calendar.date(byAdding: .day, value: workSnoozeIndefiniteDays, to: now)
    }
  }
}

struct WorkSnoozeOption: Equatable {
  let duration: WorkSnoozeDuration
  let deadline: Date
}

/// Resolve the native menu from one wall-clock snapshot so filtering and
/// deadlines cannot disagree around the 17:00 / 18:00 boundary.
func workSnoozeOptions(
  now: Date = Date(),
  calendar: Calendar = .current
) -> [WorkSnoozeOption] {
  let eveningIsUseful: Bool = {
    guard let evening = calendar.date(bySettingHour: 18, minute: 0, second: 0, of: now) else {
      return false
    }
    return evening.timeIntervalSince(now) > 60 * 60
  }()

  return WorkSnoozeDuration.allCases.compactMap { duration in
    if duration == .thisEvening && !eveningIsUseful { return nil }
    guard let deadline = duration.deadline(from: now, calendar: calendar) else { return nil }
    return WorkSnoozeOption(duration: duration, deadline: deadline)
  }
}

extension TerminalSessionSummary {
  /// The row's snooze columns as the shared derivation input.
  var snoozeState: SessionSnoozeState {
    SessionSnoozeState(snoozedUntil: snoozedUntil, snoozedAt: snoozedAt)
  }

  /// True while the snooze window is still open. Purely derived from the clock.
  /// This is the RAW read the row chrome (chips, menus, wake labels) wants — use
  /// `isFiledAsSnoozed(summary:now:)` for anything that HIDES the row.
  func isSnoozed(now: Date = Date()) -> Bool {
    isSessionSnoozed(snoozeState, now: now)
  }

  /// Whether a list may file this row into its quiet Snoozed tail. A row whose
  /// canonical phase is `needsYou` is filed normally even while snoozed: the
  /// overlay yields to a raised hand, which keeps "Until I'm asked" honest.
  func isFiledAsSnoozed(summary: AgentChatSessionSummary?, now: Date = Date()) -> Bool {
    guard isSnoozed(now: now) else { return false }
    let phase = workCanonicalSessionState(session: self, summary: summary, now: now).phase
    return isSessionFiledAsSnoozed(snoozeState, phase: phase, now: now)
  }

  /// The "woke" marker a row carries until it is opened. Prefers the persisted
  /// `wokeReason`; a row whose snooze merely lapsed (expiry is derived, so no
  /// backend ever wrote a marker) falls back to the shared resolver so timer
  /// wakes still explain themselves. Mirrors the desktop `sessionWokeMarker`.
  func wokeMarker(now: Date = Date()) -> SessionWakeReason? {
    if sessionSnoozeParsedDate(wokeAt) != nil {
      let raw = wokeReason?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      // An empty persisted reason means "the snooze lapsed"; an unrecognized
      // one is no marker at all rather than an invented state.
      return raw.isEmpty ? .timer : SessionWakeReason(persisted: raw)
    }
    guard isSessionSnoozeExpired(snoozeState, now: now) else { return nil }
    let pending = pendingInputItemId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return resolveSessionWakeReason(
      snoozeState,
      signals: SessionWakeSignals(hasPendingInput: !pending.isEmpty, errorAt: lastTurnFailedAt),
      now: now
    )
  }

  /// Current settle override, if any.
  var resolvedSettleOverride: SessionSettleOverride? {
    SessionSettleOverride(persisted: settleOverride)
  }
}

// MARK: - Snooze / woke row presentation

/// "Until I'm asked" has no clock deadline, so it parks the row far enough out
/// that only a hand-raise brings it back. Mirrors the desktop `INDEFINITE_MS`.
let workSnoozeIndefiniteDays = 100 * 365
/// Any deadline beyond this reads as open-ended rather than a countdown.
/// Mirrors the desktop `INDEFINITE_LABEL_THRESHOLD_MS`.
private let workSnoozeIndefiniteLabelThreshold: TimeInterval = 365 * 24 * 60 * 60

/// The per-row wake line in the Snoozed group: "wakes in 3h", "wakes tomorrow",
/// "wakes when asked". Nil when the row has no usable deadline. Word-for-word
/// the desktop `snoozeWakeLabel`, including its calendar-day rounding.
func workSnoozeWakeLabel(
  _ snoozedUntil: String?,
  now: Date = Date(),
  calendar: Calendar = .current
) -> String? {
  guard let until = sessionSnoozeParsedDate(snoozedUntil) else { return nil }
  let remaining = until.timeIntervalSince(now)
  if remaining <= 0 { return "wakes now" }
  if remaining >= workSnoozeIndefiniteLabelThreshold { return "wakes when asked" }
  if remaining < 60 { return "wakes in 1m" }
  if remaining < 3600 { return "wakes in \(Int((remaining / 60).rounded()))m" }

  let dayDelta = calendar.dateComponents(
    [.day],
    from: calendar.startOfDay(for: now),
    to: calendar.startOfDay(for: until)
  ).day ?? 0
  if dayDelta == 0 { return "wakes in \(Int((remaining / 3600).rounded()))h" }
  if dayDelta == 1 {
    return remaining < 12 * 3600 ? "wakes in \(Int((remaining / 3600).rounded()))h" : "wakes tomorrow"
  }
  return "wakes in \(max(1, dayDelta))d"
}

/// Small status capsule shown next to a Work row title. The hue comes from the
/// shared tone token — amber for needs_you and nothing else, blue for work in
/// flight, emerald for finished, red for failed, violet for planning — so the
/// row cannot describe a session differently from the drawer or the widget.
/// Neutral badges render outlined rather than filled, which keeps a calm row
/// calm. Resting states have no badge at all, so callers gate on a non-nil
/// badge and the row never shifts layout.
///
/// The glyph is drawn for every state, not just the two whose word is ambiguous.
/// Shape carries as much of the meaning as hue does, and the six marks are the
/// desktop Activity and Activity-sheet language verbatim — a capsule that showed the
/// mark for only `stale` and `planning` meant a reader who had learnt the six
/// glyphs elsewhere met a different vocabulary here.
struct WorkSessionStatusCapsule: View {
  let badge: SessionBadge

  var body: some View {
    HStack(spacing: 3) {
      if let glyph = badge.glyph {
        Image(systemName: glyph.systemImage)
          .font(.system(size: 8, weight: .semibold))
      }
      Text(badge.label)
        .font(.caption2.weight(.semibold))
    }
    .foregroundStyle(tint)
    .padding(.horizontal, 7)
    .padding(.vertical, 2)
    .background(fill, in: Capsule())
    .overlay(Capsule().stroke(stroke, lineWidth: 0.5))
    .fixedSize()
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(accessibilityLabel)
  }

  private var isOutlined: Bool { badge.tone == .neutral }

  private var tint: Color {
    activityToneColor(badge.tone)
  }

  private var fill: Color {
    isOutlined ? Color.clear : tint.opacity(0.14)
  }

  private var stroke: Color {
    isOutlined ? tint.opacity(0.4) : tint.opacity(0.3)
  }

  /// The canonical word, not a second phrasing of it. This used to be a
  /// hand-written switch that said "Needs your input" where every other surface
  /// says "Needs you" and "Stale, no recent activity" where they say "Idle" —
  /// three vocabularies for six states, two of them audible only to VoiceOver.
  private var accessibilityLabel: String {
    badge.kind.stateGroup.label
  }
}
