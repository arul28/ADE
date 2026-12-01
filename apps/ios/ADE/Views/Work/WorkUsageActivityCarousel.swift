import Foundation
import SwiftUI

// The struct name is kept for source stability (referenced from WorkNewChatScreen
// and the Xcode project), but this is the tabbed activity module that matches the
// desktop redesign — named tabs, a unified range control, split token/code bars,
// tap tooltips, a warm empty state, exact lifetime totals, and live limits.
//
// Type, colour, and copy come from `ADEUsageDesign.swift`, the same vocabulary
// the Settings Usage page uses, so the compact module on the new-chat screen and
// the full page read as one surface. The module previously carried seven font
// sizes of its own; it now uses only the five shared steps (and, being compact,
// only the smaller three of them).

private enum WorkUsageRange: String, CaseIterable, Identifiable {
  case today
  case week = "7d"
  case month = "30d"
  case year
  case all

  var id: String { rawValue }
  var title: String {
    switch self {
    case .today: return "Today"
    case .week: return "7d"
    case .month: return "30d"
    case .year: return "Year"
    case .all: return "All"
    }
  }
}

private enum WorkUsageTab: String, CaseIterable, Identifiable {
  case activity
  case tokens
  case code
  case clients
  case limits

  var id: String { rawValue }
  var title: String {
    switch self {
    case .activity: return "Activity"
    case .tokens: return "Tokens"
    case .code: return "Code"
    case .clients: return "Clients"
    case .limits: return "Limits"
    }
  }
}

/// Chart palette, aligned with the Settings Usage page: the neutral accent
/// carries the primary series, `textMuted` is reserved for merged/secondary
/// magnitudes (GitHub, "Other"), and success/danger stay semantic. Cache is
/// teal rather than that same grey, so a stacked token bar reads as three
/// parts instead of two parts and a shadow. The Activity skyline steps the
/// accent itself (`WorkUsageSkylinePalette`).
private enum WorkUsageColors {
  // As desktop spends colour: the accent on output, the series that matters,
  // and steps of the foreground for the bulk (input) and the cheap part
  // (cache), instead of three competing hues.
  static let tokenInput = ADEColor.textPrimary.opacity(0.42)
  static let tokenOutput = ADEColor.purpleAccent
  static let tokenCache = ADEColor.textPrimary.opacity(0.14)
  /// A day with nothing on it: a low track, so the timeline still reads.
  static let emptyDay = ADEColor.textPrimary.opacity(0.08)
  static let insertions = ADEColor.success
  static let deletions = ADEColor.danger
  static let github = ADEUsageChartStyle.otherColor
  static let client: [String: Color] = [
    "desktop": ADEColor.purpleAccent,
    "mobile": Color.pink,
    "cli": ADEColor.success,
    "web": Color.teal,
    "api": ADEColor.warning,
  ]
}

/// Single source of truth for a day's activity magnitude: the card's
/// has-activity predicate derives from it, so it can never drift over which
/// daily-point dimensions count.
/// Every dimension is covered — tokens, sessions, interactions, local git
/// commits/PRs/files/lines, and the GitHub-reported counterparts — with counts
/// weighted heavier than raw additive line counts. Kept internal (not private)
/// so ADETests can assert the field coverage.
func workUsageActivityScore(
  tokens: Int, sessions: Int, interactions: Int,
  commits: Int, prs: Int, filesChanged: Int, insertions: Int, deletions: Int,
  githubCommits: Int, githubPrs: Int, githubAdditions: Int, githubDeletions: Int
) -> Int {
  tokens
    + sessions * 4_000 + interactions * 1_500
    + commits * 3_000 + prs * 5_000 + filesChanged * 500
    + insertions + deletions
    + githubCommits * 3_000 + githubPrs * 5_000
    + githubAdditions + githubDeletions
}

func workUsageDayActivityScore(_ point: MobileAdeUsageDailyPoint) -> Int {
  // Current hosts send per-day input/output/cached tokens; older hosts and
  // cached payloads may carry only totalTokens. Use whichever is larger so
  // token-only days from either era count as active.
  let splitTokens = (point.inputTokens ?? 0) + (point.outputTokens ?? 0) + (point.cachedTokens ?? 0)
  return workUsageActivityScore(
    tokens: max(splitTokens, point.totalTokens ?? 0),
    sessions: point.sessions ?? 0,
    interactions: point.interactions ?? 0,
    commits: point.commits ?? 0,
    prs: point.prs ?? 0,
    filesChanged: point.filesChanged ?? 0,
    insertions: point.insertions ?? 0,
    deletions: point.deletions ?? 0,
    githubCommits: point.githubCommits ?? 0,
    githubPrs: point.githubPrs ?? 0,
    githubAdditions: point.githubAdditions ?? 0,
    githubDeletions: point.githubDeletions ?? 0
  )
}

private struct WorkUsageVisualBucket: Identifiable {
  var id: String
  var date: String
  var inputTokens: Int
  var outputTokens: Int
  var cachedTokens: Int
  var commits: Int
  var prs: Int
  var filesChanged: Int
  var insertions: Int
  var deletions: Int
  var githubCommits: Int
  var githubPrs: Int
  var githubAdditions: Int
  var githubDeletions: Int
  var sessions: Int
  var interactions: Int
  /// Legacy hosts send only per-day totalTokens; this carries the portion not
  /// covered by the input/output/cache split so total-only days still render.
  var unsplitTokens: Int
  /// Only days before the range, drawn to fill the timeline: no data, no tap.
  var isPadding = false

  var tokens: Int { inputTokens + outputTokens + cachedTokens + unsplitTokens }
  var code: Int { insertions + deletions }
  var githubCode: Int { githubAdditions + githubDeletions }
}

/// Compact day detail surfaced by a tap on a bar or a skyline tower.
private struct WorkUsageBucketDetail: Equatable {
  var date: String
  /// The skyline's desktop-style day line ("3 chats · 2 commits · 1.2M
  /// tokens"); when set, the tooltip leads with it instead of the token split.
  var summary: String? = nil
  var inputTokens: Int
  var outputTokens: Int
  var cachedTokens: Int
  var unsplitTokens: Int = 0
  var insertions: Int
  var deletions: Int
  var githubAdditions: Int
  var githubDeletions: Int
  var sessions: Int

  var totalTokens: Int { inputTokens + outputTokens + cachedTokens + unsplitTokens }
  var code: Int { insertions + deletions }
  var githubCode: Int { githubAdditions + githubDeletions }
}

/// Fewest day slots the bar charts draw. A short history (a new install, the
/// Today or 7d range) padded out to two weeks reads as a timeline with a few
/// busy days, instead of two or three slabs stretched across the card.
private let workUsageMinBarSlots = 14

/// `ordered` (sorted by date) with empty days before it, up to `minimum` days.
private func workUsagePaddedDays(_ ordered: [MobileAdeUsageDailyPoint], minimum: Int) -> [MobileAdeUsageDailyPoint] {
  guard let first = ordered.first, ordered.count < minimum,
        let start = SkylineMath.dayNumber(first.date)
  else { return ordered }
  let missing = minimum - ordered.count
  let padding = (1...missing).reversed().map { back in
    MobileAdeUsageDailyPoint(date: SkylineMath.dayKey(start - back))
  }
  return padding + ordered
}

private func workUsageBuckets(_ points: [MobileAdeUsageDailyPoint], maxCount: Int) -> [WorkUsageVisualBucket] {
  let sorted = points.sorted { $0.date < $1.date }
  let ordered = workUsagePaddedDays(sorted, minimum: workUsageMinBarSlots)
  guard let firstReal = sorted.first?.date else { return [] }
  let chunkSize = max(1, Int(ceil(Double(ordered.count) / Double(maxCount))))
  return stride(from: 0, to: ordered.count, by: chunkSize).map { start in
    let chunk = ordered[start..<min(start + chunkSize, ordered.count)]
    return WorkUsageVisualBucket(
      id: chunk.last?.date ?? String(start),
      date: chunk.last?.date ?? "",
      inputTokens: chunk.reduce(0) { $0 + ($1.inputTokens ?? 0) },
      outputTokens: chunk.reduce(0) { $0 + ($1.outputTokens ?? 0) },
      cachedTokens: chunk.reduce(0) { $0 + ($1.cachedTokens ?? 0) },
      commits: chunk.reduce(0) { $0 + ($1.commits ?? 0) },
      prs: chunk.reduce(0) { $0 + ($1.prs ?? 0) },
      filesChanged: chunk.reduce(0) { $0 + ($1.filesChanged ?? 0) },
      insertions: chunk.reduce(0) { $0 + ($1.insertions ?? 0) },
      deletions: chunk.reduce(0) { $0 + ($1.deletions ?? 0) },
      githubCommits: chunk.reduce(0) { $0 + ($1.githubCommits ?? 0) },
      githubPrs: chunk.reduce(0) { $0 + ($1.githubPrs ?? 0) },
      githubAdditions: chunk.reduce(0) { $0 + ($1.githubAdditions ?? 0) },
      githubDeletions: chunk.reduce(0) { $0 + ($1.githubDeletions ?? 0) },
      sessions: chunk.reduce(0) { $0 + ($1.sessions ?? 0) },
      interactions: chunk.reduce(0) { $0 + ($1.interactions ?? 0) },
      unsplitTokens: chunk.reduce(0) { sum, point in
        let split = (point.inputTokens ?? 0) + (point.outputTokens ?? 0) + (point.cachedTokens ?? 0)
        return sum + max(0, (point.totalTokens ?? 0) - split)
      },
      isPadding: (chunk.last?.date ?? "") < firstReal
    )
  }
}

// Magnitude and day formatting come from ADEUsageDesign.swift so the module and
// the Settings Usage page can never disagree about what "1.2M" or "Aug 8" means.

struct WorkUsageActivityCarousel: View {
  let refreshRevision: Int

  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @AppStorage("ade.work.activityTab.v1") private var tabRaw = WorkUsageTab.activity.rawValue
  @AppStorage("ade.work.usageRange.v1") private var rangeRaw = WorkUsageRange.all.rawValue
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  /// The card's small text (11 pt at the default size) follows the text size
  /// up to 17 pt, the cap the New Chat pills keep; its charts keep their size.
  @ScaledMetric(relativeTo: .caption2) private var scaledMicro: CGFloat = 11
  private var usageScale: CGFloat { min(scaledMicro, 17) / ADEUsageType.micro }
  @ObservedObject private var quotaStore = MobileUsageQuotaStore.shared
  @State private var stats: MobileAdeUsageStats?
  @State private var loadedRange: String?
  @State private var loading = false
  @State private var selection: WorkUsageBucketDetail?
  @Namespace private var tabNamespace

  private var tab: WorkUsageTab { WorkUsageTab(rawValue: tabRaw) ?? .activity }
  private var range: WorkUsageRange { WorkUsageRange(rawValue: rangeRaw) ?? .all }
  private var loadKey: String {
    "\(tabRaw):\(rangeRaw):\(syncService.connectionState.rawValue):\(refreshRevision)"
  }

  #if DEBUG
  /// Fixture stats for `-adePreviewScreen new-chat`; nil in every real run.
  @MainActor static var previewStats: MobileAdeUsageStats?
  #endif

  /// The most height the whole panel may take. The New Chat page fits on one
  /// screen, so it hands the panel whatever is left between the header and
  /// the floating lane bubble; content taller than that scrolls inside the
  /// panel under a pinned tab row. Nil: the panel takes its natural height.
  let maxHeight: CGFloat?
  @State private var tabControlHeight: CGFloat = 34
  @State private var contentHeight: CGFloat = 0

  init(refreshRevision: Int = 0, maxHeight: CGFloat? = nil) {
    self.refreshRevision = refreshRevision
    self.maxHeight = maxHeight
  }

  /// Vertical chrome around the scrolling content: the panel's top and bottom
  /// padding and the gap under the tab row.
  private static let panelChrome: CGFloat = 12 + 10 + 12

  private var contentLimit: CGFloat? {
    guard let maxHeight else { return nil }
    return max(44, maxHeight - tabControlHeight - Self.panelChrome)
  }

  private var summary: MobileAdeUsageSummary? {
    loadedRange == rangeRaw ? stats?.summary : nil
  }

  private var hasActivity: Bool {
    guard let daily = stats?.daily else { return false }
    // Derived from the same score as the heatmap intensity, so the predicate and
    // the intensity can never disagree over which daily-point dimensions count.
    return daily.contains { workUsageDayActivityScore($0) > 0 }
  }

  var body: some View {
    VStack(spacing: 12) {
      tabControl
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { tabControlHeight = $0 }

      boundedContent
    }
    .padding(.horizontal, 14)
    .padding(.top, 12)
    .padding(.bottom, 10)
    .adeKitCard(padding: nil)
    .environment(\.adeUsageTextScale, usageScale)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(accessibilitySummary)
    .task(id: loadKey) { await loadStats() }
    .task(id: syncService.connectionState.rawValue) {
      await quotaStore.load(using: syncService)
    }
    .onChange(of: rangeRaw) { _, _ in selection = nil }
    .onChange(of: tabRaw) { _, _ in selection = nil }
  }

  /// The tab's content, scrolling inside the panel when it is taller than the
  /// panel may be. Sized to the content when it fits, so a short tab leaves no
  /// empty band and does not bounce.
  @ViewBuilder
  private var boundedContent: some View {
    if let contentLimit {
      ScrollView(.vertical) {
        panelContent
          .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { contentHeight = $0 }
      }
      .scrollBounceBehavior(.basedOnSize)
      .scrollIndicators(.automatic)
      .frame(height: contentHeight > 0 ? min(contentHeight, contentLimit) : contentLimit)
    } else {
      panelContent
    }
  }

  private var panelContent: some View {
    VStack(spacing: 12) {
      ZStack(alignment: .top) {
        // Limits sizes to its accounts (one meter per window); the charts
        // share one fixed plot height. The skyline gets a taller band for the
        // isometric rise, as desktop's card does (120 against its 54pt charts).
        if tab == .limits {
          chartArea
        } else {
          chartArea
            .frame(height: tab == .activity ? 104 : 84, alignment: .top)
        }
        if let selection {
          WorkUsageTooltip(detail: selection)
            .padding(.top, -6)
            .transition(.opacity)
        }
      }

      footer
    }
  }

  private var accessibilitySummary: String {
    if tab == .limits { return "Live Claude and Codex limits from the connected machine." }
    guard let summary else { return "Activity for \(range.title). Loading." }
    let sessions = (summary.chatSessions ?? 0) + (summary.terminalSessions ?? 0)
    return "Activity for \(range.title): \(adeUsageCompact(summary.totalTokens ?? 0)) tokens, \(sessions) sessions, \(summary.activeDays ?? 0) active days."
  }

  /// Desktop `TabRow`: every view the module offers, one tap away, as the kit
  /// segmented track (`.kit-seg`). The selection slides between segments.
  private var tabControl: some View {
    HStack(spacing: 2) {
      ForEach(WorkUsageTab.allCases) { option in
        let selected = tab == option
        Button {
          guard !selected else { return }
          withAnimation(reduceMotion ? nil : .snappy(duration: 0.22)) { tabRaw = option.rawValue }
        } label: {
          Text(option.title)
            .font(ADEUsageType.microFont(selected ? .semibold : .medium, scale: usageScale))
            .foregroundStyle(selected ? ADEColor.textPrimary : ADEColor.textSecondary)
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            .frame(maxWidth: .infinity, minHeight: 28)
            .background {
              if selected {
                ADEKitSegmentThumb()
                  .matchedGeometryEffect(id: "usage-tab", in: tabNamespace)
              }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(option.title)
        .accessibilityAddTraits(selected ? [.isSelected] : [])
      }
    }
    .adeKitSegmentTrack()
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Usage view")
  }

  private var rangeControl: some View {
    ADEMenu {
      Picker("Time range", selection: $rangeRaw) {
        ForEach(WorkUsageRange.allCases) { option in
          Text(option.title).tag(option.rawValue)
        }
      }
    } label: {
      HStack(spacing: 3) {
        Text(range.title)
          .lineLimit(1)
        Image(systemName: "chevron.up.chevron.down")
          .font(.system(size: 8 * usageScale, weight: .bold))
      }
      .font(ADEUsageType.microFont(.semibold, scale: usageScale))
      .foregroundStyle(ADEColor.textSecondary)
      .padding(.horizontal, 9)
      .frame(minHeight: 24)
      .background(ADEKit.track, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
      .fixedSize()
      .frame(minHeight: 44)
      .contentShape(Rectangle())
    }
    .accessibilityLabel("Time range, \(range.title)")
  }

  @ViewBuilder
  private var chartArea: some View {
    if tab == .limits {
      WorkUsageQuotaCompact(snapshot: quotaStore.snapshot)
    } else if let stats, loadedRange == rangeRaw {
      if !hasActivity {
        WorkUsageWarmEmpty()
      } else {
        switch tab {
        case .activity:
          WorkUsageSkyline(points: stats.daily, selectedDate: selection?.date, onSelect: selectSkylineDay)
            .equatable()
        case .tokens:
          WorkUsageBars(points: stats.daily, mode: .tokens, selectedId: selection?.date, onSelect: select)
        case .code:
          WorkUsageBars(points: stats.daily, mode: .code, selectedId: selection?.date, onSelect: select)
        case .clients:
          WorkUsageClientMix(clients: stats.clients ?? [])
        case .limits:
          EmptyView()
        }
      }
    } else if loading {
      WorkUsageSkeleton()
    } else {
      WorkUsageWarmEmpty()
    }
  }

  private var footer: some View {
    HStack(spacing: 6) {
      Group {
        if tab == .limits, let snapshot = quotaStore.snapshot {
          Text("Checked \(adeUsageRelativeTime(snapshot.lastPolledAt))")
          if quotaStore.refreshing { ProgressView().controlSize(.mini) }
        } else if let summary {
          let sessions = (summary.chatSessions ?? 0) + (summary.terminalSessions ?? 0)
          Text("\(Text(adeUsageCompact(summary.totalTokens ?? 0)).foregroundStyle(ADEColor.textSecondary)) tokens · \(Text(adeUsageCompact(sessions)).foregroundStyle(ADEColor.textSecondary)) sessions")
          if let activeDays = summary.activeDays, activeDays > 0 {
            Text("· \(activeDays)d active")
          }
        } else if loading {
          Text("Loading activity…")
        }
        // Empty: the card's own message says it; a second "No activity yet"
        // under it was one empty state told twice.
      }
      .font(ADEUsageType.microFont(scale: usageScale).monospacedDigit())
      .foregroundStyle(ADEColor.textMuted)
      .lineLimit(1)

      Spacer(minLength: 0)
      if tab != .limits { rangeControl }
    }
    .frame(minHeight: 24)
  }

  private func select(_ detail: WorkUsageBucketDetail) {
    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.14)) {
      selection = (selection?.date == detail.date) ? nil : detail
    }
  }

  /// A tapped tower (or nil for empty space) as the shared tooltip's detail.
  private func selectSkylineDay(_ day: WorkUsageSkylineDay?) {
    guard let day else {
      guard selection != nil else { return }
      withAnimation(reduceMotion ? nil : .easeOut(duration: 0.14)) { selection = nil }
      return
    }
    let points = (stats?.daily ?? []).filter { $0.date == day.date }
    func sum(_ value: (MobileAdeUsageDailyPoint) -> Int?) -> Int {
      points.reduce(0) { $0 + (value($1) ?? 0) }
    }
    let input = sum(\.inputTokens)
    let output = sum(\.outputTokens)
    let cached = sum(\.cachedTokens)
    select(WorkUsageBucketDetail(
      date: day.date,
      summary: day.detail ?? "No activity",
      inputTokens: input,
      outputTokens: output,
      cachedTokens: cached,
      unsplitTokens: max(0, sum(\.totalTokens) - input - output - cached),
      insertions: sum(\.insertions),
      deletions: sum(\.deletions),
      githubAdditions: sum(\.githubAdditions),
      githubDeletions: sum(\.githubDeletions),
      sessions: sum(\.sessions)
    ))
  }

  @MainActor
  private func loadStats() async {
    guard tab != .limits else {
      loading = false
      return
    }
    let requestedRange = range.rawValue
    #if DEBUG
    if let preview = Self.previewStats {
      stats = preview
      loadedRange = requestedRange
      loading = false
      return
    }
    #endif
    guard syncService.supportsRemoteAction("usage.getAdeStats") else {
      stats = nil
      loadedRange = nil
      loading = false
      return
    }
    loading = loadedRange != requestedRange
    do {
      let first = try await syncService.fetchAdeUsageStats(preset: requestedRange)
      guard !Task.isCancelled, range.rawValue == requestedRange else { return }
      withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
        stats = first
        loadedRange = requestedRange
      }
      loading = false
      // Pick up a background ledger refresh the host signals as still warming.
      if first.freshness?.state == "refreshing" {
        try? await Task.sleep(nanoseconds: 2_800_000_000)
        guard !Task.isCancelled, range.rawValue == requestedRange else { return }
        if let refreshed = try? await syncService.fetchAdeUsageStats(preset: requestedRange) {
          guard !Task.isCancelled, range.rawValue == requestedRange else { return }
          stats = refreshed
        }
      }
    } catch {
      guard !Task.isCancelled else { return }
      stats = nil
      loadedRange = nil
      loading = false
    }
  }
}

private struct WorkUsageTooltip: View {
  @Environment(\.adeUsageTextScale) private var usageScale
  let detail: WorkUsageBucketDetail

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(adeUsageFormatDay(detail.date))
        .font(ADEUsageType.detailFont(.semibold, scale: usageScale))
        .foregroundStyle(ADEColor.textPrimary)
      if let summary = detail.summary {
        Text(summary)
          .font(ADEUsageType.microFont(scale: usageScale))
          .foregroundStyle(ADEColor.textSecondary)
      } else {
        Text("\(adeUsageCompact(detail.totalTokens)) tokens · \(adeUsageCompact(detail.inputTokens)) in / \(adeUsageCompact(detail.outputTokens)) out")
          .font(ADEUsageType.microFont(scale: usageScale))
          .foregroundStyle(ADEColor.textMuted)
      }
      if detail.summary == nil, detail.cachedTokens > 0 || detail.sessions > 0 {
        Text("\(adeUsageCompact(detail.cachedTokens)) cache · \(detail.sessions) \(detail.sessions == 1 ? "session" : "sessions")")
          .font(ADEUsageType.microFont(scale: usageScale))
          .foregroundStyle(ADEColor.textMuted)
      }
      if detail.code > 0 {
        Text("+\(adeUsageCompact(detail.insertions)) / -\(adeUsageCompact(detail.deletions)) lines")
          .font(ADEUsageType.microFont(scale: usageScale))
          .foregroundStyle(ADEColor.textMuted)
      }
      if detail.githubCode > 0 {
        Text("GitHub +\(adeUsageCompact(detail.githubAdditions)) / -\(adeUsageCompact(detail.githubDeletions))")
          .font(ADEUsageType.microFont(scale: usageScale))
          .foregroundStyle(ADEColor.textMuted)
      }
    }
    .padding(.horizontal, 9)
    .padding(.vertical, 6)
    // Kit surface and edge, sized to its text (a card would span the width).
    .adeKitPill(in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    .accessibilityElement(children: .combine)
  }
}

private enum WorkUsageBarMode { case tokens, code }

private struct WorkUsageBars: View {
  @Environment(\.adeUsageTextScale) private var usageScale
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  let points: [MobileAdeUsageDailyPoint]
  let mode: WorkUsageBarMode
  let selectedId: String?
  let onSelect: (WorkUsageBucketDetail) -> Void

  var body: some View {
    let buckets = workUsageBuckets(points, maxCount: 36)
    let anyGithub = mode == .code && buckets.contains { $0.githubCode > 0 }
    let localMax = buckets.map { mode == .tokens ? $0.tokens : $0.code }.max() ?? 1
    let githubMax = anyGithub ? (buckets.map(\.githubCode).max() ?? 1) : 1
    let maximum = max(1, localMax, githubMax)
    let anyCache = mode == .tokens && buckets.contains { $0.cachedTokens > 0 }
    let hasData = buckets.contains { (mode == .tokens ? $0.tokens : $0.code + $0.githubCode) > 0 }

    VStack(spacing: 6) {
      if hasData {
        GeometryReader { proxy in
          HStack(alignment: .bottom, spacing: 2) {
            ForEach(Array(buckets.enumerated()), id: \.element.id) { index, bucket in
              bar(bucket: bucket, index: index, height: proxy.size.height, maximum: maximum, anyGithub: anyGithub)
            }
          }
        }
      } else {
        Text(mode == .tokens ? "No token usage in this range." : "No code changes in this range.")
          .font(ADEUsageType.microFont(scale: usageScale))
          .foregroundStyle(ADEColor.textMuted)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      }
      legend(anyCache: anyCache, anyGithub: anyGithub)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(mode == .tokens ? "AI token flow" : "Code movement")
    .accessibilityValue(mode == .tokens
      ? "\(adeUsageCompact(buckets.reduce(0) { $0 + $1.inputTokens })) input and \(adeUsageCompact(buckets.reduce(0) { $0 + $1.outputTokens })) output tokens"
      : "\(adeUsageCompact(buckets.reduce(0) { $0 + $1.insertions })) additions and \(adeUsageCompact(buckets.reduce(0) { $0 + $1.deletions })) deletions")
  }

  @ViewBuilder
  private func bar(bucket: WorkUsageVisualBucket, index: Int, height: CGFloat, maximum: Int, anyGithub: Bool) -> some View {
    let total = mode == .tokens ? bucket.tokens : bucket.code
    let barHeight = total == 0 ? 2 : max(3, height * CGFloat(total) / CGFloat(maximum))
    let githubHeight = anyGithub && bucket.githubCode > 0
      ? max(2, height * CGFloat(bucket.githubCode) / CGFloat(maximum))
      : 0
    ZStack(alignment: .bottom) {
      if githubHeight > 0 {
        RoundedRectangle(cornerRadius: 2, style: .continuous)
          .fill(WorkUsageColors.github.opacity(0.3))
          .frame(height: githubHeight)
      }
      Group {
        if total == 0 {
          Rectangle().fill(WorkUsageColors.emptyDay)
        } else {
          stackedSegments(bucket: bucket, barHeight: barHeight)
        }
      }
      .frame(height: githubHeight > 0 && total == 0 ? 0 : barHeight)
      .clipShape(RoundedRectangle(cornerRadius: 2, style: .continuous))
      if selectedId == bucket.date {
        RoundedRectangle(cornerRadius: 2, style: .continuous)
          .stroke(ADEColor.textPrimary.opacity(0.55), lineWidth: 1)
          .frame(height: max(barHeight, githubHeight))
      }
    }
    .frame(maxWidth: .infinity)
    .frame(height: max(barHeight, githubHeight), alignment: .bottom)
    .contentShape(Rectangle())
    .onTapGesture { if !bucket.isPadding { onSelect(detail(bucket)) } }
    .animation(reduceMotion ? nil : .snappy(duration: 0.4).delay(Double(min(index, 24)) * 0.008), value: total)
  }

  /// Explicit proportional segment heights so a stacked bar reads input/output/
  /// cache (or additions/deletions) bottom-to-top without ambiguous flex layout.
  @ViewBuilder
  private func stackedSegments(bucket: WorkUsageVisualBucket, barHeight: CGFloat) -> some View {
    if mode == .tokens {
      let total = CGFloat(max(1, bucket.tokens))
      VStack(spacing: 0) {
        Rectangle().fill(WorkUsageColors.tokenCache.opacity(0.45))
          .frame(height: barHeight * CGFloat(bucket.unsplitTokens) / total)
        Rectangle().fill(WorkUsageColors.tokenCache)
          .frame(height: barHeight * CGFloat(bucket.cachedTokens) / total)
        Rectangle().fill(WorkUsageColors.tokenOutput)
          .frame(height: barHeight * CGFloat(bucket.outputTokens) / total)
        Rectangle().fill(WorkUsageColors.tokenInput)
          .frame(maxHeight: .infinity)
      }
    } else {
      let total = CGFloat(max(1, bucket.code))
      VStack(spacing: 0) {
        Rectangle().fill(WorkUsageColors.deletions)
          .frame(height: barHeight * CGFloat(bucket.deletions) / total)
        Rectangle().fill(WorkUsageColors.insertions)
          .frame(maxHeight: .infinity)
      }
    }
  }

  @ViewBuilder
  private func legend(anyCache: Bool, anyGithub: Bool) -> some View {
    HStack(spacing: 10) {
      if mode == .tokens {
        legendItem(WorkUsageColors.tokenInput, "Input")
        legendItem(WorkUsageColors.tokenOutput, "Output")
        if anyCache { legendItem(WorkUsageColors.tokenCache, "Cache") }
      } else {
        legendItem(WorkUsageColors.insertions, "Added")
        legendItem(WorkUsageColors.deletions, "Removed")
        if anyGithub { legendItem(WorkUsageColors.github.opacity(0.5), "GitHub") }
      }
      Spacer(minLength: 0)
    }
    .font(ADEUsageType.microFont(scale: usageScale))
    .foregroundStyle(ADEColor.textMuted)
  }

  private func legendItem(_ color: Color, _ label: String) -> some View {
    HStack(spacing: 4) {
      RoundedRectangle(cornerRadius: 2, style: .continuous).fill(color).frame(width: 8, height: 8)
      Text(label)
    }
  }

  private func detail(_ bucket: WorkUsageVisualBucket) -> WorkUsageBucketDetail {
    WorkUsageBucketDetail(
      date: bucket.date,
      inputTokens: bucket.inputTokens,
      outputTokens: bucket.outputTokens,
      cachedTokens: bucket.cachedTokens,
      unsplitTokens: bucket.unsplitTokens,
      insertions: bucket.insertions,
      deletions: bucket.deletions,
      githubAdditions: bucket.githubAdditions,
      githubDeletions: bucket.githubDeletions,
      sessions: bucket.sessions
    )
  }
}

private struct WorkUsageClientMix: View {
  @Environment(\.adeUsageTextScale) private var usageScale
  let clients: [MobileAdeUsageClientSummary]

  private func label(_ client: String) -> String {
    switch client {
    case "desktop": return "Desktop"
    case "mobile": return "Mobile"
    case "cli": return "CLI"
    case "web": return "Web"
    default: return "API"
    }
  }

  private func symbol(_ client: String) -> String {
    switch client {
    case "mobile": return "iphone"
    case "cli": return "apple.terminal"
    case "web": return "globe"
    case "api": return "curlybraces"
    default: return "desktopcomputer"
    }
  }

  private func singleClientCaption(_ client: MobileAdeUsageClientSummary) -> String {
    let actions = "\(adeUsageCompact(client.interactions)) \(client.interactions == 1 ? "action" : "actions")"
    let days = "\(client.activeDays) active \(client.activeDays == 1 ? "day" : "days")"
    return "All in \(label(client.client)): \(actions) over \(days)"
  }

  /// An older brain still names the command line `tui`; fold it into `cli`.
  private var merged: [MobileAdeUsageClientSummary] {
    var byClient: [String: MobileAdeUsageClientSummary] = [:]
    var order: [String] = []
    for row in clients {
      let client = row.client == "tui" ? "cli" : row.client
      if var prior = byClient[client] {
        prior.interactions += row.interactions
        prior.activeDays = max(prior.activeDays, row.activeDays)
        prior.sessions += row.sessions
        prior.lastActiveAt = [prior.lastActiveAt, row.lastActiveAt].compactMap { $0 }.max()
        byClient[client] = prior
      } else {
        var copy = row
        copy.client = client
        byClient[client] = copy
        order.append(client)
      }
    }
    return order.compactMap { byClient[$0] }
  }

  var body: some View {
    let visible = merged.filter { $0.interactions > 0 }.sorted { $0.interactions > $1.interactions }
    let total = max(1, visible.reduce(0) { $0 + $1.interactions })
    if visible.isEmpty {
      WorkUsageTabEmptyHint(message: "No client activity in this range.")
    } else {
      VStack(spacing: 10) {
        GeometryReader { proxy in
          HStack(spacing: 0) {
            ForEach(visible) { client in
              Rectangle()
                .fill(WorkUsageColors.client[client.client] ?? ADEColor.warning)
                .frame(width: proxy.size.width * CGFloat(client.interactions) / CGFloat(total))
            }
          }
          .clipShape(Capsule())
        }
        .frame(height: 10)
        LazyVGrid(
          columns: Array(repeating: GridItem(.flexible(), alignment: .leading), count: 2),
          alignment: .leading,
          spacing: 4
        ) {
          ForEach(visible.prefix(4)) { client in
            HStack(spacing: 4) {
              Image(systemName: symbol(client.client))
                .font(.system(size: 10 * usageScale, weight: .semibold))
                .foregroundStyle(WorkUsageColors.client[client.client] ?? ADEColor.warning)
              Text(label(client.client))
              Text("\(Int(round(Double(client.interactions) / Double(total) * 100)))%")
                .foregroundStyle(ADEColor.textPrimary)
            }
            .lineLimit(1)
          }
        }
        .font(ADEUsageType.microFont(scale: usageScale))
        .foregroundStyle(ADEColor.textMuted)
        if visible.count == 1, let only = visible.first {
          // One client is a full bar that says little; say what it holds.
          Text(singleClientCaption(only))
            .font(ADEUsageType.microFont(scale: usageScale))
            .foregroundStyle(ADEColor.textMuted)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
      }
      .frame(maxHeight: .infinity, alignment: .center)
      .accessibilityElement(children: .combine)
      .accessibilityLabel("Where you use \(Brand.name)")
    }
  }
}

/// Muted, centered hint for a tab whose own series is empty while the module has
/// data on other tabs (so the global warm-empty state does not apply).
private struct WorkUsageTabEmptyHint: View {
  @Environment(\.adeUsageTextScale) private var usageScale
  let message: String
  var body: some View {
    Text(message)
      .font(ADEUsageType.microFont(scale: usageScale))
      .foregroundStyle(ADEColor.textMuted)
      .multilineTextAlignment(.center)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .accessibilityLabel(message)
  }
}

private struct WorkUsageWarmEmpty: View {
  @Environment(\.adeUsageTextScale) private var usageScale
  var body: some View {
    // Just the message: grey placeholder bars above it read as a chart that
    // failed to load.
    VStack(spacing: 8) {
      Text("Nothing here yet — your first Claude or Codex turn shows up within a minute.")
        .font(ADEUsageType.microFont(scale: usageScale))
        .foregroundStyle(ADEColor.textMuted)
        .multilineTextAlignment(.center)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .center)
    .accessibilityLabel("Nothing here yet. Your first Claude or Codex turn shows up within a minute.")
  }
}

private struct WorkUsageSkeleton: View {
  private let fractions: [CGFloat] = (0..<20).map { 0.3 + CGFloat(($0 * 37) % 60) / 100 }

  var body: some View {
    HStack(alignment: .bottom, spacing: 3) {
      ForEach(Array(fractions.enumerated()), id: \.offset) { _, fraction in
        RoundedRectangle(cornerRadius: 2, style: .continuous)
          .fill(ADEColor.textMuted.opacity(0.1))
          .frame(height: max(4, 76 * fraction))
          .frame(maxWidth: .infinity)
      }
    }
    .frame(maxHeight: .infinity, alignment: .bottom)
    .accessibilityLabel("Loading activity")
  }
}
