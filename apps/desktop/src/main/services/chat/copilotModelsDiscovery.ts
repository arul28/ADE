import fs from "node:fs";
import type { ModelDescriptor } from "../../../shared/modelRegistry";
import { copilotAutoTierOptionsFromMetadata } from "../../../shared/copilotAutoTier";
import { resolveAdeCacheFile } from "../shared/adeCacheFile";
import { pathKey } from "../shared/pathCompare";
import { writeTextAtomic } from "../shared/utils";
import type { Logger } from "../logging/logger";
import { acquireCopilotSdkConnection, releaseCopilotSdkConnection } from "./copilotSdkPool";
import { readCopilotSavedLogins } from "../ai/authDetector";

type CopilotModel = {
  id?: unknown;
  name?: unknown;
  policy?: { state?: unknown };
  capabilities?: { supports?: { vision?: unknown; reasoningEffort?: unknown }; limits?: { max_context_window_tokens?: unknown; max_output_tokens?: unknown; max_prompt_tokens?: unknown } };
  supportedReasoningEfforts?: unknown;
  defaultReasoningEffort?: unknown;
  billing?: { multiplier?: unknown; tokenPrices?: CopilotTierPrices & { longContext?: CopilotTierPrices } };
  supportedContextTiers?: unknown;
  /** Copilot's own price band for its picker: `low`, `medium`, `high` or `very_high`. */
  modelPickerPriceCategory?: unknown;
  /** Copilot's own picker group: `lightweight`, `versatile` or `powerful`. */
  modelPickerCategory?: unknown;
  /** Notices about the model; `model_pending_deprecation` says it is being retired. */
  infoMessages?: unknown;
};

const COPILOT_PRICE_BANDS = new Set(["low", "medium", "high", "very_high"]);
const COPILOT_CATEGORIES = ["powerful", "versatile", "lightweight"] as const;

/** Copilot's retirement notice for a model (`infoMessages[].code: "model_pending_deprecation"`), or null. */
function copilotRetiringNote(model: CopilotModel): string | null {
  if (!Array.isArray(model.infoMessages)) return null;
  for (const entry of model.infoMessages) {
    const row = entry && typeof entry === "object" ? entry as { code?: unknown; message?: unknown } : null;
    if (row?.code === "model_pending_deprecation") return typeof row.message === "string" && row.message.trim() ? row.message.trim() : "Being retired.";
  }
  return null;
}

/** One context tier's prompt budget (SDK 2 removed its old name, `contextMax`). */
type CopilotTierPrices = { maxPromptTokens?: unknown };

function positiveTokens(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function tierPromptBudget(tier: CopilotTierPrices | undefined): number | undefined {
  return positiveTokens(tier?.maxPromptTokens);
}

/**
 * Copilot's own models carry their context tiers in `billing.tokenPrices`: a
 * model with a `longContext` price offers the long tier. `supportedContextTiers`
 * is only filled by providers with no pricing to publish, so both are read.
 */
function copilotContextTiers(model: CopilotModel): string[] {
  const listed = Array.isArray(model.supportedContextTiers)
    ? model.supportedContextTiers.filter((tier): tier is string => typeof tier === "string")
    : [];
  const priced = model.billing?.tokenPrices?.longContext ? ["default", "long_context"] : [];
  return [...new Set([...priced, ...listed])];
}

/** What an account with no model list (the Auto-only plan) is offered. */
const COPILOT_AUTO_ONLY: readonly CopilotModel[] = [
  { id: "auto", name: "Auto", capabilities: { limits: { max_context_window_tokens: 128_000, max_output_tokens: 32_000 } } },
];

function copilotModelDescriptor(model: CopilotModel, id: string): ModelDescriptor {
  const limits = model.capabilities?.limits;
  const output = limits?.max_output_tokens;
  // Windows are prompt budgets per tier, as the Copilot CLI's picker shows them.
  // `max_context_window_tokens` is the largest tier's whole window, so it is
  // only the last fallback.
  const context = tierPromptBudget(model.billing?.tokenPrices)
    ?? positiveTokens(limits?.max_prompt_tokens)
    ?? positiveTokens(limits?.max_context_window_tokens);
  const longContextWindow = tierPromptBudget(model.billing?.tokenPrices?.longContext);
  const contextTiers = copilotContextTiers(model);
  const efforts = Array.isArray(model.supportedReasoningEfforts)
    ? model.supportedReasoningEfforts.filter((effort): effort is string => typeof effort === "string")
    : [];
  const retiringNote = copilotRetiringNote(model);
  return {
    id: `github-copilot/${id}`,
    shortId: id,
    displayName: typeof model.name === "string" && model.name.trim() ? model.name.trim() : id,
    family: "github-copilot",
    authTypes: ["cli-subscription"],
    contextWindow: context ?? 128_000,
    maxOutputTokens: typeof output === "number" && output > 0 ? output : 32_000,
    capabilities: { tools: true, vision: model.capabilities?.supports?.vision === true, reasoning: efforts.length > 0, streaming: true },
    ...(efforts.length ? { reasoningTiers: efforts } : {}),
    ...(typeof model.defaultReasoningEffort === "string" ? { defaultReasoningEffort: model.defaultReasoningEffort } : {}),
    ...(contextTiers.length ? { supportedContextTiers: contextTiers } : {}),
    ...(longContextWindow ? { longContextWindow } : {}),
    ...(typeof model.billing?.multiplier === "number" ? { billingMultiplier: model.billing.multiplier } : {}),
    // Copilot dropped per-request multipliers for token prices; its picker's
    // price band ranks models for DAEX's helper choice (`isCheaperModel`).
    ...(typeof model.modelPickerPriceCategory === "string" && COPILOT_PRICE_BANDS.has(model.modelPickerPriceCategory)
      ? { costTier: model.modelPickerPriceCategory as NonNullable<ModelDescriptor["costTier"]> }
      : {}),
    ...((COPILOT_CATEGORIES as readonly unknown[]).includes(model.modelPickerCategory)
      ? { copilotCategory: model.modelPickerCategory as NonNullable<ModelDescriptor["copilotCategory"]> }
      : {}),
    ...(retiringNote ? { retiringNote } : {}),
    color: "#8250df",
    providerRoute: "copilot-sdk",
    providerModelId: id,
    cliCommand: "copilot",
    isCliWrapped: false,
  };
}

/**
 * `auto` is the account's Auto metadata from `models.list` (`auto.tiers[]`):
 * the Auto row carries the profiles this account may pick (Fusion Standard,
 * High, Max, Intelligence), so the picker never offers a tier the plan refuses.
 */
export function copilotSdkModelDescriptors(models: readonly unknown[], auto?: unknown): ModelDescriptor[] {
  const rows: ModelDescriptor[] = [];
  const seen = new Set<string>();
  for (const value of models) {
    if (!value || typeof value !== "object") continue;
    const model = value as CopilotModel;
    const id = typeof model.id === "string" ? model.id.trim() : "";
    if (!id || seen.has(id) || model.policy?.state === "disabled") continue;
    seen.add(id);
    rows.push(copilotModelDescriptor(model, id));
  }
  // Copilot's picker order: Auto (or Copilot Fusion) first, then its groups
  // (powerful, versatile, lightweight), models being retired last; the
  // account's own order within a group.
  const rank = (descriptor: ModelDescriptor): number => {
    if (descriptor.providerModelId === "auto") return -1;
    if (descriptor.retiringNote) return COPILOT_CATEGORIES.length + 1;
    const group = descriptor.copilotCategory ? COPILOT_CATEGORIES.indexOf(descriptor.copilotCategory) : -1;
    return group === -1 ? COPILOT_CATEGORIES.length : group;
  };
  const ordered = rows.map((row, index) => ({ row, index })).sort((a, b) => rank(a.row) - rank(b.row) || a.index - b.index).map(({ row }) => row);
  const descriptors = ordered.length ? ordered : COPILOT_AUTO_ONLY.map((model) => copilotModelDescriptor(model, "auto"));
  const autoTiers = copilotAutoTierOptionsFromMetadata(auto);
  // Copilot's own pickers show "Copilot Fusion" in Auto's place when the
  // account is offered a Fusion tier (High or Max, enabled or not), and
  // "Auto" otherwise; the row is the same `auto` model either way.
  const fusion = copilotOffersFusion(auto);
  return descriptors.map((descriptor) => (descriptor.providerModelId === "auto"
    ? { ...descriptor, ...(fusion ? { displayName: "Copilot Fusion" } : {}), ...(autoTiers ? { copilotAutoTiers: autoTiers } : {}) }
    : descriptor));
}

/** Whether `models.list`'s Auto metadata offers a Fusion tier (`auto.tiers[].type === "fusion"`) a picker may show. */
function copilotOffersFusion(auto: unknown): boolean {
  const tiers = auto && typeof auto === "object" ? (auto as { tiers?: unknown }).tiers : null;
  return Array.isArray(tiers) && tiers.some((tier) => {
    const row = tier && typeof tier === "object" ? tier as { type?: unknown; status?: { pickerVisible?: unknown } } : null;
    return row?.type === "fusion" && row.status?.pickerVisible !== false;
  });
}

/** The worker's `models` answer: `{ models, auto }` (an older worker answered the bare list). */
function copilotModelsAnswer(answer: unknown): { models: unknown[]; auto: unknown } {
  if (Array.isArray(answer)) return { models: answer, auto: null };
  const record = answer && typeof answer === "object" ? answer as { models?: unknown; auto?: unknown } : {};
  return { models: Array.isArray(record.models) ? record.models : [], auto: record.auto ?? null };
}

/**
 * Ask Copilot for this account's models and save them. Both the AI status poll
 * and the chat model catalog refresh through here, so the cache is written one way.
 */
export async function refreshCopilotModelCatalog(args: {
  cliPath: string;
  baseDirectory: string;
  baseEnv: NodeJS.ProcessEnv;
  logger?: Logger;
}): Promise<CopilotModelCatalogCache> {
  // Capture the invalidation generation and login before querying Copilot so an
  // account switch or sign-in that lands mid-flight never lets the older
  // response overwrite the cache.
  const invalidationGenAtStart = copilotInvalidationGeneration;
  const login = await copilotLoginKey(args.baseEnv);
  const filePathKey = pathKey(resolveAdeCacheFile(COPILOT_MODELS_CACHE_FILE));
  const requestKey = `${filePathKey}\0${invalidationGenAtStart}\0${login ?? ""}`;
  const existing = inFlightCopilotModelRefreshes.get(requestKey);
  if (existing) return await existing;

  const request = (async (): Promise<CopilotModelCatalogCache> => {
    const connection = await acquireCopilotSdkConnection(args);
    try {
      const answer = copilotModelsAnswer(await connection.pooled.request<unknown>("models"));
      const descriptors = copilotSdkModelDescriptors(answer.models, answer.auto);
      if (copilotInvalidationGeneration !== invalidationGenAtStart) {
        const stale: CopilotModelCatalogCache = { savedAt: Date.now(), descriptors, login };
        copilotCacheInvalidationGen.set(stale, invalidationGenAtStart);
        return stale;
      }
      try {
        return writeCopilotModelCatalogCache(descriptors, login);
      } catch (error) {
        args.logger?.warn("agent_chat.copilot_model_cache_write_failed", { error: error instanceof Error ? error.message : String(error) });
        return rememberCopilotModelCatalogCache({ savedAt: Date.now(), descriptors, login }, { supersedeDisk: true });
      }
    } finally {
      releaseCopilotSdkConnection(connection.poolKey, connection.generation);
    }
  })();
  inFlightCopilotModelRefreshes.set(requestKey, request);
  try {
    return await request;
  } finally {
    if (inFlightCopilotModelRefreshes.get(requestKey) === request) {
      inFlightCopilotModelRefreshes.delete(requestKey);
    }
  }
}

/** A saved list younger than this is served without asking Copilot again. */
export const COPILOT_MODELS_TTL_MS = 6 * 60 * 60_000;
// 2: context tiers and windows read from `billing.tokenPrices`.
// 3: the Auto row carries the account's Auto profiles (`copilotAutoTiers`).
// 4: names the Copilot login it was read under (`login`); a v3 list may be another account's.
// 5: rows carry Copilot's picker group, price band and retirement notice, in its order.
const COPILOT_MODELS_CACHE_VERSION = 5;
const COPILOT_MODELS_CACHE_FILE = "copilot-model-catalog-cache.json";

/** `login` is Copilot's own current login when the list was read (`host:login`), or null when it had none (the GitHub CLI's). */
export type CopilotModelCatalogCache = { savedAt: number; descriptors: ModelDescriptor[]; login: string | null };

type DiskCacheStampResult =
  | { status: "ok"; stamp: string }
  | { status: "missing" }
  | { status: "error" };

type InvalidatedDiskState =
  | { kind: "stamp"; stamp: string }
  | { kind: "until-write" };

// Shared across aiIntegrationService and agentChatService in the same process,
// keyed by canonical cache path so tests with separate ADE_HOME dirs stay
// isolated and case-insensitive Windows/macOS paths compare equal.
let memoryCopilotModelsCache: { filePathKey: string; cache: CopilotModelCatalogCache } | null = null;
let diskCopilotModelsMemo: { filePathKey: string; stamp: string; cache: CopilotModelCatalogCache | null } | null = null;
const invalidatedDiskStates = new Map<string, InvalidatedDiskState>();
const copilotCacheInvalidationGen = new WeakMap<CopilotModelCatalogCache, number>();
const copilotCacheRevisions = new WeakMap<CopilotModelCatalogCache, number>();
const inFlightCopilotModelRefreshes = new Map<string, Promise<CopilotModelCatalogCache>>();
let copilotCatalogGenerationCounter = 0;
let copilotInvalidationGeneration = 0;
let copilotCacheRevisionCounter = 0;

/** Moves whenever this process saves or invalidates Copilot's model list, so `agentChatService`'s cached catalog knows to rebuild. */
export function copilotModelCatalogGeneration(): number {
  return copilotCatalogGenerationCounter;
}

/**
 * Whether `candidate` supersedes `current`. Uses a monotonic in-process
 * revision so a backward wall-clock jump never prevents adopting a newer list,
 * while keeping `savedAt` as the real probe time for TTL expiry.
 */
export function isNewerCopilotModelCatalogCache(
  candidate: CopilotModelCatalogCache,
  current: CopilotModelCatalogCache | null | undefined,
): boolean {
  if (!current) return true;
  if (candidate === current) return false;
  const candidateRev = copilotCacheRevisions.get(candidate);
  const currentRev = copilotCacheRevisions.get(current);
  if (candidateRev !== undefined && currentRev !== undefined) {
    return candidateRev > currentRev;
  }
  return candidate.savedAt > current.savedAt;
}

/**
 * Whether `cache` belongs to the current invalidation generation and is within
 * `ttlMs` of its real probe time. Single canonical freshness check shared by
 * `aiIntegrationService` and `agentChatService`.
 */
export function isCopilotModelCatalogCacheFresh(
  cache: CopilotModelCatalogCache | null | undefined,
  ttlMs: number = COPILOT_MODELS_TTL_MS,
): cache is CopilotModelCatalogCache {
  if (!cache) return false;
  const gen = copilotCacheInvalidationGen.get(cache);
  if (gen !== undefined && gen !== copilotInvalidationGeneration) return false;
  const age = Date.now() - cache.savedAt;
  return age < ttlMs;
}

function markCurrentDiskCacheStale(filePath: string, filePathKey: string): void {
  const stampResult = diskCacheStamp(filePath);
  if (stampResult.status === "ok") {
    invalidatedDiskStates.set(filePathKey, { kind: "stamp", stamp: stampResult.stamp });
  } else if (stampResult.status === "missing") {
    invalidatedDiskStates.delete(filePathKey);
  } else {
    invalidatedDiskStates.set(filePathKey, { kind: "until-write" });
  }
  if (diskCopilotModelsMemo?.filePathKey === filePathKey) {
    diskCopilotModelsMemo = null;
  }
}

/**
 * Drop the cached Copilot model list after a sign-in change so neither
 * `aiIntegrationService` nor `agentChatService` serves the previous login's list.
 * Records the exact on-disk file stamp (or blocks disk reuse until the next
 * write if `statSync` fails transiently) so a persisted cache cannot survive
 * invalidation even if the system clock jumped backward or disk access failed.
 */
export function invalidateCopilotModelCatalogCache(): void {
  const filePath = resolveAdeCacheFile(COPILOT_MODELS_CACHE_FILE);
  const filePathKey = pathKey(filePath);
  markCurrentDiskCacheStale(filePath, filePathKey);
  memoryCopilotModelsCache = null;
  diskCopilotModelsMemo = null;
  copilotInvalidationGeneration += 1;
  copilotCatalogGenerationCounter += 1;
}

function rememberCopilotModelCatalogCache(
  cache: CopilotModelCatalogCache,
  options?: { supersedeDisk?: boolean },
): CopilotModelCatalogCache {
  const filePath = resolveAdeCacheFile(COPILOT_MODELS_CACHE_FILE);
  const filePathKey = pathKey(filePath);
  if (options?.supersedeDisk) {
    markCurrentDiskCacheStale(filePath, filePathKey);
  }
  copilotCacheInvalidationGen.set(cache, copilotInvalidationGeneration);
  copilotCacheRevisions.set(cache, ++copilotCacheRevisionCounter);
  memoryCopilotModelsCache = { filePathKey, cache };
  copilotCatalogGenerationCounter += 1;
  return cache;
}

/**
 * Copilot's own current login on this machine (`copilot login`, kept in its
 * config.json), as `host:login`, or null when it has none and signs in with
 * the GitHub CLI. A login made in a terminal changes it without DAEX knowing,
 * so a saved model list read under another one is another account's list.
 */
export async function copilotLoginKey(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const current = (await readCopilotSavedLogins(env))[0];
  return current ? `${current.host}:${current.login}` : null;
}

function diskCacheStamp(filePath: string): DiskCacheStampResult {
  try {
    const stat = fs.statSync(filePath);
    return { status: "ok", stamp: `${stat.ino}:${stat.mtimeMs}:${stat.size}` };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return { status: "missing" };
    return { status: "error" };
  }
}

function readCopilotModelCatalogDiskCache(filePath: string, filePathKey: string): CopilotModelCatalogCache | null {
  const invalidated = invalidatedDiskStates.get(filePathKey);
  if (invalidated?.kind === "until-write") {
    return null;
  }
  const stampResult = diskCacheStamp(filePath);
  if (stampResult.status !== "ok") {
    if (stampResult.status === "missing" && diskCopilotModelsMemo?.filePathKey === filePathKey) {
      diskCopilotModelsMemo = null;
    }
    return null;
  }
  const { stamp } = stampResult;
  if (invalidated?.kind === "stamp" && invalidated.stamp === stamp) {
    return null;
  }
  if (diskCopilotModelsMemo && diskCopilotModelsMemo.filePathKey === filePathKey && diskCopilotModelsMemo.stamp === stamp) {
    return diskCopilotModelsMemo.cache;
  }
  // Do not memoize transient I/O errors (e.g. Windows file-sharing contention);
  // only memoize once the file contents were actually read.
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.version !== COPILOT_MODELS_CACHE_VERSION || typeof parsed.savedAt !== "number" || !Array.isArray(parsed.descriptors)) {
      diskCopilotModelsMemo = { filePathKey, stamp, cache: null };
      return null;
    }
    const login = typeof parsed.login === "string" ? parsed.login : null;
    const descriptors = parsed.descriptors.filter((entry): entry is ModelDescriptor => Boolean(
      entry && typeof entry === "object" && (entry as ModelDescriptor).family === "github-copilot"
      && typeof (entry as ModelDescriptor).id === "string" && typeof (entry as ModelDescriptor).providerModelId === "string",
    ));
    const cache = descriptors.length ? { savedAt: parsed.savedAt, descriptors, login } : null;
    if (cache) {
      copilotCacheInvalidationGen.set(cache, copilotInvalidationGeneration);
      copilotCacheRevisions.set(cache, ++copilotCacheRevisionCounter);
    }
    diskCopilotModelsMemo = { filePathKey, stamp, cache };
    return cache;
  } catch {
    diskCopilotModelsMemo = { filePathKey, stamp, cache: null };
    return null;
  }
}

/** The last model list Copilot gave this machine, or null when there is none. */
export function readCopilotModelCatalogCache(): CopilotModelCatalogCache | null {
  const filePath = resolveAdeCacheFile(COPILOT_MODELS_CACHE_FILE);
  const filePathKey = pathKey(filePath);
  const disk = readCopilotModelCatalogDiskCache(filePath, filePathKey);
  const memory = memoryCopilotModelsCache?.filePathKey === filePathKey ? memoryCopilotModelsCache.cache : null;
  if (disk && memory) return isNewerCopilotModelCatalogCache(disk, memory) ? disk : memory;
  return disk ?? memory;
}

/** The saved model list when it is the current Copilot login's, else null (a terminal `copilot login` to someone else). */
export async function readCopilotModelCatalogCacheForLogin(env: NodeJS.ProcessEnv = process.env): Promise<CopilotModelCatalogCache | null> {
  const cache = readCopilotModelCatalogCache();
  return cache && cache.login === await copilotLoginKey(env) ? cache : null;
}

/** Save a live model list so the next read (and the next launch) serves it without a Copilot runtime. */
export function writeCopilotModelCatalogCache(descriptors: ModelDescriptor[], login: string | null): CopilotModelCatalogCache {
  const next: CopilotModelCatalogCache = { savedAt: Date.now(), descriptors, login };
  const filePath = resolveAdeCacheFile(COPILOT_MODELS_CACHE_FILE);
  const filePathKey = pathKey(filePath);
  writeTextAtomic(filePath, JSON.stringify({ version: COPILOT_MODELS_CACHE_VERSION, ...next }));
  invalidatedDiskStates.delete(filePathKey);
  const stampResult = diskCacheStamp(filePath);
  if (stampResult.status === "ok") {
    diskCopilotModelsMemo = { filePathKey, stamp: stampResult.stamp, cache: next };
  } else if (diskCopilotModelsMemo?.filePathKey === filePathKey) {
    diskCopilotModelsMemo = null;
  }
  return rememberCopilotModelCatalogCache(next);
}
