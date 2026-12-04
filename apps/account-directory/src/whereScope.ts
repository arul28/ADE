/**
 * Canonical "Computers" (Where) and "Projects" scoping contracts shared across
 * DAEX: provider sign-ins, logins, secrets, MCP servers, and Composio apps.
 *
 * Computers (`WhereScope`) rules:
 * - `everywhere`: every computer on the account (including newly added ones)
 *   and DAEX Cloud (`__ade_cloud__`), EXCEPT any computer marked "Keep this
 *   computer separate".
 * - `except`: every computer (including newly added ones) except those listed
 *   in `machines` and except any computer marked "Keep this computer separate".
 * - `only`: only the specific computers listed in `machines` (also allowed on
 *   a computer marked "Keep this computer separate" when explicitly named).
 *
 * Projects (`ProjectsScope`) rules:
 * - `all`: every project (including newly added ones). `personalChats` defaults
 *   to `true` (explicit `false` excludes personal chats & Scouts).
 * - `except`: every project except those matching `projects`. `personalChats`
 *   defaults to `true`.
 * - `only`: only projects matching `projects`. `personalChats` defaults to
 *   `false` (explicit `true` also allows personal chats & Scouts).
 * - Project keys are canonical repository keys (`repo:<host>/<owner>/<repo>`)
 *   or local keys (`local:<path>`); callers pass all known aliases so renamed
 *   repositories keep matching without losing scope.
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

export type ProjectsScopeMode = "all" | "only" | "except";

export type ProjectsScope = {
  mode: ProjectsScopeMode;
  /** Canonical project keys (`repo:<host>/<owner>/<repo>` or `local:<path>`). */
  projects: string[];
  /** Whether projectless personal chats & Scouts can use this connection. */
  personalChats?: boolean;
};

export const DEFAULT_PROJECTS_SCOPE: ProjectsScope = {
  mode: "all",
  projects: [],
  personalChats: true,
};

export type DefaultAppProjectScope = "all_projects" | "current_project";

/** Normalize any untrusted input into a bounded, deduped `WhereScope`. */
export function normalizeWhereScope(raw: unknown): WhereScope {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { mode: "everywhere", machines: [] };
  }
  const obj = raw as Record<string, unknown>;
  const mode: WhereMode = obj.mode === "only" || obj.mode === "except" ? obj.mode : "everywhere";
  const machines = mode === "everywhere" || !Array.isArray(obj.machines)
    ? []
    : [...new Set(
        obj.machines
          .filter((m): m is string => typeof m === "string" && m.trim().length > 0)
          .map((m) => m.trim())
          .slice(0, 64),
      )];
  return { mode, machines };
}

/** Normalize any untrusted input into a bounded, deduped `ProjectsScope`. */
export function normalizeProjectsScope(raw: unknown): ProjectsScope {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { mode: "all", projects: [], personalChats: true };
  }
  const obj = raw as Record<string, unknown>;
  const mode: ProjectsScopeMode = obj.mode === "only" || obj.mode === "except" ? obj.mode : "all";
  const projects = mode === "all" || !Array.isArray(obj.projects)
    ? []
    : [...new Set(
        obj.projects
          .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
          .map((p) => p.trim().toLowerCase())
          .slice(0, 128),
      )];
  const personalChats = typeof obj.personalChats === "boolean"
    ? obj.personalChats
    : mode !== "only";
  return { mode, projects, personalChats };
}

/** Default `personalChats` flag for a projects mode when omitted. */
export function projectsScopeAllowsPersonalChats(scope: ProjectsScope | null | undefined): boolean {
  if (!scope) return true;
  if (typeof scope.personalChats === "boolean") return scope.personalChats;
  return scope.mode !== "only";
}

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

/**
 * Evaluate whether an item scoped by `scope` is allowed in the target project
 * (or in a projectless personal chat / Scout).
 *
 * `projectKeys` carries the project's canonical repo key plus any rename aliases
 * so a renamed repository keeps matching.
 */
export function projectsAllowsProject(
  scope: ProjectsScope | null | undefined,
  projectKeys: readonly string[] | null | undefined,
  isPersonalChat = false,
): boolean {
  const normalized = scope ? normalizeProjectsScope(scope) : DEFAULT_PROJECTS_SCOPE;
  if (isPersonalChat) {
    return projectsScopeAllowsPersonalChats(normalized);
  }
  if (normalized.mode === "all") return true;
  const keys = (projectKeys ?? [])
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean);
  if (keys.length === 0) {
    // Unknown/unscoped project: fail closed for `only`, allow for `except`.
    return normalized.mode === "except";
  }
  const listed = keys.some((k) => normalized.projects.includes(k));
  return normalized.mode === "only" ? listed : !listed;
}

export type WhereMachineOption = {
  key: string;
  name: string;
  /** Optional sync device id for deduplicating against local/paired machines. */
  deviceId?: string | null;
  /** Optional platform hint (`mac` | `windows` | `linux` | `cloud`). */
  platform?: "mac" | "windows" | "linux" | "cloud" | "unknown";
  /** True when the computer has "Keep this computer separate" turned on. */
  keptSeparate?: boolean;
  /** True when this entry is the computer running this window. */
  isThisMachine?: boolean;
};

export type ProjectScopeOption = {
  /** Canonical project key (`repo:<host>/<owner>/<repo>` or `local:<path>`). */
  key: string;
  name: string;
  /** Secondary repo identifier (e.g. `owner/repo`) for disambiguation. */
  subtitle?: string | null;
  /** Rename aliases that also resolve to this project. */
  aliases?: readonly string[];
  /** True when this project is the currently open tab. */
  isCurrent?: boolean;
};

/** Canonical local-only project scope key for a checkout with no git origin. */
export function normalizeLocalProjectKey(rootPath: string | null | undefined): string | null {
  const trimmed = rootPath?.trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/[\\/]+$/, "").toLowerCase();
  return cleaned ? `local:${cleaned}` : null;
}

/** Find a project option by its primary key or any rename alias (case-insensitive). */
export function findProjectOption(
  projects: readonly ProjectScopeOption[],
  key: string,
): ProjectScopeOption | null {
  const lower = key.trim().toLowerCase();
  if (!lower) return null;
  return projects.find((project) =>
    project.key.toLowerCase() === lower
    || (project.aliases ?? []).some((alias) => alias.toLowerCase() === lower),
  ) ?? null;
}

/** Shared runtime/UI context for evaluating both Computers and Projects scopes. */
export type ScopeContext = {
  machineKey?: string | null;
  isCloud?: boolean;
  keptSeparate?: boolean;
  /** Canonical repo/local keys (including rename aliases) for the active project. */
  projectKeys?: readonly string[];
  isPersonalChat?: boolean;
};

/** Evaluate both `WhereScope` and `ProjectsScope` against one `ScopeContext`. */
export function scopeAllows(
  where: WhereScope | null | undefined,
  projects: ProjectsScope | null | undefined,
  ctx: ScopeContext,
): boolean {
  if (!whereAllowsMachine(where ?? DEFAULT_WHERE_SCOPE, ctx.machineKey ?? null, Boolean(ctx.isCloud), Boolean(ctx.keptSeparate))) {
    return false;
  }
  return projectsAllowsProject(projects ?? DEFAULT_PROJECTS_SCOPE, ctx.projectKeys, Boolean(ctx.isPersonalChat));
}

/**
 * Plain-English chip label for a Computers (`WhereScope`) scope.
 * Preserves unknown/removed keys in the count so an "All but" list never
 * silently claims "All computers" when a removed computer is still excluded.
 */
export function formatWhereLabel(
  where: WhereScope,
  knownMachines: readonly WhereMachineOption[],
): string {
  const byKey = new Map(knownMachines.map((m) => [m.key, m.name]));
  const total = where.machines.length;
  const resolveName = (key: string): string =>
    byKey.get(key) ?? (key === DAEX_CLOUD_WHERE_KEY ? "DAEX Cloud" : "Removed computer");

  if (where.mode === "everywhere") return "All computers";
  if (where.mode === "except") {
    if (total === 0) return "All computers";
    if (total === 1) return `All but ${resolveName(where.machines[0]!)}`;
    return `All but ${total} computers`;
  }
  if (total === 0) return "No computers";
  if (total === 1) return `Only ${resolveName(where.machines[0]!)}`;
  return `Only ${total} computers`;
}

/**
 * Plain-English chip label for a Projects (`ProjectsScope`) scope.
 * Mentions personal chats only when that setting differs from what the mode
 * implies (`all`/`except` expect personal chats on; `only` expects them off).
 */
export function formatProjectsLabel(
  scope: ProjectsScope | null | undefined,
  knownProjects: readonly ProjectScopeOption[],
): string {
  const normalized = scope ? normalizeProjectsScope(scope) : DEFAULT_PROJECTS_SCOPE;
  const byKey = new Map<string, string>();
  for (const project of knownProjects) {
    byKey.set(project.key.toLowerCase(), project.name);
    for (const alias of project.aliases ?? []) {
      byKey.set(alias.toLowerCase(), project.name);
    }
  }
  const resolveName = (key: string): string => byKey.get(key.toLowerCase()) ?? "Removed project";
  const personal = projectsScopeAllowsPersonalChats(normalized);
  const total = normalized.projects.length;

  let base: string;
  if (normalized.mode === "all") {
    base = "All projects";
  } else if (normalized.mode === "except") {
    if (total === 0) base = "All projects";
    else if (total === 1) base = `All but ${resolveName(normalized.projects[0]!)}`;
    else base = `All but ${total} projects`;
  } else {
    if (total === 0) base = personal ? "Personal chats only" : "No projects";
    else if (total === 1) base = `Only ${resolveName(normalized.projects[0]!)}`;
    else base = `Only ${total} projects`;
  }

  if (normalized.mode === "only") {
    if (total === 0) return base;
    return personal ? `${base} + personal chats` : base;
  }
  return personal ? base : `${base}, no personal chats`;
}

/** True when a connection has any non-default Computer or Project restriction. */
export function isScopeRestricted(
  where: WhereScope | null | undefined,
  projects: ProjectsScope | null | undefined,
): boolean {
  if (where && where.mode !== "everywhere" && (where.mode === "only" || where.machines.length > 0)) {
    return true;
  }
  if (projects) {
    const p = normalizeProjectsScope(projects);
    if (p.mode !== "all" || !projectsScopeAllowsPersonalChats(p)) return true;
  }
  return false;
}
