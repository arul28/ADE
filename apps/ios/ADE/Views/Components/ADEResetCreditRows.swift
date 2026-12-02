import SwiftUI

// The banked limit-reset rows, in one place.
//
// Two surfaces spend a reset — the Work Limits module and the Settings Usage
// page — and they used to carry a line-for-line copy of the row, the spend
// state, and the spend call. Two copies of a mutation is two chances to drift:
// one surface gaining a confirmation, a haptic, or a fixed capability gate
// while the other quietly keeps the old behaviour. The row lives here so both
// call sites are one line and one edit reaches both.

// MARK: - Words

/// What each kind of reset is called and does, in the user's words.
///
/// Mirrors `apps/desktop/src/shared/usageResetCredit.ts` (`RESET_KIND_NAME`,
/// `RESET_KIND_EFFECT`, `RESET_KIND_DONE_TEXT`, `RESET_BLOCK_TEXT`) and the
/// desktop's `UsageResetCredits.tsx`, so a reset is never called two things on
/// two surfaces. Change both together.
enum ResetCreditKindText {
  /// The name of a reset from a host that sends no kinds.
  static let legacyName = "Limit reset"
  /// What a reset from a host that sends no kinds does.
  static let legacyEffect = "Clears this account's limits now."

  static func name(_ kind: MobileUsageResetCreditGroup.Kind?) -> String {
    switch kind {
    case .fable: return "Fable reset"
    case .session: return "5-hour reset"
    case .weekly: return "Weekly reset"
    case .full: return "Full reset"
    case nil: return legacyName
    }
  }

  static func effect(_ kind: MobileUsageResetCreditGroup.Kind?, givesBackPercent: Double? = nil) -> String {
    switch kind {
    case .fable:
      if let percent = givesBackPercent, percent > 0 {
        return "Gives back what Fable used this week, about \(Int(percent))% of your weekly limit. It does not reset the whole week."
      }
      return "Gives back what Fable used this week. It does not reset the whole week."
    case .session: return "Clears your 5-hour limit."
    case .weekly: return "Clears your weekly limit."
    case .full: return "Clears your 5-hour and weekly limits."
    case nil: return legacyEffect
    }
  }

  /// What the person reads after a reset of this kind went through.
  static func done(_ kind: MobileUsageResetCreditGroup.Kind) -> String {
    switch kind {
    case .fable: return "Fable reset used. What Fable used is back in your weekly limit."
    case .session: return "5-hour reset used. Your 5-hour limit is clear."
    case .weekly: return "Weekly reset used. Your weekly limit is clear."
    case .full: return "Full reset used. Your limits are clear."
    }
  }

  /// Why a banked reset cannot be spent now, as one short line.
  static func blocked(_ block: MobileUsageResetCreditGroup.Block) -> String {
    switch block {
    case .cooldown: return "Cooling down. Try again in a minute."
    case .blockedFiveHour: return "Can't be used while you're at your 5-hour limit."
    case .blockedSevenDay: return "Can't be used while you're at your weekly limit."
    case .blockedModel: return "Can't be used while you're at a model limit."
    case .blockedOther: return "Can't be used while you're at another limit it doesn't refill."
    case .cannotClear: return "Doesn't refill the limit you've reached."
    case .needsLimit: return "Usable once you reach a limit it refills."
    case .paused: return "Paused for now."
    case .unavailable: return "Can't be used right now."
    }
  }

  /// "a Fable reset": the kind inside a sentence (`resetKindSpoken`).
  static func spoken(_ kind: MobileUsageResetCreditGroup.Kind?) -> String {
    switch kind {
    case .fable: return "a Fable reset"
    case .session: return "a 5-hour reset"
    case .weekly: return "a weekly reset"
    case .full: return "a full reset"
    case nil: return "a limit reset"
    }
  }

  /// "Use a Fable reset now?"
  static func confirmTitle(_ kind: MobileUsageResetCreditGroup.Kind?) -> String {
    "Use \(spoken(kind)) now?"
  }

  /// The limit this reset refills, before and after, in "left" like the meters
  /// above it; the effect sentence when there is no reading of that limit.
  /// Mirrors `resetCreditPreview` and the desktop's preview line.
  static func confirmBody(_ group: ADEResetCreditGroupView, used: ADEResetCreditUsedNow) -> String {
    func left(_ usedPercent: Double) -> Int { 100 - Int(max(0, min(100, usedPercent.rounded()))) }
    switch group.kind {
    case .session:
      if let fiveHour = used.fiveHour { return "5-hour: \(left(fiveHour))% left → 100% left." }
    case .weekly, .full:
      if let weekly = used.weekly { return "Weekly: \(left(weekly))% left → 100% left." }
    case .fable:
      if let weekly = used.weekly, let back = group.givesBackPercent {
        return "Weekly: \(left(weekly))% left → about \(left(weekly - back))% left."
      }
    case nil:
      break
    }
    return effect(group.kind, givesBackPercent: group.givesBackPercent)
  }

  /// "Expires Mar 9", with the year when it is not this year.
  static func expiry(_ iso: String?, now: Date = Date()) -> String? {
    guard let date = adeUsageParseISODate(iso) else { return nil }
    let calendar = Calendar.current
    let formatter = DateFormatter()
    formatter.setLocalizedDateFormatFromTemplate(
      calendar.component(.year, from: date) == calendar.component(.year, from: now) ? "MMMd" : "yMMMd"
    )
    return "Expires \(formatter.string(from: date))"
  }
}

// MARK: - Model

/// One kind of banked reset on one account, as the row shows it. `kind` is nil
/// for a host that sends only a count: that becomes one spendable "Limit
/// reset", so its credit is not lost.
struct ADEResetCreditGroupView: Identifiable, Equatable {
  var id: String { kind?.rawValue ?? "legacy" }
  var kind: MobileUsageResetCreditGroup.Kind?
  var count: Int
  var expiresAt: String?
  var givesBackPercent: Double?
  var blocked: MobileUsageResetCreditGroup.Block?
  /// For a spendable kind: how many of `count` cannot be spent now.
  var waiting: Int = 0
  var next: Bool
}

/// How many resets can be spent now and how many wait, over every kind
/// (`resetGroupCounts` on desktop).
func resetCreditCounts(_ groups: [ADEResetCreditGroupView]) -> (available: Int, waiting: Int) {
  groups.reduce(into: (available: 0, waiting: 0)) { total, group in
    let waits = group.blocked != nil ? group.count : min(group.count, group.waiting)
    total.available += group.count - waits
    total.waiting += waits
  }
}

/// The used percent of an account's 5-hour and weekly limits right now.
struct ADEResetCreditUsedNow: Equatable {
  var fiveHour: Double?
  var weekly: Double?
}

/// The groups to show for one account, or an empty list.
func resetCreditGroups(_ credits: MobileUsageResetCredits?) -> [ADEResetCreditGroupView] {
  guard let credits else { return [] }
  if let groups = credits.groups, !groups.isEmpty {
    return groups.map {
      ADEResetCreditGroupView(
        kind: $0.kind,
        count: $0.count,
        expiresAt: $0.expiresAt,
        givesBackPercent: $0.givesBackPercent,
        blocked: $0.blocked,
        waiting: $0.waiting ?? 0,
        next: $0.next == true
      )
    }
  }
  guard credits.availableCount > 0 else { return [] }
  return [ADEResetCreditGroupView(
    kind: nil,
    count: credits.availableCount,
    expiresAt: credits.nextExpiresAt,
    givesBackPercent: nil,
    blocked: nil,
    next: true
  )]
}

/// The accounts on `provider` that have a reset banked, spendable or not.
///
/// Codex and Claude both grant banked resets; a provider that does not, or a
/// host that predates the `resetCredits` field, gets an empty list and renders
/// nothing. A reset that cannot be spent now still shows, dimmed, with its
/// reason. A macOS host withholds Claude's control because its OAuth token
/// lives in the Keychain, which ADE will not read unattended. A login signed in
/// only on another machine is never offered: the host cannot spend it.
func resetCreditAccounts(
  in snapshot: MobileUsageQuotaSnapshot,
  provider: String
) -> [MobileUsageAccount] {
  (snapshot.accounts ?? []).filter {
    $0.provider == provider
      && $0.notSignedInHere != true
      && !resetCreditGroups($0.resetCredits).isEmpty
  }
}

/// What a reset row calls its account: the email, never the internal id.
func resetCreditAccountName(_ account: MobileUsageAccount) -> String {
  let email = account.email?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  return email.isEmpty ? "Signed in, no email" : email
}

/// The account's 5-hour and weekly used percent, from this provider's windows.
func resetCreditUsedNow(
  accountId: String,
  windows: [MobileUsageQuotaWindow],
  now: Date = Date()
) -> ADEResetCreditUsedNow {
  var used = ADEResetCreditUsedNow()
  for window in windows where window.accountId == accountId {
    let percent = adeUsageDisplayPercentUsed(window, now: now)
    if window.windowType == "five_hour" { used.fiveHour = percent }
    else if window.windowType == "weekly" { used.weekly = percent }
  }
  return used
}

// MARK: - Rows

/// One row per kind of banked reset: what it is, what it does, when it
/// lapses, and either the way to spend it or why it cannot be spent now.
///
/// "Use one" asks first: the confirmation says what the limit is now and what
/// it becomes. The outcome replaces the account's buttons rather than sitting
/// beside them: the reset is gone either way, and a live button invites a
/// second spend.
///
/// Outcomes are keyed by account, not held view-wide — a provider can expose
/// more than one account with resets banked, and a single outcome would
/// wrongly replace every account's buttons after one spend.
struct ADEResetCreditRows: View {
  /// Accounts on this provider with a reset banked. Empty renders nothing.
  let accounts: [MobileUsageAccount]
  /// This provider's limit windows, for the confirmation's before and after.
  var windows: [MobileUsageQuotaWindow] = []
  /// Under the account's own limit rows: one "Resets" row that opens the
  /// kinds, and no email line (the rows above already name the account).
  /// False for an account with no limit rows: its name and kinds show open.
  /// One view for both, so the spend, the alert and the outcomes stay in one place.
  var collapsible: Bool = false
  #if DEBUG
  /// Previews only: skips the live capability check. Not in Release builds.
  @Environment(\.adeResetCreditPreviewCanSpend) private var canSpendOverride
  #endif

  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @State private var spendingAccountIds: Set<String> = []
  @State private var resetOutcomes: [String: String] = [:]
  @State private var pending: PendingSpend?
  @State private var expandedIds: Set<String> = []
  @Environment(\.adeUsageTextScale) private var usageScale
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private struct PendingSpend: Equatable {
    var accountId: String
    var kind: MobileUsageResetCreditGroup.Kind?
    var title: String
    var message: String
  }

  private var canSpend: Bool {
    #if DEBUG
    if let canSpendOverride { return canSpendOverride }
    #endif
    return syncService.canInvokeRemoteAction("usage.consumeResetCredit")
  }

  /// Results for accounts that are no longer listed: using the last reset
  /// empties the account's resets, and its answer must still show.
  private var unlistedOutcomes: [(id: String, text: String)] {
    resetOutcomes
      .filter { entry in !accounts.contains { $0.id == entry.key } }
      .sorted { $0.key < $1.key }
      .map { (id: $0.key, text: $0.value) }
  }

  var body: some View {
    if !accounts.isEmpty || !unlistedOutcomes.isEmpty {
      VStack(alignment: .leading, spacing: 10) {
        ForEach(accounts) { account in
          accountRows(account)
        }
        ForEach(unlistedOutcomes, id: \.id) { outcome in
          outcomeText(outcome.text)
        }
      }
      // An alert, not a confirmation dialog: the dialog becomes a popover on a
      // wide screen and drops "Save for later". The alert always shows both.
      .alert(
        pending?.title ?? "",
        isPresented: Binding(
          get: { pending != nil },
          set: { if !$0 { pending = nil } }
        ),
        presenting: pending
      ) { spend in
        Button("Use now") {
          Task { await spendResetCredit(accountId: spend.accountId, kind: spend.kind) }
        }
        Button("Save for later", role: .cancel) {}
      } message: { spend in
        Text(spend.message)
      }
    }
  }

  @ViewBuilder
  private func accountRows(_ account: MobileUsageAccount) -> some View {
    let groups = resetCreditGroups(account.resetCredits)
    let nextGroup = groups.first { $0.next }
    let outcome = workUsageResetOutcome(accountId: account.id, outcomes: resetOutcomes)
    let expanded = !collapsible || expandedIds.contains(account.id)
    VStack(alignment: .leading, spacing: 8) {
      if collapsible {
        summaryRow(account: account, groups: groups, expanded: expanded)
      }
      if expanded {
        ForEach(groups) { group in
          groupRow(account: account, group: group, nextGroup: nextGroup, showsAction: outcome == nil)
        }
      }
      if let outcome {
        outcomeText(outcome)
      }
    }
  }

  private func outcomeText(_ text: String) -> some View {
    Text(text)
      .font(ADEUsageType.microFont())
      .foregroundStyle(ADEColor.textSecondary)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.leading, 21)
  }

  /// "Resets · 3 available · 1 waiting", shaped like the limit meters above
  /// it. Tapping it opens what each kind does.
  private func summaryRow(account: MobileUsageAccount, groups: [ADEResetCreditGroupView], expanded: Bool) -> some View {
    let (available, waiting) = resetCreditCounts(groups)
    // Green only when a reset can be spent now and the account is at a limit:
    // any of its limits, a model limit included (desktop `UsageAccountRow`).
    let now = Date()
    let atLimit = windows.contains { $0.accountId == account.id && adeUsageDisplayPercentUsed($0, now: now) >= 100 }
    let ready = atLimit && groups.contains { $0.next && $0.blocked == nil }
    return Button {
      if reduceMotion {
        toggle(account.id)
      } else {
        withAnimation(.easeOut(duration: 0.18)) { toggle(account.id) }
      }
    } label: {
      HStack(spacing: 5) {
        Image(systemName: "arrow.counterclockwise")
          .font(.system(size: 10, weight: .semibold))
          .foregroundStyle(ADEColor.textSecondary)
        Text("Resets")
          .font(ADEUsageType.microFont(.medium, scale: usageScale))
          .foregroundStyle(ADEColor.textPrimary.opacity(0.78))
        Spacer(minLength: 4)
        if available > 0 {
          Text("\(available)")
            .font(ADEUsageType.microFont(.semibold, scale: usageScale).monospacedDigit())
            .foregroundStyle(ready ? ADEColor.success : ADEColor.textPrimary)
          Text("available")
            .font(ADEUsageType.microFont(scale: usageScale))
            .foregroundStyle(ADEColor.textMuted)
        }
        if available > 0 && waiting > 0 {
          Text("·")
            .font(ADEUsageType.microFont(scale: usageScale))
            .foregroundStyle(ADEColor.textMuted)
        }
        if waiting > 0 {
          Text("\(waiting) waiting")
            .font(ADEUsageType.microFont(scale: usageScale).monospacedDigit())
            .foregroundStyle(ADEColor.textMuted)
        }
        Image(systemName: "chevron.down")
          .font(.system(size: 9, weight: .semibold))
          .foregroundStyle(ADEColor.textMuted)
          .rotationEffect(.degrees(expanded ? 180 : 0))
          .padding(.leading, 2)
      }
      .frame(minHeight: 32)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Resets, \(available) available\(waiting > 0 ? ", \(waiting) waiting" : "")")
    .accessibilityHint(expanded ? "Hides the resets." : "Shows each reset and what it does.")
    .accessibilityAddTraits(.isButton)
  }

  private func toggle(_ accountId: String) {
    if expandedIds.contains(accountId) {
      expandedIds.remove(accountId)
    } else {
      expandedIds.insert(accountId)
    }
  }

  /// Why this kind cannot be spent now, when it cannot. The provider spends
  /// resets in its own order, so a usable kind that is not next waits.
  private func blockReason(for group: ADEResetCreditGroupView, nextGroup: ADEResetCreditGroupView?) -> String? {
    if let block = group.blocked { return ResetCreditKindText.blocked(block) }
    if !group.next, let nextGroup { return "\(ResetCreditKindText.name(nextGroup.kind)) is used first." }
    if !canSpend { return "Use it on the computer." }
    return nil
  }

  private func groupRow(
    account: MobileUsageAccount,
    group: ADEResetCreditGroupView,
    nextGroup: ADEResetCreditGroupView?,
    showsAction: Bool
  ) -> some View {
    let reason = blockReason(for: group, nextGroup: nextGroup)
    let name = ResetCreditKindText.name(group.kind)
    return HStack(alignment: .top, spacing: 8) {
      Image(systemName: "arrow.counterclockwise.circle")
        .font(.system(size: 13))
        .foregroundStyle(ADEColor.textSecondary)
        .padding(.top, 1)
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 5) {
          Text(name)
            .font(ADEUsageType.detailFont(.medium))
            .foregroundStyle(ADEColor.textPrimary)
          Text("× \(group.count)")
            .font(ADEUsageType.microFont(.medium).monospacedDigit())
            .foregroundStyle(ADEColor.textMuted)
            .accessibilityLabel("\(group.count) left")
        }
        if !collapsible {
          Text(resetCreditAccountName(account))
            .font(ADEUsageType.microFont())
            .foregroundStyle(ADEColor.textMuted)
            .lineLimit(1)
            .truncationMode(.middle)
        }
        Text(ResetCreditKindText.effect(group.kind, givesBackPercent: group.givesBackPercent)
          + (group.blocked == nil && group.waiting > 0 ? " \(group.waiting) of these can't be used yet." : ""))
          .font(ADEUsageType.microFont())
          .foregroundStyle(ADEColor.textSecondary)
          .fixedSize(horizontal: false, vertical: true)
        if let expiry = ResetCreditKindText.expiry(group.expiresAt) {
          Text(expiry)
            .font(ADEUsageType.microFont())
            .foregroundStyle(ADEColor.textMuted)
        }
        if let reason, showsAction {
          Text(reason)
            .font(ADEUsageType.microFont(.medium))
            .foregroundStyle(ADEColor.textMuted)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      .opacity(reason != nil && showsAction ? 0.6 : 1)
      Spacer(minLength: 4)
      if showsAction {
        Button("Use one") {
          pending = PendingSpend(
            accountId: account.id,
            kind: group.kind,
            title: ResetCreditKindText.confirmTitle(group.kind),
            message: ResetCreditKindText.confirmBody(
              group,
              used: resetCreditUsedNow(accountId: account.id, windows: windows)
            )
          )
        }
        .buttonStyle(ADEKitButtonStyle())
        .disabled(reason != nil || spendingAccountIds.contains(account.id))
        .opacity(reason != nil ? 0.45 : 1)
        .accessibilityLabel("Use one \(name)")
        .accessibilityHint(reason ?? ResetCreditKindText.effect(group.kind, givesBackPercent: group.givesBackPercent))
      }
    }
    .frame(minHeight: 44, alignment: .top)
  }

  /// The host names the outcome; the phone only phrases it — the same helper
  /// the chat's reset-credit notice uses, so one server answer never reads two
  /// different ways across the surfaces that can spend a reset. A reset that
  /// did not happen is never reported as one.
  @MainActor
  private func spendResetCredit(accountId: String, kind: MobileUsageResetCreditGroup.Kind?) async {
    // The spend claims whatever the provider uses next. If a new reading
    // changed that while the alert was open, the alert named the wrong reset:
    // spend nothing, and the rows show the new state.
    let groups = resetCreditGroups(accounts.first { $0.id == accountId }?.resetCredits)
    guard let group = groups.first(where: { $0.kind == kind }), group.next,
          blockReason(for: group, nextGroup: group) == nil else { return }
    spendingAccountIds.insert(accountId)
    resetOutcomes[accountId] = nil
    defer { spendingAccountIds.remove(accountId) }
    do {
      let result = try await syncService.consumeUsageResetCredit(accountId: accountId, kind: kind)
      resetOutcomes[accountId] = workResetCreditOutcomeText(result, kind: kind)
    } catch {
      ADEHaptics.error()
      resetOutcomes[accountId] = error.localizedDescription
    }
  }
}

// MARK: - Preview

#if DEBUG
private struct ADEResetCreditPreviewCanSpendKey: EnvironmentKey {
  static let defaultValue: Bool? = nil
}

extension EnvironmentValues {
  /// Previews only: a preview has no connected computer, so it says here
  /// whether "Use one" is offered.
  var adeResetCreditPreviewCanSpend: Bool? {
    get { self[ADEResetCreditPreviewCanSpendKey.self] }
    set { self[ADEResetCreditPreviewCanSpendKey.self] = newValue }
  }
}

private enum ADEResetCreditRowsPreviewData {
  static let accounts: [MobileUsageAccount] = [
    MobileUsageAccount(
      id: "claude:a",
      provider: "claude",
      email: "maya@studio.dev",
      machines: [],
      resetCredits: MobileUsageResetCredits(
        availableCount: 3,
        groups: [MobileUsageResetCreditGroup(
          kind: .fable,
          count: 4,
          expiresAt: "2027-03-09T00:00:00.000Z",
          givesBackPercent: 31,
          waiting: 1,
          next: true
        )]
      )
    ),
    MobileUsageAccount(
      id: "claude:b",
      provider: "claude",
      email: "maya@work.dev",
      machines: [],
      resetCredits: MobileUsageResetCredits(
        availableCount: 0,
        groups: [MobileUsageResetCreditGroup(
          kind: .weekly,
          count: 1,
          expiresAt: "2026-12-19T00:00:00.000Z",
          blocked: .needsLimit
        )]
      )
    ),
  ]

  static let windows: [MobileUsageQuotaWindow] = [
    MobileUsageQuotaWindow(
      provider: "claude", windowType: "five_hour", percentUsed: 12,
      resetsAt: "2026-12-05T00:00:00.000Z", resetsInMs: 4 * 3_600_000,
      windowDurationMs: 5 * 3_600_000, accountId: "claude:a"
    ),
    MobileUsageQuotaWindow(
      provider: "claude", windowType: "weekly", percentUsed: 100,
      resetsAt: "2026-12-05T00:00:00.000Z", resetsInMs: 3 * 86_400_000,
      windowDurationMs: 7 * 86_400_000, accountId: "claude:a"
    ),
    MobileUsageQuotaWindow(
      provider: "claude", windowType: "weekly", percentUsed: 42,
      resetsAt: "2026-12-05T00:00:00.000Z", resetsInMs: 3 * 86_400_000,
      windowDurationMs: 7 * 86_400_000, accountId: "claude:b"
    ),
  ]
}

/// The rows over fixture accounts, for `#Preview` and `-adePreviewScreen
/// limit-resets`: one account out for the week holding Fable resets, one
/// holding a weekly reset it cannot use yet.
struct ADEResetCreditRowsPreviewHost: View {
  var body: some View {
    ScrollView {
      // The real provider section: each account's bars, then its "Resets" row.
      ADEUsageLimitsProviderSection(
        provider: "claude",
        windows: ADEResetCreditRowsPreviewData.windows,
        accounts: adeUsagePoolAccounts(ADEResetCreditRowsPreviewData.accounts),
        status: nil,
        spendControlReached: false,
        resetCredits: ADEResetCreditRowsPreviewData.accounts,
        density: .regular
      )
      .environment(\.adeResetCreditPreviewCanSpend, true)
      .padding(16)
      // The chat's Codex notice, which asks before it spends too.
      WorkResetCreditNoticeView(card: WorkEventCardModel(
        id: "preview-reset-notice",
        kind: "resetCredit",
        title: "Codex hit its limit. A reset credit is banked.",
        icon: "arrow.clockwise",
        tint: .warning,
        timestamp: "2026-12-01T00:00:00.000Z",
        body: nil,
        bullets: [],
        metadata: ["codex:default"]
      ))
      .environment(\.adeResetCreditPreviewCanSpend, true)
      .padding(.horizontal, 16)
    }
    .background(ADEColor.pageBackground.ignoresSafeArea())
  }
}

#Preview("Limit resets") {
  ADEResetCreditRowsPreviewHost()
}
#endif
