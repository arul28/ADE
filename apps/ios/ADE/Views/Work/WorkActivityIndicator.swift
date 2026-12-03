import SwiftUI

/// A live one-line pill that surfaces what the agent is doing right now
/// ("Running bash: ls -la", "Editing src/foo.ts", "Thinking…") by scanning
/// the tail of the transcript for the most recent actionable event.
///
/// Ports desktop `deriveLatestActivity` behaviour (see
/// apps/desktop/src/renderer/components/chat/AgentChatMessageList.tsx:2500)
/// against the existing `WorkChatEvent` shapes. Does not add new envelope
/// payloads. Respects Reduce Motion by falling back to the static DAEX "æ" mark.
struct WorkActivityIndicator: View {
  let transcript: [WorkChatEnvelope]
  /// Derived by the thread engine off the main actor. When present the view
  /// skips its own transcript scan.
  var precomputedPresentation: Presentation? = nil
  let isStreaming: Bool
  var toolCount: Int = 0
  var onOpenActivity: (() -> Void)? = nil

  /// Anchors the elapsed label to when the streaming turn began. Held in
  /// `@State` so it survives transcript re-renders; only re-derived when the
  /// transcript actually changes (via `onAppear` / `onChange`), never per-frame.
  ///
  /// The seconds counter itself is computed from a `TimelineView(.periodic)`
  /// clock rather than a stored `Timer.publish().autoconnect()`. The latter is
  /// recreated on every struct re-init (which, while streaming, can happen
  /// faster than once a second), and `.onReceive` re-subscribes to the fresh
  /// publisher each time — resetting its interval so the tick may never fire.
  /// `TimelineView` is immune to that, auto-pauses off-screen, and writes no
  /// per-tick `@State` so it can't trigger a transcript re-render storm.
  @State private var turnStart: Date?

  @ViewBuilder
  var body: some View {
    if isStreaming, let presentation = precomputedPresentation ?? Self.derivePresentation(from: transcript) {

      // Re-rendering only this leaf view once a second; the elapsed value is a
      // pure function of `context.date`, so no @State is mutated on tick.
      TimelineView(.periodic(from: .now, by: 1)) { context in
        let elapsed = elapsedSeconds(at: context.date)

        let statusContent = ViewThatFits(in: .horizontal) {
          HStack(spacing: 8) {
            activityLabel(presentation: presentation, elapsed: elapsed)
            if let detail = presentation.detail {
              Text(detail)
                .font(.caption2.monospaced())
                .foregroundStyle(ADEColor.textMuted)
                .lineLimit(1)
                .truncationMode(.middle)
            }
          }
          activityLabel(presentation: presentation, elapsed: elapsed)
        }
        let row = HStack(spacing: 8) {
          DaexActivityGlyphView(kind: presentation.kind, tint: presentation.tint, height: 15)
          statusContent
          Spacer(minLength: 0)
          if toolCount > 0 {
            Image(systemName: "chevron.up.chevron.down")
              .font(.caption2.weight(.semibold))
              .foregroundStyle(ADEColor.textMuted)
              .frame(width: 24, height: 24)
          }
        }
        Group {
          if let onOpenActivity, toolCount > 0 {
            Button(action: onOpenActivity) { row }
              .buttonStyle(.plain)
              .contentShape(Rectangle())
              .accessibilityHint("Opens activity details.")
          } else {
            row
          }
        }
        // Tight: this is the last row of a live turn and sits right on top of
        // the chips/composer band, so any padding here reads as a dead gap.
        .padding(.horizontal, 12)
        .padding(.vertical, 2)
        .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(activityAccessibilityLabel(presentation: presentation, elapsed: elapsed))
      }
      .onAppear { syncTurnStart() }
      .onChange(of: transcript.count) { _, _ in syncTurnStart() }
    }
  }

  /// Whole seconds elapsed since the anchored turn start. Clamped at 0 so a
  /// future-dated anchor (host clock skew) can't render a negative counter.
  private func elapsedSeconds(at now: Date) -> Int {
    guard let turnStart else { return 0 }
    return max(0, Int(now.timeIntervalSince(turnStart)))
  }

  @ViewBuilder
  private func activityLabel(presentation: Presentation, elapsed: Int) -> some View {
    HStack(spacing: 6) {
      Text(presentation.label)
        .lineLimit(1)
        .truncationMode(.tail)
      Text("·")
        .foregroundStyle(ADEColor.textMuted)
      Text(Self.formatElapsedSeconds(elapsed))
        .monospacedDigit()
        .layoutPriority(1)
    }
    .font(.caption.weight(.semibold))
    .foregroundStyle(presentation.tint)
    .tracking(0.2)
  }

  private func activityAccessibilityLabel(presentation: Presentation, elapsed: Int) -> String {
    var parts = [presentation.accessibilityLabel, "Working for \(Self.formatElapsedSeconds(elapsed))"]
    if toolCount > 0 { parts.append("\(toolCount) actions") }
    return parts.joined(separator: ". ")
  }

  static func formatElapsedSeconds(_ totalSeconds: Int) -> String {
    let safe = max(0, totalSeconds)
    if safe < 60 { return "\(safe)s" }
    return String(format: "%dm %02ds", safe / 60, safe % 60)
  }

  /// Anchor the elapsed clock to the most recent active-turn start. Falls back
  /// to the latest envelope timestamp so the counter still advances even when a
  /// discrete `status: started` boundary wasn't emitted.
  private func syncTurnStart() {
    let anchor = Self.activeTurnStartTimestamp(from: transcript)
    guard let anchor, let date = workActivityTimestamp(anchor) else {
      if turnStart == nil {
        turnStart = Date()
      }
      return
    }
    if turnStart == nil || abs(date.timeIntervalSince(turnStart ?? date)) > 1.5 {
      turnStart = date
    }
  }

  /// Timestamp of the active turn's start boundary. Follow-up steers are user
  /// messages too, but they must not reset this anchor — doing so made a
  /// four-hour stalled turn appear to have started seconds ago after a nudge.
  static func activeTurnStartTimestamp(from transcript: [WorkChatEnvelope]) -> String? {
    let ordered = sortedWorkChatEnvelopes(transcript)
    let endedTurnIds = Set(ordered.compactMap(Self.endedTurnId(from:)))

    if let activeBoundary = ordered.reversed().first(where: { envelope in
      guard case .status(let turnStatus, _, let turnId) = envelope.event,
            Self.isActiveStatus(turnStatus)
      else {
        return false
      }
      guard let turnId = normalizedActivityTurnId(turnId) else { return true }
      return !endedTurnIds.contains(turnId)
    }) {
      return activeBoundary.timestamp
    }

    let lastTerminalIndex = ordered.lastIndex(where: { envelope in
      switch envelope.event {
      case .done:
        return true
      case .status(let turnStatus, _, _):
        return Self.isTerminalStatus(turnStatus)
      default:
        return false
      }
    })
    let activeStartIndex = lastTerminalIndex.map { ordered.index(after: $0) } ?? ordered.startIndex
    if activeStartIndex < ordered.endIndex,
       let primaryMessage = ordered[activeStartIndex...].first(where: { envelope in
         if case .userMessage = envelope.event { return true }
         return false
       }) {
      return primaryMessage.timestamp
    }

    return ordered.last?.timestamp
  }

  struct Presentation: Equatable {
    let label: String
    let detail: String?
    let tint: Color
    let kind: DaexActivityKind

    init(label: String, detail: String?, tint: Color, kind: DaexActivityKind = .working) {
      self.label = label
      self.detail = detail
      self.tint = tint
      self.kind = kind
    }

    var accessibilityLabel: String {
      detail.map { "\(label): \($0)" } ?? label
    }
  }

  /// Walks the transcript tail looking for the most recent running/active
  /// event. Command > running tool call > file change > named activity >
  /// subagent progress > fall back to "Working".
  static func derivePresentation(from transcript: [WorkChatEnvelope]) -> Presentation? {
    let workingFallback = Presentation(label: "Working", detail: nil, tint: ADEColor.accent, kind: .working)
    let endedTurnIds = Set(transcript.compactMap(Self.endedTurnId(from:)))

    for envelope in sortedWorkChatEnvelopes(transcript).reversed() {
      switch envelope.event {
      case .done:
        return nil

      case .userMessageResolution, .userMessageReaction, .ctoLearned, .assistantMessageReaction:
        continue

      case .userMessage:
        return workingFallback

      case .assistantText(_, let turnId, _):
        if let turnId, endedTurnIds.contains(turnId) { continue }
        return workingFallback

      case .command(let command, _, _, let status, _, _, _, let turnId):
        if let turnId, endedTurnIds.contains(turnId) { continue }
        if status == .running {
          return Presentation(
            label: "Running command",
            detail: summarizeCommand(command),
            tint: ADEColor.accent,
            kind: .command
          )
        }

      case .toolCall(let tool, let argsText, _, _, let turnId):
        if let turnId, endedTurnIds.contains(turnId) { continue }
        let activity = workToolActivityPresentation(tool: tool, argsText: argsText)
        return Presentation(
          label: activity.label,
          detail: activity.detail,
          tint: ADEColor.accent,
          kind: Self.activityKind(forTool: tool)
        )

      case .toolResult(let tool, _, _, _, let turnId, let status, _, _):
        if let turnId, endedTurnIds.contains(turnId) { continue }
        if status == .running {
          let activity = workToolActivityPresentation(tool: tool, argsText: nil)
          return Presentation(
            label: activity.label,
            detail: activity.detail,
            tint: ADEColor.accent,
            kind: Self.activityKind(forTool: tool)
          )
        }

      case .fileChange(let path, _, let kind, let status, _, let turnId):
        if let turnId, endedTurnIds.contains(turnId) { continue }
        if status == .running {
          return Presentation(
            label: fileChangeLabel(kind: kind),
            detail: truncatedPath(path),
            tint: ADEColor.accent,
            kind: .editing
          )
        }

      case .activity(let kind, let detail, let turnId):
        if let turnId, endedTurnIds.contains(turnId) { continue }
        let label = humanizeActivityKind(kind)
        return Presentation(
          label: label.isEmpty ? "Working" : label,
          detail: detail?.isEmpty == false ? detail : nil,
          tint: ADEColor.accent,
          kind: Self.activityKind(forActivity: kind)
        )

      case .webSearch(let query, _, _, _, let status, _, let turnId):
        if let turnId, endedTurnIds.contains(turnId) { continue }
        if status == .running {
          return Presentation(
            label: "Searching",
            detail: query,
            tint: ADEColor.accent,
            kind: .webSearching
          )
        }

      case .subagentStarted(_, _, _, _, let description, _, let label, _, _, let turnId):
        if let turnId, endedTurnIds.contains(turnId) { continue }
        return Presentation(
          label: "Agent",
          detail: label?.isEmpty == false ? label : description,
          tint: ADEColor.accent,
          kind: .subagent
        )

      case .subagentProgress(_, _, _, _, _, let summary, let toolName, let label, _, _, let turnId):
        if let turnId, endedTurnIds.contains(turnId) { continue }
        return Presentation(
          label: toolName.map { "Agent · \($0)" } ?? "Agent",
          detail: summary.isEmpty ? label : summary,
          tint: ADEColor.accent,
          kind: .subagent
        )

      case .status(let turnStatus, let message, _):
        if Self.isTerminalStatus(turnStatus) {
          return nil
        }
        if Self.isActiveStatus(turnStatus) {
          return workingFallback
        }
        if let message, !message.isEmpty {
          return Presentation(
            label: humanizeActivityKind(turnStatus),
            detail: message,
            tint: ADEColor.accent,
            kind: Self.activityKind(forActivity: turnStatus)
          )
        }

      case .reasoning:
        return Presentation(label: "Thinking", detail: nil, tint: ADEColor.accent, kind: .thinking)

      case .plan, .planProposal, .taskListUpdate, .planText, .sources,
           .todoUpdate, .approvalRequest, .structuredQuestion, .toolUseSummary,
           .systemNotice, .error, .promptSuggestion, .contextCompact,
           .autoApprovalReview, .pendingInputResolved, .subagentResult,
           .codexState, .turnDiagnostics, .codexTurnStalled, .codexTurnRecovery,
           .scheduledWorkUpdate, .transcriptRetraction,
           .completionReport, .tokens, .claudeGoalUpdated,
           .claudeGoalCleared, .chatGoalUpdated, .chatGoalCleared,
           .adeCard, .queueReordered, .unknown:
        // `ade_card` describes work someone else is doing (CI, an artifact
        // pull); it is not this turn's activity, so it never drives the
        // composer indicator.
        continue
      }
    }

    return workingFallback
  }

  private static func endedTurnId(from envelope: WorkChatEnvelope) -> String? {
    switch envelope.event {
    case .done(_, _, _, let turnId, _, _, _):
      return normalizedActivityTurnId(turnId)
    case .status(let turnStatus, _, let turnId) where isTerminalStatus(turnStatus):
      return normalizedActivityTurnId(turnId)
    default:
      return nil
    }
  }

  private static func normalizedActivityTurnId(_ turnId: String?) -> String? {
    let key = turnId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return key.isEmpty ? nil : key
  }

  private static func isActiveStatus(_ status: String) -> Bool {
    switch status.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "started", "active", "running", "inprogress", "in_progress", "in-progress":
      return true
    default:
      return false
    }
  }

  private static func isTerminalStatus(_ status: String) -> Bool {
    switch status.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "completed", "failed", "interrupted", "cancelled", "canceled", "ended":
      return true
    default:
      return false
    }
  }

  private static func fileChangeLabel(kind: String) -> String {
    switch kind.lowercased() {
    case "create", "add": return "Creating"
    case "delete", "remove": return "Deleting"
    case "rename": return "Renaming"
    case "update", "modify", "edit": return "Editing"
    default: return "Editing"
    }
  }

  private static func humanizeActivityKind(_ kind: String) -> String {
    let cleaned = kind.replacingOccurrences(of: "_", with: " ")
    return cleaned.prefix(1).uppercased() + cleaned.dropFirst()
  }

  private static func truncatedPath(_ path: String) -> String {
    let parts = path.split(separator: "/")
    guard parts.count > 2 else { return path }
    return ".../" + parts.suffix(2).joined(separator: "/")
  }

  private static func summarizeCommand(_ command: String) -> String {
    let trimmed = workRedactCommandLine(command).trimmingCharacters(in: .whitespacesAndNewlines)
    let firstLine = trimmed.split(separator: "\n").first.map(String.init) ?? trimmed
    if firstLine.count <= 72 { return firstLine }
    return String(firstLine.prefix(69)) + "…"
  }

  static func activityKind(forActivity raw: String) -> DaexActivityKind {
    switch raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
    case "thinking", "reasoning":
      return .thinking
    case "searching":
      return .searching
    case "web_searching", "web_search", "browsing":
      return .webSearching
    case "editing_file", "editing", "writing":
      return .editing
    case "running_command", "command":
      return .command
    case "reading":
      return .reading
    case "spawning_agent", "subagent", "delegating":
      return .subagent
    case "compacting":
      return .compacting
    case "retrying":
      return .retrying
    default:
      return .working
    }
  }

  static func activityKind(forTool tool: String) -> DaexActivityKind {
    let normalized = tool.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let tokens = normalized.split { !$0.isLetter && !$0.isNumber }.map(String.init)
    if tokens.contains(where: { ["agent", "task", "subagent", "delegate"].contains($0) })
      || normalized.contains("spawn_agent")
      || normalized.contains("spawnagent")
      || normalized.contains("spawn_chat")
      || normalized.contains("spawn_worker")
      || normalized.contains("invoke_subagent")
    {
      return .subagent
    }
    if normalized.contains("web") || normalized.contains("browser") || normalized.contains("fetch_url") || normalized.contains("read_url") {
      return .webSearching
    }
    if normalized == "create"
      || normalized.contains("write")
      || normalized.contains("edit")
      || normalized.contains("patch")
      || normalized.contains("apply_diff")
      || normalized.contains("replace_file")
      || normalized.contains("search_replace")
    {
      return .editing
    }
    if normalized.contains("grep") || normalized.contains("glob") || normalized.contains("search") || normalized.contains("find") || normalized.contains("list_") {
      return .searching
    }
    if normalized.contains("bash") || normalized.contains("shell") || normalized.contains("command") || normalized.contains("exec") {
      return .command
    }
    if normalized.contains("read") || normalized.contains("view_file") {
      return .reading
    }
    return .working
  }
}

/// Semantic Tier 2 DAEX æ-morph activity states — mirrors desktop `DaexActivityKind`
/// in `apps/desktop/src/renderer/components/ui/daexActivityGlyph.ts`.
enum DaexActivityKind: String, Equatable, CaseIterable, Sendable {
  case working
  case thinking
  case searching
  case editing
  case compacting
  case command
  case reading
  case webSearching = "web_searching"
  case retrying
  case subagent
}

/// Native SwiftUI renderer for DAEX's 20 fps æ-morph activity glyphs.
///
/// Mirrors desktop's `ActivityGlyph` (32:24 aspect, 4 s loop quantized to 20 fps)
/// using a Metal-backed `Canvas` inside `TimelineView(.periodic)` so it never
/// ticks at 120 Hz ProMotion, mutates zero `@State` per frame, and rests on the
/// crisp static DAEX "æ" mark when backgrounded or under Reduce Motion.
struct DaexActivityGlyphView: View {
  let kind: DaexActivityKind
  var tint: Color = ADEColor.accent
  var height: CGFloat = 15

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.scenePhase) private var scenePhase

  private var width: CGFloat { height * (32.0 / 24.0) }

  private static let beatEpoch = Date(timeIntervalSinceReferenceDate: 0)

  var body: some View {
    if reduceMotion || scenePhase != .active {
      glyphCanvas(at: 0)
        .frame(width: width, height: height)
        .accessibilityHidden(true)
    } else {
      TimelineView(.periodic(from: Self.beatEpoch, by: 1.0 / 20.0)) { context in
        let seconds = context.date.timeIntervalSinceReferenceDate
        let phase = (seconds.truncatingRemainder(dividingBy: 4.0) + 4.0)
          .truncatingRemainder(dividingBy: 4.0) / 4.0
        glyphCanvas(at: phase)
      }
      .frame(width: width, height: height)
      .accessibilityHidden(true)
    }
  }

  private func glyphCanvas(at phase: Double) -> some View {
    Canvas(rendersAsynchronously: false) { context, size in
      DaexActivityGlyphGeometry.draw(
        kind: kind,
        phase: phase,
        in: &context,
        size: size,
        tint: tint
      )
    }
  }
}

/// Pure parametric geometry matching `daexActivityGlyph.ts`. Computed once per
/// process and cached statically so each 20 fps tick does only cheap vector math.
private enum DaexActivityGlyphGeometry {
  typealias Pt = (x: Double, y: Double)
  typealias Cubic = (Double, Double, Double, Double, Double, Double, Double, Double)

  private static let sampleCount = 36

  private static let aePoints: [Pt] = sampleBeziers([
    (-0.92, -0.34, -0.78, -0.82, -0.16, -0.80, -0.02, -0.18),
    (-0.02, -0.18, 0.06, 0.22, -0.54, 0.86, -1.00, 0.54),
    (-1.00, 0.54, -1.26, 0.30, -1.12, -0.14, -0.32, -0.06),
    (-0.32, -0.06, 0.22, -0.02, 0.90, -0.04, 1.02, -0.18),
    (1.02, -0.18, 1.16, -0.58, 0.62, -0.86, 0.16, -0.44),
    (0.16, -0.44, -0.12, -0.16, -0.12, 0.34, 0.22, 0.64),
    (0.22, 0.64, 0.50, 0.86, 0.88, 0.72, 1.02, 0.36),
  ])

  private static let botHeadPoints: [Pt] = sampleBeziers([
    (0.00, -0.76, 0.00, -0.64, 0.00, -0.50, 0.00, -0.40),
    (0.00, -0.40, 0.42, -0.40, 0.74, -0.40, 0.74, -0.10),
    (0.74, -0.10, 0.74, 0.20, 0.74, 0.44, 0.74, 0.52),
    (0.74, 0.52, 0.74, 0.78, 0.46, 0.78, 0.00, 0.78),
    (0.00, 0.78, -0.46, 0.78, -0.74, 0.78, -0.74, 0.52),
    (-0.74, 0.52, -0.74, 0.44, -0.74, 0.20, -0.74, -0.10),
    (-0.74, -0.10, -0.74, -0.40, -0.42, -0.40, 0.00, -0.40),
  ])

  private static let openBookPoints: [Pt] = sampleBeziers([
    (-0.92, 0.46, -0.92, 0.00, -0.92, -0.34, -0.92, -0.46),
    (-0.92, -0.46, -0.52, -0.56, -0.18, -0.44, 0.00, -0.22),
    (0.00, -0.22, 0.18, -0.44, 0.52, -0.56, 0.92, -0.46),
    (0.92, -0.46, 0.92, 0.00, 0.92, 0.34, 0.92, 0.46),
    (0.92, 0.46, 0.50, 0.36, 0.18, 0.46, 0.00, 0.64),
    (0.00, 0.64, -0.18, 0.46, -0.50, 0.36, -0.92, 0.46),
  ])

  private static let targets: [DaexActivityKind: [Pt]] = {
    var map: [DaexActivityKind: [Pt]] = [:]
    for kind in DaexActivityKind.allCases {
      map[kind] = buildTarget(kind)
    }
    return map
  }()

  private static func sampleBeziers(_ segments: [Cubic]) -> [Pt] {
    var out: [Pt] = []
    out.reserveCapacity(sampleCount)
    for i in 0..<sampleCount {
      let u = Double(i) / Double(sampleCount - 1) * Double(segments.count)
      let idx = min(segments.count - 1, Int(floor(u)))
      let t = u - Double(idx)
      let mt = 1.0 - t
      let s = segments[idx]
      let x = mt * mt * mt * s.0 + 3 * mt * mt * t * s.2 + 3 * mt * t * t * s.4 + t * t * t * s.6
      let y = mt * mt * mt * s.1 + 3 * mt * mt * t * s.3 + 3 * mt * t * t * s.5 + t * t * t * s.7
      out.append((x, y))
    }
    return out
  }

  private static func buildTarget(_ kind: DaexActivityKind) -> [Pt] {
    switch kind {
    case .editing: return aePoints
    case .subagent: return botHeadPoints
    case .reading: return openBookPoints
    case .command:
      let chevronCount = 22
      return (0..<sampleCount).map { i in
        if i < chevronCount {
          let k = Double(i) / Double(chevronCount - 1)
          let x = k < 0.5 ? -0.78 + k * 1.44 : -0.06 - (k - 0.5) * 1.44
          return (x, -0.48 + k * 0.96)
        } else {
          let k2 = Double(i - chevronCount) / Double(sampleCount - 1 - chevronCount)
          return (0.12 + k2 * 0.78, 0.48)
        }
      }
    case .working:
      return (0..<sampleCount).map { i in
        let a = Double(i) / Double(sampleCount - 1) * .pi * 2.0
        let r = 0.56 + 0.14 * cos(a * 6.0)
        return (cos(a) * r, sin(a) * r)
      }
    case .thinking:
      return (0..<sampleCount).map { i in
        let u = Double(i) / Double(sampleCount - 1)
        return (-0.95 + u * 1.9, sin(u * .pi * 3.0) * 0.46 * sin(u * .pi))
      }
    case .searching:
      let lensCount = 27
      return (0..<sampleCount).map { i in
        if i < lensCount {
          let a = Double(i) / Double(lensCount - 1) * .pi * 2.0 + .pi * 0.25
          return (-0.18 + cos(a) * 0.54, -0.16 + sin(a) * 0.54)
        } else {
          let h = Double(i - (lensCount - 1)) / Double(sampleCount - lensCount)
          return (0.20 + h * 0.56, 0.22 + h * 0.56)
        }
      }
    case .compacting:
      return (0..<sampleCount).map { i in
        let a = Double(i) / Double(sampleCount - 1) * .pi * 2.0
        let c = cos(a), s = sin(a)
        let k = 1.0 / (abs(c) + abs(s))
        return (c * k * 0.42, s * k * 0.42)
      }
    case .webSearching:
      let rimCount = 24
      return (0..<sampleCount).map { i in
        if i < rimCount {
          let a = Double(i) / Double(rimCount - 1) * .pi * 2.0
          return (cos(a) * 0.64, sin(a) * 0.64)
        } else {
          let a = Double(i - rimCount) / Double(sampleCount - 1 - rimCount) * .pi - .pi * 0.5
          return (sin(a) * 0.64, cos(a) * 0.28)
        }
      }
    case .retrying:
      return (0..<sampleCount).map { i in
        let u = Double(i) / Double(sampleCount - 1)
        let a = -.pi * 0.75 + u * .pi * 1.65
        return (cos(a) * 0.60, sin(a) * 0.60)
      }
    }
  }

  private static func smoothstep(_ x: Double) -> Double {
    let c = max(0.0, min(1.0, x))
    return c * c * (3.0 - 2.0 * c)
  }

  private static func strokePath(
    _ pts: [Pt],
    cx: CGFloat,
    cy: CGFloat,
    unit: CGFloat,
    from: Int = 0,
    to: Int? = nil
  ) -> Path {
    let start = max(0, from)
    let end = min(pts.count - 1, to ?? (pts.count - 1))
    var path = Path()
    guard end > start else { return path }
    for i in start...end {
      let point = CGPoint(x: cx + CGFloat(pts[i].x) * unit, y: cy + CGFloat(pts[i].y) * unit)
      if i == start { path.move(to: point) } else { path.addLine(to: point) }
    }
    return path
  }

  static func draw(
    kind: DaexActivityKind,
    phase ph: Double,
    in context: inout GraphicsContext,
    size: CGSize,
    tint: Color
  ) {
    let cx = size.width * 0.5
    let cy = size.height * (12.6 / 24.0)
    let unit = size.height * (9.4 / 24.0)
    let lw = size.height * (2.25 / 24.0)
    let baseStyle = StrokeStyle(lineWidth: lw, lineCap: .round, lineJoin: .round)
    let hiStyle = StrokeStyle(lineWidth: lw * 1.1, lineCap: .round, lineJoin: .round)

    if kind == .editing {
      context.stroke(strokePath(aePoints, cx: cx, cy: cy, unit: unit), with: .color(tint.opacity(0.34)), style: baseStyle)
      let step = Int(floor(ph * 12.0)) % 4
      let start = Int(floor(Double(step) / 4.0 * Double(sampleCount - 8)))
      let end = min(sampleCount - 1, start + 9)
      context.stroke(strokePath(aePoints, cx: cx, cy: cy, unit: unit, from: start, to: end), with: .color(tint), style: hiStyle)
      return
    }

    let target = targets[kind] ?? aePoints
    let rawMix: Double
    if ph < 0.12 { rawMix = 0 }
    else if ph < 0.30 { rawMix = (ph - 0.12) / 0.18 }
    else if ph < 0.72 { rawMix = 1 }
    else if ph < 0.90 { rawMix = 1 - (ph - 0.72) / 0.18 }
    else { rawMix = 0 }
    let mix = smoothstep(rawMix)

    var rot = 0.0, ox = 0.0, oy = 0.0
    if kind == .working || kind == .compacting || kind == .retrying {
      // Monotonic full turn(s) across [0.12, 0.90] so the glyph accelerates
      // smoothly out of upright æ and lands upright at 2π*k with zero jump.
      let turns = kind == .retrying ? 2.0 : 1.0
      rot = smoothstep((ph - 0.12) / 0.78) * .pi * 2.0 * turns
    } else if kind == .searching {
      let orbit = ph * .pi * 4.0
      ox = cos(orbit) * 0.08 * mix
      oy = sin(orbit) * 0.06 * mix
    } else if kind == .subagent {
      oy = sin(ph * .pi * 4.0) * 0.04 * mix
    }

    let cr = cos(rot), sr = sin(rot)
    var pts: [Pt] = []
    pts.reserveCapacity(sampleCount)
    for i in 0..<sampleCount {
      let tx = target[i].x
      var ty = target[i].y
      if kind == .thinking {
        let u = Double(i) / Double(sampleCount - 1)
        ty = sin(u * .pi * 3.0 - ph * .pi * 6.0) * 0.44 * sin(u * .pi)
      }
      let x = aePoints[i].x + (tx - aePoints[i].x) * mix
      let y = aePoints[i].y + (ty - aePoints[i].y) * mix
      pts.append((x * cr - y * sr + ox, x * sr + y * cr + oy))
    }

    if kind == .command && mix > 0.65 {
      let blink = Int(floor(ph * 10.0)) % 2 == 0 ? 0.96 : 0.26
      context.stroke(strokePath(pts, cx: cx, cy: cy, unit: unit, from: 0, to: 21), with: .color(tint.opacity(0.94)), style: baseStyle)
      context.stroke(strokePath(pts, cx: cx, cy: cy, unit: unit, from: 22, to: sampleCount - 1), with: .color(tint.opacity(blink)), style: baseStyle)
    } else if kind == .webSearching && mix > 0.65 {
      let thinStyle = StrokeStyle(lineWidth: lw * 0.82, lineCap: .round, lineJoin: .round)
      context.stroke(strokePath(pts, cx: cx, cy: cy, unit: unit, from: 0, to: 23), with: .color(tint.opacity(0.88)), style: baseStyle)
      context.stroke(strokePath(pts, cx: cx, cy: cy, unit: unit, from: 24, to: sampleCount - 1), with: .color(tint.opacity(0.48)), style: thinStyle)
    } else {
      let baseOpacity = 0.32 + 0.52 * mix
      context.stroke(strokePath(pts, cx: cx, cy: cy, unit: unit), with: .color(tint.opacity(baseOpacity)), style: baseStyle)
      let head = ph == 0
        ? Int(floor(Double(sampleCount) * 0.58))
        : Int(floor((ph * 3.0).truncatingRemainder(dividingBy: 1.0) * Double(sampleCount - 1)))
      let tail = max(0, head - 8)
      if head > tail {
        context.stroke(strokePath(pts, cx: cx, cy: cy, unit: unit, from: tail, to: head), with: .color(tint), style: hiStyle)
      }
    }

    if kind == .subagent && mix > 0.55 {
      let detailOpacity = min(1.0, (mix - 0.55) / 0.32)
      let blinkScale: CGFloat = (ph > 0.48 && ph < 0.55) ? 0.22 : 1.0
      let eyeY = cy + CGFloat(0.18 + oy) * unit
      let rx = lw * 0.62
      let ry = lw * 0.74 * blinkScale
      for ex in [-0.28, 0.28] {
        let rect = CGRect(x: cx + CGFloat(ex) * unit - rx, y: eyeY - ry, width: rx * 2, height: ry * 2)
        context.fill(Path(ellipseIn: rect), with: .color(tint.opacity(detailOpacity)))
      }
    }
  }
}

func workChatShouldShowInterruptControl(isStreamingTurn: Bool, transcript: [WorkChatEnvelope]) -> Bool {
  guard isStreamingTurn else { return false }
  return WorkActivityIndicator.derivePresentation(from: transcript) != nil
}

/// Parse an ISO-8601 timestamp (with or without fractional seconds) into a
/// `Date` for elapsed-time math. Returns nil on host quirks so callers can fall
/// back gracefully.
func workActivityTimestamp(_ iso: String) -> Date? {
  if let date = workActivityIsoFormatter.date(from: iso) { return date }
  return workActivityIsoFallbackFormatter.date(from: iso)
}

private let workActivityIsoFormatter: ISO8601DateFormatter = {
  let formatter = ISO8601DateFormatter()
  formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  return formatter
}()

private let workActivityIsoFallbackFormatter: ISO8601DateFormatter = {
  let formatter = ISO8601DateFormatter()
  formatter.formatOptions = [.withInternetDateTime]
  return formatter
}()
