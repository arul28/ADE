import SwiftUI

@main
struct ADEApp: App {
  /// First of all stored properties: they start in order, and `syncService`
  /// below writes the device id `InstallHistory` reads as "ran before". The
  /// rename notice seeds first because it also reads the color scheme the
  /// second call saves; the color scheme must seed before `SyncService` too,
  /// or every new install looks like one that ran before and never gets the
  /// dark default.
  private let firstLaunchDefaultsSeeded: Void = {
    BrandRenameNotice.seedIfNeeded()
    ADEColorSchemeChoice.seedDefaultIfNeeded()
  }()
  @UIApplicationDelegateAdaptor(ADEAppDelegate.self) private var appDelegate
  @Environment(\.scenePhase) private var scenePhase
  // Owned here, not observed: the app's body only hands these to the
  // environment, and an observing root re-evaluated the whole scene on every
  // publish (a live machine publishes several times a second), which also
  // rebuilt any open menu under it. The screens observe what they read.
  @State private var syncService = SyncService()
  /// Roster connections to every paired machine other than the focused one.
  @State private var machineFleet = MachineFleet()
  /// App-level dictation singleton. Owning the single `SpeechDictationService`
  /// here (rather than per-composer) lets recording survive navigation and
  /// drive the global in-app recording pill.
  @State private var dictationController = DictationController()
  /// ClerkKit-backed account state (identity + directory machines). A singleton
  /// so it's reachable from sheets without threading it through the environment.
  @State private var accountService = AccountService.shared
  @State private var appUpdateAdvisor = AppUpdateAdvisor()
  @State private var didBootstrapSync = false
  @State private var lastActivationSyncAt = Date.distantPast
  @State private var didEnterBackground = false
  /// Pending cross-machine deep link awaiting a "Send to Mac" confirmation.
  /// Driven by `.adeSendToMacRequested` notifications from `DeepLinkRouter`.
  @State private var sendToMacTarget: SendToMacTarget?
  /// Pending sign-in of another computer awaiting approval on this phone.
  /// Driven by `.adeDeviceSignInRequested` notifications from `DeepLinkRouter`.
  @State private var deviceSignInRequest: DeviceSignInRequest?
  /// A lane link to a lane ADE Cloud kept without a computer.
  /// Driven by `.adeKeptLaneRequested` notifications from `DeepLinkRouter`.
  @State private var keptLaneTarget: KeptLaneLinkTarget?

  @MainActor
  init() {
    // Analytics first: the crash reporter mirrors errors into it, and Sentry
    // can send the previous launch's crash as soon as it starts.
    ProductAnalytics.shared.configure()
    // Then crash reporting, so a crash later in launch is still captured.
    CrashReporting.start()
    // The launch update gate's cover: from the first scene on, a phone below
    // its minimum shows only "Update ADE to keep working".
    PhoneUpdateGateWindows.shared.start()
    ADEIntentCommandRegistry.register(ADESyncIntentBridge.shared)
    // Nothing from a previous launch can still be on screen, so this is the one
    // moment the whole preview cache is provably unreferenced. Previews are
    // otherwise reclaimed when the last preview sheet tears down.
    WorkChatAttachmentPreviewFiles.sweepAtLaunch()
    CrashReporting.breadcrumb("launch", message: "app init done")
  }

  var body: some Scene {
    WindowGroup {
      #if DEBUG
      // Fixture-screen mode: `-adePreviewScreen <name>` renders one screen from
      // in-process fixtures and starts none of the app's live machinery, so a
      // simulator can screenshot a design change with no pairing, no brain, and
      // no network. Absent the argument this is the normal app, and the whole
      // branch is compiled out of release.
      if let duoPreview = DuoPreviewRouter.requestedName {
        DuoPreviewHost(name: duoPreview)
          .liveStageHost()
          .duoLayoutRoot()
          .environmentObject(syncService)
          .environmentObject(machineFleet)
          .environmentObject(dictationController)
          .environmentObject(accountService)
      } else if let previewScreen = ADEPreviewScreen.requested {
        ADEPreviewScreenHost(screen: previewScreen)
          .liveStageHost()
          .environmentObject(syncService)
          .environmentObject(machineFleet)
          .environmentObject(dictationController)
          .environmentObject(accountService)
          // A preview screen takes links too, so a link's route can be
          // checked over fixtures (`simctl openurl daex://bot/<id>`).
          .onOpenURL { DeepLinkRouter.shared.handle($0) }
      } else {
        mainContent
      }
      #else
      mainContent
      #endif
    }
  }

  @ViewBuilder
  private var mainContent: some View {
    ContentView()
        .environmentObject(syncService)
        .environmentObject(machineFleet)
        .environmentObject(dictationController)
        .environmentObject(accountService)
        .environmentObject(appUpdateAdvisor)
        .task {
          // Configure ClerkKit and restore any cached session as early as
          // possible so the account surface has determinate state. No-op when
          // no publishable key is wired into the build.
          await accountService.bootstrap()
        }
        .task {
          await appUpdateAdvisor.checkForUpdates()
        }
        .task {
          // The first read of the minimum, then every 3 hours in front.
          ClientUpdateGateStore.shared.appBecameActive()
        }
        .task {
          guard !didBootstrapSync else { return }
          didBootstrapSync = true
          // A hang report names what kept publishing (`ADEHangContext`).
          CrashReporting.watchPublishes(of: syncService.objectWillChange, source: "sync")
          CrashReporting.watchPublishes(of: machineFleet.objectWillChange, source: "fleet")
          CrashReporting.watchPublishes(of: accountService.objectWillChange, source: "account")
          CrashReporting.breadcrumb("launch", message: "sync bootstrap started")
          // The first keychain read can take seconds; start it now, off the
          // main thread, so the first connection finds the key ready.
          Task { await DpopKeyService.shared.warmKey() }
          lastActivationSyncAt = Date()
          await PushNotificationService.shared.clearAppBadge()
          // App Clip → full app handoff: adopt clip-scanned pairing
          // credentials before the first connect so a fresh install lands
          // already paired.
          await syncService.adoptClipPairingHandoffIfPresent()
          // Fold the most recently opened chats from disk while the socket
          // comes up, so reopening any of them paints on the first frame.
          syncService.warmRecentChatThreads()
          CrashReporting.breadcrumb("launch", message: "recent chats warmed")
          // Every other paired machine gets its light roster connection.
          machineFleet.attach(syncService)
          // Lane moves the last app run left unfinished go on: their reads,
          // and the ADE Cloud computer's delete once a move is checked.
          LaneMoveRuns.shared.resume(sync: syncService)
          // The live state, not `scenePhase`: this task captured the phase it
          // started with (inactive at launch), and the move to active usually
          // lands during the awaits above. The stale read paused every roster
          // connection until the next background/foreground.
          machineFleet.setAppActive(UIApplication.shared.applicationState == .active)
          await syncService.handleForegroundTransition()
        }
        .onChange(of: scenePhase) { oldPhase, newPhase in
          // A launch in the background (a silent push) never reports a move to
          // .background: stamp leaving it, so a socket iOS suspended meanwhile
          // reads as suspended, not as a live drop.
          if oldPhase == .background, newPhase != .background {
            SyncLiveDropReport.noteAppBackgrounded()
          }
          if newPhase == .background {
            didEnterBackground = true
            // Stamp the suspension so the next foreground can tell a glance at
            // the notification shade from an hour in a pocket. iOS suspends
            // sockets without a close event, so the gap is the only evidence
            // available about whether the connection is still real.
            syncService.handleBackgroundTransition()
            SyncLiveDropReport.noteAppBackgrounded()
            // Roster connections to other machines close in the background;
            // push and Activity cover "needs you" meanwhile.
            machineFleet.setAppActive(false)
            accountService.stopAttentionPolling()
            ClientUpdateGateStore.shared.appEnteredBackground()
            ProductAnalytics.shared.flush()
            // Reclaim draft-attachment directories no live key names. Preview
            // copies are NOT dropped here: backgrounding does not dismiss a
            // sheet, so a QuickLook controller or an `AVPlayer` can still be
            // holding one of those URLs open — deleting it out from under them
            // is a blank preview or a stalled video on the next foreground.
            // They are reclaimed on preview teardown and at launch instead.
            WorkComposerDraftStore.purgeOrphanedAttachmentCaches()
            Task { await accountService.updateAttentionAppForeground(false) }
            return
          }
          guard newPhase == .active else { return }
          if didBootstrapSync { machineFleet.setAppActive(true) }
          accountService.startAttentionPolling()
          if didEnterBackground {
            didEnterBackground = false
            ProductAnalytics.shared.captureAppOpened(.foreground)
          }
          // Clear the badge on every foreground, independent of the sync
          // throttle below — a lingering count after re-entry reads as stale.
          Task { await PushNotificationService.shared.clearAppBadge() }
          // Chats muted on another device since the app was last open.
          Task { await PushNotificationService.shared.refreshAccountMutedSessions() }
          Task { await accountService.updateAttentionAppForeground(true) }
          Task { await appUpdateAdvisor.checkForUpdates() }
          ClientUpdateGateStore.shared.appBecameActive()
          // Defense-in-depth: drain intent commands queued by an extension
          // process while the bridge wasn't reachable (cold launch drains via
          // register(); this covers warm foregrounds).
          Task { await ADEIntentCommandRegistry.drainPendingCommands() }
          Task { await accountService.refreshAttentionSnapshot() }
          // The account's project list: the changes since the last read.
          AccountProjectStore.shared.refreshOnForeground()
          guard didBootstrapSync else { return }
          let now = Date()
          guard now.timeIntervalSince(lastActivationSyncAt) > 1.0 else { return }
          lastActivationSyncAt = now
          Task {
            await syncService.handleForegroundTransition()
          }
        }
        .onOpenURL { url in
          DeepLinkRouter.shared.handle(url)
        }
        .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
          guard let url = activity.webpageURL else { return }
          DeepLinkRouter.shared.handle(url)
        }
        .onReceive(NotificationCenter.default.publisher(for: .adeSendToMacRequested)) { note in
          // Parse the URL out of the payload posted by `DeepLinkRouter`. We
          // accept either a `URL` or a `String` so callers don't have to
          // serialise the same value twice.
          let url: URL?
          if let direct = note.userInfo?["url"] as? URL {
            url = direct
          } else if let string = note.userInfo?["url"] as? String {
            url = URL(string: string)
          } else {
            url = nil
          }
          guard let resolved = url else { return }
          sendToMacTarget = SendToMacTarget(url: resolved)
        }
        .sheet(item: $sendToMacTarget) { target in
          SendToMacCard(target: target) {
            sendToMacTarget = nil
          }
          .environmentObject(syncService)
        }
        .onReceive(NotificationCenter.default.publisher(for: .adeKeptLaneRequested)) { note in
          guard let laneId = note.userInfo?["laneId"] as? String else { return }
          keptLaneTarget = KeptLaneLinkTarget(laneId: laneId)
        }
        .sheet(item: $keptLaneTarget) { target in
          KeptLaneLinkSheet(laneId: target.laneId) {
            keptLaneTarget = nil
          }
        }
        .onReceive(NotificationCenter.default.publisher(for: .adeDeviceSignInRequested)) { note in
          guard let raw = note.userInfo?["url"] as? String, let url = URL(string: raw) else { return }
          deviceSignInRequest = DeviceSignInRequest(url: url)
        }
        .sheet(item: $deviceSignInRequest) { request in
          DeviceSignInApprovalSheet(request: request) {
            deviceSignInRequest = nil
          }
          // One sheet, and so one approval model, for each code: a second link
          // cannot reset an approval that is in flight for the first.
          .id(request.userCode)
          .environmentObject(accountService)
        }
        // Publishes `\.duoLayout` (the inner display's width and fold) to the
        // whole app, the same way the Duo fixture branch above does. Without it
        // every Duo-aware view would read the default (compact, no fold) and the
        // app would never show its wide layouts.
        // The live stage (a device stream) draws over everything, inside it.
        .liveStageHost()
        .duoLayoutRoot()
  }
}

// MARK: - Attention action command bridge

/// Maps the cross-target intent commands to main-app remote commands.
/// Kept in a tiny bridge so App Intent actions do not link `SyncService`.
@MainActor
private final class ADESyncIntentBridge: ADEIntentCommandBridge {
  /// A notification action can launch the app in the background before the
  /// account has started. Restore the account and its machine list first, so
  /// the push's machine can be found. When they cannot load, the push's machine
  /// cannot be verified, and the action sends nothing (see `dispatch`).
  @MainActor
  private static func accountMachinesReady() async -> Bool {
    let account = AccountService.shared
    await account.bootstrap()
    guard account.phase == .signedIn else { return false }
    if account.machines.isEmpty { await account.loadMachines() }
    return !account.machines.isEmpty
  }

  static let shared = ADESyncIntentBridge()

  private init() {}

  func dispatch(_ kind: ADEIntentCommandKind, payload: [String: Any]) async {
    let mapped: RemoteCommandKind
    switch kind {
    case .approveSession: mapped = .approveSession
    case .denySession: mapped = .denySession
    case .restartSession: mapped = .restartSession
    case .retryPrChecks: mapped = .retryPrChecks
    }
    guard let sync = SyncService.shared else { return }
    // A phone below its minimum does nothing from a notification or Live
    // Activity button either: the cover is the only thing it can do.
    guard !ClientUpdateGateStore.shared.isPhoneBlocked else {
      CrashReporting.breadcrumb("update_gate", message: "intent command dropped while blocked")
      return
    }
    // An account push names the machine that asked. Approve or deny THAT
    // machine's request, never whichever host happens to be focused: connect to
    // it first, and send nothing if it cannot be reached.
    if let machineKey = (payload["accountMachineKey"] as? String)?
      .trimmingCharacters(in: .whitespacesAndNewlines),
      !machineKey.isEmpty {
      // A machine that cannot be verified is never assumed to be the focused
      // one: sending there could approve another machine's request.
      var reached = await Self.accountMachinesReady()
      if reached, !sync.accountMachineIsCurrent(machineKey) {
        // Notification actions run in the background, where nobody can answer
        // a Wake & open sheet: one bounded attempt, no prompt.
        reached = await sync.ensureAccountMachineForNavigation(machineKey, promptToWake: false)
      }
      guard reached else {
        let name = AccountService.shared.machines
          .first { $0.machineKey == machineKey }?.displayName ?? "that computer"
        sync.landOnHub(notice: "Could not reach \(name). Nothing was sent.")
        return
      }
    }
    // A notification action or Live Activity button can background-launch the
    // app before the sync socket is up; these commands are not queueable
    // (approving a stale item later would be wrong), so give the socket a
    // bounded chance to connect — the tap IS a user-initiated reconnect.
    if sync.connectionState != .connected {
      await sync.reconnectIfPossible(userInitiated: true)
      for _ in 0..<20 where sync.connectionState != .connected {
        try? await Task.sleep(nanoseconds: 250_000_000)
      }
    }
    await sync.sendRemoteCommand(mapped, payload: payload)
  }
}
