import {
  CHAT_PANE_BUCKETS,
  HEAP_MB_BUCKETS,
  HEAP_PCT_BUCKETS,
  NO_TRANSCRIPT_BUCKET,
  TRANSCRIPT_EVENT_BUCKETS,
  UNKNOWN_BUCKET,
  type BucketTable,
} from "../../../shared/types/rendererMemory";

/** Every label a bucket table can produce, plus the extra ones. */
function bucketLabels(table: BucketTable, ...extra: string[]): Set<string> {
  return new Set([...table.map(([label]) => label), ...extra]);
}
import { isMeaningfulUsageAction } from "../usage/usageStatsStore";
import { ACCOUNT_MACHINE_REFUSAL_CODES } from "../../../shared/accountMachineRefusal";
import { UPDATE_BLOCK_CAUSES } from "../../../shared/updateBlock";
import { ACCOUNT_PUBLISH_FAILURE_CAUSES, AUTO_UPDATE_INSTALL_ABORT_REASONS, PENDING_INSTALL_HANDOFF_STEPS } from "../../../shared/types";
import {
  RENDERER_GONE_ANALYTICS_REASONS,
  RENDERER_GONE_UNKNOWN_REASON,
} from "../../rendererCrashRecovery";
import type { ToolErrorKind } from "../../../shared/types";
import { JEV_FEATURES, JEV_KEY_SKIP_REASONS } from "../../../shared/types/jev";
import { ADE_ACTION_DOMAIN_NAMES } from "../adeActions/domains";
import { APPLE_DEVICE_ANALYTICS_OUTCOMES } from "../../../shared/types/iosSimulator";
import { ANDROID_DEVICE_ANALYTICS_OUTCOMES } from "../../../shared/types/androidEmulator";
import type {
  ProductAnalyticsCapture,
  ProductAnalyticsEventName,
  ProductAnalyticsPropertyValue,
} from "../../../shared/types/productAnalytics";

/** The `jev` daily summary row's counters (`captureDailyJevAnalytics`); numbers only. */
const JEV_DAILY_PROPERTIES = [
  "jev_wanted_count", "jev_ok_count", "jev_cached_count", "jev_breaker_skip_count",
  "jev_answered_free_count", "jev_answered_zen_credit_count", "jev_answered_bonus_count",
  "jev_busy_count", "jev_rate_limited_count", "jev_auth_rejected_count", "jev_timeout_count", "jev_network_count",
  "jev_http_error_count", "jev_bad_response_count", "jev_breaker_open_count", "jev_unsent_input_token_estimate",
  "jev_latency_avg_ms", "jev_slow_count",
  ...JEV_FEATURES.map((feature) => `jev_sent_${feature}`),
  ...JEV_FEATURES.map((feature) => `jev_unsent_${feature}`),
  ...JEV_KEY_SKIP_REASONS.map((reason) => `jev_key_skip_${reason}`),
];

export const DEFAULT_DAILY_BUDGET = 200;
export const DEDUPE_CACHE_LIMIT = 1_000;
export const DEFAULT_DEDUPE_WINDOW_MS = 30_000;
export const MAX_HISTORICAL_EVENT_AGE_MS = 31 * 24 * 60 * 60 * 1_000;
export const PROCESS_INGRESS_LIMIT_PER_MINUTE = 120;
export const MAX_LOCAL_IDENTIFIER_LENGTH = 512;

export const INTERNAL_ONLY_EVENTS = new Set<ProductAnalyticsEventName>([
  "ade_app_installed", "ade_activated",
  "ade_work_session_started", "ade_work_session_completed", "ade_daily_usage_summary", "ade_analytics_budget",
  "ade_update_install_aborted", "ade_update_quit_escalated", "ade_update_install_did_not_land",
  "ade_update_auto_applied",
  "ade_update_auto_apply_cancelled",
  "ade_brain_recovered", "ade_renderer_recovered", "ade_publish_failing", "ade_relay_suppressed",
  "ade_account_session_unreadable",
  "ade_tool_fetched",
  "ade_brain_action_failed",
  "ade_resource_pressure",
  // Survey events come only from the main process's survey service, which
  // checks every answer against the survey it showed.
  "survey shown", "survey dismissed", "survey sent",
  // Built from a settled turn by the runtime, never from renderer input.
  "$ai_generation",
  // Built from a scrubbed Sentry event in main or the brain.
  "$exception",
]);

/**
 * Events with an allowance of their own, outside the shared daily ceiling.
 * PostHog bills `$ai_*` events against LLM analytics (100,000 a month free),
 * not product analytics, so one busy day of agent turns must not spend the
 * ceiling every other product fact shares, and must not be starved by it.
 */
export const SEPARATE_ALLOWANCE_EVENTS: ReadonlySet<ProductAnalyticsEventName> = new Set([
  "$ai_generation",
  // Billed against error tracking (100,000 exceptions a month free).
  "$exception",
]);

export const EVENT_DAILY_BUDGETS: Record<ProductAnalyticsEventName, number> = {
  ade_app_installed: 1,
  ade_app_opened: 12,
  ade_activated: 1,
  ade_screen_viewed: 80,
  ade_project_opened: 20,
  ade_feature_used: 140,
  ade_work_session_started: 40,
  ade_work_session_completed: 40,
  ade_error: 20,
  ade_daily_usage_summary: 60,
  ade_analytics_budget: 2,
  ade_update_install_aborted: 20,
  ade_update_quit_escalated: 10,
  ade_update_install_did_not_land: 10,
  ade_update_auto_applied: 10,
  ade_update_auto_apply_cancelled: 10,
  ade_update_prompted: 10,
  ade_brain_recovered: 10,
  // Bounded by the recovery budget itself (3 per rolling 60s); a boot-crash
  // loop stops trying rather than emitting forever.
  ade_renderer_recovered: 10,
  ade_publish_failing: 10,
  ade_relay_suppressed: 10,
  ade_account_session_unreadable: 10,
  // Three pinned tools, plus headroom for a retry apiece after a flaky network.
  ade_tool_fetched: 12,
  // Brain action failures are the loudest un-instrumented class there is, so
  // the cap has to survive a genuinely broken machine without becoming the
  // whole day's budget. The emitter dedupes per domain+code per hour, so 20 is
  // roughly "twenty distinct failure shapes a day", not twenty failures.
  ade_brain_action_failed: 20,
  // One per episode, and the brain dedupes per kind for six hours, so a machine
  // that stays short of memory all day sends at most four.
  ade_resource_pressure: 4,
  // At most one survey shows per 21 days; these caps only stop a broken
  // renderer from repeating one.
  "survey shown": 3,
  "survey dismissed": 3,
  "survey sent": 3,
  // One per agent turn. A heavy multi-agent day is a few hundred turns; the cap
  // keeps a runaway automation from spending the month's LLM-analytics
  // allowance (100,000 free). Turns past it are dropped as `daily_budget`, so
  // a capped day shows in the budget rollup rather than vanishing.
  $ai_generation: 400,
  // Sentry's own per-process budget (150 a day) admits these first; this caps
  // the machine, across main, renderer and the brain.
  $exception: 100,
};

export const EVENT_MINUTE_BUDGETS: Record<ProductAnalyticsEventName, number> = {
  ade_app_installed: 1,
  ade_app_opened: 3,
  ade_activated: 1,
  ade_screen_viewed: 12,
  ade_project_opened: 6,
  ade_feature_used: 30,
  ade_work_session_started: 10,
  ade_work_session_completed: 10,
  ade_error: 6,
  ade_daily_usage_summary: 60,
  ade_analytics_budget: 2,
  ade_update_install_aborted: 6,
  ade_update_quit_escalated: 3,
  ade_update_install_did_not_land: 3,
  ade_update_auto_applied: 3,
  ade_update_auto_apply_cancelled: 3,
  ade_update_prompted: 3,
  ade_brain_recovered: 3,
  // One more than the recovery budget's 3 attempts per rolling 60s. At exactly
  // 3 the successful reloads consumed the whole minute and the one occurrence
  // that reports the window STAYED down — the event that matters most — was
  // always dropped as rate-limited.
  ade_renderer_recovered: 4,
  ade_publish_failing: 3,
  ade_relay_suppressed: 3,
  ade_account_session_unreadable: 3,
  ade_tool_fetched: 3,
  // A brain that fails every action fails it in a tight loop; the per-minute
  // ceiling is what stops the first minute of an outage from spending the day.
  ade_brain_action_failed: 3,
  ade_resource_pressure: 1,
  "survey shown": 2,
  "survey dismissed": 2,
  "survey sent": 2,
  $ai_generation: 30,
  $exception: 10,
};

const STRING_PROPERTIES = new Set([
  "screen", "feature", "action", "outcome", "app_version", "runtime_mode", "provider", "model_family",
  "duration_bucket", "error_kind", "route_kind", "connection_state", "drop_reason", "source", "mode",
  "entry_point", "release_channel", "summary_kind", "reason", "last_command", "leg", "code",
  "escalation_reason", "handoff_step", "blocked_by", "install_source", "trigger", "from_version", "to_version", "user_action",
  "tool_error_kind", "crash_reason", "count_bucket", "busy_reason",
  "action_domain", "error_code", "refusal_code", "failure_kind", "brain_action", "expected_kind", "cause", "brain_frame",
  "kind", "severity", "emulator_count", "top_table", "ram_gb_bucket",
  "heap_mb_bucket", "heap_pct_bucket", "transcript_bucket", "chat_pane_bucket",
]);
const NUMBER_PROPERTIES = new Set([
  "sent_count", "dropped_count", "interaction_count", "session_count", "chat_session_count",
  "terminal_session_count", "active_lane_count", "lanes_created", "lanes_archived", "commits_created",
  "push_operations", "pr_landings", "files_changed", "artifacts_captured", "automation_runs", "worker_runs",
  "active_days", "current_streak_days", "token_count", "input_token_count", "output_token_count", "call_count",
  "duration_ms", "provider_count", "model_count", "error_count", "bytes_freed", "files_compressed", "blocked_ms",
  "failing_minutes", "attempt",
  "time_since_install_seconds",
  "available_pct", "ade_mb", "ade_pct_of_ram",
  ...JEV_DAILY_PROPERTIES,
]);
const BOOLEAN_PROPERTIES = new Set([
  "recoverable", "recovered", "paired", "cached_data", "is_packaged", "native_staging_completed",
  "dev_brain_running", "replay_active",
]);

// Actions emitted only by daemon services (not user-mutation ledger rows) that
// are still meaningful product facts. Kept here rather than in the usage-stats
// MEANINGFUL_ACTIONS set because they never correspond to a persisted mutation.
const ANALYTICS_ONLY_ACTIONS = new Set([
  // ADE MCP decisions (feature "ade_mcp"): switched on or off (outcome
  // enabled | disabled), an app connected, a token made, a connection removed.
  "server_toggled",
  "app_connected",
  "token_created",
  "connection_removed",
  "maintenance_run",
  "header_opened",
  // Settings › Needs attention (feature "attention"): a folder the person
  // stopped checking, a line hidden until it changes, and Show again.
  "attention_folder_ignored",
  "attention_hidden",
  "attention_shown_again",
  // Settings' developer-tools cleanups (feature "storage_doctor"): a simulator,
  // runtime, Xcode build data or Android emulator the person removed.
  "simulator_deleted",
  "runtime_removed",
  "build_data_deleted",
  "emulator_deleted",
  "preferences_changed",
  // Settings › About › Update track: a switch to the other track started
  // (feature "updates"; outcome to_stable | to_beta).
  "track_switch",
  "brain_repair",
  // The project recovery screen's choices when a project's ADE data went
  // missing or was swapped: put it back from the Trash, or open with new data
  // (Start fresh, Use this copy). completed | failed.
  "project_data_restore",
  "project_data_start_fresh",
  // Settings → Location → Move…: whether people move a
  // project at all, and how often a move fails. completed | failed.
  "project_move",
  // Settings → Location / Lanes → a project health fix (Update paths, Relink
  // lanes, …): whether people use them and how often one fails. completed | failed.
  "project_health_fix",
  // A GitHub clone from the Add project form or onboarding (feature
  // "projects"): how often it works. completed | failed, with `failure_kind`.
  "project_clone",
  // Settings → Background service → "Stop and quit ADE": whether people turn
  // the always-on service off at all. completed | rejected (a guard refused) | failed.
  "background_service_stop",
  // The "ADE will ask for your password on every update" banner's Fix it
  // (feature "updates"): how many installations have a root-owned app at all,
  // and whether the fix works. completed | partial (ran, some files still not
  // theirs) | cancelled (password prompt dismissed) | failed.
  "bundle_ownership_fix",
  // A paired phone or browser's "Update & restart" for this machine, recorded
  // by the brain that ran it (feature "updates"). completed | failed.
  "remote_machine_update",
  "machine_reconnect",
  // Feature "connections". `remote_connect`: an automatic or manual dial to
  // another machine failed, or came back after failing. `work_first_load`: the
  // Work chat or lane list could not load, or loaded after retrying. completed |
  // failed, deduped per outcome per hour; the detail is in Sentry.
  "remote_connect",
  "work_first_load",
  "mention_expanded",
  // Feature "chat": a chat's first settled turn on a free model
  // (`shared/freeModels.ts`), at most once per chat each day. Provider only,
  // never the model id.
  "free_model_used",
  "hooks_ignored",
  "plugins_ignored",
  "metadata_regenerated",
  "transaction_failed",
  "scope_selected",
  // A peer settle-tuple write that had to be reconciled through the chokepoint.
  "settle_remote_write_reconciled",
  "settled_lane_released",
  // The chat auto-resume loop after a provider usage limit: whether a resume
  // was scheduled, whether one actually ran, and whether the re-arm cap stopped
  // the chat from spending another turn. Three coarse transitions and nothing
  // about the chat itself.
  "auto_resume",
  // Feature "issue_report". `issue_report`: whether a report sent from an
  // error screen reached ADE (success | failed). `report_dialog`: the report
  // dialog was opened, closed after a send (completed) or closed with nothing
  // sent (cancelled). `github_issue`: the public GitHub issue page, offered only
  // after a send, opened (opened | failed). `report_copied`: "Copy report"
  // where sending is impossible (completed | failed). Never the surface, the
  // report, the note, the reference or an error.
  "issue_report",
  "report_dialog",
  "github_issue",
  "report_copied",
  // Machine membership. `machine_removed` is the user dropping a computer from
  // their account; `machine_register_refused` is the account directory refusing
  // to take THIS computer back, which is the state a revoked machine sits in
  // and the one that produced no telemetry at all last time.
  "machine_removed",
  "machine_register_refused",
  // Feature "connections": "Forget" hides a computer from the account's list
  // (it stays signed in), "Show again" lists it again, and "Sign out and
  // remove" removes THIS computer. completed | failed, deduped per outcome per
  // hour like `machine_removed`. Feature "account": `signed_out_removed` is a
  // removed computer signing itself out (completed). Never a key, a name or an
  // account id.
  "machine_forgotten",
  "machine_unforgotten",
  "this_computer_removed",
  "signed_out_removed",
  // The person shares this computer's gh sign-in with the account, or takes it
  // off, from Settings › GitHub (feature "connections"), once the vault accepts
  // it: outcome completed only. The background sync never records these. Never
  // the login, the account, or an error.
  "github_cli_shared",
  "github_cli_removed",
  // How a connect of the account's ADE GitHub App sign-in ended (feature
  // "connections"): completed | cancelled (declined, or the link ran out) |
  // failed; and a disconnect (completed). Read in Settings once the server
  // settles it. Never the login, the account, or an error.
  "github_app_connected",
  "github_app_disconnected",
  // Passwords (feature "passwords"): turned on or off here (enabled |
  // disabled), a CSV import, and an agent's sign-in, sign-up or
  // `secrets exec` (completed | failed), and a secret or sign-in card the
  // person filled from a saved item (completed | cancelled | failed). Never
  // the site, account, item, command, a count, or an error.
  "passwords_switched",
  "logins_imported",
  "agent_signed_in",
  "agent_signed_up",
  "secrets_exec",
  "card_filled_from_saved",
  // "New cloud machine" (feature "connections"): whether installations make
  // cloud boxes from ADE at all, and how often a create fails. completed (it
  // joined) | partial (signed in, still starting) | cancelled | failed. Never
  // the box, its size, name, price, workspace, or the error.
  "cloud_machine_create",
  // The box actions on a provider card (feature "connections"): which ones
  // people take from ADE. Outcome is the action, prefixed (box_sleep |
  // box_wake | box_resize | box_backup | box_delete | box_set_sleep |
  // box_copy | box_move | box_reconnect), only when it worked.
  // Never the box, its size, price, workspace, or a refusal.
  "cloud_machine_action",
  // ADE Cloud's plan and hours (feature "connections"): plan_checkout | plan_portal
  // (the Stripe page opened) | extra_on | extra_off (the switch). Never an amount.
  "cloud_plan",
  // Sign-ins for cloud machines (feature "connections"): which providers
  // people sign in once for every new cloud machine. Outcome is the
  // provider, prefixed (signin_claude | signin_codex | …), only once it is
  // saved. Never the key, the token, the account, or an error.
  "cloud_sign_in",
  // ADE Cloud lanes (feature "connections"). `cloud_lane_launch`: how a new
  // lane on its own computer ends, once per launch and end (completed |
  // failed | cancelled). `cloud_lane_freed`: a lane's computer freed
  // (completed | failed). `cloud_lane_deleted`: a person deleted a lane and its
  // computer (completed: its chats went too | kept: they kept its chats |
  // partial: its chats couldn't all be deleted | failed). `cloud_clear_caches`: a computer's caches cleared
  // (completed | failed | denied, an agent's ask declined). `cloud_disk_grow`: an
  // agent's grow of its computer's disk (completed: a grow was asked | denied: the
  // person or the agent limits said no | rejected: at the storage limit | failed:
  // busy or couldn't run); none when it already fits. `cloud_default_size`:
  // the person picked another size for new lanes (size_<tier>). Never the
  // lane, project, computer, branch, prompt, size of a computer, or an error.
  "cloud_lane_launch",
  "cloud_lane_freed",
  "cloud_lane_deleted",
  "cloud_clear_caches",
  "cloud_disk_grow",
  "cloud_default_size",
  // One coarse fact per automatic diagnostic send (feature "issue_report"): whether it went, was refused
  // by the client budget, or failed. Never the failure code that triggered it,
  // never the surface, never the report or its upload reference — those are the
  // local file and the upload the user was toasted about, not analytics.
  "auto_sent",
  // Which of the Work tools pane's tools an installation actually opens. The
  // pane is a picker plus one active tool, and `ade_screen_viewed` "work" only
  // says the surface was reached — it cannot tell a Browser install from a Git
  // one. Never a lane, project, tab, URL, or session.
  "tool_opened",
  // An issue made in ADE's create composer, by tracker. Never the repository,
  // team, title, labels, or the issue's number or id.
  "issue_created",
  // Which control of the Linear issue window's Display menu a person changed
  // (outcome display_<control>), at most once an hour per control. Never the
  // value chosen, the view, team, project, or any issue.
  "issue_display_changed",
  // Whether an installation uses the Work tab's Focus view (busy lanes folded)
  // and its Focus grid (every waiting chat side by side). Two coarse modes,
  // never a lane, chat, count, or page.
  "focus_mode",
  // Which live view an installation actually watches an iOS simulator through.
  // `tool_ios` says the pane was opened; it cannot tell an install that drives
  // a simulator on this Mac from one driving a Mac across the room, which is
  // the whole question this backend exists to answer. Never a device, lane,
  // machine name, address, codec, resolution, or duration.
  "ios_live_view",
  // Whether an installation uses its lane's Mac Desktop at all: a display was
  // created, an agent drove it, or a recording was filed as proof. Three
  // coarse outcomes and nothing about the lane, the chat, or the screen.
  "mac_desktop",
  // The same three coarse outcomes for the lane's App Control session: one
  // started, an agent drove it, or a recording was filed as proof.
  "app_control",
  // Whether agents use the user's own browser (`ade browser attach`): one
  // coarse `started` outcome. Never the browser, machine, tab, URL, or chat.
  "user_browser",
  // Whether the Apple panel's runtime manager and iPhone Duo surface are used:
  // a runtime installed or removed, a Duo folded, the App Store Duo set taken,
  // a 3D render filed, Apple's Duo skill added. Never the runtime, device,
  // lane, pose, angle, or image.
  "apple_device",
  // The same for the Android panel: an SDK installed by the guided card, an
  // app installed, a 3D render filed, an agent lease taken. Never the SDK
  // path, AVD, package, APK, angle, lane, or image.
  "android_device",
  // One coarse fact per capture-gesture press: whether the shot reached the
  // composer. Never the window, its title, the app it belonged to, the path the
  // PNG passed through, or the image.
  "capture_gesture",
  // How a move of the CTO to a new home landed there: took the CTO another
  // machine left (`completed`), already had the newest copy (`kept`), or
  // couldn't read the account yet (`failed`). Never the machine, the
  // repository, the notes, the conversation, or the routines.
  "cto_home_move",
  // The person put an emoji on a CTO reply. Adoption only: never the emoji,
  // the message, the chat, or the machine.
  "cto_message_reaction",
  // The CTO's stall judge: a wake about a stuck chat the CTO started
  // (`cto_stall_nudge`, `completed` or `failed` when the CTO refused it), and
  // the CTO handing one to the person with a "Waiting on you" line
  // (`cto_need`, `started`). Never the chat, its title, the line, the stall
  // kind, or the child's words.
  "cto_stall_nudge",
  "cto_need",
  // The CTO learning loop: a turn saved a rule, skill or note (`cto_learned`,
  // `completed`, automatic) and the person undid one of its changes
  // (`cto_learned_undo`, `completed`). Never the rule, skill, note or chat.
  "cto_learned",
  "cto_learned_undo",
  // A CTO open-work item closed itself when its linked chat or PR finished
  // (`cto_work_auto_closed`, `completed`, automatic). Never the item or link.
  "cto_work_auto_closed",
  // Scouts (the CTO's kind, many per account): a brain hosts one on this
  // computer (`scout_hosted`, `started`, automatic, once a day) and a scout's
  // home accepts an ask (`scout_ask`, `completed`; `mode` automatic from an
  // agent, manual from a terminal; once an hour per mode). Never the scout,
  // its name, project or model, the question, the asker, or the machine.
  "scout_hosted",
  "scout_ask",
  // What became of a handoff's transcript replay. Cross-provider handoffs carry
  // the conversation as text, and the only product question is whether it
  // arrives: whole, in part, not at all, or only after ADE re-sent the message
  // with less history. Never the transcript, the models, the turn counts, or
  // the share of the window it took.
  "handoff_replay",
  // A side chat (`/side`): opened (`started`), a message it sent to its main
  // chat on the user's request (`delivered`), or one that could not reach it
  // (`failed`). Never the question, the reply, the message, or the model.
  "side_chat",
  // How a move of a chat to another machine ended: continued there, failed,
  // cancelled, or unknown (the answer was lost). Never the machine, the reason,
  // the branch, or any capsule content.
  "cross_machine_move",
  // A chat started work on another of the user's machines (a command or a
  // simulator there), once per chat and machine an hour. Never the machine,
  // the command, the path, or the output.
  "remote_work",
  // How a context compaction ended (completed or failed), and whether it was
  // asked for (`mode: manual`) or not (`automatic`, which includes ADE's own
  // fallback). `compact_first` is the same fact for a compaction the user turned
  // on with the "Compact first" pill before a send. Never the token counts, the
  // summary, the failure text, the account, or the model.
  "compaction",
  "compact_first",
  // Durable provider/account decisions. These are closed facts emitted by
  // brain/main owners; ids, labels, paths, keys, and model names never enter
  // the event.
  "account_created",
  "account_removed",
  "account_signed_out",
  "default_selected",
  "balance_changed",
  "auto_start_changed",
  "subagent_cache_changed",
  "main_cache_changed",
  "extra_usage_stop_changed",
  "credential_stored",
  "credential_removed",
  "preset_created",
  "preset_deleted",
  // Also the ADE account sign-in funnel (feature "account_sign_in"): one
  // `started` per attempt, then one of completed | failed | cancelled (or
  // abandoned, sent by the next launch when the app quit mid sign-in), with
  // `source` browser | device_code and a coarse `error_kind` on failure
  // (`accountSignInAnalytics.ts`), never per poll. Never the account, the code,
  // the URL, or the error text.
  "sign_in",
  "start",
  "stop",
  "reset_credit_consumed",
  // A model price set or cleared, a "Map to" added or removed. Never the
  // model id or the rates.
  "model_price_changed",
  "model_mapping_changed",
  "pending_input_dismissed",
  // A user moved a chat to another Claude/Codex account. Never the accounts.
  "account_switched",
  // A chat's fallback chain saved or cleared, and a usage limit moving a chat
  // down it (automatic). Never the models, accounts or steps.
  "fallback_chain_set",
  "fallback_chain_moved",
  "new_lane_launch",
  // One event after Codex realtime answers a chat's voice offer. It is scoped
  // to a chat session locally; no audio, transcript, or voice preferences.
  "voice_conversation_started",
  // How an external CLI session came into ADE: continued or copied, into a
  // chat or a terminal. Never the session, its folder, or its title.
  "session_continue_chat",
  "session_copy_chat",
  "session_continue_cli",
  "session_copy_cli",
  // A private webhook URL was made, and how an agent's private secret card
  // ended. Never the URL, the hook, the secret's name or value, or the chat.
  "webhook_url_created",
  "secret_requested",
  // How an agent's connect card, MCP server card or computer removal card
  // ended. Never the account, the server's name, its command or URL, the
  // computer, or the chat.
  "connect_requested",
  "mcp_server_requested",
  "mcp_server_remove_requested",
  "machine_removal_requested",
  // A person moved an automation to another computer ("Runs on"). Never the
  // rule, either computer, or the repository.
  "run_on_changed",
  // A person started a safe or live test of an automation. Never the rule or event.
  "safe_test_started",
  "live_test_started",
  // A custom notification (`ade notify`, an agent, an automation's "Send
  // notification to mobile app" step): sent, refused by the hourly cap, or
  // failed. Never the title, the body, the link, or which phones got it.
  "notification_sent",
  // The dev home. Which machine-level top tab was opened, which widget was
  // added to the home page, and how connecting Apple Music or Spotify ended.
  // Never a URL, a tab, a song, a layout, an account, or a widget's settings.
  "tab_opened",
  "widget_added",
  // The composer's model hint: what the user did with a chip, by the kind of
  // suggestion. Never the prompt, the models, or the efforts. `hint_newer_version`
  // is the "A newer version is out" strip (ADE-300): Switch or ×.
  "hint_model", "hint_effort", "hint_cheaper", "hint_newer_version",
  // Settings › Keyboard (feature "keyboard"): whether an installation changes a
  // shortcut and whether it uses Quick slots, once a day each. Never the keys,
  // the action, or which slot.
  "shortcut_changed", "quick_slot_used",
  "music_connected",
  "spotify_connected",
  // Find in a chat or a diff (⌘F), and the ⌘K "Find … in this chat" hand-off.
  // Whether an installation opens find, on which surface, and whether the
  // palette's words get used. Never the query, the chat, the diff, or a match.
  "find_opened",
  // The built-in browser (feature "browser"): a person kept an agent's tab so
  // ADE will not close it, watched a tab live from another machine, or took
  // control of one. Once a day each. Never the URL, title, tab, chat, lane or
  // machine.
  "tab_kept", "remote_tab_watched", "remote_tab_controlled",
  // A shell code block in a chat reply was run after its confirm, and its
  // output was sent back to the agent. Never the command, its output, the
  // chat, the lane, the machine, or the exit code.
  "code_block_run",
  "code_block_output_sent",
  // How a chat's sign-in card ended for a provider signed out on the chat's
  // machine: signed in, cancelled, or failed. Once per attempt; never the
  // account, the link, the code, the machine, or the chat.
  "provider_sign_in",
  // Lane setup choices made in the renderer: template setup, hiding its prompt,
  // and starting package updates. Never the lane, package details, or errors.
  "template_setup_started",
  "template_suggestion_hidden",
  "deps_update_started",
  // Lane settings a person chose, recorded after the save or rename succeeded:
  // the branch name pattern (which kind, never the text), where new lanes
  // start, a branch renamed, the automatic archive / free up / delete rules
  // turned on or off, and Free up space on an archived lane. Never the lane,
  // branch, pattern, day count, machine, or error.
  "branch_pattern_changed",
  "start_default_changed",
  "branch_renamed",
  "auto_archive_changed",
  "auto_free_up_changed",
  "auto_delete_changed",
  "space_freed",
  "deleted_lane_restored",
  // The desktop "Star ADE on GitHub" pill: seen, clicked, dismissed, and a
  // star detected while it showed. Never the GitHub account or a count.
  "star_prompt_shown",
  "star_prompt_clicked",
  "star_prompt_dismissed",
  "repo_starred",
  // ADE Cloud's referral program (feature "cloud_invite", README "Referrals and
  // the free plan"). The "Invite friends, get free cloud hours" pill: seen,
  // clicked, dismissed (outcome: which showing, prompt_first | prompt_second |
  // prompt_third). The invite link copied (outcome: where, from_pill |
  // from_settings | from_dashboard). A friend's code entered (outcome: accepted,
  // or refused_<reason> from `CloudInviteRefusalReason`, or refused_unavailable).
  // Never the code, the link, the friend, or an email. The reward itself is
  // counted on the server (`ade_cloud_referral`), where it is decided.
  "invite_pill_shown",
  "invite_pill_clicked",
  "invite_pill_dismissed",
  "invite_link_copied",
  "invite_code_entered",
  // First run on a new computer (feature "onboarding"): each card of the
  // launch gate as it shows, and how setup ended. One event per card per
  // install a day. Never what the person picked on a card.
  "onboarding_welcome_shown",
  "onboarding_sign_in_shown",
  "onboarding_agents_shown",
  // Leaving "Connect your agents" (Continue or Skip), with how many agents
  // were connected as `count_bucket` ("0" means no chat can start yet).
  "onboarding_agents_done",
  "onboarding_projects_shown",
  "onboarding_completed",
  "onboarding_skipped",
  // The in-project tour: its finish card closed, or Skip tour.
  "onboarding_tour_completed",
  "onboarding_tour_skipped",
]);

const EVENT_PROPERTY_KEYS: Record<ProductAnalyticsEventName, ReadonlySet<string>> = {
  ade_app_installed: new Set(["install_source"]),
  ade_app_opened: new Set([
    "entry_point", "source", "release_channel", "mode", "connection_state", "paired", "cached_data", "is_packaged",
  ]),
  ade_activated: new Set(["trigger", "time_since_install_seconds"]),
  ade_screen_viewed: new Set(["screen", "route_kind", "source", "mode"]),
  ade_project_opened: new Set(["route_kind", "source", "mode", "connection_state"]),
  ade_feature_used: new Set([
    "feature", "action", "outcome", "source", "mode", "provider", "model_family", "duration_bucket", "connection_state",
    // Coarse buckets only (`coarseErrorKind`); the account sign-in funnel's failures.
    "error_kind",
    "bytes_freed", "files_compressed", "count_bucket",
    // Why the account directory refused to register this machine. Its own key
    // rather than `code`, which is unallowlisted free-slug shared with the
    // publisher-health events; `refusal_code` is a three-value closed set.
    "refusal_code",
    // Why a clone failed (action "project_clone"): a closed five-value set.
    "failure_kind",
  ]),
  ade_work_session_started: new Set(["feature", "action", "outcome", "source", "mode", "provider"]),
  // `trigger`: what started a chat's first settled turn (`TURN_TRIGGERS`).
  ade_work_session_completed: new Set([
    "feature", "action", "outcome", "source", "mode", "duration_bucket", "provider", "trigger",
  ]),
  // `busy_reason`: why a `busy` failed turn was refused (`turnBusyReason`).
  // `trigger`: what started a failed turn, so a restart resume or a wake is not a person's failure.
  ade_error: new Set(["feature", "action", "error_kind", "outcome", "recoverable", "source", "busy_reason", "trigger"]),
  ade_daily_usage_summary: new Set([
    "summary_kind", "provider", "model_family", "interaction_count", "session_count", "chat_session_count",
    "terminal_session_count", "active_lane_count", "lanes_created", "lanes_archived", "commits_created",
    "push_operations", "pr_landings", "files_changed", "artifacts_captured", "automation_runs", "worker_runs",
    "active_days", "current_streak_days", "token_count", "input_token_count", "output_token_count", "call_count",
    "duration_ms", "provider_count", "model_count", "error_count",
    ...JEV_DAILY_PROPERTIES,
  ]),
  ade_analytics_budget: new Set(["sent_count", "dropped_count", "drop_reason"]),
  ade_update_install_aborted: new Set(["reason"]),
  ade_update_quit_escalated: new Set(["blocked_ms", "escalation_reason", "native_staging_completed"]),
  ade_update_install_did_not_land: new Set(["attempt", "handoff_step", "blocked_by"]),
  ade_update_auto_applied: new Set(),
  ade_update_auto_apply_cancelled: new Set(),
  ade_update_prompted: new Set(["from_version", "to_version", "user_action", "resume_chats"]),
  ade_brain_recovered: new Set(["blocked_ms", "last_command"]),
  // `reason` is Electron's own closed enum (crashed/oom/killed/launch-failed/…);
  // `recovered` says whether the retry budget still allowed a reload. No URL, no
  // window title, no exit detail.
  // What the window held at its last memory snapshot, as closed buckets: the
  // heap, its share of the limit, how long the window was open
  // (`duration_bucket`), open chat panes, the largest loaded transcript, and
  // whether session replay was recording. Exact numbers go to Sentry only.
  ade_renderer_recovered: new Set([
    "crash_reason", "recovered", "heap_mb_bucket", "heap_pct_bucket", "duration_bucket",
    "chat_pane_bucket", "transcript_bucket", "replay_active",
  ]),
  ade_publish_failing: new Set(["failing_minutes", "leg", "code", "cause"]),
  ade_relay_suppressed: new Set(["attempt", "code"]),
  ade_account_session_unreadable: new Set(["code"]),
  // `provider` already enumerates codex/claude/opencode, so the tool identity
  // reuses it rather than adding a parallel key.
  ade_tool_fetched: new Set(["provider", "outcome", "duration_bucket", "tool_error_kind"]),
  // Exactly two keys, and deliberately NOT folded into `ade_error`. That event
  // is keyed by `action` (a usage-ledger action name) and coarsens its failure
  // to `error_kind`'s closed buckets, which is precisely the information this
  // event exists to keep: which brain domain, and the structured code the brain
  // attached. Reusing it would also put a new high-volume emitter inside
  // `ade_error`'s 20/day cap and dilute the one signal that already works.
  // `brain_action` is the action's code identifier inside its domain, and
  // `expected_kind` is the brain's own expected-failure mark, `expected` for an
  // answer known only by its text or code, or `unexpected`:
  // most brain errors carry no structured code, and without these two every
  // failure read as `unknown` with nothing to tell a bug from a user outcome.
  // `brain_frame` is the brain's top frame of an uncoded failure, `function:line`
  // of ADE's own code with no file name or path (`brainActionFailureFrame`).
  ade_brain_action_failed: new Set(["action_domain", "error_code", "brain_action", "expected_kind", "brain_frame"]),
  // What ran short, how badly, how many Android emulators were up, whether a
  // developer's brain ran beside the installed one, and which of ADE's own
  // tables took the most writes in the five minutes before. Group names,
  // buckets and ADE's own total only: no process names or paths.
  ade_resource_pressure: new Set([
    "kind", "severity", "emulator_count", "dev_brain_running", "top_table",
    // How much memory the machine has (a bucket), what share was available,
    // and how much of it ADE's own processes held. Numbers and one closed enum.
    "ram_gb_bucket", "available_pct", "ade_mb", "ade_pct_of_ram",
  ]),
  // Survey properties are PostHog's `$survey_*` set, built from the survey
  // payload by `sanitizeSurveyEventProperties`, never from `properties`.
  "survey shown": new Set(),
  "survey dismissed": new Set(),
  "survey sent": new Set(),
  // Built by `sanitizeAiGenerationProperties`, never from `properties`.
  $ai_generation: new Set(),
  // Built by `sanitizeExceptionProperties`, never from `properties`.
  $exception: new Set(),
};

export const SLUG_VALUE = /^[a-z0-9][a-z0-9._+-]*$/i;

/**
 * The ADE action domains, taken from the one list that defines them.
 *
 * They come from `services/adeActions/domains` rather than from `registry.ts`
 * precisely so this policy — loaded by the analytics service, the exporters, and
 * their tests — does not drag in the registry's whole runtime service graph
 * (auth services, the CLI bootstrap) just to learn 45 names. This file used to
 * hand-copy them, which meant a domain added to the registry was silently
 * unreportable until somebody noticed.
 */
const ADE_ACTION_DOMAIN_ALLOWLIST: ReadonlySet<string> = new Set(ADE_ACTION_DOMAIN_NAMES);

/**
 * Structured failure codes (`codedError`, `Error.code`, and the `code:` prefix
 * the runtime RPC boundary encodes) are an open, code-authored vocabulary — the
 * point of collecting them is to see the ones nobody predicted — so they cannot
 * be pinned to a literal allowlist the way every other string property is.
 *
 * They are bounded by SHAPE instead, and deliberately more tightly than
 * `SLUG_VALUE`: a lower-case identifier, snake_case or kebab-case, because the
 * code base authors both (`storage_read_failed`, `cto-identity-invalid`). No
 * dots, slashes, colons, plus signs, spaces, or `@` — which is what makes it
 * impossible for a path, hostname, URL, email, or any fragment of an error
 * sentence to arrive here. The length cap is well under any realistic code and
 * far under a message. Note that a hyphen can only ever reach this from a real
 * `Error.code`: `parseCodedErrorMessage` reads a `code:` message prefix with an
 * even narrower charset, so nothing hyphenated can be scraped out of prose.
 */
const ERROR_CODE_VALUE = /^[a-z][a-z0-9_-]{0,47}$/;
/**
 * A brain frame, `function:line` (`brainStackFrames`): an identifier, or
 * `<anonymous>` for an unnamed function, never a path.
 */
const BRAIN_FRAME_VALUE = /^(?:<anonymous>|[A-Za-z_$][A-Za-z0-9_$.<>]{0,79}):\d{1,6}$/;

/** Installed RAM as closed buckets (`ram_gb_bucket`): the event never carries the exact size. */
export const RAM_GB_BUCKETS = ["le_8", "9_16", "17_32", "33_64", "gt_64"] as const;
export type RamGbBucket = (typeof RAM_GB_BUCKETS)[number];

/** The closed provider family list every event's `provider` is checked against. */
export const PROVIDER_VALUES: ReadonlySet<string> = new Set([
  "codex", "openai", "claude", "cursor", "droid", "opencode", "pi", "muse", "gemini", "lmstudio", "local", "other",
  // The ACP and SDK chat providers (`AgentChatProvider`). Without them a
  // failed Kimi, Copilot or Qwen turn read as `other` in `$ai_generation`
  // and lost its `provider` on `ade_work_session_completed`.
  "qwen", "kimi", "grok", "copilot", "devin", "antigravity",
]);

const SAFE_STRING_VALUES: Partial<Record<string, ReadonlySet<string>>> = {
  screen: new Set([
    "project", "hub", "lanes", "files", "work", "prs", "history", "automations",
    "cto", "settings", "chats", "attention", "onboarding", "other", "terminal_control", "drawer_lanes", "drawer_chats",
    "details", "details_model_picker", "details_help", "details_status", "details_list", "details_details",
    "details_context_usage", "details_diff", "details_chat_info", "details_external_session_browser",
    "details_usage", "details_form", "details_lane_details", "add_chat", "multi_chat_grid", "chat",
  ]),
  feature: new Set([
    "chat", "cli", "work", "lanes", "files", "git", "prs",
    "automations", "command_palette", "storage_doctor", "attention", "updates", "connections",
    "usage",
    // The CTO surface: the capture gesture.
    "cto",
    // Account/provider decisions owned by the brain or desktop main process.
    "provider_accounts", "api_credentials", "presets", "proxy",
    // Linear and GitHub issues opened, edited and created in ADE.
    "issues",
    // The dev home: which machine-level tabs (Browser, Music) and home widgets
    // an installation uses, and whether Apple Music gets connected.
    "home",
    // Find (⌘F) in a chat or a diff, and the ⌘K hand-off into a chat's find bar.
    "find",
    // The built-in browser: keeping an agent's tab, and watching or driving a
    // tab on another machine.
    "browser",
    // Settings › Integrations › MCP servers: a browser sign-in to a registry server.
    "mcp_servers",
    // ADE MCP: this computer as an MCP server for outside AI apps.
    "ade_mcp",
    // Jev's model and effort hint in the chat composer.
    "model_hint",
    // Settings › Keyboard: rebinding shortcuts and using Quick slots.
    "keyboard",
    // The ADE account sign-in funnel (action "sign_in").
    "account_sign_in",
    // The account's own lifecycle on this computer (action "signed_out_removed").
    "account",
    // The desktop "Star ADE on GitHub" pill.
    "star_prompt",
    // ADE Cloud's referral program: the invite pill, the link, the code box.
    "cloud_invite",
    // The first-run cards of the launch gate (actions "onboarding_*").
    "onboarding",
    // Passwords: on/off per computer, imports, and agents' sign-ins,
    // sign-ups and `secrets exec`.
    "passwords",
    // Reports to ADE: the error screens' report dialog and its send, the
    // public GitHub issue after a send, and ADE's automatic sends.
    "issue_report",
    // Adding a project to this computer (action "project_clone").
    "projects",
  ]),
  outcome: new Set([
    "success", "started", "completed", "failure", "timeout", "opened", "cancelled", "approved", "denied",
    "partial", "failed", "idle_only", "immediate",
    // An account sign-in the app quit in the middle of, reported by the next
    // launch (`accountSignInAnalytics.ts`): the browser was open, no end came.
    "abandoned",
    // Update track switches (action "track_switch"): which way people move.
    "to_stable", "to_beta",
    // Which keep-awake level an installation chose. The product question is
    // whether people opt into ADE holding their machine awake at all, and how
    // many go as far as the lid-closed level that needs a password. Three
    // closed values; never the machine, the battery, or what it was running.
    "keep_awake_never", "keep_awake_while_away", "keep_awake_lid_closed",
    // Settle teardown could not confirm a stop (design 3d). `timeout` above
    // covers the third case. Coarse on purpose: never the task or its error.
    "no_stop_control", "rejected",
    // Which half of a post-update transaction did not land. `swap` is
    // deliberately absent: the app half is already reported by
    // `ade_update_install_did_not_land`, so only the brain half is new signal.
    "service", "restart", "health",
    // Repair ran and the credential store is readable, but nothing on this
    // computer can open what was set aside — the user has to sign in again.
    // Distinct from `failed`, which means the repair itself did not run: the
    // product question is whether Repair recovers a session or only confirms it
    // is gone, and collapsing the two into `completed` answers neither.
    "sign_in_required",
    // A private secret card answered by keeping the value already saved.
    // Distinct from `completed` (a value was saved) and `cancelled` (declined).
    "kept",
    // Which usage scope an installation actually looked at. Reuses `outcome`
    // rather than adding a parallel `scope` key, the same way the update
    // transaction reuses it for its failed step. These are the three values of
    // `AdeUsageScope` and nothing else: a fourth spelling is dropped, not
    // widened, so the scope control can never carry free text.
    "machine", "project", "account",
    // An automatic diagnostic report the client budget refused. Distinct from
    // `failed` on purpose: "we chose not to send" and "we tried and could not"
    // answer different questions, and the first is the guardrail working.
    "skipped_budget",
    // Which Work tool was opened. Prefixed so these can never be confused with
    // the usage scopes above, and closed to the ids in
    // `shared/types/workTools.ts` — a new tool has to be added here
    // deliberately rather than arriving as free text.
    "tool_terminal", "tool_git", "tool_files", "tool_ios", "tool_app_control",
    "tool_browser", "tool_pr", "tool_mac_desktop", "tool_windows_desktop", "tool_issues",
    "tool_side_chat", "tool_android",
    // Which tracker an issue made in ADE went to. Prefixed like the tool ids.
    "tracker_linear", "tracker_github", "tracker_jira",
    // Which Display menu control changed (action "issue_display_changed").
    "display_grouping", "display_ordering", "display_nesting", "display_fields",
    "display_completed", "display_hidden_groups",
    // The two Work Focus modes, prefixed like the tool ids so they cannot be
    // confused with another action's outcome.
    "mode_focus", "mode_focus_grid",
    // The cloud box actions, prefixed like the tool ids.
    "box_sleep", "box_wake", "box_resize", "box_backup", "box_delete", "box_set_sleep", "box_copy", "box_move", "box_reconnect", "box_push_all_work",
    // ADE Cloud's plan: the Stripe pages opened and the extra-hours switch.
    "plan_checkout", "plan_portal", "extra_on", "extra_off",
    // The size an ADE Cloud lane starts with by default (`CLOUD_TIER_IDS`).
    "size_small", "size_medium", "size_large", "size_xlarge",
    // The provider of a sign-in saved for cloud machines (`CLOUD_SIGN_INS`).
    "signin_claude", "signin_codex", "signin_cursor", "signin_droid", "signin_grok",
    "signin_copilot", "signin_devin", "signin_muse", "signin_openrouter", "signin_qwen",
    // The two iOS live-view backends, prefixed for the same reason the tool ids
    // are. `backend_window` captures the Simulator window on this Mac;
    // `backend_host_encoded` encodes on the machine that owns the simulator and
    // is the only one that works when that machine is not this one. A third
    // spelling is dropped, not widened.
    "backend_window", "backend_host_encoded",
    // The three Mac Desktop facts. `started` above already covers a display
    // being created; these two are an agent driving it and a recording filed
    // as proof. A fourth spelling is dropped, not widened.
    "agent_drove", "recorded",
    // The Apple panel's facts (`apple_device`), closed in
    // `APPLE_DEVICE_ANALYTICS_OUTCOMES`.
    ...APPLE_DEVICE_ANALYTICS_OUTCOMES,
    // The Android panel's facts (`android_device`), closed in
    // `ANDROID_DEVICE_ANALYTICS_OUTCOMES`.
    ...ANDROID_DEVICE_ANALYTICS_OUTCOMES,
    // The three auto-resume transitions. `cancelled` above is deliberately NOT
    // reused for the fourth one: cancellation fires on ordinary user activity,
    // so it would be a typing signal rather than a workflow outcome, and it is
    // derivable from armed minus resumed anyway.
    "armed", "resumed", "paused",
    // Whether a capture-gesture press reached the composer. `failed` above is
    // the general case; `too_large` is the one failure that is a product fact
    // rather than an environment one — a display ADE cannot fit into an
    // attachment even after four halvings.
    "delivered", "too_large",
    // The five ends of a handoff transcript replay, kept distinct from the
    // generic outcomes on purpose: `completed`/`partial`/`failed` would read the
    // same for a brief handoff, and this funnel is only legible if fitting,
    // truncating, refusing, retrying and giving up are separable in one filter.
    "fit", "truncated", "refused", "retried", "gave_up",
    // The two terminal states of a cross-machine move that the generic set
    // lacks (`failed` and `cancelled` above cover the others): it continued on
    // the other machine, or ADE lost the answer and can't tell.
    "continued", "unknown",
    // Provider/account settings and reset-credit states. `enabled` and
    // `disabled` are the two boolean setting outcomes; the other mutations use
    // the existing completed/success buckets.
    "enabled", "disabled", "nothing_to_reset", "no_credit", "already_redeemed",
    // Which machine-level top tab was opened, prefixed like the Work tool ids.
    "tab_browser", "tab_music",
    // Which home widget was added, prefixed for the same reason. Closed to the
    // widget types in `renderer/components/home/homeLayout.ts`: a new widget
    // has to be added here deliberately rather than arriving as free text.
    "widget_projects", "widget_running", "widget_activity", "widget_limits", "widget_prs", "widget_clock",
    "widget_pomodoro", "widget_clipboard", "widget_machine", "widget_heatmap", "widget_shipped", "widget_feed",
    "widget_now_playing", "widget_tips",
    // Where find was opened: ⌘F in a chat, the ⌘K "Find … in this chat" row, a
    // chat opened from a ⌘K message hit with the words handed off, or ⌘F in a
    // diff. Prefixed like the other renderer surfaces so none can be confused
    // with another action's outcome. A fifth spelling is dropped, not widened.
    "chat_shortcut", "chat_palette", "chat_palette_hit", "diff_shortcut",
    // Where a lane-template setup chat was opened.
    "from_banner", "from_settings",
    // Which branch name pattern a project chose, and where its new lanes
    // start. Prefixed like the other renderer surfaces; never the text.
    "pattern_daex", "pattern_ade", "pattern_user", "pattern_none", "pattern_custom",
    "start_default", "start_primary", "start_branch",
    // What the user did with a model hint chip. A chip left alone is not sent.
    "hint_accepted", "hint_dismissed",
    // Which showing of the star pill: before any dismissal, or the one return
    // after it. Prefixed like the other renderer surfaces.
    "prompt_first", "prompt_second",
    // The invite pill's third showing (it returns twice), where the invite link
    // was copied, and what entering a friend's code did. Closed to
    // `CloudInviteRefusalReason`; a new reason is added here deliberately.
    "prompt_third", "from_pill", "from_dashboard",
    "accepted", "refused_invalid_code", "refused_unknown_code", "refused_own_code", "refused_already_referred",
    "refused_mutual", "refused_too_late", "refused_rate_limited", "refused_unavailable",
  ]),
  provider: PROVIDER_VALUES,
  model_family: new Set([
    "gpt_5", "openai_reasoning", "claude_sonnet", "claude_opus", "claude_haiku", "cursor", "gemini",
    "grok", "muse", "local", "other",
  ]),
  duration_bucket: new Set(["under_10s", "under_1m", "under_5m", "under_30m", "under_2h", "over_2h"]),
  // Bucketed, never a raw count: a fleet that fails to stop must not become a
  // high-cardinality dimension.
  count_bucket: new Set(["0", "1", "2_5", "6_plus"]),
  heap_mb_bucket: bucketLabels(HEAP_MB_BUCKETS, UNKNOWN_BUCKET),
  chat_pane_bucket: bucketLabels(CHAT_PANE_BUCKETS),
  heap_pct_bucket: bucketLabels(HEAP_PCT_BUCKETS, UNKNOWN_BUCKET),
  transcript_bucket: bucketLabels(TRANSCRIPT_EVENT_BUCKETS, NO_TRANSCRIPT_BUCKET, UNKNOWN_BUCKET),
  route_kind: new Set(["desktop", "web"]),
  connection_state: new Set(["connected", "disconnected", "pairing", "direct", "relay", "error"]),
  drop_reason: new Set([
    "none", "invalid_event", "invalid_surface", "duplicate", "rate_limited", "daily_budget", "transport_error",
  ]),
  source: new Set([
    "mutation", "runtime", "renderer_route", "renderer_project", "renderer_startup", "ipc",
    // How an account sign-in ran: the browser on this machine, or a code
    // entered on another device.
    "browser", "device_code",
  ]),
  // `cloud` | `own_machine`: which kind of machine a remote connect was to (action "remote_connect").
  mode: new Set(["direct", "relay", "local", "remote", "manual", "automatic", "attached", "embedded", "cloud", "own_machine"]),
  entry_point: new Set([
    "project_file", "environment", "app_icon", "machine_runtime", "project_runtime", "hosted_web_client",
    "local", "remote",
  ]),
  release_channel: new Set(["stable", "beta", "alpha", "development", "unknown"]),
  summary_kind: new Set(["overall", "client", "provider", "model", "jev"]),
  reason: new Set(AUTO_UPDATE_INSTALL_ABORT_REASONS),
  // Derived from the normalizer's own enum so the two cannot drift. Deliberately
  // not folded into `reason`: that key is pinned to the auto-update abort set,
  // and widening it would weaken that event's guarantee.
  crash_reason: new Set<string>([
    ...RENDERER_GONE_ANALYTICS_REASONS,
    RENDERER_GONE_UNKNOWN_REASON,
  ]),
  escalation_reason: new Set(["hard_deadline", "post_staging"]),
  // How far a failed update's quit got (`PendingInstallUpdate.handoffStep`).
  handoff_step: new Set(["none", ...PENDING_INSTALL_HANDOFF_STEPS]),
  // What held a failed Windows install's files (`updateBlockCause`).
  blocked_by: new Set(UPDATE_BLOCK_CAUSES),
  install_source: new Set(["direct_download", "homebrew", "install_script", "development", "unknown"]),
  trigger: new Set([
    "work_session_completed", "cli_session_started",
    // What started an agent turn (`TURN_TRIGGERS`, on the turn events).
    "user", "restart_resume", "scheduled_wake", "automation", "other",
  ]),
  user_action: new Set(["accepted", "deferred", "dismissed"]),
  // A closed, code-authored vocabulary with no user data in it, which is why it
  // gets an exact allowlist instead of going through `error_kind`'s coarsening
  // -- that would flatten integrity, disk-space and extract into "other" and
  // lose the only signal worth collecting here. Typed as ToolErrorKind so a
  // rename in errors.ts fails the build instead of silently dropping a value.
  //
  // `not-installed` is deliberately absent. The sole emitter of this property
  // is captureOutcome() in services/tools/agentToolsCacheService.ts, which
  // reports the kind of an `ensureTools` rejection; `not-installed` is thrown
  // only by `resolveTool`, and the ensure path checks the install sentinel
  // directly (readInstalledEntry returns null, it does not throw). Add it back
  // if an ensure ever starts surfacing it.
  tool_error_kind: new Set<ToolErrorKind>([
    "manifest", "unsupported-target", "network", "integrity", "disk-space", "extract",
    "lock-timeout", "filesystem",
  ]),
  action_domain: ADE_ACTION_DOMAIN_ALLOWLIST,
  expected_kind: new Set<string>(["user", "environment", "network", "expected", "unexpected"]),
  // The account directory's own refusals, read off the one list that defines
  // them, plus the honest bucket for a refusal a newer directory names and this
  // build has never heard of. The brain's user-facing sentence is NOT a
  // fallback: it is free text.
  refusal_code: new Set<string>([...ACCOUNT_MACHINE_REFUSAL_CODES, "other"]),
  failure_kind: new Set<string>(["timeout", "auth", "network", "exists", "other"]),
  busy_reason: new Set<string>(["writer_lock", "turn_active"]),
  cause: new Set<string>(ACCOUNT_PUBLISH_FAILURE_CAUSES),
  kind: new Set<string>(["memory", "swap", "wal", "cpu"]),
  severity: new Set<string>(["warn", "critical"]),
  emulator_count: new Set<string>(["0", "1", "2", "3_4", "5_plus"]),
  ram_gb_bucket: new Set<string>(RAM_GB_BUCKETS),
};

export function safeProductAnalyticsString(value: ProductAnalyticsPropertyValue): string | null {
  if (typeof value !== "string" || value.length > 256) return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed && trimmed.length <= 80 && SLUG_VALUE.test(trimmed) ? trimmed : null;
}

/** The `error_kind` buckets. A sender that already names one keeps it. */
const ERROR_KIND_BUCKETS = new Set([
  "timeout", "expired", "cancelled", "permission", "network", "type_error", "range_error", "syntax_error",
  "rate_limit", "budget", "busy", "cli_missing", "other",
  // A failed agent turn's finer kinds (`turnFailureKind`).
  "server_overloaded", "context_too_long", "model_unavailable", "process_exited", "plan", "session_lost",
]);

function coarseErrorKind(value: ProductAnalyticsPropertyValue): string | null {
  if (typeof value !== "string" || value.length > 256) return null;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return null;
  if (ERROR_KIND_BUCKETS.has(normalized)) return normalized;
  if (normalized.includes("timeout")) return "timeout";
  if (normalized.includes("expired")) return "expired";
  if (normalized.includes("abort") || normalized.includes("cancel")) return "cancelled";
  if (normalized.includes("permission") || normalized.includes("auth")) return "permission";
  if (["network", "socket", "fetch", "connect"].some((part) => normalized.includes(part))) return "network";
  if (normalized.includes("typeerror")) return "type_error";
  if (normalized.includes("rangeerror")) return "range_error";
  if (normalized.includes("syntaxerror")) return "syntax_error";
  return "other";
}

function safeStringProperty(key: string, value: ProductAnalyticsPropertyValue): string | null {
  if (key === "action") {
    if (typeof value !== "string" || value.length > 256) return null;
    const raw = value.trim();
    return raw === "open" || isMeaningfulUsageAction(raw) || ANALYTICS_ONLY_ACTIONS.has(raw) ? raw : null;
  }
  if (key === "error_kind") return coarseErrorKind(value);
  if (key === "brain_frame") {
    if (typeof value !== "string" || value.length > 96) return null;
    const frame = value.trim();
    return BRAIN_FRAME_VALUE.test(frame) ? frame : null;
  }
  if (key === "error_code") {
    if (typeof value !== "string" || value.length > 256) return null;
    const normalized = value.trim().toLowerCase();
    return ERROR_CODE_VALUE.test(normalized) ? normalized : null;
  }
  const safe = safeProductAnalyticsString(value);
  if (!safe) return null;
  const allowlist = SAFE_STRING_VALUES[key];
  return !allowlist || allowlist.has(safe) ? safe : null;
}

/**
 * Events no person caused: rollups, budget accounting, and reliability facts
 * the app or brain records on its own. They carry `interactive: false` so an
 * active-user count can leave them out.
 */
const BACKGROUND_EVENTS = new Set<ProductAnalyticsEventName>([
  "ade_daily_usage_summary", "ade_analytics_budget",
  "ade_update_install_aborted", "ade_update_quit_escalated", "ade_update_install_did_not_land",
  "ade_update_auto_applied", "ade_update_auto_apply_cancelled", "ade_update_prompted",
  "ade_brain_recovered", "ade_renderer_recovered", "ade_publish_failing", "ade_relay_suppressed",
  "ade_account_session_unreadable", "ade_tool_fetched", "ade_brain_action_failed",
  "ade_resource_pressure",
  "$exception",
]);

/** The app a person used. `api` is the brain or CLI, which cannot see one. */
const CLIENT_BY_SURFACE: Record<ProductAnalyticsCapture["surface"], string> = {
  desktop: "desktop",
  web: "web",
  cli: "cli",
  mobile: "ios",
  api: "runtime",
};

/**
 * `client` and `interactive`, added to every event the service sends.
 * An automation's work session is a run nobody started by hand, and so is a
 * feature use the app ran on its own (`mode: "automatic"`: a scheduled
 * storage sweep, an automatic compaction, a chat title regenerated after a
 * turn). Those are product facts, but counting them as use would make every
 * open install look feature-active.
 */
export function productAnalyticsEventContext(
  event: ProductAnalyticsEventName,
  surface: ProductAnalyticsCapture["surface"],
  properties: Readonly<Record<string, unknown>> | null | undefined,
): { client: string; interactive: boolean } {
  const feature = properties?.feature;
  const automationRun = feature === "automations"
    && (event === "ade_work_session_started" || event === "ade_work_session_completed");
  const automaticFeatureUse = (event === "ade_feature_used" && properties?.mode === "automatic")
    || (event === "$ai_generation" && feature === "automations");
  return {
    client: CLIENT_BY_SURFACE[surface],
    interactive: !BACKGROUND_EVENTS.has(event) && !automationRun && !automaticFeatureUse,
  };
}

export function sanitizeProductAnalyticsProperties(
  event: ProductAnalyticsEventName,
  properties: ProductAnalyticsCapture["properties"],
): Record<string, string | number | boolean> {
  const sanitized: Record<string, string | number | boolean> = {};
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) return sanitized;
  let visited = 0;
  for (const key in properties) {
    if (!Object.prototype.hasOwnProperty.call(properties, key)) continue;
    if ((visited += 1) > 32) break;
    if (!EVENT_PROPERTY_KEYS[event].has(key)) continue;
    const value = properties[key];
    if (STRING_PROPERTIES.has(key)) {
      const safe = safeStringProperty(key, value);
      if (safe != null) sanitized[key] = safe;
    } else if (NUMBER_PROPERTIES.has(key) && typeof value === "number" && Number.isFinite(value)) {
      sanitized[key] = Math.max(0, Math.min(1_000_000_000_000, Math.round(value)));
    } else if (BOOLEAN_PROPERTIES.has(key) && typeof value === "boolean") {
      sanitized[key] = value;
    }
  }
  return sanitized;
}
