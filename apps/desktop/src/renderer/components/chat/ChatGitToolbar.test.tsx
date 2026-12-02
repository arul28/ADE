/* @vitest-environment jsdom */

import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { useAppStore } from "../../state/appStore";
import { clearPrReadInFlightForTest } from "../../lib/prReadCache";
import { selectPrsForChat } from "../../../shared/prChatScope";
import type { PrSummary } from "../../../shared/types";
import { ChatGitToolbar as ToolbarUnderTest } from "./ChatGitToolbar";

const originalAde = globalThis.window.ade;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Listeners registered through the mocked `prs.onEvent`, so tests can emit. */
const prEventListeners = new Set<(event: any) => void>();

function emitPrEvent(event: any) {
  for (const listener of [...prEventListeners]) listener(event);
}

function installAdeMocks() {
  prEventListeners.clear();
  globalThis.window.ade = {
    git: {
      listBranches: vi.fn().mockResolvedValue([]),
      push: vi.fn().mockResolvedValue(undefined),
      stageAll: vi.fn().mockResolvedValue(undefined),
      commit: vi.fn().mockResolvedValue(undefined),
      getActionRuntime: vi.fn().mockResolvedValue(null),
      onActionRuntimeEvent: vi.fn().mockImplementation(() => () => undefined),
    },
    diff: {
      getChanges: vi.fn().mockResolvedValue({
        staged: [],
        unstaged: [],
      }),
    },
    prs: {
      getForLane: vi.fn().mockResolvedValue(null),
      onEvent: vi.fn().mockImplementation((listener: (event: any) => void) => {
        prEventListeners.add(listener);
        return () => prEventListeners.delete(listener);
      }),
      refresh: vi.fn().mockResolvedValue([]),
      syncLanePr: vi.fn().mockResolvedValue(null),
      reconcileOnFocus: vi.fn().mockResolvedValue(undefined),
      getChecks: vi.fn().mockResolvedValue([]),
      openInGitHub: vi.fn().mockResolvedValue(undefined),
    },
    app: {
      openExternal: vi.fn().mockResolvedValue(undefined),
    },
  } as any;
}

/** The tab's copy, the machine a chat on it reads from. */
function tabPin() {
  return useAppStore.getState().projectBinding;
}

/** The toolbar as its callers render it: always with the lane's machine. */
function ChatGitToolbar(props: React.ComponentProps<typeof ToolbarUnderTest>) {
  return <ToolbarUnderTest {...props} runtimePin={props.runtimePin ?? tabPin()} />;
}

function resetStore(options?: { remote?: boolean }) {
  const rootPath = options?.remote ? "/Users/admin/Projects/perf pass" : "/tmp/project";
  useAppStore.setState({
    project: { rootPath, displayName: options?.remote ? "perf pass" : "Project" } as any,
    projectBinding: options?.remote
      ? {
        kind: "remote",
        key: "remote:target-1:project-1",
        targetId: "target-1",
        projectId: "project-1",
        runtimeName: "Mac Studio",
        displayName: "perf pass",
        rootPath,
      } as any
      : {
        kind: "local",
        key: `local:${rootPath}`,
        rootPath,
        displayName: "Project",
      } as any,
    lanes: [{
      id: "lane-1",
      name: "UI audit lane",
      color: "#22c55e",
      laneType: "worktree",
      branchRef: "refs/heads/ui-audit",
      worktreePath: "/tmp/project/.ade/worktrees/ui-audit",
    } as any],
    selectedLaneId: null,
  });
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function renderToolbar(props: {
  onTogglePrPane?: () => void;
  prPaneOpen?: boolean;
  runtimePin?: any;
  linkedPrOnly?: boolean;
} = {}) {
  return render(
    <MemoryRouter initialEntries={["/work"]}>
      <Routes>
        <Route path="*" element={(
          <>
            <ChatGitToolbar laneId="lane-1" {...props} />
            <LocationProbe />
          </>
        )}
        />
      </Routes>
    </MemoryRouter>,
  );
}

describe("ChatGitToolbar", () => {
  beforeEach(() => {
    vi.stubGlobal("PointerEvent", MouseEvent);
    clearPrReadInFlightForTest();
    installAdeMocks();
    resetStore();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    if (originalAde === undefined) {
      delete (globalThis.window as any).ade;
    } else {
      globalThis.window.ade = originalAde;
    }
  });

  it("scopes explicit PR links to the current chat without cross-talk", () => {
    const linked = [
      { id: "pr-a", chatSessionIds: ["chat-a"] },
      { id: "pr-b", chatSessionIds: ["chat-b"] },
    ] as unknown as PrSummary[];

    expect(selectPrsForChat(linked, "chat-a").map((pr) => pr.id)).toEqual(["pr-a"]);
    expect(selectPrsForChat(linked, "chat-c")).toEqual([]);
    expect(selectPrsForChat([{ id: "legacy" }] as unknown as PrSummary[], "chat-c").map((pr) => pr.id)).toEqual(["legacy"]);
  });

  it("does not mix a legacy unedged PR into a chat that already has explicit edges", () => {
    const mixed = [
      { id: "legacy" },
      { id: "pr-a", chatSessionIds: ["chat-a"] },
      { id: "pr-b", chatSessionIds: ["chat-b"] },
    ] as unknown as PrSummary[];

    expect(selectPrsForChat(mixed, "chat-a").map((pr) => pr.id)).toEqual(["pr-a"]);
    expect(selectPrsForChat(mixed, "chat-c").map((pr) => pr.id)).toEqual(["legacy"]);
  });

  it("opens the PR creation handoff when the current lane has no linked PR", async () => {
    renderToolbar();

    fireEvent.click(await screen.findByRole("button", { name: "PR" }));

    expect(screen.getByTestId("location").textContent).toBe(
      "/prs?tab=normal&create=1&sourceLaneId=lane-1&target=primary",
    );
  });

  it("loads remote PR state on mount without fetching remote diff status", async () => {
    resetStore({ remote: true });

    renderToolbar();

    await waitFor(() => expect(window.ade.prs.getForLane).toHaveBeenCalledWith("lane-1", tabPin()));

    expect(window.ade.diff.getChanges).not.toHaveBeenCalled();
  });

  it("hides a previous-branch PR from the legacy chat badge", async () => {
    vi.mocked(window.ade.prs.getForLane).mockResolvedValue({
      id: "pr-old-branch",
      laneId: "lane-1",
      githubPrNumber: 91,
      githubUrl: "https://github.com/acme/ade/pull/91",
      title: "Merged old branch",
      state: "merged",
      headBranch: "old-branch",
    } as any);

    renderToolbar();

    await waitFor(() => expect(screen.getByRole("button", { name: "PR" })).toBeTruthy());
    expect(screen.queryByRole("button", { name: /#91/ })).toBeNull();
  });

  // The bug: every PR read routed to the machine the project TAB is bound to, so
  // a chat whose lane lives on another machine found no PR and showed the bare
  // "PR" create button for a session that already had one.
  it("routes PR reads to the lane's own machine when the chat is pinned", async () => {
    const runtimePin = {
      kind: "remote",
      key: "remote:target-b:project-b",
      targetId: "target-b",
      projectId: "project-b",
      runtimeName: "Machine B",
      displayName: "Repo B",
      rootPath: "/repo-b",
    };
    vi.mocked(window.ade.prs.getForLane).mockResolvedValue({
      id: "pr-foreign",
      laneId: "lane-1",
      githubPrNumber: 91,
      githubUrl: "https://github.com/acme/repo/pull/91",
      state: "open",
      checksStatus: "passing",
      reviewStatus: "approved",
    } as any);

    renderToolbar({ runtimePin });

    await waitFor(() => expect(window.ade.prs.getForLane)
      .toHaveBeenCalledWith("lane-1", runtimePin));
    // The event feed has to come from the same machine, or the pill goes stale.
    expect(window.ade.prs.onEvent).toHaveBeenCalledWith(expect.any(Function), runtimePin);
    // The pill renders the foreign machine's PR — before the fix this surface
    // showed the bare "PR" create button for a session that already had one.
    // (Where the click goes is `openLanePr`'s contract, pinned directly in
    // lib/lanePrBadge.test.ts.)
    expect(await screen.findByRole("button", { name: /#91/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "PR" })).toBeNull();
    // A remote machine is still skipped for the dirty count: it is a header
    // decoration and not worth a bridge round-trip.
    expect(window.ade.diff.getChanges).not.toHaveBeenCalled();
  });

  it("shows a sleeping machine's saved PR while its live read fails, then reads again on wake", async () => {
    const runtimePin = {
      kind: "remote",
      // Its own key: the machine slices this test seeds are also kept per key.
      key: "remote:target-asleep:project-asleep",
      targetId: "target-asleep",
      projectId: "project-asleep",
      runtimeName: "Sleeping Mac",
      displayName: "Repo B",
      rootPath: "/repo-b",
    };
    const machineB = (online: boolean) => ({
      machineId: "target-asleep",
      machineName: "Sleeping Mac",
      targetId: "target-asleep",
      projectId: "project-asleep",
      binding: runtimePin,
      online,
      lanes: [{ id: "lane-1", name: "UI audit lane", laneType: "worktree", branchRef: "refs/heads/ui-audit", baseRef: "refs/heads/main" }],
      sessions: [],
      prs: [{
        id: "pr-saved",
        laneId: "lane-1",
        githubPrNumber: 77,
        githubUrl: "https://github.com/acme/repo/pull/77",
        title: "Saved PR",
        state: "merged",
        checksStatus: "passing",
        reviewStatus: "approved",
      }],
      lastSyncedAtMs: 1,
      lanesSyncedAtMs: 1,
      error: null,
    });
    // Asleep: the machine answers no read.
    vi.mocked(window.ade.prs.getForLane).mockRejectedValue(new Error("machine asleep"));
    useAppStore.setState({ crossMachineLanesByMachineId: { "target-asleep": machineB(false) } as any });
    try {
      renderToolbar({ runtimePin });

      expect(await screen.findByRole("button", { name: /#77/ })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "PR" })).toBeNull();
      await waitFor(() => expect(window.ade.prs.getForLane).toHaveBeenCalledWith("lane-1", runtimePin));
      const readsWhileAsleep = vi.mocked(window.ade.prs.getForLane).mock.calls.length;

      // It wakes: the header asks the machine again rather than wait for an event.
      act(() => {
        useAppStore.setState({ crossMachineLanesByMachineId: { "target-asleep": machineB(true) } as any });
      });
      await waitFor(() => expect(vi.mocked(window.ade.prs.getForLane).mock.calls.length).toBeGreaterThan(readsWhileAsleep));
      expect(screen.getByRole("button", { name: /#77/ })).toBeTruthy();

      // Awake, the machine answers with no PR (just unlinked): its answer wins
      // over the older saved rows.
      vi.mocked(window.ade.prs.getForLane).mockResolvedValue(null);
      act(() => {
        useAppStore.setState({ crossMachineLanesByMachineId: { "target-asleep": machineB(false) } as any });
      });
      act(() => {
        useAppStore.setState({ crossMachineLanesByMachineId: { "target-asleep": machineB(true) } as any });
      });
      await waitFor(() => expect(screen.queryByRole("button", { name: /#77/ })).toBeNull());
      // Its answer still wins once its slice reads offline again.
      act(() => {
        useAppStore.setState({ crossMachineLanesByMachineId: { "target-asleep": machineB(false) } as any });
      });
      expect(screen.queryByRole("button", { name: /#77/ })).toBeNull();
    } finally {
      useAppStore.setState({ crossMachineLanesByMachineId: {} as any });
    }
  });

  // The dirty count used to be skipped for ANY pinned lane, because
  // `diff.getChanges` could only ask the bound machine about a lane it does not
  // have. It is pin-aware now, so a foreign local checkout gets its count.
  it("reads the dirty count from the lane's own machine when the pin is local", async () => {
    const runtimePin = {
      kind: "local",
      key: "local:/repo-b",
      rootPath: "/repo-b",
      displayName: "Repo B",
    };

    renderToolbar({ runtimePin });

    await waitFor(() => expect(window.ade.diff.getChanges)
      .toHaveBeenCalledWith({ laneId: "lane-1" }, runtimePin));
  });

  // CodeRabbit on #1012: creating a PR is impossible for a lane on another
  // machine, and a surface with no PR pane has nothing to open instead — so the
  // create button must not accept a click it will silently drop.
  it("does not offer a dead PR-create click for a pinned lane with no pane", async () => {
    const runtimePin = {
      kind: "remote",
      key: "remote:target-b:project-b",
      targetId: "target-b",
      projectId: "project-b",
      runtimeName: "Machine B",
      displayName: "Repo B",
      rootPath: "/repo-b",
    };

    renderToolbar({ runtimePin });

    const button = await screen.findByRole("button", { name: "PR" });
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(true));
    expect(button.getAttribute("title")).toContain("Machine B");
    fireEvent.click(button);
    expect(screen.getByTestId("location").textContent).toBe("/work");
  });

  it("keeps the PR-create click live on the machine that owns the lane", async () => {
    renderToolbar();

    const button = await screen.findByRole("button", { name: "PR" });
    expect(button.hasAttribute("disabled")).toBe(false);
    fireEvent.click(button);
    expect(screen.getByTestId("location").textContent).toBe(
      "/prs?tab=normal&create=1&sourceLaneId=lane-1&target=primary",
    );
  });

  // On the pinned path `prs.onEvent` is a polling pump that re-anchors to the
  // live head on every subscribe, so a subscription keyed on the PR row dropped
  // whatever the runtime buffered in the teardown gap.
  it("keeps its PR event subscription across PR row changes", async () => {
    renderToolbar();
    await waitFor(() => expect(window.ade.prs.getForLane).toHaveBeenCalled());
    const subscriptionsAfterMount = vi.mocked(window.ade.prs.onEvent).mock.calls.length;

    vi.mocked(window.ade.prs.getForLane).mockResolvedValue({
      id: "pr-1",
      laneId: "lane-1",
      githubPrNumber: 7,
      githubUrl: "https://github.com/acme/repo/pull/7",
      state: "open",
      checksStatus: "passing",
      reviewStatus: "approved",
    } as any);
    await act(async () => {
      emitPrEvent({ type: "prs-updated", prs: [{ id: "pr-1", laneId: "lane-1" }] });
    });

    expect(await screen.findByRole("button", { name: /#7/ })).toBeTruthy();
    expect(vi.mocked(window.ade.prs.onEvent).mock.calls.length).toBe(subscriptionsAfterMount);
  });

  it("opens the PR pane when its linked header badge is selected", async () => {
    const onTogglePrPane = vi.fn();
    vi.mocked(window.ade.prs.getForLane).mockResolvedValue({
      id: "pr-1",
      laneId: "lane-1",
      title: "Header PR",
      state: "open",
      checksStatus: "failing",
      reviewStatus: "none",
      githubPrNumber: 42,
      githubUrl: "https://github.com/acme/ade/pull/42",
      additions: 1,
      deletions: 0,
      updatedAt: null,
    } as any);

    renderToolbar({ onTogglePrPane, linkedPrOnly: true });

    const badge = await screen.findByTestId("chat-header-pr-badge");
    expect(badge.textContent).toContain("PR #42");
    fireEvent.click(badge);
    expect(onTogglePrPane).toHaveBeenCalledTimes(1);
  });

  it("resolves the linked PR on first remote PR click before routing", async () => {
    resetStore({ remote: true });
    vi.mocked(window.ade.prs.getForLane).mockResolvedValue({
      id: "pr-1",
      laneId: "lane-1",
      title: "Remote linked PR",
      state: "open",
      checksStatus: "unknown",
      githubUrl: "https://github.com/acme/perf-pass/pull/1",
      additions: 0,
      deletions: 0,
      updatedAt: null,
    } as any);

    renderToolbar();

    const badge = await screen.findByRole("button", { name: /PR #/ });
    fireEvent.click(badge);
    fireEvent.click(screen.getByRole("button", { name: /DAEX/ }));

    await waitFor(() => {
      expect(screen.getByTestId("location").textContent).toBe("/prs?tab=normal&prId=pr-1");
    });
    expect(window.ade.prs.getForLane).toHaveBeenCalledWith("lane-1", tabPin());
    expect(window.ade.diff.getChanges).not.toHaveBeenCalled();
  });

  it("opens a linked PR URL through the local app bridge", async () => {
    vi.mocked(window.ade.prs.getForLane).mockResolvedValue({
      id: "pr-1",
      laneId: "lane-1",
      title: "Linked PR",
      state: "open",
      checksStatus: "unknown",
      githubUrl: "https://github.com/acme/ade/pull/1",
      additions: 0,
      deletions: 0,
      updatedAt: null,
    } as any);

    renderToolbar();

    fireEvent.click(await screen.findByRole("button", { name: /PR #/ }));
    fireEvent.click(screen.getByRole("button", { name: /GitHub/ }));

    await waitFor(() => {
      expect(window.ade.app.openExternal).toHaveBeenCalledWith("https://github.com/acme/ade/pull/1");
    });
    expect(window.ade.prs.openInGitHub).not.toHaveBeenCalled();
  });

  it("target-refreshes the linked PR when the chat PR pane opens", async () => {
    vi.mocked(window.ade.prs.getForLane).mockResolvedValue({
      id: "pr-1",
      laneId: "lane-1",
      title: "Stale linked PR",
      state: "open",
      checksStatus: "pending",
      githubPrNumber: 333,
      githubUrl: "https://github.com/acme/ade/pull/333",
      additions: 2,
      deletions: 1,
      updatedAt: null,
    } as any);
    vi.mocked(window.ade.prs.refresh).mockResolvedValue([{
      id: "pr-1",
      laneId: "lane-1",
      title: "Merged linked PR",
      state: "merged",
      checksStatus: "pending",
      githubPrNumber: 333,
      githubUrl: "https://github.com/acme/ade/pull/333",
      additions: 2,
      deletions: 1,
      updatedAt: "2026-06-29T14:00:00.000Z",
    } as any]);

    function Harness() {
      const [open, setOpen] = React.useState(false);
      return (
        <ChatGitToolbar
          laneId="lane-1"
          prPaneOpen={open}
          onTogglePrPane={() => setOpen((value) => !value)}
        />
      );
    }

    render(
      <MemoryRouter initialEntries={["/work"]}>
        <Harness />
      </MemoryRouter>,
    );

    const badge = await screen.findByText("PR #333");
    expect(window.ade.prs.refresh).not.toHaveBeenCalled();

    fireEvent.click(badge.closest("button")!);

    await waitFor(() => {
      expect(window.ade.prs.refresh).toHaveBeenCalledWith({ prIds: ["pr-1"] }, tabPin());
    });
    expect(await screen.findByText("Merged #333")).toBeTruthy();
  });

  it("renders a projection-only PR badge without targeting its synthetic id for row refresh", async () => {
    vi.mocked(window.ade.prs.getForLane).mockResolvedValue({
      id: "gh:acme/ade#404",
      unmapped: true,
      laneId: "lane-1",
      projectId: "project-1",
      repoOwner: "acme",
      repoName: "ade",
      title: "Externally opened PR",
      state: "merged",
      checksStatus: "none",
      reviewStatus: "none",
      githubPrNumber: 404,
      githubUrl: "https://github.com/acme/ade/pull/404",
      githubNodeId: "PR_node404",
      baseBranch: "main",
      headBranch: "ui-audit",
      additions: 0,
      deletions: 0,
      lastSyncedAt: "2026-07-16T12:00:00.000Z",
      createdAt: "2026-07-16T11:00:00.000Z",
      updatedAt: "2026-07-16T12:00:00.000Z",
    });

    function Harness() {
      const [open, setOpen] = React.useState(false);
      return (
        <ChatGitToolbar
          laneId="lane-1"
          prPaneOpen={open}
          onTogglePrPane={() => setOpen((value) => !value)}
        />
      );
    }

    render(
      <MemoryRouter initialEntries={["/work"]}>
        <Harness />
      </MemoryRouter>,
    );

    const badge = await screen.findByText("Merged #404");
    fireEvent.click(badge.closest("button")!);

    await waitFor(() => {
      expect(window.ade.prs.getForLane).toHaveBeenCalledTimes(2);
    });
    expect(window.ade.prs.refresh).not.toHaveBeenCalled();
  });

  it("still heals the header PR pill when a backend reconcile finishes", async () => {
    vi.mocked(window.ade.prs.getForLane).mockResolvedValue({
      id: "pr-1",
      laneId: "lane-1",
      title: "Linked PR",
      state: "open",
      checksStatus: "unknown",
      githubPrNumber: 7,
      githubUrl: "https://github.com/acme/ade/pull/7",
      additions: 0,
      deletions: 0,
      updatedAt: null,
    } as any);

    renderToolbar();

    await screen.findByRole("button", { name: /PR #/ });
    const readsBefore = vi.mocked(window.ade.prs.getForLane).mock.calls.length;

    // A `running` reconcile must not trigger a re-read on its own…
    act(() => {
      emitPrEvent({ type: "pr-reconcile", state: "running", polledAt: "2026-07-27T00:00:00.000Z" });
    });
    expect(vi.mocked(window.ade.prs.getForLane).mock.calls.length).toBe(readsBefore);

    // …but finishing one heals the pill.
    act(() => {
      emitPrEvent({ type: "pr-reconcile", state: "idle", polledAt: "2026-07-27T00:00:01.000Z" });
    });

    await waitFor(() => {
      expect(vi.mocked(window.ade.prs.getForLane).mock.calls.length).toBeGreaterThan(readsBefore);
    });
  });

  // A PR an agent opened with `gh pr create` reaches the lane machine's
  // database only through a reconcile, and this computer's focus hook runs one
  // only for its own projects. The healing re-read after it finishes is pinned
  // by "still heals the header PR pill when a backend reconcile finishes".
  it.each([
    {
      name: "a chat pinned to another machine",
      remoteStore: false,
      runtimePin: {
        kind: "remote",
        key: "remote:target-b:project-b",
        targetId: "target-b",
        projectId: "project-b",
        runtimeName: "Windows PC",
        displayName: "Repo B",
        rootPath: "C:\\repo-b",
      },
      expectedCalls: 1,
    },
    { name: "a project bound to a remote machine", remoteStore: true, runtimePin: undefined, expectedCalls: 1 },
    { name: "a chat on this computer", remoteStore: false, runtimePin: undefined, expectedCalls: 0 },
  ])("asks the lane's machine for a PR reconcile only for $name", async ({ remoteStore, runtimePin, expectedCalls }) => {
    resetStore({ remote: remoteStore });

    renderToolbar({ runtimePin });
    await waitFor(() => expect(window.ade.prs.getForLane).toHaveBeenCalled());

    // A refocus inside the cooldown does not pay another round trip.
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    const reconcile = vi.mocked(window.ade.prs.reconcileOnFocus);
    expect(reconcile).toHaveBeenCalledTimes(expectedCalls);
    if (expectedCalls > 0) expect(reconcile).toHaveBeenCalledWith(runtimePin ?? tabPin());
  });

  it("ignores stale toolbar live refresh results after switching lanes", async () => {
    const laneOnePr = {
      id: "pr-lane-1",
      laneId: "lane-1",
      title: "Lane one stale PR",
      state: "open",
      checksStatus: "pending",
      githubPrNumber: 111,
      githubUrl: "https://github.com/acme/ade/pull/111",
      additions: 2,
      deletions: 1,
      updatedAt: null,
    };
    const laneOneFreshPr = {
      ...laneOnePr,
      title: "Lane one refreshed PR",
      state: "merged",
      updatedAt: "2026-06-29T14:00:00.000Z",
    };
    const laneTwoPr = {
      id: "pr-lane-2",
      laneId: "lane-2",
      title: "Lane two PR",
      state: "open",
      checksStatus: "passing",
      githubPrNumber: 222,
      githubUrl: "https://github.com/acme/ade/pull/222",
      additions: 4,
      deletions: 0,
      updatedAt: null,
    };
    const laneOneLive = deferred<any[]>();

    vi.mocked(window.ade.prs.getForLane).mockImplementation(async (requestedLaneId: string) => (
      requestedLaneId === "lane-1" ? laneOnePr : laneTwoPr
    ) as any);
    vi.mocked(window.ade.prs.refresh).mockImplementation((args?: { prIds?: string[] }) => (
      args?.prIds?.[0] === "pr-lane-1" ? laneOneLive.promise : Promise.resolve([laneTwoPr])
    ) as any);

    function Harness() {
      const [laneId, setLaneId] = React.useState("lane-1");
      const [open, setOpen] = React.useState(false);
      return (
        <>
          <button type="button" onClick={() => {
            setOpen(false);
            setLaneId("lane-2");
          }}>
            Switch lane
          </button>
          <ChatGitToolbar
            laneId={laneId}
            prPaneOpen={open}
            onTogglePrPane={() => setOpen((value) => !value)}
          />
        </>
      );
    }

    render(
      <MemoryRouter initialEntries={["/work"]}>
        <Harness />
      </MemoryRouter>,
    );

    fireEvent.click((await screen.findByText("PR #111")).closest("button")!);

    await waitFor(() => {
      expect(window.ade.prs.refresh).toHaveBeenCalledWith({ prIds: ["pr-lane-1"] }, tabPin());
    });

    fireEvent.click(screen.getByRole("button", { name: "Switch lane" }));

    expect(await screen.findByText("PR #222")).toBeTruthy();

    await act(async () => {
      laneOneLive.resolve([laneOneFreshPr]);
      await laneOneLive.promise;
    });

    expect(screen.getByText("PR #222")).toBeTruthy();
    expect(screen.queryByText("Merged #111")).toBeNull();
  });
});
