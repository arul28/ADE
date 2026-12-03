/**
 * What a scout's account copy records for screens to show while its DAEX
 * Cloud computer rests (DAEX Scouts, `bot` in code): the tools it had open at
 * its last save (the Computer tab), and its home's model list (the Brain
 * picker), so neither needs the computer awake.
 *
 * The home writes both into the copy it already saves after each turn
 * (`CtoAccountCopy.toolUse`, `.models`); the account server passes them
 * through `GET /cloud/bots/:id/copy` (`CloudCtoCopy`); a screen reads them
 * only while the home rests. Both are a record of the last save, never live.
 * Pure and Worker-safe: the account server imports this file.
 */
import { SESSION_TOOL_USE_TOOLS, type SessionToolUse } from "./sessionToolUse";
import type {
  AgentChatModelCatalog,
  AgentChatModelCatalogGroup,
  AgentChatModelCatalogModel,
} from "./types/chat";

/** Tool marks a copy keeps at most. */
export const BOT_COPY_TOOL_USE_MAX = 16;
/** Models a copy keeps at most; a long OpenCode list is cut, the rest stay. */
export const BOT_COPY_MODELS_MAX = 120;

/** One model as the copy keeps it: what the Brain picker needs to list and pick it. */
export type BotCopyModel = {
  id: string;
  displayName: string;
  runtimeModelId: string;
  provider: string;
  providerKey: string;
  providerName: string;
  groupKey: string;
  family?: string;
  isDefault?: boolean;
  reasoningEfforts?: string[];
  defaultReasoningEffort?: string | null;
  serviceTiers?: string[];
};

/** The home's model list at its last save. */
export type BotCopyModels = { savedAt: string; models: BotCopyModel[] };

const str = (value: unknown, max = 200): string | null =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;

/** Tool marks as a copy keeps them (the home writing, a reader trusting): known tools only, newest first, bounded. Never live: `held` is cleared. */
export function normalizeCopyToolUse(value: unknown): SessionToolUse[] {
  if (!Array.isArray(value)) return [];
  const known = new Set<string>(SESSION_TOOL_USE_TOOLS);
  const out: SessionToolUse[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const use = entry as Record<string, unknown>;
    if (typeof use.tool !== "string" || !known.has(use.tool)) continue;
    const since = str(use.since, 40);
    const lastUsedAt = str(use.lastUsedAt, 40) ?? since;
    if (!since || !lastUsedAt) continue;
    out.push({
      tool: use.tool as SessionToolUse["tool"],
      ...(str(use.machineKey) ? { machineKey: str(use.machineKey) } : {}),
      ...(str(use.machineName) ? { machineName: str(use.machineName) } : {}),
      ...(str(use.machinePlatform, 40) ? { machinePlatform: str(use.machinePlatform, 40) } : {}),
      ...(use.desktopKind === "mac" || use.desktopKind === "windows" || use.desktopKind === "linux" ? { desktopKind: use.desktopKind } : {}),
      ...(str(use.target) ? { target: str(use.target) } : {}),
      since,
      lastUsedAt,
      // A record of the last save: nothing is held while the computer rests.
      held: false,
    });
  }
  out.sort((left, right) => (left.lastUsedAt < right.lastUsedAt ? 1 : left.lastUsedAt > right.lastUsedAt ? -1 : 0));
  return out.slice(0, BOT_COPY_TOOL_USE_MAX);
}

/**
 * The models a scout's chat can run on at its home, from the home's catalog:
 * available rows only, narrowed by `keep` (the home passes its live-redirect
 * rule, the one the Brain picker applies), each reduced to what the picker
 * needs. Null when the catalog has none.
 */
export function modelsForCopy(
  catalog: AgentChatModelCatalog | null | undefined,
  keep: (model: AgentChatModelCatalogModel) => boolean,
  savedAt: string,
): BotCopyModels | null {
  const models: BotCopyModel[] = [];
  const seen = new Set<string>();
  for (const group of catalog?.groups ?? []) {
    for (const provider of group.providers ?? []) {
      for (const subsection of provider.subsections ?? []) {
        for (const model of subsection.models ?? []) {
          if (models.length >= BOT_COPY_MODELS_MAX) break;
          if (!model?.isAvailable || seen.has(model.id) || !keep(model)) continue;
          seen.add(model.id);
          models.push({
            id: model.id,
            displayName: model.displayName || model.id,
            runtimeModelId: model.runtimeModelId || model.id,
            provider: model.provider,
            providerKey: model.providerKey || provider.key,
            providerName: model.providerName || provider.displayName,
            groupKey: model.groupKey || group.key,
            ...(model.family ? { family: model.family } : {}),
            ...(model.isDefault ? { isDefault: true } : {}),
            ...(model.reasoningEfforts?.length ? { reasoningEfforts: model.reasoningEfforts.map((entry) => entry.effort).filter(Boolean) } : {}),
            ...(model.defaultReasoningEffort ? { defaultReasoningEffort: model.defaultReasoningEffort } : {}),
            ...(model.serviceTiers?.length ? { serviceTiers: model.serviceTiers } : {}),
          });
        }
      }
    }
  }
  return models.length ? { savedAt, models } : null;
}

/** A copy's model list as a reader trusts it: bounded, every field checked. Null when it has none. */
export function normalizeCopyModels(value: unknown): BotCopyModels | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.models)) return null;
  const models: BotCopyModel[] = [];
  for (const entry of record.models) {
    if (models.length >= BOT_COPY_MODELS_MAX) break;
    if (!entry || typeof entry !== "object") continue;
    const model = entry as Record<string, unknown>;
    const id = str(model.id);
    const provider = str(model.provider, 40);
    const groupKey = str(model.groupKey, 40) ?? provider;
    if (!id || !provider || !groupKey) continue;
    const efforts = Array.isArray(model.reasoningEfforts)
      ? model.reasoningEfforts.map((effort) => str(effort, 40)).filter((effort): effort is string => effort !== null).slice(0, 12)
      : [];
    const tiers = Array.isArray(model.serviceTiers)
      ? model.serviceTiers.map((tier) => str(tier, 40)).filter((tier): tier is string => tier !== null).slice(0, 8)
      : [];
    models.push({
      id,
      displayName: str(model.displayName) ?? id,
      runtimeModelId: str(model.runtimeModelId) ?? id,
      provider,
      providerKey: str(model.providerKey, 80) ?? provider,
      providerName: str(model.providerName, 80) ?? provider,
      groupKey,
      ...(str(model.family, 40) ? { family: str(model.family, 40)! } : {}),
      ...(model.isDefault === true ? { isDefault: true } : {}),
      ...(efforts.length ? { reasoningEfforts: efforts } : {}),
      ...(str(model.defaultReasoningEffort, 40) ? { defaultReasoningEffort: str(model.defaultReasoningEffort, 40) } : {}),
      ...(tiers.length ? { serviceTiers: tiers } : {}),
    });
  }
  return models.length ? { savedAt: str(record.savedAt, 40) ?? "", models } : null;
}

/**
 * The copy's model list as a model catalog, for the picker's own parser
 * (`descriptorsFromAgentChatModelCatalog`): one group per catalog group, one
 * provider per provider key. `stale`: it is the last save, not a live read.
 */
export function catalogFromCopyModels(saved: BotCopyModels): AgentChatModelCatalog {
  const groups = new Map<string, AgentChatModelCatalogGroup>();
  for (const model of saved.models) {
    let group = groups.get(model.groupKey);
    if (!group) {
      group = { key: model.groupKey as AgentChatModelCatalogGroup["key"], displayName: model.providerName, providers: [] };
      groups.set(model.groupKey, group);
    }
    let provider = group.providers.find((entry) => entry.key === model.providerKey);
    if (!provider) {
      provider = { key: model.providerKey, displayName: model.providerName, badgeColor: "", modelCount: 0, subsections: [{ key: "models", label: "Models", models: [] }] };
      group.providers.push(provider);
    }
    provider.modelCount += 1;
    provider.subsections[0]!.models.push({
      id: model.id as AgentChatModelCatalogModel["id"],
      displayName: model.displayName,
      isDefault: model.isDefault === true,
      runtimeModelId: model.runtimeModelId,
      provider: model.provider as AgentChatModelCatalogModel["provider"],
      providerKey: model.providerKey,
      providerName: model.providerName,
      groupKey: model.groupKey as AgentChatModelCatalogModel["groupKey"],
      isAvailable: true,
      ...(model.family ? { family: model.family } : {}),
      ...(model.reasoningEfforts?.length ? { reasoningEfforts: model.reasoningEfforts.map((effort) => ({ effort, description: "" })) } : {}),
      ...(model.defaultReasoningEffort ? { defaultReasoningEffort: model.defaultReasoningEffort } : {}),
      ...(model.serviceTiers?.length ? { serviceTiers: model.serviceTiers } : {}),
    });
  }
  return { groups: [...groups.values()], fetchedAt: saved.savedAt || new Date(0).toISOString(), stale: true };
}
