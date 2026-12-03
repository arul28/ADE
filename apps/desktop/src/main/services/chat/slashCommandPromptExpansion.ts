import type { AgentChatProvider } from "../../../shared/types";
import { BUNDLED_AGENT_SKILL_PLUGIN, bundledAgentSkillNamed } from "../../../shared/agentSkillRoots";
import { resolveClaudeSlashCommandInvocation } from "./claudeSlashCommandDiscovery";
import { resolveCodexSlashCommandInvocation } from "./codexSlashCommandDiscovery";
import { resolveCursorSlashCommandInvocation } from "./cursorSlashCommandDiscovery";
import { resolveOpenCodeSlashCommandInvocation } from "./opencodeSlashCommandDiscovery";

export type SlashCommandExpansionContext = {
  provider: AgentChatProvider;
  cwd: string;
  trimmedInput: string;
  slashCommand: string | null;
  /**
   * Slash-command keys (`/name`, lower case) the chat's own harness runs: its
   * built-ins plus whatever its live runtime advertised. ADE leaves these
   * alone so the harness can run them; every other name is ADE's to expand.
   */
  harnessCommandNames: ReadonlySet<string>;
  /**
   * The chat's environment, carrying its provider-account `CODEX_HOME`. Absent
   * means the process environment, which is the machine's default account.
   */
  env?: NodeJS.ProcessEnv;
  includeMarketplace?: boolean;
};

/**
 * The prompt ADE sends in place of a leading `/<name> <args>`, or null when
 * ADE has no file for that name.
 *
 * ADE's project commands and skills (`.claude/commands`, `.claude/skills`,
 * `.agents/skills`, `.ade/skills`, user and bundled skill roots) are expanded
 * the same way for every provider. A harness that does not know them would
 * otherwise get the literal `/ship` — OpenCode answers that with "Command not
 * found" and fails the turn. Codex prompt files and Cursor command files are
 * the two harness-specific roots ADE also expands.
 */
/**
 * A leading bundled-skill command (`/daex-browser go`, any old or plugin
 * spelling) in the form the chat's own harness runs it, when the harness
 * loaded that skill natively: the menu keeps one row per skill
 * (`dedupeBundledAgentSkillRows`), so the row a person picks can be spelled
 * otherwise than the harness lists it. Claude and Grok list the plugin form
 * (`/daex:daex-browser`); Pi runs any loaded skill as `/skill:<name>`, which
 * it does not list. Null when the text is not a bundled skill, is already the
 * harness's own spelling, or the harness has no such skill; ADE's text
 * expansion is the fallback then.
 */
export function nativeBundledSkillInvocation(args: {
  provider: AgentChatProvider;
  trimmedInput: string;
  harnessCommandNames: ReadonlySet<string>;
}): string | null {
  const match = /^\/([^\s]+)([\s\S]*)$/.exec(args.trimmedInput.trim());
  if (!match) return null;
  const skill = bundledAgentSkillNamed(match[1]!);
  if (!skill) return null;
  const typed = `/${match[1]!.toLowerCase()}`;
  const rest = match[2] ?? "";
  for (const form of [`/${skill}`, `/${BUNDLED_AGENT_SKILL_PLUGIN}:${skill}`]) {
    if (!args.harnessCommandNames.has(form)) continue;
    return form === typed ? null : `${form}${rest}`;
  }
  // Pi chat loads every bundled root as its own skill paths (`noSkills` +
  // `additionalSkillPaths`), and its `prompt()` expands `/skill:<name>`.
  if (args.provider === "pi") return `/skill:${skill}${rest}`;
  return null;
}

export function resolveProviderSlashCommandPrompt(
  context: SlashCommandExpansionContext,
): string | null {
  if (context.slashCommand == null) return null;
  if (context.harnessCommandNames.has(context.slashCommand)) return null;
  const native = nativeBundledSkillInvocation({
    provider: context.provider,
    trimmedInput: context.trimmedInput,
    harnessCommandNames: context.harnessCommandNames,
  });
  if (native) return native;

  const adePrompt = (): string | null =>
    resolveClaudeSlashCommandInvocation(context.cwd, context.trimmedInput, context.includeMarketplace)?.promptText ?? null;

  switch (context.provider) {
    case "codex":
      return adePrompt()
        ?? resolveCodexSlashCommandInvocation(context.cwd, context.trimmedInput, context.env)?.promptText
        ?? null;
    case "cursor":
      return resolveCursorSlashCommandInvocation(context.cwd, context.trimmedInput)?.promptText
        ?? adePrompt();
    case "opencode":
      // OpenCode's own `.opencode` command and skill files, before OpenCode
      // has listed them (a first turn) or where the text reaches the model as
      // text (a steer). A command or skill it lists goes natively instead.
      return resolveOpenCodeSlashCommandInvocation(context.cwd, context.trimmedInput, { env: context.env })?.promptText
        ?? adePrompt();
    default:
      return adePrompt();
  }
}
