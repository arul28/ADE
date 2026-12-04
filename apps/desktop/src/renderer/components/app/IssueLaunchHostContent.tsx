import React, { useCallback, useEffect, useRef, useState } from "react";
import type { OpenProjectBinding } from "../../../shared/types";
import {
  BatchLaunchAgentReadinessTracker,
  defaultIssueKickoffPrompt,
  defaultKickoffIntro,
  isBatchLaunchInFlight,
  issueAdeCloudLaunchArgs,
  launchIssueIdentity,
  runBatchLaunch,
  type BatchLaunchItemState,
  type BatchLaunchIssueConfig,
} from "../../lib/linearBatchLaunch";
import { ensureHarnessPresetOnBrain } from "../../lib/harnessPresetAccountSync";
import { announceWorkChatSessionCreated } from "../../lib/chatSessionEvents";
import { copyLaunchPromptToClipboard } from "../../lib/launchPromptClipboard";
import { clearCreatingIssue, rememberCreatingIssues, rememberLaunchedLanes } from "../../lib/launchedLanesHighlight";
import {
  clearPendingIssueLaunchRequest,
  notifyIssueLaunchCancelled,
  notifyIssueLaunchRequestClosed,
  publishIssueLaunchProgress,
  subscribeIssueLaunchRequests,
  takePendingIssueLaunchRequest,
  type IssueLaunchProgress,
  type IssueLaunchRequest,
} from "../../lib/issueLaunchRequests";
import { requestCrossMachineLanesForMachine } from "../../state/crossMachineLanes";
import { useActiveProjectRoot, useAppStore, workViewStoreForProject } from "../../state/appStore";
import { useTabCopyPin } from "../../state/repositoryScope";
import { settingsRouteFor } from "../settings/settingsManifest";
import { BatchLaunchModal, type BatchLaunchMachine, type BatchLaunchSubmit } from "./BatchLaunchModal";
import { BatchLaunchStatusToast } from "./BatchLaunchStatusToast";
import { startAdeCloudLaunch } from "../chat/launch/adeCloudLaunch";
import { getNewLaneDefaultsCached } from "../../lib/newLaneDefaultsCache";
import { extractCustomBranchVars } from "../../../shared/laneBranchName";
import { BRAND } from "../../../shared/brand";

type PendingIssueLaunchRequest = IssueLaunchRequest & { nonce: string };

function issueLaunchProgress(states: Map<string, BatchLaunchItemState>): IssueLaunchProgress | null {
  if (states.size === 0) return null;
  const rows = [...states.values()];
  return {
    total: rows.length,
    completed: rows.filter((row) => row.status === "done").length,
    failed: rows.filter((row) => row.status === "failed" || row.status === "agent-error").length,
    running: rows.some((row) => isBatchLaunchInFlight(row.status)),
  };
}

/** App-wide owner for issue launch configuration, execution, and status. */
export function IssueLaunchHostContent({ initialRequest }: { initialRequest?: PendingIssueLaunchRequest | null }) {
  const projectRoot = useActiveProjectRoot();
  const project = useAppStore((state) => state.project);
  const lanes = useAppStore((state) => state.lanes);
  const refreshLanes = useAppStore((state) => state.refreshLanes);
  const selectLane = useAppStore((state) => state.selectLane);
  const launchPromptClipboardEnabled = useAppStore((state) => state.promptClipboardCopyEnabled);
  const projectBinding = useAppStore((state) => state.projectBinding);
  const [request, setRequest] = useState<PendingIssueLaunchRequest | null>(
    () => takePendingIssueLaunchRequest() ?? initialRequest ?? null,
  );
  const [states, setStates] = useState<Map<string, BatchLaunchItemState>>(new Map());
  // A batch with no machine pin goes to the tab's copy. Readiness events come
  // from the machine the last batch went to.
  const tabCopyPin = useTabCopyPin();
  const tabCopyPinRef = useRef(tabCopyPin);
  tabCopyPinRef.current = tabCopyPin;
  const [batchEventPin, setBatchEventPin] = useState<OpenProjectBinding | null>(null);
  const readinessPin = batchEventPin ?? tabCopyPin;
  const readinessPinRef = useRef(readinessPin);
  readinessPinRef.current = readinessPin;
  const statesRef = useRef(states);
  const batchAgentReadinessRef = useRef(new BatchLaunchAgentReadinessTracker());
  const batchConfigByIssueRef = useRef<Map<string, BatchLaunchIssueConfig>>(new Map());
  const batchMachineByIssueRef = useRef<Map<string, BatchLaunchMachine>>(new Map());
  const batchMachineByLaneIdRef = useRef<Map<string, BatchLaunchMachine>>(new Map());

  const updateStates = useCallback((update: (current: Map<string, BatchLaunchItemState>) => Map<string, BatchLaunchItemState>) => {
    const next = update(statesRef.current);
    statesRef.current = next;
    setStates(next);
    publishIssueLaunchProgress(issueLaunchProgress(next));
  }, []);

  useEffect(() => {
    const pending = takePendingIssueLaunchRequest();
    if (pending) {
      setRequest((prev) => {
        if (prev && prev.nonce !== pending.nonce) {
          notifyIssueLaunchRequestClosed(prev.nonce);
        }
        return pending;
      });
    }
    return subscribeIssueLaunchRequests((next) => {
      clearPendingIssueLaunchRequest();
      setRequest((prev) => {
        if (prev && prev.nonce !== next.nonce) {
          notifyIssueLaunchRequestClosed(prev.nonce);
        }
        return next;
      });
      updateStates(() => new Map());
      batchConfigByIssueRef.current.clear();
      batchMachineByIssueRef.current.clear();
      batchMachineByLaneIdRef.current.clear();
    });
  }, [updateStates]);

  useEffect(() => {
    const eventPin = readinessPinRef.current;
    if (!eventPin) return undefined;
    return window.ade.agentChat.onEvent((envelope) => {
    const transition = batchAgentReadinessRef.current.observe(envelope);
    if (!transition) return;
    updateStates((current) => {
      const state = current.get(transition.issueId);
      if (!state || (state.status !== "initializing-agent" && state.status !== "done")) return current;
      if (state.status === "done" && transition.outcome.status === "done") return current;
      const next = new Map(current);
      next.set(transition.issueId, { ...state, ...transition.outcome });
      return next;
    });
    }, eventPin);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [updateStates, readinessPin?.key]);

  const launchBatch = useCallback(async (entries: BatchLaunchSubmit[], machine: BatchLaunchMachine) => {
    if (!entries.length) return;
    // ADE Cloud: one launch per issue, each on a new computer. Their cards
    // show in the launches slide-out (progress, retry, cancel), not here.
    if (machine.adeCloud) {
      const cloud = machine.adeCloud;
      if (!projectBinding) throw new Error(`Open a project to start lanes on ${BRAND.CLOUD_NAME}.`);
      // New-lane defaults follow the account per repository, so the tab's copy
      // reads the same pattern the new computers use. Unread: send the issue's branch.
      const defaults = await getNewLaneDefaultsCached({ projectRoot, pin: tabCopyPinRef.current });
      const patternNamesBranch = extractCustomBranchVars(defaults?.defaults.branchPattern).length > 0;
      for (const entry of entries) {
        const args = issueAdeCloudLaunchArgs(
          entry,
          { launchId: crypto.randomUUID(), laneId: crypto.randomUUID() },
          { patternNamesBranch },
        );
        void startAdeCloudLaunch({ args, sizeId: cloud.sizeId, ...(cloud.os === "mac" ? { os: "mac" as const } : {}), originUrl: cloud.originUrl, binding: projectBinding });
      }
      return;
    }
    // `machine.pin` null means the tab's machine (the machine choice's rule).
    const pin = machine.pin;
    const callPin = pin ?? tabCopyPinRef.current;
    if (!callPin) throw new Error("No computer with this project is online.");
    setBatchEventPin(callPin);
    for (const { issue } of entries) batchMachineByIssueRef.current.set(launchIssueIdentity(issue), machine);
    batchAgentReadinessRef.current.beginBatch();
    if (launchPromptClipboardEnabled) {
      const lastLaunchEntry = [...entries].reverse().find(({ config }) => !config.laneOnly);
      const lastPrompt = lastLaunchEntry
        ? lastLaunchEntry.config.kickoffPrompt.trim()
          || (lastLaunchEntry.config.sessionType === "cli" && lastLaunchEntry.issue.tracker === "linear"
            ? defaultKickoffIntro()
            : defaultIssueKickoffPrompt(lastLaunchEntry.issue))
        : "";
      void copyLaunchPromptToClipboard(lastPrompt);
    }
    const creatingPlaceholders = entries
      .filter(({ config }) => !config.existingLaneId)
      .map(({ issue }) => ({ issueId: launchIssueIdentity(issue), tracker: issue.tracker, name: issue.laneName }));
    if (creatingPlaceholders.length) rememberCreatingIssues({ issues: creatingPlaceholders });

    updateStates(() => {
      const next = new Map<string, BatchLaunchItemState>();
      for (const { issue, config } of entries) {
        const issueId = launchIssueIdentity(issue);
        next.set(issueId, { issue, status: "pending", laneId: null, sessionId: null, error: null });
        batchConfigByIssueRef.current.set(issueId, config);
      }
      return next;
    });

    const result = await runBatchLaunch(entries, {
      createLane: (args) => window.ade.lanes.create(args, callPin),
      launch: async (args) => {
        const launchArgs: Parameters<typeof window.ade.agentChat.launch>[0] = {
          laneId: args.laneId,
          provider: args.provider,
          model: args.model,
          modelId: args.modelId,
          reasoningEffort: args.reasoningEffort,
          ...(args.fastMode !== undefined ? { fastMode: args.fastMode } : {}),
          ...(args.permissionMode != null ? { permissionMode: args.permissionMode } : {}),
          ...(args.interactionMode !== undefined ? { interactionMode: args.interactionMode } : {}),
          ...(args.claudePermissionMode !== undefined ? { claudePermissionMode: args.claudePermissionMode } : {}),
          ...(args.codexApprovalPolicy !== undefined ? { codexApprovalPolicy: args.codexApprovalPolicy } : {}),
          ...(args.codexSandbox !== undefined ? { codexSandbox: args.codexSandbox } : {}),
          ...(args.codexConfigSource !== undefined ? { codexConfigSource: args.codexConfigSource } : {}),
          ...(args.opencodePermissionMode !== undefined ? { opencodePermissionMode: args.opencodePermissionMode } : {}),
          ...(args.droidPermissionMode !== undefined ? { droidPermissionMode: args.droidPermissionMode } : {}),
          ...(args.cursorModeId !== undefined ? { cursorModeId: args.cursorModeId } : {}),
          ...(args.cursorConfigValues !== undefined ? { cursorConfigValues: args.cursorConfigValues } : {}),
          kickoffText: args.kickoffText,
          contextAttachments: args.contextAttachments,
          ...(args.presetId ? { presetId: args.presetId } : {}),
        };
        await ensureHarnessPresetOnBrain(args.presetId, { targetsAnotherMachine: callPin.kind === "remote" });
        const session = await window.ade.agentChat.launch(launchArgs, callPin);
        if (projectRoot && !pin) announceWorkChatSessionCreated(projectRoot, session);
        return session;
      },
      launchCli: async (args) => {
        await ensureHarnessPresetOnBrain(args.presetId, { targetsAnotherMachine: callPin.kind === "remote" });
        const cliArgs: Parameters<typeof window.ade.agentChat.launchCli>[0] = {
          laneId: args.laneId,
          provider: args.provider,
          model: args.model,
          reasoningEffort: args.reasoningEffort,
          ...(args.fastMode !== undefined ? { fastMode: args.fastMode } : {}),
          ...(args.permissionMode != null ? { permissionMode: args.permissionMode } : {}),
          ...(args.droidPermissionMode ? { droidPermissionMode: args.droidPermissionMode } : {}),
          ...(args.devinPermissionMode ? { devinPermissionMode: args.devinPermissionMode } : {}),
          kickoffPrompt: args.kickoffPrompt,
          ...(args.linearIssues ? { linearIssues: args.linearIssues } : {}),
          ...(args.presetId ? { presetId: args.presetId } : {}),
        };
        return window.ade.agentChat.launchCli(cliArgs, callPin);
      },
      deleteLane: (args) => window.ade.lanes.delete(args, callPin).then(() => undefined),
    }, {
      onItem: (issueId, patch) => {
        if (patch.laneId) {
          clearCreatingIssue(issueId);
          batchMachineByLaneIdRef.current.set(patch.laneId, machine);
        }
        const earlyOutcome = patch.sessionId ? batchAgentReadinessRef.current.registerSession(issueId, patch.sessionId) : null;
        updateStates((current) => {
          const prev = current.get(issueId);
          if (!prev) return current;
          const next = new Map(current);
          next.set(issueId, { ...prev, ...patch, ...(patch.status === "initializing-agent" && earlyOutcome ? earlyOutcome : {}) });
          return next;
        });
      },
    }).finally(() => batchAgentReadinessRef.current.finishRegistration());

    for (const issueId of result.failedIssueIds) clearCreatingIssue(issueId);
    if (pin) requestCrossMachineLanesForMachine(machine.machineId);
    else {
      // This host sits in AppShell, above the project's AppStoreProvider, so
      // its own store is the root one. Refresh the project surface's store
      // too, or the Lanes page keeps its old list until the next reload.
      const projectStore = workViewStoreForProject(projectRoot);
      await Promise.all([
        refreshLanes({ includeStatus: false }),
        projectStore.getState().refreshLanes === refreshLanes
          ? Promise.resolve()
          : projectStore.getState().refreshLanes({ includeStatus: false }),
      ]).catch(() => undefined);
    }
    if (!pin && (result.createdLaneIds.length || result.createdSessionIds.length)) {
      rememberLaunchedLanes({ laneIds: result.createdLaneIds, sessionIds: result.createdSessionIds });
    }
  }, [launchPromptClipboardEnabled, projectBinding, projectRoot, refreshLanes, updateStates]);

  const handleLaunch = useCallback((entries: BatchLaunchSubmit[], machine: BatchLaunchMachine) => {
    if (request) notifyIssueLaunchRequestClosed(request.nonce);
    setRequest(null);
    window.location.hash = "#/lanes?drawer=stack";
    void launchBatch(entries, machine).catch((error: unknown) => {
      console.error("[Issue launch] Batch launch failed:", error);
    });
  }, [launchBatch, request]);

  const handleOpenChange = useCallback((open: boolean) => {
    if (open) return;
    if (request) {
      notifyIssueLaunchRequestClosed(request.nonce);
      if (request.returnToLinearPane) notifyIssueLaunchCancelled(request.nonce);
    }
    setRequest(null);
  }, [request]);

  const handleRetryFailed = useCallback(() => {
    const failed = [...statesRef.current.values()].filter((state) => state.status === "failed");
    if (!failed.length) return;
    const machineIds = new Set(failed.map((state) => batchMachineByIssueRef.current.get(launchIssueIdentity(state.issue))?.machineId ?? ""));
    if (machineIds.has("") || machineIds.size !== 1) return;
    const machine = batchMachineByIssueRef.current.get(launchIssueIdentity(failed[0]!.issue))!;
    const entries = failed.map((state) => ({
      issue: state.issue,
      config: batchConfigByIssueRef.current.get(launchIssueIdentity(state.issue)) ?? {
        modelId: "",
        reasoningEffort: null,
        fastMode: false,
        kickoffPrompt: "",
        branchOverride: "",
      },
    }));
    void launchBatch(entries, machine).catch((error: unknown) => {
      console.error("[Issue launch] Batch retry failed:", error);
    });
  }, [launchBatch]);

  const dismissStatus = useCallback(() => updateStates(() => new Map()), [updateStates]);
  const openLane = useCallback((laneId: string) => {
    const machine = batchMachineByLaneIdRef.current.get(laneId);
    if (machine?.pin) {
      window.location.hash = `#/lanes?laneId=${encodeURIComponent(laneId)}&machineId=${encodeURIComponent(machine.machineId)}&focus=single`;
      return;
    }
    selectLane(laneId);
    workViewStoreForProject(projectRoot).getState().selectLane(laneId);
    window.location.hash = `#/lanes?laneId=${encodeURIComponent(laneId)}&focus=single`;
  }, [projectRoot, selectLane]);

  return (
    <>
      <BatchLaunchModal
        onOpenHarnessSettings={request?.onOpenHarnessSettings ?? (() => { window.location.hash = `#${settingsRouteFor("agents.harnesses")}`; })}
        open={request !== null}
        projectRoot={project?.rootPath}
        issues={request?.issues ?? []}
        lanes={lanes}
        laneOnly={request?.laneOnly}
        onOpenChange={handleOpenChange}
        onLaunch={handleLaunch}
      />
      <BatchLaunchStatusToast
        states={states}
        onRetryFailed={handleRetryFailed}
        onDismiss={dismissStatus}
        onOpenLane={openLane}
      />
    </>
  );
}
