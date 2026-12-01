import Foundation
import SwiftUI

// Settings › Agents › Spend cap on the phone (ADE-233). The same account rows
// the desktop and the web edit: `usage.spendCap` under the project's repository
// scope ("This project") and under `all` ("All projects"), in the account
// settings store (push relay `/attention/account/settings`). Spend so far is the
// account server's count (`GET /account/spend`). The phone never runs a turn, so
// it never checks a cap; every computer does. Shapes and the provider table
// mirror `apps/desktop/src/shared/spendCap.ts`; keep the two the same.

// MARK: - The rule

enum SpendCapKind: String, CaseIterable, Codable {
  case usdPerWeek = "usd-per-week"
  case usdPerDay = "usd-per-day"
  case weeklyPercent = "weekly-percent"
  case fiveHourPercent = "five-hour-percent"
  case monthlyPercent = "monthly-percent"
  /// Old per-run caps: loaded and saved as they are, never offered for a new cap.
  case usdPerRun = "usd-per-run"

  static let offered: [SpendCapKind] = [.usdPerWeek, .usdPerDay, .weeklyPercent, .fiveHourPercent, .monthlyPercent]

  var label: String {
    switch self {
    case .usdPerDay: return "Dollars a day"
    case .usdPerWeek: return "Dollars a week"
    case .fiveHourPercent: return "% of 5-hour window"
    case .weeklyPercent: return "% of weekly window"
    case .monthlyPercent: return "% of monthly window"
    case .usdPerRun: return "Dollars a run"
    }
  }

  var isDollars: Bool { self == .usdPerDay || self == .usdPerWeek || self == .usdPerRun }

  var window: String? {
    switch self {
    case .fiveHourPercent: return "five_hour"
    case .weeklyPercent: return "weekly"
    case .monthlyPercent: return "monthly"
    default: return nil
    }
  }
}

enum SpendCapCounts: String, CaseIterable {
  case project, allProjects

  var label: String { self == .project ? "This project" : "All projects" }
}

struct SpendCapRule: Identifiable, Equatable {
  var id: String
  var kind: SpendCapKind
  var provider: String
  var limit: Double
  var chats: String
  var automations: String
  var counts: SpendCapCounts
  /// Kept as saved: the old per-rule and per-login parts the phone does not edit.
  var automationRuleId: String?
  var loginId: String?
  /// A row's key on this page: ids are unique only within one scope's list.
  var rowKey: String { "\(counts)|\(id)" }

  init(id: String, kind: SpendCapKind, provider: String, limit: Double, chats: String, automations: String,
       counts: SpendCapCounts, automationRuleId: String? = nil, loginId: String? = nil) {
    self.id = id
    self.kind = kind
    self.provider = provider
    self.limit = limit
    self.chats = chats
    self.automations = automations
    self.counts = counts
    self.automationRuleId = automationRuleId
    self.loginId = loginId
  }

  /// One stored rule, or nil when the phone can't read it (a newer kind).
  init?(json: [String: Any], counts: SpendCapCounts, index: Int) {
    guard let rawKind = json["kind"] as? String, let kind = SpendCapKind(rawValue: rawKind),
          let limit = (json["limit"] as? NSNumber)?.doubleValue, limit > 0 else { return nil }
    self.init(
      id: (json["id"] as? String) ?? "cap-\(index + 1)",
      kind: kind,
      provider: (json["provider"] as? String) ?? "any",
      limit: limit,
      chats: (json["chats"] as? String) == "block" ? "block" : "warn",
      automations: (json["automations"] as? String) == "warn" ? "warn" : "block",
      counts: counts,
      automationRuleId: json["automationRuleId"] as? String,
      loginId: json["loginId"] as? String
    )
  }

  var json: [String: Any] {
    var out: [String: Any] = [
      "id": id, "kind": kind.rawValue, "provider": provider,
      "limit": kind.window != nil ? min(100, limit) : limit,
      "chats": chats, "automations": automations,
    ]
    if let automationRuleId { out["automationRuleId"] = automationRuleId }
    if let loginId, kind.window != nil { out["loginId"] = loginId }
    return out
  }
}

/// What each provider can be capped on (the Chat surface of `SPEND_CAP_PROVIDERS`).
enum SpendCapProviders {
  struct Row {
    let id: String
    let label: String
    let dollars: Bool
    let windows: [String]
  }

  static let rows: [Row] = [
    Row(id: "claude", label: "Claude", dollars: true, windows: ["five_hour", "weekly"]),
    Row(id: "codex", label: "Codex", dollars: true, windows: ["five_hour", "weekly"]),
    Row(id: "cursor", label: "Cursor", dollars: false, windows: ["monthly"]),
    Row(id: "droid", label: "Droid", dollars: true, windows: []),
    Row(id: "opencode", label: "OpenCode", dollars: true, windows: ["five_hour", "weekly", "monthly"]),
    Row(id: "pi", label: "Pi", dollars: true, windows: []),
    Row(id: "muse", label: "Muse", dollars: false, windows: ["five_hour", "weekly"]),
    Row(id: "qwen", label: "Qwen", dollars: true, windows: []),
    Row(id: "kimi", label: "Kimi", dollars: true, windows: ["five_hour", "weekly"]),
    Row(id: "grok", label: "Grok", dollars: true, windows: ["weekly", "monthly"]),
    Row(id: "copilot", label: "Copilot", dollars: false, windows: ["monthly"]),
    Row(id: "devin", label: "Devin", dollars: false, windows: []),
    Row(id: "antigravity", label: "Antigravity", dollars: true, windows: []),
  ]

  static func canCap(_ kind: SpendCapKind, _ row: Row) -> Bool {
    if let window = kind.window { return row.windows.contains(window) }
    return row.dollars
  }

  static func label(_ id: String) -> String {
    id == "any" ? "Any provider" : rows.first { $0.id == id }?.label ?? id
  }

  /// "Can't be capped" for a kind, with why.
  static func notCounted(_ kind: SpendCapKind) -> String? {
    let missing = rows.filter { !canCap(kind, $0) }.map(\.label)
    guard !missing.isEmpty else { return nil }
    if let window = kind.window {
      let name = window == "five_hour" ? "5-hour" : window
      return "Can't be capped this way: \(missing.joined(separator: ", ")). They don't report a \(name) plan window."
    }
    return "Can't be capped in dollars: \(missing.joined(separator: ", ")). They run on a plan or don't report what a turn costs."
  }
}

// MARK: - Periods

enum SpendCapPeriods {
  /// When today (midnight) and this week (Monday midnight) began in `zone`, as epoch ms.
  static func starts(now: Date = Date(), zone: TimeZone) -> (day: Double, week: Double) {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    calendar.firstWeekday = 2
    let day = calendar.startOfDay(for: now)
    let week = calendar.dateInterval(of: .weekOfYear, for: now)?.start ?? day
    return (day.timeIntervalSince1970 * 1000, week.timeIntervalSince1970 * 1000)
  }
}

// MARK: - The account

struct SpendCapSums: Equatable {
  var usd: Double
  var estimated: Bool
  var byProvider: [String: (usd: Double, estimated: Bool)]
  var machines: Int

  static func == (lhs: SpendCapSums, rhs: SpendCapSums) -> Bool {
    lhs.usd == rhs.usd && lhs.estimated == rhs.estimated && lhs.machines == rhs.machines
  }

  init(usd: Double = 0, estimated: Bool = false, byProvider: [String: (usd: Double, estimated: Bool)] = [:], machines: Int = 0) {
    self.usd = usd
    self.estimated = estimated
    self.byProvider = byProvider
    self.machines = machines
  }

  init(json: [String: Any]?) {
    let providers = (json?["byProvider"] as? [String: [String: Any]]) ?? [:]
    self.init(
      usd: (json?["usd"] as? NSNumber)?.doubleValue ?? 0,
      estimated: (json?["estimated"] as? Bool) ?? false,
      byProvider: providers.mapValues { ((($0["usd"] as? NSNumber)?.doubleValue) ?? 0, ($0["estimated"] as? Bool) ?? false) },
      machines: (json?["machines"] as? NSNumber)?.intValue ?? 0
    )
  }
}

struct SpendCapTotals: Equatable {
  var projectDay: SpendCapSums
  var projectWeek: SpendCapSums
  var allDay: SpendCapSums
  var allWeek: SpendCapSums
}

/// The two account calls the page makes: the settings rows (push relay) and the totals (directory).
struct SpendCapAccountClient {
  enum ClientError: Error { case signedOut, unsupported, refused(String), transport }

  static let settingKey = "usage.spendCap"
  var session: URLSession = .adeAccount

  /// The stored value of `usage.spendCap` under `scope`, or nil when none.
  @MainActor
  func read(scope: String) async throws -> [String: Any]? {
    guard let base = AccountConfig.attentionRelayBaseURL else { throw ClientError.signedOut }
    var components = URLComponents(url: settingsURL(base), resolvingAgainstBaseURL: false)
    components?.queryItems = [URLQueryItem(name: "scope", value: scope)]
    guard let url = components?.url else { throw ClientError.transport }
    let data = try await send(url: url, method: "GET", body: nil)
    let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    let rows = (object?["settings"] as? [[String: Any]]) ?? []
    let row = rows.first { ($0["key"] as? String) == Self.settingKey && ($0["deleted"] as? Bool) != true }
    return row?["value"] as? [String: Any]
  }

  /// Writes (or, with nil, removes) the value under `scope`.
  @MainActor
  func write(scope: String, value: [String: Any]?) async throws {
    guard let base = AccountConfig.attentionRelayBaseURL else { throw ClientError.signedOut }
    if let value {
      let body = try JSONSerialization.data(withJSONObject: [
        "deviceId": AccountService.shared.attentionDeviceId,
        "settings": [["scope": scope, "key": Self.settingKey, "value": value, "changedAt": ISO8601DateFormatter().string(from: Date())]],
      ])
      _ = try await send(url: settingsURL(base), method: "PUT", body: body)
    } else {
      // A repository scope holds slashes (`repo:github.com/owner/name`); the
      // relay takes it as one path segment, so they are percent-encoded.
      var segment = CharacterSet.urlPathAllowed
      segment.remove("/")
      guard let scopeSegment = scope.addingPercentEncoding(withAllowedCharacters: segment),
            let keySegment = Self.settingKey.addingPercentEncoding(withAllowedCharacters: segment),
            let url = URL(string: "\(settingsURL(base).absoluteString)/\(scopeSegment)/\(keySegment)")
      else { throw ClientError.transport }
      _ = try await send(url: url, method: "DELETE", body: nil)
    }
  }

  /// The account server's counted dollars since `day` and `week` (epoch ms).
  @MainActor
  func totals(repoKey: String, day: Double, week: Double) async throws -> SpendCapTotals {
    guard let base = AccountConfig.directoryBaseURL else { throw ClientError.unsupported }
    var components = URLComponents(url: base.appendingPathComponent("account/spend"), resolvingAgainstBaseURL: false)
    components?.queryItems = [
      URLQueryItem(name: "repo", value: repoKey),
      URLQueryItem(name: "day", value: String(Int64(day))),
      URLQueryItem(name: "week", value: String(Int64(week))),
    ]
    guard let url = components?.url else { throw ClientError.transport }
    let data = try await send(url: url, method: "GET", body: nil)
    guard let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { throw ClientError.transport }
    let project = object["project"] as? [String: Any]
    let all = object["allProjects"] as? [String: Any]
    return SpendCapTotals(
      projectDay: SpendCapSums(json: project?["day"] as? [String: Any]),
      projectWeek: SpendCapSums(json: project?["week"] as? [String: Any]),
      allDay: SpendCapSums(json: all?["day"] as? [String: Any]),
      allWeek: SpendCapSums(json: all?["week"] as? [String: Any])
    )
  }

  private func settingsURL(_ base: URL) -> URL {
    base.appendingPathComponent("attention").appendingPathComponent("account").appendingPathComponent("settings")
  }

  /// One request with the account bearer, retried once with a fresh token after a 401.
  @MainActor
  private func send(url: URL, method: String, body: Data?) async throws -> Data {
    let account = AccountService.shared
    guard account.phase == .signedIn, let pairing = await account.pairingSession() else { throw ClientError.signedOut }
    let urlSession = session
    func request(_ token: String) async throws -> (Data, HTTPURLResponse) {
      var request = URLRequest(url: url)
      request.httpMethod = method
      request.httpBody = body
      request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
      request.setValue("application/json", forHTTPHeaderField: "Accept")
      if body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
      request.setValue(UUID().uuidString.lowercased(), forHTTPHeaderField: "X-ADE-Correlation-ID")
      request.timeoutInterval = 12
      request.cachePolicy = .reloadIgnoringLocalCacheData
      do {
        let (data, response) = try await urlSession.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw ClientError.transport }
        return (data, http)
      } catch let error as ClientError {
        throw error
      } catch {
        throw ClientError.transport
      }
    }
    var (data, http) = try await request(pairing.token)
    if http.statusCode == 401,
       account.isPairingCommitAuthorized(pairing.authorization),
       let refreshed = try? await account.freshRelaySession(expectedAuthorization: pairing.authorization).token {
      (data, http) = try await request(refreshed)
    }
    guard account.isPairingCommitAuthorized(pairing.authorization) else { throw ClientError.signedOut }
    switch http.statusCode {
    case 200..<300: return data
    case 404: throw ClientError.unsupported
    case 400, 409, 413, 507:
      let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
      let message = ((object?["error"] as? [String: Any])?["message"] as? String) ?? (object?["error"] as? String)
      throw ClientError.refused(message ?? "\(Brand.name) couldn't save the spend cap.")
    default: throw ClientError.transport
    }
  }
}

// MARK: - The page

/// Settings › Agents: the spend cap of the open project.
struct SettingsAgentsPage: View {
  let syncService: SyncService
  @ObservedObject private var account = AccountService.shared

  var body: some View {
    ADESettingsPage(route: .agents) {
      if account.phase != .signedIn {
        ADESettingsNotice(message: "Sign in to \(Brand.name) to see and change the spend cap from this phone.", tone: .neutral)
      } else if let project = syncService.activeProject {
        if let identity = AccountProjectIdentity(folder: project) {
          SettingsSpendCapEditor(repoKeys: repoKeys(identity.repoKey))
            .id(identity.repoKey)
        } else {
          ADESettingsNotice(
            message: "This project has no GitHub repository, so its spend cap lives on the computer that has it. Set it there.",
            tone: .neutral
          )
        }
      } else {
        ADESettingsNotice(message: SettingsPageCopy.openProject, tone: .neutral)
      }
    }
  }

  /// The repository's address, then its other addresses on the account (a renamed repository keeps its cap).
  private func repoKeys(_ own: String) -> [String] {
    let project = AccountProjectStore.shared.liveProjects.first { $0.repoKey == own || $0.aliases.contains(own) }
    guard let project else { return [own] }
    return [project.repoKey] + ([own] + project.aliases).filter { $0 != project.repoKey }.reduce(into: [String]()) { out, key in
      if !out.contains(key) { out.append(key) }
    }
  }
}

/// The editor over the account's rows. `repoKeys[0]` is where a save goes.
struct SettingsSpendCapEditor: View {
  let repoKeys: [String]
  var client = SpendCapAccountClient()
  #if DEBUG
  /// Previews: start from these rows and totals and make no request.
  var preview: (rules: [SpendCapRule], totals: SpendCapTotals?)? = nil
  #endif

  @State private var saved: [SpendCapRule] = []
  @State private var rules: [SpendCapRule] = []
  @State private var note: String?
  @State private var timeZone: TimeZone?
  /// Each row's own zone: its rules count days and weeks there (as computers check them).
  @State private var projectZone: TimeZone?
  @State private var allZone: TimeZone?
  @State private var totals: SpendCapTotals?
  @State private var totalsNote: String?
  @State private var phase: Phase = .loading
  @State private var saving = false
  @State private var toast: ADEToastMessage?

  enum Phase: Equatable { case loading, ready, failed(String) }

  private var dirty: Bool { rules != saved }

  var body: some View {
    Group {
      switch phase {
      case .loading:
        ADESettingsNotice(message: "Loading the spend cap…", tone: .neutral)
      case .failed(let message):
        ADESettingsNotice(message: message, actionTitle: "Try again") { Task { await load() } }
      case .ready:
        content
      }
    }
    .adeToast($toast)
    .task { await load() }
  }

  @ViewBuilder
  private var content: some View {
    ADESettingsSection(
      "Spend cap",
      hint: "Warn or block agents once this project spends what you set: dollars for pay-per-use turns, or a percent of a plan's window."
    ) {
      VStack(alignment: .leading, spacing: 12) {
        if let note { ADESettingsNotice(message: note, tone: .neutral) }
        if let totalsNote { Text(totalsNote).font(.system(size: 12.5)).foregroundStyle(ADEColor.textSecondary) }
        if rules.isEmpty {
          ADESettingsNotice(message: "No caps set. Agents run without a spend cap.", tone: .neutral)
        }
        ForEach($rules, id: \.rowKey) { $rule in
          ruleCard($rule)
        }
        HStack {
          Button {
            rules.append(SpendCapRule(
              id: "cap-\(Int(Date().timeIntervalSince1970 * 1000))", kind: .usdPerWeek, provider: "any", limit: 20,
              chats: "block", automations: "block", counts: .project
            ))
          } label: {
            Label("Add cap", systemImage: "plus")
          }
          .buttonStyle(ADEKitButtonStyle())
          Spacer()
          if dirty {
            Button("Reset") { rules = saved }
              .buttonStyle(ADEKitButtonStyle())
              .disabled(saving)
          }
          Button(saving ? "Saving…" : "Save") { Task { await save() } }
            .buttonStyle(ADEKitButtonStyle(prominent: true))
            .disabled(!dirty || saving)
        }
        Text("Counts every computer, \(Brand.cloudName) included. Two computers spending at once may go a little over; a turn already running always finishes. CLI sessions are warned, not stopped. Local models are free and never capped. Days start at midnight and weeks on Monday, in \((timeZone ?? .current).identifier).")
          .font(.system(size: 12))
          .foregroundStyle(ADEColor.textMuted)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
  }

  private func ruleCard(_ rule: Binding<SpendCapRule>) -> some View {
    let value = rule.wrappedValue
    let providers = [("any", "Any provider")] + SpendCapProviders.rows
      .filter { SpendCapProviders.canCap(value.kind, $0) }.map { ($0.id, $0.label) }
    let kinds = SpendCapKind.offered + (SpendCapKind.offered.contains(value.kind) ? [] : [value.kind])
    return VStack(alignment: .leading, spacing: 0) {
      ADESettingsRows {
        ADESettingsRow(title: "Counts") {
          Picker("Counts", selection: Binding(
            get: { value.counts },
            set: { next in
              // Ids are unique per scope: a row moving onto a taken id gets a new one.
              let taken = rules.contains { $0.counts == next && $0.id == rule.wrappedValue.id }
              rule.wrappedValue.counts = next
              if taken { rule.wrappedValue.id = "cap-\(Int(Date().timeIntervalSince1970 * 1000))" }
            }
          )) {
            ForEach(SpendCapCounts.allCases, id: \.self) { Text($0.label).tag($0) }
          }
          .labelsHidden()
        }
        ADESettingsRow(title: "Cap") {
          Picker("Cap", selection: Binding(
            get: { value.kind },
            set: { next in
              rule.wrappedValue.kind = next
              if let row = SpendCapProviders.rows.first(where: { $0.id == rule.wrappedValue.provider }), !SpendCapProviders.canCap(next, row) {
                rule.wrappedValue.provider = "any"
              }
            }
          )) {
            ForEach(kinds, id: \.self) { Text($0.label).tag($0) }
          }
          .labelsHidden()
        }
        ADESettingsRow(title: "Provider") {
          Picker("Provider", selection: rule.provider) {
            ForEach(providers, id: \.0) { Text($0.1).tag($0.0) }
            if !providers.contains(where: { $0.0 == value.provider }) {
              Text("\(SpendCapProviders.label(value.provider)) (not counted)").tag(value.provider)
            }
          }
          .labelsHidden()
        }
        ADESettingsRow(title: value.kind.window == nil ? "Limit ($)" : "Limit (%)") {
          TextField("Limit", value: rule.limit, format: .number)
            .keyboardType(.decimalPad)
            .multilineTextAlignment(.trailing)
            .frame(width: 90)
        }
        ADESettingsRow(title: "Your chats") {
          Picker("Your chats", selection: rule.chats) {
            Text("Block").tag("block")
            Text("Warn").tag("warn")
          }
          .labelsHidden()
        }
        ADESettingsRow(title: "Automations") {
          Picker("Automations", selection: rule.automations) {
            Text("Block").tag("block")
            Text("Warn").tag("warn")
          }
          .labelsHidden()
        }
      }
      VStack(alignment: .leading, spacing: 4) {
        if let spent = spentLine(value) {
          Text(spent).font(.system(size: 12.5, weight: .medium)).foregroundStyle(ADEColor.textSecondary)
        }
        if value.kind == .usdPerRun {
          Text("Per-run caps aren't counted yet, so this cap never stops a run.").font(.system(size: 12)).foregroundStyle(ADEColor.textMuted)
        }
        if value.counts == .allProjects && value.kind.isDollars {
          Text("Counts projects on GitHub only.").font(.system(size: 12)).foregroundStyle(ADEColor.textMuted)
        }
        if let notCounted = SpendCapProviders.notCounted(value.kind) {
          Text(notCounted).font(.system(size: 12)).foregroundStyle(ADEColor.textMuted).fixedSize(horizontal: false, vertical: true)
        }
        Button(role: .destructive) {
          rules.removeAll { $0.rowKey == value.rowKey }
        } label: {
          Text("Remove")
        }
        .buttonStyle(ADEKitButtonStyle(tone: .crit))
      }
      .padding(.top, 8)
    }
  }

  private func spentLine(_ rule: SpendCapRule) -> String? {
    guard let totals, rule.kind == .usdPerDay || rule.kind == .usdPerWeek else { return nil }
    let sums: SpendCapSums = switch (rule.counts, rule.kind) {
    case (.project, .usdPerDay): totals.projectDay
    case (.project, _): totals.projectWeek
    case (.allProjects, .usdPerDay): totals.allDay
    case (.allProjects, _): totals.allWeek
    }
    let usd = rule.provider == "any" ? sums.usd : sums.byProvider[rule.provider]?.usd ?? 0
    let estimated = rule.provider == "any" ? sums.estimated : sums.byProvider[rule.provider]?.estimated ?? false
    let period = rule.kind == .usdPerDay ? "today" : "this week"
    return "\(Self.usd(usd)) of \(Self.usd(rule.limit)) spent \(period)\(estimated ? " (estimated)" : "")"
  }

  static func usd(_ value: Double) -> String {
    value >= 100 ? "$\(Int(value.rounded()))" : String(format: "$%.2f", value)
  }

  // MARK: Load and save

  @MainActor
  private func load() async {
    #if DEBUG
    if let preview {
      saved = preview.rules
      rules = preview.rules
      totals = preview.totals
      timeZone = TimeZone(identifier: "America/New_York")
      phase = .ready
      return
    }
    #endif
    if phase != .ready { phase = .loading }
    do {
      var project: [String: Any]?
      for scope in repoKeys {
        if let value = try await client.read(scope: scope) {
          project = value
          break
        }
      }
      let everywhere = try await client.read(scope: "all")
      let projectRules = Self.rules(project, counts: .project)
      let allRules = Self.rules(everywhere, counts: .allProjects)
      saved = projectRules + allRules
      rules = saved
      note = (project?["note"] as? String) ?? (everywhere?["note"] as? String)
      projectZone = (project?["timeZone"] as? String).flatMap(TimeZone.init(identifier:))
      allZone = (everywhere?["timeZone"] as? String).flatMap(TimeZone.init(identifier:))
      timeZone = projectZone ?? allZone
      phase = .ready
      await loadTotals()
    } catch SpendCapAccountClient.ClientError.signedOut {
      phase = .failed("Sign in to \(Brand.name) again to see the spend cap.")
    } catch {
      phase = .failed("\(Brand.name) couldn't load the spend cap. Check your connection and try again.")
    }
  }

  @MainActor
  private func loadTotals() async {
    guard rules.contains(where: { $0.kind == .usdPerDay || $0.kind == .usdPerWeek }), let repoKey = repoKeys.first else {
      totals = nil
      totalsNote = nil
      return
    }
    // Each row counts in the zone Save gives it: its own, else the phone's.
    let projectRowZone = projectZone ?? .current
    let allRowZone = allZone ?? .current
    let starts = SpendCapPeriods.starts(zone: projectRowZone)
    do {
      var read = try await client.totals(repoKey: repoKey, day: starts.day, week: starts.week)
      // The all-projects row counts in its own zone when that differs.
      if allRowZone.identifier != projectRowZone.identifier,
         rules.contains(where: { $0.counts == .allProjects && ($0.kind == .usdPerDay || $0.kind == .usdPerWeek) }) {
        let allStarts = SpendCapPeriods.starts(zone: allRowZone)
        let all = try await client.totals(repoKey: repoKey, day: allStarts.day, week: allStarts.week)
        read.allDay = all.allDay
        read.allWeek = all.allWeek
      }
      totals = read
      let machines = max(1, read.projectWeek.machines)
      totalsNote = "Spent so far across \(machines) computer\(machines == 1 ? "" : "s")."
    } catch SpendCapAccountClient.ClientError.unsupported {
      totalsNote = "Spend so far shows once your account server counts it."
    } catch {
      totalsNote = "Couldn't read spend so far. Pull to try again later."
    }
  }

  @MainActor
  private func save() async {
    saving = true
    defer { saving = false }
    // A row keeps the zone it was saved in; a new row takes the phone's.
    let phoneZone = TimeZone.current
    let projectRowZone = projectZone ?? phoneZone
    let allRowZone = allZone ?? phoneZone
    // What this Save writes: an edit made while it runs stays unsaved.
    let snapshot = rules
    func value(_ counts: SpendCapCounts) -> [String: Any]? {
      let caps = snapshot.filter { $0.counts == counts && $0.limit > 0 }.map(\.json)
      let zone = counts == .project ? projectRowZone : allRowZone
      return caps.isEmpty ? nil : ["v": 1, "caps": caps, "timeZone": zone.identifier]
    }
    // Only a row the person changed is written: an untouched row keeps its
    // zone and any newer value another computer saved.
    func changed(_ counts: SpendCapCounts) -> Bool {
      snapshot.filter { $0.counts == counts } != saved.filter { $0.counts == counts }
    }
    do {
      if changed(.project) { try await client.write(scope: repoKeys[0], value: value(.project)) }
      if changed(.allProjects) { try await client.write(scope: "all", value: value(.allProjects)) }
      // Older addresses of a renamed repository hold no cap of their own any
      // more. One left behind comes back when the new address is empty, so a
      // failed removal fails the save.
      if changed(.project) {
        for scope in repoKeys.dropFirst() { try await client.write(scope: scope, value: nil) }
      }
      saved = snapshot
      note = nil
      if snapshot.contains(where: { $0.counts == .project }) { projectZone = projectRowZone }
      if snapshot.contains(where: { $0.counts == .allProjects }) { allZone = allRowZone }
      timeZone = projectZone ?? allZone
      toast = ADEToastMessage(text: "Spend cap saved. Every computer uses it within a minute.", kind: .info)
      await loadTotals()
    } catch SpendCapAccountClient.ClientError.refused(let message) {
      toast = ADEToastMessage(text: "Couldn't save the spend cap", kind: .failure, detail: message)
    } catch {
      toast = ADEToastMessage(text: "Couldn't save the spend cap", kind: .failure, detail: "Check your connection and try again.")
    }
  }

  private static func rules(_ value: [String: Any]?, counts: SpendCapCounts) -> [SpendCapRule] {
    let caps = (value?["caps"] as? [[String: Any]]) ?? []
    return caps.enumerated().compactMap { index, json in SpendCapRule(json: json, counts: counts, index: index) }
  }
}

#if DEBUG
/// `-adePreviewScreen settings-spend-cap`: Settings › Agents with three caps
/// (this project and all projects) and spend so far, from fixtures.
struct SpendCapPreviewHost: View {
  var body: some View {
    NavigationStack {
      ADESettingsPage(route: .agents) {
        SettingsSpendCapEditor(repoKeys: ["repo:github.com/acme/app"], preview: SpendCapPreviewHost.fixture)
      }
    }
  }

  static let fixture: (rules: [SpendCapRule], totals: SpendCapTotals?) = (
    rules: [
      SpendCapRule(id: "a", kind: .usdPerWeek, provider: "any", limit: 20, chats: "block", automations: "warn", counts: .project),
      SpendCapRule(id: "b", kind: .weeklyPercent, provider: "claude", limit: 80, chats: "warn", automations: "block", counts: .project),
      SpendCapRule(id: "c", kind: .usdPerDay, provider: "any", limit: 50, chats: "block", automations: "block", counts: .allProjects),
    ],
    totals: SpendCapTotals(
      projectDay: SpendCapSums(usd: 3.2, estimated: true, machines: 2),
      projectWeek: SpendCapSums(usd: 12.4, estimated: true, machines: 2),
      allDay: SpendCapSums(usd: 7.8, machines: 3),
      allWeek: SpendCapSums(usd: 31.5, machines: 3)
    )
  )
}

#Preview("Spend cap") {
  SpendCapPreviewHost()
}

#endif
