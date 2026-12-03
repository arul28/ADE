import SwiftUI

// Making a scout (desktop `NewBotSheet`): a name, a look (from the name until
// the person picks one), where it lives and, if they like, a project. The
// person tells it its job in its first message, on its page.
//
// The registry rows are account calls (no pin): the record, then its home,
// then the project note. A scout on one of the person's computers is made
// there by its first call; one on DAEX Cloud gets its computer with its
// first message.

struct NewBotSheet: View {
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @EnvironmentObject private var machineFleet: MachineFleet
  @ObservedObject var store: BotsStore
  /// The new scout's id, once its rows are saved.
  let onMade: (String) -> Void

  @Environment(\.dismiss) private var dismiss
  @State private var name = ""
  @State private var pickedLook: BotLook?
  @State private var lookOpen = false
  @State private var whereId: String?
  @State private var projectId = ""
  @State private var busy = false
  @State private var errorText: String?
  @FocusState private var nameFocused: Bool

  /// Fixture choices for the preview screens; nil reads this phone's state.
  var fixtureHomes: [BotHomeChoice]? = nil
  var fixtureProjects: [BotProjectChoice]? = nil
  /// Opens the look picker at once (the `bots-new-look` preview screen).
  var fixtureLookOpen = false

  private var look: BotLook {
    if let pickedLook { return pickedLook }
    let seed = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return defaultBotLookFor(seed.isEmpty ? Brand.botNoun : seed, taken: store.bots.map(\.look))
  }

  /// Connected computers and DAEX Cloud (desktop lists the connected ones only).
  private var homes: [BotHomeChoice] {
    fixtureHomes ?? syncService.botHomeChoices(fleet: machineFleet).filter { $0.live || $0.isCloud }
  }

  private var projects: [BotProjectChoice] { fixtureProjects ?? syncService.botProjectChoices }

  private var selectedHome: BotHomeChoice? {
    if let whereId, let match = homes.first(where: { $0.id == whereId }) { return match }
    return homes.first { !$0.isCloud } ?? homes.first { $0.refusal == nil }
  }

  private var cleanName: String? { BotRegistry.normalizeName(name) }
  private var full: Bool { store.bots.count >= BotRegistry.maxPerAccount }
  private var canMake: Bool {
    cleanName != nil && selectedHome != nil && selectedHome?.refusal == nil && !busy && !full
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 0) {
          header
          if lookOpen {
            BotLookPicker(look: Binding(get: { look }, set: { pickedLook = $0 }))
              .padding(.top, 8)
          }
          CtoSectionTitle(title: "Where it lives")
          ADESettingsRows {
            ForEach(homes) { choice in homeRow(choice) }
          }
          CtoSectionTitle(title: "Project")
          projectPicker
          Text("Optional. It starts lanes in this project unless you say otherwise.")
            .font(.footnote)
            .foregroundStyle(ADEColor.textMuted)
            .padding(.top, 6)
          if full {
            ADESettingsNotice(message: "An account can have \(BotRegistry.maxPerAccount) \(Brand.botsNoun). Delete one to make another.", tone: .warn)
              .padding(.top, 16)
          }
          if let errorText {
            ADESettingsNotice(message: errorText, tone: .crit)
              .padding(.top, 16)
          }
          Color.clear.frame(height: 24)
        }
        .padding(.horizontal, 20)
      }
      .scrollDismissesKeyboard(.interactively)
      .background(ADEColor.pageBackground.ignoresSafeArea())
      .navigationTitle("New \(Brand.botNoun)")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          Button("Cancel") { dismiss() }
            .disabled(busy)
        }
        ToolbarItem(placement: .topBarTrailing) {
          if busy {
            ProgressView()
          } else {
            Button("Make it") { Task { await make() } }
              .fontWeight(.semibold)
              .disabled(!canMake)
          }
        }
      }
      .interactiveDismissDisabled(busy)
      .onAppear {
        nameFocused = fixtureHomes == nil
        if fixtureLookOpen { lookOpen = true }
      }
    }
  }

  private var header: some View {
    HStack(spacing: 16) {
      Button {
        withAnimation(.snappy(duration: 0.22)) { lookOpen.toggle() }
      } label: {
        BotAvatarView(look: look, size: 72, state: .still, label: "\(cleanName ?? Brand.botNoun)'s look")
          .overlay(alignment: .bottomTrailing) {
            Image(systemName: "paintpalette.fill")
              .font(.system(size: 11, weight: .semibold))
              .foregroundStyle(ADEColor.textPrimary)
              .frame(width: 24, height: 24)
              .background(ADEColor.surfaceBackground, in: Circle())
              .overlay(Circle().stroke(ADEKit.rule, lineWidth: 0.75))
          }
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Change its look")
      .accessibilityValue(look.animal.label)
      VStack(alignment: .leading, spacing: 6) {
        Text("Name")
          .font(.footnote.weight(.medium))
          .foregroundStyle(ADEColor.textSecondary)
        TextField("Release Scout", text: $name)
          .font(.body)
          .textInputAutocapitalization(.words)
          .submitLabel(.done)
          .focused($nameFocused)
          .onSubmit { Task { await make() } }
          .padding(.horizontal, 14)
          .frame(minHeight: 46)
          .background(ADEKit.track, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
          .accessibilityLabel("Name")
      }
    }
    .padding(.top, 16)
  }

  private func homeRow(_ choice: BotHomeChoice) -> some View {
    let selected = selectedHome?.id == choice.id
    let blocked = choice.refusal != nil
    return Button {
      whereId = choice.id
      ADEHaptics.light()
    } label: {
      HStack(spacing: 12) {
        Image(systemName: choice.symbol)
          .font(.system(size: 15, weight: .medium))
          .foregroundStyle(selected ? ADEColor.accent : ADEColor.textSecondary)
          .frame(width: 24)
        VStack(alignment: .leading, spacing: 2) {
          Text(choice.name)
            .font(.system(size: 15, weight: .medium))
            .foregroundStyle(ADEColor.textPrimary)
            .lineLimit(1)
          if let detail = choice.refusal ?? (choice.isCloud ? "Works while your computers are off" : nil) {
            Text(detail)
              .font(.system(size: 12.5))
              .foregroundStyle(ADEColor.textMuted)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
        Spacer(minLength: 8)
        Image(systemName: selected ? "largecircle.fill.circle" : "circle")
          .font(.system(size: 18))
          .foregroundStyle(selected ? ADEColor.accent : ADEColor.textMuted)
      }
      .padding(.horizontal, ADEKit.inset)
      .padding(.vertical, 11)
      .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
      .contentShape(Rectangle())
      .opacity(blocked ? 0.55 : 1)
    }
    .buttonStyle(.plain)
    .disabled(blocked || busy)
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  private var projectPicker: some View {
    Menu {
      Picker("Project", selection: $projectId) {
        Text("None").tag("")
        ForEach(projects) { project in
          Text(project.name).tag(project.id)
        }
      }
    } label: {
      HStack {
        Text(projects.first { $0.id == projectId }?.name ?? "None")
          .foregroundStyle(ADEColor.textPrimary)
        Spacer()
        Image(systemName: "chevron.up.chevron.down")
          .font(.system(size: 12, weight: .semibold))
          .foregroundStyle(ADEColor.textMuted)
      }
      .padding(.horizontal, 14)
      .frame(minHeight: 46)
      .background(ADEKit.track, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
      .contentShape(Rectangle())
    }
    .disabled(busy)
    .accessibilityLabel("Project")
    .accessibilityValue(projects.first { $0.id == projectId }?.name ?? "None")
  }

  @MainActor
  private func make() async {
    guard canMake, let cleanName, let home = selectedHome?.home() else { return }
    busy = true
    errorText = nil
    defer { busy = false }
    let id = BotRegistry.newBotId()
    let record = BotRecord(
      id: id,
      kind: .bot,
      name: cleanName,
      look: look,
      personality: nil,
      createdAt: BotRegistry.nowISO(),
      createdBy: .person,
      deletedAt: nil
    )
    do {
      try await store.write(BotRegistryWrite(part: .bot, botId: id, value: record.json))
      try await store.write(BotRegistryWrite(part: .home, botId: id, value: home.json))
      if let project = projects.first(where: { $0.id == projectId }) {
        let note = BotProjectNote(origin: project.origin, name: project.name, localDeviceId: nil)
        try await store.write(BotRegistryWrite(part: .project, botId: id, value: note.json))
      }
      ADEHaptics.success()
      onMade(id)
      dismiss()
    } catch {
      ADEHaptics.error()
      errorText = error.localizedDescription
      await store.reload()
    }
  }
}

/// The twelve animals and the six skins (desktop `BotLookRows`). A scout's
/// colour is kept in its record but shown nowhere, so there is no colour row.
/// The animal tiles show the art as drawn; the skin swatches show the scout's
/// own animal in each skin. Every tile is a still: nothing here plays at rest.
struct BotLookPicker: View {
  @Binding var look: BotLook

  private let animalColumns = [GridItem(.adaptive(minimum: 64, maximum: 84), spacing: 8)]

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      CtoSectionTitle(title: "Animal")
      LazyVGrid(columns: animalColumns, spacing: 8) {
        ForEach(BotAnimal.allCases) { animal in
          let selected = look.animal == animal
          Button {
            look = BotLook(animal: animal, color: look.color, skin: look.skin)
            ADEHaptics.light()
          } label: {
            VStack(spacing: 4) {
              // The animal as drawn: the skin row below shows it in each skin.
              BotAvatarView(look: BotLook(animal: animal, color: look.color), size: 44, state: .still)
              Text(animal.label)
                .font(.caption2.weight(selected ? .semibold : .regular))
                .foregroundStyle(selected ? ADEColor.textPrimary : ADEColor.textSecondary)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
            }
            .frame(maxWidth: .infinity, minHeight: 72)
            .modifier(BotLookTile(selected: selected))
          }
          .buttonStyle(.plain)
          .accessibilityLabel(animal.label)
          .accessibilityAddTraits(selected ? .isSelected : [])
        }
      }
      CtoSectionTitle(title: "Skin")
      // Six swatches, no names: each is this scout's own animal in that skin.
      HStack(spacing: 8) {
        ForEach(BotSkinID.allCases) { skin in
          let selected = look.skin == skin
          Button {
            look = BotLook(animal: look.animal, color: look.color, skin: skin)
            ADEHaptics.light()
          } label: {
            BotAvatarView(look: BotLook(animal: look.animal, color: look.color, skin: skin), size: 40, state: .still)
              .frame(maxWidth: .infinity, minHeight: 56)
              .modifier(BotLookTile(selected: selected))
          }
          .buttonStyle(.plain)
          .accessibilityLabel(skin.label)
          .accessibilityAddTraits(selected ? .isSelected : [])
        }
      }
    }
  }
}

/// A picker tile: the accent tint and ring when it is the one chosen.
private struct BotLookTile: ViewModifier {
  let selected: Bool

  func body(content: Content) -> some View {
    content
      .background(
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .fill(selected ? ADEColor.accent.opacity(0.12) : ADEKit.track.opacity(0.6))
      )
      .overlay(
        RoundedRectangle(cornerRadius: 12, style: .continuous)
          .strokeBorder(selected ? ADEColor.accent.opacity(0.7) : .clear, lineWidth: 1.5)
      )
      .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
  }
}
