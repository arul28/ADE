/**
 * Tiny machine-local cache (`<adeHome>/composio-active.json`) so chat and
 * tracked-CLI launches synchronously know whether to inject the secret-free
 * `daex-apps` stdio MCP bridge without making a network call on the hot
 * launch path (obeys DAEX's performance budget).
 *
 * Holds no secrets — only active toolkit slugs, scope rules, and the last sync timestamp.
 */

import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_PROJECTS_SCOPE,
  DEFAULT_WHERE_SCOPE,
  normalizeProjectsScope,
  normalizeWhereScope,
  projectsAllowsProject,
  whereAllowsMachine,
  type ComposioConnectionRecord,
  type ComposioProjectsScope,
  type ComposioWhereScope,
} from "../../../shared/composioConnections";

export type ComposioCachedEntry = {
  id: string;
  toolkitSlug: string;
  where: ComposioWhereScope;
  projects: ComposioProjectsScope;
};

export type ComposioActiveCache = {
  activeCount: number;
  toolkits: string[];
  entries?: ComposioCachedEntry[];
  updatedAt: number;
};

export type ComposioLaunchScope = {
  machineKey?: string | null;
  isCloud?: boolean;
  keptSeparate?: boolean;
  projectKeys?: readonly string[];
  isPersonalChat?: boolean;
};

const CACHE_FILE = "composio-active.json";

export function readComposioActiveCache(adeHome: string): ComposioActiveCache {
  const filePath = path.join(adeHome, CACHE_FILE);
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<ComposioActiveCache>;
    const entries = Array.isArray(parsed.entries)
      ? parsed.entries
          .filter((item): item is ComposioCachedEntry => Boolean(item && typeof item === "object" && typeof item.toolkitSlug === "string"))
          .map((item) => ({
            id: typeof item.id === "string" ? item.id : "",
            toolkitSlug: item.toolkitSlug,
            where: normalizeWhereScope(item.where),
            projects: normalizeProjectsScope(item.projects),
          }))
      : undefined;
    return {
      activeCount: typeof parsed.activeCount === "number" ? parsed.activeCount : 0,
      toolkits: Array.isArray(parsed.toolkits) ? parsed.toolkits.filter((t): t is string => typeof t === "string") : [],
      ...(entries ? { entries } : {}),
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code && code !== "ENOENT") {
      console.warn("[composio] failed to read active cache:", error instanceof Error ? error.message : String(error));
    }
    return { activeCount: 0, toolkits: [], updatedAt: 0 };
  }
}

export function writeComposioActiveCache(adeHome: string, connections: readonly ComposioConnectionRecord[]): void {
  const active = connections.filter((c) => c.status === "active");
  const payload: ComposioActiveCache = {
    activeCount: active.length,
    toolkits: [...new Set(active.map((c) => c.toolkitSlug))].sort(),
    entries: active.map((c) => ({
      id: c.id,
      toolkitSlug: c.toolkitSlug,
      where: normalizeWhereScope(c.where ?? DEFAULT_WHERE_SCOPE),
      projects: normalizeProjectsScope(c.projects ?? DEFAULT_PROJECTS_SCOPE),
    })),
    updatedAt: Date.now(),
  };
  try {
    fs.mkdirSync(adeHome, { recursive: true });
    fs.writeFileSync(path.join(adeHome, CACHE_FILE), JSON.stringify(payload, null, 2), { mode: 0o600 });
  } catch (error) {
    console.warn("[composio] failed to write active cache:", error instanceof Error ? error.message : String(error));
  }
}

export function clearComposioActiveCache(adeHome: string): void {
  try {
    fs.rmSync(path.join(adeHome, CACHE_FILE), { force: true });
  } catch (error) {
    console.warn("[composio] failed to clear active cache:", error instanceof Error ? error.message : String(error));
  }
}

export function hasActiveComposioApps(adeHome: string, scope?: ComposioLaunchScope): boolean {
  const cache = readComposioActiveCache(adeHome);
  if (cache.activeCount <= 0) return false;
  if (!scope || !cache.entries) return true;
  return cache.entries.some((entry) =>
    whereAllowsMachine(entry.where, scope.machineKey ?? null, Boolean(scope.isCloud), Boolean(scope.keptSeparate))
    && projectsAllowsProject(entry.projects, scope.projectKeys, Boolean(scope.isPersonalChat)),
  );
}
