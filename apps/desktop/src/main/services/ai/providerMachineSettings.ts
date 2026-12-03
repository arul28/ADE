import fs from "node:fs";
import path from "node:path";
import { resolveMachineAdeDir } from "../../../../../ade-cli/src/services/projects/machineLayout";
import {
  DEFAULT_PROVIDER_MACHINE_SETTINGS,
  isPiCacheWarmingMode,
  PROVIDER_IMAGE_SETTINGS,
  type ImageSettingProvider,
  piChatCacheWarmingMode,
  type PiCacheWarmingMode,
  piSettingsFileCacheWarming,
  type PiSettingsCacheWarming,
  type ProviderMachineSettings,
  type ProviderMachineSettingsSnapshot,
  type ProviderMachineSettingsUpdate,
  type ProviderMachineSettingsUpdateResult,
} from "../../../shared/providerMachineSettings";
import { captureError } from "../../../shared/sentry/capture";
import { piAgentDir } from "../shared/providerConfigHomes";
import { writeFileAtomic } from "../state/durableFile";

/**
 * This machine's provider behavior choices (`shared/providerMachineSettings.ts`),
 * in `~/.ade/provider-machine-settings.json`.
 *
 * The brain reads the file when it launches a provider, so a change applies to
 * the next chat or terminal started on this machine. The settings page of
 * another machine reaches it through that machine's pin (`ai` actions
 * `getProviderMachineSettings` / `setProviderMachineSettings`).
 */
export const PROVIDER_MACHINE_SETTINGS_FILE = "provider-machine-settings.json";

function machineAdeHome(env: NodeJS.ProcessEnv): string {
  return resolveMachineAdeDir(env);
}

export function providerMachineSettingsPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(machineAdeHome(env), PROVIDER_MACHINE_SETTINGS_FILE);
}

function normalize(raw: unknown): ProviderMachineSettings {
  const record = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const bool = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);
  const images = Object.fromEntries(Object.values(PROVIDER_IMAGE_SETTINGS)
    .map((key) => [key, bool(record[key], DEFAULT_PROVIDER_MACHINE_SETTINGS[key])])) as Pick<ProviderMachineSettings, (typeof PROVIDER_IMAGE_SETTINGS)[ImageSettingProvider]>;
  return {
    ...images,
    claudeKeepChatHistory: bool(record.claudeKeepChatHistory, DEFAULT_PROVIDER_MACHINE_SETTINGS.claudeKeepChatHistory),
    claudeAllowOwnWorktrees: bool(record.claudeAllowOwnWorktrees, DEFAULT_PROVIDER_MACHINE_SETTINGS.claudeAllowOwnWorktrees),
    piCacheWarmBetweenMessages: typeof record.piCacheWarmBetweenMessages === "boolean"
      ? record.piCacheWarmBetweenMessages
      : null,
  };
}

/** The saved choices, or the defaults when nothing (readable) is saved. Never throws. */
export function readProviderMachineSettings(env: NodeJS.ProcessEnv = process.env): ProviderMachineSettings {
  let raw: string;
  try {
    raw = fs.readFileSync(providerMachineSettingsPath(env), "utf8");
  } catch {
    return { ...DEFAULT_PROVIDER_MACHINE_SETTINGS };
  }
  try {
    return normalize(JSON.parse(raw));
  } catch (error) {
    captureError(error, { tags: { area: "provider_machine_settings", step: "read" }, handled: true, level: "warning" });
    return { ...DEFAULT_PROVIDER_MACHINE_SETTINGS };
  }
}

/** Whether chats of this provider may make pictures on this machine. */
export function providerMakesImages(provider: ImageSettingProvider, env: NodeJS.ProcessEnv = process.env): boolean {
  return readProviderMachineSettings(env)[PROVIDER_IMAGE_SETTINGS[provider]];
}

function writeProviderMachineSettings(settings: ProviderMachineSettings, env: NodeJS.ProcessEnv): void {
  const file = providerMachineSettingsPath(env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, `${JSON.stringify({ ...settings, updatedAt: new Date().toISOString() }, null, 2)}\n`);
}

/** Pi's global settings file on this machine (`PI_CODING_AGENT_DIR`, else `~/.pi/agent`). */
export function piSettingsFilePath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(piAgentDir({ env }), "settings.json");
}

function parsePiSettingsObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** What Pi's settings.json says about `cacheWarming`, without changing it. */
export function readPiSettingsCacheWarming(filePath: string): PiSettingsCacheWarming {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? { state: "missing", path: filePath }
      : { state: "unreadable", path: filePath };
  }
  const parsed = parsePiSettingsObject(raw);
  if (!parsed) return { state: "unreadable", path: filePath };
  return { state: "ok", path: filePath, cacheWarming: isPiCacheWarmingMode(parsed.cacheWarming) ? parsed.cacheWarming : null };
}

/**
 * Set `cacheWarming` in Pi's own settings.json and nothing else.
 *
 * The person's file: every other key stays as it was (values and order), the
 * write is atomic, and a file that does not parse as a JSON object is left
 * untouched and reported. A missing file is created with that one key, which
 * is what Pi itself would write.
 */
export function writePiSettingsCacheWarming(
  filePath: string,
  mode: PiCacheWarmingMode,
): { ok: true } | { ok: false; error: string } {
  let existing: Record<string, unknown> = {};
  let raw: string | null = null;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      return { ok: false, error: `Pi's settings file could not be read (${filePath}), so it was not changed.` };
    }
  }
  if (raw != null) {
    const parsed = parsePiSettingsObject(raw);
    if (!parsed) {
      return { ok: false, error: `Pi's settings file is not valid JSON (${filePath}), so it was not changed. Fix it, then try again.` };
    }
    existing = parsed;
  }
  if (existing.cacheWarming === mode) return { ok: true };
  const next = { ...existing, cacheWarming: mode };
  const eol = raw?.includes("\r\n") ? "\r\n" : "\n";
  const text = `${JSON.stringify(next, null, 2).replace(/\n/g, eol)}${eol}`;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileAtomic(filePath, text);
  } catch (error) {
    captureError(error, { tags: { area: "provider_machine_settings", step: "pi_settings_write" }, handled: true, level: "warning" });
    return { ok: false, error: `Pi's settings file could not be written (${filePath}).` };
  }
  return { ok: true };
}

/**
 * The `cacheWarming` a Pi chat on this machine starts with, for the worker
 * init: the machine's Pi choice, with a person's own `"off"` in the agent
 * folder's settings.json kept. Empty when no choice was made in DAEX.
 */
export function piChatCacheWarmingInit(
  agentDir: string,
  env: NodeJS.ProcessEnv = process.env,
): { cacheWarming?: PiCacheWarmingMode } {
  const chosen = readProviderMachineSettings(env).piCacheWarmBetweenMessages;
  if (chosen == null) return {};
  const file = readPiSettingsCacheWarming(path.join(agentDir, "settings.json"));
  const mode = piChatCacheWarmingMode(chosen, file.state === "ok" ? file.cacheWarming : null);
  return mode ? { cacheWarming: mode } : {};
}

export function getProviderMachineSettingsSnapshot(env: NodeJS.ProcessEnv = process.env): ProviderMachineSettingsSnapshot {
  return {
    settings: readProviderMachineSettings(env),
    piSettingsFile: readPiSettingsCacheWarming(piSettingsFilePath(env)),
  };
}

/** Save a change on this machine; with `writePiSettingsFile`, Pi's own file follows the Pi choice. */
export function updateProviderMachineSettings(
  update: ProviderMachineSettingsUpdate,
  env: NodeJS.ProcessEnv = process.env,
): ProviderMachineSettingsUpdateResult {
  const current = readProviderMachineSettings(env);
  const patch = update?.patch && typeof update.patch === "object" ? update.patch : {};
  const next = normalize({ ...current, ...patch });
  writeProviderMachineSettings(next, env);
  let piSettingsFileError: string | null = null;
  if (update?.writePiSettingsFile === true) {
    if (next.piCacheWarmBetweenMessages == null) {
      piSettingsFileError = "Choose whether Pi warms its cache between messages first.";
    } else {
      const written = writePiSettingsCacheWarming(piSettingsFilePath(env), piSettingsFileCacheWarming(next.piCacheWarmBetweenMessages));
      if (!written.ok) piSettingsFileError = written.error;
    }
  }
  return { ...getProviderMachineSettingsSnapshot(env), piSettingsFileError };
}
