/**
 * Tiny machine-local cache (`<adeHome>/composio-active.json`) so chat and
 * tracked-CLI launches synchronously know whether to inject the secret-free
 * `daex-apps` stdio MCP bridge without making a network call on the hot
 * launch path (obeys DAEX's performance budget).
 *
 * Holds no secrets — only active toolkit slugs and the last sync timestamp.
 */

import fs from "node:fs";
import path from "node:path";
import type { ComposioConnectionRecord } from "../../../shared/composioConnections";

export type ComposioActiveCache = {
  activeCount: number;
  toolkits: string[];
  updatedAt: number;
};

const CACHE_FILE = "composio-active.json";

export function readComposioActiveCache(adeHome: string): ComposioActiveCache {
  const filePath = path.join(adeHome, CACHE_FILE);
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<ComposioActiveCache>;
    return {
      activeCount: typeof parsed.activeCount === "number" ? parsed.activeCount : 0,
      toolkits: Array.isArray(parsed.toolkits) ? parsed.toolkits.filter((t): t is string => typeof t === "string") : [],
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

export function hasActiveComposioApps(adeHome: string): boolean {
  return readComposioActiveCache(adeHome).activeCount > 0;
}
