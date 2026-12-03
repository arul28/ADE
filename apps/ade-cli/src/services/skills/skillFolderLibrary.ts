import fs from "node:fs/promises";
import fsSync from "node:fs";
import { parseSkillFile } from "./agentSkillCatalogService";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { resolveDefaultAdeHome, resolveProjectAdeDir } from "../../../../desktop/src/shared/adeDirNames";
import { getAgentSkillRootsWithSource } from "../../../../desktop/src/shared/agentSkillRoots";
import type { SkillFolderChange, SkillFolderEntry, SkillFolderLibrary, SkillFolderReview, SkillFolderScope } from "../../../../desktop/src/shared/marketplace";
import { readFileWithinRootSecure } from "../../../../desktop/src/main/services/shared/utils";
import { marketplacePath } from "../marketplace/marketplaceCatalog";
import { changeMarketplaceInstall, marketplaceInstallations, marketplaceInstallRoot } from "../marketplace/marketplaceInstall";

const MAX_FILES = 100;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_FILE_BYTES = 512 * 1024;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

function folderName(name: string) {
  if (name.startsWith(".") || name.includes("/") || name.includes("\\")) throw new Error("Choose a skill directory.");
  return marketplacePath(name);
}

type Source = SkillFolderEntry & { base: string; pin?: { key: string; scope: string; directory: string } };
type Root = { base: string; root: string; scope: SkillFolderScope };

/** Never follow an alias into another checkout or outside a provider's skill folder. */
async function directories(base: string, dir: string, create = false) {
  const relative = path.relative(base, dir);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Invalid skills folder.");
  let current = base;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    if (create) await fs.mkdir(current, { mode: 0o700 }).catch((error) => { if (error.code !== "EEXIST") throw error; });
    if (!(await fs.lstat(current)).isDirectory()) throw new Error("Linked skill directories are read-only.");
  }
}

function roots(project: string | null, home: string) {
  const result = new Map<string, Root>();
  const known = getAgentSkillRootsWithSource({ cwd: project ?? home, home });
  for (const [scope, base] of [["project", project], ["global", home]] as const) {
    if (!base) continue;
    for (const entry of known) {
      if (entry.source === (scope === "project" ? "project" : "user") && path.dirname(path.dirname(entry.root)) === base) {
        result.set(entry.root, { scope, base, root: entry.root });
      }
    }
    for (const dir of [".opencode/skills", ".factory/skills", ".github/skills", ...(scope === "global" ? [".config/opencode/skills", ".pi/agent/skills"] : [".pi/skills"])]) {
      const root = path.join(base, dir);
      result.set(root, { base, root, scope });
    }
  }
  return [...result.values()];
}

async function inventory(project: string | null) {
  const home = await fs.realpath(os.homedir());
  project = project ? await fs.realpath(project) : null;
  const globalRoot = path.join(resolveDefaultAdeHome(null, home), "skills");
  const projectRoot = project && project !== home ? path.join(resolveProjectAdeDir(project), "skills") : null;
  const sources = new Map<string, Source>();
  for (const { scope, base, root } of roots(project, home)) {
    try { await directories(base, root); }
    catch (error) { if (missing(error) || (error instanceof Error && error.message === "Linked skill directories are read-only.")) continue; throw error; }
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const location = path.join(root, entry.name);
      const skill = await fs.lstat(path.join(location, "SKILL.md")).catch((e) => { if (!missing(e)) throw e; return null; });
      if (!skill?.isFile()) continue;
      const id = hash(location);
      sources.set(id, { id, base, name: entry.name, location, scope });
    }
  }
  const market = marketplaceInstallRoot();
  for (const pin of marketplaceInstallations(market, project)) {
    if (pin.current.type !== "skill") continue;
    const location = path.join(market, "versions", folderName(pin.current.directory), folderName(pin.current.name));
    const id = hash(JSON.stringify([location, pin.scope, pin.key]));
    sources.set(id, { id, base: market, name: pin.current.name, location, scope: "library", origin: pin.scope === "all" ? "All projects" : pin.scope === "library" ? "Personal library" : "This project", pin: { key: pin.key, scope: pin.scope, directory: pin.current.directory } });
  }
  return { home, project, sources, globalRoot, projectRoot, context: hash(JSON.stringify([home, globalRoot, project, projectRoot])) };
}

export async function listSkillFolders(project: string | null): Promise<SkillFolderLibrary> {
  const { sources, globalRoot, projectRoot, context } = await inventory(project);
  return { context, global: globalRoot, project: projectRoot, entries: [...sources.values()].map(({ base: _base, pin: _pin, ...entry }) => entry).sort((a, b) => a.name.localeCompare(b.name)) };
}

async function snapshot(source: Source) {
  await directories(source.base, source.location);
  const identity = await fs.stat(source.location, { bigint: true });
  const files = new Map<string, { bytes: Buffer; mode: number }>();
  const folders: string[] = [];
  let total = 0;
  let visited = 0;
  async function walk(relative: string) {
    for (const entry of (await fs.readdir(path.join(source.location, relative), { withFileTypes: true })).sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const name = marketplacePath(relative ? relative + "/" + entry.name : entry.name);
      if (++visited > 240 || name.split("/").length > 12) throw new Error("This skill exceeds the folder preview limit.");
      if (entry.isDirectory()) {
        folders.push(name);
        await walk(name);
        continue;
      }
      if (!entry.isFile() || files.size >= MAX_FILES) throw new Error("Only bounded skill folders containing ordinary files can be managed.");
      const absolute = path.join(source.location, name);
      const bytes = readFileWithinRootSecure(source.location, absolute, { maxBytes: MAX_FILE_BYTES });
      const stat = await fs.lstat(absolute);
      if (!stat.isFile() || stat.size !== bytes.length || stat.size > MAX_FILE_BYTES || (total += bytes.length) > MAX_BYTES) throw new Error("Skill contents exceed the review limit or changed while reading.");
      files.set(name, { bytes, mode: stat.mode & 0o777 });
    }
  }
  await walk("");
  if (!files.has("SKILL.md")) throw new Error("Missing SKILL.md.");
  return { files, folders, total, identity: `${identity.dev}:${identity.ino}` };
}

export async function skillFolderDetails(project: string | null, context: string, id: string) {
  const library = await inventory(project);
  const source = library.sources.get(id);
  if (!source || context !== library.context) throw new Error("The skill or project changed. Reopen Skills.");
  const { files, total } = await snapshot(source);
  const parsed = parseSkillFile(files.get("SKILL.md")!.bytes.toString("utf8"), source.name);
  return { name: parsed.name ?? source.name, description: parsed.description, instructions: parsed.body, files: [...files.keys()], bytes: total };
}

export async function changeSkillFolder(project: string | null, change: SkillFolderChange, approved?: string, trash?: (location: string) => Promise<void>): Promise<SkillFolderReview> {
  const library = await inventory(project);
  const source = library.sources.get(change.id);
  if (!source || change.context !== library.context) throw new Error("The skill or active project changed. Reopen Skills.");
  if (!["copy", "move", "delete"].includes(change.operation) || (source.scope === "library" && change.operation === "delete")) throw new Error("Use Uninstall in Library to remove a Marketplace pin.");
  const writing = change.operation !== "delete";
  const targetRoot = change.destination === "global" ? library.globalRoot : change.destination === "project" ? library.projectRoot : null;
  const base = change.destination === "global" ? library.home : library.project;
  if (writing && (!targetRoot || !base)) throw new Error("Choose a local destination.");
  const target = writing && targetRoot ? path.join(targetRoot, folderName(source.name)) : null;
  if (target && await fs.lstat(target).then(() => true, (error) => { if (missing(error)) return false; throw error; })) throw new Error("A skill folder already exists at the destination.");
  const { files, folders, total, identity } = await snapshot(source);
  const digest = createHash("sha256").update(JSON.stringify([library.context, source.id, identity, change.operation, target, folders]));
  for (const [name, { bytes, mode }] of files) digest.update(JSON.stringify([name, bytes.length, mode])).update(bytes);
  const review = { from: source.location, to: target, files: [...files.keys()], bytes: total, digest: digest.digest("hex") };
  if (approved === undefined) return review;
  if (!approved || approved !== review.digest) throw new Error("The selected files changed. Review them again.");
  if (change.operation !== "copy" && !source.pin && !trash) throw new Error("This desktop cannot send the original to Trash.");
  const createdFiles: string[] = [];
  const createdDirs: string[] = [];
  let holding: string | null = null;
  let original: string | null = null;
  try {
    if (change.operation !== "copy" && !source.pin) {
      // Capture the directory by rename. Trash only ever sees this private path.
      holding = await fs.mkdtemp(path.join(path.dirname(source.location), ".daex-skill-"));
      const claimed = path.join(holding, source.name);
      await fs.rename(source.location, claimed);
      original = claimed;
      const latest = await snapshot({ ...source, location: claimed });
      if (latest.identity !== identity || latest.folders.length !== folders.length ||
          latest.folders.some((name, i) => name !== folders[i]) || latest.files.size !== files.size || [...latest.files].some(([name, f]) =>
        f.mode !== files.get(name)?.mode || !files.get(name)?.bytes.equals(f.bytes))) {
        throw new Error("The original changed. Review its files again.");
      }
    }
    if (target && base && targetRoot) {
      await directories(base, targetRoot, true);
      await fs.mkdir(target, { mode: 0o700 });
      createdDirs.push(target);
      for (const folder of folders) {
        const dest = path.join(target, folder);
        await fs.mkdir(dest, { mode: 0o700 });
        createdDirs.push(dest);
      }
      for (const [name, { bytes, mode }] of files) {
        if (name === "SKILL.md") continue;
        const dest = path.join(target, name);
        const file = await fs.open(dest, "wx", mode);
        createdFiles.push(dest);
        try { await file.writeFile(bytes); } finally { await file.close(); }
      }
      // SKILL.md activates the folder. When transferring a pin, check its revision and
      // publish under the same SQLite write lock so an intervening update wins cleanly.
      const publish = () => {
        const dest = path.join(target, "SKILL.md");
        const { bytes, mode } = files.get("SKILL.md")!;
        const fd = fsSync.openSync(dest, "wx", mode);
        createdFiles.push(dest);
        try {
          fsSync.writeFileSync(fd, bytes);
        } finally {
          fsSync.closeSync(fd);
        }
      };
      if (change.operation === "move" && source.pin) {
        changeMarketplaceInstall(source.base, source.pin.key, source.pin.scope, "uninstall", undefined, { expectedVersion: source.pin.directory, publish });
      } else publish();
    }
    if (original) { await trash!(original); original = null; }
  } catch (error) {
    for (const file of createdFiles.reverse()) await fs.unlink(file).catch(() => {});
    for (const dir of createdDirs.reverse()) await fs.rmdir(dir).catch(() => {});
    if (original) {
      const occupied = await fs.lstat(source.location).then(() => true, (cause) => { if (!missing(cause)) throw cause; return false; });
      if (occupied) throw new Error(`The source path changed. Your original skill was preserved at ${original}.`);
      await fs.rename(original, source.location);
    }
    throw error;
  } finally {
    if (holding) await fs.rmdir(holding).catch(() => {});
  }
  return review;
}
