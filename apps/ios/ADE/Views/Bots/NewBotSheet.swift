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
  @State private var appeared = false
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
      .navigationDestination(isPresented: $lookOpen) {
        NewBotLookStep(look: Binding(get: { look }, set: { pickedLook = $0 }), name: $name)
      }
      .onAppear {
        // Once: coming back from the look step keeps the keyboard down.
        guard !appeared else { return }
        appeared = true
        nameFocused = fixtureHomes == nil && !fixtureLookOpen
        if fixtureLookOpen { lookOpen = true }
      }
    }
  }

  private var header: some View {
    HStack(spacing: 16) {
      Button {
        lookOpen = true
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

/// The look editor (Look settings and the new scout's look step): the scout
/// large, in its skin, on the scout page's glow, with its name; then the
/// animal, then its colour. No cards or boxes: whitespace and one accent.
struct BotLookEditor: View {
  @Binding var look: BotLook
  @Binding var name: String
  /// Shown while the name is empty.
  var namePlaceholder: String
  /// The name field closed (return, or focus moved away).
  var onNameCommit: () -> Void = {}

  @State private var playKey = 0
  @State private var editingName = false
  @FocusState private var nameFocused: Bool

  private var shownName: String {
    let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? namePlaceholder : trimmed
  }

  var body: some View {
    VStack(spacing: 0) {
      hero
      BotLookPicker(look: $look)
        .padding(.top, 18)
    }
  }

  private var hero: some View {
    VStack(spacing: 2) {
      ZStack {
        CtoAvatarHalo(color: ADEColor.accent, diameter: 280)
        // The signature plays once per change (never on arrival); Reduce
        // Motion keeps the still (the avatar's own rule).
        BotAvatarView(
          look: look,
          size: 140,
          state: playKey == 0 ? .still : .signature,
          playKey: playKey,
          label: "\(shownName), \(look.animal.label), \(look.skin.label)")
      }
      .frame(height: 164)
      nameRow
      Text(look.animal.label)
        .font(.subheadline)
        .foregroundStyle(ADEColor.textSecondary)
        .contentTransition(.opacity)
        .animation(.easeOut(duration: 0.2), value: look.animal)
    }
    .frame(maxWidth: .infinity)
    .onChange(of: look) { _, _ in playKey += 1 }
  }

  private var nameFont: Font { .system(.title, design: .rounded).weight(.bold) }

  @ViewBuilder
  private var nameRow: some View {
    if editingName {
      TextField(namePlaceholder, text: $name)
        .font(nameFont)
        .foregroundStyle(ADEColor.textPrimary)
        .multilineTextAlignment(.center)
        .textInputAutocapitalization(.words)
        .submitLabel(.done)
        .focused($nameFocused)
        .onSubmit { finishName() }
        .onAppear { nameFocused = true }
        .onChange(of: nameFocused) { _, focused in
          if !focused { finishName() }
        }
        .accessibilityLabel("Name")
    } else {
      Button {
        editingName = true
      } label: {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
          Text(shownName)
            .font(nameFont)
            .foregroundStyle(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? ADEColor.textMuted : ADEColor.textPrimary)
            .multilineTextAlignment(.center)
            .lineLimit(2)
          Image(systemName: "pencil")
            .font(.body.weight(.semibold))
            .foregroundStyle(ADEColor.textSecondary)
        }
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Name, \(shownName)")
      .accessibilityHint("Edits the name")
    }
  }

  private func finishName() {
    guard editingName else { return }
    editingName = false
    onNameCommit()
  }
}

/// Step one, the animal (the twelve, drawn as they are); step two, its colour
/// (six round swatches of that animal in each skin). Every face is a still.
/// Also the CTO's Look page when its look is an animal.
struct BotLookPicker: View {
  @Binding var look: BotLook

  @Environment(\.dynamicTypeSize) private var typeSize
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Namespace private var selection

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      animals
      Text("Colour")
        .font(.subheadline.weight(.semibold))
        .foregroundStyle(ADEColor.textPrimary)
        .padding(.top, 18)
        .padding(.bottom, 8)
        .accessibilityAddTraits(.isHeader)
      skins
    }
  }

  private func choose(_ next: BotLook) {
    guard next != look else { return }
    ADEHaptics.light()
    withAnimation(reduceMotion ? .easeOut(duration: 0.15) : .spring(response: 0.38, dampingFraction: 0.72)) {
      look = next
    }
  }

  private var animals: some View {
    let columns = Array(repeating: GridItem(.flexible(), spacing: 0), count: typeSize.isAccessibilitySize ? 3 : 4)
    return LazyVGrid(columns: columns, spacing: 0) {
      ForEach(BotAnimal.allCases) { animal in
        let selected = look.animal == animal
        Button {
          choose(BotLook(animal: animal, color: look.color, skin: look.skin))
        } label: {
          ZStack {
            if selected {
              ZStack {
                Circle()
                  .fill(RadialGradient(colors: [ADEColor.accent.opacity(0.30), ADEColor.accent.opacity(0)], center: .center, startRadius: 0, endRadius: 44))
                  .frame(width: 88, height: 88)
                Circle()
                  .strokeBorder(ADEColor.accent.opacity(0.55), lineWidth: 1.5)
                  .frame(width: 72, height: 72)
              }
              .matchedGeometryEffect(id: "animal", in: selection)
            }
            // The animal as drawn: the colour row shows it in each skin.
            BotAvatarView(look: BotLook(animal: animal, color: look.color), size: 50, state: .still)
              .scaleEffect(selected ? 1.16 : 1)
          }
          .frame(maxWidth: .infinity, minHeight: 74)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(animal.label)
        .accessibilityAddTraits(selected ? .isSelected : [])
      }
    }
  }

  private var skins: some View {
    HStack(spacing: 0) {
      ForEach(BotSkinID.allCases) { skin in
        let selected = look.skin == skin
        Button {
          choose(BotLook(animal: look.animal, color: look.color, skin: skin))
        } label: {
          ZStack {
            Circle()
              .fill(ADEKit.track.opacity(0.55))
              .frame(width: 46, height: 46)
            BotAvatarView(look: BotLook(animal: look.animal, color: look.color, skin: skin), size: 40, state: .still)
            if selected {
              Circle()
                .strokeBorder(ADEColor.accent, lineWidth: 2)
                .frame(width: 54, height: 54)
                .matchedGeometryEffect(id: "skin", in: selection)
            }
          }
          .frame(maxWidth: .infinity, minHeight: 58)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(skin.label)
        .accessibilityAddTraits(selected ? .isSelected : [])
      }
    }
  }
}

/// The new scout's look step, pushed from the sheet's face. What is picked
/// here goes back to the sheet.
struct NewBotLookStep: View {
  @Binding var look: BotLook
  @Binding var name: String

  var body: some View {
    ScrollView {
      BotLookEditor(look: $look, name: $name, namePlaceholder: "Name it")
        .padding(.horizontal, 20)
        .padding(.bottom, 28)
    }
    .scrollDismissesKeyboard(.interactively)
    .background(ADEColor.pageBackground.ignoresSafeArea())
    .navigationTitle("Look")
    .navigationBarTitleDisplayMode(.inline)
  }
}
