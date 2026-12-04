import { ADE_ACTION_ACCESS } from "../../../../desktop/src/shared/adeActionAccess";
import { isSecretBearingAdeAction } from "../../../../desktop/src/main/services/adeActions/actionPolicy";
import { ANDROID_SDK_PERSON_ONLY_ACTIONS } from "../../../../desktop/src/shared/types/androidEmulator";
import type { RemoteMcpScope } from "../../../../desktop/src/shared/types/remoteMcp";
import { CLOUD_LANE_MACHINE } from "../../../../desktop/src/shared/cloudLaneLaunch";
import { devicesSubcommand } from "../../../../desktop/src/shared/types/deviceSources";

/**
 * Which `ade` commands a remote AI app may run, by the scope of its connection.
 *
 * `write` is full access: the app can do what the person could do in a
 * terminal. The commands refused are the ones that would outlive or get
 * around the switch that grants the access (managing remote access itself,
 * minting account tokens, signing the machine in or out), or that cannot work
 * without a terminal and would cut the connection (the brain's own lifecycle,
 * interactive setup, a hard reset).
 *
 * Both scopes fail closed. Every top-level command is either in
 * FULL_ACCESS_COMMANDS or in BLOCKED_COMMANDS; a command in neither is refused,
 * so a new `ade` command is unavailable remotely until someone decides which
 * list it belongs in (and, if it only reads, adds it to READ_ONLY_COMMANDS).
 *
 * `read` is an allowlist of commands that only read. Anything not on the list
 * is refused, so a new command is read-only-unavailable until someone adds it.
 */


const MAX_REMOTE_ARGS = 64;
const MAX_REMOTE_ARG_CHARS = 8_000;

/** Never runnable remotely, at any scope. */
const BLOCKED_COMMANDS: ReadonlyMap<string, string> = new Map([
  ["mcp", "DAEX MCP is managed on the machine itself, not by a connected app."],
  ["login", "Signing this machine in or out is done on the machine itself."],
  ["logout", "Signing this machine in or out is done on the machine itself."],
  ["connect", "Linking this machine to an account is done on the machine itself."],
  ["setup", "Setup is interactive and runs on the machine itself."],
  ["reset", "Resetting DAEX is done on the machine itself."],
  ["brain", "Starting or stopping DAEX's brain would cut this connection."],
  ["serve", "Starting or stopping DAEX's brain would cut this connection."],
  ["runtime", "Running another DAEX runtime is not available remotely."],
  ["rpc", "The raw RPC stream is not available remotely."],
  ["desktop", "Opening the desktop app is done on the machine itself."],
  ["account", "Account tokens outlive DAEX MCP, so they are created on the machine itself."],
]);

/**
 * Every other top-level command, with the spellings the CLI accepts. Full
 * access runs these; read-only runs the subset in READ_ONLY_COMMANDS.
 */
const FULL_ACCESS_COMMANDS: ReadonlySet<string> = new Set([
  "action", "actions", "ade-browser", "cloud", "android", "app", "app-control", "apple", "apps", "archive", "archived", "artifact",
  "artifacts", "auth", "auto-update", "automation", "automations", "browser", "built-in-browser",
  "builtin-browser", "calendar", "chat", "chats", "computer", "computer-use", "config", "contacts", "cursor", "desk", "diff", "diffs",
  "code", "codes", "device", "devices", "disk", "doctor", "drafts", "electron", "file", "files", "gh", "git", "github", "harness", "harnesses",
  "health", "help", "history", "imessage", "init", "integration", "integrations", "ios", "ios-sim", "issue", "jira", "lane", "lanes", "linear", "link", "location",
  "mac-desk", "mac-desktop", "machine", "machines", "mail", "messages", "models", "new", "notes", "notify", "open", "operation",
  "operations", "password", "passwords", "pr", "project", "projects", "proof", "provider", "providers", "proxy", "prs", "pty", "quota",
  "quotas", "reminders", "report-issue", "scout", "scouts", "bot", "bots", "router", "scene", "scenes", "screen", "search", "secret", "secrets", "session",
  "sessions", "setting", "settings", "shell", "simulator", "skill", "skills", "status", "storage", "sync",
  "term", "terminal", "test", "tests", "texts", "tools", "tools-pane", "triage", "ui", "update", "updates", "usage",
  "version", "windows-desk", "windows-desktop", "work", "work-tools", "worktools",
]);

/**
 * The read-only allowlist. A key is the command, or `command subcommand` for
 * three-word commands; the value is the allowed subcommands, or `true` when the
 * command takes no subcommand (any following words are its own arguments).
 */
const READ_ONLY_COMMANDS: ReadonlyMap<string, ReadonlySet<string> | true> = new Map<string, ReadonlySet<string> | true>([
  ["help", true],
  ["doctor", true],
  ["search", true],
  // `find` and `list` read the built-in settings lists; `get` reads one value.
  ["settings", new Set(["find", "search", "where", "list", "ls", "get"])],
  ["setting", new Set(["find", "search", "where", "list", "ls", "get"])],
  ["config", new Set(["find", "search", "where", "list", "ls", "get"])],
  ["auth", new Set(["status"])],
  // Connected or not, and as whom; never a credential.
  // Saved logins: sites and usernames, never a value (codes and texts need full access).
  ["passwords", new Set(["list", "ls", "status"])],
  ["password", new Set(["list", "ls", "status"])],
  ["integrations", new Set(["status"])],
  ["integration", new Set(["status"])],
  ["apps", new Set(["list", "status", "approvals"])],
  ["contacts", new Set(["list", "search"])],
  ["notes", new Set(["list", "search"])],
  ["reminders", new Set(["list", "search"])],
  ["calendar", new Set(["list", "upcoming"])],
  ["mail", new Set(["list", "search"])],
  ["location", true],
  // cloud machines: names, states, prices, never the key.
  // Nothing that spends money or deletes is reachable from here.
  ["cloud", new Set(["status", "list", "ls", "machines", "hours", "limits"])],
  ["machines", new Set(["list", "show"])],
  // The devices on this computer, and a chat's choice (an app has none). `use`
  // is refused for every scope above.
  ["devices", true],
  ["projects", new Set(["list"])],
  // `defaults` reads the new-lane defaults; `defaults set` is refused below.
  // `share` lists a lane's shares in its read form only (`isLaneShareListForm`).
  ["lanes", new Set(["list", "show", "actions", "reclaim-preview", "defaults", "share"])],
  ["lane", new Set(["list", "show", "actions", "reclaim-preview", "defaults", "share"])],
  // `ade lanes deleted list` reads Recently deleted; `restore` creates a lane.
  ["lanes deleted", new Set(["list", "ls"])],
  ["lane deleted", new Set(["list", "ls"])],
  ["git", new Set(["status", "branches", "is-reachable"])],
  ["diff", new Set(["changes", "file", "patch", "actions"])],
  ["files", new Set(["tree", "read", "search", "workspaces", "quick-open"])],
  ["operations", new Set(["status", "wait"])],
  ["prs", new Set(["list", "list-open", "show", "checks", "comments", "watch-status", "github-snapshot"])],
  ["prs stacks", new Set(["list"])],
  ["chat", new Set([
    "list", "inbox", "pending", "read", "show", "status", "launches", "launch-status", "waits", "subagents", "models",
    "linear-issues", "actions", "wait", "events",
  ])],
  // `ade chat deleted list` reads Recently deleted; `reopen` creates a chat.
  ["chat deleted", new Set(["list", "ls"])],
  // `ade chat fallback show` reads a chat's fallback chain; `set` and `clear` change it.
  ["chat fallback", new Set(["show", "get"])],
  ["terminal", new Set(["list", "read", "active"])],
  ["history", new Set(["list", "show", "commits"])],
  ["drafts", new Set(["list", "show"])],
  // DAEX Scouts: the list, one scout and its status. Asking one is a turn of work (full access).
  ["scouts", new Set(["list", "ls", "show", "status"])],
  ["scout", new Set(["list", "ls", "show", "status"])],
  ["bots", new Set(["list", "ls", "show", "status"])],
  ["bot", new Set(["list", "ls", "show", "status"])],
  ["session", new Set(["show", "actions"])],
  ["linear", new Set(["issue", "issues"])],
  ["jira", new Set(["status", "list", "issue", "projects"])],
  ["issue", new Set(["list", "view"])],
  ["github", new Set(["actions"])],
  ["github issue", new Set(["list", "view"])],
  ["github app-auth", new Set(["status"])],
  ["automations", new Set(["list", "show", "runs", "run-show"])],
  ["automations webhook", new Set(["list", "deliveries", "delivery"])],
  ["tests", new Set(["list", "runs", "logs"])],
  ["proof", new Set(["status", "list", "broken", "review"])],
  ["usage", new Set(["limits", "limit", "left", "snapshot", "stats", "turns"])],
  ["usage budget", new Set(["get", "check", "cumulative"])],
  // `usage prices set` changes what a model costs; list and get read it.
  ["usage prices", new Set(["list", "get"])],
  ["storage", new Set(["snapshot", "actions"])],
  ["archive", new Set(["list", "summary"])],
  ["skill", new Set(["list", "show"])],
  ["skills", new Set(["list", "show"])],
  ["work-tools", new Set(["state", "actions"])],
  ["sync", new Set(["status"])],
  ["update", new Set(["status"])],
  ["tools", new Set(["status"])],
  ["secrets", new Set(["list"])],
  ["providers", new Set(["actions", "status"])],
  ["providers accounts", new Set(["list"])],
  ["router", new Set(["routes"])],
  // Where each model can run, and the saved Custom providers: what a launch
  // needs to name its model. `harness env` (prints a token) and `test` stay out.
  ["harness", new Set(["routes", "list", "providers"])],
  ["models", new Set(["catalog", "sheet"])],
  ["proxy", new Set(["status"])],
  ["actions", new Set(["list"])],
]);

/** `daex chat fallback` verbs that change a chain (the CLI's `CHAT_FALLBACK_VERBS` less `show`/`get`). */
const CHAT_FALLBACK_WRITE_VERBS: ReadonlySet<string> = new Set(["set", "clear", "remove", "off"]);

/** Commands whose `<command> <word>` names a nested group, not a subcommand. */
const NESTED_GROUPS: ReadonlySet<string> = new Set([
  "prs stacks", "github issue", "github app-auth", "automations webhook", "usage budget", "usage prices", "providers accounts",
  "chat deleted", "chat fallback", "lanes deleted", "lane deleted",
]);

/**
 * Nested groups that list when no verb follows (`usage prices --text`). Only
 * flags may follow then: the CLI reads the first other word as the verb.
 */
const NESTED_GROUPS_LISTED_BARE: ReadonlySet<string> = new Set(["usage prices"]);

type RemoteCommandVerdict =
  | { ok: true; args: string[] }
  | { ok: false; reason: string };

/** The CLI's own name as a first word: `daex`, or `ade`, its permanent alias. */
function isProgramName(word: string | undefined): boolean {
  return word === "daex" || word === "ade";
}

/**
 * Normalizes and checks one remote `ade` invocation. Returns the argv to run
 * (without the program name), or a sentence a model can act on.
 */
export function checkRemoteAdeCommand(
  input: unknown,
  scope: RemoteMcpScope,
  options: { hasStdin?: boolean } = {},
): RemoteCommandVerdict {
  if (!Array.isArray(input) || input.length === 0) {
    return { ok: false, reason: "Pass `args` as a non-empty list of words, e.g. [\"lanes\", \"list\", \"--text\"]." };
  }
  if (input.length > MAX_REMOTE_ARGS + 1) {
    return { ok: false, reason: `At most ${MAX_REMOTE_ARGS} arguments.` };
  }
  const args: string[] = [];
  for (const value of input) {
    if (typeof value !== "string") return { ok: false, reason: "Every argument must be a string." };
    if (value.length > MAX_REMOTE_ARG_CHARS) {
      return { ok: false, reason: `An argument is longer than ${MAX_REMOTE_ARG_CHARS} characters.` };
    }
    if (value.includes("\0")) return { ok: false, reason: "Arguments cannot contain NUL characters." };
    args.push(value);
  }
  // Models often include the program name.
  if (isProgramName(args[0])) args.shift();
  if (args.length === 0) return { ok: false, reason: "Name a daex command, e.g. [\"help\"]." };
  if (args.length > MAX_REMOTE_ARGS) return { ok: false, reason: `At most ${MAX_REMOTE_ARGS} arguments.` };
  // Only a plain command word may come first. Global flags (`--socket`,
  // `--headless`, `--role`, `--project-root`) take effect before it, and the
  // runner's own `--socket` takes a path-looking next word as the socket; a
  // command word can be neither, so every call stays on this brain, at the
  // caller's scope, in the chosen project.
  if (!COMMAND_WORD.test(args[0]!)) {
    return {
      ok: false,
      reason: "Start with the command word (e.g. \"lanes\"); options go after it. Use the `project` parameter to pick a project.",
    };
  }
  const command = COMMAND_ALIASES.get(args[0]!) ?? args[0]!;
  const blocked = BLOCKED_COMMANDS.get(command);
  if (blocked) return { ok: false, reason: `\`daex ${command}\` is not available remotely. ${blocked}` };
  if (!FULL_ACCESS_COMMANDS.has(args[0]!)) {
    return {
      ok: false,
      reason: `\`daex ${args[0]}\` isn't enabled for DAEX MCP. Run \`daex help\` for the commands it can use.`,
    };
  }
  const words = positionalWords(args);
  // Another machine is reached through the tools' own `machine` input, which
  // goes through that machine's token check and policy, never through the
  // CLI's agent bridge: so `--machine`, and `--to` on `chat handoff|move`
  // (another machine, as the destination), are refused. The one exception is
  // a new ADE Cloud lane (`--machine cloud`), which reaches no existing machine.
  const movesChat = (command === "chat" || command === "chats") && (words[0] === "handoff" || words[0] === "move");
  const namesMachine = args.some((word) => MACHINE_TARGET_FLAG.test(word) || (movesChat && MOVE_DESTINATION_FLAG.test(word)));
  if (namesMachine && !isCloudLaneMachineUse(command, args)) {
    return {
      ok: false,
      reason: movesChat
        ? "Moving a chat to another machine (`--to`) is not available through DAEX MCP. Use the tool's `machine` input to work on another machine."
        : "Use the tool's `machine` input to run on another machine (machines_list names them), not --machine. Only a new DAEX Cloud lane takes it: exactly `--machine cloud` on `chat create`, `lanes create` or `chat launch-status`.",
    };
  }
  const devicesVerdict = checkDevicesCommand(command, args);
  if (devicesVerdict) return devicesVerdict;
  // It asks every computer of the account; ADE MCP's chat tools run it for a
  // connection and apply its own computer rules (remoteMcpProtocol.ts).
  if ((command === "chat" || command === "chats") && words[0] === "locate") {
    return { ok: false, reason: "The chat tools find a chat's machine by themselves: pass the chat id to chat_status or chat_read." };
  }
  // Git's credential helper prints this computer's GitHub token; it is for
  // git on this computer only, never a connected app.
  if (command === "git" && words[0] === "credential") {
    return { ok: false, reason: "`daex git credential` is git's sign-in helper on this machine and is not available remotely." };
  }
  if (command === "apps" && words[0] === "mcp") {
    return { ok: false, reason: "`daex apps mcp` is a local stdio MCP bridge for agents on this machine and is not available remotely." };
  }
  if (isServiceSignInCommand(command, words)) {
    return { ok: false, reason: `\`daex ${command} ${words.slice(0, 2).join(" ")}\` is not available remotely. ${SERVICE_SIGN_IN_REASON}` };
  }
  // Only ADE's server runs these, over exec on a cloud computer: they stop
  // its work, push every lane, save it for rest, or send its queued messages.
  if (command === "cloud" && SERVER_ONLY_CLOUD_COMMANDS.has(words[0] ?? "")) {
    return { ok: false, reason: `\`daex cloud ${words[0]}\` is not available remotely. Only DAEX's server runs it, on DAEX Cloud.` };
  }
  // A connected app reads and asks the person's scouts; making, changing or
  // writing as the person in one is theirs (DAEX, or their own terminal).
  // The subcommand as `buildScoutsPlan` reads it: the word right after, else `list`.
  if (SCOUT_COMMANDS.has(command) && !SCOUT_MCP_SUBCOMMANDS.has(args[1] && !args[1].startsWith("-") ? args[1] : "list")) {
    return { ok: false, reason: "A connected app can list, show and ask scouts. Making, changing, messaging or deleting one is the person's, in DAEX." };
  }
  // Renaming, removing or re-pairing account machines outlives revoking the
  // connection, like account tokens; reading the roster is fine.
  if (command === "machines" && !MACHINE_READ_SUBCOMMANDS.has(words[0] ?? "list")) {
    return {
      ok: false,
      reason: `\`daex machines ${words[0]}\` is not available remotely. Change the machines on your DAEX account in DAEX on that machine.`,
    };
  }
  if (command === "android") {
    const sdkAt = words.indexOf("sdk");
    // Any write verb after `sdk`, so a flag and its value in front
    // (`sdk --sdk-root /x install`) cannot step around the check.
    const verb = sdkAt >= 0 ? words.slice(sdkAt + 1).find((word) => ANDROID_SDK_WRITE_VERBS.has(word)) : undefined;
    if (verb) {
      return { ok: false, reason: `\`daex android sdk ${verb}\` is not available remotely. ${ANDROID_SDK_REASON}` };
    }
    if (args.some((word) => word === "--restart-adb" || word.startsWith("--restart-adb="))) {
      return { ok: false, reason: `\`daex android start --restart-adb\` is not available remotely. ${ANDROID_RESTART_ADB_REASON}` };
    }
  }
  // Simulator.app on the person's Mac: once it runs, every lane's booted
  // simulator gets a window (a bot once filled a screen with them). A
  // connected app's device work stays inside ADE, headless, in ADE's stream.
  if ((command === "apple" || command === "ios-sim" || command === "ios")
    && args.some((word) => /^--(?:window|foreground|open-simulator)(?:=|$)/.test(word))) {
    return {
      ok: false,
      reason: "Opening Simulator.app is not available through DAEX MCP: the simulator runs inside DAEX. "
        + "Drop --window, --foreground and --open-simulator; `daex apple screenshot --lane <lane>` shows the screen.",
    };
  }
  if (command === "actions") {
    const actionVerdict = checkActionsCommand(words, scope, args);
    if (actionVerdict) return actionVerdict;
  }
  // With stdin closed, `files write --stdin` would write an empty file.
  if (!options.hasStdin && readsStdin(args)) {
    return {
      ok: false,
      reason: "This command reads its input from stdin. Pass the text as the `stdin` parameter.",
    };
  }
  if (scope === "write") return { ok: true, args };
  return checkReadOnly([command, ...args.slice(1)], words);
}

const COMMAND_WORD = /^[a-z][a-z0-9-]*$/;
/** Spellings the CLI treats as the same command. */
const COMMAND_ALIASES: ReadonlyMap<string, string> = new Map([
  ["action", "actions"], ["machine", "machines"], ["device", "devices"], ["gh", "github"], ["provider", "providers"],
]);
/** `ade cloud` subcommands only ADE's server runs, over exec on a cloud computer. */
const SERVER_ONLY_CLOUD_COMMANDS: ReadonlySet<string> = new Set(["prepare-stop", "unfreeze", "push-work", "work-state", "save-for-rest", "messages"]);
/** `ade machines` subcommands that only read the roster. */
const MACHINE_READ_SUBCOMMANDS: ReadonlySet<string> = new Set(["list", "ls", "show", "view", "get", "info"]);
const SCOUT_COMMANDS: ReadonlySet<string> = new Set(["scouts", "scout", "bots", "bot"]);
/** What a connected app may run on scouts (`bots_list`, `bots_ask` and their reads). */
const SCOUT_MCP_SUBCOMMANDS: ReadonlySet<string> = new Set(["list", "ls", "show", "status", "ask", "help"]);
const MACHINE_TARGET_FLAG = /^--(?:machine|all-machines|machine-project)(?:=|$)/;
/** `chat handoff|move --to <machine>`: the machine a chat moves to. */
const MOVE_DESTINATION_FLAG = /^--to(?:=|$)/;

/**
 * `ade devices`: the list (of this computer's devices; the app picks the
 * computer with the tool's `machine` input) and `current`. `use` keeps a
 * choice for a chat, and an app has no chat on the computer.
 */
function checkDevicesCommand(command: string, args: readonly string[]): RemoteCommandVerdict | null {
  if (command !== "devices") return null;
  const { sub, first } = devicesSubcommand(args.slice(1));
  if (sub === "use") {
    return {
      ok: false,
      reason: "`daex devices use` picks a device for a chat, and a DAEX MCP app has no chat there. "
        + "Pick the machine with the tool's `machine` input, then pass --lane <lane there> to the device commands.",
    };
  }
  if (sub === null) {
    return { ok: false, reason: `\`daex devices ${first}\` is not a devices command. Use ["devices","--text"] or ["devices","current"].` };
  }
  return null;
}
/**
 * The reviewed exception to "no --machine": `--machine cloud` (with `--size`)
 * on exactly these subcommands. It asks this computer's own brain to make a
 * new ADE Cloud computer for a new lane (`cloud.lane_launch`) or to read that
 * launch (`cloud.lane_launch_status`); it never reaches a computer that
 * exists. The brain answers an ADE MCP app as an unattended agent: within the
 * agent limits and the account's hours, never as the person
 * (cloudAgentActions.ts). Cancelling a launch stays with the person.
 */
const CLOUD_LANE_SUBCOMMANDS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["chat", new Set(["create", "launch-status"])],
  ["chats", new Set(["create", "launch-status"])],
  ["lanes", new Set(["create"])],
  ["lane", new Set(["create"])],
]);
/**
 * True when every machine flag in `args` is exactly `--machine cloud` (or
 * `--machine=cloud`) and the subcommand, right after the command word, is one
 * of `CLOUD_LANE_SUBCOMMANDS`. Any other machine value, a list, a second
 * machine, `--all-machines` or `--machine-project` is not this.
 *
 * Exact on purpose: the CLI also takes ` Cloud ` (`isCloudLaneMachineSelector`
 * trims and lowercases), but this policy admits only the one spelling, so an
 * unusual one from an outside app is refused rather than reasoned about.
 */
function isCloudLaneMachineUse(command: string, args: readonly string[]): boolean {
  if (!CLOUD_LANE_SUBCOMMANDS.get(command)?.has(args[1] ?? "")) return false;
  let named = false;
  for (let index = 2; index < args.length; index += 1) {
    const word = args[index]!;
    if (!MACHINE_TARGET_FLAG.test(word)) continue;
    if (word === `--machine=${CLOUD_LANE_MACHINE}`) {
      named = true;
      continue;
    }
    if (word === "--machine" && args[index + 1] === CLOUD_LANE_MACHINE) {
      named = true;
      index += 1;
      continue;
    }
    return false;
  }
  return named;
}
const SERVICE_SIGN_IN_REASON =
  "Signing this machine in or out of a service (GitHub, Linear, Jira, an AI provider) outlives DAEX MCP, so it is done on the machine itself.";
/** `ade github` groups that manage the machine's GitHub App authorization. */
const GITHUB_AUTH_GROUPS: ReadonlySet<string> = new Set(["app-auth", "app", "auth"]);
/** Spellings of `ade github app-auth login` and `clear`. */
const GITHUB_AUTH_CHANGES: ReadonlySet<string> = new Set(["login", "authorize", "start", "clear", "logout", "sign-out"]);
/** `ade android sdk` verbs that install the SDK or a system image, remove an image, stop an install, or pick the SDK folder. */
const ANDROID_SDK_WRITE_VERBS: ReadonlySet<string> = new Set(["install", "use", "cancel", "remove"]);
const ANDROID_SDK_PERSON_ONLY: ReadonlySet<string> = new Set(ANDROID_SDK_PERSON_ONLY_ACTIONS);
/**
 * An argument that names `restartAdb`: a `--arg restartAdb=…` value, or a JSON
 * object with that key. A JSON value is parsed and printed again, so an
 * escaped key (`\u0072estartAdb`) cannot hide it. False positives only refuse.
 */
function namesRestartAdb(word: string): boolean {
  if (/restartadb/iu.test(word)) return true;
  // A JSON value stands alone, or after `--input-json=` or `--arg-json key=`.
  return [word, ...word.split("=").slice(1).map((_, index, parts) => parts.slice(index).join("="))]
    .some((candidate) => jsonNamesRestartAdb(candidate));
}

function jsonNamesRestartAdb(text: string): boolean {
  // An object (`--input-json`) or an array (`--args-list-json`).
  if (!/^\s*[[{]/u.test(text)) return false;
  try {
    return /"restartadb"/iu.test(JSON.stringify(JSON.parse(text)));
  } catch {
    // Not JSON: the CLI refuses it before anything runs.
    return false;
  }
}

/**
 * An argument that sets `key` to the boolean `value`: `--arg key=value` (the
 * CLI parses true and false), `--arg=key=value`, or a JSON object or array
 * with that entry at any depth, parsed so an escaped key cannot hide it.
 * Keys match in any case. False positives only refuse.
 */
function setsActionArg(word: string, key: string, value: boolean): boolean {
  const wanted = key.toLowerCase();
  const plain = word.toLowerCase();
  if (plain === `${wanted}=${value}` || plain.endsWith(`=${wanted}=${value}`)) return true;
  return [word, ...word.split("=").slice(1).map((_, index, parts) => parts.slice(index).join("="))]
    .some((candidate) => jsonSetsEntry(candidate, wanted, value));
}

function jsonSetsEntry(text: string, key: string, value: boolean): boolean {
  if (!/^\s*[[{]/u.test(text)) return false;
  try {
    return holdsEntry(JSON.parse(text), key, value);
  } catch {
    // Not JSON: the CLI refuses it before anything runs.
    return false;
  }
}

function holdsEntry(node: unknown, key: string, value: boolean): boolean {
  if (Array.isArray(node)) return node.some((entry) => holdsEntry(entry, key, value));
  if (!node || typeof node !== "object") return false;
  return Object.entries(node).some(([name, entry]) =>
    (name.toLowerCase() === key && entry === value) || holdsEntry(entry, key, value));
}

/**
 * The raw action doors to Simulator.app on the person's Mac, the same switch
 * as `ade apple … --window/--foreground` (refused above): `openDevice` with
 * `openWindow: true`, and `launch` with `keepSimulatorInBackground: false`.
 */
const SIMULATOR_WINDOW_ACTION_ARGS: ReadonlyMap<string, { key: string; value: boolean }> = new Map([
  ["openDevice", { key: "openWindow", value: true }],
  ["launch", { key: "keepSimulatorInBackground", value: false }],
]);

const SIMULATOR_WINDOW_REASON =
  "Opening Simulator.app is not available through DAEX MCP: the simulator runs inside DAEX, in DAEX's stream.";

/** A restart of the machine's adb server cuts every other device and tool on it, so only the person decides it. */
const ANDROID_RESTART_ADB_REASON =
  "Only the person restarts adb: Restart adb and start in the Android pane, or `daex android start --restart-adb` in a terminal on that machine.";
const ANDROID_SDK_REASON =
  "Only the user installs the Android SDK and accepts Google's licences, in the DAEX desktop app on that machine: "
  + "the setup card in the Android tool, or Settings › Android devices. System images: the device picker's System images.";
/**
 * Service credential actions, by domain; `true` means every action. The CLI
 * runs full access as `cto`, which these actions otherwise allow.
 */
const SERVICE_SIGN_IN_ACTIONS: ReadonlyMap<string, ReadonlySet<string> | true> = new Map<string, ReadonlySet<string> | true>([
  ["github", new Set(["setToken", "clearToken", "setGhAccountSharing", "setAccountCredentialOnComputer", "startAppUserDeviceAuth", "pollAppUserDeviceAuth", "clearAppUserAuth"])],
  ["linear_credentials", true],
  ["linear_oauth", true],
  ["jira", new Set(["connect", "disconnect"])],
  // The connect card and the MCP server cards change what the account holds.
  ["integration_connect", new Set(["request"])],
  ["mcp_registry", new Set(["request", "remove"])],
  // Installing the ADE agent in Linear runs an OAuth consent and stores its token.
  ["linear_agent", new Set(["startInstall", "uninstall"])],
  ["ai", new Set([
    "storeApiCredential", "removeApiCredential", "storeApiKey", "deleteApiKey",
    "setOpencodeProviderKey", "clearOpencodeProviderKey", "opencodeOAuthStart", "opencodeCloudConnect",
    "opencodeAccountRemove", "piLoginStart", "piLoginSubmit", "cursorAuthLogin", "cursorAuthLogout",
    "antigravitySignInStart", "antigravitySignInComplete", "cliLoginStart", "cliLoginSubmitCode",
  ])],
]);

/**
 * The whole `account_vault` domain, at every scope: it holds the account's
 * credentials, ADE MCP's own token hashes and its account secret.
 */
const ACCOUNT_VAULT_REASON = "The account vault holds your DAEX account's credentials, so it is used on the machine itself.";

/** Spellings of `ade providers opencode accounts remove`, which signs OpenCode out. */
const OPENCODE_ACCOUNT_REMOVALS: ReadonlySet<string> = new Set(["remove", "rm", "delete"]);

/** `ade providers sign-in`, `sign-in-code` and `sign-in-status` (cli.ts `buildRemoteSignInPlan`). */
const REMOTE_PROVIDER_SIGN_INS: ReadonlySet<string> = new Set(["sign-in", "sign-in-code", "sign-in-status"]);

/** Signing this machine in or out of a connected service. */
function isServiceSignInCommand(command: string, words: readonly string[]): boolean {
  if (command === "github") return GITHUB_AUTH_GROUPS.has(words[0] ?? "") && GITHUB_AUTH_CHANGES.has(words[1] ?? "");
  if (command === "jira") return words[0] === "connect" || words[0] === "disconnect";
  if (command === "integrations" || command === "integration") return words[0] === "connect";
  if (command === "providers") {
    // A provider sign-in for another screen hands its link and code to the
    // caller, so whoever approves it signs this computer's provider in as
    // themselves. Only ADE's server runs these, over exec, for the person.
    if (REMOTE_PROVIDER_SIGN_INS.has(words[0] ?? "")) return true;
    return words[0] === "opencode" && (words[1] === "accounts" || words[1] === "account")
      && OPENCODE_ACCOUNT_REMOVALS.has(words[2] ?? "");
  }
  return false;
}

/** `ade actions` subcommands that call RPC tools by name, around the action table. */
const RAW_ACTION_DOORS: ReadonlySet<string> = new Set(["call", "direct", "tool"]);

/** The command's non-flag words after the command itself, the way the CLI reads them. */
function positionalWords(args: readonly string[]): string[] {
  return args.slice(1).filter((word) => word !== "--" && !word.startsWith("-"));
}

/** `<domain.action>` or `<domain> <action>`, as `ade actions run` accepts. */
function actionRunTarget(words: readonly string[]): { domain: string; action: string } | null {
  const first = words[1];
  if (!first) return null;
  const dot = first.indexOf(".");
  if (dot > 0) return { domain: first.slice(0, dot), action: first.slice(dot + 1) };
  return words[2] ? { domain: first, action: words[2] } : null;
}

/**
 * `ade actions` reaches every service action, so it must not reach what the
 * blocked commands wrap: managing ADE MCP, or account credentials and sign-out
 * that would outlive revoking the connection.
 */
function checkActionsCommand(words: readonly string[], scope: RemoteMcpScope, args: readonly string[]): RemoteCommandVerdict | null {
  const sub = words[0] ?? "list";
  if (RAW_ACTION_DOORS.has(sub)) {
    return { ok: false, reason: `\`daex actions ${sub}\` is not available remotely. Use \`daex actions run <domain.action>\`.` };
  }
  if (sub !== "run") return null;
  const target = actionRunTarget(words);
  if (!target) return null;
  const name = `${target.domain}.${target.action}`;
  if (target.domain === "remote_mcp") {
    return { ok: false, reason: `\`${name}\` is not available remotely. ${BLOCKED_COMMANDS.get("mcp")}` };
  }
  if (target.domain === "account" && target.action !== "status") {
    return { ok: false, reason: `\`${name}\` is not available remotely. ${BLOCKED_COMMANDS.get("account")}` };
  }
  if (target.domain === "account_vault") {
    return { ok: false, reason: `\`${name}\` is not available remotely. ${ACCOUNT_VAULT_REASON}` };
  }
  if (target.domain === "android_emulator" && ANDROID_SDK_PERSON_ONLY.has(target.action)) {
    return { ok: false, reason: `\`${name}\` is not available remotely. ${ANDROID_SDK_REASON}` };
  }
  // The raw action door to the same switch as `start --restart-adb`, in any
  // spelling the CLI reads (`--input-json`, `--arg`, `--arg-json`, `--set`).
  if (target.domain === "android_emulator" && args.some(namesRestartAdb)) {
    return { ok: false, reason: `\`${name}\` with restartAdb is not available remotely. ${ANDROID_RESTART_ADB_REASON}` };
  }
  const simulatorWindow = target.domain === "ios_simulator" ? SIMULATOR_WINDOW_ACTION_ARGS.get(target.action) : undefined;
  if (simulatorWindow && args.some((word) => setsActionArg(word, simulatorWindow.key, simulatorWindow.value))) {
    return {
      ok: false,
      reason: `\`${name}\` with ${simulatorWindow.key}: ${simulatorWindow.value} is not available remotely. ${SIMULATOR_WINDOW_REASON}`,
    };
  }
  const signIn = SERVICE_SIGN_IN_ACTIONS.get(target.domain);
  if (signIn === true || signIn?.has(target.action)) {
    return { ok: false, reason: `\`${name}\` is not available remotely. ${SERVICE_SIGN_IN_REASON}` };
  }
  if (scope === "read") {
    const access = Object.hasOwn(ADE_ACTION_ACCESS, target.domain) ? ADE_ACTION_ACCESS[target.domain] : undefined;
    if (!access?.read.includes(target.action)) {
      return { ok: false, reason: `This connection is read-only, and \`${name}\` changes things.` };
    }
    if (isSecretBearingAdeAction(target.domain, target.action)) {
      return { ok: false, reason: `\`${name}\` returns a secret, so it is not available remotely.` };
    }
  }
  return null;
}

/** Flags that make a command read its input from stdin. */
const STDIN_FLAGS: ReadonlySet<string> = new Set(["--stdin", "--json-stdin", "--token-stdin", "--notify-token-stdin"]);

/** `--stdin`, or `-` as the value of a file or prompt flag (`--body-file -`, `--prompt -`). */
function readsStdin(args: readonly string[]): boolean {
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index]!;
    if (word === "--") return false;
    if (STDIN_FLAGS.has(word)) return true;
    const isInputFlag = /^--[a-z-]*(?:file|prompt)$/.test(word);
    if (isInputFlag && args[index + 1] === "-") return true;
    if (/^--[a-z-]*(?:file|prompt)=-$/.test(word)) return true;
  }
  return false;
}

/**
 * `<command> [<sub>…] --help` only prints help, so a read-only connection may
 * ask for any page. Only that exact shape: after a flag that takes a value
 * (`--project-root --help`), the CLI reads `--help` as the value and runs the
 * command.
 */
function asksForHelp(args: readonly string[]): boolean {
  const last = args[args.length - 1];
  if (last !== "--help" && last !== "-h") return false;
  return args.slice(0, -1).every((word) => COMMAND_WORD.test(word));
}

/** `chat wait` flags that arm, hold or cancel a wait instead of only watching. */
const CHAT_WAIT_WRITE_FLAGS = /^--(?:async|background|cancel|cancel-wait)(?:=|$)/;

const ENV_FILE = /^\.env(?:\.(?!example$|sample$|template$)[\w.-]+)?$/i;

/** A word or `--flag=value` that names an env file. ADE's own secret folders are refused by the file service itself. */
function namesEnvFile(word: string): boolean {
  const value = word.startsWith("--") && word.includes("=") ? word.slice(word.indexOf("=") + 1) : word;
  return ENV_FILE.test(value.split(/[\\/]/).pop() ?? "");
}

function readsEnvFile(command: string, args: readonly string[]): boolean {
  if ((command === "files" || command === "file") && (args[1] === "read" || args[1] === "cat")) {
    return args.slice(2).some(namesEnvFile);
  }
  return false;
}

/**
 * `actions run file.readFile|readFileRange` (or `file readFile`): the CLI
 * takes its input through more than a dozen flags, so a read-only connection
 * reads files with `files read`, whose path the check above can see.
 */
function readsFileThroughAction(command: string, args: readonly string[]): boolean {
  if (command !== "actions" && command !== "action") return false;
  const words = args.slice(1).filter((word) => !word.startsWith("-"));
  if (words[0] !== "run") return false;
  const target = words[1]?.includes(".") ? words[1] : `${words[1] ?? ""}.${words[2] ?? ""}`;
  return /^file\.(?:readFile|readFileRange)$/.test(target);
}

function checkReadOnly(args: string[], words: readonly string[]): RemoteCommandVerdict {
  const refuse = (): RemoteCommandVerdict => ({
    ok: false,
    reason: `This connection is read-only, and \`daex ${args.slice(0, 3).filter((word) => !word.startsWith("-")).join(" ")}\` isn't one of the commands it can run. `
      + "Read-only connections can run: " + describeReadOnlyCommands() + ". "
      + "Ask the person to give this app full access in DAEX Settings → DAEX MCP if it needs more.",
  });
  const command = args[0]!;
  if (asksForHelp(args)) return { ok: true, args };
  if ((command === "files" || command === "file") && args[1] === "search" && args.some((word) => word === "--include-ignored" || word.startsWith("--include-ignored="))) {
    return { ok: false, reason: "A read-only connection searches only files git tracks: ignored files such as `.env` hold secrets." };
  }
  if (readsFileThroughAction(command, args)) {
    return { ok: false, reason: "A read-only connection reads files with `files read` (files_read), not `actions run file.readFile`." };
  }
  if (readsEnvFile(command, args)) {
    return { ok: false, reason: "A read-only connection can't read `.env` files, which hold secrets. Ask the person for full access if it needs one." };
  }
  const group = args[1] && !args[1].startsWith("-") ? `${command} ${args[1]}` : null;
  // `chat fallback` with no verb, or with only a session, shows the chain
  // (the CLI reads `fallback <session>` as `fallback show <session>`). Any
  // write verb anywhere after it makes it a change.
  if (group === "chat fallback") {
    return args.slice(2).some((word) => CHAT_FALLBACK_WRITE_VERBS.has(word.toLowerCase())) ? refuse() : { ok: true, args };
  }
  if (group && NESTED_GROUPS.has(group)) {
    const allowed = READ_ONLY_COMMANDS.get(group);
    const sub = args[2];
    if (allowed instanceof Set && sub && allowed.has(sub)) return { ok: true, args };
    if (NESTED_GROUPS_LISTED_BARE.has(group) && args.slice(2).every((word) => word.startsWith("-") && word !== "--")) {
      return { ok: true, args };
    }
    return refuse();
  }
  if (command === "search" && args.some((word) => SEARCH_WRITE_FLAGS.has(word))) return refuse();
  const isChatWait = command === "chat" && args[1] === "wait";
  if (isChatWait && args.some((word) => CHAT_WAIT_WRITE_FLAGS.test(word))) return refuse();
  const allowed = READ_ONLY_COMMANDS.get(command);
  if (allowed === true) return { ok: true, args };
  if (!(allowed instanceof Set)) return refuse();
  const sub = args[1];
  // `lanes defaults set` changes the project's new-lane defaults. Look past
  // the global flags (`--json`, `--pretty`) the CLI strips before it parses.
  if ((command === "lanes" || command === "lane") && sub === "defaults" && args.slice(2).includes("set")) return refuse();
  // `lanes share` lists the shares only in its read form; anything else
  // (`--add`, `--remove`, or a flag this check does not know) is full access.
  if ((command === "lanes" || command === "lane") && sub === "share" && !isLaneShareListForm(args.slice(2))) {
    return refuse();
  }
  // `cloud limits` reads what agents may do alone; a preset or a value flag
  // (`--per-day`, `--max-shape`, `--unattended`) sets it, which is full access.
  if (command === "cloud" && sub === "limits" && args.slice(2).some((word) => !CLOUD_LIMITS_READ_FLAGS.has(word))) return refuse();
  // The account's lanes, chats, CLI copies, backups and jobs: only their list
  // and read forms. Delete, free, start, keep and cancel are full access.
  if (command === "cloud" && sub && CLOUD_ACCOUNT_READS.has(sub)) return isCloudAccountRead(sub, args.slice(2)) ? { ok: true, args } : refuse();
  // `actions run` passed checkActionsCommand's read-only test before getting here.
  if (command === "actions" && sub === "run" && words[0] === "run") return { ok: true, args };
  if (sub && allowed.has(sub)) return { ok: true, args };
  return refuse();
}

/** The only words the read form of `ade cloud limits` takes: output flags. */
const CLOUD_LIMITS_READ_FLAGS: ReadonlySet<string> = new Set(["--text", "--json", "--pretty", "--compact"]);

/** `ade cloud <noun>` reads with no wake: the verbs each noun reads with (no verb lists). */
const CLOUD_ACCOUNT_READS: ReadonlyMap<string, ReadonlySet<string> | true> = new Map<string, ReadonlySet<string> | true>([
  ...["lanes", "lane"].map((noun) => [noun, new Set(["list", "ls", "show", "git"])] as const),
  ...["chats", "chat", "sessions", "session", "terminals"].map((noun) => [noun, new Set(["list", "ls", "read", "show"])] as const),
  ...["backups", "backup", "jobs", "job"].map((noun) => [noun, new Set(["list", "ls"])] as const),
  ["project", true],
]);
/** The flags of those reads that take a value, so the value never reads as the verb. */
const CLOUD_ACCOUNT_VALUE_FLAGS: ReadonlySet<string> = new Set(["--project", "--origin", "--machine-key", "--cursor", "--before", "--project-root"]);
/** The flags of those reads that take no value. */
const CLOUD_ACCOUNT_SWITCH_FLAGS: ReadonlySet<string> = new Set(["--text", "--json", "--pretty", "--compact", "--stale", "--deleted", "--kept"]);

/**
 * Whether the words after `cloud <noun>` are a read: no verb (the list) or a
 * read verb. Every flag must be one these reads take: the CLI would eat an
 * unknown flag's value (`--size list keep x` runs `keep`). An allow list, as
 * for `lanes share`.
 */
function isCloudAccountRead(noun: string, words: readonly string[]): boolean {
  const verbs = CLOUD_ACCOUNT_READS.get(noun);
  if (verbs === true) return true;
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!;
    if (word === "--") return false;
    if (word.startsWith("-")) {
      const equals = word.indexOf("=");
      const name = equals > 0 ? word.slice(0, equals) : word;
      if (CLOUD_ACCOUNT_VALUE_FLAGS.has(name)) {
        if (equals < 0) index += 1;
        continue;
      }
      if (CLOUD_ACCOUNT_SWITCH_FLAGS.has(name) && equals < 0) continue;
      return false;
    }
    // The first word is the verb; later words are its arguments (a lane, an id).
    if (verbs?.has(word) !== true) return false;
    return words.slice(index + 1).every((rest) => !rest.startsWith("-") || isKnownCloudReadFlag(rest));
  }
  return true;
}

/** A flag `isCloudAccountRead` allows after the verb (a value flag's value is a plain word). */
function isKnownCloudReadFlag(word: string): boolean {
  const equals = word.indexOf("=");
  const name = equals > 0 ? word.slice(0, equals) : word;
  return CLOUD_ACCOUNT_VALUE_FLAGS.has(name) || (equals < 0 && CLOUD_ACCOUNT_SWITCH_FLAGS.has(name));
}

/** The flags of the read form of `ade lanes share`, and whether each takes a value. */
const LANE_SHARE_LIST_FLAGS: ReadonlyMap<string, boolean> = new Map([
  ["--lane", true],
  ["--lane-id", true],
  ["--project-root", true],
  ["--text", false],
  ["--json", false],
  ["--pretty", false],
  ["--compact", false],
]);

/**
 * Whether the words after `lanes share` are the list form: an allow list, so
 * a write flag, an alias, an abbreviation or a stray word all read as a write.
 */
function isLaneShareListForm(words: readonly string[]): boolean {
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!;
    const equals = word.indexOf("=");
    const name = equals > 0 ? word.slice(0, equals) : word;
    const takesValue = LANE_SHARE_LIST_FLAGS.get(name);
    if (takesValue === undefined) return false;
    if (equals > 0) {
      if (!takesValue) return false;
      continue;
    }
    if (takesValue) {
      const value = words[index + 1];
      if (value === undefined || value.startsWith("-")) return false;
      index += 1;
    }
  }
  return true;
}

/** `ade search` flags that rebuild the index instead of reading it. */
const SEARCH_WRITE_FLAGS: ReadonlySet<string> = new Set(["--rebuild", "--rebuild-index"]);

let readOnlyDescription: string | null = null;

/** One line listing what a read-only connection can run, for errors and tool text. */
function describeReadOnlyCommands(): string {
  if (readOnlyDescription) return readOnlyDescription;
  const parts: string[] = [];
  for (const [command, allowed] of READ_ONLY_COMMANDS) {
    if (allowed === true) parts.push(command);
    else parts.push(`${command} ${[...allowed].join("|")}`);
  }
  parts.push("cloud lanes|chats|sessions [list|show|read], cloud backups|jobs [list], cloud project");
  parts.push("actions run <a read-only action>");
  readOnlyDescription = parts.join(", ");
  return readOnlyDescription;
}

/**
 * Splits a single command string into words, honoring single and double
 * quotes and backslash escapes. For models that send `"lanes list --text"`
 * instead of a list. No expansion of any kind happens: the words go to the
 * CLI as argv, never to a shell.
 */
export function splitCommandLine(line: string): string[] | null {
  const words: string[] = [];
  let current = "";
  let quote: "'" | "\"" | null = null;
  let hasWord = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;
    if (quote) {
      if (char === quote) {
        quote = null;
      } else if (char === "\\" && quote === "\"" && index + 1 < line.length) {
        index += 1;
        current += line[index];
      } else {
        current += char;
      }
      continue;
    }
    if (char === "'" || char === "\"") {
      quote = char;
      hasWord = true;
      continue;
    }
    if (char === "\\" && index + 1 < line.length) {
      index += 1;
      current += line[index];
      hasWord = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (hasWord) {
        words.push(current);
        current = "";
        hasWord = false;
      }
      continue;
    }
    current += char;
    hasWord = true;
  }
  if (quote) return null;
  if (hasWord) words.push(current);
  return words;
}

/** A flag whose value is a credential (`--api-key sk-…`, `secrets set NAME --value …`). */
const SECRET_FLAG_NAME = /token|secret|password|api[-_]?key|credential|value/i;
/**
 * `chat respond` flags that carry an answer. The log can't tell a secret
 * question from another, so every typed answer is left out; a picked option shows.
 */
const ANSWER_FLAGS: ReadonlySet<string> = new Set(["--answer", "--answers-json", "--text", "--message", "--response"]);
/** `ade secrets` verbs whose later words can hold a value (`set` has the CLI's aliases `put` and `add`). */
const SECRET_VALUE_VERBS: ReadonlySet<string> = new Set(["set", "put", "add", "request"]);

/**
 * The words safe to keep in the activity log. Values that look like they set a
 * secret are replaced, and the whole line is bounded.
 */
export function redactedCommandForLog(rawArgs: readonly string[]): string {
  // Read as the policy reads it: the program name dropped (models often add it).
  const args = isProgramName(rawArgs[0]) ? rawArgs.slice(1) : rawArgs;
  const out: string[] = [];
  // Every word after `secrets set <key>` (the verb is the first word that is
  // not a flag), or after a Passwords or secret action
  // (`actions run passwords.saveSecret --arg value=…`), can be a value.
  // The command and its verb are the first two words that are not flags, as the CLI reads
  // them, and an alias (`chats`, `work`, `secret`) is the command it names.
  const commandAt = args.findIndex((word) => !word.startsWith("-"));
  const command = (args[commandAt] ?? "").toLowerCase();
  const verbAt = commandAt < 0 ? -1 : args.findIndex((word, index) => index > commandAt && !word.startsWith("-"));
  const verb = (args[verbAt] ?? "").toLowerCase();
  const isSecrets = command === "secrets" || command === "secret";
  // Dotted (`passwords.saveSecret`) or split (`passwords saveSecret`): the values follow the action.
  const secretAction = args.findIndex((word, index) => args[index - 1] === "run" && /^(?:passwords|project_secret)(?:\.|$)/.test(word));
  const valuesFrom = isSecrets && verbAt > 0 && SECRET_VALUE_VERBS.has(verb)
    ? verbAt + 2
    : secretAction >= 0 ? secretAction + (args[secretAction]!.includes(".") ? 1 : 2) : Number.POSITIVE_INFINITY;
  const answering = (command === "chat" || command === "chats" || command === "work") && (verb === "respond" || verb === "answer");
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index]!;
    if (index >= valuesFrom) {
      out.push("[redacted]");
      continue;
    }
    const previous = args[index - 1] ?? "";
    if (previous.startsWith("-") && (SECRET_FLAG_NAME.test(previous) || (answering && ANSWER_FLAGS.has(previous)))) {
      out.push("[redacted]");
      continue;
    }
    const flag = word.split("=", 1)[0]!;
    if (answering && word.includes("=") && ANSWER_FLAGS.has(flag)) {
      out.push(`${flag}=[redacted]`);
      continue;
    }
    if (/(?:token|secret|password|api[-_]?key|value)=/i.test(word)) {
      out.push(word.replace(/=.*/, "=[redacted]"));
      continue;
    }
    out.push(/\s/.test(word) ? JSON.stringify(word) : word);
  }
  const line = out.join(" ");
  return line.length > 300 ? `${line.slice(0, 297)}...` : line;
}

/** Describes which part of a command is available to an MCP connection. */
export function remoteCommandAvailability(
  topic: string,
  scope: RemoteMcpScope,
): { command: string; allowed: boolean; subcommands: readonly string[] | null; reason?: string } {
  const words = topic.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (isProgramName(words[0])) words.shift();
  const requestedCommand = words[0] ?? "";
  const command = COMMAND_ALIASES.get(requestedCommand) ?? requestedCommand;
  const blocked = BLOCKED_COMMANDS.get(command);
  if (blocked) return { command, allowed: false, subcommands: null, reason: blocked };
  if (!FULL_ACCESS_COMMANDS.has(requestedCommand) && !FULL_ACCESS_COMMANDS.has(command)) {
    return {
      command,
      allowed: false,
      subcommands: null,
      reason: "This command is not enabled for DAEX MCP.",
    };
  }
  const group = words[1] ? `${command} ${words[1]}` : null;
  const nestedGroup = group && NESTED_GROUPS.has(group) ? group : null;
  const policyCommand = nestedGroup ?? command;
  // A subcommand topic gets the same verdict as running it (`github app-auth
  // login` is refused even with full access).
  const namesOnlyGroup = nestedGroup !== null && words.length === 2;
  if (words.length >= 2 && !namesOnlyGroup) {
    const verdict = checkRemoteAdeCommand(words, scope, { hasStdin: true });
    if (!verdict.ok) return { command: policyCommand, allowed: false, subcommands: null, reason: verdict.reason };
  }
  if (scope === "write") return { command: policyCommand, allowed: true, subcommands: null };

  const allowed = nestedGroup
    ? READ_ONLY_COMMANDS.get(nestedGroup)
    : READ_ONLY_COMMANDS.get(command);
  if (allowed === true) return { command: policyCommand, allowed: true, subcommands: null };
  if (!(allowed instanceof Set)) {
    return {
      command: policyCommand,
      allowed: false,
      subcommands: null,
      reason: "This command is not available to read-only connections.",
    };
  }

  const subcommand = words[nestedGroup ? 2 : 1];
  if (subcommand && !allowed.has(subcommand)) {
    return {
      command: policyCommand,
      allowed: false,
      subcommands: [...allowed],
      reason: "This subcommand is not available to read-only connections.",
    };
  }
  return { command: policyCommand, allowed: true, subcommands: [...allowed] };
}
