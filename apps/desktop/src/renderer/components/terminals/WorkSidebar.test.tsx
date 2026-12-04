/* @vitest-environment jsdom */

import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AppControlContextItem,
  AppControlSession,
  BuiltInBrowserStatus,
  IosElementContextItem,
  IosSimulatorSession,
  LaneSummary,
  OpenProjectBinding,
  TerminalSessionSummary,
} from "../../../shared/types";
import { ADE_WORK_PTY_CONTEXT_INSERTED_EVENT } from "../../lib/workPtyContextEvents";
import { useAppStore, type WorkSidebarTab } from "../../state/appStore";
import { WorkSidebar, type WorkSidebarContextTarget } from "./WorkSidebar";
import { NativeToolFeedsProvider } from "./NativeToolFeedsContext";
import { makeBuiltInBrowserStatus } from "../chat/__fixtures__/builtInBrowserStatus";

const originalNavigatorPlatform = Object.getOwnPropertyDescriptor(window.navigator, "platform");

vi.mock("../apple/AppleDevicePane", async () => {
  const React = await import("react");
  return {
    AppleDevicePane: (props: {
      sessionId: string | null;
      controlDisabledReason?: string | null;
      ignoreChatOwnership?: boolean;
      onAddAttachment?: (attachment: { path: string; type: "image" }) => void;
      onAddContext?: (item: IosElementContextItem) => void;
      onInsertDraft?: (text: string) => void;
    }) => React.createElement("div", {
      "data-testid": "ios-panel",
      "data-session-id": props.sessionId ?? "",
      "data-control-disabled": props.controlDisabledReason ?? "",
      "data-ignore-chat-ownership": props.ignoreChatOwnership ? "true" : "false",
    }, [
      React.createElement("button", {
        key: "context",
        type: "button",
        disabled: !props.onAddContext,
        onClick: () => props.onAddContext?.(iosContextItem),
      }, "Add iOS context"),
      React.createElement("button", {
        key: "attachment",
        type: "button",
        disabled: !props.onAddAttachment,
        onClick: () => props.onAddAttachment?.({ path: ".ade/artifacts/ios.png", type: "image" }),
      }, "Add iOS attachment"),
      React.createElement("button", {
        key: "draft",
        type: "button",
        disabled: !props.onInsertDraft,
        onClick: () => props.onInsertDraft?.("inspect this iOS screen"),
      }, "Insert iOS draft"),
    ]),
  };
});

vi.mock("../chat/ChatAppControlPanel", async () => {
  const React = await import("react");
  return {
    ChatAppControlPanel: (props: {
      sessionId: string | null;
      controlDisabledReason?: string | null;
      onAddContext?: (item: AppControlContextItem) => void;
    }) => React.createElement("div", {
      "data-testid": "app-control-panel",
      "data-session-id": props.sessionId ?? "",
      "data-control-disabled": props.controlDisabledReason ?? "",
    },
      React.createElement("button", {
        type: "button",
        disabled: !props.onAddContext,
        onClick: () => props.onAddContext?.(appControlContextItem),
      }, "Add App Control context"),
    ),
  };
});

vi.mock("../chat/ChatBuiltInBrowserPanel", async () => {
  const React = await import("react");
  return {
    ChatBuiltInBrowserPanel: (props: {
      sessionId: string | null;
      onAddAttachment?: (attachment: { path: string; type: "image" }) => void;
      onAddContext?: (item: unknown) => void;
      onInsertDraft?: (text: string) => void;
    }) => React.createElement("div", { "data-testid": "browser-panel", "data-session-id": props.sessionId ?? "" }, [
      React.createElement("button", {
        key: "context",
        type: "button",
        disabled: !props.onAddContext,
        onClick: () => props.onAddContext?.({
          kind: "built_in_browser_element",
          id: "browser-context-1",
          componentId: "button.submit",
          label: "Submit",
          selector: "button.submit",
          frame: { x: 1, y: 2, width: 30, height: 12 },
          metadata: { label: "Submit", selector: "button.submit" },
          selectedAt: "2026-05-13T00:00:00.000Z",
        }),
      }, "Add Browser context"),
      React.createElement("button", {
        key: "attachment",
        type: "button",
        disabled: !props.onAddAttachment,
        onClick: () => props.onAddAttachment?.({ path: ".ade/artifacts/browser.png", type: "image" }),
      }, "Add Browser attachment"),
      React.createElement("button", {
        key: "draft",
        type: "button",
        disabled: !props.onInsertDraft,
        onClick: () => props.onInsertDraft?.("inspect this browser state"),
      }, "Insert Browser draft"),
    ]),
  };
});

vi.mock("../chat/ChatTerminalDrawer", async () => {
  const React = await import("react");
  return {
    ChatTerminalDrawer: (props: {
      laneId: string;
      chatSessionId?: string | null;
      open: boolean;
    }) => React.createElement("div", {
      "data-testid": "chat-terminal-drawer",
      "data-lane-id": props.laneId,
      "data-chat-session-id": props.chatSessionId ?? "",
      "data-open": props.open ? "true" : "false",
    }),
  };
});

vi.mock("../files/FilesTab", async () => {
  const React = await import("react");
  return { FilesTab: () => React.createElement("div", null, "Files") };
});

vi.mock("../lanes/LaneDiffPane", async () => {
  const React = await import("react");
  return { LaneDiffPane: () => React.createElement("div", null, "Diff") };
});

vi.mock("../lanes/LaneGitActionsPane", async () => {
  const React = await import("react");
  return { LaneGitActionsPane: () => React.createElement("div", null, "Git") };
});

vi.mock("../ui/SmartTooltip", async () => {
  const React = await import("react");
  return { SmartTooltip: ({ children }: { children: unknown }) => React.createElement(React.Fragment, null, children as never) };
});

const lane: LaneSummary = {
  id: "lane-1",
  name: "Lane 1",
  laneType: "worktree",
  baseRef: "main",
  branchRef: "feature/test",
  worktreePath: "/repo",
  isEditProtected: false,
  status: {
    dirty: false,
    ahead: 0,
    behind: 0,
    remoteBehind: 0,
    rebaseInProgress: false,
  },
  createdAt: "2026-05-13T00:00:00.000Z",
  color: null,
  icon: null,
  tags: [],
};

const laneTwo: LaneSummary = {
  ...lane,
  id: "lane-2",
  name: "Lane 2",
  branchRef: "feature/other",
  worktreePath: "/repo-two",
};

const activeSession: TerminalSessionSummary = {
  id: "session-1",
  laneId: "lane-1",
  laneName: "Lane 1",
  ptyId: "pty-1",
  tracked: true,
  pinned: false,
  goal: null,
  toolType: "claude",
  title: "Claude Code",
  status: "running",
  startedAt: "2026-05-13T00:00:00.000Z",
  endedAt: null,
  exitCode: null,
  transcriptPath: "/tmp/transcript",
  headShaStart: null,
  headShaEnd: null,
  lastOutputPreview: null,
  summary: null,
  runtimeState: "running",
  resumeCommand: null,
};

const otherLaneAppControlSession: AppControlSession = {
  id: "app-control-session-2",
  appKind: "electron",
  label: "Other lane app",
  projectRoot: "/repo-two",
  laneId: "lane-2",
  cwd: "/repo-two",
  command: "npm run dev",
  pid: 123,
  terminalSessionId: "term-2",
  terminalPtyId: "pty-2",
  cdpPort: 9222,
  cdpEndpoint: "http://127.0.0.1:9222",
  cdpTargetId: "target-2",
  provider: "cdp",
  driver: "cdp",
  chatSessionId: "chat-2",
  startedAt: "2026-05-13T00:00:00.000Z",
  connectedAt: "2026-05-13T00:00:01.000Z",
  status: "connected",
  lastError: null,
  lastObservationId: null,
  lastTraceEntryId: null,
};

const otherLaneIosSession: IosSimulatorSession = {
  id: "ios-session-2",
  deviceUdid: "device-2",
  deviceName: "iPhone 16",
  bundleId: "com.example.app",
  appName: "Example",
  appBundlePath: null,
  targetId: null,
  projectRoot: "/repo-two",
  laneId: "lane-2",
  chatSessionId: "chat-2",
  mode: "live",
  bridgeUrl: null,
  startedAt: "2026-05-13T00:00:00.000Z",
  claimedAt: "2026-05-13T00:00:01.000Z",
};

const iosContextItem: IosElementContextItem = {
  kind: "ios_element",
  id: "ios-context-1",
  componentId: "ContentView/Continue",
  sourceFile: "ContentView.swift",
  sourceLine: 12,
  frame: { x: 1, y: 2, width: 3, height: 4 },
  metadata: { label: "Continue", role: "Button" },
  screenshotDataUrl: null,
  selectedAt: "2026-05-13T00:00:00.000Z",
};

const appControlContextItem: AppControlContextItem = {
  kind: "app_control_element",
  id: "app-context-1",
  appKind: "electron",
  sessionId: "app-control-session-1",
  provider: "cdp",
  componentId: "Run button",
  sourceFile: "src/App.tsx",
  sourceLine: 42,
  frame: { x: 10, y: 20, width: 30, height: 40 },
  metadata: { label: "Run", selector: "button.run" },
  screenshotDataUrl: null,
  selectedAt: "2026-05-13T00:00:00.000Z",
};

const defaultBrowserStatus: BuiltInBrowserStatus = makeBuiltInBrowserStatus({
  attached: false,
  collectionKey: "window",
  visible: false,
  bounds: { x: 0, y: 0, width: 0, height: 0 },
  activeTabId: null,
  tabs: [],
  url: null,
  title: null,
});

function installAdeMock(options: {
  appControlSession?: AppControlSession | null;
  iosSession?: IosSimulatorSession | null;
  /** The lane's Apple device, which is what the tools card names. */
  laneDevice?: { udid: string; name: string } | null;
  browserStatus?: BuiltInBrowserStatus | null;
} = {}) {
  const terminalWrite = vi.fn().mockResolvedValue({ ok: true });
  const resumeSession = vi.fn().mockResolvedValue({ ok: true });
  Object.defineProperty(window, "ade", {
    configurable: true,
    value: {
      appControl: {
        getStatus: vi.fn().mockResolvedValue({ activeSession: options.appControlSession ?? null }),
        onEvent: vi.fn(() => () => {}),
      },
      builtInBrowser: {
        getStatus: vi.fn().mockResolvedValue(options.browserStatus ?? defaultBrowserStatus),
        onEvent: vi.fn(() => () => {}),
        stopInspect: vi.fn().mockResolvedValue(undefined),
        setBounds: vi.fn().mockResolvedValue(undefined),
      },
      iosSimulator: {
        getStatus: vi.fn().mockResolvedValue({
          supported: true,
          activeSession: options.iosSession ?? null,
        }),
        // The tools card reads the LANE's device, not the app session.
        deviceList: vi.fn().mockResolvedValue({
          installed: options.laneDevice
            ? [{
              udid: options.laneDevice.udid,
              name: options.laneDevice.name,
              runtime: "iOS 26.2",
              state: "Booted",
              isAvailable: true,
              family: "iphone",
              deviceTypeIdentifier: null,
            }]
            : [],
          lane: options.laneDevice
            ? {
              laneId: "lane-1",
              udid: options.laneDevice.udid,
              name: options.laneDevice.name,
              origin: "attached",
              family: "iphone",
              runtime: "iOS 26.2",
              createdAt: new Date(0).toISOString(),
              templateUdid: null,
            }
            : null,
        }),
        onEvent: vi.fn(() => () => {}),
      },
      terminal: {
        write: terminalWrite,
      },
      pty: {
        resumeSession,
      },
    },
  });
  return { terminalWrite, resumeSession };
}

/**
 * The feeds come from the page's provider in production; the pane opens no
 * subscriptions of its own, so every render site here has to supply the owner.
 */
/** The machine the lane lives on: the pane's tools read and act there. */
const LANE_PIN: OpenProjectBinding = { kind: "local", key: "local:/repo", rootPath: "/repo", displayName: "repo" };
/** Another computer: the remote sessions below run there. */
const STUDIO_PIN: OpenProjectBinding = {
  kind: "remote",
  key: "remote:target-1:project-1",
  targetId: "target-1",
  runtimeName: "Mac Studio",
  projectId: "project-1",
  rootPath: "/repo",
  displayName: "Repo",
};

function withFeeds(runtimePin: OpenProjectBinding | null, children: ReactNode) {
  return (
    <MemoryRouter>
      <NativeToolFeedsProvider active runtimePin={runtimePin}>
        {children}
      </NativeToolFeedsProvider>
    </MemoryRouter>
  );
}

function renderSidebar(args: {
  tab: WorkSidebarTab | null;
  contextTarget: WorkSidebarContextTarget | null;
  contextDisabledReason?: string | null;
  laneId?: string;
  lanes?: LaneSummary[];
  activeSession?: TerminalSessionSummary | null;
  onTabChange?: (tab: WorkSidebarTab | null) => void;
  runtimePin?: OpenProjectBinding | null;
}) {
  const runtimePin = args.runtimePin === undefined ? LANE_PIN : args.runtimePin;
  return render(withFeeds(runtimePin, (
    <WorkSidebar
      active
      laneId={args.laneId ?? "lane-1"}
      lanes={args.lanes ?? [lane]}
      activeSession={args.activeSession === undefined ? activeSession : args.activeSession}
      tool={args.tab}
      onToolChange={args.onTabChange ?? vi.fn()}
      onClose={vi.fn()}
      contextTarget={args.contextTarget}
      contextDisabledReason={args.contextDisabledReason ?? null}
      runtimePin={runtimePin}
    />
  )));
}

/** A picker card, found by the tool name it renders. */
function cardFor(label: string): HTMLButtonElement {
  const heading = screen.getByText(label);
  const card = heading.closest("button");
  if (!card) throw new Error(`No picker card for ${label}`);
  return card as HTMLButtonElement;
}

describe("WorkSidebar context targets", () => {
  // The iOS tool waits for both iPhone panes' code (\`gatedWorkTool\`); the
  // cloud pane is real here, and its cold import in a busy CI shard outran the
  // 5 s waits below. Loading it once up front keeps those waits about render.
  beforeAll(async () => {
    await import("../apple/CloudIphonePanel");
  }, 60_000);

  beforeEach(() => {
    Object.defineProperty(window.navigator, "platform", {
      configurable: true,
      value: "MacIntel",
    });
    installAdeMock();
  });

  afterEach(() => {
    cleanup();
    useAppStore.setState({ project: null, projectBinding: null } as any);
    delete (window as unknown as { ade?: unknown }).ade;
    if (originalNavigatorPlatform) {
      Object.defineProperty(window.navigator, "platform", originalNavigatorPlatform);
    }
    vi.restoreAllMocks();
  });

  it("passes chat session ids into iOS and App Control panels and dispatches chat events", async () => {
    const received: unknown[] = [];
    window.addEventListener("ade:agent-chat:add-ios-context", (event) => {
      received.push((event as CustomEvent).detail);
    });
    renderSidebar({ tab: "ios", contextTarget: { kind: "chat", sessionId: "chat-1" } });

    // A tool's panel loads on first use (`gatedWorkTool`), so it appears once
    // its code is in.
    expect((await screen.findByTestId("ios-panel", {}, { timeout: 5_000 })).getAttribute("data-session-id")).toBe("chat-1");
    expect(((await screen.findByText("Add iOS attachment", {}, { timeout: 5_000 })) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText("Add iOS context"));

    expect(received).toEqual([expect.objectContaining({
      sessionId: "chat-1",
      item: expect.objectContaining({ id: "ios-context-1" }),
    })]);

    cleanup();
    renderSidebar({ tab: "app-control", contextTarget: { kind: "chat", sessionId: "chat-1" } });

    expect((await screen.findByTestId("app-control-panel")).getAttribute("data-session-id")).toBe("chat-1");
  });

  it("renders the attached terminal panel for running CLI session owners", async () => {
    renderSidebar({
      tab: "terminal",
      activeSession: { ...activeSession, id: "term-1", toolType: "codex" },
      contextTarget: { kind: "pty", sessionId: "term-1", ptyId: "pty-1", toolType: "codex" },
    });

    const drawer = await screen.findByTestId("chat-terminal-drawer", {}, { timeout: 5_000 });
    expect(drawer.getAttribute("data-lane-id")).toBe("lane-1");
    expect(drawer.getAttribute("data-chat-session-id")).toBe("term-1");
    expect(drawer.getAttribute("data-open")).toBe("true");
  });

  it("renders the attached terminal panel for chat owners", async () => {
    renderSidebar({
      tab: "terminal",
      activeSession: { ...activeSession, id: "chat-1", toolType: "claude-chat" },
      contextTarget: { kind: "chat", sessionId: "chat-1" },
    });

    expect((await screen.findByTestId("chat-terminal-drawer", {}, { timeout: 5_000 })).getAttribute("data-chat-session-id")).toBe("chat-1");
  });

  it("offers an ended CLI session the one action that brings its shells back", async () => {
    const { resumeSession } = installAdeMock();
    renderSidebar({
      tab: "terminal",
      activeSession: { ...activeSession, status: "completed" },
      contextTarget: null,
    });

    // One row, not a five-element column: what ended, and the two things you
    // can do about it. The paragraph explaining what "ended" means and the
    // `ade terminal` hint were both saying things the header already says.
    const card = screen.getByTestId("terminal-ended-card");
    expect(card.textContent).toMatch(/ended$|ended/);
    expect(screen.queryByText("ade terminal")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Resume/ }));
    await waitFor(() => expect(resumeSession).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: activeSession.id }),
      LANE_PIN,
    ));
  });

  it("does not offer Resume for an ended shell", async () => {
    installAdeMock();
    renderSidebar({
      tab: "terminal",
      activeSession: { ...activeSession, toolType: "shell", status: "completed" },
      contextTarget: null,
    });

    const card = await screen.findByTestId("terminal-ended-card", {}, { timeout: 5_000 });
    expect(card.textContent).toMatch(/ended/);
    expect(within(card).queryByRole("button", { name: /Resume/ })).toBeNull();
    expect(within(card).getByRole("button", { name: "Close" })).toBeTruthy();
  });

  it("keeps a lane with no owning session on the same warm empty state", () => {
    installAdeMock();
    renderSidebar({ tab: "terminal", activeSession: null, contextTarget: null });

    expect(screen.getByText("Start a shell in this lane")).toBeTruthy();
    // One line and nothing else — no paragraph, no `ade terminal` hint.
    expect(screen.queryByText("ade terminal")).toBeNull();
  });

  it("writes formatted context to active PTY targets instead of dispatching chat events", async () => {
    const { terminalWrite } = installAdeMock();
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    const inserted: unknown[] = [];
    window.addEventListener(ADE_WORK_PTY_CONTEXT_INSERTED_EVENT, (event) => {
      inserted.push((event as CustomEvent).detail);
    });

    renderSidebar({
      tab: "ios",
      contextTarget: { kind: "pty", sessionId: "term-1", ptyId: "pty-1", toolType: "claude" },
    });

    expect(screen.getByTestId("ios-panel").getAttribute("data-session-id")).toBe("");
    fireEvent.click(screen.getByText("Add iOS context"));

    await waitFor(() => expect(terminalWrite).toHaveBeenCalledTimes(1));
    expect(terminalWrite).toHaveBeenCalledWith({
      terminalId: "term-1",
      ptyId: "pty-1",
      data: expect.stringContaining("\x1b[200~"),
    }, LANE_PIN);
    expect(terminalWrite.mock.calls[0]?.[0].data).toContain("iOS visual inspect context attached by the user.");
    expect(terminalWrite.mock.calls[0]?.[0].data).toContain("Continue");
    expect(dispatchSpy).not.toHaveBeenCalledWith(expect.objectContaining({ type: "ade:agent-chat:add-ios-context" }));
    await waitFor(() => expect(inserted).toEqual([expect.objectContaining({
      sessionId: "term-1",
      ptyId: "pty-1",
      toolType: "claude",
      kind: "ios",
    })]));
  });

  it("inserts screenshot attachment paths immediately for PTY targets", async () => {
    const { terminalWrite } = installAdeMock();
    renderSidebar({
      tab: "browser",
      contextTarget: { kind: "pty", sessionId: "term-1", ptyId: "pty-1", toolType: "codex" },
    });

    // The browser panel loads on first use here (`gatedWorkTool`).
    fireEvent.click(await screen.findByText("Add Browser attachment", {}, { timeout: 5_000 }));

    await waitFor(() => expect(terminalWrite).toHaveBeenCalledTimes(1));
    expect(terminalWrite.mock.calls[0]?.[0].data).toContain(".ade/artifacts/browser.png");
    expect(terminalWrite.mock.calls[0]?.[0].data).not.toContain("base64");
  });

  it("withholds the context callbacks — and says nothing about it — with no target", () => {
    renderSidebar({
      tab: "ios",
      contextTarget: null,
      contextDisabledReason: "This shell cannot receive inserted context.",
    });

    expect(screen.getByTestId("ios-panel")).toBeTruthy();
    // The pane does not narrate a capability it simply does not have here: the
    // panels drop the controls that depend on it instead of explaining their
    // absence in a bar above controls you can still see.
    expect(screen.queryByText(/cannot receive inserted context/)).toBeNull();
    expect((screen.getByText("Add iOS context") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByText("Add iOS attachment") as HTMLButtonElement).disabled).toBe(true);
  });

  it("dispatches draft target events without faking a chat session", () => {
    const received: unknown[] = [];
    window.addEventListener("ade:agent-chat:add-ios-context", (event) => {
      received.push((event as CustomEvent).detail);
    });

    renderSidebar({
      tab: "ios",
      contextTarget: {
        kind: "draft",
        draftTargetId: "work:draft:lane-1:chat",
        laneId: "lane-1",
        draftKind: "chat",
      },
    });

    expect(screen.getByTestId("ios-panel").getAttribute("data-session-id")).toBe("");
    expect((screen.getByText("Add iOS context") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByText("Add iOS context"));

    expect(received).toEqual([expect.objectContaining({
      draftTargetId: "work:draft:lane-1:chat",
      laneId: "lane-1",
      draftKind: "chat",
      item: expect.objectContaining({ id: "ios-context-1" }),
    })]);
    expect(received[0]).not.toHaveProperty("sessionId");
  });

  // App Control keeps one session per lane, so another lane's app is that
  // lane's, never a claim on this lane's pane.
  it("never claims App Control for another lane, and keeps Work controls usable", async () => {
    const { terminalWrite } = installAdeMock({ appControlSession: otherLaneAppControlSession });

    renderSidebar({
      tab: "app-control",
      contextTarget: { kind: "pty", sessionId: "term-1", ptyId: "pty-1", toolType: "claude" },
      lanes: [lane, laneTwo],
    });

    expect(await screen.findByTestId("app-control-panel")).toBeTruthy();
    expect(screen.queryByText(/App Control view is claimed by/)).toBeNull();
    expect(screen.getByTestId("app-control-panel").getAttribute("data-control-disabled")).toBe("");
    expect((screen.getByText("Add App Control context") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByText("Add App Control context"));
    await waitFor(() => expect(terminalWrite).toHaveBeenCalledTimes(1));
  });

  it("never claims Apple Development for another lane, because a lane owns a device and not the pane", async () => {
    const { terminalWrite } = installAdeMock({ iosSession: otherLaneIosSession });

    renderSidebar({
      tab: "ios",
      contextTarget: { kind: "pty", sessionId: "term-1", ptyId: "pty-1", toolType: "claude" },
      lanes: [lane, laneTwo],
    });

    expect(await screen.findByTestId("ios-panel")).toBeTruthy();
    // The picker states ownership per DEVICE. A pane-level claim said the view
    // was second-hand while the page below offered every free simulator.
    expect(screen.queryByText(/Apple Development view is claimed by/)).toBeNull();
    expect(screen.getByTestId("ios-panel").getAttribute("data-control-disabled")).toBe("");
    expect(screen.getByTestId("ios-panel").getAttribute("data-ignore-chat-ownership")).toBe("true");
    expect((screen.getByText("Add iOS context") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByText("Add iOS context"));
    await waitFor(() => expect(terminalWrite).toHaveBeenCalledTimes(1));
  });

  it("does not assign Browser ownership from the currently visible lane", async () => {
    installAdeMock();

    renderSidebar({
      tab: "browser",
      laneId: "lane-2",
      lanes: [lane, laneTwo],
      activeSession: { ...activeSession, laneId: "lane-2", laneName: "Lane 2" },
      contextTarget: { kind: "pty", sessionId: "term-2", ptyId: "pty-2", toolType: "claude" },
    });

    await waitFor(() => expect(screen.queryByText(/This Browser view is claimed/)).toBeNull());
    expect((screen.getByText("Add Browser context") as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByText("Add Browser attachment") as HTMLButtonElement).disabled).toBe(false);
  });

  it("does not show a view-level Browser warning for another lane's active tab", async () => {
    installAdeMock({
      browserStatus: {
        ...defaultBrowserStatus,
        ownerLaneId: "lane-1",
        ownerChatSessionId: "session-1",
        ownerClaimedAt: "2026-05-13T00:00:00.000Z",
        ownerLeaseExpiresAt: "2026-05-13T00:10:00.000Z",
      },
    });

    renderSidebar({
      tab: "browser",
      laneId: "lane-2",
      lanes: [lane, laneTwo],
      activeSession: { ...activeSession, laneId: "lane-2", laneName: "Lane 2" },
      contextTarget: { kind: "pty", sessionId: "term-2", ptyId: "pty-2", toolType: "claude" },
    });

    await waitFor(() => expect(screen.queryByText(/This Browser view is claimed/)).toBeNull());
    expect((screen.getByText("Add Browser context") as HTMLButtonElement).disabled).toBe(false);
  });

  it("returns to the picker on Escape and parks the browser view on the way out", async () => {
    installAdeMock({});
    const onTabChange = vi.fn();
    const { container } = renderSidebar({
      tab: "browser",
      contextTarget: { kind: "chat", sessionId: "chat-1" },
      onTabChange,
    });

    expect(screen.getByTestId("browser-panel")).toBeTruthy();
    fireEvent.keyDown(container.querySelector("aside")!, { key: "Escape" });

    expect(onTabChange).toHaveBeenCalledWith(null);
    await waitFor(() => {
      expect(window.ade.builtInBrowser.setBounds).toHaveBeenCalledWith(
        expect.objectContaining({ visible: false }),
      );
    });
  });

  it("offers an activity dot for another lane-usable tool that is live", async () => {
    installAdeMock({
      iosSession: { ...otherLaneIosSession, laneId: "lane-1", deviceName: "iPhone 17 Pro" },
      laneDevice: { udid: "pro", name: "iPhone 17 Pro" },
    });
    const onTabChange = vi.fn();
    renderSidebar({ tab: "git", contextTarget: { kind: "chat", sessionId: "chat-1" }, onTabChange });

    const dot = await screen.findByRole("button", {
      name: "Switch to Apple Development — iPhone 17 Pro · Running",
    });
    fireEvent.click(dot);
    expect(onTabChange).toHaveBeenCalledWith("ios");
  });

  it("hides the browser view for the pinned checkout, not the tab's project", async () => {
    installAdeMock({});
    useAppStore.setState({
      project: { rootPath: "/repo-one", name: "Repo One" },
    } as any);
    const browser = window.ade.builtInBrowser;
    const pin = {
      kind: "local" as const,
      key: "local:/repo-two",
      rootPath: "/repo-two",
      displayName: "Repo Two",
    };

    const sidebar = (sidebarPin: typeof pin) => withFeeds(sidebarPin, (
      <WorkSidebar
        active
        laneId="lane-1"
        lanes={[lane]}
        activeSession={activeSession}
        tool="browser"
        onToolChange={vi.fn()}
        onClose={vi.fn()}
        contextTarget={{ kind: "chat", sessionId: "chat-1" }}
        contextDisabledReason={null}
        runtimePin={sidebarPin}
      />
    ));
    const { rerender } = render(sidebar({ ...pin, rootPath: "/repo-zero", key: "local:/repo-zero" }));

    // The pane's root changing while the browser stays open (a binding rebuilt
    // on a reconnect) is not a leave: the pane must not hide the view itself.
    // Only the panel moves its own placement, with its pin as the second
    // argument; the pane's out-of-band hide is the one-argument call.
    rerender(sidebar(pin));
    const paneHides = () => vi.mocked(browser.setBounds).mock.calls.filter(
      (call: unknown[]) => call.length === 1 && (call[0] as { visible?: boolean }).visible === false,
    );
    await waitFor(() => {
      expect(browser.getStatus).toHaveBeenCalledWith({ projectRoot: "/repo-two" }, pin);
    });
    expect(paneHides()).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Back to tools" }));

    await waitFor(() => {
      expect(browser.setBounds).toHaveBeenCalledWith(expect.objectContaining({
        projectRoot: "/repo-two",
        visible: false,
      }));
    });
    expect(browser.stopInspect).toHaveBeenCalledWith({ projectRoot: "/repo-two" });
    expect(browser.setBounds).not.toHaveBeenCalledWith(expect.objectContaining({
      projectRoot: "/repo-one",
    }));
  });

  it("stays on the Apple panel for a remote session instead of falling back to the picker", async () => {
    const onTabChange = vi.fn();
    useAppStore.setState({ projectBinding: STUDIO_PIN } as any);

    renderSidebar({
      tab: "ios",
      contextTarget: { kind: "chat", sessionId: "chat-1" },
      runtimePin: STUDIO_PIN,
      onTabChange,
    });

    expect(onTabChange).not.toHaveBeenCalled();
    expect(screen.getByTestId("ios-panel")).toBeTruthy();
    await waitFor(() => expect(window.ade.iosSimulator.getStatus).toHaveBeenCalledWith(STUDIO_PIN));
  });

  it("offers Apple and App Control on a remote session's tool picker", () => {
    useAppStore.setState({ projectBinding: STUDIO_PIN } as any);

    renderSidebar({
      tab: null,
      contextTarget: { kind: "chat", sessionId: "chat-1" },
      runtimePin: STUDIO_PIN,
    });

    // Work tools follow the session's machine, so nothing here is gated on the
    // tab's binding; Apple additionally follows the runtime's `supported`, and
    // this remote runtime is a Mac.
    expect(cardFor("Git").disabled).toBe(false);
    expect(cardFor("Files").disabled).toBe(false);
    expect(cardFor("Terminal").disabled).toBe(false);
    expect(cardFor("Apple Simulators").disabled).toBe(false);
    expect(cardFor("App Control").disabled).toBe(false);
    expect(cardFor("Browser").disabled).toBe(false);
    expect(screen.queryByText("Runs on this computer only")).toBeNull();
  });

  it("opens the browser on a remote project rather than falling back to the picker", async () => {
    const onTabChange = vi.fn();
    useAppStore.setState({ projectBinding: STUDIO_PIN } as any);

    renderSidebar({
      tab: "browser",
      contextTarget: { kind: "chat", sessionId: "chat-1" },
      runtimePin: STUDIO_PIN,
      onTabChange,
    });

    expect(screen.getByTestId("browser-panel")).toBeTruthy();
    await waitFor(() => expect(window.ade.builtInBrowser.getStatus).toHaveBeenCalledWith(expect.anything(), STUDIO_PIN));
    expect(onTabChange).not.toHaveBeenCalledWith(null);
  });

  it("closes the Apple tab when the bound runtime is not a Mac", async () => {
    window.ade.iosSimulator.getStatus = vi.fn().mockResolvedValue({
      supported: false,
      activeSession: null,
    });
    const onTabChange = vi.fn();

    renderSidebar({
      tab: "ios",
      contextTarget: { kind: "chat", sessionId: "chat-1" },
      onTabChange,
    });

    await waitFor(() => expect(onTabChange).toHaveBeenCalledWith(null));
    expect(cardFor("App Control").disabled).toBe(false);
    expect(cardFor("Browser").disabled).toBe(false);
    await waitFor(() => expect(onTabChange).toHaveBeenCalledWith(null));
    expect(window.ade.iosSimulator.getStatus).toHaveBeenCalled();
  });

  it("keeps the Apple card available on a non-Mac desktop bound to a Mac runtime", async () => {
    Object.defineProperty(window.navigator, "platform", {
      configurable: true,
      value: "Win32",
    });
    const onTabChange = vi.fn();

    renderSidebar({
      tab: "ios",
      contextTarget: { kind: "chat", sessionId: "chat-1" },
      onTabChange,
    });

    expect(screen.getByTestId("ios-panel")).toBeTruthy();
    await waitFor(() => expect(window.ade.iosSimulator.getStatus).toHaveBeenCalled());
    expect(onTabChange).not.toHaveBeenCalledWith(null);
  });
});

describe("WorkSidebar live tool status", () => {
  afterEach(() => {
    cleanup();
    useAppStore.setState({ project: null, projectBinding: null } as any);
    delete (window as unknown as { ade?: unknown }).ade;
    vi.restoreAllMocks();
  });

  /**
   * The pane with a terminal list that can change, plus the two events that can
   * change it. `installAdeMock` deliberately has neither, so this builds on it
   * rather than widening the mock every other test in this file shares.
   */
  function installLiveTerminalMock() {
    installAdeMock();
    const shells: Array<{ terminalId: string; ptyId: string; title: string; status: string }> = [];
    const sessionListeners: Array<() => void> = [];
    const list = vi.fn(async () => shells.map((shell) => ({ ...shell })));
    Object.assign(window.ade as Record<string, unknown>, {
      terminal: { ...(window.ade as { terminal: object }).terminal, list },
      sessions: {
        onChanged: vi.fn((cb: () => void) => {
          sessionListeners.push(cb);
          return () => {};
        }),
      },
      pty: { onExit: vi.fn(() => () => {}) },
    });
    return {
      list,
      startShell(title: string) {
        shells.push({ terminalId: `term-${shells.length + 1}`, ptyId: `pty-${shells.length + 1}`, title, status: "running" });
        for (const listener of sessionListeners) listener();
      },
    };
  }

  it("re-reads attached shells when a session appears, without remounting the pane", async () => {
    const live = installLiveTerminalMock();
    const { container } = render(withFeeds(LANE_PIN, (
      <WorkSidebar
        active
        laneId="lane-1"
        lanes={[lane]}
        activeSession={null}
        tool="terminal"
        onToolChange={vi.fn()}
        onClose={vi.fn()}
        contextTarget={{ kind: "chat", sessionId: "chat-1" }}
        contextDisabledReason={null}
        runtimePin={LANE_PIN}
      />
    )));

    // The defect: the header committed to this and never moved again. The live
    // fact now rides on the active tab's accessible name (it is the tab's
    // tooltip), not on a header line.
    await waitFor(() => expect(
      screen.getByRole("tab", { name: /No shells/ }),
    ).toBeTruthy());
    const paneBefore = container.querySelector("aside");

    live.startShell("zsh");

    // The count is the whole line: shell titles are unbounded and truncated the
    // status at pane widths people actually use.
    await waitFor(() => expect(
      screen.getByRole("tab", { name: /1 shell/ }),
    ).toBeTruthy());
    expect(live.list).toHaveBeenCalledTimes(2);
    // Same <aside> node: the status is live, not the product of a remount.
    expect(container.querySelector("aside")).toBe(paneBefore);
  });
});

describe("WorkSidebar pane chrome", () => {
  beforeEach(() => {
    Object.defineProperty(window.navigator, "platform", { configurable: true, value: "MacIntel" });
    installAdeMock();
  });

  afterEach(() => {
    cleanup();
    useAppStore.setState({ project: null, projectBinding: null } as any);
    delete (window as unknown as { ade?: unknown }).ade;
    if (originalNavigatorPlatform) {
      Object.defineProperty(window.navigator, "platform", originalNavigatorPlatform);
    }
    vi.restoreAllMocks();
  });

  it("returns to the picker on Escape from inside the pane", () => {
    const onTabChange = vi.fn();
    const { container } = renderSidebar({
      tab: "git",
      contextTarget: { kind: "chat", sessionId: "chat-1" },
      onTabChange,
    });

    const inside = container.querySelector("aside")!.querySelector("div")!;
    fireEvent.keyDown(inside, { key: "Escape" });
    expect(onTabChange).toHaveBeenCalledWith(null);
  });

  it("keeps Escape working after a picker card is clicked", () => {
    // The card that was clicked unmounts with the picker, and the browser then
    // drops focus onto <body> — where a keydown is never dispatched inside the
    // pane, so the pane's capture handler never saw it. Escape did nothing at
    // all, which is the one keystroke a pane you just opened has to honour.
    const onToolChange = vi.fn();
    const tree = (tool: WorkSidebarTab | null) => withFeeds(LANE_PIN, (
      <WorkSidebar
        active
        laneId="lane-1"
        lanes={[lane]}
        activeSession={activeSession}
        tool={tool}
        onToolChange={onToolChange}
        onClose={vi.fn()}
        contextTarget={{ kind: "chat", sessionId: "chat-1" }}
        contextDisabledReason={null}
        runtimePin={LANE_PIN}
      />
    ));
    const { container, rerender } = render(tree(null));

    const aside = container.querySelector("aside")!;
    fireEvent.click(cardFor("Git"));
    expect(onToolChange).toHaveBeenCalledWith("git");
    expect(document.activeElement).toBe(aside);

    // The pane is controlled, so the parent's answer to that pick is the tool
    // being on screen — which is the state Escape has to get you out of.
    rerender(tree("git"));
    fireEvent.keyDown(aside, { key: "Escape" });
    expect(onToolChange).toHaveBeenLastCalledWith(null);
  });

  it("takes Escape from <body> when the pane was the last thing clicked", () => {
    // The belt to the focus braces above: whatever drops focus — an unmounting
    // card, a panel that blurs itself — a keystroke that lands on <body> still
    // belongs to the surface the pointer last committed to.
    const onTabChange = vi.fn();
    const { container } = renderSidebar({
      tab: "git",
      contextTarget: { kind: "chat", sessionId: "chat-1" },
      onTabChange,
    });

    const inside = container.querySelector("aside")!.querySelector("div")!;
    fireEvent.pointerDown(inside);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onTabChange).toHaveBeenCalledWith(null);
  });

  it("leaves a <body> Escape alone when the pointer last went somewhere else", () => {
    const onTabChange = vi.fn();
    renderSidebar({
      tab: "git",
      contextTarget: { kind: "chat", sessionId: "chat-1" },
      onTabChange,
    });

    // The composer, say: its Escape is its own, and the pane must not race it.
    fireEvent.pointerDown(document.body);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onTabChange).not.toHaveBeenCalled();
  });

  it("leaves plain Escape to the terminal and takes Shift+Escape instead", () => {
    const onTabChange = vi.fn();
    const { container } = renderSidebar({
      tab: "git",
      contextTarget: { kind: "chat", sessionId: "chat-1" },
      onTabChange,
    });

    // Stand in for xterm's helper textarea: the pane identifies a terminal by
    // the `.xterm` container it always renders into.
    const xterm = document.createElement("div");
    xterm.className = "xterm";
    const textarea = document.createElement("textarea");
    xterm.appendChild(textarea);
    container.querySelector("aside")!.appendChild(xterm);

    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(onTabChange).not.toHaveBeenCalled();

    fireEvent.keyDown(textarea, { key: "Escape", shiftKey: true });
    expect(onTabChange).toHaveBeenCalledWith(null);
  });

  it("leaves Escape to a tool that claimed it", () => {
    const onTabChange = vi.fn();
    const { container } = renderSidebar({
      tab: "git",
      contextTarget: { kind: "chat", sessionId: "chat-1" },
      onTabChange,
    });

    // The browser's find bar marks itself: its Escape closes the find bar, and
    // the pane must not also take you back to the picker on the same keystroke.
    const findBar = document.createElement("div");
    findBar.setAttribute("data-ade-escape-scope", "browser-find");
    const input = document.createElement("input");
    findBar.appendChild(input);
    container.querySelector("aside")!.appendChild(findBar);

    fireEvent.keyDown(input, { key: "Escape" });
    expect(onTabChange).not.toHaveBeenCalled();
  });

  it("leaves Escape to a text field that has something to clear, but not to an empty one", () => {
    const onTabChange = vi.fn();
    const { container } = renderSidebar({
      tab: "git",
      contextTarget: { kind: "chat", sessionId: "chat-1" },
      onTabChange,
    });

    const field = document.createElement("input");
    field.value = "localhost:3000";
    container.querySelector("aside")!.appendChild(field);
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onTabChange).not.toHaveBeenCalled();

    // An empty field has nothing to clear, so Escape is the pane's again.
    field.value = "";
    fireEvent.keyDown(field, { key: "Escape" });
    expect(onTabChange).toHaveBeenCalledWith(null);
  });

  it("shows the picker with an empty strip, and keeps the strip up behind it", () => {
    const { rerender } = render(withFeeds(LANE_PIN, (
      <WorkSidebar
        active
        laneId="lane-1"
        lanes={[lane]}
        activeSession={activeSession}
        tool={null}
        openTools={[]}
        onToolChange={vi.fn()}
        onToolClose={vi.fn()}
        onClose={vi.fn()}
        contextTarget={{ kind: "chat", sessionId: "chat-1" }}
        contextDisabledReason={null}
        runtimePin={LANE_PIN}
      />
    )));
    // Nothing open: the bar is the grid button and the ✕, and the page is the
    // picker.
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(cardFor("Terminal")).toBeTruthy();

    // Tabs stay drawn while the picker is showing — they are still open.
    rerender(withFeeds(LANE_PIN, (
      <WorkSidebar
        active
        laneId="lane-1"
        lanes={[lane]}
        activeSession={activeSession}
        tool={null}
        openTools={["git", "files"]}
        onToolChange={vi.fn()}
        onToolClose={vi.fn()}
        onClose={vi.fn()}
        contextTarget={{ kind: "chat", sessionId: "chat-1" }}
        contextDisabledReason={null}
        runtimePin={LANE_PIN}
      />
    )));
    expect(screen.getAllByRole("tab")).toHaveLength(2);
    expect(cardFor("Terminal")).toBeTruthy();
  });

  it("closes a tab through the pane's own ×", () => {
    const onToolClose = vi.fn();
    render(withFeeds(LANE_PIN, (
      <WorkSidebar
        active
        laneId="lane-1"
        lanes={[lane]}
        activeSession={activeSession}
        tool="git"
        openTools={["git", "files"]}
        onToolChange={vi.fn()}
        onToolClose={onToolClose}
        onClose={vi.fn()}
        contextTarget={{ kind: "chat", sessionId: "chat-1" }}
        contextDisabledReason={null}
        runtimePin={LANE_PIN}
      />
    )));

    fireEvent.click(screen.getByRole("button", { name: "Close Files" }));
    expect(onToolClose).toHaveBeenCalledWith("files");
  });

  it("puts the tool on screen in the strip even when the caller forgot to", () => {
    render(withFeeds(LANE_PIN, (
      <WorkSidebar
        active
        laneId="lane-1"
        lanes={[lane]}
        activeSession={activeSession}
        tool="git"
        openTools={[]}
        onToolChange={vi.fn()}
        onClose={vi.fn()}
        contextTarget={{ kind: "chat", sessionId: "chat-1" }}
        contextDisabledReason={null}
        runtimePin={LANE_PIN}
      />
    )));
    // A pane showing a tool with no tab would have no mark anywhere saying what
    // you are looking at.
    expect(screen.getByRole("tab", { selected: true }).getAttribute("data-tool-tab")).toBe("git");
  });

  it("closes the pane on Escape at the picker, where there is nothing to go back to", () => {
    const onClose = vi.fn();
    const { container } = render(withFeeds(LANE_PIN, (
      <WorkSidebar
        active
        laneId="lane-1"
        lanes={[lane]}
        activeSession={activeSession}
        tool={null}
        onToolChange={vi.fn()}
        onClose={onClose}
        contextTarget={{ kind: "chat", sessionId: "chat-1" }}
        contextDisabledReason={null}
        runtimePin={LANE_PIN}
      />
    )));

    fireEvent.keyDown(container.querySelector("aside")!.querySelector("div")!, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("stands down entirely once the Work route is not the one on screen", () => {
    // `TerminalsPage` is mounted unconditionally and hidden with CSS when the
    // user is on Lanes or Settings, so `active` is the ONLY thing that tells
    // this pane it is off screen. Ungated, its document listeners closed the
    // tool behind the user's back and moved focus into an `opacity: 0`,
    // `pointer-events: none` subtree on a route they were not on.
    const onToolChange = vi.fn();
    const tree = (active: boolean) => withFeeds(LANE_PIN, (
      <WorkSidebar
        active={active}
        laneId="lane-1"
        lanes={[lane]}
        activeSession={activeSession}
        tool="git"
        onToolChange={onToolChange}
        onClose={vi.fn()}
        contextTarget={{ kind: "chat", sessionId: "chat-1" }}
        contextDisabledReason={null}
        runtimePin={LANE_PIN}
      />
    ));
    const { container, rerender } = render(tree(true));

    // Commit the pointer to the pane, then leave the route by keyboard — which
    // is exactly the sequence that leaves `paneHasPointerRef` stale.
    fireEvent.pointerDown(container.querySelector("aside")!);
    rerender(tree(false));

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onToolChange).not.toHaveBeenCalled();

    // The pane's OWN capture handler is the sibling path, and it needs no stale
    // pointer at all: leaving the route by keyboard (⌘2, the palette) with
    // focus still on a pane button sends the next Escape straight to it.
    const paneButton = container.querySelector("aside")!.querySelector("button")!;
    fireEvent.keyDown(paneButton, { key: "Escape" });
    expect(onToolChange).not.toHaveBeenCalled();

    // And it re-arms when the user comes back — but only after a fresh click,
    // because the pointer commitment was reset on the way out.
    rerender(tree(true));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onToolChange).not.toHaveBeenCalled();
    fireEvent.keyDown(container.querySelector("aside")!.querySelector("button")!, { key: "Escape" });
    expect(onToolChange).toHaveBeenCalledWith(null);
    onToolChange.mockClear();

    fireEvent.pointerDown(container.querySelector("aside")!);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onToolChange).toHaveBeenCalledWith(null);
  });

  it("keeps plain Escape with the terminal even when the keystroke lands on <body>", () => {
    // xterm drops focus to <body> on a reconnect or a dispose. With no target
    // to walk up from, the <body> path used to apply the plain-Escape binding
    // and take a keystroke the terminal was owed.
    const onTabChange = vi.fn();
    const { container } = renderSidebar({
      tab: "git",
      contextTarget: { kind: "chat", sessionId: "chat-1" },
      onTabChange,
    });

    const xterm = document.createElement("div");
    xterm.className = "xterm";
    const textarea = document.createElement("textarea");
    xterm.appendChild(textarea);
    container.querySelector("aside")!.appendChild(xterm);

    fireEvent.pointerDown(textarea);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onTabChange).not.toHaveBeenCalled();

    // Shift+Escape is the terminal's way out, and it still works from <body>.
    fireEvent.keyDown(document.body, { key: "Escape", shiftKey: true });
    expect(onTabChange).toHaveBeenCalledWith(null);
  });

  it("stands down while a modal layer owns Escape", () => {
    const onTabChange = vi.fn();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.appendChild(dialog);
    try {
      const { container } = renderSidebar({
        tab: "git",
        contextTarget: { kind: "chat", sessionId: "chat-1" },
        onTabChange,
      });
      fireEvent.keyDown(container.querySelector("aside")!.querySelector("div")!, { key: "Escape" });
      expect(onTabChange).not.toHaveBeenCalled();
    } finally {
      dialog.remove();
    }
  });
});
