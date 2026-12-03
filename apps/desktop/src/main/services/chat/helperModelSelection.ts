/**
 * Which lighter model a chat's helper (title, lane name, summary) may run on
 * in place of the chat's own: the same runtime, route, upstream and model
 * vendor, cheaper by price or a known lighter tier. Split out of
 * `sessionNaming.ts`, which builds the full candidate chain from these.
 */
import { isFreeModelId } from "../../../shared/freeModels";
import {
  BACKGROUND_UTILITY_CLAUDE_MODEL_ID,
  BACKGROUND_UTILITY_CODEX_MODEL_ID,
  BACKGROUND_UTILITY_CURSOR_MODEL_ID,
  backgroundUtilityModelAllowed,
} from "../../../shared/backgroundUtilityModel";
import {
  droidCliLineGroupFromModelId,
  isLiveModelProviderGroup,
  liveCatalogModelIds,
  resolveModelDescriptor,
  resolveProviderGroupForModel,
  type ModelDescriptor,
  type ModelProviderGroup,
} from "../../../shared/modelRegistry";

const COST_TIER_RANK: Record<NonNullable<ModelDescriptor["costTier"]>, number> = { low: 0, medium: 1, high: 2, very_high: 3 };

/**
 * Whether `candidate` is known to cost less than `current`: by input price,
 * else by Copilot's request multiplier, else by the curated tier.
 */
export function isCheaperModel(candidate: ModelDescriptor, current: ModelDescriptor): boolean {
  if (candidate.inputPricePer1M != null && current.inputPricePer1M != null) {
    return candidate.inputPricePer1M < current.inputPricePer1M;
  }
  if (candidate.billingMultiplier != null && current.billingMultiplier != null) {
    return candidate.billingMultiplier < current.billingMultiplier;
  }
  if (candidate.costTier && current.costTier) return COST_TIER_RANK[candidate.costTier] < COST_TIER_RANK[current.costTier];
  return false;
}

/** The chat's model, from the pool first (a live row the registry has not seen yet), else the registry. */
export function resolveSessionDescriptor(
  availableModels: ModelDescriptor[],
  sessionModelRef: string | null | undefined,
): ModelDescriptor | null {
  const ref = sessionModelRef?.trim();
  if (!ref) return null;
  return availableModels.find((entry) => entry.id === ref) ?? resolveModelDescriptor(ref) ?? null;
}

/** Lowercase tokens of a model id (`gemini-3.1-flash-lite` -> gemini, 3, 1, flash, lite). */
export function modelIdTokens(modelId: string): Set<string> {
  return new Set(modelId.toLowerCase().split(/[^a-z0-9]+/u).filter(Boolean));
}

/**
 * The vendor that trained a model, read from its id. An aggregator upstream
 * (OpenRouter, OpenCode Zen) serves many vendors behind one provider id, so
 * the same upstream alone would let a Claude chat name itself on another
 * vendor's cheapest model. OpenRouter-style ids carry the vendor in front.
 */
function modelVendorKey(modelId: string): string {
  const raw = modelId.trim().toLowerCase();
  const slash = raw.indexOf("/");
  if (slash > 0) return raw.slice(0, slash);
  if (/claude|fable|sonnet|opus|haiku/u.test(raw)) return "anthropic";
  if (/gpt|(?:^|[-_:])o\d|codex|luna/u.test(raw)) return "openai";
  if (/gemini|gemma/u.test(raw)) return "google";
  if (/grok/u.test(raw)) return "xai";
  if (/qwen|qwq/u.test(raw)) return "qwen";
  if (/kimi|moonshot/u.test(raw)) return "moonshot";
  if (/deepseek/u.test(raw)) return "deepseek";
  if (/glm|zai/u.test(raw)) return "zhipu";
  if (/minimax/u.test(raw)) return "minimax";
  if (/mistral|codestral|devstral|magistral/u.test(raw)) return "mistral";
  if (/llama/u.test(raw)) return "meta";
  return [...modelIdTokens(raw)][0] ?? raw;
}

/** The upstream's own model id: OpenCode's and Pi's model part, else the provider's id. */
function upstreamModelId(descriptor: ModelDescriptor): string {
  return descriptor.openCodeModelId ?? descriptor.piModelId ?? descriptor.providerModelId;
}

/**
 * Whether a helper may run on `candidate` in place of the chat's `current`
 * model: the same runtime, route and family, the same OpenCode or Pi
 * upstream and model vendor, and never a free or ADE Free model (the free
 * tier refuses helper calls; ADE Free Models run only in a chat someone
 * watches, `backgroundUtilityModelAllowed`).
 */
function isSameRouteHelperCandidate(candidate: ModelDescriptor, current: ModelDescriptor): boolean {
  if (candidate.id === current.id || candidate.deprecated) return false;
  if (candidate.providerRoute !== current.providerRoute || candidate.family !== current.family) return false;
  if (resolveProviderGroupForModel(candidate) !== resolveProviderGroupForModel(current)) return false;
  if ((candidate.openCodeProviderId ?? null) !== (current.openCodeProviderId ?? null)) return false;
  if ((candidate.piProviderId ?? null) !== (current.piProviderId ?? null)) return false;
  if ((candidate.piProfileId ?? null) !== (current.piProfileId ?? null)) return false;
  if (!backgroundUtilityModelAllowed(candidate.id) || isFreeModelId(candidate.id)) return false;
  if ((current.openCodeProviderId || current.piProviderId || current.family === "antigravity")
    && modelVendorKey(upstreamModelId(candidate)) !== modelVendorKey(upstreamModelId(current))) {
    return false;
  }
  return true;
}

/**
 * The cheapest model the chat's own provider serves on the same route, the
 * same upstream and the same model vendor (OpenCode and Pi each carry several
 * upstreams, and an aggregator upstream several vendors), for a naming call.
 * Null when none is known to be cheaper than the chat's model, or when the
 * chat's model belongs to another runtime than the chat (an OpenCode chat on
 * a Claude registry row would otherwise name itself through the Claude CLI).
 * A chat's text never goes to another vendor or runtime this way.
 */
export function cheaperSameRouteModelId(
  availableModels: ModelDescriptor[],
  provider: string | null | undefined,
  sessionModelRef: string | null | undefined,
): string | null {
  const current = resolveSessionDescriptor(availableModels, sessionModelRef);
  if (!current || !provider?.trim() || resolveProviderGroupForModel(current) !== provider.trim()) return null;
  let best: ModelDescriptor | null = null;
  for (const candidate of availableModels) {
    if (!isSameRouteHelperCandidate(candidate, current)) continue;
    if (!isCheaperModel(candidate, current)) continue;
    if (!best || isCheaperModel(candidate, best)) best = candidate;
  }
  return best?.id ?? null;
}

type LighterTierMatcher = (model: { id: string; tokens: Set<string> }) => boolean;

const hasTokens = (...wanted: string[]): LighterTierMatcher => ({ tokens }) => wanted.every((token) => tokens.has(token));

/**
 * Small, fast tiers per provider whose catalog carries no prices, most
 * preferred first, matched on the provider's own model id. A helper moves
 * only to a tier ranked above the chat's own (a chat already on Flash stays
 * on it). Droid's rows are matched within one model line
 * (`droidCliLineGroupFromModelId`), so Anthropic stays Anthropic.
 */
const LIGHTER_TIER_MATCHERS: Partial<Record<ModelProviderGroup, LighterTierMatcher[]>> = {
  devin: [({ id }) => id === "swe-2-flash-medium"],
  // Gemini 4 orders lightest→heaviest as Hydrogen → Carbon → Neon; keep legacy
  // Flash Lite / Flash behind them, and Haiku / Sonnet for Claude-on-Antigravity
  // (vendor-gated in isSameRouteHelperCandidate so Gemini stays Gemini and Claude
  // stays Claude).
  antigravity: [
    hasTokens("hydrogen"),
    hasTokens("flash", "lite"),
    hasTokens("carbon"),
    hasTokens("flash"),
    hasTokens("haiku"),
    hasTokens("sonnet"),
  ],
  droid: [hasTokens("haiku"), hasTokens("luna"), hasTokens("flash", "lite"), hasTokens("mini"), hasTokens("flash"), hasTokens("nano")],
  qwen: [hasTokens("flash"), hasTokens("turbo"), hasTokens("mini"), hasTokens("coder", "next")],
  kimi: [hasTokens("highspeed"), hasTokens("turbo")],
  grok: [hasTokens("fast"), hasTokens("mini"), ({ id }) => id === "grok-4.5"],
};

/** Ids that name a non-chat model (image, speech, embeddings): never a helper. */
const NON_CHAT_MODEL_TOKENS = ["image", "tts", "audio", "embed", "embedding", "realtime", "transcribe"];

function lighterTierRank(provider: ModelProviderGroup, providerModelId: string): number {
  const matchers = LIGHTER_TIER_MATCHERS[provider];
  if (!matchers) return Number.POSITIVE_INFINITY;
  const id = providerModelId.trim().toLowerCase();
  const model = { id, tokens: modelIdTokens(id) };
  const rank = matchers.findIndex((matches) => matches(model));
  return rank === -1 ? Number.POSITIVE_INFINITY : rank;
}

/** The models a provider's helper may pick from: the pool, plus the account's live list when the provider has one. */
function sameProviderHelperPool(availableModels: ModelDescriptor[], provider: ModelProviderGroup): ModelDescriptor[] {
  if (!isLiveModelProviderGroup(provider)) return availableModels;
  const seen = new Set(availableModels.map((entry) => entry.id));
  const pool = [...availableModels];
  for (const id of liveCatalogModelIds(provider)) {
    if (seen.has(id)) continue;
    const descriptor = resolveModelDescriptor(id);
    if (!descriptor || seen.has(descriptor.id)) continue;
    seen.add(descriptor.id);
    pool.push(descriptor);
  }
  return pool;
}

/**
 * A lighter model the chat's own provider serves on the same route, for a
 * provider whose catalog has no prices: the best-ranked small tier
 * (`LIGHTER_TIER_MATCHERS`) the account's models or live list name, ranked
 * above the chat's own model. Devin's is SWE-2 Flash Medium, which its helpers
 * are known to run on whatever the plan (live pass 20). A tie goes to the
 * cheaper model when prices say so, else the newer version. Null when none is
 * listed: the helper runs on the chat's own model, at its lowest effort.
 */
export function lighterSameRouteModelId(
  availableModels: ModelDescriptor[],
  provider: string | null | undefined,
  sessionModelRef: string | null | undefined,
): string | null {
  const group = provider?.trim() as ModelProviderGroup | undefined;
  if (!group || !LIGHTER_TIER_MATCHERS[group]) return null;
  const current = resolveSessionDescriptor(availableModels, sessionModelRef);
  if (!current || resolveProviderGroupForModel(current) !== group) return null;
  const droidLine = group === "droid" ? droidCliLineGroupFromModelId(current.providerModelId) : null;
  // A custom or unknown Droid line names no vendor, so no tier in it is safe.
  if (droidLine === "custom" || droidLine === "other") return null;
  const currentRank = lighterTierRank(group, current.providerModelId);
  let best: { descriptor: ModelDescriptor; rank: number } | null = null;
  for (const candidate of sameProviderHelperPool(availableModels, group)) {
    if (!isSameRouteHelperCandidate(candidate, current)) continue;
    if (droidLine && droidCliLineGroupFromModelId(candidate.providerModelId) !== droidLine) continue;
    const tokens = modelIdTokens(candidate.providerModelId);
    if (NON_CHAT_MODEL_TOKENS.some((token) => tokens.has(token))) continue;
    const rank = lighterTierRank(group, candidate.providerModelId);
    if (rank >= currentRank) continue;
    // Prices, when a row has them, overrule the name.
    if (isCheaperModel(current, candidate)) continue;
    const better = !best
      || rank < best.rank
      || (rank === best.rank && (isCheaperModel(candidate, best.descriptor)
        || (!isCheaperModel(best.descriptor, candidate)
          && candidate.providerModelId.localeCompare(best.descriptor.providerModelId, undefined, { numeric: true }) > 0)));
    if (better) best = { descriptor: candidate, rank };
  }
  return best?.descriptor.id ?? null;
}

/**
 * Helper models for branch-variable Auto-fill when no chat names one: the
 * Claude, Codex and Cursor cheap helpers the person is signed in to, else
 * the first other model they have. Never an ADE Free Model (Gravity serves
 * those only to a chat someone has open) nor any free model (the free tier
 * refuses helper calls).
 */
export function branchVarsFallbackModelIds(availableModels: ModelDescriptor[]): string[] {
  const usable = (descriptor: ModelDescriptor) =>
    backgroundUtilityModelAllowed(descriptor.id) && !isFreeModelId(descriptor.id);
  const available = new Set(availableModels.filter(usable).map((descriptor) => descriptor.id));
  const helpers = [BACKGROUND_UTILITY_CLAUDE_MODEL_ID, BACKGROUND_UTILITY_CODEX_MODEL_ID, BACKGROUND_UTILITY_CURSOR_MODEL_ID]
    .filter((id) => available.has(id));
  if (helpers.length) return helpers;
  const first = availableModels.find(usable);
  return first ? [first.id] : [];
}
