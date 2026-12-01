import {
  BROWSER_SESSION_ACTION_MODES,
  CHAT_SELF_REPORT_SUBCOMMANDS,
  CLI_COMMAND_ALIASES,
  CLOUD_ON_COMPUTER_PLANS,
  GIT_STASH_TOOL_BY_ACTION,
  LINEAR_SET_FIELD_COMMANDS,
  PR_SCALAR_ACTIONS,
  SCHEDULED_WORK_OPERATIONS,
} from "./cli";
import { ANDROID_VERBS } from "./cliAndroid";
import { PASSWORDS_SUBCOMMANDS } from "./cliPasswords";

/* ──────────────────────────────────────────────────────────────────────────
   A VERB WRITTEN AFTER A VALUE FLAG.

   Most command families read their verb as the first word that is not a
   flag, so in `linear --issue-id ADE-298 issue` the value `ADE-298` is read
   as the verb. `buildCliPlan` builds the argv as typed first; only when that
   fails with a usage error does it move the real verb in front of the flag
   ({@link withFlagValueVerbsMoved}) and build once more. So an argv that
   builds as typed never changes, and a verb missing from a set below only
   loses the repair.

   This file imports from ./cli and ./cli imports it back: nothing here reads
   an import at module load, and the sets are built on first use.
   ────────────────────────────────────────────────────────────────────────── */

/**
 * `command` with each verb a value flag hid moved to just after its parent
 * word, level by level (`prs`, then `prs stacks`), or null when nothing moved.
 * A level with no verb set ({@link commandFamilyVerbs}) ends the walk, and
 * nothing at or past a `--` is read or moved.
 *
 * At each level the verb is the first word that is no flag and does not
 * follow a bare flag (one with no `=`): any such word may be that flag's
 * value, so it is never taken as the verb. A word right after the parent or
 * after `--flag=value` is a real positional (an id, say), so when it is no
 * verb nothing moves and the usage error stands; the same holds for a
 * mistyped verb, so `prs --pr 12 comnent close` never closes the PR.
 *
 * Accepted limits: a boolean flag between a value flag and the verb hides the
 * verb (`prs --pr 12 --draft create` fails as typed); a stray word after a
 * boolean flag is read as its value (`prs --draft 12 close` closes PR 12).
 * A value that is itself a verb, written before the real verb, is read as the
 * verb by the argv as typed (`secrets --reason rm get X` runs `rm`); this
 * repair never runs for an argv that builds, so it neither causes nor fixes that.
 */
export function withFlagValueVerbsMoved(command: readonly string[]): string[] | null {
  const out = [...command];
  let parent = out.findIndex((word) => word !== "--" && !word.startsWith("-"));
  if (parent < 0) return null;
  const terminator = out.indexOf("--", parent + 1);
  const end = terminator < 0 ? out.length : terminator;
  const isFlag = (index: number) => out[index]?.startsWith("-") === true;
  const isBareFlag = (index: number) => isFlag(index) && !out[index]?.includes("=");
  const typed = out[parent] ?? "";
  let path = CLI_COMMAND_ALIASES[typed] ?? typed;
  let moved = false;
  for (let verbs = commandFamilyVerbs(path); verbs; verbs = commandFamilyVerbs(path)) {
    let verb = parent + 1;
    while (verb < end && (isFlag(verb) || isBareFlag(verb - 1))) verb += 1;
    const word = out[verb];
    if (verb >= end || word === undefined || !verbs.has(word)) break;
    // A flag's value sits before the verb: the family would read it as the verb.
    if (out.slice(parent + 1, verb).some((before) => !before.startsWith("-"))) {
      out.splice(verb, 1);
      out.splice(parent + 1, 0, word);
      verb = parent + 1;
      moved = true;
    }
    parent = verb;
    path = `${path} ${word}`;
  }
  return moved ? out : null;
}

/**
 * The verb set of a command family whose verb is a closed set, by command
 * path (`prs`, `prs stacks`). Each comes from its builder's dispatch: its
 * table where it has one, else the words its if-chain compares, aliases
 * included. Left out on purpose: families whose first word may be an id, a
 * prompt or a raw service action (`shell`, `terminal`, `apple`,
 * `app-control`, `search`, `code`, `git rebase`, `lanes conflicts`,
 * `sync name`), and those parsed after the plan (`cursor`, `brain`,
 * `runtime`, `mcp`).
 */
export function commandFamilyVerbs(path: string): ReadonlySet<string> | undefined {
  commandFamilyVerbsByPath ??= buildCommandFamilyVerbs();
  return commandFamilyVerbsByPath.get(path);
}

let commandFamilyVerbsByPath: ReadonlyMap<string, ReadonlySet<string>> | null = null;

function buildCommandFamilyVerbs(): ReadonlyMap<string, ReadonlySet<string>> {
  const byPath = new Map<string, ReadonlySet<string>>();
  // Paths start with the family's name after CLI_COMMAND_ALIASES, so every
  // other spelling the dispatcher takes is listed with it.
  const add = (paths: readonly string[], verbs: Iterable<string>) => {
    const set = new Set(verbs);
    for (const path of paths) byPath.set(path, set);
  };
  const words = (text: string) => text.trim().split(/\s+/);
  add(["lanes"], words(`
    action actions appearance archive archive-and-reclaim attach-linear attach-linear-issue conflicts create
    defaults delete deleted deps detach-linear detach-linear-issue drift linear-link link-linear
    link-linear-issue list ls merge preview-reclaim reclaim reclaim-preview reclaim-risk refresh rename rm
    share shares show status templates unarchive unlink-linear unlink-linear-issue`));
  add(["lanes templates"], words("list show save default apply delete"));
  add(["lanes deleted"], words("list ls restore undo reopen remove rm delete"));
  add(["harness", "harnesses"], words("env id list models providers route-id routes test"));
  add(["new"], words("chat cli"));
  add(["git"], words(`
    action actions branch branches checkout cherry-pick commit commit-files commit-message commit-reachable
    conflict conflicts create-tag diff discard fetch file-history files history identity is-commit-reachable
    is-reachable merge message pull push rebase redo reset reset-to-commit restore revert show-message stage
    stage-all stash status sync sync-status tag undo unstage unstage-all user user-identity`));
  add(["git conflict", "git conflicts"], words("show status resolve continue abort"));
  add(["git stash"], Object.keys(GIT_STASH_TOOL_BY_ACTION));
  add(["diff"], words("actions changes file patch summary"));
  add(["prs"], [...words(`
    action actions assignees auto-merge automerge body checks cleanup cleanup-branch close comment
    comment-edit comment-react comments conflicts create delete detail draft github-snapshot health labels
    land link link-chat list list-open list-repo-open ls mobile-snapshot open ready refresh reopen reply rerun
    rerun-failed-checks resolve-thread review review-comment review-comments reviewers ship show stack stacks
    thread title unlink-chat unwatch update-body update-comment update-description update-title view watch
    watch-status`), ...Object.keys(PR_SCALAR_ACTIONS)]);
  add(["prs stacks", "prs stack"], words("list sync create add unstack"));
  add(["prs labels"], ["set"]);
  add(["prs reviewers"], ["request"]);
  add(["prs review"], ["submit"]);
  add(["prs review-comment"], ["post"]);
  add(["prs thread"], ["set-resolved"]);
  add(["prs conflicts"], words("list analysis"));
  add(["history"], words("actions commits export get list log ls show view"));
  add(["session"], words("action actions clear-wake clear-woke get move show snooze status unsnooze wake"));
  add(["chat"], [...words(`
    action actions answer archive attach-issue attach-linear attach-linear-issue call catalog
    clear-goal codex-goal codex-goal-status configure continue-on-account create delete delete-goal deleted
    demote detach-issue detach-linear detach-linear-issue dismiss-takeover events file-rewind fork
    generate-names generate_names goal goal-clear goal-status handoff inbox interrupt issues keep-reporting
    launch launch-cancel launch-status launches linear-issues list list-linear-issues list-subagents ls message
    messages model-catalog models move names notify pending pending-inputs promote read recover recovery
    reparent resolve-message resolve-unprocessed respond restart restart-session restore-cancelled-queue
    restore-queue resume resume-now rewind rewind-files rm scheduled-work send set-parent show side side-chat
    slash status steer stop stop-task subagent subagent-transcript subagents switch-account transcript
    unarchive undo-stop unprocessed update updateSession wait waits`), ...CHAT_SELF_REPORT_SUBCOMMANDS]);
  add(["chat scheduled-work"], SCHEDULED_WORK_OPERATIONS);
  add(["chat deleted"], words("list ls reopen restore undo remove rm delete"));
  add(["drafts"], words("list create schedule update delete rm now show"));
  // Every verb `buildLinearPlan` dispatches on.
  add(["linear"], [...words(`
    attach attach-issue attach-linear-issue detach detach-issue detach-linear-issue issues attached my-issues
    comment set-state status state assign unlabel remove-label edit update label add-label issue show-issue
    get-issue graphql gql quick-view quick overview picker-data picker search-issues search issue-comments
    comments create file follow-up relate link project-update project-status inbox notifications`),
  ...Object.keys(LINEAR_SET_FIELD_COMMANDS)]);
  add(["tests"], words("actions list log logs run runs stop suites"));
  add(["scene", "scenes"], words("guide help preview"));
  add(["files"], words(`
    actions cat create delete ls mkdir mv pull push quick-open read rename rm roots search tree workspace
    workspaces write`));
  add(["proof"], words(`
    actions attach backends broken capture delete environment ingest interact launch list ls prune publish
    record recover remove review rm screenshot status step`));
  add(["mac-desktop", "screen", "windows-desktop", "windows-desk"], words(`
    actions bring capture claim click close create destroy display drag focus help input-lease key launch
    lease list live ls minimise minimize observe open present press promote proof quit raise record recording
    release release-display request-lease resolution reveal screenshot scroll setup show snapshot start
    status stop stream stream-status take-over takeover tap type type-text wait wait-for windows`));
  add(["android"], ANDROID_VERBS);
  add(["browser"], [...words(`
    actions activate approve-origin attach authorize claim clear-selection close close-tab connect detach
    dev-server dev-servers devservers disconnect eval evaluate exec go hand-off handoff help inspect
    inspect-start inspect-stop js list localhost navigate new new-tab open open-panel panel request-access
    reveal select-current selected selection servers session sessions show sign-in start-inspect status stop
    stop-inspect switch tab tabs`), ...BROWSER_SESSION_ACTION_MODES]);
  add(["work-tools"], words("actions get help open set set-active state status"));
  add(["ui"], words("help show open reveal"));
  add(["usage"], words(`
    action actions ade budget get left limit limits poll price prices refresh snapshot spend stats status turns`));
  add(["usage budget"], words("get set update check cumulative totals"));
  add(["usage prices", "usage price"], words("list get set"));
  add(["router"], words("efficiency list pick preview refresh routes shadow"));
  add(["models"], words("catalog list sheet"));
  add(["storage"], words("action actions compress get maintain maintenance run-maintenance scan snapshot status"));
  add(["archive"], words("delete list ls remove restore rm status summary unarchive"));
  add(["secrets", "secret"], words("actions add ask copy cp delete exec get list ls put read remove request rm run set show view"));
  add(["passwords", "password"], Object.keys(PASSWORDS_SUBCOMMANDS));
  add(["messages", "texts", "imessage"], words("status chats recent read list send"));
  add(["integrations", "integration"], words("add connect list ls request status"));
  add(["cloud"], [...words(`
    status list ls machines hours credits phone-provider invite invites create new sleep wake start recommend
    resize copy fork move delete rm update limits lanes lane chats chat sessions session terminals backups
    backup jobs job project ready`), ...CLOUD_ON_COMPUTER_PLANS.keys()]);
  add(["proxy"], words("ensure-running login logout show sign-in sign-out start status stop"));
  add(["providers", "provider"], words("status opencode sign-in sign-in-code sign-in-status actions accounts account"));
  add(["providers accounts", "providers account", "provider accounts", "provider account"], words(`
    add create default delete forget list login login-command ls new refresh remove rename rm set-default use`));
  add(["settings"], words("find search where pr-transcript-gists transcript-gists gist-transcripts actions action"));
  add(["operations"], words("log logs show status wait"));
  add(["actions"], words("call describe direct list ls run schema show status tool wait"));
  add(["automations"], words(`
    cleanup cleanup-test cleanups create delete example get ingress linear linear-ingress list run run-detail
    run-on run-show runs show test toggle trigger update webhook webhook-gateway webhooks`));
  add(["update"], words(`
    actions apply check check-for-updates check-now dismiss dismiss-installed dismiss-installed-notice install
    quit-and-install show snapshot state status`));
  add(["github"], words("actions app app-auth auth help issue issues"));
  add(["github issue", "github issues"], words(`
    help view show get list ls create new edit comment close reopen label labels assign assignees milestone type
    sub-issue add-sub-issue link-sub-issue`));
  add(["github app-auth", "github app", "github auth"], words("status show login authorize start clear logout sign-out"));
  add(["issue"], words("help list ls view get show resolve comment state set-state create open-url open"));
  add(["jira"], words(`
    help status connect disconnect projects list issues issue view show create edit comment transition assign
    label unlabel`));
  add(["machines"], words("connect get info list ls reconnect remove rename repair rm show view"));
  add(["sync"], words("devices help list-devices name pair-device refresh refresh-discovery security status web web-pair webclient"));
  add(["sync security"], words("status show get require-dpop dpop"));
  add(["projects"], words("add clone delete inspect list ls prune register remove retry rm touch"));
  return byPath;
}
