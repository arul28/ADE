import SwiftUI

/// The phone's "What's new": a few of the desktop's pages
/// (`announcementPages.ts`), each with a picture of the phone app itself.
///
/// It opens by itself on the Hub at most once a week, with pages added in the
/// last 21 days that this phone has not shown, and never on a new install.
/// Settings › General opens all of them any time.
struct WhatsNewPage: Identifiable, Equatable {
  /// The desktop page's id. Never reuse one for a different page.
  let id: String
  /// The day the page was added to the phone, `yyyy-MM-dd`.
  let added: String
  let headline: String
  let sentence: String
  /// The picture's name in the asset catalog.
  let picture: String
  let pictureLabel: String

  static let all: [WhatsNewPage] = [
    WhatsNewPage(
      id: "free-models",
      added: "2026-12-03",
      headline: "Chat for free.",
      sentence: "Pick DeepSeek or GLM and start, with no AI account or key. Ads pay for it.",
      picture: "WhatsNewFreeModels",
      pictureLabel: "The model picker with \(Brand.name) Free Models"
    ),
    WhatsNewPage(
      id: "ade-cloud",
      added: "2026-12-03",
      headline: "No computer? Use ours.",
      sentence: "Start a chat on \(Brand.cloudName) and it gets a computer of its own. It keeps working while you put your phone away.",
      picture: "WhatsNewCloud",
      pictureLabel: "A new chat set to run on \(Brand.cloudName)"
    ),
    WhatsNewPage(
      id: "phone-pull-requests",
      added: "2026-12-03",
      headline: "Review PRs anywhere.",
      sentence: "Read the changes, answer comments and watch the checks.",
      picture: "WhatsNewPullRequests",
      pictureLabel: "A pull request and its checks"
    ),
    WhatsNewPage(
      id: "chats-every-machine",
      added: "2026-12-03",
      headline: "All your chats, one list.",
      sentence: "Open any chat and keep going, whichever computer it runs on.",
      picture: "WhatsNewChats",
      pictureLabel: "The list of chats"
    ),
  ]

  /// Whether this account can use it. Asked each time, never kept.
  @MainActor var isAvailable: Bool {
    id != "free-models" || AccountCloudStore.shared.account?.freeModels?.available == true
  }

  @MainActor static var available: [WhatsNewPage] { all.filter(\.isAvailable) }
}

/// What this phone has shown. Kept on the phone.
enum WhatsNewSeen {
  private static let seenKey = "ade.whatsNew.seen.v1"
  private static let openedKey = "ade.whatsNew.openedAt.v1"
  private static let showDays = 21.0
  private static let gapDays = 7.0
  private static let pagesAtOnce = 2

  /// A new install starts with every page seen: to them all of it is new.
  /// Call at launch before `SyncService` exists (`InstallHistory`).
  static func seedIfNeeded(_ defaults: UserDefaults = .standard, keychain: KeychainService = KeychainService()) {
    guard defaults.object(forKey: seenKey) == nil,
          let ranBefore = InstallHistory.ranBefore(defaults, keychain: keychain) else { return }
    defaults.set(ranBefore ? [] : WhatsNewPage.all.map(\.id), forKey: seenKey)
  }

  /// The pages to open by itself now, or none.
  @MainActor static func due(now: Date = Date(), _ defaults: UserDefaults = .standard) -> [WhatsNewPage] {
    guard let seen = defaults.stringArray(forKey: seenKey) else { return [] }
    let openedAt = defaults.double(forKey: openedKey)
    guard now.timeIntervalSince1970 - openedAt > gapDays * 86_400 else { return [] }
    let day = DateFormatter()
    day.locale = Locale(identifier: "en_US_POSIX")
    day.dateFormat = "yyyy-MM-dd"
    let fresh = WhatsNewPage.available.filter { page in
      guard !seen.contains(page.id), let added = day.date(from: page.added) else { return false }
      return now.timeIntervalSince(added) < showDays * 86_400
    }
    return Array(fresh.prefix(pagesAtOnce))
  }

  static func markSeen(_ page: WhatsNewPage, _ defaults: UserDefaults = .standard) {
    let seen = defaults.stringArray(forKey: seenKey) ?? []
    if !seen.contains(page.id) { defaults.set(seen + [page.id], forKey: seenKey) }
  }

  /// It opened by itself: the next time is a week away.
  static func markOpened(now: Date = Date(), _ defaults: UserDefaults = .standard) {
    defaults.set(now.timeIntervalSince1970, forKey: openedKey)
  }
}

/// One opening of the sheet, with the pages it was opened for.
struct WhatsNewShowing: Identifiable {
  let id = UUID()
  let pages: [WhatsNewPage]
}

struct WhatsNewSheet: View {
  let pages: [WhatsNewPage]
  @State private var index = 0
  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private var isLast: Bool { index >= pages.count - 1 }

  var body: some View {
    VStack(spacing: 0) {
      TabView(selection: $index) {
        ForEach(Array(pages.enumerated()), id: \.element.id) { offset, page in
          WhatsNewPageView(page: page).tag(offset)
        }
      }
      .tabViewStyle(.page(indexDisplayMode: .never))
      VStack(spacing: 18) {
        if pages.count > 1 {
          HStack(spacing: 7) {
            ForEach(pages.indices, id: \.self) { dot in
              Capsule()
                .fill(dot == index ? ADEColor.textPrimary : ADEColor.textPrimary.opacity(0.2))
                .frame(width: dot == index ? 18 : 6, height: 6)
            }
          }
          .accessibilityHidden(true)
        }
        Button(isLast ? "Done" : "Next") {
          if isLast {
            dismiss()
          } else {
            withAnimation(reduceMotion ? nil : .snappy) { index += 1 }
          }
        }
        .buttonStyle(ADEKitButtonStyle(prominent: true, wide: true))
      }
      .padding(.horizontal, 24)
      .padding(.bottom, 16)
      .animation(reduceMotion ? nil : .snappy, value: index)
    }
    .overlay(alignment: .topTrailing) {
      Button { dismiss() } label: {
        Image(systemName: "xmark")
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(.white)
          .frame(width: 32, height: 32)
          .background(.black.opacity(0.35), in: Circle())
          .frame(width: 44, height: 44)
      }
      .accessibilityLabel("Close")
      .padding(10)
    }
    .background(ADEColor.pageBackground.ignoresSafeArea())
    .presentationDetents([.large])
    .presentationDragIndicator(.hidden)
    .onAppear { markShown() }
    .onChange(of: index) { _, _ in markShown() }
  }

  private func markShown() {
    if pages.indices.contains(index) { WhatsNewSeen.markSeen(pages[index]) }
  }
}

private struct WhatsNewPageView: View {
  let page: WhatsNewPage
  /// The tour's tile colour on the desktop (`TourFinishCard`).
  private static let plate = Color(red: 0x2C / 255.0, green: 0x22 / 255.0, blue: 0x52 / 255.0)
  private static let screen = UnevenRoundedRectangle(topLeadingRadius: 26, topTrailingRadius: 26, style: .continuous)

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      // The screen stands on the plate's bottom edge.
      Image(page.picture)
        .resizable()
        .scaledToFit()
        .clipShape(Self.screen)
        .overlay(Self.screen.strokeBorder(.white.opacity(0.22), lineWidth: 1))
        .padding(.top, 60)
        .padding(.horizontal, 28)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
      .background(Self.plate)
      .clipped()
      .accessibilityElement()
      .accessibilityLabel(page.pictureLabel)
      VStack(alignment: .leading, spacing: 8) {
        Text(page.headline)
          .font(.system(.title, design: .serif))
          .foregroundStyle(ADEColor.textPrimary)
        Text(page.sentence)
          .font(.body)
          .foregroundStyle(ADEColor.textSecondary)
          // Keeps the picture in one place from page to page.
          .lineLimit(3, reservesSpace: true)
      }
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, 24)
      .padding(.vertical, 24)
    }
  }
}
