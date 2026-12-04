import { withDaexEnvNames } from "./envAliases";
import { STATUS_NOTE_GUIDELINE_WORDS } from "./sessionStatusNote";
import {
  adeWithheldAgentSkills,
  formatAdeAgentSkillRootsForPrompt,
  getAdeAgentSkillRootsForPrompt,
  isAgentSkillNamed,
  LEGACY_BUNDLED_AGENT_SKILL_NAMES,
  withLegacyAgentSkillNames,
  type BundledAgentSkillName,
} from "./agentSkillRoots";
import { SESSION_ACTIVITY_VALUES, type AgentSpawnLineage } from "./types/sessions";

/**
 * The bundled skill index every provider's prompt advertises.
 *
 * Order is prompt copy, not data: it runs most-reached-for first, so keep new
 * entries where they belong rather than sorting the array.
 *
 * This must name every directory under apps/desktop/resources/agent-skills — a
 * skill missing here is invisible to every agent, which is exactly what
 * happened to the scene skill. bundledAgentSkills.test.ts binds this list, the
 * packaging roster in scripts/bundled-agent-skills.mjs, and the real directory
 * together; adding a skill to only one of the three fails that test. The set
 * of names is `BUNDLED_AGENT_SKILL_NAMES` in agentSkillRoots.ts.
 */
export const adeBundledAgentSkills = [
  "daex-cli-control-plane",
  "daex-computer-use",
  "daex-apple",
  "daex-android",
  "daex-harnesses",
  "daex-app-control",
  "daex-browser",
  "daex-pr-workflows",
  "daex-lanes-git",
  "daex-linear",
  "daex-webhooks",
  "daex-mcp-client",
  "daex-proof-artifacts",
  "daex-deeplinks",
  "daex-search",
  "daex-scene",
  "daex-cloud",
] as const satisfies readonly BundledAgentSkillName[];

/**
 * Old skill names (`ade-browser`, and the retired `ade-desktop`) kept so
 * `ade skill show <old name>` and ADE MCP prompts still resolve them
 * (`LEGACY_BUNDLED_AGENT_SKILL_ALIASES`). They are never advertised, and a
 * folder that still carries one (an older build's skill root) is left out of
 * listings, so no agent pays for two names of one skill.
 */
export const adeDeprecatedAgentSkillAliases: ReadonlySet<string> = LEGACY_BUNDLED_AGENT_SKILL_NAMES;

/**
 * Skills for apps that reach ADE from outside, over ADE MCP (where they are
 * MCP prompts). An agent inside an ADE chat never needs them, so its prompt's
 * skill line leaves them out.
 */
export const adeOutsideClientAgentSkills: ReadonlySet<string> = new Set(withLegacyAgentSkillNames(["daex-mcp-client"]));

/** The names a prompt lists: no deprecated aliases, no outside-client skills, no skills withheld from this account. */
export function adeAdvertisedAgentSkillNames(): string[] {
  const withheld = new Set(adeWithheldAgentSkills());
  return adeBundledAgentSkills.filter((name) =>
    !adeDeprecatedAgentSkillAliases.has(name) && !adeOutsideClientAgentSkills.has(name) && !withheld.has(name));
}

/**
 * The status protocol agents actually get. Note what is NOT here: settling.
 * `ade chat settle` was removed in 2026-07 — deciding that work is finished is
 * a subjective call agents are unreliable at, and a self-settling chat drops
 * out of the user's active list on the agent's say-so. Rows leave the active
 * list when the user settles them or when their PR merges. Keep this guidance
 * pointed at note/ask; do not re-add settle instructions.
 */
// NOTE: the Work-board status rule deliberately does NOT live here. This
// constant is emitted whole inside the Cursor SDK prompt's hard 3 KB budget,
// which truncates from the END, so every byte added here comes out of the
// subagent routing contract and the project rules below it. The details (the
// 72-character cut (MAX_STATUS_NOTE_CHARACTERS), how a question clears, a
// subagent's report, settling, the other rename commands) live in the "Board
// and status" section of the ade-cli-control-plane skill. The 2026-11-16
// discovery bench found agents still find note, ask and rename from this line.
export const ADE_SESSION_STATUS_PROTOCOL_GUIDANCE = `Work row: \`daex chat note "<${STATUS_NOTE_GUIDELINE_WORDS} words>"\` sets your status, also when done. Need the person? Use your question tool (a card) if you have one; else say it in your reply and run \`daex chat ask "<what>"\` (flags Needs you, no card). Rename: \`daex chat update --title\`.`;

/**
 * Pin every ADE CLI socket selector to the same runtime. Different command
 * entry points prefer different variables, so setting only one can route
 * activity reports to a stale or unrelated runtime inherited from a preset.
 */
export function buildAdeRuntimeSocketEnv(runtimeSocketPath: string | null | undefined): Record<string, string> {
  const socketPath = runtimeSocketPath?.trim();
  return socketPath
    ? {
      ADE_RPC_URL: socketPath,
      ADE_RPC_SOCKET_PATH: socketPath,
      ADE_RUNTIME_SOCKET_PATH: socketPath,
    }
    : {};
}

export type AdeSessionActivityTarget =
  | { type: "environment" }
  /** OpenCode's shared server cannot receive this session's environment. */
  | { type: "inline"; runtimeSocketPath: string }
  /**
   * A personal (project-less) chat. Its runtime has no socket of its own, so
   * every command names the personal scope and the session
   * (`--personal --session <id>`) and reaches it through the brain the CLI shim
   * already targets. Works from any shell, OpenCode's shared server included.
   * Adds the `note` / `ask` lines, and calls the row the Chats row.
   */
  | { type: "personal" };

/**
 * Agent-set activity is emitted only by provider call sites that have verified
 * a shell/command tool path and the runtime-resolved ADE CLI executable. The
 * CLI path is injected into ADE-managed provider processes as DAEX_CLI_PATH; the
 * explicit session id keeps the report scoped even for shared provider hosts.
 */
export function buildAdeSessionActivityGuidance(args: {
  sessionId: string;
  cliPath: string | null | undefined;
  shell: "posix" | "powershell";
  target?: AdeSessionActivityTarget;
  /**
   * Name the session through `DAEX_CHAT_SESSION_ID` instead of spelling its id.
   * Only for an "environment" target whose provider process belongs to this
   * one session: the prompt then carries no per-chat value, so a new chat in
   * the same lane reuses the provider's prompt cache.
   */
  sessionIdFromEnvironment?: boolean;
}): string | null {
  const sessionId = args.sessionId.trim();
  if (!sessionId || !args.cliPath?.trim()) return null;
  const cliPath = args.cliPath;
  const target = args.target ?? { type: "environment" };
  const runtimeSocketPath = target.type === "inline" ? target.runtimeSocketPath.trim() || null : null;
  if (target.type === "inline" && !runtimeSocketPath) return null;

  const quoteShellValue = (value: string): string => args.shell === "powershell"
    ? `'${value.replace(/'/g, "''")}'`
    : `'${value.replace(/'/g, "'\\''")}'`;
  const sessionIdFromEnvironment = args.sessionIdFromEnvironment === true && target.type === "environment";
  let safeSessionId = quoteShellValue(sessionId);
  if (sessionIdFromEnvironment) {
    safeSessionId = args.shell === "powershell" ? "$env:DAEX_CHAT_SESSION_ID" : '"$DAEX_CHAT_SESSION_ID"';
  }
  const safeCliPath = quoteShellValue(cliPath);
  let safeRuntimeSocketPath: string | null = null;
  if (runtimeSocketPath) {
    safeRuntimeSocketPath = quoteShellValue(runtimeSocketPath);
  }
  // Written with the DAEX_* names: on input they outrank a stale ADE_* copy
  // the shared server's shell may hold (envAliases.ts).
  const runtimeTargetEnv: Record<string, string> = target.type === "inline" && runtimeSocketPath
    ? withDaexEnvNames({
      ADE_DEFAULT_ROLE: "agent",
      ADE_CHAT_SESSION_ID: sessionId,
      ...buildAdeRuntimeSocketEnv(runtimeSocketPath),
    })
    : {};
  let runtimeTargetAssignments = "";
  if (target.type === "inline" && Object.keys(runtimeTargetEnv).length > 0) {
    if (args.shell === "powershell") {
      runtimeTargetAssignments = `${Object.entries(runtimeTargetEnv)
        .map(([name, value]) => `$env:${name} = ${quoteShellValue(value)}`)
        .join("; ")}; `;
    } else {
      runtimeTargetAssignments = `${Object.entries(runtimeTargetEnv)
        .map(([name, value]) => `${name}=${quoteShellValue(value)}`)
        .join(" ")} `;
    }
  }
  let cliCommand: string;
  if (target.type === "inline" || target.type === "personal") {
    cliCommand = args.shell === "powershell" ? `& ${safeCliPath}` : safeCliPath;
  } else {
    cliCommand = args.shell === "powershell" ? '& "$env:DAEX_CLI_PATH"' : '"$DAEX_CLI_PATH"';
  }
  const personal = target.type === "personal";
  const scopeFlag = personal ? " --personal" : "";
  const command = (activity: "debugging"): string => {
    const invoke = `${cliCommand} chat activity ${activity}${scopeFlag} --session ${safeSessionId}`;
    if (target.type !== "inline" || !safeRuntimeSocketPath) return invoke;
    return `${runtimeTargetAssignments}${invoke}`;
  };
  const row = personal ? "Chats row" : "Work row";
  return [
    // A personal chat's status lines spell the scope and session too: an
    // OpenCode shell (one shared server) has no ADE_CHAT_SCOPE to route by.
    ...(personal
      ? [
        `For long work, keep a one-line status on this chat's ${row} with \`${cliCommand} chat note${scopeFlag} --session ${safeSessionId} "<what you are doing>"\`; when you are blocked on the user, \`${cliCommand} chat ask${scopeFlag} --session ${safeSessionId} "<the question>"\`. If you asked and then kept working anyway, take the hand down with \`${cliCommand} chat ask --clear${scopeFlag} --session ${safeSessionId}\`.`,
      ]
      : []),
    // ADE reads the activity from tool calls; this override is only for a
    // wrong label. "clear" takes the place of the value to reset it.
    `Wrong activity label (debugging can look like testing)? \`${command("debugging")}\` (${SESSION_ACTIVITY_VALUES.join(", ")}, or clear).`,
  ].join("\n");
}

/**
 * Guidance for a tracked CLI PTY. DAEX_ACTIVITY_SESSION_ID is the PTY row id;
 * DAEX_CHAT_SESSION_ID continues to identify its owning chat for every other
 * DAEX command. DAEX_CLI_PATH is injected by DAEX's runtime CLI resolver.
 */
export function buildAdeWindowsTrackedCliActivityGuidance(): string {
  return [
    "Activity detail for this tracked DAEX CLI session:",
    "- When DAEX_CLI_PATH and DAEX_ACTIVITY_SESSION_ID are available, first identify your command shell. In PowerShell, report activity with `& \"$env:DAEX_CLI_PATH\" chat activity testing` and clear it with `& \"$env:DAEX_CLI_PATH\" chat activity clear`.",
    "  In cmd.exe, use `\"%DAEX_CLI_PATH%\" chat activity testing` and `\"%DAEX_CLI_PATH%\" chat activity clear`. Replace testing with one value from "
      + `${SESSION_ACTIVITY_VALUES.join(", ")}.`,
    "  In Git Bash, use `powershell.exe -NoProfile -Command '& \"$env:DAEX_CLI_PATH\" chat activity testing'` and clear with `powershell.exe -NoProfile -Command '& \"$env:DAEX_CLI_PATH\" chat activity clear'`.",
    "  These commands use DAEX_ACTIVITY_SESSION_ID to target this terminal row. Do not guess a shell or pass another session id; if none matches, leave activity unchanged.",
  ].join("\n");
}

export function buildAdePosixTrackedCliActivityGuidance(): string {
  const command = '"$DAEX_CLI_PATH"';
  return [
    "Activity detail for this tracked DAEX CLI session:",
    `- When your command shell exposes DAEX_CLI_PATH and DAEX_ACTIVITY_SESSION_ID, report activity with \`${command} chat activity testing\`; clear it with \`${command} chat activity clear\`. Replace testing with one value from ${SESSION_ACTIVITY_VALUES.join(", ")}.`,
    "  DAEX scopes this command to the tracked terminal row; do not pass another session id.",
  ].join("\n");
}

/**
 * @deprecated Superseded by {@link buildAdeBootstrapGuidance}. Kept as a thin alias so
 * existing call sites stay wired to the (now minimal) bootstrap. The previous ~1,000-token
 * blob is gone: ADE's capabilities are delivered as session-scoped Agent Skills, with
 * `ade skill show` as the runtime-independent activation fallback. Do not re-grow this.
 */
export function buildAdeCliAgentGuidance(
  skillRoots: readonly string[] = getAdeAgentSkillRootsForPrompt(),
  options: AdeBootstrapGuidanceOptions = {},
): string {
  return buildAdeBootstrapGuidance(skillRoots, options);
}

/**
 * The screen rules a tracked CLI session needs in its own prompt.
 *
 * An ADE chat gets the full computer-use directive, written for the screens
 * its machine actually has. A provider CLI in a terminal is started with fixed
 * text and never gets that directive, yet every `ade` command works there
 * (the terminal carries the lane and session identity), so it could drive a
 * screen knowing only the name of a skill. These are the rules that prevent
 * damage; the how-to stays in `ade-computer-use`.
 */
export const ADE_CLI_SESSION_SCREEN_RULES = [
  "Screens and proof: every `ade` command works from this terminal.",
  "- The user's own screen, apps and windows are not yours to change. Never close, quit, hide or reset an app or window you did not open. Act on their real screen only when they ask.",
  "- Pick the surface: check with a CLI, test or file first; a web page or localhost is `daex browser`; an Electron app's DOM is `daex app-control`; an iOS app is `daex apple`; only a desktop app none of those reach goes on this lane's own screen, `daex screen`, and you stop it when you finish.",
  "- Do not click, type or capture with anything else (osascript, cliclick, screencapture, a browser you start yourself): those drive the user's real screen.",
  "- An ok result only means the input was sent. Observe before you report, and file proof with the surface's own `proof` or `record` command.",
].join("\n");

/**
 * How a child chat or CLI sends a report to the chat that started it. One text
 * for both, so a chat subagent and a terminal subagent are told the same thing.
 */
export const ADE_PARENT_REPORT_COMMAND_GUIDANCE = [
  "Send reports with the typed `daex chat message` command, which passes a JSON object to `chat.messageSession`. Pass the report through stdin or a file with `--text-file`, never as an argument: on Windows `daex.cmd` cuts an argument at its first line break.",
  "In Bash/zsh or Git Bash, use a quoted here-doc with an end marker absent from the report: `daex chat message \"$ADE_PARENT_CHAT_SESSION_ID\" --text-file - <<'REPORT_END'`, the report, then `REPORT_END`.",
  "In PowerShell, put it in a single-quoted here-string (`$report = @'` ... `'@`; nothing inside is expanded), run `$f = New-TemporaryFile; Set-Content -LiteralPath $f -Value $report -Encoding utf8`, then `daex chat message $env:ADE_PARENT_CHAT_SESSION_ID --text-file $f`.",
].join(" ");

/**
 * What a provider CLI started by another chat is told about that chat. ADE
 * also sends the parent the CLI's closing message when a turn ends (where it
 * can read the turn end) and when the CLI exits, but a terminal's turn end is
 * not always readable, so the CLI still reports itself, by message; a turn it
 * reported on wakes the parent once, not twice.
 */
export function buildCliSpawnReportGuidance(
  lineage: AgentSpawnLineage | null | undefined,
): string | null {
  const parent = lineage?.parentChatSessionId?.trim();
  if (!parent) return null;
  // `$ADE_PARENT_CHAT_SESSION_ID` is exported to this process and holds the
  // same id; it is named here too in case a shell loses the variable.
  // `peer` is the stored name of a chat that does not report back.
  if (lineage?.spawnKind === "peer") {
    return `DAEX chat ${parent} started you. Nobody waits for your result. If that chat needs it, report it with \`daex chat message\`. ${ADE_PARENT_REPORT_COMMAND_GUIDANCE}`;
  }
  return [
    `You are a subagent of DAEX chat ${parent} ($ADE_PARENT_CHAT_SESSION_ID). That chat cannot see this terminal, so report to it yourself:`,
    "- When you finish a task, send a report: what you did, what you checked, and anything left open. Send one for each task you finish, not only when you exit.",
    "- When you need a decision, put the question and your recommendation in a report and wait; do not ask the user. That chat asks them when it cannot decide.",
    `- ${ADE_PARENT_REPORT_COMMAND_GUIDANCE}`,
  ].join("\n");
}

/**
 * What a tracked provider CLI session is told: the bootstrap, the machine's
 * own line (`machineGuidance`, a DAEX Cloud Mac's from `cloudMacCliGuidance`),
 * then the screen rules.
 */
export function buildAdeCliSessionGuidance(
  skillRoots: readonly string[] = getAdeAgentSkillRootsForPrompt(),
  spawnLineage?: AgentSpawnLineage | null,
  machineGuidance?: string | null,
): string {
  const report = buildCliSpawnReportGuidance(spawnLineage);
  const machine = machineGuidance?.trim();
  return [
    buildAdeCliAgentGuidance(skillRoots),
    "",
    ...(machine ? [machine, ""] : []),
    ADE_CLI_SESSION_SCREEN_RULES,
    ...(report ? ["", report] : []),
  ].join("\n");
}

export function buildAdeCliInlineGuidance(skillRoots: readonly string[] = getAdeAgentSkillRootsForPrompt()): string {
  return buildAdeCliAgentGuidance(skillRoots);
}

/**
 * Minimal always-on bootstrap that replaces the heavier {@link buildAdeCliAgentGuidance}
 * blob. It teaches the habit (reach for the matching `ade-*` skill on demand) and the
 * usage fallback (`ade help`) instead of inlining every
 * socket/browser/proof rule on every turn — those now live in their skills, which each
 * runtime discovers natively when it supports extra roots. Keep this short; do not re-grow it.
 */
export type AdeBootstrapGuidanceOptions = {
  /**
   * The runtime lists the `ade-*` skills itself, with their descriptions
   * (Claude's bundled `ade` plugin), so the name index, the skill root and the
   * no-native-skills fallback are a second copy and are left out.
   */
  nativeSkillListing?: boolean;
  /** The prompt already names the subagent route (the runtime block). */
  subagentRouteStated?: boolean;
  /**
   * The same prompt carries the computer-use directive
   * (`buildComputerUseDirective`), which states the real-screen rule, so the
   * `mcp__computer_use` line here is a second copy and is left out.
   */
  computerUseDirectiveIncluded?: boolean;
};

/**
 * What to do when the work needs a system or hardware this machine lacks.
 * In the prompt, not only in the skills: an agent that hits a wrong-OS wall
 * does not open a machines skill unless something tells it machines exist, and
 * a scout told the person to buy a Windows computer because nothing here named
 * DAEX Cloud. An account with no DAEX Cloud is not sent there ("may": a Mac or
 * an iPhone there depends on the account; the skill says how to check).
 */
export function adeOtherSystemGuidance(): string {
  const cloud = isAgentSkillNamed("daex-cloud", adeWithheldAgentSkills())
    ? ""
    : " None fits: DAEX Cloud may run it (Windows, Mac, Linux, Android, iPhone). Read `daex-cloud`, then ask before you start one.";
  return `Wrong OS or hardware here (a Windows installer on a Mac)? Before you call it unverifiable, run \`daex machines list --projects --text\` and \`daex devices --text\`. One fits: ask the person once, naming it and why; after a yes, run the check there with \`--machine "<name>"\`.${cloud}`;
}

export function buildAdeBootstrapGuidance(
  skillRoots: readonly string[] = getAdeAgentSkillRootsForPrompt(),
  options: AdeBootstrapGuidanceOptions = {},
): string {
  return [
    // External-session discovery recognizes DAEX's own ACP chats by this
    // heading, or the pre-rename "## ADE" (`discoverAcpShared.ts`).
    "## DAEX",
    "DAEX (formerly ADE) is a local-first dev environment (lanes, chats, terminals, PRs, proof, apps, iOS, browsers); its `daex` CLI controls DAEX state. `ade` is the same command and still works.",
    ...(options.nativeSkillListing
      ? ["Before a task in a DAEX area, read its `daex:daex-*` skill."]
      : [
        `Skills: read the matching \`daex-*\` skill first: ${adeAdvertisedAgentSkillNames().map((name) => `\`${name}\``).join(", ")}.`,
        formatAdeAgentSkillRootsForPrompt(skillRoots),
        "No native skills? `daex skill list --text`, then `daex skill show <name> --text`.",
      ]),
    // The one scene line every agent sees. Without it the skill was opened only
    // when a model happened to read the index, so scenes almost never appeared.
    "Visuals: for a chart, a comparison or a choice, add a ```scene block; run `daex scene guide` first.",
    // The one proof line every agent sees. Chat shows a picture only from the
    // project's own files or the proof store; an agent that linked a screenshot
    // it saved to /tmp left the user a chip saying "Outside this project".
    // Naming the case ("an existing image file") matters: without it agents
    // opened the browser skill for "put this screenshot in your answer". Do
    // not add "a chart" here; it pulls chart requests away from scenes.
    "Images in answers: to show an existing image file, such as a screenshot, run `daex proof attach <file>` and paste its `cite:` line; a plain path may not show. Proof or demos for people: **daex-proof-artifacts**.",
    // Agents opened about two thirds of recent PRs with `gh`, and rewrote the
    // text of the rest with `gh pr edit`, which drops ADE's footer and leaves
    // cited proof as links GitHub cannot show.
    "PRs: open with `daex prs create`, rewrite text with `daex prs body`; `gh` skips proof upload and the lane link.",
    ...(options.computerUseDirectiveIncluded
      ? []
      : ["`mcp__computer_use` drives the user's real screen: use it only on request, after `daex-computer-use`; never substitute `@oai/sky` via `node_repl`."]),
    // Without this line an agent that needed Linear asked for the API key in
    // chat, where it stays in the transcript. Each command shows a card only
    // the user can answer, and the value never reaches the agent.
    "Credentials: never ask in chat. `daex secrets request` (a key), `daex integrations connect` (GitHub/Linear/Jira) and `daex mcp servers add` (MCP) show the user a card. Read only requested `daex secrets`; never print them or `.env` files.",
    adeOtherSystemGuidance(),
    // One default per scenario: same chat and lane, subagents for other
    // models, and one wake per thing waited on, so an agent never polls.
    // `ade drafts` and `ade settings find` stay named here: without them the
    // 2026-11-16 discovery bench lost both features.
    `Stay in this chat and lane unless asked.${options.subagentRouteStated ? "" : " Another model works as your subagent (`daex new chat --mode chat --provider <p> --model <id>`)."} Subagents report back; to wait on a PR use \`daex prs watch\`, on a terminal \`daex terminal watch\`, else \`daex chat scheduled-work create\`. \`daex drafts\` sends a message as the user. DAEX settings: \`daex settings find <words>\`. Stop processes you start; \`daex help <command>\` shows usage.`,
    ADE_SESSION_STATUS_PROTOCOL_GUIDANCE,
  ].join("\n");
}
