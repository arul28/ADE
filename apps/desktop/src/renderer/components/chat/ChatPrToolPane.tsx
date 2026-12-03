import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowBendUpRight, Check, X } from "@phosphor-icons/react";
import type { OpenProjectBinding, PrSummary } from "../../../shared/types";
import { laneDisplayName } from "../../../shared/laneDisplayName";
import { navigateToAppTarget } from "../../lib/openExternal";
import { useMachineLabelForBinding } from "../../state/adeCloudLaneIndex";
import { useLanesForPin, usePinTargetsTab, useSessionsForPin } from "../../state/crossMachineLanes";
import { Chip } from "../ui/Chip";
import { cn } from "../ui/cn";
import { WORK_TOOL_CHROME_BUTTON, WORK_TOOL_CHROME_CHIP, WORK_TOOL_CHROME_ROW } from "../terminals/workToolChrome";
import { ChatPrPane } from "./ChatPrPane";
import { chatMachineId } from "./chatDeeplinks";
import { openPrInChatToolsPane, subscribeChatPrSelections } from "./chatPrPaneRequests";
import {
  closeVisitingPr,
  markVisitingPrMerged,
  showVisitingPrTab,
  useVisitingPr,
  type VisitingPr,
} from "./chatVisitingPrs";

type ChatPrToolPaneProps = {
  laneId: string;
  branchName: string | null;
  sessionTitle: string | null;
  /** The chat the Work tools pane serves: the host of a visiting PR. */
  sessionId: string | null;
  runtimePin: OpenProjectBinding | null;
};

const TAB_ON = "bg-fg/[0.09] text-fg";

/**
 * The Work tools pane's PR tool: this chat's own PR, and, while another lane's
 * PR is visiting (`chatVisitingPrs`), a tab for that one beside it. The
 * visiting PR's lane is on this chat's machine, so both tabs read through the
 * same pin. Only the shown tab is mounted.
 */
export function ChatPrToolPane({ laneId, branchName, sessionTitle, sessionId, runtimePin }: ChatPrToolPaneProps) {
  const visiting = useVisitingPr(sessionId, runtimePin);
  const facts = useVisitingFacts(visiting, runtimePin);
  // The own PR's number, for the first tab's label; known once that tab has shown it.
  // A null (the pane still loading) keeps the last number rather than flicker.
  const [ownPr, setOwnPr] = useState<{ sessionId: string | null; number: number } | null>(null);
  const onOwnPr = useCallback((pr: PrSummary | null) => {
    if (pr) setOwnPr({ sessionId, number: pr.githubPrNumber });
  }, [sessionId]);

  // This chat's own PR asked for (its header pill, a same-lane chip): show the
  // own tab, whose pane then takes the held selection on mount.
  const showingVisiting = visiting?.showing === "visiting";
  useEffect(() => {
    if (!sessionId || !showingVisiting) return undefined;
    return subscribeChatPrSelections((requestedLaneId) => {
      if (requestedLaneId === laneId) showVisitingPrTab(sessionId, "own");
    });
  }, [laneId, sessionId, showingVisiting]);

  const own = (
    <ChatPrPane
      laneId={laneId}
      branchName={branchName}
      sessionTitle={sessionTitle}
      sessionId={sessionId}
      runtimePin={runtimePin}
      variant="tools"
      onPrChange={onOwnPr}
    />
  );
  if (!visiting || !facts || !sessionId) return own;

  const ownNumber = ownPr && ownPr.sessionId === sessionId ? ownPr.number : null;
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className={WORK_TOOL_CHROME_ROW} role="tablist" aria-label="Pull requests">
        <button
          type="button"
          role="tab"
          aria-selected={visiting.showing === "own"}
          className={cn(WORK_TOOL_CHROME_CHIP, "shrink-0", visiting.showing === "own" && TAB_ON)}
          onClick={() => showVisitingPrTab(sessionId, "own")}
        >
          {ownNumber ? `This chat · #${ownNumber}` : "This chat"}
        </button>
        <VisitingTab hostSessionId={sessionId} visiting={visiting} facts={facts} />
      </div>
      <div className="min-h-0 min-w-0 flex-1">
        {visiting.showing === "own" ? own : (
          <VisitingPrBody hostSessionId={sessionId} visiting={visiting} facts={facts} runtimePin={runtimePin} />
        )}
      </div>
    </div>
  );
}

type VisitingFacts = { laneName: string; ownerTitle: string | null; ownerWorking: boolean };

/** The visiting PR's lane name and owning chat, live from the chat machine's lists. */
function useVisitingFacts(visiting: VisitingPr | null, runtimePin: OpenProjectBinding | null): VisitingFacts | null {
  const lanes = useLanesForPin(runtimePin);
  const sessions = useSessionsForPin(runtimePin);
  if (!visiting) return null;
  const lane = lanes?.find((row) => row.id === visiting.laneId) ?? null;
  const owner = visiting.ownerSessionId
    ? sessions?.find((row) => row.id === visiting.ownerSessionId) ?? null
    : null;
  return {
    laneName: lane ? laneDisplayName(lane) : visiting.laneName,
    ownerTitle: owner?.title?.trim() || visiting.ownerTitle,
    // As a chat chip's dot reads it: mid-turn, not merely open.
    ownerWorking: owner ? owner.status === "running" && owner.runtimeState === "running" : false,
  };
}

function VisitingTab({ hostSessionId, visiting, facts }: {
  hostSessionId: string;
  visiting: VisitingPr;
  facts: VisitingFacts;
}) {
  const { laneName, ownerTitle, ownerWorking } = facts;
  const on = visiting.showing === "visiting";
  return (
    <div className={cn("flex min-w-0 items-center rounded-[7px]", on && TAB_ON)}>
      <button
        type="button"
        role="tab"
        aria-selected={on}
        className={cn(WORK_TOOL_CHROME_CHIP, "pr-1", on && "hover:bg-transparent")}
        onClick={() => showVisitingPrTab(hostSessionId, "visiting")}
        title={ownerTitle ? `#${visiting.prNumber} from chat "${ownerTitle}" · ${laneName}` : `#${visiting.prNumber} from ${laneName}`}
      >
        {visiting.merged ? (
          <Check size={12} weight="bold" className="shrink-0 text-emerald-400" aria-hidden />
        ) : (
          <ArrowBendUpRight size={12} weight="bold" className="shrink-0 opacity-60" aria-hidden />
        )}
        <span className="shrink-0">{visiting.merged ? `Merged #${visiting.prNumber}` : `#${visiting.prNumber}`}</span>
        <span className="min-w-0 truncate text-muted-fg">{laneName}</span>
        {ownerWorking && !visiting.merged ? (
          <span
            role="img"
            aria-label={`${ownerTitle ?? "Its chat"} is working`}
            title={`${ownerTitle ?? "Its chat"} is working`}
            className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-emerald-400"
          />
        ) : null}
      </button>
      <button
        type="button"
        className={cn(WORK_TOOL_CHROME_BUTTON, "h-6 w-6")}
        onClick={() => closeVisitingPr(hostSessionId)}
        title="Close"
        aria-label={`Close pull request #${visiting.prNumber}`}
      >
        <X size={11} weight="bold" />
      </button>
    </div>
  );
}

function VisitingPrBody({ hostSessionId, visiting, facts, runtimePin }: {
  hostSessionId: string;
  visiting: VisitingPr;
  facts: VisitingFacts;
  runtimePin: OpenProjectBinding | null;
}) {
  const { laneName, ownerTitle } = facts;
  const onTab = usePinTargetsTab(runtimePin);
  const machineLabel = useMachineLabelForBinding(runtimePin);

  // Merged here, not opened merged: the tab says so only for a merge it saw.
  const seenOpenPrIdRef = useRef<string | null>(null);
  const onPr = useCallback((pr: PrSummary | null) => {
    if (!pr || pr.id !== visiting.prId) return;
    if (pr.state !== "merged") seenOpenPrIdRef.current = pr.id;
    else if (seenOpenPrIdRef.current === pr.id) markVisitingPrMerged(hostSessionId, pr.id);
  }, [hostSessionId, visiting.prId]);

  const goToChat = () => {
    const { ownerSessionId, laneId, prId } = visiting;
    if (ownerSessionId) {
      navigateToAppTarget({ kind: "chat", sessionId: ownerSessionId, laneId });
      openPrInChatToolsPane({ laneId, sessionId: ownerSessionId, prId });
      return;
    }
    navigateToAppTarget({ kind: "lane", laneId, machineId: chatMachineId({ pin: runtimePin }) });
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <div className="flex min-w-0 shrink-0 items-center gap-2 px-3 py-2 text-[12px] text-muted-fg">
        <span className="min-w-0 truncate">
          {ownerTitle ? <>From chat <span className="text-fg/80">"{ownerTitle}"</span> · {laneName}</> : <>From {laneName}</>}
        </span>
        {onTab ? null : (
          <Chip className="shrink-0">{machineLabel}</Chip>
        )}
        <button type="button" className={cn(WORK_TOOL_CHROME_CHIP, "ml-auto shrink-0")} onClick={goToChat}>
          {visiting.ownerSessionId ? "Go to chat" : "Open lane"}
        </button>
      </div>
      <div className="min-h-0 min-w-0 flex-1">
        <ChatPrPane
          key={visiting.prId}
          laneId={visiting.laneId}
          sessionId={visiting.ownerSessionId}
          runtimePin={runtimePin}
          variant="tools"
          visitingPrId={visiting.prId}
          onPrChange={onPr}
        />
      </div>
    </div>
  );
}

export default ChatPrToolPane;
