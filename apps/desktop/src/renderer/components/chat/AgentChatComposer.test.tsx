/* @vitest-environment jsdom */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within, type RenderResult } from "@testing-library/react";
import { useState, type ComponentProps, type ReactNode } from "react";
import type {
  IosElementContextItem,
  NormalizedLinearIssue,
  OpenProjectBinding,
} from "../../../shared/types";
import { THIS_MACHINE_NAME } from "../../../shared/machineIdentity";
import {
  LEGACY_MAX_CHAT_ATTACHMENT_BYTES,
  formatAttachmentSize,
} from "../../../shared/chatAttachmentLimits";
import {
  AgentChatComposer,
  CURSOR_CLOUD_MODEL_BLOCKED_MESSAGE,
  CURSOR_CLOUD_MODELS_NOT_LOADED_MESSAGE,
  CURSOR_CLOUD_SEND_EMPTY_CONTENT_MESSAGE,
  resolveCloudSendBlock,
  HEIC_CONVERSION_UNAVAILABLE_MESSAGE,
} from "./AgentChatComposer";
import {
  createDynamicOpenCodeModelDescriptor,
  replaceDynamicOpenCodeModelDescriptors,
} from "../../../shared/modelRegistry";
import { useAppStore } from "../../state/appStore";
import { ChatRuntimeScopeProvider } from "./ChatRuntimeScope";
import { AgentChatApiProvider } from "./agentChatApi";
import { PERSONAL_CHAT_ADAPTER_PIN } from "./chatMachinePin";
import { formatChatOutputContextBlock } from "../../../shared/chatOutputContext";

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: (options: { count: number; estimateSize: () => number; getItemKey?: (index: number) => string | number }) => {
    const size = options.estimateSize();
    return {
      getTotalSize: () => options.count * size,
      getVirtualItems: () => Array.from({ length: options.count }, (_, index) => ({
        index,
        key: options.getItemKey?.(index) ?? index,
        start: index * size,
        size,
      })),
      measure: vi.fn(),
      measureElement: vi.fn(),
      scrollToIndex: vi.fn(),
    };
  },
}));

function installMatchMediaMock(): void {
  if (typeof window.matchMedia === "function") return;
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

vi.mock("@emoji-mart/data", () => ({
  default: { categories: [], emojis: {}, aliases: {}, sheet: { cols: 0, rows: 0 } },
}));

vi.mock("@emoji-mart/data/sets/15/native.json", () => ({
  default: { categories: [], emojis: {}, aliases: {}, sheet: { cols: 0, rows: 0 } },
}));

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
    OpenAI: brand(),
    OpenCode: brand(),
    OpenRouter: brand(),
    Qwen: brand(),
    XAI: brand(),
    Kimi: brand(),
    Moonshot: brand(),
    Ollama: brand(),
    LmStudio: brand(),
    Vercel: brand(),
    Mistral: brand(),
    DeepSeek: brand(),
    Meta: brand(),
  };
});

// The Linear issue picker loads its detail pane (and its "Attach issue"
// button) with React.lazy. The first dynamic import of that module transforms
// it, which took 0.9-1.5 s on a loaded machine: longer than a `findBy` waits.
// Load it once here, so a test waits only for the render it checks.
beforeAll(async () => {
  await import("../app/LinearIssueDetailPane");
});

beforeEach(() => {
  installMatchMediaMock();
  // The tab's copy: project-wide reads (Linear, secrets) go to its machine.
  useAppStore.setState({ projectBinding: CHAT_BINDING });
});

afterEach(() => {
  cleanup();
  useAppStore.setState({ draftsButtonEnabled: true, projectBinding: null });
  delete (window as any).ade;
});

/** The chat's machine: the composer's drafts and attachments go there. */
const CHAT_BINDING: OpenProjectBinding = { kind: "local", key: "local:/repo", rootPath: "/repo", displayName: "repo" };

/** The chat subtree's scope, as `AgentChatPane` provides it. */
function ChatScope({ children }: { children: ReactNode }) {
  return (
    <ChatRuntimeScopeProvider pin={CHAT_BINDING} binding={CHAT_BINDING} laneId={null} sessionId={null}>
      {children}
    </ChatRuntimeScopeProvider>
  );
}

function buildComposerProps(overrides: Partial<ComponentProps<typeof AgentChatComposer>> = {}) {
  const props: ComponentProps<typeof AgentChatComposer> = {
    composerMachineBinding: CHAT_BINDING,
    modelId: "openai/gpt-5.4",
    availableModelIds: ["openai/gpt-5.4"],
    reasoningEffort: null,
    draft: "Need a steer message",
    attachments: [],
    pendingInput: null,
    turnActive: true,
    sendOnEnter: true,
    busy: false,
    sessionProvider: "codex",
    interactionMode: "default",
    claudePermissionMode: "default",
    codexApprovalPolicy: "on-request",
    codexSandbox: "workspace-write",
    codexConfigSource: "flags",
    opencodePermissionMode: "edit",
    executionMode: "focused",
    onModelChange: vi.fn(),
    onReasoningEffortChange: vi.fn(),
    onDraftChange: vi.fn(),
    onClearDraft: vi.fn(),
    onSubmit: vi.fn(),
    onInterrupt: vi.fn(),
    onApproval: vi.fn(),
    onAddAttachment: vi.fn(),
    onRemoveAttachment: vi.fn(),
    onSearchAttachments: vi.fn().mockResolvedValue([]),
    onExecutionModeChange: vi.fn(),
    onInteractionModeChange: vi.fn(),
    onClaudePermissionModeChange: vi.fn(),
    onCodexPresetChange: vi.fn(),
    onCodexApprovalPolicyChange: vi.fn(),
    onCodexSandboxChange: vi.fn(),
    onCodexConfigSourceChange: vi.fn(),
    onOpenCodePermissionModeChange: vi.fn(),
    onComputerUsePolicyChange: vi.fn(),
    ...overrides,
  };

  return props;
}

function renderComposer(overrides: Partial<ComponentProps<typeof AgentChatComposer>> = {}) {
  const props = buildComposerProps(overrides);

  const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
  return Object.assign(view, props) as RenderResult & ComponentProps<typeof AgentChatComposer>;
}

/**
 * A composer whose draft is actually stateful.
 *
 * The question card's answer field IS the composer's editor, so its text lives
 * in `draft`. A `vi.fn()` `onDraftChange` swallows it and every answer reads as
 * empty; these tests need the round trip.
 */
function renderControlledComposer(overrides: Partial<ComponentProps<typeof AgentChatComposer>> = {}) {
  const props = buildComposerProps(overrides);

  function Harness() {
    const [draft, setDraft] = useState(props.draft);
    return (
      <AgentChatComposer
        {...props}
        draft={draft}
        onDraftChange={(text) => {
          props.onDraftChange(text);
          setDraft(text);
        }}
      />
    );
  }

  const view = render(<Harness />, { wrapper: ChatScope });
  return Object.assign(view, props) as RenderResult & ComponentProps<typeof AgentChatComposer>;
}

/** The composer's contentEditable editor, in its question-card home. */
function answerEditor(): HTMLElement {
  const node = document.querySelector<HTMLElement>('[data-composer-answer-editor="true"]');
  if (!node) throw new Error("no answer editor is mounted");
  return node;
}

function typeIntoAnswer(text: string): void {
  const editor = answerEditor();
  editor.textContent = text;
  fireEvent.input(editor);
}

function installDraftsBridge(drafts: Record<string, unknown>) {
  const previousAde = (window as any).ade ?? {};
  (window as any).ade = {
    ...previousAde,
    agentChat: {
      ...(previousAde.agentChat ?? {}),
      drafts,
    },
  };
}

const CAPTION_FREE_PERMISSION_CASES: Array<{
  provider: string;
  triggerName: string;
  optionCount: number;
  overrides: Partial<ComponentProps<typeof AgentChatComposer>>;
}> = [
  {
    provider: "Claude",
    triggerName: "Claude permission mode",
    optionCount: 5,
    overrides: {
      sessionProvider: "claude",
      modelId: "anthropic/claude-sonnet-5",
      availableModelIds: ["anthropic/claude-sonnet-5"],
    },
  },
  {
    provider: "Codex",
    triggerName: "Codex permission mode",
    optionCount: 5,
    overrides: { sessionProvider: "codex" },
  },
  {
    provider: "Cursor",
    triggerName: "Cursor mode",
    optionCount: 4,
    overrides: {
      sessionProvider: "cursor",
      modelId: "cursor/auto",
      availableModelIds: ["cursor/auto"],
      cursorModeSnapshot: {
        currentModeId: "agent",
        availableModeIds: ["agent", "ask", "plan", "full-auto"],
      },
      onCursorModeChange: vi.fn(),
    },
  },
  {
    provider: "Droid",
    triggerName: "Droid autonomy mode",
    optionCount: 5,
    overrides: {
      sessionProvider: "droid",
      modelId: "droid/gpt-5.2",
      availableModelIds: ["droid/gpt-5.2"],
      onDroidPermissionModeChange: vi.fn(),
    },
  },
  {
    provider: "OpenCode",
    triggerName: "OpenCode permission mode",
    optionCount: 4,
    overrides: {
      sessionProvider: "opencode",
      modelId: "opencode/openai/gpt-5.4",
      availableModelIds: ["opencode/openai/gpt-5.4"],
    },
  },
];

function makeIosContextItem(id: string): IosElementContextItem {
  return {
    kind: "ios_element",
    id,
    componentId: `Component-${id}`,
    sourceFile: "Sources/App/ContentView.swift",
    sourceLine: 12,
    frame: null,
    metadata: {},
    selectedAt: "2026-07-26T00:00:00.000Z",
  };
}

function makeLinearIssue(overrides: Partial<NormalizedLinearIssue> = {}): NormalizedLinearIssue {
  return {
    id: "issue-1",
    identifier: "ADE-123",
    title: "Attach Linear context to chat",
    description: "Use this issue as prompt context.",
    url: "https://linear.app/ade/issue/ADE-123/attach-linear-context-to-chat",
    projectId: "project-1",
    projectSlug: "ade",
    projectName: "ADE",
    teamId: "team-1",
    teamKey: "ADE",
    teamName: "ADE",
    stateId: "state-1",
    stateName: "In Progress",
    stateType: "started",
    priority: 2,
    priorityLabel: "high",
    labels: ["desktop"],
    assigneeId: "user-1",
    assigneeName: "Arul",
    ownerId: "user-1",
    creatorId: "user-2",
    creatorName: "Annie",
    blockerIssueIds: [],
    hasOpenBlockers: false,
    dueDate: null,
    estimate: null,
    createdAt: "2026-05-08T00:00:00.000Z",
    updatedAt: "2026-05-08T00:00:00.000Z",
    raw: {},
    ...overrides,
  };
}

/**
 * Issue context lives in the composer's overflow control, which renders as a
 * plain button when it holds a single entry and as a menu when it holds more.
 * Tests care about reaching it, not about which form it took.
 */
function openIssueContext() {
  const inline = screen.queryByRole("button", { name: "Issue context" });
  if (inline) {
    fireEvent.click(inline);
    return;
  }
  fireEvent.click(screen.getByRole("button", { name: "More composer controls" }));
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /Issue context/ }));
}

describe("AgentChatComposer", () => {
  it("re-resolves credentialed smart-link previews when the composer is reused", async () => {
    const url = "https://github.com/arul28/ADE/pull/835";
    const resolveSmartLinkPreview = vi.fn()
      .mockResolvedValueOnce({
        url,
        provider: "github",
        kind: "github_pr",
        label: "arul28/ADE#835",
        title: "First project title",
      })
      .mockResolvedValueOnce({
        url,
        provider: "github",
        kind: "github_pr",
        label: "arul28/ADE#835",
        title: "Second project title",
      });
    (window as any).ade = { agentChat: { resolveSmartLinkPreview } };
    const props = buildComposerProps({ draft: url, turnActive: false });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });

    await waitFor(() => expect(resolveSmartLinkPreview).toHaveBeenCalledTimes(1));
    view.rerender(<AgentChatComposer {...props} draft="" />);
    await waitFor(() => expect(screen.getByRole("textbox").textContent).toBe(""));
    view.rerender(<AgentChatComposer {...props} draft={url} />);

    await waitFor(() => expect(resolveSmartLinkPreview).toHaveBeenCalledTimes(2));
  });

  it("hydrates highlighted assistant output as an inline quote chip", async () => {
    const writeClipboardText = vi.fn().mockResolvedValue(undefined);
    (window as any).ade = { app: { writeClipboardText } };
    const block = formatChatOutputContextBlock("retry the lane checkout")!;
    const view = render(<AgentChatComposer {...buildComposerProps({
      draft: `please ${block} thanks`,
      turnActive: false,
    })} />);

    const chip = await waitFor(() => {
      const el = view.container.querySelector<HTMLElement>("[data-composer-chip='chat-context']");
      if (!el) throw new Error("chat context chip not rendered");
      return el;
    });
    expect(chip.textContent).toContain("retry the lane checkout");
    expect(chip.getAttribute("aria-label")).toContain("Quote");
    fireEvent.click(chip);
    fireEvent.click(screen.getByRole("menuitem", { name: /Copy/ }));
    expect(writeClipboardText).toHaveBeenCalledWith("retry the lane checkout");
  });

  it("clear draft only triggers the draft-clear action during an active turn", () => {
    const props = renderComposer();

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));

    expect(props.onClearDraft).toHaveBeenCalledTimes(1);
    expect(props.onInterrupt).not.toHaveBeenCalled();
  });

  it("stashes the current prompt with Cmd+S even when its appearance button is hidden", async () => {
    useAppStore.setState({ draftsButtonEnabled: false });
    const created = {
      id: "stash-1",
      text: "Need a steer message",
      provider: "codex",
      modelId: "openai/gpt-5.4",
      createdAt: "2026-07-28T12:00:00.000Z",
    };
    const create = vi.fn().mockResolvedValue(created);
    installDraftsBridge({
      list: vi.fn().mockResolvedValue([]),
      create,
      delete: vi.fn().mockResolvedValue(true),
    });
    const props = renderComposer();

    expect(screen.queryByRole("button", { name: "Save draft" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "s", metaKey: true });

    await waitFor(() => expect(create).toHaveBeenCalledWith({
      text: "Need a steer message",
      provider: "codex",
      modelId: "openai/gpt-5.4",
    }, CHAT_BINDING));
    expect(props.onDraftChange).toHaveBeenCalledWith("");
  });

  it("threads the effective composer binding through the complete image stash operation", async () => {
    const composerMachineBinding: OpenProjectBinding = {
      kind: "remote" as const,
      key: "remote:source-machine:source-project",
      targetId: "source-machine",
      runtimeName: "Source Mac",
      projectId: "source-project",
      rootPath: "/remote/source-project",
      displayName: "Source project",
    };
    const sourceAttachment = {
      path: "/remote/source-project/design.png",
      type: "image" as const,
    };
    const storedAttachment = {
      path: "/bound-project/.ade/attachments/design.png",
      type: "image" as const,
    };
    const getImageDataUrl = vi.fn().mockResolvedValue({
      dataUrl: "data:image/png;base64,cHJldmlldw==",
    });
    const saveTempAttachment = vi.fn().mockResolvedValue({
      path: storedAttachment.path,
    });
    const createDraft = vi.fn().mockResolvedValue({
      id: "stash-image",
      text: "Need a steer message",
      provider: "codex",
      modelId: "openai/gpt-5.4",
      attachments: [storedAttachment],
      createdAt: "2026-07-28T12:00:00.000Z",
    });
    (window as any).ade = {
      agentChat: {
        drafts: {
          list: vi.fn().mockResolvedValue([]),
          create: createDraft,
          delete: vi.fn().mockResolvedValue(true),
        },
        getImageDataUrl,
        saveTempAttachment,
      },
    };

    renderComposer({
      attachments: [sourceAttachment],
      composerMachineBinding,
    });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    await waitFor(() => expect(getImageDataUrl).toHaveBeenCalledWith(
      sourceAttachment.path,
      composerMachineBinding,
    ));
    await waitFor(() => expect(createDraft).toHaveBeenCalledWith({
      text: "Need a steer message",
      provider: "codex",
      modelId: "openai/gpt-5.4",
      attachments: [storedAttachment],
    }, composerMachineBinding));
    expect(getImageDataUrl.mock.calls).toContainEqual([
      sourceAttachment.path,
      composerMachineBinding,
    ]);
    expect(saveTempAttachment.mock.calls).toEqual([[
      {
        data: "cHJldmlldw==",
        filename: "design.png",
      },
      composerMachineBinding,
    ]]);
  });

  it("moves a queued steer message back to the composer for editing", () => {
    const onEditSteer = vi.fn();
    const attachments = [{ path: "docs/queued.md", type: "file" as const }];
    renderComposer({
      pendingSteers: [{
        steerId: "steer-1",
        text: "Queued one",
        attachments,
        contextAttachments: [],
      }],
      onEditSteer,
    });

    fireEvent.click(screen.getByRole("button", { name: "Edit queued message" }));

    expect(onEditSteer).toHaveBeenCalledWith("steer-1", "Queued one", attachments, []);
    expect(screen.queryByDisplayValue("Queued one")).toBeNull();
  });

  it("removes a queued steer message", () => {
    const onCancelSteer = vi.fn();
    renderComposer({
      pendingSteers: [{
        steerId: "steer-1",
        text: "Queued one",
        attachments: [],
        contextAttachments: [],
      }],
      onCancelSteer,
    });

    fireEvent.click(screen.getByRole("button", { name: "Remove queued message" }));

    expect(onCancelSteer).toHaveBeenCalledWith("steer-1");
  });

  it("says why a queue-only agent cannot take the staged message mid-turn", () => {
    renderComposer({
      // No shipped provider is queue-only any more; a provider the profile
      // does not know is (its steer row is "none").
      sessionProvider: "unknown-agent" as never,
      pendingSteers: [{
        steerId: "steer-1",
        text: "Queued one",
        attachments: [],
        contextAttachments: [],
      }],
      onCancelSteer: vi.fn(),
    });

    // A queue-only provider has no force-send and no interrupt-and-send, so
    // the strip has to name the limit rather than just omit the buttons.
    expect(screen.getByText(/cannot take a message mid-turn/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send during turn" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Interrupt/ })).toBeNull();
    // "Hover to …" is simply wrong on a touch pointer.
    expect(screen.queryByText(/Hover to/)).toBeNull();
  });

  it("does not claim Codex is queue-only — it takes a turn/steer into the live turn", () => {
    renderComposer({
      sessionProvider: "codex",
      pendingSteers: [{
        steerId: "steer-1",
        text: "Queued one",
        attachments: [],
        contextAttachments: [],
      }],
      onCancelSteer: vi.fn(),
    });

    expect(screen.queryByText(/cannot take a message mid-turn/)).toBeNull();
    // Codex has inline and no interrupt, so the strip must never offer one.
    expect(screen.queryByRole("button", { name: /^Interrupt/ })).toBeNull();
  });

  it("does not claim Claude is queue-only when its dispatch handlers are merely unwired", () => {
    renderComposer({
      ...CLAUDE_STEER_OVERRIDES,
      pendingSteers: [{
        steerId: "steer-1",
        text: "Queued one",
        attachments: [],
        contextAttachments: [],
      }],
      onCancelSteer: vi.fn(),
    });

    expect(screen.queryByText(/cannot take a message mid-turn/)).toBeNull();
  });

  const CLAUDE_STEER_OVERRIDES = {
    sessionProvider: "claude" as const,
    modelId: "anthropic/claude-sonnet-5",
    availableModelIds: ["anthropic/claude-sonnet-5"],
  };

  it("primary send folds the draft into the running Claude turn", () => {
    const onSendSteerNow = vi.fn();
    renderComposer({
      ...CLAUDE_STEER_OVERRIDES,
      onSendSteerNow,
      onSendSteerInterrupt: vi.fn(),
    });

    fireEvent.click(screen.getByRole("button", { name: "Send during turn" }));

    expect(onSendSteerNow).toHaveBeenCalledTimes(1);
  });

  it("split-button menu selects what the primary send action will do", () => {
    const onSubmit = vi.fn();
    const onSendSteerNow = vi.fn();
    const onSendSteerInterrupt = vi.fn();
    const view = renderComposer({
      ...CLAUDE_STEER_OVERRIDES,
      onSubmit,
      onSendSteerNow,
      onSendSteerInterrupt,
    });

    fireEvent.click(screen.getByRole("button", { name: "More send options" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Send after turn/ }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onSendSteerInterrupt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Send after turn" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "More send options" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Interrupt & send/ }));
    expect(onSendSteerInterrupt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Interrupt & send" }));
    expect(onSendSteerInterrupt).toHaveBeenCalledTimes(1);

    view.rerender(<AgentChatComposer {...buildComposerProps({
      ...CLAUDE_STEER_OVERRIDES,
      onSubmit,
      onSendSteerNow,
      onSendSteerInterrupt: undefined,
    })} />);
    expect(screen.getByRole("button", { name: "Send during turn" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "More send options" }));
    expect(screen.queryByRole("menuitemradio", { name: /Interrupt & send/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send during turn" }));
    expect(onSendSteerNow).toHaveBeenCalledTimes(1);
  });

  it("shows Claude's send timing choices", () => {
    renderComposer({
      ...CLAUDE_STEER_OVERRIDES,
      onSendSteerNow: vi.fn(),
      onSendSteerInterrupt: vi.fn(),
    });

    fireEvent.click(screen.getByRole("button", { name: "More send options" }));

    const menu = screen.getByRole("menu", { name: "Send options" });
    expect(menu.textContent).toContain("After the current tool step.");
    expect(menu.textContent).toContain("When this turn finishes.");
    expect(menu.textContent).toContain("Redirect Claude now.");
  });

  const CURSOR_STEER_OVERRIDES = {
    sessionProvider: "cursor" as const,
    modelId: "cursor/composer-2",
    availableModelIds: ["cursor/composer-2"],
  };

  it("offers Cursor all three modes, with send-during-turn selected by default", () => {
    const onSendSteerNow = vi.fn();
    const onSendSteerInterrupt = vi.fn();
    renderComposer({
      ...CURSOR_STEER_OVERRIDES,
      onSendSteerNow,
      onSendSteerInterrupt,
    });

    // Inline is first in the table, so it is the default and the primary button.
    fireEvent.click(screen.getByRole("button", { name: "Send during turn" }));
    expect(onSendSteerNow).toHaveBeenCalledTimes(1);
    expect(onSendSteerInterrupt).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "More send options" }));
    const options = screen.getAllByRole("menuitemradio").map((item) => item.textContent ?? "");
    expect(options).toHaveLength(3);
    expect(options[0]).toContain("Send during turn");
    expect(options[1]).toContain("Send after turn");
    expect(options[2]).toContain("Interrupt & continue");
    // Cursor keeps its own interrupt wording: it stops the run and resends on
    // the same thread, which is not what Claude's interrupt does.
    expect(screen.getByRole("menu", { name: "Send options" }).textContent)
      .toContain("Stop and redirect Cursor now.");
  });

  it("drops Cursor to queue when the inline handler is absent, as on a cloud run", () => {
    // A cloud Cursor run refuses every steer, so the pane withholds the inline
    // handler there. The composer must not offer a button whose dispatch would
    // always degrade to a queued message.
    const onSendSteerInterrupt = vi.fn();
    renderComposer({
      ...CURSOR_STEER_OVERRIDES,
      onSendSteerNow: undefined,
      onSendSteerInterrupt,
    });

    expect(screen.queryByRole("button", { name: "Send during turn" })).toBeNull();
    // The landing matters, not just the absence: the fallback must reach queue,
    // never interrupt, or a downgrade would cancel the running agent.
    const primary = screen.getByRole("button", { name: "Send after turn" });
    expect(primary).toBeTruthy();
    fireEvent.click(primary);
    expect(onSendSteerInterrupt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "More send options" }));
    expect(screen.queryByRole("menuitemradio", { name: /Send during turn/ })).toBeNull();
  });

  it("falls back to queueing when the picked model's provider offers a mode the live session cannot dispatch", () => {
    // A Cursor session with a Claude model picked mid-turn: the composer's
    // capability follows the *picked* provider (Claude, whose default is
    // "send during turn") while the wired handlers follow the *session*
    // (Cursor, whose inline handler is unwired here). The draft must still go
    // somewhere — it queues rather than silently disappearing.
    const onSubmit = vi.fn();
    const onSendSteerInterrupt = vi.fn();
    renderComposer({
      ...CLAUDE_STEER_OVERRIDES,
      onSubmit,
      onSendSteerNow: undefined,
      onSendSteerInterrupt,
    });

    // No dead "Send during turn" affordance: the mode downgraded to queue.
    expect(screen.queryByRole("button", { name: "Send during turn" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send after turn" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSendSteerInterrupt).not.toHaveBeenCalled();

    // Enter takes the same route.
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(2);

    // And the menu never offers the mode that has nowhere to go.
    fireEvent.click(screen.getByRole("button", { name: "More send options" }));
    expect(screen.queryByRole("menuitemradio", { name: /Send during turn/ })).toBeNull();
  });

  it("keeps all three delivery modes on Claude", () => {
    renderComposer({
      ...CLAUDE_STEER_OVERRIDES,
      onSendSteerNow: vi.fn(),
      onSendSteerInterrupt: vi.fn(),
    });

    expect(screen.getByRole("button", { name: "Send during turn" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "More send options" }));
    const options = screen.getAllByRole("menuitemradio").map((item) => item.textContent ?? "");
    expect(options).toHaveLength(3);
    expect(options[0]).toContain("Send during turn");
    expect(options[2]).toContain("Interrupt & send");
  });

  it("keeps a normal chat's delivery menu unchanged", () => {
    // Regression guard for the CTO-only queue removal: every non-identity
    // surface must keep the exact options it has today. Codex is the default
    // provider in `buildComposerProps` and carries inline + queue.
    renderComposer({
      onSendSteerNow: vi.fn(),
    });

    expect(screen.getByRole("button", { name: "Send during turn" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "More send options" }));
    const options = screen.getAllByRole("menuitemradio").map((item) => item.textContent ?? "");
    expect(options).toHaveLength(2);
    expect(options[0]).toContain("Send during turn");
    expect(options[1]).toContain("Send after turn");
  });

  describe("CTO identity session", () => {
    // The host rewrites a queued delivery on the identity session into the
    // provider's first non-queue mode, so offering "queue" would be a lie.
    const CTO_SURFACE = { surfaceProfile: "persistent_identity" as const };

    it("offers Claude only the live-redirect modes", () => {
      renderComposer({
        ...CTO_SURFACE,
        ...CLAUDE_STEER_OVERRIDES,
        onSendSteerNow: vi.fn(),
        onSendSteerInterrupt: vi.fn(),
      });

      fireEvent.click(screen.getByRole("button", { name: "More send options" }));
      const options = screen.getAllByRole("menuitemradio").map((item) => item.textContent ?? "");
      expect(options).toHaveLength(2);
      expect(options[0]).toContain("Send during turn");
      expect(options[1]).toContain("Interrupt & send");
      expect(screen.queryByRole("menuitemradio", { name: /Send after turn/ })).toBeNull();
      expect(screen.queryByRole("button", { name: "Send after turn" })).toBeNull();
    });

    it("offers Codex only send-during-turn", () => {
      const onSendSteerNow = vi.fn();
      renderComposer({
        ...CTO_SURFACE,
        // Codex has inline but no interrupt, so the host wires only inline.
        onSendSteerNow,
        onSendSteerInterrupt: undefined,
      });

      fireEvent.click(screen.getByRole("button", { name: "More send options" }));
      const options = screen.getAllByRole("menuitemradio").map((item) => item.textContent ?? "");
      expect(options).toHaveLength(1);
      expect(options[0]).toContain("Send during turn");
      expect(screen.queryByRole("menuitemradio", { name: /Send after turn/ })).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Send during turn" }));
      expect(onSendSteerNow).toHaveBeenCalledTimes(1);
    });

    it("offers Cursor only interrupt-and-continue", () => {
      const onSendSteerInterrupt = vi.fn();
      renderComposer({
        ...CTO_SURFACE,
        ...CURSOR_STEER_OVERRIDES,
        onSendSteerNow: undefined,
        onSendSteerInterrupt,
      });

      fireEvent.click(screen.getByRole("button", { name: "More send options" }));
      const options = screen.getAllByRole("menuitemradio").map((item) => item.textContent ?? "");
      expect(options).toHaveLength(1);
      expect(options[0]).toContain("Interrupt & continue");
      expect(screen.queryByRole("menuitemradio", { name: /Send after turn/ })).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Interrupt & continue" }));
      expect(onSendSteerInterrupt).toHaveBeenCalledTimes(1);
    });

    it("keeps the primary send inside the offered modes when a mode is unwired", () => {
      // Claude picked while the live session cannot dispatch inline: the
      // primary button must fall to interrupt, never to a queue the menu does
      // not list.
      const onSendSteerInterrupt = vi.fn();
      renderComposer({
        ...CTO_SURFACE,
        ...CLAUDE_STEER_OVERRIDES,
        onSendSteerNow: undefined,
        onSendSteerInterrupt,
      });

      expect(screen.queryByRole("button", { name: "Send after turn" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Interrupt & send" }));
      expect(onSendSteerInterrupt).toHaveBeenCalledTimes(1);
    });
  });

  it("disables the active-turn send actions when the draft is whitespace-only", () => {
    const onSendSteerNow = vi.fn();
    renderComposer({
      ...CLAUDE_STEER_OVERRIDES,
      draft: "   ",
      onSendSteerNow,
      onSendSteerInterrupt: vi.fn(),
    });

    const sendNow = screen.getByRole("button", { name: "Send during turn" }) as HTMLButtonElement;
    expect(sendNow.disabled).toBe(true);
    expect((screen.getByRole("button", { name: "More send options" }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(sendNow);
    expect(onSendSteerNow).not.toHaveBeenCalled();
  });

  it("routes Enter to the selected active-turn send mode", () => {
    const onSendSteerNow = vi.fn();
    const onSubmit = vi.fn();
    renderComposer({
      ...CLAUDE_STEER_OVERRIDES,
      onSendSteerNow,
      onSendSteerInterrupt: vi.fn(),
      onSubmit,
    });

    fireEvent.click(screen.getByRole("button", { name: "More send options" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Send after turn/ }));
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSendSteerNow).not.toHaveBeenCalled();
  });

  it("offers the prompt suggestion: Tab fills it in, Esc dismisses it, an active turn hides it", () => {
    const onDraftChange = vi.fn();
    const onDismissPromptSuggestion = vi.fn();
    const props = {
      turnActive: false,
      draft: "",
      promptSuggestion: "Audit the Work tab",
      onDraftChange,
      onDismissPromptSuggestion,
    };
    const { rerender } = renderComposer(props);

    expect(screen.getByText("Audit the Work tab")).toBeTruthy();
    const textbox = screen.getByRole("textbox");
    fireEvent.keyDown(textbox, { key: "Tab" });
    expect(onDraftChange).toHaveBeenCalledWith("Audit the Work tab");

    fireEvent.keyDown(textbox, { key: "Escape" });
    expect(onDismissPromptSuggestion).toHaveBeenCalledTimes(1);

    onDraftChange.mockClear();
    rerender(<AgentChatComposer {...buildComposerProps({ ...props, turnActive: true })} />);
    expect(screen.queryByText("Audit the Work tab")).toBeNull();
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Tab" });
    expect(onDraftChange).not.toHaveBeenCalled();
  });

  it("selects a slash command from the command picker", async () => {
    const onDraftChange = vi.fn();
    renderComposer({
      turnActive: false,
      draft: "",
      onDraftChange,
      sdkSlashCommands: [{
        name: "status",
        description: "Summarize current state",
        source: "sdk",
      }],
    });

    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "/", selectionStart: 1 },
    });
    const statusCommand = await screen.findByText("/status");
    fireEvent.click(statusCommand);

    expect(onDraftChange).toHaveBeenCalledWith("/status ");
  });

  it("shows slash commands when typing a leading slash", async () => {
    renderComposer({
      turnActive: false,
      draft: "",
      sdkSlashCommands: [{
        name: "status",
        description: "Summarize current state",
        source: "sdk",
      }],
    });

    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "/st", selectionStart: 3 },
    });

    expect(await screen.findByText("/status")).toBeTruthy();
  });

  it("shows a slash command hint for a bare slash before commands are available", async () => {
    const { container } = renderComposer({
      turnActive: false,
      draft: "",
      sdkSlashCommands: [],
    });

    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "/", selectionStart: 1 },
    });

    const hint = await screen.findByText("Type to search commands");
    const composerShell = container.querySelector("[data-chat-composer-mode]");
    expect(document.body.contains(hint)).toBe(true);
    expect(composerShell?.contains(hint)).toBe(false);
  });

  it("shows file matches when typing an at-command", async () => {
    const onSearchAttachments = vi.fn().mockResolvedValue([{ path: "src/App.tsx", type: "file" }]);

    renderComposer({
      turnActive: false,
      draft: "",
      sessionId: "session-1",
      onSearchAttachments,
    });

    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "@src", selectionStart: 4 },
    });

    await waitFor(() => {
      expect(onSearchAttachments).toHaveBeenCalledWith("src");
    });
    expect(await screen.findByText("App.tsx")).toBeTruthy();
  });

  it("keeps an exact file match available after trailing prose", async () => {
    const onSearchAttachments = vi.fn().mockResolvedValue([{ path: "src/foo.ts", type: "file" }]);

    renderComposer({
      turnActive: false,
      draft: "",
      sessionId: "session-1",
      onSearchAttachments,
    });

    const draft = "ask @src/foo.ts about this";
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: draft, selectionStart: draft.length },
    });

    await waitFor(() => expect(onSearchAttachments).toHaveBeenCalledWith("src/foo.ts"));
    expect(await screen.findByText("foo.ts")).toBeTruthy();
  });

  it("does not reopen the file menu after a confirmed token and trailing prose", () => {
    const onSearchAttachments = vi.fn().mockResolvedValue([{ path: "src/foo.ts", type: "file" }]);

    renderComposer({
      turnActive: false,
      draft: "",
      sessionId: "session-1",
      attachments: [{ path: "src/foo.ts", type: "file" }],
      onSearchAttachments,
    });

    const draft = "ask @src/foo.ts about this";
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: draft, selectionStart: draft.length },
    });

    expect(screen.queryByPlaceholderText("Search files...")).toBeNull();
    expect(onSearchAttachments).not.toHaveBeenCalled();
  });

  it("closes the at menu when the query stops matching and keeps typing from reopening it", async () => {
    const onSearchAttachments = vi.fn().mockResolvedValue([]);
    const props = buildComposerProps({
      turnActive: false,
      draft: "",
      sessionId: "session-1",
      onSearchAttachments,
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    const textbox = screen.getByRole("textbox");

    fireEvent.change(textbox, { target: { value: "@cursor", selectionStart: 7 } });
    view.rerender(<AgentChatComposer {...props} draft="@cursor" />);

    await waitFor(() => expect(onSearchAttachments).toHaveBeenCalledWith("cursor"));
    await waitFor(() => expect(screen.queryByPlaceholderText("Search files...")).toBeNull());

    // The rest of the sentence extends a query that already matched nothing, so
    // the menu must stay gone instead of parking over the composer.
    const draft = "@cursor was the runtime we used";
    fireEvent.change(textbox, { target: { value: draft, selectionStart: draft.length } });
    view.rerender(<AgentChatComposer {...props} draft={draft} />);

    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)); });
    expect(screen.queryByPlaceholderText("Search files...")).toBeNull();
  });

  it("keeps the at menu closed after Escape until a new trigger is typed", async () => {
    const onSearchAttachments = vi.fn().mockResolvedValue([{ path: "src/App.tsx", type: "file" }]);
    const props = buildComposerProps({
      turnActive: false,
      draft: "",
      sessionId: "session-1",
      onSearchAttachments,
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    const textbox = screen.getByRole("textbox");

    fireEvent.change(textbox, { target: { value: "@src", selectionStart: 4 } });
    view.rerender(<AgentChatComposer {...props} draft="@src" />);
    expect(await screen.findByText("App.tsx")).toBeTruthy();

    fireEvent.keyDown(textbox, { key: "Escape" });
    await waitFor(() => expect(screen.queryByPlaceholderText("Search files...")).toBeNull());

    fireEvent.change(textbox, { target: { value: "@src/A", selectionStart: 6 } });
    view.rerender(<AgentChatComposer {...props} draft="@src/A" />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)); });
    expect(screen.queryByPlaceholderText("Search files...")).toBeNull();

    // A brand new @ elsewhere in the draft is a new search, so it opens again.
    const draft = "@src/A and @src";
    fireEvent.change(textbox, { target: { value: draft, selectionStart: draft.length } });
    view.rerender(<AgentChatComposer {...props} draft={draft} />);
    expect(await screen.findByText("App.tsx")).toBeTruthy();
  });

  it("keeps trailing prose when selecting a shorthand file match", async () => {
    const onSearchAttachments = vi.fn().mockResolvedValue([{ path: "src/foo.ts", type: "file" }]);
    const props = buildComposerProps({
      turnActive: false,
      draft: "",
      sessionId: "session-1",
      onSearchAttachments,
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    const draft = "ask @foo.ts about this";

    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: draft, selectionStart: draft.length },
    });
    view.rerender(<AgentChatComposer {...props} draft={draft} />);

    await waitFor(() => expect(onSearchAttachments).toHaveBeenCalledWith("foo.ts"));
    fireEvent.click(await screen.findByText("foo.ts"));

    expect(props.onDraftChange).toHaveBeenLastCalledWith("ask @src/foo.ts about this");
  });

  it("keeps an extensionless spaced file path intact before trailing prose", async () => {
    const onSearchAttachments = vi.fn().mockResolvedValue([{ path: "src/my folder", type: "file" }]);

    renderComposer({
      turnActive: false,
      draft: "",
      sessionId: "session-1",
      onSearchAttachments,
    });

    const draft = "ask @src/my folder about this";
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: draft, selectionStart: draft.length },
    });

    await waitFor(() => expect(onSearchAttachments).toHaveBeenCalledWith("src/my folder about this"));
    expect(await screen.findByText("my folder")).toBeTruthy();
  });

  it("preserves trailing prose when selecting an extensionless path prefix", async () => {
    const onSearchAttachments = vi.fn().mockResolvedValue([{ path: "src/my folder", type: "file" }]);
    const props = buildComposerProps({
      turnActive: false,
      draft: "",
      sessionId: "session-1",
      onSearchAttachments,
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    const draft = "ask @src/my review this";

    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: draft, selectionStart: draft.length },
    });
    view.rerender(<AgentChatComposer {...props} draft={draft} />);

    await waitFor(() => expect(onSearchAttachments).toHaveBeenCalledWith("src/my review this"));
    fireEvent.click(await screen.findByText("my folder"));

    expect(props.onDraftChange).toHaveBeenLastCalledWith("ask @src/my folder review this");
  });

  it("keeps spaced chat mentions searchable and displays the chat title in the chip", async () => {
    const onSearchMentions = vi.fn().mockResolvedValue([{
      kind: "chat" as const,
      id: "chat-1",
      title: "a b c",
      subtitle: "Primary · codex",
    }]);
    const props = buildComposerProps({
      turnActive: false,
      draft: "",
      onSearchMentions,
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    const textbox = screen.getByRole("textbox");

    fireEvent.change(textbox, {
      target: { value: "@a b c", selectionStart: 6 },
    });
    view.rerender(<AgentChatComposer {...props} draft="@a b c" />);

    await waitFor(() => expect(onSearchMentions).toHaveBeenCalledWith("a b c"));
    fireEvent.click(await waitFor(() => {
      const row = document.querySelector<HTMLElement>("[data-menu-index='0']");
      expect(row?.textContent).toContain("a b c");
      return row!;
    }));

    expect(props.onDraftChange).toHaveBeenLastCalledWith("@chat:chat-1 ");
    view.rerender(<AgentChatComposer {...props} draft="@chat:chat-1 " mentionLabels={{ "@chat:chat-1": "a b c" }} />);

    const chip = await waitFor(() => {
      const node = view.container.querySelector<HTMLElement>("[data-composer-chip='mention']");
      expect(node?.querySelector("[data-composer-chip-label]")?.textContent).toBe("a b c");
      return node!;
    });
    expect(chip.dataset.composerChipKind).toBe("chat");
    expect(chip.querySelector("[data-composer-chip-icon]")).not.toBeNull();
  });

  it("restores persisted mention titles after a composer remount", () => {
    const props = buildComposerProps({
      turnActive: false,
      draft: "@chat:chat-1 ",
      mentionLabels: { "@chat:chat-1": "a b c" },
    });
    const first = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    expect(first.container.querySelector("[data-composer-chip-label]")?.textContent).toBe("a b c");

    first.unmount();
    const second = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    expect(second.container.querySelector("[data-composer-chip-label]")?.textContent).toBe("a b c");
  });

  it("restores persisted mention titles after a rich composer remount", () => {
    const iosContext = {
      kind: "ios_element" as const,
      id: "ios-1",
      componentId: "PrimaryButton",
      sourceFile: null,
      sourceLine: null,
      frame: null,
      metadata: { label: "Primary" },
      selectedAt: "2026-05-07T00:00:00.000Z",
    };
    const props = buildComposerProps({
      turnActive: false,
      draft: "@chat:chat-1 ",
      mentionLabels: { "@chat:chat-1": "a b c" },
      iosElementContextItems: [iosContext],
    });
    const first = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    expect(first.container.querySelector("[data-composer-chip='mention']")?.querySelector("[data-composer-chip-label]")?.textContent).toBe("a b c");

    first.unmount();
    const second = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    expect(second.container.querySelector("[data-composer-chip='mention']")?.querySelector("[data-composer-chip-label]")?.textContent).toBe("a b c");
  });

  it("falls back to the canonical mention token when a persisted rich mention label is cleared", () => {
    const props = buildComposerProps({
      turnActive: false,
      draft: "@chat:chat-1 ",
      mentionLabels: { "@chat:chat-1": "a b c" },
      iosElementContextItems: [makeIosContextItem("ios-1")],
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    const chip = () => view.container.querySelector<HTMLElement>("[data-composer-chip='mention']");

    expect(chip()?.querySelector("[data-composer-chip-label]")?.textContent).toBe("a b c");
    view.rerender(<AgentChatComposer {...props} mentionLabels={{}} />);

    expect(chip()?.querySelector("[data-composer-chip-label]")?.textContent).toBe("@chat:chat-1");
    expect(chip()?.title).toBe("@chat:chat-1");
  });

  it("does not consume prose after a matching spaced chat mention", async () => {
    const onSearchMentions = vi.fn().mockResolvedValue([{
      kind: "chat" as const,
      id: "chat-1",
      title: "a b c",
    }]);
    const props = buildComposerProps({
      turnActive: false,
      draft: "",
      onSearchMentions,
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    const textbox = screen.getByRole("textbox");
    const draft = "ask @a b c about this";

    fireEvent.change(textbox, {
      target: { value: draft, selectionStart: draft.length },
    });
    view.rerender(<AgentChatComposer {...props} draft={draft} />);

    fireEvent.click(await waitFor(() => {
      const row = document.querySelector<HTMLElement>("[data-menu-index='0']");
      expect(row?.textContent).toContain("a b c");
      return row!;
    }));

    expect(props.onDraftChange).toHaveBeenLastCalledWith("ask @chat:chat-1 about this");
  });

  it("uses lane attachment search for at-command suggestions before a session exists", async () => {
    const onSearchAttachments = vi.fn().mockResolvedValue([{ path: "docs/README.md", type: "file" }]);

    renderComposer({
      turnActive: false,
      draft: "",
      sessionId: null,
      onSearchAttachments,
    });

    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "@read", selectionStart: 5 },
    });

    await waitFor(() => {
      expect(onSearchAttachments).toHaveBeenCalledWith("read");
    });
    expect(screen.queryByText("File search unavailable for this session")).toBeNull();
    expect(await screen.findByText("README.md")).toBeTruthy();
  });

  it("does not reuse cached at-command suggestions when attachment search changes", async () => {
    const laneSearch = vi.fn().mockResolvedValue([{ path: "lane-a/AOnly.tsx", type: "file" }]);
    const sessionSearch = vi.fn().mockResolvedValue([{ path: "lane-b/BOnly.tsx", type: "file" }]);
    const props = buildComposerProps({
      turnActive: false,
      draft: "",
      sessionId: null,
      onSearchAttachments: laneSearch,
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });

    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "@src", selectionStart: 4 },
    });

    expect(await screen.findByText("AOnly.tsx")).toBeTruthy();

    view.rerender(
      <AgentChatComposer
        {...props}
        draft="@src"
        sessionId="session-1"
        onSearchAttachments={sessionSearch}
      />,
    );

    expect(screen.queryByText("AOnly.tsx")).toBeNull();
    await waitFor(() => {
      expect(sessionSearch).toHaveBeenCalledWith("src");
    });
    expect(await screen.findByText("BOnly.tsx")).toBeTruthy();
  });

  it("opens the slash menu mid-sentence and splices only the trigger span", async () => {
    const props = buildComposerProps({
      turnActive: false,
      draft: "",
      sdkSlashCommands: [{
        name: "status",
        description: "Summarize current state",
        source: "sdk",
      }],
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });

    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "fix bug then run /st", selectionStart: 20 },
    });
    view.rerender(<AgentChatComposer {...props} draft="fix bug then run /st" />);

    fireEvent.click(await screen.findByText("/status"));

    expect(props.onDraftChange).toHaveBeenLastCalledWith("fix bug then run /status ");
  });

  it("falls through to send when Enter hits an unmatched mid-sentence slash token", async () => {
    const props = buildComposerProps({
      turnActive: false,
      draft: "",
      sdkSlashCommands: [{
        name: "status",
        description: "Summarize current state",
        source: "sdk",
      }],
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });

    const textbox = screen.getByRole("textbox");
    fireEvent.change(textbox, { target: { value: "check /tmp", selectionStart: 10 } });
    view.rerender(<AgentChatComposer {...props} draft="check /tmp" />);
    expect(await screen.findByText('No commands match "tmp"')).toBeTruthy();

    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });

    expect(props.onSubmit).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.queryByText('No commands match "tmp"')).toBeNull();
    });
  });

  it("replaces a mid-sentence @query with the selected file and attaches it", async () => {
    const onSearchAttachments = vi.fn().mockResolvedValue([{ path: "src/App.tsx", type: "file" }]);
    const props = buildComposerProps({
      turnActive: false,
      draft: "",
      sessionId: "session-1",
      onSearchAttachments,
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });

    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "fix the parser in @src", selectionStart: 22 },
    });
    view.rerender(<AgentChatComposer {...props} draft="fix the parser in @src" />);

    fireEvent.click(await screen.findByText("App.tsx"));

    expect(props.onDraftChange).toHaveBeenLastCalledWith("fix the parser in @src/App.tsx ");
    expect(props.onAddAttachment).toHaveBeenCalledWith({ path: "src/App.tsx", type: "file" });
  });

  it("dismisses an attachment error from the composer preview row", async () => {
    const view = renderComposer({
      turnActive: false,
      draft: "",
    });
    const uploadInput = view.container.querySelector('input[type="file"]') as HTMLInputElement | null;
    expect(uploadInput).toBeTruthy();

    const oversized = new File(["too large"], "oversized.txt", { type: "text/plain" });
    Object.defineProperty(oversized, "size", {
      value: LEGACY_MAX_CHAT_ATTACHMENT_BYTES + 1024 * 1024,
    });
    fireEvent.change(uploadInput!, { target: { files: [oversized] } });

    const capMessage = new RegExp(
      `Maximum allowed size is ${formatAttachmentSize(LEGACY_MAX_CHAT_ATTACHMENT_BYTES)}`,
    );
    expect(await screen.findByText(capMessage)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Dismiss error"));

    await waitFor(() => {
      expect(screen.queryByText(capMessage)).toBeNull();
    });
  });

  it("copies Electron file-path uploads into the composer runtime", async () => {
    const composerMachineBinding: OpenProjectBinding = {
      kind: "remote",
      key: "remote:studio:ade",
      targetId: "studio",
      runtimeName: "Mac Studio",
      projectId: "ade",
      rootPath: "/Users/admin/Projects/ADE",
      displayName: "ADE",
    };
    const saveTempAttachment = vi.fn().mockResolvedValue({
      path: "/Users/admin/Projects/ADE/.ade/attachments/spec.txt",
    });
    (window as any).ade = {
      agentChat: { saveTempAttachment },
    };
    const props = renderComposer({
      turnActive: false,
      draft: "",
      composerMachineBinding,
    });
    const uploadInput = props.container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["remote-safe"], "spec.txt", { type: "text/plain" }) as File & { path?: string };
    Object.defineProperty(file, "path", {
      configurable: true,
      value: "/Users/arul/Desktop/spec.txt",
    });
    Object.defineProperty(file, "arrayBuffer", {
      configurable: true,
      value: vi.fn(async () => new TextEncoder().encode("remote-safe").buffer),
    });

    fireEvent.change(uploadInput, { target: { files: [file] } });

    await waitFor(() => expect(saveTempAttachment).toHaveBeenCalledWith({
      data: "cmVtb3RlLXNhZmU=",
      filename: "spec.txt",
    }, composerMachineBinding));
    expect(props.onAddAttachment).toHaveBeenCalledWith({
      path: "/Users/admin/Projects/ADE/.ade/attachments/spec.txt",
      type: "file",
    });
    expect(props.onAddAttachment).not.toHaveBeenCalledWith({
      path: "/Users/arul/Desktop/spec.txt",
      type: "file",
    });
  });

  it("moves from the prompt to image attachments and removes them from the keyboard", () => {
    const props = renderComposer({
      turnActive: false,
      draft: "",
      attachments: [{ path: "/tmp/pasted-image.png", type: "image" }],
    });

    const textbox = screen.getByRole("textbox") as HTMLTextAreaElement;
    textbox.focus();
    textbox.setSelectionRange(0, 0);

    fireEvent.keyDown(textbox, { key: "ArrowUp" });

    const imageButton = screen.getByRole("button", { name: "Open pasted-image.png" });
    expect(document.activeElement).toBe(imageButton);

    fireEvent.keyDown(imageButton, { key: "ArrowDown" });
    expect(document.activeElement).toBe(textbox);

    textbox.focus();
    textbox.setSelectionRange(0, 0);
    fireEvent.keyDown(textbox, { key: "ArrowUp" });
    fireEvent.keyDown(imageButton, { key: "Delete" });

    expect(props.onRemoveAttachment).toHaveBeenCalledWith("/tmp/pasted-image.png");
    expect(document.activeElement).toBe(textbox);
  });

  it("cycles the selected chat's prompt history and restores the draft", () => {
    const onDraftChange = vi.fn();
    const onPromptHistoryNavigate = vi.fn();
    const promptHistory = [
      { text: "First prompt", eventKey: "prompt-1" },
      { text: "Second prompt", eventKey: "prompt-2" },
    ] as const;
    const props = buildComposerProps({
      draft: "unfinished draft",
      onDraftChange,
      onPromptHistoryNavigate,
      promptHistory,
      turnActive: false,
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    const textbox = screen.getByRole("textbox") as HTMLTextAreaElement;

    textbox.focus();
    textbox.setSelectionRange(0, 0);
    fireEvent.keyDown(textbox, { key: "ArrowUp" });
    expect(onDraftChange).toHaveBeenLastCalledWith("Second prompt");
    expect(onPromptHistoryNavigate).toHaveBeenLastCalledWith(promptHistory[1]);

    view.rerender(<AgentChatComposer {...props} draft="Second prompt" />);
    textbox.setSelectionRange(textbox.value.length, textbox.value.length);
    fireEvent.keyDown(textbox, { key: "ArrowUp" });
    expect(onDraftChange).toHaveBeenLastCalledWith("First prompt");
    expect(onPromptHistoryNavigate).toHaveBeenLastCalledWith(promptHistory[0]);

    view.rerender(<AgentChatComposer {...props} draft="First prompt" />);
    textbox.setSelectionRange(textbox.value.length, textbox.value.length);
    fireEvent.keyDown(textbox, { key: "ArrowDown" });
    expect(onDraftChange).toHaveBeenLastCalledWith("Second prompt");

    view.rerender(<AgentChatComposer {...props} draft="Second prompt" />);
    textbox.setSelectionRange(textbox.value.length, textbox.value.length);
    fireEvent.keyDown(textbox, { key: "ArrowDown" });
    expect(onDraftChange).toHaveBeenLastCalledWith("unfinished draft");
    expect(onPromptHistoryNavigate).toHaveBeenLastCalledWith(null);
  });

  it("keeps the selected prompt anchored when older history is prepended", () => {
    const onDraftChange = vi.fn();
    const initialHistory = [
      { text: "Older prompt", eventKey: "prompt-1" },
      { text: "Latest prompt", eventKey: "prompt-2" },
    ] as const;
    const props = buildComposerProps({
      draft: "unfinished draft",
      onDraftChange,
      promptHistory: initialHistory,
      turnActive: false,
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    const textbox = screen.getByRole("textbox") as HTMLTextAreaElement;

    textbox.focus();
    textbox.setSelectionRange(0, 0);
    fireEvent.keyDown(textbox, { key: "ArrowUp" });
    expect(onDraftChange).toHaveBeenLastCalledWith("Latest prompt");

    view.rerender(
      <AgentChatComposer
        {...props}
        draft="Latest prompt"
        promptHistory={[
          { text: "Newly loaded oldest prompt", eventKey: "prompt-0" },
          ...initialHistory,
        ]}
      />,
    );
    textbox.setSelectionRange(textbox.value.length, textbox.value.length);
    fireEvent.keyDown(textbox, { key: "ArrowUp" });

    expect(onDraftChange).toHaveBeenLastCalledWith("Older prompt");
  });

  it("keeps caret motion when editing inside a recalled multiline prompt", () => {
    const onDraftChange = vi.fn();
    const promptHistory = [
      { text: "Older line one\nOlder line two", eventKey: "prompt-1" },
      { text: "Latest line one\nLatest line two", eventKey: "prompt-2" },
    ] as const;
    const props = buildComposerProps({
      draft: "",
      onDraftChange,
      promptHistory,
      turnActive: false,
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    const textbox = screen.getByRole("textbox") as HTMLTextAreaElement;

    textbox.focus();
    textbox.setSelectionRange(0, 0);
    fireEvent.keyDown(textbox, { key: "ArrowUp" });
    expect(onDraftChange).toHaveBeenLastCalledWith(promptHistory[1].text);

    view.rerender(<AgentChatComposer {...props} draft={promptHistory[1].text} />);
    const secondLine = textbox.value.indexOf("\n") + 3;
    textbox.setSelectionRange(secondLine, secondLine);
    fireEvent.keyDown(textbox, { key: "ArrowUp" });

    expect(onDraftChange).toHaveBeenCalledTimes(1);

    textbox.setSelectionRange(0, 0);
    fireEvent.keyDown(textbox, { key: "ArrowUp" });
    expect(onDraftChange).toHaveBeenLastCalledWith(promptHistory[0].text);
  });

  it("keeps native caret motion on a multiline new draft", () => {
    const onDraftChange = vi.fn();
    const props = buildComposerProps({
      draft: "line one\nline two",
      onDraftChange,
      promptHistory: [{ text: "Latest prompt", eventKey: "prompt-1" }],
      turnActive: false,
    });
    render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    const textbox = screen.getByRole("textbox") as HTMLTextAreaElement;

    textbox.focus();
    textbox.setSelectionRange(textbox.value.length, textbox.value.length);
    fireEvent.keyDown(textbox, { key: "ArrowUp" });

    expect(onDraftChange).not.toHaveBeenCalled();
  });

  it("reverses direction from the edge of a recalled multiline prompt", () => {
    const onDraftChange = vi.fn();
    const promptHistory = [
      { text: "Oldest line one\nOldest line two", eventKey: "prompt-1" },
      { text: "Middle line one\nMiddle line two", eventKey: "prompt-2" },
      { text: "Latest line one\nLatest line two", eventKey: "prompt-3" },
    ] as const;
    const props = buildComposerProps({
      draft: "unfinished draft",
      onDraftChange,
      promptHistory,
      turnActive: false,
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    const textbox = screen.getByRole("textbox") as HTMLTextAreaElement;

    textbox.focus();
    textbox.setSelectionRange(0, 0);
    fireEvent.keyDown(textbox, { key: "ArrowUp" });
    view.rerender(<AgentChatComposer {...props} draft={promptHistory[2].text} />);
    textbox.setSelectionRange(textbox.value.length, textbox.value.length);
    fireEvent.keyDown(textbox, { key: "ArrowUp" });
    view.rerender(<AgentChatComposer {...props} draft={promptHistory[1].text} />);
    textbox.setSelectionRange(textbox.value.length, textbox.value.length);
    fireEvent.keyDown(textbox, { key: "ArrowDown" });
    view.rerender(<AgentChatComposer {...props} draft={promptHistory[2].text} />);
    textbox.setSelectionRange(textbox.value.length, textbox.value.length);

    fireEvent.keyDown(textbox, { key: "ArrowUp" });
    expect(onDraftChange).toHaveBeenLastCalledWith(promptHistory[1].text);
  });

  it("continues through multiline history after a pause", () => {
    vi.useFakeTimers();
    try {
      const onDraftChange = vi.fn();
      const promptHistory = [
        { text: "Older line one\nOlder line two", eventKey: "prompt-1" },
        { text: "Latest line one\nLatest line two", eventKey: "prompt-2" },
      ] as const;
      const props = buildComposerProps({
        draft: "",
        onDraftChange,
        promptHistory,
        turnActive: false,
      });
      const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
      const textbox = screen.getByRole("textbox") as HTMLTextAreaElement;

      textbox.focus();
      textbox.setSelectionRange(0, 0);
      fireEvent.keyDown(textbox, { key: "ArrowUp" });
      view.rerender(<AgentChatComposer {...props} draft={promptHistory[1].text} />);
      textbox.setSelectionRange(textbox.value.length, textbox.value.length);
      act(() => vi.advanceTimersByTime(3_001));
      fireEvent.keyDown(textbox, { key: "ArrowUp" });

      expect(onDraftChange).toHaveBeenLastCalledWith(promptHistory[0].text);
    } finally {
      vi.useRealTimers();
    }
  });

  it("auto-stashes an unsent draft before selecting the latest prompt", async () => {
    const create = vi.fn().mockResolvedValue({
      id: "stash-auto-1",
      text: "unfinished draft",
      provider: "codex",
      modelId: "openai/gpt-5.4",
      createdAt: "2026-08-10T12:00:00.000Z",
    });
    installDraftsBridge({
      list: vi.fn().mockResolvedValue([]),
      create,
      delete: vi.fn().mockResolvedValue(true),
    });
    const onDraftChange = vi.fn();
    const props = buildComposerProps({
      draft: "unfinished draft",
      onDraftChange,
      promptHistory: [{ text: "Latest prompt", eventKey: "prompt-1" }],
      turnActive: false,
    });
    render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    const textbox = screen.getByRole("textbox") as HTMLTextAreaElement;

    textbox.focus();
    textbox.setSelectionRange(textbox.value.length, textbox.value.length);
    fireEvent.keyDown(textbox, { key: "ArrowUp" });

    await waitFor(() => expect(create).toHaveBeenCalledWith({
      text: "unfinished draft",
      provider: "codex",
      modelId: "openai/gpt-5.4",
    }, CHAT_BINDING));
    expect(onDraftChange).toHaveBeenCalledWith("Latest prompt");
  });

  it("consumes an auto-stash that finishes after history navigation is interrupted", async () => {
    let resolveCreate: ((entry: {
      id: string;
      text: string;
      provider: string;
      modelId: string;
      createdAt: string;
    }) => void) | undefined;
    const create = vi.fn().mockImplementation(() => new Promise((resolve) => {
      resolveCreate = resolve;
    }));
    const remove = vi.fn().mockResolvedValue(true);
    installDraftsBridge({
      list: vi.fn().mockResolvedValue([]),
      create,
      delete: remove,
    });
    const props = buildComposerProps({
      draft: "unfinished draft",
      promptHistory: [{ text: "Latest prompt", eventKey: "prompt-1" }],
      turnActive: false,
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    const textbox = screen.getByRole("textbox") as HTMLTextAreaElement;

    textbox.focus();
    textbox.setSelectionRange(textbox.value.length, textbox.value.length);
    fireEvent.keyDown(textbox, { key: "ArrowUp" });
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));

    view.rerender(<AgentChatComposer {...props} draft="newer draft" />);
    resolveCreate?.({
      id: "stash-auto-interrupted-1",
      text: "unfinished draft",
      provider: "codex",
      modelId: "openai/gpt-5.4",
      createdAt: "2026-08-10T12:00:00.000Z",
    });

    await waitFor(() => expect(remove).toHaveBeenCalledWith(
      { id: "stash-auto-interrupted-1" },
      CHAT_BINDING,
    ));
  });

  it("consumes an auto-stash that finishes after the composer unmounts", async () => {
    let resolveCreate: ((entry: {
      id: string;
      text: string;
      provider: string;
      modelId: string;
      createdAt: string;
    }) => void) | undefined;
    const create = vi.fn().mockImplementation(() => new Promise((resolve) => {
      resolveCreate = resolve;
    }));
    const remove = vi.fn().mockResolvedValue(true);
    installDraftsBridge({
      list: vi.fn().mockResolvedValue([]),
      create,
      delete: remove,
    });
    const props = buildComposerProps({
      draft: "unfinished draft",
      promptHistory: [{ text: "Latest prompt", eventKey: "prompt-1" }],
      turnActive: false,
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    const textbox = screen.getByRole("textbox") as HTMLTextAreaElement;

    textbox.focus();
    textbox.setSelectionRange(textbox.value.length, textbox.value.length);
    fireEvent.keyDown(textbox, { key: "ArrowUp" });
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));

    view.unmount();
    resolveCreate?.({
      id: "stash-auto-unmounted-1",
      text: "unfinished draft",
      provider: "codex",
      modelId: "openai/gpt-5.4",
      createdAt: "2026-08-10T12:00:00.000Z",
    });

    await waitFor(() => expect(remove).toHaveBeenCalledWith(
      { id: "stash-auto-unmounted-1" },
      CHAT_BINDING,
    ));
  });

  it("consumes the auto-stash when history restores the original draft", async () => {
    const create = vi.fn().mockResolvedValue({
      id: "stash-auto-restore-1",
      text: "unfinished draft",
      provider: "codex",
      modelId: "openai/gpt-5.4",
      createdAt: "2026-08-10T12:00:00.000Z",
    });
    const remove = vi.fn().mockResolvedValue(true);
    installDraftsBridge({
      list: vi.fn().mockResolvedValue([]),
      create,
      delete: remove,
    });
    const props = buildComposerProps({
      draft: "unfinished draft",
      promptHistory: [{ text: "Latest prompt", eventKey: "prompt-1" }],
      turnActive: false,
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    const textbox = screen.getByRole("textbox") as HTMLTextAreaElement;

    textbox.focus();
    textbox.setSelectionRange(textbox.value.length, textbox.value.length);
    fireEvent.keyDown(textbox, { key: "ArrowUp" });
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));

    view.rerender(<AgentChatComposer {...props} draft="Latest prompt" />);
    textbox.setSelectionRange(textbox.value.length, textbox.value.length);
    fireEvent.keyDown(textbox, { key: "ArrowDown" });

    await waitFor(() => expect(remove).toHaveBeenCalledWith(
      { id: "stash-auto-restore-1" },
      CHAT_BINDING,
    ));
  });

  it("stop only interrupts the active turn", () => {
    const props = renderComposer();

    const stopButtons = screen.getAllByLabelText("Stop active turn");
    fireEvent.click(stopButtons[stopButtons.length - 1]!);

    expect(props.onInterrupt).toHaveBeenCalledTimes(1);
    expect(props.onClearDraft).not.toHaveBeenCalled();
  });

  // Droid's autonomy ladder has no planning rung to withhold.
  it.each(CAPTION_FREE_PERMISSION_CASES.filter((testCase) => testCase.provider !== "Droid"))(
    "offers $provider planning only in a project chat, not in a chat without a project",
    ({ triggerName, overrides }) => {
      const optionNames = () => {
        fireEvent.click(screen.getByRole("button", { name: triggerName }));
        const listbox = screen.getByRole("listbox", { name: triggerName });
        return Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]'))
          .map((option) => option.getAttribute("aria-label") ?? "");
      };

      renderComposer(overrides);
      const project = optionNames();
      expect(project.some((name) => /plan/i.test(name))).toBe(true);
      cleanup();

      const props = buildComposerProps(overrides);
      render(
        <AgentChatApiProvider scope={{ kind: "personal", agentChat: {} as never, modelCatalogScopeKey: "personal" }}>
          <AgentChatComposer {...props} />
        </AgentChatApiProvider>,
      );
      const personal = optionNames();
      expect(personal.some((name) => /plan/i.test(name))).toBe(false);
      // Only planning is withheld; every other mode stays.
      expect(personal).toEqual(project.filter((name) => !/plan/i.test(name)));
    },
  );

  it("routes Claude auto through the native permission callback", () => {
    const onInteractionModeChange = vi.fn();
    const onClaudePermissionModeChange = vi.fn();
    renderComposer({
      sessionProvider: "claude",
      modelId: "anthropic/claude-sonnet-5",
      availableModelIds: ["anthropic/claude-sonnet-5"],
      onInteractionModeChange,
      onClaudePermissionModeChange,
    });

    fireEvent.click(screen.getByRole("button", { name: "Claude permission mode" }));
    fireEvent.click(screen.getByRole("option", { name: /Auto/ }));

    expect(onInteractionModeChange).toHaveBeenCalledWith("default");
    expect(onClaudePermissionModeChange).toHaveBeenCalledWith("auto");
  });

  it("routes Claude plan through both interaction and permission callbacks", () => {
    const onInteractionModeChange = vi.fn();
    const onClaudePermissionModeChange = vi.fn();
    renderComposer({
      sessionProvider: "claude",
      modelId: "anthropic/claude-sonnet-5",
      availableModelIds: ["anthropic/claude-sonnet-5"],
      onInteractionModeChange,
      onClaudePermissionModeChange,
    });

    fireEvent.click(screen.getByRole("button", { name: "Claude permission mode" }));
    fireEvent.click(screen.getByRole("option", { name: /Plan mode/ }));

    expect(onInteractionModeChange).toHaveBeenCalledWith("plan");
    expect(onClaudePermissionModeChange).toHaveBeenCalledWith("plan");
  });

  it("prefers the combined Claude mode callback when present", () => {
    const onClaudeModeChange = vi.fn();
    const onInteractionModeChange = vi.fn();
    const onClaudePermissionModeChange = vi.fn();
    renderComposer({
      sessionProvider: "claude",
      modelId: "anthropic/claude-sonnet-5",
      availableModelIds: ["anthropic/claude-sonnet-5"],
      onClaudeModeChange,
      onInteractionModeChange,
      onClaudePermissionModeChange,
    });

    fireEvent.click(screen.getByRole("button", { name: "Claude permission mode" }));
    fireEvent.click(screen.getByRole("option", { name: /Plan mode/ }));

    expect(onClaudeModeChange).toHaveBeenCalledWith("plan");
    expect(onInteractionModeChange).not.toHaveBeenCalled();
    expect(onClaudePermissionModeChange).not.toHaveBeenCalled();
  });

  it("maps Codex preset buttons to the underlying approval and sandbox controls", () => {
    const onCodexPresetChange = vi.fn();
    renderComposer({ onCodexPresetChange });

    fireEvent.click(screen.getByRole("button", { name: "Codex permission mode" }));
    fireEvent.click(screen.getByRole("option", { name: "Plan mode" }));

    expect(onCodexPresetChange).toHaveBeenCalledWith({
      codexApprovalPolicy: "on-request",
      codexSandbox: "read-only",
      codexConfigSource: "flags",
    });

    fireEvent.click(screen.getByRole("button", { name: "Codex permission mode" }));
    fireEvent.click(screen.getByRole("option", { name: "Edit mode" }));

    expect(onCodexPresetChange).toHaveBeenCalledWith({
      codexApprovalPolicy: "untrusted",
      codexSandbox: "workspace-write",
      codexConfigSource: "flags",
    });

    fireEvent.click(screen.getByRole("button", { name: "Codex permission mode" }));
    fireEvent.click(screen.getByRole("option", { name: "Full access" }));

    expect(onCodexPresetChange).toHaveBeenCalledWith({
      codexApprovalPolicy: "never",
      codexSandbox: "danger-full-access",
      codexConfigSource: "flags",
    });
  });

  it("Add secret saves the value to the project and puts only its name in the draft", async () => {
    const set = vi.fn(async () => ({ name: "STRIPE_KEY" }));
    const list = vi.fn(async () => ({ secrets: [] }));
    (window as any).ade = { ...(window as any).ade, projectSecrets: { set, list } };
    const view = renderControlledComposer({ turnActive: false, draft: "Wire up billing." });

    fireEvent.click(screen.getByRole("button", { name: "More composer controls" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /Add secret/ }));
    fireEvent.change(screen.getByTestId("add-project-secret-name"), { target: { value: "STRIPE_KEY" } });
    fireEvent.change(screen.getByTestId("project-secret-value"), { target: { value: "sk_live_not_for_chat" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(set).toHaveBeenCalledWith({ name: "STRIPE_KEY", value: "sk_live_not_for_chat" }, CHAT_BINDING));
    await waitFor(() => expect(view.onDraftChange).toHaveBeenCalled());
    const draft = (view.onDraftChange as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0] as string;
    expect(draft.startsWith("Wire up billing.")).toBe(true);
    expect(draft).toContain("STRIPE_KEY");
    expect(draft).not.toContain("sk_live_not_for_chat");
  });

  it("moves focus through the overflow menu and returns it after keyboard selection", async () => {
    const onToggleAppControl = vi.fn();
    renderComposer({
      turnActive: false,
      draft: "",
      showAppControlToggle: true,
      onToggleAppControl,
    });

    const trigger = screen.getByRole("button", { name: "More composer controls" });
    fireEvent.click(trigger);
    const issue = screen.getByRole("menuitemcheckbox", { name: /Issue context/ });
    const addSecret = screen.getByRole("menuitemcheckbox", { name: /Add secret/ });
    const appControl = screen.getByRole("menuitemcheckbox", { name: /App Control/i });
    expect((issue as HTMLButtonElement).disabled).toBe(true);
    // Focus starts on the first enabled row, skipping the disabled one.
    await waitFor(() => expect(document.activeElement).toBe(addSecret));
    fireEvent.keyDown(addSecret, { key: "ArrowDown" });
    expect(document.activeElement).toBe(appControl);
    fireEvent.keyDown(appControl, { key: "Enter" });
    expect(onToggleAppControl).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("focuses and keyboard-navigates the portalled Send options", async () => {
    // Two adjacent circular buttons both carrying an arrow read as one control
    // duplicated, so background launch is a row on Send's caret instead.
    renderComposer({
      turnActive: false,
      draft: "Launch this.",
      onSubmitInBackground: vi.fn(),
    });

    const splitControl = document.querySelector("[data-composer-idle-send-control]");
    expect(splitControl).toBeTruthy();
    expect(within(splitControl as HTMLElement).getByRole("button", { name: "Send" })).toBeTruthy();
    const caret = within(splitControl as HTMLElement).getByRole("button", { name: "Send options" });

    fireEvent.click(caret);
    const sendRow = screen.getByRole("menuitem", { name: /^Send/ });
    const backgroundRow = screen.getByRole("menuitem", { name: /Launch in background/ });
    await waitFor(() => expect(document.activeElement).toBe(sendRow));
    fireEvent.keyDown(sendRow, { key: "ArrowDown" });
    expect(document.activeElement).toBe(backgroundRow);
    fireEvent.keyDown(backgroundRow, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(caret));
    expect(screen.queryByRole("menu", { name: "Send options" })).toBeNull();
  });

  it("skips disabled Send options during arrow navigation", async () => {
    renderComposer({
      turnActive: false,
      draft: "Launch this.",
      onSubmitInBackground: vi.fn(),
      backgroundLaunchBusy: true,
    });

    const caret = screen.getByRole("button", { name: "Send options" });
    caret.focus();
    fireEvent.click(caret);
    const sendRow = screen.getByRole("menuitem", { name: /^Send/ });
    const disabledBackground = screen.getByRole("menuitem", { name: /Launching/ });
    expect((sendRow as HTMLButtonElement).disabled).toBe(true);
    expect((disabledBackground as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(caret));
    fireEvent.keyDown(screen.getByRole("menu", { name: "Send options" }), { key: "ArrowDown" });
    expect(document.activeElement).toBe(caret);
  });

  it("hides Codex fast mode for unsupported models", () => {
    renderComposer({
      sessionProvider: "codex",
      modelId: "openai/gpt-5.4-mini",
      availableModelIds: ["openai/gpt-5.4-mini"],
      fastMode: true,
    });

    expect(screen.queryByRole("button", { name: "Fast mode" })).toBeNull();
  });

  it("keeps harness presets out of the picker on a tracked-CLI launch", () => {
    renderComposer({
      sessionProvider: "codex",
      modelId: "openai/gpt-5.5",
      availableModelIds: ["openai/gpt-5.5"],
      listsHarnessPresets: false,
    });

    fireEvent.click(document.querySelector("[data-model-picker-trigger]") as HTMLElement);
    expect(screen.queryByRole("tab", { name: "Custom" })).toBeNull();
  });

  it("offers harness presets on an ordinary chat launch", () => {
    renderComposer({
      sessionProvider: "codex",
      modelId: "openai/gpt-5.5",
      availableModelIds: ["openai/gpt-5.5"],
    });

    fireEvent.click(document.querySelector("[data-model-picker-trigger]") as HTMLElement);
    expect(screen.getByRole("tab", { name: "Custom" })).toBeTruthy();
  });

  it("hides model, reasoning, and fast controls when the host surface owns them", () => {
    renderComposer({
      sessionProvider: "codex",
      modelId: "openai/gpt-5.5",
      availableModelIds: ["openai/gpt-5.5"],
      fastMode: true,
      hideModelControls: true,
    });

    expect(document.querySelector("[data-model-picker-trigger]")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reasoning effort" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Fast mode" })).toBeNull();
  });

  it("hides parallel slot model, reasoning, and fast controls when the host surface owns them", () => {
    renderComposer({
      sessionProvider: "codex",
      availableModelIds: ["openai/gpt-5.5", "anthropic/claude-sonnet-5"],
      hideModelControls: true,
      parallelChatMode: true,
      parallelConfiguringIndex: 0,
      parallelModelSlots: [
        { modelId: "openai/gpt-5.5", reasoningEffort: "high", fastMode: true },
        { modelId: "anthropic/claude-sonnet-5", reasoningEffort: "medium" },
      ],
    });

    expect(document.querySelector("[data-model-picker-trigger]")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reasoning effort" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Fast mode" })).toBeNull();
  });

  it("renders Droid autonomy controls without OpenCode permission labels", () => {
    const onDroidPermissionModeChange = vi.fn();
    renderComposer({
      sessionProvider: "droid",
      modelId: "droid/gpt-5.2",
      availableModelIds: ["droid/gpt-5.2"],
      droidPermissionMode: "auto-low",
      onDroidPermissionModeChange,
    });

    const autonomyTrigger = screen.getByRole("button", { name: "Droid autonomy mode" });
    fireEvent.click(autonomyTrigger);
    expect(screen.getByRole("option", { name: "Plan" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Auto low" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Auto medium" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Auto high" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "AGI (orchestrator)" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Permissions" })).toBeNull();

    fireEvent.click(screen.getByRole("option", { name: "Auto high" }));

    expect(onDroidPermissionModeChange).toHaveBeenCalledWith("auto-high");
  });

  it("renders OpenCode config permission mode", () => {
    const onOpenCodePermissionModeChange = vi.fn();
    renderComposer({
      sessionProvider: "opencode",
      modelId: "opencode/openai/gpt-5.4",
      availableModelIds: ["opencode/openai/gpt-5.4"],
      opencodePermissionMode: "edit",
      onOpenCodePermissionModeChange,
    });

    const permissionsTrigger = screen.getByRole("button", { name: "OpenCode permission mode" });
    fireEvent.click(permissionsTrigger);
    expect(screen.getByRole("option", { name: "Plan" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Edit" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Full auto" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Config" })).toBeTruthy();

    fireEvent.click(screen.getByRole("option", { name: "Config" }));

    expect(onOpenCodePermissionModeChange).toHaveBeenCalledWith("config-toml");
  });

  it("can hide native permission controls for fixed-mode surfaces", () => {
    renderComposer({
      sessionProvider: "codex",
      hideNativeControls: true,
    });

    expect(screen.queryByRole("button", { name: "Codex permission mode" })).toBeNull();
  });

  it("uses explicit per-app choices for Computer Use elicitation", () => {
    const props = renderComposer({
      pendingInput: {
        requestId: "cu-1",
        itemId: "mcp-elicitation:computer_use:cu-1",
        source: "codex",
        kind: "approval",
        title: "Computer Use permission",
        description: "Allow Codex to use Calculator?",
        questions: [],
        allowsFreeform: false,
        blocking: true,
        canProceedWithoutAnswer: false,
        providerMetadata: {
          mcpElicitation: true,
          persistenceSupported: true,
          url: "https://example.com/authorize",
        },
        turnId: "turn-1",
      },
    });

    expect(screen.getByText("Allow Codex to use Calculator?")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open authorization" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    fireEvent.click(screen.getByRole("button", { name: "Always allow" }));
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    expect(props.onApproval).toHaveBeenCalledWith("accept");
    expect(props.onApproval).toHaveBeenCalledWith("accept_for_session");
    expect(props.onApproval).toHaveBeenCalledWith("decline");
  });

  it.each([
    "file:///tmp/authorize.html",
    "about:blank",
  ])("does not expose MCP authorization for non-HTTP(S) URL %s", (url) => {
    renderComposer({
      pendingInput: {
        requestId: "mcp-auth-invalid-url",
        itemId: "mcp-elicitation:computer_use:mcp-auth-invalid-url",
        source: "codex",
        kind: "approval",
        description: "Allow Codex to authenticate this MCP server?",
        questions: [],
        allowsFreeform: false,
        blocking: true,
        canProceedWithoutAnswer: false,
        providerMetadata: {
          mcpElicitation: true,
          persistenceSupported: false,
          url,
        },
        turnId: "turn-1",
      },
    });

    expect(screen.queryByRole("button", { name: "Open authorization" })).toBeNull();
  });

  it("does not offer persistent Computer Use approval when the server disallows it", () => {
    renderComposer({
      pendingInput: {
        requestId: "cu-2",
        itemId: "mcp-elicitation:computer_use:cu-2",
        source: "codex",
        kind: "approval",
        description: "Allow Codex to use System Settings?",
        questions: [],
        allowsFreeform: false,
        blocking: true,
        canProceedWithoutAnswer: false,
        providerMetadata: {
          mcpElicitation: true,
          persistenceSupported: false,
        },
        turnId: "turn-1",
      },
    });

    expect(screen.getByRole("button", { name: "Allow once" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Always allow" })).toBeNull();
  });

  it("omits Accept all for a Claude ask that suppresses the persistent rule", () => {
    // The options list is the contract: an elevated ask arrives without the
    // session-wide choice, and the card must not offer what the ask refuses.
    renderComposer({
      pendingInput: {
        requestId: "claude-suppressed-1",
        itemId: "claude-suppressed-1",
        source: "claude",
        kind: "approval",
        title: "Allow Bash?",
        description: "Claude wants to run: rm -rf ./build",
        questions: [{
          id: "tool_decision",
          header: "Bash",
          question: "Claude wants to run: rm -rf ./build",
          options: [
            { label: "Allow", value: "allow" },
            { label: "Deny", value: "deny" },
          ],
          allowsFreeform: true,
        }],
        allowsFreeform: true,
        blocking: true,
        canProceedWithoutAnswer: false,
        turnId: "turn-1",
      },
    });

    expect(screen.getByRole("button", { name: "Accept" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Accept all" })).toBeNull();
    expect(screen.getByRole("button", { name: "Decline" })).toBeTruthy();
  });

  it("keeps Accept all for an ordinary Claude approval", () => {
    renderComposer({
      pendingInput: {
        requestId: "claude-ordinary-1",
        itemId: "claude-ordinary-1",
        source: "claude",
        kind: "approval",
        title: "Allow Bash?",
        description: "Claude wants to run: ls",
        questions: [{
          id: "tool_decision",
          header: "Bash",
          question: "Claude wants to run: ls",
          options: [
            { label: "Allow", value: "allow", recommended: true },
            { label: "Allow for Session", value: "allow_session" },
            { label: "Deny", value: "deny" },
          ],
          allowsFreeform: true,
        }],
        allowsFreeform: true,
        blocking: true,
        canProceedWithoutAnswer: false,
        turnId: "turn-1",
      },
    });

    expect(screen.getByRole("button", { name: "Accept all" })).toBeTruthy();
  });

  it("avoids promising option chips when a pending question is freeform only", () => {
    renderComposer({
      draft: "",
      pendingInput: {
        requestId: "req-1",
        itemId: "item-1",
        source: "ade",
        kind: "question",
        title: "Input needed",
        description: "What should we test first?",
        questions: [{
          id: "answer",
          header: "Question 1",
          question: "What should we test first?",
          allowsFreeform: true,
        }],
        allowsFreeform: true,
        blocking: true,
        canProceedWithoutAnswer: false,
        turnId: null,
      },
    });

    // The card IS the composer now. A freeform-only question offers no
    // ledger rows and the answer field is the answer, not a qualifier.
    expect(screen.getByTestId("ask-question-composer")).toBeTruthy();
    expect(screen.getByText("DAEX asks")).toBeTruthy();
    expect(screen.queryByText("Input needed · ade")).toBeNull();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    // The answer field is the composer's own rich editor, so its prompt is the
    // editor's placeholder overlay rather than a `placeholder` attribute.
    expect(screen.getByTestId("ask-question-rich-answer-answer")).toBeTruthy();
    expect(screen.getByText("Your answer")).toBeTruthy();
    // The duplicate "answer the card above" banner is gone with the card it
    // pointed at.
    expect(screen.queryByText(/Answer in the inline question card/)).toBeNull();
  });

  // A question whose questions all fail to parse (readPendingInputQuestion drops
  // empty text, so a whitespace-only askUser produces this) renders no card —
  // and composerInputLocked is already true. Without a Decline that is a dead
  // composer with no way out: the exact failure this redesign removes.
  it("a question with no parsable questions still offers a Decline", () => {
    const props = renderComposer({
      pendingInput: {
        requestId: "req-empty",
        itemId: "item-empty",
        source: "claude",
        kind: "question",
        title: "Input needed",
        description: "The agent asked something unparseable.",
        questions: [],
        allowsFreeform: true,
        blocking: true,
        canProceedWithoutAnswer: false,
        turnId: null,
      },
    });

    expect(screen.queryByTestId("ask-question-composer")).toBeNull();
    const decline = screen.getByTestId("pending-input-fallback-decline");
    expect(decline).toBeTruthy();
    fireEvent.click(decline);
    expect(props.onApproval).toHaveBeenCalledWith("decline");
  });

  // Hiding the model/permission/effort row is the point; hiding the whole
  // footer took the only mid-turn interrupt with it.
  it("the turn stop control survives a question gate", () => {
    renderComposer({
      turnActive: true,
      pendingInput: {
        requestId: "req-stop",
        itemId: "item-stop",
        source: "claude",
        kind: "question",
        title: "Input needed",
        description: "What next?",
        questions: [{ id: "answer", header: "Q", question: "What next?", allowsFreeform: true }],
        allowsFreeform: true,
        blocking: true,
        canProceedWithoutAnswer: false,
        turnId: null,
      },
    });

    expect(screen.getByTestId("ask-question-composer")).toBeTruthy();
    // Every provider now has a Stop menu beside the button; the button itself
    // keeps its own name.
    expect(screen.getByRole("button", { name: "Stop active turn" })).toBeTruthy();
  });

  it("locks the prompt box while a pending question is waiting", () => {
    const props = renderComposer({
      // An empty draft: the editor moves into the card carrying whatever it
      // already held, so a pre-typed message would arrive as a ready answer and
      // enable Send.
      draft: "",
      pendingInput: {
        requestId: "req-lock",
        itemId: "item-lock",
        source: "claude",
        kind: "question",
        title: "Input needed",
        description: "What should we do next?",
        questions: [{
          id: "answer",
          header: "Question 1",
          question: "What should we do next?",
          allowsFreeform: true,
        }],
        allowsFreeform: true,
        blocking: true,
        canProceedWithoutAnswer: false,
        turnId: null,
      },
    });

    // The question card replaces the message prompt inside the same frame
    // rather than sitting above a disabled one, and the model / permission /
    // effort row is hidden until it resolves. The composer's own prompt — its
    // placeholder, its Send, its steer button — is gone; the editor itself has
    // simply moved into the card.
    expect(screen.queryByText("Type to vibecode...")).toBeNull();
    expect(screen.queryByPlaceholderText("Type to vibecode...")).toBeNull();
    expect(screen.getByTestId("ask-question-composer")).toBeTruthy();
    expect(screen.queryByLabelText("Send steer message")).toBeNull();
    // The composer's own Send is gone with the footer; the only Send on screen
    // is the card's, and it is disabled until the question is answered.
    expect(screen.getByTestId("ask-question-send")).toHaveProperty("disabled", true);

    // Nothing is dispatched until the user actually answers or declines.
    expect(props.onApproval).not.toHaveBeenCalled();
    expect(props.onSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("ask-question-decline"));
    expect(props.onApproval).toHaveBeenCalledWith("decline");
  });


  const ANSWER_QUESTION = {
    requestId: "req-answer",
    itemId: "item-answer",
    source: "claude" as const,
    kind: "question" as const,
    title: "Input needed",
    description: "Which file should I start from?",
    questions: [{
      id: "answer",
      header: "Question 1",
      question: "Which file should I start from?",
      allowsFreeform: true,
      options: [
        { label: "The composer", value: "composer" },
        { label: "The card", value: "card" },
      ],
    }],
    allowsFreeform: true,
    blocking: true,
    canProceedWithoutAnswer: false,
    turnId: null,
  };

  // ── B1: the answer box IS the composer editor ──────────────────────────
  //
  // The free-text answer used to be a bare `<textarea>` sitting inside the
  // card: no mentions, no chips, no paste-image, no drop target, no paperclip —
  // every affordance the prompt box two pixels away had. These lock in that it
  // is now the same editor, re-homed.

  it("answers through the composer's own rich editor, not a second text box", () => {
    renderComposer({ draft: "", pendingInput: ANSWER_QUESTION });

    const editor = answerEditor();
    expect(editor.getAttribute("role")).toBe("textbox");
    // Editable: a blocking question locks TEXT SENDING, not the field the user
    // is being asked to type into.
    expect(editor.getAttribute("contenteditable")).toBe("true");
    // No second field: the plain textarea fallback is for hosts that supply no
    // editor slot, and this host supplies one.
    expect(screen.queryByTestId("ask-question-note-answer")).toBeNull();
    expect(screen.getByTestId("ask-question-rich-answer-answer")).toBeTruthy();
    // ...and the paperclip came with it.
    expect((screen.getByTestId("ask-question-attach") as HTMLButtonElement).disabled).toBe(false);
  });

  it("keeps a secret answer a masked single-line input", () => {
    renderComposer({
      draft: "",
      pendingInput: {
        ...ANSWER_QUESTION,
        requestId: "req-secret",
        itemId: "item-secret",
        questions: [{
          id: "token",
          header: "Question 1",
          question: "Paste your API token",
          allowsFreeform: true,
          isSecret: true,
        }],
      },
    });

    const field = screen.getByTestId("ask-question-note-token") as HTMLInputElement;
    expect(field.tagName).toBe("INPUT");
    expect(field.type).toBe("password");
    expect(document.querySelector('[data-composer-answer-editor="true"]')).toBeNull();
    // Nothing to attach to a password prompt, and no rich editor to attach into.
    expect(screen.queryByTestId("ask-question-attach")).toBeNull();
  });

  it("treats digits typed into the answer as text, not option shortcuts", () => {
    renderControlledComposer({ draft: "", pendingInput: ANSWER_QUESTION });

    fireEvent.keyDown(answerEditor(), { key: "2" });

    for (const option of screen.getAllByRole("radio")) {
      expect(option.getAttribute("aria-checked")).toBe("false");
    }
  });

  it("sends the answer exactly once on Enter, and serializes chips canonically", () => {
    const props = renderControlledComposer({ draft: "", pendingInput: ANSWER_QUESTION });

    const editor = answerEditor();
    const chip = document.createElement("span");
    chip.contentEditable = "false";
    chip.dataset.composerChip = "file";
    chip.dataset.composerChipText = "@src/main.ts";
    const label = document.createElement("span");
    label.dataset.composerChipLabel = "";
    label.textContent = "main.ts";
    chip.appendChild(label);
    editor.textContent = "start from ";
    editor.appendChild(chip);
    fireEvent.input(editor);

    fireEvent.keyDown(editor, { key: "Enter" });

    // Exactly one dispatch for one keystroke. The editor and the card both have
    // Enter handlers on the same bubble path, and two respondToInput for one
    // itemId is what providers answer with "that request is no longer active".
    expect(props.onApproval).toHaveBeenCalledTimes(1);
    expect(props.onApproval).toHaveBeenCalledWith("accept", null, { answer: "start from @src/main.ts" });
    // The answer was the draft; it must not survive as a half-sent message.
    expect(props.onDraftChange).toHaveBeenLastCalledWith("");
  });

  it("ignores Enter in the answer while the previous response is in flight", () => {
    const props = renderControlledComposer({
      draft: "",
      approvalResponding: true,
      pendingInput: ANSWER_QUESTION,
    });

    typeIntoAnswer("an answer");
    fireEvent.keyDown(answerEditor(), { key: "Enter" });

    expect(props.onApproval).not.toHaveBeenCalled();
  });

  it("keeps Shift+Enter a newline inside the answer", () => {
    const props = renderControlledComposer({ draft: "", pendingInput: ANSWER_QUESTION });

    typeIntoAnswer("first line");
    fireEvent.keyDown(answerEditor(), { key: "Enter", shiftKey: true });

    expect(props.onApproval).not.toHaveBeenCalled();
  });

  it.each([
    { phase: "probe", nextRemote: false },
    { phase: "probe", nextRemote: true },
    { phase: "stage", nextRemote: false },
    { phase: "stage", nextRemote: true },
  ])("keeps a dropped batch on its original project during a switch: $phase / remote=$nextRemote", async ({ phase, nextRemote }) => {
    const original: OpenProjectBinding = { kind: "local", key: "local:C:/source", rootPath: "C:/source", displayName: "Source" };
    const next: OpenProjectBinding = nextRemote
      ? { kind: "remote", key: "remote:studio:next", targetId: "studio", projectId: "next", runtimeName: "Studio", rootPath: "/next", displayName: "Next" }
      : { kind: "local", key: "local:C:/next", rootPath: "C:/next", displayName: "Next" };
    let finishProbe!: (value: { mode: "copy"; maxBytes: number }) => void;
    let finishStage!: (value: { path: string }) => void;
    const getAttachmentStagingMode = vi.fn(() => phase === "probe"
      ? new Promise<{ mode: "copy"; maxBytes: number }>((resolve) => { finishProbe = resolve; })
      : Promise.resolve({ mode: "copy" as const, maxBytes: 50 * 1024 * 1024 }));
    const stageFileAttachment = vi.fn((_args: unknown, _pin?: OpenProjectBinding | null) => new Promise<{ path: string }>((resolve) => { finishStage = resolve; }));
    (window as any).ade = {
      project: { getDroppedPath: (file: File) => `C:/Pictures/${file.name}` },
      agentChat: { getAttachmentStagingMode, stageFileAttachment },
    };
    const props = buildComposerProps({ draft: "", turnActive: false, composerMachineBinding: null });
    const composer = (binding: OpenProjectBinding) => (
      <ChatRuntimeScopeProvider pin={null} binding={binding} laneId={null} sessionId={null}>
        <AgentChatComposer {...props} />
      </ChatRuntimeScopeProvider>
    );
    const view = render(composer(original));
    fireEvent.drop(screen.getByPlaceholderText("Type to vibecode..."), {
      dataTransfer: { files: [new File(["a"], "first.png"), new File(["b"], "second.png")], types: ["Files"], getData: () => "" },
    });
    await waitFor(() => expect(phase === "probe" ? getAttachmentStagingMode : stageFileAttachment).toHaveBeenCalledTimes(1));
    view.rerender(composer(next));
    await act(async () => {
      if (phase === "probe") finishProbe({ mode: "copy", maxBytes: 50 * 1024 * 1024 });
      else finishStage({ path: "C:/source/.ade/attachments/first.png" });
    });
    await screen.findByRole("alert");
    expect(props.onAddAttachment).not.toHaveBeenCalled();
    if (phase === "probe") expect(stageFileAttachment).not.toHaveBeenCalled();
    else {
      expect(stageFileAttachment).toHaveBeenCalledTimes(1);
      expect(stageFileAttachment.mock.calls[0][1]).toEqual(original);
    }
  });

  it("accepts a file dropped onto the answer field and stages it for the next turn", async () => {
    const saveTempAttachment = vi.fn().mockResolvedValue({ path: "/tmp/ade-shot.png" });
    (window as any).ade = { agentChat: { saveTempAttachment } };
    const props = renderComposer({ draft: "", turnActive: false, pendingInput: ANSWER_QUESTION });

    const file = new File([new Uint8Array([1, 2, 3])], "shot.png", { type: "image/png" });
    Object.defineProperty(file, "arrayBuffer", {
      configurable: true,
      value: vi.fn(async () => new Uint8Array([1, 2, 3]).buffer),
    });

    fireEvent.drop(answerEditor(), {
      dataTransfer: { files: [file], types: ["Files"], getData: vi.fn(() => "") },
    });

    // No provider adapter carries a file inside an answer, so the drop stages an
    // attachment for the next message instead of being refused outright.
    await waitFor(() => expect(props.onAddAttachment).toHaveBeenCalledWith({
      path: "/tmp/ade-shot.png",
      type: "image",
    }));
  });

  it("blocks send when the selected model is unavailable on a constrained surface", () => {
    const onSubmit = vi.fn();
    const onSubmitBlocked = vi.fn();
    const onSubmitInBackground = vi.fn();
    renderComposer({
      turnActive: false,
      draft: "This should not send with a stale model.",
      modelId: "openai/retired-model",
      availableModelIds: ["openai/gpt-5.4"],
      constrainModelSelection: true,
      modelUnavailableMessage: "This model is not available in this context.",
      onSubmit,
      onSubmitBlocked,
      onSubmitInBackground,
    });

    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Send options" }));
    expect(
      (screen.getByRole("menuitem", { name: /Launch in background/ }) as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });

    expect(onSubmit).not.toHaveBeenCalled();
    expect(onSubmitInBackground).not.toHaveBeenCalled();
    expect(onSubmitBlocked).toHaveBeenCalledWith("This model is not available in this context.");
  });

  it("keeps the option hint when a pending question includes selectable options", () => {
    renderComposer({
      draft: "",
      pendingInput: {
        requestId: "req-2",
        itemId: "item-2",
        source: "ade",
        kind: "structured_question",
        title: "Input needed",
        description: "Which flow should we test first?",
        questions: [{
          id: "answer",
          header: "Question 1",
          question: "Which flow should we test first?",
          allowsFreeform: true,
          options: [
            { label: "Question flow", value: "question_flow" },
            { label: "Plan updates", value: "plan_updates" },
          ],
        }],
        allowsFreeform: true,
        blocking: true,
        canProceedWithoutAnswer: false,
        turnId: null,
      },
    });

    expect(screen.getByTestId("ask-question-option-answer-question_flow")).toBeTruthy();
    expect(screen.getByTestId("ask-question-option-answer-plan_updates")).toBeTruthy();
    expect(screen.getByText("Or send your own response instead")).toBeTruthy();
  });

  it("renders each paged question's own options as the user advances", () => {
    renderControlledComposer({
      draft: "",
      pendingInput: {
        requestId: "req-2b",
        itemId: "item-2b",
        source: "codex",
        kind: "structured_question",
        title: "Input needed",
        description: "Two questions are pending",
        questions: [
          {
            id: "first",
            header: "Question 1",
            question: "What should we inspect first?",
            allowsFreeform: true,
          },
          {
            id: "second",
            header: "Question 2",
            question: "Which flow should we use?",
            allowsFreeform: true,
            options: [
              { label: "Question flow", value: "question_flow" },
              { label: "Plan updates", value: "plan_updates" },
            ],
          },
        ],
        allowsFreeform: true,
        blocking: true,
        canProceedWithoutAnswer: false,
        turnId: null,
      },
    });

    // Page 1 is freeform-only; page 2 carries the options.
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
    typeIntoAnswer("the composer");
    fireEvent.click(screen.getByTestId("ask-question-send"));
    expect(screen.getByTestId("ask-question-option-second-question_flow")).toBeTruthy();
    // Page 2 starts from an empty field: one editor serving several questions
    // must not carry page 1's answer forward.
    expect(answerEditor().textContent).toBe("");
  });

  it("uses decline wording for native Codex structured questions", () => {
    const props = renderComposer({
      pendingInput: {
        requestId: "req-2c",
        itemId: "item-2c",
        source: "codex",
        kind: "structured_question",
        title: "Input needed",
        description: "Which flow should we test first?",
        questions: [{
          id: "answer",
          header: "Question 1",
          question: "Which flow should we test first?",
          allowsFreeform: true,
          options: [
            { label: "Question flow", value: "question_flow" },
            { label: "Plan updates", value: "plan_updates" },
          ],
        }],
        allowsFreeform: true,
        blocking: true,
        canProceedWithoutAnswer: false,
        turnId: null,
      },
    });

    const decline = screen.getByRole("button", { name: "Decline" });
    fireEvent.click(decline);

    expect(props.onApproval).toHaveBeenCalledWith("decline");
  });

  it("allows attachments while steering an active Codex turn", () => {
    renderComposer({ turnActive: true });

    expect((screen.getByLabelText("Upload file from disk") as HTMLButtonElement).disabled).toBe(false);
  });

  it("offers Linear settings when issue search needs a connection", async () => {
    const onOpenLinearSettings = vi.fn();
    Object.defineProperty(window, "ade", {
      configurable: true,
      value: {
        cto: {
          getLinearIssuePickerData: vi.fn().mockResolvedValue({
            projects: [],
            users: [],
            states: [],
          }),
          searchLinearIssues: vi.fn().mockRejectedValue(new Error("Linear token missing. Set it in Settings > Linear.")),
        },
      },
    });

    renderComposer({
      draft: "",
      turnActive: false,
      onAddContextAttachment: vi.fn(),
      onOpenLinearSettings,
    });

    openIssueContext();
    fireEvent.click(screen.getByRole("menuitem", { name: /Linear issue/i }));

    await screen.findByText(/Linear token missing/i);
    fireEvent.click(screen.getByRole("button", { name: "Open Linear settings" }));

    expect(onOpenLinearSettings).toHaveBeenCalledTimes(1);
  });

  it("attaches Linear issue context from the issue dropdown", async () => {
    const issue = makeLinearIssue();
    const onAddContextAttachment = vi.fn();
    const searchLinearIssues = vi.fn().mockResolvedValue({
      issues: [issue],
      pageInfo: { hasNextPage: false, endCursor: null },
    });
    Object.defineProperty(window, "ade", {
      configurable: true,
      value: {
        cto: {
          getLinearIssuePickerData: vi.fn().mockResolvedValue({
            projects: [{ id: "project-1", name: "ADE", slug: "ade", teamName: "ADE", teamKey: "ADE" }],
            users: [{ id: "user-1", name: "arul", displayName: "Arul", email: "arul@example.com", active: true }],
            states: [{ id: "state-1", name: "In Progress", type: "started", teamId: "team-1", teamKey: "ADE" }],
          }),
          searchLinearIssues,
        },
      },
    });

    renderComposer({
      draft: "",
      turnActive: false,
      onAddContextAttachment,
    });

    openIssueContext();
    fireEvent.click(screen.getByRole("menuitem", { name: /Linear issue/i }));

    await waitFor(() => expect(searchLinearIssues).toHaveBeenCalled());
    await screen.findByRole("button", { name: /ADE-123/ });
    // The issue row is a `div role="button"` (the checkbox is a real <button>
    // sibling, so the row can't be a nested <button>).
    const issueRow = screen.getByRole("button", { name: /ADE-123/ });
    expect(issueRow).toBeTruthy();
    fireEvent.click(issueRow!);
    // The detail pane, with its action button, loads with the first selection.
    fireEvent.click(await screen.findByRole("button", { name: "Attach issue" }));

    await waitFor(() => {
      expect(onAddContextAttachment).toHaveBeenCalledTimes(1);
    });
    expect(onAddContextAttachment.mock.calls[0]?.[0]).toMatchObject({
      type: "linear_issue",
      source: "manual",
      issue: {
        id: "issue-1",
        identifier: "ADE-123",
        title: "Attach Linear context to chat",
        projectSlug: "ade",
      },
    });
  });

  it("keeps appended Linear issue search pages loaded", async () => {
    const firstIssue = makeLinearIssue();
    const secondIssue = makeLinearIssue({
      id: "issue-2",
      identifier: "ADE-124",
      title: "Second page issue",
    });
    const searchLinearIssues = vi.fn().mockImplementation(async (args: { after?: string | null }) => {
      if (args.after === "cursor-1") {
        return {
          issues: [secondIssue],
          pageInfo: { hasNextPage: false, endCursor: null },
        };
      }
      return {
        issues: [firstIssue],
        pageInfo: { hasNextPage: true, endCursor: "cursor-1" },
      };
    });
    Object.defineProperty(window, "ade", {
      configurable: true,
      value: {
        cto: {
          getLinearIssuePickerData: vi.fn().mockResolvedValue({
            projects: [],
            users: [],
            states: [],
          }),
          searchLinearIssues,
        },
      },
    });

    renderComposer({
      draft: "",
      turnActive: false,
      onAddContextAttachment: vi.fn(),
    });

    openIssueContext();
    fireEvent.click(screen.getByRole("menuitem", { name: /Linear issue/i }));

    await waitFor(() => expect(screen.getAllByText("ADE-123").length).toBeGreaterThan(0));
    expect(searchLinearIssues).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(screen.getAllByText("ADE-124").length).toBeGreaterThan(0));
    expect(searchLinearIssues).toHaveBeenLastCalledWith(
      expect.objectContaining({ after: "cursor-1" }),
      expect.objectContaining({ key: CHAT_BINDING.key }),
    );

    expect(searchLinearIssues).toHaveBeenCalledTimes(2);
    expect(screen.getAllByText("ADE-123").length).toBeGreaterThan(0);
    expect(screen.getAllByText("ADE-124").length).toBeGreaterThan(0);
  });

  const STUDIO_BINDING: OpenProjectBinding = {
    kind: "remote",
    key: "remote:studio:ade",
    targetId: "studio",
    runtimeName: "Mac Studio",
    projectId: "ade",
    rootPath: "/Users/admin/Projects/ADE",
    displayName: "ADE",
  };
  it.each([
    // A project chat stages on its machine.
    { name: "a project chat, on its machine", personal: false, binding: STUDIO_BINDING, expectedPin: STUDIO_BINDING },
    // A personal chat's adapter knows its computer, even with no project open.
    { name: "a personal chat with no project open", personal: true, binding: null, expectedPin: PERSONAL_CHAT_ADAPTER_PIN },
  ])("attaches a native clipboard image when macOS Cmd+V does not expose paste files: $name", async ({ personal, binding, expectedPin }) => {
    const originalPlatform = navigator.platform;
    Object.defineProperty(navigator, "platform", {
      configurable: true,
      value: "MacIntel",
    });
    const readClipboardImage = vi.fn().mockResolvedValue({
      data: "abc123",
      filename: "clipboard.png",
      mimeType: "image/png",
    });
    const saveTempAttachment = vi.fn().mockResolvedValue({ path: "/tmp/ade-clipboard.png" });
    (window as any).ade = {
      app: { readClipboardImage },
      agentChat: personal ? {} : { saveTempAttachment },
    };

    try {
      const props = buildComposerProps({
        turnActive: false,
        draft: "",
        composerMachineBinding: binding,
      });
      if (personal) {
        render(
          <AgentChatApiProvider scope={{ kind: "personal", agentChat: { saveTempAttachment } as never, modelCatalogScopeKey: "personal" }}>
            <AgentChatComposer {...props} />
          </AgentChatApiProvider>,
        );
      } else {
        render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
      }

      fireEvent.keyDown(screen.getByPlaceholderText("Type to vibecode..."), {
        key: "v",
        metaKey: true,
      });

      await waitFor(() => expect(readClipboardImage).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(props.onAddAttachment).toHaveBeenCalledWith({
        path: "/tmp/ade-clipboard.png",
        type: "image",
      }));
      expect(saveTempAttachment).toHaveBeenCalledWith({
        data: "abc123",
        filename: "clipboard.png",
      }, expectedPin);
    } finally {
      Object.defineProperty(navigator, "platform", {
        configurable: true,
        value: originalPlatform,
      });
    }
  });

  it("fails closed when the selected machine cannot own new attachments", async () => {
    const readClipboardImage = vi.fn();
    const saveTempAttachment = vi.fn();
    const onUseThisComputer = vi.fn();
    (window as any).ade = {
      app: { readClipboardImage },
      agentChat: { saveTempAttachment },
    };
    const reason = "Reconnect the selected machine project or choose another machine before attaching files.";
    renderComposer({
      turnActive: false,
      draft: "",
      sessionId: "session-1",
      composerMachineBinding: null,
      attachmentPersistenceUnavailableReason: reason,
      onUseThisComputer,
    });

    const input = screen.getByPlaceholderText("Type to vibecode...");
    fireEvent.keyDown(input, { key: "v", metaKey: true });

    expect((screen.getByRole("button", { name: "Upload file from disk" }) as HTMLButtonElement).disabled).toBe(true);
    expect(readClipboardImage).not.toHaveBeenCalled();
    expect(saveTempAttachment).not.toHaveBeenCalled();

    const uploadInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(uploadInput, { target: { files: [new File(["data"], "note.txt")] } });
    fireEvent.click(await screen.findByRole("button", { name: "Use this computer" }));
    expect(onUseThisComputer).toHaveBeenCalledTimes(1);
  });

  it("uses runtime temp attachments for native macOS clipboard image fallback even when local save IPC is available", async () => {
    const originalPlatform = navigator.platform;
    Object.defineProperty(navigator, "platform", {
      configurable: true,
      value: "MacIntel",
    });
    const saveClipboardImageAttachment = vi.fn().mockResolvedValue({
      path: "/tmp/ade-native-clipboard.png",
      mimeType: "image/png",
      previewDataUrl: "data:image/png;base64,preview",
    });
    const readClipboardImage = vi.fn().mockResolvedValue({
      data: "abc123",
      filename: "clipboard.png",
      mimeType: "image/png",
    });
    const saveTempAttachment = vi.fn().mockResolvedValue({ path: "/remote/project/.ade/attachments/clipboard.png" });
    (window as any).ade = {
      app: { saveClipboardImageAttachment, readClipboardImage },
      agentChat: { saveTempAttachment },
    };

    const composerMachineBinding: OpenProjectBinding = {
      kind: "remote",
      key: "remote:studio:ade",
      targetId: "studio",
      runtimeName: "Mac Studio",
      projectId: "ade",
      rootPath: "/Users/admin/Projects/ADE",
      displayName: "ADE",
    };
    try {
      const props = renderComposer({
        turnActive: false,
        draft: "",
        composerMachineBinding,
      });

      fireEvent.keyDown(screen.getByPlaceholderText("Type to vibecode..."), {
        key: "v",
        metaKey: true,
      });

      await waitFor(() => expect(readClipboardImage).toHaveBeenCalledTimes(1));
      expect(saveClipboardImageAttachment).not.toHaveBeenCalled();
      expect(saveTempAttachment).toHaveBeenCalledWith({
        data: "abc123",
        filename: "clipboard.png",
      }, composerMachineBinding);
      expect(props.onAddAttachment).toHaveBeenCalledWith({
        path: "/remote/project/.ade/attachments/clipboard.png",
        type: "image",
      });
    } finally {
      Object.defineProperty(navigator, "platform", {
        configurable: true,
        value: originalPlatform,
      });
    }
  });

  it.each([
    {
      name: "fits a photo pasted from another app through the clipboard reader",
      droppedPath: "",
      clipboardImage: { data: "fitted-jpeg", filename: "clipboard.jpg", mimeType: "image/jpeg" },
      expectReader: true,
      expected: { attachedPath: "/tmp/ade-clipboard.jpg", error: null },
    },
    {
      name: "falls back to the pasted file when the clipboard holds no picture",
      droppedPath: "",
      clipboardImage: null,
      expectReader: true,
      expected: { attachedPath: null, error: /too large/i },
    },
    {
      name: "streams a big image file copied in Finder from its path",
      droppedPath: "/Users/me/Pictures/huge.png",
      clipboardImage: null,
      expectReader: false,
      expected: { attachedPath: "/staged/huge.png", error: null },
    },
  ])("oversized image paste: $name", async ({ droppedPath, clipboardImage, expectReader, expected }) => {
    // A photo copied out of Messages reaches the paste event as a PNG the
    // browser re-encoded, often several times the 10 MB pasted-bytes ceiling.
    const readClipboardImage = vi.fn().mockResolvedValue(clipboardImage);
    const saveTempAttachment = vi.fn().mockResolvedValue({ path: "/tmp/ade-clipboard.jpg" });
    const stageFileAttachment = vi.fn().mockResolvedValue({ path: "/staged/huge.png" });
    (window as any).ade = {
      app: { readClipboardImage },
      project: { getDroppedPath: vi.fn(() => droppedPath) },
      agentChat: {
        saveTempAttachment,
        stageFileAttachment,
        getAttachmentStagingMode: vi.fn().mockResolvedValue({ mode: "copy", maxBytes: 50 * 1024 * 1024 }),
      },
    };
    const props = renderComposer({ turnActive: false, draft: "" });
    const file = new File([new Uint8Array([1, 2, 3])], "image.png", { type: "image/png" });
    Object.defineProperty(file, "size", { configurable: true, value: 18 * 1024 * 1024 });
    Object.defineProperty(file, "arrayBuffer", {
      configurable: true,
      value: vi.fn(async () => new Uint8Array([1, 2, 3]).buffer),
    });

    fireEvent.paste(screen.getByPlaceholderText("Type to vibecode..."), {
      clipboardData: { files: [file], items: [], getData: vi.fn(() => "") },
    });

    if (expected.attachedPath) {
      await waitFor(() => expect(props.onAddAttachment).toHaveBeenCalledWith(
        expect.objectContaining({ path: expected.attachedPath, type: "image" }),
      ));
    } else {
      expect(await screen.findByText(expected.error!)).toBeTruthy();
      expect(props.onAddAttachment).not.toHaveBeenCalled();
    }
    expect(readClipboardImage).toHaveBeenCalledTimes(expectReader ? 1 : 0);
    if (clipboardImage) {
      expect(saveTempAttachment).toHaveBeenCalledWith({ data: "fitted-jpeg", filename: "clipboard.jpg" }, CHAT_BINDING);
    }
  });

  it("shows a pasted image preview while the temp attachment is still saving", async () => {
    const createObjectURL = vi.fn().mockReturnValue("blob:ade-paste-preview");
    const revokeObjectURL = vi.fn();
    const previousCreateObjectURL = URL.createObjectURL;
    const previousRevokeObjectURL = URL.revokeObjectURL;
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: createObjectURL,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: revokeObjectURL,
    });

    let resolveSave: (value: { path: string }) => void = () => {};
    const saveTempAttachment = vi.fn(() => new Promise<{ path: string }>((resolve) => {
      resolveSave = resolve;
    }));
    (window as any).ade = {
      app: {},
      agentChat: { saveTempAttachment },
    };

    try {
      const props = renderComposer({
        turnActive: false,
        draft: "",
      });
      const file = new File([new Uint8Array([1, 2, 3])], "paste.png", { type: "image/png" });
      Object.defineProperty(file, "arrayBuffer", {
        configurable: true,
        value: vi.fn(async () => new Uint8Array([1, 2, 3]).buffer),
      });
      const clipboardData = {
        files: [file],
        items: [],
        getData: vi.fn(() => ""),
      };

      fireEvent.paste(screen.getByPlaceholderText("Type to vibecode..."), { clipboardData });

      expect(await screen.findByRole("status", { name: "Attaching paste.png" })).toBeTruthy();
      expect(screen.getByAltText("paste.png preview").getAttribute("src")).toBe("blob:ade-paste-preview");
      expect(createObjectURL).toHaveBeenCalledWith(file);

      resolveSave({ path: "/tmp/ade-paste.png" });
      await waitFor(() => expect(props.onAddAttachment).toHaveBeenCalledWith({
        path: "/tmp/ade-paste.png",
        type: "image",
      }));
    } finally {
      Object.defineProperty(URL, "createObjectURL", {
        configurable: true,
        value: previousCreateObjectURL,
      });
      Object.defineProperty(URL, "revokeObjectURL", {
        configurable: true,
        value: previousRevokeObjectURL,
      });
    }
  });

  it("folds a large plain-text paste into a text attachment instead of the draft", async () => {
    if (typeof Blob.prototype.arrayBuffer !== "function") {
      // jsdom's Blob predates arrayBuffer; the staging bytes leg reads it.
      Object.defineProperty(Blob.prototype, "arrayBuffer", {
        configurable: true,
        value(this: Blob) {
          return new Promise<ArrayBuffer>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as ArrayBuffer);
            reader.onerror = () => reject(reader.error);
            reader.readAsArrayBuffer(this);
          });
        },
      });
    }
    const saveTempAttachment = vi.fn().mockResolvedValue({ path: "/tmp/ade-pasted-text.txt" });
    (window as any).ade = {
      app: {},
      agentChat: { saveTempAttachment },
    };

    const props = renderComposer({ turnActive: false, draft: "" });
    const pastedLog = Array.from({ length: 200 }, (_, index) => `log line ${index}`).join("\n");
    const clipboardData = {
      files: [],
      items: [],
      getData: vi.fn((type: string) => (type === "text/plain" ? pastedLog : "")),
    };
    const pasteEvent = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, "clipboardData", { configurable: true, value: clipboardData });
    fireEvent(screen.getByPlaceholderText("Type to vibecode..."), pasteEvent);

    await waitFor(() => expect(props.onAddAttachment).toHaveBeenCalledWith({
      path: "/tmp/ade-pasted-text.txt",
      type: "file",
      intent: "user_prompt",
    }));
    expect(pasteEvent.defaultPrevented).toBe(true);
    expect(saveTempAttachment).toHaveBeenCalledWith(
      // `pasted-<epoch ms>.<ext>`, the name iOS stages too.
      expect.objectContaining({ filename: expect.stringMatching(/^pasted-\d+\.txt$/) }),
      CHAT_BINDING,
    );
    expect(props.onDraftChange).not.toHaveBeenCalledWith(pastedLog);
  });

  it("leaves a small paste on the native draft path", () => {
    const saveTempAttachment = vi.fn().mockResolvedValue({ path: "/tmp/unused.txt" });
    (window as any).ade = {
      app: {},
      agentChat: { saveTempAttachment },
    };

    const props = renderComposer({ turnActive: false, draft: "" });
    const clipboardData = {
      files: [],
      items: [],
      getData: vi.fn((type: string) => (type === "text/plain" ? "just a sentence" : "")),
    };
    const pasteEvent = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(pasteEvent, "clipboardData", { configurable: true, value: clipboardData });
    fireEvent(screen.getByPlaceholderText("Type to vibecode..."), pasteEvent);

    expect(pasteEvent.defaultPrevented).toBe(false);
    expect(saveTempAttachment).not.toHaveBeenCalled();
    expect(props.onAddAttachment).not.toHaveBeenCalled();
  });

  it("clears the drop highlight when a URL drop is rejected", async () => {
    const props = renderComposer({
      turnActive: false,
      draft: "",
    });
    const rejectedUrlDrop = {
      files: [],
      types: ["text/uri-list"],
      getData: vi.fn((type: string) => (
        type === "text/uri-list" ? "https://example.com/page" : ""
      )),
    };
    const input = screen.getByPlaceholderText("Type to vibecode...");

    fireEvent.dragOver(input, { dataTransfer: rejectedUrlDrop });
    expect(screen.getByText("Drop files to attach")).toBeTruthy();

    const dropEvent = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(dropEvent, "dataTransfer", {
      configurable: true,
      value: rejectedUrlDrop,
    });
    fireEvent(input, dropEvent);

    await waitFor(() => expect(screen.queryByText("Drop files to attach")).toBeNull());
    expect(dropEvent.defaultPrevented).toBe(true);
    expect(props.onAddAttachment).not.toHaveBeenCalled();
  });

  it("accepts a file dragover before the browser exposes its file list", () => {
    renderComposer({
      turnActive: false,
      draft: "",
    });
    const dataTransfer = {
      files: [],
      types: ["Files"],
      getData: vi.fn(() => ""),
    };
    const dragOverEvent = new Event("dragover", { bubbles: true, cancelable: true });
    Object.defineProperty(dragOverEvent, "dataTransfer", {
      configurable: true,
      value: dataTransfer,
    });

    fireEvent(screen.getByPlaceholderText("Type to vibecode..."), dragOverEvent);

    expect(dragOverEvent.defaultPrevented).toBe(true);
    expect(screen.getByText("Drop files to attach")).toBeTruthy();
  });

  it.each(["heic", "HEIF"])("accepts a .%s image URL drop", (extension) => {
    const props = renderComposer({
      turnActive: false,
      draft: "",
    });
    const imageUrl = `https://example.com/photos/IMG_0001.${extension}`;
    const dataTransfer = {
      files: [],
      types: ["text/uri-list"],
      getData: vi.fn((type: string) => (type === "text/uri-list" ? imageUrl : "")),
    };
    fireEvent.drop(screen.getByPlaceholderText("Type to vibecode..."), { dataTransfer });

    expect(props.onAddAttachment).toHaveBeenCalledWith({
      path: imageUrl,
      type: "image-url",
      url: imageUrl,
    });
    expect(props.onAddAttachment).toHaveBeenCalledTimes(1);
    expect(dataTransfer.getData).toHaveBeenCalledWith("text/uri-list");
  });

  it("converts HEIC uploads to JPEG before saving the attachment", async () => {
    const convertImageToJpeg = vi.fn().mockResolvedValue({
      ok: true,
      data: "/9j/converted",
      filename: "IMG_0001.jpg",
      mimeType: "image/jpeg",
    });
    const saveTempAttachment = vi.fn().mockResolvedValue({
      path: "/tmp/ade-IMG_0001.jpg",
    });
    (window as any).ade = {
      app: { convertImageToJpeg },
      agentChat: { saveTempAttachment },
    };
    const props = renderComposer({ turnActive: false, draft: "" });
    const file = new File([new Uint8Array([1, 2, 3])], "IMG_0001.HEIC", { type: "" });
    Object.defineProperty(file, "arrayBuffer", {
      configurable: true,
      value: vi.fn(async () => new Uint8Array([1, 2, 3]).buffer),
    });
    const dataTransfer = {
      files: [file],
      types: ["Files"],
      getData: vi.fn(() => ""),
    };

    fireEvent.drop(screen.getByPlaceholderText("Type to vibecode..."), { dataTransfer });

    await waitFor(() => expect(convertImageToJpeg).toHaveBeenCalledWith({
      data: "AQID",
      filename: "IMG_0001.HEIC",
      mimeType: null,
    }));
    await waitFor(() => expect(saveTempAttachment).toHaveBeenCalledWith({
      data: "/9j/converted",
      filename: "IMG_0001.jpg",
    }, CHAT_BINDING));
    expect(props.onAddAttachment).toHaveBeenCalledWith({
      path: "/tmp/ade-IMG_0001.jpg",
      type: "image",
    });
  });

  it("explains the Windows-style no-codec fallback instead of attaching HEIC bytes as an image", async () => {
    const convertImageToJpeg = vi.fn().mockResolvedValue({ ok: false, errorCode: "unavailable" });
    const saveTempAttachment = vi.fn();
    (window as any).ade = {
      app: { convertImageToJpeg },
      agentChat: { saveTempAttachment },
    };
    const props = renderComposer({ turnActive: false, draft: "" });
    const file = new File([new Uint8Array([1, 2, 3])], "IMG_0002.heic", { type: "image/heic" });
    Object.defineProperty(file, "arrayBuffer", {
      configurable: true,
      value: vi.fn(async () => new Uint8Array([1, 2, 3]).buffer),
    });
    const dataTransfer = {
      files: [file],
      types: ["Files"],
      getData: vi.fn(() => ""),
    };

    fireEvent.drop(screen.getByPlaceholderText("Type to vibecode..."), { dataTransfer });

    expect(await screen.findByText(HEIC_CONVERSION_UNAVAILABLE_MESSAGE)).toBeTruthy();
    expect(saveTempAttachment).not.toHaveBeenCalled();
    expect(props.onAddAttachment).not.toHaveBeenCalled();
  });

  it("does not attach URLs whose image extension appears only in query text", () => {
    const props = renderComposer({
      turnActive: false,
      draft: "",
    });
    const clipboardData = {
      files: [],
      items: [],
      getData: vi.fn((type: string) => (
        type === "text/uri-list" || type === "text/plain"
          ? "https://example.com/api/asset?file=hero.png"
          : ""
      )),
    };

    const pasteAllowed = fireEvent.paste(screen.getByPlaceholderText("Type to vibecode..."), {
      clipboardData,
    });

    expect(pasteAllowed).toBe(true);
    expect(props.onAddAttachment).not.toHaveBeenCalled();
    expect(screen.queryByText("Image URL attached")).toBeNull();
  });

  it("hides native permission controls until a model is selected", () => {
    const props = buildComposerProps({
      modelId: "",
      availableModelIds: ["opencode/openai/gpt-5.4"],
      sessionProvider: "opencode",
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    expect(screen.queryByRole("button", { name: "OpenCode permission mode" })).toBeNull();

    view.rerender(<AgentChatComposer {...props} modelId="opencode/openai/gpt-5.4" />);
    expect(screen.getByRole("button", { name: "OpenCode permission mode" })).toBeTruthy();
  });

  it("shows the prompt clipboard hint only while draft text is present", () => {
    const view = renderComposer({
      turnActive: false,
      draft: "Keep a rescue copy.",
      launchPromptClipboardEnabled: true,
    });

    expect(screen.getByText(/Prompt copies to clipboard on send/)).toBeTruthy();

    view.rerender(<AgentChatComposer {...buildComposerProps({ turnActive: false, draft: "" })} />);

    expect(screen.queryByText(/Prompt copies to clipboard on send/)).toBeNull();
  });

  it("shows the launch clipboard notice with an inline Setting control while draft text is present", () => {
    const onOpenLaunchPromptClipboardSettings = vi.fn();
    renderComposer({
      draft: "Recoverable launch prompt",
      turnActive: false,
      launchPromptClipboardEnabled: true,
      onOpenLaunchPromptClipboardSettings,
    });

    expect(screen.getByText(/Prompt copies to clipboard on send/)).toBeTruthy();

    const settingButton = screen.getByRole("button", { name: "Setting" });
    fireEvent.click(settingButton);
    expect(onOpenLaunchPromptClipboardSettings).toHaveBeenCalledTimes(1);

    // The notice stays visible (no focus gating) and keeps the inline Setting control.
    expect(screen.getByText(/Prompt copies to clipboard on send/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Setting" })).toBeTruthy();
  });

  it("hides the launch clipboard helper when the setting is disabled", () => {
    renderComposer({
      draft: "No helper",
      turnActive: false,
      launchPromptClipboardEnabled: false,
    });

    fireEvent.focus(screen.getByRole("textbox"));

    expect(screen.queryByText(/Prompt copies to clipboard on send/)).toBeNull();
  });

  it("hides the launch clipboard helper when the reminder setting is disabled", () => {
    renderComposer({
      draft: "Copy silently",
      turnActive: false,
      launchPromptClipboardEnabled: true,
      launchPromptClipboardNoticeEnabled: false,
    });

    fireEvent.focus(screen.getByRole("textbox"));

    expect(screen.queryByText(/Prompt copies to clipboard on send/)).toBeNull();
  });

  it("focuses the grid composer when the tile becomes active", () => {
    const props = buildComposerProps({
      layoutVariant: "grid-tile",
      composerMaxHeightPx: 128,
      isActive: false,
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });

    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(document.activeElement).not.toBe(textarea);

    view.rerender(<AgentChatComposer {...props} isActive />);

    expect(document.activeElement).toBe(textarea);
  });

  it("does not autofocus the grid composer when only hover state changes", () => {
    const props = buildComposerProps({
      layoutVariant: "grid-tile",
      composerMaxHeightPx: 128,
      isActive: false,
      shouldAutofocus: false,
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });

    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(document.activeElement).not.toBe(textarea);

    view.rerender(<AgentChatComposer {...props} isActive shouldAutofocus={false} />);

    expect(document.activeElement).not.toBe(textarea);
  });

  it("shows the parallel launch entry point when the draft surface enables it", () => {
    const onParallelChatModeChange = vi.fn();
    renderComposer({
      turnActive: false,
      draft: "",
      showParallelChatToggle: true,
      onParallelChatModeChange,
    });

    fireEvent.click(screen.getByRole("button", { name: "More composer controls" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /Parallel models/i }));

    expect(onParallelChatModeChange).toHaveBeenCalledWith(true);
  });

  it("disables parallel controls while a parallel launch is running", () => {
    renderComposer({
      turnActive: false,
      draft: "Ship it",
      parallelChatMode: true,
      parallelLaunchBusy: true,
      parallelLaunchStatus: "Creating child lanes…",
      parallelModelSlots: [
        { modelId: "openai/gpt-5.4", reasoningEffort: "high" },
        { modelId: "anthropic/claude-sonnet-5", reasoningEffort: "medium" },
        { modelId: "openai/gpt-5.4-mini", reasoningEffort: "low" },
      ],
    });

    expect((screen.getByRole("button", { name: "Single model" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Add model" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getAllByRole("button", { name: "Configure" })[0] as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getAllByRole("button", { name: "Remove" })[0] as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Creating child lanes…")).toBeTruthy();
  });

  it("marks the chips a selection intersects and clears the stale ones", async () => {
    const props = buildComposerProps({
      draft: "",
      turnActive: false,
      shouldAutofocus: false,
      iosElementContextItems: [makeIosContextItem("ios-1"), makeIosContextItem("ios-2")],
    });
    render(<AgentChatComposer {...props} />, { wrapper: ChatScope });

    const editor = screen.getByRole("textbox");
    const chips = () => Array.from(editor.querySelectorAll<HTMLElement>("[data-composer-chip]"));
    const selectedChipIds = () =>
      Array.from(editor.querySelectorAll<HTMLElement>("[data-composer-chip-selected]")).map((chip) => chip.dataset.iosContextId);
    await waitFor(() => expect(chips()).toHaveLength(2));

    editor.focus();
    const selection = window.getSelection();
    if (!selection) throw new Error("jsdom selection unavailable");
    const selectAll = document.createRange();
    selectAll.selectNodeContents(editor);
    selection.removeAllRanges();
    selection.addRange(selectAll);
    document.dispatchEvent(new Event("selectionchange"));

    await waitFor(() => expect(selectedChipIds()).toEqual(["ios-1", "ios-2"]));

    // Shrinking the selection onto the first chip must release the second one.
    const firstChipOnly = document.createRange();
    firstChipOnly.setStartBefore(chips()[0]);
    firstChipOnly.setEndAfter(chips()[0]);
    selection.removeAllRanges();
    selection.addRange(firstChipOnly);
    document.dispatchEvent(new Event("selectionchange"));

    await waitFor(() => expect(selectedChipIds()).toEqual(["ios-1"]));

    // Collapsing to a plain caret drops every mark.
    const caret = document.createRange();
    caret.setStart(editor, 0);
    caret.collapse(true);
    selection.removeAllRanges();
    selection.addRange(caret);
    document.dispatchEvent(new Event("selectionchange"));

    await waitFor(() => expect(selectedChipIds()).toEqual([]));
  });

  it("listens for selectionchange only while the rich composer is focused and holds a chip", async () => {
    const url = "https://github.com/arul28/ADE/pull/835";
    (window as any).ade = {
      agentChat: {
        resolveSmartLinkPreview: vi.fn().mockResolvedValue({
          url,
          provider: "github",
          kind: "github_pr",
          label: "arul28/ADE#835",
        }),
      },
    };
    const addSpy = vi.spyOn(document, "addEventListener");
    const removeSpy = vi.spyOn(document, "removeEventListener");
    const attachCount = () => addSpy.mock.calls.filter(([type]) => type === "selectionchange").length;
    const detachCount = () => removeSpy.mock.calls.filter(([type]) => type === "selectionchange").length;

    try {
      const props = buildComposerProps({ draft: url, turnActive: false, shouldAutofocus: false });
      const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
      const editor = screen.getByRole("textbox");
      await waitFor(() => expect(editor.querySelectorAll("[data-composer-chip]")).toHaveLength(1));

      // Chipped but unfocused: nothing global is attached.
      expect(attachCount()).toBe(0);

      editor.focus();
      expect(attachCount()).toBe(1);

      // Chip count drops to zero while still focused: the listener goes away.
      view.rerender(<AgentChatComposer {...props} draft="" />);
      await waitFor(() => {
        expect(editor.querySelectorAll("[data-composer-chip]")).toHaveLength(0);
        expect(detachCount()).toBe(1);
      });

      view.unmount();
      expect(detachCount()).toBe(attachCount());
    } finally {
      addSpy.mockRestore();
      removeSpy.mockRestore();
    }
  });

  it("keeps inline image chips in place by draft id when their paths change", async () => {
    const before = [
      { path: "/repo/.ade/attachments/one.png", type: "image" as const },
      { path: "/repo/.ade/attachments/two.png", type: "image" as const },
    ];
    const props = buildComposerProps({
      turnActive: false,
      draft: "Check [Image #1] and [Image #2]",
      attachments: before,
      attachmentDraftIds: ["id-1", "id-2"],
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
    const chips = () => Array.from(view.container.querySelectorAll<HTMLElement>("[data-composer-chip='attachment']"));

    await waitFor(() => expect(chips()).toHaveLength(2));
    const [first, second] = chips();
    expect(first!.dataset.composerAttachmentId).toBe("id-1");
    expect(second!.dataset.composerAttachmentId).toBe("id-2");
    expect(first!.dataset.composerAttachmentPath).toBe(before[0]!.path);

    // The same attachments, staged again at new paths (a machine switch, a saved annotation).
    const after = [
      { path: "/other/.ade/attachments/one.png", type: "image" as const },
      { path: "/repo/.ade/attachments/two-annotated.png", type: "image" as const },
    ];
    view.rerender(<AgentChatComposer {...props} attachments={after} attachmentDraftIds={["id-1", "id-2"]} />);

    await waitFor(() => expect(chips()[0]?.dataset.composerAttachmentPath).toBe(after[0]!.path));
    expect(chips()).toHaveLength(2);
    expect(chips()[0]).toBe(first);
    expect(chips()[1]).toBe(second);
    expect(second!.dataset.composerAttachmentPath).toBe(after[1]!.path);
    expect(first!.isConnected && second!.isConnected).toBe(true);
    expect(first!.dataset.composerChipText).toBe("[Image #1]");
    expect(second!.dataset.composerChipText).toBe("[Image #2]");
    // Never degraded to the plain-text label nor dropped from the draft.
    const looseText = Array.from(first!.parentElement!.childNodes)
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent ?? "")
      .join("");
    expect(looseText).not.toMatch(/image/i);
    const serialized = (props.onDraftChange as ReturnType<typeof vi.fn>).mock.calls.map((call) => String(call[0]));
    expect(serialized.every((text) => text.includes("[Image #1]") && text.includes("[Image #2]"))).toBe(true);
  });

  /**
   * The running chat's machine label. PR #968 redesigned the new-chat composer
   * and deleted this chip along the way, leaving no way to tell where a chat was
   * executing while typing into it. These lock the restored contract.
   */
  describe("machine chip", () => {
    const chip = (container: HTMLElement) =>
      container.querySelector('[data-chat-composer-machine-chip="readonly"]');

    it("names the remote machine a running chat is pinned to", () => {
      const { container } = renderComposer({
        sessionId: "session-1",
        composerMachineBinding: {
          kind: "remote",
          key: "remote:target-studio:project-a",
          targetId: "target-studio",
          runtimeName: "Arul's Mac Studio",
          projectId: "project-a",
          rootPath: "/repo-a",
          displayName: "Repo A",
        },
      });

      expect(chip(container)?.textContent).toContain("Arul's Mac Studio");
      expect(chip(container)?.getAttribute("aria-label")).toBe("Running on Arul's Mac Studio");
    });

    it("keeps the full accessible name for a remote machine label", () => {
      const machineName = "Arul's always-on Mac Studio in the office rack";
      const { container } = renderComposer({
        sessionId: "session-1",
        composerMachineBinding: {
          kind: "remote",
          key: "remote:target-studio:project-a",
          targetId: "target-studio",
          runtimeName: machineName,
          projectId: "project-a",
          rootPath: "/repo-a",
          displayName: "Repo A",
        },
      });

      const element = chip(container)!;
      expect(element.getAttribute("aria-label")).toBe(`Running on ${machineName}`);
    });

    it("names this computer when a running chat has no remote binding", () => {
      // A null binding is not "unknown" — it is local. The composer is one row
      // with nothing to contrast against, so unlike the sidebar it states the
      // machine even when the answer is "here".
      const { container } = renderComposer({
        sessionId: "session-1",
        composerMachineBinding: null,
      });

      expect(chip(container)?.textContent).toContain(THIS_MACHINE_NAME);
    });

    it("names the remote machine for a running session with model controls hidden", () => {
      const { container } = renderComposer({
        sessionId: "lead-session",
        hideModelControls: true,
        composerMachineBinding: {
          kind: "remote",
          key: "remote:target-studio:project-a",
          targetId: "target-studio",
          runtimeName: "Arul's Mac Studio",
          projectId: "project-a",
          rootPath: "/repo-a",
          displayName: "Repo A",
        },
      });

      expect(screen.queryByRole("button", { name: /Select model/i })).toBeNull();
      expect(chip(container)?.textContent).toContain("Arul's Mac Studio");
      expect(chip(container)?.getAttribute("aria-label")).toBe("Running on Arul's Mac Studio");
    });

    it("names the remote machine when the host hides model controls", () => {
      const { container } = renderComposer({
        sessionId: "embedded-session",
        hideModelControls: true,
        composerMachineBinding: {
          kind: "remote",
          key: "remote:target-studio:project-a",
          targetId: "target-studio",
          runtimeName: "Arul's Mac Studio",
          projectId: "project-a",
          rootPath: "/repo-a",
          displayName: "Repo A",
        },
      });

      expect(screen.queryByRole("button", { name: /Select model/i })).toBeNull();
      expect(chip(container)?.textContent).toContain("Arul's Mac Studio");
      expect(chip(container)?.getAttribute("aria-label")).toBe("Running on Arul's Mac Studio");
    });

    it("is read-only — moving a chat is the handoff flow's job, not a picker", () => {
      const { container } = renderComposer({
        sessionId: "session-1",
        composerMachineBinding: null,
      });

      const element = chip(container)!;
      expect(element.tagName).toBe("SPAN");
      expect(element.closest("button")).toBeNull();
      expect(element.getAttribute("aria-haspopup")).toBeNull();
    });

    it("stays out of a draft composer, where the launch shelf owns the choice", () => {
      // A draft has a CHOICE of machine, not a machine. Labelling it here would
      // either duplicate the shelf's picker or assert a default about to change.
      const { container } = renderComposer({ sessionId: null });
      expect(chip(container)).toBeNull();
    });
  });

  describe("compact context dial", () => {
    const usageViewModel = {
      provider: "codex",
      state: "measured" as const,
      contextWindow: 200_000,
      usedTokens: 160_000,
      inputTokens: 160_000,
      outputTokens: 500,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      reasoningTokens: null,
      totalTokens: null,
      ratio: 0.8,
      windowSource: "runtime" as const,
    };

    it("sends compact from the meter without submitting the unsent draft", () => {
      const onCompactContext = vi.fn();
      const view = renderComposer({
        turnActive: false,
        sessionProvider: "codex",
        usageViewModel,
        onCompactContext,
        draft: "keep this draft",
      });

      fireEvent.click(screen.getByRole("button", { name: "Context usage: 80% full. Compact context" }));
      expect(onCompactContext).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Compact now" }));
      expect(onCompactContext).toHaveBeenCalledTimes(1);
      expect(view.onSubmit).not.toHaveBeenCalled();
      expect(view.onDraftChange).not.toHaveBeenCalled();
    });

    it("disables compact while the turn is active", () => {
      const onCompactContext = vi.fn();
      renderComposer({
        turnActive: true,
        sessionProvider: "claude",
        usageViewModel,
        onCompactContext,
      });

      fireEvent.click(screen.getByRole("button", {
        name: "Context usage: 80% full. Wait for this turn to finish before compacting.",
      }));
      const button = screen.getByRole("button", { name: "Compact now" });
      expect(button).toHaveProperty("disabled", true);
      fireEvent.click(button);
      expect(onCompactContext).not.toHaveBeenCalled();
    });

    it("keeps the meter read-only for providers without /compact", () => {
      renderComposer({
        turnActive: false,
        sessionProvider: "cursor",
        usageViewModel: { ...usageViewModel, provider: "cursor" },
        onCompactContext: vi.fn(),
      });

      expect(screen.queryByRole("button", { name: /Compact context/i })).toBeNull();
      expect(screen.getByLabelText("Context usage: 80% full")).toBeTruthy();
    });

    it("follows the live session provider, not the model picker", () => {
      const onCompactContext = vi.fn();
      renderComposer({
        turnActive: false,
        sessionProvider: "claude",
        compactSessionProvider: "cursor",
        usageViewModel,
        onCompactContext,
      });
      expect(screen.queryByRole("button", { name: /Compact context/i })).toBeNull();

      cleanup();
      renderComposer({
        turnActive: false,
        sessionProvider: "cursor",
        compactSessionProvider: "claude",
        usageViewModel,
        onCompactContext,
      });
      expect(screen.getByRole("button", { name: "Context usage: 80% full. Compact context" })).toBeTruthy();
    });

    it("hides compact while the composer is locked on a subagent view", () => {
      renderComposer({
        turnActive: false,
        sessionProvider: "codex",
        usageViewModel,
        onCompactContext: vi.fn(),
        inputLockMessage: "Viewing Explore",
      });
      expect(screen.queryByRole("button", { name: /Compact context/i })).toBeNull();
      expect(screen.getByLabelText("Context usage: 80% full")).toBeTruthy();
    });
  });
});

/**
 * Cloud mode must never reroute a send to the local runtime. The pane cannot reach the
 * "eligible list is not empty but the draft's model is not on it" state, because its
 * auto-switch effect corrects it, so the rule is proved here at the boundary that
 * enforces it.
 */
describe("AgentChatComposer Cursor Cloud send blocking", () => {
  function cloudProps(overrides: Partial<ComponentProps<typeof AgentChatComposer>> = {}) {
    return {
      turnActive: false,
      sessionProvider: "cursor" as const,
      modelId: "cursor/composer-cloud",
      availableModelIds: ["cursor/composer-cloud"],
      draft: "Run this in the cloud.",
      cloudLaunch: {
        provider: "cursor" as const,
        canLaunch: true,
        active: true,
        modelReady: true,
        hasEligibleModels: true,
      },
      ...overrides,
    };
  }

  it("blocks the send and names the model when other cloud models exist", () => {
    const onSubmit = vi.fn();
    const onSubmitBlocked = vi.fn();
    const onSubmitToCloud = vi.fn();
    renderComposer(cloudProps({
      cloudLaunch: { ...cloudProps().cloudLaunch!, modelReady: false },
      onSubmit,
      onSubmitBlocked,
      onSubmitToCloud,
    }));

    expect((screen.getByRole("button", { name: "Send to Cursor Cloud" }) as HTMLButtonElement).disabled).toBe(true);
    // Enter bypasses the disabled button, so it is the path that could send locally.
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });

    expect(onSubmitBlocked).toHaveBeenCalledWith(CURSOR_CLOUD_MODEL_BLOCKED_MESSAGE);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onSubmitToCloud).not.toHaveBeenCalled();
  });

  it("names the unloaded catalog instead when there is no eligible model to choose", () => {
    const onSubmit = vi.fn();
    const onSubmitBlocked = vi.fn();
    const onSubmitToCloud = vi.fn();
    renderComposer(cloudProps({
      cloudLaunch: { ...cloudProps().cloudLaunch!, modelReady: false, hasEligibleModels: false },
      onSubmit,
      onSubmitBlocked,
      onSubmitToCloud,
    }));

    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });

    expect(onSubmitBlocked).toHaveBeenCalledWith(CURSOR_CLOUD_MODELS_NOT_LOADED_MESSAGE);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onSubmitToCloud).not.toHaveBeenCalled();
  });

  it("blocks an empty model id without a check of its own", () => {
    const onSubmit = vi.fn();
    const onSubmitBlocked = vi.fn();
    renderComposer(cloudProps({
      modelId: "",
      cloudLaunch: { ...cloudProps().cloudLaunch!, modelReady: false },
      onSubmit,
      onSubmitBlocked,
      onSubmitToCloud: vi.fn(),
    }));

    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });

    expect(onSubmitBlocked).toHaveBeenCalledWith(CURSOR_CLOUD_MODEL_BLOCKED_MESSAGE);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("sends to the cloud once the draft model is eligible", () => {
    const onSubmit = vi.fn();
    const onSubmitToCloud = vi.fn().mockReturnValue(true);
    renderComposer(cloudProps({
      cloudLaunch: cloudProps().cloudLaunch,
      onSubmit,
      onSubmitToCloud,
    }));

    expect((screen.getByRole("button", { name: "Send to Cursor Cloud" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });

    expect(onSubmitToCloud).toHaveBeenCalledWith("Run this in the cloud.");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it.each([
    {
      kind: "folded pasted prompt",
      attachment: { path: "/tmp/pasted-text.txt", type: "file" as const, intent: "user_prompt" as const },
      disabled: false,
    },
    {
      kind: "ordinary file",
      attachment: { path: "/tmp/notes.txt", type: "file" as const },
      disabled: true,
    },
  ])("uses only $kind as linked cloud steer content", ({ attachment, disabled }) => {
    renderComposer(cloudProps({
      turnActive: true,
      draft: "",
      attachments: [attachment],
      allowAttachmentOnlySubmit: true,
      cloudSessionLinked: true,
      cloudLaunch: { ...cloudProps().cloudLaunch!, canLaunch: false },
    }));

    expect((screen.getByRole("button", { name: "Send steer message" }) as HTMLButtonElement).disabled)
      .toBe(disabled);
  });
});

describe("resolveCloudSendBlock", () => {
  it("names the unloaded catalog first, then the ineligible model, then empty content", () => {
    expect(resolveCloudSendBlock({
      hasEligibleModels: false,
      modelReady: false,
      hasContent: false,
    })).toEqual({ reason: CURSOR_CLOUD_MODELS_NOT_LOADED_MESSAGE, notify: true });
    expect(resolveCloudSendBlock({
      hasEligibleModels: true,
      modelReady: false,
      hasContent: true,
    })).toEqual({ reason: CURSOR_CLOUD_MODEL_BLOCKED_MESSAGE, notify: true });
    expect(resolveCloudSendBlock({
      hasEligibleModels: true,
      modelReady: true,
      hasContent: false,
    })).toEqual({ reason: CURSOR_CLOUD_SEND_EMPTY_CONTENT_MESSAGE, notify: false });
  });

  it("lets a ready cloud send through", () => {
    expect(resolveCloudSendBlock({
      hasEligibleModels: true,
      modelReady: true,
      hasContent: true,
    })).toBeNull();
  });
});

describe("the OpenCode Fast chip reads the effort a launch sends", () => {
  afterEach(() => {
    replaceDynamicOpenCodeModelDescriptors([]);
  });

  it("disables Fast for the remembered effort the control shows, not only an explicit one", async () => {
    const model = {
      ...createDynamicOpenCodeModelDescriptor("", { openCodeProviderId: "openai", openCodeModelId: "gpt-5.4" }),
      reasoningTiers: ["low", "high"],
      serviceTiers: ["fast"],
      openCodeFast: { withoutEffort: { variant: "fast" }, byEffort: { low: { variant: "low-fast" } } },
    };
    replaceDynamicOpenCodeModelDescriptors([model]);
    renderComposer({
      sessionProvider: "opencode",
      modelId: model.id,
      availableModelIds: [model.id],
      // Nothing explicit: the control shows the family's remembered `high`,
      // and a launch sends `high`. OpenCode has no Fast route at high effort.
      reasoningEffort: null,
      effectiveReasoningEffort: "high",
      fastMode: false,
      onFastModeChange: vi.fn(),
    });

    fireEvent.click(document.querySelector("[data-model-picker-trigger]") as HTMLElement);
    const row = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(`[data-model-id="${model.id}"]`);
      if (!found) throw new Error("row not rendered");
      return found;
    });
    const chip = within(row).getByRole("button", { name: /Fast mode for/i }) as HTMLButtonElement;
    expect(chip.disabled).toBe(true);
    expect(chip.title).toBe(`OpenCode cannot run ${model.displayName} in Fast mode at high effort.`);
  });

  it("clears a launch account pick when the draft moves to another machine", async () => {
    const previousAde = (window as any).ade;
    const list = vi.fn(async (_args: { provider?: string }, pin?: OpenProjectBinding | null) => {
      if (pin?.key === "local:/repo-b") throw new Error("machine offline");
      return [{
        id: "codex-work",
        provider: "codex",
        label: "Work",
        signedIn: true,
        isDefault: true,
        account: { email: "work@example.com" },
      }];
    });
    (window as any).ade = {
      ...(previousAde ?? {}),
      providerInstances: { list },
    };
    try {
      const onLaunchAccountChange = vi.fn();
      const props = buildComposerProps({
        modelRuntimePin: CHAT_BINDING,
        launchAccountId: "codex-work",
        onLaunchAccountChange,
      });
      const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
      await waitFor(() => expect(list).toHaveBeenCalled());

      view.rerender(
        <AgentChatComposer
          {...props}
          modelRuntimePin={{
            ...CHAT_BINDING,
            key: "local:/repo-b",
            rootPath: "/repo-b",
            displayName: "repo-b",
          }}
        />,
      );

      await waitFor(() => expect(onLaunchAccountChange).toHaveBeenCalledWith(null));
    } finally {
      (window as any).ade = previousAde;
    }
  });

  it("clears a launch account pick when the draft switches provider", async () => {
    const previousAde = (window as any).ade;
    const list = vi.fn(async (args: { provider?: string }) => {
      if (args.provider === "claude") throw new Error("accounts offline");
      return [{
        id: "codex-work",
        provider: "codex",
        label: "Work",
        signedIn: true,
        isDefault: true,
        account: { email: "work@example.com" },
      }];
    });
    (window as any).ade = {
      ...(previousAde ?? {}),
      providerInstances: { list },
    };
    try {
      const onLaunchAccountChange = vi.fn();
      const props = buildComposerProps({
        modelRuntimePin: CHAT_BINDING,
        launchAccountId: "codex-work",
        onLaunchAccountChange,
      });
      const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });
      await waitFor(() => expect(list).toHaveBeenCalledWith(
        expect.objectContaining({ provider: "codex" }),
        expect.anything(),
      ));

      view.rerender(
        <AgentChatComposer
          {...props}
          modelId="anthropic/claude-sonnet-5"
          availableModelIds={["anthropic/claude-sonnet-5", "openai/gpt-5.4"]}
        />,
      );

      await waitFor(() => expect(onLaunchAccountChange).toHaveBeenCalledWith(null));
    } finally {
      (window as any).ade = previousAde;
    }
  });

  it("keeps the caret after a pasted DAEX link and never jumps to offset 0 when typing fast before draft catches up", async () => {
    const firstUrl = "https://ade-app.dev/open?type=session&id=11111111-1111-1111-1111-111111111111";
    const secondUrl = "https://ade-app.dev/open?type=session&id=22222222-2222-2222-2222-222222222222";
    const resolveSmartLinkPreview = vi.fn(async ({ url }: { url: string }) => ({
      url,
      provider: "ade" as const,
      kind: "ade_session" as const,
      label: "Chat link",
      title: "Chat link",
    }));
    (window as any).ade = { agentChat: { resolveSmartLinkPreview } };

    const emitted: string[] = [];
    const onDraftChange = vi.fn((next: string) => emitted.push(next));
    const initialDraft = `Check ${firstUrl} and also `;
    const props = buildComposerProps({
      draft: initialDraft,
      turnActive: false,
      onDraftChange,
    });
    const view = render(<AgentChatComposer {...props} />, { wrapper: ChatScope });

    const editor = await waitFor(() => {
      const el = screen.getByRole("textbox");
      if (!el.getAttribute("contenteditable")) throw new Error("rich editor not mounted");
      return el;
    });
    editor.focus();
    // Put caret at end of the paragraph text node after the first chip.
    const tailText = editor.lastChild as Text;
    expect(tailText.nodeType).toBe(Node.TEXT_NODE);
    const sel = window.getSelection()!;
    const endRange = document.createRange();
    endRange.setStart(tailText, tailText.textContent!.length);
    endRange.collapse(true);
    sel.removeAllRanges();
    sel.addRange(endRange);

    // Simulate Blink's execCommand("insertText") inserting the pasted URL at the caret and firing input.
    const originalExec = document.execCommand;
    document.execCommand = vi.fn((command: string, _ui?: boolean, value?: string) => {
      if (command !== "insertText" || typeof value !== "string") return false;
      const r = window.getSelection()!.getRangeAt(0);
      const inserted = document.createTextNode(value);
      r.insertNode(inserted);
      const after = document.createRange();
      after.setStart(inserted, inserted.textContent!.length);
      after.collapse(true);
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(after);
      fireEvent.input(editor, { inputType: "insertText" });
      return true;
    }) as typeof document.execCommand;

    try {
      fireEvent.paste(editor, {
        clipboardData: {
          files: [],
          items: [],
          getData: (type: string) => (type === "text/plain" ? secondUrl : ""),
        },
      });

      // Synchronously tokenized into a second chip (no 16ms rAF wait!) with caret right after it.
      const chips = editor.querySelectorAll<HTMLElement>("[data-composer-chip='smart-link']");
      expect(chips).toHaveLength(2);
      const pastedDraft = emitted[emitted.length - 1]!;
      expect(pastedDraft).toBe(`${initialDraft}${secondUrl}`);
      const postPasteRange = sel.getRangeAt(0);
      const secondChipIndex = Array.prototype.indexOf.call(editor.childNodes, chips[1]);
      expect(postPasteRange.startContainer).toBe(editor);
      expect(postPasteRange.startOffset).toBe(secondChipIndex + 1);

      // User types ", fast" BEFORE React commits the paste's `draft` prop.
      const fastNode = document.createTextNode(", fast");
      editor.appendChild(fastNode);
      const fastRange = document.createRange();
      fastRange.setStart(fastNode, fastNode.textContent!.length);
      fastRange.collapse(true);
      sel.removeAllRanges();
      sel.addRange(fastRange);
      fireEvent.input(editor, { inputType: "insertText" });

      // React now commits the 1-tick-older `pastedDraft`: it MUST NOT wipe the DOM or jump caret to offset 0!
      view.rerender(<AgentChatComposer {...props} draft={pastedDraft} />);

      expect(editor.querySelectorAll("[data-composer-chip='smart-link']")).toHaveLength(2);
      expect(editor.lastChild?.textContent).toBe(", fast");
      expect(sel.getRangeAt(0).startContainer).toBe(fastNode);
      expect(sel.getRangeAt(0).startOffset).toBe(", fast".length);
    } finally {
      document.execCommand = originalExec;
    }
  });

  it("promotes a plain textarea synchronously on smart-link paste with caret placed after the chip", async () => {
    const url = "https://ade-app.dev/open?type=session&id=33333333-3333-3333-3333-333333333333";
    (window as any).ade = {
      agentChat: {
        resolveSmartLinkPreview: vi.fn(async () => ({
          url,
          provider: "ade" as const,
          kind: "ade_session" as const,
          label: "Chat link",
          title: "Chat link",
        })),
      },
    };
    const Wrapper = () => {
      const [draft, setDraft] = useState("See ");
      return <AgentChatComposer {...buildComposerProps({ draft, turnActive: false, onDraftChange: setDraft })} />;
    };
    render(<Wrapper />, { wrapper: ChatScope });

    const textarea = screen.getByPlaceholderText("Type to vibecode...") as HTMLTextAreaElement;
    textarea.focus();
    const pasteAllowed = fireEvent.paste(textarea, {
      clipboardData: {
        files: [],
        items: [],
        getData: (type: string) => (type === "text/plain" ? url : ""),
      },
    });
    expect(pasteAllowed).toBe(true);
    // Microtasks run between Chromium's paste and input/change events: the pending smart-link paste flag must survive them.
    await Promise.resolve();
    const nextValue = `See ${url}`;
    fireEvent.change(textarea, { target: { value: nextValue, selectionStart: nextValue.length, selectionEnd: nextValue.length } });

    // Promoted immediately without needing requestAnimationFrame, with caret at the end after the chip.
    const editor = screen.getByRole("textbox");
    expect(editor.getAttribute("contenteditable")).toBe("true");
    const chip = editor.querySelector<HTMLElement>("[data-composer-chip='smart-link']");
    expect(chip).toBeTruthy();
    const sel = window.getSelection()!;
    expect(sel.rangeCount).toBe(1);
    const range = sel.getRangeAt(0);
    const chipIndex = Array.prototype.indexOf.call(editor.childNodes, chip);
    expect(range.startContainer).toBe(editor);
    expect(range.startOffset).toBe(chipIndex + 1);
  });
});
