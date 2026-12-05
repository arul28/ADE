import { THREAD_COMMENT_ACTION_NAMES } from "./threadComments";
import type { SyncFileRequest, SyncRemoteCommandAction } from "./types";
import { PROVIDER_ACCOUNT_REMOTE_COMMAND_ACTIONS } from "./types/sync";

export const MOBILE_SYNC_COMPATIBILITY_CONTRACT_VERSION = 1;

/**
 * The oldest iPhone build this computer talks to. Hosts refuse older builds
 * at hello with `protocol_version_mismatch` / `updateTarget: "client"`, which
 * every shipped build shows as "Update ADE on this iPhone". Raise it only up
 * to a build the normal ADE app (com.ade.ios) already has: betas ship this
 * value to machines first, and the normal app only updates at a stable
 * release (see the release skill's "iPhone minimum" rule).
 *
 * App Store Connect numbers builds per marketing version (`CFBundleVersion`
 * restarts for each `CFBundleShortVersionString`), so the gate compares the
 * pair: an older marketing version is refused, a newer one is always let in,
 * and the same one is compared by build.
 *
 * Local Xcode builds report the project's own `CURRENT_PROJECT_VERSION`
 * (apps/ios/ADE.xcodeproj); release builds pass the App Store Connect number
 * instead. Keep the project's number at or above this minimum, or every brain
 * refuses a simulator build made from the same source.
 */
export const MIN_SUPPORTED_MOBILE_APP_VERSION = "1.1.10";
export const MIN_SUPPORTED_MOBILE_APP_BUILD = 5;

function compareMarketingVersions(a: string, b: string): number {
  const left = a.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const right = b.split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * True for an iPhone build older than the minimum. Peers that send no build
 * (desktop machines, the web client) are never refused, and neither is a
 * build string that is not a whole number.
 */
export function isMobileAppBuildTooOld(peer: {
  platform?: string | null;
  appVersion?: string | null;
  appBuild?: string | null;
}): boolean {
  if (peer.platform !== "iOS") return false;
  const buildText = peer.appBuild?.trim() ?? "";
  if (!/^\d+$/.test(buildText)) return false;
  const version = peer.appVersion?.trim() ?? "";
  if (/^\d+(\.\d+)*$/.test(version)) {
    const order = compareMarketingVersions(version, MIN_SUPPORTED_MOBILE_APP_VERSION);
    if (order !== 0) return order < 0;
  }
  return Number.parseInt(buildText, 10) < MIN_SUPPORTED_MOBILE_APP_BUILD;
}

// Additive capabilities that newer mobile clients may feature-detect from
// hello_ok.features.commandRouting.actions. They must not become part of the
// required set below, because older mobile builds do not implement them.
export const MOBILE_SYNC_OPTIONAL_REMOTE_COMMAND_ACTIONS = [
  // Text for a running agent CLI, typed only at a free prompt (held on the
  // host while the CLI is mid-turn). Optional: a phone falls back to the
  // terminal's raw input against a brain without it.
  "chat.typeIntoCli",
  // Run a chat reply's shell code block in a new terminal of that chat.
  // Optional: a client hides or refuses Run against a brain without it.
  "work.runShellBlock",
  // Single-RTT live chat open bundle (history + summary/aiStatus/config/slash commands).
  // Optional: older brains omit it and clients fall back to individual reads.
  "chat.openBundle",
  // Reorder one staged message. Optional: a phone hides the reorder controls
  // against a brain that does not advertise it.
  "chat.moveSteer",
  // This machine's last-used chat model and settings, to seed a new chat.
  // Optional: against an older brain the phone keeps its own last choice.
  "chat.getLaunchDefaults",
  // Machine inventory detail (provider accounts and saved Custom harness
  // presets, with their bound state). The phone's model picker lists the
  // machine's custom harnesses from it, and hides that section against an
  // older host that omits the action.
  "account.getMachineInventory",
  // New-lane launches owned by the brain. Optional: a phone falls back to the
  // chained lanes.create → chat.create flow against a brain without them.
  "chat.startLaunch",
  "chat.getLaunch",
  "chat.listLaunches",
  "chat.cancelLaunch",
  "chat.retryLaunch",
  "chat.startLaunchNow",
  "chat.queueLaunchMessage",
  "cto.startLinearMobileOAuth",
  "cto.completeLinearMobileOAuth",
  "cto.setLinearToken",
  "cto.clearLinearToken",
  // Linear pane: live counts, custom views, detail read with relations, and
  // inline issue edits. Optional: an older brain omits them and the phone
  // keeps the read-only pane.
  "cto.getLinearIssue",
  "cto.updateLinearIssue",
  // Issue viewer: Linear comments, and GitHub issues read and edited the way
  // the desktop's Issues tab does. Optional: an older brain omits them.
  "cto.createLinearIssueComment",
  "github.getRepoIssueSummary",
  "github.listRepoIssueList",
  "github.listIssueComments",
  "github.getIssueWriteAccess",
  "github.listRepoMilestones",
  "github.updateIssue",
  "github.commentOnIssue",
  "github.createIssue",
  "github.listIssueTemplates",
  "github.listIssueTypes",
  "cto.createLinearIssue",
  "cto.getLinearIssueCreateOptions",
  "cto.listLinearProjectMilestones",
  "cto.uploadLinearFile",
  "cto.countLinearIssues",
  "cto.getLinearCustomViews",
  // Linear's display settings, rail lists and documents.
  // Optional: an older brain has none, and the phone uses Linear's defaults.
  "cto.getLinearViewPreferences",
  "cto.updateLinearViewPreferences",
  "cto.getLinearRailData",
  "cto.getLinearDocument",
  // Whether the CTO thread is blocked on the user. The CTO chat is hidden from
  // every session roster, so the phone cannot derive this from its chat list —
  // it must ask. Optional so a phone on a newer build simply never lights the
  // dot against an older brain.
  "cto.getAttention",
  // The CTO's "Waiting on you" lines. Optional: an older brain has none, and
  // the phone then shows no card.
  "cto.getNeeds",
  // "Update & restart" for this machine, the phone's twin of the desktop's
  // button (`machineUpdateRemoteCommands.ts`). Optional: a phone keeps
  // "Update ADE on that computer" against a brain that predates them.
  "machine.updateImpact",
  "machine.updateAndRestart",
  // The project's CTO home machine (account setting `cto.homeMachine`), so a
  // phone reaches the one CTO wherever it lives. Optional: an older brain
  // leaves the phone on its primary machine's CTO.
  "cto.getHomeMachine",
  "cto.setHomeMachine",
  // How new lanes start in the project (account setting `lanes.newLaneDefaults`).
  // Optional: against an older brain the phone keeps its own default choice.
  "lanes.getNewLaneDefaults",
  "lanes.setNewLaneDefaults",
  // Session lifecycle. The phone gates its settle/snooze affordances on these
  // appearing in hello_ok.features.commandRouting.actions, so they must be
  // advertised — but they stay OPTIONAL: shipped builds predating the feature
  // would otherwise be flipped into "limited" mode against a newer host.
  "session.settleSessions",
  "session.unsettleSessions",
  "session.setSettleOverride",
  "session.snoozeSession",
  "session.wakeSession",
  "session.clearWokeMarker",
  // Work-board drags. Optional so a phone on an older build simply has no
  // board drag against a newer brain, and an older brain omits the actions
  // instead of flipping a newer phone into "limited".
  "session.moveOnBoard",
  "session.undoBoardMove",
  // Subagent takeover. The phone hides Take over / Keep reporting / Demote /
  // Promote unless `chat.setSpawnKind` is advertised. Optional so an older
  // phone against a newer host does not go limited, and an older host simply
  // omits the actions.
  "chat.setSpawnKind",
  "chat.dismissSubagentTakeoverPrompt",
  // Metadata regeneration is an explicit chat affordance. Optional so older
  // phones can keep their connection and simply omit the newer action.
  "chat.regenerateSessionMetadata",
  // Composer @-mention suggestions (chats, lanes, terminals, PRs, machines).
  // Optional: the phone shows file suggestions only when an older brain
  // omits it.
  "chat.listMentionSuggestions",
  // Usage-limit "Resume now". The phone hides the button unless the host
  // advertises this action, and a viewer-role tap is refused with the standard
  // policy message rather than silently doing nothing. Optional so an older
  // phone does not go limited against a newer host, and an older host simply
  // omits the action.
  "chat.resumeUsageLimitNow",
  // Usage-limit "Continue on <account>". Optional for the same reason as
  // Resume now: older phones keep their connection and simply omit the button.
  "chat.continueUsageLimitOnAlternate",
  // Account switch from the chat's account row. Optional so older phones keep
  // their connection and simply have no switcher.
  "chat.switchAccount",
  // The Brain page's fallback chain editor. Optional: an older brain leaves
  // that section unavailable instead of putting the phone in limited mode.
  "chat.getFallbackChain",
  "chat.setFallbackChain",
  // GitHub Stacked PRs are in public preview. Mobile clients can expose these
  // actions as they adopt stack management without limiting older builds.
  "prs.listGithubStacks",
  "prs.syncGithubStacks",
  "prs.createGithubStack",
  "prs.addGithubStackPullRequests",
  "prs.unstackGithubStack",
  "prs.linkChatSession",
  "prs.unlinkChatSession",
  "prs.linkChatStack",
  "prs.listChatSessionsForPr",
  "prs.getStackLinkOffer",
  // PR Watch / Ship. Optional: an older host simply has no watch.
  "prs.setChatWatch",
  "prs.getChatWatches",
  // GitHub tab filters that search GitHub, and PR assignees. Optional: an
  // older host filters loaded rows only and shows assignees read-only.
  "prs.listGitHubFilterOptions",
  "prs.searchGitHubPrs",
  "prs.setAssignees",
  // Restart agent session. Optional: an older host simply lacks it.
  "chat.restartSession",
  // Session menu "Hand off ▸ Auto handoff…". Optional: the phone hides the
  // item unless all three are advertised, and an older host simply omits them.
  "automations.list",
  "automations.saveDraft",
  "automations.deleteRule",
  // A chat's sign-in card on the phone: an agent CLI's or Antigravity's own
  // sign-in on the chat's machine. Optional: an older host answers the card
  // with "cannot do this from the phone yet".
  "ai.cliLoginStart",
  "ai.cliLoginStatus",
  "ai.cliLoginSubmitCode",
  "ai.cliLoginCancel",
  "ai.antigravitySignInStart",
  "ai.antigravitySignInStatus",
  "ai.antigravitySignInComplete",
  "ai.antigravitySignInCancel",
  // The Free page's "Get free models": ADE's pinned OpenCode on the chat's
  // machine. Optional: an older host leaves the page without a download.
  "ai.pinnedToolStatus",
  "ai.pinnedToolDownload",
  // Cursor Cloud watch/open. iOS and the web client presence-gate inbound
  // sync on these; optional so an older phone against a newer host does not
  // go limited, and an older host simply omits the actions.
  "ai.openCursorCloudChat",
  "ai.watchCursorCloudMirror",
  "ai.listCursorCloudRepositories",
  "ai.listCursorCloudAgents",
  "ai.listCursorCloudRuns",
  "ai.createCursorCloudRun",
  "ai.getCursorCloudLaneSecretNames",
  "ai.archiveCursorCloudAgent",
  "ai.unarchiveCursorCloudAgent",
  "ai.deleteCursorCloudAgent",
  "ai.getCursorCloudAgent",
  "ai.getCursorAgentUsage",
  "ai.listCursorCloudArtifacts",
  "ai.downloadCursorCloudArtifact",
  "ai.cursorCloudStreamRun",
  "ai.cancelCursorCloudRun",
  "ai.cursorCloudFollowUp",
  // Cursor Cloud fleet view. The phone gates its Cloud pane affordances on
  // these; optional so an older brain simply omits the pane instead of going
  // limited.
  "ai.cursorCloudFleet",
  "ai.getCursorCloudFleet",
  // The phone's ADE Cloud page; optional so an older brain simply omits it.
  "cloud.read",
  "cloud.write",
  // A kept ADE Cloud lane moved to this machine (ADE Web and the phone pin it); an older brain omits them.
  "cloud.previewKeptLaneRestore",
  "cloud.restoreKeptLane",
  "cloud.getKeptLaneRestore",
  // The phone's lane sharing (share sheet, Settings › Sharing), on the lane's
  // own machine. Optional: an older brain omits them and the phone hides Share.
  "laneShare.list",
  "laneShare.create",
  "laneShare.updateRights",
  "laneShare.revoke",
  "laneShare.resendInvite",
  // The account's sign-ins (Settings › Providers and the ADE Cloud page on the
  // phone and the web app); optional so an older brain simply omits them.
  "providerLogins.status",
  "providerLogins.captureNow",
  "providerLogins.use",
  "providerLogins.setCloud",
  "providerLogins.setCloudAll",
  "providerLogins.setCloudBalance",
  "providerLogins.remove",
  "providerLogins.setOnComputer",
  "providerLogins.chooseComputers",
  "providerLogins.signOutEverywhere",
  // Per-computer opt-out of account-shared GitHub credentials (gh / PAT).
  // Optional: an older brain omits it and clients say "Update DAEX there to change this".
  "github.setAccountCredentialOnComputer",
  // The ADE Cloud iPhone's pane on the phone and in ADE Web, through the
  // chat's brain. Optional so an older brain simply omits the pane.
  "cloudPhone.status",
  "cloudPhone.view",
  "cloudPhone.start",
  "cloudPhone.stop",
  "cloudPhone.keepAlive",
  "cloudPhone.screenshot",
  "ai.cursorCloudResolveLane",
  "ai.cursorCloudPullIntoLane",
  "ai.cursorCloudStopRun",
  // Cloud agents (Devin Cloud and Cursor Cloud). The web client's Cloud
  // agents panel rides these; optional so an older host simply omits it.
  "ai.listCloudAgents",
  "ai.openCloudAgent",
  "ai.stopCloudAgent",
  "ai.archiveCloudAgent",
  "ai.launchCloudAgent",
  // Per-project prompt stash. iOS gates the overflow-menu items on these
  // descriptors so an older brain simply omits stash instead of going limited.
  "chat.listDrafts",
  "chat.createDraft",
  "chat.deleteDraft",
  "chat.updateDraft",
  "chat.claimDraft",
  // Thread comments. An older brain omits them, and the phone hides the chip.
  ...THREAD_COMMENT_ACTION_NAMES.map((action) => `chat.${action}` as const),
  // Sources favicons improve the compact phone Sources list; older hosts keep
  // working with the domain-initial fallback.
  "chat.resolveSourceFavicons",
  // MCP Apps. Optional: against an older host the phone shows the app card's
  // fallback text instead of the app.
  "chat.getMcpApp",
  "chat.mcpAppRequest",
  // Read-only Work tools pane (active tool, browser tabs, App Control, latest
  // frame). Optional because the phone simply shows no lane tool chips when
  // the brain does not advertise it — an older brain must not be flipped to
  // "limited" over a few chips, and a chat-only runtime never builds the
  // aggregator at all.
  "workTools.getLaneState",
  "workTools.readObservationPreview",
  // Close one of the lane's browser tabs from the phone. Optional: an older
  // brain omits it and the phone's tab rows stay read-only.
  "workTools.closeBrowserTab",
  // A browser tab's live picture, and a tap or typing into it. Optional: an
  // older brain omits them and the phone shows the last screenshot instead.
  "workTools.readBrowserTabFrame",
  "workTools.sendBrowserTabInput",
  // The lane's dev servers, and opening one in a background desktop tab to
  // watch from the phone. Optional: an older brain omits them and the phone
  // hides its Dev servers list.
  "workTools.listDevServers",
  "workTools.openBrowserTab",
  // A person watching a screen here keeps a DAEX Cloud computer awake. Optional:
  // an older brain omits it and stops by its own idle rule.
  "workTools.noteWatching",
  // Edit your own PR comment. Optional: the phone hides Edit against an older brain.
  "prs.updateComment",
  // A skill chip's SKILL.md, read from the chat's machine. Optional: an older
  // brain omits it and the chip stays a plain label.
  "chat.getSkillInstructions",
  // Proof a chat cites, read from the machine that owns the chat. Optional: an older
  // host omits it and the web client reports the proof as unreadable, not missing.
  "computerUse.listArtifacts",
  // Mac Desktop over the sync socket. `getStatus` and the two
  // stream-subscription calls are read-only and viewer-allowed; `start`/`stop`
  // create and destroy a host display, so they are controller-only like the
  // takeover calls below. The phone calls `start` from its Off card, and the
  // takeover calls when the user takes control; it never calls `stop`.
  // Optional because a host with no Mac Desktop service — or a chat-only
  // runtime — registers none of them, and clients then keep the still-image
  // fallback.
  "macDesktop.getStatus",
  "macDesktop.start",
  "macDesktop.stop",
  "macDesktop.streamSubscribe",
  "macDesktop.streamUnsubscribe",
  // One accessibility observation for a viewer's frozen inspect mode.
  // Optional: a phone hides Inspect on this surface against an older host,
  // and the viewer keeps working.
  "macDesktop.observe",
  // A watch-only viewer's Stop for the lane's Windows screen: `stopPrivate`
  // (private screen only, older phones) and `stopSeat` (either seat). Never a
  // Mac lane's display. Optional: the phone shows no Stop when the host does
  // not advertise them.
  "macDesktop.stopPrivate",
  "macDesktop.stopSeat",
  // Web takeover. Controller-only (never viewer-allowed), and advertised as
  // optional so a phone on an older build — or the phone at all, which is
  // view-only by product decision — simply never calls them. A host with no
  // Mac Desktop service registers none of them.
  "macDesktop.takeControl",
  "macDesktop.returnControl",
  "macDesktop.renewLease",
  "macDesktop.input",
  // App Control live view. Read-only and viewer-allowed. Optional because a
  // chat-only runtime builds no App Control service; the phone then keeps the
  // App Control card's text-only state.
  "appControl.status",
  "appControl.streamSubscribe",
  "appControl.streamUnsubscribe",
  // A frozen inspect view's tap: one host-side hit-test, no screenshot.
  "appControl.inspectPoint",
  // Apple device environment. Optional in both directions: an older brain
  // simply omits them and the phone's Simulator card says the Mac needs an
  // update, rather than a version mismatch flipping the phone to "limited".
  "apple.status",
  "apple.streamTicket",
  "apple.input",
  "apple.invoke",
  "apple.deviceList",
  "apple.deviceCreate",
  "apple.deviceAttach",
  "apple.recordList",
  "apple.recordStart",
  "apple.recordStop",
  // The lane's Android emulator: optional the same way, so a phone or a web
  // tab hides the Android tool on an older brain. Without `streamTicket` (a
  // P1 brain) the viewer shows screenshots in place of the live picture.
  "android.status",
  "android.streamTicket",
  "android.input",
  "android.invoke",
  "android.deviceList",
  "android.recordList",
  "android.recordStart",
  "android.recordStop",
  "android.inspectSnapshot",
  // Draft and auto-merge toggles. The phone hides each control until the
  // host advertises the action, so an older host stays "full".
  "prs.setDraft",
  "prs.setAutoMerge",
  // One archive across lanes, chats, and shells. A phone hides its archive
  // screen until the host advertises these.
  "archive.list",
  "archive.summary",
  "archive.restore",
  "archive.delete",
  // The host's Claude and Codex logins. The phone shows "update ADE" on its
  // AI accounts page until the host advertises them.
  ...PROVIDER_ACCOUNT_REMOTE_COMMAND_ACTIONS,
  // Custom webhook automations: the read-only list and delivery log. Optional
  // so a phone on an older build simply shows no Webhooks pane against a newer
  // host, and an older host — or a runtime with no webhook source wired —
  // omits the actions instead of flipping a newer phone into "limited". A host
  // whose automations are off lists no webhooks.
  "automations.webhookList",
  "automations.webhookListDeliveries",
  "automations.webhookGetDelivery",
] as const satisfies readonly SyncRemoteCommandAction[];

export const MOBILE_SYNC_REQUIRED_REMOTE_COMMAND_ACTIONS = [
  "lanes.presence.announce",
  "lanes.presence.release",
  "lanes.refreshSnapshots",
  "work.listSessions",
  "prs.refresh",
  "lanes.getDetail",
  "work.updateSessionMeta",
  "prs.getMobileSnapshot",
  "prs.getMobileGithubDetail",
  "work.runQuickCommand",
  "work.startCliSession",
  "work.sendToSession",
  "work.stopRuntime",
  "lanes.create",
  "lanes.importBranch",
  "lanes.attach",
  "lanes.listUnregisteredWorktrees",
  "lanes.adoptAttached",
  "lanes.rename",
  "lanes.updateAppearance",
  "lanes.archive",
  "lanes.unarchive",
  "lanes.delete",
  "lanes.listTemplates",
  "lanes.getDefaultTemplate",
  "lanes.getEnvStatus",
  "lanes.initEnv",
  "lanes.applyTemplate",
  "lanes.rebaseStart",
  "lanes.rebasePush",
  "lanes.rebaseRollback",
  "lanes.rebaseAbort",
  "git.listBranches",
  "git.checkoutBranch",
  "git.getChanges",
  "git.getFile",
  "git.getFileHistory",
  "files.writeTextAtomic",
  "git.stageFile",
  "git.stageAll",
  "git.unstageFile",
  "git.unstageAll",
  "git.discardFile",
  "git.restoreStagedFile",
  "git.commit",
  "git.listRecentCommits",
  "git.listCommitFiles",
  "git.getCommitMessage",
  "git.isCommitInLaneHistory",
  "git.revertCommit",
  "git.cherryPickCommit",
  "git.createTag",
  "git.resetToCommit",
  "git.stashPush",
  "git.stashList",
  "git.stashApply",
  "git.stashPop",
  "git.stashDrop",
  "git.fetch",
  "git.pull",
  "git.undoLastHeadChange",
  "git.redoLastHeadChange",
  "git.getSyncStatus",
  "git.sync",
  "git.push",
  "git.getConflictState",
  "git.rebaseContinue",
  "git.rebaseAbort",
  "git.mergeContinue",
  "git.mergeAbort",
  "chat.models",
  "chat.modelCatalog",
  "chat.listSessions",
  "chat.create",
  "chat.launch",
  "chat.getSummary",
  "chat.getTranscript",
  "chat.getChatEventHistory",
  "chat.send",
  "chat.interrupt",
  "chat.stopTask",
  "chat.steer",
  "chat.cancelSteer",
  "chat.editSteer",
  "chat.dispatchSteer",
  "chat.cancelDispatchedSteer",
  "chat.approve",
  "chat.respondToInput",
  "chat.dismissPendingInput",
  "chat.updateSession",
  "cto.ensureSession",
  "cto.getLinearQuickView",
  "cto.getLinearIssuePickerData",
  "cto.searchLinearIssues",
  "cto.getLinearIssueComments",
  "prs.getForLane",
  "prs.createFromLane",
  "prs.land",
  "prs.close",
  "prs.reopen",
  "prs.requestReviewers",
  "prs.rerunChecks",
  "prs.addComment",
  "prs.updateTitle",
  "prs.updateBody",
  "prs.setLabels",
  "prs.submitReview",
  "prs.replyToReviewThread",
  "prs.setReviewThreadResolved",
  "prs.reactToComment",
  "prs.getGitHubSnapshot",
  "prs.getReviewThreads",
  "prs.getActionRuns",
  "prs.getActivity",
  "prs.getDeployments",
  "deeplinks.open",
] as const satisfies readonly SyncRemoteCommandAction[];

export const MOBILE_SYNC_REQUIRED_FILE_REQUEST_ACTIONS = [
  "listWorkspaces",
  "readFile",
  "writeText",
  "createFile",
  "createDirectory",
  "rename",
  "deletePath",
  "quickOpen",
  "searchText",
  "listTree",
  "readArtifact",
] as const satisfies readonly SyncFileRequest["action"][];

export function evaluateMobileSyncCompatibility(
  actions: Iterable<string>,
): { mode: "full" | "limited"; missingActions: string[] } {
  const available = new Set(actions);
  const missingActions = MOBILE_SYNC_REQUIRED_REMOTE_COMMAND_ACTIONS
    .filter((action) => !available.has(action));
  return {
    mode: missingActions.length === 0 ? "full" : "limited",
    missingActions,
  };
}
