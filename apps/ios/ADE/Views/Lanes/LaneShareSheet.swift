import SwiftUI
import UIKit

// The owner's share sheet on the phone, the desktop's `LaneShareSheet.tsx`
// in content: invite by email with an access level and its risk, the people
// with access (state, here now, end date, messages left today) with change
// access, resend and stop, and "More options" (end date, Hide my machines,
// Hide my models, every single right). A system sheet over one
// NavigationStack of inset-grouped lists, so it moves off the fold and keeps
// its bars right in every pose on its own. Every call goes to the lane's own
// machine (`LaneShareTarget.machine`).

// MARK: - Model

@Observable
@MainActor
final class LaneShareSheetModel {
  let target: LaneShareTarget
  private(set) var list: LaneShareListResult?
  private(set) var loading = false
  /// A blocking cause (signed out, an older brain): the sheet stays read only.
  private(set) var problem: LaneShareFailure?
  var formError: String?
  private(set) var busy: String?
  var toast: ADEToastMessage?
  var email = ""
  var newRights = LaneSharePreset.watch.rights
  /// Unsaved changes per person.
  var edits: [String: LaneShareRights] = [:]
  /// A high-risk invite or change waiting for "I trust them".
  var pendingHighRisk: PendingHighRisk?
  var pendingRevoke: LaneShareGivenEntry?
  /// A preview's fixture: it never calls a machine.
  @ObservationIgnored private let frozen: Bool

  struct PendingHighRisk: Identifiable {
    let id = UUID()
    let who: String
    let reasons: [String]
    let run: () -> Void
  }

  init(target: LaneShareTarget, sync: SyncService, list: LaneShareListResult? = nil, frozen: Bool = false) {
    self.target = target
    self.frozen = frozen
    self.list = list ?? LaneShareStatusStore.shared.list(for: target.machine, sync: sync)
  }

  var cliTyping: LaneShareCliTyping? { list?.cliTyping }
  var shares: [LaneShareGivenEntry] { laneShareRows(list?.shares ?? [], laneId: target.laneId) }
  var liveCount: Int { shares.filter(\.isLive).count }
  var atLimit: Bool { liveCount >= laneShareMaxGuests }
  var blocked: Bool { problem?.blocking == true }
  var isBusy: Bool { busy != nil }

  func share(_ grantId: String) -> LaneShareGivenEntry? { shares.first { $0.grantId == grantId } }

  /// The rights a person has now, with the directory's end date.
  func savedRights(_ entry: LaneShareGivenEntry) -> LaneShareRights {
    var rights = (entry.rights ?? LaneSharePreset.watch.rights).forHost(cliTyping)
    rights.limits.endsAt = entry.endsAt
    return rights
  }

  func shownRights(_ entry: LaneShareGivenEntry) -> LaneShareRights {
    (edits[entry.grantId] ?? savedRights(entry)).forHost(cliTyping)
  }

  func isDirty(_ entry: LaneShareGivenEntry) -> Bool {
    guard let edit = edits[entry.grantId] else { return false }
    return edit.forHost(cliTyping) != savedRights(entry) || entry.needsRights
  }

  func load(sync: SyncService) async {
    guard !frozen else { return }
    loading = true
    defer { loading = false }
    do {
      let result = try await sync.listLaneShares(on: target.machine)
      list = result
      LaneShareStatusStore.shared.store(result, for: target.machine, sync: sync)
      problem = nil
      // A person who left the list (stopped elsewhere, ended) drops their edit.
      let ids = Set(shares.map(\.grantId))
      edits = edits.filter { ids.contains($0.key) }
    } catch let failure as LaneShareFailure {
      problem = failure
    } catch {
      problem = LaneShareFailure(code: nil, message: SyncUserFacingError.message(for: error), blocking: false)
    }
  }

  // MARK: Invite

  func invite(sync: SyncService) {
    let address = email.trimmingCharacters(in: .whitespacesAndNewlines)
    guard address.range(of: #"^[^\s@]+@[^\s@]+\.[^\s@]+$"#, options: .regularExpression) != nil else {
      formError = "Enter the email address of the person to invite."
      return
    }
    if atLimit {
      formError = "A lane can have \(laneShareMaxGuests) guests. Stop sharing with one to invite another."
      return
    }
    if shares.contains(where: { $0.isLive && $0.receiverEmail?.lowercased() == address.lowercased() }) {
      formError = "\(address) already has access. Change their access below."
      return
    }
    let rights = newRights.forHost(cliTyping)
    let risk = rights.risk
    if risk.level == .high {
      pendingHighRisk = PendingHighRisk(who: address, reasons: risk.reasons) { [weak self] in
        Task { await self?.sendInvite(address, rights: rights, confirmed: true, sync: sync) }
      }
      return
    }
    Task { await sendInvite(address, rights: rights, confirmed: false, sync: sync) }
  }

  private func sendInvite(_ address: String, rights: LaneShareRights, confirmed: Bool, sync: SyncService) async {
    busy = "invite"
    formError = nil
    defer { busy = nil }
    do {
      let result = try await sync.createLaneShare(target, receiverEmail: address, rights: rights, confirmHighRisk: confirmed)
      ADEHaptics.success()
      let headline = result.directory?.refreshed == true ? "Invite sent again" : "\(address) is invited"
      let detail = [
        result.directory?.refreshed == true ? nil : "The invite works for 24 hours.",
        laneShareEmailNote(result.directory),
      ].compactMap { $0 }.joined(separator: " ")
      toast = ADEToastMessage(
        text: headline,
        kind: .success,
        action: result.directory?.link.map { link in ADEToastAction(title: "Copy link") { UIPasteboard.general.string = link } },
        detail: detail.isEmpty ? nil : detail
      )
      email = ""
      newRights = LaneSharePreset.watch.rights
      await load(sync: sync)
    } catch {
      fail(error)
    }
  }

  // MARK: One person

  func save(_ entry: LaneShareGivenEntry, sync: SyncService) {
    guard isDirty(entry) else { return }
    let next = shownRights(entry)
    let nextRisk = next.risk
    let wasHigh = entry.rights.map { $0.risk.level == .high } ?? false
    let run = { [weak self] in
      guard let self else { return }
      Task { await self.sendSave(entry, rights: next, confirmed: nextRisk.level == .high, sync: sync) }
    }
    // Asks when a change RAISES a share to high; a share already confirmed as high keeps that.
    if nextRisk.level == .high && !wasHigh {
      pendingHighRisk = PendingHighRisk(who: entry.receiverEmail ?? "this person", reasons: nextRisk.reasons, run: run)
      return
    }
    run()
  }

  private func sendSave(_ entry: LaneShareGivenEntry, rights: LaneShareRights, confirmed: Bool, sync: SyncService) async {
    busy = "save"
    formError = nil
    defer { busy = nil }
    do {
      let result = try await sync.updateLaneShareRights(
        grantId: entry.grantId,
        rights: rights,
        endsAtChanged: rights.limits.endsAt != entry.endsAt,
        confirmHighRisk: confirmed,
        on: target.machine
      )
      ADEHaptics.success()
      edits[entry.grantId] = nil
      let detail = [
        (result.appliedConnections ?? 0) > 0 ? "They apply to their open connection now." : nil,
        result.directorySynced == false ? "The account directory did not take the new label yet; \(target.machine.name) enforces the new rights." : nil,
      ].compactMap { $0 }.joined(separator: " ")
      toast = ADEToastMessage(text: "Access saved", kind: .success, detail: detail.isEmpty ? nil : detail)
      await load(sync: sync)
    } catch {
      fail(error)
    }
  }

  func resend(_ entry: LaneShareGivenEntry, sync: SyncService) async {
    busy = "resend"
    formError = nil
    defer { busy = nil }
    do {
      let result = try await sync.resendLaneShareInvite(grantId: entry.grantId, on: target.machine)
      ADEHaptics.success()
      toast = ADEToastMessage(
        text: "Invite sent again",
        kind: .success,
        detail: laneShareEmailNote(result.directory) ?? "The invite to \(entry.receiverEmail ?? "the guest") works for 24 hours."
      )
      await load(sync: sync)
    } catch {
      fail(error)
    }
  }

  /// Returns whether the share is gone from this lane's list.
  @discardableResult
  func revoke(_ entry: LaneShareGivenEntry, sync: SyncService) async -> Bool {
    busy = "revoke"
    formError = nil
    defer { busy = nil }
    do {
      let result = try await sync.revokeLaneShare(grantId: entry.grantId, on: target.machine)
      ADEHaptics.success()
      edits[entry.grantId] = nil
      toast = result.directoryRevoked == false
        ? ADEToastMessage(
          text: "Stopped on \(target.machine.name)",
          kind: .info,
          detail: "The account directory did not record it yet. Stop sharing again to finish."
        )
        : ADEToastMessage(text: "Stopped sharing with \(entry.receiverEmail ?? "this guest")", kind: .success)
      await load(sync: sync)
      return true
    } catch {
      fail(error)
      return false
    }
  }

  private func fail(_ error: Error) {
    ADEHaptics.error()
    if let failure = error as? LaneShareFailure {
      if failure.blocking { problem = failure }
      formError = failure.message
    } else {
      formError = SyncUserFacingError.message(for: error)
    }
  }
}

// MARK: - Sheet

struct LaneShareSheet: View {
  @Environment(\.dismiss) private var dismiss
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @State private var model: LaneShareSheetModel
  @FocusState private var emailFocused: Bool

  init(target: LaneShareTarget, model: LaneShareSheetModel? = nil) {
    _model = State(initialValue: model ?? LaneShareSheetModel(target: target, sync: SyncMenuSafePublisher.shared.service))
  }

  var body: some View {
    NavigationStack {
      List {
        if let problem = model.problem {
          Section {
            ADESettingsNotice(
              message: problem.message,
              tone: problem.blocking ? .warn : .crit,
              actionTitle: "Try again",
              action: { Task { await model.load(sync: syncService) } }
            )
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets())
          }
        }
        inviteSection
        peopleSection
      }
      .adeSettingsList()
      .refreshable { await model.load(sync: syncService) }
      .navigationTitle("Share \(model.target.laneName)")
      .navigationBarTitleDisplayMode(.inline)
      .navigationSubtitleIfAvailable("On \(model.target.machine.name)")
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Close") { dismiss() }
        }
      }
      .navigationDestination(for: LaneSharePersonRoute.self) { route in
        LaneSharePersonScreen(model: model, grantId: route.grantId)
      }
      .task { await model.load(sync: syncService) }
    }
    .laneShareHighRiskAlert(model: model)
    .laneShareRevokeConfirmation($model.pendingRevoke, model: model, sync: syncService)
    .adeToast($model.toast)
  }

  // MARK: Invite

  @ViewBuilder
  private var inviteSection: some View {
    Section {
      TextField(
        model.atLimit ? "\(laneShareMaxGuests) people have access, the most a lane can have" : "Email address",
        text: $model.email
      )
      .keyboardType(.emailAddress)
      .textContentType(.emailAddress)
      .textInputAutocapitalization(.never)
      .autocorrectionDisabled()
      .submitLabel(.send)
      .focused($emailFocused)
      .onSubmit { model.invite(sync: syncService) }
      .onChange(of: model.email) { _, _ in model.formError = nil }
      .disabled(inviteDisabled || model.atLimit)
      .accessibilityLabel("Email address to invite")
      .adeSettingsListRow()

      LaneShareAccessPicker(rights: $model.newRights, disabled: inviteDisabled)
        .adeSettingsListRow()
      LaneShareRiskLine(rights: model.newRights.forHost(model.cliTyping))
        .adeSettingsListRow()
      LaneShareMoreOptionsLink(rights: $model.newRights, cliTyping: model.cliTyping, disabled: inviteDisabled)
        .adeSettingsListRow()

      if let formError = model.formError, !model.blocked {
        Label(formError, systemImage: "exclamationmark.triangle.fill")
          .font(.system(size: 13))
          .foregroundStyle(ADEColor.warning)
          .fixedSize(horizontal: false, vertical: true)
          .adeSettingsListRow()
      }
    } header: {
      ADESettingsHeader("Invite a person", hint: "They get an email with a link. Your lane, chats and sign-ins stay on \(model.target.machine.name).")
    }

    // Its own section, so the card above closes with its rounded corners.
    Section {
      Button {
        emailFocused = false
        model.invite(sync: syncService)
      } label: {
        HStack(spacing: 8) {
          if model.busy == "invite" { ProgressView().controlSize(.small).tint(.white) }
          Text("Send invite")
        }
      }
      .buttonStyle(ADEKitButtonStyle(prominent: true, wide: true))
      .disabled(inviteDisabled || model.atLimit || model.email.trimmingCharacters(in: .whitespaces).isEmpty)
      .listRowBackground(Color.clear)
      .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
    }
  }

  private var inviteDisabled: Bool {
    model.blocked || model.isBusy || (model.loading && model.list == nil)
  }

  // MARK: People

  @ViewBuilder
  private var peopleSection: some View {
    Section {
      if model.list == nil && model.loading {
        HStack(spacing: 10) {
          ProgressView().controlSize(.small)
          Text("Reading who has access…")
            .font(.subheadline)
            .foregroundStyle(ADEColor.textSecondary)
        }
        .adeSettingsListRow()
      } else if model.shares.isEmpty {
        Text("Nobody else has access to this lane yet.")
          .font(.subheadline)
          .foregroundStyle(ADEColor.textSecondary)
          .adeSettingsListRow()
      } else {
        ForEach(model.shares) { entry in
          NavigationLink(value: LaneSharePersonRoute(grantId: entry.grantId)) {
            LaneSharePersonRow(entry: entry, access: model.edits[entry.grantId]?.accessTitle ?? entry.accessTitle)
          }
          .adeSettingsListRow()
          .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if entry.isLive && entry.local {
              Button(role: .destructive) {
                model.pendingRevoke = entry
              } label: {
                Label("Stop sharing", systemImage: "person.crop.circle.badge.xmark")
              }
            }
          }
        }
      }
    } header: {
      ADESettingsHeader("People with access")
    }
  }
}

struct LaneSharePersonRoute: Hashable {
  let grantId: String
}

// MARK: - Rows and lines

/// One person with access: the address, then state, access level, end date
/// and messages left today on one quiet line.
struct LaneSharePersonRow: View {
  let entry: LaneShareGivenEntry
  let access: String

  var body: some View {
    let state = entry.stateLabel()
    HStack(spacing: 12) {
      Image(systemName: entry.isHereNow ? "person.crop.circle.fill" : "person.crop.circle")
        .font(.system(size: 22))
        .foregroundStyle(entry.isHereNow ? ADEColor.success : ADEColor.textMuted)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 3) {
        Text(entry.receiverEmail ?? "Guest")
          .font(.system(size: 15))
          .foregroundStyle(ADEColor.textPrimary)
          .lineLimit(1)
          .truncationMode(.middle)
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          ADESettingsStatus(text: state.text, tone: state.tone.kitTone)
          Text(metaLine)
            .font(.system(size: 12.5))
            .foregroundStyle(ADEColor.textSecondary)
            .lineLimit(2)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      Spacer(minLength: 0)
    }
    .accessibilityElement(children: .combine)
  }

  private var metaLine: String {
    var parts = [access]
    if entry.endsAt != nil { parts.append(laneShareEndText(entry.endsAt)) }
    if let left = entry.messagesLeftTodayText { parts.append(left) }
    if entry.createdBy == "agent" { parts.append("Made by an agent") }
    return parts.joined(separator: ", ")
  }
}

extension LaneShareTone {
  var kitTone: ADEKitTone {
    switch self {
    case .neutral: return .neutral
    case .ok: return .ok
    case .warn: return .warn
    case .crit: return .crit
    }
  }
}

/// Watch, Comment, Suggest, Collaborate. Rights that match none read as Custom.
struct LaneShareAccessPicker: View {
  @Binding var rights: LaneShareRights
  var disabled = false

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("Access")
        .font(.system(size: 12.5, weight: .medium))
        .foregroundStyle(ADEColor.textSecondary)
      ADEKitSegmented(
        selection: Binding(
          get: { rights.matchingPreset?.rawValue ?? "custom" },
          set: { value in
            guard let preset = LaneSharePreset(rawValue: value) else { return }
            rights = rights.withPreset(preset)
          }
        ),
        options: LaneSharePreset.allCases.map { (value: $0.rawValue, title: $0.title) }
      )
      .disabled(disabled)
      .accessibilityLabel("Access level")
      if rights.matchingPreset == nil {
        Text("Custom access, set in More options. Pick a level to start over from it.")
          .font(.system(size: 12.5))
          .foregroundStyle(ADEColor.textSecondary)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
  }
}

/// The risk of a rights object as one line: a dot, the level, and what it means.
struct LaneShareRiskLine: View {
  let rights: LaneShareRights

  var body: some View {
    let risk = rights.risk
    let tone: ADEKitTone = risk.level == .high ? .crit : risk.level == .medium ? .warn : .ok
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      Circle()
        .fill(tone.color)
        .frame(width: 7, height: 7)
        .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1 }
        .accessibilityHidden(true)
      let title = Text(risk.level.title).font(.system(size: 13, weight: .semibold)).foregroundColor(tone.color)
      let detail = Text(rights.riskDetail).font(.system(size: 13)).foregroundColor(ADEColor.textSecondary)
      Text("\(title)  \(detail)")
        .fixedSize(horizontal: false, vertical: true)
    }
    .accessibilityElement(children: .combine)
  }
}

/// "More options", with what is set there today.
struct LaneShareMoreOptionsLink: View {
  @Binding var rights: LaneShareRights
  let cliTyping: LaneShareCliTyping?
  var disabled = false

  var body: some View {
    NavigationLink {
      LaneShareRightsEditor(rights: $rights, cliTyping: cliTyping, disabled: disabled)
    } label: {
      VStack(alignment: .leading, spacing: 2) {
        Text("More options")
          .font(.system(size: 15))
          .foregroundStyle(ADEColor.textPrimary)
        Text(summary)
          .font(.system(size: 12.5))
          .foregroundStyle(ADEColor.textSecondary)
          .lineLimit(2)
      }
    }
  }

  private var summary: String {
    [
      laneShareEndText(rights.limits.endsAt),
      rights.privacy.hideMachines ? "machines hidden" : nil,
      rights.privacy.hideModels ? "models hidden" : nil,
      "every right",
    ].compactMap { $0 }.joined(separator: ", ")
  }
}

// MARK: - One person

struct LaneSharePersonScreen: View {
  @Bindable var model: LaneShareSheetModel
  let grantId: String
  @Environment(\.dismiss) private var dismiss
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  /// This screen's own "Stop sharing?", apart from the list's swipe.
  @State private var pendingRevoke: LaneShareGivenEntry?

  var body: some View {
    Group {
      if let entry = model.share(grantId) {
        content(entry)
      } else {
        ADEEmptyStateView(symbol: "person.crop.circle.badge.xmark", title: "No longer shared", message: "This person has no access to the lane now.")
      }
    }
    .navigationTitle(model.share(grantId)?.receiverEmail ?? "Guest")
    .navigationBarTitleDisplayMode(.inline)
    .laneShareRevokeConfirmation($pendingRevoke, model: model, sync: syncService, onRevoked: { dismiss() })
  }

  private func binding(_ entry: LaneShareGivenEntry) -> Binding<LaneShareRights> {
    Binding(
      get: { model.shownRights(entry) },
      set: { model.edits[entry.grantId] = $0; model.formError = nil }
    )
  }

  private func content(_ entry: LaneShareGivenEntry) -> some View {
    let editable = entry.isEditable && !model.blocked
    let disabled = !editable || model.isBusy
    let rights = binding(entry)
    return List {
      Section {
        factsRow(entry)
        if let note = note(entry, editable: editable) {
          Text(note)
            .font(.system(size: 13))
            .foregroundStyle(ADEColor.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
            .adeSettingsListRow()
        }
      }

      Section {
        LaneShareAccessPicker(rights: rights, disabled: disabled)
          .adeSettingsListRow()
        LaneShareRiskLine(rights: rights.wrappedValue)
          .adeSettingsListRow()
        LaneShareMoreOptionsLink(rights: rights, cliTyping: model.cliTyping, disabled: disabled)
          .adeSettingsListRow()
        if let formError = model.formError {
          Label(formError, systemImage: "exclamationmark.triangle.fill")
            .font(.system(size: 13))
            .foregroundStyle(ADEColor.warning)
            .fixedSize(horizontal: false, vertical: true)
            .adeSettingsListRow()
        }
      } header: {
        ADESettingsHeader("Change access")
      }

      if editable {
        Section {
          Button {
            model.save(entry, sync: syncService)
          } label: {
            HStack(spacing: 8) {
              if model.busy == "save" { ProgressView().controlSize(.small).tint(.white) }
              Text("Save changes")
            }
          }
          .buttonStyle(ADEKitButtonStyle(prominent: true, wide: true))
          .disabled(!model.isDirty(entry) || model.isBusy)
          .listRowBackground(Color.clear)
          .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
        }
      }

      Section {
        if entry.local && (entry.state == "pending" || entry.inviteExpired()) {
          ADESettingsActionRow(title: "Resend invite", symbol: "envelope.arrow.triangle.branch", disabled: model.isBusy || model.blocked) {
            Task { await model.resend(entry, sync: syncService) }
          }
          .adeSettingsListRow(insets: EdgeInsets())
        }
        if let link = entry.link, entry.isLive {
          ADESettingsActionRow(title: "Copy invite link", symbol: "link") {
            UIPasteboard.general.string = link
            model.toast = ADEToastMessage(text: "Invite link copied", kind: .success)
          }
          .adeSettingsListRow(insets: EdgeInsets())
        }
        if entry.isLive && entry.local {
          ADESettingsActionRow(title: "Stop sharing", symbol: "person.crop.circle.badge.xmark", destructive: true, disabled: model.isBusy || model.blocked) {
            pendingRevoke = entry
          }
          .adeSettingsListRow(insets: EdgeInsets())
        }
      }
    }
    .adeSettingsList()
    .refreshable { await model.load(sync: syncService) }
  }

  /// State (here now), access, end date and messages left today. The
  /// email is the screen's title.
  private func factsRow(_ entry: LaneShareGivenEntry) -> some View {
    let state = entry.stateLabel()
    return VStack(alignment: .leading, spacing: 8) {
      HStack {
        Text("State")
          .font(.system(size: 13))
          .foregroundStyle(ADEColor.textSecondary)
        Spacer(minLength: 8)
        ADESettingsStatus(text: state.text, tone: state.tone.kitTone)
      }
      .accessibilityElement(children: .combine)
      VStack(alignment: .leading, spacing: 6) {
        fact("Access", entry.accessTitle)
        fact("Ends", entry.endsAt == nil ? "No end date" : laneShareEndText(entry.endsAt).replacingOccurrences(of: "Ends ", with: ""))
        if let usage = entry.usageText { fact("Messages", usage) }
        if let left = entry.usage?.messagesLeftToday { fact("Left today", "\(left)") }
        if entry.createdBy == "agent" { fact("Made by", "An agent (a Watch share)") }
      }
    }
    .adeSettingsListRow()
  }

  private func fact(_ title: String, _ value: String) -> some View {
    HStack {
      Text(title)
        .font(.system(size: 13))
        .foregroundStyle(ADEColor.textSecondary)
      Spacer(minLength: 8)
      Text(value)
        .font(.system(size: 13))
        .foregroundStyle(ADEColor.textPrimary)
        .multilineTextAlignment(.trailing)
    }
    .accessibilityElement(children: .combine)
  }

  /// One plain line about the share's state, when it needs saying (`selectedNoteText`).
  private func note(_ entry: LaneShareGivenEntry, editable: Bool) -> String? {
    if entry.laneState == "missing" { return "The lane was deleted, so the share ended." }
    if !entry.local { return "This share was made on another computer. Change it there." }
    if entry.needsRights { return "\(model.target.machine.name) holds no rights for this share, so they get nothing. Save access here, or stop sharing." }
    if entry.laneState == "archived" { return "The lane is archived, so the share is paused. Unarchive the lane to resume it." }
    if entry.isHereNow && editable { return "Here now. A change applies to their next action." }
    return nil
  }
}

// MARK: - More options

/// Every right, in the desktop's groups: when the share ends and what of
/// yours shows first, then See, Speak, Run, Decide, Tools and Limits.
struct LaneShareRightsEditor: View {
  @Binding var rights: LaneShareRights
  let cliTyping: LaneShareCliTyping?
  var disabled = false

  private var canRun: Bool { rights.speak.send || rights.run.startChats || rights.run.startCliSessions }
  private var cliTypingOff: Bool { cliTyping?.available == false }

  var body: some View {
    List {
      Section {
        LaneShareRiskLine(rights: rights.forHost(cliTyping))
          .adeSettingsListRow()
      }

      Section {
        Picker("Ends", selection: quickEnd) {
          ForEach(LaneShareQuickEnd.allCases) { option in
            Text(option.title).tag(Optional(option))
          }
          if quickEnd.wrappedValue == nil { Text("On a date").tag(nil as LaneShareQuickEnd?) }
        }
        .disabled(disabled)
        .adeSettingsListRow()
        if rights.limits.endsAt != nil {
          DatePicker("Ends on", selection: endDate, in: Date().addingTimeInterval(60)..., displayedComponents: [.date, .hourAndMinute])
            .disabled(disabled)
            .adeSettingsListRow()
        }
        toggle("Hide my machines", hint: "They see no machine name or kind.", \.privacy.hideMachines)
        toggle("Hide my models", hint: "They see only the models you allow.", \.privacy.hideModels)
      } header: {
        ADESettingsHeader("End and privacy")
      }

      Section {
        toggle("Chats", \.see.chats)
        toggle("Subagent chats", \.see.subagentChats)
        toggle("CLI sessions", \.see.cliSessions)
        toggle("Shells", hint: "Always read only. A guest never types into or starts a shell.", \.see.shells)
        toggle("History before the share", hint: "Off: only what happens from now on.", \.see.historyBeforeShare)
      } header: { ADESettingsHeader("What they see") }

      Section {
        toggle("Comment on replies", \.speak.comment)
        toggle("Write drafts", hint: "Only you send a draft.", \.speak.drafts)
        toggle("Send messages", \.speak.send)
        toggle("Steer their own turns", \.speak.steer)
        toggle("Stop or steer any turn", hint: "Yours and other guests' too.", \.speak.interruptAnyTurn)
      } header: { ADESettingsHeader("What they can say") }

      Section {
        toggle("Start chats", \.run.startChats)
        toggle("Start CLI sessions", \.run.startCliSessions)
        ADESettingsToggleRow(
          title: "Type into CLI sessions",
          hint: cliTypingOff
            ? "Not on a Windows computer: \(Brand.name) cannot tell a CLI from the shell behind it there."
            : "The same reach as a shell.",
          isOn: Binding(
            get: { !cliTypingOff && rights.run.typeInCliSessions },
            set: { rights.run.typeInCliSessions = $0 }
          ),
          disabled: disabled || cliTypingOff
        )
        .adeSettingsListRow(insets: EdgeInsets())
      } header: { ADESettingsHeader("What they can start") }

      if canRun {
        Section {
          if rights.run.models.isEmpty {
            Text("None picked: the chat's current model only, and no new chat or CLI session can start. Add models from \(Brand.name) on a computer.")
              .font(.system(size: 13))
              .foregroundStyle(ADEColor.textSecondary)
              .fixedSize(horizontal: false, vertical: true)
              .adeSettingsListRow()
          } else {
            ForEach(rights.run.models, id: \.self) { model in
              Text(model)
                .font(.system(size: 14))
                .foregroundStyle(ADEColor.textPrimary)
                .lineLimit(1)
                .truncationMode(.middle)
                .adeSettingsListRow()
                .swipeActions {
                  if !disabled {
                    Button("Remove", role: .destructive) { rights.run.models.removeAll { $0 == model } }
                  }
                }
            }
          }
        } header: {
          ADESettingsHeader("Models", hint: rights.run.models.isEmpty ? nil : "Swipe to remove. Add models from \(Brand.name) on a computer.")
        }
        multiPick(
          "Reasoning levels",
          empty: "None picked: the chat's current level only.",
          options: laneShareReasoningLevels,
          titles: laneShareReasoningTitles,
          values: \.run.reasoningLevels
        )
        multiPick(
          "Permission modes",
          empty: "None picked: the chat's current mode only.",
          options: laneSharePermissionModes,
          titles: laneShareModeTitles,
          values: \.run.permissionModes
        )
      }

      Section {
        toggle("Approve the agent's actions", \.decide.approvals)
        toggle("Answer the agent's questions", \.decide.questions)
      } header: { ADESettingsHeader("What they can answer") }

      Section {
        ForEach(laneShareToolDomains.filter { laneShareToolReads[$0]?.isEmpty == false || rights.tool($0) }, id: \.self) { domain in
          let reads = laneShareToolReads[domain] ?? []
          ADESettingsToggleRow(
            title: laneShareToolTitles[domain] ?? domain,
            hint: reads.first ?? "Gives nothing yet. Turn it off to tidy up.",
            isOn: Binding(get: { rights.tool(domain) }, set: { rights.tools[domain] = $0 }),
            // A switch with no reads gives nothing: it shows only while on, so it can be turned off.
            disabled: disabled || (reads.isEmpty && !rights.tool(domain))
          )
          .adeSettingsListRow(insets: EdgeInsets())
        }
      } header: { ADESettingsHeader("What they can read") }

      Section {
        limitRow("Messages a day", hint: "Counted on your computer's day.", \.limits.messagesPerDay)
        limitRow("Messages in total", hint: nil, \.limits.messagesTotal)
      } header: { ADESettingsHeader("Message limits") }
    }
    .adeSettingsList()
    .navigationTitle("More options")
    .navigationBarTitleDisplayMode(.inline)
  }

  private func toggle(_ title: String, hint: String? = nil, _ keyPath: WritableKeyPath<LaneShareRights, Bool>) -> some View {
    ADESettingsToggleRow(
      title: title,
      hint: hint,
      isOn: Binding(get: { rights[keyPath: keyPath] }, set: { rights[keyPath: keyPath] = $0 }),
      disabled: disabled
    )
    .adeSettingsListRow(insets: EdgeInsets())
  }

  private func multiPick(
    _ title: String,
    empty: String,
    options: [String],
    titles: [String: String],
    values keyPath: WritableKeyPath<LaneShareRights, [String]>
  ) -> some View {
    let values = rights[keyPath: keyPath]
    // A saved value this list does not name still shows, so it can be turned off.
    let shown = options + values.filter { !options.contains($0) }
    return Section {
      ForEach(shown, id: \.self) { option in
        Button {
          if values.contains(option) {
            rights[keyPath: keyPath].removeAll { $0 == option }
          } else {
            rights[keyPath: keyPath].append(option)
          }
        } label: {
          HStack {
            Text(titles[option] ?? option)
              .font(.system(size: 15))
              .foregroundStyle(ADEColor.textPrimary)
            Spacer()
            if values.contains(option) {
              Image(systemName: "checkmark")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(ADEColor.accent)
            }
          }
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .accessibilityAddTraits(values.contains(option) ? [.isSelected] : [])
        .adeSettingsListRow()
      }
    } header: {
      ADESettingsHeader(title, hint: values.isEmpty ? empty : nil)
    }
  }

  private func limitRow(_ title: String, hint: String?, _ keyPath: WritableKeyPath<LaneShareRights, Int?>) -> some View {
    ADESettingsRow(title: title, hint: hint) {
      TextField("No limit", text: Binding(
        get: { rights[keyPath: keyPath].map(String.init) ?? "" },
        set: { text in
          let digits = text.filter(\.isNumber)
          rights[keyPath: keyPath] = digits.isEmpty ? nil : min(Int(digits.prefix(7)) ?? 0, 1_000_000)
        }
      ))
      .keyboardType(.numberPad)
      .multilineTextAlignment(.trailing)
      .frame(width: 96)
      .disabled(disabled)
    }
    .adeSettingsListRow(insets: EdgeInsets())
  }

  /// The quick end the current end matches, or nil for a picked date.
  private var quickEnd: Binding<LaneShareQuickEnd?> {
    Binding(
      get: {
        guard let endsAt = rights.limits.endsAt else { return .noEnd }
        return pickedQuickEnd.flatMap { picked in picked.at == endsAt ? picked.end : nil }
      },
      set: { value in
        guard let value else { return }
        let at = value.endsAt()
        rights.limits.endsAt = at
        pickedQuickEnd = (value, at)
      }
    )
  }

  /// A quick end is relative to the tap, so the picked one is remembered here.
  @State private var pickedQuickEnd: (end: LaneShareQuickEnd, at: Double?)?

  private var endDate: Binding<Date> {
    Binding(
      get: { rights.limits.endsAt.map { Date(timeIntervalSince1970: $0 / 1000) } ?? Date().addingTimeInterval(3600) },
      set: { rights.limits.endsAt = ($0.timeIntervalSince1970 * 1000).rounded() }
    )
  }
}

// MARK: - Confirmations

private extension View {
  func laneShareHighRiskAlert(model: LaneShareSheetModel) -> some View {
    alert(
      "Confirm high risk share",
      isPresented: Binding(
        get: { model.pendingHighRisk != nil },
        set: { if !$0 { model.pendingHighRisk = nil } }
      ),
      presenting: model.pendingHighRisk
    ) { pending in
      Button("I trust \(pending.who), share", role: .destructive) {
        model.pendingHighRisk = nil
        pending.run()
      }
      Button("Cancel", role: .cancel) { model.pendingHighRisk = nil }
    } message: { pending in
      Text("These rights let this person act on your computer:\n\n" + pending.reasons.map { "• \($0)" }.joined(separator: "\n"))
    }
  }
}

extension View {
  /// "Stop sharing with …?" for the share in `pending`.
  func laneShareRevokeConfirmation(
    _ pending: Binding<LaneShareGivenEntry?>,
    model: LaneShareSheetModel,
    sync: SyncService,
    onRevoked: (() -> Void)? = nil
  ) -> some View {
    alert(
      "Stop sharing with \(pending.wrappedValue?.receiverEmail ?? "this guest")?",
      isPresented: Binding(
        get: { pending.wrappedValue != nil },
        set: { if !$0 { pending.wrappedValue = nil } }
      ),
      presenting: pending.wrappedValue
    ) { entry in
      Button("Stop sharing", role: .destructive) {
        pending.wrappedValue = nil
        Task {
          if await model.revoke(entry, sync: sync) { onRevoked?() }
        }
      }
      Button("Cancel", role: .cancel) { pending.wrappedValue = nil }
    } message: { _ in
      Text("They lose access to this lane now. A turn they started keeps running.")
    }
  }

  /// The share sheet's machine line under its title, where the system has one.
  @ViewBuilder
  func navigationSubtitleIfAvailable(_ text: String) -> some View {
    if #available(iOS 26.0, *) {
      navigationSubtitle(text)
    } else {
      self
    }
  }
}

// MARK: - Chat header mark

/// What a chat's header shows about its lane's sharing: nil while the lane is
/// not shared (or the phone has not read its machine's list yet).
struct LaneShareHeaderState: Equatable {
  let target: LaneShareTarget
  let people: Int
  /// A guest is connected now.
  let present: Bool
}

extension SyncService {
  /// The header state of a chat's lane, from the last list its machine gave.
  func laneShareHeaderState(laneId: String, laneName: String) -> LaneShareHeaderState? {
    guard let target = laneShareTarget(laneId: laneId, laneName: laneName) else { return nil }
    let live = LaneShareStatusStore.shared.shares(laneId: target.laneId, on: target.machine, sync: self).filter(\.isLive)
    guard !live.isEmpty else { return nil }
    return LaneShareHeaderState(target: target, people: live.count, present: live.contains(where: \.isHereNow))
  }
}

/// A small share icon in a chat's header when the chat's lane is shared,
/// filled while a guest is here now. Opens the lane's share sheet. The
/// parent shows it only with a state, so a bar never gets an empty item.
struct LaneShareHeaderButton: View {
  let state: LaneShareHeaderState
  var inToolbar = false

  var body: some View {
    Button {
      ADEHaptics.light()
      LaneSharePresenter.shared.present(state.target)
    } label: {
      if inToolbar {
        Label("Sharing", systemImage: state.present ? "person.2.fill" : "person.2")
      } else {
        Image(systemName: state.present ? "person.2.fill" : "person.2")
          .font(.system(size: 15, weight: .semibold))
          .foregroundStyle(state.present ? ADEColor.success : ADEColor.textSecondary)
          .frame(width: 32, height: 32)
          .contentShape(Rectangle())
      }
    }
    .buttonStyle(.plain)
    .foregroundStyle(state.present ? ADEColor.success : ADEColor.textPrimary)
    .accessibilityLabel(state.present
      ? "Shared lane, a guest is here now"
      : "Shared lane, \(state.people == 1 ? "1 person has" : "\(state.people) people have") access")
    .accessibilityHint("Opens who has access")
  }
}

extension View {
  /// Reads the lane machine's share list when a chat of the lane opens, at
  /// most once a minute per machine (`LaneShareStatusStore.staleAfter`).
  func laneShareStatusRefresh(laneId: String?, sync: SyncService) -> some View {
    task(id: "\(laneId ?? "")|\(sync.activeProjectId ?? "")") {
      guard let laneId, !laneId.isEmpty,
            let target = sync.laneShareTarget(laneId: laneId, laneName: "") else { return }
      LaneShareStatusStore.shared.refreshIfStale(target.machine, sync: sync)
    }
  }
}

// MARK: - Previews

#if DEBUG
enum LaneSharePreviewFixtures {
  static let now = Date().timeIntervalSince1970 * 1000

  static var shares: [LaneShareGivenEntry] {
    var collaborate = LaneSharePreset.collaborate.rights
    collaborate.limits.endsAt = now + 6 * 86_400_000
    return [
      LaneShareGivenEntry(
        grantId: "ls_00000000000000000000000000000001", laneId: "lane-1", receiverEmail: "maya@studio.dev",
        state: "active", endsAt: collaborate.limits.endsAt, link: "https://ade-app.dev/open?type=lane-share&id=ls_1",
        rights: collaborate, usage: LaneShareUsage(total: 31, today: 12, messagesLeftToday: 38, messagesLeftTotal: nil, dailyResetAt: nil),
        connectedDevices: 1
      ),
      LaneShareGivenEntry(
        grantId: "ls_00000000000000000000000000000002", laneId: "lane-1", receiverEmail: "sam.okafor@example.com",
        state: "pending", inviteExpiresAt: now + 20 * 3_600_000, link: "https://ade-app.dev/open?type=lane-share&id=ls_2",
        rights: LaneSharePreset.watch.rights, usage: LaneShareUsage(total: 0, today: 0, messagesLeftToday: nil, messagesLeftTotal: nil, dailyResetAt: nil)
      ),
      LaneShareGivenEntry(
        grantId: "ls_00000000000000000000000000000003", laneId: "lane-1", receiverEmail: "ci-bot@example.com",
        state: "active", rights: LaneSharePreset.watch.rights, createdBy: "agent"
      ),
    ]
  }

  static let target = LaneShareTarget(
    machine: ProjectCopyMachine(id: "", name: "Mac Studio", projectId: nil, rootPath: nil),
    laneId: "lane-1",
    navigationLaneId: "lane-1",
    laneName: "checkout-redesign"
  )

  @MainActor
  static func model() -> LaneShareSheetModel {
    LaneShareSheetModel(
      target: target,
      sync: SyncMenuSafePublisher.shared.service,
      list: LaneShareListResult(shares: shares, cliTyping: LaneShareCliTyping(available: true, reason: nil)),
      frozen: true
    )
  }

  /// Settings › Sharing across two computers.
  @MainActor
  static func sharingPage() -> (SharingEverywhereStore, [ProjectCopyMachine]) {
    let studio = target.machine
    let laptop = ProjectCopyMachine(id: "fleet-laptop", name: "MacBook Air", projectId: "p", rootPath: nil)
    var studioShares = shares
    for index in studioShares.indices { studioShares[index].laneLabel = "checkout-redesign" }
    let laptopShare = LaneShareGivenEntry(
      grantId: "ls_00000000000000000000000000000009", laneId: "lane-9", receiverEmail: "jo@example.com",
      state: "active", laneLabel: "perf-pass", rights: LaneSharePreset.comment.rights
    )
    let store = SharingEverywhereStore(
      machines: [studio, laptop],
      reads: [
        "": .init(value: LaneShareListResult(shares: studioShares), done: true),
        "fleet-laptop": .init(value: LaneShareListResult(shares: [laptopShare]), done: true),
      ],
      frozen: true
    )
    return (store, [studio, laptop])
  }
}

/// Fixture screens for the simulator:
///
///     xcrun simctl launch <udid> com.ade.ios -adePreviewScreen duo-lane-share
enum LaneSharePreviews {
  @MainActor
  static func view(_ name: String) -> AnyView? {
    switch name {
    case "duo-lane-share":
      return AnyView(LaneShareSheetFixture())
    case "duo-lane-share-person":
      return AnyView(NavigationStack {
        LaneSharePersonScreen(model: LaneSharePreviewFixtures.model(), grantId: "ls_00000000000000000000000000000001")
      })
    case "duo-lane-share-pending":
      return AnyView(NavigationStack {
        LaneSharePersonScreen(model: LaneSharePreviewFixtures.model(), grantId: "ls_00000000000000000000000000000002")
      })
    case "duo-lane-share-more":
      return AnyView(LaneShareRightsFixture())
    case "duo-settings-sharing":
      let (store, machines) = LaneSharePreviewFixtures.sharingPage()
      return AnyView(NavigationStack {
        SettingsSharingPage(syncService: SyncMenuSafePublisher.shared.service, store: store, machines: machines)
      })
    case "duo-lane-share-header":
      return AnyView(LaneShareHeaderFixture())
    default:
      return nil
    }
  }
}

private struct LaneShareSheetFixture: View {
  @State private var model = LaneSharePreviewFixtures.model()
  var body: some View {
    Color(.systemBackground).ignoresSafeArea().sheet(isPresented: .constant(true)) {
      LaneShareSheet(target: LaneSharePreviewFixtures.target, model: model)
    }
  }
}

private struct LaneShareRightsFixture: View {
  @State private var rights = LaneSharePreset.collaborate.rights
  var body: some View {
    NavigationStack {
      LaneShareRightsEditor(rights: $rights, cliTyping: LaneShareCliTyping(available: true, reason: nil))
    }
  }
}

/// The chat header mark: shared, and shared with a guest here now.
private struct LaneShareHeaderFixture: View {
  var body: some View {
    NavigationStack {
      List {
        Section("Shared, nobody here") {
          HStack { Text("checkout-redesign"); Spacer(); LaneShareHeaderButton(state: .init(target: LaneSharePreviewFixtures.target, people: 2, present: false)) }
        }
        Section("A guest is here now") {
          HStack { Text("checkout-redesign"); Spacer(); LaneShareHeaderButton(state: .init(target: LaneSharePreviewFixtures.target, people: 2, present: true)) }
        }
      }
      .navigationTitle("Chat header")
      .toolbar {
        ToolbarItem(placement: .topBarTrailing) {
          LaneShareHeaderButton(state: .init(target: LaneSharePreviewFixtures.target, people: 2, present: true), inToolbar: true)
        }
      }
    }
  }
}

#Preview("Share sheet") {
  Color.clear.sheet(isPresented: .constant(true)) {
    LaneShareSheet(target: LaneSharePreviewFixtures.target, model: LaneSharePreviewFixtures.model())
  }
}

#Preview("Person") {
  let model = LaneSharePreviewFixtures.model()
  return NavigationStack {
    LaneSharePersonScreen(model: model, grantId: "ls_00000000000000000000000000000001")
  }
}

#Preview("More options") {
  NavigationStack {
    LaneShareRightsEditor(rights: .constant(LaneSharePreset.collaborate.rights), cliTyping: nil)
  }
}
#endif
