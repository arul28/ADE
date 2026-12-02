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
  private(set) var edits: [String: Edit] = [:]
  /// A high-risk invite or change waiting for "I trust them".
  var pendingHighRisk: PendingHighRisk?
  var pendingRevoke: LaneShareGivenEntry?
  /// A preview's fixture: it never calls a machine.
  @ObservationIgnored private let frozen: Bool
  /// Counts started list reads; only the newest may publish.
  @ObservationIgnored private var loadGeneration = 0

  /// An unsaved change to one person: the rights shown when it was made, and
  /// the rights it set. Only the rights it changed are saved (`changes(from:appliedTo:)`).
  struct Edit {
    var base: LaneShareRights
    var rights: LaneShareRights
  }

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

  /// The latest saved rights with only this owner's changes on top.
  func shownRights(_ entry: LaneShareGivenEntry) -> LaneShareRights {
    let saved = savedRights(entry)
    guard let edit = edits[entry.grantId] else { return saved }
    return edit.rights.changes(from: edit.base, appliedTo: saved).forHost(cliTyping)
  }

  func setEdit(_ rights: LaneShareRights, for entry: LaneShareGivenEntry) {
    edits[entry.grantId] = Edit(base: savedRights(entry), rights: rights)
    formError = nil
  }

  /// The person's access changed elsewhere since this edit began.
  func editIsStale(_ entry: LaneShareGivenEntry) -> Bool {
    guard let edit = edits[entry.grantId] else { return false }
    return !edit.base.sameRights(savedRights(entry))
  }

  /// Stopped on the machine; the account directory has not recorded it yet.
  func isRevokePending(_ entry: LaneShareGivenEntry) -> Bool {
    LaneShareStatusStore.shared.isRevokePending(entry.grantId)
  }

  func canEdit(_ entry: LaneShareGivenEntry) -> Bool {
    entry.isEditable && !blocked && !isRevokePending(entry)
  }

  /// A change to save, or a share that holds no rights here yet.
  func isDirty(_ entry: LaneShareGivenEntry) -> Bool {
    guard canEdit(entry) else { return false }
    if entry.needsRights { return true }
    guard edits[entry.grantId] != nil else { return false }
    return !shownRights(entry).sameRights(savedRights(entry))
  }

  /// False, with a blocking notice, once the phone's focus moved off the
  /// machine and project this sheet opened on.
  private func scopeIsCurrent(_ sync: SyncService) -> Bool {
    guard sync.laneShareTargetIsCurrent(target) else {
      problem = LaneShareFailure(
        code: "focus_changed",
        message: "This phone switched computer or project. Open sharing again from the lane.",
        blocking: true
      )
      return false
    }
    return true
  }

  func load(sync: SyncService) async {
    guard !frozen, scopeIsCurrent(sync) else { return }
    loadGeneration += 1
    let generation = loadGeneration
    let storeKey = LaneShareStatusStore.key(target.machine, sync: sync)
    loading = true
    defer { if generation == loadGeneration { loading = false } }
    do {
      let result = try await sync.listLaneShares(on: target.machine)
      guard generation == loadGeneration else { return }
      list = result
      if LaneShareStatusStore.key(target.machine, sync: sync) == storeKey {
        LaneShareStatusStore.shared.store(result, forKey: storeKey)
      }
      problem = nil
      // A person who left the list (stopped elsewhere, ended) drops their edit.
      let ids = Set(shares.map(\.grantId))
      edits = edits.filter { ids.contains($0.key) }
    } catch let failure as LaneShareFailure {
      guard generation == loadGeneration else { return }
      problem = failure
    } catch {
      guard generation == loadGeneration else { return }
      problem = LaneShareFailure(code: nil, message: SyncUserFacingError.message(for: error), blocking: false)
    }
  }

  // MARK: Invite

  func invite(sync: SyncService) {
    guard !isBusy, !blocked else { return }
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
    guard !isBusy, !blocked, scopeIsCurrent(sync) else { return }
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
    guard !isBusy, !blocked, isDirty(entry) else { return }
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
    guard !isBusy, !blocked, scopeIsCurrent(sync) else { return }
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

  /// Returns the resulting grant id (may change if the directory replaced an expired invite).
  @discardableResult
  func resend(_ entry: LaneShareGivenEntry, sync: SyncService) async -> String? {
    guard !isBusy, !blocked, scopeIsCurrent(sync) else { return nil }
    busy = "resend"
    formError = nil
    defer { busy = nil }
    do {
      let result = try await sync.resendLaneShareInvite(grantId: entry.grantId, on: target.machine)
      ADEHaptics.success()
      toast = ADEToastMessage(
        text: "Invite sent again",
        kind: .success,
        action: result.directory?.link.map { link in ADEToastAction(title: "Copy link") { UIPasteboard.general.string = link } },
        detail: laneShareEmailNote(result.directory) ?? "The invite to \(entry.receiverEmail ?? "the guest") works for 24 hours."
      )
      await load(sync: sync)
      return result.grantId
    } catch {
      fail(error)
      return nil
    }
  }

  /// Returns whether the share is gone: stopped on the machine and recorded
  /// by the account directory. Until the directory records it, the person
  /// stays listed as "Removed here" with Stop sharing to retry.
  @discardableResult
  func revoke(_ entry: LaneShareGivenEntry, sync: SyncService) async -> Bool {
    guard !isBusy, !blocked, scopeIsCurrent(sync) else { return false }
    busy = "revoke"
    formError = nil
    defer { busy = nil }
    do {
      let result = try await sync.revokeLaneShare(grantId: entry.grantId, on: target.machine)
      ADEHaptics.success()
      edits[entry.grantId] = nil
      let recorded = result.directoryRevoked != false
      LaneShareStatusStore.shared.markRevokePending(entry.grantId, !recorded)
      toast = !recorded
        ? ADEToastMessage(
          text: "Stopped on \(target.machine.name)",
          kind: .info,
          detail: "The account directory did not record it yet. Stop sharing again to finish."
        )
        : ADEToastMessage(text: "Stopped sharing with \(entry.receiverEmail ?? "this guest")", kind: .success)
      await load(sync: sync)
      return recorded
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
    // The focused computer or the open project changed under a sheet of the
    // focused computer's lane: close it rather than act on the new focus.
    .onChange(of: syncService.laneShareFocusScope) { _, _ in
      if !syncService.laneShareTargetIsCurrent(model.target) { dismiss() }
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
      if model.list == nil && model.problem == nil {
        HStack(spacing: 10) {
          ProgressView().controlSize(.small)
          Text("Reading who has access…")
            .font(.subheadline)
            .foregroundStyle(ADEColor.textSecondary)
        }
        .adeSettingsListRow()
      } else if model.list == nil {
        // The first read failed: the notice above says why, with Try again.
        EmptyView()
      } else if model.shares.isEmpty {
        Text("Nobody else has access to this lane yet.")
          .font(.subheadline)
          .foregroundStyle(ADEColor.textSecondary)
          .adeSettingsListRow()
      } else {
        ForEach(model.shares) { entry in
          NavigationLink(value: LaneSharePersonRoute(grantId: entry.grantId)) {
            LaneSharePersonRow(
              entry: entry,
              access: model.edits[entry.grantId] == nil ? entry.accessTitle : model.shownRights(entry).accessTitle,
              revokePending: model.isRevokePending(entry)
            )
          }
          .adeSettingsListRow()
          .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if entry.isLive && entry.local {
              Button(role: .destructive) {
                model.pendingRevoke = entry
              } label: {
                Label(model.isRevokePending(entry) ? "Stop again" : "Stop sharing", systemImage: "person.crop.circle.badge.xmark")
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
  /// Stopped on the machine; the account directory has not recorded it yet.
  var revokePending = false

  var body: some View {
    let state = revokePending ? (text: "Removed here", tone: LaneShareTone.warn) : entry.stateLabel()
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
            .lineLimit(3)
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
  @State private var currentGrantId: String
  @Environment(\.dismiss) private var dismiss
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  /// This screen's own "Stop sharing?", apart from the list's swipe.
  @State private var pendingRevoke: LaneShareGivenEntry?

  init(model: LaneShareSheetModel, grantId: String) {
    self.model = model
    _currentGrantId = State(initialValue: grantId)
  }

  var body: some View {
    Group {
      if let entry = model.share(currentGrantId) {
        content(entry)
      } else {
        ADEEmptyStateView(symbol: "person.crop.circle.badge.xmark", title: "No longer shared", message: "This person has no access to the lane now.")
      }
    }
    .navigationTitle(model.share(currentGrantId)?.receiverEmail ?? "Guest")
    .navigationBarTitleDisplayMode(.inline)
    .laneShareRevokeConfirmation($pendingRevoke, model: model, sync: syncService, onRevoked: { dismiss() })
  }

  private func binding(_ entry: LaneShareGivenEntry) -> Binding<LaneShareRights> {
    Binding(
      get: { model.shownRights(entry) },
      set: { model.setEdit($0, for: entry) }
    )
  }

  private func content(_ entry: LaneShareGivenEntry) -> some View {
    let editable = model.canEdit(entry)
    let pending = model.isRevokePending(entry)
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
        if entry.local && !pending && (entry.state == "pending" || entry.inviteExpired()) {
          ADESettingsActionRow(title: "Resend invite", symbol: "envelope.arrow.triangle.branch", disabled: model.isBusy || model.blocked) {
            Task {
              if let sentGrantId = await model.resend(entry, sync: syncService) {
                currentGrantId = sentGrantId
              }
            }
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
          ADESettingsActionRow(title: pending ? "Stop sharing again" : "Stop sharing", symbol: "person.crop.circle.badge.xmark", destructive: true, disabled: model.isBusy || model.blocked) {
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
    let state = model.isRevokePending(entry) ? (text: "Removed here", tone: LaneShareTone.warn) : entry.stateLabel()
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
    if model.isRevokePending(entry) {
      return "Removed on \(model.target.machine.name), but the account directory has not recorded it yet. Stop sharing again to finish."
    }
    if entry.laneState == "missing" { return "The lane was deleted, so the share ended." }
    if !entry.local { return "This share was made on another computer. Change it there." }
    if entry.needsRights { return "\(model.target.machine.name) holds no rights for this share, so they get nothing. Save access here, or stop sharing." }
    if entry.laneState == "archived" { return "The lane is archived, so the share is paused. Unarchive the lane to resume it." }
    if editable && model.editIsStale(entry) { return "Access changed elsewhere. Only your changes are saved on top of it." }
    if entry.isHereNow && editable { return "Here now. A change applies to their next action." }
    return nil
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
    if inToolbar {
      button
        .foregroundStyle(state.present ? ADEColor.success : ADEColor.textPrimary)
    } else {
      button
        .buttonStyle(.plain)
    }
  }

  private var button: some View {
    Button {
      ADEHaptics.light()
      LaneSharePresenter.shared.present(state.target)
    } label: {
      if inToolbar {
        Label("Sharing", systemImage: state.present ? "person.2.fill" : "person.2")
      } else {
        WorkChatGlassCircleLabel(
          systemName: state.present ? "person.2.fill" : "person.2",
          glyphSize: 16,
          tint: state.present ? ADEColor.success : ADEColor.textSecondary
        )
      }
    }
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
