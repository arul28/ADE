import Combine
import Foundation

/// A DAEX Cloud Mac's screen as NoMac's own viewer page (`POST /cloud/instances/:id/mac-view`,
/// an account call: no computer is asked and nothing wakes). Watch only until the person
/// takes over; a link is asked for again a minute before it ends. Control that can't be had
/// goes back to watching, with the reason. An older account server (404) falls back to the
/// viewer's own video, and a Mac this app can't name never leaves it.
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

  /// NoMac's viewer is the picture (or its link is on its way): the viewer's own video stays off.
  var inUse: Bool { phase != .off && phase != .fallback }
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
    guard phase == .ready, wantsControl != on else { return }
    notice = nil
    wantsControl = on
    fetch()
  }

  func retry() {
    guard instanceId != nil else { return }
    phase = .loading
    fetch()
  }

  func stop() {
    task?.cancel()
    task = nil
    instanceId = nil
    link = nil
    wantsControl = false
    notice = nil
    phase = .off
  }

  /// NoMac's page itself didn't load: only this phone sees that, so it reports it.
  func pageFailed(_ error: Error) {
    CrashReporting.capture(error, context: ["area": "cloud_mac.page"])
    task?.cancel()
    showError("The Mac's screen couldn't load. \(error.localizedDescription)")
  }

  private func fetch() {
    task?.cancel()
    guard let instanceId, let client else { return }
    let control = wantsControl
    task = Task { await self.run(instanceId: instanceId, control: control, client: client) }
  }

  private func run(instanceId: String, control: Bool, client clientOf: () async -> CloudServerClient?) async {
    // Back from a Take over that failed: the view still on screen is the one wanted.
    if let link, link.control == control, link.expiresAt / 1000 - Date().timeIntervalSince1970 > cloudMacViewRefreshLead {
      try? await Task.sleep(for: .seconds(cloudMacViewRefreshSeconds(expiresAt: link.expiresAt, now: Date())))
    }
    while !Task.isCancelled {
      let client = await clientOf()
      guard !Task.isCancelled else { return }
      guard let client else {
        failed("Sign in to \(Brand.name) again, then try again.", control: control)
        return
      }
      do {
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
        try? await Task.sleep(for: .seconds(cloudMacViewRefreshSeconds(expiresAt: answer.expiresAt, now: Date())))
      } catch {
        guard !Task.isCancelled else { return }
        // A refresh that failed while the shown link still works (and is the kind asked for): keep it, try again soon.
        if let link, link.control == control, link.expiresAt / 1000 - Date().timeIntervalSince1970 > 15 {
          try? await Task.sleep(for: .seconds(15))
          continue
        }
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

/// The next link is asked for this many seconds before the shown one ends.
private let cloudMacViewRefreshLead: Double = 60

/// Seconds until the next link: a minute before this one ends, never sooner than 15 s.
func cloudMacViewRefreshSeconds(expiresAt: Double, now: Date) -> Double {
  max(15, expiresAt / 1000 - now.timeIntervalSince1970 - cloudMacViewRefreshLead)
}
