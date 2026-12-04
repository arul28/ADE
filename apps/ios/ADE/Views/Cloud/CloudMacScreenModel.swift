import Combine
import UIKit

/// A DAEX Cloud Mac's screen as NoMac's own viewer page (`POST /cloud/instances/:id/mac-view`,
/// an account call: no computer is asked and nothing wakes). Watch only until the person
/// takes over; a link is asked for again a minute before it ends. Control that can't be had
/// goes back to watching, with the reason. An older account server (404) falls back to the
/// viewer's own video, and a Mac this app can't name never leaves it.
///
/// NoMac allows two viewers of a Mac at once, so a page that is opened again goes first. The
/// page stays over a short stay in the background; only a page that has to load needs a new link.
@MainActor
final class CloudMacScreenModel: ObservableObject {
  enum Phase: Equatable {
    /// Not a Cloud Mac with a screen: the viewer's own video.
    case off
    case loading
    case ready
    case error(String)
    /// The account server can't sign a link: the viewer's own video.
    case fallback
  }

  @Published private(set) var phase: Phase = .off
  @Published private(set) var link: CloudMacViewLink?
  /// The person has control, or asked for it. False again once it ends for any reason.
  @Published private(set) var wantsControl = false
  /// Why the person has no control after Take over; the view they watched stays.
  @Published var notice: String?

  private var instanceId: String?
  private var client: (() async -> CloudServerClient?)?
  private var task: Task<Void, Never>?
  private var retryPolicy = AppleStreamRetryPolicy()
  /// Since when the page has said it has no picture.
  private var noPictureSince: Date?
  /// When the app went to the background; nil in front.
  private var awaySince: Date?
  private var awayTask: Task<Void, Never>?
  private var backgroundTask = UIBackgroundTaskIdentifier.invalid

  /// NoMac's viewer is the picture (or its link is on its way): the viewer's own video stays off.
  var inUse: Bool { phase != .off && phase != .fallback }
  /// The page on screen takes touches: it can control the Mac, and the person still has control.
  var controls: Bool { wantsControl && link?.control == true }
  var canTakeOver: Bool { phase == .ready && awaySince == nil }
  /// A switch between watching and controlling is on its way; the old view stays meanwhile.
  var switching: Bool { phase == .ready && link != nil && link?.control != wantsControl }

  /// Follows the Mac on screen. Nil (not a Cloud Mac, or its screen is off) stops asking.
  func show(instanceId next: String?, client: @escaping () async -> CloudServerClient?) {
    guard next != instanceId else { return }
    stop()
    guard let next else { return }
    instanceId = next
    self.client = client
    phase = .loading
    fetch()
  }

  func setControl(_ on: Bool) {
    guard wantsControl != on, !on || canTakeOver else { return }
    notice = nil
    wantsControl = on
    fetch()
  }

  /// A new page with a new link.
  func retry() {
    guard instanceId != nil else { return }
    retryPolicy.reset()
    dropPage()
    fetch()
  }

  /// The app went to the background, or came back. Control ends at once; the page stays for
  /// `cloudMacBackgroundKeep`, then frees its viewer place.
  func setAway(_ away: Bool) {
    guard away != (awaySince != nil) else { return }
    if away {
      awaySince = Date()
      task?.cancel()
      wantsControl = false
      if link != nil { holdPage() }
      return
    }
    let stale = awaySince.map { Date().timeIntervalSince($0) >= cloudMacBackgroundKeep } ?? true
    awaySince = nil
    noPictureSince = nil
    endHold()
    guard instanceId != nil, phase != .fallback else { return }
    retryPolicy.reset()
    if stale || link == nil { dropPage() }
    fetch()
  }

  func stop() {
    task?.cancel()
    task = nil
    endHold()
    retryPolicy.reset()
    noPictureSince = nil
    instanceId = nil
    link = nil
    wantsControl = false
    notice = nil
    phase = .off
  }

  /// NoMac's page itself didn't load: only this phone sees that, so it reports it.
  func pageFailed(_ error: Error) {
    if reopen() { return }
    CrashReporting.capture(error, context: ["area": "cloud_mac.page"])
    task?.cancel()
    showError("The Mac's screen couldn't load. \(error.localizedDescription)")
  }

  /// iOS ended the page's process: it is black now.
  func pageDied() {
    if reopen() { return }
    // Its next link would replace the error with a page that died.
    task?.cancel()
    showError("The Mac's screen stopped.")
  }

  /// The page's own status line, read every few seconds; empty while the picture is up. It
  /// reconnects by itself, waiting longer each time, so one that stays without a picture is
  /// opened again. With the tries spent it stays, and its line says why.
  func pageSaid(_ status: String) {
    guard phase == .ready, awaySince == nil else { return }
    if controls, status.localizedCaseInsensitiveContains("took control") {
      // Someone else drives it now. Asking again would take it back from them.
      setControl(false)
      notice = "Someone else took control of this Mac. You are watching now."
      return
    }
    let now = Date()
    guard status.range(of: "connect|could not reach|expired|not running", options: [.regularExpression, .caseInsensitive]) != nil else {
      noPictureSince = nil
      retryPolicy.frameDecoded(at: now)
      return
    }
    let since = noPictureSince ?? now
    noPictureSince = since
    if now.timeIntervalSince(since) >= cloudMacNoPictureLimit { _ = reopen() }
  }

  /// Opens the page again by itself. False once the automatic tries are spent. The link is an
  /// account call, so this never wakes the Mac.
  private func reopen() -> Bool {
    guard instanceId != nil else { return true }
    guard awaySince == nil else {
      dropPage()
      return true
    }
    guard let delay = retryPolicy.nextDelay(transient: true, started: true, visible: true) else { return false }
    dropPage()
    fetch(after: delay)
    return true
  }

  private func dropPage() {
    link = nil
    noPictureSince = nil
    phase = .loading
  }

  private func holdPage() {
    backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "ade.cloud.mac-screen") { [weak self] in
      self?.dropPage()
      self?.endHold()
    }
    awayTask = Task { [weak self] in
      try? await Task.sleep(for: .seconds(cloudMacBackgroundKeep))
      guard !Task.isCancelled else { return }
      self?.dropPage()
      // The web view goes with the next render; after that iOS may suspend the app.
      try? await Task.sleep(for: .seconds(1))
      guard !Task.isCancelled else { return }
      self?.endHold()
    }
  }

  private func endHold() {
    awayTask?.cancel()
    awayTask = nil
    guard backgroundTask != .invalid else { return }
    UIApplication.shared.endBackgroundTask(backgroundTask)
    backgroundTask = .invalid
  }

  private func fetch(after delay: TimeInterval = 0) {
    task?.cancel()
    guard awaySince == nil, let instanceId, let client else { return }
    let control = wantsControl
    task = Task {
      if delay > 0 { try? await Task.sleep(for: .seconds(delay)) }
      guard !Task.isCancelled else { return }
      await self.run(instanceId: instanceId, control: control, client: client)
    }
  }

  private func run(instanceId: String, control: Bool, client clientOf: () async -> CloudServerClient?) async {
    // Back from a Take over that failed: the view still on screen is the one wanted.
    if let link, link.control == control, link.expiresAt / 1000 - Date().timeIntervalSince1970 > cloudMacViewRefreshLead {
      try? await Task.sleep(for: .seconds(cloudMacViewRefreshSeconds(expiresAt: link.expiresAt, now: Date())))
    }
    while !Task.isCancelled {
      let client = await clientOf()
      guard !Task.isCancelled else { return }
      do {
        // No sign-in right now reads as a 401: the shown page stays.
        guard let client else { throw CloudServerClient.Failure.unauthorized }
        let answer = try await client.macView(instanceId: instanceId, control: control)
        guard !Task.isCancelled else { return }
        guard let answer else {
          link = nil
          wantsControl = false
          phase = .fallback
          return
        }
        guard let url = URL(string: answer.url), cloudMacViewURLAllowed(url) else {
          failed("The Mac's screen link didn't look right, so it wasn't opened. Try again.", control: control)
          return
        }
        link = answer
        phase = .ready
        noPictureSince = nil
        retryPolicy.streamOpened(at: Date())
        try? await Task.sleep(for: .seconds(cloudMacViewRefreshSeconds(expiresAt: answer.expiresAt, now: Date())))
      } catch {
        guard !Task.isCancelled else { return }
        // A refresh that failed while the shown link still works: keep it, try again soon. A controlling
        // page whose control ended takes no touches, so it can stay too.
        if let link, link.control || !control, link.expiresAt / 1000 - Date().timeIntervalSince1970 > 15 {
          try? await Task.sleep(for: .seconds(15))
          continue
        }
        if !control, link == nil, cloudMacLinkErrorPasses(error), reopen() { return }
        failed(cloudServerFailureMessage(error), control: control)
        return
      }
    }
  }

  /// No link to show: control goes back to watching (whose own ask then decides), watching says why.
  private func failed(_ message: String, control: Bool) {
    guard control else {
      showError(message)
      return
    }
    notice = message
    wantsControl = false
    fetch()
  }

  private func showError(_ message: String) {
    link = nil
    wantsControl = false
    phase = .error(message)
  }
}

/// How long the page stays while the app is in the background. iOS gives an app about 30 s there.
private let cloudMacBackgroundKeep: TimeInterval = 25
/// A page that says it has no picture for this long is opened again.
private let cloudMacNoPictureLimit: TimeInterval = 12

/// A failed ask that a second one may cure: no answer, no sign-in yet, or the server's own
/// error. A refusal (the Mac is stopped, the account is blocked) is shown.
private func cloudMacLinkErrorPasses(_ error: Error) -> Bool {
  switch error as? CloudServerClient.Failure {
  case .transport, .unauthorized, .server: return true
  default: return false
  }
}

/// The next link is asked for this many seconds before the shown one ends.
private let cloudMacViewRefreshLead: Double = 60

/// Seconds until the next link: a minute before this one ends, never sooner than 15 s.
func cloudMacViewRefreshSeconds(expiresAt: Double, now: Date) -> Double {
  max(15, expiresAt / 1000 - now.timeIntervalSince1970 - cloudMacViewRefreshLead)
}
