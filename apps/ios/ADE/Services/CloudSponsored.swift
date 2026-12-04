import AppTrackingTransparency
import Foundation
import GravitySDK
import OSLog
import UIKit

let cloudSponsoredLog = Logger(subsystem: "com.ade.ios", category: "cloud-sponsored")

// Sponsored cards in ADE Cloud chats (Gravity, `apps/account-directory/src/cloud/gravity.ts`).
//
// Account-wide, like the plan: the account server decides everything (its
// switch, the Free plan, the country, the person's answer, and that a chat's
// computer is one of the account's ADE Cloud computers). The phone reads the
// answer from `GET /cloud/account` (`CloudPhoneAccount.sponsored`), asks for a
// card at the right moment, and shows what comes back. Every call here takes
// the account token and no machine pin: none of them runs on a computer.
//
// The desktop's version is `apps/desktop/src/renderer/components/chat/sponsored/`.
// Nothing here rewards a view or a click.

// MARK: - Wire shapes (`CloudSponsored*` in contract.ts)

/// Whether the account's ADE Cloud chats show sponsored cards (`CloudSponsoredState`).
struct CloudSponsoredState: Decodable, Equatable {
  /// Cards may show in this account's ADE Cloud chats now, once `consent` is granted.
  let ads: Bool
  /// `granted`, `declined`, or nil when the one-time question was never answered.
  let consent: String?
  /// Gravity's test ads: nothing is paid or counted.
  let test: Bool
  /// Free's Small computers are unlimited only while sponsored cards are on,
  /// in the US: here a no (or no answer) has them use hours, at half a
  /// Medium-hour an hour. Also sent abroad while a US look in the last week
  /// keeps Small free. Nil while the server's rule is off, on a paid plan,
  /// and otherwise outside the US (`smallOutsideUS`). The question and
  /// Settings say so.
  let smallNeedsCards: Bool?
  /// Where this account's cards show, as the server assigns it. An older
  /// server sends nothing, and an unknown value reads the same: under the reply.
  let format: CloudSponsoredFormat
  /// Cards start on where the person is (the US): instead of the question,
  /// the first cloud chat (or Settings) tells them cards are on, with Turn
  /// off beside it. Sent only while there is no answer.
  let startsOn: Bool
  /// A yes needs a second, separate confirm: the person opted out under US
  /// rules (a no in the US, or a browser's Global Privacy Control from the
  /// US). The question's yes and Settings' switch ask again (`turnOnConfirm`).
  let confirmYes: Bool
  /// The no came from a browser's Global Privacy Control (it opts the whole
  /// account out from the US): Settings says so (`gpcOffLine`).
  let gpcOff: Bool
  /// A yes, but nobody has opened a cloud chat from the US for 7 days (or
  /// ever): Small uses credits until the next one. Settings says so.
  let smallNeedsLook: Bool
  /// Free, read from outside the US: cards keep Small free only in the US, so
  /// here it uses credits, cards or not. Settings says so.
  let smallOutsideUS: Bool

  static let granted = "granted"
  static let declined = "declined"
  /// The notice that cards are on was shown: saved as a yes of its own kind (`CloudSponsoredChoice`).
  static let notice = "notice"

  init(ads: Bool, consent: String?, test: Bool, smallNeedsCards: Bool? = nil, format: CloudSponsoredFormat = .belowReply, startsOn: Bool = false, confirmYes: Bool = false, gpcOff: Bool = false, smallNeedsLook: Bool = false, smallOutsideUS: Bool = false) {
    self.ads = ads
    self.consent = consent
    self.test = test
    self.smallNeedsCards = smallNeedsCards
    self.format = format
    self.startsOn = startsOn
    self.confirmYes = confirmYes
    self.gpcOff = gpcOff
    self.smallNeedsLook = smallNeedsLook
    self.smallOutsideUS = smallOutsideUS
  }

  private enum CodingKeys: String, CodingKey { case ads, consent, test, smallNeedsCards, format, startsOn, confirmYes, gpcOff, smallNeedsLook, smallOutsideUS }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    ads = c.lenient(Bool.self, forKey: .ads) ?? false
    let raw = c.lenient(String.self, forKey: .consent)
    consent = raw == Self.granted || raw == Self.declined ? raw : nil
    test = c.lenient(Bool.self, forKey: .test) ?? false
    smallNeedsCards = c.lenient(Bool.self, forKey: .smallNeedsCards)
    format = c.lenient(String.self, forKey: .format).flatMap(CloudSponsoredFormat.init(rawValue:)) ?? .belowReply
    startsOn = c.lenient(Bool.self, forKey: .startsOn) ?? false
    confirmYes = c.lenient(Bool.self, forKey: .confirmYes) ?? false
    gpcOff = c.lenient(Bool.self, forKey: .gpcOff) ?? false
    smallNeedsLook = c.lenient(Bool.self, forKey: .smallNeedsLook) ?? false
    smallOutsideUS = c.lenient(Bool.self, forKey: .smallOutsideUS) ?? false
  }

  /// What Gravity gets, as the question, the notice and Settings say it.
  static let sends = "To pick them, \(Brand.name) sends Gravity, our ad partner, your last message and the reply (or the agent's search), your IP address, your device type and a hashed copy of your account email. Sponsored cards are for people 18 or older."
  /// The second confirm before a yes (`confirmYes`).
  static let turnOnConfirm = "\(sends) You can turn them off any time in Settings › \(Brand.cloudName)."
  /// Why cards are off when a browser's Global Privacy Control turned them off (`gpcOff`).
  static let gpcOffLine = "A browser you use sends Global Privacy Control, which turned sponsored cards off for your account. To keep them on there, turn them on from that browser."

  var granted: Bool { consent == Self.granted }
  /// No answer yet, and cards start on here: the person is told, not asked.
  var toldOn: Bool { startsOn && consent == nil }
  /// The server's rule is on: a no has Free's Small computers use hours.
  var smallUsesHoursWithoutCards: Bool { smallNeedsCards == true }
}

/// ADE Free Models for the account (`CloudFreeModelsState`,
/// `CloudPhoneAccount.freeModels`): Gravity's hosted models, paid for by the
/// sponsored cards in the chats that use them, on any plan and any machine. The
/// account server decides; the phone shows the answer. Absent from the account
/// while the server's switch or key is off: nothing of them shows.
struct CloudFreeModelsState: Decodable, Equatable {
  /// The ADE model ids the account may pick (`opencode/ade-free/<alias>`).
  let modelIds: [String]
  /// They run for this person from where they are now. False with `reason`
  /// (`country`, `unavailable`).
  let available: Bool
  let reason: String?
  /// `granted`, `declined`, or nil when the one-time sheet was never answered
  /// (or was for an older terms version).
  let consent: String?
  /// Where cards show in these chats. An unknown value reads as under the reply.
  let format: CloudSponsoredFormat
  /// Gravity's test ads: nothing is paid.
  let test: Bool
  /// The Free plan's GitHub rule holds them (`CloudFreeModelsLock`): the rows
  /// stay listed, shown locked, and none is picked. Nil: unlocked.
  let locked: CloudFreeModelsLock?
  /// Used a long time with no card asked for in their chats
  /// (`CloudFreeModelsThrottle`): `slowed`, then `paused`. Nil: running normally, or a value this app doesn't know.
  let throttle: String?

  init(modelIds: [String], available: Bool, reason: String? = nil, consent: String? = nil, format: CloudSponsoredFormat = .belowReply, test: Bool = false, locked: CloudFreeModelsLock? = nil, throttle: String? = nil) {
    self.modelIds = modelIds
    self.available = available
    self.reason = reason
    self.consent = consent
    self.format = format
    self.test = test
    self.locked = locked
    self.throttle = throttle
  }

  private enum CodingKeys: String, CodingKey { case modelIds, available, reason, consent, format, test, locked, throttle }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    modelIds = c.lenient([String].self, forKey: .modelIds) ?? []
    available = c.lenient(Bool.self, forKey: .available) ?? false
    reason = c.lenient(String.self, forKey: .reason)
    let raw = c.lenient(String.self, forKey: .consent)
    consent = raw == CloudSponsoredState.granted || raw == CloudSponsoredState.declined ? raw : nil
    format = c.lenient(String.self, forKey: .format).flatMap(CloudSponsoredFormat.init(rawValue:)) ?? .belowReply
    test = c.lenient(Bool.self, forKey: .test) ?? false
    locked = c.lenient(CloudFreeModelsLock.self, forKey: .locked)
    let throttleRaw = c.lenient(String.self, forKey: .throttle)
    throttle = throttleRaw == Self.slowed || throttleRaw == Self.paused ? throttleRaw : nil
  }

  var granted: Bool { consent == CloudSponsoredState.granted }

  static let slowed = "slowed"
  static let paused = "paused"

  /// The calm line a throttled chat shows above its prompt box (the desktop's words).
  static let throttleLine = "Ads pay for \(Brand.name) Free Models. Keep this chat on screen so an ad can show."
  /// A paused chat's line: its next reply waits for an ad (the desktop's words, prefixed "Paused.").
  static let pausedLine = "Paused. \(throttleLine)"

  /// This model is listed but the GitHub rule holds it: picking it opens the lock sheet.
  func isLocked(_ modelId: String) -> Bool {
    locked != nil && lists(modelId)
  }

  /// The account lists this model and it runs here now.
  func lists(_ modelId: String) -> Bool {
    guard available, let model = workAdeFreeModel(modelId: modelId) else { return false }
    return modelIds.contains { workAdeFreeModel(modelId: $0)?.alias == model.alias }
  }

  /// The pickers offer this model: listed, and not turned off in Settings
  /// (`declined`); the Settings card turns them back on (the desktop's rule).
  func offers(_ modelId: String) -> Bool {
    consent != CloudSponsoredState.declined && lists(modelId)
  }

  /// What the one-time sheet says, as the server's terms say it
  /// (`CLOUD_FREE_MODELS_TERMS_VERSION`).
  static let sheetTitle = "\(Brand.name) Free Models show ads"
  static let sheetLead = "These models are free because each chat that uses one shows ads."
  static let sheetReceives = "Gravity, our ad partner, receives everything these chats send the model (your messages, the agent's replies, and the files and tool output it reads), your IP address and a hashed copy of your account email, and keeps a license to what is sent. Other model providers may run these chats too."
  static let sheetRegion = "Available in the US and Canada only."
  /// The version of the terms the sheet's text above states, sent with every
  /// answer a sheet saves. Its own number, not the server's newest: bump it
  /// only with a change to that text the server's terms version matches.
  static let sheetTermsVersion = 2
}

/// Why ADE Free Models are locked (`CloudFreeModelsLock`): the Free plan's
/// GitHub rule. A card saved with no charge (or a paid plan) unlocks them.
/// Every field is lenient: a reason this app doesn't know still reads as
/// locked, with the server's sentence.
struct CloudFreeModelsLock: Decodable, Equatable {
  /// `no_github`, `too_new`, `used`, `checking`, or one this app doesn't know.
  let reason: String
  /// `too_new`: when the GitHub account turns old enough (ms).
  let oldEnoughAt: Double?
  let githubLogin: String?
  /// A card saved with no charge unlocks them now (false only while `checking`).
  let canUnlockWithCard: Bool
  /// The server's one sentence.
  let sentence: String

  static let noGithub = "no_github"
  static let tooNew = "too_new"
  static let used = "used"
  static let checking = "checking"

  init(reason: String, oldEnoughAt: Double? = nil, githubLogin: String? = nil, canUnlockWithCard: Bool = true, sentence: String = "") {
    self.reason = reason
    self.oldEnoughAt = oldEnoughAt
    self.githubLogin = githubLogin
    self.canUnlockWithCard = canUnlockWithCard
    self.sentence = sentence
  }

  private enum CodingKeys: String, CodingKey { case reason, oldEnoughAt, githubLogin, canUnlockWithCard, sentence }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    let reason = c.lenient(String.self, forKey: .reason).flatMap { nonEmptyTrimmed($0) } ?? "unknown"
    self.reason = reason
    oldEnoughAt = c.lenient(Double.self, forKey: .oldEnoughAt)
    githubLogin = c.lenient(String.self, forKey: .githubLogin)
    canUnlockWithCard = c.lenient(Bool.self, forKey: .canUnlockWithCard) ?? (reason != Self.checking)
    sentence = c.lenient(String.self, forKey: .sentence).flatMap { nonEmptyTrimmed($0) } ?? ""
  }

  var isChecking: Bool { reason == Self.checking }

  /// The sheet's title.
  var title: String { isChecking ? "Checking your GitHub account…" : "\(Brand.name) Free Models are locked" }

  /// What holds them: the server's sentence (`freeModelsLockSentence`)
  /// without its "add a card" part, which the phone says on its own line in
  /// words only (`cloudCardElsewhereLine`). An unknown reason shows the
  /// server's sentence.
  var reasonLine: String {
    switch reason {
    case Self.noGithub:
      return "\(Brand.name) Free Models need a GitHub account at least 30 days old. Connect GitHub to unlock them."
    case Self.tooNew:
      if let oldEnoughAt {
        return "Your GitHub account is new, so \(Brand.name) Free Models unlock on \(cloudFreeGithubDay(oldEnoughAt))."
      }
      return "Your GitHub account is new, so \(Brand.name) Free Models unlock when it is 30 days old."
    case Self.used:
      return "This GitHub account already unlocked \(Brand.name) Free Models on another \(Brand.name) account."
    case Self.checking:
      return "\(Brand.name) Free Models unlock once that's done."
    default:
      return sentence.isEmpty ? "\(Brand.name) Free Models are locked for this account." : sentence
    }
  }

  /// The row's short second line in the picker.
  var rowLine: String {
    isChecking ? "Checking your GitHub account…" : "Locked"
  }

  /// One line for the chat that runs one (its next request is refused).
  var chatLine: String {
    isChecking ? "Checking your GitHub account…" : canUnlockWithCard ? "\(Brand.name) Free Models are locked. \(cloudCardElsewhereLine)" : reasonLine
  }
}

/// Where a locked account unlocks: ADE on a computer or the web app. The
/// phone never names a card or links to one (App Store 3.1.1, as the rest of
/// the phone's plan copy), so this says where, not how.
let cloudCardElsewhereLine = "You can unlock them in \(Brand.name) on your computer."

/// The places a sponsored card can show (`CloudSponsoredFormat`), one per
/// account at a time. Each is display only: nothing of a card reaches the agent.
enum CloudSponsoredFormat: String, Equatable {
  /// A card under the finished reply.
  case belowReply = "below_reply"
  /// A one-row card docked above the prompt box: the latest reply's card.
  case abovePrompt = "above_prompt"
  /// One linked "Sponsored" sentence at the end of the finished reply.
  case inline

  /// Where it shows, as the one-time question says it.
  var placeSentence: String {
    switch self {
    case .belowReply: return "one sponsored card under a finished reply"
    case .abovePrompt: return "one sponsored card above the prompt box after a finished reply"
    case .inline: return "one sponsored line at the end of a finished reply"
    }
  }
}

/// The app a card shows in (`CloudSponsoredSurface`): each surface and format is its own Gravity placement.
let cloudSponsoredSurface = "ios"

/// The renderer this app draws cards with (`CloudSponsoredRenderer`): `psp1`,
/// Gravity's native profile, drawn by its Swift SDK (`SpecAdView`). The
/// answer then carries Gravity's own ad (`CloudSponsoredAd.gravity`).
let cloudSponsoredRenderer = "psp1"

/// One card (`CloudSponsoredAd`). A card whose click link isn't Gravity's
/// never shows (`CloudSponsoredAdAnswer.shownAd`).
struct CloudSponsoredAd: Decodable, Equatable {
  let id: String
  let brand: String
  let title: String
  let text: String
  let cta: String?
  /// Gravity's tracked link (a redirect to the advertiser): the only link a card opens.
  let clickUrl: String
  /// Requested once, when at least half of the card is on screen.
  let impUrl: String?
  let test: Bool
  /// Gravity's own ad, for its renderer (`SpecAdView`): the design and the
  /// same tracked links. The card is then Gravity's design, and the renderer
  /// sends its view links itself. Nil from an older server, or when it is
  /// malformed or links anywhere but Gravity's own hosts: the card is then
  /// ADE's own, from the plain fields above.
  let gravity: AdResponse?

  init(id: String, brand: String, title: String, text: String, cta: String?, clickUrl: String, impUrl: String?, test: Bool, gravity: AdResponse? = nil) {
    self.id = id
    self.brand = brand
    self.title = title
    self.text = text
    self.cta = cta
    self.clickUrl = clickUrl
    self.impUrl = impUrl
    self.test = test
    self.gravity = gravity.flatMap(Self.checked)
  }

  private enum CodingKeys: String, CodingKey { case id, brand, title, text, cta, clickUrl, impUrl, test, gravity }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(String.self, forKey: .id)
    brand = try c.decode(String.self, forKey: .brand)
    title = try c.decode(String.self, forKey: .title)
    text = c.lenient(String.self, forKey: .text) ?? ""
    cta = c.lenient(String.self, forKey: .cta).flatMap { nonEmptyTrimmed($0) }
    clickUrl = try c.decode(String.self, forKey: .clickUrl)
    impUrl = c.lenient(String.self, forKey: .impUrl)
    test = c.lenient(Bool.self, forKey: .test) ?? false
    gravity = c.lenient(AdResponse.self, forKey: .gravity).flatMap(Self.checked)
  }

  /// Gravity's ad only when the links its renderer follows are Gravity's own
  /// (`isGravityUrl`): the click link, and the view link when there is one.
  private static func checked(_ ad: AdResponse) -> AdResponse? {
    guard cloudGravityURL(ad.clickUrl) != nil else { return nil }
    if let impUrl = ad.impUrl, cloudGravityURL(impUrl) == nil { return nil }
    return ad
  }

  /// Gravity's `AdResponse` isn't Equatable: two of its ads are the same by their links.
  static func == (lhs: CloudSponsoredAd, rhs: CloudSponsoredAd) -> Bool {
    lhs.id == rhs.id && lhs.brand == rhs.brand && lhs.title == rhs.title && lhs.text == rhs.text
      && lhs.cta == rhs.cta && lhs.clickUrl == rhs.clickUrl && lhs.impUrl == rhs.impUrl && lhs.test == rhs.test
      && (lhs.gravity == nil) == (rhs.gravity == nil)
      && lhs.gravity?.clickUrl == rhs.gravity?.clickUrl && lhs.gravity?.impUrl == rhs.gravity?.impUrl
  }
}

/// `POST /cloud/sponsored/ad`'s answer: a card, or why none (still a 200).
struct CloudSponsoredAdAnswer: Decodable, Equatable {
  let ad: CloudSponsoredAd?
  /// `off`, `plan`, `country`, `consent`, `not_cloud`, `limit`, `no_fill`, `unavailable`.
  let reason: String?

  static let unavailable = CloudSponsoredAdAnswer(ad: nil, reason: "unavailable")

  init(ad: CloudSponsoredAd?, reason: String?) {
    self.ad = ad
    self.reason = reason
  }

  private enum CodingKeys: String, CodingKey { case ad, reason }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    ad = c.lenient(CloudSponsoredAd.self, forKey: .ad)
    reason = c.lenient(String.self, forKey: .reason)
  }

  /// The card to show: only one whose click link is Gravity's own.
  var shownAd: CloudSponsoredAd? {
    guard let ad, cloudGravityURL(ad.clickUrl) != nil else { return nil }
    return ad
  }
}

/// The screen the card would show on, as Gravity wants it (`CloudSponsoredDevice`).
struct CloudSponsoredDevice: Encodable, Equatable {
  let type: String
  let os: String
  let osVersion: String?
  let ua: String?
  /// The App Tracking Transparency answer. The server sends Gravity the
  /// account's hashed email only when it is "authorized".
  let tracking: String?

  /// This iPhone or iPad. The user agent is the app's own plain one.
  @MainActor static var current: CloudSponsoredDevice {
    let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    return CloudSponsoredDevice(
      type: UIDevice.current.userInterfaceIdiom == .pad ? "tablet" : "mobile",
      os: "ios",
      osVersion: UIDevice.current.systemVersion,
      ua: "\(Brand.name)-iOS/\(version ?? "0")",
      tracking: CloudSponsoredTracking.status
    )
  }
}

/// Apple's App Tracking Transparency for sponsored cards. The prompt shows
/// once, right before the first card is asked for in an ADE Cloud chat (the
/// person already said yes to sponsored cards). Whatever the answer, the card
/// is still asked for: without "authorized" the server leaves the hashed
/// email out of what Gravity gets.
enum CloudSponsoredTracking {
  @MainActor static var status: String { name(ATTrackingManager.trackingAuthorizationStatus) }

  /// Shows Apple's prompt when it has never been answered and the app is in
  /// front (the system ignores it otherwise); returns the answer as sent.
  @MainActor static func askOnce() async -> String {
    let current = ATTrackingManager.trackingAuthorizationStatus
    guard current == .notDetermined, UIApplication.shared.applicationState == .active else { return name(current) }
    return name(await ATTrackingManager.requestTrackingAuthorization())
  }

  private static func name(_ status: ATTrackingManager.AuthorizationStatus) -> String {
    switch status {
    case .authorized: return "authorized"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .notDetermined: return "not_determined"
    @unknown default: return "not_determined"
    }
  }
}

/// One message as an ad request sends it: the latest request and reply only.
struct CloudSponsoredMessage: Encodable, Equatable {
  let role: String
  let content: String
}

/// Gravity reads at most this much of each message (`CLOUD_SPONSORED_MESSAGE_MAX_CHARS`).
let cloudSponsoredMessageMaxChars = 4_000

/// Gravity's own hosts (`isGravityUrl`): a card's view and click links must be
/// on one of them, so a card can't send anyone, or this app's request,
/// anywhere else. The URL, or nil.
func cloudGravityURL(_ value: String?) -> URL? {
  guard let value, let url = URL(string: value), url.scheme?.lowercased() == "https",
        let host = url.host?.lowercased() else { return nil }
  let ok = ["trygravity.ai", "trygravity.com"].contains { host == $0 || host.hasSuffix(".\($0)") }
  return ok ? url : nil
}

// MARK: - The account server's routes (account token, no pin)

extension CloudServerClient {
  /// `confirmed`: a yes confirmed a second time (`CloudSponsoredState.confirmYes`); left out otherwise.
  /// `noticeSeen` (Pricing v3): the answer was given on the ads notice or the switch, so it counts as the notice seen.
  private struct ConsentBody: Encodable { let consent: String; let confirmed: Bool?; let noticeSeen: Bool? }
  private struct SeenBody: Encodable { let instanceId: String; let device: CloudSponsoredDevice }
  private struct HideBody: Encodable { let chatId: String; let turnId: String }
  /// `termsVersion` nil is left out: no sheet was shown with the answer.
  private struct FreeConsentBody: Encodable { let consent: String; let termsVersion: Int? }
  private struct FreeSeenBody: Encodable { let chatId: String; let device: CloudSponsoredDevice }
  /// `POST /cloud/sponsored/started` (`CloudAdStartedRequest`).
  private struct StartedBody: Encodable { let instanceId: String; let startId: String }
  /// `POST /cloud/sponsored/sent` (`CloudAdSentRequest`); `instanceId` an explicit null for a chat on the person's own computer.
  private struct SentBody: Encodable {
    let instanceId: String?
    let phoneId: String?
    let chatId: String
    let messageId: String

    private enum CodingKeys: String, CodingKey { case instanceId, phoneId, chatId, messageId }

    func encode(to encoder: Encoder) throws {
      var c = encoder.container(keyedBy: CodingKeys.self)
      try c.encode(instanceId, forKey: .instanceId)
      try c.encodeIfPresent(phoneId, forKey: .phoneId)
      try c.encode(chatId, forKey: .chatId)
      try c.encode(messageId, forKey: .messageId)
    }
  }
  private struct AdBody: Encodable {
    /// The chat's ADE Cloud computer; null for an ADE Free Models chat on any other machine.
    let instanceId: String?
    /// Pricing v3: the cloud iPhone this chat holds (`cloudHeldPhoneId`); left out when none.
    let phoneId: String?
    let chatId: String
    let turnId: String
    let messages: [CloudSponsoredMessage]
    let device: CloudSponsoredDevice
    /// The format the card is drawn in (the fallback when the account's place isn't on screen).
    let format: String
    let surface: String
    /// Gravity's renderer the card is drawn with: the answer carries Gravity's own ad.
    let renderer: String

    private enum CodingKeys: String, CodingKey { case instanceId, phoneId, chatId, turnId, messages, device, format, surface, renderer }

    /// `instanceId` is sent as an explicit null, not left out.
    func encode(to encoder: Encoder) throws {
      var c = encoder.container(keyedBy: CodingKeys.self)
      try c.encode(instanceId, forKey: .instanceId)
      try c.encodeIfPresent(phoneId, forKey: .phoneId)
      try c.encode(chatId, forKey: .chatId)
      try c.encode(turnId, forKey: .turnId)
      try c.encode(messages, forKey: .messages)
      try c.encode(device, forKey: .device)
      try c.encode(format, forKey: .format)
      try c.encode(surface, forKey: .surface)
      try c.encode(renderer, forKey: .renderer)
    }
  }

  /// `PUT /cloud/sponsored/consent`: the account's answer, on every device at
  /// once. Answers the account's sponsored state as it is now.
  func setSponsoredConsent(_ consent: String, confirmed: Bool = false, noticeSeen: Bool = false) async throws -> CloudSponsoredState {
    let body = try JSONEncoder().encode(ConsentBody(consent: consent, confirmed: confirmed ? true : nil, noticeSeen: noticeSeen ? true : nil))
    return try decode(CloudSponsoredState.self, from: try await send("PUT", "cloud/sponsored/consent", body: body))
  }

  /// `POST /cloud/sponsored/seen`: a person has a chat or terminal of this ADE
  /// Cloud computer on screen. The server keeps it only for an account that said yes.
  func sponsoredSeen(instanceId: String, device: CloudSponsoredDevice) async throws {
    let body = try JSONEncoder().encode(SeenBody(instanceId: instanceId, device: device))
    _ = try await send("POST", "cloud/sponsored/seen", body: body)
  }

  /// `POST /cloud/sponsored/hide`: the person hid this reply's card (an
  /// account call; counted once per reply for the formats' A/B test).
  func sponsoredHide(chatId: String, turnId: String) async throws {
    _ = try await send("POST", "cloud/sponsored/hide", body: try JSONEncoder().encode(HideBody(chatId: chatId, turnId: turnId)))
  }

  /// `POST /cloud/sponsored/ad`: one card for a finished reply, in the
  /// format it will be drawn in. Asking again for the same turn answers the same card.
  func sponsoredAd(instanceId: String?, phoneId: String? = nil, chatId: String, turn: CloudSponsoredTurn, device: CloudSponsoredDevice, format: CloudSponsoredFormat) async throws -> CloudSponsoredAdAnswer {
    let body = try JSONEncoder().encode(AdBody(
      instanceId: instanceId, phoneId: phoneId, chatId: chatId, turnId: turn.turnId, messages: turn.messages, device: device,
      format: format.rawValue, surface: cloudSponsoredSurface, renderer: cloudSponsoredRenderer
    ))
    return try decode(CloudSponsoredAdAnswer.self, from: try await send("POST", "cloud/sponsored/ad", body: body))
  }

  /// `POST /cloud/sponsored/sent`: a person sent a message in a chat that uses
  /// DAEX Cloud (Pricing v3's proof). 404 while Pricing v3 doesn't reach the account.
  func sponsoredSent(instanceId: String?, phoneId: String?, chatId: String, messageId: String) async throws {
    let body = try JSONEncoder().encode(SentBody(instanceId: instanceId, phoneId: phoneId, chatId: chatId, messageId: messageId))
    _ = try await send("POST", "cloud/sponsored/sent", body: body)
  }

  /// `POST /cloud/sponsored/started`: a person pressed Start, Wake or Try
  /// again on one of the account's cloud computers (Pricing v3's proof, sent
  /// before the start). 404 while Pricing v3 doesn't reach the account.
  func sponsoredStarted(instanceId: String, startId: String) async throws {
    let body = try JSONEncoder().encode(StartedBody(instanceId: instanceId, startId: startId))
    _ = try await send("POST", "cloud/sponsored/started", body: body)
  }

  /// `PUT /cloud/free-models/consent`: the account's answer to the ADE Free
  /// Models sheet, on every device at once. Answers the account's free models state.
  /// `termsVersion`: the version of the sheet's text shown with it, nil when none was.
  func setFreeModelsConsent(_ consent: String, termsVersion: Int?) async throws -> CloudFreeModelsState {
    let body = try JSONEncoder().encode(FreeConsentBody(consent: consent, termsVersion: termsVersion))
    return try decode(CloudFreeModelsState.self, from: try await send("PUT", "cloud/free-models/consent", body: body))
  }

  /// `POST /cloud/free-models/seen`: a person has this ADE Free Models chat on
  /// screen. The model runs only while someone does.
  func freeModelsSeen(chatId: String, device: CloudSponsoredDevice) async throws {
    let body = try JSONEncoder().encode(FreeSeenBody(chatId: chatId, device: device))
    _ = try await send("POST", "cloud/free-models/seen", body: body)
  }
}

/// Saves the account's ADE Free Models answer and shows it everywhere at once:
/// the state the server answered, or the sentence to show when it didn't save.
/// `termsVersion`: `CloudFreeModelsState.sheetTermsVersion` when a sheet showed
/// its text with this answer; nil when none did (the Settings switch's off).
@MainActor
func cloudSaveFreeModelsConsent(_ consent: String, termsVersion: Int?) async -> Result<CloudFreeModelsState, CloudSponsoredSaveFailure> {
  let generation = AccountCloudStore.shared.generation
  guard let client = await SyncMenuSafePublisher.shared.service.cloudServerClient() else {
    return .failure(CloudSponsoredSaveFailure(message: "Sign in to \(Brand.name), then try again."))
  }
  do {
    let state = try await client.setFreeModelsConsent(consent, termsVersion: termsVersion)
    guard generation == AccountCloudStore.shared.generation else {
      return .failure(CloudSponsoredSaveFailure(message: "You signed in to another account. Try again."))
    }
    // A no deletes the account's viewer rows on the server.
    if !state.granted { CloudSponsoredStore.shared.forgetSeen() }
    AccountCloudStore.shared.noteFreeModels(state, generation: generation)
    return .success(state)
  } catch {
    cloudSponsoredLog.notice("free models consent save failed error=\(CrashReporting.redactedErrorDescription(error), privacy: .public)")
    // A refusal often means this app's copy is stale: read the account again so the next try asks right.
    if generation == AccountCloudStore.shared.generation {
      SyncMenuSafePublisher.shared.service.refreshCloudServerIfStale(force: true)
    }
    switch error as? CloudServerClient.Failure {
    case .refused(_, let message), .server(_, .some(let message)):
      return .failure(CloudSponsoredSaveFailure(message: message))
    default:
      return .failure(CloudSponsoredSaveFailure(message: "\(Brand.name) couldn't save that. Try again."))
    }
  }
}

/// Saves the answer a DAEX Free Models sheet showed its text with
/// (`CloudFreeModelsState.sheetTermsVersion`): nil when it held, else the
/// sentence the sheet shows. A yes holds only when the server's state says yes.
@MainActor
func cloudSaveFreeModelsAnswer(_ consent: String) async -> String? {
  switch await cloudSaveFreeModelsConsent(consent, termsVersion: CloudFreeModelsState.sheetTermsVersion) {
  case .success(let state):
    if consent == CloudSponsoredState.granted, !state.granted { return "\(Brand.name) couldn't save that. Try again." }
    return nil
  case .failure(let failure):
    return failure.message
  }
}

/// Saves the account's answer and shows it everywhere at once: the state
/// the server answered, or the sentence to show when it didn't save.
@MainActor
func cloudSaveSponsoredConsent(_ consent: String, confirmed: Bool = false, since: Int? = nil, noticeSeen: Bool = false) async -> Result<CloudSponsoredState, CloudSponsoredSaveFailure> {
  // The answer belongs to the account that gave it (`since`: the one signed in when a confirm
  // opened): one signed in since doesn't take it.
  let generation = since ?? AccountCloudStore.shared.generation
  guard generation == AccountCloudStore.shared.generation else {
    return .failure(CloudSponsoredSaveFailure(message: "You signed in to another account. Try again."))
  }
  guard let client = await SyncMenuSafePublisher.shared.service.cloudServerClient() else {
    return .failure(CloudSponsoredSaveFailure(message: "Sign in to \(Brand.name), then try again."))
  }
  do {
    let state = try await client.setSponsoredConsent(consent, confirmed: confirmed, noticeSeen: noticeSeen)
    // A no deletes the account's viewer rows on the server.
    if !state.granted { CloudSponsoredStore.shared.forgetSeen() }
    AccountCloudStore.shared.noteSponsored(state, generation: generation)
    // Where Free's Small rule reaches the account, the answer may also have moved
    // Small's rate in the account's catalog (here, or abroad within a week of a
    // US look): read the account again so Small's hours show it. A read already
    // out may predate the answer, so it ends first and then the account is read.
    // Pricing v3: the server already moved the prices and the notice, so the
    // read ends before this returns: every price changes when the caller's
    // switch or notice settles.
    if generation == AccountCloudStore.shared.generation {
      if noticeSeen || AccountCloudStore.shared.account?.pricing != nil {
        await SyncMenuSafePublisher.shared.service.refreshCloudServerInstances()
      } else if state.smallNeedsCards == true || state.smallOutsideUS {
        Task { await SyncMenuSafePublisher.shared.service.refreshCloudServerInstances() }
      }
    }
    return .success(state)
  } catch {
    cloudSponsoredLog.notice("sponsored consent save failed error=\(CrashReporting.redactedErrorDescription(error), privacy: .public)")
    // A refusal often means this app's copy is stale (the answer changed on another device, or a
    // yes now needs the second confirm): read the account again so the next try asks right.
    if generation == AccountCloudStore.shared.generation {
      SyncMenuSafePublisher.shared.service.refreshCloudServerIfStale(force: true)
    }
    switch error as? CloudServerClient.Failure {
    case .refused(_, let message), .server(_, .some(let message)):
      return .failure(CloudSponsoredSaveFailure(message: message))
    default:
      return .failure(CloudSponsoredSaveFailure(message: "\(Brand.name) couldn't save that. Try again."))
    }
  }
}

struct CloudSponsoredSaveFailure: Error {
  let message: String
}

// MARK: - The turn a card goes under (`sponsoredTurn.ts`)

/// A card is asked for only under a reply this recent: an old chat opened later gets none.
let cloudSponsoredTurnFreshSeconds: TimeInterval = 24 * 60 * 60

/// The chat's last turn when it finished well and nothing came after it.
struct CloudSponsoredTurn: Equatable {
  let turnId: String
  let finishedAt: Date?
  /// The person's request and the agent's reply, the only text an ad request sends.
  let messages: [CloudSponsoredMessage]

  func isFresh(now: Date = Date()) -> Bool {
    guard let finishedAt else { return false }
    return now.timeIntervalSince(finishedAt) < cloudSponsoredTurnFreshSeconds
  }
}

/// The variant of the card an agent's `cloud.recommend` posts (`SPONSORED_PICK_CARD_VARIANT`).
let cloudSponsoredPickVariant = "sponsored_pick"

/// The chat's last turn when it finished well (`done`, `completed`) and
/// nothing came after it: its id, when it ended, and its request and reply.
/// Nil while a turn runs, after a failed or stopped turn, when the person
/// already wrote again, or when the reply carries a Sponsored pick (one
/// Gravity card is enough). Mirrors `lastFinishedTurn`.
/// `pausedRecovery` (a DAEX Free Models chat): a turn the account server
/// refused because no ad showed for a long time (`free_models_no_cards`)
/// still gets its ad, under the person's request alone. That ad request is
/// what lets the models run again (the desktop's `lastFinishedTurn` does the same).
/// `historyBefore`: `events` is the newest window of a longer chat (a sleeping
/// computer's saved copy reads its newest part first; a long turn's tool output
/// fills the phone's window). A turn whose request lies before that window
/// still gets its card, under the agent's reply alone: the phone never reads
/// older history only to ask for an ad.
func cloudSponsoredLastFinishedTurn(_ events: [WorkChatEnvelope], pausedRecovery: Bool = false, historyBefore: Bool = false) -> CloudSponsoredTurn? {
  var doneIndex: Int?
  var doneTurnId = ""
  var refusedForAds = false
  scan: for index in events.indices.reversed() {
    switch events[index].event {
    case .userMessage:
      return nil
    case .done(let status, _, _, let turnId, _, _, _):
      if status != "completed" {
        guard pausedRecovery, cloudSponsoredTurnRefusedForAds(events, doneIndex: index, turnId: turnId) else { return nil }
        refusedForAds = true
      }
      doneIndex = index
      doneTurnId = turnId
      break scan
    default:
      continue
    }
  }
  guard let doneIndex, !doneTurnId.isEmpty else { return nil }
  var reply: [String] = []
  var request = ""
  var reachedRequest = false
  var index = doneIndex - 1
  back: while index >= 0 {
    switch events[index].event {
    case .userMessage(let text, _, _, _, _, _):
      request = text
      reachedRequest = true
      break back
    case .assistantText(let text, let turnId, _):
      let own = turnId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      if own.isEmpty || own == doneTurnId { reply.append(text) }
    case .adeCard(let card):
      if card.variant == cloudSponsoredPickVariant { return nil }
    default:
      break
    }
    index -= 1
  }
  let answer = cloudSponsoredTail(reply.reversed().joined())
  let asked = cloudSponsoredTail(request)
  let finishedAt = workActivityTimestamp(events[doneIndex].timestamp)
  // The request is older than the window this phone holds: the reply alone.
  if !reachedRequest, historyBefore, !answer.isEmpty {
    return CloudSponsoredTurn(turnId: doneTurnId, finishedAt: finishedAt, messages: [CloudSponsoredMessage(role: "assistant", content: answer)])
  }
  guard !asked.isEmpty, !answer.isEmpty || refusedForAds else { return nil }
  return CloudSponsoredTurn(
    turnId: doneTurnId,
    finishedAt: finishedAt,
    messages: answer.isEmpty
      ? [CloudSponsoredMessage(role: "user", content: asked)]
      : [CloudSponsoredMessage(role: "user", content: asked), CloudSponsoredMessage(role: "assistant", content: answer)]
  )
}

/// The turn ending at `doneIndex` failed with the account server's no-ads refusal (`free_models_no_cards`).
private func cloudSponsoredTurnRefusedForAds(_ events: [WorkChatEnvelope], doneIndex: Int, turnId: String) -> Bool {
  var index = doneIndex - 1
  while index >= 0 {
    switch events[index].event {
    case .userMessage:
      return false
    case .error(let message, let detail, _, let errorTurnId, _, _):
      let own = errorTurnId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      if own.isEmpty || turnId.isEmpty || own == turnId {
        let text = [message, detail ?? ""].joined(separator: " ")
        if text.contains("free_models_no_cards") || text.range(of: "Free Models are paid for by the", options: .caseInsensitive) != nil {
          return true
        }
      }
    default:
      break
    }
    index -= 1
  }
  return false
}

/// The end of a message within the server's limit, counted as it counts
/// (UTF-16 units, like the desktop's string length), never splitting a character.
private func cloudSponsoredTail(_ text: String) -> String {
  let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
  guard trimmed.utf16.count > cloudSponsoredMessageMaxChars else { return trimmed }
  var units = 0
  var start = trimmed.endIndex
  while start > trimmed.startIndex {
    let previous = trimmed.index(before: start)
    let width = trimmed[previous...].prefix(1).utf16.count
    if units + width > cloudSponsoredMessageMaxChars { break }
    units += width
    start = previous
  }
  return String(trimmed[start...])
}

// MARK: - This app run's sponsored state

/// What this app run knows about sponsored cards: one ask per chat turn, the
/// ads it answered, the cards the person hid, the one place on screen, and
/// when each computer was last said to be watched. Nothing here is the
/// truth about the account; that is `CloudPhoneAccount.sponsored`.
@MainActor
final class CloudSponsoredStore: ObservableObject {
  static let shared = CloudSponsoredStore()

  /// The app is in front (`UIApplication` active): nothing is asked or counted otherwise.
  @Published private(set) var appActive: Bool
  /// The chat whose card is on screen now: at most one in the whole app
  /// (Gravity's rule, and ours). Nil: no sponsored card shows.
  @Published private(set) var holder: String?
  /// Cards answered this run, by `chatId:turnId`.
  @Published private(set) var ads: [String: CloudSponsoredAd] = [:]
  /// The format each turn's card was asked in: a card shows only in that
  /// format, since its placement (and the inline length limit) came with it.
  @Published private(set) var askedFormats: [String: CloudSponsoredFormat] = [:]
  /// Turns whose card the person hid this run.
  @Published private(set) var hiddenTurns: Set<String> = []
  /// Sponsored picks (`sponsored_pick` cards, by card id) folded with Not now this run.
  @Published private(set) var foldedPicks: Set<String> = []
  /// Replies that showed the notice that cards are on, by `chatId:turnId`:
  /// false while it shows, true once dismissed. That reply asks for no card:
  /// the notice holds its place.
  @Published private(set) var noticeTurns: [String: Bool] = [:]
  /// Pricing v3: this phone answered the ads notice; it hides at once, before the account is read again.
  @Published private(set) var adsNoticeAnswered = false

  func noteAdsNoticeAnswered() { adsNoticeAnswered = true }
  /// Pricing v3: the reply whose ad request went out while the notice was due
  /// (`Ads.noticeDue`). It shows the notice, also when that request failed;
  /// no later reply does. One per run.
  @Published private(set) var adsNoticeTurn: String?

  func noteAdsNoticeTurn(_ turnKey: String) {
    if adsNoticeTurn == nil { adsNoticeTurn = turnKey }
  }

  private static let answerLimit = 50
  private static let seenEvery: TimeInterval = 4 * 60
  private var answers: [String: Task<CloudSponsoredAdAnswer, Never>] = [:]
  private var answerOrder: [String] = []
  private var retriedNotCloud: Set<String> = []
  private var viewedAds: Set<String> = []
  private var lastSeenAt: [String: Date] = [:]
  /// The tracking answer each computer's viewer row last got: a changed
  /// answer (tracking turned off in Settings) is said at once, not after the interval.
  private var lastSeenTracking: [String: String] = [:]
  /// The seen request in flight per computer: the next one waits for it, so
  /// an older answer can never land after a newer one.
  private var seenInFlight: [String: Task<Void, Never>] = [:]
  /// The account was read again after a look that may have ended a lapse (`smallNeedsLook`): once per lapse.
  private var lookRefreshed = false
  /// Account changes this run: an ask that spans one publishes nothing.
  private var resetCount = 0
  private var observers: [NSObjectProtocol] = []
  /// The notice's save in flight: shown in two places at once, it is saved once.
  private var noticeSaving = false
  /// No cookies, no cache, no redirects: a view link is one plain GET to
  /// Gravity's own host, and a redirect elsewhere is never followed.
  private lazy var viewSession: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = 10
    return URLSession(configuration: configuration, delegate: CloudSponsoredNoRedirects(), delegateQueue: nil)
  }()

  private init() {
    appActive = UIApplication.shared.applicationState == .active
    let center = NotificationCenter.default
    observers = [
      center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
        MainActor.assumeIsolated { CloudSponsoredStore.shared.setAppActive(true) }
      },
      center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { _ in
        MainActor.assumeIsolated { CloudSponsoredStore.shared.setAppActive(false) }
      },
    ]
  }

  private func setAppActive(_ active: Bool) {
    if appActive != active { appActive = active }
  }

  static func turnKey(chatId: String, turnId: String) -> String { "\(chatId):\(turnId)" }

  /// Asks the account server once per turn per run; a second ask answers the first's.
  func askAd(turnKey: String, ask: @escaping @MainActor () async -> CloudSponsoredAdAnswer) async -> CloudSponsoredAdAnswer {
    let task: Task<CloudSponsoredAdAnswer, Never>
    if let known = answers[turnKey] {
      task = known
    } else {
      task = Task { @MainActor in await ask() }
      answers[turnKey] = task
      answerOrder.append(turnKey)
      if answerOrder.count > Self.answerLimit {
        let oldest = answerOrder.removeFirst()
        answers[oldest] = nil
        askedFormats[oldest] = nil
      }
    }
    let resets = resetCount
    let answer = await task.value
    // Another account signed in while this ask ran: its card is not theirs.
    guard resets == resetCount else { return .unavailable }
    if let ad = answer.shownAd, ads[turnKey] != ad { ads[turnKey] = ad }
    // A failed ask (Gravity down, offline) is not the turn's answer: the
    // server freed the turn, so the next look asks again.
    if answer.reason == "unavailable", answers[turnKey] == task { forgetAnswer(turnKey: turnKey) }
    return answer
  }

  /// A chat's first reply can be asked about before its computer saved the
  /// chat's copy (`not_cloud`): one more ask a little later, never more.
  /// True the first time for a turn; the answer is then forgotten.
  func takeNotCloudRetry(turnKey: String) -> Bool {
    guard retriedNotCloud.insert(turnKey).inserted else { return false }
    return true
  }

  /// The format a turn's first ask uses; a later ask for that turn keeps it.
  func noteAsked(turnKey: String, format: CloudSponsoredFormat) {
    if askedFormats[turnKey] == nil { askedFormats[turnKey] = format }
  }

  /// Whether this turn's card may draw in `format`: asked in it, or never asked here (a fixture).
  func shows(turnKey: String, in format: CloudSponsoredFormat) -> Bool {
    (askedFormats[turnKey] ?? format) == format
  }

  func forgetAnswer(turnKey: String) {
    answers[turnKey] = nil
    answerOrder.removeAll { $0 == turnKey }
  }

  /// The person hid this reply's card. The server counts it once per reply,
  /// under the format it was asked in, for the formats' A/B test.
  func hide(chatId: String, turnId: String) {
    let key = Self.turnKey(chatId: chatId, turnId: turnId)
    guard !hiddenTurns.contains(key) else { return }
    hiddenTurns.insert(key)
    // The card goes at once; the report is retried a few times (the server counts a reply once).
    Task {
      for delay in [0, 5, 30] as [UInt64] {
        if delay > 0 { try? await Task.sleep(nanoseconds: delay * 1_000_000_000) }
        guard let client = await SyncMenuSafePublisher.shared.service.cloudServerClient() else { continue }
        do {
          try await client.sponsoredHide(chatId: chatId, turnId: turnId)
          return
        } catch {
          cloudSponsoredLog.notice("sponsored hide report failed error=\(CrashReporting.redactedErrorDescription(error), privacy: .public)")
        }
      }
    }
  }

  /// The notice that cards are on shows under this reply.
  func showNotice(turnKey: String) {
    guard noticeTurns[turnKey] == nil else { return }
    // Shown only until the save makes it a yes: a reply or two a run, never many.
    noticeTurns[turnKey] = false
  }

  func dismissNotice(turnKey: String) {
    noticeTurns[turnKey] = true
  }

  /// The notice was on screen (a chat or Settings): saved once as the
  /// account's yes, so cards and free Small follow on every device. Not
  /// saved (offline, the person is now where cards don't start on): the
  /// account is read again, and the next reply tells or asks again.
  func noteNoticeShown() {
    guard !noticeSaving else { return }
    noticeSaving = true
    Task { @MainActor in
      if case .failure = await cloudSaveSponsoredConsent(CloudSponsoredState.notice) {
        SyncMenuSafePublisher.shared.service.refreshCloudServerIfStale(force: true)
      }
      CloudSponsoredStore.shared.noticeSaving = false
    }
  }

  func setPickFolded(_ cardId: String, _ folded: Bool) {
    if folded { foldedPicks.insert(cardId) } else { foldedPicks.remove(cardId) }
  }

  /// Takes the one place for `slotId`; false while another chat holds it.
  @discardableResult
  func hold(_ slotId: String) -> Bool {
    if holder == slotId { return true }
    guard holder == nil else { return false }
    holder = slotId
    return true
  }

  func release(_ slotId: String) {
    if holder == slotId { holder = nil }
  }

  /// The place id of a chat's card drawn away from its slot (the dock above
  /// the prompt box, the end of the reply). A chat's slot and its card are
  /// one unit: the slot still asks while its own card holds the place.
  static func placeId(sessionId: String, format: CloudSponsoredFormat) -> String {
    format == .belowReply ? sessionId : "\(sessionId)#\(format.rawValue)"
  }

  /// The one place is free for this chat: nobody holds it, or one of the chat's own cards does.
  func placeFree(forChat sessionId: String) -> Bool {
    guard let holder else { return true }
    return holder == sessionId || holder.hasPrefix("\(sessionId)#")
  }

  /// Gravity's view link and its `ev=measured` link, once per card per run,
  /// only on Gravity's own host, as Gravity's own renderer sends them once
  /// half the card is on screen. Not delivered (offline, Gravity down): the
  /// next time half the card is on screen sends it again. Only for ADE's own
  /// card: Gravity's renderer sends a Gravity-drawn card's links itself
  /// (`WorkSponsoredGravityCard`).
  func noteViewed(_ ad: CloudSponsoredAd) {
    sendViewLink(for: ad, ev: nil)
    sendViewLink(for: ad, ev: "measured")
  }

  /// Gravity's `ev=viewable` link: half of ADE's own card stayed on screen,
  /// with the app active, for a full second (`viewableAfter`).
  func noteViewable(_ ad: CloudSponsoredAd) {
    sendViewLink(for: ad, ev: "viewable")
  }

  /// Gravity's viewability rule: half of the card on screen for a full second.
  static let viewableAfter: Duration = .seconds(1)

  private func sendViewLink(for ad: CloudSponsoredAd, ev: String?) {
    guard appActive, ad.gravity == nil, var url = cloudGravityURL(ad.impUrl) else { return }
    if let ev {
      // Named as ADE's own renderer, as Gravity's renderers name theirs.
      url.append(queryItems: [URLQueryItem(name: "ev", value: ev), URLQueryItem(name: "sdk", value: "ade-ios"), URLQueryItem(name: "sv", value: "1")])
    }
    let key = ev.map { "\(ad.id) \($0)" } ?? ad.id
    guard viewedAds.insert(key).inserted else { return }
    var request = URLRequest(url: url)
    request.httpMethod = "GET"
    let session = viewSession
    Task { @MainActor in
      do {
        let (_, response) = try await session.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        // Delivered, or refused for good (a 4xx other than "too many"): never sent twice.
        if status > 0 && status < 500 && status != 429 { return }
        cloudSponsoredLog.notice("sponsored view not delivered status=\(status, privacy: .public)")
      } catch {
        cloudSponsoredLog.notice("sponsored view not delivered error=\(CrashReporting.redactedErrorDescription(error), privacy: .public)")
      }
      CloudSponsoredStore.shared.viewedAds.remove(key)
    }
  }

  /// Someone is watching this computer's chat or terminal: the Index may
  /// answer its agents. At most once per computer every few minutes, but at
  /// once when the tracking answer changed: the server picks what Gravity
  /// gets from the latest one, so a "no" must not wait out the interval.
  func noteSeen(instanceId: String) async {
    guard appActive else { return }
    let now = Date()
    let tracking = CloudSponsoredTracking.status
    if let last = lastSeenAt[instanceId], now.timeIntervalSince(last) < Self.seenEvery, lastSeenTracking[instanceId] == tracking { return }
    lastSeenAt[instanceId] = now
    let previous = seenInFlight[instanceId]
    let send = Task { @MainActor [self] in
      await previous?.value
      await sendSeen(instanceId: instanceId, at: now)
    }
    seenInFlight[instanceId] = send
    await send.value
    if seenInFlight[instanceId] == send { seenInFlight[instanceId] = nil }
  }

  private func sendSeen(instanceId: String, at now: Date) async {
    guard let client = await SyncMenuSafePublisher.shared.service.cloudServerClient() else {
      lastSeenAt[instanceId] = nil
      lastSeenTracking[instanceId] = nil
      return
    }
    // The answer as sent, read after any earlier report finished: the next
    // look compares against what the server actually got.
    let device = CloudSponsoredDevice.current
    lastSeenTracking[instanceId] = device.tracking
    do {
      try await client.sponsoredSeen(instanceId: instanceId, device: device)
      // A yes whose US looks lapsed: this look may make Small free again, so the account is read once after it.
      if AccountCloudStore.shared.account?.sponsored?.smallNeedsLook == true {
        if !lookRefreshed {
          lookRefreshed = true
          Task { @MainActor [weak self] in
            // A read already out may predate the look: it ends first, then the account is read.
            await SyncMenuSafePublisher.shared.service.refreshCloudServerInstances()
            // That read failed (the lapse still shows): the next look reads again.
            if AccountCloudStore.shared.account?.sponsored?.smallNeedsLook == true { self?.lookRefreshed = false }
          }
        }
      } else {
        lookRefreshed = false
      }
    } catch {
      // Not said: the next look tries again instead of waiting out the interval.
      if lastSeenAt[instanceId] == now {
        lastSeenAt[instanceId] = nil
        lastSeenTracking[instanceId] = nil
      }
      cloudSponsoredLog.notice("sponsored seen failed error=\(CrashReporting.redactedErrorDescription(error), privacy: .public)")
    }
  }

  /// Someone is watching this ADE Free Models chat: the model runs only while
  /// they do. Same pacing as `noteSeen`, keyed by the chat. The key never
  /// meets a computer's id, so the two share the bookkeeping.
  func noteFreeModelsSeen(chatId: String) async {
    guard appActive else { return }
    let key = "free:\(chatId)"
    let now = Date()
    let tracking = CloudSponsoredTracking.status
    if let last = lastSeenAt[key], now.timeIntervalSince(last) < Self.seenEvery, lastSeenTracking[key] == tracking { return }
    lastSeenAt[key] = now
    let previous = seenInFlight[key]
    let send = Task { @MainActor [self] in
      await previous?.value
      await sendFreeModelsSeen(chatId: chatId, key: key, at: now)
    }
    seenInFlight[key] = send
    await send.value
    if seenInFlight[key] == send { seenInFlight[key] = nil }
  }

  private func sendFreeModelsSeen(chatId: String, key: String, at now: Date) async {
    guard let client = await SyncMenuSafePublisher.shared.service.cloudServerClient() else {
      lastSeenAt[key] = nil
      lastSeenTracking[key] = nil
      return
    }
    // These models need the hashed email the tracking answer allows on the iPhone, before
    // the first reply: ask Apple's question here once, not only at the first ad.
    _ = await CloudSponsoredTracking.askOnce()
    let device = CloudSponsoredDevice.current
    lastSeenTracking[key] = device.tracking
    do {
      try await client.freeModelsSeen(chatId: chatId, device: device)
    } catch {
      // Not said: the next look tries again instead of waiting out the interval.
      if lastSeenAt[key] == now {
        lastSeenAt[key] = nil
        lastSeenTracking[key] = nil
      }
      cloudSponsoredLog.notice("free models seen failed error=\(CrashReporting.redactedErrorDescription(error), privacy: .public)")
    }
  }

  static var seenInterval: TimeInterval { seenEvery }

  /// Another account signed in: nothing of the last one's cards stays.
  /// The person said no: the next yes reports their presence at once.
  func forgetSeen() {
    lastSeenAt = [:]
    lastSeenTracking = [:]
    lookRefreshed = false
  }

  func reset() {
    resetCount &+= 1
    for task in answers.values { task.cancel() }
    answers = [:]
    answerOrder = []
    retriedNotCloud = []
    ads = [:]
    askedFormats = [:]
    hiddenTurns = []
    foldedPicks = []
    noticeTurns = [:]
    adsNoticeAnswered = false
    adsNoticeTurn = nil
    holder = nil
    lastSeenAt = [:]
    lastSeenTracking = [:]
    seenInFlight = [:]
  }

  #if DEBUG
  /// Fixture screens only: a card for a turn, with no account server.
  func seedPreview(turnKey: String, ad: CloudSponsoredAd) {
    ads[turnKey] = ad
    answers[turnKey] = Task { CloudSponsoredAdAnswer(ad: ad, reason: nil) }
  }
  #endif
}

/// Refuses every redirect: the view link's GET ends at Gravity's own host.
private final class CloudSponsoredNoRedirects: NSObject, URLSessionTaskDelegate, Sendable {
  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping @Sendable (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}
