import SwiftUI

// A scout's Apps part (desktop `BotAppsPanel`): the connected apps it can use
// where it lives, which account each one is, a switch per app for this scout
// alone, and the approvals it waits on. All of it is the account's
// (`/composio/…`), so it works with no computer awake and takes no pin.

/// One app action a scout waits on the person for.
struct BotAppApproval: Decodable, Identifiable, Equatable {
  struct Action: Decodable, Equatable {
    var toolkitSlug: String
    var accountLabel: String
    var actionTitle: String
  }

  var requestId: String
  var actions: [Action]
  var id: String { requestId }
}

extension ComposioConnectionItem {
  /// Which account it is: its own name when the person gave it one, then the
  /// email or username (desktop `composioAccountLine`).
  func accountLine(appName: String) -> String {
    let name = label.trimmingCharacters(in: .whitespaces)
    let hint = accountHint?.trimmingCharacters(in: .whitespaces) ?? ""
    let named = name.lowercased() != appName.lowercased() && name.lowercased() != hint.lowercased()
    return [named ? name : "", hint].filter { !$0.isEmpty }.joined(separator: " · ")
  }
}

@MainActor
final class BotAppsModel: ObservableObject {
  private struct PolicyAnswer: Decodable {
    struct Policy: Decodable {
      var disabledConnections: [String]?
      var disabledToolkits: [String]?
    }
    var policy: Policy
  }
  private struct ApprovalsAnswer: Decodable { var approvals: [BotAppApproval] }

  /// The account's connected apps; nil until read.
  @Published private(set) var connections: [ComposioConnectionItem]?
  @Published private(set) var approvals: [BotAppApproval] = []
  @Published private(set) var disabledConnections: Set<String> = []
  @Published private(set) var disabledToolkits: Set<String> = []
  /// The connection or the approval a save runs for.
  @Published private(set) var busy: Set<String> = []
  @Published private(set) var error: String?
  private let account = ComposioAppsStore()
  private var isFixture = false

  #if DEBUG
  static func fixture() -> BotAppsModel {
    let model = BotAppsModel()
    model.isFixture = true
    model.connections = ComposioAppsStore.previewFixture().connections
    model.disabledConnections = ["ca_preview_slack"]
    model.approvals = [
      BotAppApproval(requestId: "approval-1", actions: [.init(toolkitSlug: "gmail", accountLabel: "Work", actionTitle: "Send email")]),
    ]
    return model
  }
  #endif

  private func path(_ botId: String) -> String { "composio/chats/\(botId)/policy" }

  func load(_ botId: String) async {
    guard !isFixture else { return }
    await account.load(sync: false)
    if let message = account.errorMessage {
      error = message
      return
    }
    guard let (policyData, policyStatus) = await account.send("GET", path: path(botId)), (200..<300).contains(policyStatus),
          let policy = try? JSONDecoder().decode(PolicyAnswer.self, from: policyData).policy else {
      error = account.errorMessage ?? "Couldn't read which apps this \(Brand.botNoun) can use."
      return
    }
    disabledConnections = Set(policy.disabledConnections ?? [])
    disabledToolkits = Set(policy.disabledToolkits ?? [])
    connections = account.connections
    error = nil
    if let (data, status) = await account.send("GET", path: "composio/approvals?subjectId=\(botId)&status=pending"), (200..<300).contains(status),
       let answer = try? JSONDecoder().decode(ApprovalsAnswer.self, from: data) {
      approvals = answer.approvals
    } else {
      error = "Couldn't read what it waits on."
    }
  }

  func name(_ slug: String) -> String {
    ComposioCuratedAppEntry.curated.first { $0.slug == slug }?.name
      ?? account.allDisplayApps.first { $0.slug == slug }?.name
      ?? slug.replacingOccurrences(of: "_", with: " ").capitalized
  }

  /// The connections that work where the scout lives (server `whereAllowsMachine`).
  func usable(home: BotHomeView) -> [ComposioConnectionItem] {
    (connections ?? []).filter { connection in
      guard connection.status == "active" else { return false }
      guard let scope = connection.whereScope, scope.mode != "everywhere" else { return true }
      guard let key = home.kind == .cloud ? "__ade_cloud__" : home.accountMachineKey else { return false }
      return scope.machines.contains(key) == (scope.mode == "only")
    }
  }

  func setAllowed(_ connection: ComposioConnectionItem, _ on: Bool, botId: String) async {
    let previous = disabledConnections
    if on { disabledConnections.remove(connection.id) } else { disabledConnections.insert(connection.id) }
    guard !isFixture else { return }
    busy.insert(connection.id)
    defer { busy.remove(connection.id) }
    let body: [String: Any] = ["disabledConnections": disabledConnections.sorted(), "disabledToolkits": disabledToolkits.sorted()]
    guard let (_, status) = await account.send("PUT", path: path(botId), body: body), (200..<300).contains(status) else {
      disabledConnections = previous
      error = "Couldn't save the switch."
      return
    }
    error = nil
  }

  func resolve(_ approval: BotAppApproval, allow: Bool) async {
    guard !isFixture else {
      approvals.removeAll { $0.id == approval.id }
      return
    }
    busy.insert(approval.id)
    defer { busy.remove(approval.id) }
    guard let (_, status) = await account.send("POST", path: "composio/approvals/\(approval.id)/resolve", body: ["decision": allow ? "allow_once" : "deny"]),
          (200..<300).contains(status) else {
      error = "Couldn't answer the request."
      return
    }
    approvals.removeAll { $0.id == approval.id }
    error = nil
  }
}

struct BotAppsPart: View {
  let bot: BotSummary
  let home: BotHomeView
  @StateObject private var model: BotAppsModel

  init(bot: BotSummary, home: BotHomeView, isFixture: Bool) {
    self.bot = bot
    self.home = home
    #if DEBUG
    _model = StateObject(wrappedValue: isFixture ? .fixture() : BotAppsModel())
    #else
    _model = StateObject(wrappedValue: BotAppsModel())
    #endif
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if !model.approvals.isEmpty {
        CtoSectionTitle(title: "Waiting for your OK", count: model.approvals.count)
        ADESettingsRows {
          ForEach(model.approvals) { approvalRow($0) }
        }
      }
      CtoSectionTitle(title: "Apps on \(home.kind == .cloud ? Brand.cloudName : home.label)")
      let usable = model.usable(home: home)
      if model.connections == nil {
        if let error = model.error {
          BotReadFailedLine(what: "its apps", error: error) { await model.load(bot.id) }
        } else {
          CtoEmptyLine(symbol: "powerplug", text: "Loading…")
        }
      } else if usable.isEmpty {
        CtoEmptyLine(symbol: "powerplug", text: "No apps connected here", hint: "Connect apps in Settings › Integrations")
      } else {
        ADESettingsRows {
          ForEach(usable) { appRow($0) }
        }
      }
      if model.connections != nil, let error = model.error {
        ADESettingsNotice(message: error, tone: .crit).padding(.top, 10)
      }
      Text("Apps added as their own MCP servers follow the chat's access level. They don't ask through \(Brand.name).")
        .font(.footnote)
        .foregroundStyle(ADEColor.textMuted)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.top, 12)
    }
    .task { await model.load(bot.id) }
  }

  private func appRow(_ connection: ComposioConnectionItem) -> some View {
    let name = model.name(connection.toolkitSlug)
    let toolkitOff = model.disabledToolkits.contains(connection.toolkitSlug)
    let line = connection.accountLine(appName: name)
    return HStack(spacing: 12) {
      ADEBrandTile(brand: .connectedApp(slug: connection.toolkitSlug, name: name), size: 32)
      VStack(alignment: .leading, spacing: 1) {
        Text(name)
          .font(.subheadline)
          .foregroundStyle(ADEColor.textPrimary)
        if !line.isEmpty {
          Text(line)
            .font(.footnote)
            .foregroundStyle(ADEColor.textMuted)
        }
      }
      .lineLimit(1)
      Spacer(minLength: 8)
      Toggle("\(bot.name) can use \(name)", isOn: Binding(
        get: { !toolkitOff && !model.disabledConnections.contains(connection.id) },
        set: { on in Task { await model.setAllowed(connection, on, botId: bot.id) } }
      ))
      .labelsHidden()
      .tint(ADEColor.accent)
      // One save at a time: each sends the whole list.
      .disabled(toolkitOff || !model.busy.isEmpty)
    }
    .padding(.horizontal, ADEKit.inset)
    .frame(minHeight: 52)
  }

  private func approvalRow(_ approval: BotAppApproval) -> some View {
    HStack(spacing: 10) {
      // Allow covers every action of the request, so each is named.
      VStack(alignment: .leading, spacing: 1) {
        if approval.actions.isEmpty {
          Text("An app action")
            .font(.subheadline)
            .foregroundStyle(ADEColor.textPrimary)
        }
        ForEach(Array(approval.actions.enumerated()), id: \.offset) { _, action in
          Text(action.actionTitle)
            .font(.subheadline)
            .foregroundStyle(ADEColor.textPrimary)
          Text(action.accountLabel.isEmpty ? model.name(action.toolkitSlug) : action.accountLabel)
            .font(.footnote)
            .foregroundStyle(ADEColor.textMuted)
        }
      }
      .padding(.vertical, 8)
      .lineLimit(1)
      Spacer(minLength: 8)
      Group {
        Button("Deny") { Task { await model.resolve(approval, allow: false) } }
          .buttonStyle(ADEKitButtonStyle())
        Button("Allow") { Task { await model.resolve(approval, allow: true) } }
          .buttonStyle(ADEKitButtonStyle(prominent: true))
      }
      .disabled(model.busy.contains(approval.id))
    }
    .padding(.horizontal, ADEKit.inset)
    .frame(minHeight: 52)
  }
}
