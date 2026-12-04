import SwiftUI

// MARK: - What agents may do

struct CloudLimitsScreen: View {
  @ObservedObject var store: CloudPaneStore

  private let presets: [(id: String, name: String, line: String, symbol: String)] = [
    ("ask", "Ask me", "Nothing costs money without your yes.", "checkmark.shield"),
    ("balanced", "Balanced", "Agents get what they need, within limits.", "scalemass"),
    ("hands_off", "Hands-off", "For big runs: many computers at once.", "airplane.departure"),
  ]

  var body: some View {
    List {
      Section {
        Text("When you're watching, agents ask first unless you always allow them below. These choose what an agent may do when nobody is: a full-auto chat or an automation.")
          .font(.subheadline).foregroundStyle(ADEColor.textSecondary)
      }
      .listRowBackground(Color.clear)
      Section {
        ForEach(presets, id: \.id) { preset in
          Button {
            ADEHaptics.light()
            Task { await store.setLimits(["preset": preset.id]) }
          } label: {
            HStack(spacing: 12) {
              Image(systemName: preset.symbol).frame(width: 28).foregroundStyle(ADEColor.accent)
              VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                  Text(preset.name).font(.subheadline.weight(.semibold)).foregroundStyle(ADEColor.textPrimary)
                  if preset.id == "balanced" {
                    Text("Recommended").font(.caption2).padding(.horizontal, 6).padding(.vertical, 1)
                      .background(Capsule().fill(ADEColor.accent.opacity(0.16))).foregroundStyle(ADEColor.accent)
                  }
                }
                Text(preset.line).font(.caption).foregroundStyle(ADEColor.textSecondary)
              }
              Spacer()
              if store.limits?.preset == preset.id { Image(systemName: "checkmark").foregroundStyle(ADEColor.accent) }
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .disabled(!store.canWriteLimits)
        }
      } header: { CloudSectionLabel("Choose") } footer: {
        if store.limits?.preset == "custom" { Text("Custom: your own limits below.") }
      }
      if let limits = store.limits {
        let alwaysAllow = limits.alwaysAllow ?? []
        let capsEnabled = limits.unattendedSpend || !alwaysAllow.isEmpty
        Section {
          Toggle("Unattended agents may spend", isOn: Binding(
            get: { limits.unattendedSpend },
            set: { value in Task { await store.setLimits(["unattendedSpend": value]) } }
          ))
          .disabled(!store.canWriteLimits)
          Picker("New computers a day", selection: Binding(
            get: { limits.machinesPerDay },
            set: { value in Task { await store.setLimits(["machinesPerDay": value]) } }
          )) {
            ForEach([1, 3, 5, 10], id: \.self) { Text("\($0)").tag($0) }
          }
          .disabled(!capsEnabled || !store.canWriteLimits)
          Picker("Largest size", selection: Binding(
            get: { limits.maxShape },
            set: { value in Task { await store.setLimits(["maxShape": value]) } }
          )) {
            ForEach(cloudShapes, id: \.id) { Text($0.label).tag($0.id) }
          }
          .disabled(!capsEnabled || !store.canWriteLimits)
          // Off by default (every preset): a Mac start shows you its card. Within the day's count above.
          if limits.unattendedSpend {
            Toggle(isOn: Binding(
              get: { limits.allowMacStart == true },
              set: { value in Task { await setAllowMacStart(value) } }
            )) {
              VStack(alignment: .leading, spacing: 2) {
                Text("May unattended agents start a Mac?")
                Text("Cloud Macs use 5 credits a minute (4 with ads)").font(.caption).foregroundStyle(ADEColor.textSecondary)
              }
            }
            .disabled(!store.canWriteLimits)
          }
        } header: { CloudSectionLabel("Limits") }

        Section {
          if alwaysAllow.isEmpty {
            Text("None saved yet. Choose an always-allow option on a cloud approval card to stop being asked for that agent, project, or all of \(Brand.name).")
              .font(.caption)
              .foregroundStyle(ADEColor.textSecondary)
          } else {
            ForEach(alwaysAllow) { rule in
              let badgeColor: Color = rule.isMac ? ADEColor.warning : (rule.isIphone ? Color.indigo : ADEColor.accent)
              HStack(spacing: 10) {
                Image(systemName: rule.symbolName)
                  .font(.subheadline)
                  .foregroundStyle(ADEColor.textSecondary)
                  .frame(width: 24)
                VStack(alignment: .leading, spacing: 2) {
                  Text(rule.displayTitle)
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(ADEColor.textPrimary)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
                  HStack(spacing: 6) {
                    Text(rule.displaySubtitle)
                      .font(.caption)
                      .foregroundStyle(ADEColor.textSecondary)
                    Text(rule.osLabel)
                      .font(.caption2.weight(.semibold))
                      .padding(.horizontal, 6)
                      .padding(.vertical, 2)
                      .background(
                        Capsule().fill(badgeColor.opacity(0.16))
                      )
                      .foregroundStyle(badgeColor)
                  }
                }
                Spacer(minLength: 4)
                Button(role: .destructive) {
                  ADEHaptics.light()
                  Task { await store.removeAlwaysAllow(id: rule.id) }
                } label: {
                  Text("Remove")
                    .font(.caption.weight(.medium))
                }
                .buttonStyle(.borderless)
                .disabled(!store.canWriteLimits)
              }
              .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                Button("Remove", role: .destructive) {
                  Task { await store.removeAlwaysAllow(id: rule.id) }
                }
                .disabled(!store.canWriteLimits)
              }
            }
            if alwaysAllow.count > 1 {
              Button(role: .destructive) {
                ADEHaptics.light()
                Task { await store.clearAlwaysAllow() }
              } label: {
                Text("Remove all")
                  .font(.subheadline)
                  .frame(maxWidth: .infinity, alignment: .center)
              }
              .disabled(!store.canWriteLimits)
            }
          }
        } header: {
          CloudSectionLabel("Always allowed to start")
        } footer: {
          Text("Saved from approval cards across your account (Linux lanes, Mac lanes, and Cloud iPhone). Daily limit, largest size and credits still apply.")
        }
      } else {
        Section { ProgressView().frame(maxWidth: .infinity) }
      }
      Section {
        Label("Always yours to decide: keeping a computer awake for good, raising these limits, and deleting a computer an agent didn't make.", systemImage: "lock.fill")
          .font(.caption).foregroundStyle(ADEColor.textSecondary)
      }
      .listRowBackground(Color.clear)
      if let error = store.actionError {
        Section { ADESettingsNotice(message: "That didn't save. \(error)", tone: .crit) }
      }
    }
    .listStyle(.insetGrouped)
    .scrollContentBackground(.hidden)
    .background(ADEColor.pageBackground.ignoresSafeArea())
    .navigationTitle("What agents may do")
    .navigationBarTitleDisplayMode(.inline)
  }

  /// An older computer's `set_limits` drops `allowMacStart` without an error, and its
  /// reread leaves it out: say so instead of letting the switch snap back in silence.
  private func setAllowMacStart(_ value: Bool) async {
    await store.setLimits(["allowMacStart": value])
    guard store.actionError == nil, let saved = store.limits, (saved.allowMacStart ?? false) != value else { return }
    store.actionError = "Update \(Brand.name) on that computer to change whether agents may start a Mac."
  }
}

struct CloudSectionLabel: View {
  let text: String
  init(_ text: String) { self.text = text }
  var body: some View {
    Text(text.uppercased()).font(.caption2.weight(.semibold)).tracking(0.6).foregroundStyle(ADEColor.textMuted)
  }
}
