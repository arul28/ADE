/**
 * DAEX Scouts: the shared skill shelf.
 *
 * One shelf for all of a person's scouts. Each skill is one account vault
 * item (scope `all`, kind `cto_copy`, key `skill.<name>`, value
 * `{ v: 1, text, projectOrigin, projectScope, updatedAt }`). A skill with no
 * project tag is seen by every scout; a tagged one only by the scouts whose
 * project note names that repository (compared through
 * `accountRepoScopeKey`, or the `local:` scope of a project with no origin).
 * Same caps as a CTO had: 40 skills on the shelf, 8 KB each.
 *
 * While signed out the shelf is the last copy this machine saw
 * (`<ADE home>/bots/shelf-cache.json`), and writes made then wait there and
 * go up at the next read with the account; one that meets a skill another
 * machine wrote meanwhile stays local and is logged, never written over.
 *
 * A scout's memory reads the shelf through `skillShelfView`, which also
 * keeps showing the project's own `.ade/cto/skills/` folder for every skill
 * that never reached the shelf (it did not fit, or its name was taken), so
 * nothing a CTO had disappears. `migrateProjectSkills` moves a project's
 * folder onto the shelf once (and again only for what changed), leaving the
 * folder as it is for an older build.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { ACCOUNT_SCOPE_ALL, accountRepoScopeKey } from "../../../shared/accountSettingsScope";
import { sameRepositoryHere } from "../../../../../ade-cli/src/services/projects/accountProjectAliases";
import { CTO_ACCOUNT_COPY_VAULT_KIND } from "../../../shared/ctoAccountCopy";
import { ACCOUNT_VAULT_NO_REVISION } from "../../../shared/types/accountVault";
import { CTO_SKILL_MAX_BYTES, CTO_SKILLS_MAX, ctoSkillSlug } from "../../../shared/types/cto";
import { AdeExpectedError } from "../../../shared/expectedError";
import { writeTextAtomic } from "../shared/utils";
import { resolveAdeHomeForOwnership } from "../chat/chatRuntimeOwnership";
import { readFileOrEmpty, utf8Bytes } from "./ctoNoteText";
import type { CtoAccountCopyVault } from "./ctoAccountCopyService";
import type { BotServicesLogger, SharedSkill, SkillShelf } from "./botServices";

export const SKILL_SHELF_KEY_PREFIX = "skill.";
const CACHE_FILE = "shelf-cache.json";
/** Per project: which folder skills are on the shelf now (`.ade/cto/`). */
export const SKILL_MIGRATION_RECORD = "skills-on-shelf.json";

/** The tag filter: a scout's project, or none. */
export type SkillShelfFilter = { projectOrigin: string | null; projectScope?: string | null };

/** What a skill's tag is compared by: the explicit scope, else the origin's repo scope. */
function tagScope(skill: { projectOrigin: string | null; projectScope?: string | null }): string | null {
  return skill.projectScope?.trim() || accountRepoScopeKey(skill.projectOrigin ?? null);
}

export function skillVisibleTo(skill: SharedSkill, filter: SkillShelfFilter): boolean {
  const tag = tagScope(skill);
  if (!tag) return true;
  const wanted = tagScope(filter);
  return Boolean(wanted && (wanted === tag || sameRepositoryHere(wanted, tag)));
}

export function encodeSharedSkill(skill: SharedSkill, at: string): string {
  return JSON.stringify({
    v: 1,
    text: skill.text,
    projectOrigin: skill.projectOrigin ?? null,
    projectScope: skill.projectScope ?? null,
    updatedAt: at,
  });
}

export function decodeSharedSkill(name: string, value: string | null | undefined): SharedSkill | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    if (typeof parsed?.text !== "string") return null;
    return {
      name,
      text: parsed.text,
      projectOrigin: typeof parsed.projectOrigin === "string" && parsed.projectOrigin.trim() ? parsed.projectOrigin : null,
      projectScope: typeof parsed.projectScope === "string" && parsed.projectScope.trim() ? parsed.projectScope : null,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : null,
    };
  } catch {
    return null;
  }
}

const hashOf = (text: string): string => createHash("sha256").update(text).digest("hex");

type CacheEntry = {
  text: string;
  projectOrigin: string | null;
  projectScope: string | null;
  updatedAt: string | null;
  /** The account revision this entry was read at; null when only this machine has it. */
  revision: string | null;
  /** A change made while signed out, not on the account yet. */
  pending?: "write" | "remove";
};
type CacheFile = { v: 1; skills: Record<string, CacheEntry> };

export type SkillShelfArgs = {
  /** Where the signed-out copy lives; defaults to `<ADE home>/bots`. */
  dir?: string | null;
  vault: () => CtoAccountCopyVault | null;
  logger?: BotServicesLogger | null;
  now?: () => number;
};

export type SkillShelfHandle = SkillShelf & {
  list(filter: SkillShelfFilter): SharedSkill[];
  /** Every skill on the shelf, with its tag (Settings, the shelf route). */
  listAll(): SharedSkill[];
  /** Live skills on the shelf, against `CTO_SKILLS_MAX`. */
  count(): number;
};

export function createSkillShelf(args: SkillShelfArgs): SkillShelfHandle {
  const logger = args.logger ?? null;
  const now = args.now ?? Date.now;
  const cachePath = (): string => path.join(args.dir?.trim() || path.join(resolveAdeHomeForOwnership(), "bots"), CACHE_FILE);

  const readCache = (): CacheFile => {
    try {
      const parsed = JSON.parse(fs.readFileSync(cachePath(), "utf8")) as Partial<CacheFile>;
      if (parsed?.v === 1 && parsed.skills && typeof parsed.skills === "object") return { v: 1, skills: { ...parsed.skills } };
    } catch {
      // No cache yet.
    }
    return { v: 1, skills: {} };
  };

  let lastCacheText: string | null = null;
  const writeCache = (cache: CacheFile): void => {
    const text = `${JSON.stringify(cache)}\n`;
    if (text === lastCacheText) return;
    try {
      fs.mkdirSync(path.dirname(cachePath()), { recursive: true });
      writeTextAtomic(cachePath(), text);
      lastCacheText = text;
    } catch (error) {
      logger?.warn("bots.skill_shelf_cache_write_failed", { error: error instanceof Error ? error.message : String(error) });
    }
  };

  /** The account's skills, by name, with their revisions; null when the vault can't be read. */
  const accountSkills = (vault: CtoAccountCopyVault): Map<string, SharedSkill & { revision: string; deleted: boolean }> | null => {
    try {
      const rows = vault.list(ACCOUNT_SCOPE_ALL).filter((row) => row.kind === CTO_ACCOUNT_COPY_VAULT_KIND && row.key.startsWith(SKILL_SHELF_KEY_PREFIX));
      const out = new Map<string, SharedSkill & { revision: string; deleted: boolean }>();
      for (const row of rows) {
        const name = row.key.slice(SKILL_SHELF_KEY_PREFIX.length);
        if (!name || ctoSkillSlug(name) !== name) continue;
        if (row.deleted) {
          out.set(name, { name, text: "", projectOrigin: null, revision: row.revision, deleted: true });
          continue;
        }
        const skill = decodeSharedSkill(name, vault.get(ACCOUNT_SCOPE_ALL, CTO_ACCOUNT_COPY_VAULT_KIND, row.key));
        if (skill) out.set(name, { ...skill, revision: row.revision, deleted: false });
      }
      return out;
    } catch (error) {
      logger?.warn("bots.skill_shelf_read_failed", { error: error instanceof Error ? error.message : String(error) });
      return null;
    }
  };

  /**
   * Uploads what was changed while signed out, then mirrors the account into
   * the cache. Returns the shelf as it now stands.
   */
  // Learning reads every skill at a turn's start and end: one look at the
  // account serves a burst of reads. A write here drops it at once.
  let memo: { at: number; value: Map<string, CacheEntry> } | null = null;
  const MEMO_MS = 250;
  const current = (): Map<string, CacheEntry> => {
    if (memo && now() - memo.at < MEMO_MS) return memo.value;
    const value = currentUncached();
    memo = { at: now(), value };
    return value;
  };
  const forget = (): void => {
    memo = null;
  };

  const currentUncached = (): Map<string, CacheEntry> => {
    const cache = readCache();
    const vault = args.vault();
    const account = vault ? accountSkills(vault) : null;
    if (!vault || !account) {
      return new Map(Object.entries(cache.skills).filter(([, entry]) => entry.pending !== "remove"));
    }
    for (const [name, entry] of Object.entries(cache.skills)) {
      if (!entry.pending) continue;
      const remote = account.get(name);
      const expected = entry.revision ?? ACCOUNT_VAULT_NO_REVISION;
      const remoteRevision = remote?.revision ?? ACCOUNT_VAULT_NO_REVISION;
      if (remoteRevision !== expected) {
        // Another machine changed it meanwhile: theirs stays, ours is logged.
        logger?.warn("bots.skill_shelf_offline_change_kept_local", { name, change: entry.pending });
        delete cache.skills[name];
        continue;
      }
      const key = `${SKILL_SHELF_KEY_PREFIX}${name}`;
      const answer = entry.pending === "remove"
        ? vault.tryRemove?.(ACCOUNT_SCOPE_ALL, CTO_ACCOUNT_COPY_VAULT_KIND, key, { expectedRevision: expected }) ?? "refused"
        : vault.trySet(ACCOUNT_SCOPE_ALL, CTO_ACCOUNT_COPY_VAULT_KIND, key, encodeSharedSkill({ name, ...entry }, entry.updatedAt ?? new Date(now()).toISOString()), { expectedRevision: expected });
      if (answer !== "queued") logger?.info?.("bots.skill_shelf_offline_change_waits", { name, answer });
    }
    const fresh = accountSkills(vault) ?? account;
    const mirrored: CacheFile = { v: 1, skills: {} };
    for (const [name, skill] of fresh) {
      if (skill.deleted) continue;
      mirrored.skills[name] = {
        text: skill.text,
        projectOrigin: skill.projectOrigin,
        projectScope: skill.projectScope ?? null,
        updatedAt: skill.updatedAt ?? null,
        revision: skill.revision,
      };
    }
    // A signed-out change that could not go up yet stays waiting.
    for (const [name, entry] of Object.entries(cache.skills)) {
      if (entry.pending && fresh.get(name)?.revision === (entry.revision ?? undefined)) mirrored.skills[name] = entry;
    }
    writeCache(mirrored);
    return new Map(Object.entries(mirrored.skills).filter(([, entry]) => entry.pending !== "remove"));
  };

  const toSkill = (name: string, entry: CacheEntry): SharedSkill => ({
    name,
    text: entry.text,
    projectOrigin: entry.projectOrigin,
    projectScope: entry.projectScope,
    updatedAt: entry.updatedAt,
    revision: entry.revision ?? `file:${hashOf(entry.text)}`,
  });

  const listAll = (): SharedSkill[] =>
    [...current()].map(([name, entry]) => toSkill(name, entry)).sort((a, b) => a.name.localeCompare(b.name));

  const list = (filter: SkillShelfFilter): SharedSkill[] => listAll().filter((skill) => skillVisibleTo(skill, filter));

  const read = (rawName: string): SharedSkill | null => {
    const name = ctoSkillSlug(rawName);
    const entry = name ? current().get(name) : undefined;
    return entry ? toSkill(name, entry) : null;
  };

  const write: SkillShelf["write"] = (skill, baseRevision) => {
    const name = ctoSkillSlug(skill.name);
    if (!name || !skill.text.trim() || utf8Bytes(skill.text) > CTO_SKILL_MAX_BYTES) return "refused";
    const shelf = current();
    const existing = shelf.get(name);
    if (!existing && shelf.size >= CTO_SKILLS_MAX) return "refused";
    const existingRevision = existing ? (existing.revision ?? `file:${hashOf(existing.text)}`) : null;
    if (baseRevision !== undefined && baseRevision !== existingRevision) return "changed";
    const at = new Date(now()).toISOString();
    const entry: CacheEntry = {
      text: skill.text,
      projectOrigin: skill.projectOrigin ?? null,
      projectScope: skill.projectScope ?? null,
      updatedAt: at,
      revision: existing?.revision ?? null,
    };
    const vault = args.vault();
    if (vault) {
      const answer = vault.trySet(
        ACCOUNT_SCOPE_ALL,
        CTO_ACCOUNT_COPY_VAULT_KIND,
        `${SKILL_SHELF_KEY_PREFIX}${name}`,
        encodeSharedSkill({ ...skill, name }, at),
        { expectedRevision: existing?.revision ?? ACCOUNT_VAULT_NO_REVISION },
      );
      forget();
      if (answer === "stale") return "changed";
      if (answer === "queued") return "saved";
      // Not queued (signed out underneath): kept here, goes up later.
    }
    const cache = readCache();
    cache.skills[name] = { ...entry, pending: "write" };
    writeCache(cache);
    forget();
    return "saved";
  };

  const remove: SkillShelf["remove"] = (rawName) => {
    const name = ctoSkillSlug(rawName);
    const existing = name ? current().get(name) : undefined;
    if (!existing) return false;
    const vault = args.vault();
    if (vault && existing.revision) {
      const answer = vault.tryRemove?.(ACCOUNT_SCOPE_ALL, CTO_ACCOUNT_COPY_VAULT_KIND, `${SKILL_SHELF_KEY_PREFIX}${name}`, { expectedRevision: existing.revision }) ?? "refused";
      forget();
      if (answer === "queued") return true;
      if (answer === "stale") return false;
    }
    const cache = readCache();
    if (existing.revision) cache.skills[name] = { ...existing, pending: "remove" };
    else delete cache.skills[name];
    writeCache(cache);
    forget();
    return true;
  };

  return { list, listAll, read, write, remove, count: () => current().size };
}

/* ── One scout's view, for its memory ── */

/** The skill store a CTO's learning service reads and writes (`ctoLearningService.ts`). */
export type CtoSkillStore = {
  /** Shared by every scout: the memory says so, and the account copy leaves skills out. */
  shared: boolean;
  names(): string[];
  read(name: string): string | null;
  updatedAt(name: string): string | null;
  /** Throws `AdeExpectedError` when refused (full, too large, changed elsewhere). */
  write(name: string, text: string, options?: { allProjects?: boolean }): void;
  remove(name: string): void;
};

type MigrationRecord = { v: 1; skills: Record<string, { hash: string; at: string }> };

function readMigrationRecord(ctoDir: string): MigrationRecord {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(ctoDir, SKILL_MIGRATION_RECORD), "utf8")) as Partial<MigrationRecord>;
    if (parsed?.v === 1 && parsed.skills && typeof parsed.skills === "object") return { v: 1, skills: { ...parsed.skills } };
  } catch {
    // None yet.
  }
  return { v: 1, skills: {} };
}

function writeMigrationRecord(ctoDir: string, record: MigrationRecord): void {
  fs.mkdirSync(ctoDir, { recursive: true });
  writeTextAtomic(path.join(ctoDir, SKILL_MIGRATION_RECORD), `${JSON.stringify(record, null, 2)}\n`);
}

function folderSkillNames(skillsDir: string): string[] {
  try {
    return fs.readdirSync(skillsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && ctoSkillSlug(entry.name) === entry.name && fs.existsSync(path.join(skillsDir, entry.name, "SKILL.md")))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

const folderSkillPath = (skillsDir: string, name: string): string => path.join(skillsDir, name, "SKILL.md");

/**
 * What one scout sees: the shelf's skills for its project, plus the
 * project's own folder skills that are not on the shelf (a migration left
 * them, or an older build wrote them since). A new skill goes on the shelf
 * tagged with the scout's project, or untagged with `allProjects` (or when
 * the scout has no project).
 */
export function skillShelfView(args: {
  shelf: SkillShelf;
  filter: SkillShelfFilter;
  /** The project's `.ade/cto` folder; null for a scout with no project folder. */
  projectCtoDir: string | null;
}): CtoSkillStore {
  const skillsDir = args.projectCtoDir ? path.join(args.projectCtoDir, "skills") : null;
  const visible = (): Map<string, SharedSkill> => new Map(args.shelf.list(args.filter).map((skill) => [skill.name, skill]));
  const localLeftovers = (onShelf: ReadonlyMap<string, SharedSkill>): string[] => {
    if (!skillsDir || !args.projectCtoDir) return [];
    const record = readMigrationRecord(args.projectCtoDir);
    return folderSkillNames(skillsDir).filter((name) => {
      if (onShelf.has(name)) return false;
      const moved = record.skills[name];
      // Moved and unchanged since: it lives on the shelf (or was deleted there).
      return !(moved && moved.hash === hashOf(readFileOrEmpty(folderSkillPath(skillsDir, name))));
    });
  };
  const isLocal = (name: string): boolean => {
    const onShelf = visible();
    return !onShelf.has(name) && localLeftovers(onShelf).includes(name);
  };
  return {
    shared: true,
    names: () => {
      const onShelf = visible();
      return [...new Set([...onShelf.keys(), ...localLeftovers(onShelf)])].sort();
    },
    read: (name) => {
      const skill = visible().get(name);
      if (skill) return skill.text;
      if (skillsDir && isLocal(name)) {
        try {
          return fs.readFileSync(folderSkillPath(skillsDir, name), "utf8");
        } catch {
          return null;
        }
      }
      return null;
    },
    updatedAt: (name) => {
      const skill = visible().get(name);
      if (skill) return skill.updatedAt ?? null;
      if (!skillsDir) return null;
      try {
        return new Date(fs.statSync(folderSkillPath(skillsDir, name)).mtimeMs).toISOString();
      } catch {
        return null;
      }
    },
    write: (name, text, options) => {
      const existing = visible().get(name);
      if (!existing && args.shelf.read(name)) {
        throw new AdeExpectedError(`A scout of another project already has a skill named "${name}". Pick another name.`, "user");
      }
      const tagged = !options?.allProjects && Boolean(tagScope(args.filter));
      const answer = args.shelf.write(
        {
          name,
          text,
          projectOrigin: existing ? existing.projectOrigin : tagged ? args.filter.projectOrigin : null,
          projectScope: existing ? existing.projectScope ?? null : tagged ? tagScope(args.filter) : null,
        },
        existing ? existing.revision ?? null : null,
      );
      if (answer === "changed") {
        throw new AdeExpectedError(`The skill "${name}" changed on another device. Read it again, then write it.`, "user");
      }
      if (answer === "refused") {
        throw new AdeExpectedError(
          `The shared skills are full (${CTO_SKILLS_MAX}, for all your scouts) or this one is over ${CTO_SKILL_MAX_BYTES} bytes. Merge two or delete one first.`,
          "user",
        );
      }
      // A folder skill that just went on the shelf is not shown twice.
      if (skillsDir && args.projectCtoDir && fs.existsSync(folderSkillPath(skillsDir, name))) {
        const record = readMigrationRecord(args.projectCtoDir);
        record.skills[name] = { hash: hashOf(readFileOrEmpty(folderSkillPath(skillsDir, name))), at: new Date().toISOString() };
        writeMigrationRecord(args.projectCtoDir, record);
      }
    },
    remove: (name) => {
      if (visible().has(name)) {
        if (!args.shelf.remove(name)) throw new AdeExpectedError(`The skill "${name}" changed on another device. Read it again first.`, "user");
        return;
      }
      if (skillsDir && isLocal(name)) {
        fs.rmSync(folderSkillPath(skillsDir, name), { force: true });
        try {
          fs.rmdirSync(path.join(skillsDir, name));
        } catch {
          // Not empty (the person's own files stay) or already gone.
        }
      }
    },
  };
}

/* ── The one-time move of a project's skills ── */

export type SkillMigrationKeptReason = "full" | "name_taken" | "too_large" | "unreadable" | "refused";
export type SkillMigrationReport = {
  /** Put on the shelf by this run, tagged with the project. */
  moved: string[];
  /** On the shelf already, from an earlier run (or the same text was there). */
  already: string[];
  /** Left in the project's folder, still shown to its CTO; reported. */
  keptLocal: Array<{ name: string; reason: SkillMigrationKeptReason }>;
};

/**
 * Moves a project's `.ade/cto/skills/` onto the shelf, tagged with the
 * project. The folder is never changed (an older build still reads it). A
 * second run changes nothing unless a folder skill changed since (an older
 * build edited it): then the shelf's copy follows, when nobody changed that
 * one meanwhile.
 */
export function migrateProjectSkills(args: {
  shelf: SkillShelfHandle;
  projectCtoDir: string;
  projectOrigin: string | null;
  projectScope: string | null;
  logger?: BotServicesLogger | null;
}): SkillMigrationReport {
  const skillsDir = path.join(args.projectCtoDir, "skills");
  const record = readMigrationRecord(args.projectCtoDir);
  const report: SkillMigrationReport = { moved: [], already: [], keptLocal: [] };
  const tag = { projectOrigin: args.projectOrigin, projectScope: args.projectScope };
  let recordChanged = false;
  for (const name of folderSkillNames(skillsDir)) {
    let text: string;
    try {
      text = fs.readFileSync(folderSkillPath(skillsDir, name), "utf8");
    } catch {
      report.keptLocal.push({ name, reason: "unreadable" });
      continue;
    }
    const hash = hashOf(text);
    const moved = record.skills[name];
    if (moved && moved.hash === hash) {
      report.already.push(name);
      continue;
    }
    if (utf8Bytes(text) > CTO_SKILL_MAX_BYTES) {
      report.keptLocal.push({ name, reason: "too_large" });
      continue;
    }
    const onShelf = args.shelf.read(name);
    if (onShelf) {
      const sameText = onShelf.text === text;
      const sameProject = tagScope(onShelf) === tagScope(tag);
      if (sameText && (sameProject || !tagScope(onShelf))) {
        record.skills[name] = { hash, at: new Date().toISOString() };
        recordChanged = true;
        report.already.push(name);
        continue;
      }
      // Ours from an earlier run, edited here by an older build since, and
      // untouched on the shelf: the shelf follows the folder.
      const shelfIsOurs = moved && sameProject && hashOf(onShelf.text) === moved.hash;
      if (!shelfIsOurs) {
        report.keptLocal.push({ name, reason: "name_taken" });
        continue;
      }
      const answer = args.shelf.write({ name, text, ...tag }, onShelf.revision ?? null);
      if (answer !== "saved") {
        report.keptLocal.push({ name, reason: answer === "refused" ? "refused" : "name_taken" });
        continue;
      }
    } else {
      if (args.shelf.count() >= CTO_SKILLS_MAX) {
        report.keptLocal.push({ name, reason: "full" });
        continue;
      }
      const answer = args.shelf.write({ name, text, ...tag });
      if (answer !== "saved") {
        report.keptLocal.push({ name, reason: answer === "refused" ? "full" : "name_taken" });
        continue;
      }
    }
    record.skills[name] = { hash, at: new Date().toISOString() };
    recordChanged = true;
    report.moved.push(name);
  }
  if (recordChanged) writeMigrationRecord(args.projectCtoDir, record);
  if (report.moved.length || report.keptLocal.length) {
    args.logger?.info?.("bots.skills_migrated", {
      moved: report.moved.length,
      already: report.already.length,
      keptLocal: report.keptLocal.map((entry) => `${entry.name}:${entry.reason}`),
    });
  }
  return report;
}
