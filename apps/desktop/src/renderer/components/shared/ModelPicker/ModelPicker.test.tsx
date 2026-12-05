/* @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createDynamicCursorCliModelDescriptor,
  createDynamicOpenCodeModelDescriptor,
  createDynamicPiModelDescriptor,
  type ModelDescriptor,
} from "../../../../shared/modelRegistry";
import type { AgentChatModelCatalog } from "../../../../shared/types";
import { resolveAdeCloudDraftModelIds } from "../../../state/cloudModelCatalog";

vi.mock("@lobehub/icons", () => {
  const brand = () => {
    const Component = () => null;
    Object.assign(Component, {
      Avatar: () => null,
      Color: () => null,
      Combine: () => null,
      Text: () => null,
      colorPrimary: "#888",
      title: "stub",
    });
    return Component;
  };
  return {
    Anthropic: brand(),
    Claude: brand(),
    Codex: brand(),
    Cursor: brand(),
    Gemini: brand(),
    GithubCopilot: brand(),
    Google: brand(),
    Grok: brand(),
    Groq: brand(),
    Kimi: brand(),
    LmStudio: brand(),
    Ollama: brand(),
    OpenAI: brand(),
    OpenCode: brand(),
    OpenRouter: brand(),
    Qwen: brand(),
    XAI: brand(),
  };
});

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: (options: {
    count: number;
    estimateSize: () => number;
    getItemKey?: (index: number) => string | number;
  }) => {
    const size = options.estimateSize();
    const renderedCount = options.count > 80 ? 36 : options.count;
    return {
      getTotalSize: () => options.count * size,
      getVirtualItems: () => Array.from({ length: renderedCount }, (_, index) => ({
        index,
        key: options.getItemKey?.(index) ?? index,
        start: index * size,
        size,
      })),
      measureElement: vi.fn(),
      scrollToIndex: vi.fn(),
    };
  },
}));

const favoriteStore = new Set<string>();
const recentStore: string[] = [];
let authOnlyState = false;
const reasoningByFamilyStore: Record<string, string> = {};
let providerAuthStatusInternal: Record<string, "ok" | "unauthed" | "limited"> = {};
let providerAuthStatusOptions: Array<{ loadStatus?: boolean } | undefined> = [];
let opencodeBinaryInstalledInternal = true;

// Stable functions, like the real store's, so row memo checks see real churn.
vi.mock("./useModelFavorites", () => {
  const isFavorite = (id: string) => favoriteStore.has(id);
  const toggleFavorite = (id: string) => {
    if (favoriteStore.has(id)) favoriteStore.delete(id);
    else favoriteStore.add(id);
  };
  return {
    useModelFavorites: () => ({ favorites: [...favoriteStore], isFavorite, toggleFavorite }),
  };
});

vi.mock("./useModelRecents", () => {
  const recordUsage = (id: string) => {
    const idx = recentStore.indexOf(id);
    if (idx !== -1) recentStore.splice(idx, 1);
    recentStore.unshift(id);
  };
  return { useModelRecents: () => ({ recents: [...recentStore], recordUsage }) };
});

vi.mock("./useAuthOnlyFilter", () => ({
  useAuthOnlyFilter: () => ({
    authOnly: authOnlyState,
    toggleAuthOnly: () => {
      authOnlyState = !authOnlyState;
    },
  }),
}));

vi.mock("./useReasoningByFamily", () => ({
  useReasoningByFamily: () => ({
    byFamily: { ...reasoningByFamilyStore },
    rememberReasoning: (family: string, effort: string | null) => {
      if (effort == null || effort.length === 0) {
        delete reasoningByFamilyStore[family];
      } else {
        reasoningByFamilyStore[family] = effort;
      }
    },
    getReasoningForFamily: (family: string) => reasoningByFamilyStore[family] ?? null,
  }),
}));

vi.mock("./useProviderAuthStatus", () => ({
  useProviderAuthStatus: (options?: { loadStatus?: boolean }) => {
    providerAuthStatusOptions.push(options);
    return {
      status: { ...providerAuthStatusInternal },
      opencodeBinaryInstalled: opencodeBinaryInstalledInternal,
      binaryProbed: true,
      loaded: true,
    };
  },
  revalidateProviderAuthStatus: () => undefined,
}));

type SearchItem = {
  name: string;
  shortName?: string;
  subProvider?: string;
  family: string;
  providerDisplayName: string;
  isFavorite?: boolean;
};

vi.mock("./modelPickerSearch", () => ({
  scoreModelPickerSearch: (item: SearchItem, query: string): number | null => {
    const q = query.trim().toLowerCase();
    if (!q.length) return 0;
    const hay = `${item.name} ${item.shortName ?? ""} ${item.family}`.toLowerCase();
    return hay.includes(q) ? 0 : null;
  },
}));

vi.mock("./modelOrdering", () => ({
  sortModelItems: <T extends { modelId: string }>(items: T[]): T[] => [...items],
}));

import { composeModelPickerTriggerLabel, ModelPicker } from "./ModelPicker";
import { deriveConfiguredModelIds } from "../../../lib/modelOptions";
import { cursorProviderAvailable } from "../../../lib/platform";
import {
  rememberRuntimeCatalog,
  resetModelPickerRuntimeCatalogForTests,
  runtimeCatalogProviderIsFresh,
} from "./runtimeCatalogCache";
import {
  getRuntimeCatalogModelDescriptor,
  resetRuntimeCatalogDescriptorCacheForTests,
} from "./modelCatalog";

const SONNET: ModelDescriptor = {
  id: "anthropic/claude-sonnet-5",
  shortId: "sonnet",
  displayName: "Claude Sonnet 5",
  family: "anthropic",
  authTypes: ["cli-subscription"],
  contextWindow: 200_000,
  maxOutputTokens: 32_000,
  capabilities: { tools: true, vision: true, reasoning: true, streaming: true },
  reasoningTiers: ["low", "medium", "high"],
  color: "#8B5CF6",
  providerRoute: "claude-cli",
  providerModelId: "sonnet",
  cliCommand: "claude",
  isCliWrapped: true,
};

const OPUS: ModelDescriptor = {
  id: "anthropic/claude-opus-4-8",
  shortId: "opus-4.8",
  displayName: "Claude Opus 4.8",
  family: "anthropic",
  authTypes: ["cli-subscription"],
  contextWindow: 1_000_000,
  maxOutputTokens: 128_000,
  capabilities: { tools: true, vision: true, reasoning: true, streaming: true },
  reasoningTiers: ["low", "medium", "high", "xhigh", "max"],
  color: "#D97706",
  providerRoute: "claude-cli",
  providerModelId: "claude-opus-4-8",
  cliCommand: "claude",
  isCliWrapped: true,
};

const GPT: ModelDescriptor = {
  id: "openai/gpt-5.5",
  shortId: "gpt-5.5",
  displayName: "GPT-5.5",
  family: "openai",
  authTypes: ["cli-subscription"],
  contextWindow: 1_000_000,
  maxOutputTokens: 128_000,
  capabilities: { tools: true, vision: true, reasoning: true, streaming: true },
  reasoningTiers: ["low", "medium", "high"],
  color: "#10A37F",
  providerRoute: "codex-cli",
  providerModelId: "gpt-5.5",
  cliCommand: "codex",
  isCliWrapped: true,
};

const FAST_GPT: ModelDescriptor = {
  ...GPT,
  serviceTiers: ["fast"],
};

const FAST_GPT_ALT: ModelDescriptor = {
  ...GPT,
  id: "openai/gpt-5.4-mini",
  shortId: "gpt-5.4-mini",
  displayName: "GPT-5.4 Mini",
  providerModelId: "gpt-5.4-mini",
  serviceTiers: ["fast"],
};

const SLOW_GPT: ModelDescriptor = {
  ...GPT,
  id: "openai/gpt-5.4-thinking",
  shortId: "gpt-5.4-thinking",
  displayName: "GPT-5.4 Thinking",
  providerModelId: "gpt-5.4-thinking",
};

const OPENCODE_MODEL: ModelDescriptor = {
  id: "opencode/anthropic/claude-sonnet-5",
  shortId: "claude-sonnet-5",
  displayName: "Claude Sonnet 5 via OpenCode",
  family: "opencode",
  authTypes: ["api-key"],
  contextWindow: 200_000,
  maxOutputTokens: 32_000,
  capabilities: { tools: true, vision: true, reasoning: true, streaming: true },
  reasoningTiers: ["low", "medium", "high"],
  color: "#D97706",
  providerRoute: "opencode",
  providerModelId: "anthropic/claude-sonnet-5",
  openCodeProviderId: "anthropic",
  openCodeModelId: "claude-sonnet-5",
  isCliWrapped: false,
};

const PI_MODEL = createDynamicPiModelDescriptor("openai-codex", "gpt-5.4", {
  profileId: "work",
  displayName: "GPT-5.4 via Pi",
});

const MODELS: ModelDescriptor[] = [SONNET, OPUS, GPT];

beforeEach(() => {
  favoriteStore.clear();
  recentStore.length = 0;
  authOnlyState = false;
  for (const key of Object.keys(reasoningByFamilyStore)) delete reasoningByFamilyStore[key];
  providerAuthStatusInternal = {};
  providerAuthStatusOptions = [];
  opencodeBinaryInstalledInternal = true;
  resetModelPickerRuntimeCatalogForTests();
  resetRuntimeCatalogDescriptorCacheForTests();
  Object.defineProperty(window, "ade", {
    configurable: true,
    writable: true,
    value: undefined,
  });
});

afterEach(() => {
  cleanup();
});

function renderPicker(overrides: Partial<React.ComponentProps<typeof ModelPicker>> = {}) {
  const onChange = vi.fn();
  const utils = render(
    <ModelPicker
      value={SONNET.id}
      onChange={onChange}
      models={MODELS}
      {...overrides}
    />,
  );
  return { ...utils, onChange };
}

// The open picker expands into the full registry, so fast-mode assertions have
// to be scoped to a specific row rather than counted across the list.
async function findModelRow(modelId: string): Promise<HTMLElement> {
  return await waitFor(() => {
    const row = document.querySelector<HTMLElement>(`[data-model-id="${modelId}"]`);
    if (!row) throw new Error(`row not rendered for ${modelId}`);
    return row;
  });
}

describe("composeModelPickerTriggerLabel", () => {
  it("appends Fast only when fast mode is on and the model supports it", () => {
    expect(composeModelPickerTriggerLabel({ model: FAST_GPT, value: FAST_GPT.id, fastMode: true }))
      .toBe(`${FAST_GPT.displayName} Fast`);
    expect(composeModelPickerTriggerLabel({ model: FAST_GPT, value: FAST_GPT.id, fastMode: false }))
      .toBe(FAST_GPT.displayName);
    expect(composeModelPickerTriggerLabel({ model: OPUS, value: OPUS.id, fastMode: true }))
      .toBe(OPUS.displayName);
  });

  it("honours an explicit capability override", () => {
    expect(composeModelPickerTriggerLabel({
      model: OPUS,
      value: OPUS.id,
      fastMode: true,
      fastModeSupported: true,
    })).toBe(`${OPUS.displayName} Fast`);
    expect(composeModelPickerTriggerLabel({
      model: FAST_GPT,
      value: FAST_GPT.id,
      fastMode: true,
      fastModeSupported: false,
    })).toBe(FAST_GPT.displayName);
  });

  it("falls back to the raw value, then to a placeholder, and never suffixes either", () => {
    expect(composeModelPickerTriggerLabel({ model: undefined, value: "vendor/mystery", fastMode: true }))
      .toBe("vendor/mystery");
    expect(composeModelPickerTriggerLabel({ model: undefined, value: "  ", fastMode: true }))
      .toBe("Select model");
  });

  it("names a preset chat by the preset and suffixes nothing onto it", () => {
    // The trigger is 152px wide. "<preset> - <model> Fast" truncates to
    // neither, and the preset is the thing the user chose and recognises; the
    // model reaches them through the trigger's title instead.
    expect(composeModelPickerTriggerLabel({
      model: FAST_GPT,
      value: FAST_GPT.id,
      fastMode: true,
      presetName: "Opus on work",
    })).toBe("Opus on work");
  });

  it("falls back to the model when the preset name is blank or absent", () => {
    // A preset the user deleted or renamed to nothing must not blank the chip.
    expect(composeModelPickerTriggerLabel({ model: OPUS, value: OPUS.id, presetName: "  " }))
      .toBe(OPUS.displayName);
    expect(composeModelPickerTriggerLabel({ model: OPUS, value: OPUS.id, presetName: null }))
      .toBe(OPUS.displayName);
  });
});

describe("ModelPicker", () => {
  it("renders the active model on the trigger and opens the popover on click", async () => {
    const user = userEvent.setup();
    renderPicker();

    const trigger = screen.getByRole("button", { name: /Select model/i });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    await user.click(trigger);

    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const modelList = screen.getByRole("listbox", { name: /models/i });
    expect(modelList.getAttribute("aria-activedescendant")).toBeNull();
    expect(screen.getAllByRole("option").length).toBeGreaterThan(0);
  });

  it("consumes an open request while disabled without reopening after re-enable", async () => {
    const onOpenRequestHandled = vi.fn();
    const { rerender } = renderPicker({
      disabled: true,
      openRequestKey: 1,
      onOpenRequestHandled,
    });

    await waitFor(() => expect(onOpenRequestHandled).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: /Select model/i }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("listbox", { name: /models/i })).toBeNull();

    rerender(
      <ModelPicker
        value={SONNET.id}
        onChange={vi.fn()}
        models={MODELS}
        openRequestKey={undefined}
        onOpenRequestHandled={onOpenRequestHandled}
      />,
    );

    expect(screen.getByRole("button", { name: /Select model/i }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("listbox", { name: /models/i })).toBeNull();
    expect(onOpenRequestHandled).toHaveBeenCalledTimes(1);
  });

  it("respects hidePermissionRail when forwarded", async () => {
    const user = userEvent.setup();
    renderPicker({ hidePermissionRail: true });

    await user.click(screen.getByRole("button", { name: /Select model/i }));

    expect(screen.queryByTestId("model-picker-permission-row")).toBeNull();
  });

  it("closes the popover when Escape is pressed", async () => {
    const user = userEvent.setup();
    renderPicker();

    const trigger = screen.getByRole("button", { name: /Select model/i });
    await user.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");

    await user.keyboard("{Escape}");

    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("selects a model when its row is clicked", async () => {
    const user = userEvent.setup();
    const { onChange } = renderPicker();

    await user.click(screen.getByRole("button", { name: /Select model/i }));

    const opusRow = screen
      .getAllByRole("option")
      .find((el) => el.getAttribute("data-model-id") === OPUS.id);
    expect(opusRow).toBeDefined();

    await user.click(opusRow!);

    expect(onChange).toHaveBeenCalledWith(OPUS.id);
  });

  it("keeps keyboard navigation and focused-row styling with listbox semantics", async () => {
    const user = userEvent.setup();
    renderPicker();

    await user.click(screen.getByRole("button", { name: /Select model/i }));

    const modelList = screen.getByRole("listbox", { name: /models/i });
    const content = document.querySelector('[data-model-picker-content="true"]')!;
    const rows = within(modelList).getAllByRole("option");
    const isFocusedRow = (row: HTMLElement) => row.closest('[data-focused="true"]') != null;
    const initialFocused = rows.find(isFocusedRow);
    expect(initialFocused).toBeDefined();
    expect(initialFocused?.tabIndex).toBe(0);
    expect(initialFocused?.getAttribute("aria-current")).toBe("true");

    fireEvent.keyDown(content, { key: "ArrowDown" });

    const nextFocused = rows.find(isFocusedRow);
    expect(nextFocused).toBeDefined();
    expect(nextFocused).not.toBe(initialFocused);
    expect(nextFocused?.tabIndex).toBe(0);
    expect(nextFocused?.getAttribute("aria-current")).toBe("true");
  });

  it("filters the list by search query", async () => {
    const user = userEvent.setup();
    renderPicker();

    await user.click(screen.getByRole("button", { name: /Select model/i }));

    const input = screen.getByLabelText(/Search models/i) as HTMLInputElement;
    await user.type(input, "opus");

    const visibleIds = screen
      .getAllByRole("option")
      .map((el) => el.getAttribute("data-model-id"));
    expect(visibleIds).toContain(OPUS.id);
    expect(visibleIds).not.toContain(SONNET.id);
  });

  it("filters provided models when constrained to available ids", async () => {
    const user = userEvent.setup();
    renderPicker({
      constrainToAvailableModelIds: true,
      availableModelIds: [SONNET.id],
    });

    await user.click(screen.getByRole("button", { name: /Select model/i }));

    const visibleIds = screen
      .getAllByRole("option")
      .map((el) => el.getAttribute("data-model-id"));
    expect(visibleIds).toContain(SONNET.id);
    expect(visibleIds).not.toContain(OPUS.id);
    expect(visibleIds).not.toContain(GPT.id);
  });

  it("virtualizes large Cursor model catalogs but still searches the full list", async () => {
    const user = userEvent.setup();
    providerAuthStatusInternal = { cursor: "ok" };
    const cursorModels = Array.from({ length: 160 }, (_, index) =>
      createDynamicCursorCliModelDescriptor(
        `cursor-smoke-${index}`,
        `Cursor Smoke Model ${index}`,
        { cursorAvailability: { cli: true, sdk: false } },
      ),
    );
    renderPicker({
      value: cursorModels[0]!.id,
      models: cursorModels,
      availableModelIds: cursorModels.map((model) => model.id),
      constrainToAvailableModelIds: true,
      allowCliOnlyModels: true,
    });

    await user.click(screen.getByRole("button", { name: /Select model/i }));

    expect(screen.getAllByRole("option")).toHaveLength(36);

    await user.type(screen.getByLabelText(/Search models/i), "Model 149");
    const visibleIds = screen
      .getAllByRole("option")
      .map((el) => el.getAttribute("data-model-id"));
    expect(visibleIds).toEqual([cursorModels[149]!.id]);
  });

  it("filters Cursor rows by the current picker mode", async () => {
    const user = userEvent.setup();
    providerAuthStatusInternal = { cursor: "ok" };
    const cliOnly = createDynamicCursorCliModelDescriptor("cli-only", "Cursor CLI Only", {
      cursorAvailability: { cli: true, sdk: false },
    });
    const chatOnly = createDynamicCursorCliModelDescriptor("chat-only", "Cursor Chat Only", {
      cursorAvailability: { cli: false, sdk: true },
    });
    const both = createDynamicCursorCliModelDescriptor("both", "Cursor Both", {
      cursorAvailability: { cli: true, sdk: true },
    });
    const onOpenSignIn = vi.fn();
    const { onChange } = renderPicker({
      value: both.id,
      models: [cliOnly, chatOnly, both],
      availableModelIds: [both.id],
      allowCliOnlyModels: true,
      onOpenSignIn,
    });

    await user.click(screen.getByRole("button", { name: /Select model/i }));

    expect(screen.queryByText("CLI only")).toBeNull();
    expect(screen.queryByText("Chat only")).toBeNull();
    const visibleIds = screen
      .getAllByRole("option")
      .map((el) => el.getAttribute("data-model-id"));
    expect(visibleIds).toContain(cliOnly.id);
    expect(visibleIds).toContain(both.id);
    expect(visibleIds).not.toContain(chatOnly.id);

    const cliOnlyRow = screen
      .getAllByRole("option")
      .find((el) => el.getAttribute("data-model-id") === cliOnly.id)!;
    await user.click(cliOnlyRow);
    expect(onChange).toHaveBeenCalledWith(cliOnly.id);
    expect(onChange).not.toHaveBeenCalledWith(chatOnly.id);
  });

  it("hides Cursor CLI-only rows from chat picking", async () => {
    const user = userEvent.setup();
    providerAuthStatusInternal = { cursor: "ok" };
    const cliOnly = createDynamicCursorCliModelDescriptor("cli-only", "Cursor CLI Only", {
      cursorAvailability: { cli: true, sdk: false },
    });
    const chatOnly = createDynamicCursorCliModelDescriptor("chat-only", "Cursor Chat Only", {
      cursorAvailability: { cli: false, sdk: true },
    });
    const both = createDynamicCursorCliModelDescriptor("both", "Cursor Both", {
      cursorAvailability: { cli: true, sdk: true },
    });
    renderPicker({
      value: both.id,
      models: [cliOnly, chatOnly, both],
      availableModelIds: [chatOnly.id, both.id],
    });

    await user.click(screen.getByRole("button", { name: /Select model/i }));

    expect(screen.queryByText("CLI only")).toBeNull();
    expect(screen.queryByText("Chat only")).toBeNull();
    const visibleIds = screen
      .getAllByRole("option")
      .map((el) => el.getAttribute("data-model-id"));
    expect(visibleIds).toContain(chatOnly.id);
    expect(visibleIds).toContain(both.id);
    expect(visibleIds).not.toContain(cliOnly.id);
  });

  it("toggles favorites when the star button is clicked", async () => {
    const user = userEvent.setup();
    renderPicker();

    await user.click(screen.getByRole("button", { name: /Select model/i }));

    const opusRow = screen
      .getAllByRole("option")
      .find((el) => el.getAttribute("data-model-id") === OPUS.id)!;
    const starButton = opusRow.querySelector("button[aria-pressed]") as HTMLButtonElement;
    expect(starButton).toBeTruthy();
    expect(starButton.getAttribute("aria-pressed")).toBe("false");

    await user.click(starButton);

    expect(favoriteStore.has(OPUS.id)).toBe(true);
  });

  // The detail line says what the panel does not: inside a provider's own rail
  // that provider is the panel title, so rows drop it and keep the route and
  // the context size; a mixed list (Recents) names the provider on each row.
  it.each([
    {
      name: "a provider's own rail",
      models: () => [SONNET, OPUS],
      value: SONNET.id,
      recent: null as string | null,
      rowId: SONNET.id,
      shows: "200K context",
      hides: "Anthropic",
    },
    {
      name: "a routed provider's rail, which keeps the route",
      models: () => [OPENCODE_MODEL],
      value: OPENCODE_MODEL.id,
      recent: null as string | null,
      rowId: OPENCODE_MODEL.id,
      shows: "Anthropic · 200K context",
      hides: "OpenCode ·",
    },
    {
      name: "Recents, which mixes providers",
      models: () => [SONNET, OPUS],
      value: SONNET.id,
      recent: OPUS.id as string | null,
      rowId: OPUS.id,
      shows: "Anthropic · 1M context",
      hides: null as string | null,
    },
  ])("names only what the panel does not in $name", async ({ models, value, recent, rowId, shows, hides }) => {
    if (recent) recentStore.unshift(recent);
    const user = userEvent.setup();
    render(<ModelPicker value={value} onChange={vi.fn()} models={models()} />);
    await user.click(screen.getByRole("button", { name: /Select model/i }));

    const row = await findModelRow(rowId);
    expect(row.textContent).toContain(shows);
    if (hides) expect(row.textContent).not.toContain(hides);
    // Reasoning and image input are the capability pill's job, not the line's.
    expect(row.textContent).not.toContain("reasoning");
  });

  it("names the Pi provider on a pi/ row whose descriptor carries no pi-sdk route", async () => {
    const user = userEvent.setup();
    // The shape that regressed: the rail grouped this as Pi (it matches on the
    // id) while the detail line matched on `providerRoute` alone and dropped
    // the provider entirely.
    const routeless: ModelDescriptor = { ...PI_MODEL, providerRoute: "openai-responses" };
    render(
      <ModelPicker value={routeless.id} onChange={vi.fn()} models={[routeless]} />,
    );
    await user.click(screen.getByRole("button", { name: /Select model/i }));

    expect((await findModelRow(routeless.id)).textContent).toContain("OpenAI · OpenAI Codex · work");
  });

  it("renders a fast affordance only on fast-capable rows, and only when the surface opts in", async () => {
    const user = userEvent.setup();
    const onFastModeChange = vi.fn();
    render(
      <ModelPicker
        value={FAST_GPT.id}
        onChange={vi.fn()}
        models={[FAST_GPT, SLOW_GPT]}
        fastMode={false}
        onFastModeChange={onFastModeChange}
      />,
    );
    await user.click(screen.getByRole("button", { name: /Select model/i }));

    const chip = await within(await findModelRow(FAST_GPT.id))
      .findByRole("button", { name: /Fast mode for/i });
    expect(chip.getAttribute("aria-label")).toBe(`Fast mode for ${FAST_GPT.displayName}`);
    expect(chip.getAttribute("aria-pressed")).toBe("false");
    // Same provider rail, no fast service tier — that row stays chip-free.
    expect(
      within(await findModelRow(SLOW_GPT.id)).queryByRole("button", { name: /Fast mode for/i }),
    ).toBeNull();
  });

  it("cycles Cursor Cloud service tier through unset, fast, standard, and unset", async () => {
    const user = userEvent.setup();
    const onServiceTierChange = vi.fn();
    const tiered: ModelDescriptor = {
      ...FAST_GPT,
      id: "cursor/composer-2.6",
      shortId: "composer-2.6",
      displayName: "Composer 2.6",
      providerRoute: "cursor-sdk",
      providerModelId: "composer-2.6",
      serviceTiers: ["fast", "standard"],
    };
    const props = {
      value: tiered.id,
      onChange: vi.fn(),
      models: [tiered],
      serviceTierMode: true,
      onServiceTierChange,
    } as const;
    const { rerender } = render(<ModelPicker {...props} serviceTier={null} />);
    await user.click(screen.getByRole("button", { name: /Select model/i }));

    await findModelRow(tiered.id);
    const tierButton = () => document.querySelector<HTMLButtonElement>(
      `[data-model-id="${tiered.id}"] [data-model-picker-service-tier="true"]`,
    )!;

    expect(tierButton().textContent).toContain("Tier");
    await user.click(tierButton());
    expect(onServiceTierChange).toHaveBeenLastCalledWith("fast");

    rerender(<ModelPicker {...props} serviceTier="fast" />);
    await user.click(tierButton());
    expect(onServiceTierChange).toHaveBeenLastCalledWith("standard");

    rerender(<ModelPicker {...props} serviceTier="standard" />);
    await user.click(tierButton());
    expect(onServiceTierChange).toHaveBeenLastCalledWith(null);
  });

  it.each([
    { press: "the selected row's Fast chip", rowId: () => FAST_GPT.id, serviceTierMode: false },
    { press: "another row's Fast chip", rowId: () => FAST_GPT_ALT.id, serviceTierMode: false },
    { press: "another row's fast service tier", rowId: () => "cursor/composer-2.6-alt", serviceTierMode: true },
  ])("never turns Fast on for a locked account: $press asks for Settings instead", async ({ rowId, serviceTierMode }) => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onFastModeChange = vi.fn();
    const onServiceTierChange = vi.fn();
    const onFastModeLocked = vi.fn();
    const tiered = (id: string): ModelDescriptor => ({
      ...FAST_GPT,
      id,
      shortId: id.slice("cursor/".length),
      displayName: id,
      providerRoute: "cursor-sdk",
      providerModelId: id.slice("cursor/".length),
      serviceTiers: ["fast", "standard"],
    });
    const models = serviceTierMode
      ? [tiered("cursor/composer-2.6"), tiered("cursor/composer-2.6-alt")]
      : [FAST_GPT, FAST_GPT_ALT];
    render(
      <ModelPicker
        value={models[0]!.id}
        onChange={onChange}
        models={models}
        fastMode={false}
        fastModeAllowed={false}
        onFastModeLocked={onFastModeLocked}
        {...(serviceTierMode
          ? { serviceTierMode: true, serviceTier: null, onServiceTierChange }
          : { onFastModeChange })}
      />,
    );
    const trigger = screen.getByRole("button", { name: /Select model/i });
    await user.click(trigger);

    const row = await findModelRow(rowId());
    const control = serviceTierMode
      ? row.querySelector<HTMLButtonElement>('[data-model-picker-service-tier="true"]')
      : await within(row).findByRole("button", { name: /Fast mode for/i });
    expect(control, "the locked account still sees the Fast control").toBeTruthy();
    await user.click(control!);

    expect(onFastModeLocked).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(onFastModeChange).not.toHaveBeenCalled();
    expect(onServiceTierChange).not.toHaveBeenCalled();
    expect(recentStore).toEqual([]);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it("omits the fast affordance entirely when onFastModeChange is not supplied", async () => {
    const user = userEvent.setup();
    render(
      <ModelPicker
        value={FAST_GPT.id}
        onChange={vi.fn()}
        models={[FAST_GPT, SONNET]}
        fastMode
      />,
    );
    await user.click(screen.getByRole("button", { name: /Select model/i }));

    await screen.findAllByRole("option");
    expect(screen.queryByRole("button", { name: /Fast mode for/i })).toBeNull();
    expect(document.querySelector('[data-model-picker-fast-toggle="true"]')).toBeNull();
  });

  it("toggles fast mode without closing the picker or changing the selected model", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onFastModeChange = vi.fn();
    render(
      <ModelPicker
        value={FAST_GPT.id}
        onChange={onChange}
        models={[FAST_GPT, SONNET]}
        fastMode={false}
        onFastModeChange={onFastModeChange}
      />,
    );
    const trigger = screen.getByRole("button", { name: /Select model/i });
    await user.click(trigger);

    const chip = await within(await findModelRow(FAST_GPT.id))
      .findByRole("button", { name: /Fast mode for/i });
    await user.click(chip);

    expect(onFastModeChange).toHaveBeenCalledWith(true);
    expect(onChange).not.toHaveBeenCalled();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
  });

  it("toggles fast mode from the keyboard", async () => {
    const onFastModeChange = vi.fn();
    render(
      <ModelPicker
        value={FAST_GPT.id}
        onChange={vi.fn()}
        models={[FAST_GPT, SONNET]}
        fastMode
        onFastModeChange={onFastModeChange}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: /Select model/i }));

    const chip = await within(await findModelRow(FAST_GPT.id))
      .findByRole("button", { name: /Fast mode for/i });
    expect(chip.tabIndex).toBe(0);
    chip.focus();
    expect(document.activeElement).toBe(chip);
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    fireEvent.keyDown(chip, { key: "Enter" });
    expect(onFastModeChange).toHaveBeenCalledWith(false);
  });

  it("lights the fast chip only on the selected row", async () => {
    const user = userEvent.setup();
    render(
      <ModelPicker
        value={FAST_GPT.id}
        onChange={vi.fn()}
        models={[FAST_GPT, FAST_GPT_ALT]}
        fastMode
        onFastModeChange={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: /Select model/i }));

    const selectedChip = await within(await findModelRow(FAST_GPT.id))
      .findByRole("button", { name: /Fast mode for/i });
    const otherChip = await within(await findModelRow(FAST_GPT_ALT.id))
      .findByRole("button", { name: /Fast mode for/i });
    expect(selectedChip.getAttribute("aria-pressed")).toBe("true");
    expect(otherChip.getAttribute("aria-pressed")).toBe("false");
  });

  describe("the tier the server reported", () => {
    // Fast is a request. Codex can answer with a different tier than ADE asked
    // for, and the session records what came back as `codexServiceTier`. The
    // picker used to ignore it, so a declined tier hid behind a chip still
    // reading `Ultra`.
    const ULTRA_GPT: ModelDescriptor = {
      ...GPT,
      id: "openai/gpt-5.6-ultra",
      shortId: "gpt-5.6-ultra",
      displayName: "GPT-5.6 Ultra",
      providerModelId: "gpt-5.6-ultra",
      serviceTiers: ["fast", "ultrafast"],
    };
    const effectiveBadge = (row: HTMLElement) =>
      row.querySelector<HTMLElement>("[data-model-picker-effective-tier]");

    const renderUltrafastChat = async (effectiveFastTier?: string) => {
      const user = userEvent.setup();
      render(
        <ModelPicker
          value={ULTRA_GPT.id}
          onChange={vi.fn()}
          models={[ULTRA_GPT, FAST_GPT_ALT]}
          fastMode
          fastTier="ultrafast"
          onFastModeChange={vi.fn()}
          {...(effectiveFastTier === undefined ? {} : { effectiveFastTier })}
        />,
      );
      await user.click(screen.getByRole("button", { name: /Select model/i }));
      return await findModelRow(ULTRA_GPT.id);
    };

    it("draws nothing until the server has reported one", async () => {
      const row = await renderUltrafastChat();
      expect(effectiveBadge(row)).toBeNull();
    });

    it("draws nothing while Fast is off, because nothing was asked", async () => {
      // With Fast off ADE sends no tier at all, so the server resolves one from
      // the user's own config.toml and can still report `priority`. The badge
      // answers a request; with no request there is nothing to answer, and the
      // "as asked" wording would be a lie.
      const user = userEvent.setup();
      render(
        <ModelPicker
          value={ULTRA_GPT.id}
          onChange={vi.fn()}
          models={[ULTRA_GPT]}
          fastMode={false}
          fastTier="ultrafast"
          onFastModeChange={vi.fn()}
          effectiveFastTier="priority"
        />,
      );
      await user.click(screen.getByRole("button", { name: /Select model/i }));
      expect(effectiveBadge(await findModelRow(ULTRA_GPT.id))).toBeNull();
    });

    it("names the tier that matches the ask, unmarked", async () => {
      const row = await renderUltrafastChat("ultrafast");
      const badge = effectiveBadge(row);
      expect(badge?.textContent).toBe("Ultrafast");
      expect(badge?.getAttribute("data-model-picker-effective-tier")).toBe("matched");
    });

    it("marks a tier the server gave instead of the one ADE asked for", async () => {
      const row = await renderUltrafastChat("fast");
      const badge = effectiveBadge(row);
      expect(badge?.textContent).toBe("Fast");
      expect(badge?.getAttribute("data-model-picker-effective-tier")).toBe("declined");
    });

    it("shows an inherited tier it has no name for rather than dropping it", async () => {
      // The server also answers `default` and `priority` when it inherits the
      // user's own config.toml — the same declined case under another word.
      const row = await renderUltrafastChat("priority");
      const badge = effectiveBadge(row);
      expect(badge?.textContent).toBe("Priority");
      expect(badge?.getAttribute("data-model-picker-effective-tier")).toBe("declined");
    });

    it("stays off a row that is not the chat's own", async () => {
      // The report belongs to the session. Drawing it on every row would claim
      // every model runs what this one does.
      const selected = await renderUltrafastChat("fast");
      const other = await findModelRow(FAST_GPT_ALT.id);
      expect(effectiveBadge(selected)).not.toBeNull();
      expect(effectiveBadge(other)).toBeNull();
    });
  });

  it("selects the model and enables fast when the chip is clicked on a non-selected row", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onFastModeChange = vi.fn();
    render(
      <ModelPicker
        value={FAST_GPT.id}
        onChange={onChange}
        models={[FAST_GPT, FAST_GPT_ALT]}
        fastMode={false}
        onFastModeChange={onFastModeChange}
      />,
    );
    await user.click(screen.getByRole("button", { name: /Select model/i }));

    const otherChip = await within(await findModelRow(FAST_GPT_ALT.id))
      .findByRole("button", { name: /Fast mode for/i });
    await user.click(otherChip);

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(FAST_GPT_ALT.id, { fastMode: true });
    expect(onFastModeChange).not.toHaveBeenCalled();
  });

  it("turns fast off again when the selected row's chip is clicked twice", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onFastModeChange = vi.fn();
    const props = {
      value: FAST_GPT.id,
      onChange,
      models: [FAST_GPT, FAST_GPT_ALT],
      onFastModeChange,
    };
    const { rerender } = render(<ModelPicker {...props} fastMode={false} />);
    const trigger = screen.getByRole("button", { name: /Select model/i });
    await user.click(trigger);

    const chip = await within(await findModelRow(FAST_GPT.id))
      .findByRole("button", { name: /Fast mode for/i });
    await user.click(chip);
    expect(onFastModeChange).toHaveBeenLastCalledWith(true);

    rerender(<ModelPicker {...props} fastMode />);
    await user.click(
      await within(await findModelRow(FAST_GPT.id)).findByRole("button", { name: /Fast mode for/i }),
    );

    expect(onFastModeChange).toHaveBeenLastCalledWith(false);
    expect(onChange).not.toHaveBeenCalled();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
  });

  it("shows why Fast cannot run with the selected model's effort and does not turn it on", async () => {
    // OpenCode sends Fast and the effort in one `variant`, so some pairs have no route.
    const user = userEvent.setup();
    const onFastModeChange = vi.fn();
    const reason = "OpenCode cannot run GPT-5.4 in Fast mode at high effort.";
    const props = {
      value: FAST_GPT.id,
      onChange: vi.fn(),
      models: [FAST_GPT, FAST_GPT_ALT],
      onFastModeChange,
      fastModeUnavailableReason: reason,
    };
    const { rerender } = render(<ModelPicker {...props} fastMode={false} />);
    const trigger = screen.getByRole("button", { name: /Select model/i });
    await user.click(trigger);

    const chip = await within(await findModelRow(FAST_GPT.id))
      .findByRole("button", { name: /Fast mode for/i }) as HTMLButtonElement;
    expect(chip.title).toBe(reason);
    expect(chip.disabled).toBe(true);
    await user.click(chip);
    expect(onFastModeChange).not.toHaveBeenCalled();
    // The reason is about the selected row's effort; another row's chip still works.
    const otherChip = await within(await findModelRow(FAST_GPT_ALT.id))
      .findByRole("button", { name: /Fast mode for/i }) as HTMLButtonElement;
    expect(otherChip.disabled).toBe(false);
    expect(otherChip.title).not.toBe(reason);

    // Fast already on: the trigger does not claim it, and the chip can still turn it off.
    rerender(<ModelPicker {...props} fastMode />);
    expect(trigger.textContent).not.toContain("Fast");
    const onChip = await within(await findModelRow(FAST_GPT.id))
      .findByRole("button", { name: /Fast mode for/i }) as HTMLButtonElement;
    expect(onChip.disabled).toBe(false);
    await user.click(onChip);
    expect(onFastModeChange).toHaveBeenLastCalledWith(false);
  });

  it("preserves fast mode when a different model is picked by a plain row click", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onFastModeChange = vi.fn();
    render(
      <ModelPicker
        value={FAST_GPT.id}
        onChange={onChange}
        models={[FAST_GPT, SLOW_GPT]}
        fastMode
        onFastModeChange={onFastModeChange}
      />,
    );
    await user.click(screen.getByRole("button", { name: /Select model/i }));

    // A model without a fast service tier has no chip at all, and inherits nothing.
    const slowRow = await findModelRow(SLOW_GPT.id);
    expect(within(slowRow).queryByRole("button", { name: /Fast mode for/i })).toBeNull();
    await user.click(slowRow);

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(SLOW_GPT.id);
    expect(onFastModeChange).not.toHaveBeenCalled();
  });

  it("renders a presentational lightning glyph on the trigger when fast mode is on", async () => {
    const { rerender } = render(
      <ModelPicker
        value={FAST_GPT.id}
        onChange={vi.fn()}
        models={[FAST_GPT]}
        fastMode={false}
        onFastModeChange={vi.fn()}
      />,
    );
    const trigger = screen.getByRole("button", { name: /Select model/i });
    expect(trigger.querySelector('[data-model-picker-fast-glyph="true"]')).toBeNull();

    rerender(
      <ModelPicker
        value={FAST_GPT.id}
        onChange={vi.fn()}
        models={[FAST_GPT]}
        fastMode
        onFastModeChange={vi.fn()}
      />,
    );
    const glyph = trigger.querySelector('[data-model-picker-fast-glyph="true"]');
    expect(glyph).not.toBeNull();
    expect(glyph?.getAttribute("aria-hidden")).toBe("true");
    // The accessible name stays text-only.
    expect(trigger.getAttribute("aria-label")).toBe(
      `Select model (current: ${FAST_GPT.displayName} Fast)`,
    );
  });

  it("keeps the deprecated sibling chip for surfaces still on onFastModeToggle", async () => {
    const onToggle = vi.fn();
    render(
      <ModelPicker
        value={FAST_GPT.id}
        onChange={vi.fn()}
        models={[FAST_GPT, SLOW_GPT]}
        fastModeActive
        onFastModeToggle={onToggle}
      />,
    );
    const trigger = screen.getByRole("button", { name: /Select model/i });
    const legacyChip = screen.getByRole("button", { name: "Fast mode" });
    expect(trigger.contains(legacyChip)).toBe(false);
    // The legacy chip already carries the state, so the label stays unsuffixed.
    expect(trigger.textContent).not.toContain("Fast");
    await userEvent.click(legacyChip);
    expect(onToggle).toHaveBeenCalledWith(false);
  });

  it("renders the fast affordance for Cursor runtime models that advertise fast service", async () => {
    providerAuthStatusInternal = { cursor: "ok" };
    const onToggle = vi.fn();
    const cursorFast = createDynamicCursorCliModelDescriptor("composer-2.5", "Composer 2.5", {
      serviceTiers: ["fast"],
      cursorAvailability: { cli: true, sdk: true },
    });
    rememberRuntimeCatalog({
      fetchedAt: "2026-05-29T00:00:00.000Z",
      groups: [{
        key: "cursor",
        displayName: "Cursor",
        providers: [{
          key: "cursor",
          displayName: "Cursor",
          badgeColor: "#8B5CF6",
          modelCount: 1,
          subsections: [{
            key: "cursor",
            label: "Cursor",
            models: [{
              id: cursorFast.id,
              runtimeModelId: cursorFast.providerModelId,
              provider: "cursor",
              providerKey: "cursor",
              groupKey: "cursor",
              displayName: cursorFast.displayName,
              isDefault: true,
              isAvailable: true,
              serviceTiers: cursorFast.serviceTiers,
              cursorAvailability: cursorFast.cursorAvailability,
            }],
          }],
        }],
      }],
    } as AgentChatModelCatalog, { mode: "cached" });
    render(
      <ModelPicker
        value={cursorFast.id}
        onChange={vi.fn()}
        models={[cursorFast]}
        fastMode
        onFastModeChange={onToggle}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: /Select model/i }));

    const fastButton = await screen.findByRole("button", { name: /Fast mode for/i });
    expect(fastButton.getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(fastButton);
    expect(onToggle).toHaveBeenCalledWith(false);
  });

  it("shows Select model on the trigger when value is empty even if recents exist", () => {
    recentStore.unshift(OPUS.id);
    render(
      <ModelPicker
        value=""
        onChange={vi.fn()}
        models={MODELS}
      />,
    );
    const trigger = screen.getByRole("button", { name: /Select model/i });
    expect(trigger.textContent).not.toContain(OPUS.displayName);
    expect(trigger.textContent).toMatch(/Select model/i);
  });

  it("shows the only-usable switch as on while authOnly is on and turns it off on click", async () => {
    const user = userEvent.setup();
    authOnlyState = true;
    renderPicker();
    await user.click(screen.getByRole("button", { name: /Select model/i }));
    const toggle = document.querySelector(
      '[data-model-picker-auth-toggle="true"]',
    ) as HTMLButtonElement;
    expect(toggle).toBeTruthy();
    expect(toggle.getAttribute("role")).toBe("switch");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await user.click(toggle);
    expect(authOnlyState).toBe(false);
  });

  it("hides unauthed family rows when authOnly is on (using internal status hook)", async () => {
    const user = userEvent.setup();
    authOnlyState = true;
    providerAuthStatusInternal = { anthropic: "ok", openai: "unauthed" };
    renderPicker();
    await user.click(screen.getByRole("button", { name: /Select model/i }));
    const ids = screen
      .getAllByRole("option")
      .map((el) => el.getAttribute("data-model-id"));
    expect(ids).toContain(SONNET.id);
    expect(ids).not.toContain(GPT.id);
  });

  it("uses authenticated direct-provider models when the discovered id list is incomplete", async () => {
    const user = userEvent.setup();
    authOnlyState = true;
    providerAuthStatusInternal = { anthropic: "unauthed", openai: "ok" };
    const { onChange } = renderPicker({
      models: [SONNET],
      availableModelIds: [SONNET.id],
    });

    await user.click(screen.getByRole("button", { name: /Select model/i }));
    await user.click(screen.getByRole("tab", { name: /^OpenAI$/i }));

    const gptRow = await findModelRow(GPT.id);
    expect(gptRow.getAttribute("data-model-id")).toBe(GPT.id);
    expect(gptRow.getAttribute("aria-disabled")).toBeNull();
    await user.click(gptRow);
    expect(onChange).toHaveBeenCalledWith(GPT.id);
  });

  it("does not load internal status when the caller supplied auth state", async () => {
    const user = userEvent.setup();
    renderPicker({ providerAuthStatus: { anthropic: "ok" } });

    await user.click(screen.getByRole("button", { name: /Select model/i }));

    expect(document.querySelector('[data-model-picker-content="true"]')).toBeTruthy();
    expect(providerAuthStatusOptions.at(-1)).toEqual({ loadStatus: false });
    expect(
      screen.getAllByRole("option").find((option) => option.getAttribute("data-model-id") === SONNET.id)
        ?.getAttribute("aria-disabled"),
    ).toBeNull();
  });

  it("shows Cursor in the auth-only rail even before Cursor models are discovered", async () => {
    const user = userEvent.setup();
    authOnlyState = true;
    providerAuthStatusInternal = { anthropic: "ok", cursor: "unauthed" };
    renderPicker({ models: MODELS.filter((model) => model.family !== "cursor") });
    await user.click(screen.getByRole("button", { name: /Select model/i }));
    expect(
      document.querySelector('[data-rail-selection="provider:cursor"]'),
    ).toBeTruthy();
  });

  it("loads cached runtime catalog when the picker opens without forcing refresh", async () => {
    const user = userEvent.setup();
    const modelCatalog = vi.fn(async () => ({
      groups: [],
      fetchedAt: "2026-05-18T00:00:00.000Z",
      stale: false,
    }));
    Object.defineProperty(window, "ade", {
      configurable: true,
      writable: true,
      value: {
        agentChat: {
          modelCatalog,
        },
      },
    });

    renderPicker();
    await user.click(screen.getByRole("button", { name: /Select model/i }));

    await waitFor(() => {
      expect(modelCatalog).toHaveBeenCalledWith({ mode: "cached" });
    });
    expect(modelCatalog).not.toHaveBeenCalledWith(
      expect.objectContaining({ mode: "force" }),
    );
  });

  // A Work tab unions chats from every machine on the account, so the composer
  // for a chat on another machine must describe THAT machine: the catalog names
  // local ollama/LM Studio endpoints and the installed cursor-agent, none of
  // which the bound machine can answer for.
  it("fetches the runtime catalog from the pinned machine and caches it apart from the bound one", async () => {
    const user = userEvent.setup();
    const foreignPin = {
      kind: "remote" as const,
      key: "remote:target-2:project-2",
      targetId: "target-2",
      projectId: "project-2",
      rootPath: "/Users/other/Projects/ADE",
      displayName: "Studio",
      runtimeName: "Studio",
    };
    const modelCatalog = vi.fn(async () => ({
      groups: [],
      fetchedAt: "2026-05-18T00:00:00.000Z",
      stale: false,
    }));
    Object.defineProperty(window, "ade", {
      configurable: true,
      writable: true,
      value: { agentChat: { modelCatalog } },
    });

    // The bound machine already has a catalog cached; the pinned picker must
    // not read it, and must route its own fetch to the pin.
    // The bound bucket carries a model only THIS Mac can run. Opening the
    // popover used to re-seed from the unscoped cache, which pulled that row
    // into the pinned picker even though the fetch itself was routed correctly
    // — so assert the descriptor bucket, not just the call.
    rememberRuntimeCatalog(
      {
        fetchedAt: "2026-05-18T00:00:00.000Z",
        stale: false,
        groups: [{
          key: "ollama",
          displayName: "Ollama",
          providers: [{
            key: "ollama",
            displayName: "Ollama",
            badgeColor: "#64748B",
            modelCount: 1,
            subsections: [{
              key: "ollama",
              label: "Ollama",
              models: [{
                id: "ollama/bound-only",
                runtimeModelId: "ollama/bound-only",
                provider: "ollama",
                providerKey: "ollama",
                groupKey: "ollama",
                displayName: "Bound Only",
                isDefault: false,
                isAvailable: true,
              }],
            }],
          }],
        }],
      } as never,
      { mode: "cached" },
    );

    renderPicker({ runtimePin: foreignPin as never });
    await user.click(screen.getByRole("button", { name: /Select model/i }));

    await waitFor(() => {
      expect(modelCatalog).toHaveBeenCalledWith({ mode: "cached" }, foreignPin);
    });
    expect(modelCatalog).not.toHaveBeenCalledWith({ mode: "cached" });
    expect(getRuntimeCatalogModelDescriptor("ollama/bound-only", foreignPin.key)).toBeUndefined();
    expect(document.querySelector('[data-model-id="ollama/bound-only"]')).toBeNull();
  });

  /**
   * Regression for two ways the bound machine's catalog leaked into a pinned
   * picker after scoping was introduced:
   *
   * 1. state held a bare catalog, so the render where the pin changed paired the
   *    PREVIOUS machine's catalog with the NEW scope key — and parsing writes,
   *    so machine A's descriptors were filed under machine B; and
   * 2. the popover's own open handler re-seeded from the unscoped cache.
   *
   * Both are invisible in a fetch-level assertion: the request goes to the right
   * machine and the wrong rows still show up. So this asserts on the descriptor
   * buckets and the rendered rows.
   */
  it("never files the bound machine's catalog under a pinned machine", async () => {
    const user = userEvent.setup();
    const foreignPin = {
      kind: "remote" as const,
      key: "remote:target-2:project-2",
      targetId: "target-2",
      projectId: "project-2",
      rootPath: "/remote/chat-project",
      displayName: "Studio",
      runtimeName: "Studio",
    };
    const boundOnlyId = "ollama/bound-only";
    const ollamaCatalog = (modelId: string) => ({
      fetchedAt: "2026-05-18T00:00:00.000Z",
      groups: [{
        key: "ollama",
        displayName: "Ollama",
        providers: [{
          key: "ollama",
          displayName: "Ollama",
          badgeColor: "#64748B",
          modelCount: 1,
          subsections: [{
            key: "ollama",
            label: "Ollama",
            models: [{
              id: modelId,
              runtimeModelId: modelId,
              provider: "ollama",
              providerKey: "ollama",
              groupKey: "ollama",
              displayName: modelId,
              isDefault: false,
              isAvailable: true,
            }],
          }],
        }],
      }],
    });

    // The bound machine has a loaded catalog; the pinned machine answers with
    // its own, and is asked only once the pin is applied.
    rememberRuntimeCatalog(ollamaCatalog(boundOnlyId) as never, { mode: "cached" });
    const modelCatalog = vi.fn(async () => ollamaCatalog("ollama/studio-only"));
    Object.defineProperty(window, "ade", {
      configurable: true,
      writable: true,
      value: { agentChat: { modelCatalog } },
    });

    const { rerender } = renderPicker();
    await user.click(screen.getByRole("button", { name: /Select model/i }));
    await waitFor(() => {
      expect(getRuntimeCatalogModelDescriptor(boundOnlyId)).toBeDefined();
    });

    rerender(
      <ModelPicker
        value={SONNET.id}
        onChange={vi.fn()}
        models={MODELS}
        runtimePin={foreignPin as never}
      />,
    );
    await waitFor(() => {
      expect(getRuntimeCatalogModelDescriptor("ollama/studio-only", foreignPin.key)).toBeDefined();
    });

    // The bound machine's model must never have been filed under the pin, and
    // must not be offered as one of the pinned machine's rows.
    expect(getRuntimeCatalogModelDescriptor(boundOnlyId, foreignPin.key)).toBeUndefined();
    expect(document.querySelector(`[data-model-id="${boundOnlyId}"]`)).toBeNull();
  });

  // Surfaces with no composer machine (Settings) keep the single-argument
  // bound-path call. Work composers pass an explicit pin even when that
  // machine equals the project tab — see the test below. A pin object
  // re-created on every render must not be mistaken for a machine change.
  it("adds no catalog traffic for the bound machine and ignores pin identity churn", async () => {
    const user = userEvent.setup();
    const modelCatalog = vi.fn(async () => ({
      groups: [],
      fetchedAt: "2026-05-18T00:00:00.000Z",
      stale: false,
    }));
    Object.defineProperty(window, "ade", {
      configurable: true,
      writable: true,
      value: { agentChat: { modelCatalog } },
    });

    const { rerender } = renderPicker();
    const trigger = screen.getByRole("button", { name: /Select model/i });
    await user.click(trigger);
    await waitFor(() => expect(modelCatalog).toHaveBeenCalledTimes(1));

    // Re-opening reuses the bucket rather than re-asking the host.
    await user.click(trigger);
    await user.click(trigger);
    expect(modelCatalog).toHaveBeenCalledTimes(1);
    // One argument only: no pin on the bound path.
    expect(modelCatalog.mock.calls[0]).toHaveLength(1);

    // A fresh pin object with an unchanged key is the same machine.
    const pinOf = () => ({
      kind: "remote" as const,
      key: "remote:target-2:project-2",
      targetId: "target-2",
      projectId: "project-2",
      rootPath: "/remote/chat-project",
      displayName: "Studio",
      runtimeName: "Studio",
    });
    rerender(
      <ModelPicker value={SONNET.id} onChange={vi.fn()} models={MODELS} runtimePin={pinOf() as never} />,
    );
    await waitFor(() => expect(modelCatalog).toHaveBeenCalledTimes(2));
    for (let i = 0; i < 3; i += 1) {
      rerender(
        <ModelPicker value={SONNET.id} onChange={vi.fn()} models={MODELS} runtimePin={pinOf() as never} />,
      );
    }
    await Promise.resolve();
    expect(modelCatalog).toHaveBeenCalledTimes(2);
  });

  it("pins catalog fetches even when the composer machine is this window's project tab", async () => {
    const user = userEvent.setup();
    const boundPin = {
      kind: "local" as const,
      key: "local:/Users/me/ADE",
      rootPath: "/Users/me/ADE",
      displayName: "ADE",
    };
    const modelCatalog = vi.fn(async () => ({
      groups: [],
      fetchedAt: "2026-05-18T00:00:00.000Z",
      stale: false,
    }));
    Object.defineProperty(window, "ade", {
      configurable: true,
      writable: true,
      value: { agentChat: { modelCatalog } },
    });

    renderPicker({ runtimePin: boundPin as never });
    await user.click(screen.getByRole("button", { name: /Select model/i }));
    await waitFor(() => {
      expect(modelCatalog).toHaveBeenCalledWith({ mode: "cached" }, boundPin);
    });
    expect(modelCatalog).not.toHaveBeenCalledWith({ mode: "cached" });
  });

  it("still live-probes OpenCode after a cached catalog that already has OpenCode rows", async () => {
    const user = userEvent.setup();
    rememberRuntimeCatalog(
      {
        fetchedAt: "2026-05-18T00:00:00.000Z",
        stale: false,
        groups: [{
          key: "opencode",
          displayName: "OpenCode",
          providers: [{
            key: "anthropic",
            displayName: "Anthropic",
            badgeColor: "#D97706",
            modelCount: 1,
            subsections: [{
              key: "anthropic",
              label: "Anthropic",
              models: [{
                id: OPENCODE_MODEL.id,
                runtimeModelId: "claude-sonnet-5",
                provider: "opencode",
                providerKey: "opencode",
                groupKey: "opencode",
                displayName: OPENCODE_MODEL.displayName,
                isDefault: false,
                isAvailable: true,
              }],
            }],
          }],
        }],
      } as never,
      { mode: "cached" },
    );
    const modelCatalog = vi.fn(async (args: { mode?: string }) => {
      if (args.mode === "refresh-stale") {
        return { groups: [], fetchedAt: "2026-05-18T00:00:00.000Z", stale: true };
      }
      return {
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
        fetchedAt: "2026-05-18T00:00:01.000Z",
        stale: false,
      };
    });
    Object.defineProperty(window, "ade", {
      configurable: true,
      writable: true,
      value: { agentChat: { modelCatalog } },
    });

    renderPicker();
    await user.click(screen.getByRole("button", { name: /Select model/i }));
    const opencodeRail = document.querySelector(
      '[data-rail-selection="provider:opencode"]',
    ) as HTMLButtonElement;
    await user.click(opencodeRail);

    await waitFor(() => {
      expect(modelCatalog).toHaveBeenCalledWith({ mode: "refresh-stale", refreshProvider: "opencode" });
    });
    await waitFor(() => {
      expect(modelCatalog).toHaveBeenCalledWith({ mode: "force", refreshProvider: "opencode" });
    });
  });

  it("does not notify the parent when a provider rail refresh fails", async () => {
    const user = userEvent.setup();
    const onRuntimeCatalogRefreshed = vi.fn();
    let rejectRefresh: ((error: Error) => void) | undefined;
    const refreshFailure = new Promise<never>((_, reject) => {
      rejectRefresh = reject;
    });
    const modelCatalog = vi.fn((args?: { mode?: string; refreshProvider?: string }) => {
      if (args?.refreshProvider) return refreshFailure;
      return Promise.resolve({ groups: [], fetchedAt: "2026-05-18T00:00:00.000Z", stale: false });
    });
    Object.defineProperty(window, "ade", {
      configurable: true,
      writable: true,
      value: { agentChat: { modelCatalog } },
    });

    renderPicker({ onRuntimeCatalogRefreshed });
    await user.click(screen.getByRole("button", { name: /Select model/i }));
    await waitFor(() => {
      expect(modelCatalog).toHaveBeenCalledWith({ mode: "cached" });
    });
    const opencodeRail = document.querySelector(
      '[data-rail-selection="provider:opencode"]',
    ) as HTMLButtonElement;
    await user.click(opencodeRail);
    await waitFor(() => {
      expect(modelCatalog).toHaveBeenCalledWith({ mode: "refresh-stale", refreshProvider: "opencode" });
    });
    await act(async () => {
      rejectRefresh?.(new Error("catalog unavailable"));
    });
    await expect(refreshFailure).rejects.toThrow("catalog unavailable");
    expect(onRuntimeCatalogRefreshed).not.toHaveBeenCalled();
  });

  it("does not notify the parent for a provider refresh that finishes after the catalog scope changes", async () => {
    const user = userEvent.setup();
    const onRuntimeCatalogRefreshed = vi.fn();
    let resolveRefresh: ((catalog: AgentChatModelCatalog) => void) | undefined;
    const pendingRefresh = new Promise<AgentChatModelCatalog>((resolve) => {
      resolveRefresh = resolve;
    });
    const modelCatalog = vi.fn((args?: { mode?: string; refreshProvider?: string }) => {
      if (args?.refreshProvider) return pendingRefresh;
      return Promise.resolve({ groups: [], fetchedAt: "2026-05-18T00:00:00.000Z", stale: false });
    });
    Object.defineProperty(window, "ade", {
      configurable: true,
      writable: true,
      value: { agentChat: { modelCatalog } },
    });

    const view = render(
      <ModelPicker
        value={SONNET.id}
        onChange={vi.fn()}
        models={MODELS}
        catalogScopeKey="machine-a"
        onRuntimeCatalogRefreshed={onRuntimeCatalogRefreshed}
      />,
    );
    await user.click(screen.getByRole("button", { name: /Select model/i }));
    await waitFor(() => {
      expect(modelCatalog).toHaveBeenCalledWith({ mode: "cached" });
    });
    const opencodeRail = document.querySelector(
      '[data-rail-selection="provider:opencode"]',
    ) as HTMLButtonElement;
    await user.click(opencodeRail);
    await waitFor(() => {
      expect(modelCatalog).toHaveBeenCalledWith({ mode: "refresh-stale", refreshProvider: "opencode" });
    });

    view.rerender(
      <ModelPicker
        value={SONNET.id}
        onChange={vi.fn()}
        models={MODELS}
        catalogScopeKey="machine-b"
        onRuntimeCatalogRefreshed={onRuntimeCatalogRefreshed}
      />,
    );
    await act(async () => {
      resolveRefresh?.({ groups: [], fetchedAt: "late", stale: false });
    });
    await pendingRefresh;
    expect(onRuntimeCatalogRefreshed).not.toHaveBeenCalled();
  });

  it("clears the OpenCode spinner when a later fresh provider rail is selected", async () => {
    const user = userEvent.setup();
    let resolveOpenCode: ((catalog: AgentChatModelCatalog) => void) | undefined;
    const pendingOpenCode = new Promise<AgentChatModelCatalog>((resolve) => {
      resolveOpenCode = resolve;
    });
    const modelCatalog = vi.fn((args?: { mode?: string; refreshProvider?: string }) => {
      if (args?.refreshProvider === "opencode") return pendingOpenCode;
      return Promise.resolve({ groups: [], fetchedAt: "2026-05-18T00:00:00.000Z", stale: false });
    });
    Object.defineProperty(window, "ade", {
      configurable: true,
      writable: true,
      value: { agentChat: { modelCatalog } },
    });
    rememberRuntimeCatalog(
      {
        fetchedAt: "2026-05-18T00:00:00.000Z",
        stale: false,
        groups: [{
          key: "ollama",
          displayName: "Ollama",
          providers: [{
            key: "ollama",
            displayName: "Ollama",
            badgeColor: "#64748B",
            modelCount: 1,
            subsections: [{
              key: "ollama",
              label: "Ollama",
              models: [{
                id: "ollama/llama",
                runtimeModelId: "llama",
                provider: "ollama",
                providerKey: "ollama",
                groupKey: "ollama",
                displayName: "llama",
                isDefault: false,
                isAvailable: true,
              }],
            }],
          }],
        }],
      } as never,
      { mode: "force", refreshProvider: "ollama" },
    );
    expect(runtimeCatalogProviderIsFresh("ollama")).toBe(true);

    renderPicker();
    await user.click(screen.getByRole("button", { name: /Select model/i }));
    const opencodeRail = document.querySelector(
      '[data-rail-selection="provider:opencode"]',
    ) as HTMLButtonElement;
    await user.click(opencodeRail);
    await waitFor(() => {
      expect(document.querySelector('[data-refresh-provider="opencode"]')).toBeTruthy();
    });

    const ollamaRail = document.querySelector(
      '[data-rail-selection="provider:ollama"]',
    ) as HTMLButtonElement;
    await user.click(ollamaRail);
    await waitFor(() => {
      expect(document.querySelector('[data-refresh-provider="opencode"]')).toBeNull();
    });

    await act(async () => {
      resolveOpenCode?.({ groups: [], fetchedAt: "late", stale: false });
    });
    await pendingOpenCode;

    await user.click(opencodeRail);
    expect(document.querySelector('[data-refresh-provider="opencode"]')).toBeNull();
  });

  it("renders the Set up banner when the active rail is unauthed and onOpenSignIn is wired", async () => {
    const user = userEvent.setup();
    providerAuthStatusInternal = { anthropic: "unauthed", openai: "unauthed" };
    const onOpenSignIn = vi.fn();
    render(
      <ModelPicker
        value={SONNET.id}
        onChange={vi.fn()}
        models={MODELS}
        onOpenSignIn={onOpenSignIn}
      />,
    );
    await user.click(screen.getByRole("button", { name: /Select model/i }));
    const banner = document.querySelector('[data-model-picker-setup-banner="true"]') as HTMLButtonElement;
    expect(banner).toBeTruthy();
    expect(banner.getAttribute("data-provider-family")).toBe("anthropic");
    await user.click(banner);
    expect(onOpenSignIn).toHaveBeenCalledWith("anthropic");
    expect(screen.getByRole("button", { name: /Select model/i }).getAttribute("aria-expanded")).toBe("false");
  });

  it("passes row auth type when opening sign-in for unavailable Anthropic models", async () => {
    const user = userEvent.setup();
    const anthropicApiKeyModel = createDynamicOpenCodeModelDescriptor("", {
      openCodeProviderId: "anthropic",
      openCodeModelId: "claude-sonnet-5",
      displayName: "Claude Sonnet via API key",
    });
    const onOpenSignIn = vi.fn();
    renderPicker({
      value: anthropicApiKeyModel.id,
      models: [anthropicApiKeyModel],
      availableModelIds: [],
      onOpenSignIn,
    });

    await user.click(screen.getByRole("button", { name: /Select model/i }));
    await user.click(screen.getByRole("button", { name: /Sign in/i }));

    expect(anthropicApiKeyModel.family).toBe("anthropic");
    expect(onOpenSignIn).toHaveBeenCalledWith("anthropic", ["api-key"]);
    expect(screen.getByRole("button", { name: /Select model/i }).getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps Pi as the selected harness in the rail and empty state", async () => {
    const user = userEvent.setup();
    authOnlyState = true;
    providerAuthStatusInternal = { pi: "unauthed" };
    const onOpenSignIn = vi.fn();
    renderPicker({
      value: PI_MODEL.id,
      models: [PI_MODEL],
      availableModelIds: [],
      onOpenSignIn,
    });

    await user.click(screen.getByRole("button", { name: /Select model/i }));
    expect(screen.getByRole("tab", { name: "Pi" })).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "Pi" }));
    expect(screen.getAllByText("Set up Pi").length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "Set up" }));
    expect(onOpenSignIn).toHaveBeenCalledWith("pi");
  });

  it("routes keyboard sign-in for a signed-out Pi row through the Pi harness", async () => {
    providerAuthStatusInternal = { pi: "unauthed" };
    const onOpenSignIn = vi.fn();
    renderPicker({
      value: PI_MODEL.id,
      models: [PI_MODEL],
      availableModelIds: [],
      onOpenSignIn,
    });

    await userEvent.setup().click(screen.getByRole("button", { name: /Select model/i }));
    // A signed-out row stays selectable; its own Sign in button signs in.
    const signIn = within(await findModelRow(PI_MODEL.id)).getByRole("button", { name: "Sign in" });
    fireEvent.keyDown(signIn, { key: "Enter" });
    expect(onOpenSignIn).toHaveBeenCalledWith("pi", ["oauth", "api-key"]);
  });

  it("keeps Pi rows grouped under the Pi rail with profile and provider context", async () => {
    providerAuthStatusInternal = { pi: "ok" };
    const { onChange } = renderPicker({
      value: PI_MODEL.id,
      models: [PI_MODEL],
      availableModelIds: [PI_MODEL.id],
    });

    await userEvent.setup().click(screen.getByRole("button", { name: /Select model/i }));
    await userEvent.setup().click(screen.getByRole("tab", { name: "Pi" }));

    const row = await findModelRow(PI_MODEL.id);
    expect(row.textContent).toContain("OpenAI Codex · work");
    await userEvent.setup().click(row);
    expect(onChange).toHaveBeenCalledWith(PI_MODEL.id);
  });

  it("keeps cached Pi rows visible and offers retry after catalog refresh failure", async () => {
    providerAuthStatusInternal = { pi: "unauthed" };
    const previousAde = window.ade;
    const modelCatalog = vi.fn(async (args: { mode?: string }) => {
      if (args.mode === "cached") {
        return { groups: [], fetchedAt: "2026-05-18T00:00:00.000Z", stale: false };
      }
      throw new Error("Pi discovery unavailable");
    });
    Object.defineProperty(window, "ade", {
      configurable: true,
      writable: true,
      value: { agentChat: { modelCatalog } },
    });
    try {
      renderPicker({
        value: PI_MODEL.id,
        models: [PI_MODEL],
        availableModelIds: [PI_MODEL.id],
        onOpenSignIn: vi.fn(),
      });

      await userEvent.setup().click(screen.getByRole("button", { name: /Select model/i }));
      await userEvent.setup().click(screen.getByRole("tab", { name: "Pi" }));

      expect(await screen.findByText(/Couldn’t refresh Pi models/)).toBeTruthy();
      expect(document.querySelector('[data-model-picker-setup-banner="true"]')).toBeNull();
      expect(await findModelRow(PI_MODEL.id)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
      expect(modelCatalog).toHaveBeenCalledWith({ mode: "refresh-stale", refreshProvider: "pi" });
    } finally {
      Object.defineProperty(window, "ade", {
        configurable: true,
        writable: true,
        value: previousAde,
      });
    }
  });

  it("dims configuration-gated models and routes their click to sign-in even when the family is authed", async () => {
    const user = userEvent.setup();
    // Anthropic family is fully authed, so the family-ready shortcut would
    // otherwise mark every Claude row available. The per-model
    // requiresConfiguration annotation must still dim the gated row.
    providerAuthStatusInternal = { anthropic: "ok" };
    const onOpenSignIn = vi.fn();
    const catalog = {
      groups: [
        {
          key: "claude",
          displayName: "Claude",
          providers: [
            {
              key: "anthropic",
              displayName: "Anthropic",
              badgeColor: "#D97706",
              modelCount: 2,
              subsections: [
                {
                  key: "__default__",
                  label: "",
                  models: [
                    {
                      id: SONNET.id,
                      runtimeModelId: SONNET.id,
                      provider: "anthropic",
                      providerKey: "anthropic",
                      providerId: "anthropic",
                      providerName: "Anthropic",
                      groupKey: "claude",
                      displayName: SONNET.displayName,
                      isDefault: true,
                      isAvailable: true,
                      requiresConfiguration: false,
                      supportsReasoning: true,
                      supportsTools: true,
                    },
                    {
                      id: OPUS.id,
                      runtimeModelId: OPUS.id,
                      provider: "anthropic",
                      providerKey: "anthropic",
                      providerId: "anthropic",
                      providerName: "Anthropic",
                      groupKey: "claude",
                      displayName: OPUS.displayName,
                      isDefault: false,
                      isAvailable: false,
                      requiresConfiguration: true,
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
      fetchedAt: "2026-05-18T00:00:00.000Z",
      stale: false,
    } as unknown as AgentChatModelCatalog;
    const modelCatalog = vi.fn(async () => catalog);
    Object.defineProperty(window, "ade", {
      configurable: true,
      writable: true,
      value: { agentChat: { modelCatalog } },
    });

    const { onChange } = renderPicker({
      value: SONNET.id,
      models: [],
      filter: (m: ModelDescriptor) => m.id === SONNET.id || m.id === OPUS.id,
      onOpenSignIn,
    });
    await user.click(screen.getByRole("button", { name: /Select model/i }));

    await waitFor(() => {
      expect(
        screen.getAllByRole("option").some((el) => el.getAttribute("data-model-id") === OPUS.id),
      ).toBe(true);
    });

    const rows = screen.getAllByRole("option");
    const opusRow = rows.find((el) => el.getAttribute("data-model-id") === OPUS.id)!;
    const sonnetRow = rows.find((el) => el.getAttribute("data-model-id") === SONNET.id)!;

    // Gated row is dimmed (aria-disabled); the available sibling is not.
    expect(opusRow.getAttribute("aria-disabled")).toBe("true");
    expect(sonnetRow.getAttribute("aria-disabled")).toBeNull();

    // Clicking the gated row routes to the settings/connect affordance and does
    // not select the model.
    await user.click(opusRow);
    expect(onOpenSignIn.mock.calls[0]?.[0]).toBe("anthropic");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("excludes configuration-gated models from the auth-only filter", async () => {
    const user = userEvent.setup();
    authOnlyState = true;
    providerAuthStatusInternal = { anthropic: "ok" };
    const gatedOpus = {
      ...OPUS,
      catalogRequiresConfiguration: true,
    } as ModelDescriptor;

    renderPicker({ models: [SONNET, gatedOpus] });
    await user.click(screen.getByRole("button", { name: /Select model/i }));

    const ids = screen.getAllByRole("option").map((row) => row.getAttribute("data-model-id"));
    expect(ids).toContain(SONNET.id);
    expect(ids).not.toContain(OPUS.id);
  });

  it("does not render the Set up banner when the active rail is authed", async () => {
    const user = userEvent.setup();
    providerAuthStatusInternal = { anthropic: "ok", openai: "unauthed" };
    render(
      <ModelPicker
        value={SONNET.id}
        onChange={vi.fn()}
        models={MODELS}
        onOpenSignIn={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: /Select model/i }));
    expect(document.querySelector('[data-model-picker-setup-banner="true"]')).toBeNull();
  });

  it("does not render the Set up banner when onOpenSignIn is not provided", async () => {
    const user = userEvent.setup();
    providerAuthStatusInternal = { anthropic: "unauthed" };
    render(
      <ModelPicker
        value={SONNET.id}
        onChange={vi.fn()}
        models={MODELS}
      />,
    );
    await user.click(screen.getByRole("button", { name: /Select model/i }));
    expect(document.querySelector('[data-model-picker-setup-banner="true"]')).toBeNull();
  });

  it("keeps empty Cursor discovery retryable when Cursor is connected", async () => {
    const user = userEvent.setup();
    providerAuthStatusInternal = { cursor: "ok" };
    const modelCatalog = vi.fn(async () => ({
      groups: [],
      fetchedAt: "2026-05-18T00:00:00.000Z",
      stale: false,
    }));
    Object.defineProperty(window, "ade", {
      configurable: true,
      writable: true,
      value: {
        agentChat: {
          modelCatalog,
        },
      },
    });

    renderPicker({ onOpenSignIn: vi.fn() });
    await user.click(screen.getByRole("button", { name: /Select model/i }));
    const cursorRail = document.querySelector(
      '[data-rail-selection="provider:cursor"]',
    ) as HTMLButtonElement;
    await user.click(cursorRail);

    await waitFor(() => {
      expect(modelCatalog).toHaveBeenCalledWith({ mode: "refresh-stale", refreshProvider: "cursor", cursorSource: "sdk" });
    });
    expect(await screen.findByText("No Cursor models found")).toBeTruthy();
    expect(screen.queryByText("Connect Cursor")).toBeNull();

    modelCatalog.mockClear();
    await user.click(cursorRail);

    await waitFor(() => {
      expect(modelCatalog).toHaveBeenCalledWith({ mode: "refresh-stale", refreshProvider: "cursor", cursorSource: "sdk" });
    });
  });

  it("does not keep Cursor marked fresh after another refresh drops Cursor rows", () => {
    rememberRuntimeCatalog({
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
              cursorAvailability: { sdk: true, cli: true },
            }],
          }],
        }],
      }],
      fetchedAt: "2026-05-18T00:00:00.000Z",
    } as any, { mode: "force", refreshProvider: "cursor" });
    expect(runtimeCatalogProviderIsFresh("cursor")).toBe(true);

    rememberRuntimeCatalog({
      groups: [],
      fetchedAt: "2026-05-18T00:00:01.000Z",
    }, { mode: "force", refreshProvider: "opencode" });

    expect(runtimeCatalogProviderIsFresh("cursor")).toBe(false);
  });

  it("does not render inline reasoning chips inside model rows", async () => {
    const user = userEvent.setup();
    recentStore.unshift(SONNET.id);
    reasoningByFamilyStore.anthropic = "low";
    renderPicker();
    await user.click(screen.getByRole("button", { name: /Select model/i }));
    const sonnetRow = screen
      .getAllByRole("option")
      .find((el) => el.getAttribute("data-model-id") === SONNET.id)!;
    const chip = sonnetRow.querySelector('button[aria-label*="Reasoning effort"]');
    expect(chip).toBeNull();
  });

  describe("OpenCode binary gating", () => {
    it("shows a runtime loading empty state instead of setup while OpenCode is refreshing", async () => {
      const user = userEvent.setup();
      providerAuthStatusInternal = { opencode: "unauthed" };
      let resolveRefresh: ((value: { groups: []; fetchedAt: string; stale: false }) => void) | null = null;
      const refreshPromise = new Promise<{ groups: []; fetchedAt: string; stale: false }>((resolve) => {
        resolveRefresh = resolve;
      });
      const modelCatalog = vi.fn((args: { mode?: string }) => {
        if (args.mode === "refresh-stale") return refreshPromise;
        return Promise.resolve({ groups: [], fetchedAt: "2026-05-18T00:00:00.000Z", stale: false });
      });
      Object.defineProperty(window, "ade", {
        configurable: true,
        writable: true,
        value: {
          agentChat: {
            modelCatalog,
          },
        },
      });

      renderPicker({ onOpenSignIn: vi.fn() });
      await user.click(screen.getByRole("button", { name: /Select model/i }));
      await user.click(document.querySelector('[data-rail-selection="provider:opencode"]') as HTMLButtonElement);

      await waitFor(() => {
        expect(document.querySelector('[data-empty-state-mode="runtime-loading"][data-refresh-provider="opencode"]')).toBeTruthy();
      });
      expect(document.querySelector('[data-model-picker-setup-banner="true"]')).toBeNull();

      await act(async () => {
        resolveRefresh?.({ groups: [], fetchedAt: "2026-05-18T00:00:01.000Z", stale: false });
        await refreshPromise;
      });
    });

    it("returns a stale runtime catalog immediately and forces refresh in the background when a runtime rail is selected", async () => {
      const user = userEvent.setup();
      const staleCatalog = { groups: [], fetchedAt: "2026-05-18T00:00:00.000Z", stale: true };
      const freshCatalog = { groups: [], fetchedAt: "2026-05-18T00:00:01.000Z" };
      const modelCatalog = vi.fn(async (args: { mode?: string }) => {
        if (args.mode === "refresh-stale") return staleCatalog;
        return freshCatalog;
      });
      Object.defineProperty(window, "ade", {
        configurable: true,
        writable: true,
        value: {
          agentChat: {
            modelCatalog,
          },
        },
      });

      renderPicker();
      await user.click(screen.getByRole("button", { name: /Select model/i }));
      const opencodeRail = document.querySelector(
        '[data-rail-selection="provider:opencode"]',
      ) as HTMLButtonElement;
      await user.click(opencodeRail);

      await waitFor(() => {
        expect(modelCatalog).toHaveBeenCalledWith({ mode: "refresh-stale", refreshProvider: "opencode" });
      });
      await waitFor(() => {
        expect(modelCatalog).toHaveBeenCalledWith({ mode: "force", refreshProvider: "opencode" });
      });

      modelCatalog.mockClear();
      await user.click(opencodeRail);
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(modelCatalog).not.toHaveBeenCalled();
    });

    it("renders a fresh shared runtime catalog immediately on a later picker mount", async () => {
      const user = userEvent.setup();
      const freshCatalog = {
        groups: [
          {
            key: "opencode" as const,
            displayName: "OpenCode",
            providers: [
              {
                key: "anthropic",
                displayName: "Anthropic",
                badgeColor: "#D97706",
                modelCount: 1,
                subsections: [
                  {
                    key: "anthropic",
                    label: "Anthropic",
                    models: [
                      {
                        id: OPENCODE_MODEL.id,
                        runtimeModelId: "claude-sonnet-5",
                        provider: "opencode" as const,
                        providerKey: "opencode",
                        groupKey: "opencode" as const,
                        displayName: OPENCODE_MODEL.displayName,
                        isDefault: false,
                        isAvailable: true,
                        providerId: "anthropic",
                        providerName: "Anthropic",
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
        fetchedAt: "2026-05-18T00:00:00.000Z",
        stale: false,
      };
      const modelCatalog = vi.fn(async () => freshCatalog);
      Object.defineProperty(window, "ade", {
        configurable: true,
        writable: true,
        value: {
          agentChat: {
            modelCatalog,
          },
        },
      });

      const first = renderPicker({ models: undefined });
      await user.click(screen.getByRole("button", { name: /Select model/i }));
      await user.click(document.querySelector('[data-rail-selection="provider:opencode"]') as HTMLButtonElement);
      await waitFor(() => {
        expect(screen.getByText(OPENCODE_MODEL.displayName)).toBeTruthy();
      });
      first.unmount();

      modelCatalog.mockClear();
      renderPicker({ models: undefined });
      await user.click(screen.getByRole("button", { name: /Select model/i }));
      await user.click(document.querySelector('[data-rail-selection="provider:opencode"]') as HTMLButtonElement);

      expect(screen.getByText(OPENCODE_MODEL.displayName)).toBeTruthy();
      expect(modelCatalog).not.toHaveBeenCalledWith(
        expect.objectContaining({ refreshProvider: "opencode" }),
      );
    });

    it("uses the OpenCode-needed title for opencode, ollama, and lmstudio panes when the binary is missing", async () => {
      const user = userEvent.setup();
      opencodeBinaryInstalledInternal = false;
      renderPicker();
      await user.click(screen.getByRole("button", { name: /Select model/i }));

      const families: Array<"opencode" | "ollama" | "lmstudio"> = ["opencode", "ollama", "lmstudio"];
      const seenTitles = new Set<string>();
      for (const family of families) {
        const railButton = document.querySelector(
          `[data-rail-selection="provider:${family}"]`,
        ) as HTMLButtonElement | null;
        expect(railButton).toBeTruthy();
        await user.click(railButton!);

        const emptyState = document.querySelector(
          `[data-empty-state-mode="opencode-required"][data-provider-family="${family}"]`,
        );
        expect(emptyState).toBeTruthy();

        const title = emptyState!.querySelector("span")!.textContent;
        seenTitles.add((title ?? "").trim());
      }

      // All three panes converge on the same managed-tool title.
      expect(seenTitles.size).toBe(1);
      expect([...seenTitles][0]).toBe("OpenCode needed");
    });

    it("does not render the regular Set up banner for opencode/ollama/lmstudio rails when OpenCode is missing", async () => {
      const user = userEvent.setup();
      opencodeBinaryInstalledInternal = false;
      providerAuthStatusInternal = { opencode: "unauthed" };
      const onOpenSignIn = vi.fn();
      render(
        <ModelPicker
          value={SONNET.id}
          onChange={vi.fn()}
          models={MODELS}
          onOpenSignIn={onOpenSignIn}
        />,
      );
      await user.click(screen.getByRole("button", { name: /Select model/i }));
      const opencodeRail = document.querySelector(
        '[data-rail-selection="provider:opencode"]',
      ) as HTMLButtonElement;
      await user.click(opencodeRail);
      expect(document.querySelector('[data-model-picker-setup-banner="true"]')).toBeNull();
    });

    it("closes before opening Settings from the OpenCode-required empty state", async () => {
      const user = userEvent.setup();
      opencodeBinaryInstalledInternal = false;
      const onOpenSignIn = vi.fn();
      render(
        <ModelPicker
          value={SONNET.id}
          onChange={vi.fn()}
          models={MODELS}
          onOpenSignIn={onOpenSignIn}
        />,
      );

      const trigger = screen.getByRole("button", { name: /Select model/i });
      await user.click(trigger);
      const opencodeRail = document.querySelector(
        '[data-rail-selection="provider:opencode"]',
      ) as HTMLButtonElement;
      await user.click(opencodeRail);
      await user.click(screen.getByRole("button", { name: /Open Settings/i }));

      expect(onOpenSignIn).toHaveBeenCalledOnce();
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
    });
  });
  describe("ACP provider rails", () => {
    it("keeps Qwen, Kimi, Grok, and GitHub Copilot in the rail before those models are discovered", async () => {
      const user = userEvent.setup();
      authOnlyState = true;
      providerAuthStatusInternal = { anthropic: "ok" };
      renderPicker({ models: MODELS });
      await user.click(screen.getByRole("button", { name: /Select model/i }));

      expect(document.querySelector('[data-rail-selection="provider:qwen"]')).toBeTruthy();
      expect(document.querySelector('[data-rail-selection="provider:moonshot"]')).toBeTruthy();
      expect(document.querySelector('[data-rail-selection="provider:xai"]')).toBeTruthy();
      expect(document.querySelector('[data-rail-selection="provider:github-copilot"]')).toBeTruthy();
      expect(screen.getByRole("tab", { name: /^Qwen$/i })).toBeTruthy();
      expect(screen.getByRole("tab", { name: /^Kimi$/i })).toBeTruthy();
      expect(screen.getByRole("tab", { name: /^Grok$/i })).toBeTruthy();
      expect(screen.getByRole("tab", { name: /^GitHub Copilot$/i })).toBeTruthy();

      const railKeys = Array.from(document.querySelectorAll("[data-rail-selection]"))
        .map((entry) => entry.getAttribute("data-rail-selection"));
      const expectedRailKeys = [
        // Free models lead the rail (`shared/freeModels.ts`), then Harnesses
        // (a saved preset is a whole launch configuration) and the model views.
        "free",
        "harnesses",
        "favorites",
        "recents",
        "provider:anthropic",
        "provider:openai",
        "provider:muse",
        "provider:cursor",
        "provider:devin",
        "provider:antigravity",
        "provider:opencode",
        "provider:pi",
        "provider:github-copilot",
        "provider:xai",
        "provider:factory",
        "provider:moonshot",
        "provider:qwen",
        "provider:ollama",
        "provider:lmstudio",
      ].filter((key) => key !== "provider:cursor" || cursorProviderAvailable());
      expect(railKeys).toEqual(expectedRailKeys);
    });

    it("drops the Harnesses rail entry when the surface launches a CLI", async () => {
      // The locked CLI gate has two halves. This is the one that stops the
      // choice being offered: four harnesses take no key from the launch, so a
      // preset picked here would be dropped, and a choice that is then ignored
      // is worse than no choice. The launch path enforces the other half.
      const user = userEvent.setup();
      renderPicker({ listsHarnessPresets: false });
      await user.click(screen.getByRole("button", { name: /Select model/i }));
      const railKeys = Array.from(document.querySelectorAll("[data-rail-selection]"))
        .map((entry) => entry.getAttribute("data-rail-selection"));
      expect(railKeys).not.toContain("harnesses");
      expect(railKeys.slice(0, 2)).toEqual(["free", "favorites"]);
      expect(screen.queryByRole("tab", { name: /^Harnesses$/i })).toBeNull();
    });

    it("lists curated Qwen models when the Qwen rail is selected", async () => {
      const user = userEvent.setup();
      renderPicker();
      await user.click(screen.getByRole("button", { name: /Select model/i }));
      await user.click(screen.getByRole("tab", { name: /^Qwen$/i }));
      expect(await findModelRow("qwen/qwen3-coder-plus")).toBeTruthy();
    });

    it("lists curated Qwen models in auth-only mode once Qwen is authenticated", async () => {
      const user = userEvent.setup();
      authOnlyState = true;
      providerAuthStatusInternal = { anthropic: "ok", qwen: "ok" };
      renderPicker({ models: MODELS });
      await user.click(screen.getByRole("button", { name: /Select model/i }));
      await user.click(screen.getByRole("tab", { name: /^Qwen$/i }));
      expect(await findModelRow("qwen/qwen3-coder-plus")).toBeTruthy();
    });

    it("replaces curated Qwen rows with the connected provider catalog", async () => {
      const user = userEvent.setup();
      const modelCatalog = vi.fn(async (): Promise<AgentChatModelCatalog> => ({
        groups: [{
          key: "qwen",
          displayName: "Qwen",
          providers: [{
            key: "qwen",
            displayName: "Qwen",
            badgeColor: "#6D4AFF",
            modelCount: 1,
            subsections: [{
              key: "qwen",
              label: "Qwen",
              models: [{
                id: "qwen/gpt-5.5",
                runtimeModelId: "gpt-5.5",
                provider: "qwen",
                providerKey: "qwen",
                groupKey: "qwen",
                displayName: "gpt-5.5",
                isDefault: true,
                isAvailable: true,
                supportsReasoning: false,
                supportsTools: true,
              }],
            }],
          }],
        }],
        fetchedAt: "2026-05-18T00:00:00.000Z",
        stale: false,
      }));
      Object.defineProperty(window, "ade", {
        configurable: true,
        writable: true,
        value: { agentChat: { modelCatalog } },
      });

      renderPicker({ models: [] });
      await user.click(screen.getByRole("button", { name: /Select model/i }));
      await user.click(screen.getByRole("tab", { name: /^Qwen$/i }));

      await waitFor(() => {
        expect(modelCatalog).toHaveBeenCalledWith({ mode: "refresh-stale", refreshProvider: "qwen" });
      });
      expect(await findModelRow("qwen/gpt-5.5")).toBeTruthy();
      expect(document.querySelector('[data-model-id="qwen/qwen3-coder-plus"]')).toBeNull();
    });

    // Shapes from a signed-in Devin 3000.15.14 (2026-11-28): `ai.getStatus` lists
    // Devin's live ids and reports Devin ready, and the host's chat catalog had
    // no Devin rows. The ids alone must still read as Devin's and be selectable.
    it("offers Devin's live models under Devin when only the status lists them", async () => {
      const user = userEvent.setup();
      Object.defineProperty(window, "ade", {
        configurable: true,
        writable: true,
        value: { agentChat: { modelCatalog: vi.fn(async () => ({ groups: [], fetchedAt: "2026-11-28T20:13:32.107Z", stale: false })) } },
      });
      const status = {
        detectedAuth: [{ type: "cli-subscription", cli: "devin", authenticated: true }],
        availableModelIds: ["devin/adaptive", "devin/swe-2-flash-medium", "devin/swe-1-6-slow", "devin/claude-fable-5-2-medium"],
      } as unknown as Parameters<typeof deriveConfiguredModelIds>[0];
      const { onChange } = renderPicker({
        value: "",
        models: [],
        availableModelIds: deriveConfiguredModelIds(status),
        providerAuthStatus: { anthropic: "ok", devin: "ok" },
        allowCliOnlyModels: true,
        onOpenSignIn: vi.fn(),
      });
      await user.click(screen.getByRole("button", { name: /Select model/i }));
      await user.click(screen.getByRole("tab", { name: /^Devin$/i }));

      const row = await findModelRow("devin/swe-2-flash-medium");
      expect(row.getAttribute("aria-disabled")).toBeNull();
      expect(within(row).queryByRole("button", { name: /Sign in/i })).toBeNull();
      await user.click(row);
      expect(onChange.mock.calls.at(-1)?.[0]).toBe("devin/swe-2-flash-medium");
    });

    it("refreshes the ACP catalog when an ACP rail is selected", async () => {
      const user = userEvent.setup();
      const modelCatalog = vi.fn(async () => ({
        groups: [],
        fetchedAt: "2026-05-18T00:00:00.000Z",
        stale: false,
      }));
      Object.defineProperty(window, "ade", {
        configurable: true,
        writable: true,
        value: { agentChat: { modelCatalog } },
      });

      renderPicker();
      await user.click(screen.getByRole("button", { name: /Select model/i }));

      await user.click(screen.getByRole("tab", { name: /^Qwen$/i }));
      await waitFor(() => {
        expect(modelCatalog).toHaveBeenCalledWith({ mode: "refresh-stale", refreshProvider: "qwen" });
      });
      await user.click(screen.getByRole("tab", { name: /^Kimi$/i }));
      await waitFor(() => {
        expect(modelCatalog).toHaveBeenCalledWith({ mode: "refresh-stale", refreshProvider: "kimi" });
      });
      await user.click(screen.getByRole("tab", { name: /^Grok$/i }));
      await waitFor(() => {
        expect(modelCatalog).toHaveBeenCalledWith({ mode: "refresh-stale", refreshProvider: "grok" });
      });
      await user.click(screen.getByRole("tab", { name: /^GitHub Copilot$/i }));
      await waitFor(() => {
        expect(modelCatalog).toHaveBeenCalledWith({ mode: "refresh-stale", refreshProvider: "copilot" });
      });
    });

    it("keeps DAEX Cloud Antigravity models selectable when constrained even if the local catalog differs", async () => {
      const user = userEvent.setup();
      const cloudCatalog = {
        version: "v1",
        providers: [
          { provider: "claude", label: "Claude", remoteSignIn: "url_paste" as const, defaultModelId: SONNET.id, models: [{ id: SONNET.id, displayName: SONNET.displayName, reasoningTiers: [], defaultReasoningEffort: null, fast: false }] },
          { provider: "cursor", label: "Cursor", remoteSignIn: "api_key" as const, defaultModelId: "cursor/auto", models: [{ id: "cursor/auto", displayName: "Auto", reasoningTiers: [], defaultReasoningEffort: null, fast: false }] },
          // Simulates an older account-directory deploy where Antigravity had no static models.
          { provider: "antigravity", label: "Antigravity", remoteSignIn: "desktop" as const, defaultModelId: null, models: [] },
        ],
      };
      const cloudIds = resolveAdeCloudDraftModelIds(cloudCatalog);
      expect(cloudIds).toContain(SONNET.id);
      expect(cloudIds).toContain("cursor/auto");
      expect(cloudIds).toContain("antigravity/gemini-4-neon");

      // Local runtime catalog reports a different Antigravity model; a cloud-constrained picker keeps its allow-list.
      const modelCatalog = vi.fn(async (): Promise<AgentChatModelCatalog> => ({
        groups: [{
          key: "antigravity",
          displayName: "Antigravity",
          providers: [{
            key: "antigravity",
            displayName: "Antigravity",
            badgeColor: "#3186FF",
            modelCount: 1,
            subsections: [{
              key: "antigravity",
              label: "Antigravity",
              models: [{
                id: "antigravity/other-local-model",
                runtimeModelId: "other-local-model",
                provider: "antigravity",
                providerKey: "antigravity",
                groupKey: "antigravity",
                displayName: "Other Local Model",
                isDefault: true,
                isAvailable: true,
                supportsReasoning: false,
                supportsTools: true,
              }],
            }],
          }],
        }],
        stale: false,
        fetchedAt: "2026-12-03T00:00:00.000Z",
      }));
      (globalThis.window as unknown as { ade?: Record<string, unknown> }).ade = {
        ...((globalThis.window as unknown as { ade?: Record<string, unknown> }).ade ?? {}),
        agentChat: { modelCatalog },
      };

      const { onChange } = renderPicker({
        models: [],
        availableModelIds: cloudIds,
        constrainToAvailableModelIds: true,
        skipRuntimeCatalogFilter: true,
        cursorAvailabilityMode: "all",
        providerAuthStatus: { anthropic: "ok", cursor: "ok", antigravity: "ok" },
        providerRuntimeMissing: {},
      });

      await user.click(screen.getByRole("button", { name: /Select model/i }));
      await user.click(screen.getByRole("tab", { name: /^Antigravity$/i }));
      const row = await findModelRow("antigravity/gemini-4-neon");
      expect(row).toBeTruthy();
      expect(screen.queryByText(/Sign in to Antigravity/i)).toBeNull();
      await user.click(row);
      expect(onChange).toHaveBeenCalledWith("antigravity/gemini-4-neon");
    });
  });

  // The rail lists Cursor unconditionally so it stays reachable before the
  // catalog refresh streams in — except on Windows on ARM, where @cursor/sdk has
  // no build. See apps/desktop/src/shared/providerPlatformSupport.ts.
  describe("Cursor rail platform gating", () => {
    function setRuntimeTarget(platform: string, arch: string) {
      (globalThis.window as unknown as { ade?: Record<string, unknown> }).ade = {
        ...((globalThis.window as unknown as { ade?: Record<string, unknown> }).ade ?? {}),
        app: { runtimeTarget: { platform, arch } },
      };
    }

    it("omits the Cursor rail on Windows on ARM but keeps every other provider", async () => {
      const user = userEvent.setup();
      setRuntimeTarget("win32", "arm64");
      renderPicker();

      await user.click(screen.getByRole("button", { name: /Select model/i }));

      const rail = document.querySelector('[data-model-picker-rail="true"]')!;
      const keys = Array.from(rail.querySelectorAll("[data-rail-selection]"))
        .map((el) => el.getAttribute("data-rail-selection"));
      expect(keys).not.toContain("provider:cursor");
      expect(keys).toContain("provider:anthropic");
      expect(keys).toContain("provider:openai");
      expect(keys).toContain("provider:factory");
      expect(keys).toContain("provider:qwen");
      expect(keys).toContain("provider:moonshot");
      expect(keys).toContain("provider:xai");
      expect(keys).toContain("provider:github-copilot");
      expect(keys).toContain("provider:opencode");
    });

    it("explains unsupported scout providers without Sign-in banner, 'No models found', or Settings", async () => {
      const user = userEvent.setup();
      renderPicker({
        filter: (m) => m.family === "anthropic",
        providerAuthStatus: { factory: "unauthed" },
        onOpenSignIn: vi.fn(),
        unsupportedProviderReason: (family) =>
          family === "factory"
            ? {
                title: "Droid isn't supported for scouts",
                body: "Scouts need a model that takes follow-ups mid-turn.",
              }
            : null,
      });

      await user.click(screen.getByRole("button", { name: /Select model/i }));
      await user.click(screen.getByRole("tab", { name: /Droid/i }));

      const emptyState = document.querySelector('[data-empty-state-mode="unsupported-provider"]');
      expect(emptyState).toBeTruthy();
      expect(emptyState?.textContent).toContain("Droid isn't supported for scouts");
      expect(document.body.textContent).not.toContain("No Droid models found");
      expect(document.body.textContent).not.toContain("Sign in to Droid");
      expect(screen.queryByRole("button", { name: /Open Settings/i })).toBeNull();
    });

    it("keeps the Cursor rail on Windows x64 and on macOS", async () => {
      for (const [platform, arch] of [["win32", "x64"], ["darwin", "arm64"]] as const) {
        const user = userEvent.setup();
        setRuntimeTarget(platform, arch);
        renderPicker();

        await user.click(screen.getByRole("button", { name: /Select model/i }));

        const rail = document.querySelector('[data-model-picker-rail="true"]')!;
        const keys = Array.from(rail.querySelectorAll("[data-rail-selection]"))
          .map((el) => el.getAttribute("data-rail-selection"));
        expect(keys, `${platform}-${arch}`).toContain("provider:cursor");
        cleanup();
      }
    });
  });
});
