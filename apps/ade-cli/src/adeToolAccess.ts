/**
 * The ADE tools (`ade/actions/call` by tool name, `adeRpcServer.ts`) that only
 * read. Here, apart from the server, so the brain's door for calls from other
 * machines (`cli.ts`, the freeze before a cloud computer's sleep or delete)
 * reads it without loading the server.
 */
export const READ_ONLY_ADE_TOOLS: ReadonlySet<string> = new Set([
  "check_conflicts",
  "preview_scene",
  "read_remote_caller_capture",
  // A chat on another machine asking which checkout here holds its work copy.
  "find_remote_work_copy",
  "list_ade_actions",
  "get_ade_action_status",
  "stream_events",
  "get_lane_status",
  "get_lane_conflict_state",
  "list_lanes",
  "get_link_ownership",
  "git_get_sync_status",
  "git_list_branches",
  "git_get_user_identity",
  "prs_list_open",
  "list_stashes",
  "get_pr_health",
  "pr_get_checks",
  "pr_get_review_comments",
  "get_cto_state",
  "readHistory",
  "searchMemory",
  "listChats",
  "getChatStatus",
  "readChatTranscript",
  "getLinearQuickView",
  "getLinearIssuePickerData",
  "searchLinearIssues",
  "getLinearIssueComments",
  "get_environment_info",
  "list_computer_use_artifacts",
  "list_broken_computer_use_artifacts",
  "review_computer_use_artifact",
  "get_computer_use_backend_status",
]);
