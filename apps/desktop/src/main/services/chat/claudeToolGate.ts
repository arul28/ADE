/**
 * What ADE knows about one Claude tool call before it decides anything.
 *
 * Five questions, all pure, all answerable from the tool's name and input
 * alone: what is this tool called in a comparable form, is it one of Claude's
 * own read-only built-ins, which paths does the call name, with no host policy
 * in play does ADE's own heuristic want to prompt for it, and may it run while
 * the session is in plan mode.
 *
 * `claudeBuiltInIsReadOnly` is the exemption that decides whether an embedder
 * on `fallback: "ask"` gets an approval card for every single file read — the
 * difference between cards a user reads and cards a user learns to click
 * through.
 *
 * `claudeToolNeedsApproval` is the pre-policy heuristic and is deliberately
 * left as it was, substring tests included. It is the thing a structured
 * permission policy REPLACES; a policy session never calls it. Rewriting it
 * here would change behavior for every session that has no policy, which is
 * every ADE chat.
 */

/**
 * Claude's own read-only built-ins, in normalized form.
 *
 * A literal set. Membership is never inferred from a substring, so `Read`
 * matches and `ReadTheDatabase` does not, and an MCP tool — which normalizes
 * with its `mcp_<server>_` prefix intact — can never match by accident. That is
 * the point: a host tool's risk is never guessed from its name.
 */
export const CLAUDE_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "read", "glob", "grep", "toolsearch", "tasklist", "taskget",
  "webfetch", "websearch",
]);

/**
 * One tool name in comparable form: lowercased, every run of non-alphanumeric
 * characters collapsed to a single underscore.
 *
 * So `NotebookEdit`, `notebook-edit`, and `notebook edit` are one key, and
 * `mcp__srv__read` becomes `mcp_srv_read` — still prefixed, still not `read`.
 */
export function normalizeToolNameForApproval(toolName: string): string {
  return toolName.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
}

/**
 * Whether a tool is one of Claude's own read-only built-ins.
 *
 * The one exemption from prompting when a permission policy's verdict is
 * "ask", so that a host asking about writes is not also asked about every file
 * read.
 */
export function claudeBuiltInIsReadOnly(toolName: string): boolean {
  return CLAUDE_READ_ONLY_TOOLS.has(normalizeToolNameForApproval(toolName));
}

/**
 * Tools plan mode keeps. A literal allowlist, mirroring the CLI's own
 * plan-mode allowlist — read-only built-ins including `NotebookRead`,
 * `Agent`/`Task` subagent exploration, `Skill`, task bookkeeping,
 * `AskUserQuestion` — plus ADE's plan-flow and question tools. Verified against
 * the bundled CLI 2.1.287 that ships with Agent SDK 0.3.287 (the CLI's list is
 * unchanged in 2.1.332, SDK 0.3.332); re-check it when
 * the SDK pin moves, the way the built-in agent prompts are re-extracted on a
 * pin move.
 *
 * Plan mode is inspect-only, and the fence in `canUseTool` is the only barrier
 * left when a `bypassPermissions` session entered plan mode mid-run and the CLI
 * defers a call to the host. So this is an allowlist, not a mutating denylist:
 * an unrecognized name — a mutating MCP tool whose name carries no write-ish
 * substring, a shell spelled something other than `Bash` — is refused instead
 * of allowed. Membership is exact, never inferred from a substring.
 *
 * The cost is that read-only MCP tools are also refused in plan mode: the SDK
 * reports an MCP server's provenance but nothing about whether its tools
 * mutate, so there is no safe way to admit one. Built-in reads stay available.
 * `notebookread` is admitted here without joining `CLAUDE_READ_ONLY_TOOLS`: the
 * CLI treats it as plan-safe, but the read-only set is also the `fallback:
 * "ask"` prompt exemption, and that surface stays as narrow as it was.
 */
export const CLAUDE_PLAN_MODE_ALLOWED_TOOLS: ReadonlySet<string> = new Set([
  ...CLAUDE_READ_ONLY_TOOLS,
  "enterplanmode",
  "exitplanmode",
  "ask_user",
  "askuserquestion",
  "agent",
  "task",
  "skill",
  "todowrite",
  "taskcreate",
  "taskupdate",
  "taskstop",
  "taskoutput",
  "notebookread",
]);

/**
 * Whether a tool may run while the session is in plan mode.
 *
 * The one predicate the plan-mode fence reads, kept next to the read-only set
 * it extends so the two cannot drift apart.
 */
export function claudeToolAllowedInPlanMode(toolName: string): boolean {
  return CLAUDE_PLAN_MODE_ALLOWED_TOOLS.has(normalizeToolNameForApproval(toolName));
}

/**
 * Tools a side chat (`shared/sideChat.ts`) may call on its own: Claude's
 * read-only built-ins, questions, skills and to-do bookkeeping. Everything
 * else — edits, subagents, MCP tools, killing shells — is refused, whatever
 * the user's allow rules say. `Bash` is not here: Claude runs a command it
 * judges read-only without asking, and a command that would change something
 * reaches `canUseTool`, which refuses it for a side chat.
 */
export const CLAUDE_SIDE_CHAT_ALLOWED_TOOLS: ReadonlySet<string> = new Set([
  ...CLAUDE_READ_ONLY_TOOLS,
  "ask_user",
  "askuserquestion",
  "notebookread",
  "skill",
  "todowrite",
  "taskcreate",
  "taskupdate",
  "bashoutput",
]);

export function claudeToolAllowedInSideChat(toolName: string): boolean {
  return CLAUDE_SIDE_CHAT_ALLOWED_TOOLS.has(normalizeToolNameForApproval(toolName));
}

/** Programs that only read, and the git subcommands that only read. */
const SIDE_CHAT_READ_ONLY_PROGRAMS: ReadonlySet<string> = new Set([
  "ls", "cat", "head", "tail", "wc", "grep", "egrep", "fgrep", "rg", "pwd", "echo", "which",
  "file", "stat", "tree", "du", "df", "find", "sort", "uniq", "cut", "jq", "date", "basename",
  "dirname", "realpath", "nl", "git",
]);
const SIDE_CHAT_READ_ONLY_GIT: ReadonlySet<string> = new Set([
  "status", "log", "diff", "show", "rev-parse", "ls-files", "blame", "describe", "shortlog", "grep",
]);
/** `find` options that write, delete or run something. */
const FIND_WRITING_OPTIONS = /^-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/;
/**
 * Options that turn a reader into a writer or a runner: `git diff --output`,
 * `sort -o`, `tree -o`, `rg --pre`. `-o` is refused for every program (grep's
 * harmless `-o` included); a narrow list errs toward refusing.
 */
const WRITING_OPTIONS = /^(--output|--pre|-o)/;

/**
 * True only for a shell command a side chat can run without changing
 * anything: one program, or a `|` pipeline of them, from a short list of
 * readers, with no redirection, command substitution, chaining or background
 * job. Deliberately narrow: a side chat refuses every other command, because
 * the user's own Claude allow rules could otherwise run one without asking.
 */
export function claudeSideChatBashIsReadOnly(command: unknown): boolean {
  if (typeof command !== "string" || !command.trim()) return false;
  if (/[;&<>`\n\r]|\$\(|\|\|/.test(command)) return false;
  return command.split("|").every((segment) => {
    const words = segment.trim().split(/\s+/).filter(Boolean);
    const program = words[0] ?? "";
    if (!SIDE_CHAT_READ_ONLY_PROGRAMS.has(program)) return false;
    if (words.some((word) => WRITING_OPTIONS.test(word))) return false;
    if (program === "git") return SIDE_CHAT_READ_ONLY_GIT.has(words[1] ?? "");
    if (program === "find") return !words.some((word) => FIND_WRITING_OPTIONS.test(word));
    return true;
  });
}

/**
 * Input keys a Claude tool uses to name a file.
 *
 * A fixed list, and strings only. It feeds `sandboxRoot` containment, and a
 * check that guessed at unknown keys would either wave through a write it never
 * saw or refuse a tool that touches no file at all.
 */
export const CLAUDE_TOOL_PATH_INPUT_KEYS = [
  "file_path",
  "filePath",
  "path",
  "notebook_path",
  "notebookPath",
] as const;

/**
 * Every path a Claude tool call names in its own input, de-duplicated.
 *
 * Empty for a tool that names none — `Bash` carries a `command` and no path —
 * and an empty result means containment cannot judge the call, so the policy's
 * tool rules and fallback decide it instead.
 */
export function claudeToolInputPaths(input: Record<string, unknown>): string[] {
  const paths: string[] = [];
  const push = (value: unknown): void => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (trimmed.length > 0 && !paths.includes(trimmed)) paths.push(trimmed);
  };
  for (const key of CLAUDE_TOOL_PATH_INPUT_KEYS) push(input[key]);
  if (Array.isArray(input.edits)) {
    for (const edit of input.edits) {
      if (edit && typeof edit === "object" && !Array.isArray(edit)) {
        push((edit as Record<string, unknown>).file_path);
      }
    }
  }
  return paths;
}

/**
 * ADE's own pre-policy prompting heuristic.
 *
 * Substring tests on a normalized name, which is exactly as coarse as it looks:
 * it prompts for a read-only `list_agents` because the name contains "agent",
 * and stays silent for a destructive `delete_project` because it does not.
 * That imprecision is the reason structured permission policies exist.
 *
 * It is kept verbatim because it is the behavior of every chat that supplies no
 * policy, which is every ADE chat outside the SDK surface. A session WITH a
 * policy never reaches it — `canUseTool` answers from the policy instead.
 */
export function claudeToolNeedsApproval(
  toolName: string,
  _input: Record<string, unknown>,
  permissionMode: string,
): boolean {
  const normalized = normalizeToolNameForApproval(toolName);
  // bypassPermissions → never prompt
  if (permissionMode === "bypassPermissions") return false;
  // plan mode → the canUseTool fence enforces claudeToolAllowedInPlanMode
  if (permissionMode === "plan") return false;
  // Read-only tools never need approval
  if (CLAUDE_READ_ONLY_TOOLS.has(normalized)) return false;
  // acceptEdits → only prompt for Bash
  if (permissionMode === "acceptEdits") {
    return normalized.includes("bash");
  }
  // default → prompt for mutating tools (Bash, Write, Edit, NotebookEdit, Agent, etc.)
  if (normalized.includes("bash") || normalized.includes("write") || normalized.includes("edit")
    || normalized.includes("agent") || normalized.includes("notebookedit")) {
    return true;
  }
  return false;
}
