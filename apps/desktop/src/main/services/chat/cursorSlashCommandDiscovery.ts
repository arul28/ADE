import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getAgentSkillRootCandidates } from "../../../shared/agentSkillRoots";
import { marketplaceAgentSkillRoots } from "../skills/agentSkillRuntimeService";
import {
  ancestorConfigRoots,
  discoverMarkdownAgentFiles,
  discoverMarkdownAgentFilesAsync,
  discoverMarkdownCommandFiles,
  discoverMarkdownCommandFilesAsync,
  discoverSkillCommands,
  discoverSkillCommandsAsync,
  parseSlashCommandInput,
  resolveMarkdownCommandFile,
  resolveMarkdownSlashCommandFromFile,
  slashCommandKey,
  slashCommandNameOrder,
} from "./markdownSlashCommandDiscovery";

export type DiscoveredCursorSlashCommand = {
  name: string;
  description: string;
  argumentHint?: string;
  source: "command" | "skill" | "subagent";
  filePath?: string;
  /** False when the skill declares `disable-model-invocation`; see the base type. */
  modelInvocable: boolean;
};

export type ResolvedCursorSlashCommandInvocation = {
  name: string;
  promptText: string;
  argumentsText: string;
};

// Built-in Cursor subagents and skills are listed for autocomplete but are
// handled natively by the Cursor SDK at send time. Only `.cursor/commands`
// markdown files are expanded into prompt text before dispatch.
const CURSOR_BUILT_IN_SUBAGENT_COMMANDS: DiscoveredCursorSlashCommand[] = [
  {
    name: "/explore",
    description: "Use Cursor's built-in codebase exploration subagent.",
    source: "subagent",
    modelInvocable: true,
  },
  {
    name: "/bash",
    description: "Use Cursor's built-in shell command subagent.",
    source: "subagent",
    modelInvocable: true,
  },
  {
    name: "/browser",
    description: "Use Cursor's built-in browser automation subagent.",
    source: "subagent",
    modelInvocable: true,
  },
];
const moduleDir =
  typeof __dirname === "string"
    ? __dirname
    : path.dirname(fileURLToPath(import.meta.url));

function cursorRootsByPrecedence(cwd: string): string[] {
  return ancestorConfigRoots(cwd, ".cursor");
}

function cursorSkillRootsByPrecedence(cwd: string, includeMarketplace: boolean): string[] {
  const roots: string[] = [];
  const seen = new Set<string>();
  for (const root of [...getAgentSkillRootCandidates({
    cwd,
    dirname: moduleDir,
    home: os.homedir(),
    includeDeepSourceFallbacks: true,
  }), ...(includeMarketplace ? marketplaceAgentSkillRoots(cwd) : [])]) {
    const resolved = path.resolve(root);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    roots.push(resolved);
  }
  return roots;
}

function sourceRank(source: DiscoveredCursorSlashCommand["source"]): number {
  switch (source) {
    case "command": return 0;
    case "subagent": return 1;
    case "skill": return 2;
  }
}

/**
 * Keeps the first entry per name, in the order the walk found them, then sorts.
 * The order of `found` decides which source wins a name, so both walks must
 * push in the same sequence.
 */
function finishCursorSlashCommands(found: readonly DiscoveredCursorSlashCommand[]): DiscoveredCursorSlashCommand[] {
  const byName = new Map<string, DiscoveredCursorSlashCommand>();
  for (const command of found) {
    const key = slashCommandKey(command.name);
    if (!byName.has(key)) byName.set(key, command);
  }

  return [...byName.values()].sort((a, b) => {
    const rankDiff = sourceRank(a.source) - sourceRank(b.source);
    if (rankDiff !== 0) return rankDiff;
    return slashCommandNameOrder.compare(a.name, b.name);
  });
}

export function discoverCursorSlashCommands(cwd: string, includeMarketplace = true): DiscoveredCursorSlashCommand[] {
  const found: DiscoveredCursorSlashCommand[] = [];
  for (const root of cursorRootsByPrecedence(cwd)) {
    for (const command of discoverMarkdownCommandFiles(path.join(root, "commands"))) {
      found.push({ ...command, source: "command" });
    }
    for (const command of discoverMarkdownAgentFiles(path.join(root, "agents"))) {
      found.push({ ...command, source: "subagent" });
    }
  }
  found.push(...CURSOR_BUILT_IN_SUBAGENT_COMMANDS);
  for (const root of cursorSkillRootsByPrecedence(cwd, includeMarketplace)) {
    for (const command of discoverSkillCommands(root)) {
      found.push({ ...command, source: "skill" });
    }
  }
  return finishCursorSlashCommands(found);
}

/** The async twin of `discoverCursorSlashCommands`, for the chat-switch RPC: same list, yielding between files. */
export async function discoverCursorSlashCommandsAsync(cwd: string, includeMarketplace = true): Promise<DiscoveredCursorSlashCommand[]> {
  const found: DiscoveredCursorSlashCommand[] = [];
  for (const root of cursorRootsByPrecedence(cwd)) {
    for (const command of await discoverMarkdownCommandFilesAsync(path.join(root, "commands"))) {
      found.push({ ...command, source: "command" });
    }
    for (const command of await discoverMarkdownAgentFilesAsync(path.join(root, "agents"))) {
      found.push({ ...command, source: "subagent" });
    }
  }
  found.push(...CURSOR_BUILT_IN_SUBAGENT_COMMANDS);
  for (const root of cursorSkillRootsByPrecedence(cwd, includeMarketplace)) {
    for (const command of await discoverSkillCommandsAsync(root)) {
      found.push({ ...command, source: "skill" });
    }
  }
  return finishCursorSlashCommands(found);
}

export function resolveCursorSlashCommandInvocation(
  cwd: string,
  input: string,
): ResolvedCursorSlashCommandInvocation | null {
  const parsed = parseSlashCommandInput(input);
  if (!parsed) return null;
  const { name, argumentsText } = parsed;

  let resolvedFile: string | null = null;
  for (const root of cursorRootsByPrecedence(cwd)) {
    resolvedFile = resolveMarkdownCommandFile(path.join(root, "commands"), name, {
      uniqueBasenameFallback: false,
    });
    if (resolvedFile) break;
  }
  if (!resolvedFile) return null;

  return resolveMarkdownSlashCommandFromFile(resolvedFile, name, argumentsText);
}
