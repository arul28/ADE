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

  static func effect(_ kind: MobileUsageResetCreditGroup.Kind?) -> String {
    switch kind {
    case .fable: return "Gives back what Fable used this week."
    case .session: return "Clears your 5-hour limit."
    case .weekly: return "Clears your weekly limit."
    case .full: return "Clears 5-hour and weekly limits."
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
  /// above it; the effect sentence when there is no reading of that limit (or
  /// for Fable, whose weekly share is not reported by the API).
  /// Mirrors `resetCreditPreview` and the desktop's preview line.
  static func confirmBody(_ group: ADEResetCreditGroupView, used: ADEResetCreditUsedNow) -> String {
    func left(_ usedPercent: Double) -> Int { 100 - Int(max(0, min(100, usedPercent.rounded()))) }
    switch group.kind {
    case .session:
      if let fiveHour = used.fiveHour { return "5-hour: \(left(fiveHour))% left → 100% left." }
    case .weekly, .full:
      if let weekly = used.weekly { return "Weekly: \(left(weekly))% left → 100% left." }
    case .fable, nil:
      break
    }
    return effect(group.kind)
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
/// only on another machine is offered only when the host names `resetCreditsOn`
/// so it can forward the spend to that peer.
func resetCreditAccounts(
  in snapshot: MobileUsageQuotaSnapshot,
  provider: String
) -> [MobileUsageAccount] {
  (snapshot.accounts ?? []).filter {
    $0.provider == provider
      && ($0.notSignedInHere != true || $0.resetCreditsOn != nil)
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
  /// Active spend per account, holding the group id being spent so all rows on
  /// that account stay disabled while only the chosen row shows "Using…".
  @State private var spendingKindByAccountId: [String: String] = [:]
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
    let outcome = workUsageResetOutcome(accountId: account.id, outcomes: resetOutcomes)
    let expanded = !collapsible || expandedIds.contains(account.id)
    let ready = isReadyToRescue(account: account, groups: groups)
    let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
    VStack(alignment: .leading, spacing: 6) {
      VStack(alignment: .leading, spacing: 0) {
        if collapsible {
          summaryRow(account: account, groups: groups, expanded: expanded, ready: ready)
        } else {
          windowlessHeader(account: account, groups: groups, ready: ready)
        }
        if expanded {
          Rectangle()
            .fill(ADEKit.rule)
            .frame(height: 0.75)
          ForEach(Array(groups.enumerated()), id: \.element.id) { index, group in
            if index > 0 {
              Rectangle()
                .fill(ADEKit.rule)
                .frame(height: 0.75)
                .padding(.horizontal, 11)
            }
            groupRow(account: account, group: group, showsAction: outcome == nil, ready: ready)
          }
        }
      }
      .background(ADEColor.textPrimary.opacity(0.035), in: shape)
      .overlay(shape.strokeBorder(ADEKit.rule, lineWidth: 0.75))
      .clipShape(shape)
      .padding(.top, 4)

      if let outcome {
        outcomeText(outcome)
      }
    }
  }

  /// Green only when a reset can be spent now from here and the account is at a
  /// limit: any of its limits, a model limit included (desktop `UsageAccountRow`).
  private func isReadyToRescue(account: MobileUsageAccount, groups: [ADEResetCreditGroupView]) -> Bool {
    guard canSpend else { return false }
    let now = Date()
    let atLimit = windows.contains { $0.accountId == account.id && adeUsageDisplayPercentUsed($0, now: now) >= 100 }
    return atLimit && groups.contains { $0.blocked == nil }
  }

  private func outcomeText(_ text: String) -> some View {
    Text(text)
      .font(ADEUsageType.detailFont(scale: usageScale))
      .foregroundStyle(ADEColor.textSecondary)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, 2)
  }

  private func windowlessHeader(
    account: MobileUsageAccount,
    groups: [ADEResetCreditGroupView],
    ready: Bool
  ) -> some View {
    let (available, waiting) = resetCreditCounts(groups)
    return HStack(spacing: 6) {
      Image(systemName: "arrow.counterclockwise")
        .font(.system(size: 11, weight: .semibold))
        .foregroundStyle(ready ? ADEColor.success : ADEColor.textSecondary)
      Text(resetCreditAccountName(account))
        .font(ADEUsageType.detailFont(.semibold, scale: usageScale))
        .foregroundStyle(ADEColor.textPrimary)
        .lineLimit(1)
        .truncationMode(.middle)
      Spacer(minLength: 6)
      countSummary(available: available, waiting: waiting, ready: ready)
    }
    .padding(.horizontal, 11)
    .frame(minHeight: 36)
  }

  /// "Resets · 5 available · 1 waiting", housed at the top of the account's
  /// reset inset. Tapping opens each kind inside the same rounded box.
  private func summaryRow(
    account: MobileUsageAccount,
    groups: [ADEResetCreditGroupView],
    expanded: Bool,
    ready: Bool
  ) -> some View {
    let (available, waiting) = resetCreditCounts(groups)
    return Button {
      if reduceMotion {
        toggle(account.id)
      } else {
        withAnimation(.easeOut(duration: 0.18)) { toggle(account.id) }
      }
    } label: {
      HStack(spacing: 6) {
        Image(systemName: "arrow.counterclockwise")
          .font(.system(size: 11, weight: .semibold))
          .foregroundStyle(ready ? ADEColor.success : ADEColor.textSecondary)
        Text("Resets")
          .font(ADEUsageType.detailFont(.semibold, scale: usageScale))
          .foregroundStyle(ADEColor.textPrimary)
        Spacer(minLength: 6)
        countSummary(available: available, waiting: waiting, ready: ready)
        Image(systemName: "chevron.down")
          .font(.system(size: 10, weight: .semibold))
          .foregroundStyle(ADEColor.textMuted)
          .rotationEffect(.degrees(expanded ? 180 : 0))
          .padding(.leading, 2)
      }
      .padding(.horizontal, 11)
      .frame(minHeight: 38)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Resets, \(available) available\(waiting > 0 ? ", \(waiting) waiting" : "")")
    .accessibilityHint(expanded ? "Hides the resets." : "Shows each reset and what it does.")
    .accessibilityAddTraits(.isButton)
  }

  @ViewBuilder
  private func countSummary(available: Int, waiting: Int, ready: Bool) -> some View {
    HStack(spacing: 4) {
      if available > 0 {
        Text("\(available)")
          .font(ADEUsageType.detailFont(.semibold, scale: usageScale).monospacedDigit())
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
    }
    .lineLimit(1)
  }

  private func toggle(_ accountId: String) {
    if expandedIds.contains(accountId) {
      expandedIds.remove(accountId)
    } else {
      expandedIds.insert(accountId)
    }
  }

  /// Why this kind cannot be spent now, when it cannot. Every unblocked kind
  /// can be spent directly.
  private func blockReason(for group: ADEResetCreditGroupView) -> String? {
    if let block = group.blocked { return ResetCreditKindText.blocked(block) }
    if !canSpend { return "Use it on the computer." }
    return nil
  }

  private func groupRow(
    account: MobileUsageAccount,
    group: ADEResetCreditGroupView,
    showsAction: Bool,
    ready: Bool
  ) -> some View {
    let reason = blockReason(for: group)
    let name = ResetCreditKindText.name(group.kind)
    let expiry = ResetCreditKindText.expiry(group.expiresAt)
    let usable = reason == nil
    let waitingNote = usable && group.waiting > 0 ? "\(group.waiting) waiting" : nil
    let onMachineLabel = account.resetCreditsOn?.label.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let onMachineNote = usable && !onMachineLabel.isEmpty ? "On \(onMachineLabel)" : nil
    let usableMeta = [waitingNote, onMachineNote, expiry].compactMap { $0 }.joined(separator: " · ")
    let activeSpendGroupId = spendingKindByAccountId[account.id]
    let isAccountSpending = activeSpendGroupId != nil
    let isGroupSpending = activeSpendGroupId == group.id

    return VStack(alignment: .leading, spacing: 5) {
      HStack(alignment: .center, spacing: 8) {
        HStack(spacing: 6) {
          Text(name)
            .font(ADEUsageType.bodyFont(.semibold, scale: usageScale))
            .foregroundStyle(ADEColor.textPrimary)
            .lineLimit(1)
            .minimumScaleFactor(0.85)
          ADEKitTag(
            text: "×\(group.count)",
            tone: usable && ready ? .ok : .neutral,
            keepsCase: true
          )
          .accessibilityLabel("\(group.count) left")
        }
        .opacity(!usable && showsAction ? 0.72 : 1)

        Spacer(minLength: 6)

        if showsAction {
          if usable {
            Button {
              pending = PendingSpend(
                accountId: account.id,
                kind: group.kind,
                title: ResetCreditKindText.confirmTitle(group.kind),
                message: ResetCreditKindText.confirmBody(
                  group,
                  used: resetCreditUsedNow(accountId: account.id, windows: windows)
                )
              )
            } label: {
              Text(isGroupSpending ? "Using…" : "Use one")
                .font(.system(size: 12.5 * usageScale, weight: .semibold))
                .foregroundStyle(ADEColor.textPrimary)
                .padding(.horizontal, 12)
                .frame(minHeight: 30)
                .adeKitPill()
            }
            .buttonStyle(.plain)
            .disabled(isAccountSpending)
            .opacity(isAccountSpending ? 0.45 : 1)
            .accessibilityLabel("Use one \(name)")
            .accessibilityHint(ResetCreditKindText.effect(group.kind))
          } else {
            ADEKitTag(text: group.blocked != nil ? "Waiting" : "On computer", tone: .neutral)
              .accessibilityLabel(reason ?? "Unavailable")
          }
        }
      }

      Text(ResetCreditKindText.effect(group.kind))
        .font(ADEUsageType.detailFont(scale: usageScale))
        .foregroundStyle(ADEColor.textSecondary)
        .fixedSize(horizontal: false, vertical: true)
        .opacity(!usable && showsAction ? 0.72 : 1)

      if let reason, showsAction {
        Text(reason)
          .font(ADEUsageType.microFont(.medium, scale: usageScale))
          .foregroundStyle(ADEColor.textSecondary)
          .fixedSize(horizontal: false, vertical: true)
          .opacity(0.82)
        if let expiry {
          Text(expiry)
            .font(ADEUsageType.microFont(scale: usageScale).monospacedDigit())
            .foregroundStyle(ADEColor.textMuted)
        }
      } else if !usableMeta.isEmpty {
        Text(usableMeta)
          .font(ADEUsageType.microFont(scale: usageScale).monospacedDigit())
          .foregroundStyle(ADEColor.textMuted)
      }
    }
    .padding(.horizontal, 11)
    .padding(.vertical, 10)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  /// The host names the outcome; the phone only phrases it — the same helper
  /// the chat's reset-credit notice uses, so one server answer never reads two
  /// different ways across the surfaces that can spend a reset. A reset that
  /// did not happen is never reported as one.
  @MainActor
  private func spendResetCredit(accountId: String, kind: MobileUsageResetCreditGroup.Kind?) async {
    // If a new reading removed or blocked this kind while the alert was open,
    // spend nothing, and the rows show the new state.
    let groups = resetCreditGroups(accounts.first { $0.id == accountId }?.resetCredits)
    guard let group = groups.first(where: { $0.kind == kind }),
          blockReason(for: group) == nil else { return }
    spendingKindByAccountId[accountId] = group.id
    resetOutcomes[accountId] = nil
    defer { spendingKindByAccountId.removeValue(forKey: accountId) }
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

enum ADEResetCreditRowsPreviewData {
  static let accounts: [MobileUsageAccount] = [
    MobileUsageAccount(
      id: "claude:a",
      provider: "claude",
      email: "maya@studio.dev",
      plan: "Claude Max",
      machines: [],
      resetCredits: MobileUsageResetCredits(
        availableCount: 5,
        groups: [
          MobileUsageResetCreditGroup(
            kind: .full,
            count: 2,
            expiresAt: "2027-02-15T00:00:00.000Z",
            next: true
          ),
          MobileUsageResetCreditGroup(
            kind: .fable,
            count: 4,
            expiresAt: "2027-03-09T00:00:00.000Z",
            waiting: 1
          ),
        ]
      )
    ),
    MobileUsageAccount(
      id: "claude:b",
      provider: "claude",
      email: "maya@work.dev",
      plan: "Claude Pro",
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
    MobileUsageAccount(
      id: "claude:c",
      provider: "claude",
      email: "maya@team.dev",
      plan: "Claude Team",
      machines: []
    ),
    MobileUsageAccount(
      id: "codex:a",
      provider: "codex",
      email: "maya@studio.dev",
      plan: "ChatGPT Pro",
      machines: [],
      resetCredits: MobileUsageResetCredits(
        availableCount: 1,
        groups: [MobileUsageResetCreditGroup(
          kind: .full,
          count: 1,
          expiresAt: "2027-01-20T00:00:00.000Z",
          next: true
        )]
      )
    ),
  ]

  static let claudeAccounts: [MobileUsageAccount] = accounts.filter { $0.provider == "claude" }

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
    MobileUsageQuotaWindow(
      provider: "claude", windowType: "weekly", percentUsed: 25,
      resetsAt: "2026-12-05T00:00:00.000Z", resetsInMs: 4 * 86_400_000,
      windowDurationMs: 7 * 86_400_000, accountId: "claude:c"
    ),
    MobileUsageQuotaWindow(
      provider: "codex", windowType: "five_hour", percentUsed: 30,
      resetsAt: "2026-12-05T00:00:00.000Z", resetsInMs: 3 * 3_600_000,
      windowDurationMs: 5 * 3_600_000, accountId: "codex:a"
    ),
    MobileUsageQuotaWindow(
      provider: "codex", windowType: "weekly", percentUsed: 64,
      resetsAt: "2026-12-05T00:00:00.000Z", resetsInMs: 2 * 86_400_000,
      windowDurationMs: 7 * 86_400_000, accountId: "codex:a"
    ),
  ]

  static var settingsSnapshot: MobileUsageQuotaSnapshot {
    let iso = ISO8601DateFormatter()
    let now = iso.string(from: Date())
    return MobileUsageQuotaSnapshot(
      windows: windows,
      accounts: accounts,
      providerStatus: [
        "claude": MobileUsageProviderStatus(state: "ok", lastSuccessAt: now, source: "oauth", updatedAt: now, accountUrl: "https://claude.ai/settings/usage"),
        "codex": MobileUsageProviderStatus(state: "ok", lastSuccessAt: now, source: "oauth", updatedAt: now, accountUrl: "https://chatgpt.com/codex/settings/usage"),
      ],
      lastPolledAt: now,
      errors: [],
      spendControlReached: false
    )
  }
}

/// The rows over fixture accounts, for `#Preview` and `-adePreviewScreen
/// limit-resets`: framed inside the same `NavigationStack` and `ADEKitCard`
/// chrome the Settings Usage page uses, covering two usable resets, one
/// blocked reset, one account with no resets, and Codex's single reset.
struct ADEResetCreditRowsPreviewHost: View {
  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          ADEKitCard(title: "Limits", symbol: "gauge.with.dots.needle.33percent", count: "checked now") {
            VStack(alignment: .leading, spacing: 22) {
              ADEUsageLimitsProviderSection(
                provider: "claude",
                windows: ADEResetCreditRowsPreviewData.windows.filter { $0.provider == "claude" },
                accounts: adeUsagePoolAccounts(ADEResetCreditRowsPreviewData.claudeAccounts),
                status: ADEResetCreditRowsPreviewData.settingsSnapshot.providerStatus?["claude"],
                spendControlReached: false,
                resetCredits: resetCreditAccounts(in: ADEResetCreditRowsPreviewData.settingsSnapshot, provider: "claude"),
                density: .regular
              )
              ADEUsageLimitsProviderSection(
                provider: "codex",
                windows: ADEResetCreditRowsPreviewData.windows.filter { $0.provider == "codex" },
                accounts: adeUsagePoolAccounts(ADEResetCreditRowsPreviewData.accounts.filter { $0.provider == "codex" }),
                status: ADEResetCreditRowsPreviewData.settingsSnapshot.providerStatus?["codex"],
                spendControlReached: false,
                resetCredits: resetCreditAccounts(in: ADEResetCreditRowsPreviewData.settingsSnapshot, provider: "codex"),
                density: .regular
              )
            }
          }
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
        }
        .environment(\.adeResetCreditPreviewCanSpend, true)
        .padding(.horizontal, 16)
        .padding(.top, 4)
        .padding(.bottom, 36)
      }
      .background(ADEColor.pageBackground.ignoresSafeArea())
      .adeSettingsPageTitle("Usage")
    }
    .hubHeaderStaysOnTop()
  }
}

#Preview("Limit resets") {
  ADEResetCreditRowsPreviewHost()
}
#endif
