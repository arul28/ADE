import { describe, expect, it } from "vitest";
import { IPC } from "../../../shared/ipc";
import { ipcHandlerTimeoutMs, ipcInvokeTimeoutMs, readRuntimeActionRequest } from "./ipcTimeouts";
import { RUNNING_REQUEST_MAX_EXTENSION_MS } from "../../../shared/runningRequests";
import { MCP_SIGN_IN_TIMEOUT_MS } from "../mcp/mcpOAuth";
import {
  LOCAL_RUNTIME_ACTION_REGISTRY_TIMEOUT_MS,
  LOCAL_RUNTIME_ACTION_TIMEOUT_MS,
  LOCAL_RUNTIME_EVENT_POLL_TIMEOUT_MS,
  LOCAL_RUNTIME_FILE_ACTION_TIMEOUT_MS,
  LOCAL_RUNTIME_IPC_COMPLETION_HEADROOM_MS,
  LOCAL_RUNTIME_IPC_PROJECT_COMPLETION_TIMEOUT_MS,
  LOCAL_RUNTIME_IPC_PROJECT_SETUP_MARGIN_MS,
  LOCAL_RUNTIME_IPC_PROJECT_SETUP_TIMEOUT_MS,
  LOCAL_RUNTIME_PROJECT_TIMEOUT_MS,
  LOCAL_RUNTIME_SYNC_TIMEOUT_MS,
  longRunningLocalRuntimeActionTimeoutMs,
  USAGE_REFRESH_HISTORY_TIMEOUT_MS,
  IOS_SIMULATOR_LAUNCH_TIMEOUT_MS,
  IOS_SIMULATOR_LAUNCH_REMOTE_TRANSPORT_TIMEOUT_MS,
  IOS_SIMULATOR_PREVIEW_TIMEOUT_MS,
  IOS_SIMULATOR_PREVIEW_REMOTE_TRANSPORT_TIMEOUT_MS,
} from "../localRuntime/localRuntimeTimeoutPolicy";
import { LEDGER_WORKER_TIMEOUT_MS } from "../usage/usageLedgerWorkerClient";
import {
  GIT_REMOTE_FETCH_TIMEOUT_MS,
  GIT_TREE_WRITE_TIMEOUT_MS,
  LANE_GIT_WRITE_ACTION_TIMEOUT_MS,
} from "../git/gitTimeouts";
import { RUNTIME_SERVICE_START_WAIT_MS } from "../../../../../ade-cli/src/serviceManager/runtimeServiceBudgets";
import { DISK_USAGE_TIMEOUT_MS } from "../../../../../ade-cli/src/services/projects/projectMove/moveCopy";

describe("ipcHandlerTimeoutMs", () => {
  // The action call under these channels waits past its budget while the brain
  // still runs it. A handler timer that fires first reports "IPC handler timed
  // out" for an action that is still running — the failure this wait removes.
  it.each([
    ["local", IPC.localRuntimeCallAction, { request: { domain: "storage", action: "runMaintenanceNow" } }],
    ["remote", IPC.remoteRuntimeCallAction, { id: "target-1", projectId: "project-1", request: { domain: "storage", action: "runMaintenanceNow" } }],
    ["remote long-running", IPC.remoteRuntimeCallAction, { id: "target-1", projectId: "project-1", request: { domain: "lane", action: "create" } }],
  ] as const)("outlives the %s action's wait while it still runs", (_label, channel, payload) => {
    expect(ipcHandlerTimeoutMs(channel, [payload])).toBeGreaterThan(
      ipcInvokeTimeoutMs(channel, [payload]) + RUNNING_REQUEST_MAX_EXTENSION_MS,
    );
  });

  it.each([
    ["a replay-safe read", IPC.localRuntimeCallAction, [{ request: { domain: "storage", action: "getSnapshot" } }]],
    ["a sync call", IPC.localRuntimeCallSync, []],
    ["an event stream", IPC.localRuntimeStreamEvents, []],
  ] as const)("keeps %s on its own budget", (_label, channel, args) => {
    expect(ipcHandlerTimeoutMs(channel, args)).toBe(ipcInvokeTimeoutMs(channel, args));
  });
});

describe("ipcInvokeTimeoutMs", () => {
  it.each([
    // The flow blocks on a human finishing OAuth in a browser. At the 30s
    // default the renderer reported failure while the daemon was still signing
    // in, so in-app sign-in could never complete.
    ["a Pi sign-in", IPC.aiPiLoginStart, "piLoginStart", 10 * 60 * 1000],
  ] as const)("gives %s longer than the work it waits on, on every transport", (_label, channel, action, flowBudgetMs) => {
    expect(ipcInvokeTimeoutMs(channel)).toBeGreaterThan(flowBudgetMs);
    expect(longRunningLocalRuntimeActionTimeoutMs(`ai.${action}`)).toBeGreaterThan(flowBudgetMs);
    // The runtime-action route the preload actually prefers, local and remote.
    const routed = [IPC.localRuntimeCallAction, IPC.remoteRuntimeCallAction].map((routeChannel) =>
      ipcInvokeTimeoutMs(routeChannel, [{ request: { domain: "ai", action, args: {} } }]));
    for (const timeoutMs of routed) expect(timeoutMs).toBeGreaterThan(flowBudgetMs);
  });

  it("keeps local lane delete IPC alive through cold setup and the daemon action", () => {
    const innerTimeoutMs = longRunningLocalRuntimeActionTimeoutMs("lane.delete")!;
    const outerTimeoutMs = ipcInvokeTimeoutMs(IPC.localRuntimeCallAction, [{
      request: { domain: "lane", action: "delete", args: { laneId: "lane-1" } },
    }]);

    expect(innerTimeoutMs).toBe(LANE_GIT_WRITE_ACTION_TIMEOUT_MS);
    expect(outerTimeoutMs).toBe(
      LOCAL_RUNTIME_IPC_PROJECT_SETUP_TIMEOUT_MS
      + innerTimeoutMs
      + LOCAL_RUNTIME_IPC_COMPLETION_HEADROOM_MS,
    );
    // Model the full cold setup allowance (connect + projects.add) followed by
    // the full daemon delete budget. The renderer timer still owns the explicit
    // completion headroom instead of racing the inner timer.
    expect(
      outerTimeoutMs
      - (LOCAL_RUNTIME_IPC_PROJECT_SETUP_TIMEOUT_MS + innerTimeoutMs),
    ).toBe(LOCAL_RUNTIME_IPC_COMPLETION_HEADROOM_MS);
    expect(LOCAL_RUNTIME_IPC_PROJECT_SETUP_TIMEOUT_MS).toBe(
      2 * LOCAL_RUNTIME_PROJECT_TIMEOUT_MS + LOCAL_RUNTIME_IPC_PROJECT_SETUP_MARGIN_MS,
    );
    expect(LOCAL_RUNTIME_IPC_PROJECT_SETUP_TIMEOUT_MS).toBe(270_000);

    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      id: "target-1",
      projectId: "project-1",
      request: { domain: "lane", action: "delete", args: { laneId: "lane-1" } },
    }])).toBe(outerTimeoutMs);
  });

  it("composes cold setup, daemon action, and headroom for archive and unarchive", () => {
    expect(ipcInvokeTimeoutMs(IPC.lanesArchive)).toBe(4 * 60_000);
    for (const action of ["archive", "unarchive"] as const) {
      const innerTimeoutMs = longRunningLocalRuntimeActionTimeoutMs(`lane.${action}`)!;
      const outerTimeoutMs = ipcInvokeTimeoutMs(IPC.localRuntimeCallAction, [{
        request: { domain: "lane", action, args: { laneId: "lane-1" } },
      }]);
      expect(outerTimeoutMs).toBe(
        LOCAL_RUNTIME_IPC_PROJECT_SETUP_TIMEOUT_MS
        + innerTimeoutMs
        + LOCAL_RUNTIME_IPC_COMPLETION_HEADROOM_MS,
      );
      expect(
        outerTimeoutMs
        - (LOCAL_RUNTIME_IPC_PROJECT_SETUP_TIMEOUT_MS + innerTimeoutMs),
      ).toBe(LOCAL_RUNTIME_IPC_COMPLETION_HEADROOM_MS);
    }
  });

  it("composes cold setup, the default daemon action, and completion headroom", () => {
    expect(ipcInvokeTimeoutMs(IPC.localRuntimeCallAction, [{
      request: { domain: "lane", action: "list" },
    }])).toBe(315_000);
    expect(ipcInvokeTimeoutMs(IPC.localRuntimeCallAction, [{
      request: { domain: "file", action: "readFile", args: {} },
    }])).toBe(293_000);
    expect(LOCAL_RUNTIME_IPC_PROJECT_COMPLETION_TIMEOUT_MS).toBe(285_000);
    expect(ipcInvokeTimeoutMs(IPC.localRuntimeCallAction)).toBe(285_000);
    expect(ipcInvokeTimeoutMs(IPC.localRuntimeCallSync)).toBe(315_000);
    expect(ipcInvokeTimeoutMs(IPC.localRuntimeListActionRegistry)).toBe(315_000);
    expect(ipcInvokeTimeoutMs(IPC.localRuntimeStreamEvents)).toBe(287_000);
    expect(315_000 - LOCAL_RUNTIME_IPC_PROJECT_SETUP_TIMEOUT_MS).toBe(
      LOCAL_RUNTIME_ACTION_TIMEOUT_MS + LOCAL_RUNTIME_IPC_COMPLETION_HEADROOM_MS,
    );
    expect(293_000 - LOCAL_RUNTIME_IPC_PROJECT_SETUP_TIMEOUT_MS).toBe(
      LOCAL_RUNTIME_FILE_ACTION_TIMEOUT_MS + LOCAL_RUNTIME_IPC_COMPLETION_HEADROOM_MS,
    );
    expect(315_000 - LOCAL_RUNTIME_IPC_PROJECT_SETUP_TIMEOUT_MS).toBe(
      LOCAL_RUNTIME_SYNC_TIMEOUT_MS + LOCAL_RUNTIME_IPC_COMPLETION_HEADROOM_MS,
    );
    expect(315_000 - LOCAL_RUNTIME_IPC_PROJECT_SETUP_TIMEOUT_MS).toBe(
      LOCAL_RUNTIME_ACTION_REGISTRY_TIMEOUT_MS + LOCAL_RUNTIME_IPC_COMPLETION_HEADROOM_MS,
    );
    expect(287_000 - LOCAL_RUNTIME_IPC_PROJECT_SETUP_TIMEOUT_MS).toBe(
      LOCAL_RUNTIME_EVENT_POLL_TIMEOUT_MS + LOCAL_RUNTIME_IPC_COMPLETION_HEADROOM_MS,
    );
  });

  it("keeps project switching on setup plus completion without a daemon call budget", () => {
    expect(ipcInvokeTimeoutMs(IPC.projectSwitchToPath)).toBe(
      LOCAL_RUNTIME_IPC_PROJECT_COMPLETION_TIMEOUT_MS,
    );
    expect(ipcInvokeTimeoutMs(IPC.projectSwitchToPath)).toBe(285_000);
  });

  it("outlasts a brain restart's service install plus readiness wait", () => {
    // The handler resolves only once the replacement brain answers a ping. The
    // worst case is a forced install queued behind an in-flight one (60s + 60s,
    // localRuntimeConnectionPool), then the socket wait and the ping, each
    // bounded by BRAIN_RESTART_TIMEOUT_MS (20s, projectRecoveryService).
    // Spelled out rather than imported because both budgets are module-private;
    // if either grows, this expectation is the thing that should be revisited.
    const WORST_CASE_MS = 60_000 + 60_000 + 20_000 + 20_000;
    expect(ipcInvokeTimeoutMs(IPC.appRestartBackgroundService)).toBeGreaterThanOrEqual(WORST_CASE_MS);
    // Repairing the stored sign-in finishes with that same restart, so it needs
    // the same budget — on the default the renderer reports "Repair failed" for
    // a repair that is still running.
    expect(ipcInvokeTimeoutMs(IPC.accountRepairSession)).toBeGreaterThanOrEqual(WORST_CASE_MS);
  });

  it("outlasts every leg project recovery's Repair can wait on", () => {
    // repair() may first wait out an in-flight restart, then stops the service
    // (10s socket wait), reinstalls it, waits for the socket and pings the brain;
    // each of the four waits is bounded by RUNTIME_SERVICE_START_WAIT_MS.
    const WORST_CASE_MS = RUNTIME_SERVICE_START_WAIT_MS * 4 + 10_000;
    expect(ipcInvokeTimeoutMs(IPC.recoveryRepair)).toBeGreaterThanOrEqual(WORST_CASE_MS);
  });

  it("gives retryable remote runtime actions enough time to reconnect", () => {
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      id: "target-1",
      projectId: "project-1",
      request: { domain: "lane", action: "list" },
    }])).toBe(75_000);
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      id: "target-1",
      projectId: "project-1",
      request: { domain: "file", action: "readFile", args: {} },
    }])).toBe(75_000);
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      id: "target-1",
      projectId: "project-1",
      request: { domain: "file", action: "listTreeChildren", args: {} },
    }])).toBe(75_000);
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      id: "target-1",
      projectId: "project-1",
      request: { domain: "file", action: "readFileRange", args: {} },
    }])).toBe(75_000);
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      id: "target-1",
      projectId: "project-1",
      request: { domain: "file", action: "refreshGitDecorations", args: {} },
    }])).toBe(75_000);
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      id: "target-1",
      projectId: "project-1",
      request: { domain: "chat", action: "createThreadComment", args: { clientId: "tc-1" } },
    }])).toBe(75_000);
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      id: "target-1",
      projectId: "project-1",
      request: { domain: "chat", action: "updateThreadComment", args: { commentId: "c-1" } },
    }])).toBe(75_000);
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      id: "target-1",
      projectId: "project-1",
      request: { domain: "chat", action: "deleteThreadComment", args: { commentId: "c-1" } },
    }])).toBe(75_000);
  });

  it("keeps ordinary remote runtime actions on the default timeout", () => {
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      id: "target-1",
      projectId: "project-1",
      request: { domain: "chat", action: "sendMessage" },
    }])).toBe(30_000);
  });

  it("lets remote port forwarding include a cold SSH/runtime bind", () => {
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeEnsurePortForward)).toBe(12 * 60_000);
  });

  it("keeps iOS launch on its extended timeout", () => {
    expect(ipcInvokeTimeoutMs(IPC.iosSimulatorLaunch)).toBe(17 * 60_000);
  });

  // The brain daemon — not Electron main — owns `ios_simulator.launch` in
  // production, so a cold launch reaches it through localRuntimeCallAction.
  // Without a long-running entry that path fell through to the 30s default and
  // reported "Remote ADE service timed out" while xcodebuild kept building.
  it("gives a runtime-backed iOS launch room for a cold xcodebuild", () => {
    expect(ipcInvokeTimeoutMs(IPC.localRuntimeCallAction, [{
      request: { domain: "ios_simulator", action: "launch", args: {} },
    }])).toBe(1_305_000);
    // A remote runtime runs the same xcodebuild. Before `launch` was mapped in
    // RUNTIME_ACTION_CHANNEL this fell through to the 30s remote default and
    // reported a timeout while the build was still going. The service's own
    // inner budgets sum to ~930s worst case, so the IPC timer must exceed it.
    const remoteLaunchTimeoutMs = ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      id: "target-1",
      projectId: "project-1",
      request: { domain: "ios_simulator", action: "launch", args: {} },
    }]);
    expect(remoteLaunchTimeoutMs).toBe(17 * 60_000);
    expect(remoteLaunchTimeoutMs).toBeGreaterThan(930_000);
  });

  // The IPC timer above only bounds renderer→main. The RPC transport it wraps
  // has its own budget, and without an entry in remoteConnectionPool's map a
  // launch fell back to RuntimeRpcClient's 600s default — shorter than
  // xcodebuild's own 600s allowance — so a remote cold launch failed with
  // "Remote ADE service timed out" while the build was still running.
  it("keeps the remote iOS transport budget under its IPC budget", () => {
    expect(IOS_SIMULATOR_LAUNCH_REMOTE_TRANSPORT_TIMEOUT_MS).toBeGreaterThan(930_000);
    expect(IOS_SIMULATOR_LAUNCH_REMOTE_TRANSPORT_TIMEOUT_MS).toBeLessThan(
      IOS_SIMULATOR_LAUNCH_TIMEOUT_MS,
    );
    expect(IOS_SIMULATOR_PREVIEW_REMOTE_TRANSPORT_TIMEOUT_MS).toBeLessThan(
      IOS_SIMULATOR_PREVIEW_TIMEOUT_MS,
    );
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      id: "target-1",
      projectId: "project-1",
      request: { domain: "ios_simulator", action: "launch", args: {} },
    }])).toBeGreaterThan(IOS_SIMULATOR_LAUNCH_REMOTE_TRANSPORT_TIMEOUT_MS);
    for (const action of [
      "renderPreview",
      "renderCurrentPreview",
      "ensurePreviewWorkspace",
    ] as const) {
      expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
        id: "target-1",
        projectId: "project-1",
        request: { domain: "ios_simulator", action, args: {} },
      }])).toBeGreaterThan(IOS_SIMULATOR_PREVIEW_REMOTE_TRANSPORT_TIMEOUT_MS);
    }
  });

  // A GitHub Stack merge polls GitHub for up to 20s, then cleans up each
  // merged PR. The 30s default fired a false timeout while the merge went on,
  // so the direct channel and both runtime-action routes need the same 120s
  // budget; the local route composes the daemon action budget with cold setup.
  it("keeps a stack merge alive on the direct, local, and remote runtime paths", () => {
    expect(ipcInvokeTimeoutMs(IPC.prsLand)).toBe(120_000);
    expect(ipcInvokeTimeoutMs(IPC.localRuntimeCallAction, [{
      request: { domain: "pr", action: "land", args: { prId: "pr-1", method: "squash" } },
    }])).toBe(405_000);
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      id: "target-1",
      projectId: "project-1",
      request: { domain: "pr", action: "land", args: { prId: "pr-1", method: "squash" } },
    }])).toBe(120_000);
  });

  it("lets an MCP server sign-in outlast the browser wait it blocks on", () => {
    // At the 30s default the renderer reported a failure while the sign-in
    // was still waiting for the user to approve it in the browser.
    expect(ipcInvokeTimeoutMs(IPC.mcpRegistrySignIn)).toBeGreaterThan(MCP_SIGN_IN_TIMEOUT_MS);
    expect(ipcInvokeTimeoutMs(IPC.mcpRegistryCancelSignIn)).toBeLessThan(MCP_SIGN_IN_TIMEOUT_MS);
  });

  it("lets transcription run longer than the default invoke ceiling", () => {
    expect(ipcInvokeTimeoutMs(IPC.transcriptionTranscribe)).toBe(6 * 60_000);
  });

  it("extends iOS Preview Lab matching and workspace readiness timeouts", () => {
    expect(ipcInvokeTimeoutMs(IPC.iosSimulatorResolvePreviewMatch)).toBe(2 * 60_000);
    // The three compiling channels carry the same 10 minute budget the local
    // runtime map gives them, so the remote path that routes through them via
    // RUNTIME_ACTION_CHANNEL no longer cuts a build short.
    expect(ipcInvokeTimeoutMs(IPC.iosSimulatorEnsurePreviewWorkspace)).toBe(10 * 60_000);
    expect(ipcInvokeTimeoutMs(IPC.iosSimulatorRenderCurrentPreview)).toBe(10 * 60_000);
    expect(ipcInvokeTimeoutMs(IPC.iosSimulatorRenderPreview)).toBe(10 * 60_000);
    // Preview Lab compiles the target before it can render a frame, so the
    // runtime-backed path composes project-setup margin with a 10 minute
    // action budget rather than the 30s default it used to fall through to.
    expect(ipcInvokeTimeoutMs(IPC.localRuntimeCallAction, [{
      request: { domain: "ios_simulator", action: "ensurePreviewWorkspace", args: {} },
    }])).toBe(885_000);
    expect(ipcInvokeTimeoutMs(IPC.localRuntimeCallAction, [{
      request: { domain: "ios_simulator", action: "renderCurrentPreview", args: {} },
    }])).toBe(885_000);
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      id: "target-1",
      projectId: "project-1",
      request: { domain: "ios_simulator", action: "resolvePreviewMatch", args: {} },
    }])).toBe(2 * 60_000);
    // renderPreview compiles the same target as renderCurrentPreview, so the
    // remote path gets the same budget instead of the 30s default.
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      id: "target-1",
      projectId: "project-1",
      request: { domain: "ios_simulator", action: "renderPreview", args: {} },
    }])).toBe(10 * 60_000);
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      id: "target-1",
      projectId: "project-1",
      request: { domain: "ios_simulator", action: "ensurePreviewWorkspace", args: {} },
    }])).toBe(10 * 60_000);
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      id: "target-1",
      projectId: "project-1",
      request: { domain: "ios_simulator", action: "renderCurrentPreview", args: {} },
    }])).toBe(10 * 60_000);
  });

  // ADE-122 regression: a handoff (AI brief + session creation + first-message
  // dispatch, or cross-machine history packaging) got the 30s default on the
  // direct-IPC and remote-runtime paths, fired a false timeout, and then
  // completed anyway as a "surprise" session about a minute later.
  it("extends handoff timeouts on direct, local runtime, and remote runtime paths", () => {
    expect(ipcInvokeTimeoutMs(IPC.agentChatHandoff)).toBe(150_000);
    expect(ipcInvokeTimeoutMs(IPC.agentChatPrepareCrossMachineHandoff)).toBe(150_000);
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      id: "target-1",
      projectId: "project-1",
      request: { domain: "chat", action: "handoffSession", args: {} },
    }])).toBe(150_000);
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      id: "target-1",
      projectId: "project-1",
      request: { domain: "chat", action: "prepareCrossMachineHandoff", args: {} },
    }])).toBe(150_000);
    expect(ipcInvokeTimeoutMs(IPC.localRuntimeCallAction, [{
      request: { domain: "chat", action: "handoffSession", args: {} },
    }])).toBe(405_000);
  });

  // A caller that gives up before git does reports a failure while git is
  // still writing the tree, and the retry finds a half-made lane.
  it.each([
    ["lane", "create", IPC.lanesCreate],
    ["lane", "importBranch", IPC.lanesImportBranch],
    ["lane", "switchBranch", IPC.lanesSwitchBranch],
    ["git", "checkoutBranch", IPC.gitCheckoutBranch],
    ["lane", "unarchive", IPC.lanesUnarchive],
    ["lane", "archiveAndReclaim", IPC.lanesArchiveAndReclaim],
    ["lane", "delete", IPC.lanesDelete],
    ["pr", "createLaneFromPrBranch", IPC.prsCreateLaneFromPrBranch],
  ])("waits out git's own bounds for %s.%s on every route", (domain, action, channel) => {
    const daemonBudget = longRunningLocalRuntimeActionTimeoutMs(`${domain}.${action}`);
    expect(daemonBudget).toBe(LANE_GIT_WRITE_ACTION_TIMEOUT_MS);
    expect(daemonBudget).toBeGreaterThan(3 * GIT_REMOTE_FETCH_TIMEOUT_MS + 2 * GIT_TREE_WRITE_TIMEOUT_MS);
    const request = { domain, action, args: {} };
    const local = ipcInvokeTimeoutMs(IPC.localRuntimeCallAction, [{ request }]);
    expect(local).toBe(LOCAL_RUNTIME_IPC_PROJECT_SETUP_TIMEOUT_MS + daemonBudget! + LOCAL_RUNTIME_IPC_COMPLETION_HEADROOM_MS);
    expect(ipcInvokeTimeoutMs(channel)).toBe(local);
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{ id: "target-1", projectId: "project-1", request }])).toBe(local);
  });

  it("gives a long-running action with no IPC twin the same budget on a remote machine", () => {
    const request = { domain: "chat", action: "cancelLaunch", args: {} };
    const local = ipcInvokeTimeoutMs(IPC.localRuntimeCallAction, [{ request }]);
    expect(longRunningLocalRuntimeActionTimeoutMs("chat.cancelLaunch")).toBeGreaterThan(LANE_GIT_WRITE_ACTION_TIMEOUT_MS);
    expect(local).toBeGreaterThan(LANE_GIT_WRITE_ACTION_TIMEOUT_MS);
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{ id: "target-1", projectId: "project-1", request }])).toBe(local);
    // An action with no long budget keeps the short remote default.
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      id: "target-1",
      projectId: "project-1",
      request: { domain: "chat", action: "unknownWriteAction", args: {} },
    }])).toBe(30_000);
  });

  it("outlives the brain call it forwards when reconnecting this machine", () => {
    // On the 30s default the IPC layer and the brain's own 30s sync budget
    // expire together, and the renderer renders an opaque IPC timeout instead
    // of the brain's legible reason for a failed re-pair.
    const timeoutMs = ipcInvokeTimeoutMs(IPC.accountRepairMachinePairing);
    expect(timeoutMs).toBeGreaterThan(LOCAL_RUNTIME_SYNC_TIMEOUT_MS);
    expect(timeoutMs).toBe(ipcInvokeTimeoutMs(IPC.localRuntimeCallSync));
  });

  it("outlives the brain call it forwards when starting sync", () => {
    // On the 30s default the renderer rejected with the raw IPC timeout while
    // the brain was still starting sync, and the card showed it in red.
    const timeoutMs = ipcInvokeTimeoutMs(IPC.accountStartSyncHost);
    expect(timeoutMs).toBeGreaterThan(LOCAL_RUNTIME_SYNC_TIMEOUT_MS);
    expect(timeoutMs).toBe(ipcInvokeTimeoutMs(IPC.localRuntimeCallSync));
  });

  // The Usage page's Refresh runs the isolated ledger worker, whose own ceiling
  // is 600s. On the 30s default every budget in front of it expired first: the
  // renderer rejected with a raw IPC timeout and blanked the page while the
  // daemon kept scanning for another nine minutes.
  it("outlives the ledger worker on every path Refresh can take", () => {
    expect(USAGE_REFRESH_HISTORY_TIMEOUT_MS).toBeGreaterThan(LEDGER_WORKER_TIMEOUT_MS);
    // Direct IPC (no runtime bound).
    expect(ipcInvokeTimeoutMs(IPC.usageRefreshHistory)).toBe(USAGE_REFRESH_HISTORY_TIMEOUT_MS);
    // Runtime-backed (production): the daemon action budget, then the IPC
    // budget that must outlast it plus cold project setup.
    expect(longRunningLocalRuntimeActionTimeoutMs("usage.refreshHistory"))
      .toBe(USAGE_REFRESH_HISTORY_TIMEOUT_MS);
    expect(ipcInvokeTimeoutMs(IPC.localRuntimeCallAction, [{
      request: { domain: "usage", action: "refreshHistory", args: {} },
    }])).toBe(
      LOCAL_RUNTIME_IPC_PROJECT_SETUP_TIMEOUT_MS
      + USAGE_REFRESH_HISTORY_TIMEOUT_MS
      + LOCAL_RUNTIME_IPC_COMPLETION_HEADROOM_MS,
    );
    // Remote runtime: the same worker, so the same budget.
    expect(ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      id: "target-1",
      projectId: "project-1",
      request: { domain: "usage", action: "refreshHistory", args: {} },
    }])).toBe(USAGE_REFRESH_HISTORY_TIMEOUT_MS);
  });

  it("composes an unmapped named daemon override for local runtime actions", () => {
    expect(ipcInvokeTimeoutMs(IPC.localRuntimeCallAction, [{
      request: { domain: "chat", action: "suggestLaneNameFromPrompt", args: {} },
    }])).toBe(405_000);
  });

  // A project that is not runtime-backed calls the direct channel for the same
  // work, so it must wait at least as long as the daemon would. On the 30s
  // default these rejected while the work went on.
  it.each([
    [IPC.lanesUnarchive, "lane.unarchive"],
    [IPC.archiveRestore, "archive.restore"],
    [IPC.archiveDelete, "archive.delete"],
    [IPC.githubCreateIssue, "github.createIssue"],
    [IPC.agentChatSuggestLaneName, "chat.suggestLaneNameFromPrompt"],
    [IPC.agentChatGenerateAutoLaneIdentity, "chat.generateAutoLaneIdentity"],
    [IPC.appControlStopRecording, "app_control.stopRecording"],
    [IPC.builtInBrowserStopRecording, "built_in_browser.stopRecording"],
    [IPC.macDesktopStopRecording, "mac_desktop.stopRecording"],
    [IPC.iosSimulatorRecordStop, "ios_simulator.recordStop"],
    [IPC.iosSimulatorDeviceCleanup, "ios_simulator.deviceCleanup"],
  ] as const)("waits on direct channel %s at least as long as %s does in the daemon", (channel, actionKey) => {
    const daemonBudgetMs = longRunningLocalRuntimeActionTimeoutMs(actionKey);
    expect(daemonBudgetMs, "the action has a long daemon budget").toBeGreaterThan(LOCAL_RUNTIME_ACTION_TIMEOUT_MS);
    expect(ipcInvokeTimeoutMs(channel)).toBeGreaterThanOrEqual(daemonBudgetMs!);
  });

  it("gives a remote iOS device cleanup the same budget as a local one", () => {
    const remote = ipcInvokeTimeoutMs(IPC.remoteRuntimeCallAction, [{
      request: { domain: "ios_simulator", action: "deviceCleanup", args: {} },
    }]);
    expect(remote).toBe(ipcInvokeTimeoutMs(IPC.iosSimulatorDeviceCleanup));
    expect(remote).toBeGreaterThanOrEqual(longRunningLocalRuntimeActionTimeoutMs("ios_simulator.deviceCleanup")!);
  });

  // A browser command from an agent on another machine carries the same budget
  // the daemon waiting for its `done` reply uses. On the old 30s default the
  // desktop's own IPC timer cut a person's sign-in handoff off mid-way.
  it.each([
    ["a plain observe", { method: "observe", input: {} }, 60_000],
    ["a wait that asked for two minutes", { method: "wait", input: { timeoutMs: 120_000 } }, 135_000],
    ["a sign-in handoff with no timeout of its own", { method: "waitForHandoff", input: {} }, 30 * 60_000],
  ] as const)("gives %s the desktop's own remote-call budget", (_label, payload, expectedMs) => {
    expect(ipcInvokeTimeoutMs(IPC.builtInBrowserRunRemoteAgentCall, [payload])).toBe(expectedMs);
  });

  // These wait on a person at a native dialog, a large project copy, or a
  // download that can run for many minutes. The renderer must not report a
  // failure while the operation is still going.
  it.each([
    [IPC.transcriptionDownloadModel, 5 * 60_000],
    [IPC.aiEnsureToolsCache, 5 * 60_000],
    [IPC.updateCheckForUpdates, 5 * 60_000],
    [IPC.projectClone, 5 * 60_000],
    [IPC.adeCliInstallForUser, 5 * 60_000],
    [IPC.projectChooseDirectory, 5 * 60_000],
    [IPC.projectChooseIcon, 5 * 60_000],
    [IPC.passwordsChooseEnvFile, 5 * 60_000],
    [IPC.passwordsCall, 5 * 60_000],
    [IPC.machineResetChooseRescueDir, 5 * 60_000],
    [IPC.historyExportOperations, 5 * 60_000],
    [IPC.projectOpenRepo, 5 * 60_000],
    [IPC.machineResetStart, 5 * 60_000],
    [IPC.projectMoveCleanup, 24 * 60 * 60_000],
    // The move check measures the project before it can answer.
    [IPC.projectMovePreflight, DISK_USAGE_TIMEOUT_MS],
  ] as const)("keeps %s open for its full operation budget", (channel, minimumMs) => {
    const timeoutMs = ipcInvokeTimeoutMs(channel);
    expect(timeoutMs).toBeGreaterThanOrEqual(minimumMs);
    if (channel === IPC.projectMovePreflight) {
      // `du` itself is killed at this limit, so the renderer must wait longer
      // than the measurement can legally take.
      expect(timeoutMs).toBeGreaterThan(DISK_USAGE_TIMEOUT_MS);
    }
    if (channel === IPC.projectMoveCleanup) {
      expect(timeoutMs).toBe(ipcInvokeTimeoutMs(IPC.projectMoveStart));
      expect(timeoutMs).toBe(24 * 60 * 60_000);
    }
  });
});

describe("readRuntimeActionRequest", () => {
  it("reads the domain and action the renderer already sent", () => {
    expect(readRuntimeActionRequest([{
      rootPath: "/Users/alice/secret-project",
      request: { domain: " lane ", action: " create ", args: {} },
    }])).toEqual({ domain: "lane", action: "create" });
  });

  it("keeps a domain-only request, which is enough to attribute a failure", () => {
    expect(readRuntimeActionRequest([{ request: { domain: "lane" } }])).toEqual({ domain: "lane" });
    expect(readRuntimeActionRequest([{ request: { domain: "lane", action: "  " } }]))
      .toEqual({ domain: "lane" });
    expect(readRuntimeActionRequest([{ request: { domain: "lane", action: 7 } }]))
      .toEqual({ domain: "lane" });
  });

  it("returns null for anything malformed rather than guessing", () => {
    for (
      const args of [
        [],
        [null],
        ["not-an-object"],
        [[{ request: { domain: "lane" } }]],
        [{}],
        [{ request: null }],
        [{ request: [] }],
        [{ request: { action: "create" } }],
        [{ request: { domain: "   " } }],
        [{ request: { domain: 7 } }],
      ]
    ) {
      expect(readRuntimeActionRequest(args)).toBeNull();
    }
  });
});
