import SwiftUI
import UIKit
import AVKit

// The session row card itself (`WorkSessionRow`, its leaf views and the preview-line
// helpers) lives in `WorkSessionRowCard.swift`; this file keeps the surrounding list chrome.

/// Expanded filter panel under the Work header, laid out like the desktop
/// panel: the one-of-many Group choice is a segmented control, and the filters
/// below the rule are rows of chips with a fixed label column. Search itself and
/// the chip that toggles this panel live in `WorkRootHeader`.
struct WorkFiltersSection: View {
  @Binding var searchText: String
  @Binding var selectedLaneId: String
  @Binding var selectedStatus: WorkSessionStatusFilter
  @Binding var organization: WorkSessionOrganization
  /// By-lane only: fold lanes with nothing waiting on you into a Working shelf.
  var foldBusyLanes: Binding<Bool>? = nil
  let filterOpen: Bool
  /// Status, lane and machine filters applied (`workActiveFilterCount`).
  let activeFilterCount: Int
  /// Serialized machine ids (`workSerializeMachineFilter`). Empty = all.
  var machineFilter: Binding<String> = .constant("")
  var machineOptions: [WorkMachineFilterOption] = []
  let lanes: [LaneSummary]
  let onClear: () -> Void

  private var selectedMachines: Set<String> {
    workNormalizeMachineFilter(workParseMachineFilter(machineFilter.wrappedValue), options: machineOptions)
  }

  /// The choices plus any filtered machine that has since left, so a saved
  /// filter never hides rows without a chip to turn it off.
  private var visibleMachineOptions: [WorkMachineFilterOption] {
    let known = Set(machineOptions.map(\.id))
    let stale = selectedMachines.subtracting(known).sorted().map {
      WorkMachineFilterOption(id: $0, name: "Unavailable machine", isLive: false)
    }
    return machineOptions + stale
  }

  private var hasActiveFilters: Bool {
    activeFilterCount > 0
      || !searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  private var selectedLaneName: String {
    guard selectedLaneId != "all" else { return "All lanes" }
    return lanes.first(where: { $0.id == selectedLaneId }).map(laneMenuTitle) ?? "All lanes"
  }

  /// Two machines' lanes can share a name ("main"), so a lane from another
  /// machine names it in the picker entry (never in a title).
  private func laneMenuTitle(_ lane: LaneSummary) -> String {
    guard let machine = workRemoteLaneMachineName(lane.id, options: machineOptions) else { return lane.name }
    return "\(lane.name) — \(machine)"
  }

  var body: some View {
    if filterOpen {
      panel
    } else if hasActiveFilters {
      HStack(spacing: 6) {
        Spacer(minLength: 0)
        clearButton
      }
    }
  }

  /// Desktop's panel (`WorkFilterPanel.tsx`): two short sections, a label on
  /// the left and one menu button on the right of every row. "View" never
  /// hides a chat; "Show only" does. Colour stays out of the panel.
  private var panel: some View {
    VStack(alignment: .leading, spacing: 16) {
      VStack(alignment: .leading, spacing: 8) {
        sectionLabel("View")
        filterRow("Group by") {
          menuButton("Group by", value: organization.title, active: false) {
            Picker("Group by", selection: $organization.animation(.snappy(duration: 0.18))) {
              ForEach(WorkSessionOrganization.allCases) { option in
                Text(option.title).tag(option)
              }
            }
          }
        }
        if organization == .byLane, let foldBusyLanes {
          filterRow("Focus") {
            checkRow("Fold busy lanes", checked: foldBusyLanes.wrappedValue) {
              withAnimation(.snappy(duration: 0.18)) { foldBusyLanes.wrappedValue.toggle() }
            }
            .accessibilityHint("Lanes with nothing waiting on you fold into a Working section until something needs you or finishes.")
          }
        }
      }

      VStack(alignment: .leading, spacing: 8) {
        HStack {
          sectionLabel("Show only")
          Spacer(minLength: 0)
          if activeFilterCount > 0 {
            Button("Reset") {
              withAnimation(.snappy(duration: 0.18)) { onClear() }
            }
            .font(.caption2)
            .foregroundStyle(ADEColor.textSecondary)
            .buttonStyle(.plain)
          }
        }
        filterRow("Status") {
          menuButton("Status filter", value: selectedStatus == .all ? "Any" : selectedStatus.title, active: selectedStatus != .all) {
            Picker("Status", selection: $selectedStatus.animation(.snappy(duration: 0.18))) {
              ForEach(WorkSessionStatusFilter.allCases) { status in
                Text(status == .all ? "Any" : status.title).tag(status)
              }
            }
          }
        }
        if visibleMachineOptions.count > 1 {
          filterRow("Machine") {
            menuButton("Machine filter", value: machineSummary, active: !selectedMachines.isEmpty) {
              ForEach(visibleMachineOptions) { machine in
                Button {
                  withAnimation(.snappy(duration: 0.18)) { toggleMachine(machine.id) }
                } label: {
                  if selectedMachines.contains(machine.id) {
                    Label(machine.isLive ? machine.name : "\(machine.name) (offline)", systemImage: "checkmark")
                  } else {
                    Text(machine.isLive ? machine.name : "\(machine.name) (offline)")
                  }
                }
              }
              if !selectedMachines.isEmpty {
                Divider()
                Button("Show all") {
                  withAnimation(.snappy(duration: 0.18)) { machineFilter.wrappedValue = "" }
                }
              }
            }
          }
        }
        filterRow("Lane") {
          menuButton("Lane filter", value: selectedLaneName, active: selectedLaneId != "all") {
            Picker("Lane", selection: $selectedLaneId) {
              Text("All lanes").tag("all")
              ForEach(lanes) { lane in
                Text(laneMenuTitle(lane)).tag(lane.id)
              }
            }
          }
        }
      }
    }
    .padding(14)
    .background(ADEColor.raisedBackground, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 16, style: .continuous)
        .stroke(ADEColor.glassBorder, lineWidth: 0.5)
    )
    .shadow(color: .black.opacity(0.14), radius: 20, y: 8)
  }

  private var machineSummary: String {
    let picked = visibleMachineOptions.filter { selectedMachines.contains($0.id) }
    if picked.isEmpty { return "Any" }
    if picked.count <= 2 { return picked.map(\.name).joined(separator: ", ") }
    return "\(picked.count) selected"
  }

  private func sectionLabel(_ text: String) -> some View {
    Text(text.uppercased())
      .font(.system(size: 10, weight: .semibold))
      .tracking(0.8)
      .foregroundStyle(ADEColor.textMuted)
  }

  /// One control shape for every setting: the value, then an up-down caret.
  /// An active filter's button wears a faint accent edge, like desktop.
  /// VoiceOver and `daex apple` read it as "<name>, <value>" (the row's own
  /// label is a separate element, and two rows can both read "Any").
  private func menuButton<Content: View>(
    _ name: String,
    value: String,
    active: Bool,
    @ViewBuilder content: () -> Content
  ) -> some View {
    ADEMenu {
      content()
    } label: {
      HStack(spacing: 6) {
        Text(value)
          .font(.footnote)
          .foregroundStyle(value == "Any" ? ADEColor.textSecondary : ADEColor.textPrimary)
          .lineLimit(1)
          .truncationMode(.tail)
        Spacer(minLength: 0)
        Image(systemName: "chevron.up.chevron.down")
          .font(.system(size: 9, weight: .semibold))
          .foregroundStyle(ADEColor.textMuted)
      }
      .padding(.horizontal, 10)
      .frame(height: 32)
      .frame(maxWidth: .infinity)
      .adeKitPill(
        in: RoundedRectangle(cornerRadius: 8, style: .continuous),
        edge: active ? ADEColor.accent.opacity(0.4) : ADEKit.edge
      )
    }
    .accessibilityLabel("\(name), \(value)")
  }

  /// A yes/no setting as a small checkbox row.
  private func checkRow(_ title: String, checked: Bool, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      HStack(spacing: 8) {
        RoundedRectangle(cornerRadius: 4, style: .continuous)
          .fill(checked ? ADEColor.accent : Color.clear)
          .overlay(
            RoundedRectangle(cornerRadius: 4, style: .continuous)
              .stroke(checked ? ADEColor.accent : ADEColor.textMuted.opacity(0.5), lineWidth: 1)
          )
          .overlay {
            if checked {
              Image(systemName: "checkmark")
                .font(.system(size: 9, weight: .bold))
                .foregroundStyle(.white)
            }
          }
          .frame(width: 16, height: 16)
        Text(title)
          .font(.footnote)
          .foregroundStyle(ADEColor.textPrimary)
        Spacer(minLength: 0)
      }
      .frame(minHeight: 32)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(checked ? .isSelected : [])
  }

  private var clearButton: some View {
    Button {
      withAnimation(.snappy(duration: 0.18)) {
        onClear()
      }
    } label: {
      HStack(spacing: 4) {
        Image(systemName: "xmark")
          .font(.system(size: 9, weight: .bold))
        Text(activeFilterCount > 0 ? "Clear \(activeFilterCount)" : "Clear")
      }
    }
    .font(.caption.weight(.semibold))
    .foregroundStyle(ADEColor.accent)
    .buttonStyle(.plain)
    .accessibilityLabel("Clear Work filters")
  }

  private func filterRow<Content: View>(_ label: String, @ViewBuilder content: () -> Content) -> some View {
    HStack(alignment: .center, spacing: 8) {
      Text(label)
        .font(.caption)
        .foregroundStyle(ADEColor.textSecondary)
        .frame(width: 64, alignment: .leading)
      content()
        .frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  private func toggleMachine(_ id: String) {
    var ids = selectedMachines
    if ids.contains(id) { ids.remove(id) } else { ids.insert(id) }
    machineFilter.wrappedValue = workSerializeMachineFilter(ids)
  }

  /// The chip accents, mapped one-for-one onto the desktop board's column
  /// accents (`WorkKanbanBoard.tsx`): amber for Needs you — your move and
  /// nothing else, blue for Working — something is happening and nothing is
  /// asked, a plain foreground neutral for Waiting — true, but not actionable,
  /// and emerald for Done. Every value is an existing text or semantic token,
  /// so both appearances are already covered; no chip carries a literal colour.
  ///
  /// Archived moves off amber, which it used to share with Needs you: with the
  /// chips now reading as the board's columns, a second amber would claim
  /// attention for a shelf nobody is being asked to look at.
  private func statusFilterTint(_ status: WorkSessionStatusFilter) -> Color {
    switch status {
    case .needsYou: return ADEColor.warning
    case .working: return ADEColor.info
    case .waiting: return ADEColor.textMuted
    case .done: return ADEColor.success
    case .archived: return ADEColor.textSecondary
    case .all: return ADEColor.accent
    }
  }
}

private extension View {
  /// Fades the trailing edge of a sideways-scrolling chip row, so a cut-off
  /// chip reads as "more this way" instead of a clipped label.
  func workChipRowFade() -> some View {
    mask(
      LinearGradient(
        stops: [.init(color: .black, location: 0), .init(color: .black, location: 0.9), .init(color: .clear, location: 1)],
        startPoint: .leading,
        endPoint: .trailing
      )
    )
  }
}

/// Matches desktop `StickyGroupHeader`: chevron + semantic icon + label + count badge. Tap to
/// collapse or expand the section body in the parent list.
struct WorkSidebarSectionHeader: View {
  let group: WorkSessionGroup
  let collapsed: Bool
  let onToggle: () -> Void
  /// Primary open PR for this lane section (by-lane grouping only). Rendered
  /// once on the header, left of the session count, replacing the former
  /// per-row indicator. Nil for status/time sections.
  var pullRequest: LanePrTag? = nil
  /// Navigates to the header PR in the PRs tab. Defaults to a no-op so preview
  /// harnesses don't have to wire it.
  var onOpenPullRequest: (LanePrTag) -> Void = { _ in }
  var onRefreshOrphanedSessions: (() -> Void)? = nil
  /// Lane-scoped git state (dirty / ahead / behind). It used to be repeated on
  /// every session row of the lane, which said the same fact five times and made
  /// a row rebuild on every lane status poll. It is one lane's state, so it is
  /// stated once, here. Nil for status and time sections, which span lanes and
  /// therefore have no single true answer.
  var laneStatus: LaneStatus? = nil
  /// Lane record for the Work-tab divider long-press menu. Nil on status/time
  /// headers and orphaned sections.
  var lane: LaneSummary? = nil
  var laneMenu: WorkSessionLaneMenuActions? = nil
  /// The first Snoozed/Settled shelf draws one heavier rule above itself, so the
  /// quiet zone reads as its own region rather than one more lane. Same fence the
  /// desktop sidebar draws (`renderQuietZone` in `SessionListPane.tsx`).
  var startsQuietZone = false
  /// Wide display only: the lane's branch under its name, as desktop's header
  /// shows it.
  var branch: String? = nil
  /// The Duo's sessions column: the lane's name, its branch under it and one
  /// count. Git state, focus and the PR are the Lanes tab's to show there.
  var minimal = false

  /// Collapsed and holding only settled work: render one thin muted row with the
  /// count folded in, instead of a full-weight header over nothing.
  private var isQuietRow: Bool { group.isQuiet && collapsed }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if startsQuietZone {
        Rectangle()
          .fill(ADEColor.textMuted.opacity(0.32))
          .frame(height: 1)
          .padding(.top, 14)
          .padding(.bottom, 6)
          .accessibilityHidden(true)
      }
      headerRow
    }
  }

  private var headerRow: some View {
    HStack(spacing: isQuietRow ? 6 : 8) {
      Button(action: onToggle) {
        HStack(spacing: isQuietRow ? 6 : 8) {
          Image(systemName: collapsed ? "chevron.right" : "chevron.down")
            .font(.system(size: isQuietRow ? 8 : 9, weight: .bold))
            .foregroundStyle(ADEColor.textMuted.opacity(isQuietRow ? 0.55 : 1))
            .frame(width: 10, alignment: .center)

          sectionIcon

          if group.isShelf, group.id != workWorkingSectionId {
            // Snoozed and Settled: desktop's quiet shelf label, grey caps.
            Text(group.label.uppercased())
              .font(.system(size: 10, weight: .semibold))
              .tracking(0.8)
              .foregroundStyle(ADEColor.textMuted)
              .lineLimit(1)
          } else if group.id == workWorkingSectionId {
            // Working keeps its colour on the label, then a hairline rule.
            Text(group.label)
              .font(.caption.weight(.medium))
              .foregroundStyle(ADEColor.info)
              .lineLimit(1)
            Rectangle()
              .fill(ADEColor.textMuted.opacity(0.12))
              .frame(height: 1)
              .frame(maxWidth: .infinity)
              .accessibilityHidden(true)
          } else {
            VStack(alignment: .leading, spacing: 1) {
              Text(group.isOrphaned ? "Orphaned sessions: \(group.label)" : group.label)
                .font(isQuietRow ? .caption2.weight(.medium) : .caption.weight(.semibold))
                .foregroundStyle(quietAwareLabelColor)
                .lineLimit(1)
              if let branch, !branch.isEmpty, !isQuietRow, branch != group.label {
                Text(branch)
                  .font(.caption2.monospaced())
                  .foregroundStyle(ADEColor.textMuted)
                  .lineLimit(1)
                  .truncationMode(.middle)
              }
            }
          }

          // Beside the name, not in the trailing cluster: there it sat next to
          // the amber "uncommitted changes" dot and read as the same fact.
          if let laneFocus = group.laneStatus, group.laneId != nil, !isQuietRow, !minimal {
            WorkLaneFocusDot(status: laneFocus)
          }

          Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
      .accessibilityLabel(accessibilityLabelText)

      if group.isOrphaned, let onRefreshOrphanedSessions {
        Button("Refresh", systemImage: "arrow.clockwise", action: onRefreshOrphanedSessions)
          .labelStyle(.iconOnly)
          .buttonStyle(.plain)
          .frame(minWidth: 44, minHeight: 44)
          .accessibilityHint("Refreshes lane and session records. Nothing is deleted.")
      }

      // Left of the PR indicator and deliberately quieter than both it and the
      // lane name: this is context, not a call to action. Dropped entirely on a
      // folded quiet row, where the section is one thin line and every glyph
      // competes with the count.
      if !isQuietRow, !minimal, let laneStatus, laneGitStateIsNoteworthy(laneStatus) {
        laneGitStateChips(laneStatus)
      }

      if let pullRequest, !minimal {
        Button {
          onOpenPullRequest(pullRequest)
        } label: {
          WorkLanePrIndicator(tag: pullRequest)
        }
        .buttonStyle(.plain)
        .frame(minWidth: 44, minHeight: 44)
        .accessibilityHint("Opens in the PRs tab")
      }

      if isQuietRow, group.isShelf {
        // A shelf names itself with its icon; the trailing slot says when the
        // first row comes back (Snoozed) and how many rows it holds.
        HStack(spacing: 6) {
          if let detail = group.shelfDetail {
            Text(detail)
              .font(.caption2)
              .lineLimit(1)
          }
          Text("\(group.displayCount)")
            .font(.caption2.monospacedDigit().weight(.medium))
        }
        .foregroundStyle(ADEColor.textMuted.opacity(0.75))
        .accessibilityHidden(true)
      } else if isQuietRow {
        // Hollow ring + count: the settled tier's own language, matching the
        // desktop sidebar's inline quiet counts. Only a settled-only LANE uses
        // it; the Snoozed shelf used to borrow it and read as settled.
        HStack(spacing: 3) {
          Circle()
            .strokeBorder(ADEColor.textMuted.opacity(0.45), lineWidth: 1)
            .frame(width: 6, height: 6)
          Text("\(group.displayCount)")
            .font(.caption2.monospacedDigit().weight(.medium))
        }
        .foregroundStyle(ADEColor.textMuted.opacity(0.6))
        .accessibilityHidden(true)
      } else {
        Text("\(group.displayCount)")
          .font(.caption2.monospacedDigit().weight(.semibold))
          .foregroundStyle(ADEColor.textMuted)
          .padding(.horizontal, 7)
          .padding(.vertical, 2)
          .background(ADEColor.surfaceBackground.opacity(0.65), in: Capsule())
          .accessibilityHidden(true)
      }
    }
    .padding(.horizontal, 4)
    .padding(.vertical, isQuietRow ? 3 : 8)
    .opacity(isQuietRow ? 0.72 : 1)
    .adeContextMenu {
      if let lane, let laneMenu, group.laneId != nil, !group.isOrphaned {
        WorkLaneContextMenuContent(lane: lane, actions: laneMenu)
      }
    }
  }

  /// Nothing to say when the worktree is clean and level with its base — an
  /// always-present "0 ahead, 0 behind" would be chrome, not information.
  private func laneGitStateIsNoteworthy(_ status: LaneStatus) -> Bool {
    status.dirty || status.ahead > 0 || status.behind > 0
  }

  @ViewBuilder
  private func laneGitStateChips(_ status: LaneStatus) -> some View {
    HStack(spacing: 5) {
      if status.dirty {
        Circle()
          .fill(ADEColor.warning.opacity(0.85))
          .frame(width: 5, height: 5)
      }
      if status.ahead > 0 {
        laneGitCountChip(symbol: "arrow.up", count: status.ahead)
      }
      if status.behind > 0 {
        laneGitCountChip(symbol: "arrow.down", count: status.behind)
      }
    }
    .foregroundStyle(ADEColor.textMuted)
    .fixedSize()
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(laneGitStateAccessibilityLabel(status))
  }

  private func laneGitCountChip(symbol: String, count: Int) -> some View {
    HStack(spacing: 1) {
      Image(systemName: symbol)
        .font(.system(size: 7, weight: .bold))
      Text("\(count)")
        .font(.caption2.monospacedDigit())
    }
  }

  private func laneGitStateAccessibilityLabel(_ status: LaneStatus) -> String {
    var parts: [String] = []
    if status.dirty { parts.append("uncommitted changes") }
    if status.ahead > 0 { parts.append("\(status.ahead) ahead") }
    if status.behind > 0 { parts.append("\(status.behind) behind") }
    return parts.joined(separator: ", ")
  }

  private var quietAwareLabelColor: Color {
    if isQuietRow { return ADEColor.textSecondary }
    if group.isOrphaned { return ADEColor.warning }
    return group.laneColor != nil ? group.tint : ADEColor.textPrimary
  }

  private var accessibilityLabelText: String {
    let count = group.displayCount
    let noun = "session\(count == 1 ? "" : "s")"
    let action = collapsed ? "expand" : "collapse"
    if group.id == workWorkingSectionId {
      return "Working, \(count) lane\(count == 1 ? "" : "s") with nothing waiting on you. Tap to \(action)."
    }
    if group.id == workSnoozedSectionId {
      let detail = group.shelfDetail.map { ", next \($0)" } ?? ""
      return "Snoozed, \(count) snoozed \(noun)\(detail). Tap to \(action)."
    }
    if isQuietRow {
      return "\(group.label), \(count) settled \(noun). Tap to \(action)."
    }
    if let laneFocus = group.laneStatus, group.laneId != nil {
      let label = group.isOrphaned ? "Orphaned sessions: \(group.label)" : group.label
      return "\(label), \(laneFocus.statusFilter.title), \(count) \(noun). Tap to \(action)."
    }
    let label = group.isOrphaned ? "Orphaned sessions: \(group.label)" : group.label
    return "\(label), \(count) \(noun). Tap to \(action)."
  }

  @ViewBuilder
  private var sectionIcon: some View {
    switch group.icon {
    case .statusDot:
      Circle()
        .fill(group.tint)
        .frame(width: 7, height: 7)
    case .laneBranch:
      WorkLaneLogoMark(color: group.tint, laneIcon: group.laneIcon, emoji: group.laneEmoji, size: 11)
        .frame(width: 12, height: 12)
    case .warning:
      Image(systemName: "exclamationmark.triangle")
        .font(.caption)
        .foregroundStyle(ADEColor.warning)
        .frame(width: 12, height: 12)
    // The three shelves wear desktop's marks (`SessionListPane.tsx`): a
    // dashed circle for Working, a moon for Snoozed, a hollow ring for Settled.
    // Snoozed and Settled differ by shape, never by colour.
    case .working:
      Image(systemName: "circle.dashed")
        .font(.system(size: 11, weight: .bold))
        .foregroundStyle(ADEColor.info)
        .frame(width: 12, height: 12)
    case .snoozed:
      Image(systemName: "moon.fill")
        .font(.system(size: 9, weight: .semibold))
        .foregroundStyle(ADEColor.textMuted.opacity(0.7))
        .frame(width: 12, height: 12)
    case .settled:
      Circle()
        .strokeBorder(ADEColor.textMuted.opacity(0.7), lineWidth: 1)
        .frame(width: 8, height: 8)
        .frame(width: 12, height: 12)
    case .none:
      Color.clear.frame(width: 0, height: 0)
    }
  }
}

// `WorkFlatCountChip` and `WorkLiveCountPill` used to live here: an above-the-list
// "N waiting" chip and a tappable top-bar pill, both fed from one screen-wide
// needs-input count that `WorkRootSessionPresentation` no longer publishes at
// all. They are deleted, not moved. Amber means "your move"
// and nothing else, and spending it three times on one screen (pill, chip, row
// badge) is precisely what made the per-row badge stop registering. The pill's
// jump-to-attention is already covered by the bell → Activity drawer, which
// bands needs-you first with per-session navigation.

/// The lane half of a session row's long-press menu, mirroring desktop's
/// `Lane ▸` submenu (`laneContextMenuItems.tsx`).
///
/// Bundled instead of eight loose closures because every call site wires all of
/// them or none, and because the two availability flags have to travel with the
/// actions they gate. `colorAvailable` / `manageAvailable` are per-command
/// gates: a host that does not advertise `lanes.updateAppearance` must not show
/// a colour row that silently fails.
///
/// Desktop items with no phone analogue are deliberately absent, not forgotten:
/// Open in / Remove from Split, Close Other Tabs, Select All Lanes and Reveal in
/// Finder all describe a windowing model a phone does not have.
struct WorkSessionLaneMenuActions {
  var colorAvailable: Bool = false
  var manageAvailable: Bool = false
  /// Per lane: it lives on an ADE Cloud computer that is asleep. Such a lane
  /// has no colour row (it needs the computer), and "Manage lane" becomes
  /// "Manage computer" (account actions, no wake).
  var restsOnCloud: (LaneSummary) -> Bool = { _ in false }
  /// Per lane: its ADE Cloud computer still exists (a saved-only lane's was
  /// deleted, so it has nothing to manage).
  var hasCloudComputer: (LaneSummary) -> Bool = { _ in false }
  var onStartChat: (LaneSummary) -> Void = { _ in }
  var onToggleWorkPin: (LaneSummary) -> Void = { _ in }
  var isWorkPinned: (LaneSummary) -> Bool = { _ in false }
  var onOpenInWeb: (LaneSummary) -> Void = { _ in }
  var onCopyLaneLink: (LaneSummary) -> Void = { _ in }
  var onCopyBranchLink: (LaneSummary) -> Void = { _ in }
  var onCopyLinearLink: (LaneSummary) -> Void = { _ in }
  var onCopyPath: (LaneSummary) -> Void = { _ in }
  var onSetColor: (LaneSummary, String?) -> Void = { _, _ in }
  var onManage: (LaneSummary) -> Void = { _ in }
}

/// Shared lane long-press contents for a session row's `Lane ▸` submenu and the
/// lane divider itself, so the two surfaces cannot drift.
struct WorkLaneContextMenuContent: View {
  let lane: LaneSummary
  let actions: WorkSessionLaneMenuActions

  var body: some View {
    Button {
      actions.onStartChat(lane)
    } label: {
      Label("Start chat in lane", systemImage: "plus.bubble")
    }
    Button {
      actions.onToggleWorkPin(lane)
    } label: {
      Label(
        actions.isWorkPinned(lane) ? "Unpin from Work sidebar" : "Pin to Work sidebar",
        systemImage: actions.isWorkPinned(lane) ? "pin.slash" : "pin"
      )
    }
    Button {
      actions.onOpenInWeb(lane)
    } label: {
      Label("Open in web", systemImage: "safari")
    }
    ADEMenu {
      Button {
        actions.onCopyLaneLink(lane)
      } label: {
        Label("\(Brand.name) lane link", systemImage: "link")
      }
      Button {
        actions.onCopyBranchLink(lane)
      } label: {
        Label("Branch link", systemImage: "arrow.triangle.branch")
      }
      if primaryLaneLinearIssue(for: lane)?.url != nil {
        Button {
          actions.onCopyLinearLink(lane)
        } label: {
          Label("Linear issue link", systemImage: "square.on.square")
        }
      }
      Button {
        actions.onCopyPath(lane)
      } label: {
        Label("Path", systemImage: "folder")
      }
    } label: {
      Label("Copy", systemImage: "doc.on.doc")
    }
    let resting = actions.restsOnCloud(lane)
    if actions.colorAvailable, !resting {
      ADEMenu {
        ForEach(LaneColorPalette.entries) { entry in
          Button {
            actions.onSetColor(lane, entry.hex)
          } label: {
            Label(entry.name, systemImage: lane.color?.lowercased() == entry.hex.lowercased()
              ? "checkmark.circle.fill"
              : "circle.fill")
          }
        }
        Divider()
        Button {
          actions.onSetColor(lane, nil)
        } label: {
          Label("No color", systemImage: "circle.dashed")
        }
      } label: {
        Label("Color", systemImage: "paintpalette")
      }
    }
    if resting {
      if actions.hasCloudComputer(lane) {
        Button {
          actions.onManage(lane)
        } label: {
          Label("Manage computer", systemImage: "slider.horizontal.3")
        }
      }
    } else if actions.manageAvailable {
      Button {
        actions.onManage(lane)
      } label: {
        Label("Manage lane", systemImage: "slider.horizontal.3")
      }
    }
  }
}

/// Single-row renderer for the session list that carries the swipe + context-menu action set.
/// Used inside the sidebar's grouped loop so the Work root screen can drive the section
/// organization directly (byLane / byStatus / byTime) without a nested Section wrapper.
struct WorkSessionListRow: View {
  let session: TerminalSessionSummary
  let lane: LaneSummary?
  var pullRequest: LanePrTag? = nil
  let chatSummary: AgentChatSessionSummary?
  let isArchived: Bool
  let transitionNamespace: Namespace.ID?
  /// The computer it runs on: named in the long-press menu, never on the row.
  var machineName: String? = nil
  var compact: Bool = false
  /// The parent's one mark for its nested subagents (count + worst state).
  /// Nil when nothing nests under this row.
  var subagentMark: WorkNestedSubagentMark? = nil
  /// True when no lane header sits above this row — the singleton form, where
  /// the row carries the lane identity itself.
  var showsLaneIdentity: Bool = true
  var waitingOnSubagent: Bool = false
  /// A card on the Duo's board (see `WorkSessionRow.boardCard`).
  var boardCard = false
  /// A row in the Duo's sessions column (see `WorkSessionRow.duoRow`).
  var duoRow = false
  var isLaneDeleting = false
  @Binding var selectedSessionId: String?
  let isSelecting: Bool
  let isChecked: Bool
  let onLongPressSelect: (TerminalSessionSummary) -> Void
  let onToggleSelect: (TerminalSessionSummary) -> Void
  let onOpen: (TerminalSessionSummary) -> Void
  let onPin: (TerminalSessionSummary) -> Void
  var onRename: (TerminalSessionSummary) -> Void
  let onStopRuntime: (TerminalSessionSummary) -> Void
  var onDelete: (TerminalSessionSummary) -> Void
  let onCopyId: (TerminalSessionSummary) -> Void
  let onCopyDeepLink: (TerminalSessionSummary) -> Void
  let onGoToLane: (TerminalSessionSummary) -> Void
  /// Opens the row's linked PR (mapped or GitHub-by-branch) in the PRs tab.
  /// Defaults to a no-op so preview harnesses don't have to wire it.
  var onOpenPullRequest: (TerminalSessionSummary, LanePrTag) -> Void = { _, _ in }
  // ADE-125 session lifecycle. Defaults are no-ops (and the affordances are
  // hidden) so preview harnesses and older hosts don't have to wire them.
  /// The host advertises settle / unsettle / settle-override.
  var lifecycleAvailable: Bool = false
  /// The host advertises snooze / wake.
  var snoozeAvailable: Bool = false
  var onSettle: (TerminalSessionSummary) -> Void = { _ in }
  /// Settle a needs-you row AND clear its pending prompt. Separate from
  /// `onSettle` because the host rejects the dismiss flag on a row with nothing
  /// pending — the two are different commands, not one command with a toggle.
  var onDismissAndSettle: (TerminalSessionSummary) -> Void = { _ in }
  var onUnsettle: (TerminalSessionSummary) -> Void = { _ in }
  var onKeepActive: (TerminalSessionSummary) -> Void = { _ in }
  var onSnooze: (TerminalSessionSummary, WorkSnoozeDuration) -> Void = { _, _ in }
  var onWake: (TerminalSessionSummary) -> Void = { _ in }
  /// Demote a subagent chat to a peer so it stops reporting to its parent.
  var onDemoteToPeer: (TerminalSessionSummary) -> Void = { _ in }
  /// Promote a peer chat back to a subagent so it reports to its parent again.
  var onPromoteToSubagent: (TerminalSessionSummary) -> Void = { _ in }
  /// The parent chat's title, for "Stop reports to …" / "Report back to …".
  var parentChatTitle: String? = nil
  /// The host advertises `chat.setSpawnKind`. Older hosts have
  /// `chat.updateSession` but cannot apply spawn-kind writes.
  var spawnKindUpdateAvailable: Bool = false
  /// The host advertises `work.deleteSession` — the stop-then-delete path for a
  /// non-chat row. Older hosts never had it, so a phone talking to one hides the
  /// two destructive items rather than offering a control that always fails.
  var deleteSessionAvailable: Bool = false
  /// Deletes a CLI/shell session (running or stopped). Chats keep `onDelete`;
  /// the two go through different host commands and different confirmations.
  var onDeleteSession: (TerminalSessionSummary) -> Void = { _ in }
  /// Lane-scoped actions for the `Lane ▸` submenu. Nil (the default) renders no
  /// submenu at all, which is also what a row with no resolvable lane gets.
  var laneMenu: WorkSessionLaneMenuActions? = nil
  /// The host advertises `chat.regenerateSessionMetadata`.
  var generateNamesAvailable: Bool = false
  var onGenerateNames: (TerminalSessionSummary, [String]) -> Void = { _, _ in }
  /// The host advertises `chat.updateSession` (desktop "Set tag…").
  var tagAvailable: Bool = false
  var onSetTag: (TerminalSessionSummary) -> Void = { _ in }
  /// The host advertises `chat.restartSession`.
  var restartAvailable: Bool = false
  var onRestartAgent: (TerminalSessionSummary) -> Void = { _ in }
  /// `Hand off ▸` destinations, asked of the brain that owns THIS chat. Each
  /// false hides its item: `chat.handoff`, `chat.startCrossMachineHandoff`, and
  /// the three `automations.*` rule commands.
  var localHandoffAvailable: Bool = false
  var crossMachineHandoffAvailable: Bool = false
  /// The chat's brain takes `chat.cancelCrossMachineHandoff` /
  /// `chat.retryCrossMachineHandoff` (Keep it here or Dismiss / Retry move).
  var crossMachineCancelAvailable: Bool = false
  var crossMachineRetryAvailable: Bool = false
  var autoHandoffAvailable: Bool = false
  /// Auto-handoff rules already scoped to this chat; nil while unknown. Drives
  /// "Edit auto handoff…" and "Remove auto handoff" like desktop's menu.
  var autoHandoffRuleCount: Int? = nil
  var onHandoff: (TerminalSessionSummary, WorkSessionHandoffIntent) -> Void = { _, _ in }

  /// Whether this chat's alerts are muted, handed down by the list. The list
  /// observes `PushNotificationService` once and passes the answer, so the
  /// service's other published state (permission, relay status, diagnostics)
  /// never invalidates every row. Only chats can be muted.
  var isMuted: Bool = false

  fileprivate var canonicalPhase: CanonicalSessionPhase {
    workCanonicalSessionState(session: session, summary: chatSummary).phase
  }

  fileprivate var isSnoozed: Bool {
    session.isSnoozed()
  }

  fileprivate var isChat: Bool { isChatSession(session) }

  /// Mid-flight. Desktop hides Settle for these (`sessionIsMidFlight` in
  /// `renderer/lib/terminalAttention.ts`): a chat that is working cannot be
  /// settled, and the host refuses it anyway. iOS used to allow it, which let a
  /// user settle a session mid-turn.
  ///
  /// Desktop's version carries one extra clause this deliberately does not:
  /// there, live background work promotes a resting session back to `running`,
  /// and such a row must still be settleable because settle is a classification
  /// and its background work keeps running. iOS has no background-work promotion — `liveness` is not
  /// part of this file's `CanonicalSessionState` and no session-level
  /// background count reaches the phone — so a background-only session already
  /// reads `ready`/`idle` here and Settle is already offered. The two agree on
  /// behaviour by different routes; if iOS ever gains the promotion, it must
  /// gain the `liveness == .turn` clause with it.
  ///
  /// A chat resting on a PR watch IS promoted here, so it carries that clause:
  /// settling stops nothing, and the watch keeps running.
  fileprivate var isActivelyRunning: Bool {
    let state = workCanonicalSessionState(session: session, summary: chatSummary)
    if state.restingOnPrWatch { return false }
    return state.phase == .starting || state.phase == .running || state.phase == .stale
  }

  /// Whether a needs-you ask can be DISMISSED as part of settling. A chat
  /// resolves its own prompts, and an escalated ask carries a record the host
  /// knows how to clear. A bare terminal prompt has neither, so settling it
  /// would hide a question the machine is still blocked on — which is why
  /// desktop explains the absence instead of quietly dropping the item.
  ///
  /// These are exactly desktop's three clauses (`SessionContextMenu.tsx:200-203`).
  /// Do NOT add `attentionSource == "provider_structured"` here: that clause
  /// belongs to the status slot, which uses it to keep a heuristic row
  /// *settleable*, and it is a different question from "can the host dismiss
  /// this prompt". The only shape it admits that these three do not is a
  /// non-chat row with no `attentionRequestedAt` — which `ptyService.ts`
  /// documents as a MISLABEL from regex-scanning a plain PTY stream (search
  /// "is a MISLABEL and known to be one"; cited by phrase rather than line
  /// because that file moves). For that row `dismissPendingInputBeforeSettle`
  /// has nothing to
  /// clear and throws, so offering "Dismiss & settle" could only ever produce
  /// an error toast and a rolled-back optimistic write. Falling through to the
  /// disabled "Resolve input to settle" row is the honest answer.
  fileprivate var canDismissNeedsYou: Bool {
    canonicalPhase != .needsYou
      || isChat
      || session.attentionRequestedAt != nil
  }

  fileprivate var canSettle: Bool {
    lifecycleAvailable
      && canonicalPhase != .settled
      && !isActivelyRunning
      && canDismissNeedsYou
  }

  /// The settle for a needs-you row also clears the pending prompt, and says so.
  /// The host REJECTS the dismiss flag on a row with nothing pending, so this is
  /// the only condition under which the dismissing variant may be sent.
  fileprivate var settleDismissesPendingInput: Bool {
    canonicalPhase == .needsYou
  }

  /// Needs-you with an ask nothing can dismiss. Desktop renders a DISABLED row
  /// here rather than nothing: an item that silently disappears reads as a bug,
  /// while "Resolve input to settle" states the precondition.
  fileprivate var settleBlockedOnInput: Bool {
    lifecycleAvailable && canonicalPhase == .needsYou && !canDismissNeedsYou
  }

  fileprivate var canUnsettle: Bool {
    lifecycleAvailable && canonicalPhase == .settled
  }

  /// "Keep active" only means something against a DECLARED settle — one an
  /// agent, user, operator or merge policy wrote into `settled_at`. A settle the
  /// UI merely derived has no column for the pin to hold down, so desktop
  /// restricts the item the same way (`SessionContextMenu.tsx:209`, `:250`).
  fileprivate var canKeepActive: Bool {
    lifecycleAvailable
      && session.settledAt != nil
      && session.resolvedSettleOverride != .active
      && canonicalPhase == .settled
  }

  fileprivate var canDemoteToPeer: Bool {
    workCanDemoteChatToPeer(
      isChat: isChat,
      spawnKind: chatSummary?.spawnKind,
      parentSessionId: chatSummary?.orchestrationParentSessionId,
      hostSupportsSpawnKindUpdate: spawnKindUpdateAvailable
    )
  }

  fileprivate var canPromoteToSubagent: Bool {
    workCanPromoteChatToSubagent(
      isChat: isChat,
      spawnKind: chatSummary?.spawnKind,
      parentSessionId: chatSummary?.orchestrationParentSessionId,
      hostSupportsSpawnKindUpdate: spawnKindUpdateAvailable
    )
  }

  /// A DAEX Free Model runs only in a chat of its own, so the computer refuses
  /// "Report back" for a chat on one. The item stays in the menu, grey, with
  /// the reason (desktop: `reportBackBlocked` in `SessionContextMenu.tsx`).
  fileprivate var reportBackBlockedByFreeModel: Bool {
    workIsAdeFreeModel(chatSummary?.modelId) || workIsAdeFreeModel(chatSummary?.model)
  }

  fileprivate var snoozeOptions: [WorkSnoozeOption] {
    workSnoozeOptions()
  }

  var body: some View {
    let rowStatus = normalizedWorkChatSessionStatus(session: session, summary: chatSummary)
    Button {
      if isSelecting {
        onToggleSelect(session)
      } else {
        onOpen(session)
      }
    } label: {
      HStack(spacing: 8) {
        if isSelecting {
          Image(systemName: isChecked ? "checkmark.circle.fill" : "circle")
            .font(.system(size: 20, weight: .regular))
            .foregroundStyle(isChecked ? ADEColor.accent : ADEColor.textSecondary.opacity(0.6))
            .accessibilityLabel(isChecked ? "Selected" : "Not selected")
        }
        WorkSessionRow(
          session: session,
          lane: lane,
          pullRequest: pullRequest,
          chatSummary: chatSummary,
          status: rowStatus,
          isArchived: isArchived,
          isMuted: isMuted,
          transitionNamespace: transitionNamespace,
          isSelectedTransitionSource: selectedSessionId == session.id,
          compact: compact,
          subagentMark: subagentMark,
          showsLaneIdentity: showsLaneIdentity,
          waitingOnSubagent: waitingOnSubagent,
          boardCard: boardCard,
          duoRow: duoRow
        )
        .equatable()
      }
    }
    .buttonStyle(.plain)
    // No raw `LongPressGesture` here. A 0.45s press competed with the very same
    // long press that opens `.contextMenu`, so whichever recogniser won was a
    // coin toss and the menu felt broken. The menu's own "Select" item is the
    // single way into multi-select now.
    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
      if isStoppableRuntimeStatus(session, status: rowStatus) {
        Button("Stop runtime", role: .destructive) {
          onStopRuntime(session)
        }
        .tint(ADEColor.danger)
      } else if shouldShowDeleteAction {
        Button("Delete chat", role: .destructive) {
          onDelete(session)
        }
        .tint(ADEColor.danger)
      } else if canDeleteStoppedSession(status: rowStatus) {
        // A stopped CLI or shell row. Until `work.deleteSession` was wired there
        // was no way at all to delete one of these from a phone.
        Button("Delete session", role: .destructive) {
          onDeleteSession(session)
        }
        .tint(ADEColor.danger)
      }
      // The two lifecycle moves people make constantly get a swipe; everything
      // else lives in the long-press menu. iOS has no hover, so there is no
      // desktop-style always-visible moon button.
      if canSettle {
        Button {
          settle()
        } label: {
          Label(settleLabel, systemImage: "checkmark.circle")
        }
        .tint(ADEColor.accent)
      } else if canUnsettle {
        Button {
          onUnsettle(session)
        } label: {
          Label("Unsettle", systemImage: "arrow.uturn.backward.circle")
        }
        .tint(ADEColor.accent)
      }
      if snoozeAvailable {
        if isSnoozed {
          Button {
            onWake(session)
          } label: {
            Label("Wake", systemImage: "sun.max")
          }
          .tint(ADEColor.warning)
        } else {
          // The swipe is the fast path — one hour. Every other window is a
          // long-press away, so the swipe never opens a picker mid-gesture.
          Button {
            onSnooze(session, .oneHour)
          } label: {
            Label("Snooze 1h", systemImage: "moon.zzz")
          }
          .tint(ADEColor.info)
        }
      }
    }
    // Rows have no card, so the long-press lift needs a shape of its own.
    .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 12, style: .continuous))
    // Desktop's tree, in desktop's order (`SessionContextMenu.tsx`): identity
    // first, then lifecycle, then the places this session also appears, then —
    // fenced behind a divider and never before it — the deletes. Ordering is not
    // cosmetic here: a mis-tap right after the menu opens lands mid-list, which
    // is exactly where the deletes used to sit.
    .adeContextMenu {
      WorkSessionActionsMenuContent(row: self, includesSelect: true)
    }
    .overlay {
      if isLaneDeleting {
        HStack(spacing: 6) {
          ProgressView().controlSize(.small)
          Text("Updating lane…")
            .font(.caption.weight(.semibold))
        }
        .foregroundStyle(ADEColor.textSecondary)
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(ADEColor.pageBackground.opacity(0.94), in: Capsule())
      }
    }
    .disabled(isLaneDeleting)
    .accessibilityHint(isLaneDeleting ? "This lane is being deleted" : "")
  }

  fileprivate var shouldShowDeleteAction: Bool {
    isChatSession(session)
  }

  /// Stop-then-delete for a live CLI/shell row: desktop's "Stop & delete".
  fileprivate func canStopAndDeleteSession(status: String) -> Bool {
    deleteSessionAvailable && isStoppableRuntimeStatus(session, status: status)
  }

  /// Plain delete for a CLI/shell row that is already stopped. `work.delete
  /// Session` handles both, but the labels differ because the consequences do.
  fileprivate func canDeleteStoppedSession(status: String) -> Bool {
    deleteSessionAvailable && !isChat && !isStoppableRuntimeStatus(session, status: status)
  }

  fileprivate var settleLabel: String {
    settleDismissesPendingInput ? "Dismiss & settle" : "Settle"
  }

  fileprivate func settle() {
    if settleDismissesPendingInput {
      onDismissAndSettle(session)
    } else {
      onSettle(session)
    }
  }

  // MARK: - Menu sections
  //
  // Desktop's tree in desktop's order (`SessionContextMenu.tsx`), one native
  // `Section` per block so iOS draws the dividers:
  //   name · tag · lifecycle · hand off · agent · lane · copy · delete.
  // Every item calls the command the desktop item calls, and an item the
  // session type or the host cannot honour is hidden, not greyed.

  fileprivate var canRename: Bool {
    !CursorCloudNaming.ownsName(session.cursorCloudAgentId)
      && !CursorCloudNaming.ownsName(chatSummary?.cursorCloudAgentId)
  }

  /// Desktop shows "Set tag…" only on a running Claude chat: tag writes need a
  /// live Claude SDK runtime.
  fileprivate var canSetTag: Bool {
    tagAvailable && session.toolType == "claude-chat" && session.status == "running"
  }

  /// Section 1 — what the row is called: Rename, Generate ▸.
  @ViewBuilder
  fileprivate var nameMenuSection: some View {
    Section {
      if canRename {
        Button {
          onRename(session)
        } label: {
          Label("Rename", systemImage: "pencil")
        }
      }
      generateNamesMenu
    }
  }

  @ViewBuilder
  fileprivate var generateNamesMenu: some View {
    if isChat && generateNamesAvailable {
      let cloudOwned = !canRename
      ADEMenu {
        if !cloudOwned {
          Button {
            onGenerateNames(session, ["title"])
          } label: {
            Label("Chat title", systemImage: "textformat")
          }
        }
        Button {
          onGenerateNames(session, ["laneName"])
        } label: {
          Label("Lane name", systemImage: "arrow.triangle.branch")
        }
        Button {
          onGenerateNames(session, ["statusLine"])
        } label: {
          Label("Status line", systemImage: "text.alignleft")
        }
        Button {
          onGenerateNames(
            session,
            cloudOwned ? ["laneName", "statusLine"] : ["title", "laneName", "statusLine"]
          )
        } label: {
          Label(cloudOwned ? "Lane & status" : "All three", systemImage: "sparkles")
        }
      } label: {
        Label("Generate", systemImage: "sparkles")
      }
    }
  }

  /// Section 2 — how the row is filed: Pin, Set tag…, plus the phone-only
  /// Mute and Select (the one way into multi-select).
  @ViewBuilder
  fileprivate func fileMenuSection(includesSelect: Bool) -> some View {
    Section {
      Button {
        onPin(session)
      } label: {
        Label(session.pinned ? "Unpin" : "Pin", systemImage: session.pinned ? "pin.slash" : "pin")
      }
      if canSetTag {
        Button {
          onSetTag(session)
        } label: {
          Label("Set tag…", systemImage: "tag")
        }
      }
      if isChat {
        Button {
          PushNotificationService.shared.setMuted(!isMuted, sessionId: session.id)
        } label: {
          Label(isMuted ? "Unmute notifications" : "Mute notifications",
                systemImage: isMuted ? "bell" : "bell.slash")
        }
      }
      if includesSelect {
        Button {
          onLongPressSelect(session)
        } label: {
          Label("Select", systemImage: "checkmark.circle")
        }
      }
    }
  }

  /// Section 3 — everything that changes where the list files this row:
  /// settle (state), snooze/wake (visibility), stop (runtime). Durations use a
  /// native nested `Menu`. Keep it exhaustive: a row that reaches the end of
  /// this block with nothing rendered is a row the user cannot un-hide.
  @ViewBuilder
  fileprivate func lifecycleMenuSection(status: String) -> some View {
    let canStopRuntime = isStoppableRuntimeStatus(session, status: status)
    Section {
      if canSettle {
        Button {
          settle()
        } label: {
          Label(settleLabel, systemImage: "checkmark.circle")
        }
      } else if settleBlockedOnInput {
        // Disabled on purpose: it states the precondition instead of an item
        // that silently vanished.
        Button {} label: {
          Label("Resolve input to settle", systemImage: "exclamationmark.bubble")
        }
        .disabled(true)
      }
      if canUnsettle {
        Button {
          onUnsettle(session)
        } label: {
          Label("Unsettle", systemImage: "arrow.uturn.backward.circle")
        }
      }
      if canKeepActive {
        Button {
          onKeepActive(session)
        } label: {
          Label("Keep active", systemImage: "pin.circle")
        }
      }
      if snoozeAvailable {
        if isSnoozed {
          Button {
            onWake(session)
          } label: {
            Label("Wake now", systemImage: "sun.max")
          }
        } else {
          ADEMenu {
            ForEach(snoozeOptions, id: \.duration.id) { option in
              Button {
                onSnooze(session, option.duration)
              } label: {
                Label(option.duration.label, systemImage: option.duration.symbol)
              }
            }
          } label: {
            Label("Snooze", systemImage: "moon.zzz")
          }
        }
      }
      // Not destructive — the session and its transcript survive — so it sits
      // here and never next to the deletes.
      if canStopRuntime {
        Button {
          onStopRuntime(session)
        } label: {
          Label("Stop runtime", systemImage: "stop.fill")
        }
      }
    }
  }

  /// Section 4 — Hand off ▸ (`WorkSessionHandoffMenu`, kept with the hand-off
  /// sheets it opens).
  fileprivate var handoffMenuSection: some View {
    WorkSessionHandoffMenu(
      session: session,
      record: chatSummary?.crossMachineHandoff ?? session.crossMachineHandoff,
      isChat: isChat,
      localHandoffAvailable: localHandoffAvailable,
      crossMachineHandoffAvailable: crossMachineHandoffAvailable,
      crossMachineCancelAvailable: crossMachineCancelAvailable,
      crossMachineRetryAvailable: crossMachineRetryAvailable,
      autoHandoffAvailable: autoHandoffAvailable,
      autoHandoffRuleCount: autoHandoffRuleCount,
      onHandoff: onHandoff
    )
  }

  /// Section 5 — the agent itself: restart, promote / demote.
  @ViewBuilder
  fileprivate var agentMenuSection: some View {
    if isChat && (restartAvailable || canDemoteToPeer || canPromoteToSubagent) {
      Section {
        if restartAvailable {
          Button {
            onRestartAgent(session)
          } label: {
            Label("Restart agent session", systemImage: "arrow.clockwise")
          }
        }
        if canPromoteToSubagent {
          Button {
            onPromoteToSubagent(session)
          } label: {
            // A menu item's second Text is its subtitle: the reason.
            Text(workReportingMenuLabel(.reportBack, parentTitle: parentChatTitle))
            if reportBackBlockedByFreeModel {
              Text(workAdeFreeModelsReportBackBlockedLine)
            }
            Image(systemName: "arrow.up.backward.and.arrow.down.forward")
          }
          .disabled(reportBackBlockedByFreeModel)
        }
        if canDemoteToPeer {
          Button {
            onDemoteToPeer(session)
          } label: {
            Label(
              workReportingMenuLabel(.stopReports, parentTitle: parentChatTitle),
              systemImage: "arrow.down.forward.and.arrow.up.backward"
            )
          }
        }
      }
    }
  }

  /// Section 6 — the lane: Go to lane, Manage lane, the PR shortcut, and the
  /// `Lane ▸` submenu with the rest of the lane's own menu.
  @ViewBuilder
  fileprivate var laneMenuSection: some View {
    Section {
      Button {
        onGoToLane(session)
      } label: {
        Label("Go to lane", systemImage: "arrow.triangle.branch")
      }
      if let lane, let laneMenu {
        if laneMenu.restsOnCloud(lane) {
          if laneMenu.hasCloudComputer(lane) {
            Button {
              laneMenu.onManage(lane)
            } label: {
              Label("Manage computer", systemImage: "slider.horizontal.3")
            }
          }
        } else if laneMenu.manageAvailable {
          Button {
            laneMenu.onManage(lane)
          } label: {
            Label("Manage lane", systemImage: "slider.horizontal.3")
          }
        }
      }
      if let pullRequest {
        Button {
          onOpenPullRequest(session, pullRequest)
        } label: {
          Label("Open in PRs tab", systemImage: "arrow.triangle.pull")
        }
      }
      if let lane, let laneMenu {
        ADEMenu {
          WorkLaneContextMenuContent(lane: lane, actions: laneMenu)
        } label: {
          Label("Lane", systemImage: "square.stack.3d.up")
        }
      }
    }
  }

  /// Section 7 — Copy ▸.
  fileprivate var copyMenuSection: some View {
    Section {
      ADEMenu {
        Button {
          onCopyId(session)
        } label: {
          Label("Session ID", systemImage: "number")
        }
        Button {
          onCopyDeepLink(session)
        } label: {
          Label("Session deep link", systemImage: "link")
        }
      } label: {
        Label("Copy", systemImage: "doc.on.doc")
      }
    }
  }

  /// Destructive, last, and behind a divider — the whole point of the reorder.
  @ViewBuilder
  fileprivate func destructiveMenuSection(status: String) -> some View {
    if canStopAndDeleteSession(status: status) || shouldShowDeleteAction || canDeleteStoppedSession(status: status) {
      Section {
      if canStopAndDeleteSession(status: status) {
        Button(role: .destructive) {
          onDeleteSession(session)
        } label: {
          Label("Stop & delete", systemImage: "trash")
        }
      }
      if shouldShowDeleteAction {
        Button(role: .destructive) {
          onDelete(session)
        } label: {
          Label("Delete chat", systemImage: "trash")
        }
      }
      if canDeleteStoppedSession(status: status) {
        Button(role: .destructive) {
          onDeleteSession(session)
        } label: {
          Label("Delete session", systemImage: "trash")
        }
      }
      }
    }
  }
}

/// The session's actions, in desktop's order (`SessionContextMenu.tsx`):
/// identity, filing, lifecycle, hand off, agent, lane, copy, then the deletes
/// behind a divider. ONE list for every place a session offers its actions:
/// the Work list row's long-press menu and the open chat's ⋯ (phone header,
/// the Duo's rail, the iPad toolbar). Only the list offers Select, the way
/// into multi-select.
struct WorkSessionActionsMenuContent: View {
  /// Carries `isMuted` from whoever observes the mute state (the Work list,
  /// or the open chat), so this menu observes nothing itself.
  let row: WorkSessionListRow
  var includesSelect: Bool

  var body: some View {
    let status = normalizedWorkChatSessionStatus(session: row.session, summary: row.chatSummary)
    if let machineName = row.machineName {
      // Not an action: where the session runs, at the top of its menu.
      Section {
        Label("On \(machineName)", systemImage: "desktopcomputer")
          .accessibilityLabel("Runs on \(machineName)")
      }
    }
    row.nameMenuSection
    row.fileMenuSection(includesSelect: includesSelect)
    row.lifecycleMenuSection(status: status)
    row.handoffMenuSection
    row.agentMenuSection
    row.laneMenuSection
    row.copyMenuSection
    row.destructiveMenuSection(status: status)
  }
}

/// Builds the Work list's own, fully wired row for a session, so a chat opened
/// from the list offers exactly the list row's actions in its ⋯ (each routed
/// to the machine that owns the chat, as the row's are). Set by the Work root
/// on every chat it opens; nil elsewhere (a chat opened from the Hub, Lanes or
/// CTO), where the ⋯ falls back to the chat's own items.
struct WorkSessionActionsMenuProvider {
  let row: (TerminalSessionSummary) -> WorkSessionListRow
}

private struct WorkSessionActionsMenuProviderKey: EnvironmentKey {
  static let defaultValue: WorkSessionActionsMenuProvider? = nil
}

extension EnvironmentValues {
  var workSessionActionsMenu: WorkSessionActionsMenuProvider? {
    get { self[WorkSessionActionsMenuProviderKey.self] }
    set { self[WorkSessionActionsMenuProviderKey.self] = newValue }
  }

  /// The open chat's child chats as the Work list holds them (see
  /// `WorkChatChildRoster`). Set by the Work root on every chat it opens;
  /// empty elsewhere, where Chat Info lists what the transcript names.
  var workChatChildRoster: WorkChatChildRoster {
    get { self[WorkChatChildRosterKey.self] }
    set { self[WorkChatChildRosterKey.self] = newValue }
  }
}

private struct WorkChatChildRosterKey: EnvironmentKey {
  static let defaultValue = WorkChatChildRoster.empty
}

/// An OPEN shell drawer: caret header + rows. Drawers default collapsed
/// (`workIsNestedDrawerCollapsed`); a collapsed one renders as a
/// `WorkNestedDrawerMark` instead. Tapping the header collapses it.
/// Nested subagents have no drawer: they live in the parent's Chat Info.
struct WorkNestedSessionSection<Content: View>: View {
  let group: WorkShellDrawer
  let onCollapse: () -> Void
  let content: () -> Content

  init(
    group: WorkShellDrawer,
    onCollapse: @escaping () -> Void,
    @ViewBuilder content: @escaping () -> Content
  ) {
    self.group = group
    self.onCollapse = onCollapse
    self.content = content
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Button(action: onCollapse) {
        HStack(spacing: 5) {
          Image(systemName: "chevron.down")
            .font(.system(size: 8, weight: .bold))
            .foregroundStyle(ADEColor.textMuted)
            .frame(width: 9, alignment: .center)
          Image(systemName: "terminal")
            .font(.system(size: 9, weight: .medium))
            .foregroundStyle(ADEColor.textMuted)
          Text(group.label)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(ADEColor.textMuted)
            .textCase(.uppercase)
            .tracking(0.4)
          Spacer(minLength: 0)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(group.label)
      .accessibilityHint("Collapses nested sessions")
      .accessibilityValue("Expanded")

      VStack(spacing: 3) {
        content()
      }
    }
    .padding(.leading, 14)
    .overlay(alignment: .leading) {
      Rectangle()
        .fill(ADEColor.glassBorder.opacity(0.75))
        .frame(width: 1)
        .padding(.leading, 3)
    }
  }
}

/// A parent's COLLAPSED shell drawer, as one thin mark under the card: the
/// terminal icon, the count, and the one state worth seeing. Tapping it opens
/// the drawer. iOS's own: desktop lists attached shells in the chat's actions
/// pane instead of under the row.
struct WorkNestedDrawerMark: View {
  let group: WorkShellDrawer
  let onOpen: () -> Void

  var body: some View {
    HStack(spacing: 4) {
      Button(action: onOpen) {
        HStack(spacing: 4) {
          Image(systemName: "terminal")
            .font(.system(size: 9, weight: .medium))
          Text("\(group.children.count)")
            .font(.caption2.monospacedDigit())
          WorkNestedStatusGlyph(status: group.status)
        }
        .foregroundStyle(ADEColor.textMuted)
        .padding(.horizontal, 6)
        .frame(minHeight: 32)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(accessibilityLabel)
      .accessibilityHint("Expands nested sessions")
      Spacer(minLength: 0)
    }
    .padding(.leading, 8)
  }

  /// "Show N shells", plus the status word VoiceOver would otherwise lose.
  private var accessibilityLabel: String {
    let base = "Show \(group.label)"
    switch group.status {
    case .failed: return "\(base), Failed"
    case .needsYou: return "\(base), Needs you"
    case .running: return "\(base), Running"
    case .none: return base
    }
  }
}

/// The one state a nested mark shows beside its count: a red cross for
/// failed, an amber dot for needs you, a dashed ring for running.
struct WorkNestedStatusGlyph: View {
  let status: WorkNestedStatus

  var body: some View {
    switch status {
    case .failed:
      Image(systemName: "xmark")
        .font(.system(size: 8, weight: .bold))
        .foregroundStyle(ADEColor.danger)
    case .needsYou:
      Circle()
        .fill(ADEColor.warning)
        .frame(width: 6, height: 6)
    case .running:
      Image(systemName: "circle.dashed")
        .font(.system(size: 9, weight: .bold))
        .foregroundStyle(ADEColor.info)
    case .none:
      EmptyView()
    }
  }
}

/// A parent row's mark for its nested subagents: `person.2`, the count, and
/// the worst child state. Not a control of its own; the row's tap opens the
/// chat, and its Chat Info lists the children.
struct WorkNestedSubagentMarkLabel: View {
  let mark: WorkNestedSubagentMark

  var body: some View {
    HStack(spacing: 3) {
      Image(systemName: "person.2")
        .font(.system(size: 9, weight: .medium))
      Text("\(mark.count)")
        .font(.caption2.monospacedDigit())
      WorkNestedStatusGlyph(status: mark.status)
    }
    .foregroundStyle(ADEColor.textMuted)
    .fixedSize()
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(mark.accessibilityLabel)
  }
}

/// Provider mark: renders the branded asset for known families inside a tinted
/// rounded-card container so each mark reads as a logo, not a raw glyph.
struct WorkProviderLogo: View {
  let provider: String?
  let fallbackSymbol: String
  let tint: Color
  let size: CGFloat

  init(provider: String?, fallbackSymbol: String = "terminal.fill", tint: Color = ADEColor.textSecondary, size: CGFloat = 28) {
    self.provider = provider
    self.fallbackSymbol = fallbackSymbol
    self.tint = tint
    self.size = size
  }

  private var containerTint: Color {
    providerTint(provider) == ADEColor.accent && provider == nil ? tint : providerTint(provider)
  }

  var body: some View {
    if let assetName = providerAssetName(provider) {
      // `ADEProviderMark` draws a one-colour mark in the text colour, so it
      // shows on the light theme too.
      ADEProviderMark(assetName: assetName, size: size * 0.54)
        .frame(width: size, height: size)
        .background(
          containerTint.opacity(0.16),
          in: RoundedRectangle(cornerRadius: size * 0.3, style: .continuous)
        )
        .overlay(
          RoundedRectangle(cornerRadius: size * 0.3, style: .continuous)
            .stroke(containerTint.opacity(0.22), lineWidth: 0.5)
        )
    } else {
      Image(systemName: fallbackSymbol)
        .font(.system(size: size * 0.58, weight: .semibold))
        .foregroundStyle(tint)
        .frame(width: size, height: size)
        .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: size * 0.3, style: .continuous))
        .overlay(
          RoundedRectangle(cornerRadius: size * 0.3, style: .continuous)
            .stroke(tint.opacity(0.18), lineWidth: 0.5)
        )
    }
  }
}

/// The mark for Custom — ADE's own saved agent-plus-model setups. A port of
/// `CustomToolMark.tsx`: a gear with a wrench inside it, drawn rather than
/// imported so it lands on the same baseline as the provider marks beside it.
/// Used by the Custom rail entry and by a preset whose picture (`upload` /
/// `generated`) lives only on its own machine.
struct WorkCustomToolMark: View {
  /// The desktop mark's violet, `#a78bfa`.
  static let defaultColor = Color(red: 0.655, green: 0.545, blue: 0.980)

  var size: CGFloat = 18
  var color: Color = WorkCustomToolMark.defaultColor

  var body: some View {
    Canvas { context, canvasSize in
      let scale = min(canvasSize.width, canvasSize.height) / 24
      func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
        CGPoint(x: x * scale, y: y * scale)
      }

      // Gear ring — eight teeth, with the centre cut out (even-odd).
      var gear = Path()
      let teeth: [(CGFloat, CGFloat)] = [
        (21.09, 10.04), (23.30, 10.48), (23.30, 13.52), (21.09, 13.96),
        (19.81, 17.04), (21.06, 18.92), (18.92, 21.06), (17.04, 19.81),
        (13.96, 21.09), (13.52, 23.30), (10.48, 23.30), (10.04, 21.09),
        (6.96, 19.81), (5.08, 21.06), (2.94, 18.92), (4.19, 17.04),
        (2.91, 13.96), (0.70, 13.52), (0.70, 10.48), (2.91, 10.04),
        (4.19, 6.96), (2.94, 5.08), (5.08, 2.94), (6.96, 4.19),
        (10.04, 2.91), (10.48, 0.70), (13.52, 0.70), (13.96, 2.91),
        (17.04, 4.19), (18.92, 2.94), (21.06, 5.08), (19.81, 6.96),
      ]
      gear.move(to: point(teeth[0].0, teeth[0].1))
      for tooth in teeth.dropFirst() {
        gear.addLine(to: point(tooth.0, tooth.1))
      }
      gear.closeSubpath()
      gear.addEllipse(in: CGRect(x: 5.6 * scale, y: 5.6 * scale, width: 12.8 * scale, height: 12.8 * scale))
      context.fill(gear, with: .color(color), style: FillStyle(eoFill: true))

      // Wrench head — the long arc under the slot, then down into the slot and
      // back, so the head is one outline instead of a disc minus a rectangle.
      let headRadius: CGFloat = 3.2
      let halfChord: CGFloat = 1.1
      let headCenterY = 6.8 + sqrt(headRadius * headRadius - halfChord * halfChord)
      let headCenter = point(12, headCenterY)
      var head = Path()
      head.addArc(
        center: headCenter,
        radius: headRadius * scale,
        startAngle: Angle(radians: atan2(6.8 - headCenterY, 10.9 - 12)),
        endAngle: Angle(radians: atan2(6.8 - headCenterY, 13.1 - 12)),
        clockwise: true
      )
      head.addLine(to: point(13.1, 9.5))
      head.addLine(to: point(10.9, 9.5))
      head.closeSubpath()
      context.fill(head, with: .color(color))

      // Wrench handle — from the head down into the gear ring.
      var handle = Path()
      handle.addRoundedRect(
        in: CGRect(x: 10.75 * scale, y: 11.6 * scale, width: 2.5 * scale, height: 9.2 * scale),
        cornerSize: CGSize(width: 1.1 * scale, height: 1.1 * scale)
      )
      context.fill(handle, with: .color(color))
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }
}

/// A preset's mark, mirroring `HarnessLogo.tsx`: a provider's brand mark, or
/// the Custom mark in the preset's own accent. An `upload`/`generated` picture
/// never leaves its machine, so a remote surface draws the Custom mark for it
/// rather than a wrong company's logo.
struct WorkHarnessPresetMark: View {
  let logo: SyncMachineInventoryPresetLogo?
  let accentColor: String?
  var size: CGFloat = 22

  private var resolvedAccent: Color? {
    LaneColorPalette.color(forHex: accentColor)
  }

  var body: some View {
    let providerId = logo?.providerId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    Group {
      if logo?.kind == "provider", !providerId.isEmpty {
        WorkProviderBareLogo(
          provider: providerId,
          fallbackSymbol: providerIcon(providerId),
          tint: providerTint(providerId),
          size: size
        )
      } else {
        WorkCustomToolMark(size: size, color: resolvedAccent ?? WorkCustomToolMark.defaultColor)
      }
    }
    .frame(width: size, height: size)
    .overlay {
      if let resolvedAccent {
        Circle().stroke(resolvedAccent, lineWidth: 1.5)
      }
    }
  }
}


/// Borderless provider mark — same asset as WorkProviderLogo but without the
/// surrounding tinted square. Used inside the provider-tinted session card so
/// the logo reads as part of the card itself, not a separate badge.
struct WorkProviderBareLogo: View {
  let provider: String?
  let fallbackSymbol: String
  let tint: Color
  let size: CGFloat

  var body: some View {
    if let assetName = providerAssetName(provider) {
      ADEProviderMark(assetName: assetName, size: size)
    } else {
      // A provider with no bundled mark draws a symbol in its accent. Pi's
      // accent is near-black, which drew an invisible glyph on the dark page,
      // so a deep accent gives way to the text colour.
      Image(systemName: fallbackSymbol)
        .font(.system(size: size * 0.7, weight: .semibold))
        .foregroundStyle(ADEColor.isDeepChatAccent(tint) ? ADEColor.textPrimary : tint)
        .frame(width: size, height: size)
    }
  }
}

/// Most provider marks a row's handoff stack draws (desktop
/// `MAX_VISIBLE_MODEL_HANDOFF_LOGOS`).
let workMaxVisibleModelHandoffLogos = 4

/// The providers a chat ran on, in handoff order and ending with the one it
/// runs on now, the last `maxCount` of them. Consecutive repeats collapse to
/// one. Empty for a chat that never handed off; the row then draws its one
/// mark. Mirrors desktop `modelHandoffProviderSequence` (`SessionCard.tsx`),
/// comparing providers by family so `claude` and `claude-chat` are one.
func workModelHandoffProviderSequence(
  history: [AgentChatModelHandoffEntry]?,
  currentProvider: String?,
  maxCount: Int = workMaxVisibleModelHandoffLogos
) -> [String] {
  guard let history, let first = history.first else { return [] }
  func family(_ provider: String) -> String? {
    let trimmed = provider.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : providerFamilyKey(trimmed)
  }
  var providers: [String] = []
  func append(_ provider: String) {
    guard let key = family(provider), key != providers.last else { return }
    providers.append(key)
  }
  append(first.fromProvider)
  for handoff in history {
    append(handoff.toProvider)
  }
  if let currentProvider {
    append(currentProvider)
  }
  return Array(providers.suffix(max(1, maxCount)))
}

/// A handed-off chat's providers as one overlapped mark: the current provider
/// in full on the right, each earlier one a dimmed sliver to its left (T3
/// Code #44794, desktop `SessionProviderLogoStack`). The marks are line art, so
/// plain overlap turns them to mush and SwiftUI has no cheap cutout: each
/// earlier mark is clipped to its first few points instead. Flat, no
/// materials, cheap in a scrolling list.
struct WorkProviderLogoStack: View {
  /// Oldest first, current last; two or more.
  let providers: [String]
  /// The current provider's tint (its row tint).
  let tint: Color
  let size: CGFloat

  /// Each earlier mark shows this much, with a 1pt gap before the next.
  private var sliver: CGFloat { max(5, (size * 0.3).rounded()) }

  var body: some View {
    HStack(spacing: 1) {
      ForEach(Array(providers.dropLast().enumerated()), id: \.offset) { _, provider in
        WorkProviderBareLogo(
          provider: provider,
          fallbackSymbol: providerIcon(provider),
          tint: providerTint(provider),
          size: size
        )
        .frame(width: sliver, height: size, alignment: .leading)
        .clipped()
        .opacity(0.55)
      }
      if let current = providers.last {
        WorkProviderBareLogo(
          provider: current,
          fallbackSymbol: providerIcon(current),
          tint: tint,
          size: size
        )
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Model handoff history: \(providers.map(providerLabel).joined(separator: ", "))")
  }
}

/// Minimal PR status indicator shown to the right of the lane name in the Work
/// session list, where space is tight: a state-colored dot, the PR number, and
/// a short state label ("Open" / "Draft" / "Closed" / "Merged"). Mirrors the
/// Lanes tab `LanePrTagChip`, trimmed to fit the dense metadata row.
struct WorkLanePrIndicator: View {
  let tag: LanePrTag

  var body: some View {
    let tint = lanePullRequestTint(tag.state)
    HStack(spacing: 3) {
      Circle()
        .fill(tint)
        .frame(width: 6, height: 6)
      Text(verbatim: "#\(tag.githubPrNumber)")
        .font(.caption2.monospacedDigit().weight(.semibold))
      Text(lanePrStateLabel(tag.state))
        .font(.caption2.weight(.medium))
    }
    .foregroundStyle(tint)
    .lineLimit(1)
    .fixedSize()
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Pull request #\(tag.githubPrNumber), \(lanePrStateLabel(tag.state))")
  }
}

struct WorkTag: View {
  let text: String
  let icon: String
  let tint: Color

  var body: some View {
    Label(text, systemImage: icon)
      .font(.caption2.weight(.medium))
      .foregroundStyle(tint)
      .lineLimit(1)
      .fixedSize(horizontal: true, vertical: false)
      .padding(.horizontal, 8)
      .padding(.vertical, 5)
      .background(tint.opacity(0.10), in: Capsule(style: .continuous))
  }
}

// MARK: - Work header

/// Everything the Work header can do, bundled so the header stays a value with
/// no reference to `SyncService` (and therefore no reason to re-render on its
/// publishes).
struct WorkRootHeaderActions {
  var onBackToHub: () -> Void = {}
  var onNewChat: () -> Void = {}
  var onCancelSelection: () -> Void = {}
  var onOpenActivity: () -> Void = {}
  var onOpenLinear: () -> Void = {}
  var onOpenCursorCloud: () -> Void = {}
  var onOpenCloud: () -> Void = {}
  var onOpenGitHubIssues: () -> Void = {}
  var onOpenSettings: () -> Void = {}
}

/// The Work tab's header, one row:
///
///     [project / back] Work [ search ……………… (filter) ] [new chat] [⋯]
///
/// The project control keeps the hub-back behaviour of `ADEHubBackButton`.
/// Linear, Cursor Cloud, Settings and the Activity drawer live in the overflow
/// menu, whose icon carries the unread dot the bell used to.
struct WorkRootHeader: View {
  let projectIconDataUrl: String?
  @Binding var searchText: String
  @Binding var filterOpen: Bool
  /// Lane + status filters applied (search excluded — the field shows it).
  let activeFilterCount: Int
  /// New chat opens: the project's computer is live, or DAEX Cloud can take
  /// it (`WorkRootScreen.canStartNewChat`). A sleeping cloud computer still
  /// opens the page; its Send says what happens to that computer.
  let canStartChat: Bool
  let showsLinear: Bool
  let showsCursorCloud: Bool
  var showsGitHubIssues = false
  var showsCloud = false
  /// Non-nil while multi-select is on; the row becomes "N selected · Cancel".
  let selectionCount: Int?
  let actions: WorkRootHeaderActions
  /// New chat and ⋯ at the row's end. False on the Duo's outer display, where
  /// they are the edge bar's buttons instead.
  var showsTrailingActions = true

  private var titleCluster: some View {
    HStack(spacing: 6) {
      WorkHeaderProjectButton(iconDataUrl: projectIconDataUrl, action: actions.onBackToHub)
      Text("Work")
        .font(.system(size: 22, weight: .heavy, design: .rounded))
        .foregroundStyle(ADEColor.textPrimary)
        .lineLimit(1)
        .fixedSize()
        .accessibilityAddTraits(.isHeader)
    }
  }

  private var searchField: some View {
    WorkHeaderSearchField(
      searchText: $searchText,
      filterOpen: $filterOpen,
      activeFilterCount: activeFilterCount
    )
  }

  @ViewBuilder
  private var trailingActions: some View {
    if showsTrailingActions {
      Button(action: actions.onNewChat) {
        Image(systemName: "square.and.pencil")
          .font(.system(size: 18, weight: .medium))
          .foregroundStyle(canStartChat ? ADEColor.textPrimary : ADEColor.textMuted)
          .frame(width: 32, height: 44)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(!canStartChat)
      .accessibilityLabel("New chat")
      .accessibilityHint(canStartChat ? "Opens a new chat" : "Sign in to \(Brand.name) or reconnect to the machine to start a chat")
      WorkHeaderOverflowMenu(
        showsLinear: showsLinear,
        showsCursorCloud: showsCursorCloud,
        showsGitHubIssues: showsGitHubIssues,
        showsCloud: showsCloud,
        actions: actions
      )
    }
  }

  var body: some View {
    HStack(spacing: 8) {
      if let selectionCount {
        Text("\(selectionCount) selected")
          .font(.system(size: 22, weight: .heavy, design: .rounded))
          .foregroundStyle(ADEColor.textPrimary)
          .lineLimit(1)
          .accessibilityAddTraits(.isHeader)
        Spacer(minLength: 8)
        Button("Cancel", action: actions.onCancelSelection)
          .font(.body.weight(.semibold))
          .foregroundStyle(ADEColor.accent)
          .frame(minHeight: 44)
          .accessibilityLabel("Cancel selection")
      } else {
        // One row on every phone: project / back, title, search with the
        // filter chip inside it, then new chat and the overflow menu.
        titleCluster
        searchField
        trailingActions
      }
    }
    .padding(.horizontal, 16)
    .frame(minHeight: 56)
    .background {
      LinearGradient(
        colors: [
          ADEColor.pageBackground,
          ADEColor.pageBackground.opacity(0.98),
          ADEColor.pageBackground.opacity(0.88),
          ADEColor.pageBackground.opacity(0)
        ],
        startPoint: .top,
        endPoint: .bottom
      )
      .ignoresSafeArea(edges: .top)
      .allowsHitTesting(false)
    }
  }
}

/// Back-to-hub control: a small chevron and the project's icon, or the ADE mark
/// when the project has none. Same action as `ADEHubBackButton`, without the
/// capsule so it sits flat in the one-row header.
struct WorkHeaderProjectButton: View {
  let iconDataUrl: String?
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      HStack(spacing: 3) {
        Image(systemName: "chevron.left")
          .font(.system(size: 13, weight: .bold))
          .foregroundStyle(ADEColor.accent)
        if let icon = projectIconImage(from: iconDataUrl) {
          Image(uiImage: icon).projectIconStyle(size: 26, cornerRadius: 7)
        } else {
          Image("BrandMark")
            .resizable()
            .interpolation(.high)
            .aspectRatio(contentMode: .fit)
            .frame(width: 26, height: 26)
        }
      }
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Back to all projects")
    .accessibilityHint("Returns to the project hub.")
  }
}

/// Search that takes the header's remaining width, with the filter control as a
/// chip inside its trailing edge. The chip turns accent while the panel is open
/// or a lane/status filter is applied, and shows how many are applied.
struct WorkHeaderSearchField: View {
  @Binding var searchText: String
  @Binding var filterOpen: Bool
  let activeFilterCount: Int

  private var chipActive: Bool { filterOpen || activeFilterCount > 0 }

  var body: some View {
    HStack(spacing: 6) {
      Image(systemName: "magnifyingglass")
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(ADEColor.textMuted)
        .accessibilityHidden(true)
      TextField("Search", text: $searchText)
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .font(.subheadline)
        .submitLabel(.search)
        .accessibilityLabel("Search sessions, lanes, output")
      if !searchText.isEmpty {
        Button {
          searchText = ""
        } label: {
          Image(systemName: "xmark.circle.fill")
            .font(.system(size: 14, weight: .semibold))
            .foregroundStyle(ADEColor.textMuted)
            .frame(width: 24, height: 36)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Clear search")
      }
      Button {
        withAnimation(.snappy(duration: 0.2)) {
          filterOpen.toggle()
        }
      } label: {
        HStack(spacing: 3) {
          Image(systemName: "line.3.horizontal.decrease")
            .font(.system(size: 11, weight: .bold))
          if activeFilterCount > 0 {
            Text("\(activeFilterCount)")
              .font(.caption2.monospacedDigit().weight(.bold))
          }
        }
        .foregroundStyle(chipActive ? ADEColor.accent : ADEColor.textSecondary)
        .padding(.horizontal, 8)
        .frame(height: 24)
        .background(
          chipActive ? ADEColor.accent.opacity(0.14) : ADEColor.recessedBackground,
          in: Capsule(style: .continuous)
        )
        .frame(minWidth: 36, minHeight: 40)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Filters")
      .accessibilityValue(activeFilterCount > 0 ? "\(activeFilterCount) applied" : (filterOpen ? "Open" : "None"))
      .accessibilityHint(filterOpen ? "Hides the filter panel" : "Shows status, group and lane filters")
    }
    .padding(.leading, 10)
    .padding(.trailing, 4)
    .frame(minHeight: 40)
    .frame(maxWidth: .infinity)
    .background(ADEColor.composerBackground, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .stroke(ADEColor.glassBorder, lineWidth: 0.5)
    )
  }
}

/// The "⋯" menu: Activity, Linear, Cursor Cloud, Settings. A plain icon with a
/// warning dot while the Activity drawer has unread needs-you items — the same
/// `unreadCount` the bell used — so moving the bell in here loses no signal.
///
/// The only observer in the header, and of `ActivityDrawerModel` alone.
/// Activity as an edge-bar button, its unread count as the item's badge.
struct WorkActivityRailButton: View {
  @EnvironmentObject private var drawer: ActivityDrawerModel
  let action: () -> Void

  var body: some View {
    Button {
      ADEHaptics.light()
      action()
    } label: {
      Label("Activity", systemImage: drawer.unreadCount > 0 ? "bell.badge" : "bell")
    }
    .badge(drawer.unreadCount)
  }
}

/// Whether this display has a vertical edge bar beside a camera/clock column
/// (the Duo's closed outer display, held upright): a tall occlusion along the
/// trailing edge. Every other iPhone has none, or a short one at the top.
func workDisplayHasEdgeRail(_ proxy: GeometryProxy) -> Bool {
  guard !proxy.isLandscapeIgnoringKeyboard else { return false }
  // Upright, only that display reserves a column on the trailing side.
  if proxy.safeAreaInsets.trailing > 40 { return true }
  #if compiler(>=6.4) && !ADE_IOS_SDK_27_0
  guard #available(iOS 27.1, *) else { return false }
  return proxy.reservedRegions(kind: .occlusion, options: .includeInactive).contains { region in
    let frame = region.frame
    // A real column, not a sliver: an iPhone with Camera Control reports
    // that button as a tall, thin occlusion on the same side.
    return frame.width >= 30 && frame.height > frame.width * 2 && frame.minX > proxy.size.width / 2
  }
  #else
  return false
  #endif
}

/// The Duo's outer display in either orientation: upright its rail is
/// `workDisplayHasEdgeRail`; held sideways the camera column reserves the
/// trailing side only, while every other iPhone held sideways reserves both
/// sides alike.
func workDisplayHasSideRail(_ proxy: GeometryProxy) -> Bool {
  if workDisplayHasEdgeRail(proxy) { return true }
  guard proxy.isLandscapeIgnoringKeyboard else { return false }
  return proxy.safeAreaInsets.trailing - proxy.safeAreaInsets.leading > 30
}

struct WorkHeaderOverflowMenu: View {
  @EnvironmentObject private var drawer: ActivityDrawerModel
  let showsLinear: Bool
  let showsCursorCloud: Bool
  var showsGitHubIssues = false
  /// the provider is set up on the account and this machine can run the page.
  var showsCloud = false
  let actions: WorkRootHeaderActions
  /// In a system toolbar: a plain symbol label (with the unread count as the
  /// item's badge), which the toolbar styles and lays out itself.
  var toolbarLabel = false
  /// The Duo's sessions column: List or Board, as the menu's first section.
  var viewMode: Binding<DuoWorkViewMode>? = nil

  private var unread: Int { drawer.unreadCount }

  var body: some View {
    if toolbarLabel {
      menu
    } else {
      menu.buttonStyle(.plain)
    }
  }

  private var menu: some View {
    ADEMenu {
      if let viewMode {
        Section("View") {
          Picker("View", selection: viewMode) {
            ForEach(DuoWorkViewMode.allCases) { mode in
              Label(mode.title, systemImage: mode.symbolName).tag(mode)
            }
          }
          .pickerStyle(.inline)
        }
      }
      Button {
        ADEHaptics.light()
        actions.onOpenActivity()
      } label: {
        Label(
          unread > 0 ? "Activity · \(unread) need\(unread == 1 ? "s" : "") you" : "Activity",
          systemImage: unread > 0 ? "bell.badge" : "bell"
        )
      }
      if showsLinear {
        Button {
          ADEHaptics.light()
          actions.onOpenLinear()
        } label: {
          Label { Text("Linear") } icon: { Image("LinearLogo") }
        }
      }
      if showsGitHubIssues {
        Button {
          ADEHaptics.light()
          actions.onOpenGitHubIssues()
        } label: {
          Label { Text("GitHub Issues") } icon: { Image("ProviderGitHub") }
        }
      }
      if showsCursorCloud {
        Button {
          ADEHaptics.light()
          actions.onOpenCursorCloud()
        } label: {
          Label { Text("Cursor Cloud") } icon: { Image("CursorCloudLogo") }
        }
      }
      if showsCloud {
        Button {
          ADEHaptics.light()
          actions.onOpenCloud()
        } label: {
          Label("\(Brand.cloudName)", systemImage: "cloud")
        }
      }
      Divider()
      Button(action: actions.onOpenSettings) {
        Label("Settings", systemImage: "gearshape")
      }
    } label: {
      if toolbarLabel {
        Label("More", systemImage: unread > 0 ? "ellipsis.circle.fill" : "ellipsis")
      } else {
        phoneLabel
      }
    }
    .animation(.snappy(duration: 0.2), value: unread > 0)
    .accessibilityLabel(unread > 0 ? "More, \(unread) activity \(unread == 1 ? "item needs" : "items need") you" : "More")
    // Only the entries this menu shows: ADE Cloud is named only for an account that has it.
    .accessibilityHint(showsCloud ? "Activity, Linear, GitHub Issues, Cursor Cloud, \(Brand.cloudName) and Settings" : "Activity, Linear, GitHub Issues, Cursor Cloud and Settings")
  }

  private var phoneLabel: some View {
    Image(systemName: "ellipsis")
      .font(.system(size: 18, weight: .semibold))
      .foregroundStyle(ADEColor.textPrimary)
      .frame(width: 32, height: 44)
      .overlay(alignment: .topTrailing) {
        if unread > 0 {
          Circle()
            .fill(ADEColor.warning)
            .frame(width: 8, height: 8)
            .overlay(Circle().stroke(ADEColor.pageBackground, lineWidth: 1.5))
            .offset(x: -2, y: 10)
            .transition(.scale.combined(with: .opacity))
        }
      }
      .contentShape(Rectangle())
  }
}

/// Desktop's filter panel (`WorkFilterPanel.tsx`) as one native menu, for the
/// Duo's sessions toolbar: "View" groups and never hides a chat; "Show only"
/// does. Same bindings as the phone's floating panel, so the two can never
/// disagree about what is filtered.
struct WorkFilterMenu: View {
  @Binding var organization: WorkSessionOrganization
  @Binding var foldBusyLanes: Bool
  @Binding var selectedStatus: WorkSessionStatusFilter
  @Binding var selectedLaneId: String
  @Binding var machineFilter: String
  let machineOptions: [WorkMachineFilterOption]
  let lanes: [LaneSummary]
  let activeFilterCount: Int
  let onClear: () -> Void

  private var selectedMachines: Set<String> {
    workNormalizeMachineFilter(workParseMachineFilter(machineFilter), options: machineOptions)
  }

  var body: some View {
    ADEMenu {
      Section("Group by") {
        Picker("Group by", selection: $organization.animation(.snappy(duration: 0.18))) {
          ForEach(WorkSessionOrganization.allCases) { option in
            Text(option.title).tag(option)
          }
        }
        .pickerStyle(.inline)
        if organization == .byLane {
          Toggle("Fold busy lanes", isOn: $foldBusyLanes.animation(.snappy(duration: 0.18)))
        }
      }
      Section("Show only") {
        Picker(selection: $selectedStatus.animation(.snappy(duration: 0.18))) {
          ForEach(WorkSessionStatusFilter.allCases) { status in
            Text(status == .all ? "Any status" : status.title).tag(status)
          }
        } label: {
          Label("Status", systemImage: "circle.dashed")
        }
        .pickerStyle(.menu)
        if machineOptions.count > 1 || !selectedMachines.isEmpty {
          ADEMenu {
            ForEach(machineOptions) { machine in
              Toggle(
                machine.isLive ? machine.name : "\(machine.name) (offline)",
                isOn: Binding(
                  get: { selectedMachines.contains(machine.id) },
                  set: { on in
                    var next = selectedMachines
                    if on { next.insert(machine.id) } else { next.remove(machine.id) }
                    withAnimation(.snappy(duration: 0.18)) { machineFilter = workSerializeMachineFilter(next) }
                  }
                )
              )
            }
            if !selectedMachines.isEmpty {
              Divider()
              Button("Show all computers") {
                withAnimation(.snappy(duration: 0.18)) { machineFilter = "" }
              }
            }
          } label: {
            Label("Machine", systemImage: "desktopcomputer")
          }
        }
        Picker(selection: $selectedLaneId) {
          Text("All lanes").tag("all")
          ForEach(lanes) { lane in
            Text(laneMenuTitle(lane)).tag(lane.id)
          }
        } label: {
          Label("Lane", systemImage: "arrow.triangle.branch")
        }
        .pickerStyle(.menu)
      }
      if activeFilterCount > 0 {
        Button("Clear filters", systemImage: "xmark.circle") {
          withAnimation(.snappy(duration: 0.18)) { onClear() }
        }
      }
    } label: {
      Label(
        activeFilterCount > 0 ? "Filters, \(activeFilterCount) on" : "Filters",
        systemImage: activeFilterCount > 0
          ? "line.3.horizontal.decrease.circle.fill"
          : "line.3.horizontal.decrease"
      )
    }
    .accessibilityIdentifier("Duo.Work.FilterMenu")
  }

  /// Two machines' lanes can share a name ("main"), so a lane from another
  /// machine names it in the menu entry.
  private func laneMenuTitle(_ lane: LaneSummary) -> String {
    guard let machine = workRemoteLaneMachineName(lane.id, options: machineOptions) else { return lane.name }
    return "\(lane.name) — \(machine)"
  }
}

/// A lane's rolled-up status as one dot in the board column's accent — the same
/// accents as the status chips (`statusFilterTint`) and the desktop board.
struct WorkLaneFocusDot: View {
  let status: WorkLaneFocusStatus

  var body: some View {
    ADEKitDot(color: color)
  }

  private var color: Color {
    switch status {
    case .needsYou: return ADEColor.warning
    case .working: return ADEColor.info
    case .waiting: return ADEColor.textMuted
    case .done: return ADEColor.success
    }
  }
}
