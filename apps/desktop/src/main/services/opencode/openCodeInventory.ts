import { resolveAdeCacheFile } from "../shared/adeCacheFile";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { OpenCodeClient } from "@opencode/client";
import type { Logger } from "../logging/logger";
import type { EffectiveProjectConfig, OpenCodeProviderSummary, ProjectConfigFile } from "../../../shared/types";
import type { OpenCodeProviderAuthMethods } from "../../../shared/types/config";
import {
  createDynamicOpenCodeModelDescriptor,
  isLocalProviderFamily,
  modelSupportsFastMode,
  normalizeAnthropicRuntimeAlias,
  replaceDynamicOpenCodeModelDescriptors,
  type ModelCapabilities,
  type ModelDescriptor,
  type OpenCodeFastRoute,
  type OpenCodeFastRoutes,
} from "../../../shared/modelRegistry";
import { openCodeProviderDisplayName } from "../../../shared/opencodeProviders";
import { compareTextInsensitive } from "../../../shared/formatting";
import { isFreeModelId } from "../../../shared/freeModels";
import { stableStringify } from "../shared/utils";
import {
  OPENCODE_UNOFFERED_INTEGRATION_IDS,
  openCodeAuthMethodsFromIntegrations,
  type OpenCodeIntegrationInfo,
} from "./openCodeAuthMethods";
import { resolveOpenCodeBinaryPath } from "./openCodeBinaryManager";
import { buildOpenCodeConfig, type DiscoveredLocalModelEntry, sharedOpenCodeProfileFor } from "./openCodeConfig";
import { acquireOpenCodeServer, waitForOpenCodeCatalog } from "./openCodeServer";

/**
 * OpenCode's model and provider inventory, for the model picker and settings.
 *
 * The persisted cache is the source for the picker: drawing it never starts a
 * server. A probe runs only when no usable cache exists, when the config or a
 * key changed (`clearOpenCodeInventoryCache` marks the cache stale), or when
 * the user asks for a refresh — and it runs on the shared server, which it
 * leases and releases. 1.x started a fresh server for every probe on a 60 s TTL,
 * which kept a whole OpenCode process busy for nothing.
 */

/** A probe result stays good this long without a config or key change. */
const TTL_MS = 6 * 60 * 60_000;
const CATALOG_RETRY_DELAY_MS = 750;
/**
 * A server younger than this has not had its startup models.dev refresh land
 * (measured on 2.4.2: about 0.6 s after the plugins, 1.3-1.5 s after start).
 * OpenCode announces a refresh only when the catalog changed, so silence is no
 * signal; the server's age is.
 */
const CATALOG_YOUNG_SERVER_MS = 3_000;
/** How long a probe keeps re-listing a young catalog before it gives up on settling. */
const CATALOG_SETTLE_BOUND_MS = 6_000;
/** A failed probe is not retried sooner, so a broken binary is not relaunched per picker open. */
const ERROR_TTL_MS = 60_000;
// 3: sign-in methods include cloud logins (OpenCode `external` methods).
// 4: a Google add-on OAuth is a `hidden` method, not a startable one; or
//    descriptors carry `openCodeSelfDefined` (two branches each took 4).
// 5: both of the 4s above, so a cache written by either one is dropped.
const PERSISTED_INVENTORY_VERSION = 5;

/** Metadata for an OpenCode provider (integration) in settings. */
export type OpenCodeProviderInfo = OpenCodeProviderSummary;

export type OpenCodeInventoryResult = {
  /** Selectable model ids for connected providers only. */
  modelIds: string[];
  providers: OpenCodeProviderInfo[];
  error: string | null;
  descriptors: ModelDescriptor[];
};

type CacheEntry = {
  cachedAt: number;
  projectRoot: string;
  configFingerprint: string;
  passiveConfigFingerprint: string;
  /** A config or key changed since this was probed: usable to draw, not to trust. */
  stale: boolean;
  modelIds: string[];
  providers: OpenCodeProviderInfo[];
  /** Everything handed to the model registry, folded fast siblings included. */
  registryDescriptors: ModelDescriptor[];
  authMethods: OpenCodeProviderAuthMethods;
  error: string | null;
};

function selectableDescriptors(
  entry: Pick<CacheEntry, "modelIds" | "registryDescriptors">,
): ModelDescriptor[] {
  const byId = new Map(entry.registryDescriptors.map((descriptor) => [descriptor.id, descriptor]));
  return entry.modelIds.flatMap((id) => {
    const descriptor = byId.get(id);
    return descriptor ? [descriptor] : [];
  });
}

let inventoryCache: CacheEntry | null = null;
/**
 * The registry holds a borrowed project's models, not `inventoryCache`'s: a
 * read served from `inventoryCache` must load its own back first, or a launch
 * naming one of its ids is refused.
 */
let registryBorrowed = false;
function loadRegistry(descriptors: ModelDescriptor[], borrowed = false): void {
  replaceDynamicOpenCodeModelDescriptors(descriptors);
  registryBorrowed = borrowed;
}
/** `inventoryCache` answers a read: its models must be the ones the registry knows. */
function registryFor(cache: CacheEntry): CacheEntry {
  if (registryBorrowed) loadRegistry(cache.registryDescriptors);
  return cache;
}
const probeInFlightMap = new Map<string, Promise<OpenCodeInventoryResult>>();
/**
 * The local models the last probe saw. Other shared-server users (auth) build
 * their config from this, because the server's config is one file and a lease
 * without the local providers would hot-reload them away from running chats.
 */
let lastDiscoveredLocalModels: DiscoveredLocalModelEntry[] | undefined;

export function lastOpenCodeDiscoveredLocalModels(): DiscoveredLocalModelEntry[] | undefined {
  return lastDiscoveredLocalModels;
}

// ── Credential source (non-secret) ─────────────────────────────────────────

function hasConfiguredOpenCodeApiKey(
  projectConfig: ProjectConfigFile | EffectiveProjectConfig,
  providerId: string,
): boolean {
  const normalizedProviderId = providerId.trim().toLowerCase();
  const configured = projectConfig.ai?.apiKeys ?? {};
  if (Object.entries(configured).some(([id, key]) => (
    id.trim().toLowerCase() === normalizedProviderId
    && typeof key === "string"
    && key.trim().length > 0
  ))) {
    return true;
  }

  // User-supplied config content still reaches the server. It is safe to
  // inspect the shape here, but never carry the value across the status boundary.
  const inheritedContent = process.env.OPENCODE_CONFIG_CONTENT?.trim();
  if (!inheritedContent) return false;
  try {
    const parsed = JSON.parse(inheritedContent) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
    const providers = (parsed as Record<string, unknown>).providers;
    if (!providers || typeof providers !== "object" || Array.isArray(providers)) return false;
    const entry = (providers as Record<string, unknown>)[providerId]
      ?? (providers as Record<string, unknown>)[normalizedProviderId];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    const settings = (entry as Record<string, unknown>).settings;
    return Boolean(
      settings
      && typeof settings === "object"
      && !Array.isArray(settings)
      && typeof (settings as Record<string, unknown>).apiKey === "string"
      && ((settings as Record<string, unknown>).apiKey as string).trim().length > 0,
    );
  } catch {
    return false;
  }
}

function resolveOpenCodeCredentialSource(
  projectConfig: ProjectConfigFile | EffectiveProjectConfig,
  providerId: string,
  envVars: string[] | undefined,
): OpenCodeProviderInfo["credentialSource"] {
  if (hasConfiguredOpenCodeApiKey(projectConfig, providerId)) return "config";
  if (envVars?.some((envVar) => {
    const value = process.env[envVar];
    return typeof value === "string" && value.trim().length > 0;
  })) {
    return "env";
  }
  return undefined;
}

function stripEphemeralCredentialSource(provider: OpenCodeProviderInfo): OpenCodeProviderInfo {
  const { credentialSource: _credentialSource, ...stable } = provider;
  return stable;
}

// ── Cross-launch persistence ───────────────────────────────────────────────
//
// Keyed by project root, in Electron userData. It carries the registry
// descriptors as well as the provider list, so a cold start draws the picker
// from disk instead of starting a server.

type PersistedInventoryEntry = {
  savedAt: number;
  configFingerprint: string;
  passiveConfigFingerprint: string;
  stale: boolean;
  modelIds: string[];
  providers: OpenCodeProviderInfo[];
  registryDescriptors: ModelDescriptor[];
  authMethods: OpenCodeProviderAuthMethods;
};

type PersistedInventoryFile = {
  version: number;
  entries: Record<string, PersistedInventoryEntry>;
};

let persistPathOverride: string | null = null;
let persistedInventoryMemo: PersistedInventoryFile | null = null;

function resolvePersistedInventoryPath(): string {
  if (persistPathOverride) return persistPathOverride;
  const envOverride = process.env.ADE_OPENCODE_INVENTORY_CACHE_FILE?.trim();
  if (envOverride) return path.resolve(envOverride);
  return resolveAdeCacheFile("opencode-inventory-cache.json");
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isProviderInfo(value: unknown): value is OpenCodeProviderInfo {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const info = value as Record<string, unknown>;
  return typeof info.id === "string"
    && typeof info.name === "string"
    && typeof info.connected === "boolean"
    && typeof info.modelCount === "number"
    && Number.isFinite(info.modelCount)
    && (info.availableModelCount === undefined
      || (typeof info.availableModelCount === "number" && Number.isFinite(info.availableModelCount)))
    && (info.envVars === undefined || isStringArray(info.envVars));
}

function isDescriptor(value: unknown): value is ModelDescriptor {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.id === "string" && typeof record.displayName === "string" && record.providerRoute === "opencode";
}

function readPersistedInventoryFile(): PersistedInventoryFile {
  if (persistedInventoryMemo) return persistedInventoryMemo;
  const empty: PersistedInventoryFile = { version: PERSISTED_INVENTORY_VERSION, entries: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(resolvePersistedInventoryPath(), "utf8")) as unknown;
    const record = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
    // A file from another layout (the 1.x provider-only list) is dropped whole.
    if (!record || record.version !== PERSISTED_INVENTORY_VERSION || !record.entries || typeof record.entries !== "object") {
      persistedInventoryMemo = empty;
      return empty;
    }
    const entries: Record<string, PersistedInventoryEntry> = {};
    for (const [projectRoot, raw] of Object.entries(record.entries as Record<string, unknown>)) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const entry = raw as Record<string, unknown>;
      if (typeof entry.savedAt !== "number" || !Number.isFinite(entry.savedAt)) continue;
      if (typeof entry.configFingerprint !== "string" || typeof entry.passiveConfigFingerprint !== "string") continue;
      if (!isStringArray(entry.modelIds)) continue;
      if (!Array.isArray(entry.providers) || !entry.providers.every(isProviderInfo)) continue;
      if (!Array.isArray(entry.registryDescriptors) || !entry.registryDescriptors.every(isDescriptor)) continue;
      const authMethods = entry.authMethods && typeof entry.authMethods === "object" && !Array.isArray(entry.authMethods)
        ? entry.authMethods as OpenCodeProviderAuthMethods
        : {};
      entries[projectRoot] = {
        savedAt: entry.savedAt,
        configFingerprint: entry.configFingerprint,
        passiveConfigFingerprint: entry.passiveConfigFingerprint,
        stale: entry.stale === true,
        modelIds: entry.modelIds,
        // A cache written before a house service was renamed still shows ADE's name.
        providers: (entry.providers as OpenCodeProviderInfo[]).map((provider) => ({
          ...stripEphemeralCredentialSource(provider),
          name: openCodeProviderDisplayName(provider.id, provider.name),
        })),
        registryDescriptors: entry.registryDescriptors as ModelDescriptor[],
        authMethods,
      };
    }
    persistedInventoryMemo = { version: PERSISTED_INVENTORY_VERSION, entries };
  } catch {
    persistedInventoryMemo = empty;
  }
  return persistedInventoryMemo;
}

function writePersistedInventoryFile(file: PersistedInventoryFile): void {
  persistedInventoryMemo = file;
  try {
    const filePath = resolvePersistedInventoryPath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(file), "utf8");
    fs.renameSync(tmp, filePath);
  } catch {
    // Non-critical — persistence failures must not break the probe.
  }
}

// ── Change generation ─────────────────────────────────────────────────────
//
// A chat's model catalog is built from this inventory and cached beside it.
// It compares this generation to the one it was built under, so a probe that
// found new models (another runtime's, Settings') or a cleared cache (a key or
// login changed) marks the catalog stale instead of leaving the old list up.
let inventoryGlobalGeneration = 0;
const inventoryRootGenerations = new Map<string, number>();

/** Moves when this project's inventory changes, or every project's is cleared. */
export function openCodeInventoryGeneration(projectRoot: string): string {
  return `${inventoryGlobalGeneration}:${inventoryRootGenerations.get(projectRoot) ?? 0}`;
}

// A stale entry (a routine clear) with the same models is no change: the catalog built from it lists them already.
function sameInventory(previous: PersistedInventoryEntry | undefined, entry: CacheEntry): boolean {
  if (!previous) return false;
  return JSON.stringify(previous.modelIds) === JSON.stringify(entry.modelIds)
    && JSON.stringify(previous.providers) === JSON.stringify(entry.providers.map(stripEphemeralCredentialSource));
}

function persistEntry(entry: CacheEntry): void {
  const file = readPersistedInventoryFile();
  if (!sameInventory(file.entries[entry.projectRoot], entry)) {
    inventoryRootGenerations.set(entry.projectRoot, (inventoryRootGenerations.get(entry.projectRoot) ?? 0) + 1);
  }
  writePersistedInventoryFile({
    version: PERSISTED_INVENTORY_VERSION,
    entries: {
      ...file.entries,
      [entry.projectRoot]: {
        savedAt: entry.cachedAt,
        configFingerprint: entry.configFingerprint,
        passiveConfigFingerprint: entry.passiveConfigFingerprint,
        stale: false,
        modelIds: entry.modelIds,
        providers: entry.providers.map(stripEphemeralCredentialSource),
        registryDescriptors: entry.registryDescriptors,
        authMethods: entry.authMethods,
      },
    },
  });
}

/** Load the last persisted provider list for a project (empty when none). */
export function loadPersistedOpenCodeInventory(projectRoot: string): OpenCodeProviderInfo[] {
  return readPersistedInventoryFile().entries[projectRoot]?.providers ?? [];
}

/**
 * The cached descriptor for one OpenCode provider's model, from any project's
 * last inventory. Sync and disk-only on purpose: a launch resolves on the hot
 * path and must not start an OpenCode server just to learn a context window.
 */
export function findPersistedOpenCodeModelDescriptor(providerId: string, modelId: string): ModelDescriptor | null {
  const wantProvider = providerId.trim();
  const wantModel = modelId.trim();
  for (const entry of Object.values(readPersistedInventoryFile().entries)) {
    const match = entry.registryDescriptors.find((descriptor) =>
      descriptor.openCodeProviderId === wantProvider && descriptor.openCodeModelId === wantModel);
    if (match) return match;
  }
  return null;
}

/** Every cached model an OpenCode provider serves, deduplicated across projects. */
export function listPersistedOpenCodeProviderModels(providerId: string): ModelDescriptor[] {
  const wantProvider = providerId.trim();
  const seen = new Map<string, ModelDescriptor>();
  for (const entry of Object.values(readPersistedInventoryFile().entries)) {
    for (const descriptor of entry.registryDescriptors) {
      if (descriptor.openCodeProviderId !== wantProvider || !descriptor.openCodeModelId) continue;
      if (!seen.has(descriptor.openCodeModelId)) seen.set(descriptor.openCodeModelId, descriptor);
    }
  }
  return [...seen.values()];
}

/** Test hook: point persistence at a temp file and drop the in-memory memo. */
export function __setOpenCodeInventoryPersistencePathForTests(filePath: string | null): void {
  persistPathOverride = filePath;
  persistedInventoryMemo = null;
}

/** Adopt a persisted entry as the in-memory cache and load its models into the registry. */
function hydrateFromPersisted(projectRoot: string, entry: PersistedInventoryEntry): CacheEntry {
  loadRegistry(entry.registryDescriptors);
  inventoryCache = {
    cachedAt: entry.savedAt,
    projectRoot,
    configFingerprint: entry.configFingerprint,
    passiveConfigFingerprint: entry.passiveConfigFingerprint,
    stale: entry.stale,
    modelIds: entry.modelIds,
    providers: entry.providers,
    registryDescriptors: entry.registryDescriptors,
    authMethods: entry.authMethods,
    error: null,
  };
  return inventoryCache;
}

/**
 * Drop the in-memory inventory and mark every persisted one stale: a config or
 * key changed, so the next probe must ask the server. The persisted models
 * still draw the picker until then.
 *
 * `modelsMayHaveChanged: false`: a routine clear (every forced status read)
 * that knows of no change. The generation then stays, and the next probe
 * moves it only if it finds other models (`persistEntry`).
 */
export function clearOpenCodeInventoryCache(options?: { modelsMayHaveChanged?: boolean }): void {
  const hadMemory = inventoryCache != null;
  const bump = options?.modelsMayHaveChanged !== false;
  inventoryCache = null;
  const file = readPersistedInventoryFile();
  if (!Object.values(file.entries).some((entry) => !entry.stale)) {
    // Only a real drop moves the generation: a status read with no OpenCode
    // installed clears an already empty cache on every read.
    if (hadMemory && bump) inventoryGlobalGeneration += 1;
    return;
  }
  if (bump) inventoryGlobalGeneration += 1;
  writePersistedInventoryFile({
    version: PERSISTED_INVENTORY_VERSION,
    entries: Object.fromEntries(
      Object.entries(file.entries).map(([projectRoot, entry]) => [projectRoot, { ...entry, stale: true }]),
    ),
  });
}

/** The provider ids with a key in ADE's store; values stay in the store. */
function storedApiKeyProviderIds(): string[] {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const store = require("../ai/apiKeyStore") as { listStoredProviders: () => string[] };
    return store.listStoredProviders().map((id) => id.trim().toLowerCase()).sort();
  } catch {
    // Key store may not be available (e.g. unit tests).
    return [];
  }
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function fingerprintOpenCodeConfig(
  projectConfig: ProjectConfigFile | EffectiveProjectConfig,
  discoveredLocalModels?: DiscoveredLocalModelEntry[],
): string {
  const ai = projectConfig.ai ?? {};
  // Hashed: the config holds API keys, and the fingerprint is written to disk.
  return sha256Hex(stableStringify({
    apiKeys: ai.apiKeys ?? {},
    storedKeys: storedApiKeyProviderIds(),
    localProviders: ai.localProviders ?? {},
    customProviders: ai.customProviders ?? [],
    customModelSlugs: ai.customModelSlugs ?? [],
    discoveredModels: discoveredLocalModels?.map((m) => `${m.provider}/${m.modelId}`).sort() ?? [],
  }));
}

// ── Variants and fast routes ───────────────────────────────────────────────

const OPENCODE_REASONING_VARIANT_ALIASES: Record<string, string> = {
  none: "none",
  dynamic: "dynamic",
  off: "off",
  minimal: "minimal",
  mini: "minimal",
  low: "low",
  medium: "medium",
  med: "medium",
  high: "high",
  xhigh: "xhigh",
  "extra-high": "xhigh",
  extra_high: "xhigh",
  max: "max",
  ultracode: "ultracode",
  ultra_code: "ultracode",
  "ultra-code": "ultracode",
};

const OPENCODE_SERVICE_VARIANT_ALIASES: Record<string, string> = {
  fast: "fast",
};

function addUnique(out: string[], value: string): void {
  if (!out.some((entry) => entry.trim().toLowerCase() === value)) out.push(value);
}

function normalizeVariantKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, "-");
}

/** The effort in a key that combines it with Fast (`high-fast`, `fast_high`), else null. */
function combinedFastVariantEffort(key: string): string | null {
  const match = /^fast[-_](.+)$/.exec(key) ?? /^(.+)[-_]fast$/.exec(key);
  const effort = match?.[1];
  if (!effort) return null;
  return OPENCODE_REASONING_VARIANT_ALIASES[effort] ?? OPENCODE_REASONING_VARIANT_ALIASES[effort.replace(/_/g, "-")] ?? effort;
}

/** Sorts a 2.0 model's variant ids into ADE reasoning and service tiers. */
export function classifyOpenCodeVariants(model: { variants?: ReadonlyArray<{ id: string }> }): {
  reasoningTiers: string[];
  serviceTiers: string[];
  /** ADE tier to OpenCode's own variant key, only where the two differ. */
  variantKeys: Record<string, string>;
  /** ADE effort to OpenCode's key that runs it with Fast (`high` -> `high-fast`). */
  fastVariantKeys: Record<string, string>;
} {
  const reasoningTiers: string[] = [];
  const serviceTiers: string[] = [];
  const variantKeys: Record<string, string> = {};
  const fastVariantKeys: Record<string, string> = {};
  // The first key that normalizes to a tier names it, the same key the tier
  // list keeps.
  const rememberKey = (tier: string, rawKey: string): void => {
    if (rawKey !== tier && !(tier in variantKeys)) variantKeys[tier] = rawKey;
  };
  for (const variant of model.variants ?? []) {
    const rawKey = typeof variant?.id === "string" ? variant.id : "";
    const key = normalizeVariantKey(rawKey);
    // `default` is the model without a variant, not a tier of its own.
    if (!key || key === "default") continue;
    const serviceTier = OPENCODE_SERVICE_VARIANT_ALIASES[key];
    if (serviceTier) {
      if (!serviceTiers.includes(serviceTier)) rememberKey(serviceTier, rawKey);
      addUnique(serviceTiers, serviceTier);
      continue;
    }
    // A combined key is Fast plus an effort, not an effort of its own.
    const fastEffort = combinedFastVariantEffort(key);
    if (fastEffort) {
      if (!(fastEffort in fastVariantKeys)) fastVariantKeys[fastEffort] = rawKey;
      continue;
    }
    const tier = OPENCODE_REASONING_VARIANT_ALIASES[key] ?? key;
    if (!reasoningTiers.includes(tier)) rememberKey(tier, rawKey);
    addUnique(reasoningTiers, tier);
  }
  return { reasoningTiers, serviceTiers, variantKeys, fastVariantKeys };
}

/** Fast routes a model's own variants give: a plain `fast` key, combined keys, or both. */
function openCodeFastRoutesFromVariants(
  variants: ReturnType<typeof classifyOpenCodeVariants>,
): OpenCodeFastRoutes | undefined {
  const byEffort = Object.fromEntries(
    Object.entries(variants.fastVariantKeys).map(([effort, variant]) => [effort, { variant }]),
  );
  const hasByEffort = Object.keys(byEffort).length > 0;
  const withoutEffort = variants.serviceTiers.includes("fast")
    ? { variant: variants.variantKeys.fast ?? "fast" }
    : undefined;
  if (!withoutEffort && !hasByEffort) return undefined;
  return { ...(withoutEffort ? { withoutEffort } : {}), ...(hasByEffort ? { byEffort } : {}) };
}

const FAST_SIBLING_SUFFIX = "-fast";

/**
 * The base model id when `model` is the fast sibling OpenCode builds from a
 * models.dev fast mode: id `<base>-fast`, sent to the provider API as
 * `<base>` (`modelID`). The API id tells a sibling apart from a distinct model
 * that only shares the suffix, such as xAI's `grok-4-fast`.
 */
function openCodeFastSiblingBaseId(
  model: OpenCodeModelInfo,
  listedModelIds: ReadonlySet<string>,
): string | null {
  if (!model.id.endsWith(FAST_SIBLING_SUFFIX)) return null;
  const baseModelId = model.id.slice(0, -FAST_SIBLING_SUFFIX.length);
  if (!baseModelId || !listedModelIds.has(baseModelId)) return null;
  return model.modelID === baseModelId ? baseModelId : null;
}

/**
 * Makes the base row offer Fast through its sibling. The sibling carries the
 * same effort variants as the base, so each effort both list runs as the
 * sibling model with that effort's variant. The sibling wins over the base's
 * own `fast` or combined keys, because it keeps the effort.
 */
function foldOpenCodeFastSibling(base: ModelDescriptor, sibling: ModelDescriptor): void {
  const siblingModelId = sibling.openCodeModelId;
  if (!siblingModelId) return;
  const byEffort: Record<string, OpenCodeFastRoute> = { ...base.openCodeFast?.byEffort };
  for (const effort of base.reasoningTiers ?? []) {
    if (!sibling.reasoningTiers?.includes(effort)) continue;
    byEffort[effort] = { modelId: siblingModelId, variant: sibling.openCodeVariantKeys?.[effort] ?? effort };
  }
  base.openCodeFast = {
    withoutEffort: { modelId: siblingModelId },
    ...(Object.keys(byEffort).length ? { byEffort } : {}),
  };
  if (!modelSupportsFastMode(base)) base.serviceTiers = [...(base.serviceTiers ?? []), "fast"];
}

type OpenCodeModelInfo = Awaited<ReturnType<OpenCodeClient["model"]["list"]>>["data"][number];
type OpenCodeProviderListInfo = Awaited<ReturnType<OpenCodeClient["provider"]["list"]>>["data"][number];

function readOpenCodeModelCapabilities(model: OpenCodeModelInfo): {
  tools: boolean;
  vision: boolean;
  reasoning: boolean;
  streaming: boolean;
} {
  return {
    tools: model.capabilities?.tools !== false,
    vision: Boolean(model.capabilities?.input?.includes("image")),
    // 2.0 has no reasoning flag; a model with effort variants reasons.
    reasoning: (model.variants ?? []).some((variant) => variant.id !== "default"),
    streaming: true,
  };
}

/**
 * A model's base price from OpenCode's catalog, in USD per million tokens
 * (`ModelCost.input` is `MoneyUSDPerMillionTokens`): the row with no context
 * tier, else the smallest tier. Null for a model with no price, a zero price
 * (a free model, or a subscription upstream such as Copilot that reports 0
 * for every model, where 0 says nothing about cost), or a deprecated one.
 */
function openCodeModelBasePrice(
  model: Pick<OpenCodeModelInfo, "cost" | "status">,
): { inputPricePer1M: number; outputPricePer1M?: number } | null {
  if (model.status === "deprecated" || !Array.isArray(model.cost) || !model.cost.length) return null;
  const base = model.cost.find((entry) => !entry?.tier)
    ?? [...model.cost].sort((a, b) => (a?.tier?.size ?? 0) - (b?.tier?.size ?? 0))[0];
  const input = base?.input;
  if (typeof input !== "number" || !Number.isFinite(input) || input <= 0) return null;
  const output = base?.output;
  return {
    inputPricePer1M: input,
    ...(typeof output === "number" && Number.isFinite(output) && output >= 0 ? { outputPricePer1M: output } : {}),
  };
}

function normalizeOpenCodeProviderModel(
  providerId: string,
  modelId: string,
  displayName?: string,
): {
  modelId: string;
  displayName?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  capabilities?: ModelCapabilities;
  preferredDuplicateSource: boolean;
} {
  if (providerId.trim().toLowerCase() !== "anthropic") {
    return { modelId, ...(displayName ? { displayName } : {}), preferredDuplicateSource: true };
  }
  const canonical = normalizeAnthropicRuntimeAlias(modelId);
  if (!canonical) {
    return { modelId, ...(displayName ? { displayName } : {}), preferredDuplicateSource: false };
  }
  return {
    modelId: canonical.modelId,
    displayName: canonical.wasAlias ? canonical.displayName : (displayName ?? canonical.displayName),
    contextWindow: canonical.contextWindow,
    maxOutputTokens: canonical.maxOutputTokens,
    // Tiers are not copied: an alias row offers only the variants OpenCode
    // reported for the alias itself.
    ...(canonical.wasAlias ? { capabilities: canonical.capabilities } : {}),
    preferredDuplicateSource: !canonical.wasAlias,
  };
}

function openCodeErrorMessage(error: unknown): string {
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    if (typeof record.message === "string" && record.message.trim()) return record.message.trim();
    if (typeof record._tag === "string") return record._tag;
  }
  return error instanceof Error ? error.message : String(error);
}

// ── Probe ──────────────────────────────────────────────────────────────────

function buildInventory(args: {
  projectConfig: ProjectConfigFile | EffectiveProjectConfig;
  discoveredLocalModels?: DiscoveredLocalModelEntry[];
  models: readonly OpenCodeModelInfo[];
  providers: readonly OpenCodeProviderListInfo[];
  integrations: readonly OpenCodeIntegrationInfo[];
}): { modelIds: string[]; providers: OpenCodeProviderInfo[]; descriptors: ModelDescriptor[]; registryDescriptors: ModelDescriptor[] } {
  // 2.0 lists only providers it can use; `disabled` ones stay listed.
  const connected = new Set<string>();
  for (const provider of args.providers) {
    if (provider.activation === "disabled") continue;
    connected.add(provider.id);
    if (provider.integrationID) connected.add(provider.integrationID);
  }

  // Local runtime catalogs are volatile: only models ADE just discovered as
  // loaded are shown for a local provider.
  const loadedLocalModelIds = new Map<string, Set<string>>();
  const discoveredLocalProviderIds = new Set<string>();
  for (const entry of args.discoveredLocalModels ?? []) {
    discoveredLocalProviderIds.add(entry.provider);
    if (entry.loaded === false) continue;
    let set = loadedLocalModelIds.get(entry.provider);
    if (!set) {
      set = new Set();
      loadedLocalModelIds.set(entry.provider, set);
    }
    set.add(entry.modelId);
  }

  const descriptors: ModelDescriptor[] = [];
  const descriptorIds = new Map<string, number>();
  const descriptorPreferredDuplicateSources = new Map<string, boolean>();
  const addListedDescriptor = (descriptor: ModelDescriptor, preferredDuplicateSource: boolean): void => {
    const existingIndex = descriptorIds.get(descriptor.id);
    if (existingIndex !== undefined) {
      if (preferredDuplicateSource && descriptorPreferredDuplicateSources.get(descriptor.id) !== true) {
        descriptors[existingIndex] = descriptor;
        descriptorPreferredDuplicateSources.set(descriptor.id, true);
      }
      return;
    }
    descriptorIds.set(descriptor.id, descriptors.length);
    descriptorPreferredDuplicateSources.set(descriptor.id, preferredDuplicateSource);
    descriptors.push(descriptor);
  };
  // A fast sibling folds into its base row once every row exists, so the
  // picker lists one row per model and Fast becomes that row's toggle.
  const fastSiblings: Array<{ providerId: string; baseModelId: string; descriptor: ModelDescriptor; preferredDuplicateSource: boolean }> = [];

  // OpenCode's integrations are its catalog; a provider outside it exists only
  // in the user's own config. A provider joined to an integration under
  // another id is a catalog one too.
  const catalogProviderIds = new Set(args.integrations.map((integration) => integration.id));
  for (const provider of args.providers) {
    if (provider.integrationID) catalogProviderIds.add(provider.id);
  }
  const modelsByProvider = new Map<string, OpenCodeModelInfo[]>();
  for (const model of args.models) {
    if (model.enabled === false || !model.id?.trim() || !model.providerID?.trim()) continue;
    const list = modelsByProvider.get(model.providerID) ?? [];
    list.push(model);
    modelsByProvider.set(model.providerID, list);
  }

  for (const [providerId, models] of modelsByProvider) {
    const isLocal = isLocalProviderFamily(providerId);
    const discoveryExists = isLocal && discoveredLocalProviderIds.has(providerId);
    if (isLocal && !discoveryExists) continue;
    const allowedModels = discoveryExists ? loadedLocalModelIds.get(providerId) : undefined;
    const listedModelIds = new Set(models.map((model) => model.id.trim()));
    for (const model of models) {
      const mid = model.id.trim();
      if (discoveryExists && (!allowedModels || !allowedModels.has(mid))) continue;
      const variants = classifyOpenCodeVariants(model);
      const fastRoutes = openCodeFastRoutesFromVariants(variants);
      const rawDisplayName = model.name?.trim() || undefined;
      const normalizedModel = normalizeOpenCodeProviderModel(providerId, mid, rawDisplayName);
      const ctx = model.limit?.context;
      const out = model.limit?.output;
      const descriptor = createDynamicOpenCodeModelDescriptor("", {
        openCodeProviderId: providerId,
        openCodeModelId: normalizedModel.modelId,
        ...(normalizedModel.displayName ? { displayName: normalizedModel.displayName } : {}),
        ...(normalizedModel.contextWindow
          ? { contextWindow: typeof ctx === "number" && ctx > 0 ? Math.min(ctx, normalizedModel.contextWindow) : normalizedModel.contextWindow }
          : typeof ctx === "number" && ctx > 0 ? { contextWindow: ctx } : {}),
        ...(normalizedModel.maxOutputTokens
          ? { maxOutputTokens: normalizedModel.maxOutputTokens }
          : typeof out === "number" && out > 0 ? { maxOutputTokens: out } : {}),
        ...(variants.reasoningTiers.length ? { reasoningTiers: variants.reasoningTiers } : {}),
        ...(fastRoutes ? { serviceTiers: ["fast"] } : {}),
        reportedTiers: true,
        capabilities: normalizedModel.capabilities ?? readOpenCodeModelCapabilities(model),
      });
      // Keep ADE's normalized identity/display metadata, but always route
      // through the exact model ID OpenCode advertised. An alias row may
      // normalize to a newer canonical ADE ID that this provider cannot
      // actually launch.
      descriptor.openCodeModelId = mid;
      descriptor.providerModelId = `${providerId}/${mid}`;
      if (Object.keys(variants.variantKeys).length) descriptor.openCodeVariantKeys = variants.variantKeys;
      if (fastRoutes) descriptor.openCodeFast = fastRoutes;
      // The price lets a background helper pick the cheapest model on the same
      // upstream (`cheaperSameRouteModelId`). A free model keeps none: its
      // helpers are decided by the free-model rules, never by price.
      const price = isFreeModelId(descriptor.id) ? null : openCodeModelBasePrice(model);
      if (price) {
        descriptor.inputPricePer1M = price.inputPricePer1M;
        if (price.outputPricePer1M != null) descriptor.outputPricePer1M = price.outputPricePer1M;
      }
      // No catalog read means no way to tell a config-only provider apart.
      if (args.integrations.length && !catalogProviderIds.has(providerId) && !model.cost?.length) {
        descriptor.openCodeSelfDefined = true;
      }
      const baseModelId = openCodeFastSiblingBaseId(model, listedModelIds);
      if (baseModelId) {
        fastSiblings.push({ providerId, baseModelId, descriptor, preferredDuplicateSource: normalizedModel.preferredDuplicateSource });
        continue;
      }
      addListedDescriptor(descriptor, normalizedModel.preferredDuplicateSource);
    }
  }

  const listedByRoute = new Map(descriptors.map((descriptor) => [
    `${descriptor.openCodeProviderId}\u0000${descriptor.openCodeModelId}`,
    descriptor,
  ]));
  // A folded sibling leaves the picker but stays in the registry, so a chat
  // saved on its id still resolves and still runs the sibling.
  const unlistedDescriptors: ModelDescriptor[] = [];
  for (const sibling of fastSiblings) {
    const base = listedByRoute.get(`${sibling.providerId}\u0000${sibling.baseModelId}`);
    if (!base) {
      // The base row lost a duplicate-id contest to a row that routes to
      // another model, so the sibling keeps a row of its own.
      addListedDescriptor(sibling.descriptor, sibling.preferredDuplicateSource);
      continue;
    }
    foldOpenCodeFastSibling(base, sibling.descriptor);
    if (!descriptorIds.has(sibling.descriptor.id)) unlistedDescriptors.push(sibling.descriptor);
  }

  const modelIds = descriptors
    .filter((d) => (d.openCodeProviderId ? connected.has(d.openCodeProviderId) : true))
    .map((d) => d.id)
    .sort((a, b) => compareTextInsensitive(a, b));
  const modelCounts = new Map<string, number>();
  for (const descriptor of descriptors) {
    const providerId = descriptor.openCodeProviderId ?? "opencode";
    modelCounts.set(providerId, (modelCounts.get(providerId) ?? 0) + 1);
  }

  const providerInfos: OpenCodeProviderInfo[] = [];
  const seen = new Set<string>();
  const addProvider = (id: string, name: string, envVars: string[] | undefined, hasConnection: boolean): void => {
    if (seen.has(id)) return;
    seen.add(id);
    const credentialSource = resolveOpenCodeCredentialSource(args.projectConfig, id, envVars);
    const count = modelCounts.get(id) ?? 0;
    providerInfos.push({
      id,
      name: openCodeProviderDisplayName(id, name),
      connected: connected.has(id) || hasConnection,
      ...(hasConnection ? { signedIn: true } : {}),
      modelCount: count,
      availableModelCount: connected.has(id) ? count : 0,
      ...(envVars?.length ? { envVars } : {}),
      ...(credentialSource ? { credentialSource } : {}),
    });
  };
  // Integrations are the catalog (every provider a user can connect); a
  // provider only in config (a custom or local one) is added after them.
  for (const integration of args.integrations) {
    if (OPENCODE_UNOFFERED_INTEGRATION_IDS.has(integration.id)) continue;
    const envVars = [...new Set(integration.methods.flatMap((method) => (
      method.type === "env" ? method.names.map((name) => name.trim()).filter(Boolean) : []
    )))];
    addProvider(integration.id, integration.name || integration.id, envVars, integration.connections.length > 0);
  }
  for (const provider of args.providers) {
    addProvider(provider.id, provider.name || provider.id, undefined, false);
  }

  return { modelIds, providers: providerInfos, descriptors, registryDescriptors: [...descriptors, ...unlistedDescriptors] };
}

/** What a catalog lists, to tell two lists apart: ids, and which integrations are connected. */
function openCodeCatalogSignature(
  integrations: ReadonlyArray<{ id: string; connections?: readonly unknown[] }>,
  models: ReadonlyArray<{ id: string; providerID?: string }>,
  providers: ReadonlyArray<{ id: string }>,
): string {
  return JSON.stringify([
    integrations.map((integration) => `${integration.id}:${integration.connections?.length ?? 0}`).sort(),
    models.map((model) => `${model.providerID ?? ""}/${model.id}`).sort(),
    providers.map((provider) => provider.id).sort(),
  ]);
}

/**
 * Lists providers and models on the shared OpenCode server, updates the model
 * registry, and caches the result in memory and on disk. Without `force`, a
 * fresh, non-stale cache (memory, then disk) answers without any server.
 * Concurrent calls are deduplicated.
 */
export async function probeOpenCodeProviderInventory(args: {
  projectRoot: string;
  projectConfig: ProjectConfigFile | EffectiveProjectConfig;
  logger: Logger;
  force?: boolean;
  /** Dynamically discovered models from local provider endpoints (LM Studio, Ollama). */
  discoveredLocalModels?: DiscoveredLocalModelEntry[];
}): Promise<OpenCodeInventoryResult> {
  if (!resolveOpenCodeBinaryPath()) {
    loadRegistry([]);
    inventoryCache = null;
    return { modelIds: [], providers: [], error: null, descriptors: [] };
  }
  if (args.discoveredLocalModels) lastDiscoveredLocalModels = args.discoveredLocalModels;

  const fp = fingerprintOpenCodeConfig(args.projectConfig, args.discoveredLocalModels);
  const passiveFp = fingerprintOpenCodeConfig(args.projectConfig);
  const isUsable = (entry: { stale: boolean; configFingerprint: string; cachedAt?: number; savedAt?: number }): boolean => {
    const at = entry.cachedAt ?? entry.savedAt ?? 0;
    return !entry.stale && entry.configFingerprint === fp && Date.now() - at < TTL_MS;
  };
  if (!args.force) {
    const cache = inventoryCache;
    if (
      cache
      && cache.projectRoot === args.projectRoot
      && (cache.error
        ? cache.configFingerprint === fp && Date.now() - cache.cachedAt < ERROR_TTL_MS
        : isUsable(cache))
    ) {
      registryFor(cache);
      return {
        modelIds: cache.modelIds,
        providers: cache.providers,
        error: cache.error,
        descriptors: selectableDescriptors(cache),
      };
    }
    const persisted = readPersistedInventoryFile().entries[args.projectRoot];
    if (persisted && isUsable(persisted)) {
      const hydrated = hydrateFromPersisted(args.projectRoot, persisted);
      return {
        modelIds: hydrated.modelIds,
        providers: hydrated.providers,
        error: null,
        descriptors: selectableDescriptors(hydrated),
      };
    }
  }

  const probeKey = `${args.projectRoot}::${fp}`;
  const existing = probeInFlightMap.get(probeKey);
  if (existing) return existing;

  const probePromise = (async (): Promise<OpenCodeInventoryResult> => {
    try {
      const lease = await acquireOpenCodeServer({
        profile: sharedOpenCodeProfileFor(args.projectConfig),
        config: buildOpenCodeConfig({
          projectConfig: args.projectConfig,
          discoveredLocalModels: args.discoveredLocalModels ?? lastDiscoveredLocalModels,
        }),
        // Providers are built from the same inputs a chat uses, so a new key or
        // local model reaches a running server; its skills and agents stay.
        configMode: "providers",
        ownerKind: "inventory",
        ownerId: args.projectRoot,
        logger: args.logger,
      });
      let listed: Parameters<typeof buildInventory>[0];
      let settled: boolean;
      try {
        const location = { directory: args.projectRoot };
        // A server that just started answers these lists with only what has
        // loaded (verified on 2.4.2: 10 of 88 models), so the probe waits for
        // the location's plugins. A young server's list is then read again
        // until two lists in a row agree and the server is old enough for the
        // first models.dev refresh to have landed. That holds whether this wait
        // or the server's start saw the plugins arrive. A warm server is one
        // read, and a list that never settles is not persisted.
        const catalog = await waitForOpenCodeCatalog(lease.client, location);
        settled = catalog.settled;
        const listCatalog = () => Promise.all([
          lease.client.integration.list({ location }),
          lease.client.model.list({ location }),
          lease.client.provider.list({ location }),
        ]);
        let [integrations, models, providers] = await listCatalog();
        const serverAgeMs = () => Date.now() - lease.startedAt;
        if (catalog.waited || serverAgeMs() < CATALOG_YOUNG_SERVER_MS) {
          settled = false;
          const deadline = Date.now() + CATALOG_SETTLE_BOUND_MS;
          while (Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, CATALOG_RETRY_DELAY_MS));
            const before = openCodeCatalogSignature(integrations.data, models.data, providers.data);
            [integrations, models, providers] = await listCatalog();
            const same = openCodeCatalogSignature(integrations.data, models.data, providers.data) === before;
            if (same && !(serverAgeMs() < CATALOG_YOUNG_SERVER_MS)) {
              settled = catalog.settled;
              break;
            }
          }
        }
        listed = {
          projectConfig: args.projectConfig,
          discoveredLocalModels: args.discoveredLocalModels,
          models: models.data,
          providers: providers.data,
          integrations: integrations.data,
        };
      } finally {
        lease.release();
      }
      const inventory = buildInventory(listed);
      loadRegistry(inventory.registryDescriptors);
      inventoryCache = {
        cachedAt: Date.now(),
        projectRoot: args.projectRoot,
        configFingerprint: fp,
        passiveConfigFingerprint: passiveFp,
        // An unsettled list answers this call only; the next read probes again.
        stale: !settled,
        modelIds: inventory.modelIds,
        providers: inventory.providers,
        registryDescriptors: inventory.registryDescriptors,
        authMethods: openCodeAuthMethodsFromIntegrations(listed.integrations),
        error: null,
      };
      if (settled) persistEntry(inventoryCache);
      else args.logger.warn("opencode.inventory_catalog_unsettled", { modelCount: listed.models.length });
      return { modelIds: inventory.modelIds, providers: inventory.providers, error: null, descriptors: inventory.descriptors };
    } catch (err) {
      const message = openCodeErrorMessage(err);
      args.logger.warn("opencode.inventory_probe_failed", { error: message });
      // A failed probe keeps the last good models drawable rather than
      // emptying the picker, and still reports the error.
      const persisted = readPersistedInventoryFile().entries[args.projectRoot];
      if (persisted) {
        const hydrated = hydrateFromPersisted(args.projectRoot, persisted);
        hydrated.error = message;
        hydrated.cachedAt = Date.now();
        hydrated.configFingerprint = fp;
        return {
          modelIds: hydrated.modelIds,
          providers: hydrated.providers,
          error: message,
          descriptors: selectableDescriptors(hydrated),
        };
      }
      loadRegistry([]);
      inventoryCache = {
        cachedAt: Date.now(),
        projectRoot: args.projectRoot,
        configFingerprint: fp,
        passiveConfigFingerprint: passiveFp,
        stale: false,
        modelIds: [],
        providers: [],
        registryDescriptors: [],
        authMethods: {},
        error: message,
      };
      return { modelIds: [], providers: [], error: message, descriptors: [] };
    } finally {
      probeInFlightMap.delete(probeKey);
    }
  })();

  probeInFlightMap.set(probeKey, probePromise);
  return probePromise;
}

/**
 * Read the inventory without starting a server: the in-memory cache, else the
 * persisted one for this project and config (which also loads its models into
 * the registry). May be stale; null when nothing matches.
 */
export function peekOpenCodeInventoryCache(args: {
  projectRoot: string;
  projectConfig: ProjectConfigFile | EffectiveProjectConfig;
}): {
  modelIds: string[];
  providers: OpenCodeProviderInfo[];
  error: string | null;
  descriptors: ModelDescriptor[];
} | null {
  const fp = fingerprintOpenCodeConfig(args.projectConfig);
  if (
    inventoryCache
    && inventoryCache.projectRoot === args.projectRoot
    && (inventoryCache.passiveConfigFingerprint === fp || inventoryCache.configFingerprint === fp)
  ) {
    registryFor(inventoryCache);
    return {
      modelIds: inventoryCache.modelIds,
      providers: inventoryCache.providers,
      error: inventoryCache.error,
      descriptors: selectableDescriptors(inventoryCache),
    };
  }
  const entries = readPersistedInventoryFile().entries;
  const persisted = entries[args.projectRoot];
  if (persisted && persisted.passiveConfigFingerprint === fp) {
    const hydrated = hydrateFromPersisted(args.projectRoot, persisted);
    return { modelIds: hydrated.modelIds, providers: hydrated.providers, error: null, descriptors: selectableDescriptors(hydrated) };
  }
  return borrowSameConfigInventory(args.projectRoot, fp, entries);
}

/** OpenCode's own project config files: a project with one may list other models. */
const OPENCODE_PROJECT_CONFIG_NAMES = ["opencode.json", "opencode.jsonc", ".opencode"];

/**
 * A project this brain never probed (new, re-added or moved) reads the
 * inventory of a project with the same ADE config: the models come from the
 * machine's OpenCode sign-ins and that config, not from the folder. Without
 * this, the catalog and picker list no OpenCode model until a chat starts
 * OpenCode there. The borrowed list only draws: it is not stored for this
 * project, so the next probe still asks the server.
 */
function borrowSameConfigInventory(
  projectRoot: string,
  fp: string,
  entries: Record<string, PersistedInventoryEntry>,
): ReturnType<typeof peekOpenCodeInventoryCache> {
  const hasOwnConfig = (root: string) => OPENCODE_PROJECT_CONFIG_NAMES.some((name) => fs.existsSync(path.join(root, name)));
  if (hasOwnConfig(projectRoot)) return null;
  // A source with its own OpenCode config may list models this project doesn't have.
  const live = inventoryCache && inventoryCache.passiveConfigFingerprint === fp && inventoryCache.modelIds.length
    && !hasOwnConfig(inventoryCache.projectRoot)
    ? registryFor(inventoryCache)
    : null;
  const saved = live ? null : Object.entries(entries)
    .filter(([, entry]) => entry.passiveConfigFingerprint === fp && entry.modelIds.length > 0)
    .sort(([, a], [, b]) => b.savedAt - a.savedAt)
    .find(([root]) => !hasOwnConfig(root))?.[1] ?? null;
  const source = live ?? saved;
  if (!source) return null;
  // The registry must know these ids, or a launch naming one is refused.
  if (!live) loadRegistry(source.registryDescriptors, true);
  return { modelIds: source.modelIds, providers: source.providers, error: null, descriptors: selectableDescriptors(source) };
}

/**
 * The sign-in methods the last probe saw for this project, without starting a
 * server. They change only with the OpenCode version, so a cached list is good.
 */
export function peekOpenCodeAuthMethods(projectRoot: string): OpenCodeProviderAuthMethods | null {
  if (inventoryCache?.projectRoot === projectRoot && Object.keys(inventoryCache.authMethods).length) {
    return inventoryCache.authMethods;
  }
  const persisted = readPersistedInventoryFile().entries[projectRoot]?.authMethods;
  return persisted && Object.keys(persisted).length ? persisted : null;
}
