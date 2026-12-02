import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { DotsThreeVertical, Info, Square, Target } from "@phosphor-icons/react";
import { useNavigate } from "react-router-dom";
import type { LaneSummary, OpenProjectBinding, TerminalSessionSummary } from "../../../shared/types";
import { openLaneInLanesTabPath } from "../../lib/laneNavigation";
import { shouldShowClaudeCacheTtl } from "../../lib/claudeCacheTtl";
import { formatToolTypeLabel, primarySessionLabel, sessionGoalTitle, truncateSessionLabel } from "../../lib/sessions";
import { SessionCloudLaneButton } from "../cloudLane/CloudLaneHeaderButton";
import { MachineStressHeaderButton } from "../machineStress/MachineStressHeaderButton";
import { useAdeCloudLaneComputers } from "../../state/adeCloudLaneIndex";
import { machineIsCloudResting } from "../../state/cloudRestingRows";
import { useMachineEntryForBinding } from "../../state/crossMachineLanes";
import { getLaneAccent } from "../lanes/laneColorPalette";
import { SmartTooltip } from "../ui/SmartTooltip";
import { cn } from "../ui/cn";
import {
  WORK_SURFACE_HEADER_ACTION_BASE,
  WORK_SURFACE_HEADER_ACTION_IDLE,
  WorkSurfaceHeader,
} from "../work/WorkSurfaceHeader";
import { ClaudeLoginPromptButton } from "../work/ClaudeLoginPromptButton";
import { shouldShowClaudeCliLoginPrompt } from "../../lib/claudeAuthPrompt";
import { laneDisplayName, sessionLaneDisplayName } from "../../../shared/laneDisplayName";
import type { WorkSidebarTab } from "../../state/appStore";
import { THIS_MACHINE_NAME } from "../../../shared/machineIdentity";
import { SessionToolUseMarks } from "./SessionToolUseMarks";
import { sessionToolUseOf } from "../../../shared/chatRemoteWork";

type SessionMouseHandler = (
  session: TerminalSessionSummary,
  event: ReactMouseEvent<HTMLElement>,
) => void;

/**
 * Maps a TerminalSessionSummary's toolType onto the "provider" enum
 * `shouldShowClaudeCacheTtl` understands. Used so Claude Code CLI and
 * orchestrated Claude variants get the cache TTL badge alongside Claude SDK
 * chats.
 */
function providerForCacheBadgeGate(toolType: TerminalSessionSummary["toolType"]): "claude" | null {
  if (toolType === "claude" || toolType === "claude-orchestrated" || toolType === "claude-chat") {
    return "claude";
  }
  return null;
}

function statusForCacheBadgeGate(
  session: TerminalSessionSummary,
): { status: "idle" | "active"; awaitingInput: boolean } {
  return {
    status: session.runtimeState === "idle" ? "idle" : "active",
    awaitingInput: session.runtimeState === "waiting-input",
  };
}

/** Red stop button — only rendered while a PTY-backed session is actually running. */
function StopSessionButton({
  session,
  stopping = false,
  onStopRunningSession,
}: {
  session: TerminalSessionSummary;
  stopping?: boolean;
  onStopRunningSession?: (session: TerminalSessionSummary) => void;
}) {
  const canStop = session.status === "running" && Boolean(session.ptyId) && Boolean(onStopRunningSession);
  if (!canStop) return null;
  return (
    <SmartTooltip content={{ label: stopping ? "Stopping…" : "Stop session", description: "Terminate the running session." }}>
      <button
        type="button"
        className={cn(
          WORK_SURFACE_HEADER_ACTION_BASE,
          "w-6 justify-center px-0 border-red-500/25 bg-red-500/[0.08] text-red-400/80 hover:border-red-500/40 hover:bg-red-500/[0.14] hover:text-red-400 disabled:opacity-50",
        )}
        onClick={() => onStopRunningSession?.(session)}
        aria-label="Stop session"
        disabled={stopping}
      >
        <Square size={9} weight="fill" />
      </button>
    </SmartTooltip>
  );
}

function SessionInfoButton({
  session,
  onInfoClick,
}: {
  session: TerminalSessionSummary;
  onInfoClick?: SessionMouseHandler;
}) {
  return (
    <SmartTooltip
      content={{ label: "Session info", description: "Open metadata and session actions." }}
    >
      <button
        type="button"
        className={cn(WORK_SURFACE_HEADER_ACTION_BASE, WORK_SURFACE_HEADER_ACTION_IDLE, "px-1.5")}
        onClick={(event) => onInfoClick?.(session, event)}
        aria-label="Session info"
        disabled={!onInfoClick}
      >
        <Info size={13} />
      </button>
    </SmartTooltip>
  );
}

function SessionActionsButton({
  session,
  onContextMenu,
}: {
  session: TerminalSessionSummary;
  onContextMenu?: SessionMouseHandler;
}) {
  return (
    <SmartTooltip
      content={{
        label: "Session actions",
        description: "Rename, pin, copy links, archive, or delete this session.",
      }}
    >
      <button
        type="button"
        className={cn(WORK_SURFACE_HEADER_ACTION_BASE, WORK_SURFACE_HEADER_ACTION_IDLE, "px-1.5")}
        onClick={(event) => onContextMenu?.(session, event)}
        aria-label="Session actions"
        disabled={!onContextMenu}
      >
        <DotsThreeVertical size={14} weight="bold" />
      </button>
    </SmartTooltip>
  );
}

/**
 * The terminal's goal beside its title (a Claude terminal's, from its hooks):
 * display only, the same words as its Work row.
 */
function CliGoalChip({ goal, compact }: { goal: NonNullable<TerminalSessionSummary["activeGoal"]>; compact: boolean }) {
  const title = sessionGoalTitle(goal);
  const reached = goal.status === "reached";
  return (
    <span
      data-testid="cli-session-goal"
      title={title}
      className={cn(
        "ml-1.5 inline-flex min-w-0 shrink items-center gap-1 text-[11px]",
        reached ? "text-emerald-300/80" : "text-amber-300/80",
      )}
    >
      <Target size={11} weight="duotone" className="shrink-0" />
      <span className="truncate">{reached ? "Goal reached" : truncateSessionLabel(title, compact ? 28 : 56)}</span>
    </span>
  );
}

function ClaudeLoginHeaderAction({
  session,
  runtimePin,
}: {
  session: TerminalSessionSummary;
  runtimePin: OpenProjectBinding | null;
}) {
  return (
    <ClaudeLoginPromptButton
      visible={shouldShowClaudeCliLoginPrompt(session)}
      storageKey={`cli:${session.id}`}
      laneId={session.laneId}
      runtimePin={runtimePin}
    />
  );
}

/**
 * Trailing-action set rendered to the right of every CLI session header. Kept
 * intentionally light: Stop, a lane-scoped Run dropdown, an Info button, and the
 * session kebab. The chat surface owns its much larger action set (Simulator,
 * App Control, Browser, Chat actions, terminal, delete, etc.) inline in
 * AgentChatPane.
 */
export function CliSurfaceTrailingActions({
  session,
  stopping = false,
  onInfoClick,
  onContextMenu,
  onStopRunningSession,
}: {
  session: TerminalSessionSummary;
  stopping?: boolean;
  onInfoClick?: SessionMouseHandler;
  onContextMenu?: SessionMouseHandler;
  onStopRunningSession?: (session: TerminalSessionSummary) => void;
}) {
  return (
    <>
      <StopSessionButton session={session} stopping={stopping} onStopRunningSession={onStopRunningSession} />
      <SessionInfoButton session={session} onInfoClick={onInfoClick} />
      <SessionActionsButton session={session} onContextMenu={onContextMenu} />
    </>
  );
}

/**
 * The session's machine short of memory, as the chat header shows it: nothing
 * is read while its DAEX Cloud computer rests, so a poll never wakes it.
 */
function CliMachineStressButton({ runtimePin }: { runtimePin: OpenProjectBinding | null }) {
  const machineEntry = useMachineEntryForBinding(runtimePin);
  const { computers } = useAdeCloudLaneComputers();
  const resting = machineEntry != null && machineIsCloudResting(machineEntry, computers);
  return (
    <MachineStressHeaderButton
      pin={runtimePin}
      machineName={runtimePin?.kind === "remote" ? runtimePin.runtimeName : null}
      active={!resting}
    />
  );
}

/**
 * Adapts a TerminalSessionSummary into the unified WorkSurfaceHeader. Replaces
 * the legacy WorkCliSessionHeader so CLI surfaces and ADE chats share the same
 * visual shell (title + lane chip + cache badge + git toolbar) and only diverge
 * in their trailing actions. Grid tiles and the standard (tabs) surface both
 * render it inline.
 */
export function CliSessionWorkSurfaceHeader({
  session,
  lanes,
  compact = false,
  stopping = false,
  onInfoClick,
  onContextMenu,
  onStopRunningSession,
  onToggleToolsPane,
  onOpenFullView,
  toolsPaneOpen,
  onTogglePrPane,
  prPaneOpen,
  runtimePin = null,
  prBadgeOnly = false,
  leadingTrailingAction,
  onOpenTool,
}: {
  session: TerminalSessionSummary;
  lanes: LaneSummary[];
  compact?: boolean;
  stopping?: boolean;
  onInfoClick?: SessionMouseHandler;
  onContextMenu?: SessionMouseHandler;
  onStopRunningSession?: (session: TerminalSessionSummary) => void;
  onToggleToolsPane?: () => void;
  /** Focus grid: replaces the Tools toggle with "open in full view". */
  onOpenFullView?: () => void;
  toolsPaneOpen?: boolean;
  /** When set, the PR pill opens the PR tools tab. */
  onTogglePrPane?: () => void;
  prPaneOpen?: boolean;
  /** See `ChatGitToolbar.runtimePin`. */
  runtimePin?: OpenProjectBinding | null;
  /** Hide the create button until a pull request exists. */
  prBadgeOnly?: boolean;
  /** Drawn first among the trailing actions (a running CLI's input-box toggle). */
  leadingTrailingAction?: ReactNode;
  /** A tool mark's click: opens that tool in the tools pane. */
  onOpenTool?: (tab: WorkSidebarTab) => void;
}) {
  const cliToolUse = sessionToolUseOf(session, "row");
  const navigate = useNavigate();
  const lane = lanes.find((entry) => entry.id === session.laneId) ?? null;
  const laneAccent = getLaneAccent(lane, 0);
  const toolLabel = formatToolTypeLabel(session.toolType);
  const title = truncateSessionLabel(primarySessionLabel(session), compact ? 24 : 44);
  const cacheGate = statusForCacheBadgeGate(session);
  const cacheProvider = providerForCacheBadgeGate(session.toolType);
  const showCache = cacheProvider
    ? shouldShowClaudeCacheTtl({
        provider: cacheProvider,
        status: cacheGate.status,
        idleSinceAt: session.chatIdleSinceAt,
        cache: session.chatPromptCache,
        awaitingInput: cacheGate.awaitingInput,
      })
    : false;

  return (
    <WorkSurfaceHeader
      title={`${title} · ${toolLabel}`}
      laneId={session.laneId}
      laneChipName={lane ? laneDisplayName(lane) : sessionLaneDisplayName(session)}
      laneChipColor={laneAccent}
      showLaneChip
      titleAccessory={session.activeGoal ? <CliGoalChip goal={session.activeGoal} compact={compact} /> : undefined}
      onLaneChipClick={
        session.laneId
          ? () => navigate(openLaneInLanesTabPath(session.laneId!))
          : undefined
      }
      showCacheBadge={showCache}
      cacheIdleSinceAt={session.chatIdleSinceAt}
      promptCache={session.chatPromptCache}
      showGitToolbar
      prSessionId={session.id}
      onTogglePrPane={onTogglePrPane}
      prPaneOpen={prPaneOpen}
      runtimePin={runtimePin}
      prBadgeOnly={prBadgeOnly}
      onContextMenu={
        onContextMenu
          ? (event) => {
              event.preventDefault();
              onContextMenu(session, event);
            }
          : undefined
      }
      onToggleToolsPane={onToggleToolsPane}
      onOpenFullView={onOpenFullView}
      toolsPaneOpen={toolsPaneOpen}
      trailingActions={
        <>
          {/* The tools this CLI session's agent uses now, from its own record. */}
          <SessionToolUseMarks
            session={cliToolUse?.length ? { ...session, toolUse: [...cliToolUse], title: primarySessionLabel(session) } : null}
            variant="header"
            machineName={runtimePin?.kind === "remote" ? runtimePin.runtimeName : THIS_MACHINE_NAME}
            onOpenTool={onOpenTool}
          />
          {leadingTrailingAction}
          <ClaudeLoginHeaderAction session={session} runtimePin={runtimePin} />
          <SessionCloudLaneButton session={session} runtimePin={runtimePin} />
          {/* The session's machine short of memory; nothing while it is healthy. */}
          <CliMachineStressButton runtimePin={runtimePin} />
          <CliSurfaceTrailingActions
            session={session}
            stopping={stopping}
            onInfoClick={onInfoClick}
            onContextMenu={onContextMenu}
            onStopRunningSession={onStopRunningSession}
          />
        </>
      }
      testId="work-cli-session-header"
    />
  );
}
