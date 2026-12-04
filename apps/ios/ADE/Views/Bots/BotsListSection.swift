import SwiftUI

// The Scouts page's scouts: every scout on the account, above the plain
// project-less chats (`PersonalChatsScreen`). The list reads
// the account registry on appear, on a relay settings change and when the
// app comes to the front; it never polls.

/// What one scout's row says under its name.
@MainActor
func botRowLine(_ bot: BotSummary, home: BotHomeView) -> String {
  switch home.kind {
  case .none:
    return "No home yet"
  case .machine where home.offline:
    // Only the person's own computer can be offline.
    return "\(home.label) is offline"
  default:
    break
  }
  // "Needs you" is the row's tag; the line says where it lives.
  if bot.status?.working == true && bot.status?.needsYou != true { return bot.status?.activity ?? "Working…" }
  let project = bot.project?.name
  return [home.label, project].compactMap { $0 }.joined(separator: " · ")
}

/// The hairline between two rows of one part of the list, drawn by the row
/// itself (the list's own separators are off).
struct BotsRowRule: ViewModifier {
  let shown: Bool
  func body(content: Content) -> some View {
    content.overlay(alignment: .top) {
      if shown { Rectangle().fill(ADEKit.rule).frame(height: 0.75).padding(.leading, 70) }
    }
  }
}

extension View {
  /// One row of the Scouts list: flat, no inset, its own hairline above.
  func botsListRow(ruleAbove: Bool = false) -> some View {
    modifier(BotsRowRule(shown: ruleAbove))
      .adeFlatRow(insets: EdgeInsets(), separator: .hidden)
  }
}

extension View {
  /// The row the Duo's detail column shows, as Work and Lanes mark theirs.
  func scoutsRowSelected(_ selected: Bool) -> some View {
    background {
      if selected {
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .fill(ADEColor.accent.opacity(0.12))
          .padding(.horizontal, 6)
      }
    }
    .accessibilityAddTraits(selected ? .isSelected : [])
  }
}

/// The small pin beside a pinned scout's or chat's name.
struct BotsPinMark: View {
  var body: some View {
    Image(systemName: "pin.fill")
      .font(.system(size: 9))
      .foregroundStyle(ADEColor.textMuted)
      .accessibilityHidden(true)
  }
}

/// Pin or Unpin, for a row's menu and its leading swipe.
struct BotsPinButton: View {
  let pinned: Bool
  let action: () -> Void
  var body: some View {
    Button(action: action) {
      Label(pinned ? "Unpin" : "Pin", systemImage: pinned ? "pin.slash" : "pin")
    }
  }
}

/// The Scouts page's two sections, Scouts and Chats (desktop `RailSections`).
/// Both headers always stay on screen and each list scrolls on its own, so
/// the top of the chats is in sight however many scouts there are. A collapsed
/// section drops to the bottom, as its header alone. `showsAll` (a search)
/// opens both, and keeps the person's choice for after it.
struct ScoutsSections<Scouts: View, Chats: View>: View {
  let showsAll: Bool
  let scoutCount: Int
  let needsYou: Int
  let chatCount: Int
  let onRefresh: () async -> Void
  @ViewBuilder var scouts: () -> Scouts
  @ViewBuilder var chats: () -> Chats

  private enum Part: String { case scouts, chats }

  @AppStorage("ade.bots.scoutsCollapsed") private var scoutsCollapsed = false
  @AppStorage("ade.bots.chatsCollapsed") private var chatsCollapsed = false
  @ScaledMetric(relativeTo: .footnote) private var headerHeight: CGFloat = 40
  @State private var height: CGFloat = 0
  @State private var contentHeight: [Part: CGFloat] = [:]
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private func collapsed(_ part: Part) -> Bool {
    !showsAll && (part == .scouts ? scoutsCollapsed : chatsCollapsed)
  }

  /// With both open, Scouts takes what it needs up to half the room, and more
  /// when the chats leave some over. Chats fills the rest.
  private var scoutsHeight: CGFloat {
    let room = max(0, height - 2 * headerHeight)
    let half = floor(room / 2)
    let left = contentHeight[.chats].map { room - $0 } ?? half
    return min(contentHeight[.scouts] ?? half, max(half, left))
  }

  var body: some View {
    let open = [Part.scouts, .chats].filter { !collapsed($0) }
    let docked = [Part.scouts, .chats].filter { collapsed($0) }
    VStack(spacing: 0) {
      ForEach(open, id: \.self) { part in
        header(part, ruled: part != open.first)
        list(part)
          .frame(height: part == .scouts && open.count == 2 ? scoutsHeight : nil)
      }
      if open.isEmpty { Spacer(minLength: 0) }
      ForEach(docked, id: \.self) { part in
        header(part, ruled: true)
      }
    }
    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
  }

  private func header(_ part: Part, ruled: Bool) -> some View {
    let isCollapsed = collapsed(part)
    let title = part == .scouts ? Brand.botsTabLabel : "Chats"
    let count = part == .scouts ? scoutCount : chatCount
    return Button {
      guard !showsAll else { return }
      ADEHaptics.light()
      withAnimation(reduceMotion ? nil : .snappy(duration: 0.28)) {
        if part == .scouts { scoutsCollapsed.toggle() } else { chatsCollapsed.toggle() }
      }
    } label: {
      HStack(spacing: 7) {
        Image(systemName: "chevron.down")
          .font(.system(size: 10, weight: .bold))
          .foregroundStyle(ADEColor.textMuted)
          .rotationEffect(.degrees(isCollapsed ? -90 : 0))
        Text(title)
          .font(.footnote.weight(.semibold))
          .foregroundStyle(ADEColor.textSecondary)
        Spacer(minLength: 8)
        if part == .scouts, isCollapsed, needsYou > 0 {
          ADEKitTag(text: needsYou == 1 ? "Needs you" : "\(needsYou) need you", tone: .warn)
        }
        if count > 0 {
          Text("\(count)")
            .font(.footnote.monospacedDigit())
            .foregroundStyle(ADEColor.textMuted)
        }
      }
      .padding(.horizontal, ADEKit.inset)
      .frame(height: headerHeight)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .overlay(alignment: .top) {
      if ruled { Rectangle().fill(ADEKit.rule).frame(height: 0.75) }
    }
    .accessibilityLabel(count > 0 ? "\(title), \(count)" : title)
    .accessibilityValue(isCollapsed ? "Collapsed" : "Expanded")
    .accessibilityAddTraits(.isHeader)
  }

  private func list(_ part: Part) -> some View {
    List {
      if part == .scouts { scouts() } else { chats() }
    }
    // Flat rows, like every other list column; the list's own separators are
    // off (each row draws its hairline) so swipe and menus work per row.
    .listStyle(.plain)
    .scrollContentBackground(.hidden)
    .environment(\.defaultMinListRowHeight, 1)
    .contentMargins(.vertical, 0, for: .scrollContent)
    .scrollIndicators(.hidden)
    .scrollBounceBehavior(.basedOnSize)
    .refreshable { await onRefresh() }
    .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height } action: { _, next in
      if next > 0, contentHeight[part] != next { contentHeight[part] = next }
    }
  }
}

/// The scouts, as rows of their section, in desktop's order (`botRailOrder`):
/// the ones waiting on the person, the pinned ones, then the rest.
struct BotsListSection: View {
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @ObservedObject var store: BotsStore
  let searchText: String
  /// The scout a wide display's detail column shows.
  var isSelected: (String) -> Bool = { _ in false }
  let onNewScout: () -> Void
  let onOpenScout: (String) -> Void

  @State private var pendingDelete: BotSummary?
  @State private var deleteError: String?

  private var visible: [BotSummary] {
    let needle = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return store.bots.filter { needle.isEmpty || $0.name.lowercased().contains(needle) || ($0.project?.name.lowercased().contains(needle) ?? false) }
  }

  private var ordered: [BotSummary] {
    // Each date is read once, not per comparison.
    func at(_ text: String?) -> Date? { text.flatMap(BotRegistry.parseISODate) }
    let pins = Dictionary(store.pins.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
    typealias Keyed = (bot: BotSummary, part: Int, key: Double)
    let keyed: [Keyed] = visible.map { bot in
      if bot.status?.needsYou == true {
        // The longest waiting first.
        return (bot, 0, (at(bot.status?.needsYouSince) ?? .distantFuture).timeIntervalSince1970)
      }
      if let pin = pins[bot.id] { return (bot, 1, Double(pin)) }
      // The most recently active first.
      let last = at(bot.status?.lastReplyAt) ?? at(bot.record.createdAt) ?? .distantPast
      return (bot, 2, -last.timeIntervalSince1970)
    }
    return keyed.sorted { a, b in
      if a.part != b.part { return a.part < b.part }
      if a.key != b.key { return a.key < b.key }
      let order = a.bot.name.localizedCompare(b.bot.name)
      return order == .orderedSame ? a.bot.id < b.bot.id : order == .orderedAscending
    }.map(\.bot)
  }

  @ViewBuilder
  private func row(_ bot: BotSummary, ruleAbove: Bool) -> some View {
    let pinned = store.isPinned(bot.id)
    Button {
      onOpenScout(bot.id)
    } label: {
      BotRow(bot: bot, home: homeView(bot), pinned: pinned)
    }
    .scoutsRowSelected(isSelected(bot.id))
    .buttonStyle(ADEKitRowButtonStyle())
    .adeContextMenu {
      BotsPinButton(pinned: pinned) { Task { await store.setPinned(bot.id, !pinned) } }
      Button(role: .destructive) {
        pendingDelete = bot
      } label: {
        Label("Delete", systemImage: "trash")
      }
    }
    .swipeActions(edge: .leading, allowsFullSwipe: true) {
      BotsPinButton(pinned: pinned) { Task { await store.setPinned(bot.id, !pinned) } }
        .tint(ADEColor.accent)
    }
    .botsListRow(ruleAbove: ruleAbove)
  }

  private func homeView(_ bot: BotSummary) -> BotHomeView {
    #if DEBUG
    if let fixture = store.fixtureHomeViews[bot.id] { return fixture }
    #endif
    return syncService.botHomeView(bot)
  }

  /// The open project's name when its machine is from before scouts: its CTO
  /// has no scout page there. A newer machine makes the record itself.
  private var legacyCtoProjectName: String? {
    guard !syncService.supportsRemoteAction("bots.call"), syncService.supportsRemoteAction("cto.getState"),
          store.loaded, searchText.isEmpty, let project = syncService.activeProject else { return nil }
    if let id = syncService.activeProjectCtoBotId, store.bot(id) != nil { return nil }
    if store.registry.isDeleted(syncService.activeProjectCtoBotId ?? "") { return nil }
    return project.displayName
  }

  var body: some View {
    // Each part is list rows (no stack around them), so every row has its
    // own menu and swipe.
    Group {
      // One dialog for the list, on a row that is always there.
      Color.clear.frame(height: 0)
        .botDeleteConfirmation(bot: $pendingDelete, store: store, error: $deleteError)
        .botsListRow()
      if let projectName = legacyCtoProjectName {
        // Its own CTO screen, on its project's home machine.
        NavigationLink {
          CtoRootScreen()
        } label: {
          LegacyCtoRow(name: "\(projectName) CTO", awaiting: syncService.ctoAttention.isAwaitingInput)
        }
        .buttonStyle(ADEKitRowButtonStyle())
        .botsListRow()
      }
      if !store.loaded && store.loading {
        HStack(spacing: 10) {
          ProgressView().controlSize(.small)
          Text("Loading \(Brand.botsNoun)…")
            .font(.footnote)
            .foregroundStyle(ADEColor.textSecondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, ADEKit.inset)
        .padding(.vertical, 12)
        .botsListRow(ruleAbove: legacyCtoProjectName != nil)
      } else if store.bots.isEmpty, let error = store.lastError {
        // A failed read is not an empty list: say so and offer the read again.
        HStack(spacing: 13) {
          VStack(alignment: .leading, spacing: 3) {
            Text("Couldn't load \(Brand.botsNoun)")
              .font(.system(.subheadline, design: .rounded).weight(.semibold))
              .foregroundStyle(ADEColor.textPrimary)
            Text(error)
              .font(.caption)
              .foregroundStyle(ADEColor.textSecondary)
              .fixedSize(horizontal: false, vertical: true)
          }
          Spacer(minLength: 8)
          Button("Retry") { Task { await store.reload() } }
            .font(.subheadline.weight(.semibold))
            .disabled(store.loading)
        }
        .padding(.horizontal, ADEKit.inset)
        .padding(.vertical, 11)
        .botsListRow(ruleAbove: legacyCtoProjectName != nil)
      } else if visible.isEmpty {
        Button(action: onNewScout) {
          HStack(spacing: 13) {
            ZStack {
              Circle().fill(ADEKit.track).frame(width: 40, height: 40)
              BotsGlyph(size: 24)
            }
            VStack(alignment: .leading, spacing: 3) {
              Text(searchText.isEmpty ? "Make a \(Brand.botNoun)" : "No matching \(Brand.botsNoun)")
                .font(.system(.subheadline, design: .rounded).weight(.semibold))
                .foregroundStyle(ADEColor.textPrimary)
              if searchText.isEmpty {
                Text("A \(Brand.botNoun) keeps one chat going and does a job you give it.")
                  .font(.caption)
                  .foregroundStyle(ADEColor.textSecondary)
                  .fixedSize(horizontal: false, vertical: true)
              }
            }
            Spacer(minLength: 8)
          }
          .padding(.horizontal, ADEKit.inset)
          .padding(.vertical, 11)
          .contentShape(Rectangle())
        }
        .buttonStyle(ADEKitRowButtonStyle())
        .disabled(!searchText.isEmpty)
        .botsListRow(ruleAbove: legacyCtoProjectName != nil)
      } else {
        ForEach(Array(ordered.enumerated()), id: \.element.id) { index, bot in
          row(bot, ruleAbove: index > 0 || legacyCtoProjectName != nil)
        }
      }
      if let line = store.pinError ?? (store.loaded && !store.bots.isEmpty ? store.lastError : nil) {
        Text(line)
          .font(.caption)
          .foregroundStyle(ADEColor.warning)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, ADEKit.inset)
          .padding(.vertical, 6)
          .botsListRow()
      }
    }
  }
}

/// One scout: its still avatar, name, one status line and the two badges.
struct BotRow: View {
  let bot: BotSummary
  let home: BotHomeView
  var pinned = false
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  private var line: String { botRowLine(bot, home: home) }
  /// At accessibility text sizes the time gets its own line, so the name is
  /// never squeezed to one letter.
  private var stacksTime: Bool { dynamicTypeSize.isAccessibilitySize }

  private var accessibilityText: String {
    var parts = [bot.name, line]
    if bot.badges.needsYou { parts.append("Needs you") }
    if bot.badges.unread { parts.append("Unread reply") }
    if bot.muted { parts.append("Muted") }
    if pinned { parts.append("Pinned") }
    return parts.joined(separator: ", ")
  }

  var body: some View {
    HStack(spacing: 13) {
      ZStack(alignment: .topTrailing) {
        // A still in a list: nothing here animates.
        BotAvatarView(look: bot.look, size: 40, state: .still, offline: home.offline)
        if bot.badges.unread && !bot.badges.needsYou {
          Circle()
            .fill(ADEColor.accent)
            .frame(width: 10, height: 10)
            .overlay(Circle().stroke(ADEColor.pageBackground, lineWidth: 2))
            .offset(x: 2, y: -1)
        }
      }

      VStack(alignment: .leading, spacing: 4) {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          Text(bot.name)
            .font(.system(.subheadline, design: .rounded).weight(bot.badges.unread ? .bold : .semibold))
            .foregroundStyle(ADEColor.textPrimary)
            .lineLimit(stacksTime ? 2 : 1)
            .layoutPriority(1)
          if bot.muted {
            Image(systemName: "bell.slash.fill")
              .font(.caption2)
              .foregroundStyle(ADEColor.textMuted)
          }
          Spacer(minLength: 8)
          if pinned { BotsPinMark() }
          if !stacksTime {
            if bot.badges.needsYou {
              // A narrow column keeps the name and shows the state as a dot.
              ViewThatFits(in: .horizontal) {
                ADEKitTag(text: "Needs you", tone: .warn).fixedSize()
                Circle().fill(ADEColor.warning).frame(width: 8, height: 8)
              }
            } else if let at = bot.status?.lastReplyAt {
              timeText(at)
                .fixedSize()
            }
          }
        }
        Text(line)
          .font(.caption)
          .foregroundStyle(home.offline ? ADEColor.warning : ADEColor.textSecondary)
          .lineLimit(stacksTime ? 2 : 1)
        if stacksTime {
          if bot.badges.needsYou {
            ADEKitTag(text: "Needs you", tone: .warn)
          } else if let at = bot.status?.lastReplyAt {
            timeText(at)
          }
        }
      }

      ADESettingsChevron()
    }
    .padding(.horizontal, ADEKit.inset)
    .padding(.vertical, 11)
    .contentShape(Rectangle())
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(accessibilityText)
    .accessibilityHint("Opens this \(Brand.botNoun).")
  }

  private func timeText(_ at: String) -> some View {
    Text(prCompactRelativeTime(at))
      .font(.caption2.monospacedDigit())
      .foregroundStyle(ADEColor.textMuted)
      .lineLimit(1)
  }
}

// MARK: - Delete

extension View {
  /// "Delete <name>?" for a scout. Delete only: there is no hide. The write
  /// puts the tombstone first, then the record with its delete time.
  func botDeleteConfirmation(bot: Binding<BotSummary?>, store: BotsStore, error: Binding<String?>, onDeleted: (() -> Void)? = nil) -> some View {
    self
      .confirmationDialog(
        bot.wrappedValue.map { "Delete \($0.name)?" } ?? "",
        isPresented: Binding(get: { bot.wrappedValue != nil }, set: { if !$0 { bot.wrappedValue = nil } }),
        titleVisibility: .visible,
        presenting: bot.wrappedValue
      ) { target in
        Button("Delete", role: .destructive) {
          Task { @MainActor in
            do {
              try await store.write(BotRegistryWrite(
                part: .deleted,
                botId: target.id,
                value: ["v": 1, "deletedAt": BotRegistry.nowISO()]
              ))
              ADEHaptics.success()
              onDeleted?()
            } catch let failure {
              ADEHaptics.error()
              error.wrappedValue = failure.localizedDescription
            }
          }
        }
        Button("Keep it", role: .cancel) {}
      } message: { target in
        Text(target.kind == .cto
          ? "It leaves every computer and this project's CTO is not made again. Its chat and memory stay in the project's own files."
          : "Its chat, memory and routines go for good, on every computer.")
      }
      .alert(
        "Couldn't delete",
        isPresented: Binding(get: { error.wrappedValue != nil }, set: { if !$0 { error.wrappedValue = nil } }),
        actions: { Button("OK", role: .cancel) {} },
        message: { Text(error.wrappedValue ?? "") }
      )
  }
}

/// The open project's CTO row before it has a scout record.
private struct LegacyCtoRow: View {
  let name: String
  let awaiting: Bool

  var body: some View {
    HStack(spacing: 13) {
      ZStack {
        RoundedRectangle(cornerRadius: 10, style: .continuous)
          .fill(ADEKit.track)
          .frame(width: 40, height: 40)
        Image("CtoMark")
          .renderingMode(.template)
          .resizable()
          .scaledToFit()
          .frame(width: 20, height: 20)
          .foregroundStyle(ADEColor.ctoAccent)
      }
      VStack(alignment: .leading, spacing: 4) {
        HStack(spacing: 6) {
          Text(name)
            .font(.system(.subheadline, design: .rounded).weight(.semibold))
            .foregroundStyle(ADEColor.textPrimary)
            .lineLimit(1)
          Spacer(minLength: 8)
          if awaiting { ADEKitTag(text: "Needs you", tone: .warn) }
        }
        Text("This project's CTO")
          .font(.caption)
          .foregroundStyle(ADEColor.textSecondary)
          .lineLimit(1)
      }
      ADESettingsChevron()
    }
    .padding(.horizontal, ADEKit.inset)
    .padding(.vertical, 11)
    .contentShape(Rectangle())
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(awaiting ? "\(name), needs you" : name)
    .accessibilityHint("Opens this project's CTO.")
  }
}
