import SwiftUI

// The Scouts tab's top part: every scout on the account, above the plain
// project-less chats (`PersonalChatsScreen(scouts: true)`). The list reads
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

/// The scouts, as rows of the Scouts list (`PersonalChatsScreen`'s `List`):
/// "Needs you", then "Pinned" (scouts and plain chats mixed, in pin order),
/// then the rest.
struct BotsListSection: View {
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @ObservedObject var store: BotsStore
  let searchText: String
  let onNewScout: () -> Void
  let onOpenScout: (String) -> Void
  /// Pin ids of the plain chats the Chats list shows now (a chat pin shows
  /// only while its machine lists the chat), and how to draw one.
  var listedChatPins: Set<String> = []
  var pinnedChat: (_ pinId: String, _ ruleAbove: Bool) -> AnyView = { _, _ in AnyView(EmptyView()) }

  @State private var pendingDelete: BotSummary?
  @State private var deleteError: String?

  private var visible: [BotSummary] {
    let needle = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return store.bots.filter { needle.isEmpty || $0.name.lowercased().contains(needle) || ($0.project?.name.lowercased().contains(needle) ?? false) }
  }

  /// Desktop `botRailSections`: scouts waiting on the person float up under
  /// "Needs you" (the longest waiting first); then the pins, in pin order
  /// (a pinned scout that needs you stays under "Needs you"); the rest
  /// follow, the most recently active first. Same rows; only the order changes.
  private var sections: (waiting: [BotSummary], pinned: [String], rest: [BotSummary]) {
    // Each date is read once, not per comparison.
    func at(_ text: String?) -> Date? { text.flatMap(BotRegistry.parseISODate) }
    func ordered(_ keyed: [(bot: BotSummary, at: Date)], newestFirst: Bool) -> [BotSummary] {
      keyed.sorted { a, b in
        if a.at != b.at { return newestFirst ? a.at > b.at : a.at < b.at }
        let order = a.bot.name.localizedCompare(b.bot.name)
        return order == .orderedSame ? a.bot.id < b.bot.id : order == .orderedAscending
      }.map(\.bot)
    }
    let shown = visible
    let waiting = shown.filter { $0.status?.needsYou == true }
    let waitingIds = Set(waiting.map(\.id))
    let shownIds = Set(shown.map(\.id))
    let pinned = store.pins.filter { BotRegistry.isBotId($0) ? shownIds.contains($0) && !waitingIds.contains($0) : listedChatPins.contains($0) }
    let pinnedIds = Set(pinned)
    let rest = shown.filter { $0.status?.needsYou != true && !pinnedIds.contains($0.id) }
      .map { (bot: $0, at: at($0.status?.lastReplyAt) ?? at($0.record.createdAt) ?? .distantPast) }
    return (
      ordered(waiting.map { (bot: $0, at: at($0.status?.needsYouSince) ?? .distantFuture) }, newestFirst: false),
      pinned,
      ordered(rest, newestFirst: true)
    )
  }

  @ViewBuilder
  private func row(_ bot: BotSummary, ruleAbove: Bool) -> some View {
    let pinned = store.isPinned(bot.id)
    Button {
      onOpenScout(bot.id)
    } label: {
      BotRow(bot: bot, home: homeView(bot), pinned: pinned)
    }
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

  @ViewBuilder
  private func rows(_ bots: [BotSummary]) -> some View {
    ForEach(Array(bots.enumerated()), id: \.element.id) { index, bot in
      row(bot, ruleAbove: index > 0)
    }
  }

  private func homeView(_ bot: BotSummary) -> BotHomeView {
    #if DEBUG
    if let fixture = store.fixtureHomeViews[bot.id] { return fixture }
    #endif
    return syncService.botHomeView(bot)
  }

  /// The open project's name while its CTO has no scout record, else nil.
  private var legacyCtoProjectName: String? {
    guard store.loaded, searchText.isEmpty, let project = syncService.activeProject else { return nil }
    if let id = syncService.activeProjectCtoBotId, store.bot(id) != nil { return nil }
    if store.registry.isDeleted(syncService.activeProjectCtoBotId ?? "") { return nil }
    return project.displayName
  }

  var body: some View {
    let sections = sections
    let waiting = store.loaded ? sections.waiting : []
    let pinned = store.loaded ? sections.pinned : []
    // Each part is list rows (no stack around them), so every row has its
    // own menu and swipe.
    Group {
      // Scouts waiting on the person float up under "Needs you"; the
      // section is gone when nobody waits.
      if !waiting.isEmpty {
        BotsSectionHeader(title: "Needs you", count: waiting.count)
          .botsListRow()
        rows(waiting)
      }
      if !pinned.isEmpty {
        BotsSectionHeader(title: "Pinned", count: pinned.count)
          .padding(.top, waiting.isEmpty ? 0 : 4)
          .botsListRow()
        ForEach(Array(pinned.enumerated()), id: \.element) { index, id in
          if BotRegistry.isBotId(id) {
            if let bot = store.bot(id) { row(bot, ruleAbove: index > 0) }
          } else {
            pinnedChat(id, index > 0)
          }
        }
      }
      BotsSectionHeader(title: Brand.botsTabLabel, count: waiting.isEmpty && pinned.isEmpty ? store.bots.count : sections.rest.count) {
        Button(action: onNewScout) {
          Image(systemName: "plus")
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(ADEColor.textPrimary)
            .frame(width: 44, height: 36)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("New \(Brand.botNoun)")
      }
      // Under another part the gap matches the one above "Chats" (14): the +
      // button's 36 pt target already puts 10 above the title.
      .padding(.top, waiting.isEmpty && pinned.isEmpty ? 0 : 4)
      // One dialog for the list, on a row that is always there.
      .botDeleteConfirmation(bot: $pendingDelete, store: store, error: $deleteError)
      .botsListRow()
      if let projectName = legacyCtoProjectName {
        // The open project's CTO before it has a scout record (an older
        // brain): its own CTO screen, on its project's home machine.
        NavigationLink {
          CtoRootScreen(isTabActive: true, pushed: true)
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
        ForEach(Array(sections.rest.enumerated()), id: \.element.id) { index, bot in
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

/// The small header over each part of the Scouts list.
struct BotsSectionHeader<Trailing: View>: View {
  let title: String
  var count: Int? = nil
  @ViewBuilder var trailing: () -> Trailing

  var body: some View {
    HStack(alignment: .center, spacing: 6) {
      Text(title)
        .font(.footnote.weight(.semibold))
        .foregroundStyle(ADEColor.textSecondary)
      if let count, count > 0 {
        Text("\(count)")
          .font(.footnote.monospacedDigit())
          .foregroundStyle(ADEColor.textMuted)
      }
      Spacer(minLength: 8)
      trailing()
    }
    .padding(.leading, ADEKit.inset)
    .padding(.trailing, 6)
    .padding(.top, 10)
    .accessibilityElement(children: .contain)
    .accessibilityAddTraits(.isHeader)
  }
}

extension BotsSectionHeader where Trailing == EmptyView {
  init(title: String, count: Int? = nil) {
    self.init(title: title, count: count, trailing: { EmptyView() })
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
          if !stacksTime {
            if bot.badges.needsYou {
              ADEKitTag(text: "Needs you", tone: .warn)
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
    Text(relativeTimestamp(at))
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
