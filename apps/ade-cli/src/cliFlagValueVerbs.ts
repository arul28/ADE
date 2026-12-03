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
import { checkRemoteAdeCommand } from "./services/remoteMcp/remoteMcpCommandPolicy";

/* ──────────────────────────────────────────────────────────────────────────
   A VERB WRITTEN AFTER A VALUE FLAG.

   Most command families read their verb as the first word that is not a
   flag, so `linear --issue-id ADE-298 issue` reads `ADE-298` as the verb and
   fails. `buildCliPlan` builds the argv as typed first. Only when that fails
   with a usage error does it look for the real verb behind the flag
   ({@link flagValueVerbRepair}):

   - When the command with that verb written first only reads, the plan is
     built from it. "Only reads" is the read-only DAEX MCP policy
     (`checkRemoteAdeCommand` with the `read` scope), applied to the
     verb-first argv.
   - When it changes anything, nothing is repaired: the usage error stands,
     with one sentence that says where the verb goes.

   Only reads, because the choice of verb is a guess about which word is a
   flag's value. A wrong guess on a read shows the wrong thing; on a write it
   could delete, close, stop or send. An argv that builds as typed never
   changes, and a verb missing from a set below only loses the repair.

   Machine targeting hands on the same argv ({@link commandAsPlanned}), and
   the chat lookup reads what it hands on, so a repaired read is targeted and
   looked up like its verb-first twin.

   Accepted limits. A boolean flag between a value flag and the verb hides
   the verb (`prs --pr 12 --draft list` fails as typed). A word after a
   boolean flag counts as its value, so a repaired read may still read a
   word as an id that was meant otherwise (`prs --draft 12 show` shows PR
   12); at worst it shows the wrong thing. A value that is itself a verb,
   written before the real verb, is read as the verb by the argv as typed
   (`secrets --reason rm get X` runs `rm`); nothing moves past a verb read as
   typed, so this neither causes nor fixes that.

   This file imports from ./cli and ./cli imports it back: nothing here reads
   an import at module load, and the sets are built on first use.
   ────────────────────────────────────────────────────────────────────────── */

/** A hidden verb moved in front: the argv, and the words for the hint. */
interface VerbMove {
  command: string[];
  /** The family word and any verb read in place, as typed (`prs stacks`). */
  inPlace: string[];
  /** The verbs moved in front of the flags, in order (`sync`). */
  moved: string[];
}

/**
 * `command` with each verb a value flag hid moved to just after its parent
 * word, level by level (`prs`, then `prs stacks`), or null when nothing moves.
 * A level with no verb set ({@link commandFamilyVerbs}) ends the walk, and
 * nothing at or past a `--` is read or moved.
 *
 * At each level:
 * - When the first word that is no flag is a verb of the family, the family
 *   reads it as typed and nothing there moves, even when the build fails.
 * - Else the verb is the first word that is no flag and does not follow a
 *   bare flag (one with no `=`): such a word may be that flag's value, so it
 *   is never the verb. A word right after the parent or after `--flag=value`
 *   is a positional; when it is no verb, nothing moves. So a mistyped verb
 *   (`prs --pr 12 comnent close`) never moves the verb after it.
 * - When any other word that is no flag is also a verb of the family,
 *   nothing moves at all: which one is the verb is a guess. A verb of the
 *   chosen verb's own nested set does not count (`prs --pr 12 stacks list`).
 */
function hiddenVerbMove(command: readonly string[]): VerbMove | null {
  const out = [...command];
  let parent = out.findIndex((word) => word !== "--" && !word.startsWith("-"));
  if (parent < 0) return null;
  const terminator = out.indexOf("--", parent + 1);
  const end = terminator < 0 ? out.length : terminator;
  const isFlag = (index: number) => out[index]?.startsWith("-") === true;
  const isBareFlag = (index: number) => isFlag(index) && !out[index]!.includes("=");
  const typed = out[parent]!;
  let path = CLI_COMMAND_ALIASES[typed] ?? typed;
  const inPlace = [typed];
  const moved: string[] = [];
  for (let verbs = commandFamilyVerbs(path); verbs; verbs = commandFamilyVerbs(path)) {
    let verb = parent + 1;
    while (verb < end && isFlag(verb)) verb += 1;
    if (verb >= end) break;
    if (!verbs.has(out[verb]!)) {
      verb = parent + 1;
      while (verb < end && (isFlag(verb) || isBareFlag(verb - 1))) verb += 1;
      const word = out[verb];
      if (verb >= end || word === undefined || !verbs.has(word)) break;
      const nested = commandFamilyVerbs(`${path} ${word}`);
      for (let other = parent + 1; other < end; other += 1) {
        const candidate = out[other]!;
        // In any case: a check that lowercases (machine targeting) must not read another verb than the move.
        if (other !== verb && !isFlag(other) && verbs.has(candidate.toLowerCase()) && !nested?.has(candidate)) return null;
      }
      out.splice(verb, 1);
      out.splice(parent + 1, 0, word);
      verb = parent + 1;
      moved.push(word);
    } else if (moved.length === 0) {
      inPlace.push(out[verb]!);
    }
    parent = verb;
    path = `${path} ${out[verb]}`;
  }
  return moved.length > 0 ? { command: out, inPlace, moved } : null;
}

/**
 * `command` with each verb a value flag hid moved in front, by the rule of
 * {@link hiddenVerbMove}, or null. Whether it only reads is not checked: for
 * a help topic, which runs nothing.
 */
export function withFlagValueVerbsMoved(command: readonly string[]): string[] | null {
  return hiddenVerbMove(command)?.command ?? null;
}

/** Whether `command` (verb first) only reads, by the read-only DAEX MCP policy. */
function onlyReads(command: readonly string[]): boolean {
  const typed = command[0] ?? "";
  // The policy knows few of the CLI's spellings; the family runs as its own name.
  const family = CLI_COMMAND_ALIASES[typed] ?? typed;
  return checkRemoteAdeCommand([family, ...command.slice(1)], "read", { hasStdin: true }).ok;
}

type FlagValueVerbRepair =
  | { reads: true; command: string[]; hint: string }
  | { reads: false; hint: string };

/**
 * For a command whose build as typed failed with a usage error: the
 * verb-first argv to build instead when it only reads, or null when no verb
 * hides behind a flag; and the sentence to add to the error that stands (a
 * write's, or a read whose verb-first build fails too). The sentence names
 * the command words and verbs only, never a flag's value.
 */
export function flagValueVerbRepair(command: readonly string[]): FlagValueVerbRepair | null {
  const move = hiddenVerbMove(command);
  if (!move) return null;
  const verbs = move.moved.join(" ");
  const hint = `Put \`${verbs}\` right after \`${move.inPlace.join(" ")}\`, before its flags: daex ${move.inPlace.join(" ")} ${verbs} …`;
  return onlyReads(move.command) ? { reads: true, command: move.command, hint } : { reads: false, hint };
}

/**
 * `command` as `buildCliPlan` reads it: the repaired read, else as typed.
 * Only exact for a family whose builder refuses a first word that is none of
 * its verbs (then a move means the build as typed fails), so machine
 * targeting uses it for those alone.
 */
export function commandAsPlanned(command: readonly string[]): string[] {
  const repair = flagValueVerbRepair(command);
  return repair?.reads ? repair.command : [...command];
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
function commandFamilyVerbs(path: string): ReadonlySet<string> | undefined {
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
    demote detach-issue detach-linear detach-linear-issue dismiss-takeover events fallback fallback-chain file-rewind fork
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
  add(["scouts", "scout", "bots", "bot"], words("list ls show create new rename look project brain model home move mute unmute delete rm ask send status"));
  // Every verb `buildLinearPlan` dispatches on.
  add(["linear"], [...words(`
    attach attach-issue attach-linear-issue detach detach-issue detach-linear-issue issues attached my-issues
    comment set-state status state assign unlabel remove-label edit update label add-label issue show-issue
    get-issue graphql gql quick-view quick overview picker-data picker search-issues search issue-comments
    comments create file follow-up relate link project-update project-status inbox notifications
    duplicate mark-duplicate comment-edit edit-comment comment-delete delete-comment`),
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
  add(["machines"], words("connect forget get info list ls reconnect remove rename repair rm show unforget unhide view"));
  add(["sync"], words("devices help list-devices name pair-device refresh refresh-discovery security status web web-pair webclient"));
  add(["sync security"], words("status show get require-dpop dpop"));
  add(["projects"], words("add clone delete inspect list ls prune register remove retry rm touch"));
  return byPath;
}
