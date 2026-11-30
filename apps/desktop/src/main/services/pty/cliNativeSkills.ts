import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathKey } from "../shared/pathCompare";
import { existingAgentSkillRoots } from "../skills/agentSkillRuntimeService";
import { cursorAgentSkillShimRoot, prepareCursorAgentSkillShim } from "../skills/cursorAgentSkillShim";
import {
  ensureQwenAdeSkillDefaultsFile,
  QWEN_SYSTEM_DEFAULTS_PATH_ENV,
} from "../chat/acpHost/acpDialects/qwenSkillDefaults";

/**
 * DAEX's bundled skills in a lane's CLI terminal, through each CLI's own skill
 * loading, so `/daex-browser` and the agent's own skill matching find them the
 * way they find the person's skills. The text pointer (`ADE_AGENT_SKILLS_DIRS`
 * and the guidance line) stays as the fallback for every CLI this leaves out.
 *
 * The roots are the launch env's `ADE_AGENT_SKILLS_DIRS` on the lane's own
 * machine (this brain), already filtered for withheld skills
 * (`withoutWithheldAgentSkillsEnv`), the same roots its chats get.
 *
 * Each mechanism, from the pinned CLI:
 * - Cursor 2026.11.22: `--add-dir <path>` adds a workspace root, and Cursor
 *   scans `<root>/.agents/skills` in every root, the same walk the SDK's
 *   `dirs` feed in chat. The root is the lane's shim (`cursorAgentSkillShim.ts`),
 *   shared with the lane's Cursor chats.
 * - Pi 1.7.0: `--skill <path>` (repeatable) reaches the resource loader's
 *   `additionalSkillPaths`, as chat's option does; the CLI keeps its own
 *   discovery (no `--no-skills`).
 * - Qwen 0.28.7: the system-defaults file chat writes, named by
 *   `QWEN_CODE_SYSTEM_DEFAULTS_PATH` (`skills.directories`, union merge).
 * - Copilot 1.0.117: `COPILOT_SKILLS_DIRS`, "comma-separated list of additional
 *   directories to search for skills, used together with the
 *   `skillDirectories` setting"; the person's own value is kept in front.
 * - Kimi 2.8.1: `--skills-dir <dir>` (repeatable) replaces Kimi's own user and
 *   project discovery, so the launch passes those folders too, as Kimi finds
 *   them (`skillRoots.ts` in its bundle): `<git root>/.kimi-code/skills`,
 *   `<git root>/.agents/skills`, `<KIMI_CODE_HOME or ~/.kimi-code>/skills`,
 *   `~/.agents/skills`, then DAEX's. Kimi's `extra_skill_dirs`, plugins and
 *   built-ins load either way. Its `--add-dir` would keep Kimi's discovery
 *   but load nothing: 2.8.1 keeps an added folder for the session only
 *   (`mergeAdditionalDirs`), and its skill catalog scans the saved workspace
 *   folders (`sharedAdditionalDirs`), not those.
 * - Antigravity 1.5.20: `--add-dir <path>` (repeatable) adds a workspace
 *   folder, and agy loads `.agents/skills` from "the folder where you start
 *   `agy`, plus any folder that you add with `--add-dir`"
 *   (antigravity.google/docs/customization-discovery). The folder is the
 *   lane's shim, shared with the lane's Antigravity and Cursor chats.
 *
 * Claude gets the plugin root at the PTY boundary (`withBundledClaudePlugin`)
 * and OpenCode's terminal attaches to DAEX's server, whose config carries
 * `skills` (`openCodeTerminal.ts`). The rest have no per-run mechanism (see
 * the `skills` row of each CLI profile in `shared/providerCapabilities.ts`).
 */
export type CliNativeSkillLaunch = {
  /** Flag/value pairs to add right after the CLI's command word. */
  args: string[];
  /** Variables to set on the launch env. */
  env: Record<string, string>;
  mechanism: string;
  rootCount: number;
  delivered: boolean;
  reason?: string;
};

export type CliNativeSkillProvider = "cursor" | "pi" | "qwen" | "copilot" | "kimi" | "antigravity";

export function isCliNativeSkillProvider(provider: string | null | undefined): provider is CliNativeSkillProvider {
  return provider === "cursor" || provider === "pi" || provider === "qwen" || provider === "copilot" || provider === "kimi"
    || provider === "antigravity";
}

const COPILOT_SKILLS_DIRS_ENV = "COPILOT_SKILLS_DIRS";

function pairs(flag: string, values: readonly string[]): string[] {
  return values.flatMap((value) => [flag, value]);
}

function existingDir(candidate: string): string | null {
  try {
    return fs.statSync(candidate).isDirectory() ? fs.realpathSync(candidate) : null;
  } catch {
    return null;
  }
}

/** Kimi's `findProjectRoot`: the nearest folder at or above `cwd` with a `.git`, else `cwd`. */
function kimiProjectRoot(cwd: string): string {
  const start = path.resolve(cwd);
  let current = start;
  for (;;) {
    if (fs.existsSync(path.join(current, ".git"))) return current;
    const parent = path.dirname(current);
    if (parent === current) return start;
    current = parent;
  }
}

/** The folders Kimi itself would scan for skills in `cwd`, existing ones only, project first. */
export function kimiOwnSkillDirs(env: NodeJS.ProcessEnv, cwd: string): string[] {
  const osHome = env.USERPROFILE?.trim() || env.HOME?.trim() || os.homedir();
  const kimiHome = env.KIMI_CODE_HOME?.trim() || path.join(osHome, ".kimi-code");
  const projectRoot = kimiProjectRoot(cwd);
  const candidates = [
    path.join(projectRoot, ".kimi-code", "skills"),
    path.join(projectRoot, ".agents", "skills"),
    path.join(kimiHome, "skills"),
    path.join(osHome, ".agents", "skills"),
  ];
  const dirs: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const real = existingDir(candidate);
    if (!real || seen.has(pathKey(real))) continue;
    seen.add(pathKey(real));
    dirs.push(real);
  }
  return dirs;
}

/** `args` (the CLI's own argv) names this flag at all, as `--flag v` or `--flag=v`. */
function argsName(args: readonly string[], flag: string): boolean {
  return args.some((arg) => arg === flag || arg.startsWith(`${flag}=`));
}

/**
 * What a tracked CLI launch adds for DAEX's skills, or null for a CLI with no
 * native per-run mechanism. Never throws: a shim or file DAEX cannot write
 * leaves the launch as it was, with the reason for the log.
 */
export function cliNativeSkillLaunch(args: {
  provider: CliNativeSkillProvider;
  env: NodeJS.ProcessEnv;
  cwd: string;
  laneWorktreePath: string;
  projectRoot: string | null;
  /** The CLI's own argv as launched, to leave a person's own choice alone. */
  providerArgs: readonly string[];
}): CliNativeSkillLaunch {
  const roots = existingAgentSkillRoots(args.env);
  const none = (mechanism: string, reason: string): CliNativeSkillLaunch => ({
    args: [],
    env: {},
    mechanism,
    rootCount: roots.length,
    delivered: false,
    reason,
  });
  switch (args.provider) {
    case "cursor":
    case "antigravity": {
      const mechanism = args.provider === "cursor" ? "cursor-add-dir" : "antigravity-add-dir";
      if (!roots.length) return none(mechanism, "no_existing_roots");
      const shim = prepareCursorAgentSkillShim({
        skillRoots: roots,
        shimRoot: cursorAgentSkillShimRoot({ laneWorktreePath: args.laneWorktreePath }),
      });
      if (!shim.ok) return none(mechanism, shim.reason);
      return { args: ["--add-dir", shim.root], env: {}, mechanism, rootCount: roots.length, delivered: true };
    }
    case "pi":
      if (!roots.length) return none("pi-skill-flag", "no_existing_roots");
      return { args: pairs("--skill", roots), env: {}, mechanism: "pi-skill-flag", rootCount: roots.length, delivered: true };
    case "qwen": {
      const defaults = ensureQwenAdeSkillDefaultsFile({
        projectRoot: args.projectRoot,
        laneWorktreePath: args.laneWorktreePath,
        env: args.env,
        personalSession: false,
      });
      if (!defaults.path) return none("qwen-skill-directories", defaults.reason ?? "no_defaults_file");
      return {
        args: [],
        // The file also carries DAEX's update switch, so it is named even with no roots in it.
        env: { [QWEN_SYSTEM_DEFAULTS_PATH_ENV]: defaults.path },
        mechanism: "qwen-skill-directories",
        rootCount: defaults.roots.length,
        delivered: defaults.roots.length > 0,
        ...(defaults.reason ? { reason: defaults.reason } : {}),
      };
    }
    case "copilot": {
      // The list is comma-separated, so a root with a comma in its path cannot ride it.
      const usable = roots.filter((root) => !root.includes(","));
      if (!usable.length) return none("copilot-skills-dirs", roots.length ? "comma_in_root_path" : "no_existing_roots");
      const own = String(args.env[COPILOT_SKILLS_DIRS_ENV] ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
      const seen = new Set(own.map((entry) => pathKey(entry)));
      const added = usable.filter((root) => !seen.has(pathKey(root)));
      return {
        args: [],
        env: { [COPILOT_SKILLS_DIRS_ENV]: [...own, ...added].join(",") },
        mechanism: "copilot-skills-dirs",
        rootCount: usable.length,
        delivered: true,
      };
    }
    case "kimi": {
      if (!roots.length) return none("kimi-skills-dir", "no_existing_roots");
      // A launch that already names its own folders keeps exactly those.
      if (argsName(args.providerArgs, "--skills-dir")) return none("kimi-skills-dir", "launch_names_skills_dir");
      const own = kimiOwnSkillDirs(args.env, args.cwd);
      const seen = new Set(own.map((entry) => pathKey(entry)));
      const dirs = [...own, ...roots.filter((root) => !seen.has(pathKey(root)))];
      return { args: pairs("--skills-dir", dirs), env: {}, mechanism: "kimi-skills-dir", rootCount: roots.length, delivered: true };
    }
  }
}
