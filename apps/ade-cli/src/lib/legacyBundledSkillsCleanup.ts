import fs from "node:fs";
import path from "node:path";
import { cleanupLegacyAdeSkills } from "../../../desktop/src/main/services/skills/legacySkillCleanupService";
import { isEmbeddedAdeRuntime } from "../../../desktop/src/main/services/shared/processExecution";
import { installedDesktopAppNativeDirs } from "../../../desktop/src/main/services/native/nativeHelperPaths";

function pathExistsDirectory(dir: string | null | undefined): boolean {
  if (!dir) return false;
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function canonicalDirectoryWithin(root: string | null, boundary: string | null): string | null {
  if (!root || !boundary) return null;
  try {
    const canonicalRoot = fs.realpathSync(root);
    const canonicalBoundary = fs.realpathSync(boundary);
    if (!fs.statSync(canonicalRoot).isDirectory()) return null;
    const relative = path.relative(canonicalBoundary, canonicalRoot);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return null;
    return canonicalRoot;
  } catch {
    return null;
  }
}

/**
 * The skills of a standalone `ade` (Node SEA), which has no `ade-cli` folder:
 * its runtime archive's copy first (`<ADE_RUNTIME_ROOT>/agent-skills`, the
 * brain's own version), then the copy SSH bootstrap uploads beside
 * `<home>/bin/ade` (`<home>/agent-skills`), then the installed ADE app's.
 * Each is accepted only inside its own folder, as the packaged root is.
 */
function standaloneAgentSkillsRoot(canonicalCliEntry: string): string | null {
  const runtimeRoots = [
    process.env.ADE_RESOLVED_RUNTIME_ROOT?.trim(),
    process.env.ADE_RUNTIME_ROOT?.trim(),
  ].filter((root): root is string => Boolean(root));
  for (const root of runtimeRoots) {
    const found = canonicalDirectoryWithin(path.join(root, "agent-skills"), root);
    if (found) return found;
  }
  const binDir = path.dirname(canonicalCliEntry);
  if (path.basename(binDir).toLowerCase() === "bin") {
    const home = path.dirname(binDir);
    const found = canonicalDirectoryWithin(path.join(home, "agent-skills"), home);
    if (found) return found;
  }
  for (const nativeDir of installedDesktopAppNativeDirs()) {
    const resources = path.dirname(nativeDir);
    const found = canonicalDirectoryWithin(path.join(resources, "agent-skills"), resources);
    if (found) return found;
  }
  return null;
}

function trustedAgentSkillsRootForCliEntry(
  cliEntry: string | null,
  resourcesPath: string | null,
): string | null {
  const packagedRoot = canonicalDirectoryWithin(
    resourcesPath ? path.join(resourcesPath, "agent-skills") : null,
    resourcesPath,
  );
  if (packagedRoot) return packagedRoot;
  if (!cliEntry) return null;

  let canonicalCliEntry: string;
  try {
    canonicalCliEntry = fs.realpathSync(cliEntry);
    if (!fs.statSync(canonicalCliEntry).isFile()) return null;
  } catch {
    return null;
  }

  let current = path.dirname(canonicalCliEntry);
  for (let depth = 0; depth < 8; depth += 1) {
    if (path.basename(current) === "ade-cli") {
      const parent = path.dirname(current);
      if (path.basename(parent) === "apps") {
        const repoRoot = path.dirname(parent);
        return canonicalDirectoryWithin(
          path.join(repoRoot, "apps", "desktop", "resources", "agent-skills"),
          repoRoot,
        );
      }
      return canonicalDirectoryWithin(path.join(parent, "agent-skills"), parent);
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return standaloneAgentSkillsRoot(canonicalCliEntry);
}

export function resolveCurrentAdeCliEntry(): string | null {
  // A Node SEA (the standalone `ade`, `ade.exe`) has no script beside it: its
  // banner rewrites argv[1] to the bare word "cli.cjs". The executable itself
  // is the CLI, and every chat of a brain it serves needs it as ADE_CLI_PATH
  // for `ade` on PATH and the ADE skills.
  if (isEmbeddedAdeRuntime()) return process.execPath;
  const fromArgv = typeof process.argv[1] === "string" ? process.argv[1].trim() : "";
  const fromEnv = process.env.ADE_CLI_PATH?.trim();
  const fromEnvBin = process.env.ADE_CLI_BIN_DIR?.trim()
    ? path.join(process.env.ADE_CLI_BIN_DIR.trim(), process.platform === "win32" ? "ade.cmd" : "ade")
    : "";
  const candidates = [
    fromArgv ? path.resolve(fromArgv) : "",
    fromEnv ? path.resolve(fromEnv) : "",
    fromEnvBin ? path.resolve(fromEnvBin) : "",
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // Ignore stale or unreadable candidates.
    }
  }
  return null;
}

export function inferAgentSkillsRootForCliEntry(
  cliEntry: string | null,
  options: { resourcesPath?: string | null; cwd?: string | null } = {},
): { catalogRoot: string | null; bundledRoot: string | null } {
  const resourcesPath = options.resourcesPath
    ?? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
    ?? null;
  const bundledRoot = trustedAgentSkillsRootForCliEntry(cliEntry, resourcesPath);
  if (bundledRoot) return { catalogRoot: bundledRoot, bundledRoot };

  const cwd = options.cwd ?? process.cwd();
  const cwdRoot = cwd
    ? path.resolve(cwd, "apps", "desktop", "resources", "agent-skills")
    : null;
  return {
    catalogRoot: pathExistsDirectory(cwdRoot) ? cwdRoot : null,
    bundledRoot: null,
  };
}

let legacyAdeSkillsCleanedForCli = false;

/**
 * Remove legacy ADE-managed user-global copies when they are provably unchanged.
 * Session-scoped discovery now uses ADE_AGENT_SKILLS_DIRS instead.
 *
 * Kept out of `bootstrap.ts` so `daex serve` and agent-launch CLI commands do
 * not synchronously evaluate the full project runtime graph (`agentChatService`,
 * `ptyService`, `zod`, etc.) before opening the socket or forwarding an RPC.
 */
export function cleanupLegacyBundledAdeSkillsForCli(): void {
  if (legacyAdeSkillsCleanedForCli) return;
  if (process.env.ADE_DISABLE_SKILL_CLEANUP === "1" || process.env.VITEST) return;
  legacyAdeSkillsCleanedForCli = true;
  try {
    const { bundledRoot } = inferAgentSkillsRootForCliEntry(resolveCurrentAdeCliEntry());
    if (bundledRoot) cleanupLegacyAdeSkills({ bundledRoot });
  } catch {
    /* best-effort: legacy cleanup must never break agent launch */
  }
}
