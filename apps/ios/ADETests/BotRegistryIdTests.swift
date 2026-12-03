import XCTest
@testable import ADE

/// The project CTO's scout id is shared by every client and the brain: the
/// phone must name the same `cto_…` row the desktop's
/// `ctoBotIdFor(ctoBotScopeFor(...))` names, byte for byte, or it reads and
/// writes another scout. The expected ids were computed by running the
/// desktop's `apps/desktop/src/shared/botRegistry.ts` on these inputs.
final class BotRegistryIdTests: XCTestCase {
  func testProjectCtoIdMatchesDesktop() {
    let cases: [(origin: String?, deviceId: String?, projectId: String?, scope: String, id: String)] = [
      ("https://github.com/arul/ade", "dev-1", "p", "repo:github.com/arul/ade", "cto_ex7bf6hnewagqvthydmn"),
      ("git@github.com:arul/ade.git", nil, nil, "repo:github.com/arul/ade", "cto_ex7bf6hnewagqvthydmn"),
      ("https://GitHub.com/Arul/ADE.git", nil, nil, "repo:github.com/arul/ade", "cto_ex7bf6hnewagqvthydmn"),
      ("ssh://git@github.com/arul/ade.git", nil, nil, "repo:github.com/arul/ade", "cto_ex7bf6hnewagqvthydmn"),
      ("https://user:token@gitlab.example.com:8443/Group/Sub/Repo.git/", nil, nil, "repo:gitlab.example.com/group/sub/repo.git", "cto_nazlow35zzgju4wt2g63"),
      ("github.com:org/repo", nil, nil, "repo:github.com/org/repo", "cto_7hhbstq5gmb7wmnzju5o"),
      ("https://github.com/org/repo?ref=main#x", nil, nil, "repo:github.com/org/repo", "cto_7hhbstq5gmb7wmnzju5o"),
      ("  ", "dev-123", "proj-abc", "local:dev-123:proj-abc", "cto_7mdamqdupspxguhmkl6c"),
      (nil, "Device Ünï", "p 1", "local:Device Ünï:p 1", "cto_a6dnsha7ppfe6nm7pcar"),
      ("nohost", "d", "p", "local:d:p", "cto_74jemxyjopeu5t5atg37"),
    ]
    for entry in cases {
      let scope = BotRegistry.ctoScope(origin: entry.origin, deviceId: entry.deviceId, projectId: entry.projectId)
      XCTAssertEqual(scope, entry.scope, "scope for \(entry.origin ?? "nil")")
      XCTAssertEqual(scope.map(BotRegistry.ctoBotId(scope:)), entry.id, "id for \(entry.scope)")
    }
    XCTAssertNil(BotRegistry.ctoScope(origin: nil, deviceId: nil, projectId: nil))
  }
}
