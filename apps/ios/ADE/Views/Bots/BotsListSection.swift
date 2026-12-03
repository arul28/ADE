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
  if bot.status?.working == true && bot.status?.needsYou != true { return "Working…" }
  let project = bot.project?.name
  return [home.label, project].compactMap { $0 }.joined(separator: " · ")
}

/// The scouts, as rows in the same kit panel the chats use.
struct BotsListSection: View {
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @ObservedObject var store: BotsStore
  let searchText: String
  let onNewScout: () -> Void

  @State private var pendingDelete: BotSummary?
  @State private var deleteError: String?

  private var visible: [BotSummary] {
    let needle = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let rows = store.bots.filter { needle.isEmpty || $0.name.lowercased().contains(needle) || ($0.project?.name.lowercased().contains(needle) ?? false) }
    // Needs you first, then unread, then the registry's order (oldest first).
    return rows.enumerated().sorted { lhs, rhs in
      let l = lhs.element.badges, r = rhs.element.badges
      if l.needsYou != r.needsYou { return l.needsYou }
      if l.unread != r.unread { return l.unread }
      return lhs.offset < rhs.offset
    }.map(\.element)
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
    VStack(spacing: 0) {
      BotsSectionHeader(title: Brand.botsTabLabel, count: store.bots.count) {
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
      if let projectName = legacyCtoProjectName {
        // The open project's CTO before it has a scout record (an older
        // brain): its own CTO screen, on its project's home machine.
        NavigationLink {
          CtoRootScreen(isTabActive: true, pushed: true)
        } label: {
          LegacyCtoRow(name: "\(projectName) CTO", awaiting: syncService.ctoAttention.isAwaitingInput)
        }
        .buttonStyle(ADEKitRowButtonStyle())
        if !visible.isEmpty || store.loading {
          Rectangle().fill(ADEKit.rule).frame(height: 0.75).padding(.leading, 70)
        }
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
      } else if visible.isEmpty {
        Button(action: onNewScout) {
          HStack(spacing: 13) {
            ZStack {
              Circle().fill(ADEKit.track).frame(width: 40, height: 40)
              Image(systemName: "pawprint")
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(ADEColor.textSecondary)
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
      } else {
        ForEach(Array(visible.enumerated()), id: \.element.id) { index, bot in
          if index > 0 {
            Rectangle().fill(ADEKit.rule).frame(height: 0.75).padding(.leading, 70)
          }
          NavigationLink {
            BotScreen(botId: bot.id)
          } label: {
            BotRow(bot: bot, home: homeView(bot))
          }
          .buttonStyle(ADEKitRowButtonStyle())
          .adeContextMenu {
            Button(role: .destructive) {
              pendingDelete = bot
            } label: {
              Label("Delete", systemImage: "trash")
            }
          }
        }
      }
      if let lastError = store.lastError, store.loaded {
        Text(lastError)
          .font(.caption)
          .foregroundStyle(ADEColor.warning)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, ADEKit.inset)
          .padding(.vertical, 6)
      }
    }
    .botDeleteConfirmation(bot: $pendingDelete, store: store, error: $deleteError)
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

  private var line: String { botRowLine(bot, home: home) }

  private var accessibilityText: String {
    var parts = [bot.name, line]
    if bot.badges.needsYou { parts.append("Needs you") }
    if bot.badges.unread { parts.append("Unread reply") }
    if bot.muted { parts.append("Muted") }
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
            .lineLimit(1)
            .layoutPriority(1)
          if bot.muted {
            Image(systemName: "bell.slash.fill")
              .font(.caption2)
              .foregroundStyle(ADEColor.textMuted)
          }
          Spacer(minLength: 8)
          if bot.badges.needsYou {
            ADEKitTag(text: "Needs you", tone: .warn)
          } else if let at = bot.status?.lastReplyAt {
            Text(relativeTimestamp(at))
              .font(.caption2.monospacedDigit())
              .foregroundStyle(ADEColor.textMuted)
              .lineLimit(1)
              .fixedSize()
          }
        }
        Text(line)
          .font(.caption)
          .foregroundStyle(home.offline ? ADEColor.warning : ADEColor.textSecondary)
          .lineLimit(1)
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
          ? "Its chat, memory and routines go for good, on every computer, and this project's CTO is not made again."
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
