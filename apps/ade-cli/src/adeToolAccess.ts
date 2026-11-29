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
  // Pins an archived note back into the CTO's notes: a small memory write the server runs
  // like a read. Listed here so an agent on another machine that calls it again and again
  // never keeps this computer awake, and the idle sleep's freeze does not refuse it.
  "recallNote",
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

/** The ADE tools that change something (`adeRpcServer.ts` runs these, the reads above, `spawn_agent` and `ask_user`; it refuses any other name). */
export const MUTATION_ADE_TOOLS: ReadonlySet<string> = new Set([
  "remember",
  "forget",
  "replyNow",
  "noReply",
  "react",
  "setNeed",
  // A chat on another machine deleting its own work copy here.
  "release_remote_work_copy",
  // A chat on another machine whose turn ended letting go of the devices it holds here.
  "release_remote_work_devices",
  // A chat on another machine copying a file into or out of its own work copy here.
  "work_copy_file",
  "create_lane",
  "delete_computer_use_artifacts",
  "link_computer_use_artifacts_to_pr",
  "note_demo_step",
  "prune_broken_computer_use_artifacts",
  "recover_computer_use_artifact",
  "run_ade_action",
  "start_cli_session",
  "send_to_session",
  "import_lane",
  "merge_lane",
  "git_fetch",
  "git_pull",
  "git_push",
  "git_undo_last_head_change",
  "git_redo_last_head_change",
  "git_checkout_branch",
  "commit_changes",
  "stash_push",
  "stash_apply",
  "stash_pop",
  "stash_drop",
  "stash_clear",
  "run_tests",
  "create_pr_from_lane",
  "pr_update_title",
  "pr_update_body",
  "pr_add_comment",
  "rebase_lane",
  "rebase_continue",
  "rebase_abort",
  "pr_rerun_failed_checks",
  "pr_reply_to_review_thread",
  "pr_resolve_review_thread",
  "spawnChat",
  "sendChatMessage",
  "interruptChat",
  "launch_app",
  "interact_gui",
  "screenshot_environment",
  "record_environment",
  "ingest_computer_use_artifacts",
  "spawn_agent"
]);

/**
 * Whether a tool called by name from another machine is work on this computer:
 * a mutation tool, `spawn_agent` or `ask_user`. `run_ade_action` and
 * `work_copy_file` have their own rule (`cloudRemoteUseKind`); an unknown name
 * is refused by the server and is nothing.
 */
export function isAdeToolWrite(name: string): boolean {
  if (name === "run_ade_action" || name === "work_copy_file") return false;
  return MUTATION_ADE_TOOLS.has(name) || name === "spawn_agent" || name === "ask_user";
}

/**
 * Tool writes a chat on another machine sends on its own when its turn ends
 * (it lets go of its work copy or devices here): cleanup, not use, so they
 * never keep a computer awake. The freeze before a sleep still refuses them.
 */
export const CLEANUP_ADE_TOOLS: ReadonlySet<string> = new Set(["release_remote_work_copy", "release_remote_work_devices"]);
