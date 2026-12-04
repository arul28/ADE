/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PERSONAL_CHAT_CATALOG_SCOPE,
  descriptorsFromAgentChatModelCatalog,
  ensureRuntimeCatalogDescriptors,
  filterFallbackModelsToRuntimeCatalog,
  getRuntimeCatalogModelDescriptor,
  mergeSelectorModels,
  requestModelCatalog,
  resetRuntimeCatalogDescriptorCacheForTests,
  resolveModelDescriptorWithRuntimeCatalog,
} from "./modelCatalog";
import { sortModelItems } from "./modelOrdering";
import { buildModelPickerSearchText, scoreModelPickerSearch } from "./modelPickerSearch";
import {
  getSharedRuntimeCatalog,
  rememberRuntimeCatalog,
  reserveRuntimeCatalogScope,
  resetModelPickerRuntimeCatalogForTests,
  runtimeCatalogProviderIsFresh,
  runtimeCatalogScopeNeedsRefresh,
} from "./runtimeCatalogCache";
import { fetchSharedRuntimeCatalog, refreshRuntimeCatalogsForMachine } from "./sharedCatalogFetch";
import type { AgentChatModelCatalog } from "../../../../shared/types";
import {
  createDynamicAcpModelDescriptor,
  createDynamicOpenCodeModelDescriptor,
  createDynamicPiModelDescriptor,
  replaceDynamicOpenCodeModelDescriptors,
} from "../../../../shared/modelRegistry";

describe("mergeSelectorModels", () => {
  beforeEach(() => {
    resetRuntimeCatalogDescriptorCacheForTests();
  });

  it("re-buckets OpenCode-routed models into the 'opencode' family so they appear under one rail", () => {
    const ids = [
      "opencode/anthropic/claude-sonnet-5",
      "opencode/openai/gpt-5.4",
    ];
    const merged = mergeSelectorModels(ids, undefined, undefined, "available-only");
    const opencodeRouted = merged.filter((model) => model.providerRoute === "opencode");
    expect(opencodeRouted.length).toBeGreaterThanOrEqual(2);
    for (const model of opencodeRouted) {
      expect(model.family).toBe("opencode");
    }
  });

  it("keeps openCodeProviderId intact so rows can render per-sub-provider logos", () => {
    const ids = ["opencode/anthropic/claude-sonnet-5"];
    const merged = mergeSelectorModels(ids, undefined, undefined, "available-only");
    const model = merged.find((m) => m.id === "opencode/anthropic/claude-sonnet-5");
    expect(model).toBeDefined();
    expect(model?.openCodeProviderId).toBe("anthropic");
  });

  it("keeps Pi-routed models in their own provider group with provider metadata intact", () => {
    const descriptor = createDynamicPiModelDescriptor("openai-codex", "gpt-5.4", {
      profileId: "default",
      displayName: "GPT-5.4",
    });
    const merged = mergeSelectorModels([descriptor.id], undefined, undefined, "available-only");
    const model = merged.find((entry) => entry.id === descriptor.id);
    expect(model).toBeDefined();
    expect(model?.providerRoute).toBe("pi-sdk");
    expect(model?.piProviderId).toBe("openai-codex");
    expect(model?.family).toBe("openai");
  });

  it("keeps Pi profile and upstream provider context readable in catalog subsections", () => {
    const descriptor = createDynamicPiModelDescriptor("openai-codex", "gpt-5.4", {
      profileId: "team",
      displayName: "GPT-5.4",
    });
    const catalog: AgentChatModelCatalog = {
      fetchedAt: new Date().toISOString(),
      groups: [{
        key: "pi",
        displayName: "Pi",
        providers: [{
          key: "openai-codex",
          displayName: "OpenAI Codex",
          badgeColor: "#F97316",
          modelCount: 1,
          subsections: [{
            key: "__piprov__:team:openai-codex",
            label: "OpenAI Codex · team",
            models: [{
              id: descriptor.id,
              runtimeModelId: "openai-codex/gpt-5.4",
              provider: "pi",
              providerKey: "openai-codex",
              groupKey: "pi",
              displayName: "GPT-5.4",
              isDefault: true,
              isAvailable: true,
              supportsReasoning: true,
              supportsTools: true,
            }],
          }],
        }],
      }],
    };

    const result = descriptorsFromAgentChatModelCatalog(catalog);
    expect(result.models[0]).toMatchObject({
      family: "pi",
      subProvider: "OpenAI Codex · team",
      subProviderKey: "__piprov__:team:openai-codex",
    });
  });

  it("does not change the family of non-OpenCode models", () => {
    const ids = ["anthropic/claude-sonnet-5"];
    const merged = mergeSelectorModels(ids, undefined, undefined, "available-only");
    const model = merged.find((m) => m.id === "anthropic/claude-sonnet-5");
    expect(model).toBeDefined();
    expect(model?.family).toBe("anthropic");
  });

  it("does not surface any Droid descriptors when no Droid models are discovered (no canonical previews)", () => {
    const merged = mergeSelectorModels(undefined, undefined, undefined, "all");
    const droidModels = merged.filter((m) => m.family === "factory");
    expect(droidModels.length).toBe(0);
  });

  it("replaces curated ACP rows with the connected provider's live models", () => {
    const qwenFallbacks = mergeSelectorModels(undefined, undefined, undefined, "all")
      .filter((model) => model.family === "qwen");
    const liveQwen = {
      ...createDynamicAcpModelDescriptor("qwen", "gpt-5.5"),
      catalogAvailable: true,
    };

    const filtered = filterFallbackModelsToRuntimeCatalog(
      [...qwenFallbacks, liveQwen],
      [liveQwen],
    );

    expect(filtered.map((model) => model.id)).toEqual(["qwen/gpt-5.5"]);
  });

  it("surfaces only the discovered Droid model — no canonical entries are injected", () => {
    const merged = mergeSelectorModels(["droid/some-custom-model"], undefined, undefined, "all");
    const droidModels = merged.filter((m) => m.family === "factory");
    expect(droidModels.length).toBe(1);
    expect(droidModels[0]!.id).toBe("droid/some-custom-model");
  });

  it("preserves runtime catalog reasoning and service tiers as a descriptor overlay", () => {
    const catalog: AgentChatModelCatalog = {
      fetchedAt: new Date().toISOString(),
      groups: [
        {
          key: "cursor",
          displayName: "Cursor",
          providers: [
            {
              key: "cursor",
              displayName: "Cursor",
              badgeColor: "#60A5FA",
              modelCount: 1,
              subsections: [
                {
                  key: "cursor",
                  label: "Cursor",
                  models: [
                    {
                      id: "cursor/composer-2",
                      runtimeModelId: "cursor/composer-2",
                      provider: "cursor",
                      providerKey: "cursor",
                      groupKey: "cursor",
                      displayName: "Composer 2",
                      isDefault: true,
                      isAvailable: true,
                      reasoningEfforts: [{ effort: "high", description: "High" }],
                      defaultReasoningEffort: "high",
                      serviceTiers: ["fast"],
                      supportsReasoning: true,
                      supportsTools: true,
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const result = descriptorsFromAgentChatModelCatalog(catalog);
    expect(result.models[0]).toMatchObject({
      id: "cursor/composer-2",
      reasoningTiers: ["high"],
      defaultReasoningEffort: "high",
      serviceTiers: ["fast"],
      capabilities: expect.objectContaining({ reasoning: true, tools: true }),
    });
    expect(resolveModelDescriptorWithRuntimeCatalog("cursor/composer-2")?.reasoningTiers).toEqual(["high"]);
  });

  it("takes an OpenCode row's tiers and Fast routes only from the catalog", () => {
    // Without an inventory this registry guesses the canonical Opus 5.5 ladder
    // (low..max, `medium` by default) for the `opus` alias row. OpenCode
    // reported `high` alone, and Fast through a sibling model.
    const openCodeFast = {
      withoutEffort: { modelId: "opus-fast" },
      byEffort: { high: { modelId: "opus-fast", variant: "high" } },
    };
    const openCodeRow = (id: string, patch: Record<string, unknown>) => ({
      id,
      runtimeModelId: id,
      provider: "opencode" as const,
      providerKey: "anthropic",
      groupKey: "opencode" as const,
      displayName: id,
      isDefault: false,
      isAvailable: true,
      ...patch,
    });
    const catalog: AgentChatModelCatalog = {
      fetchedAt: new Date().toISOString(),
      groups: [{
        key: "opencode",
        displayName: "OpenCode",
        providers: [{
          key: "anthropic",
          displayName: "Anthropic",
          badgeColor: "#D97706",
          modelCount: 2,
          subsections: [{
            key: "anthropic",
            label: "Anthropic",
            models: [
              openCodeRow("opencode/anthropic/claude-opus-5-5", {
                reasoningEfforts: [{ effort: "high", description: "high reasoning" }],
                serviceTiers: ["fast"],
                openCodeFast,
              }),
              openCodeRow("opencode/anthropic/claude-sonnet-5", { reasoningEfforts: [] }),
            ],
          }],
        }],
      }],
    };

    const { models } = descriptorsFromAgentChatModelCatalog(catalog);
    const opus = models.find((model) => model.id === "opencode/anthropic/claude-opus-5-5");
    expect(opus?.reasoningTiers).toEqual(["high"]);
    expect(opus?.defaultReasoningEffort).toBeUndefined();
    expect(opus?.openCodeFast).toEqual(openCodeFast);
    const sonnet = models.find((model) => model.id === "opencode/anthropic/claude-sonnet-5");
    expect(sonnet?.reasoningTiers).toBeUndefined();
    expect(sonnet?.serviceTiers).toBeUndefined();
  });

  it("preserves the complete GPT-5.6 app-server effort ladders", () => {
    const model = (
      id: "gpt-5.6-sol" | "gpt-5.6-terra" | "gpt-5.6-luna",
      efforts: string[],
    ) => ({
      id,
      runtimeModelId: id,
      provider: "codex" as const,
      providerKey: "openai",
      groupKey: "codex",
      displayName: id,
      isDefault: id === "gpt-5.6-sol",
      isAvailable: true,
      reasoningEfforts: efforts.map((effort) => ({ effort, description: effort })),
      supportsReasoning: true,
      supportsTools: true,
    });
    const catalog: AgentChatModelCatalog = {
      fetchedAt: new Date().toISOString(),
      groups: [{
        key: "codex",
        displayName: "Codex",
        providers: [{
          key: "openai",
          displayName: "OpenAI",
          badgeColor: "#10A37F",
          modelCount: 3,
          subsections: [{
            key: "models",
            label: "Models",
            models: [
              model("gpt-5.6-sol", ["low", "medium", "high", "xhigh", "max", "ultra"]),
              model("gpt-5.6-terra", ["low", "medium", "high", "xhigh", "max", "ultra"]),
              model("gpt-5.6-luna", ["low", "medium", "high", "xhigh", "max"]),
            ],
          }],
        }],
      }],
    };

    const result = descriptorsFromAgentChatModelCatalog(catalog);
    expect(result.models.map(({ id, reasoningTiers }) => ({ id, reasoningTiers }))).toEqual([
      { id: "gpt-5.6-sol", reasoningTiers: ["low", "medium", "high", "xhigh", "max", "ultra"] },
      { id: "gpt-5.6-terra", reasoningTiers: ["low", "medium", "high", "xhigh", "max", "ultra"] },
      { id: "gpt-5.6-luna", reasoningTiers: ["low", "medium", "high", "xhigh", "max"] },
    ]);
  });

  it("uses Cursor catalog subsections as picker sub-provider groups", () => {
    const catalog: AgentChatModelCatalog = {
      fetchedAt: new Date().toISOString(),
      groups: [
        {
          key: "cursor",
          displayName: "Cursor",
          providers: [
            {
              key: "cursor",
              displayName: "Cursor",
              badgeColor: "#60A5FA",
              modelCount: 1,
              subsections: [
                {
                  key: "__cursor_line__:anthropic",
                  label: "Anthropic",
                  models: [
                    {
                      id: "cursor/claude-sonnet-4.6",
                      runtimeModelId: "cursor/claude-sonnet-4.6",
                      provider: "cursor",
                      providerKey: "cursor",
                      groupKey: "cursor",
                      displayName: "Claude Sonnet 5",
                      isDefault: false,
                      isAvailable: true,
                      supportsReasoning: true,
                      supportsTools: true,
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const result = descriptorsFromAgentChatModelCatalog(catalog);

    expect(result.models[0]).toMatchObject({
      id: "cursor/claude-sonnet-4.6",
      subProvider: "Anthropic",
      subProviderKey: "__cursor_line__:anthropic",
    });
  });
});

describe("model picker ordering", () => {
  it("preserves source order unless favorites or explicit ordering apply", () => {
    const items = [
      { modelId: "a" },
      { modelId: "b" },
      { modelId: "c" },
      { modelId: "d" },
    ];

    expect(sortModelItems(items).map((item) => item.modelId)).toEqual(["a", "b", "c", "d"]);
    expect(sortModelItems(items, { modelIdOrder: ["c", "a"] }).map((item) => item.modelId))
      .toEqual(["c", "a", "b", "d"]);
    expect(sortModelItems(items, {
      favoriteModelIds: new Set(["c"]),
      groupFavorites: true,
      modelIdOrder: ["b", "d"],
    }).map((item) => item.modelId)).toEqual(["c", "b", "d", "a"]);
  });

  it("moves favorites only when grouping is enabled", () => {
    const items = [{ modelId: "x" }, { modelId: "y" }];

    expect(sortModelItems(items, {
      favoriteModelIds: ["y"],
      groupFavorites: false,
    }).map((item) => item.modelId)).toEqual(["x", "y"]);
    expect(sortModelItems(items, {
      favoriteModelIds: new Set(["y"]),
      groupFavorites: true,
    }).map((item) => item.modelId)).toEqual(["y", "x"]);
  });
});

describe("model picker search", () => {
  const opus = {
    family: "opencode" as const,
    providerDisplayName: "opencode",
    name: "Claude Opus 4.8",
    subProvider: "GitHub Copilot",
    aliases: ["opus-latest"],
  };

  it("builds provider-agnostic searchable text", () => {
    expect(buildModelPickerSearchText(opus))
      .toBe("claude opus 4.8 github copilot opencode opencode opus-latest");
  });

  it("requires every query token while tolerating typos", () => {
    expect(scoreModelPickerSearch(opus, "coplt op")).not.toBeNull();
    expect(scoreModelPickerSearch({
      family: "openai",
      providerDisplayName: "Codex",
      name: "GPT-5 Codex",
    }, "coplt op")).toBeNull();
    expect(scoreModelPickerSearch(opus, "")).toBe(0);
  });

  it("ranks exact text above fuzzy text and favorite boosts", () => {
    const exactScore = scoreModelPickerSearch(opus, "copilot opus");
    const fuzzyScore = scoreModelPickerSearch(opus, "coplt op");
    const favoriteScore = scoreModelPickerSearch({
      family: "anthropic",
      providerDisplayName: "Claude",
      name: "Claude Opus 4.8",
      isFavorite: true,
    }, "opus 4.8");
    const nonFavoriteExactScore = scoreModelPickerSearch({
      family: "cursor",
      providerDisplayName: "Cursor",
      name: "Opus 4.8",
    }, "opus 4.8");

    expect(exactScore).not.toBeNull();
    expect(fuzzyScore).not.toBeNull();
    expect(exactScore!).toBeLessThan(fuzzyScore!);
    expect(favoriteScore).not.toBeNull();
    expect(nonFavoriteExactScore).not.toBeNull();
    expect(nonFavoriteExactScore!).toBeLessThan(favoriteScore!);
  });

  it("matches provider names and discovered aliases", () => {
    expect(scoreModelPickerSearch({
      family: "openai",
      providerDisplayName: "Codex Personal",
      name: "GPT-5 Codex",
    }, "personal")).not.toBeNull();
    expect(scoreModelPickerSearch({
      family: "cursor",
      providerDisplayName: "Cursor",
      name: "Composer 2",
      aliases: ["composer-latest"],
    }, "composer-latest")).not.toBeNull();
  });
});

function cursorCatalog(availability: { sdk: boolean; cli: boolean }): AgentChatModelCatalog {
  return {
    fetchedAt: new Date().toISOString(),
    groups: [{
      key: "cursor",
      displayName: "Cursor",
      providers: [{
        key: "cursor",
        displayName: "Cursor",
        badgeColor: "#60A5FA",
        modelCount: 1,
        subsections: [{
          key: "cursor",
          label: "Cursor",
          models: [{
            id: "cursor/composer-2",
            runtimeModelId: "cursor/composer-2",
            provider: "cursor",
            providerKey: "cursor",
            groupKey: "cursor",
            displayName: "Composer 2",
            isDefault: true,
            isAvailable: true,
            supportsReasoning: true,
            supportsTools: true,
            cursorAvailability: availability,
          }],
        }],
      }],
    }],
  };
}

describe("runtime catalog cache flavor-aware cursor freshness", () => {
  beforeEach(() => {
    resetModelPickerRuntimeCatalogForTests();
  });

  it("keeps CLI stale after an SDK-only refresh", () => {
    rememberRuntimeCatalog(cursorCatalog({ sdk: true, cli: false }), {
      mode: "force",
      refreshProvider: "cursor",
    });

    expect(runtimeCatalogProviderIsFresh("cursor", "sdk")).toBe(true);
    expect(runtimeCatalogProviderIsFresh("cursor", "cli")).toBe(false);
    expect(runtimeCatalogProviderIsFresh("cursor")).toBe(false);
  });

  it("tracks the probed source even when rows support both flavors", () => {
    rememberRuntimeCatalog(cursorCatalog({ sdk: true, cli: true }), {
      mode: "force",
      refreshProvider: "cursor",
      cursorSource: "sdk",
    });

    expect(runtimeCatalogProviderIsFresh("cursor", "sdk")).toBe(true);
    expect(runtimeCatalogProviderIsFresh("cursor", "cli")).toBe(false);
  });

  it("marks both surfaces fresh after a full dual-capable refresh", () => {
    rememberRuntimeCatalog(cursorCatalog({ sdk: true, cli: true }), {
      mode: "force",
      refreshProvider: "cursor",
    });

    expect(runtimeCatalogProviderIsFresh("cursor", "sdk")).toBe(true);
    expect(runtimeCatalogProviderIsFresh("cursor", "cli")).toBe(true);
    expect(runtimeCatalogProviderIsFresh("cursor")).toBe(true);
  });

  it("starts stale for every cursor flavor", () => {
    expect(runtimeCatalogProviderIsFresh("cursor", "sdk")).toBe(false);
    expect(runtimeCatalogProviderIsFresh("cursor", "cli")).toBe(false);
    expect(runtimeCatalogProviderIsFresh("cursor")).toBe(false);
  });
});

/**
 * A runtime catalog is a fact about ONE machine — its ollama/LM Studio
 * endpoints, its installed cursor-agent, its opencode inventory. The Work tab
 * shows chats from every machine on the account at once, so the cache and the
 * descriptors it feeds are bucketed per machine; a composer targeting machine B
 * must never be answered from machine A's catalog.
 */
describe("runtime catalog machine scoping", () => {
  const FOREIGN_SCOPE = "remote:target-2:project-2";

  beforeEach(() => {
    resetModelPickerRuntimeCatalogForTests();
    resetRuntimeCatalogDescriptorCacheForTests();
  });

  function localModelCatalog(modelId: string, reasoningEfforts: string[]): AgentChatModelCatalog {
    return {
      groups: [{
        key: "ollama",
        label: "Ollama",
        providers: [{
          key: "ollama",
          displayName: "Ollama",
          modelCount: 1,
          subsections: [{
            key: "ollama",
            label: "Ollama",
            models: [{
              id: modelId,
              displayName: modelId,
              family: "ollama",
              groupKey: "ollama",
              isAvailable: true,
              supportsReasoning: true,
              supportsTools: true,
              reasoningEfforts: reasoningEfforts.map((effort) => ({ effort })),
            }],
          }],
        }],
      }],
      fetchedAt: "2026-05-18T00:00:00.000Z",
      stale: false,
    } as unknown as AgentChatModelCatalog;
  }

  it("keeps each machine's catalog in its own bucket", () => {
    const bound = localModelCatalog("ollama/llama-bound", ["low"]);
    const foreign = localModelCatalog("ollama/llama-foreign", ["low"]);

    rememberRuntimeCatalog(bound, { mode: "cached" });
    rememberRuntimeCatalog(foreign, { mode: "cached", scopeKey: FOREIGN_SCOPE });

    expect(getSharedRuntimeCatalog()).toBe(bound);
    expect(getSharedRuntimeCatalog(FOREIGN_SCOPE)).toBe(foreign);
  });

  it("does not offer one machine's local models to another machine's picker", () => {
    rememberRuntimeCatalog(localModelCatalog("ollama/llama-bound", ["low"]), { mode: "cached" });
    const boundIds = descriptorsFromAgentChatModelCatalog(
      getSharedRuntimeCatalog(),
    ).availableModelIds;

    expect(boundIds).toContain("ollama/llama-bound");
    // The foreign machine has reported nothing yet, so its picker has no
    // catalog at all rather than inheriting the bound machine's rows.
    expect(getSharedRuntimeCatalog(FOREIGN_SCOPE)).toBeNull();
  });

  it("resolves thinking levels from the composer's own machine", () => {
    const sharedId = "ollama/llama-3";
    rememberRuntimeCatalog(localModelCatalog(sharedId, ["low"]), { mode: "cached" });
    rememberRuntimeCatalog(localModelCatalog(sharedId, ["low", "high"]), {
      mode: "cached",
      scopeKey: FOREIGN_SCOPE,
    });
    descriptorsFromAgentChatModelCatalog(getSharedRuntimeCatalog());
    descriptorsFromAgentChatModelCatalog(getSharedRuntimeCatalog(FOREIGN_SCOPE), undefined, FOREIGN_SCOPE);

    expect(resolveModelDescriptorWithRuntimeCatalog(sharedId)?.reasoningTiers).toEqual(["low"]);
    expect(resolveModelDescriptorWithRuntimeCatalog(sharedId, FOREIGN_SCOPE)?.reasoningTiers)
      .toEqual(["low", "high"]);
  });

  // Regression: the scoped lookup used to answer a miss from the bound
  // machine's bucket. That is the same cross-machine leak in a narrower place —
  // a composer on the Studio would show the ladder THIS Mac reported for the
  // same model id, whenever the Studio's catalog had not loaded yet (the normal
  // state before its picker is first opened).
  it("never answers one machine's descriptor miss from another machine's bucket", () => {
    const sharedId = "ollama/llama-3";
    rememberRuntimeCatalog(localModelCatalog(sharedId, ["low", "high", "max"]), { mode: "cached" });
    descriptorsFromAgentChatModelCatalog(getSharedRuntimeCatalog());

    // The bound machine knows this model and its ladder...
    expect(resolveModelDescriptorWithRuntimeCatalog(sharedId)?.reasoningTiers)
      .toEqual(["low", "high", "max"]);
    // ...and the machine that has reported nothing must not inherit either.
    expect(getRuntimeCatalogModelDescriptor(sharedId, FOREIGN_SCOPE)).toBeUndefined();
    expect(resolveModelDescriptorWithRuntimeCatalog(sharedId, FOREIGN_SCOPE)?.reasoningTiers)
      .toBeUndefined();
  });

  // The bucket cap is a backstop, but evicting the BOUND machine would make the
  // common case refetch — it is the bucket every unpinned surface reads. Its
  // descriptors ride in the same bucket, so eviction must drop both together
  // rather than leaving a descriptor registry to grow on its own.
  it("caps machine buckets without ever evicting the bound machine", () => {
    rememberRuntimeCatalog(localModelCatalog("ollama/bound", ["low"]), { mode: "cached" });
    descriptorsFromAgentChatModelCatalog(getSharedRuntimeCatalog());
    expect(getRuntimeCatalogModelDescriptor("ollama/bound")).toBeDefined();

    // Far more machines than the cap, none of them the bound one.
    for (let i = 0; i < 20; i += 1) {
      const scopeKey = `remote:target-${i}:project-${i}`;
      rememberRuntimeCatalog(localModelCatalog(`ollama/m-${i}`, ["low"]), { mode: "cached", scopeKey });
      descriptorsFromAgentChatModelCatalog(getSharedRuntimeCatalog(scopeKey), undefined, scopeKey);
    }

    // The bound machine survived, catalog and descriptors together...
    expect(getSharedRuntimeCatalog()).not.toBeNull();
    expect(getRuntimeCatalogModelDescriptor("ollama/bound")).toBeDefined();
    // ...the most recent foreign machine is still cached...
    expect(getSharedRuntimeCatalog("remote:target-19:project-19")).not.toBeNull();
    // ...and the oldest foreign machine was evicted whole, leaving no orphaned
    // descriptors behind it.
    expect(getSharedRuntimeCatalog("remote:target-0:project-0")).toBeNull();
    expect(getRuntimeCatalogModelDescriptor("ollama/m-0", "remote:target-0:project-0")).toBeUndefined();
  });

  // A catalog fetch is async, so its bucket can be evicted or reset before the
  // response lands. Writing anyway would resurrect a machine the window stopped
  // tracking — and, after a reset, repopulate state something else now owns.
  it("drops a catalog response whose bucket was evicted or reset mid-flight", () => {
    const scopeKey = "remote:target-late:project-late";
    const serial = reserveRuntimeCatalogScope(scopeKey);

    // The bucket disappears while the request is in flight.
    resetModelPickerRuntimeCatalogForTests();

    const late = localModelCatalog("ollama/late", ["low"]);
    // The caller still gets the catalog back for immediate display...
    expect(rememberRuntimeCatalog(late, { mode: "cached", scopeKey, scopeSerial: serial })).toBe(late);
    // ...but the bucket is not resurrected.
    expect(getSharedRuntimeCatalog(scopeKey)).toBeNull();

    // A fresh reservation for the same key is a different bucket, and its own
    // response is written normally.
    const nextSerial = reserveRuntimeCatalogScope(scopeKey);
    expect(nextSerial).not.toBe(serial);
    const current = localModelCatalog("ollama/current", ["low"]);
    rememberRuntimeCatalog(current, { mode: "cached", scopeKey, scopeSerial: nextSerial });
    expect(getSharedRuntimeCatalog(scopeKey)).toBe(current);
  });

  // A sign-in lands while a forced read is out. That read describes the
  // machine before the sign-in: the re-read the sign-in starts must not join
  // it, and its answer must neither replace the catalog nor clear the mark.
  // A machine whose first read is still out has no catalog yet; that read is
  // just as old.
  it.each([
    ["with a catalog read before", true],
    ["while its first read is still out", false],
  ])("keeps a read that started before an invalidation from standing for the machine after it, %s", async (_label, seeded) => {
    const pin = { kind: "remote", key: "remote:t-login:p-login", targetId: "t-login", projectId: "p-login", rootPath: "/repo", displayName: "repo" } as never;
    const scopeKey = "remote:t-login:p-login";
    const answers: Array<(catalog: AgentChatModelCatalog) => void> = [];
    (window as unknown as { ade: unknown }).ade = {
      agentChat: { modelCatalog: vi.fn(() => new Promise<AgentChatModelCatalog>((resolve) => { answers.push(resolve); })) },
    };
    try {
      const seed = seeded ? localModelCatalog("ollama/seed", ["low"]) : null;
      if (seed) rememberRuntimeCatalog(seed, { mode: "force", scopeKey });
      const beforeLogin = fetchSharedRuntimeCatalog({ scopeKey, mode: "force", refreshProvider: "opencode", pin });
      const afterLogin = refreshRuntimeCatalogsForMachine(pin, { refreshProvider: "opencode" });
      await vi.waitFor(() => expect(answers).toHaveLength(2));

      answers[0]!(localModelCatalog("ollama/pre-login", ["low"]));
      await beforeLogin;
      expect(getSharedRuntimeCatalog(scopeKey)).toBe(seed);
      expect(runtimeCatalogScopeNeedsRefresh(scopeKey)).toBe(true);

      const fresh = localModelCatalog("ollama/post-login", ["low"]);
      answers[1]!(fresh);
      await afterLogin;
      expect(getSharedRuntimeCatalog(scopeKey)).toBe(fresh);
      expect(runtimeCatalogScopeNeedsRefresh(scopeKey)).toBe(false);
    } finally {
      delete (window as { ade?: unknown }).ade;
    }
  });

  it("marks provider freshness per machine so one machine's refresh cannot silence another's", () => {
    rememberRuntimeCatalog(cursorCatalog({ sdk: true, cli: true }), {
      mode: "force",
      refreshProvider: "cursor",
    });

    expect(runtimeCatalogProviderIsFresh("cursor", "sdk")).toBe(true);
    expect(runtimeCatalogProviderIsFresh("cursor", "sdk", FOREIGN_SCOPE)).toBe(false);
  });

  it("does not treat a cached OpenCode catalog as a live probe", () => {
    rememberRuntimeCatalog({
      fetchedAt: "2026-05-18T00:00:00.000Z",
      stale: false,
      groups: [{
        key: "opencode",
        displayName: "OpenCode",
        providers: [{
          key: "zen",
          displayName: "Zen",
          badgeColor: "#64748B",
          modelCount: 1,
          subsections: [{
            key: "zen",
            label: "Zen",
            models: [{
              id: "opencode/zen/ox-alpha-free",
              runtimeModelId: "zen/ox-alpha-free",
              provider: "opencode",
              providerKey: "zen",
              groupKey: "opencode",
              displayName: "ox alpha free",
              isDefault: false,
              isAvailable: true,
            }],
          }],
        }],
      }],
    } as unknown as AgentChatModelCatalog, { mode: "cached" });

    expect(runtimeCatalogProviderIsFresh("opencode")).toBe(false);

    rememberRuntimeCatalog({
      fetchedAt: "2026-05-18T00:00:01.000Z",
      stale: false,
      groups: [{
        key: "opencode",
        displayName: "OpenCode",
        providers: [{
          key: "zen",
          displayName: "Zen",
          badgeColor: "#64748B",
          modelCount: 1,
          subsections: [{
            key: "zen",
            label: "Zen",
            models: [{
              id: "opencode/zen/ox-alpha-free",
              runtimeModelId: "zen/ox-alpha-free",
              provider: "opencode",
              providerKey: "zen",
              groupKey: "opencode",
              displayName: "ox alpha free",
              isDefault: false,
              isAvailable: true,
            }],
          }],
        }],
      }],
    } as unknown as AgentChatModelCatalog, { mode: "force", refreshProvider: "opencode" });

    expect(runtimeCatalogProviderIsFresh("opencode")).toBe(true);
  });

  it("keeps live OpenCode thinking tiers in the composer machine bucket, not the unscoped one", () => {
    const liveId = "opencode/zen/ox-alpha-free";
    rememberRuntimeCatalog({
      fetchedAt: "2026-05-18T00:00:00.000Z",
      stale: false,
      groups: [{
        key: "opencode",
        displayName: "OpenCode",
        providers: [{
          key: "zen",
          displayName: "Zen",
          badgeColor: "#64748B",
          modelCount: 1,
          subsections: [{
            key: "zen",
            label: "Zen",
            models: [{
              id: liveId,
              runtimeModelId: "zen/ox-alpha-free",
              provider: "opencode",
              providerKey: "zen",
              groupKey: "opencode",
              displayName: "ox alpha free",
              isDefault: false,
              isAvailable: true,
              reasoningEfforts: ["low", "medium", "high", "max"].map((effort) => ({ effort })),
            }],
          }],
        }],
      }],
    } as unknown as AgentChatModelCatalog, { mode: "force", refreshProvider: "opencode", scopeKey: FOREIGN_SCOPE });
    descriptorsFromAgentChatModelCatalog(getSharedRuntimeCatalog(FOREIGN_SCOPE), undefined, FOREIGN_SCOPE);

    expect(resolveModelDescriptorWithRuntimeCatalog(liveId, FOREIGN_SCOPE)?.reasoningTiers)
      .toEqual(["low", "medium", "high", "max"]);
    expect(resolveModelDescriptorWithRuntimeCatalog(liveId)?.reasoningTiers).toBeUndefined();
  });
});

describe("requestModelCatalog", () => {
  const catalog: AgentChatModelCatalog = {
    fetchedAt: "2026-01-01T00:00:00.000Z",
    groups: [],
  };

  afterEach(() => {
    delete (window as { ade?: unknown }).ade;
  });

  it("reads personal Chats from personalChats.call", async () => {
    const personalCall = vi.fn(async () => ({ action: "modelCatalog", result: catalog }));
    const projectCatalog = vi.fn();
    (window as unknown as { ade: unknown }).ade = {
      personalChats: { call: personalCall },
      agentChat: { modelCatalog: projectCatalog },
    };
    await expect(requestModelCatalog({ mode: "cached" }, { catalogScopeKey: PERSONAL_CHAT_CATALOG_SCOPE }))
      .resolves.toEqual(catalog);
    expect(personalCall).toHaveBeenCalledWith({ action: "modelCatalog", args: { mode: "cached" } });
    expect(projectCatalog).not.toHaveBeenCalled();
  });

  it("reads project surfaces from agentChat.modelCatalog", async () => {
    const personalCall = vi.fn();
    const projectCatalog = vi.fn(async () => catalog);
    (window as unknown as { ade: unknown }).ade = {
      personalChats: { call: personalCall },
      agentChat: { modelCatalog: projectCatalog },
    };
    await expect(requestModelCatalog({ mode: "force" }, { catalogScopeKey: "" }))
      .resolves.toEqual(catalog);
    expect(projectCatalog).toHaveBeenCalledWith({ mode: "force" });
    expect(personalCall).not.toHaveBeenCalled();
  });
});

describe("ensureRuntimeCatalogDescriptors", () => {
  beforeEach(() => {
    resetRuntimeCatalogDescriptorCacheForTests();
  });

  function openCodeCatalog(modelId: string, reasoningEfforts: string[]): AgentChatModelCatalog {
    return {
      groups: [{
        key: "opencode",
        label: "OpenCode",
        providers: [{
          key: "deepseek",
          displayName: "DeepSeek",
          modelCount: 1,
          subsections: [{
            key: "deepseek",
            label: "DeepSeek",
            models: [{
              id: modelId,
              displayName: "DeepSeek V4.1 Flash",
              family: "opencode",
              groupKey: "opencode",
              isAvailable: true,
              supportsReasoning: true,
              reasoningEfforts: reasoningEfforts.map((effort) => ({ effort })),
            }],
          }],
        }],
      }],
      fetchedAt: "2026-05-18T00:00:00.000Z",
      stale: false,
    } as unknown as AgentChatModelCatalog;
  }

  // The composer's @ model menu and chip READ the runtime descriptor map, but
  // only the picker ever built it. So an OpenCode model resolved to the static
  // descriptor (no reasoning tiers) until a picker had been opened — the chip
  // showed no thinking level. Warming the scope fixes that.
  it("warms a scope's descriptors so an OpenCode model keeps its runtime tiers", () => {
    const id = "opencode/deepseek/deepseek-flash";
    rememberRuntimeCatalog(openCodeCatalog(id, ["none", "low", "high", "max"]), {
      mode: "cached",
      scopeKey: "machine-a",
    });

    ensureRuntimeCatalogDescriptors("machine-a");

    expect(resolveModelDescriptorWithRuntimeCatalog(id, "machine-a")?.reasoningTiers)
      .toEqual(["none", "low", "high", "max"]);
  });

  it("is a no-op for a scope whose catalog has not loaded", () => {
    ensureRuntimeCatalogDescriptors("machine-empty");
    expect(getRuntimeCatalogModelDescriptor("opencode/opencode-go/deepseek-v4.1-flash", "machine-empty"))
      .toBeUndefined();
  });

  // An unfiltered parse is memoized per scope on the catalog object's identity,
  // so the pane's read-only callers stop rebuilding a descriptor per row on every
  // mount. The registry is the other half of each row: a parse reads
  // `resolveModelDescriptor(id)` for everything the catalog does not state, so a
  // memo that outlived a registry change would keep serving the old answer — a
  // picker still showing a replaced OpenCode inventory. The generation key is
  // what prevents that, and this is the test that goes red without it.
  it("re-parses a catalog it has already parsed once the registry changes under it", () => {
    const id = "opencode/deepseek/deepseek-reparse";
    const catalog = openCodeCatalog(id, ["low", "high"]);
    rememberRuntimeCatalog(catalog, { mode: "cached", scopeKey: "machine-a" });

    const first = descriptorsFromAgentChatModelCatalog(catalog, undefined, "machine-a");
    const firstRow = first.models.find((model) => model.id === id);
    expect(firstRow).toBeDefined();
    expect(firstRow?.contextWindow).not.toBe(424242);

    // The catalog row says nothing about the context window, so it comes from the
    // registry. Replace the registry's answer for this id.
    replaceDynamicOpenCodeModelDescriptors([
      createDynamicOpenCodeModelDescriptor("", {
        openCodeProviderId: "deepseek",
        openCodeModelId: "deepseek-reparse",
        contextWindow: 424242,
      }),
    ]);

    // Same catalog OBJECT, so only the generation key can force the re-parse.
    const second = descriptorsFromAgentChatModelCatalog(catalog, undefined, "machine-a");
    expect(second.models.find((model) => model.id === id)?.contextWindow).toBe(424242);
  });
});

describe("runtime catalog Copilot freshness", () => {
  beforeEach(() => {
    resetModelPickerRuntimeCatalogForTests();
  });

  it("keeps Copilot stale when a refresh returns no Copilot models or the host marks the catalog stale", () => {
    rememberRuntimeCatalog({
      fetchedAt: "2026-05-18T00:00:00.000Z",
      stale: false,
      groups: [],
    } as unknown as AgentChatModelCatalog, { mode: "force", refreshProvider: "copilot" });
    expect(runtimeCatalogProviderIsFresh("copilot")).toBe(false);

    const copilotCatalog = (stale: boolean) => ({
      fetchedAt: "2026-05-18T00:00:01.000Z",
      stale,
      groups: [{
        key: "copilot",
        displayName: "GitHub Copilot",
        providers: [{
          key: "github-copilot",
          displayName: "GitHub Copilot",
          badgeColor: "#8250df",
          modelCount: 1,
          subsections: [{
            key: "default",
            label: "GitHub Copilot",
            models: [{
              id: "github-copilot/auto",
              runtimeModelId: "auto",
              provider: "copilot",
              providerKey: "github-copilot",
              groupKey: "copilot",
              displayName: "Auto",
              isDefault: true,
              isAvailable: true,
            }],
          }],
        }],
      }],
    } as unknown as AgentChatModelCatalog);

    // An unprobed force response flagged stale by the host never marks Copilot
    // fresh, and does not drop unrelated providers' freshness TTLs.
    rememberRuntimeCatalog(copilotCatalog(false), { mode: "force", refreshProvider: "opencode" });
    expect(runtimeCatalogProviderIsFresh("opencode")).toBe(true);
    rememberRuntimeCatalog(copilotCatalog(true), { mode: "force", refreshProvider: "copilot" });
    expect(runtimeCatalogProviderIsFresh("copilot")).toBe(false);
    expect(runtimeCatalogProviderIsFresh("opencode")).toBe(true);

    rememberRuntimeCatalog(copilotCatalog(false), { mode: "force", refreshProvider: "copilot" });
    expect(runtimeCatalogProviderIsFresh("copilot")).toBe(true);

    // When a later cached read reports host-side staleness (e.g. background
    // Copilot model discovery landed), the provider is no longer fresh.
    rememberRuntimeCatalog(copilotCatalog(true), { mode: "cached" });
    expect(runtimeCatalogProviderIsFresh("copilot")).toBe(false);
  });
});
