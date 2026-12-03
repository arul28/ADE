import fs from "node:fs";
import path from "node:path";
import { installedMarketplaceSkillRoots, marketplaceInstallRoot } from "../marketplace/marketplaceInstall";

import { parseYaml } from "../../../../desktop/src/main/services/shared/lazyPackages";
import { isPathEscapeError, readFileWithinRootSecure } from "../../../../desktop/src/main/services/shared/utils";

import {
  adeAccessWithheldAgentSkills,
  adeWithheldAgentSkills,
  canonicalBundledAgentSkillName,
  getAgentSkillRootsWithSource,
  type AgentSkillRootSource,
} from "../../../../desktop/src/shared/agentSkillRoots";

export type AgentSkillEntry = {
  name: string;
  description: string;
  path: string;
  source: AgentSkillRootSource;
};

type ParsedSkillFile = {
  name: string | null;
  description: string;
  body: string;
};

type CatalogSkill = {
  entry: AgentSkillEntry;
  /** SKILL.md without its frontmatter. */
  body: string;
  /** The whole SKILL.md, frontmatter included. */
  content: string;
};

type MemoizedCatalog = {
  expiresAt: number;
  skills: CatalogSkill[];
};

const CATALOG_MEMO_TTL_MS = 5_000;
const CATALOG_MEMO_MAX_ENTRIES = 32;
const catalogMemo = new Map<string, MemoizedCatalog>();

function parseSkillFile(content: string, fallbackName: string): ParsedSkillFile {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(content);
  if (!match) {
    return { name: fallbackName, description: "", body: content };
  }
  const [, frontmatter, body] = match;
  let name: string | null = null;
  let description = "";
  try {
    const data = parseYaml(frontmatter) as Record<string, unknown> | null;
    if (data && typeof data === "object") {
      if (typeof data.name === "string") name = data.name.trim();
      if (typeof data.description === "string") description = data.description.trim();
    }
  } catch {
    // Fall through to a minimal line-based parse below.
  }
  if (name == null && !description) {
    for (const line of frontmatter.split(/\r?\n/)) {
      const kv = /^(\w[\w-]*):\s*(.*)$/.exec(line);
      if (!kv) continue;
      const key = kv[1].toLowerCase();
      const value = kv[2].trim().replace(/^["']|["']$/g, "");
      if (key === "name" && !name) name = value;
      if (key === "description" && !description) description = value;
    }
  }
  return { name: name ?? fallbackName, description, body: body.replace(/^\r?\n/, "") };
}

function normalizedSkillName(value: string): string {
  return value.trim().replace(/^\/+/, "").trim().toLowerCase();
}

function canonicalRootKey(root: string): string {
  const canonical = fs.realpathSync.native(root);
  return process.platform === "win32"
    ? path.normalize(canonical).toLowerCase()
    : path.normalize(canonical);
}

function skillDirectoryExists(root: string, dirent: fs.Dirent): boolean {
  if (dirent.isDirectory()) return true;
  if (!dirent.isSymbolicLink()) return false;
  try {
    return fs.statSync(path.join(root, dirent.name)).isDirectory();
  } catch {
    return false;
  }
}

/** Called for a skill folder or file that exists but could not be read. */
export type SkillCatalogErrorHandler = (filePath: string, error: unknown) => void;

/** A path that is simply not there; anything else is worth reporting. */
function isMissingPathError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

function realpathOrNull(target: string): string | null {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return null;
  }
}

function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function buildCatalog(
  cwd: string,
  includeUser: boolean,
  env?: NodeJS.ProcessEnv,
  onError?: SkillCatalogErrorHandler,
): CatalogSkill[] {
  const allRoots = getAgentSkillRootsWithSource({
    cwd,
    env,
    includeDeepSourceFallbacks: true,
  });
  const marketplaceRoot = marketplaceInstallRoot(env);
  if (includeUser) {
    try {
      const installed = installedMarketplaceSkillRoots(marketplaceRoot, cwd);
      const bundledIndex = allRoots.findIndex((candidate) => candidate.source === "bundled");
      allRoots.splice(bundledIndex < 0 ? allRoots.length : bundledIndex, 0,
        ...installed.map((root) => ({ root, source: "user" as const })));
    } catch (error) {
      onError?.(marketplaceRoot, error);
    }
  }
  // Personal skills stay hidden even when a project folder links to them
  // (`.agents/skills -> ~/.agents/skills`): compare real paths, not names.
  const personalRoots = includeUser
    ? []
    : [marketplaceRoot, ...allRoots.filter((candidate) => candidate.source === "user").map((candidate) => candidate.root)]
      .map(realpathOrNull)
      .filter((root): root is string => root !== null);
  const isPersonal = (target: string): boolean => {
    if (personalRoots.length === 0) return false;
    const real = realpathOrNull(target);
    return real !== null && personalRoots.some((root) => isInside(root, real));
  };
  const roots = allRoots.filter((candidate) => includeUser || candidate.source !== "user");
  const seenRoots = new Set<string>();
  const byName = new Map<string, CatalogSkill>();
  const report = (filePath: string, error: unknown): void => {
    if (!isMissingPathError(error)) onError?.(filePath, error);
  };

  for (const candidate of roots) {
    let rootKey: string;
    let dirents: fs.Dirent[];
    try {
      if (!fs.statSync(candidate.root).isDirectory()) continue;
      if (isPersonal(candidate.root)) continue;
      rootKey = canonicalRootKey(candidate.root);
      if (seenRoots.has(rootKey)) continue;
      seenRoots.add(rootKey);
      dirents = fs.readdirSync(candidate.root, { withFileTypes: true });
    } catch (error) {
      report(candidate.root, error);
      continue;
    }

    for (const dirent of dirents) {
      if (!skillDirectoryExists(candidate.root, dirent)) continue;
      if (isPersonal(path.join(candidate.root, dirent.name))) continue;
      const skillPath = path.join(candidate.root, dirent.name, "SKILL.md");
      let content: string;
      try {
        content = fs.readFileSync(skillPath, "utf8");
      } catch (error) {
        report(skillPath, error);
        continue;
      }
      const parsed = parseSkillFile(content, dirent.name);
      const name = parsed.name ?? dirent.name;
      const nameKey = normalizedSkillName(name);
      if (!nameKey || byName.has(nameKey)) continue;
      byName.set(nameKey, {
        entry: {
          name,
          description: parsed.description,
          path: skillPath,
          source: candidate.source,
        },
        body: parsed.body,
        content,
      });
    }
  }

  return [...byName.values()].sort((left, right) => left.entry.name.localeCompare(right.entry.name));
}

type CatalogOptions = {
  cwd: string;
  includeUser: boolean;
  env?: NodeJS.ProcessEnv;
  /** Told about skill folders or files that exist but could not be read. */
  onError?: SkillCatalogErrorHandler;
};

function catalogFor({ cwd, includeUser, env, onError }: CatalogOptions): CatalogSkill[] {
  const resolvedCwd = path.resolve(cwd);
  const cacheKey = `${resolvedCwd}\0${includeUser ? "user" : "no-user"}\0${marketplaceInstallRoot(env)}`;
  const now = Date.now();
  const cached = catalogMemo.get(cacheKey);
  if (cached && cached.expiresAt > now) return cached.skills;
  if (cached) catalogMemo.delete(cacheKey);

  for (const [key, value] of catalogMemo) {
    if (value.expiresAt <= now) catalogMemo.delete(key);
  }
  while (catalogMemo.size >= CATALOG_MEMO_MAX_ENTRIES) {
    const oldestKey = catalogMemo.keys().next().value;
    if (oldestKey === undefined) break;
    catalogMemo.delete(oldestKey);
  }

  const skills = buildCatalog(resolvedCwd, includeUser, env, onError);
  catalogMemo.set(cacheKey, { expiresAt: Date.now() + CATALOG_MEMO_TTL_MS, skills });
  return skills;
}

/** The catalog minus skills this account may not see (`adeWithheldAgentSkills`), however they got here. */
function visibleCatalogFor(options: CatalogOptions, withheldNames: readonly string[] = adeWithheldAgentSkills()): CatalogSkill[] {
  const withheld = new Set(withheldNames);
  return catalogFor(options).filter((skill) => !withheld.has(skill.entry.name));
}

export function listAgentSkills(options: CatalogOptions): AgentSkillEntry[] {
  return visibleCatalogFor(options).map(({ entry }) => ({ ...entry }));
}

export function readAgentSkill(
  name: string,
  options: CatalogOptions,
): { entry: AgentSkillEntry; body: string; content: string } | null {
  const nameKey = normalizedSkillName(name);
  if (!nameKey) return null;
  // Asked for by name: only the access rules hold a skill back, not this host's platform.
  const visible = visibleCatalogFor(options, adeAccessWithheldAgentSkills());
  // The exact name first, so a project skill that carries an old name still
  // wins; then the bundled skill an old or plugin-scoped name means
  // (`ade-browser`, `ade:ade-browser`, `daex:daex-browser` -> `daex-browser`).
  const aliasKey = canonicalBundledAgentSkillName(name);
  const skill = visible.find((candidate) => normalizedSkillName(candidate.entry.name) === nameKey)
    ?? (aliasKey !== nameKey
      ? visible.find((candidate) => normalizedSkillName(candidate.entry.name) === aliasKey)
      : undefined);
  if (!skill) return null;
  return { entry: { ...skill.entry }, body: skill.body, content: skill.content };
}

/**
 * One more Markdown file from a skill's own folder (its `references/` detail).
 * The path must stay inside the folder after symlinks are resolved, so a link
 * a repo plants in a skill cannot read files outside it.
 */
export function readAgentSkillFile(
  entry: AgentSkillEntry,
  file: string,
): { relative: string; path: string; content: string } {
  const skillDir = path.dirname(entry.path);
  const lexical = path.relative(skillDir, path.resolve(skillDir, file));
  // Lexical first, so a `..` path is refused before anything touches the disk
  // (otherwise "missing" vs "outside" would reveal whether a file exists).
  const escapes = lexical === ".." || lexical.startsWith(`..${path.sep}`) || path.isAbsolute(lexical);
  if (!lexical || escapes || !lexical.toLowerCase().endsWith(".md")) {
    throw new AgentSkillFileError(`${file} is not a Markdown file inside the ${entry.name} skill.`);
  }
  try {
    const content = readFileWithinRootSecure(skillDir, lexical).toString("utf8");
    return { relative: lexical, path: path.join(skillDir, lexical), content };
  } catch (error) {
    if (isPathEscapeError(error)) {
      throw new AgentSkillFileError(`${file} is not a Markdown file inside the ${entry.name} skill.`);
    }
    if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") {
      throw new AgentSkillFileError(`The ${entry.name} skill has no file ${lexical}.`);
    }
    const reason = error instanceof Error ? error.message : String(error);
    throw new AgentSkillFileError(`Could not read ${lexical} in the ${entry.name} skill: ${reason}`);
  }
}

export class AgentSkillFileError extends Error {}

export function isRemoteMcpInvocation(env: NodeJS.ProcessEnv = process.env): boolean {
  return typeof env.ADE_REMOTE_MCP_CONNECTION_ID === "string"
    && env.ADE_REMOTE_MCP_CONNECTION_ID.trim().length > 0;
}
