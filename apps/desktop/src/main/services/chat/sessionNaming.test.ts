import { describe, expect, it, vi } from "vitest";

import {
  BACKGROUND_UTILITY_CLAUDE_MODEL_ID,
  BACKGROUND_UTILITY_CODEX_MODEL_ID,
  BACKGROUND_UTILITY_CURSOR_MODEL_ID,
} from "../../../shared/backgroundUtilityModel";
import {
  createDynamicAcpModelDescriptor,
  createDynamicDroidCliModelDescriptor,
  createDynamicOpenCodeModelDescriptor,
  createDynamicPiModelDescriptor,
  getAvailableModels,
  getModelById,
  type ModelDescriptor,
} from "../../../shared/modelRegistry";
import {
  buildNamingModelCandidates,
  buildSessionIntelligenceModelCandidates,
  buildSessionMetadataPrompt,
  buildSessionMetadataSystemPrompt,
  clipFromEnd,
  extractLatestAssistantParagraphs,
  hasModelControlMarkup,
  isProviderLevelNamingFailure,
  parseGeneratedSessionMetadata,
  runNamingAcrossProviders,
  runSessionMetadataGeneration,
  SESSION_METADATA_SYSTEM_PROMPT,
} from "./sessionNaming";
import { branchVarsFallbackModelIds } from "./helperModelSelection";

// The registry is the source of truth for provider grouping, so the fixtures are
// real descriptors rather than hand-built shapes that could drift from it.
const ALL_MODELS = getAvailableModels([
  { type: "cli-subscription", cli: "codex", authenticated: true, path: "/usr/bin/codex", verified: true },
  { type: "cli-subscription", cli: "claude", authenticated: true, path: "/usr/bin/claude", verified: true },
] as never).filter((descriptor) => !descriptor.deprecated);

function modelsFor(...prefixes: string[]): ModelDescriptor[] {
  return ALL_MODELS.filter((descriptor) => prefixes.some((prefix) => descriptor.id.startsWith(prefix)));
}

const OPENAI_MODELS = modelsFor("openai/");
const ANTHROPIC_MODELS = modelsFor("anthropic/");

describe("hasModelControlMarkup", () => {
  // true: a model's raw output, never a title. false: words a person wrote.
  it.each([
    ["<｜tool▁call▁begin｜> AskQuestion", true],
    ["<|im_start|>assistant", true],
    ["[INST] fix the build [/INST]", true],
    ["<tool_call>{\"name\":\"read\"}</tool_call>", true],
    ["<invoke name=\"AskQuestion\">", true],
    ["Fix the <Button> focus ring", false],
    ["Compare a|b and c|d columns", false],
    ["Fix flaky login test", false],
  ])("%s -> %s", (raw, expected) => {
    expect(hasModelControlMarkup(raw)).toBe(expected);
  });
});

describe("isProviderLevelNamingFailure", () => {
  // true condemns the whole provider (the account or binary cannot run it);
  // false must still retry a sibling model on the same provider.
  it.each([
    [`{"status":400,"message":"The 'gpt-5.6-sol' model is not supported when using Codex with a ChatGPT account."}`, true],
    ["spawn codex ENOENT", true],
    ["401 unauthorized", true],
    ["Image input is not supported with Qwen native metadata tasks", true],
    ["codex: command not found", true],
    ["Claude failed: You've hit your weekly limit · resets 6am (America/New_York) (HTTP 429)", true],
    ["Codex exited with code 1\n\nYou've hit your usage limit. Try again later.", true],
    ["Image input is not supported for this model", false],
    ["json schema is not supported by this model", false],
    ["socket hang up", false],
    ["model_not_found", false],
    ["The model `gpt-x` does not exist", false],
  ])("classifies %s as provider-level=%s", (message, expected) => {
    expect(isProviderLevelNamingFailure(new Error(message))).toBe(expected);
  });
});

describe("buildNamingModelCandidates", () => {
  it("returns only the preferred models that are available, in order", () => {
    const candidates = buildNamingModelCandidates({
      availableModels: ALL_MODELS,
      preferred: [OPENAI_MODELS[0]?.id, OPENAI_MODELS[1]?.id],
    });

    expect(candidates).toEqual([OPENAI_MODELS[0]?.id, OPENAI_MODELS[1]?.id]);
  });

  it("drops unavailable and duplicate preferences instead of attempting them", () => {
    const candidates = buildNamingModelCandidates({
      availableModels: ALL_MODELS,
      preferred: [null, "", "openai/does-not-exist", ANTHROPIC_MODELS[0]?.id, ANTHROPIC_MODELS[0]?.id],
    });

    expect(candidates).toEqual([ANTHROPIC_MODELS[0]?.id]);
  });
});

const acp = (provider: Parameters<typeof createDynamicAcpModelDescriptor>[0], ...ids: string[]) =>
  ids.map((id) => createDynamicAcpModelDescriptor(provider, id));
const droid = (...ids: string[]) => ids.map((id) => createDynamicDroidCliModelDescriptor(id));
const curated = (...ids: string[]) => ids.map((id) => getModelById(id)!);
const priced = (descriptor: ModelDescriptor, inputPricePer1M?: number): ModelDescriptor =>
  inputPricePer1M == null ? descriptor : { ...descriptor, inputPricePer1M };
const openCode = (providerId: string, modelId: string, price?: number) =>
  priced(createDynamicOpenCodeModelDescriptor("", { openCodeProviderId: providerId, openCodeModelId: modelId }), price);
const pi = (providerId: string, modelId: string, price?: number) =>
  createDynamicPiModelDescriptor(providerId, modelId, price == null ? {} : { inputPricePer1M: price });

const OPENROUTER_SONNET = openCode("openrouter", "anthropic/claude-sonnet-5", 3);
const OPENROUTER_HAIKU = openCode("openrouter", "anthropic/claude-haiku-5", 1);
const OPENROUTER_NANO = openCode("openrouter", "openai/gpt-6-nano", 0.05);
const ADE_FREE = openCode("ade-free", "deepseek-v4.1-flash", 0.01);
const ZEN_FREE = openCode("opencode", "seaglass-alpha-free");

describe("buildSessionIntelligenceModelCandidates", () => {
  // Exactly one model per chat provider: the cheap helper for Claude, Codex,
  // and Cursor, the chat's own model for everyone else. Never a second
  // candidate, so a chat's content never reaches another vendor. toolType
  // only counts when no provider is set.
  it.each<[string, Parameters<typeof buildSessionIntelligenceModelCandidates>[0], string[]]>([
    ["claude: Haiku only, never the session model",
      { availableModels: ALL_MODELS, provider: "claude", sessionModelId: OPENAI_MODELS[0]!.id, sessionModel: "sonnet" },
      [BACKGROUND_UTILITY_CLAUDE_MODEL_ID]],
    ["codex: Luna only, never the session model",
      { availableModels: ALL_MODELS, provider: "codex", sessionModelId: ANTHROPIC_MODELS[0]!.id },
      [BACKGROUND_UTILITY_CODEX_MODEL_ID]],
    ["cursor: Composer only, with no Cursor inventory",
      { availableModels: [], provider: "cursor", sessionModelId: "cursor/grok-4-5" },
      [BACKGROUND_UTILITY_CURSOR_MODEL_ID]],
    ["OpenCode-wrapped Anthropic gets no Claude helper",
      { availableModels: ALL_MODELS, provider: "opencode", sessionModelId: ANTHROPIC_MODELS[0]!.id },
      [ANTHROPIC_MODELS[0]!.id]],
    ["an explicit non-ADE provider ignores toolType",
      { availableModels: ALL_MODELS, provider: "opencode", toolType: "claude-chat", sessionModelId: ANTHROPIC_MODELS[0]!.id },
      [ANTHROPIC_MODELS[0]!.id]],
    ["toolType picks the helper when provider is absent",
      { availableModels: ALL_MODELS, toolType: "claude-chat", sessionModelId: OPENAI_MODELS[0]!.id },
      [BACKGROUND_UTILITY_CLAUDE_MODEL_ID]],
    ["devin: the chat's own model",
      { availableModels: [], provider: "devin", sessionModelId: "devin/swe" },
      ["devin/swe"]],
    ["qwen: the chat's own model",
      { availableModels: [], provider: "qwen", sessionModelId: "qwen/qwen3-coder-plus" },
      ["qwen/qwen3-coder-plus"]],
    ["grok: the chat's own model",
      { availableModels: [], provider: "grok", sessionModelId: "xai/grok-4-6" },
      ["xai/grok-4-6"]],
    ["copilot: the chat's own model",
      { availableModels: [], provider: "copilot", sessionModelId: "github-copilot/auto" },
      ["github-copilot/auto"]],
    ["muse: the chat's own model",
      { availableModels: [], provider: "muse", sessionModelId: "muse/muse-spark-1.3" },
      ["muse/muse-spark-1.3"]],
    ["devin: SWE-2 Flash Medium first when the account lists it, then the chat's own model",
      { availableModels: acp("devin", "adaptive", "swe-2-flash-medium"), provider: "devin", sessionModelId: "devin/adaptive" },
      ["devin/swe-2-flash-medium", "devin/adaptive"]],
    ["antigravity: Hydrogen before Carbon on Gemini 4",
      {
        availableModels: acp("antigravity", "gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen", "claude-sonnet-5-5"),
        provider: "antigravity",
        sessionModelId: "antigravity/gemini-4-neon",
      },
      ["antigravity/gemini-4-hydrogen", "antigravity/gemini-4-neon"]],
    ["antigravity: Carbon chat steps down to Hydrogen",
      {
        availableModels: acp("antigravity", "gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen"),
        provider: "antigravity",
        sessionModelId: "antigravity/gemini-4-carbon",
      },
      ["antigravity/gemini-4-hydrogen", "antigravity/gemini-4-carbon"]],
    ["antigravity: Claude chat stays on Anthropic (Sonnet below Opus), never Gemini Hydrogen",
      {
        availableModels: acp("antigravity", "gemini-4-hydrogen", "claude-opus-5-5", "claude-sonnet-5-5"),
        provider: "antigravity",
        sessionModelId: "antigravity/claude-opus-5-5",
      },
      ["antigravity/claude-sonnet-5-5", "antigravity/claude-opus-5-5"]],
    ["antigravity: Flash Lite before Flash, never an image model or another runtime's Gemini",
      {
        availableModels: [
          ...acp("antigravity", "gemini-3.1-pro-high", "gemini-3-flash", "gemini-3.1-flash-lite", "gemini-3.1-flash-lite-image"),
          openCode("google", "gemini-3.1-flash-lite", 0.1),
        ],
        provider: "antigravity",
        sessionModelId: "antigravity/gemini-3.1-pro-high",
      },
      ["antigravity/gemini-3.1-flash-lite", "antigravity/gemini-3.1-pro-high"]],
    ["antigravity: Flash when no Flash Lite is listed",
      { availableModels: acp("antigravity", "gemini-3.1-pro-high", "gemini-3-flash"), provider: "antigravity", sessionModelId: "antigravity/gemini-3.1-pro-high" },
      ["antigravity/gemini-3-flash", "antigravity/gemini-3.1-pro-high"]],
    ["antigravity: a chat already on the lightest listed tier keeps it",
      { availableModels: acp("antigravity", "gemini-3.1-pro-high", "gemini-3.1-flash-lite"), provider: "antigravity", sessionModelId: "antigravity/gemini-3.1-flash-lite" },
      ["antigravity/gemini-3.1-flash-lite"]],
    ["droid: Haiku within the Anthropic line, never Luna or Flash",
      { availableModels: droid("claude-opus-5-5", "claude-haiku-5-5", "gpt-6-luna", "gemini-3-flash"), provider: "droid", sessionModelId: "droid/claude-opus-5-5" },
      ["droid/claude-haiku-5-5", "droid/claude-opus-5-5"]],
    ["droid: Luna within the OpenAI line",
      { availableModels: droid("gpt-6-sol", "claude-haiku-5-5", "gpt-6-luna"), provider: "droid", sessionModelId: "droid/gpt-6-sol" },
      ["droid/gpt-6-luna", "droid/gpt-6-sol"]],
    ["droid: a custom model names no vendor, so it keeps its own model",
      { availableModels: droid("custom:big-model", "custom:mini-model"), provider: "droid", sessionModelId: "droid/custom:big-model" },
      ["droid/custom:big-model"]],
    ["qwen: Coder Next before the chat's Coder Plus",
      { availableModels: curated("qwen/qwen3-coder-plus", "qwen/qwen3-coder-next", "qwen/qwen3.7-plus"), provider: "qwen", sessionModelId: "qwen/qwen3-coder-plus" },
      ["qwen/qwen3-coder-next", "qwen/qwen3-coder-plus"]],
    ["kimi: High Speed before Kimi for Coding",
      { availableModels: curated("moonshot/kimi-for-coding", "moonshot/kimi-for-coding-highspeed"), provider: "kimi", sessionModelId: "moonshot/kimi-for-coding" },
      ["moonshot/kimi-for-coding-highspeed", "moonshot/kimi-for-coding"]],
    ["grok: Grok 4.5 before Grok 4.6",
      { availableModels: curated("xai/grok-4-6", "xai/grok-4-5"), provider: "grok", sessionModelId: "xai/grok-4-6" },
      ["xai/grok-4-5", "xai/grok-4-6"]],
    ["opencode: the cheapest model of the same vendor on the same upstream",
      { availableModels: [OPENROUTER_SONNET, OPENROUTER_HAIKU, OPENROUTER_NANO, ADE_FREE, ZEN_FREE], provider: "opencode", sessionModelId: OPENROUTER_SONNET.id },
      [OPENROUTER_HAIKU.id, OPENROUTER_SONNET.id]],
    ["opencode: an ADE Free Models chat gets no helper, whatever else is priced",
      { availableModels: [OPENROUTER_SONNET, OPENROUTER_HAIKU, ADE_FREE], provider: "opencode", sessionModelId: ADE_FREE.id },
      []],
    ["opencode: an OpenCode free model chat runs its helper on a cheap paid model, never an ADE Free Model",
      { availableModels: [OPENROUTER_SONNET, OPENROUTER_HAIKU, ADE_FREE, ZEN_FREE], provider: "opencode", sessionModelId: ZEN_FREE.id },
      [OPENROUTER_HAIKU.id]],
    ["pi: the cheapest priced model of the same Pi provider",
      { availableModels: [pi("anthropic", "claude-opus-5-5", 5), pi("anthropic", "claude-haiku-5-5", 1), pi("openai", "gpt-6-nano", 0.05)], provider: "pi", sessionModelId: "pi/default/anthropic/claude-opus-5-5" },
      ["pi/default/anthropic/claude-haiku-5-5", "pi/default/anthropic/claude-opus-5-5"]],
    ["pi: no prices, the chat's own model",
      { availableModels: [pi("anthropic", "claude-opus-5-5"), pi("anthropic", "claude-haiku-5-5")], provider: "pi", sessionModelId: "pi/default/anthropic/claude-opus-5-5" },
      ["pi/default/anthropic/claude-opus-5-5"]],
    ["a session id and a different session model still give one candidate",
      { availableModels: ALL_MODELS, provider: "opencode", sessionModelId: ANTHROPIC_MODELS[0]!.id, sessionModel: OPENAI_MODELS[0]!.id },
      [ANTHROPIC_MODELS[0]!.id]],
    ["the session model survives an empty auth snapshot",
      { availableModels: [], sessionModelId: OPENAI_MODELS[0]!.id },
      [OPENAI_MODELS[0]!.id]],
    ["a session-model alias resolves to its canonical id",
      { availableModels: ALL_MODELS, sessionModel: "sonnet" },
      ["anthropic/claude-sonnet-5-5"]],
    ["an alias resolves with an empty auth snapshot",
      { availableModels: [], sessionModel: "sonnet" },
      ["anthropic/claude-sonnet-5-5"]],
  ])("%s", (_label, args, expected) => {
    expect(buildSessionIntelligenceModelCandidates(args)).toEqual(expected);
  });
});

describe("runNamingAcrossProviders", () => {
  it("skips the rest of a condemned provider without spending an attempt on it", async () => {
    const attempted: string[] = [];
    const onFailure = vi.fn();
    const candidates = buildNamingModelCandidates({
      availableModels: ALL_MODELS,
      preferred: [OPENAI_MODELS[0]?.id, OPENAI_MODELS[1]?.id],
    });

    const { result, attemptCount, selectedModelId } = await runNamingAcrossProviders<string>(candidates, {
      run: async (descriptor) => {
        attempted.push(descriptor.id);
        if (descriptor.id.startsWith("openai/")) {
          throw new Error("The model is not supported when using Codex with a ChatGPT account.");
        }
        return "Rename Naming Fallback";
      },
      onFailure,
    });

    expect(result).toBeNull();
    expect(attempted.filter((id) => id.startsWith("openai/"))).toHaveLength(1);
    expect(attempted.some((id) => id.startsWith("anthropic/"))).toBe(false);
    expect(attemptCount).toBe(1);
    expect(selectedModelId).toBe(attempted[0]);
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure.mock.calls[0]![0]).toMatchObject({ providerLevelFailure: true });
  });

  it("advances to the next candidate when a model answers unusably", async () => {
    const attempted: string[] = [];
    const { result } = await runNamingAcrossProviders<string>(
      buildNamingModelCandidates({
        availableModels: ALL_MODELS,
        preferred: [OPENAI_MODELS[0]?.id, ANTHROPIC_MODELS[0]?.id],
      }),
      {
        run: async (descriptor) => {
          attempted.push(descriptor.id);
          return attempted.length === 1 ? null : "Second Model Wins";
        },
        onFailure: vi.fn(),
      },
    );

    expect(attempted.length).toBe(2);
    expect(result).toBe("Second Model Wins");
  });

  it("stops without adopting anything once shouldStop flips", async () => {
    let renamedByUser = false;
    const onFailure = vi.fn();

    const { result, attemptCount } = await runNamingAcrossProviders<string>(
      buildNamingModelCandidates({ availableModels: ALL_MODELS, preferred: [OPENAI_MODELS[0]?.id] }),
      {
        shouldStop: () => renamedByUser,
        run: async () => {
          renamedByUser = true;
          return "Title The User Never Wanted";
        },
        onFailure,
      },
    );

    expect(result).toBeNull();
    expect(attemptCount).toBe(1);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it("reports the last attempt failure so the caller can name the real cause", async () => {
    const candidates = buildNamingModelCandidates({
      availableModels: ALL_MODELS,
      preferred: [OPENAI_MODELS[0]?.id, ANTHROPIC_MODELS[0]?.id],
    });

    const { result, lastFailure } = await runNamingAcrossProviders<string>(candidates, {
      run: async (descriptor) => {
        throw new Error(`no route for ${descriptor.id}`);
      },
      onFailure: vi.fn(),
    });

    expect(result).toBeNull();
    expect(lastFailure).toEqual({
      modelId: candidates[1],
      error: `no route for ${candidates[1]}`,
    });
  });

  it("clears the last failure once a later candidate answers", async () => {
    let attempts = 0;
    const { result, lastFailure } = await runNamingAcrossProviders<string>(
      buildNamingModelCandidates({
        availableModels: ALL_MODELS,
        preferred: [OPENAI_MODELS[0]?.id, ANTHROPIC_MODELS[0]?.id],
      }),
      {
        run: async () => {
          attempts += 1;
          if (attempts === 1) throw new Error("transient");
          return "Second Model Wins";
        },
        onFailure: vi.fn(),
      },
    );

    expect(result).toBe("Second Model Wins");
    expect(lastFailure).toBeNull();
  });

  it("gives up after three attempts instead of walking the whole registry", async () => {
    const attempted: string[] = [];
    const { result, attemptCount } = await runNamingAcrossProviders<string>(
      ALL_MODELS.map((descriptor) => descriptor.id),
      {
        run: async (descriptor) => {
          attempted.push(descriptor.id);
          throw new Error("socket hang up");
        },
        onFailure: vi.fn(),
      },
    );

    expect(result).toBeNull();
    expect(attemptCount).toBe(3);
    expect(attempted).toHaveLength(3);
  });
});

const normalizeTitle = (value: string): string | null => {
  const words = value.trim().split(/\s+/u).filter(Boolean);
  return words.length >= 2 ? words.slice(0, 6).join(" ") : null;
};
const normalizeStatusLine = (value: string): string | null => {
  const summary = value.trim().replace(/\s+/g, " ");
  return summary.length ? summary.slice(0, 72) : null;
};

describe("parseGeneratedSessionMetadata", () => {
  it("keeps the three naming fields when the model adds extra keys", () => {
    expect(parseGeneratedSessionMetadata({
      raw: {
        chatTitle: "Wire Rag Search",
        laneName: "Search Answer Path",
        statusLine: "Sources show before generate",
        notes: "Grok likes to annotate",
      },
      normalizeTitle,
      normalizeStatusLine,
    })).toEqual({
      chatTitle: "Wire Rag Search",
      laneName: "Search Answer Path",
      statusLine: "Sources show before generate",
    });
  });

  it("accepts a partial object and fenced JSON with surrounding prose", () => {
    expect(parseGeneratedSessionMetadata({
      raw: { chatTitle: "Wire Rag Search" },
      normalizeTitle,
      normalizeStatusLine,
    })).toEqual({
      chatTitle: "Wire Rag Search",
      laneName: null,
      statusLine: null,
    });

    expect(parseGeneratedSessionMetadata({
      raw: [
        "Sure, here is the metadata:",
        "```json",
        JSON.stringify({
          chatTitle: "Wire Rag Search",
          laneName: "Search Answer Path",
          statusLine: "Sources show before generate",
        }),
        "```",
      ].join("\n"),
      normalizeTitle,
      normalizeStatusLine,
    })).toEqual({
      chatTitle: "Wire Rag Search",
      laneName: "Search Answer Path",
      statusLine: "Sources show before generate",
    });
  });
});

describe("runSessionMetadataGeneration", () => {
  it("still reaches a JSON-capable namer when the chat model answers unusably", async () => {
    const attempted: string[] = [];
    const { result } = await runSessionMetadataGeneration({
      candidateModelIds: [OPENAI_MODELS[0]!.id, ANTHROPIC_MODELS[0]!.id],
      cwd: "/tmp",
      prompt: "Refresh this chat",
      runPrompt: async ({ modelId }) => {
        attempted.push(modelId);
        if (modelId.startsWith("openai/")) {
          return { text: "I named it. Hope that helps!" };
        }
        return {
          text: JSON.stringify({
            chatTitle: "Wire Rag Search",
            laneName: "Search Answer Path",
            statusLine: "Sources show before generate",
          }),
        };
      },
      normalizeTitle,
      normalizeStatusLine,
      onFailure: vi.fn(),
    });

    expect(attempted[0]?.startsWith("openai/")).toBe(true);
    expect(attempted.some((id) => id.startsWith("anthropic/"))).toBe(true);
    expect(result).toEqual({
      chatTitle: "Wire Rag Search",
      laneName: "Search Answer Path",
      statusLine: "Sources show before generate",
    });
  });
  it("selects allowed helper fallbacks for branch-var Auto-fill and excludes DAEX Free and free-tier models", () => {
    const zenFree = openCode("opencode", "glm-4-free", 0);
    const haiku = getModelById(BACKGROUND_UTILITY_CLAUDE_MODEL_ID)!;
    const paidOther = openCode("anthropic", "claude-sonnet-4-5", 3);

    expect(branchVarsFallbackModelIds([ADE_FREE, zenFree])).toEqual([]);
    expect(branchVarsFallbackModelIds([ADE_FREE, zenFree, paidOther])).toEqual([paidOther.id]);
    expect(branchVarsFallbackModelIds([ADE_FREE, paidOther, haiku])).toEqual([haiku.id]);
  });
});

describe("session metadata context helpers", () => {
  it("clips from the end so the latest work survives the prompt cap", () => {
    expect(clipFromEnd("abcdefghij", 4)).toBe("…(earlier omitted)\nghij");
    expect(clipFromEnd("short", 40)).toBe("short");
  });

  it("takes the last two or three assistant paragraphs for the status line", () => {
    expect(extractLatestAssistantParagraphs([
      { role: "user", text: "fix login" },
      { role: "assistant", text: "First look.\n\nOpened the auth store.\n\nWired the fallback and the tests are running." },
    ])).toBe("First look.\n\nOpened the auth store.\n\nWired the fallback and the tests are running.");
    expect(extractLatestAssistantParagraphs([
      { role: "assistant", text: "Intro.\n\nHunk one.\n\nHunk two.\n\nCurrently rebasing onto main." },
    ], 3)).toBe("Hunk one.\n\nHunk two.\n\nCurrently rebasing onto main.");
  });

  it("sends a lean status-only prompt even when a full transcript and git dump are passed", () => {
    const prompt = buildSessionMetadataPrompt({
      provider: "cursor",
      chatModel: "grok-4.6",
      currentLaneName: "Auth fallback",
      currentChatTitle: "Desktop auth fallback",
      currentStatusLine: "Opened the auth store",
      worktreeName: "start-ctonext-skill-session-lane",
      requestedFields: ["statusLine"],
      goal: "should not appear",
      summary: "should not appear either",
      originalRequest: "start skill using aws other",
      threadTranscript: "User: rewrite every naming prompt\nAssistant: Looked at executeTask first.",
      latestAssistantParagraphs: "Wired the fallback and the tests are running.",
      laneThreads: "- Fix login (this thread)\n- Review auth tests",
      laneWorkVersusRemote: "Compared to origin/main:\nChanged files:\nM apps/desktop/src/auth.ts",
    });
    expect(prompt).toContain("long-running coding thread");
    expect(prompt).toContain("Users manage many threads");
    expect(prompt).toContain("Lane name: Auth fallback");
    expect(prompt).toContain("Worktree: start-ctonext-skill-session-lane");
    expect(prompt).toContain("Chat title: Desktop auth fallback");
    expect(prompt).toContain("Wired the fallback and the tests are running.");
    expect(prompt).toContain("Repeat the current chatTitle and laneName unchanged");
    expect(prompt).not.toContain("rewrite every naming prompt");
    expect(prompt).not.toContain("Review auth tests");
    expect(prompt).not.toContain("apps/desktop/src/auth.ts");
    expect(prompt).not.toContain("start skill using aws other");
    expect(prompt).not.toContain("source for chatTitle");
  });

  it("sends this thread's transcript for a title-only refresh and omits git work", () => {
    const prompt = buildSessionMetadataPrompt({
      provider: "cursor",
      chatModel: "grok-4.6",
      currentLaneName: "Auth fallback",
      currentChatTitle: "Old title",
      requestedFields: ["title"],
      threadTranscript: "User: fix login\nAssistant: Wired the fallback.",
      latestAssistantParagraphs: "Wired the fallback.",
      laneThreads: "- Review auth tests",
      laneWorkVersusRemote: "Compared to origin/main:\nChanged files:\nM apps/desktop/src/auth.ts",
    });
    expect(prompt).toContain("source for chatTitle");
    expect(prompt).toContain("User: fix login");
    expect(prompt).toContain("Repeat these current values unchanged: laneName, statusLine.");
    expect(prompt).not.toContain("source for statusLine");
    expect(prompt).not.toContain("Review auth tests");
    expect(prompt).not.toContain("differs from remote");
  });
});

describe("buildSessionMetadataSystemPrompt", () => {
  it("keeps the all-three namer instructions when every field is requested", () => {
    expect(buildSessionMetadataSystemPrompt(["title", "laneName", "statusLine"]))
      .toBe(SESSION_METADATA_SYSTEM_PROMPT);
    expect(buildSessionMetadataSystemPrompt()).toBe(SESSION_METADATA_SYSTEM_PROMPT);
  });

});
