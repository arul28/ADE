// ---------------------------------------------------------------------------
// Model Registry — single source of truth for all AI models
// ---------------------------------------------------------------------------

import { ADE_FREE_OPENCODE_PROVIDER_ID, adeFreeModelByAlias } from "./adeFreeModels";
import type { CodexAccessProgram, CodexDaybreakAvailability } from "./codexDaybreak";
import type { AgentChatCopilotAutoTierOption } from "./types/chat";
import bundledModelManifestJson from "./model-manifest.json";
import { compareTextInsensitive } from "./formatting";
import {
  missingFieldsForNewModel,
  MODEL_MANIFEST_ROUTE_CLI,
  MODEL_MANIFEST_ROUTING_FIELDS,
  MODEL_MANIFEST_SDK_ROUTES,
  modelManifestGateAllows,
  modelManifestUpdatedAtMs,
  parseModelManifest,
  type ModelManifest,
  type ModelManifestDefault,
  type ModelManifestPatchableField,
} from "./modelManifest";
import {
  ACP_PROVIDER_MODEL_COLORS,
  DYNAMIC_MODEL_COLORS,
  LOCAL_PROVIDER_MODEL_COLORS,
  OPENCODE_PROVIDER_MODEL_COLORS,
} from "./providerColors";

export type AuthType = "cli-subscription" | "api-key" | "oauth" | "openrouter" | "local";

export type ProviderFamily =
  | "anthropic"
  | "openai"
  | "opencode"
  | "google"
  | "mistral"
  | "deepseek"
  | "xai"
  | "groq"
  | "together"
  | "openrouter"
  | "ollama"
  | "lmstudio"
  | "cursor"
  | "factory"
  | "pi"
  | "qwen"
  | "moonshot"
  | "github-copilot"
  | "devin"
  | "antigravity"
  | "muse";

export type LocalProviderFamily = Extract<ProviderFamily, "ollama" | "lmstudio">;

export type ModelCapabilities = {
  tools: boolean;
  vision: boolean;
  reasoning: boolean;
  streaming: boolean;
};

export type CursorModelAvailability = {
  cli: boolean;
  sdk: boolean;
};

export type CursorCliModelVariant = {
  modelId: string;
  reasoningEffort?: string;
  fastMode?: boolean;
};

export type LocalModelHarnessProfile = "verified" | "guarded" | "read_only";

export type ModelDescriptor = {
  id: string;
  shortId: string;
  aliases?: string[];
  displayName: string;
  family: ProviderFamily;
  authTypes: AuthType[];
  contextWindow: number;
  maxOutputTokens: number;
  capabilities: ModelCapabilities;
  reasoningTiers?: string[];
  /** Runtime-recommended effort when the user has not chosen one explicitly. */
  defaultReasoningEffort?: string;
  /** Copilot SDK model capability passthrough; retained for future context-tier controls. */
  supportedContextTiers?: string[];
  /** Copilot's long-context window size, when its catalog publishes one. */
  longContextWindow?: number;
  /** Copilot Auto only: the Auto profiles this account may pick (`shared/copilotAutoTier.ts`). */
  copilotAutoTiers?: AgentChatCopilotAutoTierOption[];
  /** Provider-reported multiplier used for request-cost display when available. */
  billingMultiplier?: number;
  serviceTiers?: string[];
  /** Codex runtime catalog only: access programs this account may ask for (`shared/codexDaybreak.ts`). */
  cyberAccessPrograms?: CodexAccessProgram[];
  /** Codex runtime catalog only: whether the account must enroll first (`shared/codexDaybreak.ts`). */
  daybreakAvailability?: CodexDaybreakAvailability;
  color: string;
  providerRoute: string;
  providerModelId: string;
  cliCommand?: string;
  isCliWrapped: boolean;
  deprecated?: boolean;
  /**
   * The provider's newer version of this same model (Fable 5.1 -> Fable 5.2).
   * A chat on this model is offered the newest successor its machine can run
   * ("A newer version is out", `shared/modelSuccessors.ts`); ADE never
   * switches by itself. Only a same-line release, never a different tier.
   * iOS mirrors these pairs by hand (`apps/ios/ADE/Views/Work/WorkModelUpgrade.swift`).
   */
  successorId?: string;
  /** Price per million input tokens (USD). Used for cost estimation. */
  inputPricePer1M?: number;
  /** Price per million output tokens (USD). Used for cost estimation. */
  outputPricePer1M?: number;
  /**
   * Price per million cached input tokens (USD), when the vendor publishes one.
   * Absent means the usual 10% of the input price.
   */
  cacheReadPricePer1M?: number;
  /** Curated cost tier for UI display. */
  costTier?: "low" | "medium" | "high" | "very_high";
  /** Cursor: every catalog variant of this model only runs in max mode. */
  cursorMaxModeOnly?: boolean;
  /** ADE-owned safety/tooling profile for local and experimental models. */
  harnessProfile?: LocalModelHarnessProfile;
  /** Source of runtime-discovered descriptors for debugging and UI hints. */
  discoverySource?: "lmstudio-rest" | "lmstudio-openai" | "ollama";
  /** OpenCode server routing: upstream provider id (e.g. anthropic, lmstudio, opencode). */
  openCodeProviderId?: string;
  /** OpenCode server routing: model id as reported by OpenCode (may contain `/`). */
  openCodeModelId?: string;
  /**
   * OpenCode's own variant key for each reasoning or service tier ADE shows
   * (`xhigh` -> `extra-high`). A prompt's `variant` must name OpenCode's key.
   */
  openCodeVariantKeys?: Record<string, string>;
  /**
   * How OpenCode runs Fast for this row. A prompt takes one `variant` string,
   * so Fast and an effort combine only through the `<id>-fast` sibling model
   * OpenCode builds from a models.dev fast mode, or through a combined key
   * such as `high-fast`. Read it through `resolveOpenCodeFastEffortSelection`.
   */
  openCodeFast?: OpenCodeFastRoutes;
  /**
   * OpenCode lists this model under a provider that exists only in the
   * user's own OpenCode config (not OpenCode's catalog), with no price. That
   * is a model the user serves themselves, such as LM Studio on another
   * computer, whose address DAEX cannot read.
   */
  openCodeSelfDefined?: boolean;
  /**
   * The stored API credential this row is reachable through.
   *
   * Set only on rows synthesized from a provider-card key's declared `models[]`
   * — a key with no preset is still launchable, and its models belong under
   * that provider in the picker rather than nowhere. The id is what a launch
   * carries; the key itself never leaves the store.
   */
  credentialId?: string;
  /** The credential's own label, used as the section heading for its models. */
  credentialLabel?: string;
  /** Pi dynamic inventory identity; the underlying family remains available for branding. */
  piProfileId?: string;
  piProviderId?: string;
  piModelId?: string;
  /** Cursor models can be available through local CLI, Cursor SDK/API chat, or both. */
  cursorAvailability?: CursorModelAvailability;
  /** Concrete Cursor CLI ids reachable from an abstract picker row. */
  cursorCliVariants?: CursorCliModelVariant[];
  /**
   * The provider ships in ADE behind a preview label. Settings renders the chip;
   * pickers ignore it and render every provider identically.
   */
  previewTier?: boolean;
};

/** One way OpenCode reaches Fast: another model to send, a variant, or both. */
export type OpenCodeFastRoute = {
  /** OpenCode model id to send in place of the row's own (the fast sibling). */
  modelId?: string;
  /** OpenCode's own variant key to send. */
  variant?: string;
};

export type OpenCodeFastRoutes = {
  /** Fast when no effort is selected. */
  withoutEffort?: OpenCodeFastRoute;
  /** Fast that keeps each effort tier. An effort with no entry cannot run with Fast. */
  byEffort?: Record<string, OpenCodeFastRoute>;
};

export type DynamicLocalModelDescriptorOptions = {
  displayName?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  capabilities?: Partial<ModelCapabilities>;
  reasoningTiers?: string[];
  aliases?: string[];
  harnessProfile?: LocalModelHarnessProfile;
  discoverySource?: ModelDescriptor["discoverySource"];
};

export type WorkerExecutionPath = "cli" | "api" | "local";
export type ModelProviderGroup =
  | "claude"
  | "codex"
  | "muse"
  | "opencode"
  | "cursor"
  | "droid"
  | "pi"
  | "qwen"
  | "kimi"
  | "grok"
  | "copilot"
  | "devin"
  | "antigravity";

/** Every provider group, in the order surfaces list them. */
export const MODEL_PROVIDER_GROUPS = [
  "claude",
  "codex",
  "muse",
  "cursor",
  "opencode",
  "pi",
  "copilot",
  "grok",
  "droid",
  "kimi",
  "qwen",
  "devin",
  "antigravity",
] as const satisfies readonly ModelProviderGroup[];

/** Select a valid reasoning tier without duplicating fallback policy in each UI. */
export function selectSupportedReasoningEffort(args: {
  tiers: readonly string[];
  preferred?: string | null;
  advertisedDefault?: string | null;
  fallback?: string | null;
}): string | null {
  if (!args.tiers.length) return null;
  if (args.preferred && args.tiers.includes(args.preferred)) return args.preferred;
  if (args.advertisedDefault && args.tiers.includes(args.advertisedDefault)) {
    return args.advertisedDefault;
  }
  if (args.fallback && args.tiers.includes(args.fallback)) return args.fallback;
  return args.tiers.includes("medium") ? "medium" : args.tiers[0] ?? null;
}

export function isModelProviderGroup(value: string | null | undefined): value is ModelProviderGroup {
  return value != null && (MODEL_PROVIDER_GROUPS as readonly string[]).includes(value);
}

export function modelSupportsServiceTier(
  descriptor: ModelDescriptor | null | undefined,
  tier: string,
): boolean {
  const normalizedTier = tier.trim().toLowerCase();
  if (!normalizedTier) return false;
  return Boolean(descriptor?.serviceTiers?.some((entry) => entry.trim().toLowerCase() === normalizedTier));
}

export function modelSupportsFastMode(descriptor: ModelDescriptor | null | undefined): boolean {
  return modelSupportsServiceTier(descriptor, "fast");
}

/**
 * Which faster tier a chat with Fast on asks for. `fast` is Codex `priority`
 * (and every other provider's Fast); `ultrafast` is Codex's tier above it,
 * which the Codex catalog offers per account. Absent means `fast`.
 */
export type FastTier = "fast" | "ultrafast";

export function modelSupportsUltrafast(descriptor: ModelDescriptor | null | undefined): boolean {
  return modelSupportsServiceTier(descriptor, "ultrafast");
}

/** A stored tier, or null when it is not Ultrafast (Fast is the default). */
export function normalizeFastTier(value: unknown): "ultrafast" | null {
  return value === "ultrafast" ? "ultrafast" : null;
}

export type OpenCodeFastEffortSelection = {
  /** OpenCode model id to send: the row's own, or its fast sibling. Null when the row names none. */
  modelId: string | null;
  /** OpenCode variant key to send, or null for none. */
  variant: string | null;
  fastApplied: boolean;
  /** Set when Fast was asked for and cannot run. */
  fastUnavailableReason?: string;
};

function openCodeFastRoutes(descriptor: ModelDescriptor): OpenCodeFastRoutes | null {
  if (descriptor.openCodeFast) return descriptor.openCodeFast;
  // A row that lists the `fast` service tier with no routes is a plain `fast`
  // variant, which OpenCode cannot send together with an effort.
  if (!modelSupportsFastMode(descriptor)) return null;
  return { withoutEffort: { variant: descriptor.openCodeVariantKeys?.fast ?? "fast" } };
}

/**
 * The model and `variant` an OpenCode prompt sends for the user's Fast and
 * effort picks. The prompt path sends it, and the composer disables Fast from
 * it, so the two always agree.
 *
 * When no route keeps both picks, the effort wins: the effort changes the
 * answer, and Fast changes only the speed and the price.
 */
export function resolveOpenCodeFastEffortSelection(
  descriptor: ModelDescriptor,
  selection: { fastMode?: boolean | null; reasoningEffort?: string | null },
): OpenCodeFastEffortSelection {
  const ownModelId = descriptor.openCodeModelId?.trim() || null;
  const effort = selection.reasoningEffort && descriptor.reasoningTiers?.includes(selection.reasoningEffort)
    ? selection.reasoningEffort
    : null;
  const effortVariant = effort ? descriptor.openCodeVariantKeys?.[effort] ?? effort : null;
  if (selection.fastMode !== true) return { modelId: ownModelId, variant: effortVariant, fastApplied: false };
  const routes = openCodeFastRoutes(descriptor);
  const route = effort ? routes?.byEffort?.[effort] : routes?.withoutEffort;
  if (route) {
    return { modelId: route.modelId ?? ownModelId, variant: route.variant ?? null, fastApplied: true };
  }
  const fastUnavailableReason = !routes
    ? `OpenCode has no Fast mode for ${descriptor.displayName}.`
    : effort
      ? `OpenCode cannot run ${descriptor.displayName} in Fast mode at ${effort} effort.`
      : `OpenCode runs ${descriptor.displayName} in Fast mode only with an effort level.`;
  return { modelId: ownModelId, variant: effortVariant, fastApplied: false, fastUnavailableReason };
}

/** The named GPT-6.x and GPT-5.6 models (Astra, Sol, Terra, Luna) label `low` as Light. */
export function usesCodexNamedEffortLabels(providerModelId: string | null | undefined): boolean {
  const normalized = (providerModelId?.trim() ?? "").replace(/^openai\//i, "");
  return /^(?:gpt-6(?:\.\d+)?-[a-z]+|gpt-5\.6-(?:sol|terra|luna))$/i.test(normalized);
}

function normalizeCursorControlValue(value: string | null | undefined): string | null {
  const normalized = String(value ?? "").trim().toLowerCase().replace(/[_\s]+/g, "-");
  if (!normalized) return null;
  if (normalized === "extra-high" || normalized === "extra_high") return "xhigh";
  return normalized;
}

function normalizeCursorCliVariantReasoning(value: string | null | undefined): string | null {
  const normalized = normalizeCursorControlValue(value);
  if (!normalized) return null;
  return normalized === "extra-high" ? "xhigh" : normalized;
}

function cursorCliVariantMatchesReasoning(
  variant: CursorCliModelVariant,
  reasoningEffort: string | null,
): boolean {
  if (!reasoningEffort) return !variant.reasoningEffort;
  return normalizeCursorCliVariantReasoning(variant.reasoningEffort) === reasoningEffort;
}

function cursorCliVariantMatchesFast(
  variant: CursorCliModelVariant,
  fastMode: boolean,
): boolean {
  return (variant.fastMode === true) === fastMode;
}

export function resolveCursorCliModelVariant(
  descriptor: ModelDescriptor,
  options?: {
    reasoningEffort?: string | null;
    fastMode?: boolean | null;
  },
): string {
  const variants = descriptor.cursorCliVariants ?? [];
  if (!variants.length) {
    const base = descriptor.providerModelId.trim();
    if (options?.fastMode === true && modelSupportsFastMode(descriptor) && base && !base.toLowerCase().endsWith("-fast")) {
      const fastRef = `${base}-fast`;
      const normalizedBase = base.toLowerCase();
      const normalizeAlias = (alias: string): string => {
        const normalized = alias.trim().toLowerCase();
        return normalized.startsWith("cursor/") ? normalized.slice("cursor/".length) : normalized;
      };
      const matchingAlias = (descriptor.aliases ?? []).find((alias) => normalizeAlias(alias) === fastRef.toLowerCase())
        ?? (descriptor.aliases ?? []).find((alias) => {
          const normalized = normalizeAlias(alias);
          return normalized.endsWith("-fast") && normalized.startsWith(`${normalizedBase}-`);
        });
      const selected = matchingAlias?.trim();
      if (selected) return selected.toLowerCase().startsWith("cursor/") ? selected.slice("cursor/".length) : selected;
      return fastRef;
    }
    return descriptor.providerModelId;
  }

  const reasoning = normalizeCursorCliVariantReasoning(options?.reasoningEffort);
  const fastMode = options?.fastMode === true;
  const exact = variants.find((variant) =>
    cursorCliVariantMatchesReasoning(variant, reasoning)
    && cursorCliVariantMatchesFast(variant, fastMode)
  );
  if (exact) return exact.modelId;

  if (reasoning) {
    const reasoningOnly = variants.find((variant) =>
      cursorCliVariantMatchesReasoning(variant, reasoning)
      && cursorCliVariantMatchesFast(variant, false)
    );
    if (reasoningOnly) return reasoningOnly.modelId;
  }

  if (fastMode) {
    const fastDefault = variants.find((variant) =>
      cursorCliVariantMatchesReasoning(variant, null)
      && cursorCliVariantMatchesFast(variant, true)
    ) ?? variants.find((variant) => cursorCliVariantMatchesFast(variant, true));
    if (fastDefault) return fastDefault.modelId;
  }

  const defaultVariant = variants.find((variant) =>
    cursorCliVariantMatchesReasoning(variant, null)
    && cursorCliVariantMatchesFast(variant, false)
  );
  return defaultVariant?.modelId ?? variants[0]?.modelId ?? descriptor.providerModelId;
}

// ---------------------------------------------------------------------------
// Registry data
// ---------------------------------------------------------------------------

const ALL_CAPS: ModelCapabilities = { tools: true, vision: true, reasoning: true, streaming: true };
const NO_REASONING: ModelCapabilities = { tools: true, vision: true, reasoning: false, streaming: true };
const BASIC_CAPS: ModelCapabilities = { tools: true, vision: false, reasoning: false, streaming: true };
/** Human-readable names for Ollama / LM Studio shared across main and renderer. */
export const LOCAL_PROVIDER_LABELS: Record<LocalProviderFamily, string> = {
  ollama: "Ollama",
  lmstudio: "LM Studio",
};
const LOCAL_PROVIDER_ENDPOINTS: Record<LocalProviderFamily, string> = {
  ollama: "http://localhost:11434",
  lmstudio: "http://127.0.0.1:1234",
};

export const MODEL_REGISTRY: ModelDescriptor[] = [
  // ---- Anthropic (CLI-wrapped via claude) ----
  // Claude chat surfaces use the native Agent SDK effort ladder. Keep these
  // tiers aligned with the launch validation path.
  {
    id: "anthropic/claude-fable-5-2",
    shortId: "fable-5-2",
    aliases: [
      "claude-fable-5-2",
      "anthropic/claude-fable-5-2-api",
    ],
    displayName: "Claude Fable 5.2",
    family: "anthropic",
    authTypes: ["cli-subscription"],
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh", "max", "ultracode"],
    defaultReasoningEffort: "medium",
    serviceTiers: ["fast"],
    color: "#D97706",
    providerRoute: "claude-cli",
    providerModelId: "claude-fable-5-2",
    cliCommand: "claude",
    isCliWrapped: true,
    inputPricePer1M: 8,
    outputPricePer1M: 40,
    costTier: "very_high",
  },
  {
    id: "anthropic/claude-opus-5-5",
    shortId: "opus",
    aliases: [
      "opus",
      "opus-5.5",
      "opus-5-5",
      "claude-opus-5-5",
      "anthropic/claude-opus-5-5-api",
    ],
    displayName: "Claude Opus 5.5",
    family: "anthropic",
    authTypes: ["cli-subscription"],
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh", "max", "ultracode"],
    defaultReasoningEffort: "medium",
    serviceTiers: ["fast"],
    color: "#D97706",
    providerRoute: "claude-cli",
    providerModelId: "claude-opus-5-5",
    cliCommand: "claude",
    isCliWrapped: true,
    inputPricePer1M: 4,
    outputPricePer1M: 20,
    costTier: "very_high",
  },
  {
    id: "anthropic/claude-sonnet-5-5",
    shortId: "sonnet",
    aliases: [
      "sonnet",
      "sonnet-5.5",
      "sonnet-5-5",
      "claude-sonnet-5-5",
      "anthropic/claude-sonnet-5-5-api",
    ],
    displayName: "Claude Sonnet 5.5",
    family: "anthropic",
    authTypes: ["cli-subscription"],
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh", "max", "ultracode"],
    defaultReasoningEffort: "high",
    color: "#8B5CF6",
    providerRoute: "claude-cli",
    providerModelId: "claude-sonnet-5-5",
    cliCommand: "claude",
    isCliWrapped: true,
    inputPricePer1M: 2,
    outputPricePer1M: 10,
    cacheReadPricePer1M: 0.1,
    costTier: "medium",
  },
  {
    id: "anthropic/claude-haiku-5-5",
    shortId: "haiku",
    aliases: [
      "haiku",
      "haiku-5.5",
      "haiku-5-5",
      "claude-haiku-5-5",
      "anthropic/claude-haiku-5-5-api",
      // Haiku 4.5 is retired from ADE; saved selections run on Haiku 5.5.
      "haiku-4.5",
      "haiku-4-5",
      "claude-haiku-4-5",
      "claude-haiku-4-5-20251001",
      "anthropic/claude-haiku-4-5",
      "anthropic/claude-haiku-4-5-api",
    ],
    displayName: "Claude Haiku 5.5",
    family: "anthropic",
    authTypes: ["cli-subscription"],
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh", "max", "ultracode"],
    defaultReasoningEffort: "medium",
    color: "#06B6D4",
    providerRoute: "claude-cli",
    providerModelId: "claude-haiku-5-5",
    cliCommand: "claude",
    isCliWrapped: true,
    // Base rates for prompts up to 100k tokens; longer prompts bill at 5x
    // (models.dev carries the tier, see usagePricing).
    inputPricePer1M: 0.1,
    outputPricePer1M: 0.5,
    costTier: "low",
  },
  {
    id: "anthropic/claude-fable-5-1",
    shortId: "fable",
    aliases: [
      "fable",
      "fable-5.1",
      "fable-5-1",
      "claude-fable-5-1",
      "anthropic/claude-fable-5-1-api",
      "fable-5",
      "fable-5.0",
      "claude-fable-5",
      "anthropic/claude-fable-5",
      "anthropic/claude-fable-5-api",
    ],
    displayName: "Claude Fable 5.1",
    successorId: "anthropic/claude-fable-5-2",
    family: "anthropic",
    authTypes: ["cli-subscription"],
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh", "max", "ultracode"],
    defaultReasoningEffort: "high",
    serviceTiers: ["fast"],
    color: "#D97706",
    providerRoute: "claude-cli",
    providerModelId: "claude-fable-5-1",
    cliCommand: "claude",
    isCliWrapped: true,
    inputPricePer1M: 10,
    outputPricePer1M: 50,
    costTier: "very_high",
  },
  {
    id: "anthropic/claude-sonnet-5",
    shortId: "sonnet-5",
    aliases: [
      "sonnet-5",
      "claude-sonnet-5",
      "anthropic/claude-sonnet-5-api",
      "sonnet-4-6",
      "claude-sonnet-4-6",
      "anthropic/claude-sonnet-4-6",
      "anthropic/claude-sonnet-4-6-api",
    ],
    displayName: "Claude Sonnet 5",
    successorId: "anthropic/claude-sonnet-5-5",
    family: "anthropic",
    authTypes: ["cli-subscription"],
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "max"],
    color: "#8B5CF6",
    providerRoute: "claude-cli",
    providerModelId: "claude-sonnet-5",
    cliCommand: "claude",
    isCliWrapped: true,
    inputPricePer1M: 2,
    outputPricePer1M: 10,
    costTier: "medium",
  },
  {
    id: "anthropic/claude-opus-5",
    shortId: "opus-5",
    aliases: [
      "opus-5",
      "opus-5.0",
      "opus-5-0",
      "claude-opus-5",
      "anthropic/claude-opus-5-api",
      "claude-opus-4-8",
      "anthropic/claude-opus-4-8",
      "opus-4.8",
      "opus-4-8",
      "opus-4.8-1m",
      "opus-4.8[1m]",
      "opus-4-8-1m",
      "claude-opus-4-8-1m",
      "claude-opus-4-8[1m]",
      "anthropic/claude-opus-4-8-1m",
      "anthropic/claude-opus-4-8-api",
      "opus-4.7",
      "opus-4-7",
      "opus-4.6",
      "opus-4-6",
      "claude-opus-4-6",
      "claude-opus-4-7",
      "anthropic/claude-opus-4-6",
      "anthropic/claude-opus-4-6-api",
      "anthropic/claude-opus-4-7",
      "anthropic/claude-opus-4-7-api",
      "opus[1m]",
      "opus-1m",
      "opus-4-6-1m",
      "claude-opus-4-7[1m]",
      "claude-opus-4-7-1m",
      "claude-opus-4-6[1m]",
      "claude-opus-4-6-1m",
      "anthropic/claude-opus-4-6-1m",
      "anthropic/claude-opus-4-7-1m",
    ],
    displayName: "Claude Opus 5",
    successorId: "anthropic/claude-opus-5-5",
    family: "anthropic",
    authTypes: ["cli-subscription"],
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh", "max", "ultracode"],
    defaultReasoningEffort: "high",
    serviceTiers: ["fast"],
    color: "#D97706",
    providerRoute: "claude-cli",
    providerModelId: "claude-opus-5",
    cliCommand: "claude",
    isCliWrapped: true,
    inputPricePer1M: 5,
    outputPricePer1M: 25,
    costTier: "very_high",
  },

  // ---- OpenAI (CLI-wrapped via codex) ----
  // ADE codex chat surfaces use real OpenAI model ids as the canonical
  // registry ids; older ADE-internal "-codex" wrapper ids remain aliases so
  // persisted sessions continue to resolve. Rows follow the Codex catalog's own
  // order, with the previous Sol/Astra generation last. The deprecated rows
  // below are ones a ChatGPT sign-in can no longer run; they stay so persisted
  // chats still resolve.
  {
    id: "openai/gpt-6.2-sol",
    shortId: "gpt-6.2-sol",
    aliases: ["sol", "gpt-6.2-sol"],
    displayName: "GPT-6.2 Sol",
    family: "openai",
    authTypes: ["cli-subscription"],
    contextWindow: 1_050_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh", "max", "ultra"],
    defaultReasoningEffort: "low",
    serviceTiers: ["fast"],
    color: "#10A37F",
    providerRoute: "codex-cli",
    providerModelId: "gpt-6.2-sol",
    cliCommand: "codex",
    isCliWrapped: true,
    inputPricePer1M: 2,
    outputPricePer1M: 10,
    cacheReadPricePer1M: 0.1,
    costTier: "medium",
  },
  {
    id: "openai/gpt-6.2-astra",
    shortId: "gpt-6.2-astra",
    aliases: ["astra", "gpt-6.2-astra"],
    displayName: "GPT-6.2 Astra",
    family: "openai",
    authTypes: ["cli-subscription"],
    contextWindow: 1_050_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh", "max", "ultra"],
    defaultReasoningEffort: "low",
    serviceTiers: ["fast"],
    color: "#10A37F",
    providerRoute: "codex-cli",
    providerModelId: "gpt-6.2-astra",
    cliCommand: "codex",
    isCliWrapped: true,
    inputPricePer1M: 8,
    outputPricePer1M: 40,
    cacheReadPricePer1M: 0.4,
    costTier: "very_high",
  },
  {
    id: "openai/gpt-6.1-terra",
    shortId: "gpt-6.1-terra",
    aliases: ["terra", "gpt-6.1-terra"],
    displayName: "GPT-6.1 Terra",
    family: "openai",
    authTypes: ["cli-subscription"],
    contextWindow: 1_050_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh", "max", "ultra"],
    defaultReasoningEffort: "low",
    serviceTiers: ["fast"],
    color: "#22B88A",
    providerRoute: "codex-cli",
    providerModelId: "gpt-6.1-terra",
    cliCommand: "codex",
    isCliWrapped: true,
    inputPricePer1M: 1,
    outputPricePer1M: 5,
    costTier: "low",
  },
  {
    id: "openai/gpt-6-sol",
    shortId: "gpt-6-sol",
    aliases: ["gpt-6-sol"],
    displayName: "GPT-6 Sol",
    successorId: "openai/gpt-6.1-sol",
    family: "openai",
    authTypes: ["cli-subscription"],
    contextWindow: 1_050_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh", "max", "ultra"],
    defaultReasoningEffort: "medium",
    serviceTiers: ["fast"],
    color: "#10A37F",
    providerRoute: "codex-cli",
    providerModelId: "gpt-6-sol",
    cliCommand: "codex",
    isCliWrapped: true,
    inputPricePer1M: 2,
    outputPricePer1M: 10,
    costTier: "medium",
  },
  {
    id: "openai/gpt-6-luna",
    shortId: "gpt-6-luna",
    aliases: ["luna", "gpt-6-luna"],
    displayName: "GPT-6 Luna",
    family: "openai",
    authTypes: ["cli-subscription"],
    contextWindow: 1_050_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh", "max"],
    defaultReasoningEffort: "medium",
    serviceTiers: ["fast"],
    color: "#34D399",
    providerRoute: "codex-cli",
    providerModelId: "gpt-6-luna",
    cliCommand: "codex",
    isCliWrapped: true,
    inputPricePer1M: 0.1,
    outputPricePer1M: 0.5,
    costTier: "low",
  },
  {
    id: "openai/gpt-5.6-sol",
    shortId: "gpt-5.6-sol",
    aliases: ["gpt-5.6-sol"],
    displayName: "GPT-5.6 Sol",
    successorId: "openai/gpt-6-sol",
    family: "openai",
    authTypes: ["cli-subscription"],
    contextWindow: 372_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh", "max", "ultra"],
    defaultReasoningEffort: "low",
    serviceTiers: ["fast"],
    color: "#10A37F",
    providerRoute: "codex-cli",
    providerModelId: "gpt-5.6-sol",
    cliCommand: "codex",
    isCliWrapped: true,
    inputPricePer1M: 5,
    outputPricePer1M: 30,
    costTier: "high",
  },
  {
    id: "openai/gpt-5.6-terra",
    shortId: "gpt-5.6-terra",
    aliases: ["gpt-5.6-terra"],
    displayName: "GPT-5.6 Terra",
    successorId: "openai/gpt-6.1-terra",
    family: "openai",
    authTypes: ["cli-subscription"],
    contextWindow: 372_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh", "max", "ultra"],
    defaultReasoningEffort: "medium",
    serviceTiers: ["fast"],
    color: "#22B88A",
    providerRoute: "codex-cli",
    providerModelId: "gpt-5.6-terra",
    cliCommand: "codex",
    isCliWrapped: true,
    inputPricePer1M: 2,
    outputPricePer1M: 12,
    costTier: "medium",
    // Replaced by GPT-6.1 Terra; kept so saved chats still resolve.
    deprecated: true,
  },
  {
    id: "openai/gpt-5.6-luna",
    shortId: "gpt-5.6-luna",
    aliases: ["gpt-5.6-luna"],
    displayName: "GPT-5.6 Luna",
    successorId: "openai/gpt-6-luna",
    family: "openai",
    authTypes: ["cli-subscription"],
    contextWindow: 372_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh", "max"],
    defaultReasoningEffort: "medium",
    serviceTiers: ["fast"],
    color: "#34D399",
    providerRoute: "codex-cli",
    providerModelId: "gpt-5.6-luna",
    cliCommand: "codex",
    isCliWrapped: true,
    inputPricePer1M: 1,
    outputPricePer1M: 6,
    costTier: "low",
  },
  {
    id: "openai/gpt-5.5",
    shortId: "gpt-5.5",
    aliases: ["openai/gpt-5.5-codex", "gpt-5.5-codex"],
    displayName: "GPT-5.5",
    family: "openai",
    authTypes: ["cli-subscription"],
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh"],
    serviceTiers: ["fast"],
    color: "#10A37F",
    providerRoute: "codex-cli",
    providerModelId: "gpt-5.5",
    cliCommand: "codex",
    isCliWrapped: true,
    inputPricePer1M: 5,
    outputPricePer1M: 30,
    costTier: "high",
  },
  {
    id: "openai/gpt-5.4",
    shortId: "gpt-5.4",
    aliases: ["openai/gpt-5.4-codex", "gpt-5.4-codex"],
    displayName: "GPT-5.4",
    family: "openai",
    authTypes: ["cli-subscription"],
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh"],
    serviceTiers: ["fast"],
    color: "#10A37F",
    providerRoute: "codex-cli",
    providerModelId: "gpt-5.4",
    cliCommand: "codex",
    isCliWrapped: true,
    inputPricePer1M: 2.5,
    outputPricePer1M: 15,
    costTier: "high",
    deprecated: true,
  },
  {
    id: "openai/gpt-5.4-mini",
    shortId: "gpt-5.4-mini",
    aliases: ["openai/gpt-5.4-mini-codex", "gpt-5.4-mini-codex"],
    displayName: "GPT-5.4-Mini",
    family: "openai",
    authTypes: ["cli-subscription"],
    contextWindow: 1_050_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh"],
    color: "#34D399",
    providerRoute: "codex-cli",
    providerModelId: "gpt-5.4-mini",
    cliCommand: "codex",
    isCliWrapped: true,
    inputPricePer1M: 0.75,
    outputPricePer1M: 4.5,
    costTier: "low",
    deprecated: true,
  },
  {
    id: "openai/gpt-5.3-codex",
    shortId: "gpt-5.3-codex",
    aliases: ["gpt-5.3"],
    displayName: "GPT-5.3-Codex",
    family: "openai",
    authTypes: ["cli-subscription"],
    contextWindow: 400_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh"],
    color: "#10B981",
    providerRoute: "codex-cli",
    providerModelId: "gpt-5.3-codex",
    cliCommand: "codex",
    isCliWrapped: true,
    inputPricePer1M: 1.75,
    outputPricePer1M: 14,
    costTier: "high",
    deprecated: true,
  },
  {
    id: "openai/gpt-5.3-codex-spark",
    shortId: "gpt-5.3-codex-spark",
    aliases: ["gpt-5.3-spark", "codex-spark", "spark"],
    displayName: "GPT-5.3-Codex-Spark",
    family: "openai",
    authTypes: ["cli-subscription"],
    contextWindow: 128_000,
    maxOutputTokens: 128_000,
    capabilities: { tools: true, vision: false, reasoning: true, streaming: true },
    reasoningTiers: ["low", "medium", "high", "xhigh"],
    color: "#22C55E",
    providerRoute: "codex-cli",
    providerModelId: "gpt-5.3-codex-spark",
    cliCommand: "codex",
    isCliWrapped: true,
    inputPricePer1M: 1.75,
    outputPricePer1M: 14,
    costTier: "low",
    deprecated: true,
  },
  {
    id: "openai/gpt-5.2",
    shortId: "gpt-5.2",
    aliases: ["openai/gpt-5.2-codex", "gpt-5.2-codex"],
    displayName: "GPT-5.2",
    family: "openai",
    authTypes: ["cli-subscription"],
    contextWindow: 400_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh"],
    color: "#059669",
    providerRoute: "codex-cli",
    providerModelId: "gpt-5.2",
    cliCommand: "codex",
    isCliWrapped: true,
    inputPricePer1M: 1.75,
    outputPricePer1M: 14,
    costTier: "medium",
    deprecated: true,
  },
  {
    id: "openai/gpt-6.1-sol",
    shortId: "gpt-6.1-sol",
    aliases: ["gpt-6.1-sol"],
    displayName: "GPT-6.1 Sol",
    successorId: "openai/gpt-6.2-sol",
    family: "openai",
    authTypes: ["cli-subscription"],
    contextWindow: 1_050_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh", "max", "ultra"],
    defaultReasoningEffort: "low",
    serviceTiers: ["fast"],
    color: "#10A37F",
    providerRoute: "codex-cli",
    providerModelId: "gpt-6.1-sol",
    cliCommand: "codex",
    isCliWrapped: true,
    inputPricePer1M: 2,
    outputPricePer1M: 10,
    costTier: "medium",
  },
  {
    id: "openai/gpt-6-astra",
    shortId: "gpt-6-astra",
    aliases: ["gpt-6-astra"],
    displayName: "GPT-6 Astra",
    successorId: "openai/gpt-6.2-astra",
    family: "openai",
    authTypes: ["cli-subscription"],
    contextWindow: 1_050_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh", "max", "ultra"],
    defaultReasoningEffort: "low",
    serviceTiers: ["fast"],
    color: "#10A37F",
    providerRoute: "codex-cli",
    providerModelId: "gpt-6-astra",
    cliCommand: "codex",
    isCliWrapped: true,
    inputPricePer1M: 10,
    outputPricePer1M: 50,
    costTier: "very_high",
  },

  // ---- Meta Muse Code (CLI-wrapped via `muse`; chat over MSP) ----
  // The models Muse ships. A live `model/list` adds anything else the account
  // can reach (see `replaceDynamicMuseModelDescriptors`). Muse's contributor
  // variants are never listed: ADE always runs with contributor mode off.
  {
    id: "muse/muse-spark-1.3",
    shortId: "muse-spark-1.3",
    aliases: ["muse-spark", "spark-1.3"],
    displayName: "Muse Spark 1.3",
    family: "muse",
    authTypes: ["cli-subscription", "api-key"],
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"],
    defaultReasoningEffort: "high",
    color: "#0866FF",
    providerRoute: "muse-cli",
    providerModelId: "muse-spark-1.3",
    cliCommand: "muse",
    isCliWrapped: true,
    inputPricePer1M: 1.25,
    outputPricePer1M: 4.25,
    cacheReadPricePer1M: 0.15,
    costTier: "low",
  },
  {
    id: "muse/muse-spark-1.2",
    shortId: "muse-spark-1.2",
    aliases: ["spark-1.2"],
    displayName: "Muse Spark 1.2",
    successorId: "muse/muse-spark-1.3",
    family: "muse",
    authTypes: ["cli-subscription", "api-key"],
    contextWindow: 1_000_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"],
    defaultReasoningEffort: "high",
    color: "#7466E8",
    providerRoute: "muse-cli",
    providerModelId: "muse-spark-1.2",
    cliCommand: "muse",
    isCliWrapped: true,
    inputPricePer1M: 1.25,
    outputPricePer1M: 4.25,
    cacheReadPricePer1M: 0.15,
    costTier: "low",
  },

  // ---- Qwen (CLI-wrapped via `qwen`, ACP) ----
  // Curated Alibaba Cloud Coding Plan rows — the models a person actually
  // picks, not the whole catalog. `qwen --model` is free-form, so live
  // discovery adds anything else the account can reach.
  {
    id: "qwen/qwen3-coder-plus",
    shortId: "qwen3-coder-plus",
    aliases: ["qwen3-coder-plus", "qwen-coder"],
    displayName: "Qwen3 Coder Plus",
    family: "qwen",
    authTypes: ["cli-subscription"],
    contextWindow: 1_000_000,
    maxOutputTokens: 65_536,
    capabilities: NO_REASONING,
    color: "#6D4AFF",
    providerRoute: "qwen-acp",
    providerModelId: "qwen3-coder-plus",
    cliCommand: "qwen",
    isCliWrapped: true,
  },
  {
    id: "qwen/qwen3-coder-next",
    shortId: "qwen3-coder-next",
    aliases: ["qwen3-coder-next"],
    displayName: "Qwen3 Coder Next",
    family: "qwen",
    authTypes: ["cli-subscription"],
    contextWindow: 262_144,
    maxOutputTokens: 65_536,
    capabilities: NO_REASONING,
    color: "#6D4AFF",
    providerRoute: "qwen-acp",
    providerModelId: "qwen3-coder-next",
    cliCommand: "qwen",
    isCliWrapped: true,
  },
  {
    id: "qwen/qwen3.7-plus",
    shortId: "qwen3.7-plus",
    aliases: ["qwen3.7-plus", "qwen3-7-plus"],
    displayName: "Qwen3.7 Plus",
    family: "qwen",
    authTypes: ["cli-subscription"],
    contextWindow: 1_000_000,
    maxOutputTokens: 65_536,
    capabilities: ALL_CAPS,
    color: "#5B3EE8",
    providerRoute: "qwen-acp",
    providerModelId: "qwen3.7-plus",
    cliCommand: "qwen",
    isCliWrapped: true,
  },

  // ---- Kimi (CLI-wrapped via `kimi`, ACP) ----
  // `kimi -m` takes a config ALIAS, never a raw model id, and the alias is
  // always namespaced. `providerModelId` therefore carries the whole
  // `kimi-code/<id>` alias, which is what the launch flag needs.
  {
    id: "moonshot/k3",
    shortId: "kimi-k3",
    aliases: ["kimi-k3", "kimi-code/k3"],
    displayName: "Kimi K3",
    family: "moonshot",
    authTypes: ["cli-subscription"],
    contextWindow: 1_048_576,
    maxOutputTokens: 65_536,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "high", "max"],
    defaultReasoningEffort: "max",
    color: "#1F1F1F",
    providerRoute: "kimi-acp",
    providerModelId: "kimi-code/k3",
    cliCommand: "kimi",
    isCliWrapped: true,
  },
  {
    id: "moonshot/kimi-for-coding",
    shortId: "kimi-for-coding",
    aliases: ["kimi-code/kimi-for-coding"],
    displayName: "Kimi for Coding",
    family: "moonshot",
    authTypes: ["cli-subscription"],
    contextWindow: 262_144,
    maxOutputTokens: 65_536,
    capabilities: ALL_CAPS,
    color: "#1F1F1F",
    providerRoute: "kimi-acp",
    providerModelId: "kimi-code/kimi-for-coding",
    cliCommand: "kimi",
    isCliWrapped: true,
  },
  {
    id: "moonshot/kimi-for-coding-highspeed",
    shortId: "kimi-for-coding-highspeed",
    aliases: ["kimi-code/kimi-for-coding-highspeed"],
    displayName: "Kimi for Coding (High Speed)",
    family: "moonshot",
    authTypes: ["cli-subscription"],
    contextWindow: 262_144,
    maxOutputTokens: 65_536,
    capabilities: ALL_CAPS,
    color: "#3F3F46",
    providerRoute: "kimi-acp",
    providerModelId: "kimi-code/kimi-for-coding-highspeed",
    cliCommand: "kimi",
    isCliWrapped: true,
  },

  // ---- Grok (CLI-wrapped via `grok`, ACP, first-class) ----
  // Verified against the CLI's own live model cache: two visible models, both
  // 500K context, and `xhigh` effort only on 4.6.
  {
    id: "xai/grok-4-6",
    shortId: "grok-4.6",
    aliases: ["grok-4.6", "grok"],
    displayName: "Grok 4.6",
    family: "xai",
    authTypes: ["cli-subscription"],
    contextWindow: 500_000,
    maxOutputTokens: 64_000,
    capabilities: NO_REASONING,
    reasoningTiers: ["low", "medium", "high", "xhigh"],
    defaultReasoningEffort: "high",
    color: "#DC2626",
    providerRoute: "grok-acp",
    providerModelId: "grok-4.6",
    cliCommand: "grok",
    isCliWrapped: true,
  },
  {
    id: "xai/grok-4-5",
    shortId: "grok-4.5",
    aliases: ["grok-4.5"],
    displayName: "Grok 4.5",
    successorId: "xai/grok-4-6",
    family: "xai",
    authTypes: ["cli-subscription"],
    contextWindow: 500_000,
    maxOutputTokens: 64_000,
    capabilities: NO_REASONING,
    reasoningTiers: ["low", "medium", "high"],
    defaultReasoningEffort: "high",
    color: "#B91C1C",
    providerRoute: "grok-acp",
    providerModelId: "grok-4.5",
    cliCommand: "grok",
    isCliWrapped: true,
  },

  // ---- GitHub Copilot SDK ----
  // The account's live SDK catalog owns selectable models. Auto is the safe
  // offline/default row when listModels() returns the Auto-only empty catalog.
  {
    id: "github-copilot/auto",
    shortId: "auto",
    displayName: "Auto (GitHub Copilot)",
    family: "github-copilot",
    authTypes: ["cli-subscription"],
    contextWindow: 128_000,
    maxOutputTokens: 32_000,
    capabilities: { tools: true, vision: false, reasoning: false, streaming: true },
    color: "#8250DF",
    providerRoute: "copilot-sdk",
    providerModelId: "auto",
    cliCommand: "copilot",
    isCliWrapped: true,
  },

  // ---- Devin (CLI-wrapped via `devin`, ACP, preview) ----
  // Devin's `--model` takes short family names that always resolve to the
  // latest release ("adaptive" is the router it recommends by default). The
  // whole server-side catalog arrives through live ACP discovery; these rows
  // are the durable picks a person reaches for.
  {
    id: "devin/adaptive",
    shortId: "devin-adaptive",
    aliases: ["adaptive"],
    displayName: "Adaptive (Devin)",
    family: "devin",
    authTypes: ["cli-subscription"],
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    capabilities: ALL_CAPS,
    color: "#2563EB",
    providerRoute: "devin-acp",
    providerModelId: "adaptive",
    cliCommand: "devin",
    isCliWrapped: true,
    previewTier: true,
  },
  {
    id: "devin/swe",
    shortId: "devin-swe",
    aliases: ["swe", "devin-swe-1-6"],
    displayName: "SWE (Devin)",
    family: "devin",
    authTypes: ["cli-subscription"],
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    capabilities: ALL_CAPS,
    color: "#1D4ED8",
    providerRoute: "devin-acp",
    providerModelId: "swe",
    cliCommand: "devin",
    isCliWrapped: true,
    previewTier: true,
  },
  {
    id: "devin/opus",
    shortId: "devin-opus",
    aliases: ["devin-opus"],
    displayName: "Opus (Devin)",
    family: "devin",
    authTypes: ["cli-subscription"],
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    capabilities: ALL_CAPS,
    color: "#1E40AF",
    providerRoute: "devin-acp",
    providerModelId: "opus",
    cliCommand: "devin",
    isCliWrapped: true,
    previewTier: true,
  },
  {
    id: "devin/gpt",
    shortId: "devin-gpt",
    aliases: ["gpt", "devin-gpt-5-5"],
    displayName: "GPT (Devin)",
    family: "devin",
    authTypes: ["cli-subscription"],
    contextWindow: 400_000,
    maxOutputTokens: 128_000,
    capabilities: ALL_CAPS,
    color: "#172554",
    providerRoute: "devin-acp",
    providerModelId: "gpt",
    cliCommand: "devin",
    isCliWrapped: true,
    previewTier: true,
  },
  {
    id: "devin/fable",
    shortId: "devin-fable",
    aliases: ["devin-fable"],
    displayName: "Fable (Devin)",
    family: "devin",
    authTypes: ["cli-subscription"],
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    capabilities: ALL_CAPS,
    color: "#3B82F6",
    providerRoute: "devin-acp",
    providerModelId: "fable",
    cliCommand: "devin",
    isCliWrapped: true,
    previewTier: true,
  },
  {
    // Fusion pairs a frontier lead model with a cost-efficient sidekick; it is
    // Devin's recommended default and resolves through the same `--model`
    // fuzzy-name path as the family names.
    id: "devin/fusion",
    shortId: "devin-fusion",
    aliases: ["devin-fusion"],
    displayName: "Fusion (Devin)",
    family: "devin",
    authTypes: ["cli-subscription"],
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    capabilities: ALL_CAPS,
    color: "#3B82F6",
    providerRoute: "devin-acp",
    providerModelId: "fusion",
    cliCommand: "devin",
    isCliWrapped: true,
    previewTier: true,
  },
  {
    id: "devin/sonnet",
    shortId: "devin-sonnet",
    aliases: ["devin-sonnet"],
    displayName: "Sonnet (Devin)",
    family: "devin",
    authTypes: ["cli-subscription"],
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    capabilities: ALL_CAPS,
    color: "#2563EB",
    providerRoute: "devin-acp",
    providerModelId: "sonnet",
    cliCommand: "devin",
    isCliWrapped: true,
    previewTier: true,
  },
  {
    id: "devin/gemini",
    shortId: "devin-gemini",
    aliases: ["devin-gemini"],
    displayName: "Gemini (Devin)",
    family: "devin",
    authTypes: ["cli-subscription"],
    contextWindow: 400_000,
    maxOutputTokens: 64_000,
    capabilities: ALL_CAPS,
    color: "#1E40AF",
    providerRoute: "devin-acp",
    providerModelId: "gemini",
    cliCommand: "devin",
    isCliWrapped: true,
    previewTier: true,
  },
  {
    id: "devin/codex",
    shortId: "devin-codex",
    aliases: ["devin-codex"],
    displayName: "Codex (Devin)",
    family: "devin",
    authTypes: ["cli-subscription"],
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    capabilities: ALL_CAPS,
    color: "#172554",
    providerRoute: "devin-acp",
    providerModelId: "codex",
    cliCommand: "devin",
    isCliWrapped: true,
    previewTier: true,
  },

  // ---- Antigravity (CLI-wrapped via `agy`, ACP, preview) ----
  // Offline and DAEX Cloud fallback rows; live ACP discovery replaces them
  // once `agy acp` has reported the account's catalog. Only models whose
  // effort ladder is verified carry `reasoningTiers`: `agy` drops a model
  // given an effort it does not accept.
  {
    id: "antigravity/gemini-4-neon",
    shortId: "antigravity-gemini-4-neon",
    aliases: ["antigravity-gemini-4-neon"],
    displayName: "Gemini 4 Neon",
    family: "antigravity",
    authTypes: ["cli-subscription"],
    contextWindow: 200_000,
    maxOutputTokens: 32_000,
    capabilities: ALL_CAPS,
    reasoningTiers: ["low", "medium", "high", "xhigh"],
    color: "#3186FF",
    providerRoute: "antigravity-acp",
    providerModelId: "gemini-4-neon",
    cliCommand: "antigravity",
    isCliWrapped: true,
    previewTier: true,
  },
  {
    id: "antigravity/gemini-4-carbon",
    shortId: "antigravity-gemini-4-carbon",
    aliases: ["antigravity-gemini-4-carbon"],
    displayName: "Gemini 4 Carbon",
    family: "antigravity",
    authTypes: ["cli-subscription"],
    contextWindow: 200_000,
    maxOutputTokens: 32_000,
    capabilities: NO_REASONING,
    color: "#3186FF",
    providerRoute: "antigravity-acp",
    providerModelId: "gemini-4-carbon",
    cliCommand: "antigravity",
    isCliWrapped: true,
    previewTier: true,
  },
  {
    id: "antigravity/gemini-4-hydrogen",
    shortId: "antigravity-gemini-4-hydrogen",
    aliases: ["antigravity-gemini-4-hydrogen"],
    displayName: "Gemini 4 Hydrogen",
    family: "antigravity",
    authTypes: ["cli-subscription"],
    contextWindow: 200_000,
    maxOutputTokens: 32_000,
    capabilities: NO_REASONING,
    color: "#3186FF",
    providerRoute: "antigravity-acp",
    providerModelId: "gemini-4-hydrogen",
    cliCommand: "antigravity",
    isCliWrapped: true,
    previewTier: true,
  },
  {
    id: "antigravity/gemini-pro-orchestrator-neon",
    shortId: "antigravity-orchestrator-neon",
    aliases: ["antigravity-orchestrator-neon"],
    displayName: "Orchestrator (Neon)",
    family: "antigravity",
    authTypes: ["cli-subscription"],
    contextWindow: 200_000,
    maxOutputTokens: 32_000,
    capabilities: NO_REASONING,
    color: "#3186FF",
    providerRoute: "antigravity-acp",
    providerModelId: "gemini-pro-orchestrator-neon",
    cliCommand: "antigravity",
    isCliWrapped: true,
    previewTier: true,
  },
  {
    id: "antigravity/gemini-pro-orchestrator",
    shortId: "antigravity-orchestrator-carbon",
    aliases: ["antigravity-orchestrator-carbon"],
    displayName: "Orchestrator (Carbon)",
    family: "antigravity",
    authTypes: ["cli-subscription"],
    contextWindow: 200_000,
    maxOutputTokens: 32_000,
    capabilities: NO_REASONING,
    color: "#3186FF",
    providerRoute: "antigravity-acp",
    providerModelId: "gemini-pro-orchestrator",
    cliCommand: "antigravity",
    isCliWrapped: true,
    previewTier: true,
  },
  {
    id: "antigravity/gemini-pro-orchestrator-argon",
    shortId: "antigravity-orchestrator-argon",
    aliases: ["antigravity-orchestrator-argon"],
    displayName: "Orchestrator (Argon)",
    family: "antigravity",
    authTypes: ["cli-subscription"],
    contextWindow: 200_000,
    maxOutputTokens: 32_000,
    capabilities: NO_REASONING,
    color: "#3186FF",
    providerRoute: "antigravity-acp",
    providerModelId: "gemini-pro-orchestrator-argon",
    cliCommand: "antigravity",
    isCliWrapped: true,
    previewTier: true,
  },
  {
    id: "antigravity/claude-opus-5-5",
    shortId: "antigravity-claude-opus-5-5",
    aliases: ["antigravity-claude-opus-5-5"],
    displayName: "Claude Opus 5.5",
    family: "antigravity",
    authTypes: ["cli-subscription"],
    contextWindow: 200_000,
    maxOutputTokens: 32_000,
    capabilities: NO_REASONING,
    color: "#3186FF",
    providerRoute: "antigravity-acp",
    providerModelId: "claude-opus-5-5",
    cliCommand: "antigravity",
    isCliWrapped: true,
    previewTier: true,
  },
  {
    id: "antigravity/claude-sonnet-5-5",
    shortId: "antigravity-claude-sonnet-5-5",
    aliases: ["antigravity-claude-sonnet-5-5"],
    displayName: "Claude Sonnet 5.5",
    family: "antigravity",
    authTypes: ["cli-subscription"],
    contextWindow: 200_000,
    maxOutputTokens: 32_000,
    capabilities: NO_REASONING,
    color: "#3186FF",
    providerRoute: "antigravity-acp",
    providerModelId: "claude-sonnet-5-5",
    cliCommand: "antigravity",
    isCliWrapped: true,
    previewTier: true,
  },

  // ---- Cursor SDK models: discovered at runtime via @cursor/sdk (see cursorModelsDiscovery + getResolvedAvailableModels) ----

  // ---- Local (Ollama) ----
  {
    id: "ollama/llama-3.3",
    shortId: "llama-3.3",
    displayName: "Llama 3.3 (Local)",
    family: "ollama",
    authTypes: ["local"],
    contextWindow: 128_000,
    maxOutputTokens: 4_096,
    capabilities: BASIC_CAPS,
    color: "#71717A",
    providerRoute: "openai-compatible",
    providerModelId: "auto",
    harnessProfile: "guarded",
    isCliWrapped: false,
  },
];

// ---------------------------------------------------------------------------
// Index maps (built once, refreshed on enrichment)
// ---------------------------------------------------------------------------

/**
 * The curated rows as the registry serves them: `MODEL_REGISTRY` with the live
 * ACP efforts applied (see `curatedAcpLiveRows`). Every lookup and every scan
 * of the curated rows reads these, so a picker, a provider-scoped lookup, and
 * the app default all see the efforts a live session reported.
 */
let byId = new Map<string, ModelDescriptor>();
let byShortId = new Map<string, ModelDescriptor | null>();
let byAlias = new Map<string, ModelDescriptor>();
let servedCuratedRows: ModelDescriptor[] = [];
/** `MODEL_REGISTRY` as curated, with no live overlay. The overlay is built from these. */
let curatedById = new Map<string, ModelDescriptor>();
let bySdkModelId = new Map<string, ModelDescriptor>();
let dynamicOpenCodeById = new Map<string, ModelDescriptor>();
let dynamicOpenCodeByAlias = new Map<string, ModelDescriptor>();
let dynamicPiById = new Map<string, ModelDescriptor>();
let dynamicPiByAlias = new Map<string, ModelDescriptor>();
/** Live-discovered ACP models, one map per provider group. Curated rows win. */
const dynamicAcpByProvider = new Map<LiveModelProviderGroup, Map<string, ModelDescriptor>>();
let dynamicAcpByAlias = new Map<string, ModelDescriptor>();
/**
 * Live ACP reports of models the registry already curates, per provider, keyed
 * by the curated row's id. A live session names a model by its provider id
 * (`grok-4.5`, registered as `xai/grok-4.5`) while the curated row for the same
 * model is `xai/grok-4-5`; the two used to reach the picker as two rows.
 */
const liveAcpReportsByProvider = new Map<LiveModelProviderGroup, Map<string, ModelDescriptor>>();
/**
 * Curated ACP rows as the picker sees them once a live session reported the
 * model: the curated row's own metadata with the efforts the live session
 * advertised. Rebuilt from `liveAcpReportsByProvider` whenever either side
 * changes (a new report, or a manifest patch to the curated row).
 */
let curatedAcpLiveRows = new Map<string, ModelDescriptor>();
/** Devin's listed release per curated family row (see `rebuildCuratedAcpLiveRows`). */
let devinReleaseRowByCuratedId = new Map<string, ModelDescriptor>();

function rebuildCuratedAcpLiveRows(): void {
  const next = new Map<string, ModelDescriptor>();
  for (const reports of liveAcpReportsByProvider.values()) {
    for (const [curatedId, live] of reports) {
      const curated = curatedById.get(curatedId);
      const tiers = live.reasoningTiers?.filter((tier) => tier.trim().length > 0) ?? [];
      // A live report with no effort list says nothing about efforts; the
      // researched tiers stay.
      if (!curated || !tiers.length) continue;
      const defaultEffort = [live.defaultReasoningEffort, curated.defaultReasoningEffort]
        .find((effort): effort is string => Boolean(effort) && tiers.includes(effort as string));
      const merged: ModelDescriptor = { ...curated, reasoningTiers: [...tiers] };
      if (defaultEffort) merged.defaultReasoningEffort = defaultEffort;
      else delete merged.defaultReasoningEffort;
      next.set(curatedId, merged);
    }
  }
  // Devin's curated rows are its family words (`swe`, `gpt`), which Devin runs
  // as the family's current release. Once Devin has listed that release
  // (`devin models list`: `swe-2-flash-medium`, "SWE-2 Flash Medium", with the
  // family's words as aliases), the row carries Devin's own name for it, so the
  // picker and a chat's chip read what Devin runs. The id and the `--model`
  // word stay the family's, so a saved chat keeps working.
  devinReleaseRowByCuratedId = devinFamilyReleaseRows();
  for (const [curatedId, release] of devinReleaseRowByCuratedId) {
    const curated = next.get(curatedId) ?? curatedById.get(curatedId);
    if (!curated || curated.displayName === release.displayName) continue;
    next.set(curatedId, { ...curated, displayName: release.displayName });
  }
  curatedAcpLiveRows = next;
  rebuildServedIndexes();
}

function devinFamilyReleaseRows(): Map<string, ModelDescriptor> {
  const out = new Map<string, ModelDescriptor>();
  const live = dynamicAcpByProvider.get("devin");
  if (!live?.size) return out;
  const families = MODEL_REGISTRY.filter((row) => row.providerRoute === "devin-acp");
  for (const release of live.values()) {
    const name = release.displayName?.trim();
    if (!name) continue;
    const words = new Set((release.aliases ?? []).map((alias) => alias.trim().toLowerCase()).filter(Boolean));
    if (!words.size) continue;
    for (const family of families) {
      if (out.has(family.id)) continue;
      if (words.has(family.providerModelId.trim().toLowerCase())) out.set(family.id, release);
    }
  }
  return out;
}

/** The row the registry serves for a curated descriptor: live efforts applied when an ACP session reported them. */
function servedRegistryRow(descriptor: ModelDescriptor): ModelDescriptor;
function servedRegistryRow(descriptor: ModelDescriptor | null | undefined): ModelDescriptor | undefined;
function servedRegistryRow(descriptor: ModelDescriptor | null | undefined): ModelDescriptor | undefined {
  if (!descriptor) return undefined;
  return curatedAcpLiveRows.get(descriptor.id) ?? descriptor;
}

/** The curated rows as served, in registry order. Scans read this, not `MODEL_REGISTRY`. */
function curatedRows(): readonly ModelDescriptor[] {
  return servedCuratedRows;
}

let registryGeneration = 0;

/**
 * Bumped whenever a lookup's answer can change: a manifest apply, a live ACP
 * overlay rebuild, or a dynamic OpenCode/Pi registry replacement.
 *
 * Caches of RESOLVED descriptors key on this instead of subscribing to each
 * mutator, so a new mutator cannot silently leave a cache stale — every one of
 * them already funnels through `rebuildServedIndexes` or a `replaceDynamic*`
 * call.
 */
export function modelRegistryGeneration(): number {
  return registryGeneration;
}

/** Rebuild the served lookups from `MODEL_REGISTRY` and the live overlay. */
function rebuildServedIndexes(): void {
  registryGeneration += 1;
  servedCuratedRows = MODEL_REGISTRY.map((row) => servedRegistryRow(row));
  byId = new Map<string, ModelDescriptor>();
  byShortId = new Map<string, ModelDescriptor | null>();
  byAlias = new Map<string, ModelDescriptor>();
  for (const m of servedCuratedRows) {
    byId.set(m.id, m);
    const existingShortId = byShortId.get(m.shortId);
    if (existingShortId) {
      byShortId.set(m.shortId, null);
    } else if (!byShortId.has(m.shortId)) {
      byShortId.set(m.shortId, m);
    }
    for (const alias of m.aliases ?? []) {
      const normalized = alias.trim().toLowerCase();
      if (normalized.length) byAlias.set(normalized, m);
    }
  }
}

function rebuildIndexes() {
  curatedById = new Map<string, ModelDescriptor>();
  bySdkModelId = new Map<string, ModelDescriptor>();
  for (const m of MODEL_REGISTRY) {
    curatedById.set(m.id, m);
    // Runtimes share wire ids (e.g. Claude and Antigravity both run `claude-opus-5-5`);
    // never let an unpriced ACP row overwrite a priced row in `bySdkModelId`.
    const existing = bySdkModelId.get(m.providerModelId);
    const hasPrice = m.inputPricePer1M != null && m.outputPricePer1M != null;
    const existingHasPrice = existing?.inputPricePer1M != null && existing?.outputPricePer1M != null;
    if (!existing || hasPrice || !existingHasPrice) {
      bySdkModelId.set(m.providerModelId, m);
    }
  }
  rebuildCuratedAcpLiveRows();
}

export function validateModelRegistry(models: ModelDescriptor[] = MODEL_REGISTRY): void {
  const ids = new Set<string>();
  const aliases = new Set<string>();

  for (const model of models) {
    if (!model.id.trim()) {
      throw new Error("Model registry contains an entry with an empty id.");
    }
    if (ids.has(model.id)) {
      throw new Error(`Model registry contains a duplicate id: ${model.id}`);
    }
    ids.add(model.id);

    if (!model.shortId.trim()) {
      throw new Error(`Model registry entry ${model.id} is missing a shortId.`);
    }

    for (const alias of model.aliases ?? []) {
      const normalizedAlias = alias.trim().toLowerCase();
      if (!normalizedAlias) continue;
      if (aliases.has(normalizedAlias)) {
        throw new Error(`Model registry contains a duplicate alias: ${normalizedAlias}`);
      }
      aliases.add(normalizedAlias);
    }
  }
}

validateModelRegistry();
rebuildIndexes();

// ---------------------------------------------------------------------------
// Model manifest overlay (see modelManifest.ts)
//
// The manifest adds and patches rows in MODEL_REGISTRY in place, so every
// lookup, picker, and default sees one registry. Each apply first reverts the
// previous overlay, which keeps re-applying idempotent and lets a later
// manifest drop a model an earlier one added.
// ---------------------------------------------------------------------------

type ManifestFieldUndo = { had: boolean; value: unknown };
type ManifestPatchUndo = {
  descriptor: ModelDescriptor;
  previous: Partial<Record<ModelManifestPatchableField, ManifestFieldUndo>>;
};

export type ModelManifestApplyResult = {
  applied: boolean;
  added: string[];
  patched: string[];
  skipped: string[];
  errors: string[];
};

let manifestPatchUndo: ManifestPatchUndo[] = [];
let manifestAddedIds = new Set<string>();
let activeManifest: ModelManifest | null = null;
let activeManifestAdeVersion: string | null = null;
let activeAppDefaults: string[] = [];
let activeProviderDefaults = new Map<ModelProviderGroup, string[]>();
let activeFreeDefaults: string[] = [];
const manifestListeners = new Set<() => void>();

function cloneManifestValue<T>(value: T): T {
  return value !== null && typeof value === "object" ? JSON.parse(JSON.stringify(value)) as T : value;
}

function revertModelManifestOverlay(): void {
  for (const undo of [...manifestPatchUndo].reverse()) {
    const target = undo.descriptor as Record<string, unknown>;
    for (const [key, prior] of Object.entries(undo.previous) as Array<[string, ManifestFieldUndo]>) {
      if (prior.had) target[key] = prior.value;
      else delete target[key];
    }
  }
  manifestPatchUndo = [];
  if (manifestAddedIds.size) {
    for (let index = MODEL_REGISTRY.length - 1; index >= 0; index -= 1) {
      if (manifestAddedIds.has(MODEL_REGISTRY[index]!.id)) MODEL_REGISTRY.splice(index, 1);
    }
  }
  manifestAddedIds = new Set();
}

function insertManifestModel(descriptor: ModelDescriptor, after: string | undefined): void {
  const anchor = after ? MODEL_REGISTRY.findIndex((entry) => entry.id === after) : -1;
  if (anchor >= 0) {
    MODEL_REGISTRY.splice(anchor + 1, 0, descriptor);
    return;
  }
  // No anchor: keep the provider's rows together by landing after its last row.
  let lastOfFamily = -1;
  MODEL_REGISTRY.forEach((entry, index) => {
    if (entry.family === descriptor.family && entry.isCliWrapped === descriptor.isCliWrapped) lastOfFamily = index;
  });
  if (lastOfFamily >= 0) MODEL_REGISTRY.splice(lastOfFamily + 1, 0, descriptor);
  else MODEL_REGISTRY.push(descriptor);
}

function gatedDefaultIds(list: ModelManifestDefault[] | undefined, adeVersion: string | null): string[] {
  return (list ?? []).filter((entry) => modelManifestGateAllows(entry, adeVersion)).map((entry) => entry.model);
}

function applyManifestOverlay(manifest: ModelManifest, adeVersion: string | null): ModelManifestApplyResult {
  const result: ModelManifestApplyResult = { applied: false, added: [], patched: [], skipped: [], errors: [] };
  for (const entry of manifest.models) {
    if (!modelManifestGateAllows(entry, adeVersion)) {
      result.skipped.push(entry.id);
      continue;
    }
    const existing = MODEL_REGISTRY.find((descriptor) => descriptor.id === entry.id);
    if (existing) {
      // Re-routing a model the build ships would let an unsigned file change
      // which binary runs it; only rows the manifest itself adds carry routing.
      const rerouted = MODEL_MANIFEST_ROUTING_FIELDS.filter((key) =>
        key in entry.fields && !manifestAddedIds.has(entry.id)
        && JSON.stringify(entry.fields[key]) !== JSON.stringify((existing as Record<string, unknown>)[key]));
      if (rerouted.length) {
        throw new Error(`${entry.id}: a manifest cannot change ${rerouted.join(", ")} of a built-in model`);
      }
      const target = existing as Record<string, unknown>;
      const previous: ManifestPatchUndo["previous"] = {};
      for (const [key, value] of Object.entries(entry.fields) as Array<[ModelManifestPatchableField, unknown]>) {
        previous[key] = { had: Object.prototype.hasOwnProperty.call(target, key), value: target[key] };
        target[key] = cloneManifestValue(value);
      }
      manifestPatchUndo.push({ descriptor: existing, previous });
      result.patched.push(entry.id);
      continue;
    }
    const missing = missingFieldsForNewModel(entry.fields);
    if (missing.length) {
      // Fail the whole manifest: committing the rest would cache a partial
      // directory instead of keeping the last good one.
      throw new Error(`${entry.id}: a new model needs ${missing.join(", ")}`);
    }
    // Provider resolution keys off isCliWrapped, not the route, so both must
    // agree with the route or the model would launch through another runtime.
    const route = entry.fields.providerRoute ?? "";
    const expectedCli = MODEL_MANIFEST_ROUTE_CLI[route];
    const expectedWrapped = !MODEL_MANIFEST_SDK_ROUTES.has(route);
    if (entry.fields.isCliWrapped !== expectedWrapped || entry.fields.cliCommand !== expectedCli) {
      throw new Error(
        `${entry.id}: route ${route} needs isCliWrapped: ${expectedWrapped} and cliCommand: ${expectedCli}`,
      );
    }
    insertManifestModel({ id: entry.id, ...cloneManifestValue(entry.fields) } as ModelDescriptor, entry.after);
    manifestAddedIds.add(entry.id);
    result.added.push(entry.id);
  }
  validateModelRegistry();
  result.applied = true;
  return result;
}

/**
 * Overlay a model manifest onto the registry. Replaces any previously applied
 * manifest. If the overlay would corrupt the registry (a duplicate id or
 * alias), nothing from the new manifest sticks and the previous one is
 * restored.
 */
export function applyModelManifest(
  manifest: ModelManifest,
  options?: { adeVersion?: string | null },
): ModelManifestApplyResult {
  const adeVersion = options?.adeVersion?.trim() || null;
  const previous = activeManifest;
  const previousVersion = activeManifestAdeVersion;
  revertModelManifestOverlay();
  let result: ModelManifestApplyResult;
  try {
    result = applyManifestOverlay(manifest, adeVersion);
  } catch (error) {
    revertModelManifestOverlay();
    const message = error instanceof Error ? error.message : String(error);
    if (previous && previous !== manifest) {
      try {
        applyManifestOverlay(previous, previousVersion);
      } catch {
        revertModelManifestOverlay();
      }
    }
    rebuildIndexes();
    return { applied: false, added: [], patched: [], skipped: [], errors: [message] };
  }
  activeManifest = manifest;
  activeManifestAdeVersion = adeVersion;
  activeAppDefaults = gatedDefaultIds(manifest.defaults?.app, adeVersion);
  activeFreeDefaults = gatedDefaultIds(manifest.defaults?.free, adeVersion);
  activeProviderDefaults = new Map();
  for (const [provider, list] of Object.entries(manifest.defaults?.providers ?? {})) {
    if (!isModelProviderGroup(provider)) continue;
    const ids = gatedDefaultIds(list, adeVersion);
    if (ids.length) activeProviderDefaults.set(provider, ids);
  }
  rebuildIndexes();
  for (const listener of manifestListeners) {
    try {
      listener();
    } catch {
      // A listener failing must not undo a good manifest.
    }
  }
  return result;
}

/** The manifest currently overlaid on the registry, with the version it was gated for. */
export function getActiveModelManifest(): { manifest: ModelManifest; adeVersion: string | null } | null {
  return activeManifest ? { manifest: activeManifest, adeVersion: activeManifestAdeVersion } : null;
}

/**
 * Adopt the manifest a host sent with its model catalog, if it is newer than
 * the one already applied. Clients (renderer) talk to hosts that may be a
 * few minutes apart on the same GitHub file; newest wins so a picker never
 * steps backwards.
 */
export function adoptHostModelManifest(
  snapshot: { manifest: unknown; adeVersion: string | null } | null | undefined,
): boolean {
  if (!snapshot) return false;
  const parsed = parseModelManifest(snapshot.manifest);
  if (!parsed.ok) return false;
  const active = activeManifest;
  const activeAt = modelManifestUpdatedAtMs(active);
  const incomingAt = modelManifestUpdatedAtMs(parsed.manifest);
  // A different host version (a host switch) takes that host's directory as
  // is, even if older: the models must be the ones that host can run. For the
  // same host, newest wins so a picker never steps backwards.
  const hostChanged = active != null && activeManifestAdeVersion !== (snapshot.adeVersion?.trim() || null);
  if (active && !hostChanged && activeAt >= incomingAt) return false;
  return applyModelManifest(parsed.manifest, { adeVersion: snapshot.adeVersion }).applied;
}

/** Subscribe to manifest applies (catalog caches use this to invalidate). */
export function onModelManifestApplied(listener: () => void): () => void {
  manifestListeners.add(listener);
  return () => {
    manifestListeners.delete(listener);
  };
}

const parsedBundledModelManifest = parseModelManifest(bundledModelManifestJson);
if (!parsedBundledModelManifest.ok) {
  throw new Error(`Bundled model-manifest.json is invalid: ${parsedBundledModelManifest.errors.join("; ")}`);
}
/** The manifest this build shipped with. Always the floor under a fetched one. */
export const BUNDLED_MODEL_MANIFEST: ModelManifest = parsedBundledModelManifest.manifest;
{
  const bundledResult = applyModelManifest(BUNDLED_MODEL_MANIFEST);
  if (!bundledResult.applied || bundledResult.errors.length) {
    throw new Error(`Bundled model-manifest.json failed to apply: ${bundledResult.errors.join("; ")}`);
  }
}

export function isLocalProviderFamily(value: string): value is LocalProviderFamily {
  return value === "ollama" || value === "lmstudio";
}

/** First path segment of `provider/modelId` when it is a known local provider. */
export function parseLocalProviderFromModelId(modelId: string): LocalProviderFamily | null {
  const provider = String(modelId ?? "").trim().split("/", 1)[0]?.toLowerCase() ?? "";
  return isLocalProviderFamily(provider) ? provider : null;
}

/** Model name segment after `provider/` for local refs; empty string if missing. */
export function getLocalModelIdTail(modelId: string, provider: LocalProviderFamily): string {
  return String(modelId ?? "").trim().slice(provider.length + 1).trim();
}

/**
 * Descriptor for OpenCode permission/runtime decisions when the registry has no row yet.
 * `getModelById` returns undefined for refs such as `ollama/auto`; this still returns a
 * guarded local descriptor so the UI matches main-process harness behavior.
 */
export function getModelDescriptorForPermissionMode(modelId: string): ModelDescriptor | undefined {
  const resolved = getModelById(modelId);
  if (resolved) return resolved;
  const provider = parseLocalProviderFromModelId(modelId);
  if (!provider) return undefined;
  const tail = getLocalModelIdTail(modelId, provider);
  if (!tail.length || tail === "auto") {
    return createDynamicLocalModelDescriptor(provider, "auto", { harnessProfile: "guarded" });
  }
  return createDynamicLocalModelDescriptor(provider, tail);
}

function parseDynamicLocalModelRef(modelRef: string): { provider: LocalProviderFamily; modelId: string } | null {
  const normalized = modelRef.trim();
  if (!normalized.length) return null;
  const separatorIndex = normalized.indexOf("/");
  if (separatorIndex <= 0) return null;
  const provider = normalized.slice(0, separatorIndex).trim().toLowerCase();
  if (!isLocalProviderFamily(provider)) return null;
  const modelId = normalized.slice(separatorIndex + 1).trim();
  if (!modelId.length || modelId === "auto") return null;
  return { provider, modelId };
}

function toDynamicLocalDisplayName(provider: LocalProviderFamily, modelId: string): string {
  return `${modelId} (${LOCAL_PROVIDER_LABELS[provider]})`;
}

export function createDynamicLocalModelDescriptor(
  provider: LocalProviderFamily,
  modelId: string,
  options?: DynamicLocalModelDescriptorOptions,
): ModelDescriptor {
  const normalizedModelId = modelId.trim();
  const displayName = options?.displayName?.trim() || toDynamicLocalDisplayName(provider, normalizedModelId);
  const capabilities: ModelCapabilities = {
    ...BASIC_CAPS,
    ...(options?.capabilities ?? {}),
  };
  const aliases = [
    `${provider}:${normalizedModelId}`,
    ...(options?.aliases ?? []),
  ].filter((value, index, list) => {
    const normalized = value.trim();
    return normalized.length > 0 && list.findIndex((entry) => entry.trim().toLowerCase() === normalized.toLowerCase()) === index;
  });
  return {
    id: `${provider}/${normalizedModelId}`,
    shortId: normalizedModelId,
    displayName,
    family: provider,
    authTypes: ["local"],
    contextWindow: options?.contextWindow ?? 128_000,
    maxOutputTokens: options?.maxOutputTokens ?? 8_192,
    capabilities,
    color: LOCAL_PROVIDER_MODEL_COLORS[provider],
    providerRoute: "openai-compatible",
    providerModelId: normalizedModelId,
    ...(options?.reasoningTiers?.length ? { reasoningTiers: [...options.reasoningTiers] } : {}),
    aliases,
    isCliWrapped: false,
    harnessProfile: options?.harnessProfile ?? "guarded",
    ...(options?.discoverySource ? { discoverySource: options.discoverySource } : {}),
  };
}

export type DynamicPiModelDescriptorOptions = {
  displayName?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  capabilities?: Partial<ModelCapabilities>;
  reasoningTiers?: string[];
  defaultReasoningEffort?: string;
  aliases?: string[];
  color?: string;
  authTypes?: AuthType[];
  profileId?: string;
  /** Pi's catalog price, USD per million tokens (pi-ai `ModelCost`). */
  inputPricePer1M?: number;
  outputPricePer1M?: number;
};

/** Stable ADE id for a Pi-backed model: `pi/<profile>/<provider>/<encoded-model>`. */
export function encodePiRegistryId(profileId: string, providerId: string, modelId: string): string {
  const provider = providerId.trim();
  const model = modelId.trim();
  if (!provider) throw new Error("Pi provider id is required");
  if (provider.includes("/")) throw new Error("Pi provider id cannot contain '/'");
  if (!model) throw new Error("Pi model id is required");
  return `pi/${encodeURIComponent(profileId.trim() || "default")}/${provider}/${encodeURIComponent(model)}`;
}

export function decodePiRegistryId(id: string): { profileId: string; providerId: string; modelId: string } | null {
  const trimmed = id.trim();
  if (!trimmed.toLowerCase().startsWith("pi/")) return null;
  const parts = trimmed.slice(3).split("/");
  if (parts.length < 3) return null;
  const providerId = parts[1]?.trim() ?? "";
  const encodedModel = parts.slice(2).join("/");
  if (!providerId || !encodedModel) return null;
  try {
    const profileId = decodeURIComponent(parts[0] ?? "").trim();
    const modelId = decodeURIComponent(encodedModel).trim();
    return profileId && modelId ? { profileId, providerId, modelId } : null;
  } catch {
    return null;
  }
}

/** Human-readable label for the provider inside a Pi profile. */
export function formatPiProviderLabel(providerId: string): string {
  const normalized = providerId.trim().toLowerCase();
  const known: Record<string, string> = {
    anthropic: "Anthropic",
    openai: "OpenAI",
    "openai-codex": "OpenAI Codex",
    google: "Google",
    "google-gemini-cli": "Google Gemini CLI",
    "google-antigravity": "Google Antigravity",
    mistral: "Mistral",
    deepseek: "DeepSeek",
    xai: "xAI",
    groq: "Groq",
    together: "Together",
    openrouter: "OpenRouter",
    ollama: "Ollama",
    lmstudio: "LM Studio",
    "github-copilot": "GitHub Copilot",
  };
  if (known[normalized]) return known[normalized];
  return normalized
    .split(/[-_]+/u)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ") || providerId.trim();
}

function piFamilyForProvider(providerId: string): ProviderFamily {
  const known: Record<string, ProviderFamily> = {
    anthropic: "anthropic",
    openai: "openai",
    "openai-codex": "openai",
    google: "google",
    "google-gemini-cli": "google",
    "google-antigravity": "google",
    "google-vertex": "google",
    mistral: "mistral",
    deepseek: "deepseek",
    xai: "xai",
    groq: "groq",
    together: "together",
    openrouter: "openrouter",
    ollama: "ollama",
    lmstudio: "lmstudio",
    factory: "factory",
  };
  return known[providerId.trim().toLowerCase()] ?? "opencode";
}

export function createDynamicPiModelDescriptor(
  providerId: string,
  modelId: string,
  options?: DynamicPiModelDescriptorOptions,
): ModelDescriptor {
  const provider = providerId.trim();
  const model = modelId.trim();
  const profileId = options?.profileId?.trim() || "default";
  const aliases = options?.aliases?.map((alias) => alias.trim()).filter(Boolean) ?? [];
  return {
    id: encodePiRegistryId(profileId, provider, model),
    shortId: model,
    displayName: options?.displayName?.trim() || formatOpenCodeDisplayName(model),
    family: piFamilyForProvider(provider),
    authTypes: options?.authTypes?.length ? [...options.authTypes] : ["oauth", "api-key"],
    contextWindow: options?.contextWindow ?? 200_000,
    maxOutputTokens: options?.maxOutputTokens ?? 32_000,
    capabilities: {
      tools: options?.capabilities?.tools ?? true,
      vision: options?.capabilities?.vision ?? false,
      reasoning: options?.capabilities?.reasoning ?? true,
      streaming: options?.capabilities?.streaming ?? true,
    },
    color: options?.color ?? DYNAMIC_MODEL_COLORS.pi,
    providerRoute: "pi-sdk",
    providerModelId: `${provider}/${model}`,
    piProfileId: profileId,
    piProviderId: provider,
    piModelId: model,
    ...(options?.reasoningTiers?.length ? { reasoningTiers: [...options.reasoningTiers] } : {}),
    ...(options?.defaultReasoningEffort ? { defaultReasoningEffort: options.defaultReasoningEffort } : {}),
    ...(aliases.length ? { aliases } : {}),
    ...(options?.inputPricePer1M != null ? { inputPricePer1M: options.inputPricePer1M } : {}),
    ...(options?.outputPricePer1M != null ? { outputPricePer1M: options.outputPricePer1M } : {}),
    isCliWrapped: false,
  };
}

export function replaceDynamicPiModelDescriptors(descriptors: ModelDescriptor[]): void {
  registryGeneration += 1;
  dynamicPiById = new Map<string, ModelDescriptor>();
  dynamicPiByAlias = new Map<string, ModelDescriptor>();
  for (const descriptor of descriptors) {
    if (descriptor.providerRoute !== "pi-sdk" || byId.has(descriptor.id)) continue;
    dynamicPiById.set(descriptor.id, descriptor);
    for (const alias of descriptor.aliases ?? []) {
      const normalized = alias.trim().toLowerCase();
      if (normalized) dynamicPiByAlias.set(normalized, descriptor);
    }
  }
}

export function getDynamicPiModelDescriptors(): ModelDescriptor[] {
  return [...dynamicPiById.values()];
}

export type DynamicOpenCodeModelDescriptorOptions = {
  displayName?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  capabilities?: Partial<ModelCapabilities>;
  reasoningTiers?: string[];
  defaultReasoningEffort?: string;
  serviceTiers?: string[];
  aliases?: string[];
  color?: string;
  harnessProfile?: LocalModelHarnessProfile;
  /** When set with openCodeModelId, registry id is derived so model ids may contain `/`. */
  openCodeProviderId?: string;
  openCodeModelId?: string;
  /**
   * The tier options are what OpenCode reported for this model, so ADE's
   * canonical metadata must not add to them. Set by the provider inventory.
   */
  reportedTiers?: boolean;
};

/** Stable ADE id for an OpenCode-backed model: `opencode/<providerId>/<encodeURIComponent(modelId)>`. */
export function encodeOpenCodeRegistryId(openCodeProviderId: string, openCodeModelId: string): string {
  const p = openCodeProviderId.trim();
  const m = openCodeModelId.trim();
  return `opencode/${p}/${encodeURIComponent(m)}`;
}

/**
 * The registry id of the picker row for an OpenCode provider and model, after
 * the Anthropic alias normalization that the row gets. A served model reported
 * under this id compares equal to the requested row.
 */
export function openCodeRegistryIdFor(openCodeProviderId: string, openCodeModelId: string): string {
  const providerId = openCodeProviderId.trim();
  const modelId = openCodeModelId.trim();
  const canonical = providerId.toLowerCase() === "anthropic" ? normalizeAnthropicRuntimeAlias(modelId) : null;
  return encodeOpenCodeRegistryId(providerId, canonical?.modelId ?? modelId);
}

export function decodeOpenCodeRegistryId(id: string): { openCodeProviderId: string; openCodeModelId: string } | null {
  const trimmed = id.trim();
  const prefix = "opencode/";
  if (!trimmed.toLowerCase().startsWith(prefix)) return null;
  const rest = trimmed.slice(prefix.length);
  const slash = rest.indexOf("/");
  if (slash <= 0 || slash >= rest.length - 1) return null;
  const providerId = rest.slice(0, slash);
  const encodedModel = rest.slice(slash + 1);
  try {
    const modelId = decodeURIComponent(encodedModel);
    if (!providerId.trim().length || !modelId.trim().length) return null;
    return { openCodeProviderId: providerId, openCodeModelId: modelId };
  } catch {
    return null;
  }
}

export function normalizeAnthropicRuntimeAlias(modelId: string): {
  modelId: string;
  displayName: string;
  contextWindow: number;
  maxOutputTokens: number;
  capabilities: ModelCapabilities;
  reasoningTiers?: string[];
  defaultReasoningEffort?: string;
  serviceTiers?: string[];
  wasAlias: boolean;
} | null {
  const normalized = modelId.trim().toLowerCase();
  if (!normalized.length) return null;
  if (normalized === "claude-fable-5-2") {
    return {
      modelId: "claude-fable-5-2",
      displayName: "Claude Fable 5.2",
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
      capabilities: ALL_CAPS,
      reasoningTiers: ["low", "medium", "high", "xhigh", "max", "ultracode"],
      defaultReasoningEffort: "medium",
      serviceTiers: ["fast"],
      wasAlias: false,
    };
  }
  if (
    normalized === "claude-fable-5-1"
    || normalized === "fable"
    || normalized === "fable-5.1"
    || normalized === "fable-5-1"
    || normalized === "fable-5"
    || normalized === "fable-5.0"
    || normalized === "claude-fable-5"
  ) {
    return {
      modelId: "claude-fable-5-1",
      displayName: "Claude Fable 5.1",
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
      capabilities: ALL_CAPS,
      reasoningTiers: ["low", "medium", "high", "xhigh", "max", "ultracode"],
      defaultReasoningEffort: "high",
      serviceTiers: ["fast"],
      wasAlias: normalized !== "claude-fable-5-1",
    };
  }
  if (
    normalized === "claude-sonnet-5-5"
    || normalized === "sonnet-5.5"
    || normalized === "sonnet-5-5"
    || normalized === "sonnet"
  ) {
    return {
      modelId: "claude-sonnet-5-5",
      displayName: "Claude Sonnet 5.5",
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
      capabilities: ALL_CAPS,
      reasoningTiers: ["low", "medium", "high", "xhigh", "max"],
      defaultReasoningEffort: "high",
      wasAlias: normalized !== "claude-sonnet-5-5",
    };
  }
  if (
    normalized === "claude-sonnet-5"
    || normalized === "claude-sonnet-4-6"
    || normalized === "sonnet-4-6"
  ) {
    return {
      modelId: "claude-sonnet-5",
      displayName: "Claude Sonnet 5",
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
      capabilities: ALL_CAPS,
      reasoningTiers: ["low", "medium", "high", "max"],
      wasAlias: normalized !== "claude-sonnet-5",
    };
  }
  // Explicit 5.5 ids only: a harness's own `haiku` or Haiku 4.5 row keeps the
  // model that harness actually serves.
  if (
    normalized === "claude-haiku-5-5"
    || normalized === "haiku-5.5"
    || normalized === "haiku-5-5"
  ) {
    return {
      modelId: "claude-haiku-5-5",
      displayName: "Claude Haiku 5.5",
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
      capabilities: ALL_CAPS,
      reasoningTiers: ["low", "medium", "high", "xhigh", "max"],
      defaultReasoningEffort: "medium",
      wasAlias: normalized !== "claude-haiku-5-5",
    };
  }
  if (
    normalized === "claude-opus-5-5"
    || normalized === "opus-5.5"
    || normalized === "opus-5-5"
    || normalized === "opus"
  ) {
    return {
      modelId: "claude-opus-5-5",
      displayName: "Claude Opus 5.5",
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
      capabilities: ALL_CAPS,
      reasoningTiers: ["low", "medium", "high", "xhigh", "max"],
      defaultReasoningEffort: "medium",
      serviceTiers: ["fast"],
      wasAlias: normalized !== "claude-opus-5-5",
    };
  }
  if (
    normalized === "claude-opus-5"
    || normalized === "opus-5"
    || normalized === "opus-5.0"
    || normalized === "opus-5-0"
    || normalized === "claude-opus-4-8"
    || normalized === "anthropic/claude-opus-4-8"
    || normalized === "opus-4.8"
    || normalized === "opus-4-8"
    || normalized === "opus-4.8-1m"
    || normalized === "opus-4.8[1m]"
    || normalized === "opus-4-8-1m"
    || normalized === "claude-opus-4-8-1m"
    || normalized === "claude-opus-4-8[1m]"
    || normalized === "anthropic/claude-opus-4-8-1m"
    || normalized === "claude-opus-4-7"
    || normalized === "opus-4-7"
    || normalized === "opus-4.7"
    || normalized === "claude-opus-4-6"
    || normalized === "claude-opus-4-6-fast"
    || normalized === "opus-4-6"
    || normalized === "opus-4.6"
    || normalized === "opus[1m]"
    || normalized === "opus-1m"
    || normalized === "opus-4-6-1m"
    || normalized === "claude-opus-4-7[1m]"
    || normalized === "claude-opus-4-7-1m"
    || normalized === "claude-opus-4-6[1m]"
    || normalized === "claude-opus-4-6-1m"
  ) {
    return {
      modelId: "claude-opus-5",
      displayName: "Claude Opus 5",
      contextWindow: 1_000_000,
      maxOutputTokens: 128_000,
      capabilities: ALL_CAPS,
      reasoningTiers: ["low", "medium", "high", "xhigh", "max"],
      defaultReasoningEffort: "high",
      serviceTiers: ["fast"],
      wasAlias: normalized !== "claude-opus-5",
    };
  }
  return null;
}

function formatOpenCodeDisplayName(modelId: string): string {
  const words: string[] = [];
  for (const segment of modelId.split(/[-_/]+/g).filter(Boolean)) {
    const previous = words[words.length - 1];
    // A version's parts join with dots: `claude-haiku-4-5` is "Claude Haiku
    // 4.5", not "4 5". Short numbers only; a date stamp stays its own word.
    if (previous !== undefined && /^\d{1,2}$/.test(segment) && /\d$/.test(previous)) {
      words[words.length - 1] = `${previous}.${segment}`;
      continue;
    }
    words.push(segment.charAt(0).toUpperCase() + segment.slice(1));
  }
  return words.join(" ");
}

/** Model-line words Devin writes in capitals. */
const DEVIN_UPPERCASE_WORDS: ReadonlySet<string> = new Set(["swe", "gpt", "glm", "oss"]);

/**
 * A Devin model's name from its id, written the way Devin names its models
 * (its ACP `model` options, Devin 3000.15.14): `swe-2-flash-medium` is
 * "SWE-2 Flash Medium", `swe-1-6-slow` "SWE-1.6 Slow", `claude-fable-5-2-medium`
 * "Claude Fable 5.2 Medium". Only for an id with no name of its own: a
 * restored chat or a status that lists ids before any live list named them.
 * The generic tidy gave "Swe 2 Flash Medium", which is not Devin's name.
 */
function formatDevinModelDisplayName(modelId: string): string {
  const words: string[] = [];
  for (const segment of modelId.split(/[-_/\s]+/g).filter(Boolean)) {
    const previous = words[words.length - 1];
    // Short numbers only: a date stamp (`20260101`) is a word of its own.
    if (/^\d{1,2}$/.test(segment) && previous !== undefined) {
      // A version's parts join with dots (`1-6` is 1.6), and a capitalised
      // line name takes its version with a hyphen (`swe-2` is SWE-2).
      if (/\d$/.test(previous)) {
        words[words.length - 1] = `${previous}.${segment}`;
        continue;
      }
      if (DEVIN_UPPERCASE_WORDS.has(previous.toLowerCase())) {
        words[words.length - 1] = `${previous}-${segment}`;
        continue;
      }
    }
    const lower = segment.toLowerCase();
    words.push(DEVIN_UPPERCASE_WORDS.has(lower) ? lower.toUpperCase() : segment.charAt(0).toUpperCase() + segment.slice(1));
  }
  return words.join(" ") || modelId;
}

export function parseDynamicOpenCodeModelRef(modelId: string): { modelId: string } | null {
  if (decodeOpenCodeRegistryId(modelId)) return null;
  const trimmed = modelId.trim();
  const lower = trimmed.toLowerCase();
  if (!lower.startsWith("opencode/")) return null;
  const raw = trimmed.slice("opencode/".length).trim();
  if (!raw.length) return null;
  return { modelId: raw };
}

/** Map an OpenCode upstream provider ID to the ADE ProviderFamily for correct grouping and display. */
const OPENCODE_PROVIDER_FAMILY_MAP: Record<string, ProviderFamily> = {
  anthropic: "anthropic",
  openai: "openai",
  google: "google",
  mistral: "mistral",
  deepseek: "deepseek",
  xai: "xai",
  openrouter: "openrouter",
  ollama: "ollama",
  lmstudio: "lmstudio",
  groq: "groq",
  together: "together",
};

const LOCAL_OPENCODE_PROVIDERS = new Set(["ollama", "lmstudio"]);

export function createDynamicOpenCodeModelDescriptor(
  modelId: string,
  options?: DynamicOpenCodeModelDescriptorOptions,
): ModelDescriptor {
  const opPid = options?.openCodeProviderId?.trim();
  const rawOpMid = options?.openCodeModelId?.trim();
  const anthropicRuntime = opPid?.toLowerCase() === "anthropic" && rawOpMid
    ? normalizeAnthropicRuntimeAlias(rawOpMid)
    : null;
  const opMid = anthropicRuntime?.modelId ?? rawOpMid;
  const normalizedModelId = modelId.trim();
  const usesPairedIds = Boolean(opPid && opMid);
  const id = usesPairedIds ? openCodeRegistryIdFor(opPid!, rawOpMid!) : `opencode/${normalizedModelId}`;
  const shortId = usesPairedIds ? opMid! : normalizedModelId;
  const providerModelId = usesPairedIds ? `${opPid}/${opMid}` : normalizedModelId;
  const displayName =
    (anthropicRuntime?.wasAlias ? anthropicRuntime.displayName : undefined)
    || options?.displayName?.trim()
    || anthropicRuntime?.displayName
    || (usesPairedIds ? formatOpenCodeDisplayName(opMid!) : formatOpenCodeDisplayName(normalizedModelId));
  const canonicalCapabilities = anthropicRuntime && (anthropicRuntime.wasAlias || !options?.capabilities)
    ? anthropicRuntime.capabilities
    : undefined;
  const capabilities: ModelCapabilities = {
    tools: canonicalCapabilities?.tools ?? options?.capabilities?.tools ?? true,
    vision: canonicalCapabilities?.vision ?? options?.capabilities?.vision ?? false,
    reasoning: canonicalCapabilities?.reasoning ?? options?.capabilities?.reasoning ?? true,
    streaming: canonicalCapabilities?.streaming ?? options?.capabilities?.streaming ?? true,
  };
  // A tier OpenCode never listed becomes a `variant` that OpenCode ignores. So
  // an inventory row advertises only the reported tiers. Without an inventory
  // (a saved id decoded before the first probe), the canonical effort ladder
  // is the best guess: OpenCode builds those variants from the same models.dev
  // effort list. Fast is never guessed, because OpenCode runs it through a
  // sibling model that only an inventory names.
  const canonicalTiers = options?.reportedTiers ? null : anthropicRuntime;
  const reasoningTiers = canonicalTiers && (canonicalTiers.wasAlias || !options?.reasoningTiers?.length)
    ? canonicalTiers.reasoningTiers
    : options?.reasoningTiers;
  const serviceTiers = options?.serviceTiers;
  const defaultReasoningEffort = options?.defaultReasoningEffort ?? anthropicRuntime?.defaultReasoningEffort;
  const aliases = options?.aliases?.map((alias) => alias.trim()).filter(Boolean) ?? [];
  const family: ProviderFamily = (opPid && OPENCODE_PROVIDER_FAMILY_MAP[opPid]) || "opencode";
  const isLocal = opPid ? LOCAL_OPENCODE_PROVIDERS.has(opPid) : false;
  const authTypes: AuthType[] = isLocal ? ["local"] : opPid === "openrouter" ? ["openrouter"] : ["api-key"];
  const color = options?.color
    ?? (opPid && OPENCODE_PROVIDER_MODEL_COLORS[opPid])
    ?? DYNAMIC_MODEL_COLORS.openCodeFallback;
  return {
    id,
    shortId,
    displayName,
    family,
    authTypes,
    contextWindow: options?.contextWindow ?? anthropicRuntime?.contextWindow ?? 200_000,
    maxOutputTokens: options?.maxOutputTokens ?? anthropicRuntime?.maxOutputTokens ?? 32_000,
    capabilities,
    color,
    providerRoute: "opencode",
    providerModelId,
    ...(usesPairedIds ? { openCodeProviderId: opPid, openCodeModelId: opMid } : {}),
    ...(reasoningTiers?.length ? { reasoningTiers: [...reasoningTiers] } : {}),
    ...(defaultReasoningEffort && reasoningTiers?.includes(defaultReasoningEffort) ? { defaultReasoningEffort } : {}),
    ...(serviceTiers?.length ? { serviceTiers: [...serviceTiers] } : {}),
    ...(aliases.length ? { aliases } : {}),
    ...(isLocal || options?.harnessProfile ? { harnessProfile: options?.harnessProfile ?? "guarded" } : {}),
    isCliWrapped: false,
  };
}

function isDynamicOpenCodeDescriptor(descriptor: ModelDescriptor): boolean {
  return (descriptor.openCodeProviderId != null || descriptor.providerRoute === "opencode") && !byId.has(descriptor.id);
}

export function replaceDynamicOpenCodeModelDescriptors(descriptors: ModelDescriptor[]): void {
  registryGeneration += 1;
  dynamicOpenCodeById = new Map<string, ModelDescriptor>();
  dynamicOpenCodeByAlias = new Map<string, ModelDescriptor>();

  for (const descriptor of descriptors) {
    if (!isDynamicOpenCodeDescriptor(descriptor)) continue;
    dynamicOpenCodeById.set(descriptor.id, descriptor);
    for (const alias of descriptor.aliases ?? []) {
      const normalized = alias.trim().toLowerCase();
      if (normalized.length) dynamicOpenCodeByAlias.set(normalized, descriptor);
    }
  }
}

export function getDynamicOpenCodeModelDescriptors(): ModelDescriptor[] {
  return [...dynamicOpenCodeById.values()];
}

// ---------------------------------------------------------------------------
// ACP providers: live-discovered models
// ---------------------------------------------------------------------------

/** Provider groups whose models can arrive from a live ACP session. */
export type AcpModelProviderGroup = "qwen" | "kimi" | "grok" | "devin" | "antigravity";

const ACP_MODEL_PROVIDER_GROUPS = ["qwen", "kimi", "grok", "devin", "antigravity"] as const;

/**
 * Provider groups whose catalog is curated rows plus a live list the runtime
 * reports: the ACP providers, and Muse (MSP `model/list`). They share one
 * contract: a curated row wins over a live report of the same model, and the
 * live list is capped. Muse is not an ACP provider; only the catalog rules are
 * shared, so it is kept out of {@link AcpModelProviderGroup}.
 */
export type LiveModelProviderGroup = AcpModelProviderGroup | "muse" | "copilot";

/** True for a provider group whose live list the runtime reports (see {@link LiveModelProviderGroup}). */
export function isLiveModelProviderGroup(value: string | null | undefined): value is LiveModelProviderGroup {
  return value === "muse" || value === "copilot" || isAcpModelProviderGroup(value);
}

/** Family, route prefix, and brand color for each live-catalog provider group. */
const ACP_GROUP_METADATA: Record<
  LiveModelProviderGroup,
  { family: ProviderFamily; providerRoute: string; cliCommand: string; color: string; previewTier: boolean }
> = {
  muse: { family: "muse", providerRoute: "muse-cli", cliCommand: "muse", color: DYNAMIC_MODEL_COLORS.muse, previewTier: false },
  copilot: { family: "github-copilot", providerRoute: "copilot-sdk", cliCommand: "copilot", color: "#8250df", previewTier: false },
  qwen: { family: "qwen", providerRoute: "qwen-acp", cliCommand: "qwen", color: ACP_PROVIDER_MODEL_COLORS.qwen, previewTier: false },
  kimi: { family: "moonshot", providerRoute: "kimi-acp", cliCommand: "kimi", color: ACP_PROVIDER_MODEL_COLORS.kimi, previewTier: false },
  grok: { family: "xai", providerRoute: "grok-acp", cliCommand: "grok", color: ACP_PROVIDER_MODEL_COLORS.grok, previewTier: false },
  devin: {
    family: "devin",
    providerRoute: "devin-acp",
    cliCommand: "devin",
    color: "#2563EB",
    previewTier: true,
  },
  // Antigravity's curated rows are the offline and DAEX Cloud fallback until
  // live ACP discovery reports the account's catalog. Its own family keeps the
  // ids (`antigravity/<id>`) apart from the Gemini rows OpenCode and Cursor
  // carry under `google`.
  antigravity: {
    family: "antigravity",
    providerRoute: "antigravity-acp",
    cliCommand: "antigravity",
    color: ACP_PROVIDER_MODEL_COLORS.antigravity,
    previewTier: true,
  },
};

/**
 * Cap on live rows per provider.
 *
 * A provider catalog crosses the sync wire to the phone. Shipping an unbounded
 * discovered list is how 7238 OpenCode models once became a 4.85 MB payload, so
 * discovery is bounded here rather than at each consumer. Once a live list
 * exists it is the whole picker for that provider, so the cap sits above any
 * real account catalog (Devin lists 52+ families) and only stops a runaway.
 */
export const ACP_DYNAMIC_MODEL_LIMIT = 100;

export function isAcpModelProviderGroup(value: string | null | undefined): value is AcpModelProviderGroup {
  return value != null && (ACP_MODEL_PROVIDER_GROUPS as readonly string[]).includes(value);
}

/**
 * Stable ADE id for a discovered ACP model.
 *
 * The shape matches the curated rows exactly (`<family>/<providerModelId>`), so
 * a model that later graduates into the curated table keeps its id and every
 * chat that already picked it keeps working.
 */
export function acpRegistryIdFor(provider: LiveModelProviderGroup, providerModelId: string): string {
  return `${ACP_GROUP_METADATA[provider].family}/${providerModelId.trim()}`;
}

export type DynamicAcpModelDescriptorOptions = {
  displayName?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  capabilities?: Partial<ModelCapabilities>;
  reasoningTiers?: string[];
  defaultReasoningEffort?: string;
};

/**
 * Build a descriptor for a model an ACP agent reported.
 *
 * `providerModelId` is forwarded verbatim: it is what the dialect puts on the
 * command line or into `session/set_config_option`, so rewriting it here would
 * make the launch fail.
 */
export function createDynamicAcpModelDescriptor(
  provider: LiveModelProviderGroup,
  providerModelId: string,
  options?: DynamicAcpModelDescriptorOptions,
): ModelDescriptor {
  const metadata = ACP_GROUP_METADATA[provider];
  const modelId = providerModelId.trim();
  return {
    id: acpRegistryIdFor(provider, modelId),
    shortId: modelId,
    // The agent's own name when it gave one. Devin's ids follow its naming
    // closely enough to rebuild it; other agents' ids get the generic tidy.
    displayName: options?.displayName?.trim()
      || (provider === "devin" ? formatDevinModelDisplayName(modelId) : formatOpenCodeDisplayName(modelId)),
    family: metadata.family,
    authTypes: ["cli-subscription"],
    contextWindow: options?.contextWindow ?? 200_000,
    maxOutputTokens: options?.maxOutputTokens ?? 32_000,
    capabilities: {
      tools: options?.capabilities?.tools ?? true,
      vision: options?.capabilities?.vision ?? false,
      // A model with an effort list reasons; handoff and effort clamping read this.
      reasoning: options?.capabilities?.reasoning ?? Boolean(options?.reasoningTiers?.length),
      streaming: options?.capabilities?.streaming ?? true,
    },
    ...(options?.reasoningTiers?.length ? { reasoningTiers: [...options.reasoningTiers] } : {}),
    ...(options?.defaultReasoningEffort ? { defaultReasoningEffort: options.defaultReasoningEffort } : {}),
    color: metadata.color,
    providerRoute: metadata.providerRoute,
    providerModelId: modelId,
    cliCommand: metadata.cliCommand,
    isCliWrapped: true,
    ...(metadata.previewTier ? { previewTier: true } : {}),
  };
}

/**
 * The curated row a live ACP report names, if the registry curates that model.
 *
 * Matched on the curated id, or on the provider's own model id within the same
 * route: a live session reports `grok-4.5`, which `acpRegistryIdFor` turns into
 * `xai/grok-4.5`, while the curated row is `xai/grok-4-5` with
 * `providerModelId: "grok-4.5"`. Both name one model.
 */
function curatedAcpRowForLiveModel(
  provider: LiveModelProviderGroup,
  descriptor: Pick<ModelDescriptor, "id" | "providerModelId">,
): ModelDescriptor | undefined {
  const route = ACP_GROUP_METADATA[provider].providerRoute;
  const exact = curatedById.get(descriptor.id);
  if (exact) return exact.providerRoute === route ? exact : undefined;
  const wanted = descriptor.providerModelId.trim().toLowerCase();
  if (!wanted) return undefined;
  return MODEL_REGISTRY.find((row) =>
    row.providerRoute === route && row.providerModelId.trim().toLowerCase() === wanted);
}

/**
 * Replace the discovered model list for one ACP provider.
 *
 * Whole-map replacement per provider, the same contract the OpenCode and Pi
 * replacers use, plus rules of its own. A live report of a model the registry
 * curates never becomes a second row: the curated row stays the one the picker
 * shows, keeps its researched name, context window and color, and takes the
 * efforts the live session reported (a report with no efforts leaves the
 * researched tiers). The live id resolves to that curated row, so a chat that
 * picked the live row keeps working. The list is capped so a chatty agent
 * cannot inflate the catalog the phone has to download.
 */
export function replaceDynamicAcpModelDescriptors(
  provider: AcpModelProviderGroup,
  descriptors: ModelDescriptor[],
): void {
  replaceLiveModelDescriptors(provider, descriptors);
}

function replaceLiveModelDescriptors(
  provider: LiveModelProviderGroup,
  descriptors: ModelDescriptor[],
): void {
  const next = new Map<string, ModelDescriptor>();
  const reports = new Map<string, ModelDescriptor>();
  const expectedRoute = ACP_GROUP_METADATA[provider].providerRoute;
  for (const descriptor of descriptors) {
    if (next.size >= ACP_DYNAMIC_MODEL_LIMIT) break;
    if (descriptor.providerRoute !== expectedRoute) continue;
    const curated = curatedAcpRowForLiveModel(provider, descriptor);
    if (curated) {
      if (!reports.has(curated.id)) reports.set(curated.id, descriptor);
      continue;
    }
    next.set(descriptor.id, descriptor);
  }
  dynamicAcpByProvider.set(provider, next);
  liveAcpReportsByProvider.set(provider, reports);
  rebuildCuratedAcpLiveRows();

  dynamicAcpByAlias = new Map<string, ModelDescriptor>();
  for (const map of dynamicAcpByProvider.values()) {
    for (const descriptor of map.values()) {
      for (const alias of descriptor.aliases ?? []) {
        const normalized = alias.trim().toLowerCase();
        if (normalized.length) dynamicAcpByAlias.set(normalized, descriptor);
      }
    }
  }
  for (const liveReports of liveAcpReportsByProvider.values()) {
    for (const [curatedId, live] of liveReports) {
      const served = byId.get(curatedId);
      if (!served) continue;
      for (const ref of [live.id, ...(live.aliases ?? [])]) {
        const normalized = ref.trim().toLowerCase();
        if (normalized.length && normalized !== curatedId.toLowerCase()) dynamicAcpByAlias.set(normalized, served);
      }
    }
  }
}

/**
 * True once the provider itself has named its models (a chat session, a
 * discovery probe, or the persisted copy of either). From then on the live list
 * is the whole picker: curated rows it does not name are hidden, and curated
 * rows it names keep their researched name, color and context window.
 */
export function hasLiveAcpModelCatalog(provider: LiveModelProviderGroup): boolean {
  return ((dynamicAcpByProvider.get(provider)?.size ?? 0) + (liveAcpReportsByProvider.get(provider)?.size ?? 0)) > 0;
}

/** Every live report for a provider as it arrived, curated or not. What a persisted catalog stores. */
export function getLiveAcpModelDescriptors(provider: AcpModelProviderGroup): ModelDescriptor[] {
  return [
    ...(liveAcpReportsByProvider.get(provider)?.values() ?? []),
    ...getDynamicAcpModelDescriptors(provider),
  ];
}

/**
 * What the curated (non-ACP) registry says about whether a model reasons,
 * matched by model name across families: an ACP agent reports
 * `claude-sonnet-4.6` for the model curated as Anthropic's
 * `claude-sonnet-4-6`. Undefined when no curated row names the model.
 */
export function curatedReasoningHintForModelName(name: string): boolean | undefined {
  const normalize = (value: string) => value.trim().toLowerCase().replace(/[._\s]+/g, "-");
  const wanted = normalize(name);
  if (!wanted) return undefined;
  const row = MODEL_REGISTRY.find((candidate) =>
    !candidate.providerRoute.endsWith("-acp")
    && (normalize(candidate.providerModelId) === wanted || normalize(candidate.shortId) === wanted));
  return row?.capabilities.reasoning;
}

/**
 * The registry ids a provider's live list named for this account: curated rows
 * it reported (by either id) and its own rows. Empty before any live list.
 */
export function liveCatalogModelIds(provider: LiveModelProviderGroup): Set<string> {
  const ids = new Set<string>();
  for (const [curatedId, live] of liveAcpReportsByProvider.get(provider) ?? []) {
    ids.add(curatedId);
    ids.add(live.id);
  }
  for (const id of dynamicAcpByProvider.get(provider)?.keys() ?? []) ids.add(id);
  return ids;
}

/** Live ACP models the registry does not curate. Reports of curated models ride their curated row. */
export function getDynamicAcpModelDescriptors(provider: LiveModelProviderGroup): ModelDescriptor[] {
  return [...(dynamicAcpByProvider.get(provider)?.values() ?? [])];
}

/**
 * The registry row for a model an ACP session names by its provider id: the
 * curated row (with any live efforts) when the model is curated, else the live
 * row, else undefined when nothing has reported it.
 */
export function resolveAcpModelDescriptor(
  provider: LiveModelProviderGroup,
  providerModelId: string,
): ModelDescriptor | undefined {
  const id = acpRegistryIdFor(provider, providerModelId);
  const curated = curatedAcpRowForLiveModel(provider, { id, providerModelId });
  if (curated) return servedRegistryRow(curated);
  return dynamicAcpByProvider.get(provider)?.get(id);
}

export function mergeDynamicAcpModelDescriptors(
  provider: AcpModelProviderGroup,
  descriptors: ModelDescriptor[],
): void {
  // Uncurated models first, as before: at the size cap they are the ones kept.
  const existing = [
    ...getDynamicAcpModelDescriptors(provider),
    ...(liveAcpReportsByProvider.get(provider)?.values() ?? []),
  ];
  const incomingIds = new Set(descriptors.map((descriptor) => descriptor.id));
  const rest = existing.filter((descriptor) => !incomingIds.has(descriptor.id));
  replaceDynamicAcpModelDescriptors(provider, [...descriptors, ...rest]);
}

export function clearDynamicAcpModelDescriptors(): void {
  dynamicAcpByProvider.clear();
  liveAcpReportsByProvider.clear();
  rebuildCuratedAcpLiveRows();
  dynamicAcpByAlias = new Map<string, ModelDescriptor>();
}

// ---------------------------------------------------------------------------
// Meta Muse Code: curated rows plus the live MSP `model/list`
// ---------------------------------------------------------------------------

/** Every reasoning effort Muse accepts (`--reasoning-effort`, `session/setReasoningEffort`). */
export const MUSE_REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const;
export const MUSE_DEFAULT_REASONING_EFFORT = "high";
export const MUSE_DEFAULT_MODEL_ID = "muse/muse-spark-1.3";

/**
 * Muse contributor-mode models. ADE always runs Muse with contributor mode
 * off, so a live list that still names one must not put it in a picker.
 */
export function isMuseContributorModelId(providerModelId: string): boolean {
  return /contributor/i.test(providerModelId);
}

/** Stable ADE id for a Muse model: `muse/<model id>`, the same shape as the curated rows. */
export function museRegistryIdFor(providerModelId: string): string {
  return acpRegistryIdFor("muse", providerModelId);
}

/**
 * A descriptor for a model Muse's `model/list` reported. Efforts default to
 * Muse's full ladder, because every Muse model takes every effort.
 */
export function createDynamicMuseModelDescriptor(
  providerModelId: string,
  options?: DynamicAcpModelDescriptorOptions,
): ModelDescriptor {
  const tiers = options?.reasoningTiers?.length ? options.reasoningTiers : [...MUSE_REASONING_EFFORTS];
  return createDynamicAcpModelDescriptor("muse", providerModelId, {
    ...options,
    contextWindow: options?.contextWindow ?? 1_000_000,
    maxOutputTokens: options?.maxOutputTokens ?? 128_000,
    capabilities: { vision: true, reasoning: true, ...options?.capabilities },
    reasoningTiers: [...tiers],
    defaultReasoningEffort: options?.defaultReasoningEffort
      ?? (tiers.includes(MUSE_DEFAULT_REASONING_EFFORT) ? MUSE_DEFAULT_REASONING_EFFORT : undefined),
  });
}

/** Copilot's live SDK model list (`listModels`), as `copilotSdkModelDescriptors` builds it. */
export function replaceDynamicCopilotModelDescriptors(descriptors: ModelDescriptor[]): void {
  replaceLiveModelDescriptors("copilot", descriptors);
}

/**
 * Replace the live Muse model list (MSP `model/list`). Same rules as the ACP
 * replacer: a curated model keeps its curated row, the list is capped, and a
 * contributor variant is dropped.
 */
export function replaceDynamicMuseModelDescriptors(descriptors: ModelDescriptor[]): void {
  replaceLiveModelDescriptors(
    "muse",
    descriptors.filter((descriptor) => !isMuseContributorModelId(descriptor.providerModelId)),
  );
}

/**
 * One row of MSP `model/list` (`ModelCatalogEntry`), structurally: shared code
 * does not import the Muse SDK.
 */
export type MuseModelCatalogRow = {
  modelId: string;
  displayLabel?: string | null;
  contextLimit?: number | null;
  outputLimit?: number | null;
  cost?: { input?: string | null; output?: string | null; cached?: string | null } | null;
  defaultReasoningEffort?: string | null;
  /** Complete ordered efforts, or `"unknown"`. */
  variants?: readonly string[] | string | null;
};

function museCostPerMillion(value: string | null | undefined): number | undefined {
  if (value == null) return undefined;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

/**
 * A registry descriptor for one `model/list` row, or null for a row ADE never
 * lists (an empty id, a contributor variant). Feed the results to
 * {@link replaceDynamicMuseModelDescriptors}; curated models fold into their
 * curated row there.
 */
export function museModelDescriptorFromCatalogRow(row: MuseModelCatalogRow): ModelDescriptor | null {
  const modelId = row.modelId?.trim() ?? "";
  if (!modelId || isMuseContributorModelId(modelId)) return null;
  const known = new Set<string>(MUSE_REASONING_EFFORTS);
  const tiers = Array.isArray(row.variants)
    ? row.variants.filter((tier): tier is string => typeof tier === "string" && known.has(tier))
    : undefined;
  const descriptor = createDynamicMuseModelDescriptor(modelId, {
    ...(row.displayLabel?.trim() ? { displayName: row.displayLabel.trim() } : {}),
    ...(row.contextLimit && row.contextLimit > 0 ? { contextWindow: row.contextLimit } : {}),
    ...(row.outputLimit && row.outputLimit > 0 ? { maxOutputTokens: row.outputLimit } : {}),
    ...(tiers?.length ? { reasoningTiers: tiers } : {}),
    ...(row.defaultReasoningEffort && (!tiers?.length || tiers.includes(row.defaultReasoningEffort))
      ? { defaultReasoningEffort: row.defaultReasoningEffort }
      : {}),
  });
  const input = museCostPerMillion(row.cost?.input);
  const output = museCostPerMillion(row.cost?.output);
  const cached = museCostPerMillion(row.cost?.cached);
  if (input != null && output != null) {
    descriptor.inputPricePer1M = input;
    descriptor.outputPricePer1M = output;
    if (cached != null) descriptor.cacheReadPricePer1M = cached;
  }
  return descriptor;
}

/** The curated (registry) rows for one model family, deprecated rows left out. */
export function listCuratedModelDescriptors(family: ProviderFamily): ModelDescriptor[] {
  return MODEL_REGISTRY.filter((model) => model.family === family && !model.deprecated);
}

/** Live Muse models the registry does not curate. */
export function getDynamicMuseModelDescriptors(): ModelDescriptor[] {
  return getDynamicAcpModelDescriptors("muse");
}

/** The registry row for a model Muse names by its own id (curated first, then live). */
export function resolveMuseModelDescriptor(providerModelId: string): ModelDescriptor | undefined {
  return resolveAcpModelDescriptor("muse", providerModelId);
}

export function getLocalProviderDefaultEndpoint(provider: LocalProviderFamily): string {
  return LOCAL_PROVIDER_ENDPOINTS[provider];
}

/**
 * Ensures a local provider endpoint includes the `/v1` suffix required by
 * `@ai-sdk/openai-compatible` (which appends `/chat/completions` directly).
 * Safe to call on endpoints that already end with `/v1`.
 */
export function ensureOpenCodeBaseURL(url: string): string {
  const trimmed = url.replace(/\/+$/, "");
  if (trimmed.endsWith("/v1")) return trimmed;
  return `${trimmed}/v1`;
}

// ---------------------------------------------------------------------------
// Cursor SDK — dynamic descriptors (`cursor/<providerModelId>` from @cursor/sdk)
// ---------------------------------------------------------------------------

export type CursorCliLineGroup = "auto" | "anthropic" | "composer" | "openai" | "google" | "grok" | "other";

/** Order of Cursor SDK sub-sections inside the subscription bucket model picker. */
export const CURSOR_CLI_LINE_ORDER: CursorCliLineGroup[] = [
  "auto",
  "anthropic",
  "composer",
  "openai",
  "google",
  "grok",
  "other",
];

export function cursorCliLineGroupFromSdkId(providerModelId: string): CursorCliLineGroup {
  const s = providerModelId.trim().toLowerCase();
  if (s === "auto") return "auto";
  if (s.includes("composer")) return "composer";
  if (/claude|fable|sonnet|opus|haiku/.test(s)) return "anthropic";
  if (/gemini/.test(s)) return "google";
  if (/grok/.test(s)) return "grok";
  if (/gpt|(?:^|[:/])o\d|codex/.test(s)) return "openai";
  return "other";
}

export function cursorCliLineGroupLabel(group: CursorCliLineGroup): string {
  const labels: Record<CursorCliLineGroup, string> = {
    auto: "Auto",
    anthropic: "Anthropic (via Cursor)",
    composer: "Cursor Composer",
    openai: "OpenAI (via Cursor)",
    google: "Google (via Cursor)",
    grok: "xAI Grok (via Cursor)",
    other: "Other (via Cursor)",
  };
  return labels[group] ?? "Cursor";
}

function formatCursorSdkFallbackDisplayName(providerModelId: string): string {
  return providerModelId
    .split(/[-_/]+/g)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function colorForCursorSdkId(providerModelId: string): string {
  const s = providerModelId.toLowerCase();
  if (s === "auto") return DYNAMIC_MODEL_COLORS.cursor.auto;
  if (/claude|fable|sonnet|opus|haiku/.test(s)) return DYNAMIC_MODEL_COLORS.cursor.anthropic;
  if (/composer/.test(s)) return DYNAMIC_MODEL_COLORS.cursor.composer;
  if (/gemini/.test(s)) return DYNAMIC_MODEL_COLORS.cursor.google;
  if (/grok/.test(s)) return DYNAMIC_MODEL_COLORS.cursor.grok;
  if (/gpt|(?:^|[:/])o\d|codex/.test(s)) return DYNAMIC_MODEL_COLORS.cursor.openai;
  return DYNAMIC_MODEL_COLORS.cursor.fallback;
}

export function parseDynamicCursorModelRef(modelId: string): { providerModelId: string } | null {
  const trimmed = modelId.trim();
  const lower = trimmed.toLowerCase();
  if (!lower.startsWith("cursor/")) return null;
  const sdk = trimmed.slice("cursor/".length).trim();
  if (!sdk.length) return null;
  if (!/^[\w.-]+$/i.test(sdk)) return null;
  return { providerModelId: sdk };
}

export function createDynamicCursorCliModelDescriptor(
  providerModelId: string,
  cliDisplayName?: string | null,
  options?: {
    contextWindow?: number;
    reasoningTiers?: string[];
    serviceTiers?: string[];
    aliases?: string[];
    capabilities?: Partial<ModelCapabilities>;
    cursorAvailability?: CursorModelAvailability;
    cursorCliVariants?: CursorCliModelVariant[];
    cursorMaxModeOnly?: boolean;
  },
): ModelDescriptor {
  const id = `cursor/${providerModelId}`;
  const display =
    typeof cliDisplayName === "string" && cliDisplayName.trim().length
      ? cliDisplayName.trim()
      : formatCursorSdkFallbackDisplayName(providerModelId);
  // Cursor's universal `auto` router runs in both SDK chats and the CLI; give
  // it both flags when no live discovery has tagged it yet so DAEX Cloud and
  // offline pickers do not filter `cursor/auto` out.
  const cursorAvailability = options?.cursorAvailability
    ?? (providerModelId.trim().toLowerCase() === "auto" ? { cli: true, sdk: true } : undefined);
  return {
    id,
    shortId: providerModelId,
    displayName: display,
    family: "cursor",
    authTypes: ["api-key"],
    contextWindow: options?.contextWindow ?? 0,
    maxOutputTokens: 32_000,
    capabilities: {
      ...ALL_CAPS,
      ...(options?.capabilities ?? {}),
    },
    color: colorForCursorSdkId(providerModelId),
    providerRoute: "cursor-sdk",
    providerModelId,
    cliCommand: "cursor",
    ...(options?.reasoningTiers?.length ? { reasoningTiers: [...options.reasoningTiers] } : {}),
    ...(options?.serviceTiers?.length ? { serviceTiers: [...options.serviceTiers] } : {}),
    ...(options?.aliases?.length ? { aliases: [...options.aliases] } : {}),
    ...(cursorAvailability ? { cursorAvailability: { ...cursorAvailability } } : {}),
    ...(options?.cursorCliVariants?.length ? { cursorCliVariants: options.cursorCliVariants.map((variant) => ({ ...variant })) } : {}),
    ...(options?.cursorMaxModeOnly ? { cursorMaxModeOnly: true } : {}),
    isCliWrapped: false,
  };
}

/** Sort Cursor SDK models for pickers: line group order, then display name. */
export function sortCursorCliDescriptorsForPicker(descriptors: ModelDescriptor[]): ModelDescriptor[] {
  const rank = (g: CursorCliLineGroup) => {
    const i = CURSOR_CLI_LINE_ORDER.indexOf(g);
    return i === -1 ? CURSOR_CLI_LINE_ORDER.length : i;
  };
  return [...descriptors].sort((a, b) => {
    const ga = cursorCliLineGroupFromSdkId(a.providerModelId);
    const gb = cursorCliLineGroupFromSdkId(b.providerModelId);
    const ra = rank(ga);
    const rb = rank(gb);
    if (ra !== rb) return ra - rb;
    return compareTextInsensitive(a.displayName, b.displayName);
  });
}

// ---------------------------------------------------------------------------
// Factory Droid SDK — dynamic descriptors (`droid/<modelId>`) backed by the local Droid CLI.
// ---------------------------------------------------------------------------

export type DroidCliLineGroup = "anthropic" | "openai" | "google" | "other" | "custom";

export const DROID_CLI_LINE_ORDER: DroidCliLineGroup[] = ["anthropic", "openai", "google", "other", "custom"];

export function droidCliLineGroupFromModelId(providerModelId: string): DroidCliLineGroup {
  const s = providerModelId.trim().toLowerCase();
  if (s.startsWith("custom:")) return "custom";
  if (/claude|fable|sonnet|opus|haiku/.test(s)) return "anthropic";
  if (/gpt|(?:^|[:/])o\d|codex/.test(s)) return "openai";
  if (/gemini/.test(s)) return "google";
  return "other";
}

export function droidCliLineGroupLabel(group: DroidCliLineGroup): string {
  const labels: Record<DroidCliLineGroup, string> = {
    anthropic: "Anthropic (Droid)",
    openai: "OpenAI (Droid)",
    google: "Google (Droid)",
    other: "Other (Droid)",
    custom: "Custom models",
  };
  return labels[group] ?? "Droid";
}

function colorForDroidModelId(providerModelId: string): string {
  const s = providerModelId.toLowerCase();
  if (/claude|fable|sonnet|opus|haiku/.test(s)) return DYNAMIC_MODEL_COLORS.droid.anthropic;
  if (/gemini/.test(s)) return DYNAMIC_MODEL_COLORS.droid.google;
  if (/gpt|(?:^|[:/])o\d|codex/.test(s)) return DYNAMIC_MODEL_COLORS.droid.openai;
  return DYNAMIC_MODEL_COLORS.droid.fallback;
}

function titleCaseDroidToken(token: string): string {
  if (!token.length) return token;
  const knownLabels: Record<string, string> = {
    claude: "Claude",
    codex: "Codex",
    gemini: "Gemini",
    glm: "GLM",
    gpt: "GPT",
    kimi: "Kimi",
    minimax: "MiniMax",
    openai: "OpenAI",
  };
  const known = knownLabels[token.toLowerCase()];
  if (known) return known;
  if (/^[A-Z0-9.]+$/.test(token)) return token;
  return token.charAt(0).toUpperCase() + token.slice(1);
}

function humanizeDroidModelStem(stem: string): string {
  const normalized = stem
    .replace(/[_/]+/g, "-")
    .replace(/\s+/g, "-")
    .trim();
  if (!normalized.length) return stem.trim();

  const rawTokens = normalized.split("-").filter(Boolean);
  const mergedTokens: string[] = [];
  for (let index = 0; index < rawTokens.length;) {
    const token = rawTokens[index]!;
    if (/^\d+$/.test(token)) {
      const parts = [token];
      let nextIndex = index + 1;
      while (nextIndex < rawTokens.length && /^\d+$/.test(rawTokens[nextIndex]!)) {
        parts.push(rawTokens[nextIndex]!);
        nextIndex += 1;
      }
      mergedTokens.push(parts.join("."));
      index = nextIndex;
      continue;
    }
    mergedTokens.push(token);
    index += 1;
  }

  return mergedTokens.map(titleCaseDroidToken).join(" ");
}

function normalizeDroidEffortLabel(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (!normalized.length) return value.trim();
  if (normalized === "xhigh") return "XHigh";
  if (normalized === "high") return "High";
  if (normalized === "medium") return "Medium";
  if (normalized === "low") return "Low";
  if (normalized === "max") return "Max";
  if (normalized === "off") return "Off";
  if (normalized === "none") return "None";
  return value.trim().replace(/\b\w/g, (char) => char.toUpperCase());
}

const KNOWN_DROID_COMPACT_DISPLAY_NAMES: Record<string, string> = {
  "claude-fable-5.2": "Fable 5.2",
  "claude-fable-5.1": "Fable 5.1",
  "claude-fable-5": "Fable 5",
  "claude-opus-5-5": "Opus 5.5",
  "claude-opus-5": "Opus 5",
  "claude-opus-4-8": "Opus 5",
  "claude-opus-4-5-20251101": "Opus 4.5 (2x)",
  "claude-opus-4-6": "Opus 4.6 (2x)",
  "claude-opus-4-6-fast": "Opus 4.6 Fast Mode (12x)",
  "claude-sonnet-4-5-20250929": "Sonnet 4.5 (1.2x)",
  "claude-sonnet-5": "Sonnet 5 (1.2x)",
  "claude-sonnet-4-6": "Sonnet 5 (1.2x)",
  "claude-haiku-4-5-20251001": "Haiku 4.5 (0.4x)",
  "gpt-5.1": "GPT-5.1 (0.5x)",
  "gpt-5.2": "GPT-5.2 (0.7x)",
  "gpt-5.3-codex": "GPT-5.3-Codex (0.7x)",
  "gpt-5.4": "GPT-5.4",
  "gpt-5.4-fast": "GPT-5.4 Fast",
  "gpt-5.4-mini": "GPT-5.4 Mini",
  "gemini-3-pro-preview": "Gemini 3 Pro",
  "gemini-3.1-pro-preview": "Gemini 3.1 Pro (0.8x)",
  "gemini-3-flash-preview": "Gemini 3 Flash (0.2x)",
  "glm-4.7": "Droid Core (GLM-4.7) (0.25x)",
  "glm-5": "Droid Core (GLM-5) (0.4x)",
  "glm-5.1": "Droid Core (GLM-5.1)",
  "kimi-k2.5": "Droid Core (Kimi K2.5) (0.25x)",
  "minimax-m2.5": "Droid Core (MiniMax M2.5) (0.12x)",
};

function formatDroidCliFallbackDisplayName(providerModelId: string): string {
  const trimmed = providerModelId.trim();
  const knownCompact = KNOWN_DROID_COMPACT_DISPLAY_NAMES[trimmed.toLowerCase()];
  if (knownCompact) return knownCompact;
  if (!trimmed.toLowerCase().startsWith("custom:")) {
    return formatCursorSdkFallbackDisplayName(trimmed);
  }

  const rawTail = trimmed.slice("custom:".length).trim();
  let baseModel = rawTail;
  let effort: string | null = null;

  const indexedEffortMatch = rawTail.match(/^(.*)\(([^)]+)\)-\d+$/i);
  if (indexedEffortMatch) {
    baseModel = indexedEffortMatch[1]!.replace(/[-_]+$/g, "");
    effort = indexedEffortMatch[2] ?? null;
  } else {
    const effortMatch = rawTail.match(/^(.*)\(([^)]+)\)$/i);
    if (effortMatch) {
      baseModel = effortMatch[1]!.replace(/[-_]+$/g, "");
      effort = effortMatch[2] ?? null;
    } else {
      const thinkingMatch = rawTail.match(/^(.*?)-thinking-\d+$/i);
      if (thinkingMatch) {
        baseModel = thinkingMatch[1]!;
        effort = "High";
      }
    }
  }

  const display = humanizeDroidModelStem(baseModel);
  if (!effort) return display;
  return `${display} (${normalizeDroidEffortLabel(effort)})`;
}

export function parseDynamicDroidModelRef(modelId: string): { providerModelId: string } | null {
  const trimmed = modelId.trim();
  const lower = trimmed.toLowerCase();
  if (!lower.startsWith("droid/")) return null;
  const providerModelId = trimmed.slice("droid/".length).trim();
  if (!providerModelId.length) return null;
  if (!/^[\w.:()+-]+$/i.test(providerModelId)) return null;
  return { providerModelId };
}

export function createDynamicDroidCliModelDescriptor(
  providerModelId: string,
  cliDisplayName?: string | null,
  options?: {
    reasoningTiers?: string[];
    defaultReasoningEffort?: string;
    serviceTiers?: string[];
    contextWindow?: number;
    maxOutputTokens?: number;
    capabilities?: Partial<ModelCapabilities>;
  },
): ModelDescriptor {
  // Droid runs Fable 5 and Fable 5.1 as two models and spells the point
  // (`claude-fable-5.1`). Anthropic's `claude-fable-5-1` is no Droid id:
  // 1.23.0 starts its default model on it. So a Fable id takes Droid's
  // spelling and borrows only the Anthropic row's limits, never its id.
  const rawProviderModelId = providerModelId.trim().replace(/^(claude-fable-\d+)-(\d+)$/i, "$1.$2");
  const droidFable = /^claude-fable-\d/i.test(rawProviderModelId);
  const canonicalDroid = normalizeAnthropicRuntimeAlias(
    droidFable ? rawProviderModelId.replace(".", "-") : rawProviderModelId,
  );
  const trimmedProviderModelId = droidFable ? rawProviderModelId : canonicalDroid?.modelId ?? rawProviderModelId;
  const id = `droid/${trimmedProviderModelId}`;
  const knownCompact = KNOWN_DROID_COMPACT_DISPLAY_NAMES[trimmedProviderModelId.toLowerCase()];
  const display =
    canonicalDroid?.wasAlias
      ? knownCompact ?? canonicalDroid.displayName
      : knownCompact
      ? knownCompact
      : typeof cliDisplayName === "string" && cliDisplayName.trim().length
      ? cliDisplayName.trim()
      : formatDroidCliFallbackDisplayName(trimmedProviderModelId);
  const reasoningTiers = options?.reasoningTiers?.length
    ? options.reasoningTiers
    : canonicalDroid?.reasoningTiers;
  const canonicalDroidModelId = normalizeAnthropicRuntimeAlias(
    rawProviderModelId.replace(/^custom:/i, ""),
  )?.modelId;
  // Droid's SDK and CLI launch contracts do not consume a Fast toggle. Keep
  // Opus reasoning metadata, but never surface an inert service-tier control
  // for built-in aliases, direct ids, or custom-proxy ids.
  const serviceTiers = canonicalDroidModelId === "claude-opus-5"
    || canonicalDroidModelId === "claude-opus-5-5"
    ? undefined
    : options?.serviceTiers?.length
      ? options.serviceTiers
      : canonicalDroid?.serviceTiers;
  return {
    id,
    shortId: trimmedProviderModelId,
    displayName: display,
    family: "factory",
    authTypes: ["cli-subscription"],
    contextWindow: options?.contextWindow ?? canonicalDroid?.contextWindow ?? 200_000,
    maxOutputTokens: options?.maxOutputTokens ?? canonicalDroid?.maxOutputTokens ?? 32_000,
    capabilities: {
      ...ALL_CAPS,
      ...(canonicalDroid?.capabilities ?? {}),
      ...(options?.capabilities ?? {}),
    },
    color: colorForDroidModelId(trimmedProviderModelId),
    providerRoute: "droid-cli",
    providerModelId: trimmedProviderModelId,
    cliCommand: "droid",
    ...(reasoningTiers?.length ? { reasoningTiers: [...reasoningTiers] } : {}),
    ...((options?.defaultReasoningEffort ?? canonicalDroid?.defaultReasoningEffort)
      ? { defaultReasoningEffort: options?.defaultReasoningEffort ?? canonicalDroid?.defaultReasoningEffort }
      : {}),
    ...(serviceTiers?.length ? { serviceTiers: [...serviceTiers] } : {}),
    isCliWrapped: true,
  };
}

export function sortDroidCliDescriptorsForPicker(descriptors: ModelDescriptor[]): ModelDescriptor[] {
  const rank = (g: DroidCliLineGroup) => {
    const i = DROID_CLI_LINE_ORDER.indexOf(g);
    return i === -1 ? DROID_CLI_LINE_ORDER.length : i;
  };
  return [...descriptors].sort((a, b) => {
    const ga = droidCliLineGroupFromModelId(a.providerModelId);
    const gb = droidCliLineGroupFromModelId(b.providerModelId);
    const ra = rank(ga);
    const rb = rank(gb);
    if (ra !== rb) return ra - rb;
    return compareTextInsensitive(a.displayName, b.displayName);
  });
}

// ---------------------------------------------------------------------------
// Helper functions
// ---------------------------------------------------------------------------

/**
 * Descriptors BUILT by the parse-and-construct tail of {@link getModelById}.
 *
 * A dynamic id (`pi:…`, an OpenCode ref, `ollama/…`, `cursor/…`, `droid/…`) is
 * in no index, so every lookup rebuilt its descriptor from scratch — and the
 * chat pane resolves tens of them per mount, several times over, to order and
 * label its model lists. Keyed by {@link registryGeneration} so a manifest
 * apply or a dynamic-registry replacement drops the whole cache rather than
 * serving a descriptor built against the previous registry.
 */
let constructedById = new Map<string, ModelDescriptor>();
let constructedGeneration = -1;
// Ids come from catalogs, sessions and drafts, so this is a backstop against a
// caller resolving unbounded free-form strings, not an expected ceiling.
const MAX_CONSTRUCTED_DESCRIPTORS = 512;

function constructedDescriptors(): Map<string, ModelDescriptor> {
  if (constructedGeneration !== registryGeneration) {
    constructedById = new Map<string, ModelDescriptor>();
    constructedGeneration = registryGeneration;
  }
  return constructedById;
}

export function getModelById(id: string): ModelDescriptor | undefined {
  const normalized = id.trim();
  const normalizedLower = normalized.toLowerCase();
  const cached = byId.get(normalized) ?? byId.get(normalizedLower);
  if (cached) return cached;
  const aliased = byAlias.get(normalizedLower)
    ?? dynamicOpenCodeByAlias.get(normalizedLower)
    ?? dynamicPiByAlias.get(normalizedLower)
    ?? dynamicAcpByAlias.get(normalizedLower);
  if (aliased) return aliased;
  const dynamicOpenCode = dynamicOpenCodeById.get(normalized);
  if (dynamicOpenCode) return dynamicOpenCode;
  const dynamicPi = dynamicPiById.get(normalized);
  if (dynamicPi) return dynamicPi;
  for (const map of dynamicAcpByProvider.values()) {
    const dynamicAcp = map.get(normalized);
    if (dynamicAcp) return dynamicAcp;
  }
  const constructed = constructedDescriptors();
  const alreadyBuilt = constructed.get(normalized);
  if (alreadyBuilt) return alreadyBuilt;
  const built = constructDynamicModelDescriptor(normalized);
  if (built) {
    if (constructed.size >= MAX_CONSTRUCTED_DESCRIPTORS) constructed.clear();
    constructed.set(normalized, built);
  }
  return built;
}

/** Build the descriptor a dynamic (unindexed) model id describes, if it is one. */
function constructDynamicModelDescriptor(normalized: string): ModelDescriptor | undefined {
  const piDecoded = decodePiRegistryId(normalized);
  if (piDecoded) {
    return createDynamicPiModelDescriptor(piDecoded.providerId, piDecoded.modelId, { profileId: piDecoded.profileId });
  }
  const openCodeDecoded = decodeOpenCodeRegistryId(normalized);
  if (openCodeDecoded) {
    // ADE Free Models: OpenCode never lists them (ADE adds their provider at
    // launch), so their name and window come from ADE's own table.
    const adeFree = openCodeDecoded.openCodeProviderId === ADE_FREE_OPENCODE_PROVIDER_ID
      ? adeFreeModelByAlias(openCodeDecoded.openCodeModelId)
      : null;
    return createDynamicOpenCodeModelDescriptor("", {
      openCodeProviderId: openCodeDecoded.openCodeProviderId,
      openCodeModelId: openCodeDecoded.openCodeModelId,
      ...(adeFree
        ? {
          displayName: adeFree.displayName,
          contextWindow: adeFree.contextWindow,
          maxOutputTokens: adeFree.maxOutputTokens,
          capabilities: adeFree.capabilities,
        }
        : {}),
    });
  }
  const local = parseDynamicLocalModelRef(normalized);
  if (local) return createDynamicLocalModelDescriptor(local.provider, local.modelId);
  const openCode = parseDynamicOpenCodeModelRef(normalized);
  if (openCode) return createDynamicOpenCodeModelDescriptor(openCode.modelId);
  const cursor = parseDynamicCursorModelRef(normalized);
  if (cursor) return createDynamicCursorCliModelDescriptor(cursor.providerModelId);
  const droid = parseDynamicDroidModelRef(normalized);
  if (droid) return createDynamicDroidCliModelDescriptor(droid.providerModelId);
  // A Muse model a chat recorded before this process saw a live `model/list`
  // (a restart, a remote host). `muse/<id>` still names the model to launch.
  if (normalized.toLowerCase().startsWith("muse/")) {
    const providerModelId = normalized.slice("muse/".length).trim();
    if (providerModelId && !isMuseContributorModelId(providerModelId)) {
      return createDynamicMuseModelDescriptor(providerModelId);
    }
  }
  // A Copilot SDK or ACP model this process has no live list for: the renderer
  // (the catalog crosses IPC as rows, not descriptors), a restart, a remote
  // host. Without this the id became an unknown placeholder: the picker filed
  // `devin/swe-2-flash-medium` under OpenRouter, judged it by OpenRouter's
  // sign-in, and the chat ran as OpenCode. A live spelling of a curated model
  // (`xai/grok-4.5` for `xai/grok-4-5`) resolves only while a live list names it.
  const lower = normalized.toLowerCase();
  for (const provider of ["copilot", ...ACP_MODEL_PROVIDER_GROUPS] as const) {
    const prefix = `${ACP_GROUP_METADATA[provider].family}/`;
    if (!lower.startsWith(prefix)) continue;
    const providerModelId = normalized.slice(prefix.length).trim();
    if (!providerModelId) return undefined;
    if (provider !== "copilot" && curatedAcpRowForLiveModel(provider, { id: normalized, providerModelId })) return undefined;
    return createDynamicAcpModelDescriptor(provider, providerModelId);
  }
  return undefined;
}

export function getAvailableModels(
  detectedAuth: Array<{ type: AuthType; cli?: string; provider?: string; authenticated?: boolean }>,
): ModelDescriptor[] {
  const hasAuth = (matcher: (auth: { type: AuthType; cli?: string; provider?: string; authenticated?: boolean }) => boolean): boolean =>
    detectedAuth.some((auth) => matcher(auth));

  const FAMILY_TO_CLI: Partial<Record<ProviderFamily, string>> = {
    openai: "codex",
    anthropic: "claude",
    google: "gemini",
    cursor: "cursor",
    factory: "droid",
    // The ACP families. Without an entry each falls through to "any CLI
    // subscription at all", which is how a Claude login would make Grok's
    // models look available.
    qwen: "qwen",
    moonshot: "kimi",
    xai: "grok",
    "github-copilot": "copilot",
    devin: "devin",
    antigravity: "antigravity",
    muse: "muse",
  };

  const hasMappedCli = (family: ProviderFamily): boolean => {
    const requiredCli = FAMILY_TO_CLI[family] ?? null;
    if (!requiredCli) return hasAuth((auth) => auth.type === "cli-subscription" && auth.authenticated !== false);
    return hasAuth(
      (auth) => auth.type === "cli-subscription" && auth.authenticated !== false && (!auth.cli || auth.cli === requiredCli)
    );
  };

  const hasMappedLocal = (family: ProviderFamily): boolean => {
    const requiredProvider = family === "ollama" || family === "lmstudio"
      ? family
      : null;
    if (!requiredProvider) return hasAuth((auth) => auth.type === "local");
    return hasAuth(
      (auth) => auth.type === "local" && (!auth.provider || auth.provider === requiredProvider)
    );
  };

  const hasAuthForModel = (model: ModelDescriptor): boolean =>
    model.authTypes.some((authType) => {
      if (authType === "cli-subscription") return hasMappedCli(model.family);
      if (authType === "api-key") {
        return hasAuth(
          (auth) => auth.type === "api-key"
            && (!auth.provider
              || auth.provider === model.family
              || (model.providerRoute === "pi-sdk" && auth.provider === model.piProviderId)),
        );
      }
      if (authType === "openrouter") return hasAuth((auth) => auth.type === "openrouter");
      if (authType === "local") return hasMappedLocal(model.family);
      if (authType === "oauth") {
        return hasAuth(
          (auth) => auth.type === "oauth"
            && (!auth.provider
              || auth.provider === model.family
              || (model.providerRoute === "pi-sdk" && auth.provider === model.piProviderId)),
        );
      }
      return false;
    });

  const staticModels = curatedRows().filter((model) => !model.deprecated && hasAuthForModel(model));
  const dynamicPiModels = getDynamicPiModelDescriptors().filter(hasAuthForModel);
  const dynamicOpenCodeLocals = getDynamicOpenCodeModelDescriptors().filter(
    (model) => model.authTypes.includes("local") && hasAuthForModel(model),
  );
  if (!dynamicPiModels.length && !dynamicOpenCodeLocals.length) return staticModels;

  const providersWithDynamicLocals = new Set(dynamicOpenCodeLocals.map((model) => model.family));
  const filteredStatic = staticModels.filter(
    (model) => !(model.authTypes.includes("local") && providersWithDynamicLocals.has(model.family)),
  );
  return [...filteredStatic, ...dynamicOpenCodeLocals, ...dynamicPiModels];
}

export function resolveModelAlias(alias: string): ModelDescriptor | undefined {
  const normalized = alias.trim().toLowerCase();
  return byId.get(normalized)
    ?? byShortId.get(normalized)
    ?? byAlias.get(normalized)
    ?? dynamicOpenCodeByAlias.get(normalized)
    ?? dynamicPiByAlias.get(normalized)
    ?? dynamicAcpByAlias.get(normalized)
    ?? undefined;
}

/**
 * Why a model name typed into ADE is refused, or null when it may be used.
 *
 * A request names a model by its full name: the registry id
 * (`anthropic/claude-fable-5-2`) or the model's own wire id
 * (`claude-fable-5-2`). Short names (`opus`, `fable`, `sol`), old spellings and
 * retired ids are refused, because what they stand for moves whenever a new
 * model ships and a request would quietly run a different model than its
 * author meant. Saved chats and settings still resolve through
 * {@link resolveModelDescriptor}; this check is for names coming in now.
 * A name ADE does not know is left to the caller's own handling.
 */
export function shorthandModelNameRefusal(modelRef: unknown): string | null {
  if (typeof modelRef !== "string") return null;
  const raw = modelRef.trim();
  if (!raw.length) return null;
  const lower = raw.toLowerCase();
  // A dynamic row (OpenCode, Cursor, Droid, Pi, a local model) is named by its
  // own id; only the curated aliases and short ids are shorthand.
  if (!byAlias.has(lower) && !byShortId.has(lower)) return null;
  const rows = curatedRows();
  if (rows.some((row) => row.id.toLowerCase() === lower)) return null;
  // The same word can be one row's short name and another harness's own model
  // id (Devin calls its Claude models `opus`, `fable`, `sonnet`). Bare, it
  // could mean either, so it is refused with every model it could mean.
  const meant = rows.filter((row) =>
    !row.deprecated
    && (row.providerModelId.toLowerCase() === lower
      || row.shortId.toLowerCase() === lower
      || (row.aliases ?? []).some((alias) => alias.trim().toLowerCase() === lower)));
  if (meant.length === 1 && meant[0]!.providerModelId.toLowerCase() === lower) return null;
  if (!meant.length) {
    return `"${raw}" is not a full model name. Pick one from \`ade models catalog --text\` and pass its full name.`;
  }
  const options = meant.map((row) => `"${row.id}" (${row.displayName})`).join(", ");
  return meant.length === 1
    ? `"${raw}" is not a full model name. Use ${options}.`
    : `"${raw}" is not a full model name. Use one of ${options}.`;
}

export function resolveModelDescriptor(modelRef: string): ModelDescriptor | undefined {
  const normalized = modelRef.trim();
  if (!normalized.length) return undefined;
  return getModelById(normalized) ?? resolveModelAlias(normalized);
}

/**
 * Normalize a free-form model reference to a canonical registry id when possible.
 * Accepts aliases and mixed casing; returns undefined when unknown or blank.
 * When `providerHint` is set, ambiguous refs (e.g. bare Codex runtime names) resolve like the chat runtime.
 */
export function resolveModelSlug(modelRef: string, providerHint?: ModelProviderGroup): string | undefined {
  const normalized = modelRef.trim();
  if (!normalized.length) return undefined;
  if (providerHint) {
    const direct = getModelById(normalized);
    if (direct && !direct.deprecated && matchesProviderGroup(direct, providerHint)) {
      return direct.id;
    }
    return resolveModelDescriptorForProvider(normalized, providerHint)?.id;
  }
  return resolveModelDescriptor(normalized)?.id;
}

function matchesProviderGroup(
  descriptor: ModelDescriptor,
  providerHint?: ModelProviderGroup,
): boolean {
  if (!providerHint) return true;
  return resolveProviderGroupForModel(descriptor) === providerHint;
}

export function resolveModelDescriptorForProvider(
  modelRef: string | null | undefined,
  providerHint?: ModelProviderGroup,
): ModelDescriptor | undefined {
  const raw = String(modelRef ?? "").trim();
  if (!raw.length) return undefined;

  // Dynamic local / OpenCode ids can be case-sensitive; try the raw ref before
  // lowercasing so paths like `lmstudio/Qwen/...` are not corrupted.
  const caseSensitive = getModelById(raw);
  if (caseSensitive && !caseSensitive.deprecated && matchesProviderGroup(caseSensitive, providerHint)) {
    return caseSensitive;
  }

  const normalized = raw.toLowerCase();
  const exactId = getModelById(normalized);
  if (exactId && !exactId.deprecated && matchesProviderGroup(exactId, providerHint)) {
    return exactId;
  }

  const candidates = curatedRows().filter((descriptor) => {
    if (descriptor.deprecated) return false;
    if (!matchesProviderGroup(descriptor, providerHint)) return false;
    return descriptor.id.toLowerCase() === normalized
      || descriptor.shortId.toLowerCase() === normalized
      || descriptor.providerModelId.toLowerCase() === normalized
      || (descriptor.aliases ?? []).some((alias) => alias.trim().toLowerCase() === normalized);
  });
  if (!candidates.length) {
    if (providerHint === "cursor") {
      const prefixed = normalized.includes("/") ? normalized : `cursor/${normalized}`;
      const direct = getModelById(prefixed);
      if (direct && !direct.deprecated) return direct;
    }
    if (providerHint === "droid") {
      const prefixed = normalized.includes("/") ? normalized : `droid/${normalized}`;
      const direct = getModelById(prefixed);
      if (direct && !direct.deprecated) return direct;
    }
    if (providerHint === "muse") {
      // A bare Muse model id (`muse-spark-1.4`) from a live list or a CLI
      // session log: the curated row if there is one, else the live row.
      const live = resolveMuseModelDescriptor(raw)
        ?? (normalized.startsWith("muse/") ? getModelById(normalized) : undefined);
      if (live && !live.deprecated) return live;
    }
    return undefined;
  }

  const exactShortId = candidates.find((descriptor) => descriptor.shortId.toLowerCase() === normalized);
  if (exactShortId) return exactShortId;

  const exactSdkMatch = candidates
    .filter((descriptor) => descriptor.providerModelId.toLowerCase() === normalized)
    .sort((left, right) => Number(left.isCliWrapped) - Number(right.isCliWrapped))[0];
  if (exactSdkMatch) return exactSdkMatch;

  return candidates[0];
}

export function resolveModelIdForProvider(
  modelRef: string | null | undefined,
  providerHint?: ModelProviderGroup,
): string | undefined {
  return resolveModelDescriptorForProvider(modelRef, providerHint)?.id;
}

/**
 * The runtime that owns a descriptor's CLI.
 *
 * `isCliWrapped` is the gate, not the family: OpenCode routes xAI and Moonshot
 * models too, and those descriptors share a family with the Grok and Kimi CLI
 * rows. Only the CLI-wrapped ones belong to a provider runtime.
 */
export function resolveCliProviderForModel(
  descriptor: ModelDescriptor,
): "claude" | "codex" | "muse" | "cursor" | "droid" | "pi" | "qwen" | "kimi" | "grok" | "copilot" | "devin" | "antigravity" | null {
  if (descriptor.providerRoute === "pi-sdk") return "pi";
  if (descriptor.providerRoute === "copilot-sdk") return "copilot";
  if (!descriptor.isCliWrapped) return null;
  if (descriptor.family === "muse") return "muse";
  if (descriptor.family === "cursor") return "cursor";
  if (descriptor.family === "factory") return "droid";
  if (descriptor.family === "qwen") return "qwen";
  if (descriptor.family === "moonshot") return "kimi";
  if (descriptor.family === "xai") return "grok";
  if (descriptor.family === "github-copilot") return "copilot";
  if (descriptor.family === "devin") return "devin";
  if (descriptor.family === "antigravity") return "antigravity";
  if (descriptor.family === "anthropic") return "claude";
  if (descriptor.family === "openai") return "codex";
  return null;
}

/**
 * Resolve a model descriptor to its provider group ("claude" | "codex" | "cursor" | "droid" | "opencode").
 * Native provider models map to their runtime; OpenCode-backed and local API models map to "opencode".
 */
export function resolveProviderGroupForModel(
  descriptor: ModelDescriptor,
): ModelProviderGroup {
  if (descriptor.providerRoute === "pi-sdk") return "pi";
  if (descriptor.family === "cursor") return "cursor";
  return resolveCliProviderForModel(descriptor) ?? "opencode";
}

/**
 * Resolve the chat session provider and model ref for a model descriptor.
 * Native models route to their provider runtime; everything else goes through the OpenCode runtime.
 */
export function resolveChatProviderForDescriptor(
  descriptor: ModelDescriptor,
): { provider: ModelProviderGroup; model: string } {
  const provider = resolveProviderGroupForModel(descriptor);
  return { provider, model: getRuntimeModelRefForDescriptor(descriptor, provider) };
}

/** Providers whose CLI or SDK takes the model's own `providerModelId`, not the ADE `id`. */
const PROVIDER_MODEL_ID_IS_RUNTIME_REF: ReadonlySet<ModelProviderGroup> = new Set<ModelProviderGroup>([
  "claude",
  "codex",
  "muse",
  "cursor",
  "droid",
  "pi",
  "qwen",
  "kimi",
  "grok",
  "copilot",
  "devin",
  "antigravity",
]);

export function getRuntimeModelRefForDescriptor(
  descriptor: ModelDescriptor,
  providerHint?: ModelProviderGroup,
): string {
  const provider = providerHint ?? resolveProviderGroupForModel(descriptor);
  if (PROVIDER_MODEL_ID_IS_RUNTIME_REF.has(provider)) {
    return descriptor.providerModelId;
  }
  return descriptor.id;
}

export function classifyWorkerExecutionPath(
  descriptor: ModelDescriptor,
): WorkerExecutionPath {
  // Pi has both a tracked native CLI and an isolated SDK chat runtime. This
  // helper describes the chat execution path, so keep Pi on the SDK side
  // even though resolveCliProviderForModel() must route its CLI launches.
  if (descriptor.providerRoute === "pi-sdk") return "api";
  if (resolveCliProviderForModel(descriptor)) return "cli";
  if (descriptor.authTypes.includes("local")) return "local";
  return "api";
}

/** The family each CLI-wrapped provider's curated rows carry. A row must be CLI-wrapped to belong to it. */
const CLI_WRAPPED_FAMILY_BY_PROVIDER: Partial<Record<ModelProviderGroup, ProviderFamily>> = {
  claude: "anthropic",
  codex: "openai",
  muse: "muse",
  droid: "factory",
  qwen: "qwen",
  kimi: "moonshot",
  grok: "xai",
  copilot: "github-copilot",
  devin: "devin",
  antigravity: "antigravity",
};

/** Providers whose picker keeps the registry's own order instead of hoisting the default. */
const REGISTRY_ORDER_PROVIDERS: ReadonlySet<ModelProviderGroup> = new Set<ModelProviderGroup>(["claude", "codex", "muse"]);

function listProviderModelsInternal(provider: ModelProviderGroup): ModelDescriptor[] {
  if (provider === "pi") return getDynamicPiModelDescriptors();
  const cliFamily = CLI_WRAPPED_FAMILY_BY_PROVIDER[provider];
  const curated = curatedRows().filter((descriptor) => {
    if (descriptor.deprecated) return false;
    if (cliFamily) return descriptor.isCliWrapped && descriptor.family === cliFamily;
    if (provider === "cursor") return descriptor.family === "cursor";
    return !descriptor.isCliWrapped;
  });
  // Curated rows first (with the efforts a live session reported), then the
  // live models the registry does not curate. The replacer folds every live
  // report of a curated model into its curated row, so this cannot duplicate
  // a model. Once the provider has named its models, curated rows are only
  // shown when it named them: the curated table is the offline fallback, not
  // a second catalog that drifts behind the provider's server.
  if (isLiveModelProviderGroup(provider)) {
    const reported = liveAcpReportsByProvider.get(provider);
    const shownCurated = hasLiveAcpModelCatalog(provider)
      ? curated.filter((descriptor) => reported?.has(descriptor.id))
      : curated;
    // A Devin family row shown under its release's name stands for that
    // release, so the release is not listed twice.
    const standsFor = provider === "devin"
      ? new Set(shownCurated.map((row) => devinReleaseRowByCuratedId.get(row.id)?.id).filter(Boolean))
      : null;
    const live = getDynamicAcpModelDescriptors(provider);
    return [...shownCurated, ...(standsFor?.size ? live.filter((row) => !standsFor.has(row.id)) : live)];
  }
  return curated;
}

function parseVersionSegments(value: string): number[] {
  const match = value.match(/gpt-(\d+(?:\.\d+)*)/i);
  if (!match?.[1]) return [];
  return match[1]
    .split(".")
    .map((part) => Number(part))
    .filter((part) => Number.isFinite(part));
}

function compareVersionSegmentsDesc(left: number[], right: number[]): number {
  const maxLength = Math.max(left.length, right.length);
  for (let index = 0; index < maxLength; index += 1) {
    const leftValue = left[index] ?? 0;
    const rightValue = right[index] ?? 0;
    if (leftValue !== rightValue) return rightValue - leftValue;
  }
  return 0;
}

function pickPreferredModel(
  models: ModelDescriptor[],
  predicates: Array<(model: ModelDescriptor) => boolean>,
): ModelDescriptor | undefined {
  for (const predicate of predicates) {
    const match = models.find(predicate);
    if (match) return match;
  }
  return models[0];
}

function pickDefaultClaudeModel(models: ModelDescriptor[]): ModelDescriptor | undefined {
  return pickPreferredModel(models, [
    (model) =>
      model.id === "anthropic/claude-fable-5-2"
      || /fable-5-2|fable 5\.2/i.test(`${model.displayName} ${model.providerModelId}`),
    (model) =>
      model.id === "anthropic/claude-fable-5-1"
      || /fable-5-1|fable 5\.1/i.test(`${model.displayName} ${model.providerModelId}`),
    (model) => /\bfable\b/i.test(model.displayName) || /\bfable\b/i.test(model.providerModelId),
    (model) => /\bsonnet\b/i.test(model.displayName) || /\bsonnet\b/i.test(model.providerModelId),
    (model) => /\bopus\b/i.test(model.displayName) || /\bopus\b/i.test(model.providerModelId),
    (model) => /\bhaiku\b/i.test(model.displayName) || /\bhaiku\b/i.test(model.providerModelId),
  ]);
}

function pickDefaultCodexModel(models: ModelDescriptor[]): ModelDescriptor | undefined {
  const sol = models
    .filter((model) => /gpt-\d+(?:\.\d+)*-sol$/i.test(model.providerModelId))
    .sort((left, right) => compareVersionSegmentsDesc(
      parseVersionSegments(left.providerModelId),
      parseVersionSegments(right.providerModelId),
    ));
  if (sol[0]) return sol[0];
  const standard = models
    .filter((model) => /gpt-\d+(?:\.\d+)*(?:-codex)?$/i.test(model.id) || /gpt-\d+(?:\.\d+)*$/i.test(model.providerModelId))
    .sort((left, right) => {
      const versionCompare = compareVersionSegmentsDesc(
        parseVersionSegments(left.id),
        parseVersionSegments(right.id),
      );
      if (versionCompare !== 0) return versionCompare;
      return left.displayName.localeCompare(right.displayName);
    });
  if (standard[0]) return standard[0];
  return pickPreferredModel(models, [
    (model) => /codex-mini/i.test(model.providerModelId),
    (model) => /spark/i.test(model.providerModelId),
  ]);
}

function pickDefaultOpenCodeModel(models: ModelDescriptor[]): ModelDescriptor | undefined {
  return pickPreferredModel(models, [
    (model) => model.family === "openai" && /\bgpt-5\.4\b/i.test(`${model.displayName} ${model.providerModelId}`),
    (model) => model.id === "opencode/anthropic/claude-fable-5-2" || (model.family === "anthropic" && /fable-5-2|fable 5\.2/i.test(`${model.displayName} ${model.providerModelId}`)),
    (model) => model.id === "opencode/anthropic/claude-fable-5-1" || (model.family === "anthropic" && /fable-5-1|fable 5\.1/i.test(`${model.displayName} ${model.providerModelId}`)),
    (model) => model.family === "anthropic" && /\bfable\b/i.test(`${model.displayName} ${model.providerModelId}`),
    (model) => model.id === "opencode/anthropic/claude-sonnet-5" || (model.family === "anthropic" && model.providerRoute === "opencode"),
    (model) => model.family === "anthropic" && /\bsonnet\b/i.test(model.displayName),
    (model) => model.family === "anthropic",
    (model) => model.family === "openai",
  ]);
}

/** Default when choosing among Cursor SDK models (prefers Auto, then Sonnet, Composer, GPT-5.4). */
export function pickDefaultCursorDescriptorFromCliList(models: ModelDescriptor[]): ModelDescriptor | undefined {
  return pickPreferredModel(models, [
    (m) => m.providerModelId === "auto",
    (m) => /fable/i.test(m.providerModelId) || /fable/i.test(m.displayName),
    (m) => /sonnet/i.test(m.providerModelId) || /sonnet/i.test(m.displayName),
    (m) => /composer/i.test(m.providerModelId),
    (m) => /gpt-5\.4/i.test(m.providerModelId),
  ]);
}

export function pickDefaultDroidDescriptorFromCliList(models: ModelDescriptor[]): ModelDescriptor | undefined {
  return pickPreferredModel(models, [
    (m) => /fable/i.test(m.providerModelId) || /fable/i.test(m.displayName),
    (m) => /sonnet/i.test(m.providerModelId) || /sonnet/i.test(m.displayName),
    (m) => /opus/i.test(m.providerModelId),
    (m) => /gpt-5\.1-codex/i.test(m.providerModelId),
    (m) => /codex/i.test(m.providerModelId),
  ]);
}

function pickDefaultModelForProvider(
  provider: ModelProviderGroup,
  models: ModelDescriptor[],
): ModelDescriptor | undefined {
  for (const id of activeProviderDefaults.get(provider) ?? []) {
    const match = models.find((model) => model.id === id);
    if (match) return match;
  }
  if (provider === "claude") return pickDefaultClaudeModel(models);
  if (provider === "codex") return pickDefaultCodexModel(models);
  if (provider === "cursor") return pickDefaultCursorDescriptorFromCliList(models);
  if (provider === "droid") return pickDefaultDroidDescriptorFromCliList(models);
  if (provider === "pi") return models[0];
  if (provider === "muse") return models.find((model) => model.id === MUSE_DEFAULT_MODEL_ID) ?? models[0];
  // The ACP providers ship a short curated list in registry order, so the first
  // row is already the one ADE wants selected. Restating a preference here
  // would be a second place to keep in step with the list itself.
  if (provider === "qwen") {
    // Custom models the Qwen CLI already has (a local OpenAI-compatible
    // server, OpenRouter, DashScope) outrank the curated Alibaba rows, because
    // those curated ids 502 on a proxy that does not serve them.
    const discovered = getDynamicAcpModelDescriptors("qwen")[0];
    if (discovered) return models.find((model) => model.id === discovered.id) ?? models[0];
    return models[0];
  }
  if (provider === "copilot") return models.find((model) => model.providerModelId === "auto") ?? models[0];
  if (provider === "kimi" || provider === "grok" || provider === "devin" || provider === "antigravity") {
    return models[0];
  }
  return pickDefaultOpenCodeModel(models);
}

export function getDefaultModelDescriptor(
  provider: ModelProviderGroup,
): ModelDescriptor | undefined {
  const models = listProviderModelsInternal(provider);
  if (provider === "cursor" && models.length === 0) {
    return pickDefaultCursorDescriptorFromCliList([createDynamicCursorCliModelDescriptor("auto", "Auto")]);
  }
  if (provider === "droid" && models.length === 0) {
    return pickDefaultDroidDescriptorFromCliList([
      createDynamicDroidCliModelDescriptor("claude-sonnet-4-5-20250929"),
    ]);
  }
  return pickDefaultModelForProvider(provider, models);
}

/**
 * The app-wide default model: what ADE picks when nothing names a provider
 * (a new automation, a batch launch, a chat whose model vanished). The
 * manifest owns it so it can move without a release.
 */
export function getAppDefaultModelDescriptor(): ModelDescriptor | undefined {
  for (const id of activeAppDefaults) {
    const descriptor = byId.get(id);
    if (descriptor && !descriptor.deprecated) return descriptor;
  }
  return getDefaultModelDescriptor("claude") ?? getDefaultModelDescriptor("codex");
}

/**
 * The free models a new chat prefers when nothing is signed in, from the
 * manifest's `defaults.free`, else ADE's own fallback (`shared/freeModels.ts`).
 * Ids only: free models live in OpenCode's live list, not in this registry.
 */
export const FREE_MODEL_FALLBACK_DEFAULT_ID = "opencode/opencode/big-pickle";

export function getFreeModelDefaultIds(): string[] {
  return activeFreeDefaults.length ? [...activeFreeDefaults] : [FREE_MODEL_FALLBACK_DEFAULT_ID];
}

/**
 * Is every model this provider offers a preview-tier one?
 *
 * The tier lives on the model descriptors, not on a provider table, so this is
 * the single source Settings reads for its Preview chip — the catalog would
 * answer the same question from a cached copy that can be a refresh behind.
 */
export function providerTierIsPreview(provider: ModelProviderGroup): boolean {
  const models = listProviderModelsInternal(provider);
  return models.length > 0 && models.every((model) => model.previewTier === true);
}

/**
 * A provider's own model for a name its CLI recorded. Pi records
 * `openai/gpt-5.2`, which also names a Codex model, while ADE registers the Pi
 * row as `pi/<profile>/openai/gpt-5.2`; only this provider's rows are searched.
 */
export function findProviderModelByRecordedName(
  provider: ModelProviderGroup,
  recorded: string | null | undefined,
): ModelDescriptor | undefined {
  const name = String(recorded ?? "").trim().toLowerCase();
  if (!name) return undefined;
  const models = listModelDescriptorsForProvider(provider).filter((model) => !model.deprecated);
  return models.find((model) => model.providerModelId?.toLowerCase() === name)
    ?? models.find((model) => model.id.toLowerCase().endsWith(`/${name}`));
}

export function listModelDescriptorsForProvider(
  provider: ModelProviderGroup,
): ModelDescriptor[] {
  const models = listProviderModelsInternal(provider);
  // Claude and Codex have a curated registry order that IS the picker order on
  // every surface (Settings, the desktop picker catalog). Do not hoist
  // the provider default here: the two CLI providers already agree with each
  // other, and promoting the default split the picker from Settings. Every other
  // provider still leads with its default, which for most of them is the first
  // curated row anyway.
  if (REGISTRY_ORDER_PROVIDERS.has(provider)) return models;
  const preferred = pickDefaultModelForProvider(provider, models);
  if (!preferred) return models;
  return [preferred, ...models.filter((model) => model.id !== preferred.id)];
}

/**
 * List ACP models after applying a provider's own configured model list.
 *
 * Qwen's CLI can point at any OpenAI-compatible endpoint, so its
 * `settings.json` is a stronger catalog than ADE's short Alibaba fallback
 * rows. Dynamic rows reported by a live session remain visible; only curated
 * rows are removed when the provider has explicitly configured models.
 */
export function listAcpModelDescriptorsForProvider(
  provider: AcpModelProviderGroup,
  options?: { configuredModelIds?: readonly string[] },
): ModelDescriptor[] {
  const models = listModelDescriptorsForProvider(provider);
  const configuredIds = (options?.configuredModelIds ?? [])
    .map((modelId) => modelId.trim())
    .filter(Boolean)
    .map((modelId) => acpRegistryIdFor(provider, modelId));
  if (!configuredIds.length) return models;

  const configured = new Set(configuredIds);
  return models.filter((model) => !byId.has(model.id) || configured.has(model.id));
}

// ---------------------------------------------------------------------------
// Runtime enrichment — mutate existing entries in-place with fresh data
// ---------------------------------------------------------------------------

export type ModelEnrichment = {
  contextWindow?: number;
  maxOutputTokens?: number;
  capabilities?: Partial<ModelCapabilities>;
};

/**
 * Enrich existing registry entries in-place with fresh data (e.g. from models.dev).
 * Only updates fields that are provided and truthy.
 */
export function enrichModelRegistry(enrichments: Map<string, ModelEnrichment>): number {
  let updated = 0;
  for (const descriptor of MODEL_REGISTRY) {
    const enrichment = enrichments.get(descriptor.providerModelId);
    if (!enrichment) continue;

    if (enrichment.contextWindow && enrichment.contextWindow > 0) {
      descriptor.contextWindow = enrichment.contextWindow;
    }
    if (enrichment.maxOutputTokens && enrichment.maxOutputTokens > 0) {
      descriptor.maxOutputTokens = enrichment.maxOutputTokens;
    }
    if (enrichment.capabilities) {
      Object.assign(descriptor.capabilities, enrichment.capabilities);
    }
    updated++;
  }
  // A served row that carries live efforts is a copy; it takes the new data too.
  if (updated) rebuildCuratedAcpLiveRows();
  return updated;
}

// ---------------------------------------------------------------------------
// Pricing helpers
// ---------------------------------------------------------------------------

/**
 * Get pricing for a model by its providerModelId (e.g. "claude-sonnet-5").
 * Returns per-million-token pricing. Checks dynamic overrides first,
 * then falls back to the static pricing in MODEL_REGISTRY.
 */
export function getModelPricing(providerModelId: string): { input: number; output: number } | undefined {
  const override = _dynamicPricingOverrides[providerModelId];
  if (override) return override;
  const model = bySdkModelId.get(providerModelId);
  if (model?.inputPricePer1M != null && model?.outputPricePer1M != null) {
    return { input: model.inputPricePer1M, output: model.outputPricePer1M };
  }
  return undefined;
}

/**
 * The price this build (or the model manifest) states for a model, ignoring
 * models.dev overrides. Usage cost reads models.dev through its own dated
 * cache; falling back to an undated override would keep stale rates alive.
 */
export function getModelListPrice(
  providerModelId: string,
): { input: number; output: number; cacheRead?: number } | undefined {
  // Runtimes share wire ids (Codex and Copilot both run `gpt-5.4`), and the
  // one-per-id index keeps whichever row came last. Take the first row that
  // actually states a price.
  const model = MODEL_REGISTRY.find((entry) =>
    entry.providerModelId === providerModelId
    && entry.inputPricePer1M != null
    && entry.outputPricePer1M != null);
  if (!model) return undefined;
  return {
    input: model.inputPricePer1M!,
    output: model.outputPricePer1M!,
    ...(model.cacheReadPricePer1M != null ? { cacheRead: model.cacheReadPricePer1M } : {}),
  };
}

/** Dynamic pricing overrides — merged from models.dev at runtime */
const _dynamicPricingOverrides: Record<string, { input: number; output: number }> = {};

/**
 * Merge dynamic pricing updates (e.g. from models.dev) into the pricing system.
 * Returns the number of entries updated.
 */
export function updateModelPricingInRegistry(updates: Record<string, { input: number; output: number }>): number {
  let count = 0;
  for (const [modelId, pricing] of Object.entries(updates)) {
    if (pricing.input >= 0 && pricing.output >= 0) {
      _dynamicPricingOverrides[modelId] = pricing;
      count++;
    }
  }
  return count;
}
