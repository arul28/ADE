import SwiftUI
import UIKit

#if DEBUG
enum LaneSharePreviewFixtures {
  static let now = Date().timeIntervalSince1970 * 1000

  static var shares: [LaneShareGivenEntry] {
    var collaborate = LaneSharePreset.collaborate.rights
    collaborate.limits.endsAt = now + 6 * 86_400_000
    return [
      LaneShareGivenEntry(
        grantId: "ls_00000000000000000000000000000001", laneId: "lane-1", receiverEmail: "maya@studio.dev",
        state: "active", endsAt: collaborate.limits.endsAt, link: "https://ade-app.dev/open?type=lane-share&id=ls_1",
        rights: collaborate, usage: LaneShareUsage(total: 31, today: 12, messagesLeftToday: 38, messagesLeftTotal: nil, dailyResetAt: nil),
        connectedDevices: 1
      ),
      LaneShareGivenEntry(
        grantId: "ls_00000000000000000000000000000002", laneId: "lane-1", receiverEmail: "sam.okafor@example.com",
        state: "pending", inviteExpiresAt: now + 20 * 3_600_000, link: "https://ade-app.dev/open?type=lane-share&id=ls_2",
        rights: LaneSharePreset.watch.rights, usage: LaneShareUsage(total: 0, today: 0, messagesLeftToday: nil, messagesLeftTotal: nil, dailyResetAt: nil)
      ),
      LaneShareGivenEntry(
        grantId: "ls_00000000000000000000000000000003", laneId: "lane-1", receiverEmail: "ci-bot@example.com",
        state: "active", rights: LaneSharePreset.watch.rights, createdBy: "agent"
      ),
    ]
  }

  static let target = LaneShareTarget(
    machine: ProjectCopyMachine(id: "", name: "Mac Studio", projectId: nil, rootPath: nil),
    laneId: "lane-1",
    navigationLaneId: "lane-1",
    laneName: "checkout-redesign"
  )

  @MainActor
  static func model() -> LaneShareSheetModel {
    LaneShareSheetModel(
      target: target,
      sync: SyncMenuSafePublisher.shared.service,
      list: LaneShareListResult(shares: shares, cliTyping: LaneShareCliTyping(available: true, reason: nil)),
      frozen: true
    )
  }

  /// Settings › Sharing across two computers.
  @MainActor
  static func sharingPage() -> (SharingEverywhereStore, [ProjectCopyMachine]) {
    let studio = target.machine
    let laptop = ProjectCopyMachine(id: "fleet-laptop", name: "MacBook Air", projectId: "p", rootPath: nil)
    var studioShares = shares
    for index in studioShares.indices { studioShares[index].laneLabel = "checkout-redesign" }
    let laptopShare = LaneShareGivenEntry(
      grantId: "ls_00000000000000000000000000000009", laneId: "lane-9", receiverEmail: "jo@example.com",
      state: "active", laneLabel: "perf-pass", rights: LaneSharePreset.comment.rights
    )
    let store = SharingEverywhereStore(
      machines: [studio, laptop],
      reads: [
        "": .init(value: LaneShareListResult(shares: studioShares), done: true),
        "fleet-laptop": .init(value: LaneShareListResult(shares: [laptopShare]), done: true),
      ],
      frozen: true
    )
    return (store, [studio, laptop])
  }
}

/// Fixture screens for the simulator:
///
///     xcrun simctl launch <udid> com.ade.ios -adePreviewScreen duo-lane-share
enum LaneSharePreviews {
  @MainActor
  static func view(_ name: String) -> AnyView? {
    switch name {
    case "duo-lane-share":
      return AnyView(LaneShareSheetFixture())
    case "duo-lane-share-person":
      return AnyView(NavigationStack {
        LaneSharePersonScreen(model: LaneSharePreviewFixtures.model(), grantId: "ls_00000000000000000000000000000001")
      })
    case "duo-lane-share-pending":
      return AnyView(NavigationStack {
        LaneSharePersonScreen(model: LaneSharePreviewFixtures.model(), grantId: "ls_00000000000000000000000000000002")
      })
    case "duo-lane-share-more":
      return AnyView(LaneShareRightsFixture())
    case "duo-settings-sharing":
      let (store, machines) = LaneSharePreviewFixtures.sharingPage()
      return AnyView(NavigationStack {
        SettingsSharingPage(syncService: SyncMenuSafePublisher.shared.service, store: store, machines: machines)
      })
    case "duo-lane-share-header":
      return AnyView(LaneShareHeaderFixture())
    default:
      return nil
    }
  }
}

private struct LaneShareSheetFixture: View {
  @State private var model = LaneSharePreviewFixtures.model()
  var body: some View {
    Color(.systemBackground).ignoresSafeArea().sheet(isPresented: .constant(true)) {
      LaneShareSheet(target: LaneSharePreviewFixtures.target, model: model)
    }
  }
}

private struct LaneShareRightsFixture: View {
  @State private var rights = LaneSharePreset.collaborate.rights
  var body: some View {
    NavigationStack {
      LaneShareRightsEditor(rights: $rights, cliTyping: LaneShareCliTyping(available: true, reason: nil))
    }
  }
}

/// The chat header mark: shared, and shared with a guest here now.
private struct LaneShareHeaderFixture: View {
  var body: some View {
    NavigationStack {
      List {
        Section("Shared, nobody here") {
          HStack { Text("checkout-redesign"); Spacer(); LaneShareHeaderButton(state: .init(target: LaneSharePreviewFixtures.target, people: 2, present: false)) }
        }
        Section("A guest is here now") {
          HStack { Text("checkout-redesign"); Spacer(); LaneShareHeaderButton(state: .init(target: LaneSharePreviewFixtures.target, people: 2, present: true)) }
        }
      }
      .navigationTitle("Chat header")
      .toolbar {
        ToolbarItem(placement: .topBarTrailing) {
          LaneShareHeaderButton(state: .init(target: LaneSharePreviewFixtures.target, people: 2, present: true), inToolbar: true)
        }
      }
    }
  }
}

#Preview("Share sheet") {
  Color.clear.sheet(isPresented: .constant(true)) {
    LaneShareSheet(target: LaneSharePreviewFixtures.target, model: LaneSharePreviewFixtures.model())
  }
}

#Preview("Person") {
  let model = LaneSharePreviewFixtures.model()
  return NavigationStack {
    LaneSharePersonScreen(model: model, grantId: "ls_00000000000000000000000000000001")
  }
}

#Preview("More options") {
  NavigationStack {
    LaneShareRightsEditor(rights: .constant(LaneSharePreset.collaborate.rights), cliTyping: nil)
  }
}
#endif
