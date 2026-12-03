import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createDynamicOpenCodeModelDescriptor,
  getDynamicOpenCodeModelDescriptors,
  replaceDynamicOpenCodeModelDescriptors,
} from "../../../shared/modelRegistry";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __setOpenCodeInventoryPersistencePathForTests,
  classifyOpenCodeVariants,
  clearOpenCodeInventoryCache,
  peekOpenCodeInventoryCache,
  probeOpenCodeProviderInventory,
} from "./openCodeInventory";

// The OpenCode server is a child process; the probe leases it here.
const serverMock = vi.hoisted(() => ({ lease: null as unknown }));
vi.mock("./openCodeServer", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./openCodeServer")>()),
  acquireOpenCodeServer: vi.fn(async () => serverMock.lease),
}));
vi.mock("./openCodeBinaryManager", () => ({ resolveOpenCodeBinaryPath: () => "opencode" }));

describe("OpenCode provider inventory", () => {
  it("maps OpenCode 2.0 model variants to ADE effort and service tiers", () => {
    const variants = classifyOpenCodeVariants({
      variants: [
        { id: "default" },
        { id: "medium" },
        { id: "xhigh" },
        { id: "high-fast" },
        { id: "fast" },
        { id: "free" },
        { id: "budget" },
      ],
    });

    expect(variants).toEqual({
      reasoningTiers: ["medium", "xhigh", "free", "budget"],
      serviceTiers: ["fast"],
      variantKeys: {},
      fastVariantKeys: { high: "high-fast" },
    });
    expect(classifyOpenCodeVariants({}).reasoningTiers).toEqual([]);
    expect(classifyOpenCodeVariants({ variants: [{ id: "default" }] }).serviceTiers).toEqual([]);
  });

  it("hydrates selectable descriptors from the project's persisted inventory after another project replaces the registry", () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-opencode-inventory-"));
    const cachePath = path.join(tempDir, "inventory.json");
    const projectRoot = path.join(tempDir, "project");
    const projectConfig = {};
    const previousDescriptors = getDynamicOpenCodeModelDescriptors();
    const projectDescriptor = createDynamicOpenCodeModelDescriptor("", {
      displayName: "Project inventory GPT",
      capabilities: { tools: true, vision: false, reasoning: false, streaming: true },
      openCodeProviderId: "openai",
      openCodeModelId: "gpt-5.4",
    });
    const otherProjectDescriptor = createDynamicOpenCodeModelDescriptor("", {
      displayName: "Other project's GPT",
      capabilities: { tools: true, vision: false, reasoning: true, streaming: true },
      openCodeProviderId: "openai",
      openCodeModelId: "gpt-5.4",
    });
    const fingerprintInput = {
      apiKeys: {},
      customModelSlugs: [],
      customProviders: [],
      discoveredModels: [],
      localProviders: {},
      storedKeys: [],
    };
    const configFingerprint = createHash("sha256")
      .update(JSON.stringify(fingerprintInput))
      .digest("hex");

    try {
      __setOpenCodeInventoryPersistencePathForTests(cachePath);
      fs.writeFileSync(cachePath, JSON.stringify({
        version: 5,
        entries: {
          [projectRoot]: {
            savedAt: Date.now(),
            configFingerprint,
            passiveConfigFingerprint: configFingerprint,
            stale: false,
            modelIds: [projectDescriptor.id],
            providers: [{ id: "openai", name: "OpenAI", connected: true, modelCount: 1, availableModelCount: 1 }],
            registryDescriptors: [projectDescriptor],
            authMethods: {},
          },
        },
      }), "utf8");
      replaceDynamicOpenCodeModelDescriptors([otherProjectDescriptor]);

      const inventory = peekOpenCodeInventoryCache({ projectRoot, projectConfig });

      expect(inventory?.modelIds).toEqual([projectDescriptor.id]);
      expect(inventory?.descriptors).toEqual([projectDescriptor]);
      expect(inventory?.descriptors[0]?.displayName).toBe("Project inventory GPT");
      expect(inventory?.descriptors[0]?.capabilities.reasoning).toBe(false);
    } finally {
      clearOpenCodeInventoryCache();
      replaceDynamicOpenCodeModelDescriptors(previousDescriptors);
      __setOpenCodeInventoryPersistencePathForTests(null);
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  describe("probe on a server that just started", () => {
    afterEach(() => {
      vi.useRealTimers();
      clearOpenCodeInventoryCache();
      __setOpenCodeInventoryPersistencePathForTests(null);
    });

    // The order measured on 2.4.2 with a fresh data home: the server's start
    // already waited for this folder's plugins, so the probe's own wait returns
    // at once, and models.dev adds a model about 0.6 s later.
    it("never saves the list it read before the first models.dev refresh", async () => {
      vi.useFakeTimers();
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-opencode-probe-"));
      const cachePath = path.join(tempDir, "inventory.json");
      const projectRoot = path.join(tempDir, "project");
      __setOpenCodeInventoryPersistencePathForTests(cachePath);
      const startedAt = Date.now() - 800;
      const refreshedAt = startedAt + 1_400;
      const model = (id: string) => ({ id, providerID: "opencode", name: id, variants: [] });
      serverMock.lease = {
        key: "shared",
        url: "http://127.0.0.1:1",
        password: "x",
        startedAt,
        isAlive: () => true,
        listen: () => () => {},
        updateConfig: () => {},
        release: () => {},
        client: {
          plugin: { list: async () => ({ data: [{ id: "builtin" }] }) },
          integration: { list: async () => ({ data: [] }) },
          provider: { list: async () => ({ data: [{ id: "opencode", name: "OpenCode Zen" }] }) },
          model: {
            list: async () => ({
              data: Date.now() >= refreshedAt
                ? [model("big-pickle"), model("seaglass-alpha-free")]
                : [model("big-pickle")],
            }),
          },
        },
      };
      const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      try {
        const probe = probeOpenCodeProviderInventory({ projectRoot, projectConfig: {}, logger: logger as never, force: true });
        await vi.runAllTimersAsync();
        const result = await probe;

        const persisted = fs.existsSync(cachePath)
          ? (JSON.parse(fs.readFileSync(cachePath, "utf8")) as { entries: Record<string, { registryDescriptors: Array<{ openCodeModelId?: string }> }> }).entries[projectRoot]
          : undefined;
        if (persisted) {
          expect(persisted.registryDescriptors.map((d) => d.openCodeModelId)).toContain("seaglass-alpha-free");
        }
        expect(result.descriptors.map((d) => d.openCodeModelId)).toContain("seaglass-alpha-free");
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    // OpenCode's `ModelCost.input` is USD per million tokens, the unit of
    // `inputPricePer1M`; a background helper picks the cheapest model by it.
    it("copies each model's base price per million tokens, and none for a free, zero-priced or deprecated model", async () => {
      vi.useFakeTimers();
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ade-opencode-price-"));
      __setOpenCodeInventoryPersistencePathForTests(path.join(tempDir, "inventory.json"));
      const rate = (input: number, output: number, tier?: number) => ({
        ...(tier ? { tier: { type: "context", size: tier } } : {}),
        input,
        output,
        cache: { read: 0, write: 0 },
      });
      const model = (providerID: string, id: string, cost: unknown[], status = "active") =>
        ({ id, providerID, name: id, variants: [], cost, status });
      serverMock.lease = {
        key: "shared",
        url: "http://127.0.0.1:1",
        password: "x",
        startedAt: Date.now() - 60_000,
        isAlive: () => true,
        listen: () => () => {},
        updateConfig: () => {},
        release: () => {},
        client: {
          plugin: { list: async () => ({ data: [{ id: "builtin" }] }) },
          integration: { list: async () => ({ data: [] }) },
          provider: {
            list: async () => ({
              data: [{ id: "anthropic", name: "Anthropic" }, { id: "github-copilot", name: "Copilot" }, { id: "opencode", name: "OpenCode Zen" }],
            }),
          },
          model: {
            list: async () => ({
              data: [
                model("anthropic", "claude-sonnet-5-5", [rate(6, 30, 200_000), rate(3, 15)]),
                model("anthropic", "claude-haiku-3", [rate(0.25, 1.25)], "deprecated"),
                model("github-copilot", "claude-opus-5-5", [rate(0, 0)]),
                model("opencode", "seaglass-alpha-free", [rate(0.5, 1)]),
              ],
            }),
          },
        },
      };
      const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      try {
        const probe = probeOpenCodeProviderInventory({ projectRoot: path.join(tempDir, "project"), projectConfig: {}, logger: logger as never, force: true });
        await vi.runAllTimersAsync();
        const result = await probe;
        const prices = Object.fromEntries(result.descriptors.map((d) => [d.providerModelId, [d.inputPricePer1M, d.outputPricePer1M]]));
        expect(prices).toEqual({
          "anthropic/claude-sonnet-5-5": [3, 15],
          "anthropic/claude-haiku-3": [undefined, undefined],
          "github-copilot/claude-opus-5-5": [undefined, undefined],
          "opencode/seaglass-alpha-free": [undefined, undefined],
        });
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });
});
