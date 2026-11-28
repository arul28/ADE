/* @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { WorkChatSessionCreatedDetail } from "../../lib/chatSessionEvents";
import { createDefaultWorkProjectViewState } from "../../state/appStore";
import { publishAccountStatus } from "../../lib/account";
import {
  chatCompanionUiStorageKey,
  closeWorkLiveCardForChat,
  floatWorkLiveCardForChat,
  readChatCompanionUiState,
  resetChatCompanionUiStateCacheForTests,
} from "../chat/chatCompanionUiState";

// ---------------------------------------------------------------------------
// Spies used across all tests
// ---------------------------------------------------------------------------
const focusSessionSpy = vi.fn();
const selectLaneSpy = vi.fn();
const setWorkViewStateSpy = vi.fn();
const refreshLanesSpy = vi.fn();
const navigateSpy = vi.fn();
let fakeAppStoreState: Record<string, unknown>;
const routerLocation = {
  pathname: "/work",
  search: "",
  hash: "",
};

const FAKE_TAB_BINDING = {
  kind: "local" as const,
  key: "local:/fake/project",
  rootPath: "/fake/project",
  displayName: "project",
};

function resetFakeAppStoreState() {
  fakeAppStoreState = {
    project: { rootPath: "/fake/project" },
    // Work sits under an open project; its calls go to that copy.
    projectBinding: FAKE_TAB_BINDING,
    lanes: [{ id: "lane-1", name: "Lane 1" }],
    focusSession: focusSessionSpy,
    focusedSessionId: null,
    selectLane: selectLaneSpy,
    refreshLanes: refreshLanesSpy.mockResolvedValue(undefined),
    workViewByProject: {},
    setWorkViewState: setWorkViewStateSpy,
    sessionsCacheByProject: {},
    crossMachineLanesByMachineId: {},
    crossMachineLaneIntendedMachineIds: null,
  };
  routerLocation.pathname = "/work";
  routerLocation.search = "";
  routerLocation.hash = "";
}

// ---------------------------------------------------------------------------
// Module-level mocks (hoisted by vitest)
// ---------------------------------------------------------------------------

const { listSessionsCachedMock, useSearchParamsMock, workChatSessionCreatedListeners } = vi.hoisted(() => ({
  listSessionsCachedMock: vi.fn().mockResolvedValue([]),
  useSearchParamsMock: vi.fn(() => [new URLSearchParams(), vi.fn()]),
  workChatSessionCreatedListeners: new Set<(detail: WorkChatSessionCreatedDetail) => void>(),
}));

vi.mock("../../lib/sessionListCache", () => ({
  listSessionsCached: (...args: unknown[]) => listSessionsCachedMock(...args),
  invalidateSessionListCache: vi.fn(),
}));

vi.mock("../../lib/chatSessionEvents", () => ({
  shouldRefreshSessionListForChatEvent: vi.fn(() => false),
  subscribeWorkChatSessionCreated: vi.fn((listener: (detail: WorkChatSessionCreatedDetail) => void) => {
    workChatSessionCreatedListeners.add(listener);
    return () => workChatSessionCreatedListeners.delete(listener);
  }),
}));

vi.mock("../../lib/terminalAttention", async () => {
  const actual = await vi.importActual<typeof import("../../lib/terminalAttention")>("../../lib/terminalAttention");
  return actual;
});

vi.mock("../../lib/sessions", () => ({
  buildOptimisticChatSessionSummary: vi.fn((args: { session: { id: string; laneId: string }; laneName?: string | null }) => ({
    id: args.session.id,
    laneId: args.session.laneId,
    laneName: args.laneName ?? args.session.laneId,
    ptyId: null,
    tracked: true,
    pinned: false,
    goal: null,
    toolType: "claude-chat",
    title: "Claude chat",
    status: "running",
    startedAt: "2026-04-01T12:00:00.000Z",
    endedAt: null,
    exitCode: null,
    transcriptPath: "",
    headShaStart: null,
    headShaEnd: null,
    lastOutputPreview: null,
    summary: null,
    runtimeState: "idle",
    resumeCommand: null,
  })),
  isChatToolType: vi.fn(() => false),
  chatToolTypeForProvider: vi.fn(() => "claude-chat"),
}));

vi.mock("../../state/crossMachineLanes", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/crossMachineLanes")>();
  return {
    ...actual,
    seedCrossMachineOptimisticSession: vi.fn(),
  };
});

vi.mock("react-router-dom", () => ({
  useNavigate: vi.fn(() => navigateSpy),
  useLocation: vi.fn(() => routerLocation),
  useSearchParams: useSearchParamsMock,
}));

vi.mock("../../state/appStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/appStore")>();
  const useAppStore = vi.fn((selector: (state: Record<string, unknown>) => unknown) => {
    return selector(fakeAppStoreState);
  }) as unknown as {
    (selector: (state: Record<string, unknown>) => unknown): unknown;
    getState: () => Record<string, unknown>;
    setState: (
      partial:
        | Record<string, unknown>
        | ((prev: Record<string, unknown>) => Record<string, unknown>),
    ) => void;
  };
  useAppStore.getState = () => fakeAppStoreState;
  useAppStore.setState = (partial) => {
    const next = typeof partial === "function" ? partial(fakeAppStoreState) : partial;
    Object.assign(fakeAppStoreState, next);
  };
  const appStoreApi = {
    getState: useAppStore.getState,
    setState: useAppStore.setState,
    subscribe: vi.fn(() => () => {}),
  };
  const useAppStoreApi = () => appStoreApi;
  const selectActiveProjectRoot = (state: Record<string, unknown>) => {
    const binding = state.projectBinding as { kind?: string; rootPath?: string | null } | null | undefined;
    if (binding?.kind === "remote") return binding.rootPath?.trim() || null;
    const project = state.project as { rootPath?: string | null } | null | undefined;
    return project?.rootPath?.trim() || null;
  };
  const selectActiveProjectStateKey = (state: Record<string, unknown>) => {
    const binding = state.projectBinding as { kind?: string; key?: string | null } | null | undefined;
    if (binding?.kind === "remote") return binding.key?.trim() || null;
    return selectActiveProjectRoot(state);
  };
  return {
    createDefaultWorkProjectViewState: actual.createDefaultWorkProjectViewState,
    selectActiveProjectRoot,
    selectActiveProjectStateKey,
    useAppStore,
    useAppStoreApi,
    useRootAppStore: useAppStore,
    // One fake store stands for the surface and the root.
    rootAppStoreApi: appStoreApi,
  };
});

// ---------------------------------------------------------------------------
// Import the hook under test (after mocks are declared)
// ---------------------------------------------------------------------------
import {
  appendForeignMachinesToBoard,
  buildWorkBoardModel,
  buildWorkTabGroupModel,
  lanePrWaitingReason,
  reorderLaneSessionIdsForDisplay,
  useWorkSessions,
} from "./useWorkSessions";
import { WORK_BOARD_COLUMNS } from "./WorkKanbanBoard";
import { forgetWorkPtyLaunchPin, workPtyLaunchPinFor } from "./cliLaunch";
import {
  rememberProjectOriginSummaries,
  resetProjectOriginMemory,
} from "../lanes/laneMachines";
import { invalidateSessionListCache } from "../../lib/sessionListCache";
import {
  LAUNCH_URL_OPEN_PARAM,
  markNewDraftRequests,
  noteLaunchUrlOpen,
  noteNewDraftRequested,
} from "../../lib/draftLaunchJobs";
import {
  resetCrossMachineLaneSyncForTest,
  seedCrossMachineOptimisticSession,
} from "../../state/crossMachineLanes";
import { shouldRefreshSessionListForChatEvent } from "../../lib/chatSessionEvents";
import { isChatToolType } from "../../lib/sessions";
import {
  applyChatLaunchSnapshot,
  buildOptimisticChatLaunchSnapshot,
  resetChatLaunchStoreForTests,
} from "../../state/chatLaunchStore";
import { announceChatLaunchClosed, resetChatLaunchDraftRestoreForTests } from "../chat/launch/chatLaunchDraftRestore";

// ---------------------------------------------------------------------------
// window.ade stubs
// ---------------------------------------------------------------------------

function installWindowAde() {
  (window as any).ade = {
    sessions: {
      onChanged: vi.fn(() => () => {}),
    },
    pty: {
      create: vi.fn().mockResolvedValue({ sessionId: "new-pty-session", ptyId: "pty-1" }),
      onExit: vi.fn(() => () => {}),
      dispose: vi.fn().mockResolvedValue(undefined),
    },
    agentChat: {
      onEvent: vi.fn(() => () => {}),
      resume: vi.fn().mockResolvedValue(undefined),
      dispose: vi.fn().mockResolvedValue(undefined),
    },
  };
}

function makeSession(id: string, laneId: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    laneId,
    laneName: laneId,
    ptyId: null,
    tracked: true,
    pinned: false,
    goal: null,
    toolType: "claude-chat" as const,
    title: id,
    status: "running" as const,
    startedAt: "2026-04-01T12:00:00.000Z",
    endedAt: null,
    exitCode: null,
    transcriptPath: "",
    headShaStart: null,
    headShaEnd: null,
    lastOutputPreview: null,
    summary: null,
    runtimeState: "running" as const,
    resumeCommand: null,
    ...overrides,
  };
}

function setDocumentVisibility(value: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value,
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("useWorkSessions — pending new-lane chat launches", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetFakeAppStoreState();
    resetProjectOriginMemory();
    resetCrossMachineLaneSyncForTest();
    installWindowAde();
    listSessionsCachedMock.mockResolvedValue([]);
    useSearchParamsMock.mockReturnValue([new URLSearchParams(), vi.fn()]);
    setDocumentVisibility("visible");
  });

  afterEach(() => {
    cleanup();
    // A failed assertion mid-test must not leave fake timers for the rest of the file.
    vi.useRealTimers();
    resetChatLaunchStoreForTests();
    resetChatLaunchDraftRestoreForTests();
    delete (window as any).ade;
  });

  function launch(overrides: Record<string, unknown> = {}) {
    return {
      ...buildOptimisticChatLaunchSnapshot({
        launch: {
          kind: "chat",
          mode: "foreground",
          launchId: "launch-1",
          laneId: "lane-new",
          laneName: "Fix Login Redirect",
          prompt: "Fix the login redirect",
        },
        includeFetch: true,
        nowIso: "2026-04-01T12:05:00.000Z",
      }),
      sequence: 1,
      ...overrides,
    } as ReturnType<typeof buildOptimisticChatLaunchSnapshot>;
  }

  it("lists the launching chat under its lane name, then yields to the real row with the same id", async () => {
    const { result } = renderHook(() => useWorkSessions());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    act(() => {
      applyChatLaunchSnapshot(FAKE_TAB_BINDING, launch());
    });
    const pending = result.current.sessionsById.get("launch-1");
    expect(pending).toMatchObject({ laneId: "lane-new", laneName: "Fix Login Redirect", title: "Fix the login redirect" });
    // A launch row is not host data: it must never be mirrored into the warm cache.
    expect(result.current.sessions.filter((session) => session.id === "launch-1")).toHaveLength(1);

    listSessionsCachedMock.mockResolvedValue([makeSession("launch-1", "lane-new", { title: "Real chat" })]);
    await act(async () => {
      await result.current.refresh({ showLoading: false, force: true });
    });
    const rows = result.current.sessions.filter((session) => session.id === "launch-1");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.title).toBe("Real chat");
  });

  it("drops a cancelled launch's row and sends a shown launch tab back to the draft", async () => {
    const { result } = renderHook(() => useWorkSessions());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    act(() => {
      applyChatLaunchSnapshot(FAKE_TAB_BINDING, launch());
    });
    expect(result.current.sessionsById.has("launch-1")).toBe(true);

    // The host reporting the cancel (from this device or another) is what
    // closes the tab — no separate scan at tab-prune time.
    setWorkViewStateSpy.mockClear();
    act(() => {
      applyChatLaunchSnapshot(FAKE_TAB_BINDING, launch({ phase: "cancelled", sequence: 4 }));
    });
    expect(result.current.sessionsById.has("launch-1")).toBe(false);
    // The close notice is posted synchronously with the store write, so its
    // tab update is the first view-state write after it.
    const apply = setWorkViewStateSpy.mock.calls
      .map((call) => call[1])
      .find((arg) => typeof arg === "function") as (prev: Record<string, unknown>) => Record<string, unknown>;
    expect(typeof apply).toBe("function");
    const shown = apply({
      ...createDefaultWorkProjectViewState(),
      openItemIds: ["other", "launch-1"],
      activeItemId: "launch-1",
      selectedItemId: "launch-1",
    });
    expect(shown).toMatchObject({ openItemIds: ["other"], activeItemId: null, selectedItemId: null, draftKind: "chat" });

    // Cancelled elsewhere while this window sits on a CLI draft: the draft stays.
    const onDraft = apply({ ...createDefaultWorkProjectViewState(), openItemIds: ["launch-1"], draftKind: "cli" });
    expect(onDraft).toMatchObject({ openItemIds: [], draftKind: "cli" });

    // Only a notice that hands the prompt back switches the draft to its kind.
    setWorkViewStateSpy.mockClear();
    act(() => {
      announceChatLaunchClosed({ launchId: "launch-1", sessionId: "launch-1", kind: "chat" }, {
        launchId: "launch-1",
        kind: "chat",
        draftSnapshot: null,
        prompt: { text: "Fix the login redirect", attachments: [] },
      });
    });
    const restoreUpdater = setWorkViewStateSpy.mock.calls.at(-1)?.[1] as (prev: Record<string, unknown>) => Record<string, unknown>;
    expect(restoreUpdater({ ...createDefaultWorkProjectViewState(), draftKind: "cli" })).toMatchObject({ draftKind: "chat" });
  });

  it("never lists another project's launch, and drops its own once the chat is the host's", async () => {
    const otherProject = { kind: "local" as const, key: "local:/other-project", rootPath: "/other-project", displayName: "other" };
    const { result } = renderHook(() => useWorkSessions());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    // Another local project's launch, even mid-flight, is not this roster's.
    act(() => {
      applyChatLaunchSnapshot(otherProject, launch());
    });
    expect(result.current.sessionsById.has("launch-1")).toBe(false);

    // The active binding's own failed launch keeps its row until the host lists the chat.
    act(() => {
      applyChatLaunchSnapshot(FAKE_TAB_BINDING, launch({ launchId: "launch-2", sessionId: "launch-2", phase: "failed", sequence: 2 }));
    });
    expect(result.current.sessionsById.has("launch-2")).toBe(true);

    // Once the chat exists and the agent runs, the stand-in bridges until the host lists the chat.
    // Two reads that began after the start and did not list it end the bridge, so a chat deleted
    // or archived then cannot come back as a ghost (see chatLaunchAwaitsHostRow).
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    act(() => {
      applyChatLaunchSnapshot(FAKE_TAB_BINDING, launch({
        launchId: "launch-2",
        sessionId: "launch-2",
        phase: "completed",
        sessionCreated: true,
        agentStarted: true,
        sequence: 3,
      }));
    });
    expect(result.current.sessionsById.has("launch-2")).toBe(true);
    // A hidden window reads nothing, so the bridge waits however long it stays hidden.
    setDocumentVisibility("hidden");
    act(() => {
      vi.advanceTimersByTime(10 * 60_000);
    });
    expect(result.current.sessionsById.has("launch-2")).toBe(true);
    setDocumentVisibility("visible");
    // A read that fails does not count.
    listSessionsCachedMock.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      await result.current.refresh({ showLoading: false }).catch(() => {});
    });
    expect(result.current.sessionsById.has("launch-2")).toBe(true);
    // The first read that misses the chat is not enough, and it goes to the host, not the cache.
    await act(async () => {
      await result.current.refresh({ showLoading: false });
    });
    expect(listSessionsCachedMock).toHaveBeenLastCalledWith({ limit: 500 }, { force: true }, FAKE_TAB_BINDING);
    expect(result.current.sessionsById.has("launch-2")).toBe(true);
    await act(async () => {
      await result.current.refresh({ showLoading: false });
    });
    expect(result.current.sessionsById.has("launch-2")).toBe(false);
  });
});

describe("useWorkSessions — refresh-before-focus ordering", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetFakeAppStoreState();
    resetProjectOriginMemory();
    resetCrossMachineLaneSyncForTest();
    installWindowAde();
    listSessionsCachedMock.mockResolvedValue([]);
    useSearchParamsMock.mockReturnValue([new URLSearchParams(), vi.fn()]);
    setDocumentVisibility("visible");
  });

  afterEach(() => {
    cleanup();
    setDocumentVisibility("visible");
    delete (window as any).ade;
  });

  // -----------------------------------------------------------------------
  // launchPtySession: focus/open immediately; refresh reconciles in background.
  // -----------------------------------------------------------------------
  it("launchPtySession opens the optimistic terminal before the forced refresh completes", async () => {
    const callOrder: string[] = [];
    const workState = {
      openItemIds: [] as string[],
      activeItemId: null as string | null,
      selectedItemId: null as string | null,
      draftKind: "chat" as const,
      laneFilter: "all",
      search: "",
      sessionListOrganization: "by-lane" as const,
      workCollapsedLaneIds: [] as string[],
      workCollapsedTabGroupIds: [] as string[],
    };
    fakeAppStoreState = {
      ...fakeAppStoreState,
      workViewByProject: { "/fake/project": workState },
    };

    const { result } = renderHook(() => useWorkSessions());

    // Flush mount effects (initial refresh)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    // Install ordering instrumentation for the refresh inside launchPtySession
    let refreshResolve: (() => void) | null = null;
    listSessionsCachedMock.mockImplementation(() => {
      callOrder.push("refresh-start");
      return new Promise<never[]>((resolve) => {
        refreshResolve = () => {
          callOrder.push("refresh-done");
          resolve([]);
        };
      });
    });

    focusSessionSpy.mockImplementation(() => {
      callOrder.push("focusSession");
    });
    // openSessionTab calls setWorkViewState (via setProjectViewState)
    setWorkViewStateSpy.mockImplementation((_projectRoot: string, next: any) => {
      const beforeHasLaunchedTab = workState.openItemIds.includes("new-pty-session");
      const resolved = typeof next === "function" ? next(workState) : { ...workState, ...next };
      Object.assign(workState, resolved);
      if (!beforeHasLaunchedTab && workState.openItemIds.includes("new-pty-session")) {
        callOrder.push("openSessionTab");
      }
    });

    await act(async () => {
      await result.current.launchPtySession({
        laneId: "lane-1",
        profile: "claude",
        initialInput: "queued prompt",
        initialInputDelayMs: 750,
      });
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(callOrder).toContain("focusSession");
    expect(callOrder).toContain("openSessionTab");
    expect(callOrder).toContain("refresh-start");
    expect(callOrder).not.toContain("refresh-done");
    expect((window as any).ade.pty.create).toHaveBeenCalledWith(
      expect.objectContaining({
        initialInput: "queued prompt",
        initialInputDelayMs: 750,
      }), FAKE_TAB_BINDING,
    );
    expect((window as any).ade.pty.create.mock.calls.at(-1)?.[0]).not.toHaveProperty("awaitInitialInput");

    // Resolve the refresh promise
    await act(async () => {
      expect(refreshResolve).not.toBeNull();
      refreshResolve!();
      await Promise.resolve();
    });

    // Verify ordering: focus/open happen before refresh completes.
    const refreshDoneIdx = callOrder.indexOf("refresh-done");
    const focusIdx = callOrder.indexOf("focusSession");
    const openTabIdx = callOrder.indexOf("openSessionTab");

    expect(refreshDoneIdx).toBeGreaterThanOrEqual(0);
    expect(focusIdx).toBeGreaterThanOrEqual(0);
    expect(openTabIdx).toBeGreaterThanOrEqual(0);
    expect(focusIdx).toBeLessThan(refreshDoneIdx);
    expect(openTabIdx).toBeLessThan(refreshDoneIdx);

    // A launch from the new-chat box whose project asked for a new draft after
    // its Send starts, but leaves the screen on that draft.
    callOrder.length = 0;
    listSessionsCachedMock.mockResolvedValue([]);
    const markAtSend = markNewDraftRequests("/fake/project");
    noteNewDraftRequested("/fake/project");
    await act(async () => {
      await result.current.launchPtySession({ laneId: "lane-1", profile: "claude", newDraftMarkAtSend: markAtSend });
    });
    expect((window as any).ade.pty.create).toHaveBeenCalledTimes(2);
    expect(callOrder).not.toContain("focusSession");
  });

  it("lightly refreshes lanes when Work sessions load before lane state recovers", async () => {
    fakeAppStoreState = {
      ...fakeAppStoreState,
      lanes: [],
    };
    listSessionsCachedMock.mockResolvedValue([
      makeSession("session-1", "lane-1"),
    ]);

    renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(refreshLanesSpy).toHaveBeenCalledWith({
        includeStatus: false,
        includeSnapshots: false,
        includeConflictStatus: false,
      });
    });
    expect(refreshLanesSpy).toHaveBeenCalledTimes(1);
  });

  it("lightly refreshes lanes when Work sessions reference a lane missing from cached lane state", async () => {
    fakeAppStoreState = {
      ...fakeAppStoreState,
      lanes: [{ id: "lane-primary", name: "Primary" }],
    };
    listSessionsCachedMock.mockResolvedValue([
      makeSession("session-1", "lane-mobile"),
    ]);

    renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(refreshLanesSpy).toHaveBeenCalledWith({
        includeStatus: false,
        includeSnapshots: false,
        includeConflictStatus: false,
      });
    });
    expect(refreshLanesSpy).toHaveBeenCalledTimes(1);
  });

  it("passes permission mode through to tracked CLI launch fields", async () => {
    const { result } = renderHook(() => useWorkSessions());

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    await act(async () => {
      await result.current.launchPtySession({
        laneId: "lane-1",
        profile: "codex",
        permissionMode: "plan",
      });
    });

    expect((window as any).ade.pty.create).toHaveBeenCalledWith(expect.objectContaining({
      laneId: "lane-1",
      toolType: "codex",
      startupCommand: expect.stringContaining("codex --no-alt-screen --sandbox read-only --ask-for-approval on-request"),
    }), FAKE_TAB_BINDING);
  });

  it("routes provider launch intent for the runtime host to materialize", async () => {
    const { result } = renderHook(() => useWorkSessions());

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    await act(async () => {
      await result.current.launchPtySession({
        laneId: "lane-1",
        profile: "droid",
        runtimeCliLaunch: {
          provider: "droid",
          permissionMode: "full-auto",
          initialPrompt: "Inspect the remote lane.",
          model: "droid/model-a",
        },
      });
    });

    expect((window as any).ade.pty.create).toHaveBeenCalledWith(expect.objectContaining({
      laneId: "lane-1",
      toolType: "droid",
      runtimeCliLaunch: expect.objectContaining({
        provider: "droid",
        initialPrompt: "Inspect the remote lane.",
      }),
    }), FAKE_TAB_BINDING);
    const createArgs = (window as any).ade.pty.create.mock.calls.at(-1)?.[0];
    expect(createArgs).not.toHaveProperty("command");
    expect(createArgs).not.toHaveProperty("startupCommand");
    expect(createArgs).not.toHaveProperty("env");
  });

  it("does not retry lane recovery on every session refresh after a failure", async () => {
    fakeAppStoreState = {
      ...fakeAppStoreState,
      lanes: [],
    };
    refreshLanesSpy.mockRejectedValue(new Error("IPC unavailable"));
    listSessionsCachedMock.mockResolvedValue([
      makeSession("session-1", "lane-1"),
    ]);

    const { result } = renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(refreshLanesSpy).toHaveBeenCalledTimes(1);
    });

    listSessionsCachedMock.mockResolvedValue([
      makeSession("session-2", "lane-1"),
    ]);
    await act(async () => {
      await result.current.refresh({ force: true });
    });

    expect(refreshLanesSpy).toHaveBeenCalledTimes(1);
  });

  it("launchPtySession keeps the new terminal visible when the forced refresh is stale", async () => {
    const workState = {
      openItemIds: [] as string[],
      activeItemId: null as string | null,
      selectedItemId: null as string | null,
      draftKind: "cli" as const,
      laneFilter: "all",
      search: "",
      sessionListOrganization: "by-lane" as const,
      workCollapsedLaneIds: [] as string[],
      workCollapsedTabGroupIds: [] as string[],
    };
    fakeAppStoreState = {
      ...fakeAppStoreState,
      workViewByProject: { "/fake/project": workState },
    };
    setWorkViewStateSpy.mockImplementation((_projectRoot: string, next: any) => {
      const resolved = typeof next === "function" ? next(workState) : { ...workState, ...next };
      Object.assign(workState, resolved);
    });
    listSessionsCachedMock.mockResolvedValue([makeSession("existing-session", "lane-1")]);
    (window as any).ade.pty.create.mockResolvedValueOnce({
      sessionId: "new-pty-session",
      ptyId: "pty-1",
      pid: 1234,
    });

    const { result } = renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(result.current.sessions).toEqual([
        expect.objectContaining({ id: "existing-session" }),
      ]);
    });
    listSessionsCachedMock.mockClear();
    listSessionsCachedMock.mockResolvedValue([]);

    await act(async () => {
      await result.current.launchPtySession({
        laneId: "lane-1",
        profile: "codex",
        title: "Dina prompt",
      });
    });

    expect(listSessionsCachedMock).toHaveBeenCalledWith({ limit: 500 }, { force: true }, FAKE_TAB_BINDING);
    expect(result.current.sessions).toEqual([
      expect.objectContaining({
        id: "new-pty-session",
        ptyId: "pty-1",
        title: "Dina prompt",
        toolType: "codex",
        status: "running",
      }),
    ]);
    expect(workState.openItemIds).toContain("new-pty-session");
    expect(workState.activeItemId).toBe("new-pty-session");
    expect(workState.selectedItemId).toBe("new-pty-session");
  });

  it("keeps a stopped runtime closed when a stale refresh returns the old running row", async () => {
    const staleRunningSession = makeSession("session-stop", "lane-1", {
      ptyId: "pty-stop",
      toolType: "codex",
      runtimeState: "running",
    });
    listSessionsCachedMock.mockResolvedValue([staleRunningSession]);

    const { result } = renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(result.current.sessions[0]?.id).toBe("session-stop");
    });

    listSessionsCachedMock.mockClear();
    listSessionsCachedMock.mockResolvedValue([staleRunningSession]);

    await act(async () => {
      await result.current.stopRuntime("pty-stop", "session-stop");
    });

    await waitFor(() => {
      expect(listSessionsCachedMock).toHaveBeenCalledWith({ limit: 500 }, { force: true }, FAKE_TAB_BINDING);
    });
    expect((window as any).ade.pty.dispose).toHaveBeenCalledWith({
      ptyId: "pty-stop",
      sessionId: "session-stop",
    }, FAKE_TAB_BINDING);
    expect(result.current.sessions[0]).toMatchObject({
      id: "session-stop",
      ptyId: null,
      status: "disposed",
      runtimeState: "killed",
      exitCode: null,
    });
  });

  it("restores a runtime row when dispose reports that a peer still owns it", async () => {
    const peerOwnedSession = makeSession("session-peer", "lane-1", {
      ptyId: "pty-peer",
      toolType: "codex",
      runtimeState: "running",
    });
    listSessionsCachedMock.mockResolvedValue([peerOwnedSession]);
    (window as any).ade.pty.dispose.mockResolvedValueOnce({
      disposed: false,
      reason: "owned-by-peer",
    });

    const { result } = renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(result.current.sessions[0]?.id).toBe("session-peer");
    });

    listSessionsCachedMock.mockClear();
    listSessionsCachedMock.mockRejectedValueOnce(new Error("refresh failed"));

    await act(async () => {
      await result.current.stopRuntime("pty-peer", "session-peer");
    });

    await waitFor(() => {
      expect(result.current.sessions[0]).toMatchObject({
        id: "session-peer",
        ptyId: "pty-peer",
        status: "running",
        runtimeState: "running",
      });
    });
    expect(listSessionsCachedMock).toHaveBeenCalledWith({ limit: 500 }, { force: true }, FAKE_TAB_BINDING);
  });

  it("keeps a runtime row stopped when dispose reports the pty is already gone", async () => {
    const missingPtySession = makeSession("session-missing", "lane-1", {
      ptyId: "pty-missing",
      toolType: "codex",
      runtimeState: "running",
    });
    listSessionsCachedMock.mockResolvedValue([missingPtySession]);
    (window as any).ade.pty.dispose.mockResolvedValueOnce({
      disposed: false,
      reason: "missing",
    });

    const { result } = renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(result.current.sessions[0]?.id).toBe("session-missing");
    });

    listSessionsCachedMock.mockClear();
    listSessionsCachedMock.mockRejectedValueOnce(new Error("refresh failed"));

    await act(async () => {
      await result.current.stopRuntime("pty-missing", "session-missing");
    });

    await waitFor(() => {
      expect(result.current.sessions[0]).toMatchObject({
        id: "session-missing",
        ptyId: null,
        status: "disposed",
        runtimeState: "killed",
        exitCode: null,
      });
    });
    expect(listSessionsCachedMock).toHaveBeenCalledWith({ limit: 500 }, { force: true }, FAKE_TAB_BINDING);
  });

  it("restores a runtime row when dispose reports a session mismatch", async () => {
    const stalePtySession = makeSession("session-mismatch", "lane-1", {
      ptyId: "pty-stale",
      toolType: "codex",
      runtimeState: "running",
    });
    listSessionsCachedMock.mockResolvedValue([stalePtySession]);
    (window as any).ade.pty.dispose.mockResolvedValueOnce({
      disposed: false,
      reason: "session-mismatch",
    });

    const { result } = renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(result.current.sessions[0]?.id).toBe("session-mismatch");
    });

    listSessionsCachedMock.mockClear();
    listSessionsCachedMock.mockRejectedValueOnce(new Error("refresh failed"));

    await act(async () => {
      await result.current.stopRuntime("pty-stale", "session-mismatch");
    });

    await waitFor(() => {
      expect(result.current.sessions[0]).toMatchObject({
        id: "session-mismatch",
        ptyId: "pty-stale",
        status: "running",
        runtimeState: "running",
      });
    });
    expect(listSessionsCachedMock).toHaveBeenCalledWith({ limit: 500 }, { force: true }, FAKE_TAB_BINDING);
  });

  it("launchPtySession can start a terminal in the background without changing the active tab", async () => {
    const workState = {
      openItemIds: ["existing-session"] as string[],
      activeItemId: "existing-session" as string | null,
      selectedItemId: "existing-session" as string | null,
      draftKind: "cli" as const,
      laneFilter: "all",
      search: "",
      sessionListOrganization: "by-lane" as const,
      workCollapsedLaneIds: [] as string[],
      workCollapsedTabGroupIds: [] as string[],
    };
    fakeAppStoreState = {
      ...fakeAppStoreState,
      workViewByProject: { "/fake/project": workState },
    };
    setWorkViewStateSpy.mockImplementation((_projectRoot: string, next: any) => {
      const resolved = typeof next === "function" ? next(workState) : { ...workState, ...next };
      Object.assign(workState, resolved);
    });
    listSessionsCachedMock.mockResolvedValue([makeSession("existing-session", "lane-1")]);
    (window as any).ade.pty.create.mockResolvedValueOnce({
      sessionId: "background-pty-session",
      ptyId: "pty-bg",
      pid: 1234,
    });

    const { result } = renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(listSessionsCachedMock).toHaveBeenCalled();
    });
    listSessionsCachedMock.mockClear();
    listSessionsCachedMock.mockResolvedValue([makeSession("existing-session", "lane-1")]);

    await act(async () => {
      await result.current.launchPtySession({
        laneId: "lane-1",
        profile: "codex",
        title: "Background prompt",
        disposition: "background",
      });
    });

    expect(result.current.sessions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "background-pty-session",
        ptyId: "pty-bg",
        title: "Background prompt",
        toolType: "codex",
        status: "running",
      }),
    ]));
    expect(workState.openItemIds).toEqual(["existing-session"]);
    expect(workState.activeItemId).toBe("existing-session");
    expect(workState.selectedItemId).toBe("existing-session");
    expect(focusSessionSpy).not.toHaveBeenCalledWith("background-pty-session");
  });

  it("applies optimistic UI for a session pinned to another open machine", async () => {
    // Regression: `canMutatePinnedProjectUi` used to require the pin to equal
    // the ACTIVE binding, which meant "stale detached launch". Under per-chat
    // runtime routing a pin that differs from the active binding is the normal
    // state for every chat whose lane lives on another machine — dropping those
    // updates would silently blank exactly the sessions that feature adds. The
    // question is now whether the pinned binding is still open.
    //
    // Where that optimistic row LANDS is a second question, and this test used
    // to assert the wrong answer (the active binding's roster). A foreign lane
    // id resolves against no lane the active binding knows, so the sidebar
    // rendered the row laneless under "Orphaned sessions: <lane uuid>". It now
    // goes to the owning machine's slice; the closed-pin case is unchanged.
    const otherMachine = {
      kind: "remote",
      key: "remote:target-b:project-b",
      targetId: "target-b",
      runtimeName: "MacBook Pro (97)",
      projectId: "project-b",
      rootPath: "/Users/admin/Projects/ADE",
      displayName: "ADE",
    } as const;
    const closedMachine = { ...otherMachine, key: "remote:target-z:project-z" } as const;

    fakeAppStoreState = {
      ...fakeAppStoreState,
      projectBinding: {
        kind: "local",
        key: "local:/fake/project",
        rootPath: "/fake/project",
        displayName: "Fake",
      },
      openRemoteProjectTabs: [otherMachine],
      openProjectTabRoots: ["/fake/project"],
    };

    (window as any).ade.pty.create
      .mockResolvedValueOnce({ sessionId: "foreign-open", ptyId: "pty-foreign", pid: 41 })
      .mockResolvedValueOnce({ sessionId: "foreign-closed", ptyId: "pty-closed", pid: 42 })
      .mockResolvedValueOnce({ sessionId: "local-background", ptyId: "pty-local", pid: 43 });

    const { result } = renderHook(() => useWorkSessions());
    await waitFor(() => {
      expect(listSessionsCachedMock).toHaveBeenCalled();
    });

    await act(async () => {
      await result.current.launchPtySession({
        laneId: "lane-1", profile: "codex", title: "On the other machine", pin: otherMachine as any,
      });
    });

    // The pinned binding is open but not active — its UI update must land, in
    // the machine slice that owns the lane rather than the active roster.
    expect(result.current.sessions).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "foreign-open" }),
    ]));
    expect(seedCrossMachineOptimisticSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: "foreign-open", ptyId: "pty-foreign", laneId: "lane-1" }),
      otherMachine,
    );
    // The active binding's lane cursor must not chase a foreign lane id.
    expect(selectLaneSpy).not.toHaveBeenCalledWith("lane-1");

    await act(async () => {
      await result.current.launchPtySession({
        laneId: "lane-1", profile: "codex", title: "On a closed machine", pin: closedMachine as any,
      });
    });

    // A pin for a project that is no longer open is still discarded.
    expect(result.current.sessions).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "foreign-closed" }),
    ]));

    await act(async () => {
      await result.current.launchPtySession({
        laneId: "lane-1",
        profile: "codex",
        title: "Open background local tab",
        pin: {
          kind: "local",
          key: "local:/fake/project",
          rootPath: "/fake/project",
          displayName: "Fake",
        },
      });
    });
    // A pin for the ACTIVE binding is still the active roster's own row.
    expect(result.current.sessions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "local-background", ptyId: "pty-local" }),
    ]));
  });

  it("groups a foreign-pinned launch under its own machine instead of orphaning it", async () => {
    // The Windows report: bound to another machine, a CLI/shell launched into
    // THIS computer's Primary lane appeared as a loose top-level row with no
    // lane chip, next to "Orphaned sessions: <lane uuid> — The lane record is
    // missing from the latest runtime snapshot". The lane record was never
    // missing: the row had been filed against a machine whose lane list cannot
    // contain that id. Nothing here is platform-specific — the ids never touch
    // the filesystem — so this holds identically on macOS and Linux.
    const thisComputer = {
      kind: "local",
      key: "local:C:\\Users\\arul2\\Documents\\Programming\\ADE",
      rootPath: "C:\\Users\\arul2\\Documents\\Programming\\ADE",
      displayName: "ADE",
    } as const;
    fakeAppStoreState = {
      ...fakeAppStoreState,
      // The tab is bound to the Mac; `lanes` therefore holds the MAC's lanes,
      // and the launched lane id belongs to the Windows machine.
      projectBinding: {
        kind: "remote",
        key: "remote:mac-studio:project-mac",
        targetId: "mac-studio",
        runtimeName: "Mac Studio",
        projectId: "project-mac",
        rootPath: "/Users/admin/Projects/ADE",
        displayName: "ADE",
      },
      lanes: [{ id: "mac-primary", name: "Primary" }],
      openRemoteProjectTabs: [],
      openProjectTabRoots: [thisComputer.rootPath],
    };
    (window as any).ade.pty.create.mockResolvedValueOnce({
      sessionId: "windows-cli",
      ptyId: "pty-win",
      pid: 7,
    });

    const { result } = renderHook(() => useWorkSessions());
    await waitFor(() => {
      expect(listSessionsCachedMock).toHaveBeenCalled();
    });

    await act(async () => {
      await result.current.launchPtySession({
        laneId: "windows-primary",
        profile: "claude",
        title: "Hi, this is a test, say hi",
        pin: thisComputer as any,
      });
    });

    expect(seedCrossMachineOptimisticSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: "windows-cli", laneId: "windows-primary" }),
      thisComputer,
    );
    // Nothing in the active roster carries a lane the active binding cannot
    // name — that is exactly what the orphan group renders.
    const knownLaneIds = new Set(["mac-primary"]);
    expect(result.current.sessions.filter((session) => !knownLaneIds.has(session.laneId))).toEqual([]);
  });

  it("opens a foreign union chat in the Work view without adding it to the local session list", async () => {
    const foreign = makeSession("foreign-chat", "foreign-lane");
    const workState = {
      openItemIds: ["foreign-chat"],
      activeItemId: "foreign-chat",
      selectedItemId: "foreign-chat",
      gridSets: [],
      activeGridSetId: null,
      draftKind: "chat" as const,
      draftLaneId: null,
      laneFilter: "all",
      search: "",
      sessionListOrganization: "by-lane" as const,
      workCollapsedLaneIds: [],
      workCollapsedSectionIds: [],
      workCollapsedTabGroupIds: [],
      workSidebarOpen: false,
      // From the real default rather than by hand: the by-hand copies drifted
      // when `workSidebarTab` was renamed and kept a key the type no longer has.
      workSidebarTool: createDefaultWorkProjectViewState().workSidebarTool,
      workSidebarWidthPct: 36,
      laneSessionOrder: {},
      pinnedSessionIds: [],
    };
    fakeAppStoreState = {
      ...fakeAppStoreState,
      workViewByProject: {
        "/fake/project": workState,
      },
      crossMachineLanesByMachineId: {
        "target-b": {
          machineId: "target-b",
          machineName: "MacBook Pro (97)",
          targetId: "target-b",
          projectId: "project-b",
          binding: {
            kind: "remote",
            key: "remote:target-b:project-b",
            targetId: "target-b",
            runtimeName: "MacBook Pro (97)",
            projectId: "project-b",
            rootPath: "/repo-b",
            displayName: "Repo B",
          },
          online: true,
          lanes: [],
          sessions: [foreign],
          prs: [],
          lastSyncedAtMs: Date.now(),
          error: null,
        },
      },
    };

    const { result } = renderHook(() => useWorkSessions());
    await waitFor(() => expect(listSessionsCachedMock).toHaveBeenCalled());

    expect(result.current.sessions).not.toContainEqual(foreign);
    expect(result.current.visibleSessions).toContainEqual(foreign);
    expect(selectLaneSpy).not.toHaveBeenCalledWith("foreign-lane");
    const appliedStates = setWorkViewStateSpy.mock.calls.map(([, next]) => (
      typeof next === "function" ? next(workState) : { ...workState, ...next }
    ));
    expect(appliedStates).not.toContainEqual(expect.objectContaining({
      openItemIds: [],
      activeItemId: null,
      selectedItemId: null,
    }));
  });

  it("retains a slow machine's sessions and runtime pin through repeated A-only refill applies", async () => {
    const foreignA = makeSession("foreign-a", "lane-a");
    const foreignB = makeSession("foreign-b", "lane-b");
    const bindingA = {
      kind: "remote",
      key: "remote:target-a:project-a",
      targetId: "target-a",
      runtimeName: "Machine A",
      projectId: "project-a",
      rootPath: "/repo-a",
      displayName: "Repo A",
    } as const;
    const bindingB = {
      kind: "remote",
      key: "remote:target-b:project-b",
      targetId: "target-b",
      runtimeName: "Machine B",
      projectId: "project-b",
      rootPath: "/repo-b",
      displayName: "Repo B",
    } as const;
    const workState = {
      openItemIds: [foreignA.id, foreignB.id],
      activeItemId: foreignB.id,
      selectedItemId: foreignB.id,
      gridSets: [{ id: "grid-1", layoutId: "layout-grid-1", sessionIds: [foreignA.id, foreignB.id] }],
      activeGridSetId: null,
      draftKind: "chat" as const,
      draftLaneId: null,
      laneFilter: "all",
      search: "",
      sessionListOrganization: "by-lane" as const,
      workCollapsedLaneIds: [],
      workCollapsedSectionIds: [],
      workCollapsedTabGroupIds: [],
      workSidebarOpen: false,
      // From the real default rather than by hand: the by-hand copies drifted
      // when `workSidebarTab` was renamed and kept a key the type no longer has.
      workSidebarTool: createDefaultWorkProjectViewState().workSidebarTool,
      workSidebarWidthPct: 36,
      laneSessionOrder: {},
      pinnedSessionIds: [],
    };
    fakeAppStoreState = {
      ...fakeAppStoreState,
      workViewByProject: { "/fake/project": workState },
      crossMachineLaneIntendedMachineIds: ["target-a", "target-b"],
      crossMachineLanesByMachineId: {
        "target-a": {
          machineId: "target-a",
          machineName: "Machine A",
          binding: bindingA,
          lanes: [{ id: "lane-a" }],
          sessions: [foreignA],
          prs: [],
        },
        "target-b": {
          machineId: "target-b",
          machineName: "Machine B",
          binding: bindingB,
          lanes: [{ id: "lane-b" }],
          sessions: [foreignB],
          prs: [],
        },
      },
    };

    const { result, rerender } = renderHook(() => useWorkSessions());
    await waitFor(() => expect(result.current.sessionsById.get(foreignB.id)).toBe(foreignB));

    // applyCrossMachineLaneScope clears the replacement map before reads settle.
    fakeAppStoreState = {
      ...fakeAppStoreState,
      crossMachineLanesByMachineId: {},
    };
    rerender();

    expect(result.current.sessionsById.get(foreignA.id)).toBe(foreignA);
    expect(result.current.sessionsById.get(foreignB.id)).toBe(foreignB);

    // Machine A resolves first. Its slice is authoritative for A only; B remains
    // visible and its grid membership stays valid while B's read is still pending.
    fakeAppStoreState = {
      ...fakeAppStoreState,
      crossMachineLanesByMachineId: {
        "target-a": {
          machineId: "target-a",
          machineName: "Machine A",
          binding: bindingA,
          lanes: [{ id: "lane-a" }],
          sessions: [{ ...foreignA, lastOutputPreview: "fresh-a" }],
          prs: [],
        },
      },
    };
    rerender();

    expect(result.current.sessionsById.get(foreignA.id)?.lastOutputPreview).toBe("fresh-a");
    expect(result.current.sessionsById.get(foreignB.id)).toBe(foreignB);
    expect(result.current.resolveSessionRuntimePin(foreignB)?.key).toBe(bindingB.key);
    expect(result.current.visibleSessions).toContainEqual(foreignB);
    expect(result.current.gridSets[0]?.sessionIds).toEqual([foreignA.id, foreignB.id]);

    // Another A-only apply is a new slice result, not completion of the whole
    // scope. B remains retained because membership still says it is intended.
    fakeAppStoreState = {
      ...fakeAppStoreState,
      crossMachineLanesByMachineId: {
        "target-a": {
          machineId: "target-a",
          machineName: "Machine A",
          binding: bindingA,
          lanes: [{ id: "lane-a" }],
          sessions: [{ ...foreignA, lastOutputPreview: "fresher-a" }],
          prs: [],
        },
      },
    };
    rerender();

    expect(result.current.sessionsById.get(foreignA.id)?.lastOutputPreview).toBe("fresher-a");
    expect(result.current.sessionsById.get(foreignB.id)).toBe(foreignB);
    expect(result.current.resolveSessionRuntimePin(foreignB)?.key).toBe(bindingB.key);
  });

  it("prunes retained sessions, tabs, and pins when a machine is removed mid-refill", async () => {
    const foreignA = makeSession("scope-a", "lane-a");
    const foreignB = makeSession("scope-b", "lane-b");
    const bindingA = {
      kind: "remote",
      key: "remote:target-a:project-a",
      targetId: "target-a",
      runtimeName: "Machine A",
      projectId: "project-a",
      rootPath: "/repo-a",
      displayName: "Repo A",
    } as const;
    const bindingB = {
      kind: "remote",
      key: "remote:target-b:project-b",
      targetId: "target-b",
      runtimeName: "Machine B",
      projectId: "project-b",
      rootPath: "/repo-b",
      displayName: "Repo B",
    } as const;
    const workState = {
      ...createDefaultWorkProjectViewState(),
      openItemIds: [foreignA.id, foreignB.id],
      activeItemId: foreignB.id,
      selectedItemId: foreignB.id,
      gridSets: [{
        id: "grid-1",
        layoutId: "layout-grid-1",
        sessionIds: [foreignA.id, foreignB.id],
      }],
    };
    fakeAppStoreState = {
      ...fakeAppStoreState,
      workViewByProject: { "/fake/project": workState },
      crossMachineLaneIntendedMachineIds: ["target-a", "target-b"],
      crossMachineLanesByMachineId: {
        "target-a": {
          machineId: "target-a",
          machineName: "Machine A",
          binding: bindingA,
          lanes: [{ id: "lane-a" }],
          sessions: [foreignA],
          prs: [],
        },
        "target-b": {
          machineId: "target-b",
          machineName: "Machine B",
          binding: bindingB,
          lanes: [{ id: "lane-b" }],
          sessions: [foreignB],
          prs: [],
        },
      },
    };

    const { result, rerender } = renderHook(() => useWorkSessions());
    await waitFor(() => expect(result.current.sessionsById.has(foreignB.id)).toBe(true));
    expect(result.current.resolveSessionRuntimePin(foreignB)?.key).toBe(bindingB.key);

    // The wholesale clear starts the refill; both machines are still intended.
    fakeAppStoreState = {
      ...fakeAppStoreState,
      crossMachineLanesByMachineId: {},
    };
    rerender();
    expect(result.current.sessionsById.has(foreignB.id)).toBe(true);
    expect(result.current.resolveSessionRuntimePin(foreignB)?.key).toBe(bindingB.key);

    setWorkViewStateSpy.mockClear();
    // B is deliberately forgotten before its slice arrives. Scope intent is
    // authoritative even though the arriving record only contains A.
    fakeAppStoreState = {
      ...fakeAppStoreState,
      crossMachineLaneIntendedMachineIds: ["target-a"],
      crossMachineLanesByMachineId: {
        "target-a": {
          machineId: "target-a",
          machineName: "Machine A",
          binding: bindingA,
          lanes: [{ id: "lane-a" }],
          sessions: [foreignA],
          prs: [],
        },
      },
    };
    rerender();

    expect(result.current.sessionsById.has(foreignA.id)).toBe(true);
    expect(result.current.sessionsById.has(foreignB.id)).toBe(false);
    expect(result.current.visibleSessions).not.toContainEqual(foreignB);
    expect(result.current.resolveSessionRuntimePin(foreignB)).toBeNull();

    await waitFor(() => expect(setWorkViewStateSpy).toHaveBeenCalled());
    const pruneUpdate = [...setWorkViewStateSpy.mock.calls]
      .reverse()
      .map((call) => call[1])
      .find((next) => typeof next === "function");
    expect(typeof pruneUpdate).toBe("function");
    expect((pruneUpdate as (prev: typeof workState) => typeof workState)(workState)).toMatchObject({
      openItemIds: [foreignA.id],
      activeItemId: foreignA.id,
      selectedItemId: foreignA.id,
    });
  });

  it("removes a foreign union member when its present machine slice no longer reports it", async () => {
    const foreign = makeSession("foreign-removed", "foreign-lane");
    fakeAppStoreState = {
      ...fakeAppStoreState,
      crossMachineLanesByMachineId: {
        "target-b": {
          machineId: "target-b",
          machineName: "Machine B",
          lanes: [{ id: "foreign-lane" }],
          sessions: [foreign],
          prs: [],
        },
      },
    };

    const { result, rerender } = renderHook(() => useWorkSessions());
    await waitFor(() => expect(result.current.sessionsById.has(foreign.id)).toBe(true));

    fakeAppStoreState = {
      ...fakeAppStoreState,
      crossMachineLanesByMachineId: {
        "target-b": {
          machineId: "target-b",
          machineName: "Machine B",
          lanes: [{ id: "foreign-lane" }],
          sessions: [],
          prs: [],
        },
      },
    };
    rerender();

    expect(result.current.sessionsById.has(foreign.id)).toBe(false);
    expect(result.current.visibleSessions).not.toContainEqual(foreign);
    expect(result.current.runningSessions).not.toContainEqual(foreign);
  });

  it("launchPtySession carries its project pin into stopRuntime", async () => {
    const pin = {
      kind: "local",
      key: "local:/origin/project",
      rootPath: "/origin/project",
      displayName: "Origin",
    } as const;
    fakeAppStoreState = {
      ...fakeAppStoreState,
      projectBinding: {
        kind: "local",
        key: "local:/fake/project",
        rootPath: "/fake/project",
        displayName: "Fake",
      },
      openProjectTabRoots: [pin.rootPath],
    };
    (window as any).ade.pty.create.mockResolvedValueOnce({
      sessionId: "pinned-pty-session",
      ptyId: "pinned-pty",
      pid: 1234,
    });
    listSessionsCachedMock.mockResolvedValue([]);

    const { result } = renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(listSessionsCachedMock).toHaveBeenCalled();
    });

    await act(async () => {
      await result.current.launchPtySession({
        laneId: "lane-1",
        profile: "codex",
        title: "Pinned prompt",
        pin,
      });
    });

    expect((window as any).ade.pty.create).toHaveBeenLastCalledWith(expect.objectContaining({
      laneId: "lane-1",
      title: "Pinned prompt",
    }), pin);

    await act(async () => {
      await result.current.stopRuntime("pinned-pty", "pinned-pty-session");
    });

    expect((window as any).ade.pty.dispose).toHaveBeenLastCalledWith({
      ptyId: "pinned-pty",
      sessionId: "pinned-pty-session",
    }, pin);
  });

  it("keeps a remembered foreign pin while the cross-machine lane map is cleared", async () => {
    const foreignBinding = {
      kind: "remote",
      key: "remote:target-b:project-b",
      targetId: "target-b",
      runtimeName: "Machine B",
      projectId: "project-b",
      rootPath: "/repo-b",
      displayName: "Repo B",
    } as const;
    const foreignSession = makeSession("pin-flap", "lane-b", {
      ptyId: "pty-pin-flap",
      toolType: "codex",
    });
    fakeAppStoreState = {
      ...fakeAppStoreState,
      projectBinding: {
        kind: "local",
        key: "local:/fake/project",
        rootPath: "/fake/project",
        displayName: "Fake",
      },
      crossMachineLanesByMachineId: {
        "target-b": {
          binding: foreignBinding,
          lanes: [{ id: "lane-b" }],
          sessions: [foreignSession],
          prs: [],
        },
      },
    };

    const { result, rerender } = renderHook(() => useWorkSessions());
    await waitFor(() => expect(listSessionsCachedMock).toHaveBeenCalled());
    act(() => {
      result.current.machineRouter.rememberSessionPin(foreignSession, foreignBinding);
    });
    expect(result.current.resolveSessionRuntimePin(foreignSession)).toBe(foreignBinding);

    fakeAppStoreState = {
      ...fakeAppStoreState,
      crossMachineLanesByMachineId: {},
    };
    rerender();

    expect(result.current.machineRouter.isLivePin(foreignBinding)).toBe(false);
    expect(result.current.resolveSessionRuntimePin(foreignSession)).toBe(foreignBinding);
    act(() => {
      result.current.machineRouter.forgetSessionPin(foreignSession);
    });
  });

  it("resolves a remembered pin to the tab's copy after the tab rebinds to that machine", async () => {
    const activeBinding = {
      kind: "remote",
      key: "remote:target-b:project-b",
      targetId: "target-b",
      runtimeName: "Machine B",
      projectId: "project-b",
      rootPath: "/repo-b",
      displayName: "Repo B",
    } as const;
    const session = makeSession("pin-now-active", "lane-b", {
      ptyId: "pty-pin-now-active",
      toolType: "codex",
    });
    fakeAppStoreState = {
      ...fakeAppStoreState,
      projectBinding: activeBinding,
      crossMachineLanesByMachineId: {},
    };

    const { result } = renderHook(() => useWorkSessions());
    await waitFor(() => expect(listSessionsCachedMock).toHaveBeenCalled());
    act(() => {
      result.current.machineRouter.rememberSessionPin(session, activeBinding);
    });

    expect(result.current.resolveSessionRuntimePin(session)?.key).toBe(activeBinding.key);
    act(() => {
      result.current.machineRouter.forgetSessionPin(session);
    });
  });

  it("keeps a bound-path sticky pin after the tab dropdown moves to another machine", async () => {
    const studioBinding = {
      kind: "remote" as const,
      key: "remote:target-studio:project-a",
      targetId: "target-studio",
      runtimeName: "Mac Studio",
      projectId: "project-a",
      rootPath: "/remote/repo-a",
      displayName: "Repo A",
    };
    const macbookBinding = {
      kind: "local" as const,
      key: "local:/fake/project",
      rootPath: "/fake/project",
      displayName: "MacBook",
    };
    const session = makeSession("studio-chat", "lane-studio", {
      toolType: "claude-chat",
    });
    fakeAppStoreState = {
      ...fakeAppStoreState,
      projectBinding: studioBinding,
      crossMachineLanesByMachineId: {
        "target-studio": {
          binding: studioBinding,
          lanes: [{ id: "lane-studio" }],
          sessions: [session],
          prs: [],
        },
      },
    };

    const { result, rerender } = renderHook(() => useWorkSessions());
    await waitFor(() => expect(listSessionsCachedMock).toHaveBeenCalled());
    expect(result.current.resolveSessionRuntimePin(session)?.key).toBe(studioBinding.key);
    act(() => {
      result.current.machineRouter.rememberSessionPin(session, null);
    });

    fakeAppStoreState = {
      ...fakeAppStoreState,
      projectBinding: macbookBinding,
      crossMachineLanesByMachineId: {},
    };
    rerender();

    expect(result.current.resolveSessionRuntimePin(session)?.key).toBe(studioBinding.key);
    act(() => {
      result.current.machineRouter.forgetSessionPin(session);
    });
  });

  it("keeps retained slices across a same-repo tab machine switch while the live map is empty", async () => {
    const studioBinding = {
      kind: "remote" as const,
      key: "remote:target-studio:project-a",
      targetId: "target-studio",
      runtimeName: "Mac Studio",
      projectId: "project-a",
      rootPath: "/remote/repo-a",
      displayName: "Repo A",
      gitOriginUrl: "git@github.com:acme/repo-a.git",
    };
    const macbookBinding = {
      kind: "local" as const,
      key: "local:/fake/project",
      rootPath: "/fake/project",
      displayName: "MacBook",
      gitOriginUrl: "git@github.com:acme/repo-a.git",
    };
    const session = makeSession("studio-retained", "lane-studio", {
      toolType: "claude-chat",
    });
    fakeAppStoreState = {
      ...fakeAppStoreState,
      projectBinding: studioBinding,
      crossMachineLaneIntendedMachineIds: ["target-studio"],
      crossMachineLanesByMachineId: {
        "target-studio": {
          machineId: "target-studio",
          machineName: "Mac Studio",
          binding: studioBinding,
          lanes: [{ id: "lane-studio" }],
          sessions: [session],
          prs: [],
        },
      },
    };

    const { result, rerender } = renderHook(() => useWorkSessions());
    await waitFor(() => expect(result.current.sessionsById.get(session.id)).toBe(session));
    expect(result.current.resolveSessionRuntimePin(session)?.key).toBe(studioBinding.key);

    fakeAppStoreState = {
      ...fakeAppStoreState,
      projectBinding: macbookBinding,
      crossMachineLanesByMachineId: {},
    };
    rerender();

    expect(result.current.sessionsById.get(session.id)).toBe(session);
    expect(result.current.resolveSessionRuntimePin(session)?.key).toBe(studioBinding.key);
  });

  it("keeps the focused session selected across a same-repo tab machine switch", async () => {
    const studioBinding = {
      kind: "remote" as const,
      key: "remote:target-studio:project-a",
      targetId: "target-studio",
      runtimeName: "Mac Studio",
      projectId: "project-a",
      rootPath: "/remote/repo-a",
      displayName: "Repo A",
      gitOriginUrl: "git@github.com:acme/repo-a.git",
    };
    const macbookBinding = {
      kind: "local" as const,
      key: "local:/fake/project",
      rootPath: "/fake/project",
      displayName: "MacBook",
      gitOriginUrl: "git@github.com:acme/repo-a.git",
    };
    const session = makeSession("studio-focused", "lane-studio", {
      toolType: "claude-chat",
    });
    fakeAppStoreState = {
      ...fakeAppStoreState,
      projectBinding: studioBinding,
      crossMachineLaneIntendedMachineIds: ["target-studio"],
      crossMachineLanesByMachineId: {
        "target-studio": {
          machineId: "target-studio",
          machineName: "Mac Studio",
          binding: studioBinding,
          lanes: [{ id: "lane-studio" }],
          sessions: [session],
          prs: [],
        },
      },
      workViewByProject: {
        [studioBinding.key]: {
          ...createDefaultWorkProjectViewState(),
          activeItemId: session.id,
          selectedItemId: session.id,
          openItemIds: [session.id],
          workSidebarOpen: true,
          workSidebarTool: "git",
          workSidebarOpenTools: ["git"],
        },
      },
    };

    const { rerender } = renderHook(() => useWorkSessions());
    await waitFor(() => expect(listSessionsCachedMock).toHaveBeenCalled());
    setWorkViewStateSpy.mockClear();

    fakeAppStoreState = {
      ...fakeAppStoreState,
      projectBinding: macbookBinding,
    };
    rerender();

    const write = setWorkViewStateSpy.mock.calls.filter(([key]) => key === "/fake/project").at(-1)?.[1] as
      | Record<string, unknown>
      | ((prev: Record<string, unknown>) => Record<string, unknown>)
      | undefined;
    expect(write, "the switch writes the project's Work view").toBeDefined();
    const next = typeof write === "function" ? write(createDefaultWorkProjectViewState()) : write;
    expect(next).toMatchObject({
      activeItemId: session.id,
      selectedItemId: session.id,
      workSidebarOpen: true,
      workSidebarTool: "git",
    });
  });

  it("does not copy Work selection onto a different repository", async () => {
    const studioBinding = {
      kind: "remote" as const,
      key: "remote:target-studio:project-a",
      targetId: "target-studio",
      runtimeName: "Mac Studio",
      projectId: "project-a",
      rootPath: "/remote/repo-a",
      displayName: "Repo A",
      gitOriginUrl: "git@github.com:acme/repo-a.git",
    };
    const otherRepoBinding = {
      kind: "local" as const,
      key: "local:/other/project",
      rootPath: "/other/project",
      displayName: "Other repo",
      gitOriginUrl: "git@github.com:acme/repo-b.git",
    };
    const session = makeSession("studio-focused", "lane-studio", {
      toolType: "claude-chat",
    });
    fakeAppStoreState = {
      ...fakeAppStoreState,
      project: { rootPath: "/other/project" },
      projectBinding: studioBinding,
      workViewByProject: {
        [studioBinding.key]: {
          ...createDefaultWorkProjectViewState(),
          activeItemId: session.id,
          selectedItemId: session.id,
          openItemIds: [session.id],
        },
      },
    };

    const { rerender } = renderHook(() => useWorkSessions());
    await waitFor(() => expect(listSessionsCachedMock).toHaveBeenCalled());
    setWorkViewStateSpy.mockClear();

    fakeAppStoreState = {
      ...fakeAppStoreState,
      projectBinding: otherRepoBinding,
    };
    rerender();

    expect(setWorkViewStateSpy).not.toHaveBeenCalledWith(
      "/other/project",
      expect.objectContaining({ activeItemId: session.id }),
    );
  });

  it("drops retained slices when the tab moves to a different repository", async () => {
    const studioBinding = {
      kind: "remote" as const,
      key: "remote:target-studio:project-a",
      targetId: "target-studio",
      runtimeName: "Mac Studio",
      projectId: "project-a",
      rootPath: "/remote/repo-a",
      displayName: "Repo A",
      gitOriginUrl: "git@github.com:acme/repo-a.git",
    };
    const otherRepoBinding = {
      kind: "local" as const,
      key: "local:/other/project",
      rootPath: "/other/project",
      displayName: "Other",
      gitOriginUrl: "git@github.com:acme/other.git",
    };
    const session = makeSession("studio-leaked", "lane-studio", {
      toolType: "claude-chat",
    });
    fakeAppStoreState = {
      ...fakeAppStoreState,
      projectBinding: studioBinding,
      crossMachineLaneIntendedMachineIds: ["target-studio"],
      crossMachineLanesByMachineId: {
        "target-studio": {
          machineId: "target-studio",
          machineName: "Mac Studio",
          binding: studioBinding,
          lanes: [{ id: "lane-studio" }],
          sessions: [session],
          prs: [],
        },
      },
    };

    const { result, rerender } = renderHook(() => useWorkSessions());
    await waitFor(() => expect(result.current.sessionsById.get(session.id)).toBe(session));

    fakeAppStoreState = {
      ...fakeAppStoreState,
      project: { rootPath: otherRepoBinding.rootPath, name: "Other" },
      projectBinding: otherRepoBinding,
      crossMachineLanesByMachineId: {},
    };
    rerender();

    expect(result.current.sessionsById.get(session.id)).toBeUndefined();
  });

  it("keeps origin-less local slices when recents prove the same repository", async () => {
    rememberProjectOriginSummaries([
      {
        rootPath: "/fake/project",
        kind: "local",
        gitOriginUrl: "git@github.com:acme/repo-a.git",
      },
    ]);
    const studioBinding = {
      kind: "remote" as const,
      key: "remote:target-studio:project-a",
      targetId: "target-studio",
      runtimeName: "Mac Studio",
      projectId: "project-a",
      rootPath: "/remote/repo-a",
      displayName: "Repo A",
      gitOriginUrl: "git@github.com:acme/repo-a.git",
    };
    const macbookBinding = {
      kind: "local" as const,
      key: "local:/fake/project",
      rootPath: "/fake/project",
      displayName: "MacBook",
    };
    const session = makeSession("studio-recents-keep", "lane-studio", {
      toolType: "claude-chat",
    });
    fakeAppStoreState = {
      ...fakeAppStoreState,
      projectBinding: studioBinding,
      crossMachineLaneIntendedMachineIds: ["target-studio"],
      crossMachineLanesByMachineId: {
        "target-studio": {
          machineId: "target-studio",
          machineName: "Mac Studio",
          binding: studioBinding,
          lanes: [{ id: "lane-studio" }],
          sessions: [session],
          prs: [],
        },
      },
    };

    const { result, rerender } = renderHook(() => useWorkSessions());
    await waitFor(() => expect(result.current.sessionsById.get(session.id)).toBe(session));

    fakeAppStoreState = {
      ...fakeAppStoreState,
      projectBinding: macbookBinding,
      crossMachineLanesByMachineId: {},
    };
    rerender();

    expect(result.current.sessionsById.get(session.id)).toBe(session);
  });

  it("drops origin-less local slices when recents prove a different repository", async () => {
    rememberProjectOriginSummaries([
      {
        rootPath: "/other/project",
        kind: "local",
        gitOriginUrl: "git@github.com:acme/other.git",
      },
    ]);
    const studioBinding = {
      kind: "remote" as const,
      key: "remote:target-studio:project-a",
      targetId: "target-studio",
      runtimeName: "Mac Studio",
      projectId: "project-a",
      rootPath: "/remote/repo-a",
      displayName: "Repo A",
      gitOriginUrl: "git@github.com:acme/repo-a.git",
    };
    const otherRepoBinding = {
      kind: "local" as const,
      key: "local:/other/project",
      rootPath: "/other/project",
      displayName: "Other",
    };
    const session = makeSession("studio-recents-drop", "lane-studio", {
      toolType: "claude-chat",
    });
    fakeAppStoreState = {
      ...fakeAppStoreState,
      projectBinding: studioBinding,
      crossMachineLaneIntendedMachineIds: ["target-studio"],
      crossMachineLanesByMachineId: {
        "target-studio": {
          machineId: "target-studio",
          machineName: "Mac Studio",
          binding: studioBinding,
          lanes: [{ id: "lane-studio" }],
          sessions: [session],
          prs: [],
        },
      },
    };

    const { result, rerender } = renderHook(() => useWorkSessions());
    await waitFor(() => expect(result.current.sessionsById.get(session.id)).toBe(session));

    fakeAppStoreState = {
      ...fakeAppStoreState,
      project: { rootPath: otherRepoBinding.rootPath, name: "Other" },
      projectBinding: otherRepoBinding,
      crossMachineLanesByMachineId: {},
    };
    rerender();

    expect(result.current.sessionsById.get(session.id)).toBeUndefined();
  });

  it("drops retained slices when a local tab has no origin to prove same-repo", async () => {
    const studioBinding = {
      kind: "remote" as const,
      key: "remote:target-studio:project-a",
      targetId: "target-studio",
      runtimeName: "Mac Studio",
      projectId: "project-a",
      rootPath: "/remote/repo-a",
      displayName: "Repo A",
      gitOriginUrl: "git@github.com:acme/repo-a.git",
    };
    const unknownLocal = {
      kind: "local" as const,
      key: "local:/unknown/project",
      rootPath: "/unknown/project",
      displayName: "Unknown",
    };
    const session = makeSession("studio-unknown-drop", "lane-studio", {
      toolType: "claude-chat",
    });
    fakeAppStoreState = {
      ...fakeAppStoreState,
      projectBinding: studioBinding,
      crossMachineLaneIntendedMachineIds: ["target-studio"],
      crossMachineLanesByMachineId: {
        "target-studio": {
          machineId: "target-studio",
          machineName: "Mac Studio",
          binding: studioBinding,
          lanes: [{ id: "lane-studio" }],
          sessions: [session],
          prs: [],
        },
      },
    };

    const { result, rerender } = renderHook(() => useWorkSessions());
    await waitFor(() => expect(result.current.sessionsById.get(session.id)).toBe(session));

    fakeAppStoreState = {
      ...fakeAppStoreState,
      project: { rootPath: unknownLocal.rootPath, name: "Unknown" },
      projectBinding: unknownLocal,
      crossMachineLanesByMachineId: {},
    };
    rerender();

    expect(result.current.sessionsById.get(session.id)).toBeUndefined();
  });

  it("stops a restored foreign session on its owning binding without a launch-registry entry", async () => {
    const foreignBinding = {
      kind: "remote",
      key: "remote:target-b:project-b",
      targetId: "target-b",
      runtimeName: "Machine B",
      projectId: "project-b",
      rootPath: "/repo-b",
      displayName: "Repo B",
    } as const;
    const foreignSession = makeSession("restored-foreign", "lane-b", {
      ptyId: "pty-restored-foreign",
      toolType: "codex",
    });
    fakeAppStoreState = {
      ...fakeAppStoreState,
      projectBinding: {
        kind: "local",
        key: "local:/fake/project",
        rootPath: "/fake/project",
        displayName: "Fake",
      },
      openRemoteProjectTabs: [foreignBinding],
      crossMachineLanesByMachineId: {
        "target-b": {
          binding: foreignBinding,
          lanes: [{ id: "lane-b" }],
          sessions: [foreignSession],
          prs: [],
        },
      },
    };

    const { result } = renderHook(() => useWorkSessions());
    await waitFor(() => expect(listSessionsCachedMock).toHaveBeenCalled());

    await act(async () => {
      await result.current.stopRuntime("pty-restored-foreign", "restored-foreign");
    });

    expect((window as any).ade.pty.dispose).toHaveBeenLastCalledWith({
      ptyId: "pty-restored-foreign",
      sessionId: "restored-foreign",
    }, foreignBinding);
  });

  it("uses the owning machine slice after reload when active and foreign sessions share a lane id", async () => {
    const foreignBinding = {
      kind: "remote",
      key: "remote:target-b:project-b",
      targetId: "target-b",
      runtimeName: "Machine B",
      projectId: "project-b",
      rootPath: "/repo-b",
      displayName: "Repo B",
    } as const;
    const localSession = makeSession("duplicate-lane-local", "lane-1", {
      ptyId: "pty-duplicate-lane-local",
      toolType: "codex",
    });
    const foreignSession = makeSession("duplicate-lane-foreign", "lane-1", {
      ptyId: "pty-duplicate-lane-foreign",
      toolType: "codex",
    });
    // Simulate a fresh renderer: neither stable id has an in-memory launch pin.
    forgetWorkPtyLaunchPin(foreignSession);
    expect(workPtyLaunchPinFor(foreignSession)).toBeNull();
    fakeAppStoreState = {
      ...fakeAppStoreState,
      projectBinding: {
        kind: "local",
        key: "local:/fake/project",
        rootPath: "/fake/project",
        displayName: "Fake",
      },
      crossMachineLanesByMachineId: {
        "target-b": {
          machineId: "target-b",
          machineName: "Machine B",
          targetId: "target-b",
          projectId: "project-b",
          binding: foreignBinding,
          online: true,
          lanes: [{ id: "lane-1" }],
          sessions: [foreignSession],
          prs: [],
          lastSyncedAtMs: Date.now(),
          error: null,
        },
      },
    };
    listSessionsCachedMock.mockResolvedValue([localSession]);

    const { result } = renderHook(() => useWorkSessions());
    await waitFor(() => expect(result.current.sessions).toContainEqual(localSession));

    expect(result.current.resolveSessionRuntimePin(foreignSession)).toBe(foreignBinding);
    expect(result.current.resolveSessionRuntimePin(localSession)?.key).toBe("local:/fake/project");
  });

  it("stopAllRuntimes stops each PTY on its own copy", async () => {
    const foreignBinding = {
      kind: "remote",
      key: "remote:target-b:project-b",
      targetId: "target-b",
      runtimeName: "Machine B",
      projectId: "project-b",
      rootPath: "/repo-b",
      displayName: "Repo B",
    } as const;
    const localSession = makeSession("stop-all-local", "lane-1", {
      ptyId: "pty-stop-all-local",
      toolType: "codex",
    });
    const foreignSession = makeSession("stop-all-foreign", "lane-b", {
      ptyId: "pty-stop-all-foreign",
      toolType: "codex",
    });
    fakeAppStoreState = {
      ...fakeAppStoreState,
      projectBinding: {
        kind: "local",
        key: "local:/fake/project",
        rootPath: "/fake/project",
        displayName: "Fake",
      },
      openRemoteProjectTabs: [foreignBinding],
      crossMachineLanesByMachineId: {
        "target-b": {
          binding: foreignBinding,
          lanes: [{ id: "lane-b" }],
          sessions: [foreignSession],
          prs: [],
        },
      },
    };
    listSessionsCachedMock.mockResolvedValue([localSession]);

    const { result } = renderHook(() => useWorkSessions());
    await waitFor(() => expect(result.current.runningSessions).toHaveLength(2));

    await act(async () => {
      await result.current.stopAllRuntimes();
    });

    expect((window as any).ade.pty.dispose).toHaveBeenCalledWith({
      ptyId: "pty-stop-all-local",
      sessionId: "stop-all-local",
    }, expect.objectContaining({ key: "local:/fake/project" }));
    expect((window as any).ade.pty.dispose).toHaveBeenCalledWith({
      ptyId: "pty-stop-all-foreign",
      sessionId: "stop-all-foreign",
    }, foreignBinding);
  });

  it("keeps routing and stop callback identities stable across session refreshes", async () => {
    const first = makeSession("identity-stable", "lane-1", {
      ptyId: "pty-identity-stable",
      toolType: "codex",
      lastOutputPreview: "before",
    });
    const refreshed = { ...first, lastOutputPreview: "after" };
    listSessionsCachedMock.mockResolvedValue([first]);

    const { result } = renderHook(() => useWorkSessions());
    await waitFor(() => expect(result.current.sessions).toContainEqual(first));
    const initialResolver = result.current.resolveSessionRuntimePin;
    const initialStopRuntime = result.current.stopRuntime;
    const initialStopAllRuntimes = result.current.stopAllRuntimes;

    listSessionsCachedMock.mockResolvedValue([refreshed]);
    await act(async () => {
      await result.current.refresh({ force: true });
    });
    await waitFor(() => expect(result.current.sessions).toContainEqual(refreshed));

    expect(result.current.resolveSessionRuntimePin).toBe(initialResolver);
    expect(result.current.stopRuntime).toBe(initialStopRuntime);
    expect(result.current.stopAllRuntimes).toBe(initialStopAllRuntimes);
  });

  it("launchPtySession skips Work UI mutations when a pinned launch resolves after project switch", async () => {
    const pin = {
      kind: "local",
      key: "local:/origin/project",
      rootPath: "/origin/project",
      displayName: "Origin",
    } as const;
    fakeAppStoreState = {
      ...fakeAppStoreState,
      projectBinding: {
        kind: "local",
        key: "local:/other/project",
        rootPath: "/other/project",
        displayName: "Other",
      },
    };
    (window as any).ade.pty.create.mockResolvedValueOnce({
      sessionId: "stale-pinned-session",
      ptyId: "stale-pinned-pty",
      pid: 1234,
    });
    listSessionsCachedMock.mockResolvedValue([]);

    const { result } = renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(listSessionsCachedMock).toHaveBeenCalled();
    });
    // Let the initial refresh settle so its writes land before the spies reset.
    await act(async () => {
      await Promise.all(listSessionsCachedMock.mock.results.map((call) => call.value));
    });
    focusSessionSpy.mockClear();
    selectLaneSpy.mockClear();
    setWorkViewStateSpy.mockClear();
    listSessionsCachedMock.mockClear();

    await act(async () => {
      await expect(result.current.launchPtySession({
        laneId: "lane-1",
        profile: "codex",
        title: "Stale pinned prompt",
        pin,
      })).resolves.toEqual(expect.objectContaining({
        sessionId: "stale-pinned-session",
        ptyId: "stale-pinned-pty",
      }));
    });

    expect((window as any).ade.pty.create).toHaveBeenLastCalledWith(expect.objectContaining({
      laneId: "lane-1",
      title: "Stale pinned prompt",
    }), pin);
    expect(result.current.sessions.find((session) => session.id === "stale-pinned-session")).toBeUndefined();
    expect(selectLaneSpy).not.toHaveBeenCalledWith("lane-1");
    expect(focusSessionSpy).not.toHaveBeenCalledWith("stale-pinned-session");
    expect(setWorkViewStateSpy).not.toHaveBeenCalled();
    expect(listSessionsCachedMock).not.toHaveBeenCalled();
  });

  it("undoes a press-open: the open list, the active item, the selected item, the lane and the seen stamps come back", async () => {
    const workState = {
      openItemIds: ["chat-a", "chat-b"],
      activeItemId: "chat-a" as string | null,
      selectedItemId: "chat-a" as string | null,
      workSeenAtBySessionId: { "chat-b": "2026-10-01T00:00:00.000Z" } as Record<string, string>,
      draftKind: "chat" as const,
      laneFilter: "all",
      search: "",
      sessionListOrganization: "by-lane" as const,
      workCollapsedLaneIds: [] as string[],
      workCollapsedTabGroupIds: [] as string[],
    };
    fakeAppStoreState = {
      ...fakeAppStoreState,
      selectedLaneId: "lane-a",
      workViewByProject: { "/fake/project": workState },
    };
    setWorkViewStateSpy.mockImplementation((_projectRoot: string, next: any) => {
      const resolved = typeof next === "function" ? next(workState) : { ...workState, ...next };
      Object.assign(workState, resolved);
    });
    listSessionsCachedMock.mockResolvedValue([]);

    const { result, rerender } = renderHook(() => useWorkSessions());
    await waitFor(() => expect(listSessionsCachedMock).toHaveBeenCalled());
    // The fake store does not notify. One render shows the change, and a
    // second one shows what the layout effect of the first wrote.
    const settle = () => {
      rerender();
      rerender();
    };
    const open = (sessionId: string) => {
      act(() => {
        result.current.setSelectedSessionId(sessionId);
        result.current.openSessionTab(sessionId);
      });
      settle();
    };
    const undo = (restore: () => void) => {
      act(() => restore());
      settle();
    };

    // A row that was not open: a drag of it must leave nothing opened.
    const undoNew = result.current.selectionRestorer("chat-x");
    open("chat-x");
    expect(workState).toMatchObject({
      openItemIds: ["chat-a", "chat-b", "chat-x"],
      activeItemId: "chat-x",
      selectedItemId: "chat-x",
    });
    // Leaving chat-a stamped it as seen; the press is not known to be a drag yet.
    expect(Object.keys(workState.workSeenAtBySessionId).sort()).toEqual(["chat-a", "chat-b"]);
    fakeAppStoreState.selectedLaneId = "lane-x";
    undo(undoNew);
    expect(workState).toMatchObject({
      openItemIds: ["chat-a", "chat-b"],
      activeItemId: "chat-a",
      selectedItemId: "chat-a",
    });
    expect(selectLaneSpy).toHaveBeenLastCalledWith("lane-a");
    // Neither row was visited: chat-a was not left, chat-x was not opened.
    expect(workState.workSeenAtBySessionId).toEqual({ "chat-b": "2026-10-01T00:00:00.000Z" });

    // A row that was open already stays in the open list, with the stamp it had.
    const undoOpen = result.current.selectionRestorer("chat-b");
    open("chat-b");
    expect(workState.activeItemId).toBe("chat-b");
    undo(undoOpen);
    expect(workState).toMatchObject({
      openItemIds: ["chat-a", "chat-b"],
      activeItemId: "chat-a",
      selectedItemId: "chat-a",
    });
    expect(workState.workSeenAtBySessionId).toEqual({ "chat-b": "2026-10-01T00:00:00.000Z" });

    // A real visit still stamps the row that was left.
    open("chat-b");
    expect(Object.keys(workState.workSeenAtBySessionId).sort()).toEqual(["chat-a", "chat-b"]);
  });

  it("launchPtySession preserves the live optimistic pty id when a stale row has the same session id", async () => {
    const workState = {
      openItemIds: [] as string[],
      activeItemId: null as string | null,
      selectedItemId: null as string | null,
      draftKind: "cli" as const,
      laneFilter: "all",
      search: "",
      sessionListOrganization: "by-lane" as const,
      workCollapsedLaneIds: [] as string[],
      workCollapsedTabGroupIds: [] as string[],
    };
    fakeAppStoreState = {
      ...fakeAppStoreState,
      workViewByProject: { "/fake/project": workState },
    };
    setWorkViewStateSpy.mockImplementation((_projectRoot: string, next: any) => {
      const resolved = typeof next === "function" ? next(workState) : { ...workState, ...next };
      Object.assign(workState, resolved);
    });
    listSessionsCachedMock.mockResolvedValue([]);
    (window as any).ade.pty.create.mockResolvedValueOnce({
      sessionId: "new-pty-session",
      ptyId: "pty-1",
      pid: 1234,
    });

    const { result } = renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(listSessionsCachedMock).toHaveBeenCalled();
    });
    listSessionsCachedMock.mockClear();
    listSessionsCachedMock.mockResolvedValueOnce([
      makeSession("new-pty-session", "lane-1", {
        ptyId: null,
        title: "Persisted row before pty id backfill",
        toolType: null,
        runtimeState: null,
      }),
    ]);

    await act(async () => {
      await result.current.launchPtySession({
        laneId: "lane-1",
        profile: "codex",
        title: "Dina prompt",
      });
    });

    expect(result.current.sessions).toEqual([
      expect.objectContaining({
        id: "new-pty-session",
        ptyId: "pty-1",
        title: "Persisted row before pty id backfill",
        toolType: "codex",
        runtimeState: "running",
        status: "running",
      }),
    ]);
    await waitFor(() => {
      expect(workState.openItemIds).toContain("new-pty-session");
    });
    expect(workState.activeItemId).toBe("new-pty-session");
  });

  it("showDraftKind: clears the active session and re-enters chat draft mode without closing tabs", () => {
    const previousState = {
      openItemIds: ["session-1", "session-2"],
      activeItemId: "session-2",
      selectedItemId: "session-2",
      draftKind: "cli",
      laneFilter: "lane-1",
      search: "alpha",
      sessionListOrganization: "by-time",
      workCollapsedLaneIds: ["lane-1"],
      workCollapsedTabGroupIds: [],
      workSidebarOpen: true,
    };
    let nextState: typeof previousState | null = null;

    setWorkViewStateSpy.mockImplementation(
      (_projectRoot: string, next: ((prev: typeof previousState) => typeof previousState) | Partial<typeof previousState>) => {
        nextState = typeof next === "function" ? next(previousState) : { ...previousState, ...next };
      },
    );

    const { result } = renderHook(() => useWorkSessions());

    act(() => {
      result.current.showDraftKind("chat");
    });

    expect(nextState).toEqual({
      ...previousState,
      activeItemId: null,
      selectedItemId: null,
      draftKind: "chat",
      workSidebarOpen: false,
    });
  });

  it("setDraftLaneId remembers the new-session lane per project without touching the global selection", () => {
    const { result } = renderHook(() => useWorkSessions());

    act(() => {
      result.current.setDraftLaneId("lane-2");
    });

    expect(setWorkViewStateSpy).toHaveBeenCalledWith("/fake/project", { draftLaneId: "lane-2" });
    // Lane ids are per-machine. The draft can target a machine the project tab
    // is not bound to, so the global selection is synced by `WorkStartSurface`
    // only when the draft machine IS the bound one — writing a foreign lane id
    // here pointed Lanes/PRs/Files at a lane the bound project never had.
    expect(selectLaneSpy).not.toHaveBeenCalled();
  });

  it("setDraftMachineId remembers the draft owner independently from its lane id", () => {
    const { result } = renderHook(() => useWorkSessions());

    act(() => {
      result.current.setDraftMachineId("studio");
    });

    expect(setWorkViewStateSpy).toHaveBeenCalledWith("/fake/project", {
      draftMachineId: "studio",
    });
  });

  it("setActiveItemId selects the active tab lane in tab mode", async () => {
    const sessionA = makeSession("session-a", "lane-a");
    const sessionB = makeSession("session-b", "lane-b");
    const workState = {
      openItemIds: ["session-a", "session-b"],
      activeItemId: "session-a",
      selectedItemId: "session-a",
      draftKind: "chat" as const,
      laneFilter: "all",
      search: "",
      sessionListOrganization: "by-lane" as const,
      workCollapsedLaneIds: [] as string[],
      workCollapsedTabGroupIds: [] as string[],
    };
    fakeAppStoreState = {
      ...fakeAppStoreState,
      lanes: [
        { id: "lane-a", name: "Lane A" },
        { id: "lane-b", name: "Lane B" },
      ],
      workViewByProject: { "/fake/project": workState },
    };
    listSessionsCachedMock.mockResolvedValue([sessionA, sessionB]);

    const { result } = renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(result.current.sessions).toHaveLength(2);
    });

    selectLaneSpy.mockClear();
    act(() => {
      result.current.setActiveItemId("session-b");
    });

    expect(selectLaneSpy).toHaveBeenCalledWith("lane-b");
  });

  it("syncs a restored active Work tab lane after sessions load", async () => {
    const sessionA = makeSession("session-a", "lane-a");
    const workState = {
      openItemIds: ["session-a"],
      activeItemId: "session-a",
      selectedItemId: "session-a",
      draftKind: "chat" as const,
      laneFilter: "all",
      search: "",
      sessionListOrganization: "by-lane" as const,
      workCollapsedLaneIds: [] as string[],
      workCollapsedTabGroupIds: [] as string[],
    };
    fakeAppStoreState = {
      ...fakeAppStoreState,
      lanes: [{ id: "lane-a", name: "Lane A" }],
      workViewByProject: { "/fake/project": workState },
    };
    listSessionsCachedMock.mockResolvedValue([sessionA]);

    const { result } = renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(result.current.sessions).toHaveLength(1);
      expect(selectLaneSpy).toHaveBeenCalledWith("lane-a");
    });
  });

  it("re-enters the Work route without forcing a blocking session-list refresh after the first load", async () => {
    const session = makeSession("session-a", "lane-a");
    listSessionsCachedMock.mockResolvedValue([session]);

    const { rerender, result } = renderHook(
      ({ active }: { active: boolean }) => useWorkSessions({ active }),
      { initialProps: { active: true } },
    );

    await waitFor(() => {
      expect(result.current.sessions).toHaveLength(1);
    });

    listSessionsCachedMock.mockClear();
    rerender({ active: false });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    rerender({ active: true });

    await waitFor(() => {
      expect(listSessionsCachedMock).toHaveBeenCalled();
    });
    expect(listSessionsCachedMock).toHaveBeenLastCalledWith({ limit: 500 }, undefined, FAKE_TAB_BINDING);
  });

  it("recomputes snooze filing when Work re-enters after the deadline elapsed off-route", async () => {
    const nowMs = Date.parse("2026-08-29T12:00:00.000Z");
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(nowMs);
    const snoozed = makeSession("session-off-route-snooze", "lane-a", {
      snoozedUntil: new Date(nowMs + 1_000).toISOString(),
      snoozedAt: new Date(nowMs - 1_000).toISOString(),
    });
    listSessionsCachedMock.mockResolvedValue([snoozed]);

    const { rerender, result } = renderHook(
      ({ active }: { active: boolean }) => useWorkSessions({ active }),
      { initialProps: { active: true } },
    );
    await waitFor(() => {
      expect(result.current.snoozedFiltered.map((session) => session.id))
        .toEqual(["session-off-route-snooze"]);
    });

    // Work remains mounted while another ADE tab is active, so its deadline
    // timer is cleaned up. Advance the clock past expiry, then re-enter.
    rerender({ active: false });
    nowSpy.mockReturnValue(nowMs + 2_000);
    rerender({ active: true });

    expect(result.current.snoozedFiltered).toEqual([]);
    expect(result.current.runningFiltered.map((session) => session.id))
      .toEqual(["session-off-route-snooze"]);
    nowSpy.mockRestore();
  });

  it("preserves saved Work filters when a URL targets a specific session", async () => {
    const session = {
      id: "session-1",
      laneId: "lane-1",
      laneName: "Lane 1",
      ptyId: null,
      tracked: true,
      pinned: false,
      goal: null,
      toolType: "claude-chat" as const,
      title: "Claude Chat",
      status: "running" as const,
      startedAt: "2026-04-01T12:00:00.000Z",
      endedAt: null,
      exitCode: null,
      transcriptPath: "",
      headShaStart: null,
      headShaEnd: null,
      lastOutputPreview: null,
      summary: null,
      runtimeState: "idle" as const,
      resumeCommand: null,
    };
    listSessionsCachedMock.mockResolvedValue([session]);
    useSearchParamsMock.mockReturnValue([
      new URLSearchParams("laneId=lane-1&status=running&sessionId=session-1"),
      vi.fn(),
    ]);

    const workState = {
      openItemIds: [] as string[],
      activeItemId: null as string | null,
      selectedItemId: null as string | null,
      draftKind: "chat" as const,
      laneFilter: "lane-2",
      search: "",
      sessionListOrganization: "by-lane" as const,
      workCollapsedLaneIds: [] as string[],
      workCollapsedTabGroupIds: [] as string[],
    };
    fakeAppStoreState = {
      ...fakeAppStoreState,
      lanes: [
        { id: "lane-1", name: "Lane 1" },
        { id: "lane-2", name: "Lane 2" },
      ],
      workViewByProject: {
        "/fake/project": workState,
      },
    };
    setWorkViewStateSpy.mockImplementation((_projectRoot: string, next: any) => {
      const resolved = typeof next === "function" ? next(workState) : { ...workState, ...next };
      Object.assign(workState, resolved);
    });

    renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(focusSessionSpy).toHaveBeenCalledWith("session-1");
    });

    expect(selectLaneSpy).toHaveBeenCalledWith("lane-1");
    expect(workState.laneFilter).toBe("lane-2");
    expect(workState.openItemIds).toContain("session-1");
    expect(workState.activeItemId).toBe("session-1");
    expect(workState.selectedItemId).toBe("session-1");
  });

  it.each([
    { name: "a launch's URL after a new draft keeps the draft", marked: true, newDraft: true, opens: false },
    { name: "a launch's URL with no new draft opens its chat", marked: true, newDraft: false, opens: true },
    { name: "a plain URL to that chat still opens it", marked: false, newDraft: true, opens: true },
  ])("opens a launch's URL session only while no new draft was asked for since: $name", async ({ marked, newDraft, opens }) => {
    // A launch writes the URL at its open; the list (and so the URL's apply)
    // comes later, and a new draft asked for in between keeps the screen.
    const session = makeSession(`session-url-${marked}-${newDraft}`, "lane-1");
    listSessionsCachedMock.mockResolvedValue([session]);
    noteLaunchUrlOpen(session.id, "/fake/project");
    if (newDraft) noteNewDraftRequested("/fake/project");
    useSearchParamsMock.mockReturnValue([
      new URLSearchParams(`laneId=lane-1&sessionId=${session.id}${marked ? `&${LAUNCH_URL_OPEN_PARAM}=1` : ""}`),
      vi.fn(),
    ]);
    const workState = {
      openItemIds: [] as string[],
      activeItemId: null as string | null,
      selectedItemId: null as string | null,
      draftKind: "chat" as const,
      laneFilter: "all",
      search: "",
      sessionListOrganization: "by-lane" as const,
      workCollapsedLaneIds: [] as string[],
      workCollapsedTabGroupIds: [] as string[],
    };
    fakeAppStoreState = {
      ...fakeAppStoreState,
      lanes: [{ id: "lane-1", name: "Lane 1" }],
      workViewByProject: { "/fake/project": workState },
    };
    setWorkViewStateSpy.mockImplementation((_projectRoot: string, next: any) => {
      const resolved = typeof next === "function" ? next(workState) : { ...workState, ...next };
      Object.assign(workState, resolved);
    });

    renderHook(() => useWorkSessions());

    // The URL is stripped once the session is listed, opened or not.
    await waitFor(() => {
      expect(navigateSpy).toHaveBeenCalledWith("/work", { replace: true });
    });
    if (opens) {
      await waitFor(() => {
        expect(focusSessionSpy).toHaveBeenCalledWith(session.id);
      });
      expect(workState.selectedItemId).toBe(session.id);
    } else {
      expect(focusSessionSpy).not.toHaveBeenCalledWith(session.id);
      expect(workState.selectedItemId).toBeNull();
      expect(workState.openItemIds).not.toContain(session.id);
    }
  });

  it("opens a foreign URL session from the union without selecting its lane locally", async () => {
    const foreign = makeSession("session-foreign", "lane-foreign");
    useSearchParamsMock.mockReturnValue([
      new URLSearchParams(`sessionId=${foreign.id}`),
      vi.fn(),
    ]);
    const workState = {
      openItemIds: [] as string[],
      activeItemId: null as string | null,
      selectedItemId: null as string | null,
      draftKind: "chat" as const,
      laneFilter: "all",
      search: "",
      sessionListOrganization: "by-lane" as const,
      workCollapsedLaneIds: [] as string[],
      workCollapsedTabGroupIds: [] as string[],
    };
    fakeAppStoreState = {
      ...fakeAppStoreState,
      workViewByProject: { "/fake/project": workState },
      crossMachineLanesByMachineId: {
        "target-b": {
          machineId: "target-b",
          machineName: "Machine B",
          lanes: [{ id: foreign.laneId }],
          sessions: [foreign],
          prs: [],
        },
      },
    };
    setWorkViewStateSpy.mockImplementation((_projectRoot: string, next: any) => {
      const resolved = typeof next === "function" ? next(workState) : { ...workState, ...next };
      Object.assign(workState, resolved);
    });

    const { result } = renderHook(() => useWorkSessions());

    await waitFor(() => expect(focusSessionSpy).toHaveBeenCalledWith(foreign.id));
    expect(selectLaneSpy).not.toHaveBeenCalledWith(foreign.laneId);
    expect(workState.openItemIds).toContain(foreign.id);
    expect(result.current.selectedSession).toBe(foreign);
  });

  it("falls back to URL lane/status filters when the requested sessionId is stale", async () => {
    // Only session-2 exists in the list — the URL's sessionId=missing-session
    // is stale (e.g. deleted). The laneId/status hints must still apply so
    // the user lands in the right filter context instead of nowhere.
    const session = {
      id: "session-2",
      laneId: "lane-1",
      laneName: "Lane 1",
      ptyId: null,
      tracked: true,
      pinned: false,
      goal: null,
      toolType: "claude-chat" as const,
      title: "Claude Chat",
      status: "running" as const,
      startedAt: "2026-04-01T12:00:00.000Z",
      endedAt: null,
      exitCode: null,
      transcriptPath: "",
      headShaStart: null,
      headShaEnd: null,
      lastOutputPreview: null,
      summary: null,
      runtimeState: "idle" as const,
      resumeCommand: null,
    };
    listSessionsCachedMock.mockResolvedValue([session]);
    useSearchParamsMock.mockReturnValue([
      new URLSearchParams("laneId=lane-1&status=running&sessionId=missing-session"),
      vi.fn(),
    ]);

    const workState = {
      openItemIds: [] as string[],
      activeItemId: null as string | null,
      selectedItemId: null as string | null,
      draftKind: "chat" as const,
      laneFilter: "all",
      search: "",
      sessionListOrganization: "by-lane" as const,
      workCollapsedLaneIds: [] as string[],
      workCollapsedTabGroupIds: [] as string[],
      workCollapsedSectionIds: ["status:running", "status:settled"],
    };
    fakeAppStoreState = {
      ...fakeAppStoreState,
      lanes: [
        { id: "lane-1", name: "Lane 1" },
        { id: "lane-2", name: "Lane 2" },
      ],
      workViewByProject: {
        "/fake/project": workState,
      },
    };
    setWorkViewStateSpy.mockImplementation((_projectRoot: string, next: any) => {
      const resolved = typeof next === "function" ? next(workState) : { ...workState, ...next };
      Object.assign(workState, resolved);
    });

    const { result } = renderHook(() => useWorkSessions());

    // The deeplink retargets the *view*, transiently. It must not be written to
    // the persisted project state, which now survives tab switches.
    await waitFor(() => {
      expect(result.current.filterLaneId).toBe("lane-1");
      expect(result.current.sessionListOrganization).toBe("all-lanes-by-status");
    });
    expect(workState.laneFilter).toBe("all");
    expect(workState.sessionListOrganization).toBe("by-lane");
    // The requested section reads as expanded, but the user's saved collapse set
    // is untouched, so it re-collapses once this navigation is over.
    expect(result.current.workCollapsedSectionIds).not.toContain("status:running");
    expect(workState.workCollapsedSectionIds).toEqual(["status:running", "status:settled"]);

    // The stale session never existed, so focusSession must not fire for it.
    expect(focusSessionSpy).not.toHaveBeenCalledWith("missing-session");
    expect(navigateSpy).toHaveBeenCalledWith("/work", { replace: true });
  });

  it("does not replay a previous project's URL session during project switch", async () => {
    const sessionA = makeSession("session-a", "lane-a");
    const sessionB = makeSession("session-b", "lane-b");
    listSessionsCachedMock
      .mockResolvedValueOnce([sessionA])
      .mockResolvedValue([sessionB]);

    let currentSearchParams = new URLSearchParams("sessionId=session-a");
    useSearchParamsMock.mockImplementation(() => [currentSearchParams, vi.fn()]);

    const projectBWorkState = {
      openItemIds: [] as string[],
      activeItemId: null as string | null,
      selectedItemId: null as string | null,
      viewMode: "tabs" as const,
      draftKind: "chat" as const,
      laneFilter: "all",
      search: "",
      sessionListOrganization: "by-lane" as const,
      workCollapsedLaneIds: [] as string[],
      workCollapsedTabGroupIds: [] as string[],
    };
    fakeAppStoreState = {
      ...fakeAppStoreState,
      project: { rootPath: "/project/a" },
      lanes: [{ id: "lane-a", name: "Lane A" }],
    };
    setWorkViewStateSpy.mockImplementation((projectRoot: string, next: any) => {
      if (projectRoot !== "/project/b") return;
      const resolved = typeof next === "function"
        ? next(projectBWorkState)
        : { ...projectBWorkState, ...next };
      Object.assign(projectBWorkState, resolved);
    });

    const { rerender } = renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(focusSessionSpy).toHaveBeenCalledWith("session-a");
    });

    focusSessionSpy.mockClear();
    selectLaneSpy.mockClear();
    setWorkViewStateSpy.mockClear();
    navigateSpy.mockClear();

    fakeAppStoreState = {
      ...fakeAppStoreState,
      project: { rootPath: "/project/b" },
      lanes: [{ id: "lane-b", name: "Lane B" }],
      workViewByProject: {
        "/project/b": projectBWorkState,
      },
      sessionsCacheByProject: {},
    };
    currentSearchParams = new URLSearchParams("sessionId=session-a");

    act(() => {
      rerender();
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(focusSessionSpy).not.toHaveBeenCalledWith("session-a");
    expect(selectLaneSpy).not.toHaveBeenCalledWith("lane-a");
    expect(projectBWorkState.openItemIds).not.toContain("session-a");
  });

  it("does not reapply the same URL filters after the Work route is parked on another ADE tab", async () => {
    const session = {
      id: "session-2",
      laneId: "lane-1",
      laneName: "Lane 1",
      ptyId: null,
      tracked: true,
      pinned: false,
      goal: null,
      toolType: "claude-chat" as const,
      title: "Claude Chat",
      status: "running" as const,
      startedAt: "2026-04-01T12:00:00.000Z",
      endedAt: null,
      exitCode: null,
      transcriptPath: "",
      headShaStart: null,
      headShaEnd: null,
      lastOutputPreview: null,
      summary: null,
      runtimeState: "idle" as const,
      resumeCommand: null,
    };
    const deepLinkParams = new URLSearchParams("laneId=lane-1&status=running&sessionId=missing-session");
    let currentSearchParams = deepLinkParams;
    useSearchParamsMock.mockImplementation(() => [currentSearchParams, vi.fn()]);
    listSessionsCachedMock.mockResolvedValue([session]);

    const workState = {
      openItemIds: [] as string[],
      activeItemId: null as string | null,
      selectedItemId: null as string | null,
      draftKind: "chat" as const,
      laneFilter: "all",
      search: "",
      sessionListOrganization: "by-lane" as const,
      workCollapsedLaneIds: [] as string[],
      workCollapsedTabGroupIds: [] as string[],
    };
    fakeAppStoreState = {
      ...fakeAppStoreState,
      lanes: [{ id: "lane-1", name: "Lane 1" }],
      workViewByProject: {
        "/fake/project": workState,
      },
    };
    setWorkViewStateSpy.mockImplementation((_projectRoot: string, next: any) => {
      const resolved = typeof next === "function" ? next(workState) : { ...workState, ...next };
      Object.assign(workState, resolved);
    });

    const { result, rerender } = renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(result.current.filterLaneId).toBe("lane-1");
      expect(result.current.sessionListOrganization).toBe("all-lanes-by-status");
    });

    (workState as { sessionListOrganization: string }).sessionListOrganization = "by-time";
    routerLocation.pathname = "/files";
    currentSearchParams = new URLSearchParams("tab=preview");
    act(() => {
      rerender();
    });

    routerLocation.pathname = "/work";
    currentSearchParams = deepLinkParams;
    act(() => {
      rerender();
    });

    // Back on Work with the same params: the deeplink does not re-fire, and the
    // user's own view state is what shows.
    expect(result.current.filterLaneId).toBe("all");
    expect(result.current.sessionListOrganization).toBe("by-time");
    expect(workState.laneFilter).toBe("all");
  });

  it("does not keep reapplying a partially applied URL status while lanes are loading", async () => {
    const session = {
      id: "session-2",
      laneId: "lane-1",
      laneName: "Lane 1",
      ptyId: null,
      tracked: true,
      pinned: false,
      goal: null,
      toolType: "claude-chat" as const,
      title: "Claude Chat",
      status: "running" as const,
      startedAt: "2026-04-01T12:00:00.000Z",
      endedAt: null,
      exitCode: null,
      transcriptPath: "",
      headShaStart: null,
      headShaEnd: null,
      lastOutputPreview: null,
      summary: null,
      runtimeState: "idle" as const,
      resumeCommand: null,
    };
    listSessionsCachedMock.mockResolvedValue([session]);
    useSearchParamsMock.mockReturnValue([
      new URLSearchParams("laneId=lane-1&status=running&sessionId=missing-session"),
      vi.fn(),
    ]);

    const workState = {
      openItemIds: [] as string[],
      activeItemId: null as string | null,
      selectedItemId: null as string | null,
      draftKind: "chat" as const,
      laneFilter: "all",
      search: "",
      sessionListOrganization: "by-lane" as const,
      workCollapsedLaneIds: [] as string[],
      workCollapsedTabGroupIds: [] as string[],
    };
    fakeAppStoreState = {
      ...fakeAppStoreState,
      lanes: [],
      workViewByProject: {
        "/fake/project": workState,
      },
    };
    setWorkViewStateSpy.mockImplementation((_projectRoot: string, next: any) => {
      const resolved = typeof next === "function" ? next(workState) : { ...workState, ...next };
      Object.assign(workState, resolved);
    });

    const { result, rerender } = renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(result.current.sessionListOrganization).toBe("all-lanes-by-status");
    });
    expect(result.current.filterLaneId).toBe("all");

    // The user picks their own grouping, which drops the deeplink's framing.
    act(() => {
      result.current.setSessionListOrganization("by-time");
    });
    listSessionsCachedMock.mockResolvedValue([{ ...session, id: "session-3" }]);

    await act(async () => {
      await result.current.refresh({ force: true });
    });

    expect(result.current.sessionListOrganization).toBe("by-time");
    expect(result.current.filterLaneId).toBe("all");

    fakeAppStoreState = {
      ...fakeAppStoreState,
      lanes: [{ id: "lane-1", name: "Lane 1" }],
    };

    act(() => {
      rerender();
    });

    // Lanes arriving completes the lane half of the deeplink without re-applying
    // the status half over the grouping the user just chose.
    await waitFor(() => {
      expect(result.current.filterLaneId).toBe("lane-1");
    });
    expect(result.current.sessionListOrganization).toBe("by-time");
  });

  it("keeps every status visible without an implicit status filter", async () => {
    const runningSession = {
      id: "session-running",
      laneId: "lane-1",
      laneName: "Lane 1",
      ptyId: null,
      tracked: true,
      pinned: false,
      goal: null,
      toolType: "shell" as const,
      title: "Running shell",
      status: "running" as const,
      startedAt: "2026-04-01T12:00:00.000Z",
      endedAt: null,
      exitCode: null,
      transcriptPath: "",
      headShaStart: null,
      headShaEnd: null,
      lastOutputPreview: null,
      summary: null,
      runtimeState: "running" as const,
      resumeCommand: null,
    };
    const endedSession = {
      ...runningSession,
      id: "session-ended",
      title: "Ended shell",
      status: "completed" as const,
      runtimeState: "exited" as const,
      endedAt: "2026-04-01T12:30:00.000Z",
      exitCode: 0,
    };
    listSessionsCachedMock.mockResolvedValue([runningSession, endedSession]);
    fakeAppStoreState = {
      ...fakeAppStoreState,
      workViewByProject: {
        "/fake/project": {
          openItemIds: [],
          activeItemId: null,
          selectedItemId: null,
          draftKind: "chat",
          laneFilter: "all",
          search: "",
          sessionListOrganization: "by-lane",
          workCollapsedLaneIds: [],
          workCollapsedTabGroupIds: [],
        },
      },
    };

    const { result } = renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(result.current.filtered.map((session) => session.id)).toEqual(["session-running", "session-ended"]);
    });
    expect(result.current.runningFiltered.map((s) => s.id)).toEqual(["session-running"]);
    expect(result.current.endedFiltered.map((s) => s.id)).toEqual(["session-ended"]);
    expect(result.current.settledFiltered.map((s) => s.id)).toEqual([]);
  });

  it("partitions snoozed rows out of the flat sidebar buckets and back once the snooze lapses", async () => {
    const nowMs = Date.now();
    const iso = (offsetMs: number) => new Date(nowMs + offsetMs).toISOString();
    // Snoozed while it is still running: snooze is a visibility overlay, so it
    // outranks the Running bucket rather than deferring to it.
    const snoozedRunning = makeSession("session-snoozed-running", "lane-1", {
      snoozedUntil: iso(2 * 3600_000),
      snoozedAt: iso(-60_000),
    });
    const snoozedRunningSoon = makeSession("session-snoozed-soon", "lane-1", {
      snoozedUntil: iso(30 * 60_000),
      snoozedAt: iso(-60_000),
    });
    // Expiry is DERIVED from `snoozedUntil` — a lapsed snooze is not snoozed.
    const lapsedSnooze = makeSession("session-lapsed", "lane-1", {
      snoozedUntil: iso(-60_000),
      snoozedAt: iso(-3600_000),
    });
    const plainRunning = makeSession("session-running", "lane-1");
    listSessionsCachedMock.mockResolvedValue([
      snoozedRunning,
      snoozedRunningSoon,
      lapsedSnooze,
      plainRunning,
    ]);

    const { result } = renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(result.current.filtered).toHaveLength(4);
    });

    // Soonest wake first.
    expect(result.current.snoozedFiltered.map((s) => s.id)).toEqual([
      "session-snoozed-soon",
      "session-snoozed-running",
    ]);
    expect(result.current.runningFiltered.map((s) => s.id)).toEqual([
      "session-lapsed",
      "session-running",
    ]);
    expect(result.current.awaitingInputFiltered.map((s) => s.id)).toEqual([]);
    expect(result.current.endedFiltered.map((s) => s.id)).toEqual([]);
    expect(result.current.settledFiltered.map((s) => s.id)).toEqual([]);
  });

  // Regression: "Until I'm asked" snooze hid an explicitly raised hand.
  it("does NOT file a snoozed needs-you row as snoozed in the flat sidebar buckets", async () => {
    const nowMs = Date.now();
    const iso = (offsetMs: number) => new Date(nowMs + offsetMs).toISOString();
    // A tracked CLI row blocked at a prompt, snoozed "until I'm asked" (~100y).
    const snoozedCliNeedsYou = makeSession("session-cli-needs-you", "lane-1", {
      toolType: "claude" as const,
      runtimeState: "waiting-input" as const,
      attentionRequestedAt: iso(-1_000),
      snoozedUntil: iso(100 * 365 * 24 * 3600_000),
      snoozedAt: iso(-60_000),
    });
    // A chat row escalated via `ade chat ask` while snoozed.
    const snoozedChatAsk = makeSession("session-chat-ask", "lane-1", {
      toolType: "claude-chat" as const,
      attentionRequestedAt: iso(-1_000),
      snoozedUntil: iso(2 * 3600_000),
      snoozedAt: iso(-60_000),
    });
    const snoozedQuiet = makeSession("session-snoozed-quiet", "lane-1", {
      snoozedUntil: iso(3600_000),
      snoozedAt: iso(-60_000),
    });
    listSessionsCachedMock.mockResolvedValue([snoozedCliNeedsYou, snoozedChatAsk, snoozedQuiet]);

    const { result } = renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(result.current.filtered).toHaveLength(3);
    });

    // Only the calm row is hidden; both hand-raises stay in "Your move", loud
    // rows first, so the user can actually see and unblock them.
    expect(result.current.snoozedFiltered.map((s) => s.id)).toEqual(["session-snoozed-quiet"]);
    expect(result.current.awaitingInputFiltered.map((s) => s.id)).toEqual([
      "session-cli-needs-you",
      "session-chat-ask",
    ]);
    expect(result.current.runningFiltered.map((s) => s.id)).toEqual([]);
  });

  it("includes Claude session tags in the Work sidebar search", async () => {
    const taggedSession = makeSession("session-tagged", "lane-1", {
      title: "Unrelated title",
      claudeTag: "customer-ready",
    });
    const untaggedSession = makeSession("session-untagged", "lane-1", {
      title: "Another title",
    });
    listSessionsCachedMock.mockResolvedValue([taggedSession, untaggedSession]);
    fakeAppStoreState = {
      ...fakeAppStoreState,
      workViewByProject: {
        "/fake/project": {
          openItemIds: [],
          activeItemId: null,
          selectedItemId: null,
          draftKind: "chat",
          laneFilter: "all",
          search: "customer-ready",
          sessionListOrganization: "by-lane",
          workCollapsedLaneIds: [],
          workCollapsedTabGroupIds: [],
        },
      },
    };

    const { result } = renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(result.current.filtered.map((session) => session.id)).toEqual(["session-tagged"]);
    });
  });

  it("reapplies the same stale-session URL filters after navigating to a valid session and back", async () => {
    const session = {
      id: "session-2",
      laneId: "lane-1",
      laneName: "Lane 1",
      ptyId: null,
      tracked: true,
      pinned: false,
      goal: null,
      toolType: "claude-chat" as const,
      title: "Claude Chat",
      status: "running" as const,
      startedAt: "2026-04-01T12:00:00.000Z",
      endedAt: null,
      exitCode: null,
      transcriptPath: "",
      headShaStart: null,
      headShaEnd: null,
      lastOutputPreview: null,
      summary: null,
      runtimeState: "idle" as const,
      resumeCommand: null,
    };
    listSessionsCachedMock.mockResolvedValue([session]);

    const deepLinkParams = new URLSearchParams("laneId=lane-1&status=running&sessionId=missing-session");
    let currentSearchParams = deepLinkParams;
    useSearchParamsMock.mockImplementation(() => [currentSearchParams, vi.fn()]);

    const workState = {
      openItemIds: [] as string[],
      activeItemId: null as string | null,
      selectedItemId: null as string | null,
      draftKind: "chat" as const,
      laneFilter: "all",
      search: "",
      sessionListOrganization: "by-lane" as const,
      workCollapsedLaneIds: [] as string[],
      workCollapsedTabGroupIds: [] as string[],
    };
    fakeAppStoreState = {
      ...fakeAppStoreState,
      lanes: [{ id: "lane-1", name: "Lane 1" }],
      workViewByProject: {
        "/fake/project": workState,
      },
    };
    setWorkViewStateSpy.mockImplementation((_projectRoot: string, next: any) => {
      const resolved = typeof next === "function" ? next(workState) : { ...workState, ...next };
      Object.assign(workState, resolved);
    });

    const { result, rerender } = renderHook(() => useWorkSessions());

    await waitFor(() => {
      expect(result.current.filterLaneId).toBe("lane-1");
      expect(result.current.sessionListOrganization).toBe("all-lanes-by-status");
    });

    currentSearchParams = new URLSearchParams("sessionId=session-2");
    act(() => {
      rerender();
    });

    act(() => {
      result.current.setSessionListOrganization("by-time");
    });
    currentSearchParams = deepLinkParams;
    act(() => {
      rerender();
    });

    await waitFor(() => {
      expect(result.current.filterLaneId).toBe("lane-1");
      expect(result.current.sessionListOrganization).toBe("all-lanes-by-status");
    });
    // Still transient — the user's saved grouping is untouched underneath.
    expect(workState.sessionListOrganization).toBe("by-time");
  });

  it("refreshes against the newly active project before pruning that project's saved tabs", async () => {
    const sessionA = {
      id: "session-a",
      laneId: "lane-1",
      laneName: "Lane 1",
      ptyId: null,
      tracked: true,
      pinned: false,
      goal: null,
      toolType: "shell" as const,
      title: "Session A",
      status: "running" as const,
      startedAt: "2026-04-01T12:00:00.000Z",
      endedAt: null,
      exitCode: null,
      transcriptPath: "",
      headShaStart: null,
      headShaEnd: null,
      lastOutputPreview: null,
      summary: null,
      runtimeState: "running" as const,
      resumeCommand: null,
    };
    const sessionB = {
      ...sessionA,
      id: "session-b",
      title: "Session B",
    };
    const persistedProjectBState = {
      openItemIds: ["session-b"],
      activeItemId: "session-b",
      selectedItemId: "session-b",
      draftKind: "chat" as const,
      laneFilter: "all",
      search: "",
      sessionListOrganization: "by-lane" as const,
      workCollapsedLaneIds: [],
      workCollapsedTabGroupIds: [],
    };

    listSessionsCachedMock
      .mockResolvedValueOnce([sessionA])
      .mockResolvedValueOnce([sessionB]);

    const { result, rerender } = renderHook(() => useWorkSessions());

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(result.current.sessions.map((session) => session.id)).toEqual(["session-a"]);

    fakeAppStoreState = {
      ...fakeAppStoreState,
      project: { rootPath: "/project/b" },
      workViewByProject: {
        "/project/b": persistedProjectBState,
      },
    };

    act(() => {
      rerender();
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(result.current.sessions.map((session) => session.id)).toEqual(["session-b"]);
    expect(listSessionsCachedMock).toHaveBeenCalledTimes(2);

    const projectBStates = setWorkViewStateSpy.mock.calls
      .filter(([projectRoot]) => projectRoot === "/project/b")
      .map(([, next]) => (
        typeof next === "function"
          ? next(persistedProjectBState)
          : { ...persistedProjectBState, ...next }
      ));

    expect(projectBStates).not.toContainEqual(
      expect.objectContaining({ openItemIds: [] }),
    );
  });

  it("drops a session read of one copy that lands after the tab moved to another copy at the same path", async () => {
    // One repository open at the same path on two machines: a read asked of
    // the first copy must never fill the second copy's list.
    const copyA = {
      kind: "remote" as const,
      key: "remote:target-a:project-a",
      targetId: "target-a",
      runtimeName: "Studio",
      projectId: "project-a",
      rootPath: "/fake/project",
      displayName: "Repo",
    };
    const copyB = { ...copyA, key: "remote:target-b:project-b", targetId: "target-b", projectId: "project-b", runtimeName: "MacBook" };
    fakeAppStoreState = { ...fakeAppStoreState, projectBinding: copyA };
    const readOfA: { answer: ((rows: unknown[]) => void) | null } = { answer: null };
    listSessionsCachedMock
      .mockImplementationOnce(() => new Promise((resolve) => { readOfA.answer = resolve; }))
      // Copy B's own read is still on its way.
      .mockImplementationOnce(() => new Promise(() => {}));

    const { result, rerender } = renderHook(() => useWorkSessions());
    await waitFor(() => expect(readOfA.answer).not.toBeNull());

    fakeAppStoreState = { ...fakeAppStoreState, projectBinding: copyB };
    act(() => {
      rerender();
    });
    await act(async () => {
      readOfA.answer?.([makeSession("session-of-a", "lane-1")]);
    });
    await waitFor(() => expect(listSessionsCachedMock).toHaveBeenCalledTimes(2));

    expect(result.current.sessions.map((session) => session.id)).not.toContain("session-of-a");
  });

  it("shows a session read that was on its way when the account first answered at launch", async () => {
    // The window opens on another machine's copy before the account status
    // answers: the read in flight is that first account's, not a dropped one.
    const copyA = {
      kind: "remote" as const,
      key: "remote:target-launch:project-launch",
      targetId: "target-launch",
      runtimeName: "Studio",
      projectId: "project-launch",
      rootPath: "/fake/project",
      displayName: "Repo",
    };
    fakeAppStoreState = { ...fakeAppStoreState, projectBinding: copyA };
    const firstRead: { answer: ((rows: unknown[]) => void) | null } = { answer: null };
    listSessionsCachedMock
      .mockImplementationOnce(() => new Promise((resolve) => { firstRead.answer = resolve; }))
      // Any read after it never answers: only the first read can show the row.
      .mockImplementation(() => new Promise(() => {}));

    const { result } = renderHook(() => useWorkSessions());
    await waitFor(() => expect(firstRead.answer).not.toBeNull());

    await act(async () => {
      publishAccountStatus({ signedIn: true, userId: "user-launch" } as never);
      firstRead.answer?.([makeSession("session-at-launch", "lane-1")]);
    });

    await waitFor(() => expect(result.current.sessions.map((session) => session.id)).toContain("session-at-launch"));
    listSessionsCachedMock.mockReset();
    listSessionsCachedMock.mockResolvedValue([]);
  });

  it("does not prune warm-cached project tabs using the previous project's session list", async () => {
    const sessionA = {
      id: "session-a",
      laneId: "lane-1",
      laneName: "Lane 1",
      ptyId: null,
      tracked: true,
      pinned: false,
      goal: null,
      toolType: "shell" as const,
      title: "Session A",
      status: "running" as const,
      startedAt: "2026-04-01T12:00:00.000Z",
      endedAt: null,
      exitCode: null,
      transcriptPath: "",
      headShaStart: null,
      headShaEnd: null,
      lastOutputPreview: null,
      summary: null,
      runtimeState: "running" as const,
      resumeCommand: null,
    };
    const sessionB = {
      ...sessionA,
      id: "session-b",
      title: "Session B",
    };
    const persistedProjectBState = {
      openItemIds: ["session-b"],
      activeItemId: "session-b",
      selectedItemId: "session-b",
      draftKind: "chat" as const,
      laneFilter: "all",
      search: "",
      sessionListOrganization: "by-lane" as const,
      workCollapsedLaneIds: [],
      workCollapsedTabGroupIds: [],
    };

    listSessionsCachedMock
      .mockResolvedValueOnce([sessionA])
      .mockResolvedValueOnce([sessionB]);

    const { result, rerender } = renderHook(() => useWorkSessions());

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(result.current.sessions.map((session) => session.id)).toEqual(["session-a"]);

    fakeAppStoreState = {
      ...fakeAppStoreState,
      project: { rootPath: "/project/b" },
      sessionsCacheByProject: {
        "/project/b": [sessionB],
      },
      workViewByProject: {
        "/project/b": persistedProjectBState,
      },
    };

    act(() => {
      rerender();
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(result.current.sessions.map((session) => session.id)).toEqual(["session-b"]);

    const projectBStates = setWorkViewStateSpy.mock.calls
      .filter(([projectRoot]) => projectRoot === "/project/b")
      .map(([, next]) => (
        typeof next === "function"
          ? next(persistedProjectBState)
          : { ...persistedProjectBState, ...next }
      ));

    expect(projectBStates).not.toContainEqual(
      expect.objectContaining({ openItemIds: [] }),
    );
    expect((fakeAppStoreState.sessionsCacheByProject as Record<string, unknown>)["/project/b"]).toEqual([sessionB]);
  });

  it("refetches after a session metadata update arrives", async () => {
    let onChangedHandler: (() => void) | null = null;
    (window as any).ade.sessions.onChanged.mockImplementation((cb: () => void) => {
      onChangedHandler = cb;
      return () => {
        onChangedHandler = null;
      };
    });

    const session = {
      id: "session-1",
      laneId: "lane-1",
      laneName: "Lane 1",
      ptyId: null,
      tracked: true,
      pinned: false,
      goal: null,
      toolType: "claude-chat" as const,
      title: "Claude Chat",
      status: "completed" as const,
      startedAt: "2026-04-01T12:00:00.000Z",
      endedAt: "2026-04-01T12:10:00.000Z",
      exitCode: 0,
      transcriptPath: "",
      headShaStart: null,
      headShaEnd: null,
      lastOutputPreview: null,
      summary: null,
      runtimeState: "exited" as const,
      resumeCommand: null,
    };

    listSessionsCachedMock.mockResolvedValue([session]);

    renderHook(() => useWorkSessions());

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    listSessionsCachedMock.mockClear();
    expect(onChangedHandler).toBeTypeOf("function");

    await act(async () => {
      onChangedHandler?.();
      await new Promise((r) => setTimeout(r, 120));
    });

    expect(listSessionsCachedMock).toHaveBeenCalledWith({ limit: 500 }, undefined, FAKE_TAB_BINDING);
    expect(invalidateSessionListCache).toHaveBeenCalled();
  });

  it("defers hidden session-list changes and refreshes Work on reveal", async () => {
    let onChangedHandler: (() => void) | null = null;
    (window as any).ade.sessions.onChanged.mockImplementation((cb: () => void) => {
      onChangedHandler = cb;
      return () => {
        onChangedHandler = null;
      };
    });

    renderHook(() => useWorkSessions());

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    listSessionsCachedMock.mockClear();
    vi.mocked(invalidateSessionListCache).mockClear();
    listSessionsCachedMock.mockResolvedValue([makeSession("session-revealed", "lane-1")]);

    setDocumentVisibility("hidden");
    await act(async () => {
      onChangedHandler?.();
      await new Promise((r) => setTimeout(r, 120));
    });

    expect(invalidateSessionListCache).toHaveBeenCalled();
    expect(listSessionsCachedMock).not.toHaveBeenCalled();

    setDocumentVisibility("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await new Promise((r) => setTimeout(r, 60));
    });

    expect(listSessionsCachedMock).toHaveBeenCalledWith({ limit: 500 }, undefined, FAKE_TAB_BINDING);
  });

  it("refetches visible Work when the window regains focus", async () => {
    renderHook(() => useWorkSessions());

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    listSessionsCachedMock.mockClear();
    vi.mocked(invalidateSessionListCache).mockClear();

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await new Promise((r) => setTimeout(r, 140));
    });

    expect(invalidateSessionListCache).toHaveBeenCalled();
    expect(listSessionsCachedMock).toHaveBeenCalledWith({ limit: 500 }, undefined, FAKE_TAB_BINDING);
  });

  it("does not refetch remote Work on focus without hidden changes", async () => {
    fakeAppStoreState.projectBinding = {
      kind: "remote",
      key: "remote:target:project",
      targetId: "target",
      runtimeName: "Mac Studio",
      projectId: "project",
      rootPath: "/Users/admin/Projects/perf pass",
      displayName: "perf pass",
    };

    renderHook(() => useWorkSessions());

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    listSessionsCachedMock.mockClear();
    vi.mocked(invalidateSessionListCache).mockClear();

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await new Promise((r) => setTimeout(r, 140));
    });

    expect(invalidateSessionListCache).not.toHaveBeenCalled();
    expect(listSessionsCachedMock).not.toHaveBeenCalled();
  });

  it("does not subscribe or refresh while the kept-alive Work surface is inactive", async () => {
    const documentAddEventListenerSpy = vi.spyOn(document, "addEventListener");

    renderHook(() => useWorkSessions({ active: false }));

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(listSessionsCachedMock).not.toHaveBeenCalled();
    expect((window as any).ade.pty.onExit).not.toHaveBeenCalled();
    expect((window as any).ade.agentChat.onEvent).not.toHaveBeenCalled();
    expect((window as any).ade.sessions.onChanged).not.toHaveBeenCalled();
    expect(documentAddEventListenerSpy).not.toHaveBeenCalledWith("visibilitychange", expect.any(Function));
    // Focus wakes app-wide watchers, but never an inactive Work list.
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await new Promise((r) => setTimeout(r, 140));
    });
    expect(listSessionsCachedMock).not.toHaveBeenCalled();

    documentAddEventListenerSpy.mockRestore();
  });

  it("invalidates the session cache before refetching for chat activity", async () => {
    let chatEventHandler: ((payload: unknown) => void) | null = null;
    (window as any).ade.agentChat.onEvent.mockImplementation((cb: (payload: unknown) => void) => {
      chatEventHandler = cb;
      return () => {
        chatEventHandler = null;
      };
    });
    vi.mocked(shouldRefreshSessionListForChatEvent).mockReturnValue(true);

    renderHook(() => useWorkSessions());

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    listSessionsCachedMock.mockClear();
    vi.mocked(invalidateSessionListCache).mockClear();

    await act(async () => {
      chatEventHandler?.({ event: { type: "done" } });
      await new Promise((r) => setTimeout(r, 240));
    });

    expect(invalidateSessionListCache).toHaveBeenCalled();
    expect(listSessionsCachedMock).toHaveBeenCalledWith({ limit: 500 }, undefined, FAKE_TAB_BINDING);
  });

  it("shows an announced headless chat before session-list propagation completes", async () => {
    const { result } = renderHook(() => useWorkSessions());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    vi.mocked(invalidateSessionListCache).mockClear();

    act(() => {
      for (const listener of workChatSessionCreatedListeners) {
        listener({
          projectRoot: "/fake/project",
          session: {
            id: "new-chat",
            laneId: "lane-1",
            provider: "codex",
            model: "gpt-5.4",
            status: "idle",
            createdAt: "2026-07-10T12:00:00.000Z",
            lastActivityAt: "2026-07-10T12:00:00.000Z",
          },
        });
      }
    });

    expect(result.current.sessions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "new-chat", laneId: "lane-1" }),
    ]));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 140));
    });
    expect(result.current.sessions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "new-chat", laneId: "lane-1" }),
    ]));
  });

  it("does not leak unhandled rejections when a background session refresh fails", async () => {
    let onChangedHandler: (() => void) | null = null;
    const unhandled = vi.fn();
    window.addEventListener("unhandledrejection", unhandled);
    (window as any).ade.sessions.onChanged.mockImplementation((cb: () => void) => {
      onChangedHandler = cb;
      return () => {
        onChangedHandler = null;
      };
    });

    try {
      renderHook(() => useWorkSessions());

      await act(async () => {
        await new Promise((r) => setTimeout(r, 10));
      });

      listSessionsCachedMock.mockClear();
      listSessionsCachedMock.mockRejectedValueOnce(new Error("Remote ADE service connection closed."));

      await act(async () => {
        onChangedHandler?.();
        await new Promise((r) => setTimeout(r, 520));
      });

      expect(invalidateSessionListCache).toHaveBeenCalled();
      expect(listSessionsCachedMock).toHaveBeenCalledWith({ limit: 500 }, undefined, FAKE_TAB_BINDING);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("unhandledrejection", unhandled);
    }
  });
});

describe("useWorkSessions — grouping defaults and derived tab order", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetFakeAppStoreState();
    installWindowAde();
    listSessionsCachedMock.mockResolvedValue([]);
  });

  afterEach(() => {
    delete (window as any).ade;
  });

  it("defaults the work grouping to by-lane when no persisted work state exists", async () => {
    listSessionsCachedMock.mockResolvedValue([]);
    const { result } = renderHook(() => useWorkSessions());

    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(result.current.sessionListOrganization).toBe("by-lane");
  });

  it("groups tabs in the same order as the selected sidebar organization", () => {
    const now = Date.now();
    const isoDaysAgo = (days: number, hours = 0) => new Date(now - (days * 86400000) - (hours * 3600000)).toISOString();

    const sessions = [
      {
        id: "session-a1",
        laneId: "lane-a",
        laneName: "Lane A",
        ptyId: null,
        tracked: true,
        pinned: false,
        goal: null,
        toolType: "claude-chat" as const,
        title: "Alpha",
        status: "running" as const,
        startedAt: isoDaysAgo(0),
        endedAt: null,
        exitCode: null,
        transcriptPath: "",
        headShaStart: null,
        headShaEnd: null,
        lastOutputPreview: null,
        summary: null,
        runtimeState: "running" as const,
        resumeCommand: null,
      },
      {
        id: "session-a2",
        laneId: "lane-a",
        laneName: "Lane A",
        ptyId: null,
        tracked: true,
        pinned: false,
        goal: null,
        toolType: "claude-chat" as const,
        title: "Bravo",
        status: "running" as const,
        startedAt: isoDaysAgo(1),
        endedAt: null,
        exitCode: null,
        transcriptPath: "",
        headShaStart: null,
        headShaEnd: null,
        lastOutputPreview: null,
        summary: null,
        runtimeState: "waiting-input" as const,
        resumeCommand: null,
      },
      {
        id: "session-b1",
        laneId: "lane-b",
        laneName: "Lane B",
        ptyId: null,
        tracked: true,
        pinned: false,
        goal: null,
        toolType: "shell" as const,
        title: "Charlie",
        status: "running" as const,
        startedAt: isoDaysAgo(2),
        endedAt: null,
        exitCode: null,
        transcriptPath: "",
        headShaStart: null,
        headShaEnd: null,
        lastOutputPreview: null,
        summary: null,
        runtimeState: "running" as const,
        resumeCommand: null,
      },
      {
        id: "session-c1",
        laneId: "lane-b",
        laneName: "Lane B",
        ptyId: null,
        tracked: true,
        pinned: false,
        goal: null,
        toolType: "shell" as const,
        title: "Delta",
        status: "completed" as const,
        startedAt: isoDaysAgo(3),
        endedAt: isoDaysAgo(3, -1),
        exitCode: 0,
        transcriptPath: "",
        headShaStart: null,
        headShaEnd: null,
        lastOutputPreview: null,
        summary: null,
        runtimeState: "exited" as const,
        resumeCommand: null,
      },
    ];

    const laneOrder = [
      { id: "lane-a", name: "Lane A", laneType: "worktree" as const, createdAt: isoDaysAgo(0), color: null as string | null },
      { id: "lane-b", name: "Lane B", laneType: "worktree" as const, createdAt: isoDaysAgo(2), color: null as string | null },
    ];

    const byLane = buildWorkTabGroupModel({
      sessions,
      lanes: laneOrder,
      organization: "by-lane",
      collapsedGroupIds: [],
    });
    expect(byLane.groups.map((group) => group.id)).toEqual(["lane:lane-a", "lane:lane-b"]);
    expect(byLane.sessionIds).toEqual(["session-a1", "session-a2", "session-b1", "session-c1"]);

    const byStatus = buildWorkTabGroupModel({
      sessions,
      lanes: laneOrder,
      organization: "all-lanes-by-status",
      collapsedGroupIds: ["status:running"],
    });
    expect(byStatus.groups.map((group) => group.id)).toEqual(["status:running", "status:ended"]);
    expect(byStatus.groups[0]!.collapsed).toBe(true);
    expect(byStatus.sessionIds).toEqual(["session-c1"]);

    const byTime = buildWorkTabGroupModel({
      sessions,
      lanes: laneOrder,
      organization: "by-time",
      collapsedGroupIds: [],
    });
    expect(byTime.groups.map((group) => group.id)).toEqual(["time:today", "time:yesterday", "time:older"]);
    expect(byTime.sessionIds).toEqual(["session-a1", "session-a2", "session-b1", "session-c1"]);
  });

  it("pulls snoozed rows out of their status bucket into a Snoozed group above Settled", () => {
    const nowMs = Date.parse("2026-04-01T12:00:00.000Z");
    const iso = (offsetMs: number) => new Date(nowMs + offsetMs).toISOString();

    const sessions = [
      makeSession("session-running", "lane-a"),
      // Snoozed but still RUNNING: snooze is a visibility overlay, so it must
      // leave the Running group even though its phase never changed.
      makeSession("session-snoozed-late", "lane-a", { snoozedUntil: iso(4 * 3600_000) }),
      makeSession("session-snoozed-soon", "lane-a", { snoozedUntil: iso(3600_000) }),
      // Snooze already lapsed — expiry is DERIVED, so this rejoins Running.
      makeSession("session-woken", "lane-a", { snoozedUntil: iso(-3600_000) }),
      makeSession("session-settled", "lane-a", {
        status: "completed" as const,
        runtimeState: "exited" as const,
        exitCode: 0,
        endedAt: iso(-60_000),
        settledAt: iso(-30_000),
      }),
    ];
    const lanes = [
      { id: "lane-a", name: "Lane A", laneType: "worktree" as const, createdAt: iso(-86400000), color: null as string | null },
    ];

    const model = buildWorkTabGroupModel({
      sessions,
      lanes,
      organization: "all-lanes-by-status",
      collapsedGroupIds: [],
      nowMs,
    });

    expect(model.groups.map((group) => group.id)).toEqual([
      "status:running",
      "status:snoozed",
      "status:settled",
    ]);
    expect(model.groups[0]!.sessionIds).toEqual(["session-running", "session-woken"]);
    // Snoozed rows rank by when they come back, soonest first.
    expect(model.groups[1]!.sessionIds).toEqual(["session-snoozed-soon", "session-snoozed-late"]);
    expect(model.groups[1]!.label).toBe("Snoozed");
    expect(model.groups[2]!.sessionIds).toEqual(["session-settled"]);
  });

  it("files a running shell attached to a settled chat in the Settled status group", () => {
    const isChatToolTypeMock = vi.mocked(isChatToolType);
    isChatToolTypeMock.mockImplementation((toolType) => Boolean(toolType?.toLowerCase().endsWith("-chat")));
    const nowMs = Date.parse("2026-04-01T12:00:00.000Z");
    try {
      const parent = makeSession("settled-chat", "lane-a", {
        status: "completed" as const,
        runtimeState: "exited" as const,
        endedAt: "2026-04-01T11:55:00.000Z",
        settledAt: "2026-04-01T11:56:00.000Z",
      });
      const child = makeSession("attached-shell", "lane-a", {
        toolType: "shell" as const,
        title: "Attached shell",
        startedAt: "2026-04-01T11:58:00.000Z",
        chatSessionId: parent.id,
      });
      const model = buildWorkTabGroupModel({
        sessions: [parent, child],
        lanes: [{
          id: "lane-a",
          name: "Lane A",
          laneType: "worktree" as const,
          createdAt: "2026-04-01T10:00:00.000Z",
          color: null as string | null,
        }],
        organization: "all-lanes-by-status",
        collapsedGroupIds: [],
        nowMs,
      });

      expect(model.groups.map((group) => group.id)).toEqual(["status:settled"]);
      expect(model.groups[0]!.sessionIds).toEqual(["attached-shell", "settled-chat"]);
    } finally {
      isChatToolTypeMock.mockImplementation(() => false);
    }
  });

  // Regression: "Until I'm asked" snooze hid an explicitly raised hand.
  it("does NOT file a snoozed needs-you row into the Snoozed group", () => {
    const nowMs = Date.parse("2026-04-01T12:00:00.000Z");
    const iso = (offsetMs: number) => new Date(nowMs + offsetMs).toISOString();

    const sessions = [
      // Tracked CLI row blocked at a prompt, snoozed "until I'm asked" (~100y).
      makeSession("session-cli-needs-you", "lane-a", {
        toolType: "claude" as const,
        runtimeState: "waiting-input" as const,
        attentionRequestedAt: iso(-1_000),
        snoozedUntil: iso(100 * 365 * 24 * 3600_000),
        snoozedAt: iso(-60_000),
      }),
      makeSession("session-snoozed-quiet", "lane-a", { snoozedUntil: iso(3600_000) }),
    ];
    const lanes = [
      { id: "lane-a", name: "Lane A", laneType: "worktree" as const, createdAt: iso(-86400000), color: null as string | null },
    ];

    const model = buildWorkTabGroupModel({
      sessions,
      lanes,
      organization: "all-lanes-by-status",
      collapsedGroupIds: [],
      nowMs,
    });

    expect(model.groups.map((group) => group.id)).toEqual([
      "status:awaiting-input",
      "status:snoozed",
    ]);
    expect(model.groups[0]!.sessionIds).toEqual(["session-cli-needs-you"]);
    expect(model.groups[1]!.sessionIds).toEqual(["session-snoozed-quiet"]);
  });

  it("reorders from the displayed pinned tab order", () => {
    expect(reorderLaneSessionIdsForDisplay({
      baseOrder: ["unpinned-a", "pinned-b", "unpinned-c"],
      pinnedSessionIds: ["pinned-b"],
      movedSessionId: "pinned-b",
      targetSessionId: "unpinned-c",
      edge: "after",
    })).toEqual(["unpinned-a", "unpinned-c", "pinned-b"]);
  });
});

// ---------------------------------------------------------------------------
// Chip filters and lane ordering
// ---------------------------------------------------------------------------

describe("useWorkSessions — chip filters and lane ordering", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetFakeAppStoreState();
    installWindowAde();
    listSessionsCachedMock.mockResolvedValue([]);
    useSearchParamsMock.mockReturnValue([new URLSearchParams(), vi.fn()]);
    setDocumentVisibility("visible");
  });

  afterEach(() => {
    cleanup();
    delete (window as any).ade;
  });

  function seedViewState(patch: Record<string, unknown>) {
    // The store is mocked, so the persisted blob is handed to the hook as-is —
    // it has to carry the fields the hook dereferences, same as the other suites.
    fakeAppStoreState = {
      ...fakeAppStoreState,
      workViewByProject: {
        "/fake/project": {
          openItemIds: [] as string[],
          activeItemId: null,
          selectedItemId: null,
          gridSets: [],
          activeGridSetId: null,
          draftKind: "chat" as const,
          laneFilter: "all",
          search: "",
          sessionListOrganization: "by-lane" as const,
          workCollapsedLaneIds: [] as string[],
          workCollapsedTabGroupIds: [] as string[],
          workCollapsedSectionIds: [] as string[],
          ...patch,
        },
      },
    };
  }

  async function renderWithSessions(sessions: unknown[]) {
    listSessionsCachedMock.mockResolvedValue(sessions);
    const rendered = renderHook(() => useWorkSessions());
    await waitFor(() => {
      expect(rendered.result.current.sessions.length).toBe(sessions.length);
    });
    return rendered;
  }

  const runningSession = makeSession("session-running", "lane-1");
  const snoozedSession = makeSession("session-snoozed", "lane-1", {
    snoozedUntil: "2099-01-01T00:00:00.000Z",
  });

  it("moves an old local pin onto its row's synced column, and keeps only the pins it could not write", async () => {
    seedViewState({ pinnedSessionIds: ["session-running", "session-snoozed", "session-not-loaded"] });
    const updateMeta = vi.fn(async (args: { sessionId: string; pinned?: boolean }) => {
      if (args.sessionId === "session-snoozed") throw new Error("machine offline");
    });
    (window as any).ade.sessions.updateMeta = updateMeta;
    setWorkViewStateSpy.mockClear();
    await renderWithSessions([runningSession, snoozedSession]);

    await waitFor(() => {
      expect(setWorkViewStateSpy.mock.calls.some(([, next]) => typeof next === "function")).toBe(true);
    });
    expect(updateMeta).toHaveBeenCalledWith({ sessionId: "session-running", pinned: true }, FAKE_TAB_BINDING);
    expect(updateMeta).toHaveBeenCalledWith({ sessionId: "session-snoozed", pinned: true }, FAKE_TAB_BINDING);
    // A row not loaded yet (another machine's) is not written now.
    expect(updateMeta.mock.calls.some(([args]) => args.sessionId === "session-not-loaded")).toBe(false);
    const prev = { pinnedSessionIds: ["session-running", "session-snoozed", "session-not-loaded"] };
    const migrated = setWorkViewStateSpy.mock.calls
      .map(([, next]) => next)
      .filter((next): next is (prev: Record<string, unknown>) => Record<string, unknown> => typeof next === "function")
      .map((updater) => { try { return updater(prev); } catch { return null; } })
      .find((next) => next != null && next.pinnedSessionIds !== prev.pinnedSessionIds);
    // The written pin leaves the local list; the failed and the unloaded ones stay for later.
    expect(migrated?.pinnedSessionIds).toEqual(["session-snoozed", "session-not-loaded"]);
  });

  it("keeps the latest pin choice visible through an older failed write", async () => {
    const first = Promise.withResolvers<void>();
    const updateMeta = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(undefined);
    (window as any).ade.sessions.updateMeta = updateMeta;
    const { result } = await renderWithSessions([runningSession]);
    const row = () => result.current.sessions.find((session) => session.id === runningSession.id)!;

    let pin!: Promise<string[]>;
    await act(async () => { pin = result.current.setSessionsPinned([row()], true); });
    expect(row().pinned).toBe(true);
    let unpin!: Promise<string[]>;
    let pinAgain!: Promise<string[]>;
    await act(async () => { unpin = result.current.setSessionsPinned([row()], false); });
    expect(row().pinned).toBe(false);
    await act(async () => { pinAgain = result.current.setSessionsPinned([row()], true); });
    expect(row().pinned).toBe(true);
    expect(updateMeta.mock.calls.map(([args]) => args.pinned)).toEqual([true]);

    await act(async () => {
      first.reject(new Error("Pin write failed"));
      await Promise.all([pin, unpin, pinAgain]);
    });
    expect(updateMeta.mock.calls.map(([args]) => args.pinned)).toEqual([true, false, true]);
    expect(row().pinned).toBe(true);
  });

  it("narrows the buckets and the by-lane grouping but not the exported filtered list", async () => {
    seedViewState({ workSessionFilters: { status: ["snoozed"], tool: [], hasPr: false, dirtyLane: false, machine: [] } });
    const { result } = await renderWithSessions([runningSession, snoozedSession]);

    // The lane/search result is what pane counts describe, so it must stay whole.
    expect(result.current.filtered.map((s) => s.id))
      .toEqual(["session-running", "session-snoozed"]);
    expect(result.current.runningFiltered).toEqual([]);
    expect(result.current.snoozedFiltered.map((s) => s.id)).toEqual(["session-snoozed"]);
    expect(result.current.sessionsGroupedByLane?.get("lane-1")?.map((s) => s.id))
      .toEqual(["session-snoozed"]);
  });

  it("keeps a snoozed row's wake timer armed while a chip hides it", async () => {
    // The trap: if the snooze-deadline effect read the chip-filtered list, a
    // snoozed row hidden by a chip would stop scheduling its own wake and never
    // come back. `filtered` still holds it, so the timer still arms.
    seedViewState({ workSessionFilters: { status: ["running"], tool: [], hasPr: false, dirtyLane: false, machine: [] } });
    const setTimeoutSpy = vi.spyOn(window, "setTimeout");
    const { result } = await renderWithSessions([runningSession, snoozedSession]);

    expect(result.current.snoozedFiltered).toEqual([]);
    expect(result.current.filtered.some((s) => s.id === "session-snoozed")).toBe(true);
    expect(setTimeoutSpy).toHaveBeenCalled();
    setTimeoutSpy.mockRestore();
  });

  it("keeps a snoozed row's wake timer armed when search hides it", async () => {
    // Search/lane filters remove rows from `filtered`; the expiry timer must
    // still watch the full roster so the filing map is fresh when they return.
    seedViewState({ search: "running" });
    const setTimeoutSpy = vi.spyOn(window, "setTimeout");
    const { result } = await renderWithSessions([runningSession, snoozedSession]);

    expect(result.current.filtered.map((session) => session.id)).toEqual(["session-running"]);
    expect(result.current.snoozedFiltered).toEqual([]);
    expect(setTimeoutSpy).toHaveBeenCalled();
    setTimeoutSpy.mockRestore();
  });

  it("returns the unfiltered list by reference when no chip is set", async () => {
    const { result } = await renderWithSessions([runningSession, snoozedSession]);
    const first = result.current.filtered;
    // Referential stability is what keeps the feature free when unused: the
    // downstream memo chain must not see a new array every render.
    expect(result.current.sessionsGroupedByLane?.get("lane-1")?.length).toBe(2);
    expect(result.current.filtered).toBe(first);
  });

  it("toggling a lane pin writes only that key", async () => {
    const { result } = await renderWithSessions([runningSession]);
    act(() => {
      result.current.toggleWorkLanePinned("lane-1");
    });
    expect(setWorkViewStateSpy).toHaveBeenCalledWith("/fake/project", expect.any(Function));
    const updater = setWorkViewStateSpy.mock.calls.at(-1)![1] as (
      prev: Record<string, unknown>,
    ) => Record<string, unknown>;
    expect(updater({ workPinnedLaneIds: [] }).workPinnedLaneIds).toEqual(["lane-1"]);
    expect(updater({ workPinnedLaneIds: ["lane-1"] }).workPinnedLaneIds).toEqual([]);
  });

  it("a drag from a non-manual mode seeds the order from what is on screen and flips to manual", async () => {
    const { result } = await renderWithSessions([runningSession]);
    act(() => {
      result.current.reorderWorkLanes({
        movedLaneId: "lane-c",
        targetLaneId: "lane-a",
        edge: "before",
        renderedLaneIds: ["lane-a", "lane-b", "lane-c"],
      });
    });
    const updater = setWorkViewStateSpy.mock.calls.at(-1)![1] as (
      prev: Record<string, unknown>,
    ) => Record<string, unknown>;
    const next = updater({ workLaneSortMode: "created", workLaneOrder: [] });
    expect(next.workLaneSortMode).toBe("manual");
    expect(next.workLaneOrder).toEqual(["lane-c", "lane-a", "lane-b"]);
  });

  it("drops ids for lanes that no longer exist when writing a manual move", async () => {
    const { result } = await renderWithSessions([runningSession]);
    act(() => {
      result.current.reorderWorkLanes({
        movedLaneId: "lane-b",
        targetLaneId: "lane-a",
        edge: "before",
        renderedLaneIds: ["lane-a", "lane-b"],
      });
    });
    const updater = setWorkViewStateSpy.mock.calls.at(-1)![1] as (
      prev: Record<string, unknown>,
    ) => Record<string, unknown>;
    const next = updater({ workLaneSortMode: "manual", workLaneOrder: ["deleted", "lane-a", "lane-b"] });
    expect(next.workLaneOrder).toEqual(["lane-b", "lane-a"]);
  });
});

// ---------------------------------------------------------------------------
// Kanban board bucketing (U7)
// ---------------------------------------------------------------------------
describe("buildWorkBoardModel", () => {
  const noPrWait = () => null;

  it("files every filtered session into exactly one column", () => {
    const needsYou = makeSession("s-needs", "lane-a");
    const running = makeSession("s-running", "lane-a");
    const ended = makeSession("s-ended", "lane-b", { status: "completed", runtimeState: "exited" });
    const settled = makeSession("s-settled", "lane-b", { settledAt: "2026-04-01T13:00:00.000Z" });
    const snoozed = makeSession("s-snoozed", "lane-c", { snoozedUntil: "2099-01-01T00:00:00.000Z" });
    // The list files a failed turn with the ended rows; the board files it
    // under Needs you, because it is the user's move.
    const failed = makeSession("s-failed", "lane-b", { status: "failed", runtimeState: "exited", exitCode: 1 });
    // A snoozed failure stays in Needs you, as the host publishes it.
    const snoozedFailed = makeSession("s-snoozed-failed", "lane-c", {
      status: "failed", runtimeState: "exited", exitCode: 1, snoozedUntil: "2099-01-01T00:00:00.000Z",
    });

    const { buckets } = buildWorkBoardModel({
      runningFiltered: [running],
      needsYouFiltered: [needsYou],
      restingFiltered: [],
      endedFiltered: [ended, failed],
      settledFiltered: [settled],
      snoozedFiltered: [snoozed, snoozedFailed],
      laneWaitingReason: noPrWait,
    });

    expect(buckets["needs_you"].map((s) => s.id)).toEqual(["s-needs", "s-failed", "s-snoozed-failed"]);
    expect(buckets.working.map((s) => s.id)).toEqual(["s-running"]);
    expect(buckets.waiting.map((s) => s.id)).toEqual(["s-snoozed"]);
    // Ended above settled: settled is the quieter tier and sinks, exactly as
    // the list's status grouping orders them.
    expect(buckets.done.map((s) => s.id)).toEqual(["s-ended", "s-settled"]);

    // The partition claim, asserted rather than assumed: no id appears twice,
    // and every input row is placed.
    const placed = WORK_BOARD_COLUMNS.flatMap((column) => buckets[column.key].map((s) => s.id));
    expect(placed).toHaveLength(new Set(placed).size);
    expect(new Set(placed)).toEqual(
      new Set(["s-needs", "s-running", "s-ended", "s-settled", "s-snoozed", "s-failed", "s-snoozed-failed"]),
    );
  });

  it("keeps a running chat whose lane PR has CI pending in Working, with the wait as its note", () => {
    const ciRunning = makeSession("s-ci", "lane-ci");
    const plain = makeSession("s-plain", "lane-quiet");

    const { buckets, waitingReasonBySessionId } = buildWorkBoardModel({
      runningFiltered: [ciRunning, plain],
      needsYouFiltered: [],
      restingFiltered: [],
      endedFiltered: [],
      settledFiltered: [],
      snoozedFiltered: [],
      laneWaitingReason: (laneId) => (laneId === "lane-ci" ? "ci" : null),
    });

    // The card's own status slot says Working, so the board files it there too;
    // the lane's PR wait rides along as the row's note.
    expect(buckets.working.map((s) => s.id)).toEqual(["s-ci", "s-plain"]);
    expect(buckets.waiting).toEqual([]);
    expect(waitingReasonBySessionId.get("s-ci")).toBe("ci");
    expect(waitingReasonBySessionId.has("s-plain")).toBe(false);
  });

  it("keeps a running chat whose lane PR has a review requested in Working", () => {
    const { buckets, waitingReasonBySessionId } = buildWorkBoardModel({
      runningFiltered: [makeSession("s-review", "lane-review")],
      needsYouFiltered: [],
      restingFiltered: [],
      endedFiltered: [],
      settledFiltered: [],
      snoozedFiltered: [],
      laneWaitingReason: () => "review",
    });

    expect(buckets.working.map((s) => s.id)).toEqual(["s-review"]);
    expect(buckets.waiting).toEqual([]);
    expect(waitingReasonBySessionId.get("s-review")).toBe("review");
  });

  it("labels a snoozed row's wait as the snooze, never as a PR", () => {
    const { waitingReasonBySessionId } = buildWorkBoardModel({
      runningFiltered: [],
      needsYouFiltered: [],
      restingFiltered: [],
      endedFiltered: [],
      settledFiltered: [],
      snoozedFiltered: [makeSession("s-snoozed", "lane-ci")],
      laneWaitingReason: () => "ci",
    });

    expect(waitingReasonBySessionId.get("s-snoozed")).toBe("snoozed");
  });

  it("files a resting row under Done, not under the amber Needs you column", () => {
    // The defect this covers: the board took the list's whole `awaiting-input`
    // bucket — which holds `needs_you`, `ready` AND `idle` — and labelled all of
    // it "Needs you". A user saw five sessions claimed to be blocked on them
    // while every one of those cards showed its own emerald "Done" dot, and
    // none had a raised hand. Only `needs_you` earns the amber column.
    const raised = makeSession("s-raised", "lane-a");
    const finished = makeSession("s-finished", "lane-a");
    const idle = makeSession("s-idle", "lane-b");

    const { buckets } = buildWorkBoardModel({
      runningFiltered: [],
      needsYouFiltered: [raised],
      restingFiltered: [finished, idle],
      endedFiltered: [makeSession("s-ended", "lane-c")],
      settledFiltered: [makeSession("s-settled", "lane-c")],
      snoozedFiltered: [],
      laneWaitingReason: noPrWait,
    });

    expect(buckets["needs_you"].map((s) => s.id)).toEqual(["s-raised"]);
    // Loudest tier first: resting rows are live and just finished, so they are
    // the ones worth looking at; settled is what the user already filed.
    expect(buckets.done.map((s) => s.id)).toEqual([
      "s-finished",
      "s-idle",
      "s-ended",
      "s-settled",
    ]);
  });

  it("moves a resting row that will start again into Waiting, and says why", () => {
    // A finished chat parked on a wake, or one whose subagent is still busy, is
    // not Done: it runs again by itself. An overdue wake and a settled row are.
    const nowMs = Date.parse("2026-04-01T12:00:00.000Z");
    const { buckets, waitingReasonBySessionId } = buildWorkBoardModel({
      runningFiltered: [],
      needsYouFiltered: [],
      restingFiltered: [
        makeSession("s-poller", "lane-a", { nextWakeAt: "2026-04-01T12:12:00.000Z" }),
        makeSession("s-parent", "lane-a"),
        makeSession("s-missed", "lane-b", { nextWakeAt: "2026-04-01T11:50:00.000Z" }),
        makeSession("s-finished", "lane-b"),
      ],
      endedFiltered: [],
      settledFiltered: [makeSession("s-settled-parent", "lane-c")],
      snoozedFiltered: [],
      laneWaitingReason: noPrWait,
      busySubagentParentIds: new Set(["s-parent", "s-settled-parent"]),
      nowMs,
    });

    expect(buckets.waiting.map((s) => s.id)).toEqual(["s-poller", "s-parent"]);
    expect(waitingReasonBySessionId.get("s-poller")).toBe("scheduled");
    expect(waitingReasonBySessionId.get("s-parent")).toBe("subagent");
    expect(buckets.done.map((s) => s.id)).toEqual(["s-missed", "s-finished", "s-settled-parent"]);
    expect(waitingReasonBySessionId.has("s-missed")).toBe(false);
  });

  it("reads a foreign parent's busy subagent from that machine's whole roster, not the search hits", () => {
    const parent = makeSession("f-parent", "lane-f", { toolType: "codex-chat", runtimeState: "idle" });
    const subagent = makeSession("f-sub", "lane-f", {
      toolType: "codex-chat",
      runtimeState: "running",
      spawnKind: "subagent",
      orchestrationParentSessionId: "f-parent",
    });
    const nowMs = Date.parse("2026-04-01T12:00:00.000Z");
    const empty = { needs_you: [], working: [], waiting: [], done: [] };
    const { buckets, waitingReasons } = appendForeignMachinesToBoard({
      buckets: empty,
      waitingReasons: new Map(),
      nowMs,
      machines: [{
        // A search for the parent's title hides its subagent from the visible rows.
        sessions: [parent],
        rosterSessions: [parent, subagent],
        filingBuckets: new Map(),
        laneWaitingReason: () => null,
      }],
    });

    expect(buckets.waiting.map((s) => s.id)).toEqual(["f-parent"]);
    expect(waitingReasons.get("f-parent")).toBe("subagent");
    expect(buckets.done).toEqual([]);
  });

  it("keeps the columns a partition when resting rows are present", () => {
    const all = ["s-raised", "s-resting", "s-running", "s-ended", "s-settled", "s-snoozed"];
    const { buckets } = buildWorkBoardModel({
      runningFiltered: [makeSession("s-running", "lane-a")],
      needsYouFiltered: [makeSession("s-raised", "lane-a")],
      restingFiltered: [makeSession("s-resting", "lane-a")],
      endedFiltered: [makeSession("s-ended", "lane-b")],
      settledFiltered: [makeSession("s-settled", "lane-b")],
      snoozedFiltered: [makeSession("s-snoozed", "lane-c")],
      laneWaitingReason: noPrWait,
    });

    const filed = [
      ...buckets["needs_you"],
      ...buckets.working,
      ...buckets.waiting,
      ...buckets.done,
    ].map((s) => s.id);
    expect(filed.sort()).toEqual([...all].sort());
    expect(new Set(filed).size).toBe(all.length);
  });

  it("leaves a needs-you row in Needs you even when its lane PR is mid-CI", () => {
    // A raised hand outranks every other filing rule (see the snooze precedence
    // in `sessionStatusPresentation`); the board must not bury one behind CI.
    const { buckets } = buildWorkBoardModel({
      runningFiltered: [],
      needsYouFiltered: [makeSession("s-needs", "lane-ci")],
      restingFiltered: [],
      endedFiltered: [],
      settledFiltered: [],
      snoozedFiltered: [],
      laneWaitingReason: () => "ci",
    });

    expect(buckets["needs_you"].map((s) => s.id)).toEqual(["s-needs"]);
    expect(buckets.waiting).toEqual([]);
  });
});

describe("lanePrWaitingReason", () => {
  const pr = (overrides: Record<string, unknown>) => ({
    id: "pr", laneId: "lane", projectId: "p", repoOwner: "o", repoName: "r",
    githubPrNumber: 1, githubUrl: "", githubNodeId: null, title: "",
    state: "open", baseBranch: "main", headBranch: "x",
    checksStatus: "none", reviewStatus: "none",
    additions: 0, deletions: 0, lastSyncedAt: null,
    createdAt: "", updatedAt: "", stack: null,
    ...overrides,
  }) as Parameters<typeof lanePrWaitingReason>[0][number];

  it("answers null for a lane with no PRs at all", () => {
    expect(lanePrWaitingReason([])).toBeNull();
  });

  it("prefers CI over a review request", () => {
    expect(lanePrWaitingReason([pr({ checksStatus: "pending", reviewStatus: "requested" })])).toBe("ci");
  });

  it("ignores a merged or closed PR's last check state", () => {
    // History, not a wait: a lane whose PR landed is not waiting on anything.
    expect(lanePrWaitingReason([pr({ state: "merged", checksStatus: "pending" })])).toBeNull();
    expect(lanePrWaitingReason([pr({ state: "closed", reviewStatus: "requested" })])).toBeNull();
  });

  it("does not treat absent or failing checks as a wait", () => {
    // ADE-135: `none`/`not_run` mean nobody looked; `failing` is the agent's
    // problem, not something the board should park.
    expect(lanePrWaitingReason([pr({ checksStatus: "none" })])).toBeNull();
    expect(lanePrWaitingReason([pr({ checksStatus: "not_run" })])).toBeNull();
    expect(lanePrWaitingReason([pr({ checksStatus: "failing" })])).toBeNull();
  });

  it("reads a draft PR's pending CI as a wait", () => {
    expect(lanePrWaitingReason([pr({ state: "draft", checksStatus: "pending" })])).toBe("ci");
  });
});

describe("useWorkSessions — companion state cleanup (L3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetFakeAppStoreState();
    installWindowAde();
    listSessionsCachedMock.mockResolvedValue([]);
    useSearchParamsMock.mockReturnValue([new URLSearchParams(), vi.fn()]);
    setDocumentVisibility("visible");
    window.localStorage.clear();
    resetChatCompanionUiStateCacheForTests();
  });

  afterEach(() => {
    cleanup();
    delete (window as any).ade;
  });

  it("clears a deleted session's companion UI record", () => {
    closeWorkLiveCardForChat("chat-9", "browser", "tab-1");
    floatWorkLiveCardForChat("chat-9", "mac-desktop");
    expect(readChatCompanionUiState("chat-9").workLiveCardFloating).toEqual(["mac-desktop"]);

    const { result } = renderHook(() => useWorkSessions());
    act(() => {
      result.current.removeSessionFromList("chat-9");
    });

    expect(window.localStorage.getItem(chatCompanionUiStorageKey("chat-9"))).toBeNull();
    expect(readChatCompanionUiState("chat-9").workLiveCardFloating).toEqual([]);
    expect(readChatCompanionUiState("chat-9").workLiveCardClosedByTool).toEqual({});
  });
});
