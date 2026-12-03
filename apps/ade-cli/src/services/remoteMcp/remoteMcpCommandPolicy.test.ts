import { describe, expect, it } from "vitest";
import { HELP_BY_COMMAND } from "../../cli";
import { checkRemoteAdeCommand, redactedCommandForLog } from "./remoteMcpCommandPolicy";

/**
 * What an outside AI app may run through ADE MCP. Read only must never reach a
 * write; full access must never reach what outlives revoking it (managing ADE
 * MCP, account credentials), another brain, or another machine.
 */
describe("checkRemoteAdeCommand", () => {
  it.each([
    ["write", "a socket path in place of the command word", ["/Users/u/.ade/sock/ade.sock", "mcp", "token", "create"]],
    ["write", "a leading global flag", ["--headless", "lanes", "create"]],
    ["write", "managing ADE MCP", ["mcp", "token", "create"]],
    ["write", "account tokens behind a flag or --", ["account", "--", "token", "create"]],
    ["write", "an account token through actions, split spelling", ["actions", "run", "account", "createToken"]],
    ["write", "the account bearer token through the `action` alias", ["action", "run", "account.getToken"]],
    ["write", "signing the account out through actions", ["actions", "run", "account.signOut"]],
    ["write", "ADE MCP itself through actions", ["actions", "run", "remote_mcp", "createToken"]],
    ["write", "the raw RPC tool door", ["actions", "call", "run_ade_action"]],
    ["write", "forwarding to another machine", ["chat", "send", "x", "--machine", "desktop"]],
    ["write", "moving a chat to another machine", ["chat", "handoff", "c1", "--to", "desktop"]],
    ["write", "moving a chat, = spelling", ["chats", "move", "c1", "--to=desktop"]],
    ["write", "picking a device for a chat (an app has none)", ["devices", "use", "ios@desktop"]],
    ["read", "picking a device through the `device` alias", ["device", "--kind", "ios", "use", "here"]],
    ["write", "a word that is no devices command", ["devices", "frob"]],
    ["write", "removing a machine from the account, through the `machine` alias", ["machine", "remove", "key"]],
    ["write", "a command nobody has enabled for ADE MCP", ["not-a-real-command", "run"]],
    ["write", "signing the machine in to GitHub", ["github", "app-auth", "login"]],
    ["write", "clearing GitHub sign-in through the `gh` alias", ["gh", "app", "clear"]],
    ["write", "a GitHub sign-in through actions", ["actions", "run", "github.startAppUserDeviceAuth"]],
    ["write", "a Linear credential through actions, split spelling", ["actions", "run", "linear_credentials", "setToken"]],
    ["write", "disconnecting Jira", ["jira", "disconnect"]],
    ["write", "connecting an integration through the connect card", ["integrations", "connect", "linear", "--reason", "x"]],
    ["write", "adding an MCP server through actions", ["actions", "run", "mcp_registry.request"]],
    ["write", "installing the ADE agent in Linear through actions", ["actions", "run", "linear_agent.startInstall"]],
    ["write", "an AI provider sign-in through actions", ["actions", "run", "ai", "cursorAuthLogin"]],
    ["write", "signing OpenCode out", ["providers", "opencode", "accounts", "rm", "acct"]],
    ["write", "installing the Android SDK", ["android", "sdk", "install", "--folder", "/x"]],
    ["write", "the Android SDK folder behind a flag and its value", ["android", "sdk", "--folder", "/x", "use"]],
    ["write", "restarting the computer's adb server", ["android", "start", "--restart-adb"]],
    ["write", "restarting adb through actions", ["actions", "run", "android_emulator.start", "--input-json", '{"laneId":"l","restartAdb":true}']],
    ["write", "restarting adb through an actions --arg", ["actions", "run", "android_emulator.start", "--arg", "laneId=l", "--arg", "restartAdb=true"]],
    ["write", "restarting adb through an escaped JSON key", ["actions", "run", "android_emulator", "start", "--input-json", '{"\\u0072estartAdb":true}']],
    ["write", "restarting adb through an escaped key after --input-json=", ["actions", "run", "android_emulator.start", '--input-json={"\\u0072estartAdb":true}']],
    ["write", "restarting adb through an escaped key in an --args-list-json array", ["actions", "run", "android_emulator.start", "--args-list-json", '[{"\\u0072estartAdb":true}]']],
    ["write", "opening Simulator.app with --window", ["apple", "open-device", "--lane", "l", "--window"]],
    ["write", "bringing Simulator.app forward on ios-sim launch", ["ios-sim", "launch", "--foreground=true"]],
    ["write", "a simulator window through actions", ["actions", "run", "ios_simulator.openDevice", "--input-json", '{"laneId":"l","openWindow":true}']],
    ["write", "a simulator window through an escaped JSON key", ["actions", "run", "ios_simulator", "openDevice", "--input-json", '{"\u006fpenWindow":true}']],
    ["write", "Simulator.app on launch through an actions --arg", ["actions", "run", "ios_simulator.launch", "--arg", "keepSimulatorInBackground=false"]],
    ["read", "creating a lane", ["lanes", "create", "--name", "x"]],
    ["read", "setting a model's price", ["usage", "prices", "set", "gpt-5", "--input", "1", "--output", "2"]],
    ["read", "a model's price behind a flag", ["usage", "prices", "--automatic", "set", "gpt-5"]],
    ["read", "a flag before the subcommand", ["lanes", "--text", "create"]],
    ["read", "a write action through actions", ["actions", "run", "lane", "create"]],
    ["read", "a secret-returning read action", ["actions", "run", "account.getToken"]],
    ["read", "rebuilding the search index", ["search", "--rebuild"]],
    ["read", "an action named after an Object prototype member", ["actions", "run", "constructor.x"]],
    ["read", "another machine", ["lanes", "list", "--all-machines"]],
    ["read", "making a lane share", ["lanes", "share", "--lane", "l", "--add", "guest@example.com"]],
    ["read", "stopping a lane share, = spelling", ["lane", "share", "--lane", "l", "--remove=guest@example.com"]],
    ["read", "a lane share by an old alias", ["lanes", "share", "--lane", "l", "--invite", "guest@example.com"]],
    ["read", "a lane share stop by an old alias", ["lanes", "share", "--lane=l", "--revoke=guest@example.com"]],
    ["read", "a lane share with a flag the check does not know", ["lanes", "share", "--lane", "l", "--ends", "1d"]],
    ["read", "a lane share with a stray word", ["lanes", "share", "--lane", "l", "guest@example.com"]],
    ["read", "making a lane share through actions", ["actions", "run", "lane_share.create", "--input-json", '{"laneId":"l"}']],
    ["read", "stopping a lane share through actions", ["actions", "run", "lane_share", "revoke"]],
    ["read", "`--help` swallowed as a flag's value", ["chat", "send", "x", "--project-root", "--help"]],
    ["read", "setting the agents' paid extra disk", ["cloud", "limits", "--extra-disk", "10"]],
    ["read", "setting a limit, = spelling", ["cloud", "limits", "--per-day=1"]],
    ["read", "choosing a limits preset", ["cloud", "limits", "hands_off"]],
    ["read", "deleting an ADE Cloud lane", ["cloud", "lanes", "delete", "fix-login"]],
    ["read", "freeing an ADE Cloud lane behind a value flag", ["cloud", "lanes", "--project", "p", "free", "fix-login"]],
    ["read", "starting a lane's new computer", ["cloud", "lane", "start", "fix-login"]],
    ["read", "a lane alone, which the CLI shows (an allow list refuses it)", ["cloud", "lanes", "fix-login"]],
    ["read", "deleting a saved chat", ["cloud", "chats", "rm", "c1"]],
    ["read", "deleting a saved CLI copy", ["cloud", "terminals", "delete", "s1"]],
    ["read", "forgetting a lane's backup", ["cloud", "backups", "forget", "l1"]],
    ["read", "cancelling a cloud job", ["cloud", "jobs", "cancel", "j1"]],
    ["read", "a cloud read with an unknown flag's value as the verb", ["cloud", "chats", "--size", "large", "rm", "c1"]],
    ["read", "a read verb as an unknown flag's value, before a write", ["cloud", "lanes", "--size", "list", "keep", "l1"]],
    ["read", "an unknown flag after a read verb", ["cloud", "lanes", "show", "l1", "--keep-chats"]],
    ["read", "arming a chat wait", ["chat", "wait", "x", "--async"]],
    ["read", "cancelling a chat wait", ["chat", "wait", "--cancel", "w1"]],
    ["read", "reading an env file", ["files", "read", "--workspace", "l", "app/.env.local"]],
    ["read", "reading an env file named in --path=", ["files", "read", "--workspace", "l", "--path=.env"]],
    ["read", "reading a file through actions run", ["actions", "run", "file.readFile", "--set", "path=.env"]],
    ["read", "searching git-ignored files (where .env lives)", ["files", "search", "--workspace", "l", "--query", "KEY", "--include-ignored"]],
    ["read", "a new ADE Cloud lane", ["chat", "create", "--machine", "cloud", "--prompt", "x"]],
    ["write", "--machine cloud on a command that is not a new cloud lane", ["chat", "send", "x", "--machine", "cloud"]],
    ["write", "--machine cloud before the subcommand", ["chat", "--machine", "cloud", "create", "--prompt", "x"]],
    ["write", "another machine beside cloud", ["chat", "create", "--machine", "cloud", "--machine", "desktop", "--prompt", "x"]],
    ["write", "a machine list with cloud in it", ["chat", "create", "--machine", "cloud,desktop", "--prompt", "x"]],
    ["write", "a machine named like cloud", ["chat", "create", "--machine", "cloud:ready", "--prompt", "x"]],
    ["write", "a new cloud lane with --all-machines", ["lanes", "create", "--machine", "cloud", "--all-machines", "--name", "x"]],
    ["write", "a new cloud lane with --machine-project", ["lanes", "create", "--machine=cloud", "--machine-project", "p", "--name", "x"]],
    ["write", "cancelling a cloud lane launch", ["chat", "launch-cancel", "l1", "--machine", "cloud"]],
    ["read", "making an ADE Cloud machine", ["cloud", "create", "--kind", "box"]],
    ["write", "stopping a computer's work", ["cloud", "prepare-stop"]],
    ["write", "pushing a computer's lanes", ["cloud", "push-work"]],
    ["write", "saving a computer for rest", ["cloud", "save-for-rest", "--capsules"]],
    ["write", "draining a computer's queued messages", ["cloud", "messages", "drain"]],
    ["write", "a stdin-reading command without stdin", ["files", "write", "--workspace", "l", "a.txt", "--stdin"]],
    ["write", "a body read from stdin without stdin", ["prs", "create", "--body-file", "-"]],
    // Scouts: a connected app reads and asks; the rest is the person's.
    ["write", "deleting a scout", ["scouts", "delete", "Research"]],
    ["write", "deleting a scout by its alias", ["bots", "rm", "bot_x"]],
    ["write", "making a scout", ["scouts", "create", "--name", "Team"]],
    ["write", "renaming a scout behind a flag", ["scout", "rename", "Research", "--name", "list"]],
    ["write", "writing in a scout's chat as the person", ["scouts", "send", "Research", "--text=hi"]],
    ["write", "making a chat a scout", ["scouts", "adopt", "chat-1", "--name", "Research"]],
    ["write", "stopping a scout's screen", ["scouts", "screen", "stop", "Research"]],
    ["write", "pinning a scout", ["scouts", "pin", "Research"]],
    ["read", "asking a scout", ["scouts", "ask", "Research", "--text=hi"]],
  ] as const)("%s access refuses %s", (scope, _label, args) => {
    const verdict = checkRemoteAdeCommand([...args], scope);
    expect(verdict.ok).toBe(false);
    expect(verdict.ok ? "" : verdict.reason).not.toBe("");
    expect(verdict).not.toHaveProperty("args");
  });

  it.each([
    ["read", ["lanes", "list", "--text"], ["lanes", "list", "--text"]],
    ["read", ["ade", "git", "status", "--lane", "x"], ["git", "status", "--lane", "x"]],
    ["read", ["daex", "git", "status", "--lane", "x"], ["git", "status", "--lane", "x"]],
    ["read", ["actions", "run", "lane", "list"], ["actions", "run", "lane", "list"]],
    ["read", ["search", "login bug", "--text"], ["search", "login bug", "--text"]],
    ["read", ["github", "app-auth", "status"], ["github", "app-auth", "status"]],
    ["read", ["lanes", "create", "--help"], ["lanes", "create", "--help"]],
    ["read", ["chat", "wait", "x", "--for", "idle"], ["chat", "wait", "x", "--for", "idle"]],
    ["read", ["skills", "list"], ["skills", "list"]],
    ["read", ["usage", "prices", "list"], ["usage", "prices", "list"]],
    ["read", ["usage", "prices", "--text"], ["usage", "prices", "--text"]],
    ["read", ["integrations", "status", "--text"], ["integrations", "status", "--text"]],
    ["read", ["settings", "find", "providers"], ["settings", "find", "providers"]],
    ["read", ["chat", "launch-status", "l1", "--machine", "cloud"], ["chat", "launch-status", "l1", "--machine", "cloud"]],
    ["read", ["cloud", "hours", "--text"], ["cloud", "hours", "--text"]],
    ["read", ["cloud", "limits", "--json"], ["cloud", "limits", "--json"]],
    ["read", ["cloud", "lanes", "--project", "github.com/o/r", "--stale", "--text"], ["cloud", "lanes", "--project", "github.com/o/r", "--stale", "--text"]],
    ["read", ["cloud", "lanes", "show", "fix-login"], ["cloud", "lanes", "show", "fix-login"]],
    ["read", ["cloud", "chats", "read", "c1", "--before=40"], ["cloud", "chats", "read", "c1", "--before=40"]],
    ["read", ["cloud", "sessions", "--machine-key", "k1"], ["cloud", "sessions", "--machine-key", "k1"]],
    ["read", ["cloud", "backups", "--json"], ["cloud", "backups", "--json"]],
    ["read", ["cloud", "project", "--origin", "github.com/o/r"], ["cloud", "project", "--origin", "github.com/o/r"]],
    ["read", ["lanes", "share", "--lane", "l", "--text"], ["lanes", "share", "--lane", "l", "--text"]],
    ["read", ["lane", "share", "--lane=l", "--json", "--project-root", "/p"], ["lane", "share", "--lane=l", "--json", "--project-root", "/p"]],
    ["read", ["actions", "run", "lane_share.list"], ["actions", "run", "lane_share.list"]],
    ["read", ["devices", "--text"], ["devices", "--text"]],
    ["read", ["device", "current", "--kind", "ios"], ["devices", "current", "--kind", "ios"]],
    ["write", ["lanes", "share", "--lane", "l", "--add", "guest@example.com"], ["lanes", "share", "--lane", "l", "--add", "guest@example.com"]],
    ["write", ["lanes", "share", "--lane", "l", "--remove", "guest@example.com"], ["lanes", "share", "--lane", "l", "--remove", "guest@example.com"]],
    ["write", ["lanes", "create", "--name", "fix-login"], ["lanes", "create", "--name", "fix-login"]],
    ["write", ["android", "sdk", "status"], ["android", "sdk", "status"]],
    ["write", ["apple", "open-device", "--lane", "l"], ["apple", "open-device", "--lane", "l"]],
    ["write", ["actions", "run", "ios_simulator.openDevice", "--input-json", '{"laneId":"l","openWindow":false}'], ["actions", "run", "ios_simulator.openDevice", "--input-json", '{"laneId":"l","openWindow":false}']],
    ["write", ["actions", "run", "ios_simulator.launch", "--arg", "keepSimulatorInBackground=true"], ["actions", "run", "ios_simulator.launch", "--arg", "keepSimulatorInBackground=true"]],
    ["write", ["chat", "create", "--machine", "cloud", "--size", "medium", "--prompt", "fix it"], ["chat", "create", "--machine", "cloud", "--size", "medium", "--prompt", "fix it"]],
    ["write", ["lanes", "create", "--machine=cloud", "--name", "x"], ["lanes", "create", "--machine=cloud", "--name", "x"]],
    ["write", ["chat", "launch-status", "l1", "--machine", "cloud"], ["chat", "launch-status", "l1", "--machine", "cloud"]],
    ["write", ["action", "run", "lane.create", "--arg", "name=x"], ["action", "run", "lane.create", "--arg", "name=x"]],
    ["read", ["scouts", "list", "--json"], ["scouts", "list", "--json"]],
    ["write", ["scouts", "ask", "Research", "--text=hi", "--wait", "--json"], ["scouts", "ask", "Research", "--text=hi", "--wait", "--json"]],
  ] as const)("%s access runs %j", (scope, input, expected) => {
    const verdict = checkRemoteAdeCommand([...input], scope);
    expect(verdict.ok).toBe(true);
    expect(verdict.ok ? verdict.args : []).toEqual(expected);
    expect(verdict.ok ? verdict.args[0] : "").not.toBe("ade");
  });

  // Full access fails closed, so a new command is unreachable until someone
  // decides whether ADE MCP may run it. This catches the deciding being skipped.
  it.each([...new Set(Object.keys(HELP_BY_COMMAND).map((key) => key.split(" ")[0]!))])(
    "`ade %s` is classified for ADE MCP",
    (command) => {
      const verdict = checkRemoteAdeCommand([command, "--help"], "write");
      expect(verdict.ok ? "" : verdict.reason).not.toMatch(/isn't enabled for DAEX MCP/);
    },
  );
});

/**
 * The activity log (`remote-mcp/activity.jsonl`, shown in Settings) keeps every
 * command an app ran, refused ones too. A secret's value must never be in it,
 * however the command is spelled; the secret's name and the command stay.
 */
describe("redactedCommandForLog", () => {
  it.each([
    ["the program name first, the value after --value", ["ade", "secrets", "set", "STRIPE_KEY", "--value", "sk_live_1"], "sk_live_1", "secrets set STRIPE_KEY"],
    ["the `put` alias, the value as a word", ["secrets", "put", "STRIPE_KEY", "sk_live_2"], "sk_live_2", "secrets put STRIPE_KEY"],
    ["the `add` alias, --value=", ["secrets", "add", "STRIPE_KEY", "--value=sk_live_3"], "sk_live_3", "secrets add STRIPE_KEY"],
    ["a flag before the verb", ["secrets", "--json", "set", "STRIPE_KEY", "sk_live_4"], "sk_live_4", "secrets --json set"],
    ["the `secret` spelling", ["secret", "set", "STRIPE_KEY", "sk_live_5"], "sk_live_5", "secret set STRIPE_KEY"],
    ["every word after a request's name", ["secrets", "request", "STRIPE_KEY", "--reason", "sk_live_6"], "sk_live_6", "secrets request STRIPE_KEY"],
    ["a Passwords action", ["ade", "actions", "run", "passwords.saveSecret", "--arg", "value=sk_live_7"], "sk_live_7", "actions run passwords.saveSecret"],
    ["a token flag on any command", ["prs", "create", "--token", "ghp_8"], "ghp_8", "prs create --token"],
    ["a split Passwords action", ["actions", "run", "passwords", "saveSecret", "--input-json", "{\"value\":\"sk_live_9\"}"], "sk_live_9", "actions run passwords saveSecret"],
    ["a chat answer by --text", ["chat", "respond", "chat-1", "--text", "hunter10 token=x"], "hunter10", "chat respond chat-1 --text"],
    ["a chat answer by --answer=", ["chat", "answer", "chat-1", "--answer=1=hunter11"], "hunter11", "chat answer chat-1"],
    ["a chat answer map", ["chat", "respond", "chat-1", "--answers-json", "{\"q1\":\"hunter12\"}"], "hunter12", "chat respond chat-1 --answers-json"],
    ["a chat answer by an alias", ["chats", "respond", "chat-1", "--text", "hunter13"], "hunter13", "chats respond chat-1 --text"],
    ["a chat answer after a flag", ["--json", "work", "answer", "chat-1", "--text", "hunter14"], "hunter14", "--json work answer chat-1 --text"],
  ])("never logs the value: %s", (_label, args, secret, kept) => {
    const line = redactedCommandForLog(args);
    expect(line).not.toContain(secret);
    expect(line).toContain("[redacted]");
    expect(line.startsWith(kept)).toBe(true);
  });
});
