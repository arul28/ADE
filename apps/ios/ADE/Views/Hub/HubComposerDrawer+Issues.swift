import SwiftUI

extension HubInlineComposer {
  // MARK: Issue context
  //
  // Which machine: the pickers read this phone's focused machine (its active
  // project for GitHub), and a chat there links the issues through the chat's
  // own scope (`workLinkLaunchIssues`). Another machine's project gets no
  // issue rows until its pickers are machine-scoped (Work's rule). On DAEX
  // Cloud the issues ride the start's first message through the account
  // (`contextAttachments`, no pin), or a cloud lane's computer links them.

  /// The picked project is the focused machine's active one.
  var pickedIsFocusedActiveProject: Bool {
    pickedMachineKey == nil && !pickedProjectId.isEmpty && pickedProjectId == syncService.activeProjectId
  }

  /// DAEX Cloud with the account project this phone's active project checks out.
  var pickedCloudMatchesActiveProject: Bool {
    pickedAccountCloud && syncService.accountProjectForActiveProject()?.id == pickedProjectId
  }

  var hubLinearIssuesAvailable: Bool {
    guard syncService.linearConnected else { return false }
    // The picker reads Linear through this phone's computer, else through the
    // account (`linearReadsThroughAccount`); with neither it could only fail.
    if pickedAccountCloud {
      return sessionMode == .chat
        && (syncService.linearReadsThroughAccount
          || (syncService.connectionState == .connected && syncService.projectHostIsLive))
    }
    return pickedIsFocusedActiveProject && syncService.canInvokeRemoteAction("lanes.attachLinearIssueToSession")
  }

  var hubGitHubIssuesAvailable: Bool {
    guard sessionMode == .chat, syncService.supportsGitHubIssuesPane,
          let activeId = syncService.activeProjectId,
          syncService.githubIssuesMenuProjectIds.contains(activeId) else { return false }
    if pickedAccountCloud { return pickedCloudMatchesActiveProject }
    return pickedIsFocusedActiveProject && syncService.canInvokeRemoteAction("lanes.attachGitHubIssueToSession")
  }

  /// DAEX Cloud with no computer of yours on this project: one short line.
  var hubGitHubIssuesNeedComputer: Bool {
    pickedAccountCloud && sessionMode == .chat && !hubGitHubIssuesAvailable
  }
}
