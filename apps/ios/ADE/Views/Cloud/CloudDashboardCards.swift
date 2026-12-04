import SwiftUI
import UIKit

// The ADE Cloud page's cards (`CloudDashboardScreen`), top to bottom: the
// hero with the ads switch and the notices, lanes and computers, sizes and
// prices, plans, invite friends, sign-ins and what agents may do. A wide page
// puts the money (credits, plans, invites) left and the computers right. The
// plans card is `CloudPlansCard.swift`, the sign-ins card
// `CloudSignInsCard.swift`; the words they share are `CloudPhoneFormat.swift`.

// MARK: - The page

struct CloudDashboardScreen: View {
  @ObservedObject var store: CloudPaneStore
  /// Close, for the sheet; nil inside Settings, whose stack has its own.
  var onClose: (() -> Void)?
  /// True on a phone: a row pushes the computer. False in the book layout: a row selects it.
  var pushes: Bool
  /// "You're on Plus", once per account, plan and period (`CloudPlanSeenStore`).
  @State private var moment: CloudPlanMoment?
  /// The account server's own read wins for a tester's provider pick: a save lands there first.
  @ObservedObject private var accountStore = AccountCloudStore.shared

  /// Two columns once the page is this wide (points); one below it.
  private static let twoColumnWidth: CGFloat = 720
  @State private var wide = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  /// The credits, with what happens at zero, and the ads switch that changes every price.
  @ViewBuilder private var creditsRegion: some View {
    CloudHero(store: store, celebrating: moment != nil)
    if let moment {
      CloudPlanMomentCard(moment: moment) { self.moment = nil }
    }
    // Pricing v3: the one ads switch, under the credits, because it changes every price below it.
    CloudAdsCard()
    CloudNotices(store: store)
  }

  /// The computers, then the sizes and their prices.
  @ViewBuilder private var computersRegion: some View {
    // A move of a computer to the other kind, while it runs (and its reason once it failed).
    ForEach(store.shownMoves) { move in
      CloudMoveCard(store: store, move: move)
    }
    CloudLanesCard(store: store, pushes: pushes)
    CloudSavedLaneWorkCard(store: store)
    if let account = store.account, account.catalog != nil {
      CloudSizesCard(account: account, tiers: store.tiers)
    }
  }

  @ViewBuilder private var plansRegion: some View {
    if let account = store.account, account.catalog != nil {
      CloudPlansCard(account: account, tiers: store.tiers, newPlanId: moment?.planId)
    }
  }

  /// The rest that is about the account: today's sponsored switch, DAEX Free Models and invites.
  @ViewBuilder private var moneyRest: some View {
    // Today's sponsored switch, only while Pricing v3 doesn't reach the account (`CloudAdsCard` replaces it).
    if cloudPricing() == nil {
      CloudSponsoredCard(pageAccount: store.account)
    }
    // DAEX Free Models keeps its own switch and words.
    CloudFreeModelsCard(pageAccount: store.account)
    if let referral = store.account?.referral {
      CloudInviteCard(referral: referral, syncService: store.syncService, words: CloudBalanceWords(store.account), onChanged: { Task { await store.reload() } })
    }
  }

  /// The rest that is about the computers: sign-ins, what agents may do, the testers' iPhone pick.
  @ViewBuilder private var machinesRest: some View {
    if store.isDirect {
      // No computer answers for the account: show GitHub and the account's ADE Cloud provider sign-ins directly.
      ADEKitCard(title: "Sign-ins on \(Brand.cloudName)", symbol: "key", flush: true) {
        CloudGitHubSignInRow(syncService: store.syncService, status: nil)
      }
      .id("cloud-sign-ins")
      SettingsCloudAccountProviders(syncService: store.syncService)
    } else {
      CloudSignInsCard(store: store)
    }
    CloudAgentsCard(store: store)
    // Testers only: the iPhone provider pick is a setting, so it sits with the rest at the end.
    if let account = accountStore.account ?? store.account, CloudPhoneProviderPicker.shows(account) {
      CloudPhoneProviderPicker(account: account, syncService: store.syncService, onSaved: { await store.reload() })
        .adeKitCard()
    }
  }

  var body: some View {
    ScrollViewReader { proxy in
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          switch store.phase {
          case .loading where store.machines.isEmpty && store.account == nil:
            // Nothing known yet: the page's own shape, so nothing jumps when it fills.
            CloudPageSkeleton()
          case .failed(let message):
            ADESettingsNotice(message: "Couldn't read \(Brand.cloudName). \(message)", actionTitle: "Try again") {
              Task { await store.reload() }
            }
          default:
            if wide {
              // A wide page (the open inner display): money on the left, the
              // computers on the right, in one scroll, so no line runs the
              // display's width and nothing important sits under the fold.
              HStack(alignment: .top, spacing: 16) {
                VStack(alignment: .leading, spacing: 16) {
                  creditsRegion
                  plansRegion
                  moneyRest
                }
                VStack(alignment: .leading, spacing: 16) {
                  computersRegion
                  machinesRest
                }
              }
            } else {
              creditsRegion
              computersRegion
              plansRegion
              moneyRest
              machinesRest
            }
          }
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .padding(.bottom, 36)
      }
      .onAppear { scrollIfRequested(proxy) }
      .onChange(of: store.syncService.settingsRequestedAnchor) { _, _ in scrollIfRequested(proxy) }
      .onChange(of: store.phase) { _, _ in scrollIfRequested(proxy) }
    }
    .onGeometryChange(for: Bool.self) { $0.size.width >= Self.twoColumnWidth } action: { wide = $0 }
    .background(ADEColor.pageBackground.ignoresSafeArea())
    .refreshable { await store.refresh() }
    .onAppear { observePlan(store.account) }
    .onChange(of: store.account) { _, account in observePlan(account) }
    .navigationTitle(Brand.cloudName)
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      if let onClose {
        // As every Settings page's close: the trailing side, which the Duo's edge bar carries.
        ToolbarItem(placement: .topBarTrailing) {
          Button(role: .close) { onClose() }
            .accessibilityLabel("Close \(Brand.cloudName)")
        }
      }
    }
  }

  private func scrollIfRequested(_ proxy: ScrollViewProxy) {
    guard let target = store.syncService.settingsRequestedAnchor, target == "cloud-sign-ins" else { return }
    // Keep the scroll request until the sign-ins card actually renders (not while
    // loading empty or showing an error banner before a retry succeeds).
    if case .loading = store.phase, store.machines.isEmpty, store.account == nil { return }
    if case .failed = store.phase { return }
    DispatchQueue.main.async {
      if reduceMotion {
        proxy.scrollTo(target, anchor: .top)
      } else {
        withAnimation(.easeInOut(duration: 0.25)) {
          proxy.scrollTo(target, anchor: .top)
        }
      }
      if store.syncService.settingsRequestedAnchor == target {
        store.syncService.settingsRequestedAnchor = nil
      }
    }
  }

  private func observePlan(_ account: CloudPhoneAccount?) {
    guard let account else {
      moment = nil
      return
    }
    // Another account, plan or period: the banner was about something else.
    if let shown = moment, shown.accountKey != CloudPlanSeenStore.accountKey(account).key || shown.key != CloudPlanSeenStore.momentKey(account) {
      moment = nil
    }
    if let landed = CloudPlanSeenStore.observe(account) {
      moment = landed
      ProductAnalytics.shared.captureFeature(.cloudPlan, outcome: .completed)
    }
  }
}

/// "You're on Plus": the plan, its hours and disk, the renewal date, and the
/// free hours it replaced. Facts only (App Store 3.1.1): no price.
struct CloudPlanMomentCard: View {
  let moment: CloudPlanMoment
  let onDismiss: () -> Void

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
    HStack(alignment: .top, spacing: 12) {
      CloudLogo(size: 18, glow: true)
        .frame(width: 34, height: 34)
        .background(CloudBrandColor.violet.opacity(0.14), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
      VStack(alignment: .leading, spacing: 4) {
        Text(moment.title)
          .font(.system(size: 14.5, weight: .semibold))
          .foregroundStyle(ADEColor.textPrimary)
        Text(moment.detail)
          .font(.system(size: 12.5))
          .foregroundStyle(ADEColor.textSecondary)
          .fixedSize(horizontal: false, vertical: true)
      }
      Spacer(minLength: 0)
      Button(action: onDismiss) {
        Image(systemName: "xmark")
          .font(.system(size: 11, weight: .semibold))
          .foregroundStyle(ADEColor.textMuted)
          .frame(width: 28, height: 28)
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Dismiss")
    }
    .padding(12)
    .background(
      LinearGradient(colors: [CloudBrandColor.violet.opacity(0.12), CloudBrandColor.lamp.opacity(0.08)], startPoint: .leading, endPoint: .trailing),
      in: shape
    )
    .overlay(shape.strokeBorder(CloudBrandColor.lamp.opacity(0.45), lineWidth: 0.75))
    .accessibilityElement(children: .combine)
  }
}

// MARK: Hero

/// The top block, on ADE Cloud's dusk sky (in both themes): the logo, the
/// plan in gold, when it renews, the balance left, and the computers. The
/// numbers are said once on the page; nothing below repeats them. Plain
/// labels and lines only: every line wraps, so nothing is cut off at a
/// narrow width or a large text size.
struct CloudHero: View {
  @ObservedObject var store: CloudPaneStore
  /// A plan that just landed ("You're on Plus"): its name glows.
  var celebrating = false
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  /// The phone's own account read carries `pricing` (the ad price) for this phone's country.
  @ObservedObject private var accountStore = AccountCloudStore.shared

  var body: some View {
    if let account = store.account {
      let shape = RoundedRectangle(cornerRadius: 18, style: .continuous)
      let words = CloudBalanceWords(account)
      VStack(alignment: .leading, spacing: 16) {
        header(account)
        balance(account, words: words)
        // No disk: each size has its own disk maximum, and only one
        // computer's nearly full disk is ever shown (on its own page).
        if accountStore.account?.pricing != nil {
          // Pricing v3, each fact once: the computers header has the count and
          // Sizes the hours at each size; what happens at zero is one line here.
          if let line = runOutSentence(account, words: words) {
            Text(line)
              .font(.system(size: 12))
              .foregroundStyle(CloudBrandColor.skyText2)
              .fixedSize(horizontal: false, vertical: true)
          }
        } else {
          meters(account, words: words)
        }
      }
      .padding(16)
      .padding(.bottom, 6)
      .background { CloudSky() }
      .clipShape(shape)
      .overlay(shape.strokeBorder(CloudBrandColor.violetLight.opacity(0.18), lineWidth: 0.75))
      .shadow(color: CloudBrandColor.violet.opacity(0.25), radius: 18, y: 10)
      .environment(\.colorScheme, .dark)
    }
  }

  /// "ADE Cloud Pro", and when the period ends as a plain line beside it,
  /// or under it when both don't fit.
  private func header(_ account: CloudPhoneAccount) -> some View {
    let title = HStack(spacing: 8) {
      CloudLogo(size: 18, glow: true)
      Text(Brand.cloudName)
        .font(.system(size: 15, weight: .semibold))
        .foregroundStyle(CloudBrandColor.skyText)
        .fixedSize()
      CloudPlanWord(text: cloudPlanLabel(account.currentPlanId))
        .shadow(color: celebrating ? CloudBrandColor.lamp.opacity(0.8) : .clear, radius: 14)
        .fixedSize()
    }
    let period = periodLine(account).map { line in
      Text(line.0)
        .font(.system(size: 12.5, weight: line.1 == .plain ? .regular : .semibold))
        .foregroundStyle(line.1.color)
        .fixedSize(horizontal: false, vertical: true)
    }
    return ViewThatFits(in: .horizontal) {
      HStack(alignment: .center, spacing: 8) {
        title
        Spacer(minLength: 8)
        period?.fixedSize()
      }
      VStack(alignment: .leading, spacing: 6) {
        title
        period
      }
    }
    .accessibilityElement(children: .combine)
  }

  private enum PeriodTone: Equatable {
    case plain, warn, crit
    var color: Color {
      switch self {
      case .plain: CloudBrandColor.skyText2
      case .warn: Color(red: 0.988, green: 0.827, blue: 0.302)
      case .crit: Color(red: 0.988, green: 0.647, blue: 0.647)
      }
    }
  }

  /// "Renews Dec 13", "Ends Dec 13", "Plus from Dec 13", "Payment failed", "Resets Dec 13".
  private func periodLine(_ account: CloudPhoneAccount) -> (String, PeriodTone)? {
    guard let billing = account.billing else { return nil }
    let end = cloudDate(billing.periodEnd)
    if billing.notice == "past_due" { return ("Payment failed", .crit) }
    if billing.cancelAtPeriodEnd == true { return ("Ends \(end)", .warn) }
    if let next = billing.nextPlanId, next != account.currentPlanId { return ("\(cloudPlanLabel(next)) from \(end)", .plain) }
    return (account.plan == "paid" ? "Renews \(end)" : "Resets \(end)", .plain)
  }

  /// The free plan's hours are held, so the account has none of its own
  /// this month: the GitHub rules hold them, or this computer's free plan
  /// went to another account.
  private func freeHoursHeld(_ account: CloudPhoneAccount) -> Bool {
    guard account.freeRulesApply, account.hours.includedMilli <= 0, (account.catalog?.plans.free.includedMilli ?? 0) > 0 else { return false }
    // A GitHub check that passed (`ok`) holds nothing, as on the desktop's hero.
    return cloudFreeGithubLine(account) != nil || account.freePlan?.state == "refused"
  }

  private func balance(_ account: CloudPhoneAccount, words: CloudBalanceWords) -> some View {
    let hours = account.hours
    let notes = cloudHoursNotes(account, now: store.now)
    return VStack(alignment: .leading, spacing: 8) {
      Text(words.leftTitle)
        .font(.system(size: 12))
        .foregroundStyle(CloudBrandColor.skyText2)
        .fixedSize(horizontal: false, vertical: true)
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        Text(words.number(hours.leftMilli))
          .font(.system(size: 44, weight: .medium))
          .tracking(-1.2)
          .foregroundStyle(CloudBrandColor.skyText)
          .lineLimit(1)
          .minimumScaleFactor(0.6)
        // Free hours held (GitHub rules, or another account used them here):
        // the plan's hours, on hold, never "of 0 h" (the desktop's hero).
        Text(freeHoursHeld(account)
          ? "\(words.of(account.catalog?.plans.free.includedMilli ?? 0)), on hold"
          : words.of(hours.includedMilli))
          .font(.system(size: 13))
          .foregroundStyle(CloudBrandColor.skyText2)
          .fixedSize(horizontal: false, vertical: true)
      }
      .accessibilityElement(children: .combine)
      CloudCreditsBar(account: account)
      // Every "hours left" counts all the credits the person can spend, the plan's and
      // invites' (`hoursLeftMilli`), as the sizes list does; the big number stays the plan's own.
      // Pricing v3 with ads on: the time it lasts on a Medium, at both prices ("Time on a plan").
      // Ads off or not offered: today's line below.
      if let adWords = CloudAdPriceWords(account), adWords.pricing.showsTwoPrices, adWords.pricing.ads.on,
         let medium = store.tiers.first(where: { $0.id == "medium" }),
         let line = adWords.timeOn(account.hoursLeftMilli, tier: medium) {
        Text(cloudCapitalized(line) + ".")
          .font(.system(size: 12.5))
          .foregroundStyle(CloudBrandColor.skyText)
          .fixedSize(horizontal: false, vertical: true)
      } else if let line = words.leftBuys(
        account.hoursLeftMilli,
        medium: store.tiers.first { $0.id == "medium" },
        phoneOn: account.phoneOn
      ) {
        Text(line)
          .font(.system(size: 12.5))
          .foregroundStyle(CloudBrandColor.skyText)
          .fixedSize(horizontal: false, vertical: true)
      }
      ForEach(notes.filter { $0.tone == .warn }, id: \.self) { note in
        Text(note.text)
          .font(.system(size: 12))
          .foregroundStyle(Color(red: 0.988, green: 0.827, blue: 0.302))
          .fixedSize(horizontal: false, vertical: true)
      }
      // Earned, extra and the pace: plain lines, never pills.
      let facts = notes.filter { $0.tone != .warn }
      if !facts.isEmpty {
        VStack(alignment: .leading, spacing: 3) {
          ForEach(facts, id: \.self) { note in
            Text(note.text)
              .font(.system(size: 12))
              .foregroundStyle(note.tone == .lamp || note.tone == .on ? CloudBrandColor.lamp : CloudBrandColor.skyText2)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
        .padding(.top, 2)
      }
    }
  }

  /// The computers and Small, side by side; one over the other at the
  /// accessibility text sizes.
  @ViewBuilder
  private func meters(_ account: CloudPhoneAccount, words: CloudBalanceWords) -> some View {
    let layout = dynamicTypeSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
      : AnyLayout(HStackLayout(alignment: .top, spacing: 10))
    layout {
      if let computers = account.computers {
        // The plan's computer limit, asleep or not.
        let limit = account.computerLimit
        CloudMiniMeter(
          label: "Cloud computers",
          value: "\(computers.total)",
          of: limit.map { "of \($0)" },
          fraction: limit.map { Double(computers.total) / Double(max(1, $0)) },
          note: "\(computers.awake) awake now"
        )
      }
      // Small shows only when it uses the balance (Free, sponsored cards off);
      // an unlimited Small is the plan's fact, not a meter.
      if let small = cloudSmallTierUsingHours(account) {
        CloudMiniMeter(
          label: "Small computers",
          value: small.atPriceNow(cloudPricing()).hoursLeftLabel(account.hoursLeftMilli),
          of: nil,
          fraction: nil,
          note: cloudPricing() != nil
            ? "Left at this size"
            : account.sponsored?.smallNeedsLook == true
            ? "Left at this size. Opening a \(Brand.cloudName) chat in the US makes it unlimited again."
            : account.sponsored?.smallUsesHoursWithoutCards == true ? "Left at this size. Sponsored cards make it unlimited." : "Left at this size"
        )
      }
      if let past = pastYourPlan(account, words: words) {
        CloudMiniMeter(label: "When credits run out", value: past.value, of: nil, fraction: nil, note: past.note)
      }
    }
    // The two tiles stand as tall as the taller one.
    .fixedSize(horizontal: false, vertical: true)
  }

  /// Pricing v3: what happens when credits run out, as one sentence under
  /// them. The phone drops the date and, for App
  /// Store 3.1.1, the extra credits' price and its link; the words are
  /// otherwise the desktop's.
  private func runOutSentence(_ account: CloudPhoneAccount, words: CloudBalanceWords) -> String? {
    let lead = "When \(words.unit) run out,"
    // A Small that uses no credits keeps working (a paid plan's, or Free's with ads).
    let pause = cloudSmallTierUsingHours(account) == nil
      ? "\(lead) bigger computers pause until the plan renews. Small keeps working."
      : "\(lead) cloud computers pause until the plan renews."
    if let extra = account.extraHours, extra.available {
      guard extra.enabled else { return pause }
      let used = extra.usedMilli ?? 0
      return "\(lead) computers keep going on extra \(words.unit), billed after use."
        + (used > 0 ? " \(words.number(used)) extra \(words.unit) this month." : "")
    }
    guard account.freeRulesApply else { return nil }
    if freeHoursHeld(account) {
      let wait = "cloud computers wait until the free plan's check clears, or you pick a plan."
      return (account.earnedHours?.leftMilli ?? 0) > 0
        ? "\(lead) \(words.title.lowercased()) from invites run them first; then \(wait)"
        : "\(lead) \(wait)"
    }
    return pause
  }

  /// What happens past the plan's balance: extra on or off, or the free plan
  /// stopping. No price here (App Store 3.1.1); the desktop shows it.
  private func pastYourPlan(_ account: CloudPhoneAccount, words: CloudBalanceWords) -> (value: String, note: String)? {
    if let extra = account.extraHours, extra.available {
      guard extra.enabled else { return ("Pause", "Bigger computers pause until the plan renews") }
      let used = extra.usedMilli ?? 0
      return ("Keep going", used > 0 ? "\(words.amount(used)) extra this month" : "Extra \(words.unit), billed after use")
    }
    if account.freeRulesApply {
      // Held free credits (GitHub check, or refused here) don't come back at the reset: say what clears the hold.
      if freeHoursHeld(account) {
        let wait = "cloud computers wait until the free plan's check clears, or you pick a plan"
        return ("Pause", (account.earnedHours?.leftMilli ?? 0) > 0 ? "\(words.title) from invites run them first; then \(wait)" : "C" + wait.dropFirst())
      }
      // Free with sponsored cards off rates Small too: then every computer pauses.
      return ("Pause", cloudSmallTierUsingHours(account) != nil ? "Cloud computers pause until next month" : "Bigger computers pause until next month")
    }
    return nil
  }
}

/// Credits on the hero: the whole plan as one bar, the computers' and the
/// iPhone's use as two segments and what is left as the rest, with a legend
/// of the three numbers under it. The iPhone shows only while it is on for
/// the account or used some this period.
struct CloudCreditsBar: View {
  let account: CloudPhoneAccount

  private struct Part: Identifiable {
    let id: String
    let label: String
    let milli: Int
    let color: Color
  }

  private var parts: [Part] {
    let hours = account.hours
    let used = max(0, hours.usedMilli ?? max(0, hours.includedMilli - hours.leftMilli))
    let phone = min(used, max(0, account.phone?.creditsUsedMilli ?? 0))
    var parts = [Part(id: "computers", label: "Computers", milli: used - phone, color: CloudBrandColor.violetLight)]
    if account.phoneOn || phone > 0 {
      parts.append(Part(id: "iphone", label: "iPhone", milli: phone, color: CloudBrandColor.roseLight))
    }
    parts.append(Part(id: "left", label: "Left", milli: max(0, hours.leftMilli), color: Color.white.opacity(0.22)))
    return parts
  }

  var body: some View {
    let parts = parts
    // The plan, or more when extra credits ran past it.
    let total = max(1, max(account.hours.includedMilli, parts.reduce(0) { $0 + $1.milli }))
    // Whole credits that add up to the total; Left keeps the big number's value.
    let shown = CloudBalanceWords(account).wholeParts(parts.map(\.milli), total: parts.reduce(0) { $0 + $1.milli }, fixed: parts.firstIndex { $0.id == "left" })
    VStack(alignment: .leading, spacing: 10) {
      GeometryReader { geo in
        HStack(spacing: 0) {
          ForEach(parts) { part in
            Rectangle()
              .fill(part.color)
              .frame(width: geo.size.width * Double(part.milli) / Double(total))
          }
        }
        .frame(width: geo.size.width, alignment: .leading)
        .background(Color.white.opacity(0.12))
        .clipShape(Capsule())
      }
      .frame(height: 8)
      .accessibilityHidden(true)
      HStack(alignment: .top, spacing: 8) {
        ForEach(Array(parts.enumerated()), id: \.element.id) { index, part in
          VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 5) {
              Circle().fill(part.color).frame(width: 7, height: 7)
              Text(part.label)
                .font(.system(size: 11.5))
                .foregroundStyle(CloudBrandColor.skyText2)
                .fixedSize(horizontal: false, vertical: true)
            }
            Text(shown[index])
              .font(.system(size: 15, weight: .medium))
              .monospacedDigit()
              .foregroundStyle(CloudBrandColor.skyText)
              .fixedSize(horizontal: false, vertical: true)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .accessibilityElement(children: .ignore)
          .accessibilityLabel("\(part.label): \(CloudBalanceWords(account).spelled(part.milli))")
        }
      }
    }
  }
}

/// The computers and Small on the sky: frosted glass, white text. Every
/// line wraps; none is cut off.
struct CloudMiniMeter: View {
  let label: String
  let value: String
  let of: String?
  /// Nil for a count with nothing to fill toward: the meter's row stays, empty, so the two line up.
  let fraction: Double?
  let note: String

  var body: some View {
    VStack(alignment: .leading, spacing: 5) {
      Text(label)
        .font(.system(size: 11.5))
        .foregroundStyle(CloudBrandColor.skyText2)
        .fixedSize(horizontal: false, vertical: true)
      HStack(alignment: .firstTextBaseline, spacing: 4) {
        Text(value)
          .font(.system(size: 19, weight: .medium))
          .foregroundStyle(CloudBrandColor.skyText)
          .lineLimit(1)
          .minimumScaleFactor(0.7)
        if let of {
          Text(of).font(.system(size: 11.5)).foregroundStyle(CloudBrandColor.skyText2)
        }
      }
      if let fraction {
        let percentLeft = (1 - min(1, fraction)) * 100
        ADEKitMeter(
          fraction: fraction,
          color: ADEUsagePressure.color(percentLeft: percentLeft, fallback: CloudBrandColor.violetLight)
        )
      } else {
        ADEKitMeter(fraction: 0, color: ADEKit.fill).hidden().accessibilityHidden(true)
      }
      Text(note)
        .font(.system(size: 11))
        .foregroundStyle(CloudBrandColor.skyText2)
        .fixedSize(horizontal: false, vertical: true)
    }
    .padding(10)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .background(.ultraThinMaterial.opacity(0.5), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .background(CloudBrandColor.glass, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(CloudBrandColor.glassEdge, lineWidth: 0.75))
    .accessibilityElement(children: .combine)
  }
}

// MARK: Notices

/// Out of hours, a failed payment, a full disk, what a cheaper plan will
/// free and what it freed, cancelled timed wakes, and the last action's
/// failure (the desktop's `PlanNotices`, in its words).
struct CloudNotices: View {
  @ObservedObject var store: CloudPaneStore
  @ObservedObject private var github = GitHubAccountConnection.shared

  var body: some View {
    VStack(spacing: 8) {
      if let account = store.account {
        if account.billing?.notice == "past_due" {
          ADESettingsNotice(message: "A payment didn't go through, so your plan follows the free plan's limits until it's paid.", tone: .crit)
        } else if account.outOfHours, cloudFreeGithubHoldLine(account) != nil {
          // The GitHub rule holds the free credits, and the hero says why:
          // never "out of credits" here. With no GitHub, its one action.
          if account.freePlan?.github?.state == "no_github" {
            ADESettingsNotice(
              message: "Connect GitHub to start your \(CloudBalanceWords(account).free).",
              tone: .neutral,
              actionTitle: github.connecting ? "Connecting…" : "Connect GitHub"
            ) {
              Task { @MainActor in
                await github.connect()
                if github.state.isConnected { await store.refresh() }
              }
            }
          }
        } else if account.outOfHours {
          ADESettingsNotice(message: CloudBalanceWords(account).outNotice(smallUsesBalance: cloudSmallTierUsingHours(account) != nil), tone: .warn)
        }
        if account.atComputerLimit, let limit = account.computerLimit {
          // Every computer of the plan is taken: a new lane would be refused.
          ADESettingsNotice(message: "\(CloudComputerLimit.headline(limit: limit)) A new lane needs a computer of its own.", tone: .neutral, actionTitle: "Make room") {
            CloudLaneActions.shared.showComputerLimit(CloudComputerLimit(
              message: CloudComputerLimit.headline(limit: limit),
              planId: account.currentPlanId,
              limit: limit,
              total: account.computers?.total,
              lanes: [],
              nextPlan: account.computers?.nextPlan
            ))
          }
        }
        if let cleanup = account.planCleanup, let message = cloudPlanCleanupMessage(cleanup) {
          ADESettingsNotice(message: message, tone: .warn)
        }
        if let done = account.planCleanupDone, let sentence = cloudPlanCleanupDoneSentence(done) {
          ADESettingsNotice(message: "\(Brand.name) freed computers for your plan. \(sentence)", tone: .neutral)
        }
        if let wakes = account.timedWakesCancelled {
          ADESettingsNotice(message: cloudTimedWakesCancelledSentence(wakes, resetsAt: account.billing?.periodEnd, words: CloudBalanceWords(account)), tone: .warn)
        }
        ForEach(account.dueForDeletion, id: \.instanceId) { entry in
          if let held = CloudIdleHeldWords(entry, now: store.now.timeIntervalSince1970 * 1000) {
            CloudIdleHeldCard(store: store, instanceId: entry.instanceId, words: held)
          } else {
            ADESettingsNotice(message: cloudIdleCleanupMessage(entry, now: store.now.timeIntervalSince1970 * 1000), tone: .warn)
          }
        }
      }
      if let error = store.actionError {
        ADESettingsNotice(message: error, tone: .crit, dismiss: { store.actionError = nil })
      }
    }
  }
}

/// A computer the idle cleanup kept because it couldn't save its work
/// (ADE-223): what happened, what ends the hold, "Why?" (closed until
/// tapped), then Keep it and Delete anyway. Delete anyway loses work, so it
/// is always behind one confirm; there is no one-tap or swipe delete.
struct CloudIdleHeldCard: View {
  @ObservedObject var store: CloudPaneStore
  let instanceId: String
  let words: CloudIdleHeldWords
  /// "Why?" open from the start (the fixture screens).
  var whyOpen = false
  @State private var showsWhy: Bool?
  @State private var confirming = false

  private var whyShown: Bool { showsWhy ?? whyOpen }

  var body: some View {
    let machine = store.machine(instanceId)
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      Image(systemName: "exclamationmark.triangle.fill")
        .font(.system(size: 11, weight: .semibold))
        .foregroundStyle(ADEKitTone.warn.color)
      VStack(alignment: .leading, spacing: 8) {
        VStack(alignment: .leading, spacing: 3) {
          Text(words.title)
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(ADEColor.textPrimary)
          Text(words.action)
            .font(.system(size: 13))
            .foregroundStyle(ADEColor.textSecondary)
        }
        .fixedSize(horizontal: false, vertical: true)
        Button {
          withAnimation(.easeOut(duration: 0.18)) { showsWhy = !whyShown }
        } label: {
          HStack(spacing: 4) {
            Text("Why?")
            Image(systemName: "chevron.down")
              .font(.system(size: 10, weight: .semibold))
              .rotationEffect(.degrees(whyShown ? 180 : 0))
          }
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(ADEColor.textPrimary)
          .frame(minHeight: 28)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue(whyShown ? "Open" : "Closed")
        if whyShown {
          VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(words.why.enumerated()), id: \.offset) { _, line in
              Text(line)
                .font(.system(size: 12.5))
                .foregroundStyle(ADEColor.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            }
          }
          .padding(.leading, 10)
          .overlay(alignment: .leading) {
            Rectangle().fill(ADEKit.edge).frame(width: 2)
          }
        }
        // The two answers need the account's own sign-in and the computer's row.
        if let machine, store.canManage {
          HStack(spacing: 8) {
            Button { ADEHaptics.light(); Task { await store.keep(machine) } } label: {
              Label("Keep it", systemImage: "clock.arrow.circlepath")
            }
            .buttonStyle(ADEKitButtonStyle())
            Button(role: .destructive) { confirming = true } label: {
              Label("Delete anyway", systemImage: "trash")
            }
            .buttonStyle(ADEKitButtonStyle(tone: .crit))
          }
          .disabled(store.busy.contains(instanceId))
        }
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, ADEKit.inset)
    .padding(.vertical, 11)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(ADEKitTone.warn.color.opacity(0.07), in: RoundedRectangle(cornerRadius: ADEKit.radius, style: .continuous))
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("Cloud.IdleHeld.\(instanceId)")
    .alert(words.confirmTitle, isPresented: $confirming) {
      Button(CloudIdleHeldWords.confirmLabel, role: .destructive) {
        guard let machine else { return }
        Task { await store.deleteHeld(machine, words: words) }
      }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text(words.confirmBody)
    }
  }
}

// MARK: Lanes and computers

struct CloudLanesCard: View {
  @ObservedObject var store: CloudPaneStore
  var pushes: Bool
  /// The lanes ADE kept without a computer, every project's: they list under the computers.
  @ObservedObject private var cloudStore = AccountCloudStore.shared

  private var hint: String? {
    guard let computers = store.account?.computers else { return nil }
    return "\(computers.total) \(computers.total == 1 ? "computer" : "computers") · \(computers.awake) awake"
  }

  var body: some View {
    // An unread list is not an empty one: the server's sentence, no count.
    let unread = store.machines.isEmpty ? store.instancesError : nil
    ADEKitCard(title: "Lanes and computers", symbol: "desktopcomputer", count: unread == nil ? "\(store.machines.count)" : nil, hint: unread == nil ? hint : nil, flush: true) {
      if let unread {
        ADESettingsNotice(message: unread, tone: .warn, actionTitle: "Try again") {
          Task { await store.reload() }
        }
        .padding(.horizontal, ADEKit.inset)
        .padding(.bottom, ADEKit.inset)
        // Every branch keeps the block: it shows nothing when empty, and its pull and first-look reads live in it.
        keptLanes
      } else if store.machines.isEmpty, cloudStore.lanesWithoutComputer.isEmpty, cloudStore.lanesWithoutComputerUnread {
        // The kept lanes couldn't be read: an empty list says nothing.
        ADESettingsNotice(message: "\(Brand.name) couldn't read your cloud lanes without a computer.", tone: .warn, actionTitle: "Try again") {
          Task { await cloudStore.refreshLanesWithoutComputer(using: store.syncService, force: true) }
        }
        .padding(.horizontal, ADEKit.inset)
        .padding(.bottom, ADEKit.inset)
        keptLanes
      } else if store.machines.isEmpty, cloudStore.lanesWithoutComputer.isEmpty {
        Text("No cloud lanes yet. Pick \(Brand.cloudName) under Run on when you send a message: \(Brand.name) makes a computer for the lane, and it shows here.")
          .font(.system(size: 13))
          .foregroundStyle(ADEColor.textSecondary)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, ADEKit.inset)
          .padding(.bottom, ADEKit.inset)
        keptLanes
      } else {
        VStack(spacing: 0) {
          ForEach(Array(store.machines.enumerated()), id: \.element.id) { index, machine in
            if index > 0 { ADESettingsHairline() }
            row(machine)
          }
        }
        keptLanes
      }
    }
  }

  /// Lanes whose computer ADE removed while it kept the lane (every
  /// project's, as the computers above are), each with "New computer".
  private var keptLanes: some View {
    CloudKeptLanesBlock(
      origin: nil,
      refreshToken: store.refreshes,
      onComputerUp: { await store.load() },
      insets: EdgeInsets(top: store.machines.isEmpty ? 0 : 8, leading: ADEKit.inset, bottom: ADEKit.inset, trailing: ADEKit.inset),
      opensChats: false
    )
  }

  @ViewBuilder
  private func row(_ machine: CloudPhoneMachine) -> some View {
    let rowView = CloudMachineRow(
      machine: machine,
      tier: cloudPhoneTier(of: machine, in: store.tiers),
      words: CloudBalanceWords(store.account),
      idle: store.account?.dueForDeletion.first { $0.instanceId == machine.instanceId },
      now: store.now,
      busy: store.busy.contains(machine.instanceId)
    )
    if pushes {
      // A link that carries its page, not a value: Settings' stack keeps a
      // `[String]` path, which can't hold a machine, so a value link there
      // did nothing.
      NavigationLink { CloudMachineScreen(store: store, instanceId: machine.instanceId) } label: { rowView }
        .buttonStyle(ADEKitRowButtonStyle())
    } else {
      Button {
        ADEHaptics.light()
        store.selectedId = machine.instanceId
      } label: { rowView }
        .buttonStyle(ADEKitRowButtonStyle())
        .background(store.selected?.instanceId == machine.instanceId ? ADEColor.accent.opacity(0.12) : Color.clear)
    }
  }
}

struct CloudMachineRow: View {
  let machine: CloudPhoneMachine
  let tier: CloudPhoneTier?
  let words: CloudBalanceWords
  var idle: CloudPhoneAccount.IdleCleanup? = nil
  let now: Date
  var busy = false
  /// The phone's own read carries what each computer costs now (Pricing v3).
  @ObservedObject private var accountStore = AccountCloudStore.shared

  /// "Medium · 8/h with ads", "Large · 25/h · CLI session", "Mac · 4/min with ads" while it is awake
  /// under Pricing v3; today's line otherwise (asleep: the state word says it).
  private var line: String {
    let base = cloudMachineLine(machine, tier: tier, now: now, words: words)
    guard machine.isAwake, let adWords = CloudAdPriceWords(accountStore.account),
          let listed = adWords.pricing.computer(machine.instanceId) else { return base }
    // The server lists a Mac's price per hour; a Mac is priced by the minute ("Mac · 4/min with ads").
    let price = CloudShownPrice(computer: listed, mac: machine.isMac)
    let label = machine.isMac ? "Mac" : tier?.label ?? machine.size ?? ""
    let parts = [label, adWords.compactPriceNow(price), adWords.shortReason(price)].compactMap { $0 }.filter { !$0.isEmpty }
    return parts.joined(separator: " · ")
  }

  var body: some View {
    HStack(spacing: 12) {
      Group {
        if machine.isMac {
          CloudKindLogo(mac: true, size: 14).foregroundStyle(ADEColor.textSecondary)
        } else if let tier {
          CloudSizeIcon(tierId: tier.id, height: 11)
        } else {
          CloudKindLogo(mac: false, size: 14).foregroundStyle(ADEColor.textSecondary)
        }
      }
        .frame(width: 28, height: 28)
        .background(ADEKit.track, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
      VStack(alignment: .leading, spacing: 3) {
        HStack(spacing: 6) {
          Text(machine.displayName)
            .font(.system(size: 15, weight: .medium))
            .foregroundStyle(ADEColor.textPrimary)
            .lineLimit(1)
          if let mark = cloudMachineMark(machine, idle: idle, now: now) {
            ADEKitTag(text: mark.text, tone: mark.tone)
          }
        }
        Text(line)
          .font(.system(size: 12.5))
          .foregroundStyle(ADEColor.textSecondary)
          .lineLimit(1)
      }
      .layoutPriority(1)
      Spacer(minLength: 8)
      if busy {
        ProgressView()
      } else {
        VStack(alignment: .trailing, spacing: 3) {
          HStack(spacing: 5) {
            ADEKitDot(tone: cloudStateTone(machine))
            Text(machine.stateLabel)
              .font(.system(size: 12.5))
              .foregroundStyle(ADEColor.textSecondary)
          }
          let lastRun = cloudLastRun(machine, now: now)
          if !lastRun.isEmpty && !machine.isAwake {
            Text(lastRun)
              .font(.system(size: 11.5))
              .foregroundStyle(ADEColor.textMuted)
          }
        }
        .fixedSize()
      }
    }
    .padding(.horizontal, ADEKit.inset)
    .padding(.vertical, 10)
    .frame(maxWidth: .infinity, minHeight: 56, alignment: .leading)
    .contentShape(Rectangle())
    .accessibilityElement(children: .combine)
  }
}

// MARK: Sizes

/// The four sizes (`CloudSizeCards.tsx`), one row each, read at a glance:
/// the hours left as time on that size (big; "Unlimited" on Small, which
/// never uses hours unless the catalog rates it), CPU · memory, and "Full computer" where it is one.
/// Never a multiplier and never disk. The desktop screen every size has is
/// said once in the hint (one line: the kit hint does not wrap); what a size runs is read out.
struct CloudSizesCard: View {
  let account: CloudPhoneAccount
  let tiers: [CloudPhoneTier]
  /// The phone's own read carries `pricing` (both prices) for this phone's country.
  @ObservedObject private var accountStore = AccountCloudStore.shared

  private var leftMilli: Int { account.hoursLeftMilli }
  private var words: CloudBalanceWords { CloudBalanceWords(account) }

  var body: some View {
    if !tiers.isEmpty {
      ADEKitCard(title: accountStore.account?.pricing != nil ? "Sizes and prices" : "Sizes", symbol: "cpu", hint: "Every size has a screen the agent can use.", flush: true) {
        VStack(spacing: 0) {
          ForEach(Array(tiers.enumerated()), id: \.element.id) { index, tier in
            if index > 0 { ADESettingsHairline() }
            row(tier)
          }
          // The DAEX Cloud Mac, while the catalog offers one, then the iPhone: each priced like a size.
          if let offer = account.macOffer {
            ADESettingsHairline()
            macRow(offer)
          }
          // Pricing v3: the iPhone's price lives here too, while the account has the iPhone.
          if account.phoneOn, let adWords = CloudAdPriceWords(account), let rates = account.catalog?.phone {
            ADESettingsHairline()
            phoneRow(adWords, pair: CloudRatePair(fullMilli: rates.milliPerMinute, adMilli: rates.adMilliPerMinute))
          }
        }
      }
    }
  }

  /// The DAEX Cloud Mac beside the sizes, only while the catalog offers one:
  /// its one shape, its price (both prices under Pricing v3), and the credits
  /// left (plan and invites) as time on it at the price paid now.
  private func macRow(_ offer: CloudMacOffer) -> some View {
    let adWords = CloudAdPriceWords(account)
    return HStack(alignment: .center, spacing: 12) {
      Image(systemName: "apple.logo")
        .font(.system(size: 13, weight: .medium))
        .foregroundStyle(CloudBrandColor.mark)
        .frame(width: 28, height: 28)
        .background(CloudBrandColor.violet.opacity(0.12), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
      VStack(alignment: .leading, spacing: 3) {
        Text(CloudMacWords.name)
          .font(.system(size: 15, weight: .semibold))
          .foregroundStyle(ADEColor.textPrimary)
          .lineLimit(2)
          .fixedSize(horizontal: false, vertical: true)
        Text(CloudMacWords.shapeText(offer))
          .font(.system(size: 12.5))
          .foregroundStyle(ADEColor.textSecondary)
        Text(adWords != nil ? CloudMacWords.rateText(offer, words: words, ad: adWords) : "Uses \(CloudMacWords.rateText(offer, words: words)) · starts \(CloudMacWords.startWords)")
          .font(.system(size: 12))
          .foregroundStyle(ADEColor.textMuted)
          .fixedSize(horizontal: false, vertical: true)
      }
      Spacer(minLength: 8)
      VStack(alignment: .trailing, spacing: 0) {
        Text(CloudMacWords.timeAt(offer, leftMilli: leftMilli, ad: adWords))
          .font(.system(size: adWords != nil ? 24 : 20, weight: .semibold))
          .monospacedDigit()
          .foregroundStyle(CloudBrandColor.mark)
          .lineLimit(1)
          .minimumScaleFactor(0.6)
        Text("left on it")
          .font(.system(size: 11))
          .foregroundStyle(ADEColor.textMuted)
      }
    }
    .padding(.horizontal, ADEKit.inset)
    .padding(.vertical, 11)
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
    .accessibilityHint(offer.summary ?? CloudMacWords.name)
  }

  private func facts(_ tier: CloudPhoneTier) -> String {
    tier.specs.joined(separator: " · ")
  }

  /// The DAEX Cloud iPhone as a row: both prices from the catalog, and the
  /// minutes the credits left buy at the price it has now (a live phone's own
  /// price, else the ad price while ads are on).
  private func phoneRow(_ adWords: CloudAdPriceWords, pair: CloudRatePair) -> some View {
    let ads = adWords.pricing.showsTwoPrices && adWords.pricing.ads.on
    let rateNow = adWords.pricing.phone.map { Double($0.rateMilli) } ?? (ads ? pair.adMilli : pair.fullMilli)
    let minutes = rateNow > 0 ? Int((Double(leftMilli) / rateNow).rounded(.down)) : nil
    return HStack(alignment: .center, spacing: 12) {
      Image(systemName: "iphone")
        .font(.system(size: 13, weight: .medium))
        .foregroundStyle(CloudBrandColor.mark)
        .frame(width: 28, height: 28)
        .background(CloudBrandColor.violet.opacity(0.12), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
      VStack(alignment: .leading, spacing: 3) {
        Text("\(Brand.cloudName) iPhone")
          .font(.system(size: 15, weight: .semibold))
          .foregroundStyle(ADEColor.textPrimary)
          .lineLimit(2)
          .fixedSize(horizontal: false, vertical: true)
        Text("An iPhone simulator for your agents")
          .font(.system(size: 12.5))
          .foregroundStyle(ADEColor.textSecondary)
        // A live phone's own price (the one the minutes count), else the catalog's.
        Text(adWords.pricing.phone.map { adWords.priceNow(CloudShownPrice(phone: $0)) } ?? adWords.rate(pair, unit: .minute))
          .font(.system(size: 12))
          .foregroundStyle(ADEColor.textMuted)
          .fixedSize(horizontal: false, vertical: true)
      }
      Spacer(minLength: 8)
      VStack(alignment: .trailing, spacing: 0) {
        Text(minutes.map { "\($0.formatted(.number.locale(Locale(identifier: "en_US")))) min" } ?? "Unlimited")
          .font(.system(size: minutes == nil ? 18 : 24, weight: .semibold))
          .monospacedDigit()
          .foregroundStyle(CloudBrandColor.mark)
          .lineLimit(1)
          .minimumScaleFactor(0.6)
        Text(minutes == nil ? "this month" : "left on it")
          .font(.system(size: 11))
          .foregroundStyle(ADEColor.textMuted)
      }
    }
    .padding(.horizontal, ADEKit.inset)
    .padding(.vertical, 11)
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
  }

  private func row(_ tier: CloudPhoneTier) -> some View {
    HStack(alignment: .center, spacing: 12) {
      CloudSizeIcon(tierId: tier.id, height: 11)
        .frame(width: 28, height: 28)
        .background(CloudBrandColor.violet.opacity(0.12), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
      VStack(alignment: .leading, spacing: 3) {
        // The name never breaks; the tag goes under it when it doesn't fit beside it.
        let name = Text(tier.label)
          .font(.system(size: 15, weight: .semibold))
          .foregroundStyle(ADEColor.textPrimary)
          .lineLimit(1).fixedSize()
        if tier.full {
          ViewThatFits(in: .horizontal) {
            HStack(spacing: 6) { name; ADEKitTag(text: "Full computer").fixedSize() }
            VStack(alignment: .leading, spacing: 4) { name; ADEKitTag(text: "Full computer").fixedSize() }
          }
        } else {
          name
        }
        Text(facts(tier))
          .font(.system(size: 12.5))
          .foregroundStyle(ADEColor.textSecondary)
        // Pricing v3: both prices ("8 credits an hour with ads · 10 with no ads").
        Text(CloudAdPriceWords(account).map { $0.rate(tier.ratePair) } ?? words.uses(tier))
          .font(.system(size: 12))
          .foregroundStyle(ADEColor.textMuted)
          .fixedSize(horizontal: false, vertical: true)
      }
      Spacer(minLength: 8)
      // What the credits left buy at the price paid now (the ad price while ads are on).
      let now = tier.atPriceNow(cloudPricing())
      VStack(alignment: .trailing, spacing: 0) {
        Text(now.hoursLeftLabel(leftMilli))
          .font(.system(size: now.usesHours ? 24 : 18, weight: .semibold))
          .monospacedDigit()
          .foregroundStyle(CloudBrandColor.mark)
          .lineLimit(1)
          .minimumScaleFactor(0.7)
        Text(now.usesHours ? "left on it" : "this month")
          .font(.system(size: 11))
          .foregroundStyle(ADEColor.textMuted)
      }
    }
    .padding(.horizontal, ADEKit.inset)
    .padding(.vertical, 11)
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
    .accessibilityHint("\(tier.runs). \(tier.atPriceNow(cloudPricing()).hoursLine(leftMilli: leftMilli, words: words)).")
  }
}

// MARK: Invite friends

/// "Invite friends, get free cloud hours" (`CloudInvite.tsx`): the person's
/// own link with Copy and Share, friends joined, hours earned, rewards left,
/// and, while they may, a box for someone else's invite. Sharing a link is
/// not a purchase; nothing here sells hours.
struct CloudInviteCard: View {
  let referral: CloudPhoneReferral
  let syncService: SyncService
  /// The account's unit: rewards are hours, or credits.
  let words: CloudBalanceWords
  let onChanged: () -> Void
  @State private var copied = false

  private var reward: String { words.number(referral.rewardMilli) }

  var body: some View {
    ADEKitCard(title: "Invite friends, get \(words.freeCloud)", symbol: "gift") {
      VStack(alignment: .leading, spacing: 12) {
        Text("When a friend you invite runs their first chat on \(Brand.cloudName), you both get \(reward) \(words.free). They never expire, and they're used after your plan's \(words.unit).")
          .font(.system(size: 13))
          .foregroundStyle(ADEColor.textSecondary)
          .fixedSize(horizontal: false, vertical: true)
        Text(referral.link)
          .font(.adeMono(12.5))
          .foregroundStyle(ADEColor.textPrimary)
          .lineLimit(1)
          .truncationMode(.middle)
          .textSelection(.enabled)
          .frame(maxWidth: .infinity, alignment: .leading)
          .adeKitField(padding: 10)
        HStack(spacing: 8) {
          Button {
            UIPasteboard.general.string = referral.link
            ADEHaptics.light()
            copied = true
            ProductAnalytics.shared.captureInvite(.linkCopied, outcome: "from_dashboard")
          } label: {
            Label(copied ? "Copied" : "Copy link", systemImage: copied ? "checkmark" : "doc.on.doc")
          }
          .buttonStyle(ADEKitButtonStyle(prominent: true))
          if let url = URL(string: referral.link) {
            ShareLink(item: url, subject: Text(Brand.name), message: Text("You both get \(reward) \(words.freeCloud).")) {
              Label("Share", systemImage: "square.and.arrow.up")
            }
            .buttonStyle(ADEKitButtonStyle())
            .simultaneousGesture(TapGesture().onEnded {
              ProductAnalytics.shared.captureInvite(.linkCopied, outcome: "shared_from_dashboard")
            })
          }
        }
        HStack(spacing: 8) {
          stat("Friends joined", "\(referral.friendsJoined)")
          stat("\(words.title) from invites", words.number(referral.hoursEarnedMilli))
          stat("Rewards left", "\(referral.rewardsLeft) of \(referral.rewardLimit)")
        }
        if referral.offersCodeBox {
          VStack(alignment: .leading, spacing: 6) {
            Text("Were you invited?")
              .font(.system(size: 13.5, weight: .semibold))
              .foregroundStyle(ADEColor.textPrimary)
            Text(referral.enterCodeUntil.map { "Paste the link or code by \(cloudDate($0))." } ?? "Paste the link or code.")
              .font(.system(size: 12.5))
              .foregroundStyle(ADEColor.textSecondary)
            CloudInviteCodeBox(syncService: syncService, rewardMilli: referral.rewardMilli, words: words, onDone: { _ in onChanged() })
          }
          .padding(.top, 2)
        } else if referral.hasReferrer {
          Text(referral.referredState == "rewarded"
            ? "You were invited, and you both got \(reward) \(words.unit)."
            : referral.referredState == "refused"
              ? "You were invited, but that invite can't give \(words.unit) on this account."
              : "You were invited. You both get \(reward) \(words.unit) when your first chat runs on \(Brand.cloudName).")
            .font(.system(size: 12.5))
            .foregroundStyle(ADEColor.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
    }
  }

  private func stat(_ label: String, _ value: String) -> some View {
    VStack(alignment: .leading, spacing: 3) {
      Text(label)
        .font(.system(size: 11.5))
        .foregroundStyle(ADEColor.textMuted)
        .lineLimit(2)
        .fixedSize(horizontal: false, vertical: true)
      Text(value)
        .font(.system(size: 16, weight: .medium, design: .monospaced))
        .foregroundStyle(ADEColor.textPrimary)
        .lineLimit(1)
        .minimumScaleFactor(0.7)
    }
    .padding(10)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(ADEKit.track.opacity(0.6), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    .accessibilityElement(children: .combine)
  }
}

/// "Paste an invite link or code": the friend's side of an invite, on the
/// ADE Cloud page and in Settings › Account. A full link, an `ade://` link or
/// the bare code; the server checks every rule and says why it refuses.
struct CloudInviteCodeBox: View {
  let syncService: SyncService
  /// Hours per reward from the referral the caller shows; the answer's own wins.
  let rewardMilli: Int
  /// The account's unit: rewards are hours, or credits.
  let words: CloudBalanceWords
  let onDone: (CloudPhoneReferral?) -> Void
  @State private var code = ""
  @State private var busy = false
  @State private var error: String?
  @State private var accepted: String?

  private var canWrite: Bool { syncService.canInvokeRemoteAction("cloud.write") }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if let accepted {
        Label(accepted, systemImage: "checkmark.circle.fill")
          .font(.system(size: 13, weight: .medium))
          .foregroundStyle(ADEColor.success)
          .fixedSize(horizontal: false, vertical: true)
      } else {
        HStack(spacing: 8) {
          TextField("Paste an invite link or code", text: $code)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .font(.adeMono(13))
            .submitLabel(.go)
            .onSubmit { Task { await submit() } }
            .adeKitField(padding: 10)
            .accessibilityLabel("Invite link or code")
          Button(busy ? "Checking…" : "Add invite") { Task { await submit() } }
            .buttonStyle(ADEKitButtonStyle(prominent: true))
            .disabled(busy || code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !canWrite)
        }
        if let error {
          Text(error)
            .font(.system(size: 12.5))
            .foregroundStyle(ADEColor.danger)
            .fixedSize(horizontal: false, vertical: true)
        } else if !canWrite {
          Text("Add it from a phone that controls \(syncService.machineDisplayName).")
            .font(.system(size: 12))
            .foregroundStyle(ADEColor.textMuted)
        }
      }
    }
  }

  private func submit() async {
    let value = code.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !value.isEmpty, !busy else { return }
    busy = true
    defer { busy = false }
    error = nil
    let outcome = await syncService.redeemCloudInvite(value)
    if outcome.ok {
      ADEHaptics.success()
      let reward = words.number(outcome.referral?.rewardMilli ?? rewardMilli)
      accepted = outcome.rewarded == true
        ? "You both got \(reward) \(words.freeCloud). They never expire."
        : "Invite added. You both get \(reward) \(words.freeCloud) when your first chat runs on \(Brand.cloudName)."
      onDone(outcome.referral)
    } else {
      ADEHaptics.error()
      error = outcome.message ?? "That invite didn't work."
    }
  }
}

// MARK: Agents

struct CloudAgentsCard: View {
  @ObservedObject var store: CloudPaneStore

  var body: some View {
    ADEKitCard(title: "What agents may do alone", symbol: "shield.lefthalf.filled", flush: true) {
      NavigationLink {
        CloudLimitsScreen(store: store)
      } label: {
        ADESettingsRow(
          title: store.limits.map(cloudLimitsPresetName) ?? "…",
          hint: store.limits.map { cloudLimitsSummary($0, words: CloudBalanceWords(store.account)) } ?? store.limitsError ?? "Reading…"
        ) {
          ADESettingsChevron()
        }
      }
      .buttonStyle(ADEKitRowButtonStyle())
    }
  }
}

// MARK: Loading

/// The page before anything is known: the credits card, the Ads card and a
/// few computer rows in their real places and sizes, so nothing jumps when
/// the account arrives. Still: no animation, no timer.
struct CloudPageSkeleton: View {
  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      // The credits card: its dusk sky, the label, the big number and the bar.
      VStack(alignment: .leading, spacing: 14) {
        HStack(spacing: 8) {
          CloudLogo(size: 18, glow: false)
          bar(width: 120, height: 12, on: true)
          Spacer()
          bar(width: 72, height: 10, on: true)
        }
        bar(width: 130, height: 10, on: true)
        bar(width: 170, height: 34, on: true)
        Capsule().fill(Color.white.opacity(0.12)).frame(height: 8)
        HStack(spacing: 24) {
          ForEach(0..<3, id: \.self) { _ in
            VStack(alignment: .leading, spacing: 6) {
              bar(width: 56, height: 9, on: true)
              bar(width: 44, height: 13, on: true)
            }
          }
        }
        bar(width: 230, height: 10, on: true)
      }
      .padding(16)
      .padding(.bottom, 6)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background { CloudSky() }
      .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
      .environment(\.colorScheme, .dark)
      // The Ads card and the computers: rows where they will be.
      card(rows: 1, tall: true)
      card(rows: 3, tall: false)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Reading \(Brand.cloudName)")
  }

  private func bar(width: CGFloat, height: CGFloat, on sky: Bool) -> some View {
    RoundedRectangle(cornerRadius: height / 2, style: .continuous)
      .fill(sky ? Color.white.opacity(0.16) : ADEKit.track)
      .frame(width: width, height: height)
  }

  private func card(rows: Int, tall: Bool) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 10) {
        RoundedRectangle(cornerRadius: 7, style: .continuous).fill(ADEKit.track).frame(width: 28, height: 28)
        bar(width: 110, height: 12, on: false)
        Spacer()
      }
      .padding(.horizontal, ADEKit.inset)
      .padding(.vertical, 12)
      ForEach(0..<rows, id: \.self) { index in
        if index > 0 || !tall { ADESettingsHairline() }
        VStack(alignment: .leading, spacing: 7) {
          bar(width: tall ? 250 : 150, height: 11, on: false)
          bar(width: tall ? 210 : 110, height: 9, on: false)
          if tall { bar(width: 230, height: 9, on: false) }
        }
        .padding(.horizontal, ADEKit.inset)
        .padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
      }
    }
    .adeKitCard(padding: nil)
  }
}
