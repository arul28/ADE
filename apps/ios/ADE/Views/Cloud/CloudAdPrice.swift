import Foundation

// Pricing v3: the ad price (`CloudAccountState.pricing`, `adPrice.ts` on the
// account server). The server decides every price, the discount and who sees
// ads; this file only reads its answer and says it in the words every DAEX
// surface uses (docs/features/ade-cloud/README.md, "The ad price"). Nothing
// here computes a price.

/// The header the phone sends on every account-server call to say it knows
/// Pricing v3 (`CLOUD_PRICING_HEADER`, `CLOUD_PRICING_VERSION`). Without it,
/// the server leaves `pricing` out (and `sponsored` on a paid plan), so an
/// older build shows today's product.
let cloudPricingHeader = "X-ADE-Pricing"
let cloudPricingVersion = "3"

/// `CloudAccountState.pricing`: sent only while Pricing v3 reaches the
/// account. Absent: every screen is today's.
struct CloudPricingState: Decodable, Equatable {
  /// `CloudAdsState`: the account's ads, for this request's country.
  struct Ads: Decodable, Equatable {
    /// This request's country has ads. False: one price, nothing about ads.
    let available: Bool
    /// Ads are on now: a yes that holds here and the notice seen (on Free, a
    /// yes given before Pricing v3 counts as seen; `noticeSeen` stays false).
    /// Where ads start on, also no answer yet: on before the notice is answered.
    let on: Bool
    /// This region starts with ads on: the notice tells, it does not ask.
    let startsOn: Bool
    /// The account saw the notice (one answer on every device).
    let noticeSeen: Bool
    /// Where ads start on, with no answer and no reply that delivered the
    /// notice yet: the next finished reply's ad request delivers it (no ad,
    /// the reply's proof counted), and ads show from the reply after. Nil
    /// from an older server.
    let noticeDue: Bool?
    let discountPct: Int
    let windowMinutes: Int

    init(available: Bool, on: Bool, startsOn: Bool, noticeSeen: Bool, noticeDue: Bool? = nil, discountPct: Int, windowMinutes: Int) {
      self.available = available
      self.on = on
      self.startsOn = startsOn
      self.noticeSeen = noticeSeen
      self.noticeDue = noticeDue
      self.discountPct = discountPct
      self.windowMinutes = windowMinutes
    }

    private enum CodingKeys: String, CodingKey { case available, on, startsOn, noticeSeen, noticeDue, discountPct, windowMinutes }

    init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      available = c.lenient(Bool.self, forKey: .available) ?? false
      on = c.lenient(Bool.self, forKey: .on) ?? false
      startsOn = c.lenient(Bool.self, forKey: .startsOn) ?? false
      noticeSeen = c.lenient(Bool.self, forKey: .noticeSeen) ?? false
      noticeDue = c.lenient(Bool.self, forKey: .noticeDue)
      discountPct = max(0, c.lenient(Int.self, forKey: .discountPct) ?? 0)
      windowMinutes = max(0, c.lenient(Int.self, forKey: .windowMinutes) ?? 0)
    }

    /// Where ads start on and nobody answered, the server delivers the notice
    /// with one reply's ad request (`noticeDue` present). An older server
    /// leaves the field out.
    var serverDeliversNotice: Bool { startsOn && !noticeSeen && noticeDue != nil }

    /// A finished reply asks for its ad: after an answer, while ads are on;
    /// where the server delivers the notice, while ads are on or the notice is
    /// due (that request delivers it and keeps the price with ads). Ask-first
    /// places and older servers ask nothing before the answer.
    var replyAsks: Bool {
      guard available else { return false }
      return noticeSeen ? on : serverDeliversNotice && (on || noticeDue == true)
    }

    /// The words may say ads are on: after an answer, or where the server
    /// delivers the notice, only while `on` (past the first day with the
    /// notice still due it is false); an older server, where ads start on.
    var saysOn: Bool { noticeSeen || noticeDue != nil ? on : startsOn }

    /// The notice a reply shows before any ad: true for the starts-on notice,
    /// false for the ask-first question, nil for none. Where the server
    /// delivers it, only the reply whose request went out while it was due
    /// (`deliveryTurn`), whatever that request's answer.
    func replyNotice(turnKey: String, deliveryTurn: String?, answeredHere: Bool) -> Bool? {
      guard !noticeSeen, !answeredHere else { return nil }
      guard serverDeliversNotice else { return startsOn }
      return deliveryTurn == turnKey ? true : nil
    }
  }

  /// `CloudPrice` (with `instanceId` for a computer, `phoneId` for the iPhone):
  /// what one of them costs now.
  struct Price: Decodable, Equatable {
    /// `ad` or `full`; an unknown value reads as full.
    let now: String
    /// Why it has the full price (`CloudFullPriceReason`); nil with the ad price.
    let reason: String?
    /// The rate it uses now, in thousandths (an hour; a minute for the iPhone).
    let rateMilli: Int
    /// The other price, for "8 with ads" beside "10".
    let otherRateMilli: Int
    let instanceId: String?
    let phoneId: String?
    /// With the ad price: when its ad time ends (ms), as the server counts it; nil when it didn't say.
    let adUntil: Double?

    init(now: String, reason: String?, rateMilli: Int, otherRateMilli: Int, instanceId: String? = nil, phoneId: String? = nil, adUntil: Double? = nil) {
      self.now = now
      self.reason = reason
      self.rateMilli = rateMilli
      self.otherRateMilli = otherRateMilli
      self.instanceId = instanceId
      self.phoneId = phoneId
      self.adUntil = adUntil
    }

    private enum CodingKeys: String, CodingKey { case now, reason, rateMilli, otherRateMilli, instanceId, phoneId, adUntil }

    init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      now = c.lenient(String.self, forKey: .now) == "ad" ? "ad" : "full"
      reason = c.lenient(String.self, forKey: .reason)
      rateMilli = max(0, try c.decode(Int.self, forKey: .rateMilli))
      otherRateMilli = max(0, c.lenient(Int.self, forKey: .otherRateMilli) ?? rateMilli)
      instanceId = c.lenient(String.self, forKey: .instanceId)
      phoneId = c.lenient(String.self, forKey: .phoneId)
      adUntil = c.lenient(Double.self, forKey: .adUntil).flatMap { $0.isFinite ? $0 : nil }
    }

    var isAd: Bool { now == "ad" }
  }

  let creditScale: Int
  let ads: Ads
  let computers: [Price]
  let phone: Price?

  init(creditScale: Int, ads: Ads, computers: [Price] = [], phone: Price? = nil) {
    self.creditScale = creditScale
    self.ads = ads
    self.computers = computers
    self.phone = phone
  }

  private enum CodingKeys: String, CodingKey { case creditScale, ads, computers, phone }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    // A scale of 0 or less is no scale: read as 1 (the old unit) rather than show zeros.
    let scale = c.lenient(Int.self, forKey: .creditScale) ?? 1
    creditScale = scale > 0 ? scale : 1
    ads = try c.decode(Ads.self, forKey: .ads)
    // One malformed row drops only itself, never the other computers' prices.
    computers = (c.lenient([ChatLaunchLossy<Price>].self, forKey: .computers) ?? []).compactMap(\.value).filter { $0.instanceId != nil }
    phone = c.lenient(Price.self, forKey: .phone)
  }

  /// What this computer costs now; nil when the server sent no row for it.
  func computer(_ instanceId: String?) -> Price? {
    guard let instanceId else { return nil }
    return computers.first { $0.instanceId == instanceId }
  }

  /// Two prices show: ads exist here and the discount is above 0.
  var showsTwoPrices: Bool { ads.available && ads.discountPct > 0 }
}

/// The account's Pricing v3 state, from the phone's own account read only: it
/// carries the phone's header and this phone's country (ads exist where the
/// request comes from). A machine's copy of the account (the cloud pane's
/// `cloud.list`) was read from that machine's country, so it is never used.
@MainActor func cloudPricing() -> CloudPricingState? {
  AccountCloudStore.shared.account?.pricing
}

/// What a size, a Mac or the iPhone costs, in thousandths of a credit unit
/// per its unit: the full price and the price with ads (the full one again
/// with no ad price). Exact: a Mac's rate a minute can be a fraction.
struct CloudRatePair: Equatable {
  let fullMilli: Double
  let adMilli: Double

  init(fullMilli: Double, adMilli: Double?) {
    self.fullMilli = max(0, fullMilli)
    self.adMilli = max(0, adMilli ?? fullMilli)
  }

  init(fullMilli: Int, adMilli: Int?) {
    self.init(fullMilli: Double(fullMilli), adMilli: adMilli.map(Double.init))
  }
}

/// The unit of a rate: computers by the hour, the iPhone and the Mac by the minute.
enum CloudRateUnit {
  case hour, minute

  var long: String { self == .hour ? "an hour" : "a minute" }
  var short: String { self == .hour ? "/h" : "/min" }
}

/// A server price row (`CloudPricingState.Price`) as it shows: both rates
/// exact, in thousandths per its unit. A computer's row comes an hour; a
/// Mac's comes an hour too (its minute rate x 60) and reads a minute, the
/// phone's one per-minute conversion; the iPhone's row comes a minute.
struct CloudShownPrice: Equatable {
  let isAd: Bool
  let reason: String?
  let adUntil: Double?
  let unit: CloudRateUnit
  /// The rate paid now, and the other one.
  let nowMilli: Double
  let otherMilli: Double

  init(computer row: CloudPricingState.Price, mac: Bool) {
    self.init(row, unit: mac ? .minute : .hour, per: mac ? 60 : 1)
  }

  init(phone row: CloudPricingState.Price) {
    self.init(row, unit: .minute, per: 1)
  }

  private init(_ row: CloudPricingState.Price, unit: CloudRateUnit, per: Double) {
    isAd = row.isAd
    reason = row.reason
    adUntil = row.adUntil
    self.unit = unit
    nowMilli = Double(row.rateMilli) / per
    otherMilli = Double(row.otherRateMilli) / per
  }

  /// Its two prices as a pair.
  var pair: CloudRatePair {
    isAd ? CloudRatePair(fullMilli: otherMilli, adMilli: nowMilli) : CloudRatePair(fullMilli: nowMilli, adMilli: otherMilli)
  }

  /// One price: nothing about ads to say.
  var onePrice: Bool { nowMilli == otherMilli }
}

/// Every Pricing v3 word on the phone. Built from the account's
/// `pricing`; nil wherever `pricing` is absent, so a caller shows today's words.
struct CloudAdPriceWords: Equatable {
  let pricing: CloudPricingState
  /// The account is on the Free plan (the notice and the switch say Small is free).
  let freePlan: Bool

  init(pricing: CloudPricingState, freePlan: Bool) {
    self.pricing = pricing
    self.freePlan = freePlan
  }

  /// The words for this account, or nil without `pricing` (`cloudPricing`).
  @MainActor init?(_ account: CloudPhoneAccount?) {
    guard let pricing = cloudPricing() else { return nil }
    let plan = AccountCloudStore.shared.account?.currentPlanId ?? account?.currentPlanId
    self.init(pricing: pricing, freePlan: plan == "free")
  }

  private var ads: CloudPricingState.Ads { pricing.ads }
  private var pct: Int { ads.discountPct }
  private var cloud: String { Brand.cloudName }

  // MARK: Numbers

  /// A rate's shown number at the server's scale: "8", "2.5", "0.83",
  /// "1,200". Rounded to the nearest hundredth, as desktop
  /// (`cloudRateNumber`): not down like a balance, so 8.333 shows "8.33".
  /// Every price on the phone shows its number here.
  func number(_ milli: Double) -> String {
    let shown = ((max(0, milli) / 1000 * Double(pricing.creditScale)) * 100).rounded() / 100
    return shown.formatted(.number.precision(.fractionLength(0...2)).locale(Locale(identifier: "en_US")))
  }

  /// "8 credits", "1 credit".
  func credits(_ milli: Double) -> String {
    let shown = number(milli)
    return "\(shown) \(shown == "1" ? "credit" : "credits")"
  }

  private func per(_ milli: Double, _ unit: CloudRateUnit) -> String {
    "\(credits(milli)) \(unit.long)"
  }

  // MARK: Prices (every place that shows one)

  /// A size's, a Mac's or the iPhone's price with the account's ads switch,
  /// the other price beside it where ads exist and the two differ (desktop's
  /// `cloudRateText`): "8 credits an hour with ads · 10 with no ads", "10
  /// credits an hour · 8 with ads", "10 credits an hour", "Free", "Free with
  /// ads · 5 credits an hour with no ads".
  func rate(_ pair: CloudRatePair, unit: CloudRateUnit = .hour) -> String {
    twoPrices(pair, unit, adFirst: ads.on)
  }

  /// The compact form for a narrow place: "8/h with ads", "10/h", "Free", "4/min with ads".
  func compactRate(_ pair: CloudRatePair, unit: CloudRateUnit = .hour) -> String {
    compact(pair, unit, withAds: ads.on)
  }

  /// `adFirst`: the price with ads leads (the switch is on, or the computer pays it now).
  private func twoPrices(_ pair: CloudRatePair, _ unit: CloudRateUnit, adFirst: Bool) -> String {
    let full = pair.fullMilli, ad = pair.adMilli
    let single = full == 0 ? "Free" : per(full, unit)
    guard ads.available, ad != full else { return single }
    if adFirst {
      return ad == 0 ? "Free with ads · \(single) with no ads" : "\(per(ad, unit)) with ads · \(number(full)) with no ads"
    }
    return "\(single) · \(ad == 0 ? "Free" : number(ad)) with ads"
  }

  private func compact(_ pair: CloudRatePair, _ unit: CloudRateUnit, withAds leadsAd: Bool) -> String {
    let withAds = ads.available && pair.adMilli != pair.fullMilli && leadsAd
    let value = withAds ? pair.adMilli : pair.fullMilli
    if value == 0 { return withAds ? "Free with ads" : "Free" }
    return "\(number(value))\(unit.short)\(withAds ? " with ads" : "")"
  }

  // MARK: What a computer (or the iPhone) costs now

  /// Line 1 of a computer's price, from the server's row: the price it pays
  /// now first (desktop's `cloudPriceNowText`).
  func priceNow(_ price: CloudShownPrice) -> String {
    twoPrices(price.pair, price.unit, adFirst: price.isAd)
  }

  /// The compact form of what it costs now: "8/h with ads", "10/h".
  func compactPriceNow(_ price: CloudShownPrice) -> String {
    compact(price.pair, price.unit, withAds: price.isAd)
  }

  /// Only the price paid now: "4 credits a minute", "8 credits an hour",
  /// "Free" (desktop's `cloudPriceNowRate`, the lane menu's first line).
  func rateNow(_ price: CloudShownPrice) -> String {
    price.nowMilli <= 0 ? "Free" : per(price.nowMilli, price.unit)
  }

  /// The other price beside `rateNow`, as the desktop lane menu says it: a
  /// bare number when the price now carries the unit, the whole rate when
  /// the price now is Free. Nil with one price.
  func otherPrice(_ price: CloudShownPrice) -> String? {
    guard ads.available, !price.onePrice else { return nil }
    let other = price.otherMilli <= 0 ? "Free" : price.nowMilli <= 0 ? per(price.otherMilli, price.unit) : number(price.otherMilli)
    return "\(other) \(price.isAd ? "with no ads" : "with ads")"
  }

  /// Line 2: why its price is not the one the switch suggests: the full
  /// price while ads are on, or the ad price while ads are off. Nil otherwise.
  func reasonLine(_ price: CloudShownPrice) -> String? {
    // Two equal rates (a paid plan's Small, an iPhone started before Pricing v3): one price, no reason.
    guard ads.available, !price.onePrice else { return nil }
    // Ads off, yet the ad price: an ad window still open (another place or
    // app, a Free Models chat, an older app's Small) really charges it.
    guard ads.on else { return price.isAd ? Self.adTimeLine : nil }
    guard !price.isAd else { return nil }
    switch price.reason {
    case "ads_off", "no_ads_here": return nil
    case "cli_session": return "Full price: a CLI session runs here"
    case "automation": return "Full price: an automation runs here"
    case "outside_agent": return "Full price: an outside agent works here"
    case "not_in_use":
      guard let span = cloudAdWindowPhrase(ads.windowMinutes) else { return "Full price: no chat in use lately" }
      return "Full price: no chat in use \(span)"
    case "unverified": return "Full price: ads cannot show on this connection"
    default: return "Full price"
    }
  }

  /// `reasonLine` for the iPhone (desktop `cloudPhoneFullPriceReasonLine`).
  /// The phone has the price with ads only while a message or a finished
  /// reply in the chat that drives it is recent, so "not in use" says that: a
  /// chat can drive the phone all through a long turn and still bring no proof.
  func phoneReasonLine(_ price: CloudShownPrice) -> String? {
    let line = reasonLine(price)
    // Ads off, yet the ad price: the phone's own words, not "This computer".
    if line == Self.adTimeLine { return Self.phoneAdTimeLine }
    guard line != nil, price.reason == "not_in_use" else { return line }
    // What brings the price with ads back, never a claim about the past.
    return "Full price until the next message or reply in its chat"
  }

  /// The reason short enough for a row beside a compact price: "CLI session".
  func shortReason(_ price: CloudShownPrice) -> String? {
    guard reasonLine(price) != nil else { return nil }
    if !ads.on { return "until ad time ends" }
    switch price.reason {
    case "cli_session": return "CLI session"
    case "automation": return "automation"
    case "outside_agent": return "outside agent"
    case "not_in_use": return "no chat in use"
    default: return "full price"
    }
  }

  /// Why a computer has the price it has now, in one sentence, from the
  /// server's fields only (`now`, `reason`, `adUntil`): desktop's
  /// `cloudPriceWhyLine`. The price with ads says until when; the full price
  /// says the server's reason, ads off included. Nil where there are no ads
  /// or one price. `timeText` words a time ("3:40 PM"). `inChat`: the
  /// sheet sits in a chat, so a computer at the full price for want of use
  /// says the next message brings the price with ads; a CLI session keeps the
  /// no-chat sentence.
  func whyLine(_ price: CloudShownPrice, timeText: (Double) -> String, inChat: Bool = false) -> String? {
    guard ads.available, !price.onePrice else { return nil }
    if price.isAd {
      let until = price.adUntil.map(timeText)
      if !ads.on { return until.map { "Price with ads until \($0)." } ?? Self.adTimeLine }
      return until.map { "Price with ads until \($0), or later while you keep chatting." } ?? "Price with ads."
    }
    switch price.reason {
    case "ads_off": return "Full price: ads are off in Settings."
    case "no_ads_here": return nil
    case "not_in_use":
      if inChat && ads.on { return nextMessageLine(price) }
      return cloudAdWindowPhrase(ads.windowMinutes).map { "Full price: no chat used it \($0)." } ?? "Full price: no chat used it lately."
    case "cli_session": return "Full price: a CLI session runs here."
    case "automation": return "Full price: an automation runs here."
    case "outside_agent": return "Full price: an outside agent works here."
    case "unverified": return "Full price: ads cannot show on this connection."
    default: return "Full price."
    }
  }

  /// In a chat, a computer at the full price because no chat used it: the
  /// next message brings the price with ads (desktop's `cloudPriceWhyLine` with `chat`).
  private func nextMessageLine(_ price: CloudShownPrice) -> String {
    "Full price until your next message. Then \(price.otherMilli <= 0 ? "free" : per(price.otherMilli, price.unit)) with ads."
  }

  // MARK: The notice and the switch

  /// The sentence of the notice and the switch, by plan, region and discount.
  /// `on`: the "ads start on" sentence (the switch on, the starts-on notice);
  /// else the "asked first" one (the switch off, the question).
  func offer(on: Bool) -> String {
    switch (freePlan, pct > 0, on) {
    case (false, true, true): return "Ads are on, so \(cloud) costs \(pct)% less."
    case (false, true, false): return "Turn on ads to pay \(pct)% less."
    case (true, true, true): return "Ads are on: Small computers are free, and bigger ones cost \(pct)% less."
    case (true, true, false): return "Turn on ads: Small computers are free, and bigger ones cost \(pct)% less."
    case (false, false, true): return "Ads are on in your \(cloud) chats."
    case (false, false, false): return "Turn on ads in your \(cloud) chats?"
    case (true, false, true): return "Ads are on, so Small computers are free."
    case (true, false, false): return "Turn on ads, so Small computers are free."
    }
  }

  /// The notice's title and its first answer: "on" words only while the
  /// words may say so (`Ads.saysOn`), else the offer and "Turn on ads".
  var noticeTitle: String { offer(on: ads.saysOn) }
  var noticeKeep: String { ads.saysOn ? Self.keepAds : Self.turnOnAds }

  /// Why a computer has the ad price while the account's ads are off (the
  /// desktop's line): it names no cause, as several open an ad window.
  static let adTimeLine = "This computer keeps the price with ads until its current ad time ends."
  /// `adTimeLine` for the cloud iPhone (desktop `CLOUD_PHONE_AD_TIME_HOLDS_LINE`).
  static let phoneAdTimeLine = "The phone keeps the price with ads until its current ad time ends."
  /// The notice and the question say, in plain words, that ads turn off any time (the desktop's line).
  static let noticeFineLine = "One ad under a finished reply. You can turn ads off any time in Settings\u{00A0}›\u{00A0}\(Brand.cloudName)."
  /// The data line (today's consent facts). The phone sends the hashed email
  /// only with App Tracking Transparency allowed (`CloudSponsoredTracking`).
  static let dataLine = "To pick an ad, \(Brand.name) sends Gravity, our ad partner, your last message and the reply (or the agent's search), your IP address, your device type and a hashed copy of your account email. Ads are for people 18 or older."
  static let switchLabel = "Ads"
  static let switchNote = "Ads show under replies in chats that use \(Brand.cloudName). Starting or waking a computer yourself counts as use, so it gets the price with ads from its first minute. CLI sessions, automations and work an outside agent starts always use the full price."
  static let keepAds = "Keep ads"
  static let turnOffAds = "Turn off ads"
  static let turnOnAds = "Turn on ads"
  static let noThanks = "No thanks"
  static let confirmTitle = "Turn on ads?"
  static let keepAdsOff = "Keep ads off"

  // MARK: CLI sessions and automations

  /// The CLI start notice's title, while ads are on; nil otherwise.
  var cliStartNotice: String? {
    guard ads.available, ads.on else { return nil }
    if pct == 0 { return freePlan ? "CLI sessions use the full price. Small computers are free only in chats with ads." : nil }
    return "CLI sessions use the full price. Chats cost \(pct)% less with ads."
  }
  static let openAsChat = "Open as a chat"
  static let startCli = "Start CLI"

  /// The automation form's line, while ads are on; nil otherwise.
  var automationNotice: String? {
    guard ads.available, ads.on else { return nil }
    if pct == 0 { return freePlan ? "Automations use the full price. Small computers are free only in chats with ads." : nil }
    return "Automations use the full price. Chats cost \(pct)% less with ads."
  }

  // MARK: Time on a plan

  /// "up to 62 hours on a Medium with ads · 50 with no ads", or "50 hours on a
  /// Medium" with ads off, no ads here or a discount of 0. Nil for a size that
  /// uses no credits.
  func timeOn(_ milli: Int, tier: CloudPhoneTier) -> String? {
    guard tier.multiplierMilli > 0 else { return nil }
    let full = cloudWholeHours(milli, per: tier.multiplierMilli)
    let ad = tier.adMultiplierMilli.flatMap { $0 > 0 ? cloudWholeHours(milli, per: $0) : nil }
    if pricing.showsTwoPrices, ads.on, let ad, ad != full {
      return "up to \(cloudHoursCount(ad)) \(ad == 1 ? "hour" : "hours") on \(tier.withArticle) with ads · \(cloudHoursCount(full)) with no ads"
    }
    return "\(cloudHoursCount(full)) \(full == 1 ? "hour" : "hours") on \(tier.withArticle)"
  }
}

/// Shown credits from thousandths at a scale: `milli / 1000 x scale`, whole
/// numbers with a thousands comma, tenths only when not whole, rounded down
/// (`cloudHours` at scale 1).
func cloudCredits(_ milli: Int, scale: Int) -> String {
  cloudHours(max(0, milli) * max(1, scale))
}

private func cloudWholeHours(_ milli: Int, per rate: Int) -> Int {
  Int((Double(max(0, milli)) / Double(max(1, rate))).rounded(.down))
}

private func cloudHoursCount(_ hours: Int) -> String {
  hours.formatted(.number.locale(Locale(identifier: "en_US")))
}

extension CloudAdPriceWords {
  /// A size change while two prices show: this computer's own price now (the
  /// server's row, which is the full price while a CLI runs or no chat is in
  /// use), then both prices of the new size: "10 credits an hour now → Large:
  /// 16 credits an hour with ads · 20 with no ads". Nil with one price; with
  /// no row for the computer, only the new size.
  func changeRates(nowMilli: Int?, to: CloudPhoneTier, words: CloudBalanceWords) -> String? {
    guard pricing.showsTwoPrices else { return nil }
    let target = "\(to.label): \(rate(to.ratePair))"
    guard let nowMilli else { return target }
    return "\(cloudCapitalized(words.hourly(milli: nowMilli))) now → \(target)"
  }
}

/// "for an hour", "for 30 minutes", "for 2 hours", "for a day"; nil for a
/// window with no words of its own (the line then says "lately"). The
/// desktop's `windowWords` rule, so both say the same window.
func cloudAdWindowPhrase(_ minutes: Int) -> String? {
  guard minutes > 0 else { return nil }
  if minutes == 60 { return "for an hour" }
  if minutes == 1440 { return "for a day" }
  if minutes < 60 || minutes == 90 { return "for \(minutes) minutes" }
  if minutes % 60 == 0 && minutes < 1440 { return "for \(minutes / 60) hours" }
  return nil
}

/// What a DAEX Cloud Mac costs while it isn't on (`cloudMacIdlePriceText`): nil while it runs.
func cloudMacIdlePriceText(_ phase: CloudMacPhase?) -> String? {
  guard let phase, phase != .running else { return nil }
  switch phase {
  case .queued: return "Nothing while it waits"
  case .starting: return "Nothing until it's on"
  default: return "Nothing while stopped"
  }
}

// MARK: - Ads in chats

/// Ads show in this account's DAEX Cloud chats now. Pricing v3: the server's
/// `pricing.ads.on` where ads exist (a "Keep ads" answer counts, and every
/// plan); before it, the Free plan's sponsored yes.
@MainActor func cloudChatAdsOn() -> Bool {
  let account = AccountCloudStore.shared.account
  if let pricing = account?.pricing { return pricing.ads.available && pricing.ads.on }
  guard let sponsored = account?.sponsored else { return false }
  return sponsored.ads && sponsored.granted
}

/// The reply's ad is asked for: ads are on, or (Pricing v3, where ads start
/// on) the notice is due, which that request delivers (`Ads.noticeDue`).
@MainActor func cloudChatAdsAsk() -> Bool {
  if let ads = AccountCloudStore.shared.account?.pricing?.ads { return ads.replyAsks }
  return cloudChatAdsOn()
}

/// The ad place under a reply is live: ads may show, or the notice (or
/// today's question) is still due. Pricing v3: ads exist here and either are
/// on or the account hasn't answered the notice yet.
@MainActor func cloudChatAdsMayShow() -> Bool {
  let account = AccountCloudStore.shared.account
  if let pricing = account?.pricing { return pricing.ads.available && (pricing.ads.on || !pricing.ads.noticeSeen) }
  guard let sponsored = account?.sponsored else { return false }
  return sponsored.ads && sponsored.consent != CloudSponsoredState.declined
}

/// Where the account's ads show (`sponsored.format`); under the reply when the server sent none.
@MainActor func cloudChatAdsFormat() -> CloudSponsoredFormat {
  AccountCloudStore.shared.account?.sponsored?.format ?? .belowReply
}

/// The live DAEX Cloud iPhone's id when this chat holds it (the rule every
/// DAEX app uses): the chat made its brain's latest call to the live phone
/// (`CloudIphoneStatus.chatSessionId`, read through the chat's own brain).
/// The chat's own phone status is the source, not the account read: a phone
/// started after that read (here or on another device) is not in it yet, and
/// a proof without the phone's id leaves it at the full price. Nil otherwise.
/// One status read, only while a phone can be live; a live phone the account
/// read lacks reads the account once, so every screen shows its price.
@MainActor func cloudHeldPhoneId(sessionId: String) async -> String? {
  let store = AccountCloudStore.shared
  let sync = SyncMenuSafePublisher.shared.service
  let named = cloudPricing()?.phone?.phoneId
  let held = await cloudHeldPhoneId(sessionId: sessionId, named: named, phoneOn: store.account?.phoneOn == true) {
    guard sync.supportsCloudIphone(sessionId: sessionId) else { return nil }
    do {
      return try await sync.fetchCloudIphoneStatus(sessionId: sessionId)
    } catch {
      // The proof goes without the phone's id, so a held phone keeps the full price.
      cloudSponsoredLog.notice("held phone read failed error=\(CrashReporting.redactedErrorDescription(error), privacy: .public)")
      return nil
    }
  }
  if let held, held != named, cloudPhonePriceReads.insert(held).inserted,
     let client = await sync.cloudServerClient(), let owner = AccountService.shared.currentPairingAuthorization {
    await store.refresh(client: client, owner: owner)
  }
  return held
}

/// The live phones whose missing price already read the account once.
@MainActor private var cloudPhonePriceReads: Set<String> = []

/// `cloudHeldPhoneId`'s rule. `named`: the account read's live phone (it may
/// predate a phone that started since); `phoneOn`: the account has the
/// iPhone, so a phone may be live that the read doesn't name. `status` reads
/// the chat's own phone status, only when a phone can be live.
func cloudHeldPhoneId(sessionId: String, named: String?, phoneOn: Bool, status: () async -> CloudIphoneStatus?) async -> String? {
  guard named != nil || phoneOn, let status = await status(),
        let live = status.phone, live.state != "ended", !live.id.isEmpty,
        status.chatSessionId == sessionId else { return nil }
  return live.id
}

/// Pricing v3's proof that a person sent a message (`POST /cloud/sponsored/sent`):
/// a chat on a DAEX Cloud computer (`instanceId`, the chat's own machine) or
/// one that holds the cloud iPhone. Sent only while the account state has
/// `pricing` (read again on every account read; a 404 is never remembered).
/// Never for CLI sessions, automations or outside agents: only the chat
/// composer's send calls it. An account call, no pin. Fire and forget.
@MainActor func cloudNoteMessageSent(instanceId: String?, sessionId: String, messageId: String) {
  guard let pricing = cloudPricing(), pricing.ads.available else { return }
  Task { @MainActor in
    let phoneId = await cloudHeldPhoneId(sessionId: sessionId)
    guard instanceId != nil || phoneId != nil,
          let client = await SyncMenuSafePublisher.shared.service.cloudServerClient() else { return }
    do {
      try await client.sponsoredSent(instanceId: instanceId, phoneId: phoneId, chatId: sessionId, messageId: messageId)
    } catch {
      cloudSponsoredLog.notice("ad proof (sent) failed error=\(CrashReporting.redactedErrorDescription(error), privacy: .public)")
    }
  }
}

/// Pricing v3's proof that a person pressed Start, Wake or Try again on one of
/// the account's DAEX Cloud computers (`POST /cloud/sponsored/started`), sent
/// just before the start so the computer is on the price with ads from its
/// first minute. Only from a person's own button: never a list open, an
/// automatic wake, a CLI or an agent. Sent only while the account state has
/// `pricing`. An account call, no pin. Waits at most 1.5 s and never throws:
/// a lost proof only means full price until the first message.
@MainActor func cloudNotePersonStart(instanceId: String?) async {
  guard let instanceId, !instanceId.isEmpty, let pricing = cloudPricing(), pricing.ads.available else { return }
  // The first of the answer and the cap resumes the start; the request is
  // never cancelled and finishes on its own after the cap.
  await withCheckedContinuation { (resume: CheckedContinuation<Void, Never>) in
    let once = CloudPersonStartWait(resume)
    Task { @MainActor in
      if let client = await SyncMenuSafePublisher.shared.service.cloudServerClient() {
        do {
          try await client.sponsoredStarted(instanceId: instanceId, startId: UUID().uuidString.lowercased())
        } catch {
          cloudSponsoredLog.notice("ad proof (started) failed error=\(CrashReporting.redactedErrorDescription(error), privacy: .public)")
        }
      }
      once.finish()
    }
    Task {
      try? await Task.sleep(nanoseconds: 1_500_000_000)
      once.finish()
    }
  }
}

/// `cloudNotePersonStart`'s wait: resumed once, by the answer or the cap, whichever comes first.
private final class CloudPersonStartWait: @unchecked Sendable {
  private let lock = NSLock()
  private var resume: CheckedContinuation<Void, Never>?

  init(_ resume: CheckedContinuation<Void, Never>) { self.resume = resume }

  func finish() {
    lock.lock()
    let pending = resume
    resume = nil
    lock.unlock()
    pending?.resume()
  }
}

/// `cloudNotePersonStart` for the computer behind a fleet key (a lane's or a chat's machine).
@MainActor func cloudNotePersonStart(fleetKey: String?, sync: SyncService) async {
  await cloudNotePersonStart(instanceId: sync.cloudServerInstance(fleetKey: fleetKey)?.id)
}

/// A new chat's opening message a person sent from a new-chat screen (Work's
/// or the Hub's) that sends it itself: that chat's proof when it runs on a
/// DAEX Cloud computer (`machineKey`, the picked machine). An opener left for
/// the chat screen counts there; a DAEX Cloud launch counts on the server.
@MainActor func cloudNoteOpeningMessageSent(machineKey: String?, chatId: String, sync: SyncService) {
  guard sync.isCloudFleetKey(machineKey), let instanceId = sync.cloudServerInstance(fleetKey: machineKey)?.id else { return }
  cloudNoteMessageSent(instanceId: instanceId, sessionId: chatId, messageId: "\(chatId):opening")
}

// MARK: - What still runs at 0 credits

/// What a start or a wake on ADE Cloud runs on, as far as the phone knows.
enum CloudStartSize: Equatable {
  /// A Small Linux computer.
  case small
  /// A size that always uses credits: a bigger Linux size or a DAEX Cloud Mac.
  case usesCredits
  /// The server picks (a new lane at its default size, the queue's computer):
  /// it refuses a size that needs credits with its own sentence.
  case unknown
}

/// The size a computer of `tierId` runs at (`cloudPhoneTiers`); nil: the server picks.
func cloudStartSize(tierId: String?) -> CloudStartSize {
  guard let tierId else { return .unknown }
  return tierId == "small" ? .small : .usesCredits
}

/// The size an account-server computer runs at, from its kind and shape.
func cloudStartSize(of instance: CloudServerInstance?, account: CloudPhoneAccount?) -> CloudStartSize {
  guard let instance else { return .unknown }
  if instance.isMac { return .usesCredits }
  guard let resources = instance.resources else { return .unknown }
  let tier = cloudPhoneTier(type: instance.type, cpu: resources.cpu, memoryGb: resources.memory, in: cloudPhoneTiers(account?.catalog))
  return cloudStartSize(tierId: tier?.id)
}

/// Pricing v3: a Small computer still runs at 0 credits. On a paid plan Small
/// never uses credits; on Free it is free while ads are on here. With no
/// `pricing` in the answer (the switch off, an older server): never.
func cloudSmallRunsAtZero(_ account: CloudPhoneAccount) -> Bool {
  guard let pricing = account.pricing, !cloudFreePlanRefused(account) else { return false }
  return account.currentPlanId != "free" || (pricing.ads.available && pricing.ads.on)
}

/// This computer already gave another account its free credits, so this Free
/// account has no free plan here: nothing runs at 0 credits, ads or not (the
/// server's `hasNoFreePlan`).
func cloudFreePlanRefused(_ account: CloudPhoneAccount) -> Bool {
  account.freeRulesApply && account.freePlan?.state == "refused"
}

/// Why the account's credits stop a start or a wake of `size` now, in a
/// sentence; nil when they don't. A Small (or a size the server picks) still
/// goes out while `cloudSmallRunsAtZero`.
func cloudOutOfCreditsRefusal(_ account: CloudPhoneAccount, size: CloudStartSize) -> String? {
  guard account.outOfHours else { return nil }
  // Free credits held by the GitHub rule stop every size: say that, never "out of credits".
  if let hold = cloudFreeGithubHoldLine(account) { return "\(hold) Your lanes and chats stay readable." }
  // The server's sentence without its "pick a plan" (App Store 3.1.1, `cloudPhoneWords`).
  if cloudFreePlanRefused(account) {
    return "You're out of \(Brand.cloudName) credits for this period. This computer already used another account's free credits, so this account has no free plan on it. Use \(Brand.name) on a computer of your own to get this account's free credits back."
  }
  if size != .usesCredits, cloudSmallRunsAtZero(account) { return nil }
  if cloudAdsLetSmallRun(account, size: size) {
    return "You're out of \(Brand.cloudName) credits for this period. With ads on, Small computers keep working."
  }
  return "This account has no \(CloudBalanceWords(account).cloudUnit) left this period. Your lanes and chats stay readable."
}

/// At 0 credits on Free with ads available but off: turning ads on lets a Small run
/// (the desktop composer's "Turn on ads"). Never for a size that always uses credits,
/// or while the GitHub rule holds the credits.
func cloudAdsLetSmallRun(_ account: CloudPhoneAccount, size: CloudStartSize) -> Bool {
  guard account.outOfHours, size != .usesCredits, cloudFreeGithubHoldLine(account) == nil, !cloudFreePlanRefused(account),
        let ads = account.pricing?.ads, ads.available, !ads.on else { return false }
  return account.currentPlanId == "free"
}

/// The composer's line at 0 credits while a Small still runs: the desktop's
/// out-of-credits sentence with its way out (`cloudLaneStartBlock`). Nil otherwise.
func cloudSmallStillRunsLine(_ account: CloudPhoneAccount) -> String? {
  guard account.outOfHours, cloudFreeGithubHoldLine(account) == nil, cloudSmallRunsAtZero(account) else { return nil }
  let wayOut = account.currentPlanId == "free"
    ? "Small computers keep working in chats with ads: send a message to start one."
    : "Small computers keep working."
  return "You're out of \(Brand.cloudName) credits for this period. \(wayOut)"
}

/// Why the Wake button can't wake a computer at 0 credits; nil when it can.
/// A size whose full price is 0 (a paid plan's Small) wakes. A person's Wake
/// is its own proof of use (`cloudNotePersonStart`), so on Free with ads on a
/// Small wakes at the price with ads, as a message would; the server still
/// decides and answers with its own sentence when the press doesn't count.
/// Every other size and a Mac wait for the credits.
func cloudManualWakeRefusal(_ account: CloudPhoneAccount?, tier: CloudPhoneTier?, isMac: Bool) -> String? {
  guard let account, account.outOfHours else { return nil }
  if let hold = cloudFreeGithubHoldLine(account) { return hold }
  if cloudFreePlanRefused(account) { return cloudOutOfCreditsRefusal(account, size: .usesCredits) }
  if !isMac, let tier, tier.multiplierMilli == 0 { return nil }
  if !isMac, tier?.id == "small", cloudSmallRunsAtZero(account) { return nil }
  let words = CloudBalanceWords(account)
  return "No \(words.cloudUnit) left this period, so it can't wake until they reset."
}
