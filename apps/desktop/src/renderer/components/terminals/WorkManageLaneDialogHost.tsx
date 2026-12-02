import { memo, useCallback, useEffect, useMemo, useState } from "react";

import type {
  DeleteLaneArgs,
  LaneSummary,
  OpenProjectBinding,
} from "../../../shared/types";
import { stripElectronErrorWrapper } from "../../../shared/codedError";
import { machineIdForBinding } from "../../../shared/machineIdentity";
import { createPendingLaneDeleteProgress } from "../../lib/laneDeleteProgress";
import { useAppStore } from "../../state/appStore";
import {
  confirmForeignLaneDeleted,
  requestCrossMachineLanesForMachine,
  waitForForeignLaneToLeave,
} from "../../state/crossMachineLanes";
import { isRemoteConnectStoppedError, isRemoteMachineAwayError, isRemoteOutcomeUnknownError } from "../../../shared/runtimeErrors";
import { foreignLaneKey } from "../../state/laneMachineRouting";
import { showToast } from "../app/toast/toastStore";
import {
  EMPTY_LANE_DELETE_SELECTION,
  ManageLaneDialog,
  type LaneActionError,
  type LaneDeleteSelection,
} from "../lanes/ManageLaneDialog";
import { extractError } from "../../lib/format";
import { unionSlotIdForBinding, usePinTargetsTab } from "../../state/crossMachineLanes";
import { useTabCopyPin } from "../../state/repositoryScope";
import { useCloudLaneDelete } from "../cloudLane/deleteCloudLane";
import { requireChatPin, withChatPin } from "../chat/chatMachinePin";
import type { CloudLaneDeleteOptions } from "../../../shared/cloudLaneLife";

/**
 * How long a deleted lane on another machine keeps its deleting state while that
 * machine is re-read. The lane normally leaves the list within about a second;
 * this bound keeps a stalled or failed re-read from holding the state forever.
 */
const FOREIGN_LANE_DELETE_SETTLE_MS = 15_000;

export type WorkManageLaneDialogHostProps = {
  laneId: string | null;
  lane?: LaneSummary;
  runtimePin?: OpenProjectBinding;
  onClose: () => void;
};

export const WorkManageLaneDialogHost = memo(function WorkManageLaneDialogHost({
  laneId,
  lane: pinnedLane,
  runtimePin: lanePinProp,
  onClose,
}: WorkManageLaneDialogHostProps) {
  // No pin means the lane comes from the store's list, which is the tab's copy,
  // so its calls go to that copy. An offline copy leaves no pin and the calls refuse.
  const tabCopyPin = useTabCopyPin();
  const runtimePin = lanePinProp ?? tabCopyPin ?? undefined;
  const lanes = useAppStore((state) => state.lanes);
  const laneSnapshots = useAppStore((state) => state.laneSnapshots);
  const refreshLanes = useAppStore((state) => state.refreshLanes);
  const setDeleteProgressByLaneId = useAppStore((state) => state.setLaneDeleteProgressByLaneId);
  const [pinnedLanes, setPinnedLanes] = useState<LaneSummary[]>(() => pinnedLane ? [pinnedLane] : []);
  const [pinnedLanesLoaded, setPinnedLanesLoaded] = useState(false);
  // The lane's own list is read only for another machine; the tab's copy uses the store.
  const runsOnTab = usePinTargetsTab(runtimePin);
  const foreignPin = runsOnTab ? undefined : runtimePin;
  const allLanes = foreignPin ? pinnedLanes : lanes;
  const lane = allLanes.find((candidate) => candidate.id === laneId)
    ?? (foreignPin && !pinnedLanesLoaded && pinnedLane?.id === laneId ? pinnedLane : null);
  const chatSessionCount = !foreignPin && laneId
    ? laneSnapshots.find((snapshot) => snapshot.lane.id === laneId)?.runtime.sessionCount
    : undefined;

  const [deleteSelection, setDeleteSelection] = useState<LaneDeleteSelection>(EMPTY_LANE_DELETE_SELECTION);
  const [deleteForce, setDeleteForce] = useState(false);
  const [laneActionBusy, setLaneActionBusy] = useState(false);
  const [laneActionStatus, setLaneActionStatus] = useState<string | null>(null);
  const [laneActionError, setLaneActionError] = useState<LaneActionError | null>(null);
  const [laneActionKind, setLaneActionKind] = useState<"delete" | "archive" | null>(null);

  const refreshManagedLanes = useCallback(async (options?: { includeStatus?: boolean }) => {
    if (!foreignPin) {
      await refreshLanes(options);
      return;
    }
    const next = await window.ade.lanes.list(
      { includeStatus: options?.includeStatus ?? true },
      foreignPin,
    );
    setPinnedLanes(next);
    setPinnedLanesLoaded(true);
  }, [refreshLanes, foreignPin]);

  useEffect(() => {
    if (!foreignPin) {
      setPinnedLanes([]);
      setPinnedLanesLoaded(false);
      return;
    }
    setPinnedLanes(pinnedLane ? [pinnedLane] : []);
    setPinnedLanesLoaded(false);
    void refreshManagedLanes({ includeStatus: true }).catch((error) => {
      // A fresh copy of a lane the dialog already shows. An asleep or away
      // machine (a DAEX Cloud computer at rest) is no failure: the dialog keeps
      // the lane it opened with, and its account-level actions (a cloud delete)
      // never needed that machine. A link that waits on the person (sign in,
      // pair again) still shows: waiting will not bring it back.
      if (isRemoteMachineAwayError(error) && !isRemoteConnectStoppedError(error)) return;
      setLaneActionError({ message: extractError(error), kind: "failure" });
    });
  }, [pinnedLane, refreshManagedLanes, foreignPin]);

  useEffect(() => {
    if (laneId && !lane && (!foreignPin || pinnedLanesLoaded)) onClose();
  }, [lane, laneId, onClose, pinnedLanesLoaded, foreignPin]);

  useEffect(() => {
    if (!laneId) {
      setDeleteSelection(EMPTY_LANE_DELETE_SELECTION);
      setDeleteForce(false);
      setLaneActionBusy(false);
      setLaneActionStatus(null);
      setLaneActionError(null);
      setLaneActionKind(null);
    }
  }, [laneId]);

  const runLaneAction = useCallback(async (
    fn: () => Promise<void>,
    status: string,
  ): Promise<boolean> => {
    setLaneActionBusy(true);
    setLaneActionKind("archive");
    setLaneActionStatus(status);
    setLaneActionError(null);
    try {
      await fn();
      await refreshManagedLanes({ includeStatus: false });
      onClose();
      return true;
    } catch (error) {
      setLaneActionError({ message: extractError(error), kind: "failure" });
      return false;
    } finally {
      setLaneActionBusy(false);
      setLaneActionStatus(null);
      setLaneActionKind(null);
    }
  }, [onClose, refreshManagedLanes]);

  const handleArchive = useCallback(async (): Promise<boolean> => {
    if (!lane || lane.laneType === "primary") return false;
    return await runLaneAction(async () => {
      await window.ade.lanes.archive({ laneId: lane.id }, requireChatPin(runtimePin));
    }, "Archiving lane…");
  }, [lane, runLaneAction, runtimePin]);

  // A lane on its own ADE Cloud computer gets the cloud delete.
  const cloud = useCloudLaneDelete();
  const handleDelete = useCallback((options?: CloudLaneDeleteOptions) => {
    if (!lane || lane.laneType === "primary") return;
    // An ADE Cloud lane goes with its computer: one account-level delete, warned only when work isn't on GitHub.
    if (cloud.deleteIfCloudLane({
      pin: runtimePin,
      laneId: lane.id,
      laneName: lane.name,
      machineId: foreignPin ? machineIdForBinding(foreignPin) : null,
      keepChats: options?.keepChats,
    })) {
      setDeleteSelection(EMPTY_LANE_DELETE_SELECTION);
      onClose();
      return;
    }

    // A local lane deletes only what was picked.
    if (!deleteSelection.worktree && !deleteSelection.localBranch && !deleteSelection.remoteBranch) return;
    const args: DeleteLaneArgs = {
      laneId: lane.id,
      force: deleteForce,
      deleteBranch: deleteSelection.localBranch,
      ...(deleteSelection.remoteBranch
        ? { deleteRemoteBranch: true, remoteName: "origin" }
        : {}),
    };
    // A lane on another machine is keyed the way the Work sidebar names it, so its
    // card and open chat find the entry. A bare id would belong to this machine's lane.
    const machineId = foreignPin ? unionSlotIdForBinding(foreignPin) : null;
    const progressKey = machineId ? foreignLaneKey(machineId, lane.id) : lane.id;
    const pending = createPendingLaneDeleteProgress(progressKey);
    setDeleteProgressByLaneId((current) => ({ ...current, [progressKey]: pending }));
    setDeleteSelection(EMPTY_LANE_DELETE_SELECTION);
    onClose();

    const clearPending = () => {
      setDeleteProgressByLaneId((current) => {
        if (current[progressKey]?.startedAt !== pending.startedAt) return current;
        const next = { ...current };
        delete next[progressKey];
        return next;
      });
    };
    const deletion = withChatPin(runtimePin, (chatPin) => window.ade.lanes.delete(args, chatPin));
    void deletion.then(
      () => {
        // A local delete ends on `lanes.delete.event`, which useWorkLaneDeleteProgress
        // reads and clears once its own refresh settles. Another machine has no such
        // feed on this tab, so its entry stays until a re-read of that machine no
        // longer lists the lane, or until the bound runs out.
        if (!machineId) return;
        requestCrossMachineLanesForMachine(machineId);
        return waitForForeignLaneToLeave(machineId, lane.id, FOREIGN_LANE_DELETE_SETTLE_MS)
          .then(clearPending);
      },
      async (error: unknown) => {
        // The answer was lost, not the delete: keep the row "deleting" while
        // that machine is checked, and a lane that left was deleted after all.
        if (machineId && isRemoteOutcomeUnknownError(error) && await confirmForeignLaneDeleted(machineId, lane.id)) {
          clearPending();
          return;
        }
        clearPending();
        showToast({
          title: `Could not delete ${lane.name}`,
          message: stripElectronErrorWrapper(extractError(error)),
          tone: "error",
          durationMs: 0,
        });
        // Re-read the machine so the sidebar shows what a failed delete left behind.
        if (machineId) requestCrossMachineLanesForMachine(machineId);
      },
    );
  }, [cloud, deleteForce, deleteSelection, foreignPin, lane, onClose, runtimePin, setDeleteProgressByLaneId]);

  // A lane on its own ADE Cloud computer gets the cloud delete: nothing to pick, no Force gate.
  const cloudLaneIds = useMemo(
    () => (lane && cloud.isCloudLane(runtimePin, lane.id) ? new Set([lane.id]) : null),
    [cloud, lane, runtimePin],
  );

  if (!laneId || !lane) return null;

  return (
    <ManageLaneDialog
      open
      onOpenChange={(open) => { if (!open) onClose(); }}
      managedLane={lane}
      allLanes={allLanes}
      runtimePin={runtimePin}
      cloudLaneIds={cloudLaneIds}
      deleteSelection={deleteSelection}
      setDeleteSelection={setDeleteSelection}
      deleteForce={deleteForce}
      setDeleteForce={setDeleteForce}
      chatSessionCount={chatSessionCount}
      laneActionBusy={laneActionBusy}
      laneActionStatus={laneActionStatus}
      laneActionError={laneActionError}
      laneActionKind={laneActionKind}
      onArchive={handleArchive}
      onDelete={handleDelete}
      onAppearanceChanged={() => refreshManagedLanes({ includeStatus: false })}
    />
  );
});
