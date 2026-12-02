import Foundation

// ---------------------------------------------------------------------------
// The vocabulary of "is this machine awake, and what do we say about it".
//
// Lifted out of SyncService.swift, which had no business owning a set of pure
// functions two view layers and the navigation guard all read. Everything here
// is free of the service: give it a roster row's facts and it answers.
//
// Two windows live here and they are deliberately different lengths. Read the
// doc comments before collapsing them into one.
// ---------------------------------------------------------------------------

/// Why opening work on a machine should ask before it dials.
enum SyncMachineWakeNeed: Equatable {
  /// Not reachable, but seen recently — a Mac with its lid shut.
  case asleep
  /// Not reachable and not seen in a long time, or never seen.
  case unreachable

  /// Six words or fewer: this is a status line, not an explanation.
  var statusLabel: String {
    switch self {
    case .asleep: return "It\u{2019}s asleep."
    case .unreachable: return "It\u{2019}s offline."
    }
  }
}

/// How recently a machine must have checked in for a *confirm-before-dialling*
/// prompt to read "it's asleep" rather than "it's offline".
///
/// This is the wake question, not the presence question, and it is generous on
/// purpose: the user has just tapped a link that names this machine, dialling it
/// is what wakes it, and the cost of asking "wake it?" about a Mac that turns
/// out to be genuinely gone is one declined prompt. The cost of refusing to ask
/// is a dead link. `syncMachineSleepInferenceWindow` is the far shorter window
/// that governs what we are willing to SAY about a machine nobody asked to open.
let syncMachineRecentlySeenWindow: TimeInterval = 24 * 60 * 60

/// The single place that decides whether a machine is awake enough to open work
/// on without asking.
///
/// An announced `sleepState` outranks everything else here. The directory's
/// `online` flag is computed from heartbeat freshness, so a Mac that shut its
/// lid thirty seconds ago is still "online" — which is exactly how the machine
/// list came to offer "Connect" on a machine that was already dark, and how the
/// failure that followed got blamed on the relay. A host announces its suspend
/// in the beat before it goes down, and believing that announcement over a
/// heartbeat we now know to be stale is the whole point of publishing it.
///
/// Everything else still infers: `awake` tells us nothing `online` does not,
/// and a host that never announced (an older build, or a machine that lost
/// power mid-beat) falls back to presence — offline but seen recently is a lid
/// that was shut, offline and long silent is a machine that is gone.
func syncMachineWakeNeed(
  online: Bool,
  lastSeenAt: Date?,
  sleepState: AccountMachineSleepState? = nil,
  sleepStateAt: Date? = nil,
  now: Date = Date()
) -> SyncMachineWakeNeed? {
  if sleepState == .asleep,
     !syncSleepAnnouncementIsStale(sleepStateAt: sleepStateAt, now: now) {
    return .asleep
  }
  guard !online else { return nil }
  guard let lastSeenAt,
        now.timeIntervalSince(lastSeenAt) <= syncMachineRecentlySeenWindow,
        // A last-seen stamp from the future is a clock skew, not freshness.
        lastSeenAt.timeIntervalSince(now) <= 0 else {
    return .unreachable
  }
  return .asleep
}

/// How long after a machine's last heartbeat we still call its silence "asleep"
/// rather than "offline".
///
/// Mirrors `MACHINE_SLEEP_INFERENCE_WINDOW_MS` in
/// `apps/desktop/src/shared/types/power.ts` and must move with it: the phone,
/// the desktop and the brain are not allowed to disagree about whether a
/// machine is awake. Ten minutes, because past that the honest answer is "we
/// don't know", and a Mac that was powered off six hours ago must not read
/// "Asleep" next to a Wake button that cannot work.
let syncMachineSleepInferenceWindow: TimeInterval = 10 * 60

/// Whether an announced suspend has aged out of being a fact.
///
/// The directory's upsert coalesces `sleep_state`, so it can never write the
/// column back to NULL: a machine that slept and was then downgraded to a build
/// that omits the field — or whose resume announcement was lost — would keep a
/// stored `asleep` forever. Since asleep outranks connected, that pins a
/// reachable machine at "Asleep" with no way back. Bounding the announcement by
/// the same window we infer over is what makes the state recoverable.
///
/// Mirrors `sleepAnnouncementIsStale` in
/// `apps/desktop/src/shared/types/power.ts`, which means all three edges have
/// to agree, not just the window length:
/// - a missing stamp is stale — an announcement we cannot date is not evidence;
/// - a future stamp is clock skew, not age, so it stays fresh;
/// - the boundary is `>=`, so an announcement exactly one window old has
///   already aged out rather than surviving a tick longer on one platform.
func syncSleepAnnouncementIsStale(sleepStateAt: Date?, now: Date = Date()) -> Bool {
  guard let sleepStateAt else { return true }
  return now.timeIntervalSince(sleepStateAt) >= syncMachineSleepInferenceWindow
}

/// What a client shows for a machine, most-alive first. Mirrors
/// `MachinePresence` in `apps/desktop/src/shared/types/power.ts`.
enum SyncMachinePresence: Equatable {
  /// We hold a live channel to it right now.
  case connected
  /// It is heartbeating to the account directory.
  case online
  /// It announced a suspend, or went silent recently enough that sleep is the
  /// only reasonable reading.
  case asleep
  /// Silent long enough that we no longer claim to know.
  case offline
}

/// The single place the presence WORD comes from, mirroring
/// `resolveMachinePresence` on the desktop.
///
/// An announced suspend deliberately outranks `connected`. That ordering IS the
/// bug fix: a channel to a sleeping machine does not report itself closed — the
/// socket simply stops answering, and every layer above keeps rendering the last
/// thing it believed, which is how a phone said "Connected" to a Mac that had
/// been asleep for three minutes. The machine's own "I am going to sleep now",
/// sent while it could still speak, is better evidence than a connection flag
/// that has not yet discovered otherwise. A resume normally republishes `awake`
/// on the next heartbeat — but it is not guaranteed to arrive, and the directory
/// cannot clear the column, so the announcement is age-bounded rather than
/// trusted forever.
func syncMachinePresence(
  connected: Bool,
  online: Bool,
  sleepState: AccountMachineSleepState?,
  sleepStateAt: Date? = nil,
  lastSeenAt: Date?,
  now: Date = Date()
) -> SyncMachinePresence {
  // Bounded, for the reason `syncSleepAnnouncementIsStale` documents: an
  // announcement the directory can never clear must not pin a live machine.
  if sleepState == .asleep,
     !syncSleepAnnouncementIsStale(sleepStateAt: sleepStateAt, now: now) {
    return .asleep
  }
  if connected { return .connected }
  if online { return .online }
  guard let lastSeenAt else { return .offline }
  // A clock skew that puts the heartbeat in the future is still a recent
  // heartbeat, not a reason to call the machine gone — the same reading the
  // desktop takes, and the deliberate difference from `syncMachineWakeNeed`,
  // which refuses to promise a wake on a stamp it cannot trust.
  return now.timeIntervalSince(lastSeenAt) < syncMachineSleepInferenceWindow
    ? .asleep
    : .offline
}

/// Whether a power reading is recent enough to state as a fact.
///
/// A battery level from three days ago is a number, not a fact, and an
/// announced sleep does not refresh the heartbeat that carried the reading —
/// so a machine that suspended and then lost power would otherwise keep
/// reporting a charge it no longer has.
func syncMachinePowerReadingIsFresh(
  directoryOnline: Bool,
  lastSeenAt: Date?,
  now: Date = Date()
) -> Bool {
  if directoryOnline { return true }
  guard let lastSeenAt else { return false }
  return now.timeIntervalSince(lastSeenAt) < syncMachineSleepInferenceWindow
}

/// The one prompt shown when opening work means waking the machine it lives on.
struct SyncMachineWakeRequest: Identifiable, Equatable {
  enum Stage: Equatable {
    /// Waiting on the tap.
    case confirm
    /// Dialling. The dial is what wakes the machine.
    case waking
    /// The attempt ended badly and said why. Retryable from the same card.
    case failed(String)
  }

  let id: UUID
  let machineName: String
  let need: SyncMachineWakeNeed
  var stage: Stage
}

/// What the wake card is allowed to say after a wake attempt failed.
///
/// The attempt failure leads, and reading `lastError` first was the bug: a
/// failed switch restores the connection it interrupted, and that restore
/// clears `lastError` on the way out — once in `publishReconnectStarted` and
/// again on the restore's own `hello_ok`. On this flow's most common shape — a
/// phone attached to one Mac, opening a link that names another — the honest
/// "It didn't wake up in time." was therefore already erased by the time the
/// card asked for it, and the user got a generic line about a wake that had in
/// fact timed out. `SyncConnectAttemptFailure` is the value built to outlive
/// that restore, so it is the one the card reads.
///
/// `lastError` stays as the fallback because the authorization and
/// account-mismatch guards in `pairWithAccountMachine` return without recording
/// an attempt failure at all, and their message is the truest thing available.
func syncWakeRetryFailureMessage(
  attemptFailure: SyncConnectAttemptFailure?,
  lastError: String?
) -> String {
  // `syncNonEmpty` is a SyncService member and this is deliberately a free
  // function, so the same "blank is absent" trim is spelled out here.
  func stated(_ value: String?) -> String? {
    guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines),
          !trimmed.isEmpty else { return nil }
    return trimmed
  }
  return stated(attemptFailure?.message)
    ?? stated(lastError)
    ?? "Couldn\u{2019}t reach it."
}

/// How long an unanswered wake prompt waits before it reads as "Not now".
///
/// Bounded so a navigation can never park forever behind a card that nothing
/// is on screen to answer.
let syncMachineWakePromptTimeout: TimeInterval = 90

// ---------------------------------------------------------------------------
// "This machine is updating", one answer for every surface.
//
// Mirrors `apps/desktop/src/shared/machineUpdating.ts`; change both together.
// A machine that stops to install an update drops every link for a while and
// then comes back on a new version. The phone shows that as "Updating…"
// instead of "Can't reach" or "Offline", and it fails closed: any doubt (a
// manual disconnect, a refused sign-in, sleep after the install, a download
// that never stopped the machine, an old or future timestamp, the platform's
// time limit) reads as a normal disconnect.
// ---------------------------------------------------------------------------

/// Windows installs replace the whole app folder and can take minutes.
let syncWindowsMachineUpdateDisconnectMaskWindow: TimeInterval = 180
let syncWindowsMachineUpdateSlowThreshold: TimeInterval = 120
/// macOS and Linux swap the app and restart in well under a minute.
let syncPosixMachineUpdateDisconnectMaskWindow: TimeInterval = 90
let syncPosixMachineUpdateSlowThreshold: TimeInterval = 45
/// No platform known: between the two.
let syncUnknownPlatformMachineUpdateDisconnectMaskWindow: TimeInterval = 150
let syncUnknownPlatformMachineUpdateSlowThreshold: TimeInterval = 90
/// The longest any platform may read as updating; a bound for untrusted ages.
let syncMaxMachineUpdateDisconnectMaskWindow: TimeInterval = syncWindowsMachineUpdateDisconnectMaskWindow
/// How far ahead of this clock a start time may be before it is refused.
private let syncMachineUpdateClockSlack: TimeInterval = 30
/// A directory heartbeat this long after the install beat means the brain is back.
private let syncMachineUpdateDirectoryStaleHeartbeat: TimeInterval = 5
private let syncMachineUpdateMaxTargetVersionChars = 64
private let syncMachineUpdateMaxPlatformChars = 32

private enum SyncMachineUpdatePlatformFamily { case windows, posix, unknown }

/// `win32`, `windows`, `win32-x64` -> windows; `darwin`, `linux`, `darwin-arm64` -> posix.
private func syncMachineUpdatePlatformFamily(_ platformOrArch: String?) -> SyncMachineUpdatePlatformFamily {
  let value = (platformOrArch ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  if value.isEmpty { return .unknown }
  if value == "win32" || value == "windows" || value.hasPrefix("win32-") { return .windows }
  if value == "darwin" || value == "linux" || value == "macos"
    || value.hasPrefix("darwin-") || value.hasPrefix("linux-") {
    return .posix
  }
  return .unknown
}

/// How long after an install starts a lost link still reads as "updating".
func syncMachineUpdateDisconnectMaskWindow(platform: String?) -> TimeInterval {
  switch syncMachineUpdatePlatformFamily(platform) {
  case .windows: return syncWindowsMachineUpdateDisconnectMaskWindow
  case .posix: return syncPosixMachineUpdateDisconnectMaskWindow
  case .unknown: return syncUnknownPlatformMachineUpdateDisconnectMaskWindow
  }
}

/// After this long the text adds "taking longer than usual".
func syncMachineUpdateSlowThreshold(platform: String?) -> TimeInterval {
  switch syncMachineUpdatePlatformFamily(platform) {
  case .windows: return syncWindowsMachineUpdateSlowThreshold
  case .posix: return syncPosixMachineUpdateSlowThreshold
  case .unknown: return syncUnknownPlatformMachineUpdateSlowThreshold
  }
}

private func syncMachineUpdateCleanText(_ value: String?, maxChars: Int) -> String? {
  guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines),
        !trimmed.isEmpty, trimmed.count <= maxChars else { return nil }
  return trimmed
}

enum SyncMachineUpdatingSource: Equatable {
  case hostLive
  case directory
  case callerInstall
}

/// The install a host announced over a live link (`host_health.updating` or
/// the hello's `hostHealth.updating`), pinned to this phone's clock.
struct SyncHostLiveUpdating: Equatable {
  let targetVersion: String?
  let startedAt: Date
  let platform: String?
}

/// Reads `hostHealth.updating` (`SyncHostUpdating` on the desktop). Tolerates
/// older hosts (no field) and malformed values; mirrors `hostUpdatingFromHealth`.
func parseSyncHostLiveUpdating(_ hostHealth: Any?, now: Date = Date()) -> SyncHostLiveUpdating? {
  guard let health = hostHealth as? [String: Any],
        let updating = health["updating"] as? [String: Any],
        let startedAgoMs = (updating["startedAgoMs"] as? NSNumber)?.doubleValue,
        startedAgoMs.isFinite, startedAgoMs >= 0,
        startedAgoMs < syncMaxMachineUpdateDisconnectMaskWindow * 1000 else { return nil }
  return SyncHostLiveUpdating(
    targetVersion: syncMachineUpdateCleanText(updating["targetVersion"] as? String, maxChars: syncMachineUpdateMaxTargetVersionChars),
    startedAt: now.addingTimeInterval(-startedAgoMs / 1000),
    platform: syncMachineUpdateCleanText(updating["platform"] as? String, maxChars: syncMachineUpdateMaxPlatformChars)
  )
}

/// A machine that reads as "updating" right now.
struct SyncMachineUpdatingVerdict: Equatable {
  let targetVersion: String?
  let startedAt: Date
  let takingLonger: Bool
  let source: SyncMachineUpdatingSource

  /// "Updating…" or "Updating to 1.2.3…", plus the slow clause after the
  /// platform's threshold. For a row's second line.
  var statusLine: String {
    let base = targetVersion.map { "Updating to \($0)" } ?? "Updating"
    return takingLonger ? "\(base) (taking longer than usual)\u{2026}" : "\(base)\u{2026}"
  }

  /// "Updating Studio…", for a status chip or card title. Mirrors
  /// `describeMachineUpdatingShort`.
  func shortLine(machineName: String) -> String {
    takingLonger
      ? "Updating \(machineName) (taking longer than usual)\u{2026}"
      : "Updating \(machineName)\u{2026}"
  }

  /// "Studio is updating to 1.2.3 — try again in a moment." Mirrors
  /// `describeMachineUpdatingDetail`.
  func detailLine(machineName: String) -> String {
    let target = targetVersion.map { " to \($0)" } ?? ""
    return takingLonger
      ? "\(machineName) is updating\(target), and it is taking longer than usual \u{2014} try again in a moment."
      : "\(machineName) is updating\(target) \u{2014} try again in a moment."
  }
}

/// The account directory's view of an install, from the machine's row.
struct SyncMachineDirectoryUpdating: Equatable {
  var updateState: AccountMachineUpdateState?
  var updateTargetVersion: String?
  var updateStateAt: Date?
  var platform: String?
  var lastSeenAt: Date?
}

/// An install this phone started on the machine (`MachineUpdateAttempt`).
struct SyncMachineCallerInstall: Equatable {
  var pendingVersion: String?
  var startedAt: Date
  var downloading: Bool
}

/// Everything the verdict reads. Mirrors `MachineUpdatingInput`.
struct SyncMachineUpdatingInput {
  var now: Date = Date()
  /// The machine's platform or runtime arch (`darwin`, `win32-x64`), when known.
  var platform: String?
  /// Whether this phone holds a live link to the machine right now.
  var connected: Bool = false
  /// The version the machine reports while connected.
  var currentVersion: String?
  /// When the machine's current process started (this phone's clock).
  var hostStartedAt: Date?
  /// This phone has no network; nothing it cannot reach is "updating".
  var thisComputerOffline: Bool = false
  /// The person disconnected the machine; a lost link is theirs, not the update's.
  var manuallyDisconnected: Bool = false
  /// The last attempt failed for a reason other than reachability (a refused
  /// sign-in, a revoked pairing). `nil`, `unreachable`, `timeout` and
  /// `unknown` are reachability failures, which an install restart produces.
  var errorFailure: String?
  var sleepState: AccountMachineSleepState?
  var sleepStateAt: Date?
  var hostLive: SyncHostLiveUpdating?
  var directory: SyncMachineDirectoryUpdating?
  var callerInstall: SyncMachineCallerInstall?
}

private struct SyncMachineUpdatingSignal {
  let targetVersion: String?
  let startedAt: Date
  let platform: String?
  let source: SyncMachineUpdatingSource
}

private func syncMachineUpdateIsReachabilityFailure(_ failure: String?) -> Bool {
  guard let failure else { return true }
  return failure == "unreachable" || failure == "timeout" || failure == "unknown"
}

/// The candidate signals, strongest first. Each is still unvalidated.
private func syncMachineUpdatingCandidates(_ input: SyncMachineUpdatingInput) -> [SyncMachineUpdatingSignal] {
  var signals: [SyncMachineUpdatingSignal] = []
  if let hostLive = input.hostLive {
    signals.append(SyncMachineUpdatingSignal(
      targetVersion: syncMachineUpdateCleanText(hostLive.targetVersion, maxChars: syncMachineUpdateMaxTargetVersionChars),
      startedAt: hostLive.startedAt,
      platform: hostLive.platform,
      source: .hostLive
    ))
  }
  if let directory = input.directory,
     directory.updateState == .installing,
     let updateStateAt = directory.updateStateAt {
    let heartbeatAfterInstall = directory.lastSeenAt.map {
      $0.timeIntervalSince(updateStateAt) > syncMachineUpdateDirectoryStaleHeartbeat
    } ?? false
    if !heartbeatAfterInstall {
      signals.append(SyncMachineUpdatingSignal(
        targetVersion: syncMachineUpdateCleanText(directory.updateTargetVersion, maxChars: syncMachineUpdateMaxTargetVersionChars),
        startedAt: updateStateAt,
        platform: directory.platform,
        source: .directory
      ))
    }
  }
  // A download never stops the machine, so it never explains a lost link.
  if let callerInstall = input.callerInstall, !callerInstall.downloading {
    signals.append(SyncMachineUpdatingSignal(
      targetVersion: syncMachineUpdateCleanText(callerInstall.pendingVersion, maxChars: syncMachineUpdateMaxTargetVersionChars),
      startedAt: callerInstall.startedAt,
      platform: nil,
      source: .callerInstall
    ))
  }
  return signals
}

/// Whether the machine should read as "updating" rather than disconnected.
/// Fails closed: anything that says otherwise, or any doubt, is nil. Mirrors
/// `resolveMachineUpdatingState`.
func resolveSyncMachineUpdatingState(_ input: SyncMachineUpdatingInput) -> SyncMachineUpdatingVerdict? {
  let now = input.now
  guard now.timeIntervalSince1970.isFinite else { return nil }
  if input.thisComputerOffline || input.manuallyDisconnected { return nil }
  guard syncMachineUpdateIsReachabilityFailure(input.errorFailure) else { return nil }

  for signal in syncMachineUpdatingCandidates(input) {
    let startedAt = signal.startedAt
    guard startedAt.timeIntervalSince1970.isFinite else { continue }
    if startedAt.timeIntervalSince(now) > syncMachineUpdateClockSlack { continue }
    let platform = nonEmptyTrimmed(signal.platform) ?? nonEmptyTrimmed(input.platform)
    let elapsed = max(0, now.timeIntervalSince(startedAt))
    if elapsed >= syncMachineUpdateDisconnectMaskWindow(platform: platform) { continue }

    // Sleep announced after the install started: the machine went to sleep,
    // whatever the install did.
    if input.sleepState == .asleep, let sleepStateAt = input.sleepStateAt, sleepStateAt > startedAt {
      return nil
    }

    if input.connected {
      let current = syncMachineUpdateCleanText(input.currentVersion, maxChars: syncMachineUpdateMaxTargetVersionChars)
      // Back on the new version (on the target's track): the update is done.
      // A Beta -> Stable switch targets a lower semver on Stable, so comparing
      // versions alone would falsely treat the old Beta build as "done".
      if let current,
         let target = signal.targetVersion,
         adeVersionIsBetaTrack(current) == adeVersionIsBetaTrack(target),
         compareAdeVersions(current, target) >= 0 {
        return nil
      }
      // A process that started after the install, still on the old version:
      // the install aborted and the old app came back.
      if let hostStartedAt = input.hostStartedAt, hostStartedAt > startedAt { return nil }
    }

    return SyncMachineUpdatingVerdict(
      targetVersion: signal.targetVersion,
      startedAt: startedAt,
      takingLonger: elapsed >= syncMachineUpdateSlowThreshold(platform: platform),
      source: signal.source
    )
  }
  return nil
}

extension AccountMachine {
  /// The directory's install announcement for this row.
  var directoryUpdating: SyncMachineDirectoryUpdating {
    SyncMachineDirectoryUpdating(
      updateState: updateState,
      updateTargetVersion: updateTargetVersion,
      updateStateAt: machineLastSeenDate(epochMilliseconds: updateStateAt),
      platform: platform,
      lastSeenAt: machineLastSeenDate(epochMilliseconds: lastSeenAt)
    )
  }

  /// The verdict from the directory row alone, for a row this phone holds no
  /// link to (the account machine lists, a machine chip).
  func directoryUpdatingVerdict(now: Date = Date()) -> SyncMachineUpdatingVerdict? {
    resolveSyncMachineUpdatingState(SyncMachineUpdatingInput(
      now: now,
      platform: platform,
      sleepState: sleepState,
      sleepStateAt: machineLastSeenDate(epochMilliseconds: sleepStateAt),
      directory: directoryUpdating
    ))
  }
}
