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
  normalizeNewLaneDefaults,
  type NewLaneDefaults,
} from "../../../shared/laneStart";
import { NO_DEFAULT_LANE_TEMPLATE } from "../../../shared/types";
import type {
  LaneBranchFallbackConfig,
  LaneBranchNaming,
  LaneBranchVarConfig,
  LaneTemplate,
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
// One computer's own names for this project (`device.<id>.<this>`): pattern,
// variables and fallback in one row, so a computer never mixes two schemes.
const COMPUTER_BRANCH_NAMES_KEY = "lanes.branchNames";

function asBranchNaming(value: unknown): LaneBranchNaming | null {
  if (!isRecord(value) || typeof value.branchPattern !== "string") return null;
  const vars = normalizeLaneBranchVarConfigs(value.branchVars);
  return {
    branchPattern: normalizeLaneBranchPattern(value.branchPattern),
    ...(Object.keys(vars).length ? { branchVars: vars } : {}),
    ...(isRecord(value.branchFallback) ? { branchFallback: normalizeLaneBranchFallback(value.branchFallback) } : {}),
  };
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
  const location = (): { scope: string; readScopes: readonly string[]; suffix: string; kind: NewLaneSettingsScope["kind"]; repo: string | null } => {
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
      };
    }
    // Keyed on the path as the platform compares it, so `C:\Repo` and
    // `c:/repo` are the same project on Windows.
    const hash = createHash("sha256").update(pathKeyAcrossDataFolderMove(pathKey(args.projectRoot))).digest("hex").slice(0, 16);
    return { scope: ACCOUNT_SCOPE_ALL, readScopes: [ACCOUNT_SCOPE_ALL], suffix: `.local.${hash}`, kind: "this-computer", repo: null };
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

  const write = (key: string, value: unknown): void => {
    const where = location();
    args.store.set(where.scope, `${key}${where.suffix}`, value);
  };

  const writeTemplates = (templates: LaneTemplate[]): void => {
    write(TEMPLATES_KEY, args.templateSecrets?.split(templates) ?? templates);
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

  /** Per-computer names live under a repository on the account: nowhere else has other computers. */
  const keepsComputerNames = (): boolean => location().kind === "account-repo" && Boolean(args.store.list && args.store.remove);

  const computerBranchNames = (): Array<{ computer: string; naming: LaneBranchNaming }> => {
    if (!keepsComputerNames()) return [];
    const found = new Map<string, LaneBranchNaming>();
    try {
      // The current address first: a renamed repository's older rows only fill gaps.
      for (const scope of location().readScopes) {
        for (const row of args.store.list!(scope)) {
          const split = splitAccountDeviceSettingKey(row.key);
          if (split?.key !== COMPUTER_BRANCH_NAMES_KEY || found.has(split.deviceId)) continue;
          const naming = asBranchNaming(row.value);
          if (naming) found.set(split.deviceId, naming);
        }
      }
    } catch (error) {
      args.logger?.warn("lanes.new_lane_settings.read_failed", {
        key: COMPUTER_BRANCH_NAMES_KEY,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return [...found].map(([computer, naming]) => ({ computer, naming }));
  };

  return {
    scope(): NewLaneSettingsScope {
      const where = location();
      return { kind: where.kind, repo: where.repo };
    },

    /** New lanes moved from the old `ade/` default to `daex/`; no pattern was picked since. */
    branchPatternMovedFromOldDefault(): boolean {
      return oldDefaultBranchPattern();
    },

    /** What every computer shares. Writes start from this; a new lane uses `getDefaultsHere`. */
    getDefaults(): NewLaneDefaults {
      const stored = read(DEFAULTS_KEY);
      const defaults = stored === undefined || stored === null ? legacyDefaults() : normalizeNewLaneDefaults(stored);
      return { ...defaults, branchPattern: savedBranchPattern() ?? DEFAULT_LANE_BRANCH_PATTERN, ...savedBranchVarFields() };
    },

    /** The shared defaults with this computer's own branch names, when it has some. */
    getDefaultsHere(): NewLaneDefaults {
      const { branchPattern, branchVars, branchFallback, ...rest } = this.getDefaults();
      const here = args.computer?.() ?? null;
      const own = here ? computerBranchNames().find((entry) => entry.computer === here)?.naming : undefined;
      return { ...rest, ...(own ?? { branchPattern, ...(branchVars ? { branchVars } : {}), ...(branchFallback ? { branchFallback } : {}) }) };
    },

    /** The computers that name this project's branches their own way; null where none can. */
    getComputerBranchNames(): Array<{ computer: string; naming: LaneBranchNaming }> | null {
      return keepsComputerNames() ? computerBranchNames() : null;
    },

    setComputerBranchNames(computer: string, naming: LaneBranchNaming | null): void {
      const key = accountDeviceSettingKey(computer, COMPUTER_BRANCH_NAMES_KEY);
      if (!key) throw new Error("Name the computer these branch names are for.");
      if (!keepsComputerNames()) {
        throw new AdeExpectedError("This project is saved on this computer only, so its branch names can't differ per computer. Add a remote and sign in first.", "user");
      }
      const where = location();
      if (naming) {
        if (args.store.set(where.scope, key, asBranchNaming(naming)) === false) throw new Error("The branch names weren't saved. Check that you're signed in.");
        return;
      }
      // Every address: an older row of a renamed repository would come back.
      for (const scope of where.readScopes) {
        if (args.store.get(scope, key) !== undefined) args.store.remove!(scope, key);
      }
    },

    /**
     * `patternPicked`: the caller set the branch pattern itself (Settings, the
     * CLI), so even the pattern in effect is stored as a choice. Picking the
     * `daex/` preset after the move from `ade/` keeps it and ends the note.
     *
     * `branchVars` / `branchFallback`: left out keeps the saved value, null
     * clears it. (`next.branchVars` is ignored: a save of the start carries
     * what it read, and must not rewrite them.)
     */
    setDefaults(
      next: NewLaneDefaults,
      options: {
        patternPicked?: boolean;
        branchVars?: Record<string, LaneBranchVarConfig> | null;
        branchFallback?: LaneBranchFallbackConfig | null;
      } = {},
    ): NewLaneDefaults {
      const normalized = normalizeNewLaneDefaults(next);
      const saved = savedBranchPattern();
      // Otherwise only a pattern that differs from the one in effect is a
      // pick; a save of the start or template carries the pattern it was
      // shown, and must not turn the default into a stored choice.
      const picked = options.patternPicked === true || normalized.branchPattern !== (saved ?? DEFAULT_LANE_BRANCH_PATTERN);
      const pattern = picked ? normalized.branchPattern : saved;
      // The combined object keeps a chosen pattern too, for brains that read
      // it from there; without one, an older brain uses its own default.
      write(DEFAULTS_KEY, { start: normalized.start, templateId: normalized.templateId, ...(pattern ? { branchPattern: pattern } : {}) });
      if (picked) {
        // The pattern before the marker: if the marker write fails, a picked
        // `ade/{slug}` reads as the default rather than an unpicked one as a choice.
        write(BRANCH_PATTERN_KEY, normalized.branchPattern);
        write(BRANCH_PATTERN_CHOSEN_KEY, true);
      }
      if (options.branchVars !== undefined) {
        const vars = normalizeLaneBranchVarConfigs(options.branchVars);
        write(BRANCH_VARS_KEY, Object.keys(vars).length ? vars : null);
      }
      if (options.branchFallback !== undefined) {
        write(BRANCH_FALLBACK_KEY, options.branchFallback ? normalizeLaneBranchFallback(options.branchFallback) : null);
      }
      return { ...normalized, branchPattern: pattern ?? DEFAULT_LANE_BRANCH_PATTERN, ...savedBranchVarFields() };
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
          write(DEFAULTS_KEY, legacyChoices);
          adopted.defaults = true;
        }
        if (legacy.templates?.length && read(TEMPLATES_KEY) == null) {
          writeTemplates(legacy.templates);
          adopted.templates = true;
        }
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
