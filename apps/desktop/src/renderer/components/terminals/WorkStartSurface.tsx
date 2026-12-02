import { useCallback, useEffect, useMemo, useState, type ComponentProps } from "react";
import { isAdeCloudBinding } from "../../../shared/adeCloud/binding";
import { CircleNotch } from "@phosphor-icons/react";
import type {
  AgentChatSession,
  LaneLinearIssue,
  LaneSummary,
} from "../../../shared/types";
import type { WorkDraftKind } from "../../state/appStore";
import { selectLanesLoadError, useAppStore, useRootAppStore } from "../../state/appStore";
import { defaultLaneId } from "../../lib/laneSelection";
import { useActiveStartOn } from "../../state/repositoryScope";
import { AgentChatPane, type AgentChatSessionCreatedOptions } from "../chat/AgentChatPane";
import type { WorkPtyLaunchArgs, WorkPtyLaunchResult } from "./cliLaunch";
import type {
  ExternalSessionImportResult,
  ExternalSessionSource,
  ExternalSessionSummary,
} from "./importSessions/contract";
import { laneDisplayName } from "../../../shared/laneDisplayName";

type WorkStartSurfaceProps = {
  draftKind: WorkDraftKind;
  draftLaneId?: string | null;
  draftMachineId?: string | null;
  draftContextTargetId?: string | null;
  lanes: LaneSummary[];
  onOpenChatSession: (session: AgentChatSession, options?: AgentChatSessionCreatedOptions) => void | Promise<void>;
  onLaunchPtySession: (args: WorkPtyLaunchArgs) => Promise<WorkPtyLaunchResult>;
  /** Switch this draft to a chat, keeping its prompt (Pricing v3's CLI notice: "Open as a chat"). */
  onShowChatDraft?: () => void;
  onImportedSession?: (
    summary: ExternalSessionSummary,
    result: ExternalSessionImportResult,
    source?: ExternalSessionSource,
  ) => void;
  onOpenExistingImportedSession?: (
    ref: { kind: "chat" | "cli"; sessionId: string },
    source?: ExternalSessionSource,
  ) => void;
  onDraftLaneChange?: (laneId: string) => void;
  onDraftMachineChange?: (machineId: string | null) => void;
  initialLinearIssueContext?: LaneLinearIssue | null;
  initialLinearIssueContextSource?: "manual" | "lane_link";
  initialModelId?: string | null;
  onInitialLinearIssueContextConsumed?: () => void;
  suppressDraftLaunchNavigation?: boolean;
  /** The quick prompt pop-up: a chat this draft started is handed here instead of opening (`AgentChatPane`). */
  onDraftLaunched?: ComponentProps<typeof AgentChatPane>["onDraftLaunched"];
  /** The quick prompt pop-up: the box and its launch shelf only, chats only (no Shell). */
  popupDraftLayout?: boolean;
};

export function WorkStartSurface({
  draftKind,
  draftLaneId = null,
  draftMachineId = null,
  draftContextTargetId = null,
  lanes,
  onOpenChatSession,
  onLaunchPtySession,
  onShowChatDraft,
  onImportedSession,
  onOpenExistingImportedSession,
  onDraftLaneChange,
  onDraftMachineChange,
  initialLinearIssueContext = null,
  initialLinearIssueContextSource = "lane_link",
  initialModelId = null,
  onInitialLinearIssueContextConsumed,
  suppressDraftLaunchNavigation = false,
  onDraftLaunched,
  popupDraftLayout = false,
}: WorkStartSurfaceProps) {
  const globallySelectedLaneId = useAppStore((s) => s.selectedLaneId);
  const projectBinding = useAppStore((s) => s.projectBinding);
  const lanesLoading = useAppStore((s) => s.lanesLoading);
  const lanesLoadError = useAppStore(selectLanesLoadError);
  const selectLaneGlobal = useAppStore((s) => s.selectLane);
  const crossMachineLanesByMachineId = useRootAppStore(
    (state) => state.crossMachineLanesByMachineId,
  );
  const boundMachineId = projectBinding?.kind === "remote"
    ? projectBinding.targetId
    : "this-mac";
  // With no pick of its own, the draft runs where "Start on" says (as in the
  // chat pane), so its lane must be one of that machine's lanes.
  const { defaultChoice: startOnChoice } = useActiveStartOn();
  const startOnMachineId = startOnChoice?.kind === "copy" ? startOnChoice.copy.machineId : null;
  const runMachineId = draftMachineId ?? startOnMachineId;
  const laneForMachine = useCallback((machineId: string | null, laneId: string) => {
    const resolvedMachineId = machineId ?? boundMachineId;
    if (resolvedMachineId === boundMachineId) {
      return lanes.find((lane) => lane.id === laneId) ?? null;
    }
    return crossMachineLanesByMachineId[resolvedMachineId]?.lanes.find(
      (lane) => lane.id === laneId,
    ) ?? null;
  }, [boundMachineId, crossMachineLanesByMachineId, lanes]);
  const isKnownLaneId = useCallback(
    (laneId: string | null | undefined): laneId is string =>
      typeof laneId === "string" && Boolean(laneForMachine(runMachineId, laneId)),
    [runMachineId, laneForMachine],
  );
  // A tab on ADE Cloud has no lanes of its own: its draft starts a new
  // ADE Cloud lane (or picks one), so it never needs one from `lanes`.
  const foreignDraft = Boolean(runMachineId && runMachineId !== boundMachineId) || isAdeCloudBinding(projectBinding);
  const fallbackLaneId = defaultLaneId(lanes) ?? "";
  const [selectedLaneId, setSelectedLaneId] = useState<string>(() => {
    if (draftLaneId && (foreignDraft || isKnownLaneId(draftLaneId))) {
      return draftLaneId;
    }
    if (isKnownLaneId(globallySelectedLaneId)) {
      return globallySelectedLaneId;
    }
    return fallbackLaneId;
  });
  const [launchBusy, setLaunchBusy] = useState(false);
  // Resolve during render as well as in the effect: a project switch must
  // never give the composer one render with the previous project's lane.
  const launchLaneId = !foreignDraft && !isKnownLaneId(selectedLaneId)
    ? fallbackLaneId
    : selectedLaneId;
  const selectedLane = useMemo(
    () => laneForMachine(runMachineId, launchLaneId)
      ?? (launchLaneId ? null : lanes[0])
      ?? null,
    [runMachineId, laneForMachine, lanes, launchLaneId],
  );

  const setLaneAndSync = useCallback((laneId: string) => {
    setSelectedLaneId(laneId);
    onDraftLaneChange?.(laneId);
    if (!runMachineId || runMachineId === boundMachineId) {
      selectLaneGlobal(laneId);
    }
  }, [boundMachineId, runMachineId, onDraftLaneChange, selectLaneGlobal]);

  // `lanes` is this tab's machine only. A draft lane on another machine does
  // not depend on it, so an empty local list neither clears nor hides it.
  useEffect(() => {
    if (!lanes.length && !foreignDraft) {
      setSelectedLaneId("");
      return;
    }
    if (draftLaneId && (foreignDraft || isKnownLaneId(draftLaneId)) && draftLaneId !== selectedLaneId) {
      setSelectedLaneId(draftLaneId);
      if (!foreignDraft) selectLaneGlobal(draftLaneId);
      return;
    }
    if ((!selectedLaneId || (!foreignDraft && !isKnownLaneId(selectedLaneId))) && lanes.length) {
      // `lanes` is non-empty here, so the render-scope fallback is a real lane id.
      const nextLaneId =
        draftLaneId && isKnownLaneId(draftLaneId)
          ? draftLaneId
          : globallySelectedLaneId && isKnownLaneId(globallySelectedLaneId)
            ? globallySelectedLaneId
            : fallbackLaneId;
      setSelectedLaneId(nextLaneId);
      onDraftLaneChange?.(nextLaneId);
      if (!runMachineId || runMachineId === boundMachineId) {
        selectLaneGlobal(nextLaneId);
      }
    }
  }, [
    draftLaneId,
    runMachineId,
    boundMachineId,
    fallbackLaneId,
    foreignDraft,
    globallySelectedLaneId,
    isKnownLaneId,
    lanes,
    onDraftLaneChange,
    selectedLaneId,
    selectLaneGlobal,
  ]);

  const launchShell = async (
    laneId: string,
    pin?: Parameters<typeof onLaunchPtySession>[0]["pin"],
  ) => {
    if (!laneId || launchBusy) return;
    setLaunchBusy(true);
    try {
      await onLaunchPtySession({
        laneId,
        profile: "shell",
        title: "Shell",
        ...(pin ? { pin } : {}),
      });
    } finally {
      setLaunchBusy(false);
    }
  };

  if (!lanes.length && !foreignDraft) {
    return (
      <div className="flex h-full items-center justify-center px-6">
        <div className="ade-liquid-glass ade-liquid-glass-menu rounded-lg p-5 text-center">
          {lanesLoading ? (
            <CircleNotch size={18} className="mx-auto mb-2 animate-spin text-muted-fg" />
          ) : null}
          <div className="text-[12px] font-medium text-fg">
            {lanesLoading ? "Loading lanes" : lanesLoadError ? "Couldn't load lanes" : "No lanes available"}
          </div>
          <div className="mt-1.5 text-[11px] text-muted-fg">
            {lanesLoading
              ? "Reading lane state for this project."
              : lanesLoadError ?? "Create or reopen a lane before starting work."}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex w-full min-h-0 flex-1 flex-col overflow-hidden">
        <AgentChatPane
          laneId={launchLaneId}
          laneLabel={selectedLane ? laneDisplayName(selectedLane) : launchLaneId}
          hideSessionTabs
          hideLaneToolDrawers
          forceDraftMode
          draftContextTargetId={draftContextTargetId}
          embeddedWorkLayout
          suppressDraftLaunchNavigation={suppressDraftLaunchNavigation}
          onDraftLaunched={onDraftLaunched}
          popupDraftLayout={popupDraftLayout}
          workDraftKind={draftKind}
          initialLinearIssueContext={initialLinearIssueContext}
          initialLinearIssueContextSource={initialLinearIssueContextSource}
          initialModelId={initialModelId}
          onInitialLinearIssueContextConsumed={onInitialLinearIssueContextConsumed}
          onSessionCreated={onOpenChatSession}
          onLaunchCliSession={onLaunchPtySession}
          onShowChatDraft={onShowChatDraft}
          onImportedSession={onImportedSession}
          onOpenExistingImportedSession={onOpenExistingImportedSession}
          onOpenShellSession={popupDraftLayout ? undefined : launchShell}
          availableLanes={lanes}
          onLaneChange={setLaneAndSync}
          initialDraftMachineId={draftMachineId}
          onDraftMachineChange={onDraftMachineChange}
        />
      </div>
    </div>
  );
}
