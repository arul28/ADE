import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { PI_SDK_MIN_NODE } from "../chat/piSdkProtocol";
import { isPiLoopbackBaseUrl, piAuthSummary, piProviderAuthType, type PiAuthOptions } from "../chat/piSdkAuth";
import { acquirePiSdkConnection, releasePiSdkConnection } from "../chat/piSdkPool";
import { piThinkingLevel } from "../../../shared/cliLaunch";
import {
  createDynamicPiModelDescriptor,
  decodePiRegistryId,
  encodePiRegistryId,
} from "../../../shared/modelRegistry";
import type { AiPiProviderAuthSource, AiPiProviderStatus } from "../../../shared/types/config";
import { getPinnedToolStatus, resolvePinnedTool } from "../../../../../ade-cli/src/services/tools/pinnedTool";
import { pinnedToolBlocker } from "./pinnedProviderTools";
import { piExpiredSignIns, piSignInRefusedProviders } from "./piSignInRefusals";
import { BRAND } from "../../../shared/brand";

export { PI_SDK_MIN_NODE } from "../chat/piSdkProtocol";
export const PI_PACKAGE_NAME = "@earendil-works/pi-coding-agent" as const;

export type PiInstallation = {
  /**
   * ADE's pinned Pi CLI script (`dist/bundle/cli.js`). A JavaScript file: run it with
   * a Node >= PI_SDK_MIN_NODE, never directly.
   */
  cliPath: string | null;
  packageRoot: string | null;
  packageEntry: string | null;
  version: string | null;
  nodeVersion: string;
  sdkAvailable: boolean;
  cliAvailable: boolean;
  agentDir: string;
  settingsPath: string;
  authPath: string;
  modelsPath: string;
  modelsStorePath: string;
  blocker: string | null;
  /** Where the package came from: the dev/test override or ADE's pinned download. Null when missing. */
  source?: "env" | "tools-cache" | null;
};


export type PiModelPrice = { inputPricePer1M: number; outputPricePer1M?: number };

/**
 * A Pi model's base price from its catalog `cost` (pi-ai `ModelCost`, USD per
 * million tokens; `calculateCost` divides by 1e6). Null for no price or a zero
 * price: a subscription or local provider reports 0 for every model, which
 * says nothing about which one costs less.
 */
function piModelPrice(cost: unknown): PiModelPrice | null {
  const record = runtimeRecord(cost);
  const input = record?.input;
  if (typeof input !== "number" || !Number.isFinite(input) || input <= 0) return null;
  const output = record?.output;
  return {
    inputPricePer1M: input,
    ...(typeof output === "number" && Number.isFinite(output) && output >= 0 ? { outputPricePer1M: output } : {}),
  };
}

export type PiProfileInventory = {
  installed: boolean;
  sdkAvailable: boolean;
  cliAvailable: boolean;
  cliPath: string | null;
  packageRoot: string | null;
  version: string | null;
  agentDir: string;
  settingsPath: string;
  authPath: string;
  modelsPath: string;
  modelsStorePath: string;
  blocker: string | null;
  providers: AiPiProviderStatus[];
  availableModelIds: string[];
  /**
   * The thinking levels Pi offers per model, keyed like `availableModelIds`.
   * Only Pi's live runtime knows them, so a profile-file reading has none.
   */
  modelThinkingLevels?: Record<string, string[]>;
  /**
   * Pi's catalog price per model (USD per million tokens), keyed like
   * `availableModelIds`. Only Pi's live runtime reports it.
   */
  modelPrices?: Record<string, PiModelPrice>;
  stale: boolean;
  authFileDetected: boolean;
  modelsFileDetected: boolean;
  settingsFileDetected: boolean;
  error?: string | null;
  /** Names of the providers whose saved sign-in their server refused or that expired with nothing to renew it (`withPiSignInRefusals`). */
  signInRefused?: string[];
  /**
   * Those providers' models, taken out of `availableModelIds` so no picker or
   * count offers them. Kept here so their descriptors stay known: a chat on
   * one still resolves its model and fails into the sign-in card.
   */
  signInRefusedModelIds?: string[];
  /**
   * A profile-file reading served while Pi's worker is still listing the
   * models: it knows only `models.json`'s, not the ones a signed-in provider
   * gets from Pi's own catalog. No model count from it means "not known yet",
   * never "none" (`buildProviderConnections`).
   */
  modelsPending?: boolean;
};

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim().length ? value.trim() : null;
}

function homeDir(env: NodeJS.ProcessEnv): string {
  return nonEmpty(env.USERPROFILE) ?? nonEmpty(env.HOME) ?? os.homedir();
}

function packageRootFrom(start: string): string | null {
  let current = path.resolve(start);
  try {
    if (fs.statSync(current).isFile()) current = path.dirname(current);
  } catch {
    current = path.dirname(current);
  }
  for (;;) {
    const packageJson = path.join(current, "package.json");
    if (fs.existsSync(packageJson)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(packageJson, "utf8")) as Record<string, unknown>;
        if (parsed.name === PI_PACKAGE_NAME) return current;
      } catch {
        // Keep walking. A broken package.json should not hide another install.
      }
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function packageLocationFromRoot(root: string | null): { root: string | null; entry: string | null; version: string | null } {
  if (!root) return { root: null, entry: null, version: null };
  try {
    const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as Record<string, unknown>;
    const exportsRoot = packageJson.exports as Record<string, unknown> | undefined;
    const dotExport = exportsRoot?.["."] as Record<string, unknown> | undefined;
    const entryValue = dotExport?.import ?? packageJson.module ?? packageJson.main ?? "dist/index.js";
    const entry = typeof entryValue === "string" ? path.resolve(root, entryValue) : null;
    return {
      root,
      entry: entry && fs.existsSync(entry) ? entry : null,
      version: nonEmpty(packageJson.version),
    };
  } catch {
    return { root, entry: null, version: null };
  }
}

function nodeVersionAtLeast(actual: string, minimum = PI_SDK_MIN_NODE): boolean {
  const parse = (value: string): [number, number, number] => {
    const match = /^(\d+)\.(\d+)\.(\d+)/.exec(value);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : [0, 0, 0];
  };
  const a = parse(actual);
  const b = parse(minimum);
  return a[0] > b[0] || (a[0] === b[0] && (a[1] > b[1] || (a[1] === b[1] && a[2] >= b[2])));
}

function safeJson<T>(filePath: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

type PiPackageLocation = {
  root: string | null;
  entry: string | null;
  version: string | null;
  cli: string | null;
  source: "env" | "tools-cache" | null;
};

/** The dev/test override (`ADE_PI_PACKAGE_ROOT`), a package directory or a file inside one. */
function overridePackageLocation(env: NodeJS.ProcessEnv): PiPackageLocation | null {
  const configured = nonEmpty(env.ADE_PI_PACKAGE_ROOT) ?? nonEmpty(env.PI_CODING_AGENT_PACKAGE_ROOT);
  if (!configured) return null;
  let candidate = configured;
  try {
    candidate = fs.realpathSync(configured);
  } catch {
    // Reported as missing below.
  }
  const root = packageRootFrom(candidate) ?? (fs.existsSync(path.join(candidate, "package.json")) ? candidate : null);
  const location = packageLocationFromRoot(root);
  const cli = location.root ? path.join(location.root, "dist", "cli.js") : null;
  return { ...location, cli: cli && fs.existsSync(cli) ? cli : null, source: "env" };
}

/** ADE's pinned Pi package tree: the current pin, else the previous one while a new one downloads. */
function pinnedPackageLocation(env: NodeJS.ProcessEnv): PiPackageLocation | null {
  const pinned = resolvePinnedTool("pi", { env });
  const entry = pinned?.files.module;
  if (!pinned || !entry) return null;
  return {
    root: pinned.entryPath,
    entry,
    version: pinned.version,
    cli: pinned.files.cli ?? null,
    source: "tools-cache",
  };
}

/**
 * Resolve ADE's own Pi package without importing it: the dev/test override,
 * else ADE's pinned download. Never a Pi the user installed (PATH, npm global
 * roots, Volta, Homebrew). The Pi SDK runs inside ADE's Node, which must be
 * at least PI_SDK_MIN_NODE.
 */
export function resolvePiInstallation(env: NodeJS.ProcessEnv = process.env): PiInstallation {
  const location: PiPackageLocation = overridePackageLocation(env)
    ?? pinnedPackageLocation(env)
    ?? { root: null, entry: null, version: null, cli: null, source: null };
  const agentDir = path.resolve(nonEmpty(env.PI_CODING_AGENT_DIR) ?? path.join(homeDir(env), ".pi", "agent"));
  const nodeVersion = process.versions.node;
  const sdkAvailable = Boolean(location.root && location.entry && nodeVersionAtLeast(nodeVersion));
  let blocker: string | null = null;
  if (!location.root || !location.entry) {
    blocker = location.source === "env"
      ? "ADE_PI_PACKAGE_ROOT does not name an @earendil-works/pi-coding-agent package directory."
      : pinnedToolBlocker("Pi", getPinnedToolStatus("pi", { env }));
  } else if (!nodeVersionAtLeast(nodeVersion)) {
    blocker = `Pi SDK requires Node >= ${PI_SDK_MIN_NODE}; ${BRAND.NAME} is running Node ${nodeVersion}.`;
  }
  return {
    cliPath: location.root && location.entry ? location.cli : null,
    packageRoot: location.root,
    packageEntry: location.entry,
    version: location.version,
    nodeVersion,
    sdkAvailable,
    cliAvailable: Boolean(location.root && location.entry && location.cli),
    agentDir,
    settingsPath: path.join(agentDir, "settings.json"),
    authPath: path.join(agentDir, "auth.json"),
    modelsPath: path.join(agentDir, "models.json"),
    modelsStorePath: path.join(agentDir, "models-store.json"),
    blocker,
    source: location.root && location.entry ? location.source : null,
  };
}

/**
 * Settings reads Pi's profile files by the frozen `"settings"` rules: what a
 * provider shows here never moves with the per-turn usage classification.
 */
const SETTINGS_AUTH_RULES: PiAuthOptions = { rules: "settings" };

/** Read only provider/model metadata. Secret values are never returned. */
export function readPiProfileInventory(installation = resolvePiInstallation()): PiProfileInventory {
  const auth = safeJson<Record<string, unknown>>(installation.authPath) ?? {};
  const models = safeJson<Record<string, unknown>>(installation.modelsPath) ?? {};
  const settingsFileDetected = fs.existsSync(installation.settingsPath);
  const authFileDetected = fs.existsSync(installation.authPath);
  const modelsFileDetected = fs.existsSync(installation.modelsPath);
  const modelProviders = models.providers && typeof models.providers === "object" && !Array.isArray(models.providers)
    ? models.providers as Record<string, unknown>
    : {};
  const ids = new Set<string>();
  const providers = new Map<string, AiPiProviderStatus>();
  for (const [providerId, raw] of Object.entries(modelProviders)) {
    const provider = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const list = Array.isArray(provider.models) ? provider.models : [];
    for (const model of list) {
      const id = nonEmpty((model as Record<string, unknown> | null)?.id);
      if (id) ids.add(encodePiRegistryId("default", providerId, id));
    }
    const authInfo = piAuthSummary(auth[providerId], SETTINGS_AUTH_RULES);
    // LM Studio ships `apiKey: "lmstudio"` in models.json — a placeholder its
    // OpenAI-compatible endpoint requires and ignores — so keying off the
    // presence of a key classified a server the user runs as an API provider,
    // offered to "sign in" to it, and reported it connected on the strength of
    // a config file rather than a reachable server. A stored auth entry still
    // wins: it is the one evidence of an interactive credential, so a provider
    // behind a local gateway does not lose its sign-in.
    const localBaseUrl = isPiLoopbackBaseUrl(provider.baseUrl, SETTINGS_AUTH_RULES) ? nonEmpty(provider.baseUrl) : null;
    const authType = piProviderAuthType({
      authEntry: auth[providerId],
      baseUrl: provider.baseUrl,
      configKey: provider.apiKey,
    }, SETTINGS_AUTH_RULES);
    providers.set(providerId, {
      id: providerId,
      name: nonEmpty(provider.name) ?? providerId,
      modelCount: list.length,
      availableModelCount: 0,
      configured: Boolean(auth[providerId]) || Boolean(provider.apiKey) || Boolean(provider.baseUrl),
      authType,
      authMethods: authType === "api-key" || authType === "oauth" || authType === "local" ? [authType] : [],
      // Only for local providers: it is the endpoint the user runs, and the
      // one thing that distinguishes "a server you host" from "a key you paste".
      ...(localBaseUrl ? { baseUrl: localBaseUrl } : {}),
      ...(provider.apiKey ? { authSource: "models_json_key" as const } : {}),
      ...(authInfo.expiresAt !== undefined ? { authExpiresAt: authInfo.expiresAt } : {}),
    });
  }
  for (const [providerId, value] of Object.entries(auth)) {
    if (providers.has(providerId)) continue;
    const authInfo = piAuthSummary(value, SETTINGS_AUTH_RULES);
    providers.set(providerId, {
      id: providerId,
      name: providerId,
      modelCount: 0,
      availableModelCount: 0,
      configured: true,
      authType: authInfo.type,
      authMethods: authInfo.type === "api-key" || authInfo.type === "oauth" || authInfo.type === "local" ? [authInfo.type] : [],
      authSource: "stored",
      ...(authInfo.expiresAt !== undefined ? { authExpiresAt: authInfo.expiresAt } : {}),
    });
  }
  return {
    installed: Boolean(installation.packageRoot || installation.cliPath),
    sdkAvailable: installation.sdkAvailable,
    cliAvailable: installation.cliAvailable,
    cliPath: installation.cliPath,
    packageRoot: installation.packageRoot,
    version: installation.version,
    agentDir: installation.agentDir,
    settingsPath: installation.settingsPath,
    authPath: installation.authPath,
    modelsPath: installation.modelsPath,
    modelsStorePath: installation.modelsStorePath,
    blocker: installation.blocker,
    providers: [...providers.values()].sort((a, b) => a.name.localeCompare(b.name)),
    availableModelIds: [...ids].sort(),
    stale: false,
    authFileDetected,
    modelsFileDetected,
    settingsFileDetected,
  };
}

/**
 * The Pi providers (by id) whose saved sign-in is dead: refused by their
 * server (`piSignInRefusals`) or an OAuth sign-in past its expiry with no
 * refresh token to renew it. Pi itself still lists them as signed in.
 */
export function piDeadSignInProviderIds(authPath: string): ReadonlySet<string> {
  const refused = piSignInRefusedProviders(authPath);
  const expired = piExpiredSignIns(authPath);
  if (refused.size === 0) return expired;
  return new Set([...refused.keys(), ...expired]);
}

/**
 * The inventory with each provider whose saved sign-in is dead
 * (`piDeadSignInProviderIds`) marked not configured. Pi lists it as signed in
 * while the dead credential is on disk; with no other provider left, Pi reads
 * as signed out. Its models leave `availableModelIds` (no picker or count
 * offers them) for `signInRefusedModelIds`, so their descriptors stay known
 * and a chat on one fails into the sign-in card instead of losing its model.
 */
export function withPiSignInRefusals(inventory: PiProfileInventory): PiProfileInventory {
  const refused = piSignInRefusedProviders(inventory.authPath);
  const dead = piDeadSignInProviderIds(inventory.authPath);
  if (dead.size === 0) return inventory;
  const names: string[] = [];
  const providers = inventory.providers.map((provider) => {
    if (!dead.has(provider.id)) return provider;
    names.push(provider.name !== provider.id ? provider.name : refused.get(provider.id) ?? provider.id);
    return { ...provider, configured: false, availableModelCount: 0 };
  });
  const availableModelIds: string[] = [];
  const signInRefusedModelIds: string[] = [];
  for (const id of inventory.availableModelIds) {
    const providerId = decodePiRegistryId(id)?.providerId;
    (providerId && dead.has(providerId) ? signInRefusedModelIds : availableModelIds).push(id);
  }
  if (!names.length && !signInRefusedModelIds.length) return inventory;
  return {
    ...inventory,
    providers,
    availableModelIds,
    ...(names.length ? { signInRefused: names } : {}),
    ...(signInRefusedModelIds.length ? { signInRefusedModelIds } : {}),
  };
}

function providerAuthSourcePath(
  source: AiPiProviderAuthSource | undefined,
  installation: PiInstallation,
): string | undefined {
  if (source === "stored") return installation.authPath;
  if (source === "models_json_key" || source === "models_json_command") return installation.modelsPath;
  return undefined;
}

function runtimeRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function runtimeAuthType(
  value: Record<string, unknown> | null,
  fallback: AiPiProviderStatus | undefined,
): "api-key" | "oauth" | "local" | null {
  const type = nonEmpty(value?.type)?.toLowerCase();
  if (type === "oauth" || type === "token") return "oauth";
  if (type === "api_key" || type === "api-key" || type === "apikey") return "api-key";
  return fallback?.authType === "unknown" ? null : fallback?.authType ?? null;
}

function runtimeAuthSource(
  value: Record<string, unknown> | null,
  fallback: AiPiProviderStatus | undefined,
): AiPiProviderAuthSource {
  const source = nonEmpty(value?.source);
  if (source === "stored" || source === "runtime" || source === "environment"
    || source === "fallback" || source === "models_json_key" || source === "models_json_command") {
    return source;
  }
  return fallback?.authSource ?? null;
}

function runtimeConfigured(value: Record<string, unknown> | null): boolean {
  return value?.configured === true || value?.authenticated === true || value?.isAuthenticated === true;
}

/**
 * ADE's effort choices for one Pi model: the thinking levels Pi offers for it,
 * as the values `piThinkingLevel` hands back to Pi. Undefined when Pi reported
 * none (a profile-file reading), and empty for a model that cannot think.
 */
function piReasoningTiers(levels: readonly string[] | undefined): string[] | undefined {
  if (!levels) return undefined;
  const tiers = [...new Set(levels.map((level) => piThinkingLevel(level)).filter((level): level is string => Boolean(level)))];
  // "off" alone is not a choice.
  return tiers.some((tier) => tier !== "off") ? tiers : [];
}

/**
 * Build one canonical set of model descriptors from the Pi inventory. A dead
 * sign-in's models are included (after the usable ones, so none is the
 * default): a chat on one must still resolve it. The catalog leaves them out
 * of the picker (`piDeadSignInProviderIds`).
 */
export function piModelDescriptorsFromInventory(inventory: PiProfileInventory) {
  const providersById = new Map(inventory.providers.map((provider) => [provider.id, provider] as const));
  return [...inventory.availableModelIds, ...(inventory.signInRefusedModelIds ?? [])].flatMap((modelId) => {
    const decoded = decodePiRegistryId(modelId);
    if (!decoded) return [];
    const provider = providersById.get(decoded.providerId);
    const reasoningTiers = piReasoningTiers(inventory.modelThinkingLevels?.[modelId]);
    const price = inventory.modelPrices?.[modelId];
    return [createDynamicPiModelDescriptor(decoded.providerId, decoded.modelId, {
      profileId: decoded.profileId,
      displayName: `${provider?.name ?? decoded.providerId} / ${decoded.modelId}`,
      ...(provider?.authMethods.length ? { authTypes: provider.authMethods } : {}),
      ...(reasoningTiers ? { reasoningTiers, capabilities: { reasoning: reasoningTiers.length > 0 } } : {}),
      ...(price ?? {}),
      // Pi's chat accent, so a Pi model reads as Pi wherever the per-model
      // colour is used instead of the provider accent.
      color: "#181C25",
    })];
  });
}

export async function probePiProfileInventory(
  installation = resolvePiInstallation(),
): Promise<PiProfileInventory> {
  const fallback = readPiProfileInventory(installation);
  if (!installation.sdkAvailable || !installation.packageRoot || !installation.packageEntry) return fallback;

  let acquired: Awaited<ReturnType<typeof acquirePiSdkConnection>> | null = null;
  const poolKey = `pi-inventory:${installation.agentDir}:${randomUUID()}`;
  try {
    // Inventory is deliberately served by the same isolated worker boundary
    // as chat. The Electron main process must never import Pi's code: its
    // top-level code loads the user's Pi extensions, which can run anything.
    acquired = await acquirePiSdkConnection({
      poolKey,
      packageRoot: installation.packageRoot,
      packageEntry: installation.packageEntry,
      cwd: path.resolve(process.cwd()),
      agentDir: installation.agentDir,
      inventoryOnly: true,
      baseEnv: process.env,
    });
    const availableModels = acquired.pooled.ready?.availableModels ?? [];
    const availableCounts = new Map<string, number>();
    const modelThinkingLevels: Record<string, string[]> = {};
    const modelPrices: Record<string, PiModelPrice> = {};
    const availableModelIds = availableModels.flatMap((model) => {
      const record = runtimeRecord(model);
      const providerId = nonEmpty(record?.provider);
      const modelId = nonEmpty(record?.id);
      if (!providerId || !modelId) return [];
      availableCounts.set(providerId, (availableCounts.get(providerId) ?? 0) + 1);
      const registryId = encodePiRegistryId("default", providerId, modelId);
      if (Array.isArray(record?.thinkingLevels)) {
        modelThinkingLevels[registryId] = record.thinkingLevels.filter((level): level is string => typeof level === "string");
      }
      const price = piModelPrice(record?.cost);
      if (price) modelPrices[registryId] = price;
      return [registryId];
    });
    const runtimeAuth = await acquired.pooled.requestAuth().catch(() => []);
    const fallbackProvidersById = new Map(fallback.providers.map((provider) => [provider.id, provider] as const));
    const providersById = new Map<string, AiPiProviderStatus>();

    for (const item of Array.isArray(runtimeAuth) ? runtimeAuth : []) {
      const runtime = runtimeRecord(item);
      const providerId = nonEmpty(runtime?.id);
      if (!providerId) continue;
      const fallbackProvider = fallbackProvidersById.get(providerId);
      // A loopback provider stays local only when Pi's runtime has no auth
      // type of its own to report.
      const authType = runtimeAuthType(runtime, fallbackProvider)
        ?? (fallbackProvider?.authType === "local" ? "local" as const : null);
      const authMethods: Array<"api-key" | "oauth" | "local"> = fallbackProvider?.authMethods
        ?? (authType ? [authType] : []);
      providersById.set(providerId, {
        id: providerId,
        name: nonEmpty(runtime?.name) ?? fallbackProvider?.name ?? providerId,
        modelCount: Math.max(fallbackProvider?.modelCount ?? 0, availableCounts.get(providerId) ?? 0),
        availableModelCount: availableCounts.get(providerId) ?? 0,
        configured: Boolean(runtimeConfigured(runtime) || fallbackProvider?.configured || (availableCounts.get(providerId) ?? 0) > 0),
        authType,
        authMethods,
        // Pi's live provider list carries no endpoint, so the profile-file
        // reading is the only source of a local provider's base URL.
        ...(fallbackProvider?.baseUrl ? { baseUrl: fallbackProvider.baseUrl } : {}),
        authSource: runtimeAuthSource(runtime, fallbackProvider),
        authLabel: nonEmpty(runtime?.label) ?? fallbackProvider?.authLabel ?? null,
        subscription: fallbackProvider?.subscription === true,
        loginLabel: fallbackProvider?.loginLabel ?? null,
        authExpiresAt: fallbackProvider?.authExpiresAt ?? null,
      });
      fallbackProvidersById.delete(providerId);
    }

    for (const providerId of availableCounts.keys()) {
      if (providersById.has(providerId)) continue;
      const fallbackProvider = fallbackProvidersById.get(providerId);
      providersById.set(providerId, fallbackProvider ?? {
        id: providerId,
        name: providerId,
        modelCount: availableCounts.get(providerId) ?? 0,
        availableModelCount: availableCounts.get(providerId) ?? 0,
        configured: true,
        authType: null,
        authMethods: [],
      });
      fallbackProvidersById.delete(providerId);
    }

    for (const [providerId, fallbackProvider] of fallbackProvidersById.entries()) {
      providersById.set(providerId, fallbackProvider);
    }

    return {
      installed: true,
      sdkAvailable: installation.sdkAvailable,
      cliAvailable: installation.cliAvailable,
      cliPath: installation.cliPath,
      packageRoot: installation.packageRoot,
      version: installation.version,
      agentDir: installation.agentDir,
      settingsPath: installation.settingsPath,
      authPath: installation.authPath,
      modelsPath: installation.modelsPath,
      modelsStorePath: installation.modelsStorePath,
      blocker: installation.blocker,
      providers: [...providersById.values()].sort((a, b) => a.name.localeCompare(b.name)),
      availableModelIds: [...new Set(availableModelIds)].sort(),
      ...(Object.keys(modelThinkingLevels).length ? { modelThinkingLevels } : {}),
      ...(Object.keys(modelPrices).length ? { modelPrices } : {}),
      stale: false,
      authFileDetected: fallback.authFileDetected,
      modelsFileDetected: fallback.modelsFileDetected,
      settingsFileDetected: fallback.settingsFileDetected,
    };
  } catch (error) {
    return {
      ...fallback,
      stale: true,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    if (acquired) {
      releasePiSdkConnection(poolKey, acquired.generation);
      await acquired.pooled.waitForExit().catch(() => undefined);
    }
  }
}

export function providerPathForPiAuthSource(
  source: AiPiProviderAuthSource | undefined,
  installation: PiInstallation,
): string | undefined {
  return providerAuthSourcePath(source, installation);
}
