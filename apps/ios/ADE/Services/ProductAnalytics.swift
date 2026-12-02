import AuthenticationServices
import CryptoKit
import Darwin
import Foundation
import SwiftUI

enum ADEAnalyticsEventName: String, CaseIterable {
  case appOpened = "ade_mobile_app_opened"
  case screenViewed = "ade_mobile_screen_viewed"
  case featureUsed = "ade_mobile_feature_used"
  case signInOutcome = "ade_mobile_sign_in_outcome"
  case machineAdoptionOutcome = "ade_mobile_machine_adoption_outcome"
  case pairingOutcome = "ade_mobile_pairing_outcome"
  case quickConnectUsed = "ade_mobile_quick_connect_used"
  case error = "ade_mobile_error"
  case analyticsBudget = "ade_mobile_analytics_budget"
}

enum ADEAnalyticsAppEntryPoint: String, CaseIterable {
  case coldStart = "cold_start"
  case foreground = "foreground"
}

/// How this build reached the phone, read from the App Store receipt name.
/// `unknown` is a phone with no receipt file at all: Apple's review farm
/// installs look like that, so a missing receipt is not counted as the App
/// Store. (StoreKit 2's `AppTransaction` is async and calls its review
/// installs `sandbox` like TestFlight, so it is not read here.)
enum ADEAnalyticsDistribution: String, CaseIterable {
  case testFlight = "testflight"
  case appStore = "app_store"
  case development
  case unknown

  static var current: ADEAnalyticsDistribution {
    #if DEBUG
    return .development
    #else
    guard let receiptURL = Bundle.main.appStoreReceiptURL,
          FileManager.default.fileExists(atPath: receiptURL.path) else {
      return .unknown
    }
    return receiptURL.lastPathComponent == "sandboxReceipt" ? .testFlight : .appStore
    #endif
  }

  /// The build's `release_channel`, in the desktop's words: the ADE Beta app
  /// (`Beta` build configuration) is the beta, and the normal app is stable on
  /// TestFlight and the App Store alike. Every PostHog event and Sentry's
  /// `release_channel` tag carry it.
  var releaseChannel: String {
    if self == .development { return "development" }
    #if ADE_BETA_APP
    return "beta"
    #else
    return "stable"
    #endif
  }
}

enum ADEAnalyticsScreen: String, CaseIterable {
  case hub
  case work
  case lanes
  case pullRequests = "pull_requests"
  case files
  case cto
  case settings
  case attentionDrawer = "attention_drawer"
  case linear
  case workSession = "work_session"
  case workNewChat = "work_new_chat"
  case laneDetail = "lane_detail"
  case fileDetail = "file_detail"
  case fileSearch = "file_search"
  case pullRequestDetail = "pull_request_detail"
  case pullRequestCreate = "pull_request_create"
  case ctoSettings = "cto_settings"
  case terminal
  case personalChats = "personal_chats"
}

enum ADEAnalyticsFeature: String, CaseIterable {
  case deepLink = "deep_link"
  case pairing
  case pushNotification = "push_notification"
  case pushAction = "push_action"
  case voiceDictation = "voice_dictation"
  case appClipHandoff = "app_clip_handoff"
  /// A person took Control of a Mac's simulator from the phone.
  case simulatorControl = "simulator_control"
  /// The ADE Cloud invite funnel (the desktop's `lib/invitePill.ts` names).
  case cloudInvite = "cloud_invite"
  /// How a GitHub connect of the ADE account, started on the phone, ended.
  case githubConnect = "github_connect"
  /// An ADE Cloud plan landed (bought, or moved up) and the phone said so: `completed` only.
  case cloudPlan = "cloud_plan"
  /// The host took a thread comment made on the phone: `completed` only.
  case threadComment = "thread_comment"
  /// A lane's dev server opened in a desktop browser from the phone: `completed` only.
  case devServerOpen = "dev_server_open"
  /// The lane's machine took a lane share change made on the phone (invite,
  /// rights, resend, stop): `completed` only. Never an email or a grant id.
  case laneShare = "lane_share"
  /// A machine in Settings › Machines was removed from the account (signed
  /// out), forgotten (hidden, still signed in) or shown again. Carries an
  /// `ADEAnalyticsMachineAction`; outcome `completed` or `failure`.
  case machines
}

/// What the person did to an account machine (`feature: machines`). Never a
/// machine key, a name or an account id.
enum ADEAnalyticsMachineAction: String, CaseIterable {
  case removedFromAccount = "removed_from_account"
  case forgotten
  case shownAgain = "shown_again"
}

/// What the person did in the invite funnel, in the desktop's action names.
enum ADEAnalyticsInviteAction: String, CaseIterable {
  case linkCopied = "invite_link_copied"
  case codeEntered = "invite_code_entered"
}

/// The invite funnel's outcomes. Never a code, a link, an email or the friend.
enum ADEAnalyticsInviteOutcome {
  static let refusalReasons = ["invalid_code", "unknown_code", "own_code", "already_referred", "too_late", "mutual", "rate_limited", "unavailable"]
  static let allowed: Set<String> = Set(["from_dashboard", "shared_from_dashboard", "accepted"] + refusalReasons.map { "refused_\($0)" })
}

enum ADEAnalyticsOutcome: String, CaseIterable {
  case opened
  case started
  case completed
  case cancelled
  case failed = "failure"
  case approved
  case denied
}

enum ADEAnalyticsSignInOutcome: String, CaseIterable {
  case newAccount = "new_account"
  case returningUser = "returning_user"
  case failed = "failure"
}

/// How the person tried to sign in. Closed so a failure cannot carry an email or a token.
enum ADEAnalyticsSignInProvider: String, CaseIterable {
  case email
  case apple
  case google
  case github
  case oauth
}

/// Why a sign-in failed, in words a dashboard can group. Not Clerk's message.
enum ADEAnalyticsSignInFailureReason: String, CaseIterable {
  case cancelled
  case network
  case invalidCode = "invalid_code"
  case expired
  case notStarted = "not_started"
  case unavailable
  case oauthFailed = "oauth_failed"
  case other
}

/// Apple's review and TestFlight processing farm. `hw.machine` is `iPhone99,10`
/// (and the iPad and iPod 99 series), which is not a model Apple sells. A
/// missing classic receipt on current iOS made these look like App Store
/// installs (`distribution: app_store`). Real TestFlight testers keep a
/// sandbox receipt and a real model, so they stay countable.
///
/// Some farm devices report a real model. The ADE Beta app is never on the
/// App Store (TestFlight only), so an ADE Beta install with no sandbox
/// receipt (`app_store` or `unknown`) is one of them too.
enum ADEAnalyticsReviewContext: String {
  case appReview = "app_review"

  static var current: ADEAnalyticsReviewContext? {
    from(hardwareMachine: hardwareMachine(), isBetaApp: isBetaApp, distribution: .current)
  }

  static func from(
    hardwareMachine: String,
    isBetaApp: Bool,
    distribution: ADEAnalyticsDistribution
  ) -> ADEAnalyticsReviewContext? {
    if hardwareMachine.range(of: #"^(iPhone|iPad|iPod)99,"#, options: .regularExpression) != nil {
      return .appReview
    }
    return isBetaApp && (distribution == .appStore || distribution == .unknown) ? .appReview : nil
  }

  private static var isBetaApp: Bool {
    #if ADE_BETA_APP
    return true
    #else
    return false
    #endif
  }

  static func hardwareMachine() -> String {
    var systemInfo = utsname()
    uname(&systemInfo)
    return withUnsafePointer(to: &systemInfo.machine) {
      $0.withMemoryRebound(to: CChar.self, capacity: 1) { String(cString: $0) }
    }
  }
}

enum ADEAnalyticsMachineAdoptionOutcome: String, CaseIterable {
  case adopted
  case reconnected
  case failed = "failure"
}

/// Why adopting a machine failed, when the phone knows. Closed, never the
/// message shown or the machine's name.
enum ADEAnalyticsMachineAdoptionFailureReason: String, CaseIterable {
  /// No signed-in account, or the sign-in changed under the tap.
  case notAuthorized = "not_authorized"
  /// The saved computer belongs to a different signed-in account.
  case otherAccount = "other_account"
  /// No route answered.
  case unreachable
  /// No route answered while the machine was asleep and being woken.
  case waking
  case other
}

enum ADEAnalyticsPairingOutcome: String, CaseIterable {
  case connected
  case pinNotSet = "pin_not_set"
  case invalidPin = "invalid_pin"
  case failed = "failure"
}

enum ADEAnalyticsQuickConnectSource: String, CaseIterable {
  case accountMachine = "account_machine"
  case pairedMachine = "paired_machine"
}

enum ADEAnalyticsSource: String, CaseIterable {
  case pairingLink = "pairing_link"
  case sessionLink = "session_link"
  case pullRequestLink = "pull_request_link"
  case linearIssueLink = "linear_issue_link"
  case sendToMacLink = "send_to_mac_link"
  case notification
  case notificationApprove = "notification_approve"
  case notificationDeny = "notification_deny"
  case composer
  case globalPill = "global_pill"
  case appClip = "app_clip"
}

enum ADEAnalyticsErrorCategory: String, CaseIterable {
  case pairing
  case pushRegistration = "push_registration"
  case voiceDictation = "voice_dictation"
}

protocol ProductAnalyticsSink: AnyObject {
  var isConfigured: Bool { get }
  var canCapture: Bool { get }
  func capture(event: String, properties: [String: Any])
  /// `accountId` is the Clerk user id, set on the person so a profile can be
  /// found in Clerk. The distinct id stays the hash every ADE client uses.
  func identify(userHash: String, accountId: String)
  func resetIdentity()
  func setEnabled(_ enabled: Bool)
  func flush()
  /// The id events are sent under right now, when the sink has one.
  func currentDistinctId() -> String?
  /// Sends one `$exception` whose properties `ProductAnalytics` already
  /// reduced (`sanitizedExceptionProperties`).
  func captureException(properties: [String: Any])
}

extension ProductAnalyticsSink {
  func currentDistinctId() -> String? { nil }
  func captureException(properties _: [String: Any]) {}
}

protocol ProductAnalyticsHTTPTransport: AnyObject {
  func send(_ request: URLRequest)
  func cancelAll()
}

/// A one-shot HTTPS transport. It deliberately has no persistent queue,
/// background session, cookies, URL cache, credential store, redirects, or
/// retry loop. Every accepted product event maps to at most one data task.
final class DirectProductAnalyticsHTTPTransport: ProductAnalyticsHTTPTransport {
  private final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(
      _ session: URLSession,
      task: URLSessionTask,
      willPerformHTTPRedirection response: HTTPURLResponse,
      newRequest request: URLRequest,
      completionHandler: @escaping (URLRequest?) -> Void
    ) {
      completionHandler(nil)
    }
  }

  private let lock = NSLock()
  private var session: URLSession?

  init(configuration: URLSessionConfiguration = DirectProductAnalyticsHTTPTransport.makeSessionConfiguration()) {
    session = URLSession(
      configuration: configuration,
      delegate: NoRedirectDelegate(),
      delegateQueue: nil
    )
  }

  func send(_ request: URLRequest) {
    lock.withLock {
      guard let session else { return }
      session.dataTask(with: request).resume()
    }
  }

  func cancelAll() {
    let activeSession = lock.withLock {
      let activeSession = session
      session = nil
      return activeSession
    }
    activeSession?.invalidateAndCancel()
  }

  static func makeSessionConfiguration() -> URLSessionConfiguration {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = 5
    configuration.timeoutIntervalForResource = 5
    configuration.waitsForConnectivity = false
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    configuration.urlCache = nil
    configuration.urlCredentialStorage = nil
    configuration.httpCookieStorage = nil
    configuration.httpCookieAcceptPolicy = .never
    configuration.httpShouldSetCookies = false
    return configuration
  }
}

/// Minimal PostHog Capture API client. Every event goes through here, never
/// through the PostHog SDK: the SDK is linked for session replay only
/// (`SessionReplay.swift`), and its own events are dropped before they leave.
final class DirectPostHogProductAnalyticsSink: ProductAnalyticsSink {
  struct Configuration: Equatable {
    let projectToken: String
    let endpoint: URL
    /// The ingestion host the endpoint is on, for the replay SDK.
    let host: URL
  }

  static let defaultHost = "https://us.i.posthog.com"
  static let installationIDDefaultsKey = "ade.analytics.installation-id.v1"

  private let defaults: UserDefaults
  private let transportFactory: () -> ProductAnalyticsHTTPTransport
  private let lock = NSLock()
  private var configuration: Configuration?
  private var transport: ProductAnalyticsHTTPTransport?
  private var requestedEnabled = true

  init(
    defaults: UserDefaults = .standard,
    transportFactory: @escaping () -> ProductAnalyticsHTTPTransport = {
      DirectProductAnalyticsHTTPTransport()
    }
  ) {
    self.defaults = defaults
    self.transportFactory = transportFactory
  }

  var isConfigured: Bool {
    lock.withLock { configuration != nil }
  }

  var canCapture: Bool {
    lock.withLock { requestedEnabled && configuration != nil }
  }

  /// The validated token and host while capture is on, else nil.
  var activeConfiguration: Configuration? {
    lock.withLock { requestedEnabled ? configuration : nil }
  }

  func configure(projectToken: String?, host: String?, enabled: Bool) {
    let validated = Self.validatedConfiguration(projectToken: projectToken, host: host)
    lock.withLock {
      transport?.cancelAll()
      transport = nil
      configuration = validated
      requestedEnabled = enabled
      if !enabled {
        defaults.removeObject(forKey: Self.installationIDDefaultsKey)
        defaults.removeObject(forKey: ProductAnalytics.identifiedAccountHashDefaultsKey)
      }
    }
  }

  func capture(event: String, properties: [String: Any]) {
    lock.withLock {
      guard requestedEnabled,
            ProductAnalytics.allowedEventNames.contains(event),
            let configuration else {
        return
      }

      guard var privateProperties = Self.sanitizedProperties(
        event: event,
        properties: properties
      ) else {
        return
      }

      privateProperties.merge(
        Self.commonProperties(interactive: event != ADEAnalyticsEventName.analyticsBudget.rawValue)
      ) { _, common in common }

      send(
        event: event,
        distinctId: identifiedAccountHash() ?? installationID(),
        properties: privateProperties,
        configuration: configuration
      )
    }
  }

  /// Added to every event this sink sends: which surface, app and build sent
  /// it. `is_internal` is set for Apple's review farm and for a debug or
  /// simulator run that was explicitly allowed to send. A person's phone has
  /// no team-install marker, and iOS never writes a person profile.
  private static func commonProperties(interactive: Bool) -> [String: Any] {
    var properties: [String: Any] = [
      "surface": "mobile",
      "platform": "ios",
      "client": "ios",
      "interactive": interactive,
      "app_version": appVersion(),
      "build_number": buildNumber(),
      "distribution": distribution.rawValue,
      "release_channel": distribution.releaseChannel,
      "environment": telemetryEnvironment,
      "$process_person_profile": false,
      "$geoip_disable": true,
    ]
    if let machineID { properties["machine_id"] = machineID }
    if let review = ADEAnalyticsReviewContext.current {
      properties["review_context"] = review.rawValue
      properties["is_internal"] = true
    }
    if sendsAsDevelopment {
      properties["is_internal"] = true
    }
    return properties
  }

  /// A debug or simulator run that opted in. The test host does not, so its
  /// fixtures stay a normal install. The flag is on the event only.
  private static var sendsAsDevelopment: Bool {
    #if DEBUG || targetEnvironment(simulator)
    return ProductAnalytics.isTruthyFlag(ProcessInfo.processInfo.environment["ADE_ENABLE_PRODUCT_ANALYTICS_IN_DEVELOPMENT"])
    #else
    return false
    #endif
  }

  /// Same words as desktop Sentry: stable is `production`, and a simulator
  /// is `development` even for a Release build. A shipped phone keeps its
  /// channel.
  private static var telemetryEnvironment: String {
    #if targetEnvironment(simulator)
    return "development"
    #else
    let channel = distribution.releaseChannel
    return channel == "stable" ? "production" : channel
    #endif
  }

  func captureException(properties: [String: Any]) {
    lock.withLock {
      guard requestedEnabled, let configuration else { return }
      var exceptionProperties = properties
      exceptionProperties.merge(Self.commonProperties(interactive: false)) { _, common in common }
      send(
        event: ProductAnalytics.exceptionEventName,
        distinctId: identifiedAccountHash() ?? installationID(),
        properties: exceptionProperties,
        configuration: configuration
      )
    }
  }

  /// One POST to the Capture API. Called with `lock` held.
  private func send(
    event: String,
    distinctId: String,
    properties: [String: Any],
    configuration: Configuration
  ) {
    let payload: [String: Any] = [
      "api_key": configuration.projectToken,
      "distinct_id": distinctId,
      "event": event,
      "properties": properties,
      "uuid": UUID().uuidString.lowercased(),
    ]
    guard JSONSerialization.isValidJSONObject(payload),
          let body = try? JSONSerialization.data(withJSONObject: payload) else {
      return
    }
    var request = URLRequest(
      url: configuration.endpoint,
      cachePolicy: .reloadIgnoringLocalCacheData,
      timeoutInterval: 5
    )
    request.httpMethod = "POST"
    request.httpBody = body
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    let activeTransport = transport ?? transportFactory()
    transport = activeTransport
    activeTransport.send(request)
  }

  func identify(userHash: String, accountId: String) {
    lock.withLock {
      guard requestedEnabled,
            Self.isValidUserHash(userHash),
            let configuration else {
        return
      }
      send(
        event: "$identify",
        distinctId: userHash,
        properties: [
          "$anon_distinct_id": installationID(),
          "$set": [
            "plan": "free",
            "platform": "ios",
            "app_version": Self.appVersion(),
            "clerk_user_id": accountId,
          ],
          "$geoip_disable": true,
        ],
        configuration: configuration
      )
    }
  }

  func resetIdentity() {
    lock.withLock {
      defaults.removeObject(forKey: Self.installationIDDefaultsKey)
      defaults.removeObject(forKey: ProductAnalytics.identifiedAccountHashDefaultsKey)
    }
  }

  func setEnabled(_ enabled: Bool) {
    lock.withLock {
      requestedEnabled = enabled
      guard !enabled else { return }
      transport?.cancelAll()
      transport = nil
      // A future opt-in receives a fresh anonymous installation id. This keeps
      // the opt-out boundary from linking pre- and post-consent activity.
      defaults.removeObject(forKey: Self.installationIDDefaultsKey)
      defaults.removeObject(forKey: ProductAnalytics.identifiedAccountHashDefaultsKey)
    }
  }

  func flush() {
    // Every event starts immediately and there is no application-level queue.
  }

  static func validatedConfiguration(projectToken: String?, host: String?) -> Configuration? {
    guard let projectToken = normalizedConfigurationValue(projectToken) else {
      return nil
    }
    let tokenSuffix = projectToken.dropFirst(4)
    let allowedTokenCharacters = CharacterSet(
      charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-"
    )
    guard projectToken.hasPrefix("phc_"),
          tokenSuffix.count >= 8,
          projectToken.count <= 256,
          tokenSuffix.unicodeScalars.allSatisfy(allowedTokenCharacters.contains) else {
      return nil
    }

    let hostValue = normalizedConfigurationValue(host) ?? defaultHost
    guard var components = URLComponents(string: hostValue),
          components.scheme?.lowercased() == "https" || isDebugLoopback(components),
          components.host?.isEmpty == false,
          components.user == nil,
          components.password == nil,
          components.query == nil,
          components.fragment == nil,
          components.path.isEmpty || components.path == "/" else {
      return nil
    }
    components.path = ""
    guard let hostURL = components.url else { return nil }
    components.path = "/i/v0/e/"
    guard let endpoint = components.url else { return nil }
    return Configuration(projectToken: projectToken, endpoint: endpoint, host: hostURL)
  }

  /// Plain `http` is accepted only in a Debug build and only for this
  /// computer, so a developer can point capture and replay at a stand-in
  /// server (`ADE_POSTHOG_DEV_HOST`). Release builds require `https`.
  private static func isDebugLoopback(_ components: URLComponents) -> Bool {
    #if DEBUG
    return components.scheme?.lowercased() == "http"
      && ["127.0.0.1", "localhost"].contains(components.host?.lowercased() ?? "")
    #else
    return false
    #endif
  }

  private static func sanitizedProperties(
    event: String,
    properties: [String: Any]
  ) -> [String: Any]? {
    guard let eventName = ADEAnalyticsEventName(rawValue: event) else { return nil }
    func enumString<T: RawRepresentable>(_ key: String, as type: T.Type) -> String?
      where T.RawValue == String {
      guard let raw = properties[key] as? String, T(rawValue: raw) != nil else { return nil }
      return raw
    }

    switch eventName {
    case .appOpened:
      guard let entryPoint = enumString("entry_point", as: ADEAnalyticsAppEntryPoint.self) else {
        return nil
      }
      var sanitized: [String: Any] = ["entry_point": entryPoint]
      if let distribution = enumString("distribution", as: ADEAnalyticsDistribution.self) {
        sanitized["distribution"] = distribution
      }
      if properties["first_open"] as? Bool == true {
        sanitized["first_open"] = true
      }
      return sanitized

    case .screenViewed:
      guard let screen = enumString("screen", as: ADEAnalyticsScreen.self) else { return nil }
      return ["screen": screen]

    case .featureUsed:
      // The invite funnel: its own action and outcome words, from closed lists.
      if properties["feature"] as? String == ADEAnalyticsFeature.cloudInvite.rawValue {
        guard let action = enumString("action", as: ADEAnalyticsInviteAction.self),
              let outcome = properties["outcome"] as? String,
              ADEAnalyticsInviteOutcome.allowed.contains(outcome) else {
          return nil
        }
        return ["feature": ADEAnalyticsFeature.cloudInvite.rawValue, "action": action, "outcome": outcome]
      }
      // A machine action: its closed action, and only completed or failure.
      if properties["feature"] as? String == ADEAnalyticsFeature.machines.rawValue {
        guard let action = enumString("action", as: ADEAnalyticsMachineAction.self),
              let outcome = properties["outcome"] as? String,
              outcome == ADEAnalyticsOutcome.completed.rawValue || outcome == ADEAnalyticsOutcome.failed.rawValue else {
          return nil
        }
        return ["feature": ADEAnalyticsFeature.machines.rawValue, "action": action, "outcome": outcome]
      }
      guard let feature = enumString("feature", as: ADEAnalyticsFeature.self),
            let outcome = enumString("outcome", as: ADEAnalyticsOutcome.self) else {
        return nil
      }
      var sanitized: [String: Any] = [
        "feature": feature,
        "outcome": outcome,
      ]
      if properties["source"] != nil {
        guard let source = enumString("source", as: ADEAnalyticsSource.self) else { return nil }
        sanitized["source"] = source
      }
      return sanitized

    case .signInOutcome:
      guard let outcome = enumString("outcome", as: ADEAnalyticsSignInOutcome.self) else {
        return nil
      }
      var sanitized: [String: Any] = ["outcome": outcome]
      guard outcome == ADEAnalyticsSignInOutcome.failed.rawValue else {
        // A success names how the person signed in, so each provider's
        // failures have a success count beside them.
        if properties["provider"] != nil {
          guard let provider = enumString("provider", as: ADEAnalyticsSignInProvider.self) else { return nil }
          sanitized["provider"] = provider
        }
        return sanitized
      }
      guard let provider = enumString("provider", as: ADEAnalyticsSignInProvider.self),
            let reason = enumString("reason", as: ADEAnalyticsSignInFailureReason.self) else {
        return nil
      }
      sanitized["provider"] = provider
      sanitized["reason"] = reason
      if let code = properties["error_code"] as? String,
         code.range(of: #"^[a-z0-9_]{1,64}$"#, options: .regularExpression) != nil {
        sanitized["error_code"] = code
      }
      // The underlying error's domain and code (`akauthenticationerror_7026`),
      // built by `errorDetail(for:)`: a slug, never a message or an id.
      if let detail = properties["error_detail"] as? String,
         detail.range(of: #"^[a-z0-9_]{1,64}$"#, options: .regularExpression) != nil {
        sanitized["error_detail"] = detail
      }
      return sanitized

    case .machineAdoptionOutcome:
      guard let outcome = enumString("outcome", as: ADEAnalyticsMachineAdoptionOutcome.self) else {
        return nil
      }
      var sanitized: [String: Any] = ["outcome": outcome]
      if outcome == ADEAnalyticsMachineAdoptionOutcome.failed.rawValue,
         let reason = enumString("reason", as: ADEAnalyticsMachineAdoptionFailureReason.self) {
        sanitized["reason"] = reason
      }
      return sanitized

    case .pairingOutcome:
      guard let outcome = enumString("outcome", as: ADEAnalyticsPairingOutcome.self) else {
        return nil
      }
      return ["outcome": outcome]

    case .quickConnectUsed:
      guard let source = enumString("source", as: ADEAnalyticsQuickConnectSource.self) else {
        return nil
      }
      return ["source": source]

    case .error:
      guard let errorKind = enumString("error_kind", as: ADEAnalyticsErrorCategory.self),
            properties["recoverable"] as? Bool == true else {
        return nil
      }
      return [
        "error_kind": errorKind,
        "recoverable": true,
      ]

    case .analyticsBudget:
      guard let sentCount = properties["sent_count"] as? Int,
            (0...ProductAnalytics.dailyEventLimit).contains(sentCount),
            let droppedCount = properties["dropped_count"] as? Int,
            (0...9_999).contains(droppedCount),
            let dropReason = properties["drop_reason"] as? String,
            dropReason == "none" || dropReason == "daily_budget" else {
        return nil
      }
      return [
        "sent_count": sentCount,
        "dropped_count": droppedCount,
        "drop_reason": dropReason,
      ]
    }
  }

  private static func normalizedConfigurationValue(_ raw: String?) -> String? {
    guard let raw else { return nil }
    let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty, !value.contains("$(") else { return nil }
    return value
  }

  /// The distinct id PostHog would send for this install right now.
  func currentDistinctId() -> String? {
    lock.withLock { identifiedAccountHash() ?? installationID() }
  }

  private func installationID() -> String {
    if let existing = defaults.string(forKey: Self.installationIDDefaultsKey),
       UUID(uuidString: existing) != nil {
      return existing.lowercased()
    }
    let installationID = UUID().uuidString.lowercased()
    defaults.set(installationID, forKey: Self.installationIDDefaultsKey)
    return installationID
  }

  private func identifiedAccountHash() -> String? {
    guard let value = defaults.string(forKey: ProductAnalytics.identifiedAccountHashDefaultsKey),
          Self.isValidUserHash(value) else {
      return nil
    }
    return value
  }

  private static func isValidUserHash(_ value: String) -> Bool {
    value.range(
      of: #"^ade_user_[0-9a-f]{32}$"#,
      options: .regularExpression
    ) != nil
  }

  private static let distribution = ADEAnalyticsDistribution.current

  /// `machine_id` on the phone: this app on this device, as the desktop's is
  /// one install on one computer. A one-way hash of `identifierForVendor`
  /// with the same telemetry-only domain, cut to 16 hex characters; the raw
  /// identifier never leaves. Every event and Sentry's `machine_id` tag carry
  /// it. It changes when every ADE app is removed from the phone, as a
  /// reinstall should.
  static let machineID: String? = {
    guard let vendor = UIDevice.current.identifierForVendor?.uuidString.lowercased() else { return nil }
    let digest = SHA256.hash(data: Data("ade-telemetry-machine-v1:\(vendor)".utf8))
    return String(digest.map { String(format: "%02x", $0) }.joined().prefix(16))
  }()

  /// `CFBundleVersion`, the TestFlight build number, under the same rules as
  /// the marketing version.
  private static func buildNumber(bundle: Bundle = .main) -> String {
    guard let raw = bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String else {
      return "unknown"
    }
    let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty,
          value.count <= 32,
          value.range(of: #"^[0-9.]+$"#, options: .regularExpression) != nil else {
      return "unknown"
    }
    return value
  }

  private static func appVersion(bundle: Bundle = .main) -> String {
    guard let raw = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String else {
      return "unknown"
    }
    let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty,
          value.count <= 64,
          value.range(of: #"^[A-Za-z0-9._+-]+$"#, options: .regularExpression) != nil else {
      return "unknown"
    }
    return value
  }
}

/// The only analytics entry point in the iOS app.
///
/// Call sites choose from closed enums and cannot attach arbitrary strings,
/// identifiers, paths, prompts, transcripts, project names, or error messages.
/// The service also enforces a restart-safe install-local daily budget before
/// the direct Capture API sink sees an event.
final class ProductAnalytics {
  static let shared = ProductAnalytics()

  static let enabledDefaultsKey = "ade.analytics.enabled"
  static let identifiedAccountHashDefaultsKey = "ade.analytics.identified-account-hash.v1"
  static let firstOpenSentDefaultsKey = "ade.analytics.first-open-sent.v1"
  static let clerkIdSetForHashDefaultsKey = "ade.analytics.clerk-id-set-for-hash.v1"
  static let allowedEventNames = Set(ADEAnalyticsEventName.allCases.map(\.rawValue))
  static let dailyEventLimit = 20
  /// PostHog's own name, so error tracking reads it. Not an `ade_mobile_*`
  /// event: it has its own allowance and its own builder.
  static let exceptionEventName = "$exception"
  /// Sentry admits at most 60 an hour first; this caps what PostHog gets.
  static let exceptionDailyLimit = 10

  private static let budgetDefaultsKey = "ade.analytics.daily-budget.v2"
  private static let identifyEventName = "$identify"
  private static let identifyDailyLimit = 2
  private static let eventLimits: [ADEAnalyticsEventName: Int] = [
    .appOpened: 3,
    .screenViewed: 10,
    .featureUsed: 7,
    .signInOutcome: 2,
    .machineAdoptionOutcome: 2,
    .pairingOutcome: 2,
    .quickConnectUsed: 2,
    .error: 2,
    .analyticsBudget: 1,
  ]

  private enum DropReason: String {
    case none
    case dailyBudget = "daily_budget"
  }

  private struct DailyBudget: Codable, Equatable {
    var day: String
    var total: Int
    var counts: [String: Int]
    var dropped: Int
    var dropReasons: [String: Int]
  }

  private struct PendingEvent {
    let name: ADEAnalyticsEventName
    let properties: [String: Any]
  }

  private struct IdentityTransition {
    var pendingEvents: [PendingEvent] = []
    var shouldReset = false
    var userHash: String?
  }

  private let defaults: UserDefaults
  private let now: () -> Date
  private let sink: ProductAnalyticsSink
  private let lock = NSLock()
  private var budget: DailyBudget?
  private var foregroundDeduplicationKeys = Set<String>()

  init(
    defaults: UserDefaults = .standard,
    now: @escaping () -> Date = Date.init,
    sink: ProductAnalyticsSink? = nil
  ) {
    self.defaults = defaults
    self.now = now
    self.sink = sink ?? DirectPostHogProductAnalyticsSink(defaults: defaults)
  }

  var isEnabled: Bool {
    !Self.isOptedOut(defaults: defaults)
  }

  /// Analytics (and Sentry, which follows it) is always on in shipped builds.
  /// `DO_NOT_TRACK=1` turns it off. A run from Xcode (Debug, or the simulator)
  /// is off too, unless this process is the test suite or
  /// `ADE_ENABLE_PRODUCT_ANALYTICS_IN_DEVELOPMENT=1`. An opt-out stored by an
  /// earlier build is ignored.
  static func isOptedOut(defaults _: UserDefaults) -> Bool {
    if isTruthyFlag(ProcessInfo.processInfo.environment["DO_NOT_TRACK"]) { return true }
    let environment = ProcessInfo.processInfo.environment
    let developerRun: Bool = {
      #if DEBUG
      return true
      #else
      #if targetEnvironment(simulator)
      return true
      #else
      return false
      #endif
      #endif
    }()
    guard developerRun else { return false }
    if isRunningTests { return false }
    return !isTruthyFlag(environment["ADE_ENABLE_PRODUCT_ANALYTICS_IN_DEVELOPMENT"])
  }

  /// XCTest sets this on the host process. The app binary does not link XCTest,
  /// so a normal Xcode run is not a test.
  private static var isRunningTests: Bool {
    ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
      || NSClassFromString("XCTestCase") != nil
  }

  /// A sign-in failure's `reason` and `error_code`. `clerkCode` is Clerk's
  /// snake_case code when the error is one; anything else is dropped. The
  /// code is a closed token (`form_code_incorrect`), never a message.
  static func signInFailure(
    provider: ADEAnalyticsSignInProvider,
    error: Error,
    clerkCode: String?
  ) -> (provider: ADEAnalyticsSignInProvider, reason: ADEAnalyticsSignInFailureReason, errorCode: String) {
    let nsError = error as NSError
    // Apple's sheet code goes with it (`authorization_error_1000` is "unknown",
    // often a phone with no Apple ID; `_1004` "failed"): a closed small integer.
    let code = sanitizedErrorCode(clerkCode)
      ?? (nsError.domain == NSURLErrorDomain ? "url_error" : nil)
      ?? (nsError.domain == ASAuthorizationError.errorDomain ? "authorization_error_\(nsError.code)" : nil)
      ?? "unknown"
    if error is CancellationError {
      return (provider, .cancelled, code == "unknown" ? "cancelled" : code)
    }
    // Google and GitHub use ASWebAuthenticationSession. Dismissing that sheet
    // is canceledLogin, and the callback sometimes surfaces as URLError.cancelled.
    // Both are the person stopping, not a broken provider.
    if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin
      || (nsError.domain == ASWebAuthenticationSessionError.errorDomain
        && nsError.code == ASWebAuthenticationSessionError.Code.canceledLogin.rawValue) {
      return (provider, .cancelled, "web_auth_canceled")
    }
    if nsError.domain == NSURLErrorDomain, nsError.code == NSURLErrorCancelled {
      return (provider, .cancelled, "url_canceled")
    }
    if nsError.domain == NSURLErrorDomain {
      return (provider, .network, "url_error")
    }
    if nsError.domain == ASAuthorizationError.errorDomain,
       nsError.code == ASAuthorizationError.canceled.rawValue {
      return (provider, .cancelled, "authorization_canceled")
    }
    // Apple's 1000 ("unknown") is what iOS returns when no Apple Account is
    // signed in on the phone (Apple's review devices among them). The phone
    // can't do Sign in with Apple; the provider is not broken.
    if nsError.domain == ASAuthorizationError.errorDomain,
       nsError.code == ASAuthorizationError.unknown.rawValue {
      return (provider, .unavailable, code)
    }
    let reason: ADEAnalyticsSignInFailureReason
    switch code {
    case "form_code_incorrect":
      reason = .invalidCode
    case "form_code_expired", "verification_expired":
      reason = .expired
    case "network_error":
      reason = .network
    default:
      if code.contains("cancel") {
        reason = .cancelled
      } else if provider == .email {
        reason = .other
      } else {
        reason = .oauthFailed
      }
    }
    return (provider, reason, code)
  }

  private static func sanitizedErrorCode(_ code: String?) -> String? {
    guard let code, code.range(of: #"^[a-z0-9_]{1,64}$"#, options: .regularExpression) != nil else {
      return nil
    }
    return code
  }

  /// A sign-in failure's `error_detail`: the underlying error's domain and
  /// integer code (`NSUnderlyingErrorKey`), as `akauthenticationerror_7026`.
  /// Apple's sheet wraps the real cause (AuthKit, the network) under its
  /// generic 1000, so this tells a phone with no Apple Account from a broken
  /// request. Only the domain name and the number are read: never the
  /// message, the user info's other keys, or an id. Nil when there is no
  /// underlying error.
  static func errorDetail(for error: Error) -> String? {
    guard let underlying = (error as NSError).userInfo[NSUnderlyingErrorKey] as? NSError else {
      return nil
    }
    let slug = underlying.domain.lowercased()
      .replacingOccurrences(of: #"[^a-z0-9]+"#, with: "_", options: .regularExpression)
      .trimmingCharacters(in: CharacterSet(charactersIn: "_"))
    let code = underlying.code < 0 ? "minus\(underlying.code.magnitude)" : String(underlying.code)
    let domain = slug.isEmpty ? "unknown" : String(slug.prefix(32))
    return sanitizedErrorCode("\(domain)_\(code)")
  }

  /// `1`, `true` or `yes`, in any case: the same reading as desktop's `doNotTrack.ts`.
  static func isTruthyFlag(_ value: String?) -> Bool {
    guard let normalized = value?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() else { return false }
    return normalized == "1" || normalized == "true" || normalized == "yes"
  }

  func configure(bundle: Bundle = .main) {
    guard let postHogSink = sink as? DirectPostHogProductAnalyticsSink else { return }
    var projectToken = Self.configurationValue(for: "ADEPostHogProjectToken", in: bundle)
    var host = Self.configurationValue(for: "ADEPostHogHost", in: bundle)
    #if DEBUG
    // A developer run can point analytics and replay at a stand-in server.
    let environment = ProcessInfo.processInfo.environment
    if let devHost = environment["ADE_POSTHOG_DEV_HOST"], !devHost.isEmpty {
      host = devHost
      projectToken = environment["ADE_POSTHOG_DEV_TOKEN"] ?? projectToken
    }
    #endif
    // The test host launches the app, and `isOptedOut` stays false there so
    // the suite can assert the default-on policy against a fake sink. The
    // production sink stays off, or that launch would send.
    postHogSink.configure(projectToken: projectToken, host: host, enabled: isEnabled && !Self.isRunningTests)
  }

  /// The project token and ingestion host session replay may use: present
  /// only while analytics is on and configured, so replay follows the same
  /// switch (`DO_NOT_TRACK`) and the same validated configuration.
  func replayConfiguration() -> (projectToken: String, host: URL)? {
    guard isEnabled,
          let postHogSink = sink as? DirectPostHogProductAnalyticsSink,
          let configuration = postHogSink.activeConfiguration else {
      return nil
    }
    return (configuration.projectToken, configuration.host)
  }

  func setEnabled(_ enabled: Bool) {
    // Kept temporarily for source compatibility with the Settings UI while
    // that view is removed by the UI workstream. Native analytics is now
    // default-on and has no app-level opt-out preference.
    _ = enabled
    defaults.removeObject(forKey: Self.enabledDefaultsKey)
    sink.setEnabled(true)
    Task { @MainActor in
      await SyncService.shared?.setProductAnalyticsClientEnabled(true)
    }
  }

  func captureAppOpened(
    _ entryPoint: ADEAnalyticsAppEntryPoint,
    distribution: ADEAnalyticsDistribution = .current
  ) {
    captureAppOpened(entryPoint, distribution: distribution, isNewInstall: !hasAnalyticsState())
  }

  /// An install that already counted events (an upgrade) is not new.
  private func hasAnalyticsState() -> Bool {
    defaults.data(forKey: Self.budgetDefaultsKey) != nil
  }

  private func captureAppOpened(
    _ entryPoint: ADEAnalyticsAppEntryPoint,
    distribution: ADEAnalyticsDistribution,
    isNewInstall: Bool
  ) {
    lock.withLock {
      foregroundDeduplicationKeys.removeAll(keepingCapacity: true)
    }
    var properties: [String: Any] = [
      "entry_point": entryPoint.rawValue,
      "distribution": distribution.rawValue,
    ]
    // The first open of this install (a TestFlight or App Store download)
    // rides on the app-open event once, instead of being an event of its own.
    if sink.canCapture, !defaults.bool(forKey: Self.firstOpenSentDefaultsKey) {
      defaults.set(true, forKey: Self.firstOpenSentDefaultsKey)
      if isNewInstall {
        properties["first_open"] = true
      }
    }
    capture(.appOpened, properties: properties)
  }

  func captureColdStart(afterReconcilingAccount userId: String?) {
    // Identifying writes the budget, so decide whether this install is new first.
    let isNewInstall = !hasAnalyticsState()
    if let userId {
      identifyAccount(userId)
    } else {
      resetAccountIdentity()
    }
    captureAppOpened(.coldStart, distribution: .current, isNewInstall: isNewInstall)
  }

  func captureScreen(_ screen: ADEAnalyticsScreen) {
    // With analytics off too: a crash report names its screen either way.
    CrashReporting.setScreen(screen.rawValue)
    capture(
      .screenViewed,
      properties: ["screen": screen.rawValue],
      foregroundDeduplicationKey: "screen:\(screen.rawValue)"
    )
  }

  func captureFeature(
    _ feature: ADEAnalyticsFeature,
    outcome: ADEAnalyticsOutcome,
    source: ADEAnalyticsSource? = nil
  ) {
    var properties = [
      "feature": feature.rawValue,
      "outcome": outcome.rawValue,
    ]
    if let source {
      properties["source"] = source.rawValue
    }
    let deduplicationKey = [feature.rawValue, outcome.rawValue, source?.rawValue]
      .compactMap { $0 }
      .joined(separator: ":")
    capture(
      .featureUsed,
      properties: properties,
      foregroundDeduplicationKey: "feature:\(deduplicationKey)"
    )
  }

  /// A machine action in Settings › Machines (`feature: machines`), once per
  /// action and outcome a session. `outcome` is `.completed` or `.failed`.
  func captureMachineAction(_ action: ADEAnalyticsMachineAction, outcome: ADEAnalyticsOutcome) {
    capture(
      .featureUsed,
      properties: ["feature": ADEAnalyticsFeature.machines.rawValue, "action": action.rawValue, "outcome": outcome.rawValue],
      foregroundDeduplicationKey: "machines:\(action.rawValue):\(outcome.rawValue)"
    )
  }

  /// One step of the invite funnel (`feature: cloud_invite`). An outcome
  /// outside the closed list is dropped by the sanitizer.
  func captureInvite(_ action: ADEAnalyticsInviteAction, outcome: String) {
    capture(
      .featureUsed,
      properties: ["feature": ADEAnalyticsFeature.cloudInvite.rawValue, "action": action.rawValue, "outcome": outcome],
      // Every entered code counts; a copy counts once a session.
      foregroundDeduplicationKey: action == .codeEntered ? nil : "invite:\(action.rawValue):\(outcome)"
    )
  }

  func captureSignInOutcome(
    _ outcome: ADEAnalyticsSignInOutcome,
    provider: String? = nil,
    reason: String? = nil,
    errorCode: String? = nil,
    errorDetail: String? = nil
  ) {
    var properties: [String: Any] = ["outcome": outcome.rawValue]
    if let provider { properties["provider"] = provider }
    if let reason { properties["reason"] = reason }
    if let errorCode { properties["error_code"] = errorCode }
    if let errorDetail { properties["error_detail"] = errorDetail }
    capture(
      .signInOutcome,
      properties: properties,
      foregroundDeduplicationKey: "sign_in:\(outcome.rawValue)"
    )
  }

  /// `reason` rides on a failure only.
  func captureMachineAdoptionOutcome(
    _ outcome: ADEAnalyticsMachineAdoptionOutcome,
    reason: ADEAnalyticsMachineAdoptionFailureReason? = nil
  ) {
    var properties: [String: Any] = ["outcome": outcome.rawValue]
    if outcome == .failed, let reason { properties["reason"] = reason.rawValue }
    capture(
      .machineAdoptionOutcome,
      properties: properties,
      foregroundDeduplicationKey: "machine_adoption:\(outcome.rawValue)"
    )
  }

  func capturePairingOutcome(_ outcome: ADEAnalyticsPairingOutcome) {
    capture(
      .pairingOutcome,
      properties: ["outcome": outcome.rawValue],
      foregroundDeduplicationKey: "pairing_outcome:\(outcome.rawValue)"
    )
  }

  func captureQuickConnect(_ source: ADEAnalyticsQuickConnectSource) {
    capture(
      .quickConnectUsed,
      properties: ["source": source.rawValue],
      foregroundDeduplicationKey: "quick_connect:\(source.rawValue)"
    )
  }

  func captureError(_ category: ADEAnalyticsErrorCategory) {
    capture(
      .error,
      properties: [
        "error_kind": category.rawValue,
        "recoverable": true,
      ],
      foregroundDeduplicationKey: "error:\(category.rawValue)"
    )
  }

  /// Mirrors one error Sentry already admitted (after its budget and scrub) to
  /// PostHog error tracking. It has an allowance of its own, outside the
  /// shared ceiling: PostHog bills exceptions separately, and a bad day of
  /// errors must not spend the product events' budget.
  func captureException(_ report: ADEAnalyticsExceptionReport) {
    guard sink.canCapture,
          var properties = Self.sanitizedExceptionProperties(report) else { return }
    let (admitted, pendingEvents) = lock.withLock { () -> (Bool, [PendingEvent]) in
      var pendingEvents: [PendingEvent] = []
      var currentBudget = currentDailyBudget(pendingEvents: &pendingEvents)
      let count = currentBudget.counts[Self.exceptionEventName, default: 0]
      let admitted = count < Self.exceptionDailyLimit
      if admitted {
        // Counted by name only: `total` is the shared ceiling's.
        currentBudget.counts[Self.exceptionEventName] = count + 1
      }
      budget = currentBudget
      persist(currentBudget)
      return (admitted, pendingEvents)
    }
    // The previous day's summary, when this is the day's first event.
    sendPending(pendingEvents)
    guard admitted else { return }
    if let sessionId = report.replaySessionId {
      properties["$session_id"] = sessionId
    }
    sink.captureException(properties: properties)
  }

  func identifyAccount(_ userId: String) {
    let normalizedUserId = userId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard sink.canCapture,
          !normalizedUserId.isEmpty,
          normalizedUserId.count <= 4_096 else {
      return
    }
    let userHash = Self.accountHash(normalizedUserId)
    let transition = lock.withLock { () -> IdentityTransition in
      let previousHash = defaults.string(forKey: Self.identifiedAccountHashDefaultsKey)
      // An account identified by a build before `clerk_user_id` existed is
      // identified once more, so its person gets the id.
      guard previousHash != userHash
        || defaults.string(forKey: Self.clerkIdSetForHashDefaultsKey) != userHash else {
        return IdentityTransition()
      }

      var transition = IdentityTransition()
      var currentBudget = currentDailyBudget(pendingEvents: &transition.pendingEvents)
      // A quota rejection must still detach the prior account so subsequent
      // events cannot remain assigned to the account that just signed out.
      transition.shouldReset = previousHash != nil && previousHash != userHash
      guard reserve(
        name: Self.identifyEventName,
        limit: Self.identifyDailyLimit,
        in: &currentBudget
      ) else {
        recordDailyBudgetDrop(in: &currentBudget)
        budget = currentBudget
        persist(currentBudget)
        return transition
      }
      budget = currentBudget
      persist(currentBudget)
      transition.userHash = userHash
      return transition
    }

    // Rollover summarizes the previous UTC day, so emit it before changing the
    // distinct id. Otherwise an account switch on the first event of a new day
    // attributes the prior account's usage summary to the incoming account.
    sendPending(transition.pendingEvents)
    if transition.shouldReset {
      lock.withLock {
        defaults.removeObject(forKey: Self.identifiedAccountHashDefaultsKey)
        sink.resetIdentity()
      }
    }
    if let userHash = transition.userHash {
      lock.withLock {
        defaults.set(userHash, forKey: Self.identifiedAccountHashDefaultsKey)
        defaults.set(userHash, forKey: Self.clerkIdSetForHashDefaultsKey)
      }
      sink.identify(userHash: userHash, accountId: normalizedUserId)
    }
  }

  func resetAccountIdentity() {
    lock.withLock {
      guard defaults.string(forKey: Self.identifiedAccountHashDefaultsKey) != nil else {
        return
      }
      defaults.removeObject(forKey: Self.identifiedAccountHashDefaultsKey)
      sink.resetIdentity()
    }
  }

  func flush() {
    sink.flush()
  }

  /// The id PostHog already uses for this install: the account hash while
  /// identified, else the anonymous installation id. Crash reports reuse it so
  /// both tools name one install the same way.
  func currentDistinctId() -> String? {
    isEnabled ? sink.currentDistinctId() : nil
  }

  private func capture(
    _ event: ADEAnalyticsEventName,
    properties: [String: Any],
    foregroundDeduplicationKey: String? = nil
  ) {
    guard sink.canCapture else { return }

    let pendingEvents = lock.withLock { () -> [PendingEvent] in
      var pendingEvents: [PendingEvent] = []
      var currentBudget = currentDailyBudget(pendingEvents: &pendingEvents)

      if let foregroundDeduplicationKey,
         foregroundDeduplicationKeys.contains(foregroundDeduplicationKey) {
        budget = currentBudget
        persist(currentBudget)
        return pendingEvents
      }

      guard reserve(event, in: &currentBudget) else {
        recordDailyBudgetDrop(in: &currentBudget)
        budget = currentBudget
        persist(currentBudget)
        return pendingEvents
      }

      budget = currentBudget
      persist(currentBudget)
      if let foregroundDeduplicationKey {
        foregroundDeduplicationKeys.insert(foregroundDeduplicationKey)
      }
      pendingEvents.append(PendingEvent(name: event, properties: properties))
      return pendingEvents
    }

    sendPending(pendingEvents)
  }

  private func reserve(_ event: ADEAnalyticsEventName, in budget: inout DailyBudget) -> Bool {
    reserve(name: event.rawValue, limit: Self.eventLimits[event] ?? 0, in: &budget)
  }

  private func reserve(name: String, limit: Int, in budget: inout DailyBudget) -> Bool {
    let eventCount = budget.counts[name, default: 0]
    guard budget.total < Self.dailyEventLimit,
          eventCount < limit else {
      return false
    }
    budget.total += 1
    budget.counts[name] = eventCount + 1
    return true
  }

  /// Sends rollups queued while `lock` was held (a day's usage summary).
  private func sendPending(_ events: [PendingEvent]) {
    for pendingEvent in events {
      var eventProperties = pendingEvent.properties
      eventProperties["surface"] = "mobile"
      eventProperties["platform"] = "ios"
      eventProperties["$process_person_profile"] = false
      eventProperties["$geoip_disable"] = true
      sink.capture(event: pendingEvent.name.rawValue, properties: eventProperties)
    }
  }

  private func currentDailyBudget(pendingEvents: inout [PendingEvent]) -> DailyBudget {
    let currentDay = Self.utcDay(for: now())
    if let inMemory = budget, inMemory.day == currentDay {
      return inMemory
    }
    if let stored = loadPersistedBudget(), stored.day == currentDay {
      budget = stored
      return stored
    }

    let previousBudget = budget ?? loadPersistedBudget()
    var currentBudget = DailyBudget(
      day: currentDay,
      total: 0,
      counts: [:],
      dropped: 0,
      dropReasons: [:]
    )
    budget = currentBudget
    foregroundDeduplicationKeys.removeAll(keepingCapacity: true)
    if let previousBudget,
       previousBudget.total > 0 || previousBudget.dropped > 0,
       reserve(.analyticsBudget, in: &currentBudget) {
      let dominantReason = previousBudget.dropReasons
        .max { lhs, rhs in
          lhs.value == rhs.value ? lhs.key > rhs.key : lhs.value < rhs.value
        }?.key ?? DropReason.none.rawValue
      pendingEvents.append(PendingEvent(
        name: .analyticsBudget,
        properties: [
          "sent_count": min(max(previousBudget.total, 0), Self.dailyEventLimit),
          "dropped_count": min(max(previousBudget.dropped, 0), 9_999),
          "drop_reason": dominantReason,
        ]
      ))
    }
    return currentBudget
  }

  private func recordDailyBudgetDrop(in budget: inout DailyBudget) {
    let reason = DropReason.dailyBudget
    budget.dropped = min(budget.dropped + 1, 9_999)
    budget.dropReasons[reason.rawValue, default: 0] = min(
      budget.dropReasons[reason.rawValue, default: 0] + 1,
      9_999
    )
  }

  private func loadPersistedBudget() -> DailyBudget? {
    guard let data = defaults.data(forKey: Self.budgetDefaultsKey) else { return nil }
    return try? JSONDecoder().decode(DailyBudget.self, from: data)
  }

  private func persist(_ budget: DailyBudget) {
    guard let data = try? JSONEncoder().encode(budget) else { return }
    defaults.set(data, forKey: Self.budgetDefaultsKey)
  }

  private static func utcDay(for date: Date) -> String {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(secondsFromGMT: 0)!
    let components = calendar.dateComponents([.year, .month, .day], from: date)
    return String(
      format: "%04d-%02d-%02d",
      components.year ?? 0,
      components.month ?? 0,
      components.day ?? 0
    )
  }

  private static func configurationValue(for key: String, in bundle: Bundle) -> String? {
    guard let raw = bundle.object(forInfoDictionaryKey: key) as? String else { return nil }
    let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty, !value.contains("$(") else { return nil }
    return value
  }

  static func accountHash(_ userId: String) -> String {
    let digest = SHA256.hash(
      data: Data("ade-product-analytics-account-v1:\(userId)".utf8)
    )
    let hexDigits = Array("0123456789abcdef")
    let hexadecimal = digest.flatMap { byte in
      [
        hexDigits[Int(byte >> 4)],
        hexDigits[Int(byte & 0x0f)],
      ]
    }
    return "ade_user_\(String(hexadecimal.prefix(32)))"
  }
}

private extension NSLock {
  func withLock<T>(_ body: () throws -> T) rethrows -> T {
    lock()
    defer { unlock() }
    return try body()
  }
}

extension View {
  func adeAnalyticsScreen(_ screen: ADEAnalyticsScreen) -> some View {
    onAppear {
      ProductAnalytics.shared.captureScreen(screen)
    }
  }
}
