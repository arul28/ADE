import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveAdeLayout } from "../../../../../shared/adeLayout";
import { pathKey } from "../../../shared/pathCompare";
import { getErrorMessage } from "../../../shared/utils";
import { existingAgentSkillRoots } from "../../../skills/agentSkillRuntimeService";

/**
 * ADE's bundled agent skills, delivered to Qwen Code through Qwen's OWN
 * discovery instead of a path mentioned in prose.
 *
 * Verified against the pinned `@qwen-code/qwen-code` bundle, re-checked on
 * 0.28.7 (the chunk hashes below are from the 0.28.7 win-x64 bundle; re-check
 * them on a Qwen bump):
 *
 * - `skills.directories` is a real settings key. Its schema entry
 *   (`chunk-X6RJ4OWB.js`) reads "Additional directories to scan for skills
 *   (SKILL.md files). Entries should be absolute paths or ~-prefixed ... Each
 *   directory is scanned one level deep for subdirectories containing a
 *   SKILL.md file", with `mergeStrategy: "union"` and `requiresRestart: true`.
 *   ADE's bundled layout is already `<root>/<skill-name>/SKILL.md`.
 * - The value reaches the agent as `config.customSkillDirs`
 *   (`chunk-YDLKYQPT.js`) and is appended to the **user**-level skill base dirs
 *   in `SkillManager.getSkillsBaseDirs` (`chunk-V7WUEMC3.js`). Because the
 *   append happens after the defaults, a bundled skill can never displace a
 *   same-named skill the user already has.
 * - `getSystemDefaultsPath()` (`chunk-ERGT5BD3.js`) returns
 *   `process.env["QWEN_CODE_SYSTEM_DEFAULTS_PATH"]` when set, so ADE can supply
 *   settings WITHOUT writing the user's `~/.qwen`. The union merge means ADE's
 *   entries add to the user's `skills.directories` rather than replacing them,
 *   and the system-defaults tier is the LOWEST precedence, so nothing else ADE
 *   puts in that file could outrank a choice the user made.
 *
 * THE RULE (docs/features/agents/README.md): ADE never writes into a provider's
 * own config home, and never installs bundled skills into a user-global skill
 * directory. The one exception is folder trust: DAEX adds a lane's trust entry
 * to a CLI's own trust file (`pty/cliFolderTrust.ts`; add-only, never over a
 * "don't trust", atomic, skipped when the file does not parse), and answers
 * a trust prompt that opens anyway, and Antigravity's first-run wizard with
 * data sharing off (`LAUNCH_DIALOG_ANSWERS` in `ptyService.ts`), so no
 * question waits in a lane's terminal. Nothing else is written there.
 * `QWEN_HOME` for a normal launch resolves to the user's `~/.qwen`
 * (see `providerConfigHomes.ts`), so the file ADE writes lives under ADE's own
 * machine-local `.ade/cache`, exactly like the OpenCode instruction file.
 * The lane worktree is the user's repository — an ADE-authored JSON file in
 * their `git status` is not something a launch should do — and the system temp
 * directory is world-writable on Linux, where a stable path derived from public
 * inputs can be pre-created as a symlink and turn an ADE launch into a write
 * through that link.
 */

/** Qwen reads its system-defaults settings file from this path when set. */
export const QWEN_SYSTEM_DEFAULTS_PATH_ENV = "QWEN_CODE_SYSTEM_DEFAULTS_PATH";

/** Qwen's system *settings* override; its directory is where defaults default to. */
export const QWEN_SYSTEM_SETTINGS_PATH_ENV = "QWEN_CODE_SYSTEM_SETTINGS_PATH";

const DEFAULTS_DIR_NAME = "qwen-skill-defaults";

export type QwenSkillDefaultsResult = {
  /** The file ADE wrote, or null when none could be written. */
  path: string | null;
  /** The skill roots that reached the file. Empty when no skills were delivered. */
  roots: string[];
  /** Why no skills were delivered. Absent when they were. */
  reason?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Stable per-lane path, hashed rather than slugified.
 *
 * Worktree paths routinely contain characters that are legal in a path but
 * awkward in a filename. Keyed per lane so two lanes launching at once cannot
 * interleave writes to one file. `pathKey` supplies the hash input so the same
 * directory spelled with different case on Windows or macOS keys to one file
 * rather than two.
 */
export function qwenAdeSkillDefaultsPath(args: {
  projectRoot: string;
  laneWorktreePath: string;
}): string {
  const key = createHash("sha256")
    .update(pathKey(path.resolve(args.laneWorktreePath)))
    .digest("hex")
    .slice(0, 16);
  return path.join(
    resolveAdeLayout(path.resolve(args.projectRoot)).cacheDir,
    DEFAULTS_DIR_NAME,
    `ade-${key}.json`,
  );
}

/**
 * Where Qwen would have looked for system defaults had ADE not redirected it.
 *
 * Mirrors `getSystemDefaultsPath()` in the pinned Qwen bundle. ADE reads that file
 * and layers on top of it, because pointing the env var at an ADE file would
 * otherwise silently hide an administrator-installed one.
 */
export function qwenNativeSystemDefaultsPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = os.platform(),
): string {
  const override = env[QWEN_SYSTEM_DEFAULTS_PATH_ENV]?.trim();
  if (override) return override;
  const settingsOverride = env[QWEN_SYSTEM_SETTINGS_PATH_ENV]?.trim();
  if (settingsOverride) return path.join(path.dirname(settingsOverride), "system-defaults.json");
  if (platform === "darwin") {
    return path.join("/Library", "Application Support", "QwenCode", "system-defaults.json");
  }
  if (platform === "win32") {
    // Resolve ProgramData instead of hardcoding `C:\ProgramData`: an
    // administrator can relocate it to another volume, and a wrong base path
    // would silently drop the machine's own defaults tier.
    const programData = env.ProgramData?.trim() || env.PROGRAMDATA?.trim() || "C:\\ProgramData";
    return path.join(programData, "qwen-code", "system-defaults.json");
  }
  return path.join("/etc", "qwen-code", "system-defaults.json");
}

type BaseRead =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; reason: string };

/**
 * Read the machine's own system-defaults file for layering.
 *
 * Only a MISSING file is an empty base. A file that exists but cannot be read
 * or parsed is a real machine configuration, and pointing Qwen at ADE's
 * replacement would silently hide it — so that is a delivery failure, not an
 * empty base.
 */
function readJsonObject(file: string): BaseRead {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return { ok: true, value: {} };
    return { ok: false, reason: getErrorMessage(error) };
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) {
      return { ok: false, reason: "native defaults file is not a JSON object" };
    }
    return { ok: true, value: parsed };
  } catch (error) {
    return { ok: false, reason: getErrorMessage(error) };
  }
}

/**
 * The settings object ADE writes.
 *
 * `base` is whatever Qwen's own system-defaults file held, so redirecting the
 * env var adds ADE's roots instead of erasing an existing system tier. It
 * always turns Qwen's self-update off (`general.enableAutoUpdate`): ADE runs
 * its own pinned Qwen bundle, which would otherwise replace itself in place.
 * This tier is the lowest, so a user who turned updates on in their own
 * settings still wins there; `QWEN_CODE_SKIP_UPDATE_CHECK_ONCE` on every
 * launch (pinnedToolSpawnEnv.ts) covers that case.
 */
export function buildQwenAdeSkillDefaults(args: {
  roots: readonly string[];
  base?: Record<string, unknown>;
}): Record<string, unknown> {
  const base = args.base ?? {};
  const baseSkills = isRecord(base.skills) ? base.skills : {};
  const baseDirs = Array.isArray(baseSkills.directories)
    ? baseSkills.directories.filter((entry): entry is string => typeof entry === "string")
    : [];
  const directories: string[] = [];
  const seen = new Set<string>();
  for (const entry of [...baseDirs, ...args.roots]) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const key = pathKey(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    directories.push(trimmed);
  }
  const baseGeneral = isRecord(base.general) ? base.general : {};
  return {
    ...base,
    general: { ...baseGeneral, enableAutoUpdate: false },
    ...(directories.length ? { skills: { ...baseSkills, directories } } : {}),
  };
}

/**
 * Write the ADE-owned system-defaults file for a Qwen launch, and report what
 * happened so the caller can log one delivery line.
 *
 * Every launch with a lane gets the file, for its update switch. A personal
 * chat deliberately gets no skill roots — ADE capabilities are not part of
 * that surface. Roots are filtered against the disk by
 * `existingAgentSkillRoots`, because a directory that does not exist is a
 * directory Qwen would scan and silently find nothing in.
 *
 * Never throws. A failed write means the launch proceeds without ADE's skills,
 * which is strictly better than failing the launch outright; the reason travels
 * back so it is visible in the log rather than silent.
 */
export function ensureQwenAdeSkillDefaultsFile(args: {
  projectRoot: string | null | undefined;
  laneWorktreePath: string | null | undefined;
  env: NodeJS.ProcessEnv;
  personalSession: boolean;
}): QwenSkillDefaultsResult {
  const projectRoot = args.projectRoot?.trim();
  const laneWorktreePath = args.laneWorktreePath?.trim();
  if (!projectRoot || !laneWorktreePath) {
    return { path: null, roots: [], reason: "no_project_root" };
  }
  const roots = args.personalSession ? [] : existingAgentSkillRoots(args.env);
  const noRootsReason = args.personalSession ? "personal_session" : roots.length ? undefined : "no_existing_roots";

  const target = qwenAdeSkillDefaultsPath({ projectRoot, laneWorktreePath });
  // A previous ADE launch may already have exported the env var into this
  // process's environment. Reading our own output back as the base would make
  // the merge depend on launch history instead of on the machine's real
  // configuration, so the self-reference is dropped.
  const nativeDefaults = qwenNativeSystemDefaultsPath(args.env);
  let base: Record<string, unknown> = {};
  if (pathKey(path.resolve(nativeDefaults)) !== pathKey(target)) {
    const read = readJsonObject(nativeDefaults);
    // A native file that exists but cannot be read or parsed must not be
    // replaced: Qwen has to keep seeing its own configuration, and the caller
    // reports why ADE's skills were not delivered.
    if (!read.ok) {
      return { path: null, roots: [], reason: `native_defaults_unreadable: ${read.reason}` };
    }
    base = read.value;
  }

  try {
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      target,
      `${JSON.stringify(buildQwenAdeSkillDefaults({ roots, base }), null, 2)}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
    return { path: target, roots, ...(noRootsReason ? { reason: noRootsReason } : {}) };
  } catch (error) {
    return {
      path: null,
      roots: [],
      reason: getErrorMessage(error),
    };
  }
}
