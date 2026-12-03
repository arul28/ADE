/**
 * Canonical "Where" machine-scoping contract shared across DAEX:
 * provider sign-ins, logins, secrets, MCP servers, and Composio app connections.
 *
 * Rules (agreed across the Secrets Trust-Model and Composio Connections lanes):
 * - `everywhere`: every computer on the account (including newly added ones)
 *   and DAEX Cloud (`__ade_cloud__`), EXCEPT any computer marked "Keep this
 *   computer separate".
 * - `except`: every computer (including newly added ones) except those listed
 *   in `machines` and except any computer marked "Keep this computer separate".
 * - `only`: only the specific computers listed in `machines` (also allowed on
 *   a computer marked "Keep this computer separate" when explicitly named).
 * - Unknown / removed machine keys in `machines` are ignored harmlessly.
 */

export const DAEX_CLOUD_WHERE_KEY = "__ade_cloud__" as const;

/**
 * In an `except` list: the item is from before a person could choose, and only
 * the named computers were changed since. It is no computer's key, so it never
 * allows or refuses one; a reader uses it to leave every other computer as it was.
 */
export const WHERE_AS_BEFORE_KEY = "__as_before__" as const;

export type WhereMode = "everywhere" | "only" | "except";

export type WhereScope = {
  mode: WhereMode;
  /** Machine keys (`__ade_cloud__` represents DAEX Cloud as one single machine). */
  machines: string[];
};

export const DEFAULT_WHERE_SCOPE: WhereScope = {
  mode: "everywhere",
  machines: [],
};

/**
 * Evaluate whether an item scoped by `where` is allowed on the target machine.
 *
 * When `keptSeparate` is true ("Keep this computer separate"), the machine
 * receives nothing unless `where.mode === "only"` explicitly names it.
 */
export function whereAllowsMachine(
  where: WhereScope,
  machineKey: string | null,
  isCloudMachine: boolean,
  keptSeparate = false,
): boolean {
  const effectiveKey = isCloudMachine ? DAEX_CLOUD_WHERE_KEY : machineKey;
  if (keptSeparate) {
    return where.mode === "only" && effectiveKey !== null && where.machines.includes(effectiveKey);
  }
  if (where.mode === "everywhere") return true;
  if (!effectiveKey) return false;
  const listed = where.machines.includes(effectiveKey);
  return where.mode === "only" ? listed : !listed;
}

export type WhereMachineOption = {
  key: string;
  name: string;
};

/**
 * Plain-English chip label for a Where scope, ignoring machine keys that no
 * longer exist in `knownMachines`.
 */
export function formatWhereLabel(
  where: WhereScope,
  knownMachines: readonly WhereMachineOption[],
): string {
  const byKey = new Map(knownMachines.map((m) => [m.key, m.name]));
  const names = where.machines
    .map((key) => byKey.get(key) ?? (key === DAEX_CLOUD_WHERE_KEY ? "DAEX Cloud" : null))
    .filter((name): name is string => Boolean(name));

  if (where.mode === "everywhere") return "Everywhere";
  if (where.mode === "except") {
    if (names.length === 0) return "Everywhere";
    if (names.length === 1) return `Everywhere except ${names[0]}`;
    return `Everywhere except ${names.length} machines`;
  }
  if (names.length === 0) return "No machines";
  if (names.length === 1) return `Only ${names[0]}`;
  return `Only ${names.length} machines`;
}
