import SwiftUI

// MARK: - More options

/// Every right, in the desktop's groups: when the share ends and what of
/// yours shows first, then See, Speak, Run, Decide, Tools and Limits.
struct LaneShareRightsEditor: View {
  @Binding var rights: LaneShareRights
  let cliTyping: LaneShareCliTyping?
  var disabled = false

  private var canRun: Bool {
    rights.speak.send || rights.speak.steer || rights.run.startChats || rights.run.startCliSessions
  }
  private var cliTypingOff: Bool { cliTyping?.available == false }

  var body: some View {
    List {
      Section {
        LaneShareRiskLine(rights: rights.forHost(cliTyping))
          .adeSettingsListRow()
      }

      Section {
        Picker("Ends", selection: quickEnd) {
          ForEach(LaneShareQuickEnd.allCases) { option in
            Text(option.title).tag(Optional(option))
          }
          if quickEnd.wrappedValue == nil { Text("On a date").tag(nil as LaneShareQuickEnd?) }
        }
        .disabled(disabled)
        .adeSettingsListRow()
        if rights.limits.endsAt != nil {
          DatePicker("Ends on", selection: endDate, in: Date().addingTimeInterval(60)..., displayedComponents: [.date, .hourAndMinute])
            .disabled(disabled)
            .adeSettingsListRow()
        }
        toggle("Hide my machines", hint: "They see no machine name or kind.", \.privacy.hideMachines)
        toggle("Hide my models", hint: "They see only the models you allow.", \.privacy.hideModels)
      } header: {
        ADESettingsHeader("End and privacy")
      }

      Section {
        toggle("Chats", \.see.chats)
        toggle("Subagent chats", \.see.subagentChats)
        toggle("CLI sessions", \.see.cliSessions)
        toggle("Shells", hint: "Always read only. A guest never types into or starts a shell.", \.see.shells)
        toggle("History before the share", hint: "Off: only what happens from now on.", \.see.historyBeforeShare)
      } header: { ADESettingsHeader("What they see") }

      Section {
        toggle("Comment on replies", \.speak.comment)
        toggle("Write drafts", hint: "Only you send a draft.", \.speak.drafts)
        toggle("Send messages", \.speak.send)
        toggle("Steer their own turns", \.speak.steer)
        toggle("Stop or steer any turn", hint: "Yours and other guests' too.", \.speak.interruptAnyTurn)
      } header: { ADESettingsHeader("What they can say") }

      Section {
        toggle("Start chats", \.run.startChats)
        toggle("Start CLI sessions", \.run.startCliSessions)
        ADESettingsToggleRow(
          title: "Type into CLI sessions",
          hint: cliTypingOff
            ? "Not on a Windows computer: \(Brand.name) cannot tell a CLI from the shell behind it there."
            : "The same reach as a shell.",
          isOn: Binding(
            get: { !cliTypingOff && rights.run.typeInCliSessions },
            set: { rights.run.typeInCliSessions = $0 }
          ),
          disabled: disabled || cliTypingOff
        )
        .adeSettingsListRow(insets: EdgeInsets())
      } header: { ADESettingsHeader("What they can start") }

      if canRun {
        Section {
          if rights.run.models.isEmpty {
            Text("None picked: the chat's current model only, and no new chat or CLI session can start. Add models from \(Brand.name) on a computer.")
              .font(.system(size: 13))
              .foregroundStyle(ADEColor.textSecondary)
              .fixedSize(horizontal: false, vertical: true)
              .adeSettingsListRow()
          } else {
            ForEach(rights.run.models, id: \.self) { model in
              Text(model)
                .font(.system(size: 14))
                .foregroundStyle(ADEColor.textPrimary)
                .lineLimit(1)
                .truncationMode(.middle)
                .adeSettingsListRow()
                .swipeActions {
                  if !disabled {
                    Button("Remove", role: .destructive) { rights.run.models.removeAll { $0 == model } }
                  }
                }
            }
          }
        } header: {
          ADESettingsHeader("Models", hint: rights.run.models.isEmpty ? nil : "Swipe to remove. Add models from \(Brand.name) on a computer.")
        }
        multiPick(
          "Reasoning levels",
          empty: "None picked: the chat's current level only.",
          options: laneShareReasoningLevels,
          titles: laneShareReasoningTitles,
          values: \.run.reasoningLevels
        )
        multiPick(
          "Permission modes",
          empty: "None picked: the chat's current mode only.",
          options: laneSharePermissionModes,
          titles: laneShareModeTitles,
          values: \.run.permissionModes
        )
      }

      Section {
        toggle("Approve the agent's actions", \.decide.approvals)
        toggle("Answer the agent's questions", \.decide.questions)
      } header: { ADESettingsHeader("What they can answer") }

      Section {
        ForEach(laneShareToolDomains.filter { laneShareToolReads[$0]?.isEmpty == false || rights.tool($0) }, id: \.self) { domain in
          let reads = laneShareToolReads[domain] ?? []
          ADESettingsToggleRow(
            title: laneShareToolTitles[domain] ?? domain,
            hint: reads.first ?? "Gives nothing yet. Turn it off to tidy up.",
            isOn: Binding(get: { rights.tool(domain) }, set: { rights.tools[domain] = $0 }),
            // A switch with no reads gives nothing: it shows only while on, so it can be turned off.
            disabled: disabled || (reads.isEmpty && !rights.tool(domain))
          )
          .adeSettingsListRow(insets: EdgeInsets())
        }
      } header: { ADESettingsHeader("What they can read") }

      Section {
        limitRow("Messages a day", hint: "Counted on your computer's day.", \.limits.messagesPerDay)
        limitRow("Messages in total", hint: nil, \.limits.messagesTotal)
      } header: { ADESettingsHeader("Message limits") }
    }
    .adeSettingsList()
    .navigationTitle("More options")
    .navigationBarTitleDisplayMode(.inline)
  }

  private func toggle(_ title: String, hint: String? = nil, _ keyPath: WritableKeyPath<LaneShareRights, Bool>) -> some View {
    ADESettingsToggleRow(
      title: title,
      hint: hint,
      isOn: Binding(get: { rights[keyPath: keyPath] }, set: { rights[keyPath: keyPath] = $0 }),
      disabled: disabled
    )
    .adeSettingsListRow(insets: EdgeInsets())
  }

  private func multiPick(
    _ title: String,
    empty: String,
    options: [String],
    titles: [String: String],
    values keyPath: WritableKeyPath<LaneShareRights, [String]>
  ) -> some View {
    let values = rights[keyPath: keyPath]
    // A saved value this list does not name still shows, so it can be turned off.
    let shown = options + values.filter { !options.contains($0) }
    return Section {
      ForEach(shown, id: \.self) { option in
        Button {
          if values.contains(option) {
            rights[keyPath: keyPath].removeAll { $0 == option }
          } else {
            rights[keyPath: keyPath].append(option)
          }
        } label: {
          HStack {
            Text(titles[option] ?? option)
              .font(.system(size: 15))
              .foregroundStyle(ADEColor.textPrimary)
            Spacer()
            if values.contains(option) {
              Image(systemName: "checkmark")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(ADEColor.accent)
            }
          }
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .accessibilityAddTraits(values.contains(option) ? [.isSelected] : [])
        .adeSettingsListRow()
      }
    } header: {
      ADESettingsHeader(title, hint: values.isEmpty ? empty : nil)
    }
  }

  private func limitRow(_ title: String, hint: String?, _ keyPath: WritableKeyPath<LaneShareRights, Int?>) -> some View {
    ADESettingsRow(title: title, hint: hint) {
      TextField("No limit", text: Binding(
        get: { rights[keyPath: keyPath].map(String.init) ?? "" },
        set: { text in
          // ASCII 0-9 only: `Int` reads no other digits, so a pasted "๒" never becomes 0.
          let digits = String(text.unicodeScalars.filter { ("0"..."9").contains($0) })
          guard !digits.isEmpty else {
            // Blank is "No limit"; text with no 0-9 keeps the current limit.
            if text.trimmingCharacters(in: .whitespaces).isEmpty { rights[keyPath: keyPath] = nil }
            return
          }
          if let value = Int(digits.prefix(7)) { rights[keyPath: keyPath] = min(value, 1_000_000) }
        }
      ))
      .keyboardType(.numberPad)
      .multilineTextAlignment(.trailing)
      .frame(minWidth: 72, maxWidth: 112)
      .disabled(disabled)
    }
    .adeSettingsListRow(insets: EdgeInsets())
  }

  /// The quick end the current end matches, or nil for a picked date.
  private var quickEnd: Binding<LaneShareQuickEnd?> {
    Binding(
      get: {
        guard let endsAt = rights.limits.endsAt else { return .noEnd }
        return pickedQuickEnd.flatMap { picked in picked.at == endsAt ? picked.end : nil }
      },
      set: { value in
        guard let value else { return }
        let at = value.endsAt()
        rights.limits.endsAt = at
        pickedQuickEnd = (value, at)
      }
    )
  }

  /// A quick end is relative to the tap, so the picked one is remembered here.
  @State private var pickedQuickEnd: (end: LaneShareQuickEnd, at: Double?)?

  private var endDate: Binding<Date> {
    Binding(
      get: { rights.limits.endsAt.map { Date(timeIntervalSince1970: $0 / 1000) } ?? Date().addingTimeInterval(3600) },
      set: { rights.limits.endsAt = ($0.timeIntervalSince1970 * 1000).rounded() }
    )
  }
}
