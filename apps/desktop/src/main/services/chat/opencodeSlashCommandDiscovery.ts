import os from "node:os";
import path from "node:path";
import type { AgentChatSlashCommand } from "../../../shared/types";
import { isPathInside, pathKey } from "../shared/pathCompare";
import {
  discoverMarkdownCommandFilesAsync,
  discoverSkillCommandsAsync,
  mergeSlashCommands,
  parseSlashCommandInput,
  resolveMarkdownCommandFile,
  resolveMarkdownSlashCommandFromFile,
  resolveSkillCommandFile,
  slashCommandKey,
} from "./markdownSlashCommandDiscovery";

/**
 * OpenCode's own commands and skills, for the `/` menu and for sends.
 *
 * Read from the files OpenCode itself loads, so the menu lists them before a
 * chat's OpenCode server is up (a new chat, a cold machine), and merged with
 * what a live server lists (`command.list`, `skill.list`), which adds plugin
 * commands and the skills MCP servers publish.
 *
 * Where OpenCode looks, lowest precedence first (a later root wins a name):
 * - the global config dir: `$XDG_CONFIG_HOME/opencode`, else
 *   `~/.config/opencode` (on Windows too: OpenCode uses XDG paths everywhere),
 * - `~/.opencode`,
 * - `OPENCODE_CONFIG_DIR`, when set,
 * - every `.opencode` folder from the home folder (exclusive) down to `cwd`.
 *
 * In each root, skills are `skill/<name>/SKILL.md` or `skills/<name>/SKILL.md`
 * and commands are `command/*.md` or `commands/*.md`. Nested command files
 * are named `dir/name` by OpenCode; DAEX leaves those to the live list rather
 * than guess the spelling.
 */

export type OpenCodeSlashCommandOrigin = "project" | "user";

export type DiscoveredOpenCodeSlashCommand = {
  name: string;
  description: string;
  argumentHint?: string;
  kind: "command" | "skill";
  origin: OpenCodeSlashCommandOrigin;
  filePath: string;
};

/** A command as OpenCode's `command.list` returns it. */
export type OpenCodeListedCommand = { name: string; description?: string };
/** A skill as OpenCode's `skill.list` returns it (the parts the menu uses). */
export type OpenCodeListedSkill = { id: string; name: string; description?: string; path?: string };

export type OpenCodeDiscoveryOptions = {
  env?: NodeJS.ProcessEnv;
  /** The home folder; defaults to `os.homedir()`. */
  home?: string;
};

const SKILL_DIRS = ["skill", "skills"] as const;
const COMMAND_DIRS = ["command", "commands"] as const;
const MAX_ANCESTOR_DEPTH = 25;

function envValue(env: NodeJS.ProcessEnv, name: string): string | null {
  const value = env[name];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** The user-level OpenCode config roots, lowest precedence first. */
export function openCodeUserConfigRoots(options: OpenCodeDiscoveryOptions = {}): string[] {
  const env = options.env ?? process.env;
  const home = path.resolve(options.home ?? os.homedir());
  const xdg = envValue(env, "XDG_CONFIG_HOME");
  const roots = [
    xdg ? path.join(path.resolve(xdg), "opencode") : path.join(home, ".config", "opencode"),
    path.join(home, ".opencode"),
  ];
  const custom = envValue(env, "OPENCODE_CONFIG_DIR");
  if (custom) roots.push(path.resolve(custom));
  return dedupeRoots(roots);
}

/**
 * The `.opencode` folders from the outermost ancestor down to `cwd`, stopping
 * below the home folder (whose `.opencode` is a user root).
 */
export function openCodeProjectConfigRoots(cwd: string, options: OpenCodeDiscoveryOptions = {}): string[] {
  const homeKey = pathKey(path.resolve(options.home ?? os.homedir()));
  const roots: string[] = [];
  let current = path.resolve(cwd);
  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH; depth += 1) {
    // Compared by key: on Windows `path.resolve(cwd)` and `os.homedir()` can
    // disagree on drive-letter case, and a plain compare walks past home.
    if (pathKey(current) === homeKey) break;
    roots.push(path.join(current, ".opencode"));
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return roots.reverse();
}

function dedupeRoots(roots: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const root of roots) {
    const key = pathKey(root);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(root);
  }
  return out;
}

type OpenCodeRoot = { root: string; origin: OpenCodeSlashCommandOrigin };

/** Every root OpenCode reads for `cwd`, lowest precedence first. */
function openCodeRootsByPrecedence(cwd: string, options: OpenCodeDiscoveryOptions): OpenCodeRoot[] {
  const user = openCodeUserConfigRoots(options);
  const project = openCodeProjectConfigRoots(cwd, options);
  const userKeys = new Set(user.map((root) => pathKey(root)));
  return [
    ...user.map((root) => ({ root, origin: "user" as const })),
    ...project
      .filter((root) => !userKeys.has(pathKey(root)))
      .map((root) => ({ root, origin: "project" as const })),
  ];
}

/**
 * OpenCode's commands and skills on disk for `cwd`, deduped by name (the
 * nearest root wins) and sorted. A command and a skill of the same name keep
 * the skill, as OpenCode's own menu does.
 */
export async function discoverOpenCodeSlashCommandsAsync(
  cwd: string,
  options: OpenCodeDiscoveryOptions = {},
): Promise<DiscoveredOpenCodeSlashCommand[]> {
  const commands: DiscoveredOpenCodeSlashCommand[] = [];
  const skills: DiscoveredOpenCodeSlashCommand[] = [];
  for (const { root, origin } of openCodeRootsByPrecedence(cwd, options)) {
    for (const dir of COMMAND_DIRS) {
      for (const command of await discoverMarkdownCommandFilesAsync(path.join(root, dir), { maxDepth: 0 })) {
        commands.push({
          name: command.name,
          description: command.description,
          ...(command.argumentHint ? { argumentHint: command.argumentHint } : {}),
          kind: "command",
          origin,
          filePath: command.filePath,
        });
      }
    }
    for (const dir of SKILL_DIRS) {
      for (const skill of await discoverSkillCommandsAsync(path.join(root, dir))) {
        skills.push({
          name: skill.name,
          description: skill.description,
          ...(skill.argumentHint ? { argumentHint: skill.argumentHint } : {}),
          kind: "skill",
          origin,
          filePath: skill.filePath,
        });
      }
    }
  }
  return mergeSlashCommands([commands, skills]);
}

/**
 * Where a skill OpenCode lists came from: a file in the lane is the project's,
 * a file under a `plugins` folder a plugin's, another file the user's, and a
 * skill with no file on disk (an MCP server's) the provider's.
 */
export function openCodeListedSkillOrigin(
  skillPath: string | undefined,
  laneWorktreePath: string,
): NonNullable<AgentChatSlashCommand["origin"]> {
  const filePath = skillPath?.trim() ?? "";
  if (!filePath || !path.isAbsolute(filePath)) return "provider";
  if (isPathInside(filePath, laneWorktreePath)) return "project";
  if (/[\\/]plugins?[\\/]/i.test(filePath)) return "plugin";
  return "user";
}

function slashName(name: string): string {
  const trimmed = name.trim();
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/** The menu key of an OpenCode command or skill name, with or without its `/`. */
export function openCodeCommandKey(name: string): string {
  return slashCommandKey(slashName(name));
}

/**
 * The OpenCode rows of the `/` menu: the files on disk, then what the live
 * server lists. A listed command keeps the kind, origin and argument hint of
 * its file; a listed command with no file is the provider's (a built-in or a
 * plugin's), and a `server:prompt` name is left unclassified so the menu can
 * tell an MCP prompt. A listed skill keeps its file's argument hint.
 */
export function buildOpenCodeSlashCommands(args: {
  files: readonly DiscoveredOpenCodeSlashCommand[];
  live: { commands: readonly OpenCodeListedCommand[]; skills: readonly OpenCodeListedSkill[] } | null;
  laneWorktreePath: string;
}): AgentChatSlashCommand[] {
  const fileRows: AgentChatSlashCommand[] = args.files.map((file) => ({
    name: file.name,
    description: file.description,
    ...(file.argumentHint ? { argumentHint: file.argumentHint } : {}),
    source: "sdk",
    kind: file.kind,
    origin: file.origin,
  }));
  if (!args.live) return mergeSlashCommands([fileRows]);
  const fileByKey = new Map(fileRows.map((row) => [slashCommandKey(row.name), row]));
  const commandRows: AgentChatSlashCommand[] = args.live.commands
    .filter((command) => command.name?.trim())
    .map((command) => {
      const name = slashName(command.name);
      const file = fileByKey.get(openCodeCommandKey(name));
      const description = command.description?.trim() || file?.description || `Run ${name}`;
      if (file?.kind === "command") return { ...file, name, description };
      return {
        name,
        description,
        source: "sdk" as const,
        ...(name.includes(":") ? {} : { kind: "command" as const, origin: "provider" as const }),
      };
    });
  // A command and a skill OpenCode both lists under one name: the command
  // wins, as on send (`session.command` before the prompt's `skills`) and in
  // the file expansion, so the menu files the row where the send goes.
  const commandKeys = new Set(commandRows.map((row) => openCodeCommandKey(row.name)));
  const skillRows: AgentChatSlashCommand[] = args.live.skills
    .filter((skill) => skill.name?.trim() && !commandKeys.has(openCodeCommandKey(skill.name)))
    .map((skill) => {
      const name = slashName(skill.name);
      const file = fileByKey.get(openCodeCommandKey(name));
      return {
        name,
        description: skill.description?.trim() || file?.description || "",
        ...(file?.argumentHint ? { argumentHint: file.argumentHint } : {}),
        source: "sdk" as const,
        kind: "skill" as const,
        origin: openCodeListedSkillOrigin(skill.path, args.laneWorktreePath),
      };
    });
  return mergeSlashCommands([fileRows, commandRows, skillRows]);
}

/**
 * The id of the skill OpenCode lists under `/name`, or null. A command listed
 * under the same name wins (see `buildOpenCodeSlashCommands`), so its skill
 * is never attached.
 */
export function openCodeListedSkillId(
  live: { commands: readonly OpenCodeListedCommand[]; skills: readonly OpenCodeListedSkill[] } | null | undefined,
  name: string,
): string | null {
  const key = openCodeCommandKey(name);
  if (live?.commands.some((command) => command.name?.trim() && openCodeCommandKey(command.name) === key)) return null;
  return live?.skills.find((skill) => openCodeCommandKey(skill.name) === key)?.id ?? null;
}

/**
 * The prompt for a leading `/<name> <args>` that names an OpenCode command or
 * skill file, nearest root first, or null. Used where the text reaches the
 * model as text (a steer, a queued or scheduled message, a first turn before
 * the server's list is read); an idle turn hands a command OpenCode lists to
 * `session.command` and a skill it lists to the prompt's `skills` instead.
 */
export function resolveOpenCodeSlashCommandInvocation(
  cwd: string,
  input: string,
  options: OpenCodeDiscoveryOptions = {},
): { name: string; promptText: string; argumentsText: string } | null {
  const parsed = parseSlashCommandInput(input);
  if (!parsed) return null;
  const { name, argumentsText } = parsed;
  const roots = openCodeRootsByPrecedence(cwd, options).reverse();
  for (const { root } of roots) {
    for (const dir of COMMAND_DIRS) {
      const file = resolveMarkdownCommandFile(path.join(root, dir), name, {
        maxDepth: 0,
        matchBasename: false,
        uniqueBasenameFallback: false,
      });
      if (file) return resolveMarkdownSlashCommandFromFile(file, name, argumentsText);
    }
    for (const dir of SKILL_DIRS) {
      const file = resolveSkillCommandFile(path.join(root, dir), name);
      if (file) return resolveMarkdownSlashCommandFromFile(file, name, argumentsText);
    }
  }
  return null;
}
