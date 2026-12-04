import XCTest
@testable import ADE

/// The direct client sends the account's GitHub token with every page it
/// follows, so a next page on another host must never be followed.
final class GitHubDirectClientTests: XCTestCase {
  func testNextPageIsFollowedOnlyOnTheGitHubAPIHost() {
    let api = "api.github.com"
    let cases: [(link: String?, expected: String?)] = [
      (#"<https://api.github.com/repos/o/r/pulls?page=2>; rel="next", <https://api.github.com/repos/o/r/pulls?page=5>; rel="last""#,
       "https://api.github.com/repos/o/r/pulls?page=2"),
      (#"<https://api.github.com/repos/o/r/pulls?page=1>; rel="prev", <https://api.github.com/repos/o/r/pulls?page=3>; rel="next""#,
       "https://api.github.com/repos/o/r/pulls?page=3"),
      (#"<https://evil.example/steal?page=2>; rel="next""#, nil),
      (#"<https://api.github.com.evil.example/x?page=2>; rel="next""#, nil),
      (#"<http://api.github.com/repos/o/r/pulls?page=2>; rel="next""#, nil),
      (#"<https://api.github.com/repos/o/r/pulls?page=5>; rel="last""#, nil),
      (nil, nil),
    ]
    for (index, item) in cases.enumerated() {
      XCTAssertEqual(githubNextPageURL(item.link, apiHost: api)?.absoluteString, item.expected, "case \(index)")
    }
  }

  func testDiagnoseRepositoriesAccessCoversAllFiveCausesAndCleanRepos() {
    let full: [String: String] = ["metadata": "read", "contents": "write", "pull_requests": "write", "issues": "write"]
    let installations: [String: Any] = [
      "installations": [
        ["id": 10, "account": ["login": "clean-org", "type": "Organization"], "repository_selection": "all", "permissions": full],
        ["id": 11, "account": ["login": "sel-org", "type": "Organization"], "repository_selection": "selected", "permissions": full],
        ["id": 12, "account": ["login": "ro-user", "type": "User"], "repository_selection": "all", "permissions": ["metadata": "read", "contents": "read"]],
        ["id": 13, "account": ["login": "pending-org", "type": "Organization"], "repository_selection": "all", "permissions": ["metadata": "read", "contents": "read"]],
        ["id": 14, "account": ["login": "paused-org", "type": "Organization"], "repository_selection": "all", "permissions": full, "suspended_at": "2026-12-01T00:00:00Z"],
      ],
    ]
    let selected: [Int: (fullNames: Set<String>, truncated: Bool)] = [
      11: (["sel-org/in-list"], false),
    ]
    let repos: [GitHubDirectRepoRef] = [
      ("clean-org", "good"),
      ("sel-org", "in-list"),
      ("missing-org", "no-app"),
      ("sel-org", "not-selected"),
      ("ro-user", "read-only"),
      ("pending-org", "org-pending"),
      ("paused-org", "suspended"),
    ].compactMap { GitHubDirectRepoRef(owner: $0.0, name: $0.1) }
    let diagnosis = githubDiagnoseRepositoriesAccess(
      repos: repos,
      installations: installations,
      selectedReposByInstallation: selected
    )
    XCTAssertEqual(diagnosis.checkedCount, 7)
    XCTAssertFalse(diagnosis.incomplete)
    XCTAssertEqual(diagnosis.issues.map(\.cause), [
      .appNotInstalled,
      .repoNotSelected,
      .missingPermissions,
      .orgApprovalPending,
      .installationSuspended,
    ])

    let truncated = githubDiagnoseRepositoriesAccess(
      repos: [GitHubDirectRepoRef(owner: "later-org", name: "repo")!],
      installations: installations,
      selectedReposByInstallation: [:],
      installationsTruncated: true
    )
    XCTAssertTrue(truncated.issues.isEmpty)
    XCTAssertTrue(truncated.incomplete)
  }
}
