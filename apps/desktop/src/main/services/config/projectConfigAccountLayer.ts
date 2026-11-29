import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { accountRepoScopeKey } from "../../../shared/accountSettingsScope";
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
  /** Per-project, per-computer state: the notices waiting for the person. */
  statePath: string;
  /** The service's own coercion and validation; values from the account pass through them. */
  rules: ProjectConfigRules;
  logger: Logger;
}) {
  // Every snapshot read coerces and checks each value; the answers repeat,
  // so they are kept briefly (a folder that appears is seen within seconds).
  const rules = memoizedRules(args.rules);
  const staticKeys = buildStaticKeys(rules);

  // A store read that throws falls back to the file. It runs on every
  // snapshot read, so it warns once per kind for this process.
  const warned = new Set<string>();
  const readFailed = (read: "origin" | "deleted" | "list" | "get", error: unknown): void => {
    if (warned.has(read)) return;
    warned.add(read);
    args.logger.warn("projectConfig.account_store_read_failed", { read, error: error instanceof Error ? error.name : "unknown" });
  };

  const active = (): Target | null => {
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
    if (!own) return null;
    const keys = repositoryKeysOnThisComputer(own, account);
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
    const target: Target = { backend, scope: keys.write, keys, account, deleted: new Set(), deletedAt };
    try {
      for (const rows of deletedAt.values()) {
        for (const row of rows) if (rowAnswer(target, row).deleted) target.deleted.add(row);
      }
    } catch (error) {
      readFailed("get", error);
    }
    return target;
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
      return `${rows}|${args.accountUserId() ?? ""}|${origin ?? ""}|${stateWrites}`;
    },

    /** The file's config with the account's value in place of each moved key. */
    overlay(local: ProjectConfigFile): ProjectConfigFile {
      const target = active();
      if (!target) return local;
      const { mirrored, moved } = readState(target);
      if (!moved) return local;
      let next = local;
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
     * write that failed.
     */
    routeSave(candidate: ProjectConfigFile, file: ProjectConfigFile): { local: ProjectConfigFile; refused: string[]; commit: () => void } {
      const nothing = (): void => {};
      const target = active();
      if (!target) return { local: candidate, refused: [], commit: nothing };
      const saved = readState(target);
      // Before the first move the file is the setting; the move takes it.
      if (!saved.moved) return { local: candidate, refused: [], commit: nothing };
      let toFile = candidate;
      const written: string[] = [];
      const refused: string[] = [];
      // The account's value before this save, for each row it wrote.
      const previous: Array<{ row: string; value: unknown }> = [];
      for (const key of keysFor(target, [candidate, file])) {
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
        return { local: candidate, refused, commit: nothing };
      }
      if (written.length > 0) {
        args.logger.info("projectConfig.account_settings_saved", { keys: written });
        // A save of the key settles its notice.
        saved.conflicts = saved.conflicts.filter((entry) => !written.includes(entry.row));
      }
      return { local: toFile, refused, commit: () => writeState(saved) };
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

    /** The account's values of the moved keys, as text; null when there is no account layer in use. */
    fingerprint(): string | null {
      const target = active();
      if (!target || !readState(target).moved) return null;
      return JSON.stringify(keysFor(target, []).map((key) => [key.row, accountValue(target, key) ?? null]));
    },

    /**
     * The file with the account's value for each moved key (and without the
     * values deleted elsewhere), or null when the file already matches. The
     * one-release mirror. `commit` records which rows the file now mirrors:
     * the caller calls it after the file write succeeds (or when `file` is
     * null), so a failed write leaves the old marks.
     */
    mirror(file: ProjectConfigFile): { file: ProjectConfigFile | null; commit: () => void } {
      const target = active();
      if (!target) return { file: null, commit: () => {} };
      const saved = readState(target);
      const now = Date.now();
      saved.firstWrites = saved.firstWrites.filter((entry) => now - entry.at < FIRST_WRITE_WATCH_MS);
      let next = file;
      let changed = false;
      for (const key of keysFor(target, [file])) {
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
      return { file: changed ? next : null, commit: () => writeState(saved) };
    },

    /**
     * The notices for Settings: a key whose value on this computer differed
     * from the account's when it moved, and a value that stays in `file`.
     */
    notices(file: ProjectConfigFile): ProjectConfigAccountNotice[] {
      const target = active();
      if (!target) return [];
      const keys = keysFor(target, [file]);
      const out: ProjectConfigAccountNotice[] = [];
      for (const entry of readState(target).conflicts) {
        const key = keys.find((candidate) => candidate.row === entry.row);
        // Settled meanwhile: the account now holds this computer's value.
        if (!key || isDeepStrictEqual(accountValue(target, key), entry.localValue)) continue;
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
    resolve(row: string, choice: "use_local" | "keep"): "resolved" | "missing" | "refused" {
      const target = active();
      if (!target) return "missing";
      const pending = readState(target);
      const entry = pending.conflicts.find((candidate) => candidate.row === row);
      if (!entry) return "missing";
      if (choice === "use_local") {
        const key = keysFor(target, []).find((candidate) => candidate.row === row)
          ?? buildCollectionKeys(rules, [], [row])[0];
        const value = key?.coerce(entry.localValue);
        if (!key || value === undefined) return "missing";
        if (!attempt(() => target.backend.set(target.scope, key.row, value))) {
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
