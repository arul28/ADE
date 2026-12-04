import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { ACCOUNT_SCOPE_ALL, accountDeviceSettingKey, accountRepoScopeKey } from "../../../shared/accountSettingsScope";
import type { RepositoryKeys } from "../../../shared/repositoryAliases";
import { repositoryKeysOnThisComputer } from "../../../../../ade-cli/src/services/projects/accountProjectAliases";
import type { ProjectConfigAccountNotice, ProjectConfigFile } from "../../../shared/types";
import {
  buildCollectionKeys,
  buildStaticKeys,
  isRecord,
  PROJECT_CONFIG_ACCOUNT_COLLECTION_PREFIXES,
  type MovedKey,
  type ProjectConfigRules,
} from "./projectConfigAccountKeys";

/**
 * Settings in `.ade/local.yaml` that follow the ADE account (account project
 * plan, slices Y2 to Y4; the list is in `projectConfigAccountKeys.ts`). Each
 * is one account row under the project's repository (`repo:<origin>`), so
 * every computer that opens the repository uses the same value.
 *
 * - Read: the account row, when there is one, replaces the file's value.
 * - Write: a value a person changed goes to the account; a value they
 *   cleared is deleted there. The file still gets the account's values for
 *   one release, so an older ADE process on this computer sees them too.
 * - Move: once the account has synced, a value only the file has is written
 *   to the account (write-if-absent). A different value already in the
 *   account wins; this computer's value is kept in a notice the person can
 *   apply. A set-like list is joined instead. Then the file gets the
 *   account's values (`mirror`).
 * - A value deleted on another computer is deleted here too, but only when
 *   this computer's copy came from the account (`mirrored`); a value this
 *   computer never shared still moves.
 * - A value with a credential-shaped key, a folder on this computer, or over
 *   the size cap stays in the file, with a notice that says why.
 * - Signed out, no account store, or a project with no remote: none of
 *   this; the file is the setting, as before.
 * - A setting with a `home` (`projectConfigAccountKeys.ts`) is saved for the
 *   whole account or for one computer. It is never moved up from a file: only a person's change writes its row. A value for
 *   the whole account or one computer needs no remote.
 *
 * Logs carry key names only, never values.
 */

/** The account settings store as this layer uses it. */
export type ProjectConfigAccountBackend = {
  get(scope: string, key: string): unknown;
  /** False when the write was refused (signed out, account switched). */
  set(scope: string, key: string, value: unknown): unknown;
  /** False when the delete was refused. */
  remove(scope: string, key: string): unknown;
  /** The rows of a scope, to find a collection's items. */
  list(scope: string): ReadonlyArray<{ key: string }>;
  /** Keys some computer deleted, so a stale copy does not come back. */
  deletedKeys(scope: string): ReadonlyArray<{ key: string }>;
  /** Changes whenever the rows may have changed; absent means the store cannot say. */
  revision?(): number;
};

type PendingConflict = { row: string; localValue: unknown };
/** A value this computer's move wrote to a row the account did not have. */
type FirstWrite = { row: string; value: unknown; at: number };

/**
 * How long a first write is watched. Two computers that move at the same time
 * can both find a row missing and both write it; the account keeps the last
 * write. The store has no write-if-absent, so the losing computer finds out
 * when the other write reaches it (a sync, seconds to minutes later) and keeps
 * its value in a notice instead of losing it.
 */
const FIRST_WRITE_WATCH_MS = 60 * 60_000;
type LayerState = {
  /** The account these rows belong to; another account starts afresh. */
  account: string | null;
  /**
   * The repository scope (`repo:<origin>`) the notices and mirror marks
   * belong to: after the origin changes, an old notice must not write its
   * value into the new repository's row.
   */
  scope: string | null;
  /**
   * The first move for this account has run. Until then the file is the
   * setting: an account value written over the file earlier (by a read or a
   * save) would lose this computer's value before the move could join it or
   * keep it in a notice.
   */
  moved: boolean;
  conflicts: PendingConflict[];
  /** Rows whose value in this computer's file came from the account. */
  mirrored: string[];
  /**
   * The account value each mirrored row was given (without this computer's
   * own parts). A file that no longer holds it was edited here (signed out,
   * say), so that row is this computer's own again.
   */
  mirroredValues: Record<string, unknown>;
  firstWrites: FirstWrite[];
};

/** Which projects and computers a save of a setting changes now. */
export type ProjectSettingReach = "everywhere" | "project" | "computer" | "project-here";

/** The account row a homed setting's value comes from. */
type HomedRow = { scope: string; key: string; value: unknown };

type Logger = {
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
};

type Target = {
  backend: ProjectConfigAccountBackend;
  /** Where writes go: the repository's current address (`RepositoryKeys.write`). */
  scope: string;
  /**
   * The repository's keys (`shared/repositoryAliases.ts`): rows are read
   * from every proved address, the first holding a row (or its deletion)
   * winning, so a rename keeps the settings and an older copy under an old
   * address never replaces a newer one.
   */
  keys: RepositoryKeys;
  account: string;
  /** False for a project with no remote: `scope` and `keys` are empty then. */
  hasRepo: boolean;
  /** Rows whose winning answer is a deletion, read once per operation. */
  deleted: Set<string>;
  /** Each address's deleted rows, read once per operation. */
  deletedAt: ReadonlyMap<string, ReadonlySet<string>>;
};

export function createProjectConfigAccountLayer(args: {
  /** The account settings store, or null while signed out or without one. */
  backend: () => ProjectConfigAccountBackend | null;
  /** The signed-in account, or null. */
  accountUserId: () => string | null;
  /** The project's origin URL, or null when it has no remote. */
  readOriginUrl: () => string | null;
  /** This computer in a per-computer key (its sync device id, or DAEX Cloud's); null until known. */
  computer?: () => string | null;
  /** Follow only what no project owns: this computer's own settings and the account's (personal chats and scouts). */
  noProject?: boolean;
  /** Per-project, per-computer state: the notices waiting for the person. */
  statePath: string;
  /** The service's own coercion and validation; values from the account pass through them. */
  rules: ProjectConfigRules;
  logger: Logger;
}) {
  // Every snapshot read coerces and checks each value; the answers repeat,
  // so they are kept briefly (a folder that appears is seen within seconds).
  const rules = memoizedRules(args.rules);
  const allKeys = buildStaticKeys(rules).filter((key) => !args.noProject || key.home);
  /** Settings with one row per repository. */
  const staticKeys = allKeys.filter((key) => !key.home);
  const homedKeys = allKeys.filter((key) => key.home);

  // A store read that throws falls back to the file. It runs on every
  // snapshot read, so it warns once per kind for this process.
  const warned = new Set<string>();
  const readFailed = (read: "origin" | "deleted" | "list" | "get", error: unknown): void => {
    if (warned.has(read)) return;
    warned.add(read);
    args.logger.warn("projectConfig.account_store_read_failed", { read, error: error instanceof Error ? error.name : "unknown" });
  };

  const signedIn = (): Target | null => {
    const backend = args.backend();
    const account = backend ? args.accountUserId() : null;
    if (!backend || !account) return null;
    let origin: string | null = null;
    try {
      origin = args.readOriginUrl();
    } catch (error) {
      readFailed("origin", error);
      return null;
    }
    const own = origin ? accountRepoScopeKey(origin) : null;
    const keys: RepositoryKeys = own
      ? repositoryKeysOnThisComputer(own, account)
      : { own: "", write: "", read: [], unproven: [], aliasesKnown: false };
    const deletedAt = new Map<string, Set<string>>();
    for (const scope of keys.read) {
      try {
        deletedAt.set(scope, new Set(backend.deletedKeys(scope).map((entry) => entry.key)));
      } catch (error) {
        // Without the list, nothing counts as deleted: values move as before.
        readFailed("deleted", error);
        deletedAt.set(scope, new Set());
      }
    }
    const target: Target = { backend, scope: keys.write, keys, account, hasRepo: own !== null, deleted: new Set(), deletedAt };
    try {
      for (const rows of deletedAt.values()) {
        for (const row of rows) if (rowAnswer(target, row).deleted) target.deleted.add(row);
      }
    } catch (error) {
      readFailed("get", error);
    }
    return target;
  };

  /** The account, for a project that has a repository there. */
  const active = (): Target | null => {
    const target = signedIn();
    return target?.hasRepo ? target : null;
  };

  /**
   * One row's answer across the repository's proved addresses, the first
   * address that holds the row or its deletion winning.
   */
  const rowAnswer = (target: Target, row: string): { value: unknown; deleted: boolean; scope: string | null } => {
    for (const scope of target.keys.read) {
      if (target.deletedAt.get(scope)?.has(row)) return { value: undefined, deleted: true, scope };
      const value = target.backend.get(scope, row);
      if (value !== undefined) return { value, deleted: false, scope };
    }
    return { value: undefined, deleted: false, scope: null };
  };

  /** Delete a row under every proved address that holds it, or an older copy would come back. */
  const removeRow = (target: Target, row: string): boolean => {
    let ok = true;
    for (const scope of target.keys.read) {
      if (scope !== target.scope && target.backend.get(scope, row) === undefined) continue;
      ok = attempt(() => target.backend.remove(scope, row)) && ok;
    }
    return ok;
  };

  /** Every key this operation touches: the static ones, and one per collection item. */
  const keysFor = (target: Target, files: readonly ProjectConfigFile[]): MovedKey[] => {
    let rows: string[] = [...target.deleted];
    for (const scope of target.keys.read) {
      try {
        rows = rows.concat(target.backend.list(scope).map((entry) => entry.key).filter((row) => !rowAnswer(target, row).deleted));
      } catch (error) {
        // A collection then shows the file's items only.
        readFailed("list", error);
      }
    }
    rows = [...new Set(rows)];
    rows = rows.filter((row) => PROJECT_CONFIG_ACCOUNT_COLLECTION_PREFIXES.some((prefix) => row.startsWith(prefix)));
    return [...staticKeys, ...buildCollectionKeys(rules, files, rows)];
  };

  /**
   * The row that decides a homed setting for this project on this computer,
   * or null when the file does. A row that can't be used is as good as none, and a store read
   * that fails leaves the file's value.
   */
  const rowInEffect = (target: Target, saved: LayerState, key: MovedKey, here: unknown): HomedRow | null => {
    try {
      const home = homeRow(key);
      const ownValue = home === null ? undefined : key.parseRow(target.backend.get(ACCOUNT_SCOPE_ALL, home));
      const own = home === null || ownValue === undefined ? null : { scope: ACCOUNT_SCOPE_ALL, key: home, value: ownValue };
      const old = rowAnswer(target, key.row);
      const oldValue = key.parseRow(old.value);
      const older = old.scope === null || oldValue === undefined ? null : { scope: old.scope, key: key.row, value: oldValue };
      const row = own ?? older;
      if (row && key.staysHere?.(here) && !isDeepStrictEqual(row.value, key.coerce(here)) && !followsAccount(saved, key, here)) return null;
      if (!key.takenOffRow) return row;
      const listedHere = ownList(saved, key, here);
      if (!own) return listedHere ? null : row;
      const takenOff = takenOffHere(target, key);
      // Saved by beta.45, whose row was the whole list.
      if (!takenOff) return own;
      const projects = asList(older && !listedHere ? oldValue : key.coerce(here)).filter((item) => !takenOff.includes(item));
      return { ...own, value: [...new Set([...projects, ...asList(ownValue)])] };
    } catch (error) {
      readFailed("get", error);
      return null;
    }
  };

  /** The row (scope `all`) a change to an `account` or `computer` setting is saved in; null when it has none here. */
  const homeRow = (key: MovedKey): string | null =>
    key.home === "account" ? key.row : accountDeviceSettingKey(args.computer?.() ?? null, key.row);

  const takenOffRow = (key: MovedKey): string | null =>
    key.takenOffRow ? accountDeviceSettingKey(args.computer?.() ?? null, key.takenOffRow) : null;
  /** A list this computer's file had before any account's: it stays this project's older list, also once it is empty (a null mark). */
  const ownList = (saved: LayerState, key: MovedKey, here: unknown): boolean =>
    Boolean(key.takenOffRow) && (here === undefined ? saved.mirroredValues[key.row] === null : !stillMirrored(saved, key, key.coerce(here)));

  /** The file's value came from the row for the whole account, not from the repository's older one. */
  const followsAccount = (saved: LayerState, key: MovedKey, here: unknown): boolean =>
    here !== undefined && isDeepStrictEqual(saved.mirroredValues[accountMark(key)], key.coerce(here));
  const accountMark = (key: MovedKey): string => `${ACCOUNT_SCOPE_ALL}|${key.row}`;

  /** Notes where the file's value now comes from; `here` is what the file held. */
  const markHomed = (saved: LayerState, key: MovedKey, here: unknown, value: unknown, scope: string): void => {
    if (ownList(saved, key, here)) {
      if (asFileValue(value) === undefined) saved.mirroredValues[key.row] = null;
      return;
    }
    markMirrored(saved, key, value);
    if (!key.staysHere) return;
    if (scope === ACCOUNT_SCOPE_ALL) saved.mirroredValues[accountMark(key)] = value;
    else delete saved.mirroredValues[accountMark(key)];
  };

  /** Null when nothing was saved there yet. */
  const takenOffHere = (target: Target, key: MovedKey): unknown[] | null => {
    const row = takenOffRow(key);
    const value = row === null ? undefined : key.parseRow(target.backend.get(ACCOUNT_SCOPE_ALL, row));
    return Array.isArray(value) ? value : null;
  };

  /** Saves what a person set (undefined: cleared) in place of `shown`. False when a write was refused. */
  const writeHomed = (target: Target, key: MovedKey, home: string, wanted: unknown, shown: unknown, put: (scope: string, row: string, value: unknown) => boolean): boolean => {
    if (wanted === undefined) {
      // No row may answer for it any more.
      return [{ scope: ACCOUNT_SCOPE_ALL, key: home }, ...target.keys.read.map((scope) => ({ scope, key: key.row }))]
        .filter((place) => target.backend.get(place.scope, place.key) !== undefined)
        .every((place) => put(place.scope, place.key, undefined));
    }
    const offRow = takenOffRow(key);
    if (offRow === null) return put(ACCOUNT_SCOPE_ALL, home, wanted);
    const added = asList(wanted).filter((item) => !asList(shown).includes(item));
    const takenOff = asList(shown).filter((item) => !asList(wanted).includes(item));
    const join = (list: unknown[], more: unknown[], without: unknown[]) => [...new Set([...list, ...more])].filter((item) => !without.includes(item));
    const now = key.parseRow(target.backend.get(ACCOUNT_SCOPE_ALL, home));
    // A whole list (beta.45) took everything else off, whatever a project's older list says.
    const takenOffBefore = takenOffHere(target, key)
      ?? (now === undefined ? [] : (key.items ?? []).filter((item) => !asList(now).includes(item)));
    return put(ACCOUNT_SCOPE_ALL, offRow, join(takenOffBefore, takenOff, added))
      && put(ACCOUNT_SCOPE_ALL, home, join(asList(now), added, takenOff));
  };

  /** The account's value is about to replace one only this computer's file has: the person can take it back. */
  const keepInNotice = (saved: LayerState, key: MovedKey, here: unknown, row: HomedRow | null): void => {
    if (!row || key.home !== "account" || key.staysHere || saved.conflicts.some((entry) => entry.row === key.row)) return;
    const local = key.coerce(here);
    if (local === undefined || isDeepStrictEqual(local, row.value) || stillMirrored(saved, key, local)) return;
    saved.conflicts.push({ row: key.row, localValue: local });
    args.logger.info("projectConfig.account_move_conflict", { key: key.row });
  };

  /** No row is left, and the file's copy came from one that was deleted: gone here too. */
  const homedGone = (target: Target, saved: LayerState, key: MovedKey, here: unknown): boolean => {
    if (key.takenOffRow || here === undefined || !stillMirrored(saved, key, key.coerce(here))) return false;
    if (target.deleted.has(key.row)) return true;
    try {
      const row = homeRow(key);
      return row !== null && target.backend.deletedKeys(ACCOUNT_SCOPE_ALL).some((entry) => entry.key === row);
    } catch (error) {
      readFailed("deleted", error);
      return false;
    }
  };

  const asList = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

  /** What to keep after a change to `saved`. When the repository can't be read for a moment, its first move and notices stay. */
  const keptState = (target: Target, saved: LayerState): LayerState => {
    if (target.hasRepo || !state?.scope) return saved;
    const added = state.account === saved.account
      ? saved.conflicts.filter((entry) => !state!.conflicts.some((old) => old.row === entry.row))
      : [];
    return { ...state, mirrored: saved.mirrored, mirroredValues: saved.mirroredValues, conflicts: [...state.conflicts, ...added] };
  };

  /** A row's value as the file holds it: an empty list is no entry. */
  const asFileValue = (value: unknown): unknown => Array.isArray(value) && value.length === 0 ? undefined : value;

  /** A store write; false when it was refused or threw. */
  const attempt = (write: () => unknown): boolean => {
    try {
      return write() !== false;
    } catch {
      return false;
    }
  };

  const accountValue = (target: Target, key: MovedKey): unknown => {
    try {
      return key.coerce(rowAnswer(target, key.row).value);
    } catch (error) {
      readFailed("get", error);
      return undefined;
    }
  };

  // ── This computer's state ────────────────────────────────────────────

  // Read once, then kept in memory: only this brain writes the file, and
  // every snapshot read asks for it.
  let state: LayerState | null = null;

  const readState = ({ account, scope, keys }: Target): LayerState => {
    if (!state) {
      state = { account: null, scope: null, moved: false, conflicts: [], mirrored: [], mirroredValues: {}, firstWrites: [] };
      try {
        const parsed = JSON.parse(fs.readFileSync(args.statePath, "utf8")) as unknown;
        if (isRecord(parsed)) {
          state = {
            account: typeof parsed.account === "string" ? parsed.account : null,
            scope: typeof parsed.scope === "string" ? parsed.scope : null,
            moved: parsed.moved === true,
            conflicts: Array.isArray(parsed.conflicts)
              ? parsed.conflicts.filter((entry): entry is PendingConflict => isRecord(entry) && typeof entry.row === "string")
              : [],
            mirrored: Array.isArray(parsed.mirrored) ? parsed.mirrored.filter((row): row is string => typeof row === "string") : [],
            mirroredValues: isRecord(parsed.mirroredValues) ? { ...parsed.mirroredValues } : {},
            firstWrites: Array.isArray(parsed.firstWrites)
              ? parsed.firstWrites.filter((entry): entry is FirstWrite =>
                isRecord(entry) && typeof entry.row === "string" && typeof entry.at === "number")
              : [],
          };
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
          args.logger.warn("projectConfig.account_move_state_read_failed", { code: (error as NodeJS.ErrnoException)?.code ?? null });
        }
      }
    }
    // Another account's or repository's notices and first move say nothing
    // about this one. Its mirror marks stay: a value the file got from an
    // account is not this computer's own, so the next account's move must
    // not copy it there (another person's settings, or a stale repository's).
    // An earlier address of the same repository (a rename) is the same repository.
    const current = state.account === account && state.scope !== null && (state.scope === scope || keys.read.includes(state.scope))
      ? state
      : { moved: false, conflicts: [], mirrored: state.mirrored, mirroredValues: state.mirroredValues, firstWrites: [] };
    return {
      account,
      scope,
      moved: current.moved,
      conflicts: [...current.conflicts],
      mirrored: [...current.mirrored],
      mirroredValues: { ...current.mirroredValues },
      firstWrites: [...current.firstWrites],
    };
  };

  /** Counts state changes, for `revision()`. */
  let stateWrites = 0;
  const writeState = (next: LayerState): void => {
    if (state && isDeepStrictEqual(state, next)) return;
    stateWrites += 1;
    state = {
      account: next.account,
      scope: next.scope,
      moved: next.moved,
      conflicts: [...next.conflicts],
      mirrored: [...next.mirrored],
      mirroredValues: { ...next.mirroredValues },
      firstWrites: [...next.firstWrites],
    };
    try {
      fs.mkdirSync(path.dirname(args.statePath), { recursive: true });
      const tmp = `${args.statePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
      fs.renameSync(tmp, args.statePath);
    } catch (error) {
      args.logger.warn("projectConfig.account_move_state_write_failed", { code: (error as NodeJS.ErrnoException)?.code ?? null });
    }
  };

  /** Deleted in the account after this computer's copy came from there: gone here too. */
  const deletedHere = (target: Target, mirrored: readonly string[], key: MovedKey, current: unknown): boolean =>
    current === undefined && target.deleted.has(key.row) && mirrored.includes(key.row);

  /** The file still holds the value an account gave it (`local` is coerced): not this computer's own. */
  const stillMirrored = (saved: LayerState, key: MovedKey, local: unknown): boolean =>
    saved.mirrored.includes(key.row)
    && (!(key.row in saved.mirroredValues) || isDeepStrictEqual(saved.mirroredValues[key.row], local));

  const markMirrored = (saved: LayerState, key: MovedKey, value: unknown): void => {
    if (!saved.mirrored.includes(key.row)) saved.mirrored.push(key.row);
    saved.mirroredValues[key.row] = value;
  };

  const unmarkMirrored = (saved: LayerState, key: MovedKey): void => {
    saved.mirrored = saved.mirrored.filter((row) => row !== key.row);
    delete saved.mirroredValues[key.row];
    delete saved.mirroredValues[accountMark(key)];
  };

  return {
    /**
     * Changes whenever `overlay`, `notices` or `fingerprint` may answer
     * differently for the same file: the account's rows, the signed-in
     * account, the origin, or this layer's state. Null when the store cannot
     * say, so a caller must not keep what it derived. The values judged alone
     * (`validAlone`) can also change with the disk; a caller that keeps an
     * answer re-reads it on its own clock.
     */
    revision(): string | null {
      const backend = args.backend();
      if (!backend) return "none";
      const rows = backend.revision?.();
      if (typeof rows !== "number") return null;
      let origin: string | null;
      try {
        origin = args.readOriginUrl();
      } catch {
        return null;
      }
      return `${rows}|${args.accountUserId() ?? ""}|${origin ?? ""}|${args.computer?.() ?? ""}|${stateWrites}`;
    },

    /** The file's config with the account's value in place of each moved key. */
    overlay(local: ProjectConfigFile): ProjectConfigFile {
      const target = signedIn();
      if (!target) return local;
      const saved = readState(target);
      const { mirrored, moved } = saved;
      let next = local;
      let shared = false;
      for (const key of homedKeys) {
        const here = key.read(local);
        if (here !== undefined && key.hold(here)) continue;
        const row = rowInEffect(target, saved, key, here);
        if (row) next = key.write(next, asFileValue(row.value));
        else if (homedGone(target, saved, key, here)) next = key.write(next, undefined);
        if (row?.scope === ACCOUNT_SCOPE_ALL && key.staysHere?.(here) && !followsAccount(saved, key, here)) {
          // The account says the same now, so this copy follows it from here on.
          markHomed(saved, key, here, row.value, row.scope);
          shared = true;
        }
      }
      if (shared) writeState(keptState(target, saved));
      if (!target.hasRepo || !moved) return next;
      for (const key of keysFor(target, [local])) {
        const here = key.read(local);
        // A value that may not leave this computer is the one in use here.
        if (here !== undefined && key.hold(here)) continue;
        const value = accountValue(target, key);
        if (value !== undefined) next = key.write(next, key.combine(value, here));
        else if (deletedHere(target, mirrored, key, value)) next = key.write(next, key.localOnly(here));
      }
      return next;
    },

    /**
     * Route a save. `candidate` is what the person saves; `file` is what the
     * file holds now. A moved key goes to the account only when the person
     * changed it: it differs from the file AND from the account's current
     * value. A save from a snapshot read before another computer's change
     * is refused earlier, by the base hash (`fingerprint` is part of it).
     * Returns the config to write to the file, which carries the account's
     * value for every moved key (the one-release mirror), and the labels of
     * the settings the account store refused: the caller fails the save, as
     * the account's value would hide the change on the next read. A refused
     * row puts back the rows this save already wrote. The caller writes the
     * file, then calls `commit`, so the layer's marks never describe a file
     * write that failed. `fromFile`: the candidate is the file itself with one
     * other part changed, so its homed settings are not a person's choice.
     * `chosen`: the setting a person named. Its value goes to the account also
     * when this project already had it from its own file or row.
     */
    routeSave(candidate: ProjectConfigFile, file: ProjectConfigFile, options: { fromFile?: boolean; chosen?: readonly string[] } = {}): { local: ProjectConfigFile; refused: string[]; commit: () => void } {
      const nothing = (): void => {};
      const target = signedIn();
      if (!target) return { local: candidate, refused: [], commit: nothing };
      const saved = readState(target);
      let toFile = candidate;
      const written: string[] = [];
      const refused: string[] = [];
      // The account's value before this save, for each row it wrote.
      const previous: Array<{ row: string; value: unknown }> = [];
      // The same for the homed settings' rows, which may sit in any scope.
      const previousPlaces: Array<{ scope: string; key: string; value: unknown }> = [];
      const repoKeys = target.hasRepo && saved.moved ? keysFor(target, [candidate, file]) : [];
      const put = (scope: string, row: string, value: unknown): boolean => {
        const before = target.backend.get(scope, row);
        const ok = attempt(() => value === undefined ? target.backend.remove(scope, row) : target.backend.set(scope, row, value));
        if (ok) previousPlaces.push({ scope, key: row, value: before });
        return ok;
      };
      for (const key of options.fromFile ? [] : homedKeys) {
        const here = key.read(file);
        const raw = key.read(candidate);
        if (raw !== undefined && key.hold(raw)) continue;
        const row = rowInEffect(target, saved, key, here);
        const shown = row ? row.value : key.toRow(homedGone(target, saved, key, here) ? undefined : here);
        const wanted = key.toRow(raw);
        const spread = key.home === "account" && wanted !== undefined && row?.scope !== ACCOUNT_SCOPE_ALL
          && isDeepStrictEqual(options.chosen, key.path);
        if (isDeepStrictEqual(wanted, shown) && !spread) {
          keepInNotice(saved, key, here, row);
          if (row) markHomed(saved, key, here, row.value, row.scope);
          continue;
        }
        const home = homeRow(key);
        // No place of its own here: the file is the setting, unless an older row would hide it.
        if (home === null && !row) continue;
        if (home !== null && writeHomed(target, key, home, wanted, shown, put)) {
          written.push(key.row);
          if (wanted === undefined) unmarkMirrored(saved, key);
          else markHomed(saved, key, here, wanted, ACCOUNT_SCOPE_ALL);
        } else {
          args.logger.warn("projectConfig.account_setting_write_refused", { key: key.row });
          refused.push(key.label);
        }
      }
      // Before the first move the file is the setting; the move takes it.
      for (const key of repoKeys) {
        const raw = key.read(candidate);
        // It stays in this file (a secret, a folder here, too large).
        if (raw !== undefined && key.hold(raw)) continue;
        const wanted = key.coerce(raw);
        const current = accountValue(target, key);
        const before = key.coerce(key.read(file));
        // The person cleared it: the file (a mirror of the account) had it,
        // the save does not, or keeps only this computer's own parts.
        const cleared = raw === undefined
          || (wanted === undefined && key.localParts !== undefined && isDeepStrictEqual(raw, key.localOnly(raw)));
        if (cleared && current !== undefined && before !== undefined) {
          if (removeRow(target, key.row)) {
            written.push(key.row);
            previous.push({ row: key.row, value: current });
          } else {
            args.logger.warn("projectConfig.account_setting_write_refused", { key: key.row });
            refused.push(key.label);
          }
          continue;
        }
        if (wanted !== undefined && !isDeepStrictEqual(wanted, before) && !isDeepStrictEqual(wanted, current)) {
          if (attempt(() => target.backend.set(target.scope, key.row, wanted))) {
            written.push(key.row);
            previous.push({ row: key.row, value: current });
            markMirrored(saved, key, wanted);
          } else {
            args.logger.warn("projectConfig.account_setting_write_refused", { key: key.row });
            refused.push(key.label);
          }
          continue;
        }
        if (current !== undefined) {
          toFile = key.write(toFile, key.combine(current, raw));
          markMirrored(saved, key, current);
        }
      }
      if (refused.length > 0) {
        // The save fails as a whole: put back what it already wrote, so no
        // other computer sees half of it. The marks stay as they were.
        for (const entry of previous) {
          const restored = entry.value === undefined
            ? removeRow(target, entry.row)
            : attempt(() => target.backend.set(target.scope, entry.row, entry.value));
          if (!restored) args.logger.warn("projectConfig.account_setting_restore_failed", { key: entry.row });
        }
        for (const entry of previousPlaces) {
          const restored = attempt(() => entry.value === undefined
            ? target.backend.remove(entry.scope, entry.key)
            : target.backend.set(entry.scope, entry.key, entry.value));
          if (!restored) args.logger.warn("projectConfig.account_setting_restore_failed", { key: entry.key });
        }
        return { local: candidate, refused, commit: nothing };
      }
      if (written.length > 0) {
        args.logger.info("projectConfig.account_settings_saved", { keys: written });
        // A save of the key settles its notice.
        saved.conflicts = saved.conflicts.filter((entry) => !written.includes(entry.row));
      }
      const kept = keptState(target, saved);
      return { local: toFile, refused, commit: () => writeState(kept) };
    },

    /**
     * Write-if-absent: each moved key the file sets and the account does not
     * goes to the account. Call only after the account store has synced, so
     * another computer's row is known. Never throws.
     */
    move(file: ProjectConfigFile): { moved: string[]; joined: string[]; conflicts: string[] } {
      const result = { moved: [] as string[], joined: [] as string[], conflicts: [] as string[] };
      const target = active();
      if (!target) return result;
      const pending = readState(target);
      for (const key of keysFor(target, [file])) {
        try {
          const local = key.coerce(key.read(file));
          if (local === undefined) continue;
          const current = accountValue(target, key);
          if (current === undefined) {
            // Deleted elsewhere after it came from the account (`mirror`
            // removes it), or from an earlier account or repository: not
            // this computer's own value, so it is not copied here.
            if (stillMirrored(pending, key, local)) continue;
            if (attempt(() => target.backend.set(target.scope, key.row, local))) {
              result.moved.push(key.row);
              pending.firstWrites = [...pending.firstWrites.filter((entry) => entry.row !== key.row), { row: key.row, value: local, at: Date.now() }];
            }
            continue;
          }
          if (isDeepStrictEqual(current, local)) continue;
          // The file's value came from the account: an older copy, not this
          // computer's own choice. `mirror` brings it up to date; joining or
          // keeping it would bring back what another computer changed.
          if (stillMirrored(pending, key, local)) continue;
          if (key.union && Array.isArray(current) && Array.isArray(local)) {
            const joined = key.coerce([...new Set([...current, ...local])]);
            if (Array.isArray(joined) && joined.length === current.length) continue;
            if (Array.isArray(joined) && attempt(() => target.backend.set(target.scope, key.row, joined))) {
              result.joined.push(key.row);
              continue;
            }
            // Not joined (too large, or refused): this computer's list goes
            // to a notice below, before `mirror` replaces it.
          }
          if (!pending.conflicts.some((entry) => entry.row === key.row)) {
            pending.conflicts.push({ row: key.row, localValue: local });
            result.conflicts.push(key.row);
          }
        } catch (error) {
          args.logger.warn("projectConfig.account_move_failed", { key: key.row, error: error instanceof Error ? error.name : "unknown" });
        }
      }
      pending.moved = true;
      writeState(pending);
      for (const row of result.conflicts) args.logger.info("projectConfig.account_move_conflict", { key: row });
      if (result.moved.length > 0 || result.joined.length > 0) {
        args.logger.info("projectConfig.account_settings_moved", { moved: result.moved, joined: result.joined });
      }
      return result;
    },

    /** What a save of the setting at `path` (or a field of it) changes now. */
    reach(path: readonly string[]): ProjectSettingReach {
      const key = allKeys.find((entry) => entry.path.every((part, index) => path[index] === part));
      const target = signedIn();
      if (!key || !target) return "project-here";
      if (key.home === "account") return "everywhere";
      if (key.home === "computer" && homeRow(key) !== null) return "computer";
      return !key.home && target.hasRepo && readState(target).moved ? "project" : "project-here";
    },

    /** The account's values of the moved keys, as text; null when there is no account layer in use. */
    fingerprint(): string | null {
      const target = signedIn();
      if (!target) return null;
      const saved = readState(target);
      const moved = target.hasRepo && saved.moved;
      const rows: unknown[] = moved ? keysFor(target, []).map((key) => [key.row, accountValue(target, key) ?? null]) : [];
      const homed = homedKeys
        .map((key) => ({ row: rowInEffect(target, saved, key, undefined), takenOff: takenOffHere(target, key) }))
        .filter(({ row, takenOff }) => row !== null || takenOff !== null);
      return moved || homed.length > 0 ? JSON.stringify([...rows, ...homed]) : null;
    },

    /**
     * The file with the account's value for each moved key (and without the
     * values deleted elsewhere), or null when the file already matches. The
     * one-release mirror. `commit` records which rows the file now mirrors:
     * the caller calls it after the file write succeeds (or when `file` is
     * null), so a failed write leaves the old marks.
     */
    mirror(file: ProjectConfigFile): { file: ProjectConfigFile | null; commit: () => void } {
      const target = signedIn();
      if (!target) return { file: null, commit: () => {} };
      const saved = readState(target);
      const now = Date.now();
      saved.firstWrites = saved.firstWrites.filter((entry) => now - entry.at < FIRST_WRITE_WATCH_MS);
      let next = file;
      let changed = false;
      for (const key of homedKeys) {
        const here = key.read(file);
        if (here !== undefined && key.hold(here)) continue;
        const row = rowInEffect(target, saved, key, here);
        if (!row && !homedGone(target, saved, key, here)) continue;
        const value = row ? asFileValue(row.value) : undefined;
        keepInNotice(saved, key, here, row);
        if (!row) unmarkMirrored(saved, key);
        else markHomed(saved, key, here, row.value, row.scope);
        if (isDeepStrictEqual(value, here)) continue;
        next = key.write(next, value);
        changed = true;
      }
      for (const key of target.hasRepo ? keysFor(target, [file]) : []) {
        const here = key.read(file);
        if (here !== undefined && key.hold(here)) continue;
        const value = accountValue(target, key);
        if (value === undefined) {
          const kept = key.localOnly(here);
          if (deletedHere(target, saved.mirrored, key, value) && here !== undefined && !isDeepStrictEqual(kept, here)) {
            // This computer's own parts (its writable folders) stay.
            next = key.write(next, kept);
            changed = true;
          }
          // The mark stays while the file still holds a value from an account
          // (an earlier account's, say): the next move must not copy it.
          if (here === undefined || deletedHere(target, saved.mirrored, key, value)) unmarkMirrored(saved, key);
          continue;
        }
        const first = saved.firstWrites.find((entry) => entry.row === key.row);
        if (first && !isDeepStrictEqual(value, first.value) && isDeepStrictEqual(key.coerce(here), first.value)) {
          // Another computer's write landed over this one's first write: a
          // move at the same time, or a later edit there. Which one is not
          // known, so nothing is joined or written back (that could bring
          // back what the other computer removed); the person decides.
          saved.firstWrites = saved.firstWrites.filter((entry) => entry !== first);
          if (!saved.conflicts.some((entry) => entry.row === key.row)) {
            saved.conflicts.push({ row: key.row, localValue: first.value });
            args.logger.info("projectConfig.account_move_conflict", { key: key.row });
          }
        }
        markMirrored(saved, key, value);
        const combined = key.combine(value, here);
        if (isDeepStrictEqual(combined, here)) continue;
        next = key.write(next, combined);
        changed = true;
      }
      const kept = keptState(target, saved);
      return { file: changed ? next : null, commit: () => writeState(kept) };
    },

    /**
     * The notices for Settings: a key whose value on this computer differed
     * from the account's when it moved, and a value that stays in `file`.
     */
    notices(file: ProjectConfigFile): ProjectConfigAccountNotice[] {
      const target = signedIn();
      if (!target) return [];
      const keys = target.hasRepo ? keysFor(target, [file]) : [];
      const out: ProjectConfigAccountNotice[] = [];
      const saved = readState(target);
      for (const entry of saved.conflicts) {
        const key = [...homedKeys, ...keys].find((candidate) => candidate.row === entry.row);
        if (!key) continue;
        const now = key.home ? rowInEffect(target, saved, key, key.read(file))?.value : accountValue(target, key);
        // Settled meanwhile: the account now holds this computer's value.
        if (isDeepStrictEqual(now, entry.localValue)) continue;
        out.push({ kind: "account_setting", key: key.row, label: key.label });
      }
      for (const key of keys) {
        const here = key.read(file);
        const hold = here === undefined ? null : key.hold(here);
        if (!hold) continue;
        out.push(hold.reason === "secret"
          ? { kind: "kept_here", key: key.row, label: key.label, reason: "secret", names: hold.names }
          : { kind: "kept_here", key: key.row, label: key.label, reason: hold.reason });
      }
      return out;
    },

    /**
     * The person's answer to a notice: `use_local` puts this computer's value
     * in the account; `keep` keeps the account's. Either way the notice goes.
     * `refused`: the account store refused the value, and the notice stays.
     */
    resolve(row: string, choice: "use_local" | "keep", file: ProjectConfigFile): "resolved" | "missing" | "refused" {
      const target = signedIn();
      if (!target) return "missing";
      const pending = readState(target);
      const entry = pending.conflicts.find((candidate) => candidate.row === row);
      if (!entry) return "missing";
      if (choice === "use_local") {
        const key = homedKeys.find((candidate) => candidate.row === row)
          ?? (target.hasRepo ? keysFor(target, []).find((candidate) => candidate.row === row) ?? buildCollectionKeys(rules, [], [row])[0] : undefined);
        const value = key?.coerce(entry.localValue);
        if (!key || value === undefined) return "missing";
        const home = key.home ? homeRow(key) : null;
        if (home === null && !target.hasRepo) return "missing";
        const here = key.read(file);
        const put = (scope: string, at: string, next: unknown) => attempt(() => target.backend.set(scope, at, next));
        const shown = home === null ? undefined : rowInEffect(target, pending, key, here)?.value ?? key.toRow(here);
        if (!(home === null ? put(target.scope, key.row, value) : writeHomed(target, key, home, value, shown, put))) {
          args.logger.warn("projectConfig.account_setting_write_refused", { key: key.row });
          return "refused";
        }
      }
      pending.conflicts = pending.conflicts.filter((candidate) => candidate.row !== row);
      writeState(pending);
      args.logger.info("projectConfig.account_move_notice_resolved", { key: row, choice });
      return "resolved";
    },
  };
}

const RULE_MEMO_MS = 5_000;
const RULE_MEMO_MAX = 500;

function memoizedRules(rules: ProjectConfigRules): ProjectConfigRules {
  const memo = <T>(fn: (input: ProjectConfigFile | unknown) => T, copy: (value: T) => T) => {
    const cache = new Map<string, { at: number; value: T }>();
    return (input: unknown): T => {
      const key = JSON.stringify(input) ?? "undefined";
      const now = Date.now();
      const hit = cache.get(key);
      if (hit && now - hit.at < RULE_MEMO_MS) return copy(hit.value);
      const value = fn(input);
      if (cache.size >= RULE_MEMO_MAX) cache.clear();
      cache.set(key, { at: now, value });
      return copy(value);
    };
  };
  return {
    // A copy each time: the caller may build a snapshot from it.
    coerceFile: memo((raw) => rules.coerceFile(raw), (value) => structuredClone(value)),
    validAlone: memo((partial) => rules.validAlone(partial as ProjectConfigFile), (value) => value),
  };
}

export type ProjectConfigAccountLayer = ReturnType<typeof createProjectConfigAccountLayer>;
