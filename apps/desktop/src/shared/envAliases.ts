/**
 * `DAEX_*` environment variables beside the `ADE_*` ones the code reads.
 *
 * People and agents see and type `DAEX_X`. The code keeps reading `ADE_X`
 * (about 550 names; a later cleanup can rename the reads). Two halves:
 *
 * - **Input** ({@link applyDaexEnvAliases}, run first thing by every DAEX
 *   entry point through `envAliasesInit.ts`): each `DAEX_X` sets `ADE_X` and
 *   is then removed, so the process itself only holds `ADE_*` and a spawn that
 *   builds its child env from `process.env` cannot hand on a stale `DAEX_X`.
 * - **Output** ({@link withDaexEnvAliases}, applied where DAEX builds the env
 *   of a terminal, an agent, an MCP server or a service): every `ADE_X` is
 *   also written as `DAEX_X` with the same value. `ADE_*` is the truth there;
 *   a `DAEX_*` already in that env is folded in first by the input rules.
 *
 * Mirrors go stale: a shell that got both names may later run
 * `ADE_HOME=/tmp/x daex …`, changing only one. So the output also writes
 * {@link DAEX_ENV_MIRROR_KEY}, a short hash of each mirrored value. On input,
 * when both names are set and differ, the side that still matches its hash is
 * the stale copy and the other side wins; with no record, `DAEX_X` wins. A
 * name removed after the mirror (`ADE_X` unset, `DAEX_X` still matching its
 * hash) stays removed.
 *
 * Children of an older brain only get `ADE_*`, and an older DAEX process
 * started with both names reads `ADE_*` as it always did.
 *
 * DAEX-WINDOW: `ADE_*` is read and written only for the fallback window. At
 * its end, rename the code's `ADE_*` reads to `DAEX_*`, stop writing `ADE_*`
 * into child envs (drop the output half and the mirror record), and delete
 * this module with `envAliasesInit.ts` and their call sites.
 *
 * No imports: the desktop main process, the CLI, the brain and the SDK
 * workers load it before anything else.
 */

export const DAEX_ENV_PREFIX = "DAEX_";
export const ADE_ENV_PREFIX = "ADE_";
/**
 * DAEX-WINDOW: a regular expression source for the start of a DAEX variable
 * name in either spelling (`(?:DAEX|ADE)`, then `_CLI_PATH` and so on), for
 * matchers that read a command or prompt text. Every such matcher builds from
 * this, so dropping `ADE` when this module goes is one edit.
 */
export const ENV_NAME_PREFIX_SOURCE = String.raw`(?:DAEX|ADE)`;
/** Hashes of the values {@link withDaexEnvAliases} mirrored; see the module note. */
export const DAEX_ENV_MIRROR_KEY = "DAEX_ENV_MIRROR";

type MutableEnv = Record<string, string | undefined>;

/** 32-bit FNV-1a, hex. A staleness check, not a secret. */
function valueHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function readMirrorRecord(raw: string | undefined): Map<string, string> {
  const record = new Map<string, string>();
  if (!raw) return record;
  for (const entry of raw.split(",")) {
    const separator = entry.lastIndexOf(":");
    if (separator <= 0) continue;
    record.set(entry.slice(0, separator), entry.slice(separator + 1));
  }
  return record;
}

/** The `X` of `DAEX_X`, or null for anything else (the mirror record included). */
function daexSuffix(key: string): string | null {
  if (!key.startsWith(DAEX_ENV_PREFIX) || key === DAEX_ENV_MIRROR_KEY) return null;
  const suffix = key.slice(DAEX_ENV_PREFIX.length);
  return suffix ? suffix : null;
}

export type DaexEnvAliasConflict = {
  /** The `ADE_X` name. */
  adeKey: string;
  /** The `DAEX_X` name. */
  daexKey: string;
  /** Which spelling's value was kept. */
  kept: "daex" | "ade";
};

/**
 * Input: folds every `DAEX_X` into `ADE_X` and removes the `DAEX_*` names
 * (and the mirror record) from `env`, in place. Returns the names that were
 * set to different values, for one log line.
 */
export function applyDaexEnvAliases(env: MutableEnv): DaexEnvAliasConflict[] {
  const conflicts: DaexEnvAliasConflict[] = [];
  const keys = Object.keys(env);
  if (!keys.some((key) => key.startsWith(DAEX_ENV_PREFIX))) return conflicts;
  const record = readMirrorRecord(env[DAEX_ENV_MIRROR_KEY]);
  for (const daexKey of keys) {
    const suffix = daexSuffix(daexKey);
    if (!suffix) continue;
    const daexValue = env[daexKey];
    delete env[daexKey];
    if (typeof daexValue !== "string") continue;
    const adeKey = `${ADE_ENV_PREFIX}${suffix}`;
    const adeValue = env[adeKey];
    const mirroredHash = record.get(suffix);
    const daexIsMirror = mirroredHash !== undefined && valueHash(daexValue) === mirroredHash;
    if (adeValue === undefined) {
      // Unset after DAEX mirrored it: the removal is the newer intent.
      if (!daexIsMirror) env[adeKey] = daexValue;
      continue;
    }
    if (adeValue === daexValue) continue;
    const adeIsMirror = mirroredHash !== undefined && valueHash(adeValue) === mirroredHash;
    if (daexIsMirror && !adeIsMirror) {
      conflicts.push({ adeKey, daexKey, kept: "ade" });
      continue;
    }
    env[adeKey] = daexValue;
    conflicts.push({ adeKey, daexKey, kept: "daex" });
  }
  delete env[DAEX_ENV_MIRROR_KEY];
  return conflicts;
}

/**
 * Output: the env a DAEX-started child gets. Folds any `DAEX_*` already in
 * `env` into `ADE_*` (input rules), then writes `DAEX_X` beside every `ADE_X`
 * and the mirror record. Mutates and returns `env`.
 */
export function withDaexEnvAliases<T extends MutableEnv>(env: T): T {
  applyDaexEnvAliases(env);
  const record: string[] = [];
  for (const key of Object.keys(env)) {
    if (!key.startsWith(ADE_ENV_PREFIX)) continue;
    const value = env[key];
    if (typeof value !== "string") continue;
    const suffix = key.slice(ADE_ENV_PREFIX.length);
    if (!suffix) continue;
    (env as MutableEnv)[`${DAEX_ENV_PREFIX}${suffix}`] = value;
    record.push(`${suffix}:${valueHash(value)}`);
  }
  if (record.length > 0) (env as MutableEnv)[DAEX_ENV_MIRROR_KEY] = record.join(",");
  return env;
}

/** `ADE_X` for `DAEX_X` (and `ADE_X` itself); null for any other name. */
export function adeEnvNameFor(name: string): string | null {
  if (name.startsWith(ADE_ENV_PREFIX)) return name;
  const suffix = daexSuffix(name);
  return suffix ? `${ADE_ENV_PREFIX}${suffix}` : null;
}

let processConflicts: DaexEnvAliasConflict[] | null = null;

/**
 * Applies the input half to `process.env` once per process. Idempotent; the
 * conflicts of the first call are kept for {@link takeDaexEnvAliasConflicts}.
 */
export function applyDaexEnvAliasesToProcess(): void {
  if (processConflicts !== null) return;
  processConflicts = applyDaexEnvAliases(process.env);
}

/** The process's alias conflicts, once: the second call returns none. */
export function takeDaexEnvAliasConflicts(): DaexEnvAliasConflict[] {
  const conflicts = processConflicts ?? [];
  processConflicts = [];
  return conflicts;
}

/** One log line's worth of text for alias conflicts, or null when there were none. */
export function describeDaexEnvAliasConflicts(conflicts: readonly DaexEnvAliasConflict[]): string | null {
  if (conflicts.length === 0) return null;
  return conflicts
    .map((conflict) => conflict.kept === "daex"
      ? `${conflict.daexKey} and ${conflict.adeKey} differ; using ${conflict.daexKey}`
      : `${conflict.adeKey} was changed after ${conflict.daexKey} was copied from it; using ${conflict.adeKey}`)
    .join("; ");
}

/**
 * `env` plus a `DAEX_X` copy of each `ADE_X`, without the mirror record: for
 * a patch laid over an env that already carries one (Codex's per-thread
 * `shell_environment_policy.set`).
 */
export function daexEnvCopies(env: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = { ...env };
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith(ADE_ENV_PREFIX) && key.length > ADE_ENV_PREFIX.length) {
      out[`${DAEX_ENV_PREFIX}${key.slice(ADE_ENV_PREFIX.length)}`] = value;
    }
  }
  return out;
}

/** `env` with each `ADE_X` renamed to `DAEX_X`: for assignments DAEX writes into a command line. */
export function withDaexEnvNames(env: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    const renamed = key.startsWith(ADE_ENV_PREFIX) && key.length > ADE_ENV_PREFIX.length
      ? `${DAEX_ENV_PREFIX}${key.slice(ADE_ENV_PREFIX.length)}`
      : key;
    out[renamed] = value;
  }
  return out;
}
