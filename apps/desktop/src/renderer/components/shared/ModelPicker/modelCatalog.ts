import {
  adoptHostModelManifest,
  createDynamicDroidCliModelDescriptor,
  createDynamicOpenCodeModelDescriptor,
  getModelById,
  LOCAL_PROVIDER_LABELS,
  MODEL_REGISTRY,
  getLocalModelIdTail,
  modelRegistryGeneration,
  parseDynamicDroidModelRef,
  parseDynamicOpenCodeModelRef,
  parseLocalProviderFromModelId,
  resolveModelDescriptor,
  type ModelDescriptor,
  type ProviderFamily,
} from "../../../../shared/modelRegistry";
import type { ProviderGroupKey } from "../../../../shared/modelCatalog";
import type {
  AgentChatModelCatalog,
  AgentChatModelCatalogArgs,
  OpenProjectBinding,
  PersonalChatCallResponse,
} from "../../../../shared/types";
import { PROVIDER_BADGE_COLORS } from "../providerModelSelectorGrouping";
import {
  DEFAULT_RUNTIME_CATALOG_SCOPE,
  getSharedRuntimeCatalog,
  isPersonalChatCatalogScopeKey,
  clearRuntimeCatalogScopeDescriptors,
  peekRuntimeCatalogScopeDescriptors,
  peekRuntimeCatalogScopeParse,
  rememberRuntimeCatalogScopeParse,
  runtimeCatalogScopeDescriptors,
} from "./runtimeCatalogCache";
import { BRAND } from "../../../../shared/brand";

export { PERSONAL_CHAT_CATALOG_SCOPE, personalChatCatalogScopeKey, isPersonalChatCatalogScopeKey } from "./runtimeCatalogCache";

/**
 * Parse this scope's loaded runtime catalog into its descriptor map.
 *
 * The map is normally built by the ModelPicker (or harness reach). Surfaces that
 * only READ it — the composer's `@model` menu and the model chip — otherwise
 * fell through to the static registry descriptor, which has no OpenCode
 * inventory and therefore no reasoning tiers. Call before resolving a model so
 * an OpenCode/DeepSeek chip keeps the tiers the catalog reported.
 */
export function ensureRuntimeCatalogDescriptors(
  scopeKey: string = DEFAULT_RUNTIME_CATALOG_SCOPE,
  force = false,
): void {
  const catalog = getSharedRuntimeCatalog(scopeKey);
  if (!catalog) return;
  if (!force) {
    const existing = peekRuntimeCatalogScopeDescriptors(scopeKey);
    if (existing && existing.size > 0) return;
  }
  descriptorsFromAgentChatModelCatalog(catalog, undefined, scopeKey);
}

/** True when the runtime catalog lists at least one model marked available. */
export function agentChatModelCatalogHasAvailableModels(
  catalog: AgentChatModelCatalog | null | undefined,
): boolean {
  if (!catalog) return false;
  for (const group of catalog.groups ?? []) {
    for (const provider of group.providers ?? []) {
      for (const subsection of provider.subsections ?? []) {
        for (const model of subsection.models ?? []) {
          if (model.isAvailable) return true;
        }
      }
    }
  }
  return false;
}

function unwrapPersonalChatResult<T>(response: PersonalChatCallResponse | T): T {
  if (response && typeof response === "object" && "result" in response) {
    return (response as PersonalChatCallResponse).result as T;
  }
  return response as T;
}

/**
 * Fetch a model catalog from the runtime that owns the surface: personal Chats
 * reads the hidden machine chat runtime; every other surface reads the bound
 * project runtime (optionally via a foreign pin).
 */
type PersonalCatalogReader = (args: AgentChatModelCatalogArgs) => Promise<AgentChatModelCatalog>;
const personalCatalogReaders = new Map<string, PersonalCatalogReader>();

/**
 * A personal chat pane on a chosen machine reads its catalog through that
 * machine. Registered under the pane's catalog bucket, so a read or a Refresh
 * any surface starts for that bucket (the picker) goes to the same machine,
 * not the window's. Returns the unregister function.
 */
export function registerPersonalCatalogReader(scopeKey: string, reader: PersonalCatalogReader): () => void {
  personalCatalogReaders.set(scopeKey, reader);
  return () => {
    if (personalCatalogReaders.get(scopeKey) === reader) personalCatalogReaders.delete(scopeKey);
  };
}

export async function requestModelCatalog(
  args: AgentChatModelCatalogArgs,
  options: {
    catalogScopeKey: string;
    pin?: OpenProjectBinding | null;
  },
): Promise<AgentChatModelCatalog> {
  if (isPersonalChatCatalogScopeKey(options.catalogScopeKey)) {
    // A pane bound to a machine names its reader; that machine's directory is
    // not adopted, the same rule as a pinned machine below.
    const reader = personalCatalogReaders.get(options.catalogScopeKey);
    if (reader) return await reader(args ?? {});
    const bridge = window.ade?.personalChats?.call;
    if (typeof bridge !== "function") {
      throw new Error(`Personal chats are not available in this ${BRAND.NAME} runtime.`);
    }
    const response = await bridge({ action: "modelCatalog", args: args ?? {} });
    return adoptCatalogModelManifest(unwrapPersonalChatResult<AgentChatModelCatalog>(response));
  }
  const bridge = window.ade?.agentChat?.modelCatalog;
  if (typeof bridge !== "function") {
    throw new Error(`Agent chat model catalog is not available in this ${BRAND.NAME} runtime.`);
  }
  const pin = options.pin ?? null;
  if (pin) {
    // A pinned (foreign) machine's rows already live in its own catalog scope;
    // only the primary host drives the process-wide registry, so two hosts on
    // different ADE versions cannot overwrite each other's directory.
    return await bridge(args ?? {}, pin);
  }
  return adoptCatalogModelManifest(await bridge(args ?? {}));
}

/** Overlay the primary host's model directory before any picker reads the registry. */
function adoptCatalogModelManifest(catalog: AgentChatModelCatalog): AgentChatModelCatalog {
  adoptHostModelManifest(catalog?.modelManifest);
  return catalog;
}

export function resetRuntimeCatalogDescriptorCacheForTests(): void {
  clearRuntimeCatalogScopeDescriptors();
}

/**
 * A catalog descriptor states machine-specific facts — reasoning tiers, context
 * window, availability — so it is only ever read from the machine that reported
 * it. There is deliberately NO fallback to another machine's bucket: answering
 * a miss with the bound machine's descriptor is exactly the cross-machine leak
 * this bucketing exists to prevent (it would hand a composer on machine B the
 * thinking-level ladder machine A reported for the same model id). A miss falls
 * through to the static registry, and past that to an unknown-model placeholder
 * — correct-but-generic beats confident-and-wrong.
 */
export function getRuntimeCatalogModelDescriptor(
  modelId: string | null | undefined,
  scopeKey: string = DEFAULT_RUNTIME_CATALOG_SCOPE,
): ModelDescriptor | undefined {
  const id = modelId?.trim();
  if (!id) return undefined;
  return peekRuntimeCatalogScopeDescriptors(scopeKey)?.get(id);
}

export function resolveModelDescriptorWithRuntimeCatalog(
  modelId: string | null | undefined,
  scopeKey: string = DEFAULT_RUNTIME_CATALOG_SCOPE,
): ModelDescriptor | undefined {
  const id = modelId?.trim();
  if (!id) return undefined;
  return getRuntimeCatalogModelDescriptor(id, scopeKey) ?? resolveModelDescriptor(id);
}

/** `resolveModelDescriptorWithRuntimeCatalog`, then the registry by exact id (a model the catalog and its aliases don't name). */
export function resolveScopedModelDescriptor(
  modelId: string | null | undefined,
  scopeKey: string,
): ModelDescriptor | undefined {
  const id = modelId?.trim();
  if (!id) return undefined;
  return resolveModelDescriptorWithRuntimeCatalog(id, scopeKey) ?? getModelById(id);
}

export function createUnknownModelPlaceholder(modelId: string): ModelDescriptor {
  const openCode = parseDynamicOpenCodeModelRef(modelId);
  if (openCode) {
    return createDynamicOpenCodeModelDescriptor(openCode.modelId);
  }
  if (modelId.startsWith("cursor/")) {
    const tail = modelId.slice("cursor/".length);
    return {
      id: modelId,
      shortId: tail || modelId,
      displayName: tail || modelId,
      family: "cursor",
      authTypes: ["api-key"],
      contextWindow: 0,
      maxOutputTokens: 0,
      capabilities: { tools: true, vision: false, reasoning: false, streaming: true },
      color: "#A78BFA",
      providerRoute: "cursor-sdk",
      providerModelId: tail || modelId,
      cliCommand: "cursor",
      isCliWrapped: false,
    };
  }
  const droidCli = parseDynamicDroidModelRef(modelId);
  if (droidCli) {
    return createDynamicDroidCliModelDescriptor(droidCli.providerModelId);
  }
  const localProvider = parseLocalProviderFromModelId(modelId);
  if (localProvider) {
    const shortId = getLocalModelIdTail(modelId, localProvider) || modelId;
    const brand = LOCAL_PROVIDER_LABELS[localProvider];
    return {
      id: modelId,
      shortId,
      displayName: shortId,
      family: localProvider,
      authTypes: ["local"],
      contextWindow: 0,
      maxOutputTokens: 0,
      capabilities: { tools: false, vision: false, reasoning: false, streaming: true },
      color: PROVIDER_BADGE_COLORS[localProvider] ?? "#64748B",
      providerRoute: "openai-compatible",
      providerModelId: shortId,
      isCliWrapped: false,
      discoverySource: localProvider === "lmstudio" ? "lmstudio-openai" : localProvider,
      harnessProfile: "guarded",
      aliases: brand ? [brand] : [],
    };
  }
  return {
    id: modelId,
    shortId: modelId,
    displayName: modelId,
    family: "openrouter",
    authTypes: ["api-key"],
    contextWindow: 0,
    maxOutputTokens: 0,
    capabilities: { tools: false, vision: false, reasoning: false, streaming: false },
    color: "#6B7280",
    providerRoute: "unknown",
    providerModelId: modelId,
    isCliWrapped: false,
  };
}

/**
 * Models reached via the OpenCode runtime are family-mapped for picker display:
 * - Local-provider models (lmstudio, ollama) keep their native family so they
 *   appear in their own rail entry, not lumped under OpenCode. Routing through
 *   OpenCode is an implementation detail; semantically the user thinks of these
 *   as LM Studio / Ollama models.
 * - Cloud-provider models routed through OpenCode (e.g. anthropic-via-opencode)
 *   get rebucketed to family "opencode" so they group under the OpenCode rail
 *   alongside other OpenCode-routed providers. openCodeProviderId stays intact
 *   for the sub-provider header + row logo.
 */
function rebucketOpenCodeFamily(model: ModelDescriptor): ModelDescriptor {
  if (model.providerRoute !== "opencode") return model;
  if (model.family === "opencode") return model;
  // Local providers retain their own family so they get their own rail.
  if (model.family === "lmstudio" || model.family === "ollama") return model;
  return { ...model, family: "opencode" };
}

export function mergeSelectorModels(
  availableModelIds?: string[],
  selectedModelId?: string,
  filter?: (model: ModelDescriptor) => boolean,
  catalogMode: "all" | "available-only" = "all",
  scopeKey: string = DEFAULT_RUNTIME_CATALOG_SCOPE,
): ModelDescriptor[] {
  const merged = new Map<string, ModelDescriptor>();
  const selectedId = String(selectedModelId ?? "").trim();
  const availableIdSet = new Set(
    (availableModelIds ?? [])
      .map((entry) => String(entry ?? "").trim())
      .filter(Boolean),
  );
  if (catalogMode === "all") {
    for (const model of MODEL_REGISTRY) {
      if (model.deprecated) continue;
      if (filter && !filter(model)) continue;
      merged.set(model.id, rebucketOpenCodeFamily(model));
    }
  }

  for (const rawId of availableIdSet) {
    const descriptor = resolveModelDescriptorWithRuntimeCatalog(rawId, scopeKey);
    if (descriptor) {
      if (descriptor.deprecated) continue;
      if (filter && !filter(descriptor)) continue;
      merged.set(descriptor.id, rebucketOpenCodeFamily(descriptor));
    } else {
      const placeholder = createUnknownModelPlaceholder(rawId);
      if (filter && !filter(placeholder)) continue;
      merged.set(placeholder.id, rebucketOpenCodeFamily(placeholder));
    }
  }

  if (selectedId && !merged.has(selectedId)) {
    const selectedDescriptor = resolveModelDescriptorWithRuntimeCatalog(selectedId, scopeKey);
    if (selectedDescriptor && !selectedDescriptor.deprecated && (!filter || filter(selectedDescriptor))) {
      merged.set(selectedDescriptor.id, rebucketOpenCodeFamily(selectedDescriptor));
    } else if (!selectedDescriptor) {
      const placeholder = createUnknownModelPlaceholder(selectedId);
      if (!filter || filter(placeholder)) {
        merged.set(placeholder.id, rebucketOpenCodeFamily(placeholder));
      }
    }
  }
  return [...merged.values()];
}

export type RuntimeCatalogModelDescriptor = ModelDescriptor & {
  subProvider?: string;
  subProviderKey?: string;
  catalogGroupKey?: string;
  catalogAvailable?: boolean;
  catalogRequiresConfiguration?: boolean;
};

const RUNTIME_CATALOG_AUTHORITATIVE_FAMILIES: readonly ProviderFamily[] = [
  "qwen",
  "moonshot",
  "xai",
  "github-copilot",
  "antigravity",
  // Codex is not ACP, but its app server's `model/list` is the same kind of
  // live verdict: a registry row it does not report cannot run on the account.
  "openai",
];

/**
 * Remove static fallback rows once a live catalog has reported the models
 * that provider can actually reach. Unauthenticated providers keep their
 * curated rows (so the picker can still explain how to connect), while a
 * connected provider such as Qwen no longer defaults to a stale catalog row,
 * and Codex no longer shows retired or not-yet-enabled rows in a second tab.
 */
export function filterFallbackModelsToRuntimeCatalog(
  models: readonly ModelDescriptor[],
  catalogModels: readonly RuntimeCatalogModelDescriptor[],
): ModelDescriptor[] {
  const availableByFamily = new Map<ProviderFamily, Set<string>>();
  for (const model of catalogModels) {
    if (
      model.catalogAvailable !== true
      || !RUNTIME_CATALOG_AUTHORITATIVE_FAMILIES.includes(model.family)
    ) {
      continue;
    }
    const family = model.family;
    const ids = availableByFamily.get(family) ?? new Set<string>();
    ids.add(model.id);
    availableByFamily.set(family, ids);
  }

  if (availableByFamily.size === 0) return [...models];
  return models.filter((model) => {
    const available = availableByFamily.get(model.family);
    return !available || available.has(model.id);
  });
}

/**
 * Catalog group key -> the provider family the picker rails are keyed on.
 * Exhaustive over `ProviderGroupKey`, so a new provider group cannot land here
 * as an unlabelled OpenCode row: adding one is a compile error until it names
 * its family.
 */
const PICKER_FAMILY_BY_CATALOG_GROUP: Record<ProviderGroupKey, ProviderFamily> = {
  claude: "anthropic",
  codex: "openai",
  muse: "muse",
  droid: "factory",
  cursor: "cursor",
  opencode: "opencode",
  pi: "pi",
  qwen: "qwen",
  kimi: "moonshot",
  grok: "xai",
  copilot: "github-copilot",
  devin: "devin",
  antigravity: "antigravity",
  ollama: "ollama",
  lmstudio: "lmstudio",
};

/** Families a catalog row may claim directly when its group key is unknown. */
const PICKER_FALLBACK_FAMILIES: readonly ProviderFamily[] = [
  "ollama",
  "lmstudio",
  "cursor",
  "factory",
  "anthropic",
  "openai",
  "opencode",
  "qwen",
  "moonshot",
  "xai",
  "github-copilot",
  "muse",
];

function pickerFamilyForCatalogGroup(groupKey: string, fallbackFamily?: string): ProviderFamily {
  const mapped = Object.hasOwn(PICKER_FAMILY_BY_CATALOG_GROUP, groupKey)
    ? PICKER_FAMILY_BY_CATALOG_GROUP[groupKey as ProviderGroupKey]
    : undefined;
  if (mapped) return mapped;
  const claimed = PICKER_FALLBACK_FAMILIES.find((family) => family === fallbackFamily);
  return claimed ?? "opencode";
}

function withoutRegistryTiers(model: ModelDescriptor): ModelDescriptor {
  const {
    reasoningTiers: _reasoningTiers,
    defaultReasoningEffort: _defaultReasoningEffort,
    serviceTiers: _serviceTiers,
    ...rest
  } = model;
  return rest;
}

export function descriptorsFromAgentChatModelCatalog(
  catalog: AgentChatModelCatalog | null | undefined,
  filter?: (model: ModelDescriptor) => boolean,
  scopeKey: string = DEFAULT_RUNTIME_CATALOG_SCOPE,
): { models: RuntimeCatalogModelDescriptor[]; availableModelIds: string[] } {
  if (!catalog) return { models: [], availableModelIds: [] };
  const generation = modelRegistryGeneration();
  if (!filter) {
    const memo = peekRuntimeCatalogScopeParse(scopeKey);
    if (memo && memo.catalog === catalog && memo.registryGeneration === generation) {
      // Keep the scope's descriptor map in step with the memo. Both are dropped
      // together now, so this is cheap insurance rather than a load-bearing
      // repair: it means a memo hit and a real parse leave identical state.
      const scoped = runtimeCatalogScopeDescriptors(scopeKey);
      for (const descriptor of memo.models) scoped.set(descriptor.id, descriptor);
      return { models: memo.models, availableModelIds: memo.availableModelIds };
    }
  }
  const merged = new Map<string, RuntimeCatalogModelDescriptor>();
  const available = new Set<string>();
  const scopedDescriptors = runtimeCatalogScopeDescriptors(scopeKey);
  for (const group of catalog.groups ?? []) {
    for (const provider of group.providers ?? []) {
      for (const subsection of provider.subsections ?? []) {
        for (const model of subsection.models ?? []) {
          const registryBase = resolveModelDescriptor(model.id) ?? createUnknownModelPlaceholder(model.id);
          // An OpenCode row's tiers are what OpenCode reported on its machine.
          // This registry has no inventory, so its tiers for the same id are a
          // guess, and a guessed tier is a `variant` OpenCode ignores.
          const base = registryBase.providerRoute === "opencode"
            ? withoutRegistryTiers(registryBase)
            : registryBase;
          const family = pickerFamilyForCatalogGroup(String(model.groupKey || group.key), model.family);
          const runtimeReasoningTiers = model.reasoningEfforts
            ?.map((entry) => entry.effort.trim().toLowerCase())
            .filter(Boolean);
          const serviceTiers = model.serviceTiers
            ?.map((entry) => entry.trim().toLowerCase())
            .filter(Boolean);
          const useSubsectionAsProvider = family === "cursor" || family === "factory" || family === "pi";
          const capabilities = {
            ...base.capabilities,
            ...(typeof model.supportsReasoning === "boolean" ? { reasoning: model.supportsReasoning } : {}),
            ...(typeof model.supportsTools === "boolean" ? { tools: model.supportsTools } : {}),
          };
          const descriptor: RuntimeCatalogModelDescriptor = {
            ...rebucketOpenCodeFamily(base),
            id: model.id,
            displayName: model.displayName || base.displayName,
            shortId: base.shortId,
            family,
            color: model.color ?? base.color,
            ...(model.aliases?.length ? { aliases: model.aliases } : base.aliases?.length ? { aliases: base.aliases } : {}),
            capabilities,
            ...(runtimeReasoningTiers?.length ? { reasoningTiers: runtimeReasoningTiers } : {}),
            ...(model.defaultReasoningEffort
              ? { defaultReasoningEffort: model.defaultReasoningEffort.trim().toLowerCase() }
              : base.defaultReasoningEffort
                ? { defaultReasoningEffort: base.defaultReasoningEffort }
                : {}),
            ...(model.serviceTiers !== undefined
              ? { serviceTiers }
              : base.serviceTiers?.length
                ? { serviceTiers: base.serviceTiers }
                : {}),
            ...(model.cyberAccessPrograms !== undefined ? { cyberAccessPrograms: model.cyberAccessPrograms } : {}),
            ...(model.daybreakAvailability !== undefined ? { daybreakAvailability: model.daybreakAvailability } : {}),
            catalogGroupKey: String(model.groupKey || group.key),
            catalogAvailable: model.isAvailable,
            catalogRequiresConfiguration: model.requiresConfiguration,
            ...(model.cursorAvailability
              ? { cursorAvailability: model.cursorAvailability }
              : base.cursorAvailability
                ? { cursorAvailability: base.cursorAvailability }
                : {}),
            ...(model.cursorCliVariants?.length
              ? { cursorCliVariants: model.cursorCliVariants }
              : base.cursorCliVariants?.length
                ? { cursorCliVariants: base.cursorCliVariants }
                : {}),
            ...(model.cursorMaxModeOnly ?? base.cursorMaxModeOnly ? { cursorMaxModeOnly: true } : {}),
            ...(model.openCodeFast ? { openCodeFast: model.openCodeFast } : {}),
            // Copilot reports its context tiers and window sizes per model.
            ...(model.supportedContextTiers?.length ? { supportedContextTiers: model.supportedContextTiers } : {}),
            ...(typeof model.contextWindow === "number" && model.contextWindow > 0 ? { contextWindow: model.contextWindow } : {}),
            ...(typeof model.longContextWindow === "number" && model.longContextWindow > 0 ? { longContextWindow: model.longContextWindow } : {}),
            // Copilot Auto: the profiles this catalog's machine's account may
            // pick. Never another machine's: the local registry's row is not a fallback.
            copilotAutoTiers: model.copilotAutoTiers?.length ? model.copilotAutoTiers : undefined,
            // Copilot's picker group, price band and retirement notice.
            ...(model.copilotCategory ? { copilotCategory: model.copilotCategory } : {}),
            ...(model.costTier ? { costTier: model.costTier } : {}),
            ...(model.retiringNote ? { retiringNote: model.retiringNote } : {}),
            subProvider: useSubsectionAsProvider
              ? subsection.label || model.providerName || provider.displayName || undefined
              : model.providerName || provider.displayName || subsection.label || undefined,
            subProviderKey: useSubsectionAsProvider
              ? subsection.key || model.providerId || provider.key || undefined
              : model.providerId || provider.key || subsection.key || undefined,
            // A key-backed row carries its credential so selecting it can hand
            // the launch the same key the row came from.
            ...(model.credentialId ? { credentialId: model.credentialId } : {}),
            ...(model.credentialId && subsection.label ? { credentialLabel: subsection.label } : {}),
          };
          if (filter && !filter(descriptor)) continue;
          merged.set(descriptor.id, descriptor);
          scopedDescriptors.set(descriptor.id, descriptor);
          if (model.isAvailable) available.add(descriptor.id);
        }
      }
    }
  }
  const parsed = { models: [...merged.values()], availableModelIds: [...available] };
  if (!filter) {
    rememberRuntimeCatalogScopeParse(scopeKey, { catalog, registryGeneration: generation, ...parsed });
  }
  return parsed;
}
