import SwiftUI

struct PersonalChatsScreen: View {
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @EnvironmentObject private var machineFleet: MachineFleet
  /// The Duo's two-column Chats window: a row picks the chat for the detail
  /// column instead of pushing it. Nil everywhere else.
  var onSelect: ((AgentChatSessionSummary, _ machineKey: String?) -> Void)? = nil
  /// The chat the detail column shows, drawn selected in the list.
  var selectedSessionId: String? = nil
  /// Back to the Hub from the Duo's Chats window; nil when the list is
  /// pushed (the ‹ then pops it).
  var onClose: (() -> Void)? = nil
  /// The Scouts tab: every scout above the chats (`BotsListSection`). The
  /// scouts are read from the account on appear, after this phone's writes,
  /// when the app comes to the front and when a connected machine says they
  /// changed (`bots_event`); never on a timer.
  var scouts = false
  @ObservedObject private var bots = BotsStore.shared
  @Environment(\.scenePhase) private var scenePhase
  @State private var newScoutPresented = false
  /// The Scouts header's search, opened from its icon when the row is too
  /// narrow to hold the field (a small phone, a large text size).
  @State private var scoutSearchOpen = false
  @FocusState private var scoutSearchFocused: Bool
  @State private var madeScoutId: String?
  /// The plain chat a row opened (the phone; the Duo picks with `onSelect`).
  @State private var openChat: PersonalChatRowEntry?
  /// The plain chat "Make this a scout" is open for.
  @State private var adoptChat: PersonalChatRowEntry?
  /// Chats made scouts: gone from the list at once, before the machine's list says so.
  @State private var adoptedSessionIds: Set<String> = []
  #if DEBUG
  /// The preview screens' plain chats; nil reads the machines.
  var fixtureChats: [AgentChatSessionSummary]? = nil
  /// The preview screens' machines: one computer of the person's own,
  /// focused, that can't be reached; false reads the real machines.
  var fixtureOwnComputerOff = false
  /// The preview screens: the machine's answer to "Make this a scout"; nil makes it.
  var fixtureAdoptRefusal: String? = nil
  #endif
  @Environment(\.dismiss) private var dismiss
  @State private var searchText = ""
  @State private var loading = false
  @State private var errorMessage: String?
  @State private var newChatPresented = false
  @State private var showsArchived = false
  @State private var sessionsByMachine: [String: [AgentChatSessionSummary]] = [:]
  /// Fleet machines whose last list read failed, by machine key, with their names.
  @State private var failedMachineNames: [String: String] = [:]

  private var primaryMachineKey: String { syncService.focusedMachineKey ?? "primary" }
  /// Chats of the machines whose work lists (`fleetMachineListsWork`): an
  /// offline, parked or disconnected computer's chats are not listed.
  private var rows: [PersonalChatRowEntry] {
    #if DEBUG
    if let fixtureChats { return fixtureChats.map { PersonalChatRowEntry(summary: $0, machineKey: nil) } }
    #endif
    var result = !syncService.focusedMachineListsWork ? [] : (sessionsByMachine[primaryMachineKey] ?? syncService.personalChatSessions).map {
      PersonalChatRowEntry(summary: $0, machineKey: syncService.focusedMachineKey)
    }
    for machine in machineFleet.listedMachines {
      result += (sessionsByMachine[machine.machineKey] ?? []).map {
        PersonalChatRowEntry(summary: $0, machineKey: machine.machineKey)
      }
    }
    return result.sorted { lhs, rhs in
      let lhsArchived = lhs.summary.archivedAt != nil
      let rhsArchived = rhs.summary.archivedAt != nil
      if lhsArchived != rhsArchived { return !lhsArchived }
      let lhsAttention = lhs.summary.awaitingInput == true || lhs.summary.status == "awaiting-input"
      let rhsAttention = rhs.summary.awaitingInput == true || rhs.summary.status == "awaiting-input"
      if lhsAttention != rhsAttention { return lhsAttention }
      if lhs.summary.lastActivityAt != rhs.summary.lastActivityAt {
        return lhs.summary.lastActivityAt > rhs.summary.lastActivityAt
      }
      return lhs.id < rhs.id
    }
  }

  private var canCreateChat: Bool {
    syncService.canInvokeRemoteAction("personalChats.create")
      || machineFleet.liveMachineKeys.contains { machineFleet.connection(for: $0)?.supportsAction("personalChats.create") == true }
  }

  private var visibleSessions: [PersonalChatRowEntry] {
    let needle = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return rows.filter { entry in
      let session = entry.summary
      guard !adoptedSessionIds.contains(session.sessionId) else { return false }
      guard showsArchived || session.archivedAt == nil else { return false }
      guard !needle.isEmpty else { return true }
      return (session.title ?? "").lowercased().contains(needle)
        || (session.lastOutputPreview ?? "").lowercased().contains(needle)
        || session.provider.lowercased().contains(needle)
        || session.model.lowercased().contains(needle)
    }
  }

  var body: some View {
    ZStack {
      ADEColor.pageBackground.ignoresSafeArea()
      if !scouts && loading && rows.isEmpty {
        ProgressView("Loading chats…")
          .tint(ADEColor.accent)
          .foregroundStyle(ADEColor.textSecondary)
      } else if scouts {
        chatList
      } else if visibleSessions.isEmpty && searchText.isEmpty && !failedMachineNames.isEmpty && errorMessage == nil {
        // A machine that did not answer is not "no chats".
        ADENoticeCard(
          title: "Chats unavailable",
          message: failedMachinesMessage,
          icon: "exclamationmark.triangle.fill",
          tint: ADEColor.warning,
          actionTitle: "Retry",
          action: { Task { await refresh() } }
        )
        .padding(16)
      } else if visibleSessions.isEmpty {
        emptyState
      } else {
        chatList
      }
    }
    // The 5 s refresh must not drop a row (or swap in the empty state) while
    // that row's menu is open; the list catches up when the menu closes.
    .adeMenuHold()
    // Every list column's header (Work, Lanes): ‹ ADE and the title, then
    // search with its filter inside, and New chat.
    .navigationTitle("")
    .adeAnalyticsScreen(.personalChats)
    .navigationBarTitleDisplayMode(.inline)
    .navigationBarBackButtonHidden(true)
    // The Scouts tab draws its own one-row header (title, search, filter,
    // new chat), so the bar's own row is hidden there.
    .toolbar(scouts ? .hidden : .automatic, for: .navigationBar)
    .toolbar {
      if !scouts {
      ToolbarItem(placement: .topBarLeading) {
        HStack(spacing: 6) {
          WorkHeaderProjectButton(iconDataUrl: nil) {
            if let onClose { onClose() } else { dismiss() }
          }
          .accessibilityLabel("Back to all projects")
          Text(scouts ? Brand.botsTabLabel : "Chats")
            .font(.system(size: 22, weight: .heavy, design: .rounded))
            .foregroundStyle(ADEColor.textPrimary)
            .lineLimit(1)
            .fixedSize()
            .accessibilityAddTraits(.isHeader)
        }
        .padding(.horizontal, 4)
      }
      .sharedBackgroundVisibility(.hidden)
      }
    }
    .safeAreaInset(edge: .top, spacing: 0) {
      if scouts {
        scoutsHeader
      } else {
      HStack(spacing: 8) {
        LaneHeaderSearchField(
          searchText: $searchText,
          prompt: scouts ? "Search \(Brand.botsNoun) and chats" : "Search chats",
          filterLabel: "Chat filters"
        ) {
          Toggle("Show archived", isOn: $showsArchived)
        } filterActive: {
          showsArchived
        }
        Button {
          newChatPresented = true
        } label: {
          Image(systemName: "square.and.pencil")
            .font(.system(size: 18, weight: .medium))
            .foregroundStyle(canCreateChat ? ADEColor.textPrimary : ADEColor.textMuted)
            .frame(width: 36, height: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!canCreateChat)
        .accessibilityLabel("New chat")
        .accessibilityHint(canCreateChat
          ? "Starts a conversation that is not linked to a project."
          : "Connect to a compatible \(Brand.name) machine to start a chat.")
      }
      .padding(.horizontal, 16)
      .padding(.bottom, 6)
      .background(ADEColor.pageBackground.opacity(0.94))
      }
    }
    .navigationDestination(isPresented: $newChatPresented) {
      PersonalChatNewScreen()
    }
    .navigationDestination(item: $madeScoutId) { id in
      BotScreen(botId: id)
    }
    .sheet(item: $adoptChat) { entry in
      adoptSheet(entry)
    }
    // A chat made a scout (from its row here or its own ⋯): it leaves the
    // list at once, and the scout's page opens once the sheet or the chat
    // has gone.
    .onReceive(NotificationCenter.default.publisher(for: .daexChatMadeScout)) { note in
      guard let sessionId = note.userInfo?["sessionId"] as? String,
            let botId = note.userInfo?["botId"] as? String else { return }
      adoptedSessionIds.insert(sessionId)
      Task { @MainActor in
        try? await Task.sleep(nanoseconds: 450_000_000)
        madeScoutId = botId
        await refresh(quietly: true)
      }
    }
    .sheet(isPresented: $newScoutPresented) {
      NewBotSheet(store: bots) { id in
        madeScoutId = id
      }
      .environmentObject(machineFleet)
    }
    // A link named a scout (`daex://bot/<id>`): open it once the list shows.
    .task(id: bots.pendingScoutId) {
      guard scouts, let id = await bots.takePendingScout() else { return }
      madeScoutId = id
    }
    .task {
      // The Chats list on its own reads the account once too, for its pins.
      guard scouts || !bots.loaded else { return }
      await bots.reload()
    }
    .onChange(of: scenePhase) { _, phase in
      guard scouts, phase == .active else { return }
      Task { await bots.reload() }
    }

    .safeAreaInset(edge: .top, spacing: 0) {
      // A small tinted capsule, not a full-width band: the band also tinted
      // the bar above it into one beige slab. On the Scouts tab it sits over
      // the plain chats only (scouts come from the account).
      if scouts {
        EmptyView()
      } else if syncService.connectionState.isHostUnreachable {
        offlineNotice(Label("Offline · showing saved chats", systemImage: "wifi.slash"))
      } else if !failedMachineNames.isEmpty && !visibleSessions.isEmpty {
        offlineNotice(Label(failedMachinesMessage, systemImage: "exclamationmark.triangle"))
      }
    }
    .overlay(alignment: .bottom) {
      if let errorMessage {
        ADENoticeCard(
          title: "Chats unavailable",
          message: errorMessage,
          icon: "exclamationmark.triangle.fill",
          tint: ADEColor.warning,
          actionTitle: "Retry",
          action: { Task { await refresh() } }
        )
          .padding(16)
          .transition(.move(edge: .bottom).combined(with: .opacity))
      }
    }
    .task(id: syncService.connectionState) {
      await refresh(quietly: !rows.isEmpty)
      while !Task.isCancelled && !syncService.connectionState.isHostUnreachable {
        try? await Task.sleep(nanoseconds: 5_000_000_000)
        guard !Task.isCancelled else { return }
        await refresh(quietly: true)
      }
    }
  }

  /// The plain chats' connection line on the Scouts tab: only when one of the
  /// person's own computers can't be reached (never for DAEX Cloud alone).
  private var scoutsChatsNotice: Label<Text, Image>? {
    guard hasOwnComputer else { return nil }
    if focusedHostUnreachable, ownComputerFocused {
      return Label("Offline · showing saved chats", systemImage: "wifi.slash")
    }
    if !failedMachineNames.isEmpty && !visibleSessions.isEmpty {
      return Label(failedMachinesMessage, systemImage: "exclamationmark.triangle")
    }
    return nil
  }

  private var focusedHostUnreachable: Bool {
    #if DEBUG
    if fixtureOwnComputerOff { return true }
    #endif
    return syncService.connectionState.isHostUnreachable
  }

  private var ownComputerFocused: Bool {
    #if DEBUG
    if fixtureOwnComputerOff { return true }
    #endif
    guard let key = syncService.focusedMachineKey else { return false }
    return !syncService.cloudMachineFleetKeys.contains(key)
  }

  private var hasOwnComputer: Bool {
    #if DEBUG
    if fixtureOwnComputerOff { return true }
    #endif
    return ownComputerFocused || machineFleet.machines.contains { !$0.isCloud }
  }

  // MARK: Scouts header

  /// One row: ‹ DAEX and the title, then search (its filter inside) and New
  /// chat. When the row can't hold the field, search is an icon that opens
  /// the field over the title.
  private var scoutsHeader: some View {
    HStack(spacing: 8) {
      if scoutSearchOpen {
        HStack(spacing: 6) {
          Image(systemName: "magnifyingglass")
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(ADEColor.textMuted)
            .accessibilityHidden(true)
          TextField("Search \(Brand.botsNoun) and chats", text: $searchText)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .font(.subheadline)
            .submitLabel(.search)
            .focused($scoutSearchFocused)
        }
        .padding(.horizontal, 10)
        .frame(minHeight: 40)
        .frame(maxWidth: .infinity)
        .background(ADEColor.composerBackground, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(ADEColor.glassBorder, lineWidth: 0.5))
        Button("Cancel") {
          searchText = ""
          scoutSearchFocused = false
          withAnimation(.snappy(duration: 0.2)) { scoutSearchOpen = false }
        }
        .font(.subheadline.weight(.medium))
        .fixedSize()
      } else {
        HStack(spacing: 6) {
          WorkHeaderProjectButton(iconDataUrl: nil) {
            if let onClose { onClose() } else { dismiss() }
          }
          .accessibilityLabel("Back to all projects")
          Text(Brand.botsTabLabel)
            .font(.system(size: 22, weight: .heavy, design: .rounded))
            .foregroundStyle(ADEColor.textPrimary)
            .lineLimit(1)
            .fixedSize()
            .accessibilityAddTraits(.isHeader)
        }
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 4) {
            LaneHeaderSearchField(searchText: $searchText, prompt: "Search", filterLabel: "Chat filters") {
              Toggle("Show archived", isOn: $showsArchived)
            } filterActive: {
              showsArchived
            }
            .frame(minWidth: 140)
            newChatButton
          }
          HStack(spacing: 0) {
            Spacer(minLength: 0)
            Button {
              withAnimation(.snappy(duration: 0.2)) { scoutSearchOpen = true }
              scoutSearchFocused = true
            } label: {
              Image(systemName: "magnifyingglass")
                .font(.system(size: 17, weight: .medium))
                .foregroundStyle(searchText.isEmpty ? ADEColor.textPrimary : ADEColor.accent)
                .frame(width: 40, height: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Search \(Brand.botsNoun) and chats")
            ADEMenu {
              Toggle("Show archived", isOn: $showsArchived)
            } label: {
              Image(systemName: "line.3.horizontal.decrease")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(showsArchived ? ADEColor.accent : ADEColor.textPrimary)
                .frame(width: 40, height: 44)
                .contentShape(Rectangle())
            }
            .accessibilityLabel("Chat filters")
            .accessibilityValue(showsArchived ? "On" : "None")
            newChatButton
          }
        }
      }
    }
    .padding(.leading, 16)
    .padding(.trailing, 12)
    .padding(.bottom, 6)
    .background(ADEColor.pageBackground.opacity(0.94))
  }

  private var newChatButton: some View {
    Button {
      newChatPresented = true
    } label: {
      Image(systemName: "square.and.pencil")
        .font(.system(size: 18, weight: .medium))
        .foregroundStyle(canCreateChat ? ADEColor.textPrimary : ADEColor.textMuted)
        .frame(width: 36, height: 44)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(!canCreateChat)
    .accessibilityLabel("New chat")
    .accessibilityHint(canCreateChat
      ? "Starts a conversation that is not linked to a project."
      : "Connect to a compatible \(Brand.name) machine to start a chat.")
  }

  private func offlineNotice(_ label: some View) -> some View {
    label
      .font(.caption.weight(.semibold))
      .foregroundStyle(ADEColor.warning)
      .lineLimit(2)
      .padding(.horizontal, 12)
      .padding(.vertical, 6)
      .background(ADEColor.warning.opacity(0.1), in: Capsule())
      .frame(maxWidth: .infinity)
      .padding(.vertical, 6)
  }

  /// The pin id of each listed chat, by row id (computed once per draw).
  private var chatPinIds: [String: String] {
    var out: [String: String] = [:]
    for entry in rows {
      #if DEBUG
      if fixtureChats != nil {
        out[entry.id] = BotRegistry.chatPinId(machineKey: "fixture-studio", sessionId: entry.summary.sessionId)
        continue
      }
      #endif
      out[entry.id] = syncService.chatPinId(fleetKey: entry.machineKey, sessionId: entry.summary.sessionId)
    }
    return out
  }

  private var chatList: some View {
    let pinIds = chatPinIds
    let accountPins = Set(bots.pins)
    let sessions = visibleSessions
    // Pinned chats sit in the Pinned part, in pin order: with the pinned
    // scouts on the Scouts tab, above the chats on their own.
    let pinnedByPin = Dictionary(
      sessions.compactMap { entry in pinIds[entry.id].flatMap { accountPins.contains($0) ? ($0, entry) : nil } },
      uniquingKeysWith: { first, _ in first }
    )
    let pinnedOwn = bots.pins.compactMap { pinnedByPin[$0] }
    let rest = sessions.filter { entry in !(pinIds[entry.id].map(accountPins.contains) ?? false) }
    return List {
      if scouts {
        BotsListSection(
          store: bots,
          searchText: searchText,
          onNewScout: { newScoutPresented = true },
          onOpenScout: { madeScoutId = $0 },
          listedChatPins: Set(pinnedByPin.keys),
          pinnedChat: { pinId, ruleAbove in
            guard let entry = pinnedByPin[pinId] else { return AnyView(EmptyView()) }
            return AnyView(chatRow(entry, pinId: pinId, ruleAbove: ruleAbove))
          }
        )
        BotsSectionHeader(title: "Chats", count: rest.isEmpty ? nil : rest.count)
          .padding(.top, 14)
          .botsListRow()
        if let notice = scoutsChatsNotice {
          offlineNotice(notice)
            .botsListRow()
        }
        if sessions.isEmpty {
          scoutsChatsEmptyLine
            .botsListRow()
        }
      } else if !pinnedOwn.isEmpty {
        BotsSectionHeader(title: "Pinned", count: pinnedOwn.count)
          .botsListRow()
        ForEach(Array(pinnedOwn.enumerated()), id: \.element.id) { index, entry in
          chatRow(entry, pinId: pinIds[entry.id], ruleAbove: index > 0)
        }
        BotsSectionHeader(title: "Chats", count: rest.isEmpty ? nil : rest.count)
          .padding(.top, 14)
          .botsListRow()
      }
      if !scouts, let line = bots.pinError {
        Text(line)
          .font(.caption)
          .foregroundStyle(ADEColor.warning)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, ADEKit.inset)
          .padding(.vertical, 6)
          .botsListRow()
      }
      ForEach(Array(rest.enumerated()), id: \.element.id) { index, entry in
        chatRow(entry, pinId: pinIds[entry.id], ruleAbove: index > 0)
      }
    }
    // Flat rows under the header, like every other list column (no card
    // around the list); the list's own separators are off (each row draws
    // its hairline) so swipe and menus work per row.
    .listStyle(.plain)
    .scrollContentBackground(.hidden)
    .environment(\.defaultMinListRowHeight, 1)
    .contentMargins(.vertical, 4, for: .scrollContent)
    .frame(maxWidth: 680)
    .frame(maxWidth: .infinity)
    .refreshable { await refresh() }
    .scrollIndicators(.hidden)
    .navigationDestination(item: $openChat) { entry in
      PersonalChatDestination(summary: entry.summary, machineKey: entry.machineKey)
    }
  }

  /// One plain chat: opens it (or picks it for the Duo's detail column), with
  /// Pin, Archive and Delete in its menu and Pin on its leading swipe.
  @ViewBuilder
  private func chatRow(_ entry: PersonalChatRowEntry, pinId: String?, ruleAbove: Bool) -> some View {
    let summary = entry.summary
    let pinned = pinId.map { bots.isPinned($0) } ?? false
    Button {
      if let onSelect { onSelect(summary, entry.machineKey) } else { openChat = entry }
    } label: {
      PersonalChatRow(summary: summary, pinned: pinned)
    }
    // The selected row, as Work and Lanes mark theirs.
    .background {
      if onSelect != nil, summary.sessionId == selectedSessionId {
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .fill(ADEColor.accent.opacity(0.12))
          .padding(.horizontal, 6)
      }
    }
    .accessibilityAddTraits(onSelect != nil && summary.sessionId == selectedSessionId ? .isSelected : [])
    .buttonStyle(ADEKitRowButtonStyle())
    .adeContextMenu {
      if let pinId {
        BotsPinButton(pinned: pinned) { Task { await bots.setPinned(pinId, !pinned) } }
      }
      Button {
        adoptChat = entry
      } label: {
        Label { Text("Make this a \(Brand.botNoun)") } icon: { Image(uiImage: BotsIconArt.frontFace(size: 18)) }
      }
      if summary.archivedAt == nil {
        Button {
          Task { await perform(.archive, on: entry) }
        } label: {
          Label("Archive", systemImage: "archivebox")
        }
        .disabled(!canPerform(.archive, on: entry.machineKey))
      } else {
        Button {
          Task { await perform(.unarchive, on: entry) }
        } label: {
          Label("Unarchive", systemImage: "arrow.up.bin")
        }
        .disabled(!canPerform(.unarchive, on: entry.machineKey))
      }
      Button(role: .destructive) {
        Task { await perform(.delete, on: entry, pinId: pinId) }
      } label: {
        Label("Delete", systemImage: "trash")
      }
      .disabled(!canPerform(.delete, on: entry.machineKey))
    }
    .swipeActions(edge: .leading, allowsFullSwipe: true) {
      if let pinId {
        BotsPinButton(pinned: pinned) { Task { await bots.setPinned(pinId, !pinned) } }
          .tint(ADEColor.accent)
      }
    }
    .botsListRow(ruleAbove: ruleAbove)
  }

  /// The Scouts tab with no plain chats: one quiet line under the header.
  private var scoutsChatsEmptyLine: some View {
    HStack(spacing: 10) {
      if loading && rows.isEmpty {
        ProgressView().controlSize(.small)
      }
      Text(searchText.isEmpty
        ? (loading && rows.isEmpty ? "Loading chats…" : (failedMachineNames.isEmpty ? "No chats yet. Chats here aren't tied to a project." : failedMachinesMessage))
        : "No matching chats")
        .font(.footnote)
        .foregroundStyle(ADEColor.textSecondary)
        .fixedSize(horizontal: false, vertical: true)
      Spacer(minLength: 8)
      if searchText.isEmpty && canCreateChat {
        Button("New chat") { newChatPresented = true }
          .font(.footnote.weight(.semibold))
      }
    }
    .padding(.horizontal, ADEKit.inset)
    .padding(.vertical, 10)
  }

  private var emptyState: some View {
    VStack(spacing: 16) {
      ZStack {
        Circle().fill(ADEKit.track).frame(width: 64, height: 64)
        Image(systemName: searchText.isEmpty ? "bubble.left.and.bubble.right.fill" : "magnifyingglass")
          .font(.system(size: 24, weight: .regular))
          .foregroundStyle(ADEColor.textMuted)
      }
      Text(searchText.isEmpty ? "Start a conversation" : "No matching chats")
        .font(.system(.title3, design: .rounded).weight(.bold))
        .foregroundStyle(ADEColor.textPrimary)
      Text(searchText.isEmpty
        ? "Chats here aren't tied to a project."
        : "Try another title, model, or phrase.")
        .font(.subheadline)
        .foregroundStyle(ADEColor.textSecondary)
        .multilineTextAlignment(.center)
        .frame(maxWidth: 330)
      if searchText.isEmpty {
        Button {
          newChatPresented = true
        } label: {
          Label("Start a chat", systemImage: "plus")
            .padding(.horizontal, 6)
        }
        .buttonStyle(ADEKitButtonStyle(prominent: true, wide: true))
        .frame(maxWidth: 240)
        .disabled(!canCreateChat)
        .accessibilityHint(canCreateChat
          ? "Starts a conversation that is not linked to a project."
          : "Connect to a compatible \(Brand.name) machine to start a chat.")
      }
    }
    .padding(28)
  }

  @MainActor
  private func refresh(quietly: Bool = false) async {
    guard syncService.supportsPersonalChats || !machineFleet.liveMachineKeys.isEmpty else { return }
    for machine in machineFleet.machines where sessionsByMachine[machine.machineKey] == nil {
      if let data = ADESharedContainer.defaults.data(forKey: Self.cacheKey(machine.machineKey)),
         let cached = try? JSONDecoder().decode([AgentChatSessionSummary].self, from: data) {
        sessionsByMachine[machine.machineKey] = cached
      }
    }
    if !quietly { loading = true }
    defer { loading = false }
    let accountGeneration = syncService.accountDataGeneration
    let timeout: UInt64 = 5_000_000_000
    async let focusedRefresh: Void = refreshFocused(timeoutNanoseconds: timeout)
    // A machine whose ADE has no personal chats has nothing to list; it is not a failure.
    let liveMachines = machineFleet.machines.filter {
      machineFleet.isLive($0.machineKey)
        && machineFleet.connection(for: $0.machineKey)?.supportsAction("personalChats.list") == true
    }
    await withTaskGroup(of: (String, String, [AgentChatSessionSummary]?).self) { group in
      for machine in liveMachines {
        group.addTask { @MainActor in
          // A failed read keeps the machine's cached rows; the failure is shown below.
          let summaries = try? await syncService.refreshPersonalChats(
            includeArchived: true,
            timeoutNanoseconds: timeout,
            machineKey: machine.machineKey
          )
          return (machine.machineKey, machine.name, summaries)
        }
      }
      for await (machineKey, name, summaries) in group {
        // An account that left during the reads took these chats with it.
        guard syncService.accountDataGeneration == accountGeneration else { continue }
        guard let summaries else {
          failedMachineNames[machineKey] = name
          continue
        }
        failedMachineNames.removeValue(forKey: machineKey)
        sessionsByMachine[machineKey] = summaries
        if let data = try? JSONEncoder().encode(summaries) {
          ADESharedContainer.defaults.set(data, forKey: Self.cacheKey(machineKey))
        }
      }
    }
    // A machine that went offline or left the fleet is no longer a failure.
    let liveKeys = Set(liveMachines.map(\.machineKey))
    failedMachineNames = failedMachineNames.filter { liveKeys.contains($0.key) }
    await focusedRefresh
  }

  @MainActor
  private func refreshFocused(timeoutNanoseconds: UInt64) async {
    guard syncService.supportsPersonalChats,
          syncService.canInvokeRemoteAction("personalChats.list") else { return }
    if sessionsByMachine[primaryMachineKey] == nil {
      sessionsByMachine[primaryMachineKey] = syncService.personalChatSessions
    }
    do {
      sessionsByMachine[primaryMachineKey] = try await syncService.refreshPersonalChats(
        includeArchived: true,
        timeoutNanoseconds: timeoutNanoseconds
      )
    } catch {
      if rows.isEmpty && !syncService.connectionState.isHostUnreachable {
        errorMessage = error.localizedDescription
      }
    }
  }

  @MainActor
  private func perform(
    _ action: PersonalChatLifecycleAction,
    on entry: PersonalChatRowEntry,
    pinId: String? = nil
  ) async {
    guard canPerform(action, on: entry.machineKey) else {
      errorMessage = "This chat action requires a live connection to a compatible \(Brand.name) machine."
      return
    }
    do {
      try await syncService.performPersonalChatAction(
        action,
        sessionId: entry.summary.sessionId,
        machineKey: entry.machineKey
      )
      // A deleted chat takes its pin with it (an archived one keeps it for when it comes back).
      if action == .delete, let pinId, bots.isPinned(pinId) {
        await bots.setPinned(pinId, false)
      }
      await refresh(quietly: true)
      errorMessage = nil
    } catch {
      errorMessage = error.localizedDescription
    }
  }

  private func canPerform(_ action: PersonalChatLifecycleAction, on machineKey: String? = nil) -> Bool {
    if let machineKey, machineKey != syncService.focusedMachineKey {
      guard let connection = machineFleet.connection(for: machineKey) else { return false }
      return connection.isLive && connection.supportsAction("personalChats.\(action.rawValue)")
    }
    return syncService.canInvokeRemoteAction("personalChats.\(action.rawValue)")
  }

  private func adoptSheet(_ entry: PersonalChatRowEntry) -> some View {
    var sheet = MakeScoutFromChatSheet(
      store: bots,
      sessionId: entry.summary.sessionId,
      chatTitle: entry.summary.title,
      machineKey: entry.machineKey,
      machineName: machineName(entry.machineKey),
      onMade: { _ in }
    )
    #if DEBUG
    if fixtureChats != nil {
      sheet.isFixture = true
      sheet.fixtureRefusal = fixtureAdoptRefusal
    }
    #endif
    return sheet
  }

  /// The name of a chat's machine (`machineKey` nil for the focused one).
  private func machineName(_ machineKey: String?) -> String {
    if let machineKey, machineKey != syncService.focusedMachineKey, let name = machineFleet.machine(for: machineKey)?.name {
      return name
    }
    #if DEBUG
    if fixtureChats != nil { return "Studio Mac" }
    #endif
    return syncService.focusedMachineAccountName ?? syncService.hostName ?? syncService.activeHostProfile?.hostName ?? "this computer"
  }

  private var failedMachinesMessage: String {
    "Couldn’t load chats from \(failedMachineNames.values.sorted().joined(separator: ", "))."
  }

  private static func cacheKey(_ machineKey: String) -> String {
    syncFleetPersonalChatsCacheKeyPrefix + Data(machineKey.utf8).base64EncodedString()
  }
}

private struct PersonalChatRowEntry: Identifiable, Hashable {
  let summary: AgentChatSessionSummary
  let machineKey: String?
  var id: String { machineKey.map { "machine:\($0)|\(summary.sessionId)" } ?? "focused|\(summary.sessionId)" }

  static func == (lhs: Self, rhs: Self) -> Bool { lhs.id == rhs.id }
  func hash(into hasher: inout Hasher) { hasher.combine(id) }
}

private struct PersonalChatRow: View {
  let summary: AgentChatSessionSummary
  var pinned = false

  private var status: String {
    normalizedWorkChatSessionStatus(session: nil, summary: summary)
  }

  private var title: String {
    let value = summary.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return value.isEmpty ? "New chat" : value
  }

  private var subtitle: String {
    let preview = summary.lastOutputPreview?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return preview.isEmpty ? modelContext : preview
  }

  private var modelContext: String {
    // `flatMap` on the optional-chained String resolves to Sequence.flatMap
    // (yielding [Character]), not Optional.flatMap, so the empty-string fallback
    // has to be spelled out.
    let trimmedModelId = summary.modelId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let rawModel = trimmedModelId.isEmpty ? summary.model : trimmedModelId
    let metadata = workResolvedPiModelMetadata(
      modelId: rawModel,
      profileId: summary.piProfileId,
      providerId: summary.piProviderId,
      piModelId: summary.piModelId
    )
    let modelLabel = metadata.map(workPiModelDisplayName) ?? prettyWorkChatModelName(rawModel)
    return "\(providerLabel(summary.provider)) · \(modelLabel)"
  }

  /// The model, when the preview line does not already say it. A row never
  /// names its machine.
  private var metaLine: String? {
    subtitle == modelContext ? nil : modelContext
  }

  private var accessibilityStatus: String {
    switch status {
    case "active": return "Working"
    // "Needs you", not "Needs your input": the shared status vocabulary
    // (ActivityPhaseVocabulary, WorkSessionCanonicalState, the push titles) says
    // those two words on every other surface, and VoiceOver hearing a third
    // phrasing for the same state is the same drift in audio.
    case "awaiting-input": return "Needs you"
    case "idle": return "Ready"
    case "ended": return "Ended"
    default: return status.replacingOccurrences(of: "-", with: " ").capitalized
    }
  }

  private var accessibilityLabel: String {
    [
      title,
      accessibilityStatus,
      summary.archivedAt == nil ? nil : "Archived",
      pinned ? "Pinned" : nil,
      subtitle,
      subtitle == modelContext ? nil : modelContext,
      relativeTimestamp(summary.lastActivityAt),
    ]
      .compactMap { $0 }
      .joined(separator: ", ")
  }

  var body: some View {
    HStack(spacing: 13) {
      ZStack(alignment: .bottomTrailing) {
        RoundedRectangle(cornerRadius: 10, style: .continuous)
          .fill(ADEKit.track)
          .frame(width: 40, height: 40)
          .overlay(
            WorkProviderBareLogo(
              provider: summary.provider,
              fallbackSymbol: providerIcon(summary.provider),
              tint: providerTint(summary.provider),
              size: 19
            )
          )
        Circle()
          .fill(workChatStatusTint(status))
          .frame(width: 9, height: 9)
          .overlay(Circle().stroke(ADEKit.surface, lineWidth: 2))
      }

      VStack(alignment: .leading, spacing: 4) {
        // The title gets the row: the time never wraps, and the machine moves
        // to the quiet meta line, where a narrow column cannot squeeze both.
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(title)
            .font(.system(.subheadline, design: .rounded).weight(.semibold))
            .foregroundStyle(ADEColor.textPrimary)
            .lineLimit(2)
            .layoutPriority(1)
          if summary.archivedAt != nil {
            Image(systemName: "archivebox.fill")
              .font(.caption2)
              .foregroundStyle(ADEColor.textMuted)
              .accessibilityLabel("Archived")
          }
          Spacer(minLength: 8)
          Text(relativeTimestamp(summary.lastActivityAt))
            .font(.caption2.monospacedDigit())
            .foregroundStyle(ADEColor.textMuted)
            .lineLimit(1)
            .fixedSize()
        }
        Text(subtitle)
          .font(.caption)
          .foregroundStyle(ADEColor.textSecondary)
          .lineLimit(1)
        if let metaLine {
          Text(metaLine)
            .font(.caption2.weight(.medium))
            .foregroundStyle(ADEColor.textMuted)
            .lineLimit(1)
        }
      }

      ADESettingsChevron()
    }
    .padding(.horizontal, ADEKit.inset)
    .padding(.vertical, 11)
    .contentShape(Rectangle())
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(accessibilityLabel)
    .accessibilityHint("Opens this chat.")
  }
}

private struct PersonalChatDestination: View {
  let summary: AgentChatSessionSummary
  /// The machine that owns the chat; nil for the focused machine.
  var machineKey: String? = nil

  var body: some View {
    WorkSessionDestinationView(
      sessionId: summary.sessionId,
      initialOpeningPrompt: nil,
      initialSession: makePersonalChatSessionStub(summary),
      initialChatSummary: summary,
      transitionNamespace: nil,
      isLive: summary.archivedAt == nil,
      navigationChrome: .pushedDetail,
      showsLaneActions: false,
      navigationTitleOverride: summary.title,
      lanes: [],
      personalChat: true,
      personalChatMachineKey: machineKey
    )
  }
}

func makePersonalChatSessionStub(_ summary: AgentChatSessionSummary) -> TerminalSessionSummary {
  let status = normalizedWorkChatSessionStatus(session: nil, summary: summary)
  let runtimeState: String
  switch status {
  case "active": runtimeState = "running"
  case "awaiting-input": runtimeState = "waiting-input"
  case "ended": runtimeState = "stopped"
  default: runtimeState = "idle"
  }
  let provider = providerFamilyKey(summary.provider)
  return TerminalSessionSummary(
    id: summary.sessionId,
    laneId: summary.laneId,
    laneName: "Personal chat",
    ptyId: nil,
    tracked: true,
    // A plain chat's pin is the account's (`bots.pins`), never the machine's.
    pinned: false,
    manuallyNamed: nil,
    goal: summary.goal,
    toolType: toolTypeForProvider(provider),
    title: summary.title ?? "Chat",
    status: status,
    startedAt: summary.startedAt,
    endedAt: summary.endedAt,
    archivedAt: summary.archivedAt,
    exitCode: nil,
    transcriptPath: "",
    headShaStart: nil,
    headShaEnd: nil,
    lastOutputPreview: summary.lastOutputPreview,
    summary: summary.summary,
    runtimeState: runtimeState,
    resumeCommand: nil,
    resumeMetadata: nil,
    chatIdleSinceAt: summary.idleSinceAt,
    chatSessionId: summary.sessionId,
    pendingInputItemId: summary.pendingInputItemId
  )
}

struct PersonalChatNewScreen: View {
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @EnvironmentObject private var machineFleet: MachineFleet
  @State private var provider = "claude"
  @State private var modelId = "claude-sonnet-5"
  @State private var runtimeMode = workDefaultRuntimeMode(provider: "claude")
  @State private var reasoningEffort = ""
  @State private var codexFastMode = false
  @State private var draft = ""
  @State private var attachments: [WorkChatInputAttachment] = []
  @State private var composerFocused = true
  @State private var modelPickerPresented = false
  @State private var selectedModelOption: WorkModelOption?
  @State private var busy = false
  @State private var errorMessage: String?
  @State private var createdSummary: AgentChatSessionSummary?
  @State private var createdMachineKey: String?
  @State private var selectedMachineKey: String?

  private var machineOptions: [WorkNewChatMachineOption] {
    var options: [WorkNewChatMachineOption] = []
    // A DAEX Cloud computer belongs to one lane (or a CTO): a chat with no
    // project started there would strand when it sleeps, so it is no choice
    // here, as on desktop and the web. Chats already on one still list.
    if !syncService.isAccountProjectScope, !syncService.isCloudFleetKey(syncService.focusedMachineKey) {
      options.append(WorkNewChatMachineOption(
        machineKey: nil,
        name: syncService.focusedMachineDisplayName,
        symbol: machineSymbol(machineKey: syncService.focusedMachineKey, name: syncService.focusedMachineDisplayName),
        isLive: syncService.canInvokeRemoteAction("personalChats.create")
      ))
    }
    let remote = machineFleet.machines.filter {
      machineFleet.isLive($0.machineKey) && !syncService.isCloudFleetKey($0.machineKey)
    }.map { machine in
      WorkNewChatMachineOption(
        machineKey: machine.machineKey,
        name: machine.name,
        symbol: machineSymbol(machineKey: machine.machineKey, name: machine.name),
        isLive: machineFleet.connection(for: machine.machineKey)?.supportsAction("personalChats.create") == true
      )
    }
    return options + remote.filter(\.isLive)
  }

  private var selectedMachine: WorkNewChatMachineOption? {
    machineOptions.first { $0.machineKey == selectedMachineKey } ?? machineOptions.first
  }

  private var canCreateChat: Bool {
    guard let target = selectedMachine else { return false }
    if let machineKey = target.machineKey {
      guard !syncService.isCloudFleetKey(machineKey),
            let connection = machineFleet.connection(for: machineKey) else { return false }
      return connection.isLive && connection.supportsAction("personalChats.create")
    }
    guard !syncService.isAccountProjectScope, !syncService.isCloudFleetKey(syncService.focusedMachineKey) else { return false }
    return syncService.canInvokeRemoteAction("personalChats.create")
  }

  private var canChooseModel: Bool {
    guard let target = selectedMachine else { return false }
    if let machineKey = target.machineKey {
      guard !syncService.isCloudFleetKey(machineKey),
            let connection = machineFleet.connection(for: machineKey) else { return false }
      return connection.isLive && connection.supportsAction("personalChats.modelCatalog")
    }
    guard !syncService.isAccountProjectScope, !syncService.isCloudFleetKey(syncService.focusedMachineKey) else { return false }
    return syncService.canInvokeRemoteAction("personalChats.modelCatalog")
  }

  init() {
    if let saved = WorkComposerPreferences.load() {
      _provider = State(initialValue: saved.provider)
      _modelId = State(initialValue: saved.modelId)
      _runtimeMode = State(initialValue: saved.runtimeMode)
      _reasoningEffort = State(initialValue: saved.reasoningEffort)
      _codexFastMode = State(initialValue: saved.codexFastMode)
    }
  }

  var body: some View {
    Group {
      if let createdSummary {
        PersonalChatDestination(summary: createdSummary, machineKey: createdMachineKey ?? syncService.focusedMachineKey)
      } else {
        composerScreen
      }
    }
  }

  private var hero: some View {
    VStack(spacing: 12) {
      ZStack {
        Circle().fill(ADEColor.accent.opacity(0.12)).frame(width: 72, height: 72)
        Image(systemName: "sparkles")
          .font(.system(size: 28, weight: .semibold))
          .foregroundStyle(ADEColor.accent)
      }
      Text("What’s on your mind?")
        .font(.system(.title2, design: .rounded).weight(.bold))
        .foregroundStyle(ADEColor.textPrimary)
      Text("This chat isn’t linked to a project. Ask anything without choosing a repository or working directory.")
        .font(.subheadline)
        .foregroundStyle(ADEColor.textSecondary)
        .multilineTextAlignment(.center)
        .frame(maxWidth: 360)
    }
    .padding(.horizontal, 24)
  }

  private var composerScreen: some View {
    VStack(spacing: 0) {
      // Centered while it fits; at the largest text sizes it scrolls, so the
      // words above the prompt box are never cut.
      GeometryReader { space in
        ScrollView {
          hero
            .padding(.vertical, 28)
            .frame(maxWidth: .infinity, minHeight: space.size.height)
        }
        .scrollBounceBehavior(.basedOnSize)
      }
      if let errorMessage {
        Text(errorMessage)
          .font(.caption)
          .foregroundStyle(ADEColor.danger)
          .padding(.horizontal, 20)
          .padding(.bottom, 8)
      }
      composer
    }
    .adeScreenBackground()
    .navigationTitle("New chat")
    .navigationBarTitleDisplayMode(.inline)
    .onChange(of: machineOptions.map(\.id)) { _, _ in
      if !machineOptions.contains(where: { $0.machineKey == selectedMachineKey }) {
        selectedMachineKey = machineOptions.first?.machineKey
      }
    }
    .sheet(isPresented: $modelPickerPresented) {
      WorkModelPickerSheet(
        currentModelId: modelId,
        currentProvider: provider,
        currentReasoningEffort: reasoningEffort,
        currentCodexFastMode: codexFastMode,
        cursorAvailabilityMode: .chat,
        lanes: [],
        commandScope: .personal,
        personalMachineKey: selectedMachine?.machineKey,
        isBusy: busy,
        onSelect: { option, pickedReasoning, runtimeProvider, pickedFastMode in
          selectedModelOption = option
          modelId = option.id
          provider = workNormalizedChatProvider(runtimeProvider)
          let nextReasoning = pickedReasoning ?? ""
          if nextReasoning != reasoningEffort { reasoningEffort = nextReasoning }
          if pickedFastMode != codexFastMode { codexFastMode = pickedFastMode }
          WorkComposerPreferences.save(
            provider: provider,
            modelId: modelId,
            runtimeMode: runtimeMode,
            reasoningEffort: reasoningEffort,
            codexFastMode: codexFastMode
          )
        }
      )
    }
  }

  /// The app's shared glass prompt box. A personal chat has no project, so
  /// there is nothing to attach or stash; the ⋯ menu carries the model.
  private var composer: some View {
    ADEPlainGlassComposer(
      text: $draft,
      isFocused: $composerFocused,
      attachments: $attachments,
      placeholder: "Message \(Brand.name)…",
      acceptsPastedImages: false,
      sendEnabled: canCreateChat && !busy && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
      sending: busy,
      sendAccessibilityLabel: "Start chat",
      disabledSendAccessibilityLabel: canCreateChat
        ? "Enter a message to start"
        : "Connect to a compatible \(Brand.name) machine to start a chat",
      dictationTargetId: "personal-new-chat",
      onSend: { Task { await create() } },
      menu: { startDictation in
        ADEMenu {
          Button { modelPickerPresented = true } label: {
            Label("Model · \(workKnownModelDisplayName(modelId) ?? modelId)", systemImage: "cpu")
          }
          .disabled(!canChooseModel || busy)
          if SpeechDictationService.isAvailable {
            Button(action: startDictation) {
              Label("Dictate", systemImage: "mic")
            }
          }
        } label: {
          Image(systemName: "ellipsis")
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(ADEColor.textSecondary)
            .frame(width: 36, height: 36)
            .contentShape(Circle())
            .frame(minWidth: 44, minHeight: 44)
        }
        .accessibilityLabel("Composer options")
      },
      controls: {
        if let selectedMachine {
          WorkNewChatMachineDropdown(
            options: machineOptions,
            selected: selectedMachine,
            onSelect: { selectedMachineKey = $0.machineKey }
          )
          .disabled(busy)
        }
        Button { modelPickerPresented = true } label: {
          HStack(spacing: 7) {
            WorkProviderBareLogo(
              provider: provider,
              fallbackSymbol: providerIcon(provider),
              tint: providerTint(provider),
              size: 15
            )
            Text(workKnownModelDisplayName(modelId) ?? modelId)
              .font(.caption.weight(.semibold))
              .lineLimit(1)
            Image(systemName: "chevron.down").font(.system(size: 9, weight: .bold))
          }
          .foregroundStyle(ADEColor.textPrimary)
          .padding(.horizontal, 10)
          .frame(minHeight: workChatComposerChipRowHeight)
          .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(!canChooseModel || busy)
        .accessibilityLabel("Model, \(workKnownModelDisplayName(modelId) ?? modelId)")
        .accessibilityHint(canChooseModel
          ? "Opens the model picker."
          : "Connect to a compatible \(Brand.name) machine to choose a model.")
      }
    )
    .padding(.horizontal, 16)
    .padding(.bottom, 10)
  }

  @MainActor
  private func create() async {
    let prompt = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let target = selectedMachine, canCreateChat, !prompt.isEmpty, !busy else { return }
    let targetMachineKey = target.machineKey
    composerFocused = false
    busy = true
    errorMessage = nil
    defer { busy = false }
    let wire = workRuntimeWireFields(provider: provider, mode: runtimeMode)
    let piMetadata = workResolvedPiModelMetadata(
      modelId: modelId,
      profileId: selectedModelOption?.piProfileId,
      providerId: selectedModelOption?.piProviderId,
      piModelId: selectedModelOption?.piModelId
    )
    do {
      let summary = try await syncService.createPersonalChat(
        provider: provider,
        model: modelId,
        kickoffText: prompt,
        reasoningEffort: reasoningEffort.isEmpty ? nil : reasoningEffort,
        codexFastMode: codexFastMode,
        piProfileId: piMetadata?.profileId,
        piProviderId: piMetadata?.providerId,
        piModelId: piMetadata?.modelId,
        permissionMode: wire.permissionWord,
        interactionMode: wire.interactionMode,
        claudePermissionMode: wire.claudePermissionMode,
        codexApprovalPolicy: wire.codexApprovalPolicy,
        codexSandbox: wire.codexSandbox,
        codexConfigSource: wire.codexConfigSource,
        opencodePermissionMode: wire.opencodePermissionMode,
        droidPermissionMode: wire.droidPermissionMode,
        musePermissionMode: wire.musePermissionMode,
        copilotPermissionMode: wire.copilotPermissionMode,
        copilotContextTier: wire.copilotContextTier,
        copilotAutoTier: wire.copilotAutoTier,
        devinPermissionMode: wire.devinPermissionMode,
        cursorModeId: wire.cursorModeId,
        machineKey: targetMachineKey
      )
      ADEHaptics.success()
      syncService.setPersonalChatScope(sessionId: summary.sessionId, machineKey: targetMachineKey)
      createdMachineKey = targetMachineKey ?? syncService.focusedMachineKey
      createdSummary = summary
    } catch {
      ADEHaptics.error()
      errorMessage = error.localizedDescription
    }
  }
}
