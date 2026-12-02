/**
 * How the Pi worker applies the model and thinking level picked in ADE:
 * exactly, and without touching the user's own Pi defaults.
 *
 * Free of Pi imports, like the protocol: the worker hands in the objects it
 * loaded from the user's installation, so these rules are testable without Pi.
 */

import fs from "node:fs";
import path from "node:path";
import { PI_THINKING_LEVELS, normalizePiSdkModelRef, type PiSdkModelRef } from "./piSdkProtocol";
import { BRAND } from "../../../shared/brand";

/**
 * Pi's own thinking level when settings.json names none (`DEFAULT_THINKING_LEVEL`
 * in the Pi package's core/defaults.js, which the package does not export).
 */
export const PI_FALLBACK_THINKING_LEVEL = "medium";

type Callable = (...args: unknown[]) => unknown;
type SettingsScope = "global" | "project";

/** The storage contract `SettingsManager.fromStorage` takes. */
export type PiSettingsStorageLike = {
  withLock: (scope: SettingsScope, fn: (current: string | undefined) => string | undefined) => void;
};

/**
 * The `SettingsManager` setters a Pi session calls on its own: `setModel`
 * persists the pick as the user's default model, and `setThinkingLevel` as the
 * default thinking level. Only a Pi build that cannot take a storage backend
 * needs them disarmed one by one.
 */
const PI_SESSION_DEFAULT_SETTERS = [
  "setDefaultModelAndProvider",
  "setDefaultModel",
  "setDefaultProvider",
  "setDefaultThinkingLevel",
] as const;

function record(value: unknown): Record<string, unknown> | null {
  return value && (typeof value === "object" || typeof value === "function") && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/**
 * Pi's settings storage with every write dropped.
 *
 * Pi treats a session's model and thinking choices as the user's new GLOBAL
 * defaults: `AgentSession.setModel` calls `setDefaultModelAndProvider` and
 * `setThinkingLevel` calls `setDefaultThinkingLevel`, both of which rewrite
 * `<agentDir>/settings.json`. Through an ADE chat that would change what every
 * later Pi CLI launch starts on. The choices still land in the session file,
 * which is the session's own record. Reads take no lock, because Pi's lock is a
 * directory it creates beside the file, and this storage never writes.
 *
 * Project scope reads nothing: ADE opens the checkout untrusted, so Pi never
 * asks for it, and an empty answer keeps the checkout's `.pi/` out regardless.
 *
 * `defaultShellPath` (Git Bash on Windows) is read as the user's `shellPath`
 * when their settings name none (`withPiDefaultShellPath`), and `overlay`
 * (the chat's cache warming and compaction, `withPiSettingsOverlay`) on top.
 * Both are part of every read, so a settings reload keeps them: Pi's
 * `reload()` re-reads the storage and drops whatever was set in memory.
 */
export function createPiReadOnlySettingsStorage(
  agentDir: string,
  defaultShellPath: string | null = null,
  overlay: PiSettingsOverlay | null = null,
): PiSettingsStorageLike {
  const globalPath = path.join(agentDir, "settings.json");
  return {
    withLock(scope, fn) {
      let current: string | undefined;
      if (scope === "global") {
        try {
          current = fs.readFileSync(globalPath, "utf8");
        } catch {
          current = undefined;
        }
        current = withPiSettingsOverlay(withPiDefaultShellPath(current, defaultShellPath), overlay);
      }
      // What `fn` returns is the file Pi wants written. It is dropped.
      fn(current);
    },
  };
}

/**
 * The user's Pi `settings.json` text as a DAEX chat reads it: their own
 * `shellPath` wins; with none, `defaultShellPath` (Git Bash) is filled in;
 * with no Git Bash either, the text is unchanged and Pi picks its shell
 * itself. Pi's own pick can be WSL's `bash.exe` (System32), which runs
 * commands in Linux rather than in the Windows checkout.
 *
 * Text Pi cannot parse is left as it is, so Pi reports its own error.
 */
export function withPiDefaultShellPath(content: string | undefined, defaultShellPath: string | null): string | undefined {
  if (!defaultShellPath) return content;
  if (content === undefined || !content.trim()) return JSON.stringify({ shellPath: defaultShellPath });
  let parsed: unknown;
  try {
    parsed = JSON.parse(content.replace(/^﻿/u, ""));
  } catch {
    return content;
  }
  const settings = record(parsed);
  if (!settings) return content;
  if (typeof settings.shellPath === "string" && settings.shellPath.trim()) return content;
  return JSON.stringify({ ...settings, shellPath: defaultShellPath });
}

/** What a DAEX Pi chat sets over the user's global settings, on every read. */
export type PiSettingsOverlay = {
  /**
   * The machine's Pi choice (Settings › Providers › Pi,
   * `piCacheWarmBetweenMessages`, via `piChatCacheWarmingInit`); it wins.
   * Null: the user's own `cacheWarming`, and `"streaming"` when they name none.
   *
   * Pi 1.5.1 changed the default from `"streaming"` (refresh only while a run
   * is going) to `"idle"` (also up to 30 minutes between runs), and every
   * refresh is a billed request. A DAEX chat must not start spending between
   * turns because of a version bump. Pi reads the mode from its global
   * settings only, which is why it rides this read.
   */
  cacheWarming: "off" | "streaming" | "idle" | null;
  /** DAEX's compaction settings for Pi chats; set values win over the user's. */
  compaction?: { reserveTokens?: number; keepRecentTokens?: number } | null;
};

/**
 * The user's Pi `settings.json` text with `overlay` applied. No overlay
 * leaves it as it is, as does text Pi cannot parse (Pi reports its own error).
 */
export function withPiSettingsOverlay(content: string | undefined, overlay: PiSettingsOverlay | null): string | undefined {
  if (!overlay) return content;
  let settings: Record<string, unknown> = {};
  if (content !== undefined && content.trim()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content.replace(/^﻿/u, ""));
    } catch {
      return content;
    }
    const parsedSettings = record(parsed);
    if (!parsedSettings) return content;
    settings = parsedSettings;
  }
  const next: Record<string, unknown> = { ...settings };
  if (overlay.cacheWarming) next.cacheWarming = overlay.cacheWarming;
  else if (next.cacheWarming === undefined) next.cacheWarming = "streaming";
  const compaction = overlay.compaction;
  if (compaction && (compaction.reserveTokens !== undefined || compaction.keepRecentTokens !== undefined)) {
    next.compaction = {
      ...(record(next.compaction) ?? {}),
      ...(compaction.reserveTokens !== undefined ? { reserveTokens: compaction.reserveTokens } : {}),
      ...(compaction.keepRecentTokens !== undefined ? { keepRecentTokens: compaction.keepRecentTokens } : {}),
    };
  }
  return JSON.stringify(next);
}

/**
 * The worker's one settings manager: the user's settings read from disk, no
 * writes, and the project untrusted (so Pi never auto-loads the checkout's
 * extensions). Null when the Pi build exposes no way to build one.
 *
 * `defaultShellPath` and `overlay` apply only on a Pi build that takes a
 * storage backend; an older build reads the user's file itself, picks its own
 * shell, and gets the compaction values as in-memory overrides (which a
 * settings reload drops). Pi 1.4.0 and 1.7.0 both take a storage backend.
 */
export function createPiSettingsManager(
  SettingsManager: unknown,
  cwd: string,
  agentDir: string,
  defaultShellPath: string | null = null,
  overlay: PiSettingsOverlay | null = null,
): Record<string, unknown> | null {
  const ctor = typeof SettingsManager === "function" ? SettingsManager as unknown as Record<string, unknown> : null;
  if (!ctor) return null;
  if (typeof ctor.fromStorage === "function") {
    return record((ctor.fromStorage as Callable).call(
      ctor,
      createPiReadOnlySettingsStorage(agentDir, defaultShellPath, overlay),
      { projectTrusted: false },
    ));
  }
  if (typeof ctor.create !== "function") return null;
  const manager = record((ctor.create as Callable).call(ctor, cwd, agentDir, { projectTrusted: false }));
  if (!manager) return null;
  // No storage injection on this build: disarm the setters a session reaches.
  for (const name of PI_SESSION_DEFAULT_SETTERS) {
    if (typeof manager[name] === "function") manager[name] = () => undefined;
  }
  const compaction = overlay?.compaction;
  if (compaction && typeof manager.applyOverrides === "function") {
    (manager.applyOverrides as Callable).call(manager, {
      compaction: {
        ...(compaction.reserveTokens !== undefined ? { reserveTokens: compaction.reserveTokens } : {}),
        ...(compaction.keepRecentTokens !== undefined ? { keepRecentTokens: compaction.keepRecentTokens } : {}),
      },
    });
  }
  return manager;
}

/** True for a level Pi's SDK accepts. */
export function isPiThinkingLevel(value: unknown): value is string {
  return typeof value === "string" && (PI_THINKING_LEVELS as readonly string[]).includes(value);
}

/**
 * The thinking level Pi starts a session on: the user's configured default, or
 * Pi's own. Read before the session exists — a session's own level changes
 * move the manager's in-memory default, even though nothing is written.
 */
export function piDefaultThinkingLevel(settingsManager: Record<string, unknown> | null): string {
  const read = settingsManager?.getDefaultThinkingLevel;
  const configured = typeof read === "function" ? (read as Callable).call(settingsManager) : undefined;
  const level = typeof configured === "string" ? configured.trim() : "";
  return isPiThinkingLevel(level) ? level : PI_FALLBACK_THINKING_LEVEL;
}

/**
 * The exact provider/model picked in ADE, from Pi's catalog, or an error that
 * says why it cannot run.
 *
 * Pi's CLI resolver (`resolveCliModel`) is built for typed input: it matches a
 * partial id, picks another provider's model with the same id, and invents a
 * custom model id when nothing matches. Each of those runs, and bills, a
 * different model than the one picked. ADE's picks come from Pi's own catalog,
 * so an exact provider + id lookup is the whole contract.
 */
export async function resolvePiExactModel(runtime: unknown, ref: PiSdkModelRef): Promise<unknown> {
  const { provider, id } = normalizePiSdkModelRef(ref);
  const target = record(runtime);
  const getModel = target?.getModel;
  if (typeof getModel !== "function") {
    throw new Error(`Pi model "${provider}/${id}" cannot be selected: this Pi build has no exact model lookup (ModelRuntime.getModel). Update Pi.`);
  }
  const model = record(await Promise.resolve((getModel as Callable).call(runtime, provider, id)));
  // Checked again here so a Pi build whose lookup is looser still cannot
  // hand back a neighbour.
  if (model && model.provider === provider && model.id === id) return model;

  const getModels = target?.getModels;
  let providerModels: unknown[] = [];
  try {
    const listed = typeof getModels === "function" ? (getModels as Callable).call(runtime, provider) : [];
    providerModels = Array.isArray(listed) ? listed : [];
  } catch {
    providerModels = [];
  }
  const reason = providerModels.length
    ? `Pi's "${provider}" provider has no model "${id}"`
    : `Pi has no provider "${provider}" with models`;
  throw new Error(
    `Pi model "${provider}/${id}" is unavailable: ${reason}. ${BRAND.NAME} runs only the exact model you picked, so pick another model or add this one to your Pi profile.`,
  );
}
