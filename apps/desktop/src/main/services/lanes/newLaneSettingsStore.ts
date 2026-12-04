import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  ACCOUNT_SCOPE_ALL,
  accountDeviceSettingKey,
  accountRepoScopeKey,
  splitAccountDeviceSettingKey,
} from "../../../shared/accountSettingsScope";
import {
  DEFAULT_LANE_BRANCH_PATTERN,
  LEGACY_LANE_BRANCH_PATTERN,
  normalizeLaneBranchFallback,
  normalizeLaneBranchPattern,
  normalizeLaneBranchVarConfigs,
} from "../../../shared/laneBranchName";
import {
  DEFAULT_LANE_START,
  isSavableDefaultLaneStart,
  normalizeLaneStart,
  normalizeNewLaneDefaults,
  sameLaneStart,
  type LaneStart,
  type NewLaneDefaults,
} from "../../../shared/laneStart";
import { NO_DEFAULT_LANE_TEMPLATE } from "../../../shared/types";
import type {
  LaneBranchFallbackConfig,
  LaneBranchNames,
  LaneBranchNaming,
  LaneBranchVarConfig,
  LaneTemplate,
  NewLaneProjects,
  NewLaneSettingsScope,
  ProjectConfigSnapshot,
} from "../../../shared/types";
import { canonicalGitOriginUrl } from "../github/githubSshAlias";
import type { Logger } from "../logging/logger";
import { AdeExpectedError } from "../../../shared/expectedError";
import { createLaneTemplateSecrets, type LaneTemplateSecrets } from "./laneTemplateSecrets";
import { readGitOriginUrlFromConfigOrGit } from "../projects/recentProjectSummary";
import { pathKey } from "../shared/pathCompare";
import { repositoryKeysOnThisComputer } from "../../../../../ade-cli/src/services/projects/accountProjectAliases";
import { getSharedAccountAuthService } from "../../../../../ade-cli/src/services/account/sharedAccountAuthService";
import { pathKeyAcrossDataFolderMove } from "../../../shared/adeDirNames";

/** The slice of the brain's account settings store this module needs. */
export type NewLaneAccountStore = {
  get(scope: string, key: string): unknown;
  set(scope: string, key: string, value: unknown): unknown;
  /** Only an account store has these: they hold what differs per computer. */
  list?(scope: string): ReadonlyArray<{ key: string; value: unknown }>;
  remove?(scope: string, key: string): unknown;
};

/**
 * A stand-in for the account store on a brain that has none (a `--no-sync`
 * dev brain, a signed-out machine): the same rows in one JSON file under the
 * project's `.ade` folder, so choices still save, on this computer only.
 */
export function createFileNewLaneAccountStore(filePath: string): NewLaneAccountStore {
  // A missing file is an empty store. Any other read or parse failure throws,
  // so a write never replaces a damaged file with a single key.
  const readAll = (): Record<string, unknown> => {
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return {};
      throw error;
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`New-lane settings file is not a JSON object: ${filePath}`);
    }
    return parsed as Record<string, unknown>;
  };
  return {
    get: (scope, key) => readAll()[`${scope}|${key}`],
    set: (scope, key, value) => {
      const next = { ...readAll(), [`${scope}|${key}`]: value };
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
      fs.renameSync(tmp, filePath);
      return true;
    },
  };
}

/**
 * The per-computer settings ADE used before new-lane settings followed the
 * account, read from the project config: the fallback until the account holds
 * a value.
 */
export function legacyNewLaneSettingsFromConfig(snapshot: ProjectConfigSnapshot): {
  baseSource: "local" | "remote" | null;
  defaultTemplateId: string | null;
  templates: LaneTemplate[] | null;
} {
  const defaultTemplate = snapshot.effective.defaultLaneTemplate;
  const localIds = new Set((snapshot.local.laneTemplates ?? []).map((template) => template.id));
  const localTemplates = (snapshot.effective.laneTemplates ?? []).filter((template) => localIds.has(template.id));
  return {
    baseSource: snapshot.effective.git?.newLaneBaseSource ?? null,
    defaultTemplateId: defaultTemplate && defaultTemplate !== NO_DEFAULT_LANE_TEMPLATE ? defaultTemplate : null,
    templates: localTemplates.length > 0 ? localTemplates : null,
  };
}

const DEFAULTS_KEY = "lanes.newLaneDefaults";
// The branch pattern has a key of its own: a brain from before patterns
// writes the whole `DEFAULTS_KEY` object back in its old shape
// (`{ start, templateId }`), which would drop the pattern for every machine.
const BRANCH_PATTERN_KEY = "lanes.newLaneBranchPattern";
// Set (true) when a person picks a pattern on a version that knows `daex/`.
// Before that, every app wrote the then-default `ade/{slug}` with any save,
// so a stored `ade/{slug}` without this marker is the old default, not a
// choice, and reads as "no pattern" (the default). Filed beside the pattern,
// so every machine on the account reads the same answer.
const BRANCH_PATTERN_CHOSEN_KEY = "lanes.newLaneBranchPatternChosen";
const TEMPLATES_KEY = "lanes.templates";
// The pattern's custom variables and the empty-variable fallback, each under
// its own key for the same reason as the pattern: an older brain rewrites
// `DEFAULTS_KEY` in its own shape and would drop them.
const BRANCH_VARS_KEY = "lanes.newLaneBranchVars";
const BRANCH_FALLBACK_KEY = "lanes.newLaneBranchFallback";
// Pattern, variables and fallback in one row, so a place never mixes two
// schemes. In the `all` scope: the names every project uses. As
// `device.<id>.<this>`, in `all` or under a repository: one computer's own.
const BRANCH_NAMES_KEY = "lanes.branchNames";
// Where new lanes start in every project (`all` scope). A project that follows
// it keeps its last start in `DEFAULTS_KEY` for older versions, with
// `startFollowsAll` beside it.
const START_KEY = "lanes.newLaneStart";
// Older versions read only a project's own rows, so a project that follows every
// project keeps a copy there. These hold what was copied: rows that still match
// are a copy, and rows that differ were changed on an older version, for this
// project. (That version also drops `startFollowsAll` with any save.)
const START_COPY_KEY = "lanes.newLaneStartCopy";
const BRANCH_NAMES_COPY_KEY = "lanes.branchNamesCopy";

function asBranchNaming(value: unknown): LaneBranchNaming | null {
  if (!isRecord(value) || typeof value.branchPattern !== "string") return null;
  const vars = normalizeLaneBranchVarConfigs(value.branchVars);
  return {
    branchPattern: normalizeLaneBranchPattern(value.branchPattern),
    ...(Object.keys(vars).length ? { branchVars: vars } : {}),
    ...(isRecord(value.branchFallback) ? { branchFallback: normalizeLaneBranchFallback(value.branchFallback) } : {}),
  };
}

function sameNaming(a: LaneBranchNaming | undefined, b: LaneBranchNaming | undefined): boolean {
  return JSON.stringify(asBranchNaming(a)) === JSON.stringify(asBranchNaming(b));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function asTemplates(value: unknown): LaneTemplate[] | null {
  if (!Array.isArray(value)) return null;
  return value.filter(
    (entry): entry is LaneTemplate => isRecord(entry) && typeof entry.id === "string" && entry.id.trim().length > 0
      && typeof entry.name === "string",
  );
}

/**
 * Where a project's new-lane settings live: its defaults (where new lanes
 * start, which template they get) and its lane templates.
 *
 * They are account settings filed under the repository (`repo:<origin>`), so
 * changing them on one computer changes them on every computer and phone that
 * opens the same repository. A project with no remote has no identity another
 * computer could match, so its settings are filed under a key derived from
 * this checkout's path and in practice stay on this computer.
 *
 * Before anything is stored, the defaults fall back to the project's old
 * per-computer settings (`git.newLaneBaseSource`, `defaultLaneTemplate`,
 * `laneTemplates` in `.ade/local.yaml`), so nobody loses a choice they made.
 */
export function createNewLaneSettingsStore(args: {
  projectRoot: string;
  store: NewLaneAccountStore;
  /** False when `store` is the per-computer file stand-in rather than the account. */
  accountBacked?: boolean;
  readOriginUrl: () => string | null;
  /** Which computer this is, as `setComputerBranchNames` names it; null when unknown. */
  computer?: () => string | null;
  /** Keeps keys and passwords inside templates on this computer. Only for an account-backed store. */
  templateSecrets?: LaneTemplateSecrets | null;
  legacy: () => {
    baseSource?: "local" | "remote" | null;
    defaultTemplateId?: string | null;
    templates?: LaneTemplate[] | null;
  };
  logger?: Pick<Logger, "warn"> | null;
}) {
  const location = (): {
    scope: string;
    readScopes: readonly string[];
    suffix: string;
    kind: NewLaneSettingsScope["kind"];
    repo: string | null;
    signedIn: boolean;
  } => {
    let origin: string | null = null;
    try {
      origin = args.readOriginUrl();
    } catch (error) {
      args.logger?.warn("lanes.new_lane_settings.origin_read_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      origin = null;
    }
    const own = accountRepoScopeKey(origin);
    if (own) {
      // The repository's keys (`repositoryKeys`): saved to its current
      // address, read from every address this computer proved (a rename).
      const status = getSharedAccountAuthService().getStatus();
      const keys = repositoryKeysOnThisComputer(own, status.signedIn ? status.userId ?? null : null);
      const repoScope = keys.write;
      return {
        scope: repoScope,
        readScopes: keys.read,
        suffix: "",
        kind: args.accountBacked === false ? "this-computer" : "account-repo",
        repo: repoScope.slice("repo:".length),
        signedIn: status.signedIn,
      };
    }
    // Keyed on the path as the platform compares it, so `C:\Repo` and
    // `c:/repo` are the same project on Windows.
    const hash = createHash("sha256").update(pathKeyAcrossDataFolderMove(pathKey(args.projectRoot))).digest("hex").slice(0, 16);
    return { scope: ACCOUNT_SCOPE_ALL, readScopes: [ACCOUNT_SCOPE_ALL], suffix: `.local.${hash}`, kind: "this-computer", repo: null, signedIn: false };
  };

  const read = (key: string): unknown => {
    const where = location();
    try {
      // The first address holding the setting wins: the current one first.
      for (const scope of where.readScopes) {
        const value = args.store.get(scope, `${key}${where.suffix}`);
        if (value !== undefined) return value;
      }
      return undefined;
    } catch (error) {
      args.logger?.warn("lanes.new_lane_settings.read_failed", {
        key,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  };

  const save = (scope: string, key: string, value: unknown): void => {
    if (args.store.set(scope, key, value) === false) {
      throw new AdeExpectedError("This wasn't saved to your account. Check that you're signed in.", "user");
    }
  };

  const write = (key: string, value: unknown): void => {
    const where = location();
    save(where.scope, `${key}${where.suffix}`, value);
  };

  const writeChanged = (key: string, value: unknown): void => {
    if (JSON.stringify(read(key) ?? null) !== JSON.stringify(value ?? null)) write(key, value);
  };

  const writeTemplates = (templates: LaneTemplate[]): void => {
    const split = args.templateSecrets?.split(templates, asTemplates(read(TEMPLATES_KEY)) ?? []);
    write(TEMPLATES_KEY, split?.clean ?? templates);
    // After the account took them: a refused save must not lose the secrets here.
    split?.keepSecrets();
  };

  const legacyDefaults = (): NewLaneDefaults => {
    const legacy = args.legacy();
    return {
      start: { ...DEFAULT_LANE_START, on: legacy.baseSource === "local" ? "local" : "remote" },
      templateId: legacy.defaultTemplateId?.trim() || null,
      branchPattern: DEFAULT_LANE_BRANCH_PATTERN,
    };
  };

  /**
   * The pattern a person saved, or null to follow the default. Its own key
   * first, then the copy in the combined object (saved before the key
   * existed). Exactly `ade/{slug}` without the marker is the old default.
   * An older app that saves writes back the pattern it read, or `ade/{slug}`
   * when it had none; once the marker exists, that `ade/{slug}` reads as a choice.
   */
  const storedBranchPattern = (): string | null => {
    const own = read(BRANCH_PATTERN_KEY);
    const combined = read(DEFAULTS_KEY);
    return typeof own === "string" ? own : isRecord(combined) && typeof combined.branchPattern === "string" ? combined.branchPattern : null;
  };
  /** The stored pattern is the old `ade/{slug}` default, so it reads as the new one. */
  const oldDefaultBranchPattern = (): boolean =>
    storedBranchPattern() === LEGACY_LANE_BRANCH_PATTERN && read(BRANCH_PATTERN_CHOSEN_KEY) !== true;
  const savedBranchPattern = (): string | null => {
    const raw = storedBranchPattern();
    if (raw === null || oldDefaultBranchPattern()) return null;
    return normalizeLaneBranchPattern(raw);
  };
  /** The saved variable configs and fallback, only the parts that are set (older rows have none). */
  const savedBranchVarFields = (): Pick<NewLaneDefaults, "branchVars" | "branchFallback"> => {
    const vars = normalizeLaneBranchVarConfigs(read(BRANCH_VARS_KEY));
    const fallbackRaw = read(BRANCH_FALLBACK_KEY);
    return {
      ...(Object.keys(vars).length ? { branchVars: vars } : {}),
      ...(fallbackRaw && typeof fallbackRaw === "object" ? { branchFallback: normalizeLaneBranchFallback(fallbackRaw) } : {}),
    };
  };

  /** Only a repository on the account has other computers and other projects to share with. */
  const onAccount = (): boolean => location().kind === "account-repo" && Boolean(args.store.list && args.store.remove);

  const readAll = (key: string): unknown => {
    if (!onAccount()) return undefined;
    try {
      return args.store.get(ACCOUNT_SCOPE_ALL, key);
    } catch (error) {
      args.logger?.warn("lanes.new_lane_settings.read_failed", { key, error: error instanceof Error ? error.message : String(error) });
      return undefined;
    }
  };

  /** Every address: an older row of a renamed repository would come back. */
  const removeFrom = (scopes: readonly string[], key: string): void => {
    for (const scope of scopes) {
      if (args.store.get(scope, key) !== undefined && args.store.remove!(scope, key) === false) {
        throw new AdeExpectedError("This wasn't removed from your account. Check that you're signed in.", "user");
      }
    }
  };

  /** The computers with names of their own in these scopes; the first scope wins. Null: it uses the shared names here. */
  const computerRows = (scopes: readonly string[]): Map<string, LaneBranchNaming | null> => {
    const found = new Map<string, LaneBranchNaming | null>();
    if (!onAccount()) return found;
    try {
      for (const scope of scopes) {
        for (const row of args.store.list!(scope)) {
          const split = splitAccountDeviceSettingKey(row.key);
          if (split?.key !== BRANCH_NAMES_KEY || found.has(split.deviceId)) continue;
          const naming = asBranchNaming(row.value);
          if (naming) found.set(split.deviceId, isRecord(row.value) && row.value.followsShared === true ? null : naming);
        }
      }
    } catch (error) {
      args.logger?.warn("lanes.new_lane_settings.read_failed", {
        key: BRANCH_NAMES_KEY,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return found;
  };

  /** `sharing`: computers that use the shared names here, whatever they use in other projects. */
  const writeComputerRows = (
    scope: string,
    readScopes: readonly string[],
    computers: LaneBranchNames["computers"],
    sharing: { computers: readonly string[]; naming: LaneBranchNaming } | null = null,
  ): void => {
    for (const computer of computerRows(readScopes).keys()) {
      if (!computers.some((entry) => entry.computer === computer) && !sharing?.computers.includes(computer)) {
        removeFrom(readScopes, accountDeviceSettingKey(computer, BRANCH_NAMES_KEY)!);
      }
    }
    const here = computerRows(readScopes);
    for (const computer of sharing?.computers ?? []) {
      // The names are for versions that don't know `followsShared`.
      if (here.get(computer) !== null) save(scope, accountDeviceSettingKey(computer, BRANCH_NAMES_KEY)!, { ...asBranchNaming(sharing!.naming), followsShared: true });
    }
    for (const { computer, naming } of computers) {
      const key = accountDeviceSettingKey(computer, BRANCH_NAMES_KEY);
      if (!key) throw new Error("Name the computer these branch names are for.");
      const next = asBranchNaming(naming);
      if (JSON.stringify(args.store.get(scope, key)) !== JSON.stringify(next)) save(scope, key, next);
    }
  };

  /** The names saved for this project, or null when it has none of its own. */
  const projectBranchNaming = (): LaneBranchNaming | null => {
    const pattern = savedBranchPattern();
    const fields = savedBranchVarFields();
    if (pattern === null && Object.keys(fields).length === 0) return null;
    const naming = { branchPattern: pattern ?? DEFAULT_LANE_BRANCH_PATTERN, ...fields };
    const copy = asBranchNaming(readAll(BRANCH_NAMES_KEY)) ? asBranchNaming(read(BRANCH_NAMES_COPY_KEY)) : null;
    return copy && sameNaming(copy, naming) ? null : naming;
  };
  const allBranchNaming = (): LaneBranchNaming | null => asBranchNaming(readAll(BRANCH_NAMES_KEY));

  /**
   * First with a value wins: this project on the computer, this project, the
   * computer, every project, the default.
   */
  const branchNames = (): LaneBranchNames & { projects: NewLaneProjects } => {
    const project = projectBranchNaming();
    const here = computerRows(location().readScopes);
    const computers = project ? here : new Map([...computerRows([ACCOUNT_SCOPE_ALL]), ...here]);
    return {
      projects: project || here.size ? "this" : "all",
      everywhere: project ?? allBranchNaming() ?? { branchPattern: DEFAULT_LANE_BRANCH_PATTERN },
      computers: [...computers].flatMap(([computer, naming]) => naming ? [{ computer, naming }] : []),
    };
  };

  /** Where this project's lanes start when it has a start of its own, saved or from its old config. */
  const projectStart = (): LaneStart | null => {
    const stored = read(DEFAULTS_KEY);
    if (stored === undefined || stored === null) return args.legacy().baseSource ? legacyDefaults().start : null;
    if (isRecord(stored) && stored.startFollowsAll === true) return null;
    const { start } = normalizeNewLaneDefaults(stored);
    const copy = normalizeLaneStart(read(START_COPY_KEY));
    return copy && sameLaneStart(copy, start) ? null : start;
  };
  const allStart = (): LaneStart | null => {
    const start = normalizeLaneStart(readAll(START_KEY));
    return start && isSavableDefaultLaneStart(start) ? start : null;
  };

  return {
    scope(): NewLaneSettingsScope {
      const where = location();
      return { kind: where.kind, repo: where.repo };
    },

    /** New lanes moved from the old `ade/` default to `daex/`; no pattern was picked since. */
    branchPatternMovedFromOldDefault(): boolean {
      return oldDefaultBranchPattern() && !allBranchNaming();
    },

    /** Whether this account can share these settings with its other projects. */
    canShareWithProjects(): boolean {
      return onAccount() && location().signedIn;
    },

    /** Which projects this project's start is shared with. */
    startProjects(): NewLaneProjects {
      return projectStart() ? "this" : "all";
    },

    /** What every computer shares. Writes start from this; a new lane uses `getDefaultsHere`. */
    getDefaults(): NewLaneDefaults {
      const stored = read(DEFAULTS_KEY);
      const defaults = stored === undefined || stored === null ? legacyDefaults() : normalizeNewLaneDefaults(stored);
      return { start: projectStart() ?? allStart() ?? DEFAULT_LANE_START, templateId: defaults.templateId, ...branchNames().everywhere };
    },

    /** This computer, as its own branch names are saved for it. */
    computer(): string | null {
      return args.computer?.() ?? null;
    },

    /** The shared defaults with this computer's own branch names, when it has some. */
    getDefaultsHere(): NewLaneDefaults {
      const { start, templateId, ...everywhere } = this.getDefaults();
      const here = this.computer();
      const own = here ? branchNames().computers.find((entry) => entry.computer === here)?.naming : undefined;
      return { start, templateId, ...(own ?? everywhere) };
    },

    /** The shared branch names and the computers that differ; null for a project kept on this computer. */
    getBranchNames(): (LaneBranchNames & { projects: NewLaneProjects }) | null {
      return onAccount() ? branchNames() : null;
    },

    /**
     * Replaces the branch names, for every project or for this one. For every
     * project, this project follows them too; other projects keep theirs.
     */
    setBranchNames({ projects, everywhere, computers }: LaneBranchNames & { projects: NewLaneProjects }): void {
      if (!onAccount()) {
        throw new AdeExpectedError("This project is saved on this computer only, so its branch names can't differ per computer. Add a remote and sign in first.", "user");
      }
      const where = location();
      if (projects === "this") {
        const before = branchNames();
        const sameNames = sameNaming(before.everywhere, everywhere);
        const sameComputers = before.computers.length === computers.length
          && before.computers.every((entry) => sameNaming(entry.naming, computers.find(({ computer }) => computer === entry.computer)?.naming));
        // "Only this project" with nothing else changed takes every line as it is.
        const switching = before.projects === "all" && sameNames && sameComputers;
        if (!projectBranchNaming() && !switching && sameNames) {
          // Only what changed is this project's: the other computers keep
          // following what they use in every project.
          const here = computerRows(where.readScopes);
          const followed = computerRows([ACCOUNT_SCOPE_ALL]);
          const changed = computers.filter(({ computer, naming }) => here.has(computer) || !sameNaming(followed.get(computer) ?? undefined, naming));
          // One taken off the list shares these names here, whatever it uses elsewhere.
          const left = [...followed.keys()].filter((id) => !computers.some((entry) => entry.computer === id));
          writeComputerRows(where.scope, where.readScopes, changed, { computers: left, naming: everywhere });
          return;
        }
        this.setDefaults(
          { ...this.getDefaults(), branchPattern: everywhere.branchPattern },
          { patternPicked: true, branchVars: everywhere.branchVars ?? null, branchFallback: everywhere.branchFallback ?? null },
        );
        writeComputerRows(where.scope, where.readScopes, computers);
        return;
      }
      if (!where.signedIn) throw new AdeExpectedError("Sign in to share branch names with your other projects.", "user");
      const before = branchNames();
      const naming = asBranchNaming(everywhere)!;
      const sameComputers = before.computers.length === computers.length
        && before.computers.every((entry) => sameNaming(entry.naming, computers.find(({ computer }) => computer === entry.computer)?.naming));
      // A change to one computer leaves the shared names alone: another computer may have just changed them.
      // With nothing else changed, the person picked the names in effect, which makes them a choice.
      if (before.projects !== "all" || !sameNaming(before.everywhere, naming) || (sameComputers && !allBranchNaming())) {
        save(ACCOUNT_SCOPE_ALL, BRANCH_NAMES_KEY, naming);
        writeChanged(BRANCH_NAMES_COPY_KEY, naming);
        writeChanged(BRANCH_PATTERN_KEY, naming.branchPattern);
        writeChanged(BRANCH_PATTERN_CHOSEN_KEY, true);
        writeChanged(BRANCH_VARS_KEY, naming.branchVars ?? null);
        writeChanged(BRANCH_FALLBACK_KEY, naming.branchFallback ?? null);
        const combined = read(DEFAULTS_KEY);
        if (isRecord(combined)) writeChanged(DEFAULTS_KEY, { ...combined, branchPattern: naming.branchPattern });
      }
      writeComputerRows(ACCOUNT_SCOPE_ALL, [ACCOUNT_SCOPE_ALL], computers);
      writeComputerRows(where.scope, where.readScopes, []);
    },

    /**
     * `patternPicked`: the caller set the branch pattern itself (Settings, the
     * CLI), so even the pattern in effect is stored as a choice. Picking the
     * `daex/` preset after the move from `ade/` keeps it and ends the note.
     *
     * `branchVars` / `branchFallback`: left out keeps the saved value, null
     * clears it. (`next.branchVars` is ignored: a save of the start carries
     * what it read, and must not rewrite them.)
     *
     * `startProjects`: who `next.start` is for. Left out, a changed start is
     * this project's own.
     */
    setDefaults(
      next: NewLaneDefaults,
      options: {
        patternPicked?: boolean;
        branchVars?: Record<string, LaneBranchVarConfig> | null;
        branchFallback?: LaneBranchFallbackConfig | null;
        startProjects?: NewLaneProjects;
      } = {},
    ): NewLaneDefaults {
      const normalized = normalizeNewLaneDefaults(next);
      const before = this.getDefaults();
      const saved = savedBranchPattern();
      // Otherwise only a pattern that differs from the one in effect is a
      // pick; a save of the start or template carries the pattern it was
      // shown, and must not turn the default into a stored choice.
      let picked = options.patternPicked === true || normalized.branchPattern !== before.branchPattern;
      let { branchVars, branchFallback } = options;
      const all = allBranchNaming();
      if (all && !projectBranchNaming() && (picked || branchVars !== undefined || branchFallback !== undefined)) {
        // The project followed every project's names and now gets its own:
        // the parts this save leaves out stay as they were.
        picked = true;
        branchVars = branchVars === undefined ? all.branchVars ?? null : branchVars;
        branchFallback = branchFallback === undefined ? all.branchFallback ?? null : branchFallback;
      }
      const pattern = picked ? normalized.branchPattern : saved;
      const startFollowsAll = options.startProjects
        ? options.startProjects === "all"
        : !projectStart() && sameLaneStart(normalized.start, before.start);
      if (options.startProjects === "all") {
        if (!this.canShareWithProjects()) throw new AdeExpectedError("Sign in to share this with your other projects.", "user");
        save(ACCOUNT_SCOPE_ALL, START_KEY, normalized.start);
      }
      // The combined object keeps a chosen pattern too, for brains that read
      // it from there; without one, an older brain uses its own default.
      write(DEFAULTS_KEY, {
        start: normalized.start,
        templateId: normalized.templateId,
        ...(pattern ? { branchPattern: pattern } : {}),
        ...(startFollowsAll ? { startFollowsAll: true } : {}),
      });
      writeChanged(START_COPY_KEY, startFollowsAll ? normalized.start : null);
      // From here on this project's rows are its own names, not a copy.
      if (picked || branchVars !== undefined || branchFallback !== undefined) writeChanged(BRANCH_NAMES_COPY_KEY, null);
      if (picked) {
        // The pattern before the marker: if the marker write fails, a picked
        // `ade/{slug}` reads as the default rather than an unpicked one as a choice.
        write(BRANCH_PATTERN_KEY, normalized.branchPattern);
        write(BRANCH_PATTERN_CHOSEN_KEY, true);
      }
      if (branchVars !== undefined) {
        const vars = normalizeLaneBranchVarConfigs(branchVars);
        write(BRANCH_VARS_KEY, Object.keys(vars).length ? vars : null);
      }
      if (branchFallback !== undefined) {
        write(BRANCH_FALLBACK_KEY, branchFallback ? normalizeLaneBranchFallback(branchFallback) : null);
      }
      return this.getDefaults();
    },

    /** The account copy of this project's templates; the old per-computer list until one is saved. */
    getTemplates(): LaneTemplate[] {
      const saved = asTemplates(read(TEMPLATES_KEY));
      if (!saved) return args.legacy().templates ?? [];
      return args.templateSecrets?.join(saved) ?? saved;
    },

    setTemplates(templates: LaneTemplate[]): void {
      writeTemplates(templates);
    },

    /**
     * Write the old per-computer choices to the account once, where the
     * account has none yet (account project plan, slice Y2). Call after the
     * account store has synced, so another computer's choice is known. Only
     * an account-backed store under a repository does this; never throws.
     */
    adoptLegacySettings(): { defaults: boolean; templates: boolean } {
      const adopted = { defaults: false, templates: false };
      if (location().kind !== "account-repo") return adopted;
      try {
        const legacy = args.legacy();
        if ((legacy.baseSource || legacy.defaultTemplateId?.trim()) && read(DEFAULTS_KEY) == null) {
          // Without the pattern: nobody chose one, so the project keeps
          // following the default (it moved from `ade/` to `daex/`).
          const { branchPattern: _unchosen, ...legacyChoices } = legacyDefaults();
          write(DEFAULTS_KEY, { ...legacyChoices, ...(legacy.baseSource ? {} : { startFollowsAll: true }) });
          if (!legacy.baseSource) writeChanged(START_COPY_KEY, legacyChoices.start);
          adopted.defaults = true;
        }
        if (legacy.templates?.length && read(TEMPLATES_KEY) == null) {
          writeTemplates(legacy.templates);
          adopted.templates = true;
        }
        // Reading them keeps the keys older versions shared on this computer too.
        this.getTemplates();
      } catch (error) {
        args.logger?.warn("lanes.new_lane_settings.adopt_failed", { error: error instanceof Error ? error.name : "unknown" });
      }
      return adopted;
    },
  };
}

export type NewLaneSettingsStore = ReturnType<typeof createNewLaneSettingsStore>;

/**
 * The project's canonical origin URL, read at most once a minute. Every
 * account-repo settings read resolves its storage key from the origin, and a
 * remote changes rarely.
 */
export function createCachedProjectOriginReader(
  projectRoot: string,
  readOriginUrl?: () => string | null,
): () => string | null {
  const readOrigin = readOriginUrl ?? (() => canonicalGitOriginUrl(readGitOriginUrlFromConfigOrGit(projectRoot)));
  let origin: { value: string | null; at: number } | null = null;
  return () => {
    const now = Date.now();
    if (!origin || now - origin.at > 60_000) origin = { value: readOrigin(), at: now };
    return origin.value;
  };
}

/**
 * A project's new-lane settings as every host builds them: in the account
 * store, per repository, when the host has one; otherwise in
 * `<adeDir>/new-lane-settings.json` on this computer. The project's old
 * per-computer config is the fallback until something is saved.
 */
export function createProjectNewLaneSettings(args: {
  projectRoot: string;
  adeDir: string;
  accountStore?: NewLaneAccountStore | null;
  projectConfigService: { get(): ProjectConfigSnapshot };
  logger: Pick<Logger, "warn">;
  /** The host's own origin reader (the desktop's is cached and never starts git). */
  readOriginUrl?: () => string | null;
  /** Which computer this is (`createNewLaneSettingsStore`). */
  computer?: () => string | null;
}): NewLaneSettingsStore {
  const readOriginUrl = createCachedProjectOriginReader(args.projectRoot, args.readOriginUrl);
  return createNewLaneSettingsStore({
    projectRoot: args.projectRoot,
    store: args.accountStore ?? createFileNewLaneAccountStore(path.join(args.adeDir, "new-lane-settings.json")),
    accountBacked: Boolean(args.accountStore),
    templateSecrets: args.accountStore
      ? createLaneTemplateSecrets(path.join(args.adeDir, "secrets", "lane-template-secrets.json"))
      : null,
    readOriginUrl,
    computer: args.computer,
    legacy: () => legacyNewLaneSettingsFromConfig(args.projectConfigService.get()),
    logger: args.logger,
  });
}
