// Self-check of the rig guards' launch reading (no-github.cjs, no-agents.cjs): a table of launches each must block
// and ones both must pass. Classifies only; it starts nothing.   node scripts/perf/net/guard-self-check.cjs
// Exits 1 on any miss. Not a product test: run it after changing a guard or rig-guard-kit.cjs.
"use strict";
const { providerLaunch, shellLineProvider, agentStandIn } = require("./no-agents.cjs");
const { startsGh, startsGhLine, ghStandIn } = require("./no-github.cjs");

const enc = (text) => Buffer.from(text, "utf16le").toString("base64");
const PROVIDERS = ["claude", "codex", "cursor-agent", "agent", "droid", "opencode", "pi", "muse", "qwen", "kimi", "grok", "copilot", "devin", "agy", "antigravity"];

// [guard, what, file, args, options] for spawn-shaped launches; [guard, what, line] for exec lines.
const block = [
  ...PROVIDERS.map((name) => ["agents", `${name} directly`, name, ["--version"]]),
  ...PROVIDERS.map((name) => ["agents", `${name} through cmd /d /s /c "…"`, "cmd.exe", ["/d", "/s", "/c", `"${name} -p hello"`]]),
  ...PROVIDERS.map((name) => ["agents", `${name} through sh -c`, "/bin/sh", ["-c", `${name} --x`]]),
  ["agents", "claude.cmd shim through cmd /c", "C:\\Windows\\System32\\cmd.exe", ["/c", "claude.cmd", "-p", "hi"]],
  ["agents", "quoted path through cmd /s /c", "cmd.exe", ["/d", "/s", "/c", "\"\"C:\\Program Files\\x\\cursor-agent.exe\" --model auto\""]],
  ["agents", "PowerShell & 'path'", "powershell.exe", ["-NoProfile", "-Command", "& 'C:\\x\\droid.exe' exec"]],
  ["agents", "PowerShell -EncodedCommand", "pwsh", ["-NoLogo", "-EncodedCommand", enc("qwen --acp")]],
  ["agents", "PowerShell iex", "powershell", ["-Command", "iex 'codex app-server'"]],
  ["agents", "bash -lc with an assignment and exec", "bash", ["-lc", "FOO=1 exec kimi"]],
  ["agents", "env -i through sh", "sh", ["-c", "env -i grok --no-alt-screen"]],
  ["agents", "after && in a cmd line", "cmd", ["/c", "cd C:\\x && muse --contributor-mode off"]],
  ["agents", "cmd inside PowerShell", "powershell", ["-Command", "cmd /c \"opencode serve\""]],
  ["agents", "wsl -e", "wsl.exe", ["-e", "copilot"]],
  ["agents", "spawn with shell: true", "devin --resume", [], { shell: true }],
  ["agents", "node-pty argv string", "cmd.exe", "/c \"agy\""],
  ["agents", "ADE SDK worker", "node", ["C:\\ade\\dist\\cursorSdkWorker.cjs"]],
  ["agents", "npx of the Claude Code package", "npx", ["-y", "@anthropic-ai/claude-code"]],
  ["agents", "npx of Codex through cmd", "cmd.exe", ["/c", "npx @openai/codex"]],
  ["agents", "exec line", "claude -p hi"],
  ["agents", "exec line after cd", "cd /tmp && pi --print"],
  ["agents", "exec line, quoted path", "\"C:\\Users\\x\\AppData\\Roaming\\npm\\codex.cmd\" app-server"],
  ["github", "gh directly", "gh", ["api", "user"]],
  ["github", "gh.exe by path", "C:\\Program Files\\GitHub CLI\\gh.exe", ["auth", "token"]],
  ["github", "gh through cmd /d /s /c", "cmd.exe", ["/d", "/s", "/c", "\"gh api user\""]],
  ["github", "gh through cmd /c unquoted", "cmd.exe", ["/c", "gh", "api", "user"]],
  ["github", "gh through sh -c", "sh", ["-c", "gh api user"]],
  ["github", "gh after ; in bash", "bash", ["-c", "cd x; gh pr list"]],
  ["github", "gh through PowerShell -Command", "powershell.exe", ["-NoProfile", "-Command", "gh auth token"]],
  ["github", "gh through -EncodedCommand", "pwsh", ["-EncodedCommand", enc("& gh auth status")]],
  ["github", "gh with shell: true", "gh repo view --json owner", [], { shell: true }],
  ["github", "exec line", "gh repo view --json owner,name"],
  ["github", "exec line through cmd", "cmd /c \"gh api rate_limit\""],
];
const pass = [
  ["cmd /c dir", "cmd.exe", ["/d", "/s", "/c", "dir"]],
  ["git status", "git", ["status"]],
  ["git log naming providers", "git", ["log", "--grep", "claude", "--grep", "gh"]],
  ["git commit message naming gh", "git", ["commit", "-m", "fix the gh call"]],
  ["node script.js", "node", ["script.js"]],
  ["node ADE CLI", "node", ["C:\\ade\\dist\\cli.cjs", "sync", "status"]],
  ["interactive PowerShell", "powershell.exe", ["-NoLogo", "-NoProfile"]],
  ["bash echo naming a provider", "bash", ["-lc", "echo claude and gh are words"]],
  ["timeout then node", "timeout", ["90", "node", "mcpProbe.cjs"]],
  ["Git Bash by path, git status", "C:\\Program Files\\Git\\bin\\bash.exe", ["-c", "git status"]],
  ["ghq (not gh)", "ghq", ["list"]],
  ["exec line: git", "git log --oneline -1"],
  ["exec line: echo", "echo pi"],
];

let misses = 0;
const row = (ok, verdict, what) => {
  if (!ok) misses += 1;
  console.log(`${ok ? "ok  " : "MISS"} ${verdict.padEnd(7)} ${what}`);
};
for (const [guard, what, fileOrLine, args, options] of block) {
  const isLine = args === undefined;
  const hit = guard === "agents"
    ? (isLine ? shellLineProvider(fileOrLine) : providerLaunch(fileOrLine, args, options))
    : (isLine ? startsGhLine(fileOrLine) : startsGh(fileOrLine, args, options));
  row(Boolean(hit), "blocks", `${guard}: ${what}`);
}
for (const [what, fileOrLine, args] of pass) {
  const isLine = args === undefined;
  const agents = isLine ? shellLineProvider(fileOrLine) : providerLaunch(fileOrLine, args);
  const github = isLine ? startsGhLine(fileOrLine) : startsGh(fileOrLine, args);
  row(!agents && !github, "passes", `${what}${agents ? ` (agents: ${agents})` : ""}${github ? " (github)" : ""}`);
}
// The stand-in each guard runs instead: Node (process.execPath) with ELECTRON_RUN_AS_NODE and no shell, so inside the
// rig app's Electron it is Node, not a second Electron app; the caller's own environment is kept.
const standIns = [
  ["github", ghStandIn("gh", ["api", "user"], { env: { KEEP: "1" } })],
  ["github (shell line)", ghStandIn("cmd.exe", ["/d", "/s", "/c", "\"gh api user\""], { env: { KEEP: "1" }, shell: false })],
  ["agents", agentStandIn("spawn", "claude", ["-p", "hi"], { env: { KEEP: "1" } })],
];
for (const [what, standIn] of standIns) {
  const ok = Boolean(standIn)
    && standIn.file === process.execPath
    && standIn.options?.env?.ELECTRON_RUN_AS_NODE === "1"
    && standIn.options?.env?.KEEP === "1"
    && standIn.options?.shell === false;
  row(ok, "stand-in", `${what}: Node with ELECTRON_RUN_AS_NODE, no shell, env kept`);
}
console.log(`${block.length + pass.length + standIns.length} cases, ${misses} missed`);
process.exit(misses ? 1 : 0);
