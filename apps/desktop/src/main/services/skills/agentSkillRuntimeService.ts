import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  ADE_AGENT_SKILLS_DIRS_ENV,
  ADE_BUNDLED_AGENT_SKILLS_DIR_ENV,
  adeWithheldAgentSkills,
  getAdeAgentSkillRootsForPrompt,
  joinAdeAgentSkillRoots,
  setAgentSkillRootFilter,
  splitAdeAgentSkillRoots,
  withLegacyAgentSkillNames,
} from "../../../shared/agentSkillRoots";
import { adeHomeDir } from "./cursorAgentSkillShim";
import { installedMarketplaceSkillRoots, marketplaceInstallRoot } from "../../../../../ade-cli/src/services/marketplace/marketplaceInstall";
import { isRemoteMcpInvocation } from "../../../../../ade-cli/src/services/skills/agentSkillCatalogService";

export type RuntimeAgentSkill = {
  name?: string;
  description?: string;
};

export type CodexSkillsListResponse = {
  skills?: RuntimeAgentSkill[];
  data?: Array<{ cwd?: string; skills?: RuntimeAgentSkill[] }>;
};

export function agentSkillRootExists(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

export function existingAgentSkillRoots(env: NodeJS.ProcessEnv): string[] {
  return splitAdeAgentSkillRoots(env[ADE_AGENT_SKILLS_DIRS_ENV]).filter(agentSkillRootExists);
}

export function marketplaceAgentSkillRoots(cwd: string | null | undefined, env = process.env): string[] {
  if (!cwd || isRemoteMcpInvocation(env)) return [];
  try {
    return installedMarketplaceSkillRoots(marketplaceInstallRoot(env), cwd).filter(agentSkillRootExists);
  } catch (error) {
    console.warn("[skills] marketplace library could not be read", error instanceof Error ? error.message : String(error));
    return [];
  }
}

export function withMarketplaceAgentSkillsEnv(env: NodeJS.ProcessEnv, cwd: string): NodeJS.ProcessEnv {
  const roots = marketplaceAgentSkillRoots(cwd, env);
  if (!roots.length) return env;
  const base = splitAdeAgentSkillRoots(env[ADE_AGENT_SKILLS_DIRS_ENV]);
  return { ...env, [ADE_AGENT_SKILLS_DIRS_ENV]: joinAdeAgentSkillRoots([...new Set([...base, ...roots])]) };
}

/**
 * The prompt- and env-facing bundled skill roots, filtered against the disk.
 *
 * Every Node-side caller uses this instead of the shared helper. The shared
 * helper cannot stat, because the renderer bundles it, so a caller that skips
 * this wrapper advertises roots that may not exist.
 */
export function adePromptAgentSkillRoots(options: {
  env?: NodeJS.ProcessEnv;
  resourcesPath?: string | null;
  cwd?: string | null;
  /** The env builder: the variable keeps every root, and each launch filters what it passes on. */
  includeWithheld?: boolean;
} = {}): string[] {
  return getAdeAgentSkillRootsForPrompt({ ...options, exists: agentSkillRootExists });
}

/**
 * `<adeHome>/agent-skill-shims/filtered`: the filtered mirrors' parent.
 *
 * Under the user's ADE home, never the shared temp dir: a mirror is loaded as
 * a Claude plugin (hooks included), so a predictable path another local user
 * could pre-create would hand them code execution in every chat.
 */
export function filteredAgentSkillMirrorParent(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(adeHomeDir(env), "agent-skill-shims", "filtered");
}

/**
 * Creates `dir` owner-only, or proves an existing one is a real directory this
 * user owns, and tightens it to 0700. Throws otherwise. Windows has no POSIX
 * owner or mode here; the ADE home under the user profile is already private.
 */
function ensurePrivateMirrorParent(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`Skill mirror parent is not a directory: ${dir}`);
  }
  if (process.platform === "win32") return;
  if (typeof process.getuid === "function" && stat.uid !== process.getuid()) {
    throw new Error(`Skill mirror parent is owned by another user: ${dir}`);
  }
  if ((stat.mode & 0o077) !== 0) fs.chmodSync(dir, 0o700);
}

/** Mirror path per (canonical root, withheld set), so one process copies a root once. */
const filteredSkillRootMirrors = new Map<string, string>();

/**
 * The same skill roots with some skills withheld.
 *
 * A skill root is a directory of `<name>/SKILL.md` folders, and every provider
 * discovers whole roots — none of them takes a per-skill deny list. So a root
 * that holds a withheld skill is replaced by a private mirror that holds
 * everything else, `.claude-plugin/plugin.json` included, so the mirror is
 * still a valid Claude plugin. A root with nothing to withhold is returned as
 * is. The mirror is rebuilt once per process (the bundled catalog changes only
 * with ADE itself) and lives under the user's ADE home (owner-only), outside
 * any chat's cwd.
 *
 * A root that cannot be read or copied is returned unfiltered rather than
 * dropped: an extra skill the agent may not need costs less than no skills.
 */
export function withoutAgentSkills(
  roots: readonly string[],
  withheld: readonly string[],
  mirrorParent: string = filteredAgentSkillMirrorParent(),
): string[] {
  if (!withheld.length) return [...roots];
  // Both names of each bundled skill (`daex-cloud`, `ade-cloud`): a root from
  // an older build still carries the old folder, and a caller may name either.
  const withheldSet = new Set(withLegacyAgentSkillNames(withheld));
  const withheldKey = [...withheldSet].sort().join(",");
  return roots.map((root) => {
    let staging: string | null = null;
    let target: { key: string; mirror: string } | null = null;
    try {
      const entries = fs.readdirSync(root, { withFileTypes: true });
      if (!entries.some((entry) => withheldSet.has(entry.name))) return root;
      const canonical = fs.realpathSync(root);
      const key = `${canonical}\0${withheldKey}`;
      const cached = filteredSkillRootMirrors.get(key);
      if (cached && agentSkillRootExists(cached)) return cached;
      const mirror = path.join(mirrorParent, createHash("sha256").update(key).digest("hex").slice(0, 16));
      target = { key, mirror };
      staging = `${mirror}.${process.pid}.${Date.now()}.tmp`;
      ensurePrivateMirrorParent(mirrorParent);
      fs.cpSync(canonical, staging, {
        recursive: true,
        filter: (source) => !withheldSet.has(path.relative(canonical, source).split(path.sep)[0] ?? ""),
      });
      fs.rmSync(mirror, { recursive: true, force: true });
      fs.renameSync(staging, mirror);
      staging = null;
      filteredSkillRootMirrors.set(key, mirror);
      return mirror;
    } catch (error) {
      // Most candidate roots don't exist, or are a file: a checkout without
      // symlinks (Windows) writes a repo's `.claude/skills` link as one. Only a
      // real copy failure is worth a line.
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (target || (code !== "ENOENT" && code !== "ENOTDIR")) {
        console.warn("[skills] filtered skill mirror failed", error instanceof Error ? error.message : String(error));
      }
      if (staging) {
        try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* best effort */ }
      }
      // A mirror held open (Windows) or rebuilt by another ADE process is still a good one.
      const usable = target && agentSkillRootExists(target.mirror) ? target.mirror : root;
      // Remembered either way: copying again on every prompt can't help.
      if (target) filteredSkillRootMirrors.set(target.key, usable);
      return usable;
    }
  });
}

/**
 * An agent environment whose skill-root variables name {@link withoutAgentSkills}
 * mirrors, so every launch path that reads them (Claude's plugin root, Codex,
 * Cursor, OpenCode, Qwen, Pi, `ade skill list`) sees the same reduced catalog.
 */
export function withoutAgentSkillsEnv(
  env: NodeJS.ProcessEnv,
  withheld: readonly string[],
): NodeJS.ProcessEnv {
  const roots = splitAdeAgentSkillRoots(env[ADE_AGENT_SKILLS_DIRS_ENV]);
  const bundled = env[ADE_BUNDLED_AGENT_SKILLS_DIR_ENV]?.trim();
  if (!roots.length && !bundled) return env;
  const next: NodeJS.ProcessEnv = { ...env };
  if (roots.length) next[ADE_AGENT_SKILLS_DIRS_ENV] = joinAdeAgentSkillRoots(withoutAgentSkills(roots, withheld));
  if (bundled) next[ADE_BUNDLED_AGENT_SKILLS_DIR_ENV] = withoutAgentSkills([bundled], withheld)[0];
  return next;
}

/**
 * The roots minus the skills held back from every agent right now (`daex-cloud`
 * for an account not on the access list). Installed here because the shared
 * root helpers are bundled into the renderer and cannot touch the disk.
 */
setAgentSkillRootFilter((roots) => withoutAgentSkills(roots, adeWithheldAgentSkills()));

/** {@link withoutAgentSkillsEnv} for the skills no agent may see right now. */
export function withoutWithheldAgentSkillsEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return withoutAgentSkillsEnv(env, adeWithheldAgentSkills());
}

export function claudeAgentSkillPluginRoots(env: NodeJS.ProcessEnv): string[] {
  const trustedRoot = env[ADE_BUNDLED_AGENT_SKILLS_DIR_ENV]?.trim();
  if (!trustedRoot) return [];

  try {
    const canonicalTrustedRoot = fs.realpathSync(trustedRoot);
    if (!fs.statSync(canonicalTrustedRoot).isDirectory()) return [];
    if (!fs.statSync(path.join(canonicalTrustedRoot, ".claude-plugin", "plugin.json")).isFile()) {
      return [];
    }

    const isCatalogRoot = existingAgentSkillRoots(env).some((root) => {
      try {
        return fs.realpathSync(root) === canonicalTrustedRoot;
      } catch {
        return false;
      }
    });
    return isCatalogRoot ? [canonicalTrustedRoot] : [];
  } catch {
    return [];
  }
}

export function codexSkillsListParams(cwd: string, extraUserRoots: readonly string[]) {
  return {
    cwds: [cwd],
    forceReload: true,
    ...(extraUserRoots.length
      ? { perCwdExtraUserRoots: [{ cwd, extraUserRoots }] }
      : {}),
  };
}

export function codexSkillsForCwd(
  response: CodexSkillsListResponse,
  cwd: string,
): RuntimeAgentSkill[] {
  if (!Array.isArray(response.data)) {
    return Array.isArray(response.skills) ? response.skills : [];
  }
  const matchingEntry = response.data.find((entry) => entry.cwd === cwd);
  const legacySingleEntry = response.data.length === 1 && response.data[0]?.cwd == null
    ? response.data[0]
    : undefined;
  const skills = matchingEntry?.skills ?? legacySingleEntry?.skills;
  return Array.isArray(skills) ? skills : [];
}

/**
 * Poll a Codex skill count until it reaches `expected` or `deadlineMs` passes.
 * Each `list` call gets the time left as its timeout, so the deadline bounds
 * the whole wait. `seen` is the last count read (null when none was read).
 */
export async function waitForCodexSkillCount(args: {
  list: (timeoutMs: number) => Promise<number>;
  expected: number;
  deadlineMs: number;
  pollMs: number;
}): Promise<{ settled: boolean; seen: number | null }> {
  const deadline = Date.now() + args.deadlineMs;
  let seen: number | null = null;
  while (true) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { settled: false, seen };
    seen = await args.list(remaining);
    if (seen >= args.expected) return { settled: true, seen };
    const remainingAfterList = deadline - Date.now();
    if (remainingAfterList <= 0) return { settled: false, seen };
    await new Promise((resolve) => setTimeout(resolve, Math.min(args.pollMs, remainingAfterList)));
  }
}

export function agentSkillSlashCommands(
  skills: readonly RuntimeAgentSkill[],
): Array<{ name: string; description: string }> {
  return skills
    .filter((skill): skill is { name: string; description?: string } =>
      typeof skill?.name === "string" && skill.name.length > 0
    )
    .map((skill) => ({
      name: skill.name.startsWith("/") ? skill.name : `/${skill.name}`,
      description: skill.description ?? "",
    }));
}
