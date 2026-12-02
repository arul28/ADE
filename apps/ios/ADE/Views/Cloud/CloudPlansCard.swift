import SwiftUI

// The ADE Cloud page's plans card (`CloudDashboardScreen`).

/// The plans side by side: what each includes, the current one on its own
/// patch of dusk sky with a gold edge. No price, no button and no line on
/// where to change a plan (App Store 3.1.1/3.1.3): the iPhone app states facts
/// only. What Small computers and an hour are is said once, under the plans.
/// Every number is the server catalog's. No disk (Pricing v2).
struct CloudPlansCard: View {
  let account: CloudPhoneAccount
  /// The catalog's sizes: a plan's hours show as time on each.
  var tiers: [CloudPhoneTier] = []
  /// A plan that just landed ("You're on Plus"): its card is marked New and glows.
  var newPlanId: String? = nil
  /// The account server's own read wins over the page's: a yes or no lands there first.
  @ObservedObject private var accountStore = AccountCloudStore.shared

  private struct Column: Identifiable {
    let id: String
    let label: String
    let facts: CloudPhoneAccount.PlanFacts
  }

  private var columns: [Column] {
    guard let plans = account.catalog?.plans else { return [] }
    var out: [Column] = [
      Column(id: "free", label: "Free", facts: plans.free),
      Column(id: "plus", label: "Plus", facts: plans.plus ?? plans.paid),
    ]
    if let pro = plans.pro { out.append(Column(id: "pro", label: "Pro", facts: pro)) }
    if let max = plans.max { out.append(Column(id: "max", label: "Max", facts: max)) }
    return out
  }

  /// Only what's different from the hero's "Renews Dec 13".
  private var statusLine: String? {
    guard let billing = account.billing else { return nil }
    if billing.cancelAtPeriodEnd == true { return "Your plan ends \(cloudDate(billing.periodEnd)). You're on Free after that." }
    if let next = billing.nextPlanId, next != account.currentPlanId { return "You move to \(cloudPlanLabel(next)) on \(cloudDate(billing.periodEnd))." }
    if billing.notice == "past_due" { return "Your last payment failed." }
    return nil
  }

  var body: some View {
    ADEKitCard(title: "Plans", symbol: "square.stack.3d.up", hint: statusLine) {
      VStack(alignment: .leading, spacing: 12) {
        // Two plans a row on a phone, all four side by side on an iPad.
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 140), spacing: 8, alignment: .top)], alignment: .leading, spacing: 8) {
          ForEach(columns) { column in
            planColumn(column)
          }
        }
        howItWorks
      }
    }
  }

  /// Where the ad switch reaches this account (`sponsored` is sent), Free's
  /// Small is unlimited only with sponsored cards on, in the US (`CloudPlans.tsx`).
  private var freeSmallNeedsCards: Bool {
    (accountStore.account.map { $0.sponsored } ?? account.sponsored) != nil
  }

  private var words: CloudBalanceWords { CloudBalanceWords(account) }
  /// Pricing v3's words, from the phone's own read; nil while it doesn't reach the account.
  private var adWords: CloudAdPriceWords? { CloudAdPriceWords(accountStore.account ?? account) }

  /// A plan's Small: free on paid plans; on Free, "Free with ads" where ads
  /// exist under Pricing v3 (today: unlimited with sponsored cards in the US).
  private func smallFact(_ column: Column) -> String {
    guard column.id == "free" else { return "Unlimited Small" }
    if let adWords {
      if adWords.pricing.ads.available { return "Free Small computers with ads" }
      // No ads here: Small on Free charges unless the server says it is free for now.
      return (accountStore.account ?? account).catalog?.freeSmallMilli == 0 ? "Free Small computers" : "Small uses \(words.unit)"
    }
    return freeSmallNeedsCards ? "Unlimited Small with cards (US)" : "Unlimited Small"
  }

  /// The one place for the explanations: what every plan includes.
  private var howItWorks: some View {
    VStack(alignment: .leading, spacing: 0) {
      howRow("infinity", adWords != nil ? "Each lane has its own computer." : (freeSmallNeedsCards ? "Unlimited Small computers on paid plans, and on Free in the US with sponsored cards on and a \(Brand.cloudName) chat opened there each week." : words.smallUnlimitedSentence), adWords != nil ? "A Linux computer your agents work on. \(cloudSmallFairUseSentence)" : "Each lane has its own Linux computer your agents work on. \(cloudSmallFairUseSentence)")
      Divider().overlay(ADEKit.edge)
      // Pricing v3: the rates live in Sizes and prices, each plan's hours on its card.
      howRow("clock", "\(words.title) run the bigger sizes", "and renew every month.\(adWords == nil ? unitLine : "")")
      Divider().overlay(ADEKit.edge)
      howRow("desktopcomputer", "Cloud computers", "count every lane's computer, asleep or awake. Free one up and its lane and chats stay.")
      Divider().overlay(ADEKit.edge)
      howRow("moon.stars", "Computers sleep on their own", "a few minutes after work stops, so your \(words.unit) only go to real work.")
      // The ADE Cloud iPhone, only while it is on for the account: it draws
      // from the credits, with no minutes of its own.
      if account.phoneOn, adWords == nil {
        Divider().overlay(ADEKit.edge)
        howRow("iphone", "The \(Brand.cloudName) iPhone", "uses \(words.phoneRate), for agents to test your app on an iPhone simulator in the cloud.")
      }
    }
    .background(ADEKit.track.opacity(0.45), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(ADEKit.edge, lineWidth: 0.75))
  }

  private func howRow(_ symbol: String, _ lead: String, _ rest: String) -> some View {
    HStack(alignment: .top, spacing: 10) {
      Image(systemName: symbol)
        .font(.system(size: 12, weight: .medium))
        .foregroundStyle(CloudBrandColor.mark)
        .frame(width: 26, height: 26)
        .background(CloudBrandColor.violet.opacity(0.14), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
      (Text(lead).fontWeight(.semibold).foregroundColor(ADEColor.textSecondary) + Text(" \(rest)").foregroundColor(ADEColor.textMuted))
        .font(.system(size: 12))
        .fixedSize(horizontal: false, vertical: true)
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 10)
  }

  private func planColumn(_ column: Column) -> some View {
    let current = column.id == account.currentPlanId
    let isNew = column.id == newPlanId
    // The plan that starts at the period end: a move down, or Free after a cancel.
    let next = !current && (account.billing?.nextPlanId == column.id || (account.billing?.cancelAtPeriodEnd == true && column.id == "free"))
    let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
    // An account from before the new plans keeps its old hours and disk until its period ends.
    // "then …" only when this plan carries on; a waiting move or cancel shows its own "From" column.
    let staysOn = account.billing?.cancelAtPeriodEnd != true && (account.billing?.nextPlanId ?? column.id) == column.id
    let end = account.billing?.periodEnd
    return VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 5) {
        Text(column.label)
          .font(.system(size: 14, weight: .semibold))
          .foregroundStyle(current ? CloudBrandColor.skyText : ADEColor.textPrimary)
        Spacer(minLength: 0)
        if isNew {
          planTag("New", gold: true)
        } else if current {
          planTag("Your plan", gold: true)
        } else if next, let end {
          planTag("From \(cloudDate(end))", gold: false)
        }
      }
      VStack(alignment: .leading, spacing: 0) {
        if let computers = computerLimit(column) {
          bigFact("\(computers)", computers == 1 ? "cloud computer" : "cloud computers", current: current)
        } else if current, let old = oldTermsHours(column), let end {
          bigFact(words.number(old), staysOn ? "\(words.until(cloudDate(end))), then \(words.number(column.facts.includedMilli))" : words.until(cloudDate(end)), current: current)
        } else {
          bigFact(words.number(column.facts.includedMilli), words.perMonth, current: current)
        }
      }
      VStack(alignment: .leading, spacing: 6) {
        fact("infinity", smallFact(column), current: current)
        if current, let old = oldTermsHours(column), let end {
          fact("clock", "\(words.amount(old)) until \(cloudDate(end))\(staysOn ? ", then \(words.number(column.facts.includedMilli))" : "")", current: current)
        } else {
          fact("clock", words.planLine(column.facts.includedMilli), current: current)
        }
        // Pricing v3: what the month lasts on a Medium, at both prices ("Time on a plan"). The
        // phone's plan columns are narrow, so the Mac's time stays off this one line (it would
        // wrap to five); VoiceOver still reads it, and the sizes card's Mac row shows it.
        if let adWords, let medium = tiers.first(where: { $0.id == "medium" }), let line = adWords.timeOn(column.facts.includedMilli, tier: medium) {
          fact("hourglass", cloudCapitalized(line), current: current, lines: nil)
        } else if let offer = account.macOffer, let macLine = CloudMacWords.planLine(offer, includedMilli: column.facts.includedMilli) {
          // Before Pricing v3: a plan's credits as time on a DAEX Cloud Mac, from the catalog's rate.
          fact("apple.logo", macLine, current: current)
        }
        fact("bolt", extraHoursSold(column) ? "\(words.extra) if on" : "No \(words.extra.lowercased())", current: current, quiet: !extraHoursSold(column))
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .background {
      if current {
        CloudSky(moon: false, bank: false)
      } else {
        ADEKit.track.opacity(0.35)
      }
    }
    .clipShape(shape)
    .overlay(shape.strokeBorder(current || isNew ? CloudBrandColor.lamp.opacity(0.6) : ADEKit.edge, lineWidth: current || isNew ? 1 : 0.75))
    .shadow(color: isNew ? CloudBrandColor.lamp.opacity(0.45) : (current ? CloudBrandColor.violet.opacity(0.3) : .clear), radius: isNew ? 14 : 10, y: current ? 6 : 0)
    .accessibilityElement(children: .combine)
    .accessibilityLabel(accessibilityLabel(column, current: current, isNew: isNew))
  }

  private func planTag(_ text: String, gold: Bool) -> some View {
    Text(text)
      .font(.system(size: 10.5, weight: .medium))
      .foregroundStyle(gold ? CloudBrandColor.lamp : ADEColor.textSecondary)
      .lineLimit(1)
      .padding(.horizontal, 7)
      .frame(height: 19)
      .background(gold ? CloudBrandColor.lamp.opacity(0.13) : Color.clear, in: Capsule())
      .overlay(Capsule().strokeBorder(gold ? CloudBrandColor.lamp.opacity(0.45) : ADEKit.edge, lineWidth: 0.75))
      .fixedSize()
  }

  private func bigFact(_ value: String, _ unit: String, current: Bool) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(value)
        .font(.system(size: 26, weight: .semibold))
        .tracking(-0.6)
        .foregroundStyle(current ? CloudBrandColor.skyText : ADEColor.textPrimary)
        .lineLimit(1)
        .minimumScaleFactor(0.6)
      Text(unit)
        .font(.system(size: 11.5))
        .foregroundStyle(current ? CloudBrandColor.skyText2 : ADEColor.textMuted)
        .lineLimit(2)
    }
  }

  private func fact(_ symbol: String, _ text: String, current: Bool, quiet: Bool = false, lines: Int? = 2) -> some View {
    HStack(spacing: 7) {
      Image(systemName: symbol)
        .font(.system(size: 11, weight: .medium))
        .foregroundStyle(current ? CloudBrandColor.lamp : CloudBrandColor.mark)
        .frame(width: 14)
      Text(text)
        .font(.system(size: 12))
        .foregroundStyle(current ? CloudBrandColor.skyText2 : (quiet ? ADEColor.textMuted : ADEColor.textSecondary))
        .lineLimit(lines)
        .fixedSize(horizontal: false, vertical: true)
    }
  }

  /// The paid plan's hours this period when they aren't the table's (old terms), else nil.
  private func oldTermsHours(_ column: Column) -> Int? {
    guard account.plan == "paid", account.billing?.notice != "past_due" else { return nil }
    let included = account.hours.includedMilli
    return included > 0 && included != column.facts.includedMilli ? included : nil
  }

  /// The plan's cloud computers.
  private func computerLimit(_ column: Column) -> Int? { column.facts.computerLimit }

  /// Extra hours are sold on the plan: the catalog's price is set (never
  /// shown), else every plan but Free, as older servers had it.
  private func extraHoursSold(_ column: Column) -> Bool {
    if let cents = column.facts.extraHourCents { return cents > 0 }
    return column.id != "free"
  }

  /// The old unit's sentence and the current plan's hours, after "and renew every month."; empty under Pricing v3.
  private var unitLine: String {
    words.unitSentence.map { " \($0)\(currentHoursLine.map { " Your plan: \($0)." } ?? "")" } ?? ""
  }

  /// "100 hours on a Medium · 40 on a Large · 25 on an X-Large": the account's plan's hours.
  private var currentHoursLine: String? {
    guard let facts = columns.first(where: { $0.id == account.currentPlanId })?.facts else { return nil }
    return cloudHoursOnSizes(facts.includedMilli, tiers: tiers)
  }

  private func accessibilityLabel(_ column: Column, current: Bool, isNew: Bool) -> String {
    var parts: [String] = []
    if let computers = computerLimit(column) {
      parts.append(cloudComputersPhrase(computers))
      parts.append(adWords != nil ? smallFact(column) : column.id == "free" && freeSmallNeedsCards ? "unlimited Small computers with sponsored cards, in the US, with a \(Brand.cloudName) chat there each week" : "unlimited Small computers")
      parts.append(words.planSentence(column.facts.includedMilli))
      parts.append(cloudHoursOnSizes(column.facts.includedMilli, tiers: tiers) ?? "\(words.number(column.facts.includedMilli)) credits a month")
    } else {
      parts.append("\(words.number(column.facts.includedMilli)) \(words.perMonth)")
    }
    if let offer = account.macOffer, let macLine = CloudMacWords.planLine(offer, includedMilli: column.facts.includedMilli, ad: adWords) {
      parts.append(macLine)
    }
    parts.append(extraHoursSold(column) ? "\(words.extra.lowercased()) if on" : "no \(words.extra.lowercased())")
    return "\(column.label)\(current ? ", your plan" : "")\(isNew ? ", new" : ""): \(parts.joined(separator: ", "))"
  }

}

/// "Sponsored cards" (`CloudPlans.tsx` add-on): the account's answer to the
/// one-time question, on every device at once. Shown only while the server's
/// switch reaches the account (`sponsored.ads`). Flipping it saves the answer
/// on the account server (account token, no machine).
struct CloudSponsoredCard: View {
  /// The account as this page read it; the account server's own read wins.
  let pageAccount: CloudPhoneAccount?
  @ObservedObject private var accountStore = AccountCloudStore.shared
  @State private var saving = false
  @State private var error: String?
  /// The server's answer to this page's save, for a page whose account came
  /// through a computer (the account store then has no account to update).
  @State private var saved: CloudSponsoredState?
  /// This card showed the notice that cards are on: its words stay while the page is open, after the save made it a yes.
  @State private var toldHere = false
  /// Half of this card is on screen: only then is it the notice that cards are on.
  @State private var onScreen = false
  @ObservedObject private var sponsoredStore = CloudSponsoredStore.shared
  /// Turning cards on after a no asks once more (`CloudSponsoredState.confirmYes`).
  @State private var confirming = false
  /// The account the second confirm was opened for (`AccountCloudStore.generation`).
  @State private var confirmGeneration = 0
  /// Where the switch is going while its save runs, so it doesn't snap back before the answer.
  @State private var pendingOn: Bool?

  /// The shared account's answer wins even when it is none (the switch went off).
  private var sponsored: CloudSponsoredState? {
    if let account = accountStore.account { return account.sponsored }
    return saved ?? pageAccount?.sponsored
  }

  var body: some View {
    // Also once said yes where none show (a paid plan, another country), so it can be taken back.
    if let sponsored, sponsored.ads || sponsored.granted {
      VStack(alignment: .leading, spacing: 0) {
        ADESettingsRow(title: "Sponsored cards", symbol: "megaphone") {
          Toggle("Sponsored cards", isOn: Binding(
            // Where cards start on, they read on before any answer (this card is then the notice).
            // On while the second confirm is up, so the switch doesn't snap back under it.
            get: { pendingOn ?? (sponsored.granted || sponsored.toldOn || confirming) },
            set: { on in
              if on, sponsored.confirmYes {
                confirmGeneration = AccountCloudStore.shared.generation
                confirming = true
              } else {
                save(on ? CloudSponsoredState.granted : CloudSponsoredState.declined)
              }
            }
          ))
          .labelsHidden()
          .tint(ADEColor.accent)
          .disabled(saving)
        }
        // Under the switch: what the cards are, what Small costs with this answer, then what Gravity gets.
        VStack(alignment: .leading, spacing: 8) {
          Text(stateLine(sponsored))
            .font(.system(size: 13))
            .foregroundStyle(ADEColor.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
          if let small = smallNote(sponsored, unit: CloudBalanceWords(accountStore.account ?? pageAccount).unit) {
            Label {
              Text(small.text).fixedSize(horizontal: false, vertical: true)
            } icon: {
              Image(systemName: small.free ? "infinity" : "creditcard").font(.system(size: 11, weight: .semibold))
            }
            .font(.system(size: 12.5))
            .foregroundStyle(small.free ? ADEColor.accent : ADEColor.textSecondary)
          }
          if sponsored.ads || !(sponsored.granted || sponsored.toldOn) {
            Text(LocalizedStringKey("\(CloudSponsoredState.sends) [How it works](https://ade-app.dev/privacy#sponsored)"))
              .font(.system(size: 11.5))
              .foregroundStyle(ADEColor.textMuted)
              .tint(ADEColor.accent)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
        .padding(.horizontal, ADEKit.inset)
        .padding(.top, -2)
        .padding(.bottom, 12)
        if let error {
          Text(error)
            .font(.system(size: 12))
            .foregroundStyle(ADEColor.danger)
            .padding(.horizontal, ADEKit.inset)
            .padding(.bottom, 10)
        }
      }
      .adeKitCard(padding: nil)
      .alert("Turn on sponsored cards?", isPresented: $confirming) {
        Button("Turn on") { save(CloudSponsoredState.granted, confirmed: true, since: confirmGeneration) }
        Button("Keep them off", role: .cancel) {}
      } message: {
        Text(CloudSponsoredState.turnOnConfirm)
      }
      // Seen here, the notice that cards are on is saved as the account's yes, as in a chat.
      .onScrollVisibilityChange(threshold: 0.5) { onScreen = $0 }
      .task(id: "\(sponsored.toldOn)|\(onScreen)|\(sponsoredStore.appActive)") {
        guard sponsored.toldOn, onScreen, sponsoredStore.appActive else { return }
        toldHere = true
        sponsoredStore.noteNoticeShown()
      }
    }
  }

  /// What Free's Small costs with this answer, from the server's flags: free
  /// with cards on in the US, credits with them off, outside the US, or a week
  /// after the last chat opened there (`CloudPlans.tsx` `sponsoredSmallNote`).
  private func smallNote(_ sponsored: CloudSponsoredState, unit: String) -> (free: Bool, text: String)? {
    if sponsored.smallOutsideUS {
      return (false, "Small computers use your \(unit) outside the US: sponsored cards keep them free only in the US.")
    }
    guard sponsored.smallUsesHoursWithoutCards else { return nil }
    guard sponsored.granted || sponsored.toldOn else { return (false, "Small computers use your \(unit) while sponsored cards are off.") }
    if sponsored.smallNeedsLook {
      return (false, "Small computers use your \(unit) until you open a \(Brand.cloudName) chat in the US: none was opened there in the last 7 days.")
    }
    return sponsored.ads ? (true, "Your Small computers are free while sponsored cards are on.") : nil
  }

  private func stateLine(_ sponsored: CloudSponsoredState) -> String {
    // What the cards do, as the chat's question and notice say it (`CloudPlans.tsx` `SPONSORED_SETTINGS_DO`).
    let does = "\(Brand.cloudName) chats can show one card under a finished reply, and an agent may suggest a sponsored tool."
    guard sponsored.granted || sponsored.toldOn else {
      return "Off. When on, free \(does)\(sponsored.gpcOff ? " \(CloudSponsoredState.gpcOffLine)" : "")"
    }
    return sponsored.ads
      ? "On.\(sponsored.toldOn || toldHere ? " They start on where you are; you can turn them off here." : "") Free \(does)"
      : "On, but none show for you now: sponsored cards run only in Free \(Brand.cloudName) chats, in the countries Gravity serves."
  }

  private func save(_ consent: String, confirmed: Bool = false, since: Int? = nil) {
    guard !saving else { return }
    saving = true
    pendingOn = consent == CloudSponsoredState.granted
    error = nil
    Task {
      // `noticeSeen`: this card shows when the phone's own account read is missing, and the
      // server keeps it only for a Pricing v3 account. Without it, a yes here leaves the notice
      // unseen and the first computer runs at the full price.
      switch await cloudSaveSponsoredConsent(consent, confirmed: confirmed, since: since, noticeSeen: true) {
      case .success(let state): saved = state
      case .failure(let failure): error = failure.message
      }
      saving = false
      pendingOn = nil
    }
  }
}

/// DAEX Free Models' own switch, apart from sponsored cards: on is the
/// account's yes (`CloudFreeModelsState.consent`). Turning it off here stops
/// them on every device; turning them on is the one-time sheet in the model
/// picker, which says what Gravity receives before the yes.
struct CloudFreeModelsCard: View {
  let pageAccount: CloudPhoneAccount?
  @ObservedObject private var accountStore = AccountCloudStore.shared
  @State private var saving = false
  @State private var failure: String?

  private var state: CloudFreeModelsState? { (accountStore.account ?? pageAccount)?.freeModels }

  var body: some View {
    if let state {
      VStack(alignment: .leading, spacing: 0) {
        ADESettingsRow(title: "\(Brand.name) Free Models", symbol: "gift") {
          if state.granted {
            Toggle("\(Brand.name) Free Models", isOn: Binding(
              get: { !saving },
              set: { on in if !on { turnOff() } }
            ))
            .labelsHidden()
            .tint(ADEColor.accent)
            .disabled(saving)
          } else {
            Text("Off").font(.system(size: 13)).foregroundStyle(ADEColor.textSecondary)
          }
        }
        Text(state.granted
          ? "On. Free models in the model picker, on any computer and any plan; each chat that uses one shows an ad. Turning this off stops them on every device."
          : "Off. To turn them on, pick one of them in the model picker.")
          .font(.system(size: 13))
          .foregroundStyle(ADEColor.textSecondary)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, ADEKit.inset)
          .padding(.top, -2)
          .padding(.bottom, failure == nil ? 12 : 4)
        if let failure {
          Text(failure)
            .font(.system(size: 12.5))
            .foregroundStyle(ADEColor.danger)
            .padding(.horizontal, ADEKit.inset)
            .padding(.bottom, 12)
        }
      }
    }
  }

  private func turnOff() {
    saving = true
    failure = nil
    Task { @MainActor in
      if case .failure(let error) = await cloudSaveFreeModelsConsent(CloudSponsoredState.declined, termsVersion: nil) {
        failure = error.message
      }
      saving = false
    }
  }
}

/// "Turn on ads" under the out-of-credits refusal: the Settings switch's yes, with its
/// confirm when the server asks (`confirmYes`). The save reads the account again, so the
/// refusal lifts with it. An account call: no machine, no pin.
struct CloudTurnOnAdsButton: View {
  @ObservedObject private var accountStore = AccountCloudStore.shared
  @State private var saving = false
  @State private var confirming = false
  /// The account the confirm was opened for (`AccountCloudStore.generation`).
  @State private var confirmGeneration = 0
  @State private var failure: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Button {
        ADEHaptics.light()
        if accountStore.account?.sponsored?.confirmYes == true {
          confirmGeneration = accountStore.generation
          confirming = true
        } else {
          save(confirmed: false, since: nil)
        }
      } label: {
        if saving {
          ProgressView().controlSize(.small)
        } else {
          Text(CloudAdPriceWords.turnOnAds)
        }
      }
      .buttonStyle(ADEKitButtonStyle())
      .disabled(saving)
      .accessibilityIdentifier("Cloud.TurnOnAds")
      if let failure {
        Text("Couldn't turn on ads. \(failure)")
          .font(.caption)
          .foregroundStyle(ADEColor.warning)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .alert(CloudAdPriceWords.confirmTitle, isPresented: $confirming) {
      Button(CloudAdPriceWords.turnOnAds) { save(confirmed: true, since: confirmGeneration) }
      Button(CloudAdPriceWords.keepAdsOff, role: .cancel) {}
    } message: {
      Text(CloudAdPriceWords.dataLine)
    }
  }

  private func save(confirmed: Bool, since: Int?) {
    guard !saving else { return }
    saving = true
    failure = nil
    Task {
      if case .failure(let error) = await cloudSaveSponsoredConsent(CloudSponsoredState.granted, confirmed: confirmed, since: since, noticeSeen: true) {
        failure = error.message
      }
      saving = false
    }
  }
}

/// Pricing v3's one switch for the account: "Ads",
/// the plan's sentence, then the full-price rule and the data line. It sits
/// under the credits on the DAEX Cloud page because it changes every price
/// below it. Off is one tap with no dialog; on asks a second time only when
/// the server says so (`confirmYes`). Either answer counts as the notice
/// seen. Shown only where ads exist for this phone (`pricing.ads.available`).
/// Ads that start on and weren't answered yet read as on, as the first-chat
/// notice says: the card asks that notice's question (Keep ads, Turn off ads)
/// instead of a switch, and either answer brings the switch back.
/// An account call: no machine, no pin.
struct CloudAdsCard: View {
  @ObservedObject private var accountStore = AccountCloudStore.shared
  @State private var saving = false
  @State private var error: String?
  /// Where the switch is going while its save runs, so it doesn't snap back before the answer.
  @State private var pendingOn: Bool?
  @State private var confirming = false
  /// The account the second confirm was opened for (`AccountCloudStore.generation`).
  @State private var confirmGeneration = 0
  /// The notice's answer is out: its card stays until the account read after it lands.
  @State private var answeringNotice = false

  var body: some View {
    if let words = CloudAdPriceWords(accountStore.account), words.pricing.ads.available {
      // Ads that start on and weren't answered yet show as on, as the first-chat notice says,
      // and the card asks the notice's question instead of showing a switch that reads off.
      if words.pricing.ads.startsOn && !words.pricing.ads.noticeSeen || answeringNotice {
        noticeAnswer(words)
      } else {
        switchCard(words, on: pendingOn ?? words.pricing.ads.on)
      }
    }
  }

  /// "Keep ads" (primary) and "Turn off ads": the first-chat notice's answer, saved the same way.
  private func noticeAnswer(_ words: CloudAdPriceWords) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      ADESettingsRow(title: CloudAdPriceWords.switchLabel, symbol: "megaphone") { EmptyView() }
      VStack(alignment: .leading, spacing: 8) {
        Text(words.noticeTitle)
          .font(.system(size: 13.5, weight: .medium))
          .foregroundStyle(ADEColor.textPrimary)
          .fixedSize(horizontal: false, vertical: true)
        HStack(spacing: 8) {
          Button(words.noticeKeep) { answerNotice(CloudSponsoredState.notice) }
            .buttonStyle(ADEKitButtonStyle(prominent: true))
            .accessibilityIdentifier("Cloud.Ads.Keep")
          Button(CloudAdPriceWords.turnOffAds) { answerNotice(CloudSponsoredState.declined) }
            .buttonStyle(ADEKitButtonStyle())
            .accessibilityIdentifier("Cloud.Ads.TurnOff")
        }
        .disabled(saving)
        Text(CloudAdPriceWords.switchNote)
          .font(.system(size: 12.5))
          .foregroundStyle(ADEColor.textSecondary)
          .fixedSize(horizontal: false, vertical: true)
        Text(LocalizedStringKey("\(CloudAdPriceWords.dataLine) [How it works](https://ade-app.dev/privacy#sponsored)"))
          .font(.system(size: 11.5))
          .foregroundStyle(ADEColor.textMuted)
          .tint(ADEColor.accent)
          .fixedSize(horizontal: false, vertical: true)
        if let error {
          Text(error)
            .font(.system(size: 12))
            .foregroundStyle(ADEColor.danger)
        }
      }
      .padding(.horizontal, ADEKit.inset)
      .padding(.top, -2)
      .padding(.bottom, 12)
    }
    .adeKitCard(padding: nil)
  }

  private func answerNotice(_ consent: String) {
    guard !saving else { return }
    saving = true
    answeringNotice = true
    error = nil
    let generation = AccountCloudStore.shared.generation
    Task {
      switch await cloudSaveSponsoredConsent(consent, since: generation, noticeSeen: true) {
      case .failure(let failure): error = failure.message
      case .success:
        // One answer for the account: the first-chat notice doesn't ask again.
        if generation == AccountCloudStore.shared.generation { CloudSponsoredStore.shared.noteAdsNoticeAnswered() }
      }
      saving = false
      answeringNotice = false
    }
  }

  private func switchCard(_ words: CloudAdPriceWords, on: Bool) -> some View {
      VStack(alignment: .leading, spacing: 0) {
        ADESettingsRow(title: CloudAdPriceWords.switchLabel, symbol: "megaphone") {
          Toggle(CloudAdPriceWords.switchLabel, isOn: Binding(
            get: { on || confirming },
            set: { turnOn in
              if turnOn, accountStore.account?.sponsored?.confirmYes == true {
                confirmGeneration = AccountCloudStore.shared.generation
                confirming = true
              } else {
                save(turnOn ? CloudSponsoredState.granted : CloudSponsoredState.declined)
              }
            }
          ))
          .labelsHidden()
          .tint(ADEColor.accent)
          .disabled(saving)
          .accessibilityIdentifier("Cloud.Ads.Switch")
        }
        VStack(alignment: .leading, spacing: 8) {
          Text(words.offer(on: on))
            .font(.system(size: 13.5, weight: .medium))
            .foregroundStyle(ADEColor.textPrimary)
            .fixedSize(horizontal: false, vertical: true)
          Text(CloudAdPriceWords.switchNote)
            .font(.system(size: 12.5))
            .foregroundStyle(ADEColor.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
          Text(LocalizedStringKey("\(CloudAdPriceWords.dataLine) [How it works](https://ade-app.dev/privacy#sponsored)"))
            .font(.system(size: 11.5))
            .foregroundStyle(ADEColor.textMuted)
            .tint(ADEColor.accent)
            .fixedSize(horizontal: false, vertical: true)
          if let error {
            Text(error)
              .font(.system(size: 12))
              .foregroundStyle(ADEColor.danger)
          }
        }
        .padding(.horizontal, ADEKit.inset)
        .padding(.top, -2)
        .padding(.bottom, 12)
      }
      .adeKitCard(padding: nil)
      .alert(CloudAdPriceWords.confirmTitle, isPresented: $confirming) {
        Button(CloudAdPriceWords.turnOnAds) { save(CloudSponsoredState.granted, confirmed: true, since: confirmGeneration) }
        Button(CloudAdPriceWords.keepAdsOff, role: .cancel) {}
      } message: {
        Text(CloudAdPriceWords.dataLine)
      }
  }

  private func save(_ consent: String, confirmed: Bool = false, since: Int? = nil) {
    guard !saving else { return }
    saving = true
    pendingOn = consent == CloudSponsoredState.granted
    error = nil
    Task {
      // The save reads the account again before it returns, so every price on the page changes at once.
      if case .failure(let failure) = await cloudSaveSponsoredConsent(consent, confirmed: confirmed, since: since, noticeSeen: true) {
        error = failure.message
      }
      saving = false
      pendingOn = nil
    }
  }
}
