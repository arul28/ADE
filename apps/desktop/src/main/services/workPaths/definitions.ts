import { createHash } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import * as marketplace from "../../../../../ade-cli/src/services/marketplace/marketplaceInstall";
import { resolveProjectAdeDir } from "../../../shared/adeDirNames";
import { parseWorkPathDefinition, workPathNeeds } from "../../../shared/workPathEngine";
import { WORK_PATH_FILE, type WorkPathDefinition, type WorkPathSource, type WorkPathSummary } from "../../../shared/workPaths";
import { adeHomeDir } from "../skills/cursorAgentSkillShim";

export const digest = (value: string) => createHash("sha256").update(value).digest("hex");

const MAX_PATH_FILE_BYTES = 1_048_576;

type PathEntry = { directory?: string; definition?: WorkPathDefinition; summary: WorkPathSummary };

async function childFolders(root: string): Promise<Array<{ id: string; directory: string }>> {
  try {
    return (await fs.readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({ id: entry.name, directory: path.join(root, entry.name) }));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function discoverWorkPaths(projectRoot: string, skills: ReadonlySet<string>): Promise<Map<string, PathEntry>> {
  const bundledRoot = process.env.DAEX_BUNDLED_AGENT_SKILLS_DIR ?? process.env.ADE_BUNDLED_AGENT_SKILLS_DIR;
  const marketplaceRoot = marketplace.marketplaceInstallRoot();
  const installed = typeof marketplace.installedMarketplacePaths === "function"
    ? marketplace.installedMarketplacePaths(marketplaceRoot, projectRoot)
    : [];
  // The package digest also changes when a script changes but path.yml
  // stays byte-for-byte the same. Match it to the selected immutable folder.
  const packageDigests = installed.length
    ? new Map(marketplace.marketplaceInstallations(marketplaceRoot, projectRoot).map(({ current }) =>
        [path.join(marketplaceRoot, "versions", current.directory), current.digest] as const))
    : new Map<string, string>();
  const roots = await Promise.all([
    childFolders(path.join(resolveProjectAdeDir(projectRoot), "paths")),
    childFolders(path.join(adeHomeDir(), "paths")),
    installed.filter(({ directory }) => packageDigests.has(directory)),
    bundledRoot ? childFolders(path.join(path.dirname(bundledRoot), "paths")) : [],
  ]);
  const sources: WorkPathSource[] = ["project", "user", "marketplace", "bundled"];
  const candidates = roots.flatMap((folders, index) => folders.filter(({ id }) => !id.startsWith("."))
    .map((folder) => ({ ...folder, source: sources[index]! })));
  const entries = await Promise.all(candidates.map(async ({ id, directory, source }): Promise<PathEntry | null> => {
    let contents: string;
    try {
      const file = path.join(directory, WORK_PATH_FILE);
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.size > MAX_PATH_FILE_BYTES) {
        return { summary: { id, name: id, description: "", source, digest: "", stepTitles: [], steps: [], needsPathNames: {}, needsPaths: [], missingSkills: [], invalid: "path.yml must be a regular file of at most 1 MiB." } };
      }
      const handle = await fs.open(file, constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW));
      try {
        const bytes = Buffer.alloc(stat.size + 1);
        let offset = 0;
        while (offset < bytes.length) {
          const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
          if (!bytesRead) break;
          offset += bytesRead;
        }
        if (offset !== stat.size) throw new Error("The Path definition changed while it was being read.");
        contents = bytes.subarray(0, offset).toString("utf8");
      } finally {
        await handle.close();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      return { summary: { id, name: id, description: "", source, digest: "", stepTitles: [], steps: [], needsPathNames: {}, needsPaths: [], missingSkills: [], invalid: `Could not read ${WORK_PATH_FILE}: ${(error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.message : "unknown error")}` } };
    }
    const hash = source === "marketplace" ? digest(JSON.stringify([contents, packageDigests.get(directory)])) : digest(contents);
    try {
      const definition = parseWorkPathDefinition(parse(contents, { maxAliasCount: 0, uniqueKeys: true }));
      if (definition.id !== id) throw new Error(`Path id "${definition.id}" must match the folder "${id}".`);
      const needsPaths = new Set<string>();
      const missingSkills = new Set<string>();
      const steps = definition.steps.map((step, index): WorkPathSummary["steps"][number] => {
        const requiredPaths = [...new Set(workPathNeeds(definition, index).flatMap((need) => need.path ? [need.path] : []))];
        for (const needed of requiredPaths) needsPaths.add(needed);
        const namedSkills = [...new Set([...(step.skills ?? []), ...step.checks.flatMap((check) => check.skill ? [check.skill] : [])])];
        const missing = namedSkills.filter((skill) => !skills.has(skill));
        for (const skill of missing) missingSkills.add(skill);
        return {
          id: step.id, title: step.title, skills: namedSkills, missingSkills: missing, needsPaths: requiredPaths,
          checks: step.checks.map(({ id, title, type, covers }) => ({ id, title, type, covers: covers ?? [] })),
        };
      });
      return { directory, definition, summary: {
        id, name: definition.name, description: definition.description, source, digest: hash,
        stepTitles: steps.map((step) => step.title), steps, needsPathNames: {},
        needsPaths: [...needsPaths], missingSkills: [...missingSkills],
      } };
    } catch (error) {
      return { summary: { id, name: id, description: "", source, digest: hash, stepTitles: [], steps: [], needsPathNames: {}, needsPaths: [], missingSkills: [], invalid: error instanceof Error ? error.message : String(error) } };
    }
  }));
  const result = new Map<string, PathEntry>();
  for (const entry of entries) if (entry && !result.has(entry.summary.id)) result.set(entry.summary.id, entry);
  for (const entry of result.values()) {
    entry.summary.needsPathNames = Object.fromEntries(entry.summary.needsPaths.map((needed) =>
      [needed, result.get(needed)?.definition?.name ?? null]));
  }
  return result;
}
